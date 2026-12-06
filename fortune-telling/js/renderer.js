/**
 * 渲染模块 - 卦盘、Markdown、追问
 * ==========================================
 */

class RendererModule {
    constructor() {
        this.aiResponseElement = null;
        this.hexagramBoardElement = null;
        this.castMetaElement = null;
        this.boardLegendElement = null;
        this.displayQuestionElement = null;
        this.followupThreadElement = null;
        this.streamContainer = null;
        this.streamBuffer = '';
        this.najiaChartElement = null;
        this.classicCardElement = null;
        this.classicBodyElement = null;
    }

    init(options) {
        this.aiResponseElement = options.aiResponse;
        this.hexagramBoardElement = options.hexagramBoard;
        this.castMetaElement = options.castMeta;
        this.boardLegendElement = options.boardLegend;
        this.displayQuestionElement = options.displayQuestion;
        this.followupThreadElement = options.followupThread;
        this.najiaChartElement = options.najiaChart;
        this.classicCardElement = options.classicCard;
        this.classicBodyElement = options.classicBody;
    }

    // 卦名链到对应的原文页；没有该页时退回纯文本
    guaLink(name, escaped) {
        const slug = typeof ZHOUYI !== 'undefined' && ZHOUYI.slug && ZHOUYI.slug[name];
        if (!slug) return escaped;
        return `<a class="gua-link" href="gua/${slug}" target="_blank" rel="noopener">${escaped}</a>`;
    }

    // 可点的术语，解释由 Glossary 提供；词不在表里时退回纯文本
    termButton(term) {
        if (typeof Glossary === 'undefined' || !Glossary.explain(term)) return this.escapeHtml(term);
        return `<button type="button" class="term" data-term="${this.escapeHtml(term)}">${this.escapeHtml(term)}</button>`;
    }

    escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    closeUnmatchedMarkdown(text) {
        if (!text) return '';
        let out = String(text);
        const boldMarks = out.match(/\*\*/g);
        if (boldMarks && boldMarks.length % 2 === 1) {
            out = out.replace(/\*\*(?![\s\S]*\*\*)/, '');
        }
        return out;
    }

    emphasizeGanzhiLabel(html) {
        return String(html || '').replace(/起卦日辰/g, (match, offset, src) => {
            const before = src.slice(0, offset);
            if (before.lastIndexOf('<strong') > before.lastIndexOf('</strong>')) return match;
            const lt = before.lastIndexOf('<');
            const gt = before.lastIndexOf('>');
            if (lt > gt) return match;
            return '<strong>起卦日辰</strong>';
        });
    }

    static normalizeMarkdown(text) {
        let out = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
        // 模型偶尔把整篇包进 ```markdown 代码块，流式时结尾围栏可能还没到
        out = out.replace(/^\s*```(?:markdown|md)?[ \t]*\n/i, '');
        out = out.replace(/\n[ \t]*```[ \t]*$/, '');
        out = out.replace(/^([ \t]{0,3}#{1,6})(?=[^\s#])/gm, '$1 ');
        return out;
    }

    // marked 对中文标点旁的 ** 常不识别（如 **「某某」**），兜底转成加粗
    static boldLeftoverStars(html) {
        return String(html || '').replace(/\*\*([^*<>\n]+?)\*\*/g, '<strong>$1</strong>');
    }

    static emphasizeYiJi(html) {
        return String(html || '').replace(/<li>(\s*(?:<p>)?)(宜|忌|不宜)([：:])/g, '<li>$1<strong>$2</strong>$3');
    }

    parseMarkdown(text, sanitize) {
        const normalized = RendererModule.normalizeMarkdown(text);
        const source = sanitize ? this.closeUnmatchedMarkdown(normalized) : normalized;
        const html = typeof marked !== 'undefined'
            ? (marked.setOptions({ breaks: true, gfm: true }), marked.parse(source))
            : this.escapeHtml(source).replace(/\n/g, '<br>');
        return this.linkTerms(this.emphasizeGanzhiLabel(RendererModule.emphasizeYiJi(RendererModule.boldLeftoverStars(html))));
    }

    // 给正文里第一次出现的术语加上点按解释，跳过 HTML 标签内的文字
    linkTerms(html) {
        if (typeof Glossary === 'undefined') return html;
        const seen = this.termSeen || new Set();
        return String(html).split(/(<[^>]+>)/).map((part) => (part.startsWith('<') ? part : Glossary.link(part, seen))).join('');
    }

    yaoClass(yao) {
        if (yao.moving) return yao.type === 'yang' ? 'yang-moving' : 'yin-moving';
        if (yao.wasMoving) return yao.type === 'yang' ? 'yang yao-changed' : 'yin yao-changed';
        return yao.type;
    }

    yaoVisualHtml(yaoResults) {
        const lines = [];
        for (let i = 5; i >= 0; i--) {
            const yao = yaoResults[i];
            if (!yao) continue;
            lines.push(`<div class="yao-line ${this.yaoClass(yao)}"></div>`);
        }
        return lines.join('');
    }

    yaoListHtml(yaoResults) {
        const names = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
        return `<ul class="hex-yao-list">${yaoResults.map((yao, i) => {
            const moving = yao.moving ? '<span class="hex-yao-badge">动</span>' : '';
            const changed = yao.wasMoving ? '<span class="hex-yao-badge muted">变</span>' : '';
            const typeText = yao.type === 'yang' ? '阳' : '阴';
            return `<li class="${yao.moving ? 'is-moving' : ''} ${yao.wasMoving ? 'is-changed' : ''}">
                <span>${names[i]}</span>
                <span>${typeText}${moving}${changed}</span>
            </li>`;
        }).join('')}</ul>`;
    }

    hexColumnHtml(hex, yaoResults, kicker, hint) {
        const name = this.escapeHtml(hex && hex.name);
        const trigram = this.escapeHtml(hex && (hex.trigramText || hex.symbol || ''));
        const nature = this.escapeHtml(hex && hex.nature);
        return `
            <div class="hex-column">
                <span class="hex-kicker">${this.escapeHtml(kicker)} · ${this.escapeHtml(hint)}</span>
                <div class="hex-visual">${this.yaoVisualHtml(yaoResults)}</div>
                <h3 class="hex-name">${this.guaLink(hex && hex.name, name)}</h3>
                ${trigram ? `<p class="hex-trigram">${trigram}</p>` : ''}
                ${nature ? `<p class="hex-nature">「${nature}」</p>` : ''}
                ${this.yaoListHtml(yaoResults)}
            </div>
        `;
    }

    changedYaoResults(yaoResults) {
        return (yaoResults || []).map((yao) => ({
            type: yao.moving ? (yao.type === 'yang' ? 'yin' : 'yang') : yao.type,
            moving: false,
            wasMoving: !!yao.moving
        }));
    }

    renderHexagramBoard(hexagramData) {
        if (!this.hexagramBoardElement || !hexagramData) return;

        const mainHtml = this.hexColumnHtml(
            hexagramData.main,
            hexagramData.yaoResults || [],
            '本卦',
            '当前处境'
        );

        let changedHtml;
        if (hexagramData.changed) {
            changedHtml = this.hexColumnHtml(
                hexagramData.changed,
                this.changedYaoResults(hexagramData.yaoResults),
                '变卦',
                '变化趋向'
            );
            this.hexagramBoardElement.classList.remove('single');
        } else {
            changedHtml = `
                <div class="hex-column hex-column-quiet">
                    <span class="hex-kicker">变卦 · 尚未起变</span>
                    <p class="hex-quiet-copy">六爻安静，事态未起变。先把本卦当作当前处境来看。</p>
                </div>
            `;
            this.hexagramBoardElement.classList.add('single');
        }

        this.hexagramBoardElement.innerHTML = mainHtml + changedHtml;

        if (this.boardLegendElement) {
            this.boardLegendElement.textContent = hexagramData.changed
                ? '本卦看处境 · 动爻看转折 · 变卦看趋向'
                : '本卦看处境 · 六爻安静，先守住当下';
        }

        this.renderCastMeta(hexagramData);
        this.renderClassic(hexagramData);
    }

    // 本卦原文：卦辞、大象、本次动爻的爻辞，有变卦时再加变卦卦辞
    renderClassic(hexagramData) {
        const card = this.classicCardElement;
        const body = this.classicBodyElement;
        const data = typeof ZHOUYI !== 'undefined' ? ZHOUYI : null;
        if (!card || !body || !data) return;

        const main = data.get(hexagramData.main && hexagramData.main.name);
        if (!main) { card.hidden = true; return; }

        const link = (s) => (typeof Glossary !== 'undefined' ? Glossary.link(s, this.termSeen) : this.escapeHtml(s));
        const row = (label, text, plain) => `
            <div class="classic-row">
                <span class="classic-label">${this.escapeHtml(label)}</span>
                <p class="classic-text">${this.escapeHtml(text)}</p>
                ${plain ? `<p class="classic-plain">${link(plain)}</p>` : ''}
            </div>`;

        let html = row('卦辞', main.gua, main.guaPlain) + row('大象', main.image, main.imagePlain);
        (hexagramData.movingPositions || []).forEach((pos) => {
            const line = main.lines[pos - 1];
            if (line) html += row(line.name, line.text, line.plain);
        });

        const changed = hexagramData.changed && data.get(hexagramData.changed.name);
        if (changed) html += row('变卦 · ' + changed.name, changed.gua, changed.guaPlain);

        body.innerHTML = html;
        card.hidden = false;
    }

    renderCastMeta(hexagramData) {
        if (!this.castMetaElement) return;
        const g = hexagramData && hexagramData.ganzhi;
        if (!g) {
            this.castMetaElement.hidden = true;
            this.castMetaElement.innerHTML = '';
            return;
        }
        this.castMetaElement.hidden = false;
        this.castMetaElement.innerHTML = `
            <span class="cast-meta-label">起卦日辰</span>
            <span>${this.escapeHtml(g.year)}年</span>
            <span>${this.escapeHtml(g.month)}月</span>
            <span>${this.escapeHtml(g.day)}日</span>
            <span>${this.escapeHtml(g.hour)}时</span>
        `;
    }

    renderUserQuestion(question) {
        if (this.displayQuestionElement) {
            this.displayQuestionElement.textContent = question;
        }
    }

    static loadingHtml(compact) {
        return `
            <div class="loading-indicator${compact ? ' is-compact' : ''}">
                <div class="loading-spinner"></div>
                <span>天机推演中...</span>
            </div>
        `;
    }

    showLoading() {
        if (!this.aiResponseElement) return;
        this.aiResponseElement.innerHTML = RendererModule.loadingHtml();
    }

    // 纳甲装卦表，自上爻往下排；chart 为 NajiaModule.build 的结果，传 null 隐藏
    renderNajiaChart(chart) {
        const el = this.najiaChartElement;
        if (!el) return;
        if (!chart) {
            el.hidden = true;
            el.innerHTML = '';
            return;
        }
        const esc = (s) => this.escapeHtml(s);
        const flags = [];
        if (chart.sixClash) flags.push('六冲卦');
        if (chart.sixCombine) flags.push('六合卦');
        const rows = chart.lines.slice().reverse().map((l) => {
            const tags = [];
            if (l.void) tags.push('<span class="najia-tag">空</span>');
            if (l.monthBreak) tags.push('<span class="najia-tag">破</span>');
            const mark = l.shi ? '<span class="najia-mark is-shi">世</span>' : (l.ying ? '<span class="najia-mark">应</span>' : '');
            const change = l.change
                ? `${esc(l.change.relation)}${esc(l.change.branch)}${esc(l.change.element)}`
                : '';
            const hidden = l.hidden
                ? `<span class="najia-hidden">伏 ${esc(l.hidden.relation)}${esc(l.hidden.branch)}${esc(l.hidden.element)}</span>`
                : '';
            return `
                <tr class="${l.moving ? 'is-moving' : ''}">
                    <td class="najia-god">${esc(l.god)}</td>
                    <td class="najia-rel">${esc(l.relation)}<b>${esc(l.branch)}${esc(l.element)}</b>${hidden}</td>
                    <td class="najia-yao"><span class="najia-line ${l.yang ? 'yang' : 'yin'}${l.moving ? ' moving' : ''}"></span></td>
                    <td class="najia-mark-cell">${mark}${tags.join('')}</td>
                    <td class="najia-change">${change ? `→ ${change}` : ''}</td>
                </tr>
            `;
        }).join('');
        el.innerHTML = `
            <div class="najia-head">
                <span class="najia-title">纳甲装卦</span>
                <span>${esc(chart.palace)}宫（${esc(chart.palaceElement)}）· ${esc(chart.stage)}卦</span>
                <span>旬空 ${esc(chart.voids.join('、') || '—')}</span>
                ${flags.map((f) => `<span>${esc(f)}</span>`).join('')}
            </div>
            <table class="najia-table">
                <thead><tr>${['六神', '六亲', '爻', '世应', '变爻'].map((t) => `<th>${this.termButton(t)}</th>`).join('')}</tr></thead>
                <tbody>${rows}</tbody>
            </table>
        `;
        el.hidden = false;
    }

    showError(message) {
        if (!this.aiResponseElement) return;
        this.aiResponseElement.innerHTML = `
            <div class="ai-error">AI解卦服务暂时不可用：${this.escapeHtml(message)}</div>
        `;
    }

    static actionButton(action) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'quota-action';
        btn.textContent = action.label;
        btn.addEventListener('click', action.onClick);
        return btn;
    }

    showNotice(message, action) {
        if (!this.aiResponseElement || !message) return;
        const el = document.createElement('div');
        el.className = 'quota-notice';
        el.textContent = message;
        if (action) el.appendChild(RendererModule.actionButton(action));
        this.aiResponseElement.prepend(el);
    }

    renderMarkdown(text) {
        if (!this.aiResponseElement) return;
        this.termSeen = new Set();
        this.aiResponseElement.innerHTML = `<div class="markdown-content">${this.parseMarkdown(text, true)}</div>`;
    }

    initStreamRender() {
        if (!this.aiResponseElement) return;
        this.termSeen = new Set();
        this.streamBuffer = '';
        // 加载提示放在流式容器内，首段正文到达时被 appendStreamContent 覆盖（模型思考期间不会留白）
        this.aiResponseElement.innerHTML = `<div class="markdown-content stream-content">${RendererModule.loadingHtml()}</div>`;
        this.streamContainer = this.aiResponseElement.querySelector('.markdown-content');
        if (typeof marked !== 'undefined') {
            marked.setOptions({ breaks: true, gfm: true });
        }
    }

    appendStreamContent(chunk) {
        if (!this.streamContainer) return;
        this.streamBuffer += chunk;
        this.streamContainer.innerHTML = this.parseMarkdown(this.streamBuffer);
    }

    finishStreamRender() {
        if (this.streamContainer) {
            this.streamBuffer = this.closeUnmatchedMarkdown(this.streamBuffer);
            this.streamContainer.classList.add('finished');
            this.streamContainer.innerHTML = this.parseMarkdown(this.streamBuffer, true);
        }
        return this.streamBuffer;
    }

    getStreamContent() {
        return this.streamBuffer;
    }

    resetFollowUpThread() {
        if (this.followupThreadElement) this.followupThreadElement.innerHTML = '';
        this.streamContainer = null;
        this.streamBuffer = '';
    }

    appendFollowUpUser(text) {
        if (!this.followupThreadElement) return;
        const el = document.createElement('div');
        el.className = 'followup-turn followup-user';
        const label = document.createElement('span');
        label.className = 'followup-label';
        label.textContent = '追问';
        const body = document.createElement('p');
        body.textContent = text;
        el.appendChild(label);
        el.appendChild(body);
        this.followupThreadElement.appendChild(el);
    }

    initFollowUpStream() {
        if (!this.followupThreadElement) return;
        const wrap = document.createElement('div');
        wrap.className = 'followup-turn followup-assistant';
        const label = document.createElement('span');
        label.className = 'followup-label';
        label.textContent = '补解';
        const content = document.createElement('div');
        content.className = 'markdown-content stream-content';
        content.innerHTML = RendererModule.loadingHtml(true);
        wrap.appendChild(label);
        wrap.appendChild(content);
        this.followupThreadElement.appendChild(wrap);
        this.streamBuffer = '';
        this.streamContainer = content;
        if (typeof marked !== 'undefined') {
            marked.setOptions({ breaks: true, gfm: true });
        }
        wrap.scrollIntoView({ block: 'nearest' });
    }

    renderFollowUpMarkdown(text) {
        if (!this.streamContainer) this.initFollowUpStream();
        if (!this.streamContainer) return;
        this.streamBuffer = text;
        this.streamContainer.classList.add('finished');
        this.streamContainer.innerHTML = this.parseMarkdown(text, true);
    }
}

window.RendererModule = RendererModule;
