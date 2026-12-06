/**
 * 周易六爻占卜 - 后端代理服务
 * ==============================
 * 用于代理 AI API 请求，隐藏 API Key
 */

const path = require('path');
require('dotenv').config({
    path: path.resolve(__dirname, '../../server/.env')
});
const express = require('express');
const cors = require('cors');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;

// 中间件
app.use(cors());
app.use(express.json());

// 静态文件服务 - 提供前端页面
app.use(express.static(path.join(__dirname, '..'), { extensions: ['html'] }));

// ==========================================
// 本地开发用：计数 / 埋点（线上由 Netlify Functions + Blobs 承担）
// 用一个本地 JSON 文件持久化，方便 `node index.js` 本地联调
// ==========================================
const LOCAL_DATA_FILE = path.join(__dirname, '.local-data.json');

function readLocalData() {
    try {
        return JSON.parse(fs.readFileSync(LOCAL_DATA_FILE, 'utf-8'));
    } catch (e) {
        return { counters: {}, analytics: {} };
    }
}

function writeLocalData(data) {
    try {
        fs.writeFileSync(LOCAL_DATA_FILE, JSON.stringify(data, null, 2));
    } catch (e) {
        console.error('写入本地数据失败:', e.message);
    }
}

function shanghaiDate() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date());
}

// 求卦计数（本地版）：今日第 X 位 + 本设备第 Y 次
app.all('/api/counter', (req, res) => {
    const data = readLocalData();
    const dayKey = `divinations:${shanghaiDate()}`;
    data.counters = data.counters || {};
    const { recordDivination, dayCount } = require('../netlify/lib/divination-counter');

    let rank = null;
    let times = null;
    let rawDay = data.counters[dayKey];

    if (req.method === 'POST') {
        const deviceId = (req.body && req.body.deviceId) || null;
        const result = recordDivination(rawDay, deviceId);
        rawDay = result.day;
        rank = result.rank;
        times = result.times;
        data.counters[dayKey] = rawDay;
        const totalRaw = data.counters['divinations:total'];
        const totalCount = (typeof totalRaw === 'number' ? totalRaw : (totalRaw && totalRaw.count) || 0) + 1;
        data.counters['divinations:total'] = totalCount;
        writeLocalData(data);
        return res.json({
            rank,
            times,
            count: dayCount(rawDay),
            unique: rawDay.unique || 0,
            today: rank,
            total: totalCount
        });
    }

    const totalRaw = data.counters['divinations:total'];
    res.json({
        rank: null,
        times: null,
        count: dayCount(rawDay),
        unique: (rawDay && rawDay.unique) || 0,
        today: null,
        total: typeof totalRaw === 'number' ? totalRaw : (totalRaw && totalRaw.count) || 0
    });
});

// 轻量埋点（本地版）
app.post('/api/track', (req, res) => {
    const { event, cardType, ref } = req.body || {};
    const ALLOWED = ['result_view', 'share_open', 'share_click', 'card_generated', 'landing'];
    if (event && ALLOWED.includes(event)) {
        const data = readLocalData();
        data.analytics = data.analytics || {};
        const day = shanghaiDate();
        const keys = [`ev:${event}:total`, `ev:${event}:${day}`];
        if (cardType) keys.push(`ev:${event}:card:${cardType}:total`);
        if (ref) keys.push(`ev:${event}:ref:${ref}:total`);
        keys.forEach((k) => { data.analytics[k] = (data.analytics[k] || 0) + 1; });
        writeLocalData(data);
    }
    res.status(204).end();
});

// 聚合指标（本地版）。未配置 STATS_TOKEN 时本地放行，线上必须带 token。
app.get('/api/stats', (req, res) => {
    const expected = process.env.STATS_TOKEN;
    if (expected) {
        const auth = req.headers.authorization || '';
        const headerToken = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
        if (headerToken !== expected) {
            return res.status(401).json({ error: 'Unauthorized' });
        }
    }

    const data = readLocalData();
    const { dayCount } = require('../netlify/lib/divination-counter');
    const map = Object.assign({}, data.analytics || {});
    Object.entries(data.counters || {}).forEach(([key, value]) => {
        map[key] = (value && typeof value === 'object') ? dayCount(value) : value;
    });
    const { aggregateFromMap } = require('../netlify/lib/aggregate-stats');
    res.set('Cache-Control', 'no-store');
    res.json(aggregateFromMap(map));
});

// API 配置
const API_CONFIG = {
    apiKey: process.env.API_KEY,
    apiBase: process.env.API_BASE || 'https://openrouter.ai/api/v1',
    model: process.env.MODEL_NAME || 'stepfun/step-3.5-flash:free'
};

const {
    buildSystemPrompt,
    buildUserPrompt,
    normalizeHistory,
    normalizeFollowUp,
    validateQuestion,
    stripUnclearMark,
    createUnclearGate
} = require('../netlify/lib/prompt.js');

const quota = require('../netlify/lib/quota.js');
const account = require('../netlify/lib/account.js');
const { createMailer, createPlainMailer } = require('../netlify/lib/mailer.js');
const companion = require('../netlify/lib/companion.js');
const { callUpstream, safeRecordUsage, thinkingParams } = require('../netlify/lib/usage.js');
const { safeRecordQuestion } = require('../netlify/lib/question-log.js');
const { handlePrecheck } = require('../netlify/lib/precheck.js');
const { resolveDeep } = require('../netlify/lib/deep.js');

// 与 Blobs 适配器同形状的本地存储，section 对应 .local-data.json 里的一个对象
function localStore(section) {
    const read = () => readLocalData()[section] || {};
    const update = (fn) => {
        const data = readLocalData();
        data[section] = data[section] || {};
        const result = fn(data[section]);
        writeLocalData(data);
        return result;
    };
    return {
        get: async (key) => read()[key] || null,
        set: async (key, value) => update((s) => { s[key] = value; }),
        del: async (key) => update((s) => { delete s[key]; }),
        create: async (key, value) => update((s) => {
            if (s[key]) return false;
            s[key] = value;
            return true;
        }),
        list: async (prefix) => Object.keys(read()).filter((k) => k.startsWith(prefix))
    };
}

const localQuotaStore = localStore('quota');
const localAccountStores = { accounts: localStore('accounts'), history: localStore('history') };

async function localAnalyticsAdd(entries) {
    const data = readLocalData();
    data.analytics = data.analytics || {};
    entries.forEach(([k, n]) => { data.analytics[k] = (data.analytics[k] || 0) + (n == null ? 1 : n); });
    writeLocalData(data);
}

// 通过则返回 { ident, verdict, deep }（成功后用于记账）；超额或深度次数不足时直接响应并返回 null
async function guardQuota(req, res) {
    const body = req.body || {};
    const user = await account.safeResolveQuotaUser(localAccountStores, req.headers.cookie);
    const followUp = normalizeFollowUp(body.followUp);
    const deep = await resolveDeep(body, localAccountStores, user, followUp, localAnalyticsAdd);
    if (deep.error) {
        res.status(deep.error.status).json(Object.assign({ success: false }, deep.error.body));
        return null;
    }
    const ident = quota.buildIdentity({
        deviceId: body.deviceId,
        ip: req.ip,
        castAt: body.hexagramData && body.hexagramData.castAt,
        followUp,
        user
    });
    const memory = user && !followUp ? await account.companionMemory(localAccountStores, user.id) : { text: '', count: 0 };
    if (deep.first) return { ident, verdict: null, deep, memory };
    const verdict = await quota.safeCheck(localQuotaStore, ident);
    if (!verdict.allowed) {
        await quota.safeRecordDenied(localQuotaStore, ident, verdict.kind, (keys) => localAnalyticsAdd(keys.map((k) => [k, 1])));
        res.status(429).json({
            success: false,
            error: verdict.message,
            quotaExceeded: true,
            kind: verdict.kind,
            tier: verdict.tier
        });
        return null;
    }
    return { ident, verdict, deep, memory };
}

function consumeQuota(guard) {
    const { ident, verdict, deep } = guard;
    if (deep.first) return deep.charge();
    return quota.safeConsume(localQuotaStore, ident, verdict, () => account.spendCredit(localAccountStores, ident.user.id));
}

// 账号接口（本地版）：未配置 RESEND_API_KEY 时验证码打印在控制台
app.post('/api/account', async (req, res) => {
    const body = req.body || {};
    const day = shanghaiDate();
    const result = await account.handle({
        action: body.action,
        body,
        cookie: req.headers.cookie,
        ip: req.ip,
        deviceId: body.deviceId,
        secure: false
    }, localAccountStores, {
        sendMail: createMailer({ allowConsole: true }),
        llm: companion.defaultLlm(15000),
        recordUsage: (info) => safeRecordUsage(localAnalyticsAdd, info),
        quotaStore: localQuotaStore,
        bump: (names) => localAnalyticsAdd(names.flatMap((n) => [[`ev:${n}:total`, 1], [`ev:${n}:${day}`, 1]]))
    });
    if (result.cookie) res.set('Set-Cookie', result.cookie);
    res.set('Cache-Control', 'no-store');
    res.status(result.status).json(result.body);
});

// 应期提醒（本地版）：线上由定时任务每天跑一次，本地手动 POST 触发；body.now 可传时间戳模拟某天
app.post('/api/companion-reminders', async (req, res) => {
    if (!account.adminAuthorized(req.headers.authorization, true)) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    const day = shanghaiDate();
    const result = await account.runCompanionReminders(localAccountStores, {
        sendMail: createPlainMailer({ allowConsole: true }),
        bump: (names) => localAnalyticsAdd(names.flatMap((n) => [[`ev:${n}:total`, 1], [`ev:${n}:${day}`, 1]]))
    }, Number(req.body && req.body.now) || undefined);
    res.json(result);
});

// 管理接口（本地版）：未配置 ADMIN_TOKEN / STATS_TOKEN 时放行
app.post('/api/admin', async (req, res) => {
    if (!account.adminAuthorized(req.headers.authorization, true)) {
        return res.status(401).json({ error: 'Unauthorized' });
    }
    const body = req.body || {};
    const result = await account.handleAdmin({ action: body.action, body }, localAccountStores);
    res.set('Cache-Control', 'no-store');
    res.status(result.status).json(result.body);
});

function invalidQuestion(body) {
    return validateQuestion(normalizeFollowUp(body && body.followUp) || (body && body.userQuestion));
}

function logQuestion(stage) {
    return safeRecordQuestion(localAnalyticsAdd, stage);
}

// 起卦前预检（本地版）
app.post('/api/precheck', async (req, res) => {
    try {
        const result = await handlePrecheck({
            body: req.body,
            cookie: req.headers.cookie,
            ip: req.ip,
            quotaStore: localQuotaStore,
            accountStores: localAccountStores,
            analyticsAdd: localAnalyticsAdd,
            api: {
                apiBase: API_CONFIG.apiBase,
                apiKey: API_CONFIG.apiKey,
                model: process.env.PRECHECK_MODEL_NAME || API_CONFIG.model
            },
            timeoutMs: 15000
        });
        res.set('Cache-Control', 'no-store');
        res.status(result.status).json(result.body);
    } catch (e) {
        console.error('预检接口异常，放行:', e.message);
        res.json({ verdict: 'skip' });
    }
});

function interpretMessages(body, guard) {
    const followUp = normalizeFollowUp(body && body.followUp);
    const history = normalizeHistory(body && body.history);
    const deep = guard.deep.deep;
    return [
        { role: 'system', content: buildSystemPrompt({ followUp, deep }) },
        {
            role: 'user',
            content: buildUserPrompt(body.hexagramData, body.userQuestion, body.yaoResults, {
                followUp,
                history,
                deep,
                memory: guard.memory.text
            })
        }
    ];
}

// 健康检查接口
app.get('/api/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        message: '周易六爻占卜服务运行中',
        hasApiKey: !!API_CONFIG.apiKey,
        quota: quota.getLimits()
    });
});

// 获取配置（不返回 API Key）
app.get('/api/config', (req, res) => {
    res.json({
        model: API_CONFIG.model,
        hasApiKey: !!API_CONFIG.apiKey
    });
});

// 流式接口预检，避免前端探测时出现 404
app.options('/api/interpret-stream', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.status(204).end();
});

// AI 解卦代理接口
app.post('/api/interpret', async (req, res) => {
    const { hexagramData, userQuestion, yaoResults } = req.body;

    if (!hexagramData || !userQuestion) {
        return res.status(400).json({ 
            success: false, 
            error: '缺少必要参数' 
        });
    }

    const invalid = invalidQuestion(req.body);
    if (invalid) {
        await logQuestion('api_reject');
        return res.status(400).json({ success: false, error: invalid, invalidQuestion: true });
    }

    if (!API_CONFIG.apiKey) {
        return res.status(500).json({ 
            success: false, 
            error: 'API Key 未配置' 
        });
    }

    const guard = await guardQuota(req, res);
    if (!guard) return;

    try {
        const messages = interpretMessages(req.body, guard);
        const response = await callUpstream({
            apiBase: API_CONFIG.apiBase,
            apiKey: API_CONFIG.apiKey,
            payload: {
                model: API_CONFIG.model,
                messages,
                temperature: 0.7,
                max_tokens: 16000,
                ...thinkingParams(guard.ident.tier, guard.deep.deep)
            }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('API 请求失败:', response.status, errorText);
            throw new Error(`API 请求失败: ${response.status}`);
        }

        const data = await response.json();
        const raw = data.choices[0].message.content;
        const { unclear, content } = stripUnclearMark(raw);
        if (unclear) await logQuestion('reading_unclear');
        else await consumeQuota(guard);
        await safeRecordUsage(localAnalyticsAdd, { usage: data.usage, messages, output: raw });

        res.json({
            success: true,
            content,
            unclear,
            memory: guard.memory.count
        });

    } catch (error) {
        console.error('解卦请求失败:', error);
        res.status(500).json({
            success: false,
            error: error.message || '解卦服务暂时不可用'
        });
    }
});

// AI 流式解卦代理接口
app.post('/api/interpret-stream', async (req, res) => {
    const { hexagramData, userQuestion, yaoResults } = req.body;

    if (!hexagramData || !userQuestion || !yaoResults) {
        return res.status(400).json({ error: '缺少必要参数' });
    }

    const invalid = invalidQuestion(req.body);
    if (invalid) {
        await logQuestion('api_reject');
        return res.status(400).json({ error: invalid, invalidQuestion: true });
    }

    if (!API_CONFIG.apiKey) {
        return res.status(500).json({ error: 'API Key 未配置' });
    }

    const guard = await guardQuota(req, res);
    if (!guard) return;

    const messages = interpretMessages(req.body, guard);
    let output = '';
    let usage = null;
    try {
        const response = await callUpstream({
            apiBase: API_CONFIG.apiBase,
            apiKey: API_CONFIG.apiKey,
            payload: {
                model: API_CONFIG.model,
                messages,
                temperature: 0.7,
                max_tokens: guard.deep.deep ? 100000 : 16000,
                stream: true,
                ...thinkingParams(guard.ident.tier, guard.deep.deep)
            }
        });

        if (!response.ok) {
            const errorText = await response.text();
            console.error('流式 API 请求失败:', response.status, errorText);
            return res.status(500).json({ error: `API 请求失败: ${response.status}` });
        }

        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.flushHeaders();
        if (guard.memory.count) res.write(`data: ${JSON.stringify({ memory: guard.memory.count })}\n\n`);

        let consuming = null;
        let unclearReading = false;
        const gate = createUnclearGate((unclear) => {
            if (unclear) {
                unclearReading = true;
                res.write(`data: ${JSON.stringify({ unclear: true })}\n\n`);
            } else {
                consuming = consumeQuota(guard);
            }
        });
        const emit = (text) => {
            if (text) res.write(`data: ${JSON.stringify({ content: text })}\n\n`);
        };

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
                const trimmedLine = line.trim();
                if (!trimmedLine || !trimmedLine.startsWith('data: ')) continue;

                const data = trimmedLine.slice(6);
                if (data === '[DONE]') {
                    emit(gate.flush());
                    res.write('data: [DONE]\n\n');
                    continue;
                }

                try {
                    const parsed = JSON.parse(data);
                    if (parsed.usage) usage = parsed.usage;
                    const content = parsed.choices?.[0]?.delta?.content;
                    if (content) {
                        output += content;
                        emit(gate.push(content));
                    }
                } catch (e) {
                    // 忽略不完整片段，等待下一次数据
                }
            }
        }

        if (buffer.trim().startsWith('data: ')) {
            const data = buffer.trim().slice(6);
            if (data !== '[DONE]') {
                try {
                    const parsed = JSON.parse(data);
                    if (parsed.usage) usage = parsed.usage;
                    const content = parsed.choices?.[0]?.delta?.content;
                    if (content) {
                        output += content;
                        emit(gate.push(content));
                    }
                } catch (e) {
                    // ignore
                }
            }
        }

        emit(gate.flush());
        res.write('data: [DONE]\n\n');
        await consuming;
        res.write(`data: ${JSON.stringify({ end: true })}\n\n`);
        const userId = guard.ident.user && guard.ident.user.id;
        if (userId && !normalizeFollowUp(req.body.followUp) && !unclearReading && output) {
            await account.prepareMemo(localAccountStores, {
                llm: companion.defaultLlm(20000),
                recordUsage: (info) => safeRecordUsage(localAnalyticsAdd, info)
            }, userId, { historyId: req.body.historyId, question: userQuestion, interpretation: output, deep: guard.deep.deep });
        }
        res.end();
        if (unclearReading) await logQuestion('reading_unclear');
        await safeRecordUsage(localAnalyticsAdd, { usage, messages, output });
    } catch (error) {
        console.error('流式解卦请求失败:', error);
        if (!res.headersSent) {
            return res.status(500).json({ error: error.message || '流式解卦失败' });
        }
        res.write(`data: ${JSON.stringify({ error: error.message || '流式解卦失败' })}\n\n`);
        res.end();
        await safeRecordUsage(localAnalyticsAdd, { usage, messages, output });
    }
});

// 启动服务器
app.listen(PORT, () => {
    console.log('==========================================');
    console.log('   周易六爻 · 铜钱占卜 - 服务已启动');
    console.log('==========================================');
    console.log(`   本地访问: http://localhost:${PORT}`);
    console.log(`   API 状态: ${API_CONFIG.apiKey ? '已配置' : '未配置'}`);
    console.log('==========================================');
});
