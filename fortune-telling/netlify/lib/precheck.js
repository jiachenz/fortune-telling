/**
 * 起卦前预检（Netlify Functions 与本地 server 共用）
 * ==========================================
 * POST body: { question, deviceId, kind?: 'reading'|'followup', rejectedLocally?: boolean }
 * 返回 verdict：
 * - invalid：规则拦截（含前端已拦截后补记计数），不调模型、不扣次数
 * - clear：所问清楚，message 为一句起卦提示
 * - unclear：所问模糊，message 为补充引导；charged 表示本次是否扣了一次首解（随后那次解卦抵扣）
 * - skip：未调模型或模型失败，前端直接进入起卦
 */

const { validateQuestion } = require('../../js/prompt.js');
const quota = require('./quota.js');
const account = require('./account.js');
const { callUpstream, safeRecordUsage, thinkingParams } = require('./usage.js');
const { safeRecordQuestion } = require('./question-log.js');

const DEFAULT_CLEAR = '所问已明，请静心掷钱。';
const DEFAULT_UNCLEAR = '还看不出想问哪一件事。不妨写成「年底前换工作是否合适？」这样具体的问题。';

const SYSTEM_PROMPT = `你是六爻起卦前的问事人。只判断求问者写下的问题能不能起卦，不解卦，不预测结果。

判断标准：
- 清楚：能看出问的是哪一件事、想知道什么（成败、去留、时机、吉凶、该怎么做等）。不要求写出时间和人物细节。例如「这次面试能否通过」「考研能不能上岸」「要不要接这个 offer」都算清楚。
- 模糊：只有一个宽泛的领域词（如「感情」「工作」「运势」），或者是打招呼、测试、闲聊，或者看不出想问哪件事。

只输出一个 JSON 对象，不要输出任何其他内容：
{"clear": true 或 false, "message": "给求问者的一句话"}

message 的写法：
- 清楚时：一句话，不超过三十字。先点出所问的核心，再以可以起卦收束。语气古雅从容，但要让普通人一眼看懂；不要写「信息比较充足」这类大白话，也不要预测结果。例如「所问在于此番面试的成败，心念已定，可以起卦了。」「问的是这段感情的去留，所问已明，请静心掷钱。」
- 模糊时：一到两句，不超过六十字。温和地指出还缺什么（是哪件事、想知道哪方面），并给一个改写示例。例如「只写了『工作』，还看不出想问什么。不妨写成『年底前换工作是否合适？』」`;

function buildPrecheckMessages(question) {
    return [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: `求问者写下的问题：\n「${question}」` }
    ];
}

function parsePrecheck(content) {
    const text = String(content || '').replace(/<think>[\s\S]*?<\/think>/g, '');
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
        const obj = JSON.parse(match[0]);
        if (typeof obj.clear !== 'boolean') return null;
        const message = String(obj.message || '').trim().slice(0, 120);
        return { clear: obj.clear, message: message || (obj.clear ? DEFAULT_CLEAR : DEFAULT_UNCLEAR) };
    } catch (e) {
        return null;
    }
}

/**
 * @param {{ body: object, cookie?: string, ip?: string, quotaStore, accountStores,
 *           analyticsAdd: (entries) => Promise, api: { apiBase, apiKey, model }, timeoutMs?: number }} ctx
 * @returns {Promise<{ status: number, body: object }>}
 */
async function handlePrecheck(ctx) {
    const body = ctx.body || {};
    const question = String(body.question == null ? '' : body.question).trim().slice(0, 500);
    const kind = body.kind === 'followup' ? 'followup' : 'reading';
    const user = await account.safeResolveQuotaUser(ctx.accountStores, ctx.cookie);
    const log = (stage) => safeRecordQuestion(ctx.analyticsAdd, stage);
    const skip = { status: 200, body: { verdict: 'skip' } };

    const invalid = validateQuestion(question);
    if (body.rejectedLocally || invalid) {
        await log('local_reject');
        return { status: 200, body: { verdict: 'invalid', message: invalid || DEFAULT_UNCLEAR } };
    }
    if (kind === 'followup') return skip;

    if (!ctx.api.apiKey) return skip;

    const ident = quota.buildIdentity({ deviceId: body.deviceId, ip: ctx.ip, user });
    const gate = await quota.safeCheckPrecheck(ctx.quotaStore, ident);
    if (!gate.allowed) {
        await log('precheck_skip');
        return skip;
    }

    const messages = buildPrecheckMessages(question);
    let result;
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), ctx.timeoutMs || 8000);
        let content;
        try {
            const response = await callUpstream({
                apiBase: ctx.api.apiBase,
                apiKey: ctx.api.apiKey,
                signal: controller.signal,
                payload: { model: ctx.api.model, messages, temperature: 0.3, max_tokens: 2000, ...thinkingParams(null) }
            });
            if (!response.ok) throw new Error(`API 请求失败: ${response.status}`);
            const data = await response.json();
            content = data.choices?.[0]?.message?.content;
            await safeRecordUsage(ctx.analyticsAdd, { usage: data.usage, messages, output: content });
        } finally {
            clearTimeout(timeoutId);
        }
        result = parsePrecheck(content);
        if (!result) throw new Error('预检结果无法解析');
    } catch (e) {
        const reason = e.name === 'AbortError' ? '预检超时' : e.message;
        console.error('预检失败，放行:', reason);
        await log('precheck_error');
        return skip;
    }

    const charged = await quota.safeConsumePrecheck(
        ctx.quotaStore, ident, gate.verdict, !result.clear,
        () => account.spendCredit(ctx.accountStores, user.id)
    );
    await log(result.clear ? 'precheck_clear' : 'precheck_unclear');
    return {
        status: 200,
        body: { verdict: result.clear ? 'clear' : 'unclear', message: result.message, charged }
    };
}

module.exports = { handlePrecheck, buildPrecheckMessages, parsePrecheck };
