/**
 * AI 解卦接口 - 流式响应版本
 * POST /api/interpret-stream
 * 
 * 使用 Server-Sent Events (SSE) 实现流式传输
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
    buildSystemPrompt,
    buildUserPrompt,
    normalizeHistory,
    normalizeFollowUp,
    validateQuestion,
    createUnclearGate
} = require('../lib/prompt.js');
const quota = require('../lib/quota.js');
const account = require('../lib/account.js');
const companion = require('../lib/companion.js');
const { callUpstream, safeRecordUsage, thinkingParams } = require('../lib/usage.js');
const { safeRecordQuestion } = require('../lib/question-log.js');
const { resolveDeep } = require('../lib/deep.js');
const { getStore } = require('@netlify/blobs');

export default async (request, context) => {
    // 只允许 POST 请求
    if (request.method === 'OPTIONS') {
        return new Response(null, {
            headers: {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Headers': 'Content-Type',
                'Access-Control-Allow-Methods': 'POST, OPTIONS'
            }
        });
    }

    if (request.method !== 'POST') {
        return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
            status: 405,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    // 解析请求
    let body;
    try {
        body = await request.json();
    } catch (e) {
        return new Response(JSON.stringify({ error: '无效的请求数据' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    const { hexagramData, userQuestion, yaoResults, history, followUp, deviceId } = body;

    if (!hexagramData || !userQuestion || !yaoResults) {
        return new Response(JSON.stringify({ error: '缺少必要参数' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    // API 配置（使用 process.env）
    const API_KEY = process.env.API_KEY;
    const API_BASE = process.env.API_BASE || 'https://openrouter.ai/api/v1';
    const MODEL_NAME = process.env.MODEL_NAME || 'stepfun/step-3.5-flash:free';

    if (!API_KEY) {
        return new Response(JSON.stringify({ error: 'API Key 未配置' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    const followUpText = normalizeFollowUp(followUp);
    const historyNorm = normalizeHistory(history);

    const quotaStore = quota.blobsStore(getStore);
    const accountStores = account.blobsStores(getStore);
    const user = await account.safeResolveQuotaUser(accountStores, request.headers.get('cookie'));
    const logQuestion = (stage) => safeRecordQuestion(quota.blobsAnalyticsAdd(getStore), stage);

    const invalid = validateQuestion(followUpText || userQuestion);
    if (invalid) {
        await logQuestion('api_reject');
        return new Response(JSON.stringify({ error: invalid, invalidQuestion: true }), {
            status: 400,
            headers: {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            }
        });
    }

    const deep = await resolveDeep(body, accountStores, user, followUpText, quota.blobsAnalyticsAdd(getStore));
    if (deep.error) {
        return new Response(JSON.stringify(deep.error.body), {
            status: deep.error.status,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    const ident = quota.buildIdentity({
        deviceId,
        ip: context && context.ip,
        castAt: hexagramData.castAt,
        followUp: followUpText,
        user
    });
    const verdict = deep.first ? { allowed: true } : await quota.safeCheck(quotaStore, ident);
    if (!verdict.allowed) {
        await quota.safeRecordDenied(quotaStore, ident, verdict.kind, quota.blobsAnalyticsBump(getStore));
        return new Response(JSON.stringify({
            error: verdict.message,
            quotaExceeded: true,
            kind: verdict.kind,
            tier: verdict.tier
        }), {
            status: 429,
            headers: {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            }
        });
    }

    const memory = user && !followUpText ? await account.companionMemory(accountStores, user.id) : { text: '', count: 0 };

    try {
        // 调用 AI API（流式）
        const messages = [
            {
                role: 'system',
                content: buildSystemPrompt({ followUp: followUpText, deep: deep.deep })
            },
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
            payload: {
                model: MODEL_NAME,
                messages,
                temperature: 0.7,
                max_tokens: 100000,
                stream: true,
                ...thinkingParams(ident.tier, deep.deep)
            }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('API 请求失败:', response.status, errorText);
            return new Response(JSON.stringify({ error: `API 请求失败: ${response.status}` }), {
                status: 500,
                headers: { 'Content-Type': 'application/json' }
            });
        }

        // 创建 TransformStream 来处理流式数据
        const { readable, writable } = new TransformStream();
        const writer = writable.getWriter();
        const encoder = new TextEncoder();

        let consuming = null;
        let unclearReading = false;
        const gate = createUnclearGate((unclear) => {
            if (unclear) {
                unclearReading = true;
                writer.write(encoder.encode(`data: ${JSON.stringify({ unclear: true })}\n\n`));
            } else {
                consuming = deep.first
                    ? deep.charge()
                    : quota.safeConsume(quotaStore, ident, verdict, () => account.spendCredit(accountStores, user.id));
            }
        });
        const emit = async (text) => {
            if (text) await writer.write(encoder.encode(`data: ${JSON.stringify({ content: text })}\n\n`));
        };

        if (memory.count) writer.write(encoder.encode(`data: ${JSON.stringify({ memory: memory.count })}\n\n`));

        // 异步处理流式响应
        (async () => {
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = ''; // 缓冲区处理不完整的数据
            let output = '';
            let usage = null;

            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    // 将新数据追加到缓冲区
                    buffer += decoder.decode(value, { stream: true });
                    
                    // 按换行符分割，保留最后一个可能不完整的部分
                    const lines = buffer.split('\n');
                    buffer = lines.pop() || ''; // 最后一部分可能不完整，留到下次处理

                    for (const line of lines) {
                        const trimmedLine = line.trim();
                        if (!trimmedLine) continue;
                        
                        if (trimmedLine.startsWith('data: ')) {
                            const data = trimmedLine.slice(6);
                            if (data === '[DONE]') {
                                await emit(gate.flush());
                                await writer.write(encoder.encode('data: [DONE]\n\n'));
                                continue;
                            }
                            try {
                                const parsed = JSON.parse(data);
                                if (parsed.usage) usage = parsed.usage;
                                const content = parsed.choices?.[0]?.delta?.content;
                                if (content) {
                                    output += content;
                                    await emit(gate.push(content));
                                }
                            } catch (e) {
                                // JSON 解析失败，可能是不完整的数据，忽略
                            }
                        }
                    }
                }
                
                // 处理缓冲区中剩余的数据
                if (buffer.trim().startsWith('data: ')) {
                    const data = buffer.trim().slice(6);
                    if (data !== '[DONE]') {
                        try {
                            const parsed = JSON.parse(data);
                            if (parsed.usage) usage = parsed.usage;
                            const content = parsed.choices?.[0]?.delta?.content;
                            if (content) {
                                output += content;
                                await emit(gate.push(content));
                            }
                        } catch (e) {}
                    }
                }
                
                await emit(gate.flush());
                await writer.write(encoder.encode('data: [DONE]\n\n'));
                await consuming;
                await writer.write(encoder.encode(`data: ${JSON.stringify({ end: true })}\n\n`));
                if (user && !followUpText && !unclearReading && output) {
                    await account.prepareMemo(accountStores, {
                        llm: companion.defaultLlm(20000),
                        recordUsage: (info) => safeRecordUsage(quota.blobsAnalyticsAdd(getStore), info)
                    }, user.id, { historyId: body.historyId, question: userQuestion, interpretation: output, deep: deep.deep });
                }
            } catch (error) {
                console.error('流处理错误:', error);
                await writer.write(encoder.encode(`data: ${JSON.stringify({ error: error.message })}\n\n`));
            } finally {
                await consuming;
                if (unclearReading) await logQuestion('reading_unclear');
                await safeRecordUsage(quota.blobsAnalyticsAdd(getStore), { usage, messages, output });
                await writer.close();
            }
        })();

        // 返回流式响应
        return new Response(readable, {
            headers: {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                'Connection': 'keep-alive',
                'Access-Control-Allow-Origin': '*'
            }
        });

    } catch (error) {
        console.error('请求失败:', error);
        return new Response(JSON.stringify({ error: error.message }), {
            status: 500,
            headers: { 
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            }
        });
    }
};

// Netlify 函数配置
export const config = {
    path: '/api/interpret-stream'
};
