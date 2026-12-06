/**
 * 六爻纳甲排盘（浏览器 + Node 共用）
 * ==========================================
 * 京房八宫、纳甲、世应、六亲、六神、旬空、伏神，以及月建 / 日辰对各爻的作用与动爻变化。
 * 卦的二进制自初爻向上，1 为阳；与 GanzhiModule.describeFromBinary 一致。
 */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.NajiaModule = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const STEMS = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
    const BRANCHES = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
    const BRANCH_ELEMENT = ['水', '土', '木', '木', '土', '火', '火', '土', '金', '金', '土', '水'];
    const ELEMENTS = ['木', '火', '土', '金', '水'];
    const YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];
    const GODS = ['青龙', '朱雀', '勾陈', '螣蛇', '白虎', '玄武'];
    const PALACE_STAGES = ['本宫', '一世', '二世', '三世', '四世', '五世', '游魂', '归魂'];
    const STAGE_SHI = [6, 1, 2, 3, 4, 5, 4, 3];

    // 内卦三爻 / 外卦三爻的天干与地支（自下而上）
    const TRIGRAMS = {
        '111': { name: '乾', element: '金', inner: ['甲', '子寅辰'], outer: ['壬', '午申戌'] },
        '000': { name: '坤', element: '土', inner: ['乙', '未巳卯'], outer: ['癸', '丑亥酉'] },
        '100': { name: '震', element: '木', inner: ['庚', '子寅辰'], outer: ['庚', '午申戌'] },
        '011': { name: '巽', element: '木', inner: ['辛', '丑亥酉'], outer: ['辛', '未巳卯'] },
        '010': { name: '坎', element: '水', inner: ['戊', '寅辰午'], outer: ['戊', '申戌子'] },
        '101': { name: '离', element: '火', inner: ['己', '卯丑亥'], outer: ['己', '酉未巳'] },
        '001': { name: '艮', element: '土', inner: ['丙', '辰午申'], outer: ['丙', '戌子寅'] },
        '110': { name: '兑', element: '金', inner: ['丁', '巳卯丑'], outer: ['丁', '亥酉未'] }
    };

    const CLASH = { 子: '午', 午: '子', 丑: '未', 未: '丑', 寅: '申', 申: '寅', 卯: '酉', 酉: '卯', 辰: '戌', 戌: '辰', 巳: '亥', 亥: '巳' };
    const COMBINE = { 子: '丑', 丑: '子', 寅: '亥', 亥: '寅', 卯: '戌', 戌: '卯', 辰: '酉', 酉: '辰', 巳: '申', 申: '巳', 午: '未', 未: '午' };
    const ADVANCE = { 亥: '子', 寅: '卯', 巳: '午', 申: '酉', 丑: '辰', 辰: '未', 未: '戌', 戌: '丑' };

    function generates(a, b) {
        return ELEMENTS[(ELEMENTS.indexOf(a) + 1) % 5] === b;
    }

    function overcomes(a, b) {
        return ELEMENTS[(ELEMENTS.indexOf(a) + 2) % 5] === b;
    }

    // 以 self 为「我」，看 other 对应的六亲
    function relationOf(self, other) {
        if (self === other) return '兄弟';
        if (generates(other, self)) return '父母';
        if (generates(self, other)) return '子孙';
        if (overcomes(other, self)) return '官鬼';
        return '妻财';
    }

    function flip(binary, positions) {
        const bits = binary.split('');
        positions.forEach((p) => { bits[p] = bits[p] === '1' ? '0' : '1'; });
        return bits.join('');
    }

    // 二进制 → { palace: 宫卦（经卦二进制）, stage, shi }
    const PALACE_INDEX = (function () {
        const index = {};
        Object.keys(TRIGRAMS).forEach((t) => {
            const pure = t + t;
            const seq = [pure];
            for (let i = 1; i <= 5; i++) seq.push(flip(pure, Array.from({ length: i }, (_, k) => k)));
            seq.push(flip(seq[5], [3]));
            seq.push(flip(seq[6], [0, 1, 2]));
            seq.forEach((b, stage) => { index[b] = { palace: t, stage, shi: STAGE_SHI[stage] }; });
        });
        return index;
    }());

    function pillarParts(pillar) {
        const s = String(pillar || '');
        const stem = STEMS.indexOf(s[0]);
        const branch = BRANCHES.indexOf(s[1]);
        return stem >= 0 && branch >= 0 ? { stem, branch } : null;
    }

    function voidBranches(dayPillar) {
        const p = pillarParts(dayPillar);
        if (!p) return [];
        let idx = 0;
        for (let i = 0; i < 60; i++) {
            if (i % 10 === p.stem && i % 12 === p.branch) { idx = i; break; }
        }
        const xunStart = idx - (idx % 10);
        return [BRANCHES[(xunStart + 10) % 12], BRANCHES[(xunStart + 11) % 12]];
    }

    // 只排地支与五行，六亲由调用方按宫五行另算
    function rawLines(binary) {
        const lower = TRIGRAMS[binary.slice(0, 3)];
        const upper = TRIGRAMS[binary.slice(3, 6)];
        if (!lower || !upper) return null;
        return [0, 1, 2, 3, 4, 5].map((i) => {
            const [stem, branches] = i < 3 ? lower.inner : upper.outer;
            const branch = branches[i % 3];
            return { stem, branch, element: BRANCH_ELEMENT[BRANCHES.indexOf(branch)] };
        });
    }

    // 旺相休囚死：以月令五行为准
    function seasonState(monthElement, element) {
        if (!monthElement) return '';
        if (monthElement === element) return '旺';
        if (generates(monthElement, element)) return '相';
        if (generates(element, monthElement)) return '休';
        if (overcomes(element, monthElement)) return '囚';
        return '死';
    }

    function dayEffect(dayBranch, branch, element) {
        if (!dayBranch) return '';
        if (dayBranch === branch) return '临日';
        if (CLASH[dayBranch] === branch) return '日冲';
        if (COMBINE[dayBranch] === branch) return '日合';
        const dayElement = BRANCH_ELEMENT[BRANCHES.indexOf(dayBranch)];
        if (dayElement === element) return '日扶';
        if (generates(dayElement, element)) return '日生';
        if (overcomes(dayElement, element)) return '日克';
        return '';
    }

    function changeEffects(from, to, ctx) {
        const out = [];
        if (generates(to.element, from.element)) out.push('回头生');
        else if (overcomes(to.element, from.element)) out.push('回头克');
        if (ADVANCE[from.branch] === to.branch) out.push('化进神');
        else if (ADVANCE[to.branch] === from.branch) out.push('化退神');
        if (ctx.voids.includes(to.branch)) out.push('化空');
        if (ctx.monthBranch && CLASH[ctx.monthBranch] === to.branch) out.push('化月破');
        if (CLASH[from.branch] === to.branch) out.push('反吟');
        return out;
    }

    function pairsAll(lines, table) {
        return lines && [0, 1, 2].every((i) => table[lines[i].branch] === lines[i + 3].branch);
    }

    /**
     * @param {string} binary 本卦，自初爻向上
     * @param {string|null} changedBinary 变卦；无动爻传 null
     * @param {{ month?: string, day?: string }} ganzhi 月柱、日柱，如「丙子」
     */
    function build(binary, changedBinary, ganzhi) {
        const info = PALACE_INDEX[binary];
        const lines = rawLines(binary);
        if (!info || !lines) return null;
        const palace = TRIGRAMS[info.palace];
        const shi = info.shi;
        const ying = shi > 3 ? shi - 3 : shi + 3;

        const day = pillarParts(ganzhi && ganzhi.day);
        const month = pillarParts(ganzhi && ganzhi.month);
        const dayBranch = day ? BRANCHES[day.branch] : '';
        const monthBranch = month ? BRANCHES[month.branch] : '';
        const monthElement = month ? BRANCH_ELEMENT[month.branch] : '';
        const voids = voidBranches(ganzhi && ganzhi.day);
        const godStart = day ? [0, 0, 1, 1, 2, 3, 4, 4, 5, 5][day.stem] : -1;
        const ctx = { voids, monthBranch };

        const changedLines = changedBinary && changedBinary !== binary ? rawLines(changedBinary) : null;
        const pureLines = rawLines(info.palace + info.palace);

        const result = lines.map((l, i) => {
            const moving = !!changedLines && binary[i] !== changedBinary[i];
            const line = {
                pos: i + 1,
                name: YAO_NAMES[i],
                yang: binary[i] === '1',
                moving,
                stem: l.stem,
                branch: l.branch,
                element: l.element,
                relation: relationOf(palace.element, l.element),
                god: godStart >= 0 ? GODS[(godStart + i) % 6] : '',
                shi: i + 1 === shi,
                ying: i + 1 === ying,
                void: voids.includes(l.branch),
                monthBreak: !!monthBranch && CLASH[monthBranch] === l.branch,
                atMonth: !!monthBranch && monthBranch === l.branch,
                season: seasonState(monthElement, l.element),
                dayEffect: dayEffect(dayBranch, l.branch, l.element),
                hidden: null,
                change: null
            };
            if (moving) {
                const c = changedLines[i];
                line.change = {
                    branch: c.branch,
                    element: c.element,
                    relation: relationOf(palace.element, c.element),
                    effects: changeEffects(l, c, ctx)
                };
            }
            return line;
        });

        const present = new Set(result.map((l) => l.relation));
        const missing = ['父母', '兄弟', '官鬼', '妻财', '子孙'].filter((r) => !present.has(r));
        pureLines.forEach((p, i) => {
            const relation = relationOf(palace.element, p.element);
            if (missing.includes(relation)) result[i].hidden = { relation, branch: p.branch, element: p.element };
        });

        return {
            palace: palace.name,
            palaceElement: palace.element,
            stage: PALACE_STAGES[info.stage],
            shi,
            ying,
            sixClash: pairsAll(lines, CLASH),
            sixCombine: pairsAll(lines, COMBINE),
            changedSixClash: !!changedLines && pairsAll(changedLines, CLASH),
            voids,
            monthBranch,
            dayBranch,
            missing,
            lines: result
        };
    }

    function lineTags(l) {
        const tags = [];
        if (l.shi) tags.push('世');
        if (l.ying) tags.push('应');
        if (l.void) tags.push('旬空');
        if (l.monthBreak) tags.push('月破');
        if (l.atMonth) tags.push('临月建');
        return tags;
    }

    // 给模型读的文字版盘面，自上爻往下排，和传统装卦一致
    function formatText(chart) {
        if (!chart) return '';
        const head = [
            `宫位：${chart.palace}宫（${chart.palaceElement}）${chart.stage}，世在${YAO_NAMES[chart.shi - 1]}，应在${YAO_NAMES[chart.ying - 1]}`,
            `旬空：${chart.voids.join('、') || '—'}；月建 ${chart.monthBranch || '—'}，日辰 ${chart.dayBranch || '—'}`
        ];
        const flags = [];
        if (chart.sixClash) flags.push('本卦为六冲卦');
        if (chart.sixCombine) flags.push('本卦为六合卦');
        if (chart.changedSixClash) flags.push('变卦为六冲卦');
        if (chart.missing.length) flags.push(`卦中缺${chart.missing.join('、')}（见伏神）`);
        if (flags.length) head.push(flags.join('；'));

        const rows = chart.lines.slice().reverse().map((l) => {
            let s = `${l.name} ${l.god} ${l.relation}${l.stem}${l.branch}${l.element} ${l.yang ? '阳' : '阴'}`;
            const tags = lineTags(l);
            if (tags.length) s += ` [${tags.join('、')}]`;
            s += ` 月令${l.season}${l.dayEffect ? '、' + l.dayEffect : ''}`;
            if (l.change) {
                s += ` ○动 → 化${l.change.relation}${l.change.branch}${l.change.element}`;
                if (l.change.effects.length) s += `（${l.change.effects.join('、')}）`;
            }
            if (l.hidden) s += ` ｜伏神：${l.hidden.relation}${l.hidden.branch}${l.hidden.element}`;
            return s;
        });
        return head.concat(['六爻（自上而下）：'], rows).join('\n');
    }

    return { build, formatText, voidBranches, relationOf, YAO_NAMES };
}));
