/**
 * 长期陪伴：卦缘摘要、应期回访、过往卦缘记忆、应期邮件提醒
 * ==========================================
 * 会员每次解卦后提炼一条摘要（事项、结论、应期月份），应期由程序按节气换算成日期，
 * 到期在站内回访「结果如何」；年卡会员另有邮件提醒，再起卦时解读会参照过往卦缘。
 *
 * history 内的 key：
 *   fu:<userId>                       回访列表
 *   fq:<YYYY-MM-DD>:<userId>:<id>     待发的应期提醒邮件（日期为北京时间发送日）
 */

const { callUpstream, thinkingParams } = require('./usage.js');
const quota = require('./quota.js');

const DAY_MS = 86400000;
const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
// 地支月对应的农历月：子月为十一月，寅月为正月
const LUNAR_MONTHS = ['十一月', '十二月', '正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月'];
const TOPICS = ['事业', '感情', '财运', '健康', '学业', '出行', '人际', '家宅', '其他'];
const OUTCOMES = { hit: '应验', partial: '部分应验', miss: '没应验' };
const FOLLOWUP_LIMIT = 60;
const MEMORY_DAYS = 180;
const MEMORY_ITEMS = 6;
const SNOOZE_DAYS = 15;
const SNOOZE_MAX = 3;
const NO_WINDOW_DAYS = 30;

// 节气近似日期（与 js/ganzhi.js 一致）：[公历月, 日, 进入的地支月]
const TERMS = [[1, 6, 1], [2, 4, 2], [3, 6, 3], [4, 5, 4], [5, 6, 5], [6, 6, 6], [7, 7, 7], [8, 8, 8], [9, 8, 9], [10, 8, 10], [11, 7, 11], [12, 7, 0]];

function shanghaiMidnight(y, m, d) {
    return Date.UTC(y, m - 1, d) - 8 * 3600000;
}

function shanghaiParts(ts) {
    const [y, m, d] = quota.shanghaiDate(new Date(ts)).split('-').map(Number);
    return { y, m, d };
}

// 地支月 branch 在 fromTs 之后（含正处于该月）最近的一段 { start, end }
function nextMonthWindow(branch, fromTs) {
    const b = BRANCHES.indexOf(branch);
    if (b < 0) return null;
    const i = TERMS.findIndex((t) => t[2] === b);
    const [m, d] = TERMS[i];
    const [nm, nd] = TERMS[(i + 1) % 12];
    const { y } = shanghaiParts(fromTs);
    for (const year of [y - 1, y, y + 1]) {
        const start = shanghaiMidnight(year, m, d);
        const end = shanghaiMidnight(i === 11 ? year + 1 : year, nm, nd);
        if (end > fromTs) return { start, end };
    }
    return null;
}

function shortDate(ts) {
    const { m, d } = shanghaiParts(ts);
    return `${m}月${d}日`;
}

/**
 * 回访时间：应期首月开始时提醒（不早于起卦后 3 天），进入应期约 10 天后在站内问结果（不早于起卦后 7 天，不晚于应期结束）
 * 没有具体月份的，一个月后回访
 */
function planFollowup(memo, castTs) {
    const months = (memo && memo.months) || [];
    const windows = [];
    let cursor = castTs;
    for (const b of months) {
        const w = nextMonthWindow(b, cursor);
        if (!w) break;
        windows.push(w);
        cursor = w.end;
    }
    if (!windows.length) {
        const due = castTs + NO_WINDOW_DAYS * DAY_MS;
        return { label: '', from: null, to: null, remindAt: null, due };
    }
    const from = windows[0].start;
    let to = windows[windows.length - 1].end;
    if (to - from > 200 * DAY_MS) to = windows[0].end;
    const shown = to === windows[0].end ? windows.slice(0, 1) : windows;
    const label = months.slice(0, shown.length).map((b, i) => {
        const w = shown[i];
        return `${b}月（农历${LUNAR_MONTHS[BRANCHES.indexOf(b)]}，公历约 ${shortDate(w.start)}–${shortDate(w.end - DAY_MS)}）`;
    }).join('、');
    const remindAt = Math.max(from, castTs + 3 * DAY_MS);
    const due = Math.min(Math.max(from + 10 * DAY_MS, castTs + 7 * DAY_MS), Math.max(to, castTs + DAY_MS));
    return { label, from, to, remindAt: remindAt < to ? remindAt : null, due };
}

// ------------------------------------------
// 摘要提炼
// ------------------------------------------

function memoMessages(item) {
    const reading = String(item.interpretation || '').slice(0, 6000);
    return [
        { role: 'system', content: '你是六爻解卦的记录员，只输出 JSON，不输出任何其他文字。' },
        {
            role: 'user',
            content: `从下面的求问与解读中提炼一条卦缘摘要，只输出一个 JSON 对象：
{"topic":"从 ${TOPICS.join('、')} 中选一个","matter":"所问之事，15 字以内，省略主语，如「跳槽去新公司」","verdict":"解读的结论倾向，25 字以内","months":["解读给出的应期月份地支，按时间先后，最多两个，如 \\"子\\"、\\"丑\\"；没有给出具体月份就留空数组"]}

【求问】
${String(item.question || '').slice(0, 500)}

【解读】
${reading}`
        }
    ];
}

function parseMemo(text, question) {
    const raw = String(text || '');
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let data;
    try {
        data = JSON.parse(raw.slice(start, end + 1));
    } catch (e) {
        return null;
    }
    const clean = (s, n) => String(s || '').replace(/[\r\n]+/g, ' ').trim().slice(0, n);
    const months = [];
    (Array.isArray(data.months) ? data.months : []).forEach((m) => {
        const b = String(m || '').trim().charAt(0);
        if (BRANCHES.includes(b) && !months.includes(b) && months.length < 2) months.push(b);
    });
    const matter = clean(data.matter, 20) || clean(question, 20);
    if (!matter) return null;
    return {
        topic: TOPICS.includes(data.topic) ? data.topic : '其他',
        matter,
        verdict: clean(data.verdict, 40),
        months
    };
}

// 模型没给出摘要时，仍按所问之事记一笔，避免会员解完卦却什么都看不到
function fallbackMemo(question) {
    const matter = String(question || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 20);
    if (!matter) return null;
    return { topic: '其他', matter, verdict: '', months: [] };
}

async function extractMemo(item, llm) {
    const messages = memoMessages(item);
    const { text, usage } = await llm(messages);
    return { memo: parseMemo(text, item.question), messages, text, usage };
}

// 不开思考、短输出；预检模型（若配置）通常更便宜
function defaultLlm(timeoutMs) {
    const apiKey = process.env.API_KEY;
    if (!apiKey) return null;
    const apiBase = process.env.API_BASE || 'https://openrouter.ai/api/v1';
    const model = process.env.PRECHECK_MODEL_NAME || process.env.MODEL_NAME || 'stepfun/step-3.5-flash:free';
    return async (messages) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs || 15000);
        try {
            const res = await callUpstream({
                apiBase,
                apiKey,
                signal: ctrl.signal,
                payload: { model, messages, temperature: 0.2, max_tokens: 400, ...thinkingParams(null) }
            });
            if (!res.ok) throw new Error(`摘要请求失败: ${res.status}`);
            const data = await res.json();
            return { text: data.choices[0].message.content, usage: data.usage };
        } finally {
            clearTimeout(timer);
        }
    };
}

// ------------------------------------------
// 回访列表
// ------------------------------------------

async function loadFollowups(store, userId) {
    return (await store.get(`fu:${userId}`)) || [];
}

async function saveFollowups(store, userId, list) {
    const pending = list.filter((f) => f.status === 'pending');
    const rest = list.filter((f) => f.status !== 'pending').sort((a, b) => b.ts - a.ts);
    await store.set(`fu:${userId}`, pending.concat(rest).slice(0, FOLLOWUP_LIMIT));
}

function reminderKey(userId, id, at) {
    return `fq:${quota.shanghaiDate(new Date(at))}:${userId}:${id}`;
}

async function upsertFollowup(store, userId, entry, withMail) {
    const list = (await loadFollowups(store, userId)).filter((f) => f.id !== entry.id);
    list.push(entry);
    await saveFollowups(store, userId, list);
    if (withMail && entry.remindAt) await store.set(reminderKey(userId, entry.id, entry.remindAt), { u: userId, id: entry.id });
}

async function removeFollowup(store, userId, id) {
    const list = await loadFollowups(store, userId);
    if (list.some((f) => f.id === id)) await saveFollowups(store, userId, list.filter((f) => f.id !== id));
}

function publicFollowup(f) {
    return { id: f.id, ts: f.ts, matter: f.matter, label: f.label, due: f.due, snoozes: f.snoozes || 0 };
}

/**
 * outcome：hit / partial / miss；later 表示还没结果，过 15 天再问，最多推迟 3 次
 * 返回更新后的条目，找不到或已答过返回 null
 */
async function answerFollowup(store, userId, id, outcome, note, now) {
    const list = await loadFollowups(store, userId);
    const f = list.find((x) => x.id === id && x.status === 'pending');
    if (!f) return null;
    const t = now || Date.now();
    if (outcome === 'later') {
        f.snoozes = (f.snoozes || 0) + 1;
        if (f.snoozes > SNOOZE_MAX) f.status = 'closed';
        else f.due = t + SNOOZE_DAYS * DAY_MS;
    } else {
        f.status = 'done';
        f.outcome = outcome;
        f.note = String(note || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 100);
        f.answeredAt = t;
    }
    await saveFollowups(store, userId, list);
    return f;
}

// ------------------------------------------
// 过往卦缘（写进解卦提示词）
// ------------------------------------------

function memoryLines(summaries, now) {
    const t = now || Date.now();
    return summaries
        .filter((s) => s.memo && t - s.ts < MEMORY_DAYS * DAY_MS)
        .slice(0, MEMORY_ITEMS)
        .map((s) => {
            const m = s.memo;
            const hex = s.changed ? `${s.main}之${s.changed}` : s.main;
            const parts = [`${shortDate(s.ts)}问「${m.matter}」（${m.topic}）`, `得${hex}`];
            if (m.verdict) parts.push(`当时结论：${m.verdict}`);
            if (m.label) parts.push(`应期：${m.label}`);
            if (m.outcome) parts.push(`后来反馈：${OUTCOMES[m.outcome]}${m.note ? `（${m.note}）` : ''}`);
            return `- ${parts.join('；')}`;
        });
}

function memoryBlock(lines) {
    if (!lines.length) return '';
    return `【过往卦缘】（求卦者此前问过的事，仅供参照）
${lines.join('\n')}
若其中有与本次所问相关的，在开头部分用一两句自然地连起来看（例如此前所问的走向、当时应期是否已到、后来的反馈），不要逐条复述；都不相关就完全不提。`;
}

// ------------------------------------------
// 应期提醒邮件
// ------------------------------------------

function siteUrl() {
    return (process.env.SITE_URL || process.env.URL || 'https://fortune-telling-liuyao.com').replace(/\/$/, '');
}

function reminderEmail(f) {
    const url = siteUrl();
    const subject = `应期将至：你问过的「${f.matter}」`;
    const text = `你在 ${shortDate(f.ts)} 问过「${f.matter}」，当时卦断应期在${f.label}，现在已经进入应期。\n\n` +
        `这段时间可以多留意相关的消息与变化。事情有了结果，回来记一笔：${url}\n\n` +
        '不想再收到这类提醒，可在网站「我的」里关闭应期邮件提醒。';
    const html = `
<div style="max-width:480px;margin:0 auto;padding:32px 24px;font-family:'PingFang SC','Microsoft YaHei',serif;color:#2c2c2c;background:#fffef5;border:1px solid #ecdcaa;border-radius:12px;">
  <p style="margin:0 0 8px;font-size:20px;color:#c41e3a;letter-spacing:4px;">周易六爻 · 知几而决</p>
  <p style="margin:0 0 16px;font-size:15px;line-height:1.8;">你在 ${shortDate(f.ts)} 问过「<b>${escapeHtml(f.matter)}</b>」，当时卦断应期在 <b>${escapeHtml(f.label)}</b>，现在已经进入应期。</p>
  <p style="margin:0 0 24px;font-size:14px;line-height:1.8;color:#555;">这段时间可以多留意相关的消息与变化。事情有了结果，回来记一笔，下次解卦会连起来看。</p>
  <p style="margin:0 0 24px;"><a href="${url}" style="display:inline-block;padding:10px 24px;color:#fff;background:#c41e3a;border-radius:999px;text-decoration:none;">去记录结果</a></p>
  <p style="margin:0;font-size:12px;color:#999;">不想再收到这类提醒，可在网站「我的」里关闭应期邮件提醒。</p>
</div>`;
    return { subject, text, html };
}

function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

module.exports = {
    BRANCHES,
    TOPICS,
    OUTCOMES,
    nextMonthWindow,
    planFollowup,
    memoMessages,
    parseMemo,
    extractMemo,
    fallbackMemo,
    defaultLlm,
    loadFollowups,
    upsertFollowup,
    removeFollowup,
    answerFollowup,
    publicFollowup,
    memoryLines,
    memoryBlock,
    reminderEmail
};
