/**
 * 解卦提示词（浏览器 + Node 共用）
 * ==========================================
 */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./najia.js'));
    } else {
        root.FortunePrompt = factory(root.NajiaModule);
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (Najia) {
    const YAO_NAMES = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'];

    // 纳甲盘只由本卦 / 变卦二进制与起卦干支推出，不信任客户端传来的其他字段
    function najiaChart(hexagramData) {
        if (!Najia || !hexagramData || !hexagramData.main) return null;
        const binary = String(hexagramData.main.binary || '');
        if (!/^[01]{6}$/.test(binary)) return null;
        const changed = hexagramData.changed && String(hexagramData.changed.binary || '');
        const g = hexagramData.ganzhi || {};
        return Najia.build(binary, /^[01]{6}$/.test(changed || '') ? changed : null, { month: g.month, day: g.day });
    }

    function formatYaoDetails(yaoResults) {
        return (yaoResults || []).map((yao, i) => {
            const typeText = yao.type === 'yang' ? '阳爻' : '阴爻';
            const movingText = yao.moving ? '（动爻）' : '';
            return `${YAO_NAMES[i] || (i + 1) + '爻'}：${typeText}${movingText}`;
        }).join('\n');
    }

    function formatHexagramBlock(hexagramData, yaoResults, options) {
        const main = (hexagramData && hexagramData.main) || {};
        const changed = hexagramData && hexagramData.changed;
        const lines = [`本卦：${main.name || '未知'}`];

        if (main.trigramText) lines.push(`上下卦：${main.trigramText}`);
        if (main.nature) lines.push(`卦辞：${main.nature}`);

        if (changed && changed.name) {
            lines.push(`变卦：${changed.name}`);
            if (changed.trigramText) lines.push(`变卦上下卦：${changed.trigramText}`);
            if (changed.nature) lines.push(`变卦卦辞：${changed.nature}`);
        } else {
            lines.push('无动爻，不变卦');
        }

        if (hexagramData && hexagramData.hasMoving && Array.isArray(hexagramData.movingPositions)) {
            const moving = hexagramData.movingPositions
                .map((p) => YAO_NAMES[p - 1])
                .filter(Boolean)
                .join('、');
            if (moving) lines.push(`动爻位置：${moving}`);
        }

        if (hexagramData && hexagramData.ganzhi) {
            const g = hexagramData.ganzhi;
            lines.push('起卦日辰（六爻用时，不是出生八字）：');
            lines.push(`年柱 ${g.year || '—'} · 月建 ${g.month || '—'} · 日辰 ${g.day || '—'} · 时辰 ${g.hour || '—'}`);
            if (g.text) lines.push(`合文：${g.text}`);
        }

        lines.push('六爻详情（从初爻到上爻）：');
        lines.push(formatYaoDetails(yaoResults || (hexagramData && hexagramData.yaoResults)));

        const chart = options && options.deep ? najiaChart(hexagramData) : null;
        if (chart) {
            lines.push('');
            lines.push('【纳甲装卦】（程序按京房八宫排出，以此为准，不要自行改排）');
            lines.push(Najia.formatText(chart));
        }
        return lines.join('\n');
    }

    function normalizeHistory(history) {
        if (!Array.isArray(history)) return [];
        return history.slice(-12).map((item) => ({
            role: item && item.role === 'assistant' ? 'assistant' : 'user',
            content: String(item && item.content != null ? item.content : '').slice(0, 8000)
        })).filter((item) => item.content.trim());
    }

    function normalizeFollowUp(followUp) {
        if (followUp == null) return '';
        return String(followUp).trim().slice(0, 500);
    }

    const INVALID_QUESTION_MESSAGE = '心诚则灵，请写下你具体想问的事，例如「这次面试能否通过？」';

    // 只拦明显无意义的输入；语义上含糊的交给模型按 UNCLEAR_MARK 处理
    function validateQuestion(text) {
        const raw = String(text == null ? '' : text).trim();
        const core = raw.replace(/[\s\p{P}\p{S}]/gu, '');
        if (!core) return INVALID_QUESTION_MESSAGE;
        if (core.length > 1 && new Set(core).size === 1) return INVALID_QUESTION_MESSAGE;
        if (/^\d+$/.test(core)) return INVALID_QUESTION_MESSAGE;

        const hanCount = (core.match(/\p{Script=Han}/gu) || []).length;
        if (hanCount > 0) return hanCount >= 2 ? '' : INVALID_QUESTION_MESSAGE;
        return raw.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length >= 2 ? '' : INVALID_QUESTION_MESSAGE;
    }

    const UNCLEAR_MARK = '[[UNCLEAR]]';

    function stripUnclearMark(text) {
        const s = String(text == null ? '' : text);
        const t = s.replace(/^\s+/, '');
        if (!t.startsWith(UNCLEAR_MARK)) return { unclear: false, content: s };
        return { unclear: true, content: t.slice(UNCLEAR_MARK.length).replace(/^\s+/, '') };
    }

    // 流式输出时先攒住开头，确认是否带 UNCLEAR_MARK 后再放行；onDecide 只触发一次
    function createUnclearGate(onDecide) {
        let pending = '';
        let decided = false;
        const decide = () => {
            const result = stripUnclearMark(pending);
            decided = true;
            pending = '';
            if (onDecide) onDecide(result.unclear);
            return result.content;
        };
        return {
            push(chunk) {
                if (decided) return chunk;
                pending += chunk;
                const t = pending.replace(/^\s+/, '');
                if (t.length < UNCLEAR_MARK.length && UNCLEAR_MARK.startsWith(t)) return '';
                return decide();
            },
            flush() {
                return decided ? '' : decide();
            }
        };
    }

    function buildSystemPrompt(options) {
        const followUp = options && options.followUp;
        const followUpExtra = followUp
            ? '\n你正在对同一卦作追问补充，不要重新起卦，也不要改口换成别的卦。只根据原卦和用户新补充的条件作答。篇幅可以比首解短，但结论、时间和依据一样都不能少。'
            : '';
        const askedPart = followUp ? '【追问／补充条件】' : '【求问之事】';
        const deepExtra = options && options.deep ? `

这是一份深度解读，盘面附有程序排好的【纳甲装卦】：
- 一切以装卦为准：宫位、世应、六亲、六神、旬空、伏神、月令旺衰、日辰作用、动爻所化，都直接引用，不要自行改排，也不要编造盘中没有的爻。
- 先按所问取用神，并说明为什么取它：问工作、考试、官非多取官鬼（考试也看父母），问钱财取妻财，问文书、房屋、长辈取父母，问子女、健康转好、解忧取子孙，问朋友、竞争取兄弟；问自己看世爻，问对方看应爻。感情：男问女取妻财，女问男取官鬼。
- 用神不上卦时看伏神，说明伏在哪一爻、飞神对它是生是克、能否引出。
- 判断用神强弱要综合：月令旺相休囚死、日辰生扶冲克、旬空、月破、动静，以及原神（生用神者）与忌神（克用神者）的动静。
- 动爻要写清它化出了什么，回头生、回头克、化进、化退、化空、化破各意味着什么，对用神是助还是伤。
- 应期要说明推法：例如旬空者出空之日、月破者填实之月、静而逢冲之日、动而逢合之时、用神值日值月。换算成具体的时间窗口。
- 篇幅可以长，但每一段都要落到所问之事上，并照样给出白话解释。` : '';

        return `你是一位精通周易六爻的解卦者。解读既要合于易理，也要像一位清醒的顾问。读者大多不懂易经。

先判断所问是否成立：
- 如果${askedPart}是无意义的字符、单个数字或字母、测试用语、纯打招呼，或者完全看不出想问哪一件具体的事，就不要解卦，也不要套用后面的结构。
- 这时第一行只输出 ${UNCLEAR_MARK}，然后用两三句话温和地说明没看懂想问什么，请对方写清楚具体的事，并给两个问法示例。总字数不超过一百字。
- 只要能看出想问的是一件具体的事，哪怕很短（如「考研」「要不要换工作」），就照常解卦，不要输出 ${UNCLEAR_MARK}。

语气与边界：
- 给倾向，不给判决书。多用「倾向」「较可能」「需留意」「若继续则」，不用「就是」「一定会」「意味着结束」。
- 紧扣求问的字面含义，禁止题材升级。例如问逃课，不要写成结束学业；问吵架，不要写成分手；问一次面试，不要写成事业终结。
- 先点出依据：本卦对应当前处境、动爻对应转折、变卦对应趋向，再针对所问给建议。
- 起卦日辰是六爻的时间背景：月建看当月气势，日辰看当日旺衰与应期倾向。必须在「卦象总览」里用一两句点明，写到这四个字时用 **起卦日辰** 加粗，不要排成出生八字，也不要因此把事情说死。

说得具体：
- 问到「会不会」「能不能」「何时」，必须先给明确倾向：偏向会、偏向不会，或者五五开并说明取决于什么。
- 涉及时间就给时间窗口，例如「本月下旬」「未来两三周」「入冬前」，并说明是从月建、日辰或动爻哪一处推出的。给出倾向和时间不等于说死，用「较可能」表达即可。
- 不要只写「维持原状」「顺其自然」「静待时机」这类空话；若判断是维持，要说明大约维持多久、等到什么迹象出现才会变。

说得通俗：
- 五行生克、旺衰、月建、日辰、用神、世应、泄气、冲合等术语，在每段第一次出现时，紧跟一个括号写白话，不超过十五个字，例如「金气泄土（土的力量被消耗）」「月建（这个月的整体气势）」。
- 每段至少有一句不懂易经的人也能直接看懂的话，把象意翻译成对所问之事的实际含义。

格式：
- 使用 Markdown：## 标题、**加粗**、> 引用、- 列表。标题与加粗必须成对写完整，不要留下单独的 **。
- 直接输出 Markdown 正文，不要用 \`\`\` 代码块包裹全文；## 后面必须留一个空格再写标题。
${deepExtra}${followUpExtra}`;
    }

    function buildUserPrompt(hexagramData, userQuestion, yaoResults, options) {
        const followUp = normalizeFollowUp(options && options.followUp);
        const history = normalizeHistory(options && options.history);
        const deep = !!(options && options.deep);
        const board = formatHexagramBlock(hexagramData, yaoResults, { deep });
        const memory = options && options.memory ? `\n${String(options.memory).slice(0, 3000)}\n` : '';

        if (followUp) {
            const historyText = history.length
                ? history.map((m) => `${m.role === 'assistant' ? '解卦' : '求问'}：${m.content}`).join('\n\n')
                : '（暂无）';

            return `以下是同一卦的盘面，请不要另起新卦。

【卦盘】
${board}

【原问】
${userQuestion}

【此前对话】
${historyText}

【追问／补充条件】
${followUp}

请只针对这条追问作答，结构如下：
## 直接回答
一两句先给结论：明确倾向加时间窗口，例如「未来两三周较可能出现松动，但本月内大幅好转的可能偏小」。不要用「维持原状」「顺其自然」一笔带过。

## 卦象依据
两到四句，说明结论是从哪一爻、哪种生克、月建或日辰推出来的。术语第一次出现时带括号白话。

## 观察信号
- 一到两个现实中能看到的迹象：出现了，说明正在朝这个方向走
- 若出现……，说明判断需要修正

## 行动调整
- 一到三条针对这条追问的具体做法

紧扣原问与新条件，不要扩大议题。`;
        }

        if (deep) {
            return `请根据以下盘面，为求卦者写一份深度解读。

【求问之事】
${userQuestion}
${memory}
【卦盘】
${board}

请用 Markdown 回答，结构如下：
## 卦象总览
两三句：本卦、变卦的气象，宫位与世应，并点出 **起卦日辰**（月建、日辰）的整体气势，明确这是六爻用时，不是排八字。写到「起卦日辰」这四个字时必须加粗。若为六冲、六合卦，说明对此事的含义。

## 用神取法
说明此问取哪一个六亲为用神、为什么；用神在哪一爻（或伏于哪一爻之下），它的月令旺衰、日辰作用、是否旬空或月破、是动是静。再点出原神与忌神的状态。最后用一句白话说：这件事的「关键力量」眼下是强是弱。

## 世应与动变
- 世爻代表求问者自己，应爻代表对方或外部环境：各自强弱、彼此生克，对所问意味着什么。
- 每个动爻：化出了什么、属于回头生克还是进退空破，对用神是助是伤。没有动爻就说明静卦怎么看。

## 结论倾向
三四句给出明确倾向（偏向成、偏向不成，或取决于什么条件），并说明把握大小与最关键的变数。

## 应期推演
给出一到两个最可能的时间窗口，每个都写明推法（出空、填实、逢冲、逢合、值日值月等），并换算成「本月下旬」「明年开春」这类说法。

## 情境推演
- **若主动推进**：较可能出现的走向，以及能看到的信号
- **若维持现状**：较可能出现的走向，以及能看到的信号
- 视所问需要，可再加一种情境

## 分阶段行动
- **本周**：一到两件具体的事
- **本月**：一到两件
- **更长远**：一件需要持续留意或准备的事

## 智者箴言
> 一句紧扣此卦与所问的收束语，不要写成通用鸡汤。

语气温和，避免绝对断言。`;
        }

        return `请根据以下盘面为求卦者解答。

【求问之事】
${userQuestion}
${memory}
【卦盘】
${board}

请用 Markdown 回答，结构如下：
## 卦象总览
用一两句说明本卦气象，点出上下卦。有动爻则说明动爻与变卦。再用一两句点出 **起卦日辰**（月建、日辰）对这卦的旺衰或应期倾向，明确这是六爻用时，不是排八字。写到「起卦日辰」这四个字时必须加粗。

## 针对所问
紧扣求问字面，把本卦／动爻／变卦分别对应到这个问题的处境、转折与趋向。不要扩大议题。
最后用一两句白话收束：这件事眼下偏向怎样，大约在什么时间窗口可能出现变化。

## 行动指引
- **宜**：具体可做的事
- **忌**：需要克制的事

## 智者箴言
> 用一句富有哲理的话作为总结：要紧扣这一卦和所问，像收束而不是判决，不要写成「自强不息」这类通用鸡汤。

语气温和，避免绝对断言。`;
    }

    return {
        buildSystemPrompt,
        buildUserPrompt,
        najiaChart,
        normalizeHistory,
        normalizeFollowUp,
        formatHexagramBlock,
        validateQuestion,
        stripUnclearMark,
        createUnclearGate,
        UNCLEAR_MARK
    };
}));
