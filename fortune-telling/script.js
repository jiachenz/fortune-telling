/**
 * 周易六爻铜钱占卜 - 主程序
 * ==========================
 * 协调各模块之间的交互
 */

// ========================================
// 应用状态
// ========================================

const DEFAULT_MAX_FOLLOWUPS = 5;
const READING_GUIDE_KEY = 'fortune_reading_guide_dismissed';
const COIN_COACH_KEY = 'fortune_coin_coach_seen';
const QUICK_CAST_KEY = 'fortune_quick_cast';

function readFlag(key) {
    try { return localStorage.getItem(key) === '1'; } catch (e) { return false; }
}

function writeFlag(key, on) {
    try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) { /* ignore */ }
}

const state = {
    currentPage: 'welcome',
    userQuestion: '',
    currentHexagramData: null,  // 当前卦象数据
    currentInterpretation: '',  // 当前解读内容
    followUpHistory: [],
    followUpCount: 0,
    followUpBusy: false,
    historyId: null,            // 卦历条目 id（登录后自动保存）
    historyTs: 0,
    deepChosen: false,          // 摇卦页上选了「这卦用深度解读」
    readingMode: 'basic',       // 当前结果页的解读：basic / deep
    memoryCount: 0              // 本次解读参照了几条过往卦缘（年卡）
};

let isMobileDevice = false;

function checkDeviceType() {
    isMobileDevice = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) || window.innerWidth <= 768;
}

// ========================================
// 摇一摇检测逻辑
// ========================================

let lastShakeTime = 0;
const SHAKE_THRESHOLD = 15;
let lastX = null, lastY = null, lastZ = null;
let shakeListenerBound = false;

function setShakeGuide(mode) {
    const guide = document.getElementById('shake-guide');
    if (!guide) return;
    const title = guide.querySelector('.shake-guide-title');
    const sub = guide.querySelector('.shake-guide-sub');
    guide.hidden = false;
    guide.classList.toggle('is-denied', mode === 'denied');
    if (mode === 'denied') {
        if (title) title.textContent = '未能开启摇一摇';
        if (sub) sub.textContent = '请点铜钱或下方按钮掷出。若在微信里，可点右上角用浏览器打开后再试。';
        return;
    }
    if (title) title.textContent = '摇晃手机，掷出这一爻';
    if (sub) sub.textContent = '感应到晃动就会抛出三枚铜钱。点铜钱或下方按钮也可以。';
}

function handleDeviceMotion(event) {
    if (!coinModule || coinModule.isFlipping || coinModule.throwCount >= 6 || state.currentPage !== 'coin') return;

    const acceleration = event.accelerationIncludingGravity;
    if (!acceleration) return;

    const currentX = acceleration.x;
    const currentY = acceleration.y;
    const currentZ = acceleration.z;

    if (lastX !== null && lastY !== null && lastZ !== null) {
        const deltaX = Math.abs(currentX - lastX);
        const deltaY = Math.abs(currentY - lastY);
        const deltaZ = Math.abs(currentZ - lastZ);

        if (deltaX > SHAKE_THRESHOLD || deltaY > SHAKE_THRESHOLD || deltaZ > SHAKE_THRESHOLD) {
            const now = Date.now();
            if (now - lastShakeTime > 2000) { // 防抖，2秒内只触发一次
                lastShakeTime = now;
                if (navigator.vibrate) navigator.vibrate(40);
                handleThrowClick();
            }
        }
    }

    lastX = currentX;
    lastY = currentY;
    lastZ = currentZ;
}

function enableShakeListener() {
    if (shakeListenerBound) return;
    shakeListenerBound = true;
    window.addEventListener('devicemotion', handleDeviceMotion, false);
}

function setupShakeEvent() {
    setShakeGuide('ready');
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        DeviceMotionEvent.requestPermission()
            .then(permissionState => {
                if (permissionState === 'granted') {
                    enableShakeListener();
                    setShakeGuide('ready');
                } else {
                    setShakeGuide('denied');
                }
            })
            .catch(() => setShakeGuide('denied'));
    } else if (typeof DeviceMotionEvent !== 'undefined') {
        enableShakeListener();
        setShakeGuide('ready');
    } else {
        setShakeGuide('denied');
    }
}

// ========================================
// 模块实例
// ========================================

let coinModule = null;
let apiModule = null;
let rendererModule = null;
let tocModule = null;
let pngExportModule = null;
let dailyTipsModule = null;
let shareModule = null;
let appStorage = null;
let accountModule = null;

// ========================================
// DOM 元素
// ========================================

const elements = {
    // 页面
    welcomePage: null,
    coinPage: null,
    resultPage: null,
    
    // 欢迎页
    userQuestion: null,
    startBtn: null,
    dailyTipCard: null,
    
    // 铜钱页
    currentThrow: null,
    coins: [],
    throwResult: null,
    throwBtn: null,
    yaoLines: [],
    
    // 结果页
    hexagramBoard: null,
    castMeta: null,
    boardLegend: null,
    displayQuestion: null,
    aiResponse: null,
    followupThread: null,
    followupSection: null,
    followupForm: null,
    followupInput: null,
    followupLimit: null,
    restartBtn: null,
    exportPngBtn: null,
    
    // 模态框
    apiModal: null,
    apiKey: null,
    apiBase: null,
    modelName: null,
    saveApiBtn: null,
    skipApiBtn: null
};

// ========================================
// 初始化 DOM 元素
// ========================================

function initElements() {
    elements.welcomePage = document.getElementById('welcome-page');
    elements.coinPage = document.getElementById('coin-page');
    elements.resultPage = document.getElementById('result-page');
    
    elements.userQuestion = document.getElementById('user-question');
    elements.startBtn = document.getElementById('start-btn');
    elements.dailyTipCard = document.getElementById('daily-tip-card');
    
    elements.currentThrow = document.getElementById('current-throw');
    elements.coins = [
        document.getElementById('coin-1'),
        document.getElementById('coin-2'),
        document.getElementById('coin-3')
    ];
    elements.throwResult = document.getElementById('throw-result');
    elements.throwBtn = document.getElementById('throw-btn');
    elements.yaoLines = [
        document.getElementById('yao-1'),
        document.getElementById('yao-2'),
        document.getElementById('yao-3'),
        document.getElementById('yao-4'),
        document.getElementById('yao-5'),
        document.getElementById('yao-6')
    ];
    
    elements.hexagramBoard = document.getElementById('hexagram-board');
    elements.castMeta = document.getElementById('cast-meta');
    elements.boardLegend = document.getElementById('board-legend');
    elements.displayQuestion = document.getElementById('display-question');
    elements.aiResponse = document.getElementById('ai-response');
    elements.followupThread = document.getElementById('followup-thread');
    elements.followupSection = document.getElementById('followup-section');
    elements.followupForm = document.getElementById('followup-form');
    elements.followupInput = document.getElementById('followup-input');
    elements.followupLimit = document.getElementById('followup-limit');
    elements.restartBtn = document.getElementById('restart-btn');
    elements.exportPngBtn = document.getElementById('export-png-btn');
    
    elements.apiModal = document.getElementById('api-modal');
    elements.apiKey = document.getElementById('api-key');
    elements.apiBase = document.getElementById('api-base');
    elements.modelName = document.getElementById('model-name');
    elements.saveApiBtn = document.getElementById('save-api-btn');
    elements.skipApiBtn = document.getElementById('skip-api-btn');
}

// ========================================
// 初始化模块
// ========================================

function initModules() {
    const defaultHint = isMobileDevice ? '摇晃手机，或点铜钱、点下方按钮掷出' : '点击上方硬币区域掷出铜钱';
    
    // 初始化铜钱模块
    coinModule = new CoinModule();
    coinModule.init({
        coins: elements.coins,
        yaoLines: elements.yaoLines,
        throwResult: elements.throwResult,
        throwBtn: elements.throwBtn,
        currentThrow: elements.currentThrow,
        defaultHintText: defaultHint,
        onComplete: handleHexagramComplete,
        onThrowStart: hideCoinCoach
    });
    
    // 初始化 API 模块
    apiModule = new ApiModule();
    apiModule.loadConfig();
    
    // 初始化渲染模块
    rendererModule = new RendererModule();
    rendererModule.init({
        aiResponse: elements.aiResponse,
        hexagramBoard: elements.hexagramBoard,
        castMeta: elements.castMeta,
        boardLegend: elements.boardLegend,
        displayQuestion: elements.displayQuestion,
        followupThread: elements.followupThread,
        najiaChart: document.getElementById('najia-chart'),
        classicCard: document.getElementById('classic-card'),
        classicBody: document.getElementById('classic-body')
    });

    // 术语点按解释：点开一个小气泡，再点别处收起
    const termPop = document.getElementById('term-pop');
    document.addEventListener('click', (e) => {
        const btn = e.target.closest('.term');
        if (!termPop) return;
        if (!btn) { termPop.hidden = true; return; }
        e.stopPropagation();
        const term = btn.dataset.term;
        termPop.innerHTML = `<b>${term}</b><span>${Glossary.explain(term)}</span>`;
        termPop.hidden = false;
        const host = btn.offsetParent || document.body;
        if (termPop.parentElement !== host) host.appendChild(termPop);
        const r = btn.getBoundingClientRect();
        const h = host.getBoundingClientRect();
        const left = Math.min(r.left - h.left, h.width - termPop.offsetWidth - 12);
        termPop.style.top = (r.bottom - h.top + 6) + 'px';
        termPop.style.left = Math.max(8, left) + 'px';
    });
    
    tocModule = new ReadingTocModule();
    tocModule.init({
        nav: document.getElementById('reading-toc'),
        list: document.getElementById('reading-toc-list'),
        source: elements.aiResponse,
        followupSection: elements.followupSection
    });

    // 初始化截图导出模块
    pngExportModule = new PngExportModule();

    // 初始化每日一易
    dailyTipsModule = new DailyTipsModule();
    dailyTipsModule.init({
        card: elements.dailyTipCard,
        questionInput: elements.userQuestion
    });
    // 暴露给分享模块使用（let 声明不会自动挂到 window 上）
    window.dailyTipsModule = dailyTipsModule;

    // 初始化本地存储 + 轻身份
    appStorage = new StorageModule();
    window.appStorage = appStorage;

    // 初始化分享模块
    shareModule = new ShareModule();
    shareModule.init();
    window.shareModuleRef = shareModule;

    accountModule = new AccountModule();
    accountModule.init({
        onOpenRecord: openHistoryRecord,
        onChange: handleAccountChange
    });
}

// 登录状态变化：按账号档位刷新追问上限与深度解读入口
function handleAccountChange(me) {
    if (!me) return;
    apiModule.quotaLimits = accountModule.limits();
    if (state.currentPage === 'result' && elements.followupSection && !elements.followupSection.hidden && !state.followUpBusy) {
        updateFollowUpLimit();
        renderDeepCta();
    }
    if (state.currentPage === 'coin') renderDeepOffer();
    if (state.currentPage === 'welcome') renderVisitCard();
}

// ========================================
// 长期陪伴：解卦后记入卦缘、首页应期回访
// ========================================

function formatMonthDay(ts) {
    const d = new Date(ts);
    return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function showCompanionNote(lines, action) {
    const el = document.getElementById('companion-note');
    if (!el) return;
    el.innerHTML = '';
    lines.filter(Boolean).forEach((t) => el.appendChild(makeEl('p', '', t)));
    if (action) el.appendChild(makeButton(action.label, 'companion-note-btn', action.onClick));
    el.hidden = !el.childNodes.length;
}

// 卦历保存成功后调用：会员提炼卦缘并告知何时回访；非会员在深度解读后提示会员可回访
async function afterReadingSaved() {
    const memoryLine = state.memoryCount ? `✦ 本次解读参照了你的 ${state.memoryCount} 条过往卦缘` : '';
    if (!accountModule || !accountModule.loggedIn() || state.localReading) return;
    if (!accountModule.companionLevel()) {
        if (state.readingMode === 'deep') {
            showCompanionNote(['开通会员后，每次解卦都会记入卦缘，应期到了会回来问你结果。'],
                { label: '用兑换码开通会员', onClick: () => accountModule.focusRedeem() });
        }
        return;
    }
    const id = state.historyId;
    if (memoryLine) showCompanionNote([memoryLine]);
    // 解卦流在正文后还会提炼卦缘，等它关闭再取，取不到时后端会现场提炼
    if (state.streamClosed) {
        await Promise.race([state.streamClosed, new Promise((r) => setTimeout(r, 30000))]);
    }
    if (id !== state.historyId) return;
    const data = await accountModule.memoize(id);
    if (id !== state.historyId || !data || !data.memo) return;
    const f = data.followup;
    let visit = '';
    if (f) {
        visit = f.label
            ? `应期在${f.label}，到时会回来问你结果${f.mail ? '，并发邮件提醒你留意' : ''}。`
            : '一个月后会回来问你结果。';
    }
    showCompanionNote([memoryLine, `已记入卦缘：「${data.memo.matter}」。${visit}`]);
}

async function renderVisitCard() {
    const el = document.getElementById('visit-card');
    if (!el) return;
    const data = accountModule && accountModule.loggedIn() ? await accountModule.companionState() : null;
    const f = data && data.due && data.due[0];
    el.innerHTML = '';
    el.hidden = !f;
    if (!f) return;

    const note = makeEl('input', 'visit-note');
    note.type = 'text';
    note.maxLength = 100;
    note.placeholder = '补一句发生了什么（选填）';

    const answer = async (outcome) => {
        el.querySelectorAll('button').forEach((b) => { b.disabled = true; });
        try {
            await accountModule.answerFollowup(f.id, outcome, note.value.trim());
            const year = accountModule.companionLevel() === 'year';
            accountModule.toast(outcome === 'later'
                ? '好，过半个月再来问你'
                : (year ? '已记下，下次解卦会连起来看' : '已记下，谢谢你的反馈'));
        } catch (e) {
            accountModule.toast(e.message);
        }
        renderVisitCard();
    };

    const actions = makeEl('div', 'visit-actions');
    [['hit', '应验了'], ['partial', '部分应验'], ['miss', '没应验'], ['later', '还没结果']].forEach(([key, label]) => {
        actions.appendChild(makeButton(label, `visit-btn${key === 'later' ? ' is-later' : ''}`, () => answer(key)));
    });

    el.append(
        makeEl('p', 'visit-kicker', '应期回访'),
        makeEl('p', 'visit-title', `你在 ${formatMonthDay(f.ts)} 问过「${f.matter}」`),
        makeEl('p', 'visit-sub', f.label ? `当时卦断应期在${f.label}，现在怎么样了？` : '过了这些日子，事情怎么样了？'),
        actions,
        note
    );
}

// ========================================
// 深度解读
// ========================================

const DEEP_LOADING_TEXT = '正在纳甲装卦、推演用神与应期，深度解读需要稍长时间…';

function deepBalance() {
    const me = accountModule && accountModule.me;
    return me && me.loggedIn && me.deep ? me.deep : null;
}

function deepBalanceText(deep) {
    if (deep.free > 0) return `你有 ${deep.free} 次免费深度解读额度`;
    if (deep.monthlyLeft > 0) return `本月会员附送的深度解读还剩 ${deep.monthlyLeft} 次`;
    return `你还有 ${deep.total} 次深度解读`;
}

function deepAvailable() {
    return !!(apiModule && apiModule.useProxy && accountModule && accountModule.available);
}

function makeEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
}

function makeButton(label, className, onClick) {
    const btn = makeEl('button', className, label);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
}

// 摇卦页：有深度额度时问一句这卦要不要用；未登录时提示登录即送
function renderDeepOffer() {
    const el = document.getElementById('deep-offer');
    if (!el) return;
    el.innerHTML = '';
    el.classList.remove('is-chosen');
    el.hidden = true;
    if (!deepAvailable() || el.dataset.dismissed === '1') return;

    const me = accountModule.me;
    if (!me || !me.loggedIn) {
        if (!(me && me.deepSignupGift > 0)) return;
        const body = makeEl('div', 'deep-offer-body');
        body.append(
            makeEl('p', 'deep-offer-title', `登录即送 ${me.deepSignupGift} 次深度解读`),
            makeEl('p', 'deep-offer-sub', '纳甲装卦、取用神、推演应期，比普通解读更细')
        );
        el.append(body, makeButton('登录领取', 'deep-offer-btn', () => accountModule.open()));
        el.hidden = false;
        return;
    }

    const deep = me.deep;
    if (!deep || !(deep.total > 0)) return;

    if (state.deepChosen) {
        el.classList.add('is-chosen');
        el.append(
            makeEl('p', 'deep-offer-title', '✦ 本卦将使用深度解读'),
            makeButton('改用普通解读', 'deep-offer-link', () => { state.deepChosen = false; renderDeepOffer(); })
        );
        el.hidden = false;
        return;
    }

    const body = makeEl('div', 'deep-offer-body');
    body.append(
        makeEl('p', 'deep-offer-title', `${deepBalanceText(deep)}，要用在这一卦上吗？`),
        makeEl('p', 'deep-offer-sub', '深度解读会排出完整纳甲盘，分析用神、世应与动变，推演应期，并给出分阶段建议')
    );
    const actions = makeEl('div', 'deep-offer-actions');
    actions.append(
        makeButton('这卦用深度解读', 'deep-offer-btn', () => { state.deepChosen = true; renderDeepOffer(); }),
        makeButton('先用普通解读', 'deep-offer-link', () => { el.dataset.dismissed = '1'; renderDeepOffer(); })
    );
    el.append(body, actions);
    el.hidden = false;
}

function najiaFor(hexagramData) {
    return typeof FortunePrompt !== 'undefined' && FortunePrompt.najiaChart ? FortunePrompt.najiaChart(hexagramData) : null;
}

// 普通解读之后：用本地排出的盘面做引子，引导用深度解读重解同一卦
function renderDeepCta() {
    const el = document.getElementById('deep-cta');
    if (!el) return;
    el.innerHTML = '';
    el.hidden = true;
    if (state.readingMode === 'deep' || !state.currentHexagramData || !deepAvailable()) return;

    const chart = najiaFor(state.currentHexagramData);
    const names = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
    const teaser = chart
        ? `此卦属${chart.palace}宫${chart.stage}卦，世在${names[chart.shi - 1]}、应在${names[chart.ying - 1]}，旬空${chart.voids.join('、')}` +
          `${chart.sixClash ? '，且为六冲卦' : ''}${chart.sixCombine ? '，且为六合卦' : ''}。` +
          '深度解读会据此取用神、看旺衰与动变，推演应期。'
        : '深度解读会排出完整纳甲盘，取用神、看旺衰与动变，推演应期。';

    const me = accountModule.me;
    const deep = deepBalance();
    let action;
    if (!me || !me.loggedIn) {
        if (!(me && me.deepSignupGift > 0)) return;
        action = makeButton(`登录领取 ${me.deepSignupGift} 次免费深度解读`, 'deep-cta-btn', () => accountModule.open());
    } else if (deep && deep.total > 0) {
        action = makeButton('用深度解读再解这一卦', 'deep-cta-btn', runDeepOnCurrent);
    } else {
        // 购买尚未开放：额度用完只提示即将开放，不给购买入口
        action = makeEl('p', 'deep-cta-balance', '深度解读的购买即将开放，敬请期待');
    }

    el.append(
        makeEl('p', 'deep-cta-title', '想看得更深？'),
        makeEl('p', 'deep-cta-text', teaser)
    );
    if (deep && deep.total > 0) el.appendChild(makeEl('p', 'deep-cta-balance', deepBalanceText(deep)));
    el.appendChild(action);
    el.hidden = false;
}

function setReadingMode(mode, hexagramData) {
    state.readingMode = mode;
    if (hexagramData) {
        if (mode === 'deep') hexagramData.readingMode = 'deep';
        else delete hexagramData.readingMode;
    }
    rendererModule.renderNajiaChart(mode === 'deep' ? najiaFor(hexagramData) : null);
    if (mode === 'deep') {
        const cta = document.getElementById('deep-cta');
        if (cta) cta.hidden = true;
    }
}

// 在当前这一卦上改用深度解读：卦历同一条目会被深度版覆盖
async function runDeepOnCurrent() {
    const hexagramData = state.currentHexagramData;
    if (!hexagramData) return;
    resetFollowUpState();
    setReadingMode('deep', hexagramData);
    const board = document.getElementById('najia-chart');
    if (board) board.scrollIntoView({ behavior: 'smooth', block: 'start' });
    await fetchAIInterpretation(hexagramData);
}

// 深度解读被拒（未登录 / 次数不足，例如另一台设备刚用掉）：退回普通解读并说明原因
async function fallbackFromDeep(hexagramData, message) {
    setReadingMode('basic', hexagramData);
    await fetchAIInterpretation(hexagramData);
    rendererModule.showNotice(message + ' 深度解读的购买即将开放，敬请期待');
}

function readingExtra() {
    const extra = { historyId: state.historyId };
    if (state.readingMode === 'deep') extra.mode = 'deep';
    return extra;
}

// 次数用完时给出下一步：匿名去登录，登录用户去开通会员，会员去买次数包
function quotaAction(tier) {
    if (!accountModule || !accountModule.available) return null;
    const shop = accountModule.hasShop();
    if (tier === 'anon') return { label: '登录，获取更多次数', onClick: () => accountModule.open() };
    if (tier === 'user') {
        return shop
            ? { label: '开通会员', onClick: () => accountModule.openShop() }
            : { label: '输入兑换码开通会员', onClick: () => accountModule.focusRedeem() };
    }
    if (tier === 'member' && shop) return { label: '购买次数', onClick: () => accountModule.openShop() };
    return null;
}

// ========================================
// 页面切换
// ========================================

function showPage(pageName) {
    document.querySelectorAll('.page').forEach(page => {
        page.classList.remove('active');
    });
    
    // 各页面绝对定位叠放，文档滚动位置不会随切页重置
    window.scrollTo(0, 0);

    const targetPage = document.getElementById(`${pageName}-page`);
    if (targetPage) {
        setTimeout(() => {
            targetPage.classList.add('active');
        }, 50);
    }

    // 贴底浮动分享条只在结果页出现
    const stickyBar = document.getElementById('share-sticky-bar');
    if (stickyBar) stickyBar.hidden = (pageName !== 'result');
    if (tocModule && pageName !== 'result') tocModule.reset();

    state.currentPage = pageName;
}

// ========================================
// 事件处理
// ========================================

function questionError(text) {
    if (typeof FortunePrompt === 'undefined') return text ? '' : '请写下你想问的事';
    return FortunePrompt.validateQuestion(text);
}

// tone: 'error' 需要修改所问；'ok' 预检通过后的起卦提示
function showQuestionHint(message, tone) {
    const hint = document.querySelector('.question-section .hint-text');
    if (!hint) return;
    if (!hint.dataset.defaultText) hint.dataset.defaultText = hint.textContent;
    hint.textContent = message || hint.dataset.defaultText;
    hint.classList.toggle('is-error', !!message && tone !== 'ok');
    hint.classList.toggle('is-ok', !!message && tone === 'ok');
}

function rejectQuestion(message) {
    showQuestionHint(message, 'error');
    elements.userQuestion.focus();
    elements.userQuestion.classList.add('shake');
    setTimeout(() => elements.userQuestion.classList.remove('shake'), 500);
}

function setStartBusy(busy) {
    const btn = elements.startBtn;
    const text = btn.querySelector('.btn-text');
    btn.disabled = busy;
    btn.classList.toggle('is-busy', busy);
    if (text) text.textContent = busy ? '正在体会所问…' : '开始占卜';
}

async function handleStartClick() {
    if (elements.startBtn.disabled) return;
    const question = elements.userQuestion.value.trim();
    const error = questionError(question);
    if (error) {
        rejectQuestion(error);
        if (question && apiModule) apiModule.countRejectedQuestion('reading');
        return;
    }

    // iOS 的摇一摇权限必须在点击当下申请，不能等预检返回后再申请
    if (isMobileDevice) {
        setupShakeEvent();
    }

    setStartBusy(true);
    const result = apiModule ? await apiModule.precheck(question) : { verdict: 'skip' };
    setStartBusy(false);

    if (result.verdict === 'invalid' || result.verdict === 'unclear') {
        const note = result.charged ? '（本次已计入一次解卦，补充后起卦不再另计）' : '';
        rejectQuestion((result.message || '') + note);
        return;
    }

    state.userQuestion = question;
    if (result.verdict === 'clear' && result.message) {
        showQuestionHint(result.message, 'ok');
        await new Promise((resolve) => setTimeout(resolve, 1600));
    }
    showQuestionHint('');

    state.deepChosen = false;
    const offer = document.getElementById('deep-offer');
    if (offer) delete offer.dataset.dismissed;
    showPage('coin');
    setupCoinCoach();
    renderDeepOffer();
}

// 首次使用显示「点铜钱」提示；每卦第一掷之前铜钱都会轻微呼吸提示可点
function setupCoinCoach() {
    const container = document.querySelector('.coins-container');
    if (container) container.classList.add('is-awaiting');
    const coach = document.getElementById('coin-coach');
    if (!coach) return;
    const text = document.getElementById('coin-coach-text');
    if (text) text.textContent = isMobileDevice ? '点一下铜钱，或摇一摇手机，掷出第一爻' : '点一下铜钱，掷出第一爻';
    coach.hidden = readFlag(COIN_COACH_KEY);
}

function hideCoinCoach() {
    const container = document.querySelector('.coins-container');
    if (container) container.classList.remove('is-awaiting');
    const coach = document.getElementById('coin-coach');
    if (coach && !coach.hidden) {
        coach.hidden = true;
        writeFlag(COIN_COACH_KEY, true);
    }
}

function handleThrowClick() {
    if (coinModule.autoThrowing) return;
    if (coinModule.fast) {
        coinModule.throwAll();
    } else {
        coinModule.throwCoins();
    }
}

function setupQuickCast() {
    const input = document.getElementById('quick-cast-input');
    if (!input) return;
    input.checked = readFlag(QUICK_CAST_KEY);
    coinModule.setFast(input.checked);
    input.addEventListener('change', () => {
        writeFlag(QUICK_CAST_KEY, input.checked);
        coinModule.setFast(input.checked);
    });
}

function setReadingBack(visible) {
    const bar = document.getElementById('reading-back');
    if (bar) bar.hidden = !visible;
}

async function handleHexagramComplete(hexagramData) {
    setReadingBack(false);
    state.historyId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    state.historyTs = Date.now();
    showPage('result');
    setupReadingGuide();
    resetFollowUpState();

    const deep = state.deepChosen && deepAvailable();
    state.deepChosen = false;
    setReadingMode(deep ? 'deep' : 'basic', hexagramData);
    rendererModule.showLoading(deep ? DEEP_LOADING_TEXT : '');
    rendererModule.renderHexagramBoard(hexagramData);
    rendererModule.renderUserQuestion(state.userQuestion);

    onDivinationComplete(hexagramData);

    // 检查 API 配置（后端代理或本地 Key）
    const config = apiModule.getConfig();
    
    if (config.useProxy || config.apiKey) {
        // 有可用的 API 配置，直接调用
        await fetchAIInterpretation(hexagramData);
    } else {
        // 没有配置，显示配置弹窗
        elements.apiModal.classList.add('active');
        
        elements.saveApiBtn.onclick = async () => {
            apiModule.saveConfig({
                apiKey: elements.apiKey.value.trim(),
                apiBase: elements.apiBase.value.trim(),
                model: elements.modelName.value.trim()
            });
            elements.apiModal.classList.remove('active');
            await fetchAIInterpretation(hexagramData);
        };
        
        elements.skipApiBtn.onclick = () => {
            elements.apiModal.classList.remove('active');
            showLocalInterpretation(hexagramData);
        };
    }
}

async function fetchAIInterpretation(hexagramData) {
    const config = apiModule.getConfig();
    
    // 优先使用流式响应
    if (config.useProxy && config.useStream) {
        await fetchAIInterpretationStream(hexagramData);
        return;
    }
    
    // 回退到普通请求
    if (state.readingMode === 'deep') rendererModule.showLoading(DEEP_LOADING_TEXT);
    const result = await apiModule.getInterpretation(
        hexagramData,
        state.userQuestion,
        hexagramData.yaoResults,
        readingExtra()
    );
    
    if (result.deepRequired) {
        await fallbackFromDeep(hexagramData, result.error);
    } else if (result.success && result.unclear) {
        showUnclearResult(hexagramData, result.content);
    } else if (result.success) {
        state.currentHexagramData = hexagramData;
        state.currentInterpretation = result.content;
        state.memoryCount = result.memory || 0;
        rendererModule.renderMarkdown(result.content);
        beginFollowUpSession(result.content);
        if (state.readingMode === 'deep') accountModule.refresh();
    } else if (result.invalidQuestion) {
        showUnclearResult(hexagramData, result.error);
    } else if (result.quotaExceeded) {
        showLocalInterpretation(hexagramData, result.error, result.tier);
    } else if (result.useLocal) {
        console.log('使用本地解读:', result.error);
        showLocalInterpretation(hexagramData);
    } else {
        rendererModule.showError(result.error);
        setTimeout(() => showLocalInterpretation(hexagramData), 1500);
    }
}

async function fetchAIInterpretationStream(hexagramData) {
    // 初始化流式渲染
    const deep = state.readingMode === 'deep';
    rendererModule.initStreamRender(deep ? DEEP_LOADING_TEXT : '');
    let streamClosed;
    state.streamClosed = new Promise((resolve) => { streamClosed = resolve; });
    
    const result = await apiModule.getInterpretationStream(
        hexagramData,
        state.userQuestion,
        hexagramData.yaoResults,
        // onChunk - 每次收到内容
        (chunk, fullContent) => {
            rendererModule.appendStreamContent(chunk);
        },
        // onComplete - 完成
        (fullContent, meta) => {
            const finalContent = rendererModule.finishStreamRender();
            if (meta && meta.unclear) {
                showUnclearResult(hexagramData, finalContent);
                return;
            }
            state.currentHexagramData = hexagramData;
            state.currentInterpretation = finalContent;
            state.memoryCount = (meta && meta.memory) || 0;
            beginFollowUpSession(finalContent);
            if (deep) accountModule.refresh();
        },
        // onError - 错误
        (error) => {
            console.error('流式响应错误:', error);
        },
        readingExtra()
    );
    streamClosed();
    
    if (result.deepRequired) {
        await fallbackFromDeep(hexagramData, result.error);
        return;
    }

    if (result.invalidQuestion) {
        showUnclearResult(hexagramData, result.error);
        return;
    }

    // 如果流式失败，使用本地解读
    if (!result.success) {
        console.log('流式响应失败，使用本地解读');
        showLocalInterpretation(hexagramData, result.quotaExceeded ? result.error : '', result.tier);
    }
}

// 所问不清：只给澄清提示，不开追问、不进卦历，引导重新提问
function showUnclearResult(hexagramData, content) {
    state.currentHexagramData = hexagramData;
    state.currentInterpretation = '';
    rendererModule.renderMarkdown(content);
    rendererModule.showNotice('所问之事不够具体，本次不计入次数', {
        label: '重新提问',
        onClick: handleRestartClick
    });
}

function showLocalInterpretation(hexagramData, notice, tier) {
    if (state.readingMode === 'deep') setReadingMode('basic', hexagramData);
    state.localReading = true;
    const interpretation = apiModule.generateLocalInterpretation(
        hexagramData,
        state.userQuestion,
        hexagramData.yaoResults
    );
    // 保存当前卦象和解读用于导出
    state.currentHexagramData = hexagramData;
    state.currentInterpretation = interpretation;
    rendererModule.renderMarkdown(interpretation);
    if (notice) rendererModule.showNotice(notice, quotaAction(tier));
    beginFollowUpSession(interpretation);
}

function persistHistory() {
    if (!accountModule || !state.historyId || !state.currentHexagramData) return Promise.resolve(false);
    const turns = state.followUpHistory.slice(2);
    const followups = [];
    for (let i = 0; i + 1 < turns.length; i += 2) {
        followups.push({ q: turns[i].content, a: turns[i + 1].content });
    }
    return accountModule.saveHistory({
        id: state.historyId,
        ts: state.historyTs,
        question: state.userQuestion,
        hexagramData: state.currentHexagramData,
        interpretation: state.currentInterpretation,
        followups
    });
}

// 从卦历打开：还原卦盘、解读与追问，可在同一卦上继续追问
function openHistoryRecord(item) {
    const hexagramData = item && item.hexagramData;
    if (!hexagramData) return;
    state.userQuestion = item.question;
    state.historyId = item.id;
    state.historyTs = item.ts;
    state.currentHexagramData = hexagramData;
    state.currentInterpretation = item.interpretation || '';

    showPage('result');
    setupReadingGuide();
    resetFollowUpState();
    const dailyNumber = document.getElementById('daily-number');
    if (dailyNumber) dailyNumber.hidden = true;

    rendererModule.renderHexagramBoard(hexagramData);
    rendererModule.renderUserQuestion(item.question);
    rendererModule.renderMarkdown(state.currentInterpretation);
    setReadingMode(hexagramData.readingMode === 'deep' ? 'deep' : 'basic', hexagramData);
    beginFollowUpSession(state.currentInterpretation, { persist: false });

    (item.followups || []).forEach((f) => {
        rendererModule.appendFollowUpUser(f.q);
        rendererModule.initFollowUpStream();
        rendererModule.renderFollowUpMarkdown(f.a);
        state.followUpHistory.push({ role: 'user', content: f.q }, { role: 'assistant', content: f.a });
    });
    state.followUpCount = (item.followups || []).length;
    updateFollowUpLimit();
    renderShareCopies(hexagramData);
    if (tocModule) tocModule.build();
    setReadingBack(true);
    window.scrollTo(0, 0);
}

function maxFollowUps() {
    const limits = apiModule && apiModule.quotaLimits;
    return limits ? limits.followupsPerCast : DEFAULT_MAX_FOLLOWUPS;
}

function resetFollowUpState() {
    state.followUpHistory = [];
    state.followUpCount = 0;
    state.followUpBusy = false;
    if (rendererModule) rendererModule.resetFollowUpThread();
    if (tocModule) tocModule.reset();
    if (elements.followupSection) {
        elements.followupSection.hidden = true;
        elements.followupSection.classList.remove('is-busy', 'is-capped');
    }
    if (elements.followupInput) elements.followupInput.value = '';
    if (elements.followupLimit) elements.followupLimit.textContent = '';
    const cta = document.getElementById('deep-cta');
    if (cta) cta.hidden = true;
    const note = document.getElementById('companion-note');
    if (note) note.hidden = true;
    state.memoryCount = 0;
    state.localReading = false;
}

function beginFollowUpSession(interpretation, options) {
    state.followUpHistory = [
        { role: 'user', content: state.userQuestion },
        { role: 'assistant', content: interpretation || '' }
    ];
    state.followUpCount = 0;
    state.followUpBusy = false;
    if (!options || options.persist !== false) {
        persistHistory().then((saved) => { if (saved) afterReadingSaved(); });
    }
    if (!elements.followupSection) return;
    elements.followupSection.hidden = false;
    elements.followupSection.classList.remove('is-busy', 'is-capped');
    updateFollowUpLimit();
    renderDeepCta();
    if (tocModule) tocModule.build();
}

function updateFollowUpLimit() {
    if (!elements.followupLimit || !elements.followupSection) return;
    const remain = maxFollowUps() - state.followUpCount;
    if (remain <= 0) {
        elements.followupSection.classList.add('is-capped');
        elements.followupLimit.textContent = '本卦追问已满，可再占一卦';
        return;
    }
    elements.followupSection.classList.remove('is-capped');
    elements.followupLimit.textContent = `同一卦还可追问 ${remain} 次`;
}

function setupReadingGuide() {
    const el = document.getElementById('reading-guide');
    const btn = document.getElementById('reading-guide-dismiss');
    if (!el) return;
    let dismissed = false;
    try {
        dismissed = localStorage.getItem(READING_GUIDE_KEY) === '1';
    } catch (e) { /* ignore */ }
    el.hidden = dismissed;
    if (btn && !btn.dataset.bound) {
        btn.dataset.bound = '1';
        btn.addEventListener('click', () => {
            el.hidden = true;
            try { localStorage.setItem(READING_GUIDE_KEY, '1'); } catch (e) { /* ignore */ }
        });
    }
}

async function handleFollowUpSubmit(event) {
    if (event) event.preventDefault();
    if (state.followUpBusy || state.followUpCount >= maxFollowUps()) return;
    if (!state.currentHexagramData) return;

    const text = (elements.followupInput && elements.followupInput.value.trim()) || '';
    const error = questionError(text);
    if (error) {
        apiModule.countRejectedQuestion('followup');
        if (elements.followupLimit) elements.followupLimit.textContent = error;
        if (elements.followupInput) elements.followupInput.focus();
        return;
    }

    state.followUpBusy = true;
    if (elements.followupSection) elements.followupSection.classList.add('is-busy');
    if (elements.followupInput) elements.followupInput.value = '';

    rendererModule.appendFollowUpUser(text);
    rendererModule.initFollowUpStream();

    const extra = Object.assign({
        followUp: text,
        history: state.followUpHistory.slice()
    }, readingExtra());

    const config = apiModule.getConfig();
    let content = '';
    let ok = false;
    let quotaHit = null;
    let unclear = false;

    try {
        if (config.useProxy && config.useStream) {
            const result = await apiModule.getInterpretationStream(
                state.currentHexagramData,
                state.userQuestion,
                state.currentHexagramData.yaoResults,
                (chunk) => rendererModule.appendStreamContent(chunk),
                (full) => {
                    content = rendererModule.finishStreamRender() || full;
                },
                (error) => {
                    console.error('追问流式失败:', error);
                },
                extra
            );
            ok = !!(result && result.success);
            if (ok && !content) content = result.content || rendererModule.getStreamContent();
            if (result && result.quotaExceeded) quotaHit = result;
            if (result && result.unclear) unclear = true;
            if (result && result.invalidQuestion) {
                ok = true;
                unclear = true;
                content = result.error;
                rendererModule.renderFollowUpMarkdown(content);
            }
        }

        if (!ok && !quotaHit) {
            const result = await apiModule.getInterpretation(
                state.currentHexagramData,
                state.userQuestion,
                state.currentHexagramData.yaoResults,
                extra
            );
            if (result.success) {
                content = result.content;
                unclear = !!result.unclear;
            } else if (result.invalidQuestion) {
                content = result.error;
                unclear = true;
            } else if (result.quotaExceeded) {
                quotaHit = result;
            } else {
                content = apiModule.generateLocalFollowUp(
                    state.currentHexagramData,
                    state.userQuestion,
                    text
                );
            }
            if (!quotaHit) rendererModule.renderFollowUpMarkdown(content);
        }

        if (quotaHit) {
            rendererModule.renderFollowUpMarkdown(`> ${quotaHit.error}`);
            if (elements.followupSection) elements.followupSection.classList.add('is-capped');
            if (elements.followupLimit) {
                elements.followupLimit.textContent = quotaHit.error;
                const action = quotaAction(quotaHit.tier);
                if (action) elements.followupLimit.appendChild(RendererModule.actionButton(action));
            }
            return;
        }

        if (unclear) {
            updateFollowUpLimit();
            return;
        }

        state.followUpHistory.push({ role: 'user', content: text });
        state.followUpHistory.push({ role: 'assistant', content: content });
        state.followUpCount += 1;
        updateFollowUpLimit();
        persistHistory();
    } finally {
        state.followUpBusy = false;
        if (elements.followupSection) elements.followupSection.classList.remove('is-busy');
    }
}

function handleRestartClick() {
    state.userQuestion = '';
    state.currentHexagramData = null;
    state.currentInterpretation = '';
    resetFollowUpState();
    setReadingMode('basic', null);
    
    coinModule.reset();
    
    // 重置 UI
    elements.userQuestion.value = '';
    elements.throwBtn.onclick = handleThrowClick;
    
    if (!isMobileDevice) {
        elements.throwBtn.style.display = 'none';
    }
    
    // 返回欢迎页
    showPage('welcome');
    renderVisitCard();
}

// 导出长图
async function handleExportPng() {
    if (!state.currentHexagramData || !state.currentInterpretation) {
        alert('暂无可导出的内容');
        return;
    }
    
    // 更新按钮状态
    const btn = elements.exportPngBtn;
    const originalText = btn.querySelector('.btn-text').textContent;
    btn.querySelector('.btn-text').textContent = '导出中...';
    btn.disabled = true;
    
    try {
        await pngExportModule.exportToPng(
            state.currentHexagramData,
            state.userQuestion,
            state.currentInterpretation,
            (state.followUpHistory || []).slice(2)
        );
    } finally {
        btn.querySelector('.btn-text').textContent = originalText;
        btn.disabled = false;
    }
}

// ========================================
// 裂变 & 留存
// ========================================

// 一次起卦完成后：打卡 + 编号 + 埋点 + 文案 + 日志
function onDivinationComplete(hexagramData) {
    state.currentHexagramData = hexagramData;

    if (window.Analytics) window.Analytics.track('result_view');

    // 打卡（连续观易天数）
    let checkin = null;
    if (appStorage) {
        checkin = appStorage.checkIn();
        refreshStreakChip();
    }

    // 决策日志（本机私密留存）
    if (appStorage) {
        appStorage.addJournal({
            question: state.userQuestion,
            main: hexagramData.main && hexagramData.main.name,
            changed: hexagramData.changed && hexagramData.changed.name,
            advice: ''
        });
    }

    // 今日求卦编号（全局计数）
    updateDailyNumber();

    // 一键分享文案
    renderShareCopies(hexagramData);

    // 达成新里程碑 → 邀请生成成就卡
    if (checkin && checkin.newMilestone) {
        showStreakMilestone(checkin.streak, checkin.newMilestone);
    }
}

// 请求全局编号并展示「今日第 N 位求卦者」
async function updateDailyNumber() {
    const box = document.getElementById('daily-number');
    const rankEl = document.getElementById('daily-rank-value');
    const timesEl = document.getElementById('daily-times-value');
    if (!box || !rankEl || !timesEl) return;
    try {
        const res = await fetch('/api/counter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: appStorage ? appStorage.getDeviceId() : null })
        });
        const data = await res.json();
        const rank = data.rank != null ? data.rank : data.today;
        const times = data.times;
        if (rank != null) {
            rankEl.textContent = rank;
            timesEl.textContent = times != null ? times : '—';
            box.hidden = false;
        }
    } catch (e) {
        // 无后端（如纯静态本地）时静默隐藏
    }
}

// 打开「分享这一卦」（结果卡，卦象符号+卦名，不含所问）——供结果页按钮与浮动条复用
function openResultShare() {
    if (!shareModule) return;
    const h = state.currentHexagramData;
    shareModule.open({
        cardType: 'result',
        ref: 'result',
        title: '分享这一卦',
        hint: '把卦象转给懂的人（不含你的所问）',
        cardData: h ? {
            symbol: h.main && h.main.symbol,
            name: h.main && h.main.name,
            changedName: h.changed && h.changed.name,
            trigram: h.main && h.main.trigramText,
            ganzhi: h.ganzhi && h.ganzhi.text,
            advice: h.main && h.main.nature
        } : {}
    });
}

// 生成结果页的一键分享文案
function renderShareCopies(hexagramData) {
    const section = document.getElementById('share-copy-section');
    const list = document.getElementById('share-copy-list');
    if (!section || !list) return;

    const name = (hexagramData.main && hexagramData.main.name) || '此卦';
    const url = shareModule ? shareModule.buildShareUrl({ ref: 'copy' }) : location.href;

    const copies = [
        `我刚摇到「${name}」卦，竟然有点准…你最近是不是也有拿不定的事？点开摇一卦看看 👉 ${url}`,
        `与其反复纠结，不如问一卦。我抽到了「${name}」，分享给同样在做选择的你： ${url}`,
        `【${name}】今天为自己摇了一卦，心里清楚了不少。免费的，你也静心试试 👉 ${url}`
    ];

    list.innerHTML = '';
    copies.forEach((text) => {
        const item = document.createElement('div');
        item.className = 'share-copy-item';
        item.innerHTML = `<span class="copy-text"></span><span class="copy-icon">点击复制</span>`;
        item.querySelector('.copy-text').textContent = text;
        item.addEventListener('click', () => {
            if (shareModule) {
                shareModule.copyText(text, '文案已复制，去粘贴分享吧');
                if (window.Analytics) window.Analytics.track('share_click', { cardType: 'copy' });
            }
        });
        list.appendChild(item);
    });

    section.hidden = false;
}

// 刷新欢迎页的连续打卡 chip
function refreshStreakChip() {
    const chip = document.getElementById('streak-chip');
    const daysEl = document.getElementById('streak-chip-days');
    if (!chip || !daysEl || !appStorage) return;
    const streak = appStorage.getStreak();
    if (streak > 0) {
        daysEl.textContent = streak;
        chip.hidden = false;
    } else {
        chip.hidden = true;
    }
}

// 展示里程碑弹窗
function showStreakMilestone(streak, milestone) {
    const modal = document.getElementById('streak-modal');
    const title = document.getElementById('streak-modal-title');
    const desc = document.getElementById('streak-modal-desc');
    if (!modal) return;
    const names = { 7: '七日来复', 21: '二十一天养成', 49: '七七四十九' };
    if (title) title.textContent = `连续观易 ${streak} 天 · ${names[milestone] || milestone + '天'}`;
    if (desc) desc.textContent = '坚持不易，把这份坚持晒出去吧';
    modal._milestone = { streak, milestone, name: names[milestone] };
    modal.classList.add('active');
}

// 分享打卡成就卡
function openStreakShare(milestoneInfo) {
    if (!shareModule || !appStorage) return;
    const streak = appStorage.getStreak();
    shareModule.open({
        cardType: 'streak',
        ref: 'streak',
        title: '晒晒我的坚持',
        hint: '连续观易，日日精进',
        cardData: {
            streak,
            milestone: milestoneInfo ? milestoneInfo.milestone : null,
            milestoneName: milestoneInfo ? milestoneInfo.name : null
        }
    });
}

// 欢迎页：处理「替朋友求一卦」落地参数
function handleInviteParams() {
    let params;
    try {
        params = new URLSearchParams(location.search);
    } catch (e) {
        return;
    }
    const forName = params.get('for');
    const topic = params.get('topic');
    if (!forName) return;

    const banner = document.getElementById('invite-banner');
    const title = document.getElementById('invite-banner-title');
    const sub = document.getElementById('invite-banner-sub');
    if (banner) {
        if (title) title.textContent = `${forName}，有人为你求了一卦`;
        if (sub) sub.textContent = topic ? `关于「${topic}」，静心片刻，亲自摇一卦` : '静心片刻，亲自摇一卦';
        banner.hidden = false;
    }
    // 预填问题
    if (topic && elements.userQuestion && !elements.userQuestion.value) {
        elements.userQuestion.value = `关于${topic}，我近期该如何应对？`;
    }
}

// ========================================
// 事件绑定
// ========================================

function bindEvents() {
    // 开始按钮
    elements.startBtn.addEventListener('click', handleStartClick);
    
    // 回车键提交
    elements.userQuestion.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.ctrlKey) {
            elements.startBtn.click();
        }
    });
    elements.userQuestion.addEventListener('input', () => showQuestionHint(''));
    
    // 投掷按钮
    elements.throwBtn.addEventListener('click', handleThrowClick);
    
    // 重新开始
    elements.restartBtn.addEventListener('click', handleRestartClick);

    const backHistory = document.getElementById('reading-back-history');
    const backAccount = document.getElementById('reading-back-account');
    if (backHistory) backHistory.addEventListener('click', () => accountModule && accountModule.openHistory());
    if (backAccount) backAccount.addEventListener('click', () => accountModule && accountModule.open());
    
    // 导出长图
    elements.exportPngBtn.addEventListener('click', handleExportPng);

    if (elements.followupForm) {
        elements.followupForm.addEventListener('submit', handleFollowUpSubmit);
    }
    document.querySelectorAll('.followup-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
            if (!elements.followupInput || state.followUpBusy) return;
            elements.followupInput.value = chip.getAttribute('data-followup') || '';
            elements.followupInput.focus();
        });
    });

    // 分享给朋友 · 欢迎页（品牌卡，可公开晒）
    const shareWelcomeBtn = document.getElementById('share-app-btn-welcome');
    if (shareWelcomeBtn) {
        shareWelcomeBtn.addEventListener('click', () => {
            if (shareModule) shareModule.open({ cardType: 'brand', ref: 'brand' });
        });
    }

    // 分享这一卦 · 结果页（结果卡，卦象符号+卦名，不含所问，偏私密）
    const shareResultBtn = document.getElementById('share-app-btn');
    if (shareResultBtn) shareResultBtn.addEventListener('click', openResultShare);

    // 贴底浮动分享条
    const shareStickyBtn = document.getElementById('share-sticky-btn');
    if (shareStickyBtn) shareStickyBtn.addEventListener('click', openResultShare);

    // 连续打卡 chip → 晒成就卡
    const streakChip = document.getElementById('streak-chip');
    if (streakChip) streakChip.addEventListener('click', () => openStreakShare(null));

    // 里程碑弹窗
    const streakModal = document.getElementById('streak-modal');
    const streakShareBtn = document.getElementById('streak-share-btn');
    const streakLaterBtn = document.getElementById('streak-later-btn');
    const streakCloseBtn = document.getElementById('streak-modal-close');
    const closeStreakModal = () => streakModal && streakModal.classList.remove('active');
    if (streakShareBtn) {
        streakShareBtn.addEventListener('click', () => {
            const info = streakModal ? streakModal._milestone : null;
            closeStreakModal();
            openStreakShare(info);
        });
    }
    if (streakLaterBtn) streakLaterBtn.addEventListener('click', closeStreakModal);
    if (streakCloseBtn) streakCloseBtn.addEventListener('click', closeStreakModal);
    if (streakModal) streakModal.addEventListener('click', (e) => { if (e.target === streakModal) closeStreakModal(); });

    // 替朋友求一卦
    const friendBtn = document.getElementById('friend-invite-btn');
    const inviteModal = document.getElementById('invite-modal');
    const inviteName = document.getElementById('invite-name');
    const inviteTopic = document.getElementById('invite-topic');
    const inviteGenBtn = document.getElementById('invite-generate-btn');
    const inviteCancelBtn = document.getElementById('invite-cancel-btn');
    const inviteCloseBtn = document.getElementById('invite-modal-close');
    const closeInviteModal = () => inviteModal && inviteModal.classList.remove('active');
    if (friendBtn) {
        friendBtn.addEventListener('click', () => {
            if (inviteModal) inviteModal.classList.add('active');
            if (inviteName) inviteName.focus();
        });
    }
    if (inviteCancelBtn) inviteCancelBtn.addEventListener('click', closeInviteModal);
    if (inviteCloseBtn) inviteCloseBtn.addEventListener('click', closeInviteModal);
    if (inviteModal) inviteModal.addEventListener('click', (e) => { if (e.target === inviteModal) closeInviteModal(); });
    if (inviteGenBtn) {
        inviteGenBtn.addEventListener('click', () => {
            const name = (inviteName && inviteName.value.trim()) || '';
            const topic = (inviteTopic && inviteTopic.value.trim()) || '';
            if (!name) {
                if (inviteName) {
                    inviteName.focus();
                    inviteName.classList.add('shake');
                    setTimeout(() => inviteName.classList.remove('shake'), 500);
                }
                return;
            }
            const url = shareModule.buildShareUrl({ for: name, topic: topic || undefined, ref: 'invite' });
            closeInviteModal();
            shareModule.open({
                cardType: 'invite',
                url,
                ref: 'invite',
                title: '替朋友求一卦',
                hint: `把这张「给 ${name} 的卦」发给 TA`,
                cardData: { name, topic }
            });
        });
    }
    
    // 硬币区域两端都可点击；PC 端隐藏按钮
    const coinsContainer = document.querySelector('.coins-container');
    if (coinsContainer) coinsContainer.addEventListener('click', handleThrowClick);
    if (!isMobileDevice) {
        elements.throwBtn.style.display = 'none';
        if (coinsContainer) coinsContainer.classList.add('pc-interactive');
    }
}

// ========================================
// 添加抖动动画样式
// ========================================

function addShakeStyle() {
    const shakeStyle = document.createElement('style');
    shakeStyle.textContent = `
        @keyframes shake {
            0%, 100% { transform: translateX(0); }
            20%, 60% { transform: translateX(-5px); }
            40%, 80% { transform: translateX(5px); }
        }
        .shake {
            animation: shake 0.5s ease;
            border-color: #c41e3a !important;
        }
    `;
    document.head.appendChild(shakeStyle);
}

// ========================================
// 填充 API 配置表单
// ========================================

function fillApiForm() {
    const config = apiModule.getConfig();
    if (elements.apiKey) elements.apiKey.value = config.apiKey || '';
    if (elements.apiBase) elements.apiBase.value = config.apiBase || 'https://api.siliconflow.cn/v1';
    if (elements.modelName) elements.modelName.value = config.model || 'Pro/zai-org/GLM-4.7';
}

// ========================================
// 初始化应用
// ========================================

async function init() {
    checkDeviceType();
    initElements();

    if (isMobileDevice) {
        const throwLabel = document.querySelector('[data-step-throw-label]');
        if (throwLabel) throwLabel.textContent = '摇六次铜钱';
    }
    
    // 提前更新文本，以免出现闪烁
    if (elements.throwResult) {
        const resultSpan = elements.throwResult.querySelector('.result-text');
        if (resultSpan) {
            resultSpan.textContent = isMobileDevice ? '摇晃手机，或点铜钱、点下方按钮掷出' : '点击上方硬币区域掷出铜钱';
        }
    }
    
    initModules();
    bindEvents();
    setupQuickCast();
    addShakeStyle();

    // 裂变 & 留存初始化：访问计数、来源落地、邀请落地、打卡 chip
    if (appStorage) appStorage.recordVisit();
    if (window.Analytics) {
        window.Analytics.initRef();
        window.Analytics.trackLandingIfReferred();
    }
    handleInviteParams();
    refreshStreakChip();

    // 检查后端代理是否可用
    const proxyAvailable = await apiModule.checkProxyAvailable();
    console.log('后端代理状态:', proxyAvailable ? '可用' : '不可用');
    await accountModule.refresh();
    
    // 如果后端代理可用，隐藏 API 配置相关提示
    if (proxyAvailable) {
        console.log('使用后端代理模式，API Key 已在服务器配置');
    } else {
        fillApiForm();
    }
}

// DOM 加载完成后初始化
document.addEventListener('DOMContentLoaded', init);
