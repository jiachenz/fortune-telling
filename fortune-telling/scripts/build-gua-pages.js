/**
 * 由 js/zhouyi.js 生成 64 卦静态页到 gua/，并写 sitemap.xml
 * 用法：node scripts/build-gua-pages.js
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const ZHOUYI = require(path.join(root, 'js', 'zhouyi.js'));

// 卦名到拼音，用作页面地址
const PINYIN = {
    '乾为天': 'qian', '坤为地': 'kun', '水雷屯': 'zhun', '山水蒙': 'meng',
    '水天需': 'xu', '天水讼': 'song', '地水师': 'shi', '水地比': 'bi',
    '风天小畜': 'xiaoxu', '天泽履': 'lv', '地天泰': 'tai', '天地否': 'pi',
    '天火同人': 'tongren', '火天大有': 'dayou', '地山谦': 'qian2', '雷地豫': 'yu',
    '泽雷随': 'sui', '山风蛊': 'gu', '地泽临': 'lin', '风地观': 'guan',
    '火雷噬嗑': 'shike', '山火贲': 'bi2', '山地剥': 'bo', '地雷复': 'fu',
    '天雷无妄': 'wuwang', '山天大畜': 'dachu', '山雷颐': 'yi', '泽风大过': 'daguo',
    '坎为水': 'kan', '离为火': 'li', '泽山咸': 'xian', '雷风恒': 'heng',
    '天山遁': 'dun', '雷天大壮': 'dazhuang', '火地晋': 'jin', '地火明夷': 'mingyi',
    '风火家人': 'jiaren', '火泽睽': 'kui', '水山蹇': 'jian', '雷水解': 'xie',
    '山泽损': 'sun', '风雷益': 'yi2', '泽天夬': 'guai', '天风姤': 'gou',
    '泽地萃': 'cui', '地风升': 'sheng', '泽水困': 'kun2', '水风井': 'jing',
    '泽火革': 'ge', '火风鼎': 'ding', '震为雷': 'zhen', '艮为山': 'gen',
    '风山渐': 'jian2', '雷泽归妹': 'guimei', '雷火丰': 'feng', '火山旅': 'lv2',
    '巽为风': 'xun', '兑为泽': 'dui', '风水涣': 'huan', '水泽节': 'jie',
    '风泽中孚': 'zhongfu', '雷山小过': 'xiaoguo', '水火既济': 'jiji', '火水未济': 'weiji'
};

const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const SITE = 'https://fortune-telling-liuyao.com';

// 周易卦序
const KING_WEN = ['乾为天', '坤为地', '水雷屯', '山水蒙', '水天需', '天水讼', '地水师', '水地比', '风天小畜', '天泽履', '地天泰', '天地否', '天火同人', '火天大有', '地山谦', '雷地豫', '泽雷随', '山风蛊', '地泽临', '风地观', '火雷噬嗑', '山火贲', '山地剥', '地雷复', '天雷无妄', '山天大畜', '山雷颐', '泽风大过', '坎为水', '离为火', '泽山咸', '雷风恒', '天山遁', '雷天大壮', '火地晋', '地火明夷', '风火家人', '火泽睽', '水山蹇', '雷水解', '山泽损', '风雷益', '泽天夬', '天风姤', '泽地萃', '地风升', '泽水困', '水风井', '泽火革', '火风鼎', '震为雷', '艮为山', '风山渐', '雷泽归妹', '雷火丰', '火山旅', '巽为风', '兑为泽', '风水涣', '水泽节', '风泽中孚', '雷山小过', '水火既济', '火水未济'];

// 爻图：自上爻往下画，阳为整线，阴为断开的线
const figure = (bin) => `<div class="gua-figure">${bin.split('').reverse().map((b) => `<span class="yao ${b === '1' ? 'yang' : 'yin'}"></span>`).join('')}</div>`;

// 带标注的爻图：每爻写上爻名，点击跳到对应的爻辞
const figureLinked = (bin, lines) => `<div class="gua-figure">${bin.split('').reverse().map((b, i) => {
    const line = lines[5 - i];
    return `<a class="yao-row" href="#yao-${6 - i}"><span class="yao ${b === '1' ? 'yang' : 'yin'}"></span><span class="yao-cap">${esc(line.name)} · 第${['六', '五', '四', '三', '二', '一'][i]}爻</span></a>`;
}).join('')}</div>`;

const navHtml = (prev, next) => `<nav class="gua-nav">${prev ? `<a href="${prev.slug}">← ${esc(prev.h.name)}</a>` : '<span></span>'}<a href="../gua.html">六十四卦</a>${next ? `<a href="${next.slug}">${esc(next.h.name)} →</a>` : '<span></span>'}</nav>`;

const page = (h, bin, slug, index, prev, next) => `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${esc(h.name)} · 卦辞爻辞 · 周易六爻</title>
    <meta name="description" content="${esc(h.name)}：${esc(h.gua)}原文、大象与六爻爻辞，配白话。">
    <link rel="canonical" href="${SITE}/gua/${slug}">
    <style>
        body { margin: 0; font-family: "Noto Serif SC", "PingFang SC", serif; background: linear-gradient(160deg, #fffef5 0%, #fbf3df 100%); color: #2c2c2c; line-height: 1.9; }
        .wrap { max-width: 720px; margin: 0 auto; padding: 40px 20px 64px; }
        h1 { color: #c41e3a; letter-spacing: 4px; font-size: 26px; margin-bottom: 4px; }
        h2 { color: #c41e3a; font-size: 18px; margin-top: 32px; }
        .gua-figure { display: flex; flex-direction: column; gap: 6px; width: 230px; margin: 18px 0 4px; }
        .yao-row { display: flex; align-items: center; gap: 8px; text-decoration: none; color: inherit; }
        .yao { flex: none; width: 92px; height: 12px; border-radius: 2px; }
        .yao.yang { background: linear-gradient(90deg, #c9a227, #e8d48b, #c9a227); }
        .yao.yin { background: linear-gradient(90deg, #7a9cc6 0 42%, transparent 42% 58%, #7a9cc6 58% 100%); }
        .yao-cap { font-size: 12px; color: #8b6914; white-space: nowrap; }
        .yao-row:hover .yao-cap { color: #c41e3a; }
        p { font-size: 15px; margin: 4px 0; }
        .plain { color: #666; font-size: 14px; }
        .label { color: #8b6914; font-size: 13px; letter-spacing: 1px; }
        .line { padding: 8px 0; border-bottom: 1px dashed rgba(139, 69, 19, 0.2); }
        .line:target { background: rgba(201, 162, 39, 0.15); border-radius: 6px; }
        a { color: #c41e3a; }
        .links { margin-top: 36px; display: flex; gap: 18px; }
        nav.gua-nav { display: flex; justify-content: space-between; gap: 12px; margin-bottom: 8px; font-size: 14px; }
        nav.gua-nav a { text-decoration: none; }
        .gua-index { color: #8b6914; font-size: 13px; letter-spacing: 1px; }
    </style>
</head>
<body>
    <div class="wrap">
        ${navHtml(prev, next)}
        <p class="gua-index">第${index}卦 / 共六十四卦</p>
        <h1>${esc(h.name)}</h1>
        <p class="plain">周易 · 六十四卦</p>
        ${figureLinked(bin, h.lines)}

        <h2>卦辞</h2>
        <p>${esc(h.gua)}</p>
        <p class="plain">${esc(h.guaPlain)}</p>

        <h2>大象</h2>
        <p>${esc(h.image)}</p>
        <p class="plain">${esc(h.imagePlain)}</p>

        <h2>爻辞</h2>
        ${h.lines.map((l, i) => `<div class="line" id="yao-${i + 1}"><p class="label">${esc(l.name)} · 第${['一', '二', '三', '四', '五', '六'][i]}爻</p><p>${esc(l.text)}</p><p class="plain">${esc(l.plain)}</p></div>`).join('\n        ')}
        ${h.extra ? `<div class="line"><p class="label">${esc(h.extra.name)}</p><p>${esc(h.extra.text)}</p><p class="plain">${esc(h.extra.plain)}</p></div>` : ''}

        ${navHtml(prev, next)}
        <p class="links"><a href="../index.html">起一卦 →</a><a href="../guide.html">怎么解卦</a></p>
    </div>
</body>
</html>
`;

const dir = path.join(root, 'gua');
fs.mkdirSync(dir, { recursive: true });

const urls = [];
const missing = [];
const byBin = {};
for (const [bin, h] of Object.entries(ZHOUYI)) {
    if (h && h.name) byBin[h.name] = { bin, h, slug: PINYIN[h.name] };
}
const entries = KING_WEN.map((name) => byBin[name]).filter(Boolean);
entries.forEach((e, i) => {
    if (!e.slug) { missing.push(e.h.name); return; }
    fs.writeFileSync(path.join(dir, e.slug + '.html'), page(e.h, e.bin, e.slug, i + 1, entries[i - 1], entries[i + 1]), 'utf8');
    urls.push(`${SITE}/gua/${e.slug}`);
});
if (missing.length) { console.error('缺拼音', missing.join(' ')); process.exit(1); }

const today = new Date().toISOString().slice(0, 10);
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${SITE}/</loc><lastmod>${today}</lastmod></url>
  <url><loc>${SITE}/guide.html</loc><lastmod>${today}</lastmod></url>
${urls.map((u) => `  <url><loc>${u}</loc><lastmod>${today}</lastmod></url>`).join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(root, 'sitemap.xml'), sitemap, 'utf8');

const byName = {};
entries.forEach((e) => { byName[e.h.name] = e; });
const cards = KING_WEN.map((name, i) => {
    const e = byName[name];
    return `<a class="gua-card" href="gua/${e.slug}"><span class="gua-no">${i + 1}</span>${figure(e.bin)}<span class="gua-name">${esc(name)}</span></a>`;
}).join('\n');

const index = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>六十四卦 · 周易六爻</title>
    <meta name="description" content="周易六十四卦目录，每卦有卦象、卦辞、大象、爻辞和白话。">
    <style>
        body { margin: 0; font-family: "Noto Serif SC", "PingFang SC", serif; background: linear-gradient(160deg, #fffef5 0%, #fbf3df 100%); color: #2c2c2c; line-height: 1.6; }
        .wrap { max-width: 880px; margin: 0 auto; padding: 40px 20px 64px; }
        h1 { color: #c41e3a; letter-spacing: 4px; font-size: 26px; }
        .plain { color: #777; font-size: 13px; }
        a { color: #c41e3a; }
        .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 14px; margin-top: 24px; }
        .gua-card { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 14px 8px; text-decoration: none; color: inherit; border: 1px solid rgba(139, 69, 19, 0.2); border-radius: 10px; background: rgba(255, 255, 255, 0.5); }
        .gua-card:hover { border-color: #c41e3a; }
        .gua-figure { display: flex; flex-direction: column; gap: 4px; width: 72px; }
        .yao { height: 8px; border-radius: 2px; }
        .yao.yang { background: linear-gradient(90deg, #c9a227, #e8d48b, #c9a227); }
        .yao.yin { background: linear-gradient(90deg, #7a9cc6 0 42%, transparent 42% 58%, #7a9cc6 58% 100%); }
        .gua-no { font-size: 11px; color: #8b6914; }
        .gua-name { font-size: 14px; }
        .links { margin-top: 28px; }
    </style>
</head>
<body>
    <div class="wrap">
        <h1>六十四卦</h1>
        <p class="plain">按周易卦序排列。点开一卦看卦辞、大象和爻辞。</p>
        <div class="grid">
${cards}
        </div>
        <p class="links"><a href="index.html">起一卦 →</a></p>
    </div>
</body>
</html>
`;
fs.writeFileSync(path.join(root, 'gua.html'), index, 'utf8');
console.log('pages', urls.length);
