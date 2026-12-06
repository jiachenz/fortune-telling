const test = require('node:test');
const assert = require('node:assert');

process.env.DEEP_SIGNUP_GIFT = '1';
process.env.DEEP_PER_MONTH_MEMBER = '4';
process.env.DEEP_PER_MONTH_YEARLY = '8';

const account = require('../netlify/lib/account.js');
const { resolveDeep } = require('../netlify/lib/deep.js');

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

// 用账号接口真实走一遍邮箱登录，拿到会话 Cookie
async function signup(stores, email, deviceId) {
    let code = '';
    const deps = { sendMail: async (m) => { code = m.code; } };
    await account.handle({ action: 'requestCode', body: { email }, deviceId }, stores, deps);
    const res = await account.handle({ action: 'verifyCode', body: { email, code }, deviceId }, stores, deps);
    const cookie = res.cookie.split(';')[0];
    const me = await account.handle({ action: 'me', cookie, deviceId }, stores, deps);
    return { cookie, deviceId, verify: res.body, me: me.body, user: await account.resolveUser(stores, cookie) };
}

const me = async (stores, s) => (await account.handle({ action: 'me', cookie: s.cookie, deviceId: s.deviceId }, stores, {})).body;
const body = (extra) => Object.assign({ mode: 'deep', hexagramData: { castAt: '2026-12-05T10:00:00.000Z' } }, extra);

test('注册赠送一次深度解读，同一设备换邮箱不再送', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const a = await signup(stores, 'a@example.com', 'device-1');
    assert.strictEqual(a.verify.deepGift, true);
    assert.deepStrictEqual(a.me.deep, { monthlyAllowance: 0, monthlyLeft: 0, credits: 1, free: 1, total: 1 });

    const again = await me(stores, a);
    assert.strictEqual(again.deep.credits, 1, '打开「我的」不重复送');

    const b = await signup(stores, 'b@example.com', 'device-1');
    assert.strictEqual(b.verify.deepGift, false);
    assert.strictEqual(b.me.deep.credits, 0);
});

test('深度解读准入：未登录、无次数、有次数、扣次与同卦追问', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'c@example.com', 'device-2');
    const quotaUser = { id: s.user.id };

    assert.strictEqual((await resolveDeep(body(), stores, null, '')).error.status, 401);
    assert.deepStrictEqual(await resolveDeep({ mode: 'basic' }, stores, quotaUser, ''), { deep: false });

    // 追问一张未用过深度的卦：照普通追问处理
    assert.strictEqual((await resolveDeep(body(), stores, quotaUser, '补充')).deep, false);

    const events = [];
    const first = await resolveDeep(body(), stores, quotaUser, '', async (e) => events.push(...e));
    assert.ok(first.deep && first.first);
    await first.charge();
    assert.strictEqual((await me(stores, s)).deep.total, 0);
    assert.strictEqual(events[0][0], 'ev:deep_reading:total');

    assert.strictEqual((await resolveDeep(body(), stores, quotaUser, '补充条件')).deep, true, '同卦追问沿用深度');
    assert.strictEqual((await resolveDeep(body(), stores, quotaUser, '')).error.status, 402, '次数用完');
});

test('会员每月附送：月卡 4 次、年卡 8 次，先用附送再扣余额；邀请天数不附送', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'd@example.com', 'device-3');

    const gen = async (type, amount) => (await account.handleAdmin({ action: 'generate', body: { type, amount, count: 1 } }, stores)).body.codes[0];
    const redeem = (code) => account.handle({ action: 'redeem', body: { code }, cookie: s.cookie, deviceId: s.deviceId }, stores, {});

    const r = await redeem(await gen('days', 30));
    assert.strictEqual(r.status, 200);
    let p = await me(stores, s);
    assert.strictEqual(p.memberPlan, 'month');
    assert.deepStrictEqual(p.deep, { monthlyAllowance: 4, monthlyLeft: 4, credits: 1, free: 1, total: 5 });

    const quotaUser = { id: s.user.id };
    for (let i = 0; i < 4; i++) {
        const d = await resolveDeep(body({ hexagramData: { castAt: `cast-${i}` } }), stores, quotaUser, '');
        await d.charge();
    }
    p = await me(stores, s);
    assert.deepStrictEqual([p.deep.monthlyLeft, p.deep.credits], [0, 1], '附送用完，余额未动');

    await redeem(await gen('days', 365));
    p = await me(stores, s);
    assert.strictEqual(p.memberPlan, 'year');
    assert.deepStrictEqual([p.deep.monthlyAllowance, p.deep.monthlyLeft], [8, 4], '年卡当月已用 4 次');

    const deepCode = await redeem(await gen('deep', 2));
    assert.match(deepCode.body.message, /2 次深度解读/);
    assert.strictEqual((await me(stores, s)).deep.credits, 3);

    // 仅有邀请天数的会员不享受附送
    const t = await signup(stores, 'e@example.com', 'device-4');
    const raw = await stores.accounts.get(`u:${t.user.id}`);
    raw.memberUntil = Date.now() + 3 * 86400000;
    await stores.accounts.set(`u:${t.user.id}`, raw);
    p = await me(stores, t);
    assert.strictEqual(p.tier, 'member');
    assert.strictEqual(p.deep.monthlyAllowance, 0);

    // 7 天体验码只给会员次数，不附送深度解读
    const u = await signup(stores, 'g@example.com', 'device-6');
    const redeemU = (code) => account.handle({ action: 'redeem', body: { code }, cookie: u.cookie, deviceId: u.deviceId }, stores, {});
    assert.strictEqual((await redeemU(await gen('days', 7))).status, 200);
    p = await me(stores, u);
    assert.strictEqual(p.tier, 'member');
    assert.strictEqual(p.deep.monthlyAllowance, 0);
});

test('后台可手动开通深度解读次数', async () => {
    const stores = { accounts: memStore(), history: memStore() };
    const s = await signup(stores, 'f@example.com', 'device-5');
    const res = await account.handleAdmin({ action: 'grant', body: { email: 'f@example.com', deep: 4 } }, stores);
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.user.deep.credits, 5);
    assert.strictEqual((await me(stores, s)).deep.total, 5);
});

