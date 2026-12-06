const test = require('node:test');
const assert = require('node:assert');
const { build, formatText, voidBranches } = require('../js/najia.js');

// 二进制自初爻向上：下卦三位在前，上卦三位在后
const T = { 乾: '111', 坤: '000', 震: '100', 巽: '011', 坎: '010', 离: '101', 艮: '001', 兑: '110' };
const hex = (upper, lower) => T[lower] + T[upper];
const row = (chart) => chart.lines.map((l) => `${l.relation}${l.branch}${l.element}`).join(' ');

test('八宫归属与世应', () => {
    const cases = [
        ['乾', '乾', '乾', '本宫', 6, 3],
        ['乾', '巽', '乾', '一世', 1, 4], // 天风姤
        ['乾', '坤', '乾', '三世', 3, 6], // 天地否
        ['离', '坤', '乾', '游魂', 4, 1], // 火地晋
        ['离', '乾', '乾', '归魂', 3, 6], // 火天大有
        ['坎', '震', '坎', '二世', 2, 5], // 水雷屯
        ['坤', '乾', '坤', '三世', 3, 6], // 地天泰
        ['兑', '坎', '兑', '一世', 1, 4], // 泽水困
        ['震', '兑', '兑', '归魂', 3, 6], // 雷泽归妹
        ['巽', '艮', '艮', '归魂', 3, 6] // 风山渐
    ];
    for (const [upper, lower, palace, stage, shi, ying] of cases) {
        const c = build(hex(upper, lower), null, {});
        assert.deepStrictEqual([c.palace, c.stage, c.shi, c.ying], [palace, stage, shi, ying], `${upper}${lower}`);
    }
});

test('64 卦都能归宫，且每宫 8 卦', () => {
    const count = {};
    for (let i = 0; i < 64; i++) {
        const c = build(i.toString(2).padStart(6, '0'), null, {});
        assert.ok(c, `卦 ${i}`);
        count[c.palace] = (count[c.palace] || 0) + 1;
    }
    assert.deepStrictEqual(Object.values(count), [8, 8, 8, 8, 8, 8, 8, 8]);
});

test('纳甲与六亲', () => {
    assert.strictEqual(row(build(hex('乾', '乾'), null, {})), '子孙子水 妻财寅木 父母辰土 官鬼午火 兄弟申金 父母戌土');
    assert.strictEqual(row(build(hex('乾', '巽'), null, {})), '父母丑土 子孙亥水 兄弟酉金 官鬼午火 兄弟申金 父母戌土');
    assert.strictEqual(row(build(hex('坎', '震'), null, {})), '兄弟子水 子孙寅木 官鬼辰土 父母申金 官鬼戌土 兄弟子水');
    assert.strictEqual(row(build(hex('坤', '乾'), null, {})), '妻财子水 官鬼寅木 兄弟辰土 兄弟丑土 妻财亥水 子孙酉金');
    assert.strictEqual(row(build(hex('离', '离'), null, {})), '父母卯木 子孙丑土 官鬼亥水 妻财酉金 子孙未土 兄弟巳火');
});

test('伏神：天风姤缺妻财，寅木伏于二爻亥水之下', () => {
    const c = build(hex('乾', '巽'), null, {});
    assert.deepStrictEqual(c.missing, ['妻财']);
    assert.deepStrictEqual(c.lines[1].hidden, { relation: '妻财', branch: '寅', element: '木' });
    assert.strictEqual(c.lines.filter((l) => l.hidden).length, 1);
});

test('六神按日干起初爻', () => {
    const gods = (day) => build(hex('乾', '乾'), null, { day }).lines.map((l) => l.god).join('');
    assert.strictEqual(gods('甲子'), '青龙朱雀勾陈螣蛇白虎玄武');
    assert.strictEqual(gods('丁卯'), '朱雀勾陈螣蛇白虎玄武青龙');
    assert.strictEqual(gods('戊辰'), '勾陈螣蛇白虎玄武青龙朱雀');
    assert.strictEqual(gods('己巳'), '螣蛇白虎玄武青龙朱雀勾陈');
    assert.strictEqual(gods('辛未'), '白虎玄武青龙朱雀勾陈螣蛇');
    assert.strictEqual(gods('癸酉'), '玄武青龙朱雀勾陈螣蛇白虎');
});

test('旬空', () => {
    assert.deepStrictEqual(voidBranches('甲子'), ['戌', '亥']);
    assert.deepStrictEqual(voidBranches('丙寅'), ['戌', '亥']);
    assert.deepStrictEqual(voidBranches('甲戌'), ['申', '酉']);
    assert.deepStrictEqual(voidBranches('癸亥'), ['子', '丑']);
    const c = build(hex('乾', '乾'), null, { day: '甲子' });
    assert.ok(c.lines[5].void, '戌土旬空');
    assert.ok(!c.lines[4].void);
});

test('六冲卦、六合卦', () => {
    assert.ok(build(hex('乾', '乾'), null, {}).sixClash);
    assert.ok(build(hex('乾', '震'), null, {}).sixClash, '天雷无妄');
    assert.ok(build(hex('坤', '乾'), null, {}).sixCombine, '地天泰');
    assert.ok(build(hex('乾', '坤'), null, {}).sixCombine, '天地否');
    assert.ok(!build(hex('坎', '震'), null, {}).sixClash);
});

test('动爻变化按本宫五行取六亲', () => {
    // 水雷屯初爻动变水地比：兄弟子水化官鬼未土，回头克
    const c = build(hex('坎', '震'), hex('坎', '坤'), { month: '丙子', day: '甲子' });
    const first = c.lines[0];
    assert.ok(first.moving);
    assert.deepStrictEqual([first.change.relation, first.change.branch], ['官鬼', '未']);
    assert.ok(first.change.effects.includes('回头克'));
    assert.ok(c.lines.slice(1).every((l) => !l.moving));
});

test('化进神、化退神、回头生', () => {
    // 天雷无妄二爻寅木动变天泽履：化卯木，进神
    const jin = build(hex('乾', '震'), hex('乾', '兑'), {}).lines[1].change;
    assert.strictEqual(jin.branch, '卯');
    assert.deepStrictEqual(jin.effects, ['化进神']);
    // 乾为天三爻辰土动变天泽履：化丑土，退神
    const tui = build(hex('乾', '乾'), hex('乾', '兑'), {}).lines[2].change;
    assert.strictEqual(tui.branch, '丑');
    assert.deepStrictEqual(tui.effects, ['化退神']);
    // 坎为水二爻辰土动变水地比：化巳火，回头生
    const sheng = build(hex('坎', '坎'), hex('坎', '坤'), {}).lines[1].change;
    assert.strictEqual(sheng.branch, '巳');
    assert.ok(sheng.effects.includes('回头生'));
});

test('月令旺衰、月破、日辰', () => {
    const c = build(hex('乾', '乾'), null, { month: '丙寅', day: '庚申' });
    const second = c.lines[1]; // 寅木
    assert.strictEqual(second.season, '旺');
    assert.ok(second.atMonth);
    assert.strictEqual(second.dayEffect, '日冲');
    assert.strictEqual(c.lines[0].season, '休'); // 子水生寅月木
    assert.strictEqual(c.lines[3].season, '相'); // 午火得寅月木生
    assert.strictEqual(c.lines[4].season, '囚'); // 申金克木
    assert.strictEqual(c.lines[2].season, '死'); // 辰土被木克
    assert.ok(c.lines[4].monthBreak, '寅月冲申');
    assert.strictEqual(c.lines[4].dayEffect, '临日');
});

test('文字盘面', () => {
    const text = formatText(build(hex('坎', '震'), hex('坎', '坤'), { month: '丙子', day: '甲子' }));
    assert.match(text, /坎宫（水）二世，世在二爻，应在五爻/);
    assert.match(text, /旬空：戌、亥/);
    assert.match(text, /初爻 青龙 兄弟庚子水 阳/);
    assert.match(text, /化官鬼未土/);
});
