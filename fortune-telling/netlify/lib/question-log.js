/**
 * 问题质量计数（Netlify Functions 与本地 server 共用）
 * ==========================================
 * 每次拦截 / 预检 / 解卦兜底只给 analytics 计数 +1：ev:question_<stage>:total 与 :YYYY-MM-DD
 * 不记录所问原文和模型回复
 */

const { shanghaiDate } = require('./quota.js');

const STAGES = [
    'local_reject',      // 前端规则拦截（不耗次数）
    'api_reject',        // 接口规则拦截（绕过前端或追问）
    'precheck_clear',    // 起卦前预检：所问清楚
    'precheck_unclear',  // 起卦前预检：所问模糊，请用户补充
    'precheck_error',    // 预检失败，放行
    'precheck_skip',     // 次数已用完或预检超出每日上限，不调模型直接放行
    'reading_unclear'    // 解卦时模型兜底判定所问不清
];

async function safeRecordQuestion(analyticsAdd, stage) {
    if (!STAGES.includes(stage)) return;
    try {
        const name = `question_${stage}`;
        await analyticsAdd([[`ev:${name}:total`, 1], [`ev:${name}:${shanghaiDate()}`, 1]]);
    } catch (e) {
        console.error('问题计数失败:', e.message);
    }
}

module.exports = { STAGES, safeRecordQuestion };
