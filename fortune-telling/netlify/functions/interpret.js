/**
 * AI 解卦接口 - 非流式版本
 * POST /api/interpret
 */

exports.handler = async (event, context) => {
    const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Content-Type': 'application/json'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 204, headers };
    }

    if (event.httpMethod !== 'POST') {
        return {
            statusCode: 405,
            headers,
            body: JSON.stringify({ error: 'Method Not Allowed' })
        };
    }

    let body;
    try {
        body = JSON.parse(event.body);
    } catch (e) {
        return {
            statusCode: 400,
            headers,
            body: JSON.stringify({ error: '无效的请求数据' })
        };
    }

    const { hexagramData, userQuestion, yaoResults, history, followUp, deviceId } = body;

    if (!hexagramData || !userQuestion || !yaoResults) {
        return {
            statusCode: 400,
            headers,
            body: JSON.stringify({ error: '缺少必要参数' })
        };
    }

    const API_KEY = process.env.API_KEY;
    const API_BASE = process.env.API_BASE || 'https://openrouter.ai/api/v1';
    const MODEL_NAME = process.env.MODEL_NAME || 'stepfun/step-3.5-flash:free';

    if (!API_KEY) {
        return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: 'API Key 未配置', useLocal: true })
        };
    }

    const {
        buildSystemPrompt,
        buildUserPrompt,
        normalizeHistory,
        normalizeFollowUp,
        validateQuestion,
        stripUnclearMark
    } = require('../lib/prompt.js');

    const followUpText = normalizeFollowUp(followUp);
    const historyNorm = normalizeHistory(history);

    const quota = require('../lib/quota.js');
    const account = require('../lib/account.js');
    const { callUpstream, safeRecordUsage, thinkingParams } = require('../lib/usage.js');
    const { safeRecordQuestion } = require('../lib/question-log.js');
    const { resolveDeep } = require('../lib/deep.js');
    const { getStore, connectLambda } = require('@netlify/blobs');
    let quotaStore = null;
    let accountStores = null;
    let ident = null;
    let verdict = null;
    let user = null;
    try {
        connectLambda(event);
        quotaStore = quota.blobsStore(getStore);
        accountStores = account.blobsStores(getStore);
        const hdrs = event.headers || {};
        user = await account.safeResolveQuotaUser(accountStores, hdrs.cookie || hdrs.Cookie);
        ident = quota.buildIdentity({
            deviceId,
            ip: hdrs['x-nf-client-connection-ip'] || (hdrs['x-forwarded-for'] || '').split(',')[0].trim(),
            castAt: hexagramData.castAt,
            followUp: followUpText,
            user
        });
    } catch (e) {
        console.error('限额初始化失败，放行:', e.message);
    }
    const logQuestion = (stage) => quotaStore && safeRecordQuestion(quota.blobsAnalyticsAdd(getStore), stage);

    const invalid = validateQuestion(followUpText || userQuestion);
    if (invalid) {
        await logQuestion('api_reject');
        return {
            statusCode: 400,
            headers,
            body: JSON.stringify({ success: false, error: invalid, invalidQuestion: true })
        };
    }

    const deep = accountStores
        ? await resolveDeep(body, accountStores, user, followUpText, quota.blobsAnalyticsAdd(getStore))
        : { deep: false };
    if (deep.error) {
        return { statusCode: deep.error.status, headers, body: JSON.stringify(Object.assign({ success: false }, deep.error.body)) };
    }

    if (quotaStore && ident && !deep.first) {
        verdict = await quota.safeCheck(quotaStore, ident);
        if (!verdict.allowed) {
            await quota.safeRecordDenied(quotaStore, ident, verdict.kind, quota.blobsAnalyticsBump(getStore));
            return {
                statusCode: 429,
                headers,
                body: JSON.stringify({
                    success: false,
                    error: verdict.message,
                    quotaExceeded: true,
                    kind: verdict.kind,
                    tier: verdict.tier
                })
            };
        }
    }

    const memory = accountStores && user && !followUpText
        ? await account.companionMemory(accountStores, user.id)
        : { text: '', count: 0 };

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);

        const messages = [
            { role: 'system', content: buildSystemPrompt({ followUp: followUpText, deep: deep.deep }) },
            {
                role: 'user',
                content: buildUserPrompt(hexagramData, userQuestion, yaoResults, {
                    followUp: followUpText,
                    history: historyNorm,
                    deep: deep.deep,
                    memory: memory.text
                })
            }
        ];
        const response = await callUpstream({
            apiBase: API_BASE,
            apiKey: API_KEY,
            signal: controller.signal,
            payload: {
                model: MODEL_NAME,
                messages,
                temperature: 0.7,
                max_tokens: 16000,
                ...thinkingParams(ident ? ident.tier : 'anon', deep.deep)
            }
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
            throw new Error(`API请求失败: ${response.status}`);
        }

        const data = await response.json();
        const raw = data.choices?.[0]?.message?.content;

        if (!raw) {
            throw new Error('AI 返回内容为空');
        }

        const { unclear, content } = stripUnclearMark(raw);
        if (unclear) await logQuestion('reading_unclear');
        if (!unclear && deep.first) await deep.charge();
        if (quotaStore && ident) {
            if (!unclear && !deep.first) {
                await quota.safeConsume(quotaStore, ident, verdict, () => account.spendCredit(accountStores, ident.user.id));
            }
            await safeRecordUsage(quota.blobsAnalyticsAdd(getStore), { usage: data.usage, messages, output: raw });
        }

        return {
            statusCode: 200,
            headers,
            body: JSON.stringify({ success: true, content, unclear, memory: memory.count })
        };

    } catch (error) {
        console.error('请求失败:', error);
        const isTimeout = error.name === 'AbortError';
        
        return {
            statusCode: isTimeout ? 504 : 500,
            headers,
            body: JSON.stringify({
                success: false,
                error: isTimeout ? 'AI 响应超时' : error.message,
                useLocal: true
            })
        };
    }
};
