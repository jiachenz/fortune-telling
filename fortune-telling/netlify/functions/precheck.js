/**
 * 起卦前预检接口
 * POST /api/precheck
 * 逻辑见 ../lib/precheck.js
 */

exports.handler = async (event) => {
    const headers = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
    };

    if (event.httpMethod === 'OPTIONS') {
        return { statusCode: 204, headers };
    }
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method Not Allowed' }) };
    }

    let body;
    try {
        body = JSON.parse(event.body || '{}');
    } catch (e) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: '无效的请求数据' }) };
    }

    try {
        const { getStore, connectLambda } = require('@netlify/blobs');
        const quota = require('../lib/quota.js');
        const account = require('../lib/account.js');
        const { handlePrecheck } = require('../lib/precheck.js');

        connectLambda(event);
        const hdrs = event.headers || {};
        const result = await handlePrecheck({
            body,
            cookie: hdrs.cookie || hdrs.Cookie,
            ip: hdrs['x-nf-client-connection-ip'] || (hdrs['x-forwarded-for'] || '').split(',')[0].trim(),
            quotaStore: quota.blobsStore(getStore),
            accountStores: account.blobsStores(getStore),
            analyticsAdd: quota.blobsAnalyticsAdd(getStore),
            api: {
                apiBase: process.env.API_BASE || 'https://openrouter.ai/api/v1',
                apiKey: process.env.API_KEY,
                model: process.env.PRECHECK_MODEL_NAME || process.env.MODEL_NAME || 'stepfun/step-3.5-flash:free'
            }
        });
        return { statusCode: result.status, headers, body: JSON.stringify(result.body) };
    } catch (e) {
        console.error('预检接口异常，放行:', e.message);
        return { statusCode: 200, headers, body: JSON.stringify({ verdict: 'skip' }) };
    }
};
