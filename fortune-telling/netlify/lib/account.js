/**
 * 账号 / 权益 / 兑换码 / 邀请 / 卦历（Netlify Functions 与本地 server 共用）
 * ==========================================
 * 权益与支付解耦：会员只是 user.memberUntil，次数码只是 user.credits，
 * 以后接任何收款方式，只需在到账回调里调用 grant。
 *
 * 深度解读：user.deepCredits 为余额（注册赠送 / 兑换码 / 单买）；付费会员期内（planUntil）
 * 每月另有附送次数，年卡（单次开通 ≥ 360 天）多于月卡，先用附送再扣余额。邀请得来的会员天数不附送。
 *
 * stores：{ accounts, history }，每个都是
 *   { get(key), set(key, value), del(key), create(key, value) => boolean, list(prefix) => string[] }
 *
 * accounts 内的 key：
 *   u:<userId>          用户
 *   e:<emailHash>       邮箱 → userId
 *   r:<referralCode>    邀请码 → userId
 *   dv:<deviceHash>     设备首次注册的账号（邀请奖励防刷）
 *   s:<tokenHash>       会话
 *   o:<emailHash>       验证码
 *   c:<codeHash>        兑换码
 *   cl:<codeHash>       单次兑换码的占用标记
 *   ao:<outTradeNo>     爱发电订单处理记录（幂等）
 *   dc:<userId>:<cast>  已用深度解读的卦（同卦追问沿用纳甲盘）
 *   dg:<deviceHash>     已领过注册赠送深度解读的设备
 *   rl:<...>            频率限制计数
 * history 内的 key：
 *   hi:<userId>         卦历索引
 *   h:<userId>:<id>     单条卦历
 *   fu: / fq:           长期陪伴的回访列表与提醒队列，见 companion.js
 */

const crypto = require('crypto');
const quota = require('./quota.js');
const companion = require('./companion.js');

const DAY_MS = 86400000;
const SESSION_COOKIE = 'ft_sess';
const SESSION_MS = 30 * DAY_MS;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_PER_EMAIL_DAY = 10;
const OTP_PER_IP_DAY = 30;
const OTP_MAX_ATTEMPTS = 5;
const REDEEM_FAILS_PER_HOUR = 5;
const REFERRAL_DAYS = 3;
const REFERRAL_CAP_DAYS = 30;
const HISTORY_LIMIT = 200;
const HISTORY_MAX_BYTES = 200 * 1024;
const MEMO_PER_DAY = 40;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function sha(text) {
    return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function hmac(text) {
    return crypto.createHmac('sha256', process.env.AUTH_SECRET || 'fortune-auth').update(String(text)).digest('hex');
}

function randomFrom(alphabet, len) {
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[crypto.randomInt(alphabet.length)];
    return out;
}

function safeEqual(a, b) {
    const x = Buffer.from(String(a));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function ok(body) {
    return { status: 200, body: Object.assign({ ok: true }, body || {}) };
}

function fail(status, error, extra) {
    return { status, body: Object.assign({ ok: false, error }, extra || {}) };
}

// ------------------------------------------
// 邮箱 / 兑换码规范化
// ------------------------------------------

/**
 * address 用于发信与展示；canonical 用于判重（去掉 +tag，Gmail 去掉点）
 */
function normalizeEmail(raw) {
    const address = String(raw || '').trim().toLowerCase();
    if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(address)) return null;
    let [local, domain] = address.split('@');
    local = local.split('+')[0];
    if (domain === 'googlemail.com') domain = 'gmail.com';
    if (domain === 'gmail.com') local = local.replace(/\./g, '');
    if (!local) return null;
    return { address, canonical: `${local}@${domain}` };
}

function normalizeCode(raw) {
    const s = String(raw || '').toUpperCase().replace(/[\s-]/g, '');
    return /^[A-Z0-9]{4,32}$/.test(s) ? s : '';
}

function codeHash(normalized) {
    return sha(`redeem:${normalized}`).slice(0, 40);
}

function formatCode(normalized) {
    return `GUA-${normalized.slice(3, 7)}-${normalized.slice(7)}`;
}

function maskCode(normalized) {
    return `GUA-****-${normalized.slice(-4)}`;
}

function generateCode() {
    return `GUA${randomFrom(CODE_ALPHABET, 8)}`;
}

// ------------------------------------------
// Cookie / 会话
// ------------------------------------------

function parseCookies(header) {
    const out = {};
    String(header || '').split(';').forEach((part) => {
        const i = part.indexOf('=');
        if (i < 0) return;
        const k = part.slice(0, i).trim();
        if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
    });
    return out;
}

function sessionCookie(token, secure) {
    return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure ? '; Secure' : ''}`;
}

function clearSessionCookie(secure) {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

function sessionToken(cookieHeader) {
    const token = parseCookies(cookieHeader)[SESSION_COOKIE];
    return token && token.length <= 64 ? token : '';
}

async function loadUser(stores, id) {
    return id ? stores.accounts.get(`u:${id}`) : null;
}

async function saveUser(stores, user) {
    await stores.accounts.set(`u:${user.id}`, user);
}

async function resolveUser(stores, cookieHeader) {
    const token = sessionToken(cookieHeader);
    if (!token) return null;
    const sess = await stores.accounts.get(`s:${sha(token)}`);
    if (!sess || sess.exp < Date.now()) return null;
    return loadUser(stores, sess.u);
}

function isMember(user, now) {
    return !!(user && user.memberUntil && user.memberUntil > (now || Date.now()));
}

function tierOf(user) {
    if (!user) return 'anon';
    return isMember(user) ? 'member' : 'user';
}

/**
 * 解卦接口用：拿到 { id, tier, credits }，任何异常都按匿名处理
 */
async function safeResolveQuotaUser(stores, cookieHeader) {
    try {
        const user = await resolveUser(stores, cookieHeader);
        return user ? { id: user.id, tier: tierOf(user), credits: user.credits || 0 } : null;
    } catch (e) {
        console.error('会话解析失败，按匿名处理:', e.message);
        return null;
    }
}

async function spendCredit(stores, userId) {
    const user = await loadUser(stores, userId);
    if (!user || !(user.credits > 0)) return;
    user.credits -= 1;
    await saveUser(stores, user);
}

function addMemberDays(user, days, now) {
    const base = Math.max(now || Date.now(), user.memberUntil || 0);
    user.memberUntil = base + days * DAY_MS;
}

// 一次开通满这么多天才算月卡 / 年卡，享每月深度解读附送；更短的体验码只给会员的解卦与追问次数
const PLAN_MIN_DAYS = 30;

// 付费开通（兑换码 / 购买 / 后台）
function grantMembership(user, days, now) {
    const t = now || Date.now();
    const planActive = user.planUntil > t && isMember(user, t);
    addMemberDays(user, days, t);
    if (days < PLAN_MIN_DAYS) return;
    user.planUntil = user.memberUntil;
    if (days >= 360) user.memberPlan = 'year';
    else if (!planActive || !user.memberPlan) user.memberPlan = 'month';
}

// 免费 / 体验会员（只有天数、没有月卡年卡）/ 月卡 / 年卡
function membershipLabel(user, now) {
    const t = now || Date.now();
    if (!isMember(user, t)) return '免费';
    const paid = user.planUntil > t;
    if (paid && user.memberPlan === 'year') return '年卡';
    if (paid && user.memberPlan === 'month') return '月卡';
    return '体验会员';
}

// ------------------------------------------
// 深度解读次数
// ------------------------------------------

function deepConfig() {
    return {
        signupGift: quota.intFromEnv('DEEP_SIGNUP_GIFT', 1),
        monthly: quota.intFromEnv('DEEP_PER_MONTH_MEMBER', 4),
        yearly: quota.intFromEnv('DEEP_PER_MONTH_YEARLY', 8)
    };
}

function shanghaiMonth() {
    return quota.shanghaiDate().slice(0, 7);
}

function deepState(user, now) {
    const t = now || Date.now();
    const cfg = deepConfig();
    const paid = user.planUntil > t && isMember(user, t);
    const allowance = paid ? (user.memberPlan === 'year' ? cfg.yearly : cfg.monthly) : 0;
    const used = user.deepMonth === shanghaiMonth() ? (user.deepMonthUsed || 0) : 0;
    const monthlyLeft = Math.max(0, allowance - used);
    const credits = user.deepCredits || 0;
    const free = Math.min(user.deepGiftLeft || 0, credits);
    return { monthlyAllowance: allowance, monthlyLeft, credits, free, total: monthlyLeft + credits };
}

// 每个账号、每台设备各只送一次（防换邮箱刷）；老账号在下次登录或打开「我的」时补发。调用方负责保存 user
async function applyDeepGift(stores, user, deviceId) {
    const gift = deepConfig().signupGift;
    if (user.deepGift || !(gift > 0) || !deviceId) return false;
    user.deepGift = true;
    if (!(await stores.accounts.create(`dg:${sha(deviceId).slice(0, 32)}`, { u: user.id, at: Date.now() }))) return false;
    user.deepCredits = (user.deepCredits || 0) + gift;
    user.deepGiftLeft = gift;
    return true;
}

function deepCastKey(userId, castKey) {
    return `dc:${userId}:${sha(castKey).slice(0, 16)}`;
}

async function deepStatus(stores, userId) {
    const user = await loadUser(stores, userId);
    return user ? deepState(user) : { monthlyAllowance: 0, monthlyLeft: 0, credits: 0, total: 0 };
}

async function spendDeep(stores, userId, castKey) {
    const user = await loadUser(stores, userId);
    if (!user) return;
    const s = deepState(user);
    if (s.monthlyLeft > 0) {
        const month = shanghaiMonth();
        if (user.deepMonth !== month) {
            user.deepMonth = month;
            user.deepMonthUsed = 0;
        }
        user.deepMonthUsed += 1;
    } else if (s.credits > 0) {
        user.deepCredits -= 1;
        if (user.deepGiftLeft > 0) user.deepGiftLeft -= 1;
    }
    await saveUser(stores, user);
    if (castKey) await stores.accounts.set(deepCastKey(userId, castKey), { at: Date.now() });
}

async function isDeepCast(stores, userId, castKey) {
    return !!(castKey && await stores.accounts.get(deepCastKey(userId, castKey)));
}

function publicProfile(user, limits, usage) {
    return {
        loggedIn: true,
        email: user.email,
        tier: tierOf(user),
        memberUntil: isMember(user) ? user.memberUntil : null,
        credits: user.credits || 0,
        memberPlan: isMember(user) && user.planUntil > Date.now() ? user.memberPlan || 'month' : null,
        deep: deepState(user),
        referralCode: user.referralCode,
        referralCount: user.referralCount || 0,
        referralDays: user.referralDays || 0,
        referralDaysCap: REFERRAL_CAP_DAYS,
        referralDaysEach: REFERRAL_DAYS,
        limits,
        usage
    };
}

// ------------------------------------------
// 频率限制
// ------------------------------------------

async function hitLimit(stores, key, max) {
    const rec = await stores.accounts.get(key);
    return !!(rec && rec.n >= max);
}

async function bumpLimit(stores, key) {
    const rec = (await stores.accounts.get(key)) || { n: 0 };
    rec.n += 1;
    await stores.accounts.set(key, rec);
}

// ------------------------------------------
// 动作
// ------------------------------------------

async function requestCode(req, stores, deps) {
    const email = normalizeEmail(req.body.email);
    if (!email) return fail(400, '请输入正确的邮箱地址');

    const now = Date.now();
    const day = quota.shanghaiDate();
    const otpKey = `o:${hmac(email.canonical).slice(0, 32)}`;
    const rec = await stores.accounts.get(otpKey);

    if (rec && now - rec.sentAt < OTP_COOLDOWN_MS) {
        const wait = Math.ceil((OTP_COOLDOWN_MS - (now - rec.sentAt)) / 1000);
        return fail(429, `发送太频繁，请 ${wait} 秒后再试`, { retryAfter: wait });
    }
    const sentToday = rec && rec.day === day ? rec.sentToday : 0;
    if (sentToday >= OTP_PER_EMAIL_DAY) return fail(429, '这个邮箱今天收取验证码的次数太多，请明天再试');

    const ipKey = req.ip ? `rl:otp:${day}:${quota.hashIp(req.ip)}` : null;
    if (ipKey && await hitLimit(stores, ipKey, OTP_PER_IP_DAY)) {
        return fail(429, '当前网络今天发送的验证码太多，请明天再试');
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    try {
        await deps.sendMail({ to: email.address, code });
    } catch (e) {
        console.error('验证码发送失败:', e.message);
        return fail(502, '验证码发送失败，请稍后再试');
    }

    await stores.accounts.set(otpKey, {
        codeHash: hmac(`${email.canonical}:${code}`),
        exp: now + OTP_TTL_MS,
        attempts: 0,
        sentAt: now,
        day,
        sentToday: sentToday + 1
    });
    if (ipKey) await bumpLimit(stores, ipKey);
    return ok({ cooldown: OTP_COOLDOWN_MS / 1000 });
}

async function applyReferral(stores, user, rawCode, deviceId, now) {
    const code = normalizeCode(rawCode);
    if (!code) return false;
    const ref = await stores.accounts.get(`r:${code}`);
    const inviter = ref && await loadUser(stores, ref.id);
    if (!inviter || inviter.id === user.id) return false;
    if (deviceId && await stores.accounts.get(`dv:${sha(deviceId).slice(0, 32)}`)) return false;

    addMemberDays(user, REFERRAL_DAYS, now);
    user.referredBy = inviter.id;

    inviter.referralCount = (inviter.referralCount || 0) + 1;
    if ((inviter.referralDays || 0) + REFERRAL_DAYS <= REFERRAL_CAP_DAYS) {
        addMemberDays(inviter, REFERRAL_DAYS, now);
        inviter.referralDays = (inviter.referralDays || 0) + REFERRAL_DAYS;
    }
    await saveUser(stores, inviter);
    return true;
}

async function createUser(stores, email, now) {
    let referralCode = '';
    for (let i = 0; i < 5 && !referralCode; i++) {
        const candidate = randomFrom(CODE_ALPHABET, 6);
        if (!(await stores.accounts.get(`r:${candidate}`))) referralCode = candidate;
    }
    const user = {
        id: crypto.randomBytes(9).toString('base64url'),
        email: email.address,
        createdAt: now,
        memberUntil: null,
        credits: 0,
        referralCode,
        referralCount: 0,
        referralDays: 0,
        redeemed: []
    };
    await stores.accounts.set(`e:${hmac(email.canonical).slice(0, 32)}`, { id: user.id });
    if (referralCode) await stores.accounts.set(`r:${referralCode}`, { id: user.id });
    return user;
}

async function verifyCode(req, stores, deps) {
    const email = normalizeEmail(req.body.email);
    if (!email) return fail(400, '请输入正确的邮箱地址');
    const code = String(req.body.code || '').trim();
    if (!/^\d{6}$/.test(code)) return fail(400, '请输入 6 位数字验证码');

    const now = Date.now();
    const emailKey = hmac(email.canonical).slice(0, 32);
    const otpKey = `o:${emailKey}`;
    const rec = await stores.accounts.get(otpKey);
    if (!rec || rec.exp < now) return fail(400, '验证码已过期，请重新获取');
    if (rec.attempts >= OTP_MAX_ATTEMPTS) return fail(400, '尝试次数过多，请重新获取验证码');

    if (!safeEqual(hmac(`${email.canonical}:${code}`), rec.codeHash)) {
        rec.attempts += 1;
        await stores.accounts.set(otpKey, rec);
        const left = OTP_MAX_ATTEMPTS - rec.attempts;
        return fail(400, left > 0 ? `验证码不正确，还可再试 ${left} 次` : '尝试次数过多，请重新获取验证码');
    }
    await stores.accounts.del(otpKey);

    const ref = await stores.accounts.get(`e:${emailKey}`);
    let user = ref && await loadUser(stores, ref.id);
    const isNew = !user;
    let referred = false;
    if (isNew) {
        user = await createUser(stores, email, now);
        referred = await applyReferral(stores, user, req.body.referral, req.deviceId, now);
        if (req.deviceId) await stores.accounts.create(`dv:${sha(req.deviceId).slice(0, 32)}`, { id: user.id });
        if (deps.bump) await deps.bump(['signup', referred ? 'referral_signup' : null].filter(Boolean));
    }
    const deepGift = await applyDeepGift(stores, user, req.deviceId);
    user.lastLoginAt = now;
    await saveUser(stores, user);

    const token = crypto.randomBytes(32).toString('base64url');
    await stores.accounts.set(`s:${sha(token)}`, { u: user.id, exp: now + SESSION_MS });
    return Object.assign(ok({ isNew, referred, deepGift }), { cookie: sessionCookie(token, req.secure) });
}

async function logout(req, stores) {
    const token = sessionToken(req.cookie);
    if (token) await stores.accounts.del(`s:${sha(token)}`);
    return Object.assign(ok(), { cookie: clearSessionCookie(req.secure) });
}

async function me(req, stores, deps, user) {
    const tier = tierOf(user);
    const limits = quota.getLimits(tier);
    let usage = null;
    if (deps.quotaStore) {
        try {
            const ident = quota.buildIdentity({
                deviceId: req.deviceId,
                user: user ? { id: user.id, tier } : null
            });
            usage = await quota.usageToday(deps.quotaStore, ident);
        } catch (e) {
            usage = null;
        }
    }
    if (!user) return ok({ loggedIn: false, tier, limits, usage, deepSignupGift: deepConfig().signupGift });
    if (await applyDeepGift(stores, user, req.deviceId)) await saveUser(stores, user);
    return ok(Object.assign(publicProfile(user, limits, usage), {
        companion: { level: companionLevel(user), settings: companionSettings(user) }
    }));
}

async function redeem(req, stores, deps, user) {
    const now = Date.now();
    const hourKey = `rl:rd:${user.id}:${Math.floor(now / 3600000)}`;
    if (await hitLimit(stores, hourKey, REDEEM_FAILS_PER_HOUR)) {
        return fail(429, '输错次数太多，请一小时后再试');
    }
    const invalid = async (msg) => {
        await bumpLimit(stores, hourKey);
        return fail(400, msg);
    };

    const norm = normalizeCode(req.body.code);
    if (!norm) return invalid('兑换码格式不正确');
    const hash = codeHash(norm);
    const code = await stores.accounts.get(`c:${hash}`);
    if (!code || code.disabled) return invalid('兑换码无效或已作废');
    if (code.expiresAt && now > code.expiresAt) return fail(400, '兑换码已过期');
    user.redeemed = user.redeemed || [];
    if (user.redeemed.includes(hash)) return fail(400, '你已经用过这个兑换码了');

    if (code.maxUses === 1) {
        const claimed = await stores.accounts.create(`cl:${hash}`, { u: user.id, at: now });
        if (!claimed) return fail(400, '兑换码已被使用');
        code.usedBy = user.id;
    } else if (code.uses >= code.maxUses) {
        return fail(400, '兑换码已被领完');
    }
    code.uses = (code.uses || 0) + 1;
    code.lastUsedAt = now;
    const redeemer = { email: user.email, at: now };
    if (code.maxUses === 1) code.redeemer = redeemer;
    else code.redeemers = (code.redeemers || []).concat(redeemer).slice(-200);
    await stores.accounts.set(`c:${hash}`, code);

    let message;
    if (code.type === 'days') {
        grantMembership(user, code.amount, now);
        message = `已开通 ${code.amount} 天会员`;
    } else if (code.type === 'deep') {
        user.deepCredits = (user.deepCredits || 0) + code.amount;
        message = `已到账 ${code.amount} 次深度解读`;
    } else {
        user.credits = (user.credits || 0) + code.amount;
        message = `已到账 ${code.amount} 次 AI 解卦`;
    }
    user.redeemed.push(hash);
    if (user.redeemed.length > 200) user.redeemed = user.redeemed.slice(-200);
    await saveUser(stores, user);
    if (deps.bump) await deps.bump(['redeem']);
    return ok({ message, memberUntil: isMember(user) ? user.memberUntil : null, credits: user.credits || 0, deep: deepState(user) });
}

// ------------------------------------------
// 卦历
// ------------------------------------------

function historySummary(item) {
    const hex = item.hexagramData || {};
    const m = item.memo;
    return {
        id: item.id,
        ts: item.ts,
        question: String(item.question || '').slice(0, 80),
        main: (hex.main && hex.main.name) || '',
        changed: (hex.changed && hex.changed.name) || '',
        followups: (item.followups || []).length,
        memo: m ? { topic: m.topic, matter: m.matter, verdict: m.verdict, label: m.label, outcome: m.outcome, note: m.note } : undefined
    };
}

async function historySave(req, stores, deps, user) {
    const raw = req.body.item || {};
    const id = quota.cleanId(raw.id, 40);
    if (!id || !raw.hexagramData || !raw.question) return fail(400, '缺少必要参数');
    const followups = Array.isArray(raw.followups) ? raw.followups.slice(0, 20).map((f) => ({
        q: String((f && f.q) || '').slice(0, 500),
        a: String((f && f.a) || '').slice(0, 20000)
    })) : [];
    const item = {
        id,
        ts: Number(raw.ts) || Date.now(),
        question: String(raw.question).slice(0, 500),
        hexagramData: raw.hexagramData,
        interpretation: String(raw.interpretation || '').slice(0, 40000),
        followups
    };
    if (Buffer.byteLength(JSON.stringify(item)) > HISTORY_MAX_BYTES) return fail(413, '内容过长，未能保存');

    const prev = await stores.history.get(`h:${user.id}:${id}`);
    if (prev && prev.memo) item.memo = prev.memo;
    await writeHistoryItem(stores, user.id, item);
    return ok({ id });
}

async function writeHistoryItem(stores, userId, item) {
    await stores.history.set(`h:${userId}:${item.id}`, item);
    const indexKey = `hi:${userId}`;
    const index = ((await stores.history.get(indexKey)) || []).filter((s) => s.id !== item.id);
    index.unshift(historySummary(item));
    index.sort((a, b) => b.ts - a.ts);
    const dropped = index.splice(HISTORY_LIMIT);
    await stores.history.set(indexKey, index);
    await Promise.all(dropped.map((s) => stores.history.del(`h:${userId}:${s.id}`)));
}

async function historyList(req, stores, deps, user) {
    return ok({ items: (await stores.history.get(`hi:${user.id}`)) || [] });
}

async function historyGet(req, stores, deps, user) {
    const id = quota.cleanId(req.body.id, 40);
    const item = id && await stores.history.get(`h:${user.id}:${id}`);
    if (!item) return fail(404, '这条卦历不存在');
    return ok({ item });
}

async function historyDelete(req, stores, deps, user) {
    const id = quota.cleanId(req.body.id, 40);
    if (!id) return fail(400, '缺少必要参数');
    const indexKey = `hi:${user.id}`;
    const index = ((await stores.history.get(indexKey)) || []).filter((s) => s.id !== id);
    await stores.history.set(indexKey, index);
    await stores.history.del(`h:${user.id}:${id}`);
    await stores.history.del(pendingMemoKey(user.id, id));
    await companion.removeFollowup(stores.history, user.id, id);
    return ok();
}

// ------------------------------------------
// 长期陪伴：会员有卦缘摘要与站内回访；年卡另有过往卦缘记忆与应期邮件提醒
// ------------------------------------------

function companionLevel(user, now) {
    const t = now || Date.now();
    if (!isMember(user, t)) return null;
    return user.planUntil > t && user.memberPlan === 'year' ? 'year' : 'member';
}

function companionSettings(user) {
    const c = (user && user.companion) || {};
    return { memory: c.memory !== false, mail: c.mail !== false };
}

async function extractMemoLimited(stores, deps, userId, item) {
    const limitKey = `rl:memo:${userId}:${quota.shanghaiDate()}`;
    if (!deps.llm || !item.interpretation || await hitLimit(stores, limitKey, MEMO_PER_DAY)) return null;
    await bumpLimit(stores, limitKey);
    let result;
    try {
        result = await companion.extractMemo(item, deps.llm);
    } catch (e) {
        console.error('卦缘摘要失败:', e.message);
        return null;
    }
    if (deps.recordUsage) await deps.recordUsage({ usage: result.usage, messages: result.messages, output: result.text });
    return result.memo;
}

const pendingMemoKey = (userId, id) => `pm:${userId}:${id}`;

/**
 * 解卦流写完正文后顺带提炼卦缘，暂存到 pm: 等 historyMemo 取用，避开账号函数的同步超时；失败静默
 * @param {{ historyId: string, question: string, interpretation: string, deep: boolean }} input
 */
async function prepareMemo(stores, deps, userId, input) {
    try {
        const id = quota.cleanId(input.historyId, 40);
        if (!id || !companionLevel(await loadUser(stores, userId))) return false;
        const question = String(input.question || '').slice(0, 500);
        const memo = await extractMemoLimited(stores, deps, userId, {
            question,
            interpretation: input.interpretation
        }) || companion.fallbackMemo(question);
        if (!memo) return false;
        await stores.history.set(pendingMemoKey(userId, id), { memo, mode: input.deep ? 'deep' : 'basic', at: Date.now() });
        return true;
    } catch (e) {
        console.error('预提炼卦缘失败:', e.message);
        return false;
    }
}

// 前端保存卦历后调用：优先取解卦流暂存的卦缘，没有再现场提炼；同一卦改用深度解读后会重新提炼
async function historyMemo(req, stores, deps, user) {
    const level = companionLevel(user);
    if (!level) return ok({ level: null });
    const id = quota.cleanId(req.body.id, 40);
    const item = id && await stores.history.get(`h:${user.id}:${id}`);
    if (!item) return fail(404, '这条卦历不存在');

    const deep = !!(item.hexagramData && item.hexagramData.readingMode === 'deep');
    if (!item.memo || (deep && item.memo.mode !== 'deep')) {
        const mode = deep ? 'deep' : 'basic';
        const pending = await stores.history.get(pendingMemoKey(user.id, id));
        if (pending) await stores.history.del(pendingMemoKey(user.id, id));
        const memo = pending && pending.mode === mode
            ? pending.memo
            : (await extractMemoLimited(stores, deps, user.id, item) || companion.fallbackMemo(item.question));
        if (!memo) return ok({ level, memo: null });

        const plan = companion.planFollowup(memo, item.ts);
        item.memo = Object.assign(memo, { label: plan.label, mode });
        await writeHistoryItem(stores, user.id, item);
        await companion.upsertFollowup(stores.history, user.id, {
            id: item.id,
            ts: item.ts,
            matter: item.memo.matter,
            label: plan.label,
            from: plan.from,
            to: plan.to,
            remindAt: plan.remindAt,
            due: plan.due,
            status: 'pending'
        }, level === 'year');
        if (deps.bump) await deps.bump(['companion_memo']);
    }

    const f = (await companion.loadFollowups(stores.history, user.id)).find((x) => x.id === item.id);
    const settings = companionSettings(user);
    return ok({
        level,
        memo: item.memo,
        followup: f && f.status === 'pending' ? { label: f.label, due: f.due, mail: level === 'year' && settings.mail && !!f.remindAt } : null
    });
}

// 到期的回访卡：会员过期后仍可回答之前留下的回访
async function companionState(req, stores, deps, user) {
    const now = Date.now();
    const list = await companion.loadFollowups(stores.history, user.id);
    const due = list.filter((f) => f.status === 'pending' && f.due <= now)
        .sort((a, b) => a.due - b.due)
        .slice(0, 3)
        .map(companion.publicFollowup);
    const tally = { hit: 0, partial: 0, miss: 0 };
    list.forEach((f) => { if (f.status === 'done' && tally[f.outcome] != null) tally[f.outcome] += 1; });
    return ok({
        level: companionLevel(user),
        settings: companionSettings(user),
        due,
        pending: list.filter((f) => f.status === 'pending').length,
        tally
    });
}

async function companionAnswer(req, stores, deps, user) {
    const id = quota.cleanId(req.body.id, 40);
    const outcome = req.body.outcome;
    if (!id || !['hit', 'partial', 'miss', 'later'].includes(outcome)) return fail(400, '缺少必要参数');
    const f = await companion.answerFollowup(stores.history, user.id, id, outcome, req.body.note);
    if (!f) return fail(404, '这条回访已经处理过了');
    if (f.status === 'done') {
        const item = await stores.history.get(`h:${user.id}:${id}`);
        if (item && item.memo) {
            item.memo.outcome = f.outcome;
            item.memo.note = f.note;
            await writeHistoryItem(stores, user.id, item);
        }
    }
    if (deps.bump) await deps.bump([`followup_${outcome}`]);
    return ok({ status: f.status });
}

async function companionSave(req, stores, deps, user) {
    const cur = companionSettings(user);
    const b = req.body;
    user.companion = {
        memory: typeof b.memory === 'boolean' ? b.memory : cur.memory,
        mail: typeof b.mail === 'boolean' ? b.mail : cur.mail
    };
    await saveUser(stores, user);
    return ok({ settings: companionSettings(user) });
}

/**
 * 首解时写进提示词的过往卦缘；仅年卡且未关闭记忆，返回 { text, count }
 */
async function companionMemory(stores, userId) {
    try {
        const user = await loadUser(stores, userId);
        if (companionLevel(user) !== 'year' || !companionSettings(user).memory) return { text: '', count: 0 };
        const lines = companion.memoryLines((await stores.history.get(`hi:${userId}`)) || []);
        return { text: companion.memoryBlock(lines), count: lines.length };
    } catch (e) {
        console.error('读取过往卦缘失败:', e.message);
        return { text: '', count: 0 };
    }
}

/**
 * 每天定时发应期提醒邮件：处理发送日不晚于今天的 fq: 记录，发完即删
 * @param {{ sendMail: (msg: { to, subject, text, html }) => Promise<void>, bump?: Function }} deps
 */
async function runCompanionReminders(stores, deps, now) {
    const t = now || Date.now();
    const today = quota.shanghaiDate(new Date(t));
    const keys = (await stores.history.list('fq:')).filter((k) => k.slice(3, 13) <= today);
    let sent = 0;
    for (const key of keys) {
        try {
            const rec = await stores.history.get(key);
            const user = rec && await loadUser(stores, rec.u);
            const list = user ? await companion.loadFollowups(stores.history, user.id) : [];
            const f = list.find((x) => x.id === rec.id);
            const current = f && f.remindAt && quota.shanghaiDate(new Date(f.remindAt)) === key.slice(3, 13);
            if (user && current && f.status === 'pending' && !f.mailedAt &&
                companionLevel(user, t) === 'year' && companionSettings(user).mail) {
                await deps.sendMail(Object.assign({ to: user.email }, companion.reminderEmail(f)));
                f.mailedAt = t;
                await companion.upsertFollowup(stores.history, user.id, f, false);
                sent += 1;
            }
            await stores.history.del(key);
        } catch (e) {
            console.error('应期提醒发送失败:', key, e.message);
        }
    }
    if (sent && deps.bump) await deps.bump(Array(sent).fill('reminder_mail'));
    return { processed: keys.length, sent };
}

const PUBLIC_ACTIONS = { requestCode, verifyCode, logout };
const USER_ACTIONS = {
    redeem, historySave, historyList, historyGet, historyDelete,
    historyMemo, companionState, companionAnswer, companionSave
};

/**
 * @param {{ action: string, body: object, cookie: string, ip: string, deviceId: string, secure: boolean }} req
 * @param {{ sendMail: Function, quotaStore?: object, bump?: (names: string[]) => Promise<void> }} deps
 * @returns {Promise<{ status: number, body: object, cookie?: string }>}
 */
async function handle(req, stores, deps) {
    req.body = req.body || {};
    req.deviceId = quota.cleanId(req.deviceId, 64);
    const action = req.action;
    try {
        if (PUBLIC_ACTIONS[action]) return await PUBLIC_ACTIONS[action](req, stores, deps);
        const user = await resolveUser(stores, req.cookie);
        if (action === 'me') return await me(req, stores, deps, user);
        if (USER_ACTIONS[action]) {
            if (!user) return fail(401, '请先登录');
            return await USER_ACTIONS[action](req, stores, deps, user);
        }
        return fail(400, '未知操作');
    } catch (e) {
        console.error(`账号接口 ${action} 失败:`, e);
        return fail(500, '服务暂时不可用，请稍后再试');
    }
}

// ------------------------------------------
// 管理后台
// ------------------------------------------

function parseDeadline(value) {
    if (!value) return null;
    const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    // 截止日当天北京时间 23:59:59 之前可兑换
    return Date.UTC(+m[1], +m[2] - 1, +m[3], 15, 59, 59);
}

async function adminGenerate(req, stores) {
    const b = req.body;
    const type = ['credits', 'deep'].includes(b.type) ? b.type : 'days';
    const amount = parseInt(b.amount, 10);
    if (!(amount > 0 && amount <= 3650)) return fail(400, '数量需在 1～3650 之间');
    const batch = String(b.batch || '').trim().slice(0, 40) || '未命名批次';
    const batchId = randomFrom(CODE_ALPHABET, 8);
    const expiresAt = parseDeadline(b.expiresAt);
    const now = Date.now();
    const base = { type, amount, batch, batchId, createdAt: now, expiresAt, disabled: false, uses: 0 };

    if (b.campaignCode) {
        const norm = normalizeCode(b.campaignCode);
        if (!norm) return fail(400, '活动码只能用 4～32 位字母或数字');
        const maxUses = parseInt(b.maxUses, 10);
        if (!(maxUses > 0 && maxUses <= 100000)) return fail(400, '可用人数需在 1～100000 之间');
        const hash = codeHash(norm);
        if (await stores.accounts.get(`c:${hash}`)) return fail(400, '这个活动码已经存在');
        await stores.accounts.set(`c:${hash}`, Object.assign({}, base, { maxUses, campaign: true, display: norm }));
        return ok({ batchId, codes: [norm] });
    }

    const count = parseInt(b.count, 10);
    if (!(count > 0 && count <= 500)) return fail(400, '单批数量需在 1～500 之间');
    const codes = [];
    for (let i = 0; i < count; i++) {
        const norm = generateCode();
        await stores.accounts.set(`c:${codeHash(norm)}`, Object.assign({}, base, {
            maxUses: 1,
            campaign: false,
            display: maskCode(norm)
        }));
        codes.push(formatCode(norm));
    }
    return ok({ batchId, codes });
}

async function adminList(req, stores) {
    const keys = await stores.accounts.list('c:');
    const batches = {};
    for (const key of keys) {
        const c = await stores.accounts.get(key);
        if (!c) continue;
        const b = batches[c.batchId] || (batches[c.batchId] = {
            batchId: c.batchId,
            batch: c.batch,
            type: c.type,
            amount: c.amount,
            campaign: !!c.campaign,
            display: c.campaign ? c.display : '',
            createdAt: c.createdAt,
            expiresAt: c.expiresAt,
            codes: 0,
            capacity: 0,
            used: 0,
            disabled: 0
        });
        b.codes += 1;
        b.capacity += c.maxUses || 1;
        b.used += c.uses || 0;
        if (c.disabled) b.disabled += 1;
    }
    return ok({ batches: Object.values(batches).sort((a, b) => b.createdAt - a.createdAt) });
}

async function adminDisable(req, stores) {
    const { batchId, code } = req.body;
    let changed = 0;
    if (code) {
        const norm = normalizeCode(code);
        const key = norm && `c:${codeHash(norm)}`;
        const c = key && await stores.accounts.get(key);
        if (!c) return fail(404, '找不到这个兑换码');
        c.disabled = true;
        await stores.accounts.set(key, c);
        return ok({ changed: 1 });
    }
    if (!batchId) return fail(400, '缺少批次或兑换码');
    for (const key of await stores.accounts.list('c:')) {
        const c = await stores.accounts.get(key);
        if (c && c.batchId === batchId && !c.disabled) {
            c.disabled = true;
            await stores.accounts.set(key, c);
            changed += 1;
        }
    }
    return ok({ changed });
}

async function findUserByEmail(stores, raw) {
    const email = normalizeEmail(raw);
    if (!email) return null;
    const ref = await stores.accounts.get(`e:${hmac(email.canonical).slice(0, 32)}`);
    return ref ? loadUser(stores, ref.id) : null;
}

function adminUserView(user) {
    return {
        email: user.email,
        createdAt: user.createdAt,
        lastLoginAt: user.lastLoginAt || null,
        tier: tierOf(user),
        memberUntil: user.memberUntil || null,
        memberPlan: user.memberPlan || null,
        membership: membershipLabel(user),
        credits: user.credits || 0,
        deep: deepState(user),
        referralCount: user.referralCount || 0,
        referralDays: user.referralDays || 0
    };
}

async function adminGrant(req, stores) {
    const user = await findUserByEmail(stores, req.body.email);
    if (!user) return fail(404, '该邮箱尚未注册');
    const plan = ['month', 'year'].includes(req.body.plan) ? req.body.plan : '';
    let days = parseInt(req.body.days, 10) || 0;
    const credits = parseInt(req.body.credits, 10) || 0;
    const deep = parseInt(req.body.deep, 10) || 0;
    if (days < 0 || credits < 0 || deep < 0 || (!days && !credits && !deep && !plan)) return fail(400, '请填写要开通的天数或次数');
    if (plan && !days && !isMember(user)) days = plan === 'year' ? 365 : 30;
    if (days && plan) addMemberDays(user, days);
    else if (days) grantMembership(user, days);
    if (plan) {
        if (!isMember(user)) return fail(400, '还不是会员，请填写开通天数');
        user.memberPlan = plan;
        user.planUntil = user.memberUntil;
    }
    if (credits) user.credits = (user.credits || 0) + credits;
    if (deep) user.deepCredits = (user.deepCredits || 0) + deep;
    await saveUser(stores, user);
    return ok({ user: adminUserView(user) });
}

async function adminUser(req, stores) {
    const user = await findUserByEmail(stores, req.body.email);
    if (!user) return fail(404, '该邮箱尚未注册');
    const index = (await stores.history.get(`hi:${user.id}`)) || [];
    const casts = index
        .map((s) => ({ ts: s.ts, followups: s.followups || 0 }))
        .sort((a, b) => b.ts - a.ts);
    return ok({ user: adminUserView(user), casts });
}

// 注册用户一览：只含邮箱、注册时间与深度解读用量，不含任何所问内容
async function adminUsers(req, stores) {
    const keys = await stores.accounts.list('u:');
    const users = [];
    for (const key of keys) {
        const u = await stores.accounts.get(key);
        if (!u || !u.email) continue;
        const gifted = u.deepGift ? (deepConfig().signupGift || 0) : 0;
        const giftLeft = u.deepGiftLeft || 0;
        const index = (await stores.history.get(`hi:${u.id}`)) || [];
        const now = Date.now();
        const casts7 = index.filter((s) => s.ts >= now - 7 * DAY_MS).length;
        const casts30 = index.filter((s) => s.ts >= now - 30 * DAY_MS).length;
        const lastCastAt = index.reduce((m, s) => Math.max(m, s.ts || 0), 0) || null;
        const activity = casts7 > 0 ? '活跃' : casts30 > 0 ? '近期' : index.length ? '沉寂' : '未起卦';
        users.push({
            email: u.email,
            createdAt: u.createdAt || null,
            lastLoginAt: u.lastLoginAt || null,
            membership: membershipLabel(u),
            memberUntil: isMember(u) ? u.memberUntil : null,
            casts: index.length,
            casts7,
            casts30,
            lastCastAt,
            activity,
            deepUsed: Math.max(0, gifted - giftLeft),
            deepLeft: u.deepCredits || 0,
            memos: index.filter((s) => s.memo).length
        });
    }
    users.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const pageSize = 20;
    const pages = Math.max(1, Math.ceil(users.length / pageSize));
    const page = Math.min(Math.max(parseInt(req.body.page, 10) || 1, 1), pages);
    return ok({
        users: users.slice((page - 1) * pageSize, page * pageSize),
        page,
        pages,
        total: users.length,
        deepUsers: users.filter((u) => u.deepUsed > 0).length
    });
}

// 一个批次里每张码是谁用的。新兑换会记下邮箱；更早的单次码用 usedBy 反查
async function adminBatchRedeemers(req, stores) {
    const batchId = String(req.body.batchId || '');
    if (!batchId) return fail(400, '缺少批次');
    const rows = [];
    const pending = [];
    for (const key of await stores.accounts.list('c:')) {
        const c = await stores.accounts.get(key);
        if (!c || c.batchId !== batchId) continue;
        let people = c.redeemers || (c.redeemer ? [c.redeemer] : []);
        if (!people.length && c.usedBy) {
            const u = await loadUser(stores, c.usedBy);
            if (u) people = [{ email: u.email, at: c.lastUsedAt || null }];
        }
        const row = { code: c.campaign ? c.display : (c.display || '单次码'), uses: c.uses || 0, people };
        rows.push(row);
        if (!people.length && row.uses > 0) pending.push({ row, hash: key.slice(2) });
    }
    if (pending.length) {
        const byHash = {};
        pending.forEach((p) => { byHash[p.hash] = p.row; });
        for (const key of await stores.accounts.list('u:')) {
            const u = await stores.accounts.get(key);
            (u && u.redeemed || []).forEach((hash) => {
                const row = byHash[hash];
                if (row && u.email) row.people.push({ email: u.email, at: null });
            });
        }
    }
    rows.sort((a, b) => b.uses - a.uses);
    return ok({ rows });
}

const ADMIN_ACTIONS = {
    generate: adminGenerate,
    list: adminList,
    disable: adminDisable,
    grant: adminGrant,
    user: adminUser,
    users: adminUsers,
    batchRedeemers: adminBatchRedeemers
};

/**
 * 未配置 ADMIN_TOKEN 时回退到 STATS_TOKEN；两者都没有时只有 allowWithoutToken（本地）放行
 */
function adminAuthorized(authHeader, allowWithoutToken) {
    const expected = process.env.ADMIN_TOKEN || process.env.STATS_TOKEN;
    if (!expected) return !!allowWithoutToken;
    const auth = String(authHeader || '');
    const got = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    return !!got && safeEqual(got, expected);
}

async function handleAdmin(req, stores) {
    req.body = req.body || {};
    const fn = ADMIN_ACTIONS[req.action];
    if (!fn) return fail(400, '未知操作');
    try {
        return await fn(req, stores);
    } catch (e) {
        console.error(`管理接口 ${req.action} 失败:`, e);
        return fail(500, e.message || '服务暂时不可用');
    }
}

// ------------------------------------------
// Blobs 适配器
// ------------------------------------------

function blobsAdapter(store) {
    return {
        get: (key) => store.get(key, { type: 'json' }),
        set: (key, value) => store.setJSON(key, value),
        del: (key) => store.delete(key),
        create: async (key, value) => {
            const res = await store.setJSON(key, value, { onlyIfNew: true });
            return !res || res.modified !== false;
        },
        list: async (prefix) => {
            const { blobs } = await store.list({ prefix });
            return (blobs || []).map((b) => b.key);
        }
    };
}

function blobsStores(getStore) {
    return {
        accounts: blobsAdapter(getStore('accounts')),
        history: blobsAdapter(getStore('history'))
    };
}

module.exports = {
    handle,
    handleAdmin,
    adminAuthorized,
    resolveUser,
    safeResolveQuotaUser,
    spendCredit,
    deepStatus,
    spendDeep,
    isDeepCast,
    companionMemory,
    prepareMemo,
    runCompanionReminders,
    normalizeEmail,
    normalizeCode,
    blobsStores
};
