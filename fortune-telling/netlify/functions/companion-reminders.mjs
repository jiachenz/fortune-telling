/**
 * 应期提醒邮件（定时任务）：每天北京时间 9 点给进入应期的年卡会员发提醒
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { getStore } = require('@netlify/blobs');
const account = require('../lib/account.js');
const quota = require('../lib/quota.js');
const { createPlainMailer } = require('../lib/mailer.js');

export default async () => {
    const analyticsAdd = quota.blobsAnalyticsAdd(getStore);
    const day = quota.shanghaiDate();
    const result = await account.runCompanionReminders(account.blobsStores(getStore), {
        sendMail: createPlainMailer({ allowConsole: false }),
        bump: (names) => analyticsAdd(names.flatMap((n) => [[`ev:${n}:total`, 1], [`ev:${n}:${day}`, 1]]))
    });
    console.log('应期提醒:', JSON.stringify(result));
};

export const config = {
    schedule: '0 1 * * *'
};
