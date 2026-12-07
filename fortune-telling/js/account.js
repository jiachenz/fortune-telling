/**
 * 账号模块：邮箱验证码登录、「我的」面板、兑换码、邀请好友、卦历
 * ================================================
 * 会话在 HttpOnly Cookie 里，前端只通过 /api/account 读状态
 */

class AccountModule {
    constructor() {
        this.me = null;
        this.available = false;
        this.REFERRAL_KEY = 'fortune_referral';
        this.callbacks = {};
        this.el = {};
        this._cooldownTimer = null;
    }

    init(callbacks) {
        this.callbacks = callbacks || {};
        const $ = (id) => document.getElementById(id);
        this.el = {
            btn: $('account-btn'),
            btnLabel: $('account-btn-label'),
            modal: $('account-modal'),
            loginView: $('account-login-view'),
            profileView: $('account-profile-view'),
            referralHint: $('account-referral-hint'),
            email: $('account-email'),
            codeGroup: $('account-code-group'),
            code: $('account-code'),
            loginMsg: $('account-login-msg'),
            sendBtn: $('account-send-btn'),
            verifyBtn: $('account-verify-btn'),
            emailDisplay: $('account-email-display'),
            tier: $('account-tier'),
            usage: $('account-usage'),
            shopSection: $('shop-section'),
            shopList: $('shop-list'),
            shopNote: $('shop-note'),
            redeemInput: $('redeem-input'),
            redeemBtn: $('redeem-btn'),
            redeemMsg: $('redeem-msg'),
            referralDesc: $('referral-desc'),
            referralLink: $('referral-link-input'),
            referralCopy: $('referral-link-copy'),
            historyBtn: $('history-open-btn'),
            logoutBtn: $('account-logout-btn'),
            historyModal: $('history-modal'),
            historyList: $('history-list'),
            companionSection: $('companion-section'),
            companionDesc: $('companion-desc'),
            companionToggles: $('companion-toggles'),
            companionMemory: $('companion-memory'),
            companionMail: $('companion-mail'),
            fateSection: $('fate-section'),
            fateList: $('fate-list')
        };
        this.captureReferral();
        this.bind();
    }

    // ------------------------------------------
    // 接口
    // ------------------------------------------

    async call(action, payload) {
        const res = await fetch('/api/account', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify(Object.assign({
                action,
                deviceId: window.appStorage ? window.appStorage.getDeviceId() : null
            }, payload || {}))
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.error || `请求失败：${res.status}`);
            err.status = res.status;
            throw err;
        }
        return data;
    }

    async refresh() {
        try {
            this.me = await this.call('me');
            this.available = true;
        } catch (e) {
            this.me = null;
            this.available = false;
        }
        this.renderButton();
        if (this.isOpen() && this.loggedIn()) this.renderProfile();
        if (this.callbacks.onChange) this.callbacks.onChange(this.me);
        return this.me;
    }

    loggedIn() {
        return !!(this.me && this.me.loggedIn);
    }

    limits() {
        const l = this.me && this.me.limits;
        return l && l.enabled ? l : null;
    }

    // ------------------------------------------
    // 邀请码
    // ------------------------------------------

    captureReferral() {
        try {
            const code = new URLSearchParams(location.search).get('inv');
            if (code && /^[A-Za-z0-9]{4,12}$/.test(code)) localStorage.setItem(this.REFERRAL_KEY, code.toUpperCase());
        } catch (e) { /* ignore */ }
    }

    pendingReferral() {
        try { return localStorage.getItem(this.REFERRAL_KEY) || ''; } catch (e) { return ''; }
    }

    referralUrl() {
        if (!this.me || !this.me.referralCode) return '';
        return `${location.origin}/?inv=${this.me.referralCode}`;
    }

    // ------------------------------------------
    // 弹窗
    // ------------------------------------------

    isOpen() {
        return !!(this.el.modal && this.el.modal.classList.contains('active'));
    }

    open() {
        if (!this.el.modal) return;
        if (this.loggedIn()) {
            this.el.loginView.hidden = true;
            this.el.profileView.hidden = false;
            this.renderProfile();
            this.refresh();
        } else {
            this.el.profileView.hidden = true;
            this.el.loginView.hidden = false;
            this.el.referralHint.hidden = !this.pendingReferral();
            this.setMsg(this.el.loginMsg, '');
        }
        this.el.modal.classList.add('active');
        if (!this.loggedIn() && this.el.email) setTimeout(() => this.el.email.focus(), 50);
    }

    close() {
        if (this.el.modal) this.el.modal.classList.remove('active');
    }

    focusRedeem() {
        this.open();
        if (this.loggedIn() && this.el.redeemInput) setTimeout(() => this.el.redeemInput.focus(), 50);
    }

    hasShop() {
        return !!(this.me && this.me.shop);
    }

    openShop() {
        if (!this.hasShop()) return this.focusRedeem();
        this.open();
        setTimeout(() => this.el.shopSection.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }

    setMsg(el, text, isError) {
        if (!el) return;
        el.textContent = text || '';
        el.classList.toggle('is-error', !!isError);
    }

    toast(message) {
        if (window.shareModuleRef && window.shareModuleRef.toast) window.shareModuleRef.toast(message);
    }

    // ------------------------------------------
    // 渲染
    // ------------------------------------------

    renderButton() {
        const { btn, btnLabel } = this.el;
        if (!btn) return;
        btn.hidden = !this.available;
        if (!this.loggedIn()) {
            btnLabel.textContent = this.pendingReferral() ? '登录领 3 天会员' : '登录';
            btn.classList.remove('is-member');
            return;
        }
        const member = this.me.tier === 'member';
        btnLabel.textContent = member ? '会员 · 我的' : '我的';
        btn.classList.toggle('is-member', member);
    }

    formatDate(ts) {
        return new Intl.DateTimeFormat('zh-CN', {
            timeZone: 'Asia/Shanghai',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(new Date(ts));
    }

    renderProfile() {
        const me = this.me;
        if (!me || !me.loggedIn) return;
        this.el.emailDisplay.textContent = me.email;

        const member = me.tier === 'member';
        const badge = member
            ? `<span class="tier-badge is-member">会员</span><span>有效期至 ${this.formatDate(me.memberUntil)}</span>`
            : `<span class="tier-badge">免费用户</span><span>${me.shop ? '可在下方开通会员' : '用兑换码可开通会员'}</span>`;
        this.el.tier.innerHTML = badge;

        const l = me.limits || {};
        const used = (me.usage && me.usage.readings) || 0;
        const left = Math.max(0, (l.readingsPerDay || 0) - used);
        const lines = [`今日 AI 解卦还剩 <b>${left}</b> / ${l.readingsPerDay || 0} 次，每卦可追问 ${l.followupsPerCast || 0} 次`];
        if (me.credits > 0) lines.push(`次数余额 <b>${me.credits}</b> 次（每日次数用完后自动使用）`);
        const deep = me.deep;
        if (deep) {
            const parts = [];
            if (deep.monthlyAllowance > 0) parts.push(`本月会员附送 ${deep.monthlyLeft} / ${deep.monthlyAllowance}`);
            if (deep.credits > 0) parts.push(`余额 ${deep.credits}${deep.free > 0 ? `（含注册赠送 ${deep.free}）` : ''}`);
            lines.push(`深度解读可用 <b>${deep.total}</b> 次${parts.length ? `：${parts.join('，')}` : '，起卦时可选用'}`);
        }
        this.el.usage.innerHTML = lines.map((t) => `<p>${t}</p>`).join('');
        this.renderCompanion();
        this.renderShop();

        this.el.referralDesc.textContent =
            `好友用你的链接注册，双方各得 ${me.referralDaysEach} 天会员。已邀请 ${me.referralCount} 人，` +
            `已获得 ${me.referralDays} / ${me.referralDaysCap} 天。`;
        this.el.referralLink.value = this.referralUrl();
    }

    companionLevel() {
        const c = this.me && this.me.companion;
        return (c && c.level) || null;
    }

    renderCompanion() {
        const { companionSection, companionDesc, companionToggles, companionMemory, companionMail } = this.el;
        if (!companionSection) return;
        const c = (this.me && this.me.companion) || {};
        const settings = c.settings || {};
        const descs = {
            year: '年卡已开启：每次解卦自动记入卦缘，应期到了回来问你结果并邮件提醒；再起卦时，解读会参照你的过往卦缘。',
            member: '每次解卦自动记入卦缘，应期到了回来问你结果。升级年卡后，解读会参照你的过往卦缘，并在应期到来时邮件提醒。',
            none: '开通会员后，每次解卦都会记入卦缘，应期到了回来问你结果；年卡还会参照过往卦缘解卦。'
        };
        companionDesc.textContent = descs[c.level] || descs.none;
        companionToggles.hidden = c.level !== 'year';
        companionMemory.checked = settings.memory !== false;
        companionMail.checked = settings.mail !== false;
        companionSection.hidden = false;
        this.renderFates();
    }

    // 会员的卦缘列表：只列已记下摘要的卦，点开原来的解读
    async renderFates() {
        const { fateSection, fateList } = this.el;
        if (!fateSection || !fateList) return;
        if (!this.companionLevel()) {
            fateSection.hidden = true;
            return;
        }
        fateSection.hidden = false;
        fateList.textContent = '读取中…';
        try {
            const { items } = await this.call('historyList');
            const fates = (items || []).filter((s) => s.memo && s.memo.matter);
            fateList.textContent = '';
            if (!fates.length) {
                const empty = document.createElement('p');
                empty.className = 'account-sub';
                empty.textContent = '下一次解卦后会记在这里。';
                fateList.appendChild(empty);
                return;
            }
            const outcomes = { hit: '应验', partial: '部分应验', miss: '没应验' };
            fates.forEach((s) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'fate-item';
                const matter = document.createElement('span');
                matter.className = 'fate-matter';
                matter.textContent = s.memo.matter;
                const meta = document.createElement('span');
                meta.className = 'fate-meta';
                const memo = s.memo;
                const status = memo.outcome
                    ? outcomes[memo.outcome]
                    : (memo.label ? `应期 ${memo.label}` : '已记下');
                meta.textContent = `${this.formatDate(s.ts)} · ${status}`;
                btn.append(matter, meta);
                btn.addEventListener('click', () => {
                    this.close();
                    this.openRecord(s.id);
                });
                fateList.appendChild(btn);
            });
        } catch (e) {
            fateList.textContent = e.message;
        }
    }

    async saveCompanion() {
        const settings = { memory: this.el.companionMemory.checked, mail: this.el.companionMail.checked };
        try {
            await this.call('companionSave', settings);
            if (this.me && this.me.companion) this.me.companion.settings = settings;
            this.toast('已保存');
        } catch (e) {
            this.toast(e.message);
            this.renderCompanion();
        }
    }

    // 解卦后提炼卦缘摘要并登记回访；非会员或失败时返回 null
    async memoize(id) {
        if (!this.loggedIn() || !this.companionLevel() || !id) return null;
        try {
            return await this.call('historyMemo', { id });
        } catch (e) {
            console.warn('卦缘摘要失败:', e.message);
            return null;
        }
    }

    async companionState() {
        if (!this.loggedIn()) return null;
        try {
            return await this.call('companionState');
        } catch (e) {
            return null;
        }
    }

    answerFollowup(id, outcome, note) {
        return this.call('companionAnswer', { id, outcome, note });
    }

    renderShop() {
        const { shopSection, shopList, shopNote } = this.el;
        const shop = this.me && this.me.shop;
        if (!shopSection) return;
        shopSection.hidden = !shop;
        if (!shop) return;

        shopList.innerHTML = '';
        const products = shop.products.filter((p) => p.url);
        products.forEach((p) => {
            const item = document.createElement('a');
            item.className = 'shop-item';
            item.href = p.url;
            item.target = '_blank';
            item.rel = 'noopener';
            const main = document.createElement('span');
            main.className = 'shop-item-main';
            const name = document.createElement('span');
            name.className = 'shop-item-name';
            name.textContent = p.name;
            const desc = document.createElement('span');
            desc.className = 'shop-item-desc';
            desc.textContent = p.desc || (p.days ? `${p.days} 天会员` : p.deep ? `${p.deep} 次深度解读` : `${p.credits} 次 AI 解卦`);
            main.append(name, desc);
            item.appendChild(main);
            if (p.price) {
                const price = document.createElement('span');
                price.className = 'shop-item-price';
                price.textContent = `¥${p.price}`;
                item.appendChild(price);
            }
            item.addEventListener('click', () => this.watchPurchase());
            shopList.appendChild(item);
        });
        shopList.hidden = !products.length;

        shopNote.textContent = products.length
            ? '在爱发电付款后回到本页，几秒内自动到账。'
            : '购买后会收到兑换码，在下方输入即可开通。';
        [[shop.buyUrl, products.length ? '购买兑换码（可送朋友）' : '去购买'], [shop.buyUrlIntl, '海外用户购买（信用卡 / PayPal）']]
            .filter(([url]) => url)
            .forEach(([url, label]) => {
                const a = document.createElement('a');
                a.href = url;
                a.target = '_blank';
                a.rel = 'noopener';
                a.textContent = label;
                shopNote.append(' ', a);
            });
    }

    // 去爱发电付款后切回本页时刷新，到账即提示；回调可能稍晚于用户返回，因此重试几次
    watchPurchase() {
        const me = this.me || {};
        this._purchaseBaseline = { memberUntil: me.memberUntil || 0, credits: me.credits || 0, deep: (me.deep && me.deep.credits) || 0 };
        if (this._purchaseBound) return;
        this._purchaseBound = true;
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && this._purchaseBaseline) this.checkPurchase();
        });
    }

    async checkPurchase() {
        if (this._checkingPurchase) return;
        this._checkingPurchase = true;
        try {
            for (const wait of [0, 3000, 6000, 10000]) {
                if (wait) await new Promise((r) => setTimeout(r, wait));
                const base = this._purchaseBaseline;
                if (!base) return;
                const me = await this.refresh();
                if (me && me.loggedIn && ((me.memberUntil || 0) > base.memberUntil || (me.credits || 0) > base.credits ||
                    ((me.deep && me.deep.credits) || 0) > base.deep)) {
                    this._purchaseBaseline = null;
                    this.toast('已到账，感谢支持');
                    return;
                }
            }
        } finally {
            this._checkingPurchase = false;
        }
    }

    // ------------------------------------------
    // 登录
    // ------------------------------------------

    startCooldown(seconds) {
        const btn = this.el.sendBtn;
        let left = seconds;
        clearInterval(this._cooldownTimer);
        btn.disabled = true;
        btn.textContent = `重新获取（${left}s）`;
        this._cooldownTimer = setInterval(() => {
            left -= 1;
            if (left <= 0) {
                clearInterval(this._cooldownTimer);
                btn.disabled = false;
                btn.textContent = '重新获取';
                return;
            }
            btn.textContent = `重新获取（${left}s）`;
        }, 1000);
    }

    async sendCode() {
        const email = this.el.email.value.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            this.setMsg(this.el.loginMsg, '请输入正确的邮箱地址', true);
            this.el.email.focus();
            return;
        }
        this.el.sendBtn.disabled = true;
        this.setMsg(this.el.loginMsg, '发送中…');
        try {
            const data = await this.call('requestCode', { email });
            this.el.codeGroup.hidden = false;
            this.el.verifyBtn.hidden = false;
            this.setMsg(this.el.loginMsg, `验证码已发送到 ${email}，10 分钟内有效`);
            this.startCooldown(data.cooldown || 60);
            this.el.code.focus();
        } catch (e) {
            this.el.sendBtn.disabled = false;
            this.setMsg(this.el.loginMsg, e.message, true);
        }
    }

    async verify() {
        if (this._verifying) return;
        const email = this.el.email.value.trim();
        const code = this.el.code.value.trim();
        if (!/^\d{6}$/.test(code)) {
            this.setMsg(this.el.loginMsg, '请输入 6 位数字验证码', true);
            this.el.code.focus();
            return;
        }
        this._verifying = true;
        this.el.verifyBtn.disabled = true;
        try {
            const data = await this.call('verifyCode', { email, code, referral: this.pendingReferral() });
            try { localStorage.removeItem(this.REFERRAL_KEY); } catch (e) { /* ignore */ }
            clearInterval(this._cooldownTimer);
            this.el.sendBtn.disabled = false;
            this.el.sendBtn.textContent = '获取验证码';
            this.el.code.value = '';
            this.el.codeGroup.hidden = true;
            this.el.verifyBtn.hidden = true;
            await this.refresh();
            this.close();
            const gift = data.deepGift && this.me && this.me.deep ? this.me.deep.free : 0;
            const welcome = data.referred ? '注册成功，已获得 3 天会员' : (data.isNew ? '注册成功，欢迎' : '登录成功');
            this.toast(gift > 0 ? `${welcome}，送你 ${gift} 次深度解读` : welcome);
        } catch (e) {
            this.setMsg(this.el.loginMsg, e.message, true);
        } finally {
            this._verifying = false;
            this.el.verifyBtn.disabled = false;
        }
    }

    async logout() {
        try { await this.call('logout'); } catch (e) { /* ignore */ }
        this.close();
        await this.refresh();
        this.toast('已退出登录');
    }

    async redeem() {
        const code = this.el.redeemInput.value.trim();
        if (!code) {
            this.el.redeemInput.focus();
            return;
        }
        this.el.redeemBtn.disabled = true;
        try {
            const data = await this.call('redeem', { code });
            this.el.redeemInput.value = '';
            this.setMsg(this.el.redeemMsg, data.message);
            await this.refresh();
        } catch (e) {
            this.setMsg(this.el.redeemMsg, e.message, true);
        } finally {
            this.el.redeemBtn.disabled = false;
        }
    }

    // ------------------------------------------
    // 卦历
    // ------------------------------------------

    // 返回是否保存成功
    saveHistory(item) {
        if (!this.loggedIn() || !item || !item.id) return Promise.resolve(false);
        return this.call('historySave', { item }).then(() => true, (e) => {
            console.warn('卦历保存失败:', e.message);
            return false;
        });
    }

    async openHistory() {
        const { historyModal, historyList } = this.el;
        if (!historyModal) return;
        this.close();
        historyModal.classList.add('active');
        historyList.innerHTML = '<p class="history-empty">读取中…</p>';
        try {
            const { items } = await this.call('historyList');
            this.renderHistory(items || []);
        } catch (e) {
            historyList.innerHTML = '';
            const p = document.createElement('p');
            p.className = 'history-empty';
            p.textContent = e.message;
            historyList.appendChild(p);
        }
    }

    renderHistory(items) {
        const list = this.el.historyList;
        list.innerHTML = '';
        if (!items.length) {
            list.innerHTML = '<p class="history-empty">还没有卦历。登录后起的卦会自动保存在这里。</p>';
            return;
        }
        items.forEach((s) => {
            const row = document.createElement('div');
            row.className = 'history-item';

            const open = document.createElement('button');
            open.type = 'button';
            open.className = 'history-open';
            const title = document.createElement('span');
            title.className = 'history-hex';
            title.textContent = s.changed ? `${s.main} → ${s.changed}` : s.main;
            const q = document.createElement('span');
            q.className = 'history-question';
            q.textContent = s.question;
            const meta = document.createElement('span');
            meta.className = 'history-meta';
            const outcomes = { hit: '应验', partial: '部分应验', miss: '没应验' };
            const memo = s.memo || {};
            const status = memo.outcome ? ` · ${outcomes[memo.outcome]}` : (memo.label ? ` · 应期 ${memo.label}` : '');
            meta.textContent = this.formatDate(s.ts) + (s.followups ? ` · 追问 ${s.followups} 次` : '') + status;
            open.append(title, q, meta);
            open.addEventListener('click', () => this.openRecord(s.id));

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'history-delete';
            del.setAttribute('aria-label', '删除');
            del.textContent = '×';
            del.addEventListener('click', async () => {
                if (!confirm('删除这条卦历？')) return;
                try {
                    await this.call('historyDelete', { id: s.id });
                    row.remove();
                    if (!list.querySelector('.history-item')) this.renderHistory([]);
                } catch (e) {
                    this.toast(e.message);
                }
            });

            row.append(open, del);
            list.appendChild(row);
        });
    }

    async openRecord(id) {
        try {
            const { item } = await this.call('historyGet', { id });
            this.el.historyModal.classList.remove('active');
            if (this.callbacks.onOpenRecord) this.callbacks.onOpenRecord(item);
        } catch (e) {
            this.toast(e.message);
        }
    }

    // ------------------------------------------
    // 事件
    // ------------------------------------------

    bind() {
        const el = this.el;
        if (!el.modal) return;
        el.btn.addEventListener('click', () => this.open());
        document.getElementById('account-modal-close').addEventListener('click', () => this.close());
        el.modal.addEventListener('click', (e) => { if (e.target === el.modal) this.close(); });
        el.sendBtn.addEventListener('click', () => this.sendCode());
        el.verifyBtn.addEventListener('click', () => this.verify());
        el.email.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.sendCode(); });
        el.code.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.verify(); });
        el.code.addEventListener('input', () => {
            if (/^\d{6}$/.test(el.code.value.trim())) this.verify();
        });
        el.redeemBtn.addEventListener('click', () => this.redeem());
        el.redeemInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.redeem(); });
        el.referralCopy.addEventListener('click', () => {
            const url = this.referralUrl();
            if (url && window.shareModuleRef) window.shareModuleRef.copyText(url, '邀请链接已复制，发给好友吧');
        });
        el.historyBtn.addEventListener('click', () => this.openHistory());
        if (el.companionMemory) {
            el.companionMemory.addEventListener('change', () => this.saveCompanion());
            el.companionMail.addEventListener('change', () => this.saveCompanion());
        }
        el.logoutBtn.addEventListener('click', () => this.logout());

        const closeHistory = () => el.historyModal.classList.remove('active');
        document.getElementById('history-modal-close').addEventListener('click', closeHistory);
        document.getElementById('history-back-account').addEventListener('click', () => {
            closeHistory();
            this.open();
        });
        el.historyModal.addEventListener('click', (e) => { if (e.target === el.historyModal) closeHistory(); });
    }
}

window.AccountModule = AccountModule;
