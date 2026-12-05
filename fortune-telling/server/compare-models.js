/**
 * 本地模型对比：同一卦、同一问题，分别用 .env 里的主模型（API_*）和 Gemini（GEMINI_*）解卦与预检
 * 用法（在 server 目录）：node compare-models.js ["你的问题"]
 * 解卦全文写到 server/compare-output/，终端只打印耗时、token 与预检结果
 */

const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.resolve(__dirname, '../../server/.env') });

const prompt = require('../js/prompt.js');
const { buildPrecheckMessages, parsePrecheck } = require('../netlify/lib/precheck.js');
require('../js/ganzhi.js');
const { GanzhiModule } = globalThis;

const MODELS = [
    { label: 'deepseek', apiBase: process.env.API_BASE, apiKey: process.env.API_KEY, model: process.env.MODEL_NAME },
    {
        label: 'deepseek-nothink',
        apiBase: process.env.API_BASE,
        apiKey: process.env.API_KEY,
        model: process.env.MODEL_NAME,
        extra: { thinking: { type: 'disabled' } }
    },
    { label: 'gemini', apiBase: process.env.GEMINI_API_BASE, apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL_NAME }
];

const QUESTION = process.argv[2] || '年底前要不要换工作？';
const PRECHECK_QUESTIONS = ['工作', '感情', '考研', '你好', '这次面试能否通过', '年底前要不要换工作'];

// 水雷屯，初爻动，变水地比；二进制自初爻向上，1 为阳
const MAIN_BINARY = '100010';
const CHANGED_BINARY = '000010';
const yaoResults = MAIN_BINARY.split('').map((b, i) => ({ type: b === '1' ? 'yang' : 'yin', moving: i === 0 }));
const hexagramData = {
    main: GanzhiModule.describeFromBinary({ name: '水雷屯', nature: '元亨利贞，勿用有攸往，利建侯。' }, MAIN_BINARY),
    changed: GanzhiModule.describeFromBinary({ name: '水地比', nature: '吉。原筮元永贞，无咎。不宁方来，后夫凶。' }, CHANGED_BINARY),
    hasMoving: true,
    movingPositions: [1],
    ganzhi: GanzhiModule.fromDate(new Date()),
    yaoResults
};

function post(m, payload) {
    return fetch(`${m.apiBase.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${m.apiKey}` },
        body: JSON.stringify(Object.assign({ model: m.model, temperature: 0.7 }, payload, m.extra))
    });
}

async function chat(m, messages, maxTokens) {
    const started = Date.now();
    const res = await post(m, { messages, max_tokens: maxTokens });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = await res.json();
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    return { seconds, content: data.choices?.[0]?.message?.content || '', usage: data.usage || {} };
}

// 流式请求，记录首个正文字符（不含思考内容）出现的时间
async function chatStream(m, messages, maxTokens) {
    const started = Date.now();
    const res = await post(m, { messages, max_tokens: maxTokens, stream: true, stream_options: { include_usage: true } });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let usage = {};
    let firstAt = null;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
            const data = line.trim().replace(/^data:\s*/, '');
            if (!data || data === '[DONE]') continue;
            try {
                const parsed = JSON.parse(data);
                if (parsed.usage) usage = parsed.usage;
                const delta = parsed.choices?.[0]?.delta?.content;
                if (delta) {
                    if (firstAt === null) firstAt = Date.now();
                    content += delta;
                }
            } catch (e) { /* 不完整片段 */ }
        }
    }
    const sec = (t) => ((t - started) / 1000).toFixed(1);
    return { seconds: sec(Date.now()), firstSeconds: firstAt ? sec(firstAt) : '?', content, usage };
}

async function main() {
    const ready = MODELS.filter((m) => {
        if (m.apiBase && m.apiKey && m.model) return true;
        console.log(`跳过 ${m.label}：.env 里缺少 API 地址、Key 或模型名`);
        return false;
    });
    if (!ready.length) return;

    const outDir = path.join(__dirname, 'compare-output');
    fs.mkdirSync(outDir, { recursive: true });
    console.log(`问题：${QUESTION}`);
    console.log(`卦盘：${hexagramData.main.name}（${hexagramData.main.trigramText}）→ ${hexagramData.changed.name}；${hexagramData.ganzhi.text}\n`);

    const readingMessages = [
        { role: 'system', content: prompt.buildSystemPrompt({}) },
        { role: 'user', content: prompt.buildUserPrompt(hexagramData, QUESTION, yaoResults, {}) }
    ];

    await Promise.all(ready.map(async (m) => {
        try {
            const r = await chatStream(m, readingMessages, 16000);
            const file = path.join(outDir, `${m.label}.md`);
            fs.writeFileSync(file, `<!-- ${m.model} · 首字 ${r.firstSeconds}s · 总 ${r.seconds}s · ${JSON.stringify(r.usage)} -->\n\n${r.content}\n`);
            const reasoning = r.usage.completion_tokens_details?.reasoning_tokens;
            console.log(`[解卦] ${m.label.padEnd(16)} 首字 ${r.firstSeconds}s  总 ${r.seconds}s  输入 ${r.usage.prompt_tokens ?? '?'} / 输出 ${r.usage.completion_tokens ?? '?'} token${reasoning ? `（思考 ${reasoning}）` : ''}  ${r.content.length} 字  → ${path.relative(process.cwd(), file)}`);
        } catch (e) {
            console.log(`[解卦] ${m.label.padEnd(16)} 失败：${e.message}`);
        }
    }));

    console.log('');
    for (const q of PRECHECK_QUESTIONS) {
        const cells = await Promise.all(ready.map(async (m) => {
            try {
                const r = await chat(m, buildPrecheckMessages(q), 2000);
                const parsed = parsePrecheck(r.content);
                if (!parsed) return `${m.label}: 无法解析 (${r.seconds}s)`;
                return `${m.label}: ${parsed.clear ? '清楚' : '模糊'} ${r.seconds}s「${parsed.message}」`;
            } catch (e) {
                return `${m.label}: 失败 ${e.message}`;
            }
        }));
        console.log(`[预检] ${q}\n    ${cells.join('\n    ')}`);
    }
}

main();
