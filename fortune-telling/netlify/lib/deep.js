/**
 * 深度解读准入（解卦接口共用）
 * ==========================================
 * body.mode === 'deep'：
 * - 首解：须登录且有深度次数；不占每日首解限额，确认不是模糊问题后才扣深度次数，并记下这一卦
 * - 追问：只有这一卦用过深度解读，才继续带纳甲盘；照常占追问限额，不扣深度次数
 */

const account = require('./account.js');
const { shanghaiDate } = require('./quota.js');

function castKeyOf(body) {
    return String((body && body.hexagramData && body.hexagramData.castAt) || '').slice(0, 40);
}

/**
 * @param {object} body 解卦请求体
 * @param {object} accountStores
 * @param {{ id: string }|null} user safeResolveQuotaUser 的结果
 * @param {string} followUpText
 * @param {(entries: Array<[string, number]>) => Promise<void>} [analyticsAdd] 扣次成功后记 deep_reading 计数
 * @returns {Promise<{ deep: boolean, first?: boolean, error?: { status: number, body: object }, charge?: () => Promise<void> }>}
 */
async function resolveDeep(body, accountStores, user, followUpText, analyticsAdd) {
    if (!body || body.mode !== 'deep') return { deep: false };
    const castKey = castKeyOf(body);
    try {
        if (followUpText) {
            return { deep: !!(user && await account.isDeepCast(accountStores, user.id, castKey)) };
        }
        if (!user) {
            return { deep: false, error: { status: 401, body: { error: '登录后可使用深度解读', deepRequired: true } } };
        }
        const status = await account.deepStatus(accountStores, user.id);
        if (!(status.total > 0)) {
            return {
                deep: false,
                error: { status: 402, body: { error: '深度解读次数已用完', deepRequired: true } }
            };
        }
        return {
            deep: true,
            first: true,
            charge: async () => {
                try {
                    await account.spendDeep(accountStores, user.id, castKey);
                    if (analyticsAdd) await analyticsAdd([['ev:deep_reading:total', 1], [`ev:deep_reading:${shanghaiDate()}`, 1]]);
                } catch (e) {
                    console.error('扣减深度解读次数失败:', e.message);
                }
            }
        };
    } catch (e) {
        console.error('深度解读准入检查失败:', e.message);
        return { deep: false, error: { status: 503, body: { error: '深度解读暂时不可用，请稍后再试' } } };
    }
}

module.exports = { resolveDeep };
