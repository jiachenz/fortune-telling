const test = require('node:test');
const assert = require('node:assert');

const account = require('../netlify/lib/account.js');
const companion = require('../netlify/lib/companion.js');

function memStore() {
    const m = new Map();
    const clone = (v) => JSON.parse(JSON.stringify(v));
    return {
        get: async (k) => (m.has(k) ? clone(m.get(k)) : null),
        set: async (k, v) => { m.set(k, clone(v)); },
        del: async (k) => { m.delete(k); },
        create: async (k, v) => { if (m.has(k)) return false; m.set(k, clone(v)); return true; },
        list: async (p) => [...m.keys()].filter((k) => k.startsWith(p))
    };
}

async function signup(stores, email, deviceId) {
    let code = '';
    const deps = { sendMail: async (m) => { code = m.code; } };
    await account.handle({ action: 'requestCode', body: { email }, deviceId }, stores, deps);
    const res = await account.handle({ action: 'verifyCode', body: { email, code }, deviceId }, stores, deps);
    return { cookie: res.cookie.split(';')[0], deviceId };
}

const SH = (iso) => Date.parse(`${iso}+08:00`);
const CAST = SH('2026-12-05T18:00:00');

function llmReturning(obj) {
    const calls = [];
    const llm = async (messages) => {
        calls.push(messages);
        return { text: '```json\n' + JSON.stringify(obj) + '\n```', usage: null };
    };
    return { llm, calls };
}

function makeClient(stores, s, deps) {
    const call = (action, body) => account.handle({ action, body: body || {}, cookie: s.cookie, deviceId: s.deviceId }, stores, deps || {});
    const gen = async (type, amount) => (await account.handleAdmin({ action: 'generate', body: { type, amount, count: 1 } }, stores)).body.codes[0];
    const saveReading = (id, extra) => call('historySave', {
        item: Object.assign({
            id,
            ts: CAST,
            question: '我下个月跳槽去新公司，结果会顺利吗？',
            hexagramData: { main: { name: '雷火丰' }, changed: { name: '雷泽归妹' } },
            interpretation: '## 应期推演\n子月逢合，丑月值月……'
        }, extra)
    });
    return { call, gen, saveReading };
}

test('应期月份按节气换算成日期窗口', () => {
    assert.deepStrictEqual(companion.nextMonthWindow('子', CAST), { start: SH('2026-12-07T00:00:00'), end: SH('2027-01-06T00:00:00') });
    assert.deepStrictEqual(companion.nextMonthWindow('丑', CAST), { start: SH('2027-01-06T00:00:00'), end: SH('2027-02-04T00:00:00') });
    assert.deepStrictEqual(companion.nextMonthWindow('亥', CAST), { start: SH('2026-11-07T00:00:00'), end: SH('2026-12-07T00:00:00') });
    assert.deepStrictEqual(companion.nextMonthWindow('寅', CAST), { start: SH('2027-02-04T00:00:00'), end: SH('2027-03-06T00:00:00') });

    const p = companion.planFollowup({ months: ['子', '丑'] }, CAST);
    assert.strictEqual(p.label, '子月（农历十一月，公历约 12月7日–1月5日）、丑月（农历十二月，公历约 1月6日–2月3日）');
    assert.strictEqual(p.from, SH('2026-12-07T00:00:00'));
    assert.strictEqual(p.to, SH('2027-02-04T00:00:00'));
    assert.strictEqual(p.remindAt, CAST + 3 * 86400000, '应期近在眼前时，提醒不早于起卦后 3 天');
    assert.strictEqual(p.due, SH('2026-12-17T00:00:00'), '进入应期约 10 天后回访');

    const none = companion.planFollowup({ months: [] }, CAST);
    assert.strictEqual(none.label, '');
    assert.strictEqual(none.remindAt, null);
    assert.strictEqual(none.due, CAST + 30 * 86400000);
});

test('摘要解析：容错与清洗', () => {
    const m = companion.parseMemo('好的：{"topic":"工作","matter":"跳槽去新公司","verdict":"偏成，过程有拖延","months":["丑月","丑","子","寅"]}', '原问');
    assert.deepStrictEqual(m, { topic: '其他', matter: '跳槽去新公司', verdict: '偏成，过程有拖延', months: ['丑', '子'] });
    assert.strictEqual(companion.parseMemo('不是 JSON', 'q'), null);
    assert.strictEqual(companion.parseMemo('{"topic":"感情"}', '这段感情是否值得继续').matter, '这段感情是否值得继续');
});

test('非会员不提炼摘要，也不调用模型', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'a@example.com', 'dev-a');
    const { llm, calls } = llmReturning({ topic: '事业', matter: 'x', verdict: 'y', months: [] });
    const c = makeClient(stores, s, { llm });
    await c.saveReading('h1');
    const r = await c.call('historyMemo', { id: 'h1' });
    assert.strictEqual(r.body.level, null);
    assert.strictEqual(calls.length, 0);
});

test('月卡：记入卦缘、到期站内回访、反馈写回卦历；不发邮件、不带记忆', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'b@example.com', 'dev-b');
    const { llm, calls } = llmReturning({ topic: '事业', matter: '跳槽去新公司', verdict: '偏成，过程有拖延', months: ['丑'] });
    const c = makeClient(stores, s, { llm });
    await c.call('redeem', { code: await c.gen('days', 30) });

    await c.saveReading('h1');
    const r = await c.call('historyMemo', { id: 'h1' });
    assert.strictEqual(r.body.level, 'member');
    assert.strictEqual(r.body.memo.matter, '跳槽去新公司');
    assert.strictEqual(r.body.followup.label, '丑月（农历十二月，公历约 1月6日–2月3日）');
    assert.strictEqual(r.body.followup.mail, false);
    assert.deepStrictEqual(await stores.history.list('fq:'), [], '月卡不排邮件提醒');

    await c.call('historyMemo', { id: 'h1' });
    assert.strictEqual(calls.length, 1, '已有摘要不重复提炼');

    // 之后追问再存卦历，摘要保留
    await c.saveReading('h1', { followups: [{ q: '追问', a: '回答' }] });
    assert.strictEqual((await c.call('historyGet', { id: 'h1' })).body.item.memo.matter, '跳槽去新公司');

    let st = await c.call('companionState');
    assert.strictEqual(st.body.due.length, 0, '还没到回访时间');
    const userId = (await account.resolveUser(stores, s.cookie)).id;
    const list = await stores.history.get(`fu:${userId}`);
    list[0].due = Date.now() - 1000;
    await stores.history.set(`fu:${userId}`, list);
    st = await c.call('companionState');
    assert.strictEqual(st.body.due.length, 1);
    assert.strictEqual(st.body.due[0].matter, '跳槽去新公司');

    const later = await c.call('companionAnswer', { id: 'h1', outcome: 'later' });
    assert.strictEqual(later.body.status, 'pending');
    assert.strictEqual((await c.call('companionState')).body.due.length, 0, '还没结果则半个月后再问');

    const ans = await c.call('companionAnswer', { id: 'h1', outcome: 'hit', note: '一月中旬签了合同' });
    assert.strictEqual(ans.body.status, 'done');
    const idx = (await c.call('historyList')).body.items[0];
    assert.strictEqual(idx.memo.outcome, 'hit');
    assert.strictEqual(idx.memo.note, '一月中旬签了合同');
    assert.strictEqual((await c.call('companionState')).body.tally.hit, 1);
    assert.strictEqual((await c.call('companionAnswer', { id: 'h1', outcome: 'miss' })).status, 404, '不能重复回答');

    assert.deepStrictEqual(await account.companionMemory(stores, userId), { text: '', count: 0 }, '月卡不带过往卦缘');
});

test('年卡：应期邮件提醒只发一次、过往卦缘进提示词、可关闭；删卦历同时删回访', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'c@example.com', 'dev-c');
    const { llm } = llmReturning({ topic: '事业', matter: '跳槽去新公司', verdict: '偏成，过程有拖延', months: ['子', '丑'] });
    const c = makeClient(stores, s, { llm });
    await c.call('redeem', { code: await c.gen('days', 365) });
    const userId = (await account.resolveUser(stores, s.cookie)).id;

    await c.saveReading('h1');
    const r = await c.call('historyMemo', { id: 'h1' });
    assert.strictEqual(r.body.level, 'year');
    assert.strictEqual(r.body.followup.mail, true);
    const remindAt = CAST + 3 * 86400000;
    assert.deepStrictEqual(await stores.history.list('fq:'), [`fq:2026-12-08:${userId}:h1`]);

    const mails = [];
    const deps = { sendMail: async (m) => { mails.push(m); } };
    assert.deepStrictEqual(await account.runCompanionReminders(stores, deps, remindAt - 86400000), { processed: 0, sent: 0 }, '未到发送日');
    assert.deepStrictEqual(await account.runCompanionReminders(stores, deps, remindAt), { processed: 1, sent: 1 });
    assert.strictEqual(mails[0].to, 'c@example.com');
    assert.match(mails[0].subject, /跳槽去新公司/);
    assert.match(mails[0].text, /子月（农历十一月/);
    assert.deepStrictEqual(await account.runCompanionReminders(stores, deps, remindAt), { processed: 0, sent: 0 }, '发过即删');

    const memory = await account.companionMemory(stores, userId);
    assert.strictEqual(memory.count, 1);
    assert.match(memory.text, /【过往卦缘】/);
    assert.match(memory.text, /问「跳槽去新公司」（事业）；得雷火丰之雷泽归妹；当时结论：偏成，过程有拖延；应期：子月（农历十一月/);

    await c.call('companionSave', { memory: false, mail: false });
    assert.strictEqual((await account.companionMemory(stores, userId)).count, 0);
    await c.saveReading('h2');
    await c.call('historyMemo', { id: 'h2' });
    assert.strictEqual((await account.runCompanionReminders(stores, deps, remindAt)).sent, 0, '关闭邮件提醒后不发');

    await c.call('historyDelete', { id: 'h1' });
    const left = (await stores.history.get(`fu:${userId}`)).map((f) => f.id);
    assert.deepStrictEqual(left, ['h2']);
});

test('解卦流预提炼的卦缘被 historyMemo 直接取用；模式不符或缺失时现场提炼', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'e@example.com', 'dev-e');
    const { llm, calls } = llmReturning({ topic: '事业', matter: '跳槽去新公司', verdict: '偏成', months: ['丑'] });
    const c = makeClient(stores, s, { llm });
    const userId = (await account.resolveUser(stores, s.cookie)).id;
    const input = { historyId: 'h1', question: '跳槽？', interpretation: '丑月值月……', deep: false };

    assert.strictEqual(await account.prepareMemo(stores, { llm }, userId, input), false, '非会员不预提炼');
    assert.strictEqual(calls.length, 0);

    await c.call('redeem', { code: await c.gen('days', 30) });
    assert.strictEqual(await account.prepareMemo(stores, { llm }, userId, input), true);
    assert.strictEqual(calls.length, 1);
    await c.saveReading('h1');
    const r = await c.call('historyMemo', { id: 'h1' });
    assert.strictEqual(r.body.memo.matter, '跳槽去新公司');
    assert.strictEqual(r.body.followup.label, '丑月（农历十二月，公历约 1月6日–2月3日）');
    assert.strictEqual(calls.length, 1, '取用暂存，不再调用模型');
    assert.deepStrictEqual(await stores.history.list('pm:'), [], '取用后删除暂存');

    // 暂存的是普通解读，但卦历已是深度解读：现场重提
    await account.prepareMemo(stores, { llm }, userId, Object.assign({}, input, { historyId: 'h2' }));
    await c.saveReading('h2', { hexagramData: { main: { name: '风地观' }, readingMode: 'deep' } });
    assert.strictEqual((await c.call('historyMemo', { id: 'h2' })).body.memo.mode, 'deep');
    assert.strictEqual(calls.length, 3);

    const failing = async () => { throw new Error('timeout'); };
    assert.strictEqual(await account.prepareMemo(stores, { llm: failing }, userId, Object.assign({}, input, { historyId: 'h3' })), true, '模型失败时仍按所问记一笔');
    await c.saveReading('h3');
    assert.strictEqual((await c.call('historyMemo', { id: 'h3' })).body.memo.matter, '跳槽？');
    assert.strictEqual(calls.length, 3, '已有暂存，不再调用模型');
});

test('兑换码记下使用者；360 天记为年卡', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'year@example.com', 'dev-year');
    const c = makeClient(stores, s, {});
    const code = await c.gen('days', 360);
    assert.strictEqual((await c.call('redeem', { code })).status, 200);

    const users = await account.handleAdmin({ action: 'users', body: {} }, stores);
    assert.strictEqual(users.body.users[0].email, 'year@example.com');
    assert.strictEqual(users.body.users[0].membership, '年卡');

    const batches = await account.handleAdmin({ action: 'list', body: {} }, stores);
    const batchId = batches.body.batches[0].batchId;
    const who = await account.handleAdmin({ action: 'batchRedeemers', body: { batchId } }, stores);
    assert.strictEqual(who.body.rows[0].people[0].email, 'year@example.com');
});

test('后台可单独标成月卡或年卡，天数填 0 不追加', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'fix-plan@example.com', 'dev-plan');
    const user = await account.resolveUser(stores, s.cookie);
    const until = Date.now() + 360 * 86400000;
    user.memberUntil = until;
    await stores.accounts.set(`u:${user.id}`, user);

    const fixed = await account.handleAdmin({ action: 'grant', body: { email: 'fix-plan@example.com', plan: 'year', days: 0 } }, stores);
    assert.strictEqual(fixed.body.user.membership, '年卡');
    assert.strictEqual(fixed.body.user.memberUntil, until);

    const month = await account.handleAdmin({ action: 'grant', body: { email: 'fix-plan@example.com', plan: 'month', days: 0 } }, stores);
    assert.strictEqual(month.body.user.membership, '月卡');
    assert.strictEqual(month.body.user.memberUntil, until);

    const c = makeClient(stores, s, {});
    await c.saveReading('h1');
    const listed = await account.handleAdmin({ action: 'users', body: {} }, stores);
    const row = listed.body.users.find((u) => u.email === 'fix-plan@example.com');
    assert.strictEqual(row.casts, 1);
    assert.strictEqual(row.casts7, 1);
    assert.strictEqual(row.activity, '活跃');

    const one = await account.handleAdmin({ action: 'user', body: { email: 'fix-plan@example.com' } }, stores);
    assert.strictEqual(one.body.casts.length, 1);
    assert.strictEqual(one.body.casts[0].followups, 0);
    assert.strictEqual(one.body.casts[0].main, undefined);
});

test('同一卦改用深度解读后重新提炼摘要', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'd@example.com', 'dev-d');
    const { llm, calls } = llmReturning({ topic: '出行', matter: '周末去杭州', verdict: '顺利', months: [] });
    const c = makeClient(stores, s, { llm });
    await c.call('redeem', { code: await c.gen('days', 30) });

    await c.saveReading('h1');
    assert.strictEqual((await c.call('historyMemo', { id: 'h1' })).body.memo.mode, 'basic');
    await c.saveReading('h1', { hexagramData: { main: { name: '风地观' }, readingMode: 'deep' } });
    assert.strictEqual((await c.call('historyMemo', { id: 'h1' })).body.memo.mode, 'deep');
    assert.strictEqual(calls.length, 2);
});
