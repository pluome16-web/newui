import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  roundStatusKey, netCents, statusAppliesTo, parseRoundKey, parseRoundsQuery,
  defaultRoundsRange, isRoundStatusFilter, pendingOverdue, pendingOverdueCutoff, roundTagKey,
  PLAYER_NO_UNASSIGNED, ROUNDS_DEFAULT_DAYS, roundDisplayCurrency,
  roundTagText, PROVIDER_SETTLED_LABEL, ROUND_TAG_TEXT, type RoundTagKey,
} from '../src/lib/adminRoundSpec';
import { ACCOUNT_CURRENCY, currencyMeta, fromMinorUnits } from '../src/lib/money';
import { nonClosingTxnTypes, awaitingSettlement } from '../src/lib/pendingRoundsSpec';
import { payoutOnlyProviders, VENDOR_SETTLEMENT_SIGNAL } from '../src/lib/providerCapabilities';
import { STATUS_TAGS } from '../src/components/admin';
import {
  settledOutcomeLabel,
  PROVIDER_PENDING_LABEL, CAMPAIGN_STATUS_LABEL, LOTTERY_STATUS_LABEL, PROVIDER_ROUND_STATUS_LABEL,
} from '../src/lib/supportDataShape';
import { regionFrom } from './sliceAt';

// 后台「游戏注单」页(PRD `2026-09-07-rounds-columns-drawer`)的口径守卫。
// 这一页只读,不动钱 —— 但「金额显示少一截」「赢的说成输的」按资金口径同等对待。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const CENTS = (d: number) => BigInt(Math.round(d * 100));

// ── ① 赢/平/输的判据 ────────────────────────────────────────────────────────

test('① 赢输按「派彩 vs 投注」判,不是「派彩 > 0」', () => {
  const k = (bet: number, payout: number) =>
    roundStatusKey({ source: 'inhouse', status: 'SETTLED', betCents: CENTS(bet), payoutCents: CENTS(payout) });
  assert.equal(k(10, 15), 'ROUND_WIN');
  assert.equal(k(10, 10), 'ROUND_DRAW');
  assert.equal(k(10, 3), 'ROUND_LOSE');
  // **这一条是本仓库真实撞过的缺陷**:Plinko 投 10 派 3 是 0.3 倍,玩家实际亏 7。
  // 按「派彩 > 0」判会说成「赢」—— 2026-08-10 生产实机,AI 客服把玩家连亏三把全报成赢。
  assert.notEqual(k(10, 3), 'ROUND_WIN', '0.3 倍被判成了赢');
  // 派彩为 0 也是输,不是「没结算」。
  assert.equal(k(10, 0), 'ROUND_LOSE');
});

test('① 作废与退款**排在赢输前面** —— 全额退款的局 payout == bet,按赢输判会说成「平局」', () => {
  assert.equal(
    roundStatusKey({ source: 'inhouse', status: 'VOID', betCents: CENTS(10), payoutCents: CENTS(10) }),
    'ROUND_VOID');
  assert.equal(
    roundStatusKey({ source: 'provider', refunded: true, betCents: CENTS(8), payoutCents: CENTS(8) }),
    'ROUND_REFUNDED');
  // 顺序反了的形态:这两行都会变成 ROUND_DRAW,而「已作废」和「平局」是完全不同的结论。
});

test('① 状态键各自只属于一种来源 —— 自研没有退款态,三方没有作废态', () => {
  // 自研传 refunded 无效(它没有这个概念),三方传 status 无效。
  assert.equal(
    roundStatusKey({ source: 'inhouse', status: 'SETTLED', refunded: true, betCents: CENTS(1), payoutCents: CENTS(2) }),
    'ROUND_WIN', '自研局被三方的退款标记影响了');
  assert.equal(
    roundStatusKey({ source: 'provider', status: 'VOID', betCents: CENTS(1), payoutCents: CENTS(2) }),
    'ROUND_WIN', '三方局被自研的作废态影响了');
});

// ── ② 文案单源 ──────────────────────────────────────────────────────────────

test('② `STATUS_TAGS.ROUND_*` 的文案与 AI 客服对玩家说的**逐字相同**', () => {
  // 玩家一边看客服说「已结算 · 输」、一边看运营说另一个词,客服要多解释一轮。
  // 两处各写一份文案必漂,而漂了没有任何东西会红 —— 所以这条断言拿**真值**去比,
  // 不是 grep 某个词出现过(纪律 ②ˣ)。
  // 勘误(2026-09-15,战役「三方游戏修复」T04):这里原来按源码字面量取 `text: '…'`。T04 把 `ROUND_*`
  // 的文案本体搬进纯层 `adminRoundSpec.ROUND_TAG_TEXT`(导出 CSV 在服务端读,读不到客户端模块),
  // `STATUS_TAGS` 改成读那张表 —— 源码里不再有字面量,按字面量取的判定就取不到。
  // 这条守卫的**意图没变**(页面标签与 AI 客服那句逐字相同),改成读 `STATUS_TAGS` 的**真值**,
  // 比读源码更贴近「页面上实际画出来的那两个字」(纪律 ②ˣ)。
  const textOf = (key: string) => {
    const t = (STATUS_TAGS as Record<string, { text?: string } | undefined>)[key]?.text;
    assert.ok(t, `注册表里没有 ${key} —— 前置断言:守卫已经找不到目标了`);
    return t!;
  };
  assert.equal(textOf('ROUND_WIN'), settledOutcomeLabel(CENTS(1), CENTS(2)));
  assert.equal(textOf('ROUND_DRAW'), settledOutcomeLabel(CENTS(1), CENTS(1)));
  assert.equal(textOf('ROUND_LOSE'), settledOutcomeLabel(CENTS(2), CENTS(1)));
  // 「待结算」两边也必须逐字相同(D-110 ①):客服在后台看到的,和 AI 客服对玩家说的,
  // 是同一句话。漂了的形态是玩家问「我这单怎么样」,得到一个后台里根本不存在的词。
  assert.equal(textOf('ROUND_PENDING'), PROVIDER_PENDING_LABEL);
  // 这两档客服那边没有对应文案(它按三张表各自的状态模型说话),只钉住它们存在且不为空。
  assert.ok(textOf('ROUND_VOID').length > 0);
  assert.ok(textOf('ROUND_REFUNDED').length > 0);
});

// ── D-272(2026-09-15,指挥官裁定,战役「三方游戏修复」T04 续)──────────────────
// 三方局派彩=投注不说「平局」,只说「已结算」;自研局不受影响,仍说「已结算 · 平局」。
// **正反两条各钉一遍**(纪律 ②⁷):合成一条会漏「某一来源没跟着变」这个形态。

test('D-272 正:三方局的 ROUND_DRAW 只说「已结算」,不说「平局」', () => {
  assert.equal(roundTagText('provider', 'ROUND_DRAW'), PROVIDER_SETTLED_LABEL);
  assert.doesNotMatch(roundTagText('provider', 'ROUND_DRAW'), /平局/);
});

test('D-272 反:自研局的 ROUND_DRAW 不受影响,仍说「已结算 · 平局」', () => {
  assert.equal(roundTagText('inhouse', 'ROUND_DRAW'), '已结算 · 平局');
  assert.equal(roundTagText('inhouse', 'ROUND_DRAW'), ROUND_TAG_TEXT.ROUND_DRAW,
    '自研局应该原样读基础注册表,不该被按来源分流的逻辑改写');
});

test('D-272 其余状态键两个来源都不受影响(逐档,防止分流逻辑误伤到 ROUND_DRAW 之外的键)', () => {
  const others: RoundTagKey[] = ['ROUND_WIN', 'ROUND_LOSE', 'ROUND_VOID', 'ROUND_REFUNDED', 'ROUND_PENDING', 'ROUND_PENDING_OVERDUE'];
  for (const k of others) {
    assert.equal(roundTagText('provider', k), ROUND_TAG_TEXT[k], `${k}:三方来源被误改了文案`);
    assert.equal(roundTagText('inhouse', k), ROUND_TAG_TEXT[k], `${k}:自研来源被误改了文案`);
  }
});

test('D-272 AI 客服那张三方状态词表(PROVIDER_ROUND_STATUS_LABEL)的 ROUND_DRAW 也换成了「已结算」', () => {
  assert.equal(PROVIDER_ROUND_STATUS_LABEL.ROUND_DRAW, PROVIDER_SETTLED_LABEL);
  assert.notEqual(PROVIDER_ROUND_STATUS_LABEL.ROUND_DRAW, settledOutcomeLabel(10n, 10n),
    '三方 AI 客服的和局词不该再逐字等于自研的 settledOutcomeLabel 输出');
});

test('② AI 客服知识库里的状态词跟着代码走', () => {
  // 知识库漂了的形态**在页面上看不出来**:AI 客服拿旧规则跟玩家说话,而后台一切正常。
  // 所以只能由守卫钉。范围收在那张「自研 / 第三方游戏」状态表里 ——
  // 「进行中」在别处(奖金中心那一节)是**另一件事**,整份文件扫会误伤。
  const kb = read('docs/knowledge-base-player.md');
  const table = regionFrom(kb, '**自研 / 第三方游戏**:', '| **已作废**',
    '知识库的注单状态表');
  assert.ok(table.includes(`**${PROVIDER_PENDING_LABEL}**`),
    `知识库那张状态表里没有「${PROVIDER_PENDING_LABEL}」—— AI 客服会用一个后台里不存在的词`);
  assert.ok(!table.includes('进行中'), '知识库那张状态表还留着旧词「进行中」');
  // D-272:三方局的「已结算 · 平局」要拆开 —— 知识库必须同时说得出三方的新词与自研的旧词,
  // 且要写清「这两行分属不同来源」,不能只留一行让 AI 分不清该对哪种游戏说哪句话。
  assert.ok(table.includes(`**${PROVIDER_SETTLED_LABEL}**`),
    `知识库那张状态表里没有「${PROVIDER_SETTLED_LABEL}」—— 三方局的和局说法没跟着代码走(D-272)`);
  assert.ok(table.includes('已结算 · 平局'),
    '知识库那张状态表里没有「已结算 · 平局」了 —— 自研局的和局说法被误删');
  assert.ok(/第三方/.test(table) && /自研/.test(table),
    '知识库没写清「已结算」与「已结算 · 平局」分属哪个来源 —— AI 会分不清该对第三方局还是自研局说哪句话');
});

test('② 悬单面板写明了 cryptogame 的局为什么基本不在里面(D-112)', () => {
  // 不写出来的话,运营会把「这张表是空的」读成「cryptogame 一切正常」——
  // 而它其实是被判据**有意**排除的。这一段是「表里没有 ≠ 没问题」那句话的 cryptogame 版。
  const panel = read('src/app/platform/provider-settlement/PendingRoundsPanel.tsx');
  const body = panel.slice(panel.indexOf('return ('));
  assert.ok(body.includes('cryptogame'), '悬单面板没提 cryptogame 为什么不在表里');
  assert.match(body, /不要在这里作废|不要作废/, '没写明这些局不该在这里作废(输局退本金 = 退了一笔不该退的钱)');
});

test('② 别处的「进行中」不许被顺手一起改掉', () => {
  // D-110 ② 的另一半:同一个词在不同表里含义不同时,**各写各的**。
  // 营销活动的「进行中」说的是活动还在跑,与注单结没结算无关;
  // 六合彩的「待开奖」也不并进「待结算」(开奖是另一件事)。
  assert.equal(CAMPAIGN_STATUS_LABEL.running, '进行中', '把营销活动的状态词一起改了');
  assert.equal(LOTTERY_STATUS_LABEL.PENDING, '待开奖', '六合彩的词表被并进来了');
  assert.notEqual(LOTTERY_STATUS_LABEL.PENDING, PROVIDER_PENDING_LABEL);
});

// ── ③ 净盈亏 ────────────────────────────────────────────────────────────────

test('③ 净盈亏 = 派彩 − 投注(正负零三档)', () => {
  assert.equal(netCents(CENTS(10), CENTS(15)), CENTS(5));
  assert.equal(netCents(CENTS(10), CENTS(10)), 0n);
  assert.equal(netCents(CENTS(10), CENTS(3)), CENTS(-7));
});

// ── ④ 状态筛选的适用面 ──────────────────────────────────────────────────────

test('④ 选了「已作废」要跳过三方源,选了「已退款」要跳过自研源', () => {
  // 不跳的话另一源会按赢输判定漏进来一批完全不该出现的行,而两边代码单看都对。
  assert.equal(statusAppliesTo('ROUND_VOID', 'inhouse'), true);
  assert.equal(statusAppliesTo('ROUND_VOID', 'provider'), false);
  assert.equal(statusAppliesTo('ROUND_REFUNDED', 'provider'), true);
  assert.equal(statusAppliesTo('ROUND_REFUNDED', 'inhouse'), false);
  for (const s of ['', 'ROUND_WIN', 'ROUND_DRAW', 'ROUND_LOSE'] as const) {
    assert.equal(statusAppliesTo(s, 'inhouse'), true, `${s} 不该把自研整源跳过`);
    assert.equal(statusAppliesTo(s, 'provider'), true, `${s} 不该把三方整源跳过`);
  }
});

// ── ⑤ 行键 ──────────────────────────────────────────────────────────────────

test('⑤ 行键按前三个分隔符切,**最后一段整体当局号**', () => {
  const k = parseRoundKey('provider:elitehubz|u_1|eh:slot1|R-1');
  assert.deepEqual(k, { source: 'provider', provider: 'elitehubz', userId: 'u_1', gameCode: 'eh:slot1', roundId: 'R-1' });
  // **对方的局号可能带 `|`**:用 split('|')[3] 的话会被从中间截断,查出来是空的。
  const weird = parseRoundKey('provider:elitehubz|u_1|eh:slot1|R|1|2');
  assert.equal(weird && weird.source === 'provider' && weird.roundId, 'R|1|2');
  // 游戏码为空是合法的(老行 gameCode 为 NULL)。
  const noGame = parseRoundKey('provider:cryptogame|u_2||R9');
  assert.equal(noGame && noGame.source === 'provider' && noGame.gameCode, '');
  assert.deepEqual(parseRoundKey('inhouse:abc'), { source: 'inhouse', id: 'abc' });
  // 认不出来的一律 null —— 上层据此回 404,不是拿半个键去查。
  for (const bad of ['', 'inhouse:', 'provider:', 'provider:a|b', 'provider:a|b|c', 'provider:a|b|c|', 'nope']) {
    assert.equal(parseRoundKey(bad), null, `「${bad}」不该被解析成一个键`);
  }
});

// ── ⑥ 筛选参数 ──────────────────────────────────────────────────────────────

test('⑥ 认不出的参数一律当「没筛」,不是筛空', () => {
  // 静默筛空的表现是运营分不出"没有这种数据"和"参数坏了"。
  const q = parseRoundsQuery((k) => ({ status: '乱写', from: '2026/09/01', to: '', vendorAxis: 'all' }[k] ?? null));
  assert.equal(q.status, '', '认不出的状态没有回落成不筛');
  assert.equal(q.from, null, '不是 YYYY-MM-DD 的日期没有回落成不筛');
  assert.equal(q.to, null);
  assert.equal(q.vendorAxis, '', "合并轴的 'all' 等于不筛");
  const ok = parseRoundsQuery((k) => ({ status: 'ROUND_WIN', from: '2026-09-01', to: '2026-09-07', game: '  骰子 ' }[k] ?? null));
  assert.equal(ok.status, 'ROUND_WIN');
  assert.equal(ok.from, '2026-09-01');
  assert.equal(ok.game, '骰子', '文本没有去空白');
  assert.equal(isRoundStatusFilter('ROUND_REFUNDED'), true);
  assert.equal(isRoundStatusFilter('REFUNDED'), false);
});

test('⑥ 默认窗口是**含今天**的 7 天,按传入时区切日', () => {
  const now = new Date('2026-09-07T02:00:00Z'); // UTC+8 = 09-07 10:00
  const r = defaultRoundsRange(now, 480);
  assert.equal(r.to, '2026-09-07');
  assert.equal(r.from, '2026-09-01', '含今天共 7 天 → 起点是 09-01');
  assert.equal(ROUNDS_DEFAULT_DAYS, 7);
  // 时区真的参与了:UTC 下同一时刻还是 09-07,但把时刻挪到 UTC 前一天末尾就能分开。
  const edge = new Date('2026-09-06T20:00:00Z'); // UTC+8 已是 09-07 04:00
  assert.equal(defaultRoundsRange(edge, 480).to, '2026-09-07');
  assert.equal(defaultRoundsRange(edge, 0).to, '2026-09-06', '时区没参与切日');
});

// ── ⑦ 接线(纯函数测试盖不到的那一半)──────────────────────────────────────

test('⑦ 列表:每一列都写 width,且 `scroll.x` 由列宽求和得出', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  // `scroll.x` 写 `'max-content'` 会让表格宽度恒等于列宽和、不跟容器走,同屏各页当场不齐。
  assert.doesNotMatch(src, /scroll=\{\{\s*x:\s*'max-content'/, "scroll.x 又写回了 'max-content'");
  assert.match(src, /const scrollX = columns\.reduce\(/, 'scroll.x 不是由列宽求和算出来的');
  assert.match(src, /scroll=\{\{\s*x:\s*scrollX\s*\}\}/);
  // 每个列定义都要有 width:漏写的那一列会把大屏多出来的宽度全吃掉。
  const titles = [...src.matchAll(/title:\s*'([^']+)'/g)].map((m) => m[1]);
  // 11:2026-09-08 PO 撤掉「来源」列(原 12 列)。**这个数要跟着列数改** ——
  // 留着 12 的话下一次误删一列会被这条挡下来,但改动的人只会顺手把它调小。
  assert.ok(titles.length >= 11, `只扫到 ${titles.length} 列 —— 前置断言:守卫失去目标了`);
  const defs = src.split(/\{\s*$|\{\n/).length; // 仅用于说明,真正的判据在下面
  void defs;
  const colBlocks = src.slice(src.indexOf('const columns:'), src.indexOf('const scrollX'));
  const withTitle = [...colBlocks.matchAll(/title:\s*'([^']+)'/g)].length;
  const withWidth = [...colBlocks.matchAll(/width:\s*COL/g)].length;
  assert.equal(withWidth, withTitle, `${withTitle} 列里只有 ${withWidth} 列写了 width`);
});

test('⑦ 列表:PO 定的五列都在,且「结果」列不再说状态的话', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  // **逐列各钉一条**(纪律 ②⁷):合成「至少有一列是新加的」的话,删掉其中一列照样绿。
  // 首列从「局号」换成「注单号」是**需求变更**,依据 PRD `2026-09-08-round-number-and-status.md` §3.5
  // (战役「注单编号与状态」T06):不是为了让守卫变绿。对方局号没有删,挪进了抽屉(下面那条钉着)。
  for (const t of ['一级分类', '二级分类', '用户名/编号', '净盈亏', '状态', '注单号']) {
    assert.match(src, new RegExp(`title: '${t.replace('/', '\\/')}'`), `「${t}」这一列没了`);
  }
  // **注单号排第一列**(PO 2026-09-08 定「号排第一」,PRD §3.5 把那一列换成注单号)。顺序此前没有任何东西钉着 ——
  // 而「在第几列」正是这条需求的全部内容,只钉「这一列还在」等于没钉。
  const colBlocks = src.slice(src.indexOf('const columns:'), src.indexOf('const scrollX'));
  const order = [...colBlocks.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(order[0], '注单号', `第一列现在是「${order[0]}」—— PRD §3.5 定注单号排第一`);
  assert.equal(order[1], '游戏', `第二列现在是「${order[1]}」—— 注单号之后紧跟游戏(名字 + 代码)`);
  // 对方局号**没有随列名一起消失**(D-133):抽屉里单独一行、口径写在标签上。
  assert.ok(src.includes("'对方局号(缺则为交易号)'"), '抽屉里没有「对方局号(缺则为交易号)」—— 运营核对供应商用的那个号不见了');
  assert.match(src, /'本地局 id'/, '自研局在抽屉里没有「本地局 id」那一行');
  // 「已退款」归状态列;留在结果里的话同一行会两处各说一套。
  const fmtBody = src.slice(src.indexOf('function fmt('), src.indexOf('/** 状态筛选的选项'));
  assert.doesNotMatch(fmtBody, /refunded/, '结果列又开始处理「已退款」了');
  // Nonce 收进抽屉(PO 定):列表里不许再有这一列。
  assert.doesNotMatch(src, /title: 'Nonce'/, 'Nonce 又回到列表里了 —— PO 2026-09-07 定它只在抽屉');
  assert.match(src, /label: 'Nonce'/, '抽屉里没有 Nonce —— 它必须和种子三件套在一起才有用');
});

test('⑦ 列表:「来源」列已撤(PO 2026-09-08),但抽屉里仍说得出自研还是第三方', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  // 两个方向各钉一条(纪律 ②⁷):只钉「列没了」的话,抽屉那一行被顺手删掉不会有任何东西红,
  // 而那时**全后台再没有一处**能回答「这一局是谁家的」。
  assert.doesNotMatch(src, /title: '来源'/, '「来源」列又回到列表里了 —— PO 2026-09-08 定它只在抽屉');
  assert.match(src, /label: '来源', children: detail\.source === 'provider'/,
    '抽屉里的「来源」没了 —— 撤掉列表那一列之后,它是唯一说得出供应商名的地方');
});

test('⑦ 列表:游戏代码显示在游戏名下方,代码缺席时占位不塌行', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  // 三方老行的 `gameCode` 可能是空串(回落链也查不到时)。少了占位的形态是
  // **那些行少一个元素、行高比别人矮一截** —— 后台规范点名的「整页看着乱」头号根因。
  const col = regionFrom(src, "title: '游戏', key: 'game'", "title: '一级分类'", '游戏列');
  assert.match(col, /\{r\.game\}/, '游戏列不再显示游戏名');
  assert.match(col, /\{r\.gameCode \|\| '—'\}/, '游戏代码没有显示在游戏名下方(或代码为空时整格塌掉)');
});

test('⑦ 玩家编号缺席时占位,不许整行塌掉', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  assert.match(src, /r\.playerNo \?\? PLAYER_NO_UNASSIGNED/,
    '编号为空时整行会少一个元素 —— 一格里元素的数量随数据变会让行高逐行不同');
  assert.ok(PLAYER_NO_UNASSIGNED.length > 0);
});

test('⑦ 抽屉接口:租户作用域写在**查询条件**上,不只靠权限', () => {
  const route = read('src/app/api/admin/rounds/detail/route.ts');
  assert.match(route, /adminScope\('rounds\.view', \{ tenantOnly: true \}\)/);
  const lib = read('src/lib/adminRoundDetail.ts');
  // 只按权限放行而不把租户写进 where 的话,知道键就能读到别家的局(IDOR)。
  assert.match(lib, /缺租户作用域/, '缺作用域时没有直接拒');
  assert.match(lib, /where: \{ id: parsed\.id, tenantId \}/, '自研局的查询没带租户');
  assert.match(lib, /tenantId,\n\s+provider: parsed\.provider/, '三方局的查询没带租户');
});

test('⑦ 分页参数走 `parseFundsPage`,不自己解', () => {
  const src = read('src/lib/adminRoundList.ts');
  assert.match(src, /parseFundsPage\(args\.page, args\.pageSize\)/, '分页没走共用件');
  assert.match(src, /mergeFetchSize\(skip, take\)/,
    '两源合并没用 mergeFetchSize —— 各取 take 条时某一源占满这一页会漏行');
  assert.match(src, /dateRangeToUtc\(args\.from, args\.to, args\.tzOffsetMin \?\? 480\)/,
    '日期没按租户时区换算');
});

test('⑦ 目录类筛选:命中判定直接调游戏上架页那个函数,不自己写谓词', () => {
  const src = read('src/lib/roundFilterCodes.ts');
  assert.match(src, /matchesAdminQuery\(/, '筛选口径没复用 —— 两页对同一款游戏会归属不同');
  assert.match(src, /vendorAxisApply\(/, '合并轴取值没走单源');
  assert.match(src, /vendorAxisOptions\(/, '合并轴选项没走单源');
  // 「筛了但一款都没命中」必须是空结果,不许回落成「不筛」。
  const list = read('src/lib/adminRoundList.ts');
  assert.match(list, /if \(facet\.codes && facet\.codes\.length === 0\) return emptyResult\(\)/,
    '目录筛空时会退化成「列出全部」,而运营以为自己在看某个分类');
});

// ── ⑧ 「待结算」这一档(2026-09-08 战役 T02,裁决 G / D-105 / D-110)────────────
//
// 加它之前:三方一局的派彩没到 → 派彩 0 < 投注 → 按赢输判**显示成「已结算 · 输」**,
// 而客服正照着它跟玩家说「你输了」。「输了」与「对方还没给下文」这一页分不出来。

test('⑧ 还没有下文的三方局判「待结算」,不再判成「已结算 · 输」', () => {
  const base = { source: 'provider' as const, betCents: 1000n, payoutCents: 0n };
  assert.equal(roundStatusKey({ ...base, awaiting: true }), 'ROUND_PENDING');
  // 同一批数、只把「还在等吗」翻成 false → 才是真的输了。
  assert.equal(roundStatusKey({ ...base, awaiting: false }), 'ROUND_LOSE');
  // 不传(自研那一侧的形状)时维持原判 —— 不许因为加了新档就改了自研的结论。
  assert.equal(roundStatusKey(base), 'ROUND_LOSE');
});

test('⑧ 顺序:已经有结论的局不许被「待结算」盖掉', () => {
  // 退款/派彩到了就是有下文了。真实链路上 awaiting 本来就会是 false,
  // 但判定层自己也要挡住 —— 上游算错时不该由这里把错误放大成「钱退了还说在等」。
  assert.equal(roundStatusKey({
    source: 'provider', refunded: true, awaiting: true, betCents: 1000n, payoutCents: 1000n,
  }), 'ROUND_REFUNDED');
  assert.equal(roundStatusKey({
    source: 'provider', awaiting: false, betCents: 1000n, payoutCents: 3000n,
  }), 'ROUND_WIN');
});

test('⑧ 「待结算」只有三方有:筛它时自研整源跳过', () => {
  // 不跳的话,筛「待结算」会把一批自研局按赢输判漏进来,而两边代码单看都对。
  assert.equal(statusAppliesTo('ROUND_PENDING', 'provider'), true);
  assert.equal(statusAppliesTo('ROUND_PENDING', 'inhouse'), false,
    '自研局在同一个事务里下注 + 结算,没有「还没有下文」这回事');
  assert.equal(isRoundStatusFilter('ROUND_PENDING'), true, '筛选器不认这个档 = 运营点不到');
});

test('⑧ 「久到该有人查」是额外标黄,不是第六个状态档', () => {
  // 两件事合成一个样子的话,正常在途的和真出事的长得一样;
  // 而一页里只要有一行永远黄着,整页就没人看了。
  const now = new Date('2026-09-08T12:00:00Z');
  assert.equal(pendingOverdue(new Date('2026-09-08T11:00:00Z'), now, 24), false, '才 1 小时就标黄');
  assert.equal(pendingOverdue(new Date('2026-09-07T11:00:00Z'), now, 24), true, '悬了 25 小时还不标黄');
  // 边界:恰好到点算「到了」。
  assert.equal(pendingOverdue(new Date('2026-09-07T12:00:00Z'), now, 24), true);
  // 没有下注时刻(理论上不该发生)→ 不标黄,别凭空黄一行。
  assert.equal(pendingOverdue(null, now, 24), false);
});

test('⑧ 「待结算」登记进 STATUS_TAGS,且不与「已退款」同色', () => {
  const tag = STATUS_TAGS.ROUND_PENDING;
  assert.ok(tag, '新状态键没登记 —— 页面会显示成裸键');
  assert.equal(tag.text, '待结算', 'D-110 ①:三条线统一叫这个词');
  assert.notEqual(tag.color, STATUS_TAGS.ROUND_REFUNDED.color,
    '与「已退款」同色会被读成同一类事');
});

test('⑧ SQL 侧与 JS 侧对「还在等吗」用的是同两份名单,且都写成 NOT IN', () => {
  // 三方注单页走裸 SQL 聚合,算不动 JS 谓词,所以这条判据**只能**两侧各写一遍。
  // 名单从登记表派生已经挡住一半;真正会静默翻面的是**方向**:
  //   · 类型写成 `IN (算下文的)` → EliteHubz 的完结锚 COMPLETE 不在登记表里,
  //     那批已完结的局会永远显示「待结算」;
  //   · 供应商写成 `IN (explicit 的)` → 未登记的第三家判定与 `capsOf` 的回落档相反。
  const sql = read('src/lib/providerRoundsSql.ts');
  const agg = regionFrom(sql, 'hasClosing:', 'settleAt:', 'providerRoundsSql 的 hasClosing 聚合');
  assert.match(agg, /t\.type NOT IN/, 'hasClosing 写成了 IN —— 已完结的局会永远显示待结算');
  // 终点锚跟着 T04 的改动走:`pendingExpr` 的返回值现在多了「局内要有下注」那一维
  //(`a.has_stake`,盘点 #15)。锚点是代码形状不是判据本身 —— 判据仍是下面那两条 NOT IN。
  const pend = regionFrom(sql, 'function pendingExpr', 'return Prisma.sql`(a.has_stake AND NOT a.has_closing',
    'providerRoundsSql 的 pendingExpr');
  assert.match(pend, /a\.provider NOT IN/, 'pendingExpr 写成了 IN —— 未登记的第三家会判反');
  // 两份名单非空,否则上面两条断言在扫一段恒真的代码(前置断言,防空转)。
  assert.ok(nonClosingTxnTypes().length >= 2, `不算下文的类型只有 ${nonClosingTxnTypes().length} 个`);
  assert.ok(payoutOnlyProviders().includes('cryptogame'), 'cryptogame 不在沉默输局名单里了');
  // 时区:`roundSettleTime` 是无时区列,裸绑 JS Date 会按会话时区比较、边界偏 8 小时且零报错。
  assert.match(pend, /::timestamptz AT TIME ZONE 'UTC'/, '预定结算时刻的比较没做时区归一');
});

test('⑧ 筛「已结算 · 输」必须排掉「待结算」—— 否则那句错话只是挪进了筛选器', () => {
  // 还没到的派彩是 0,`payout < bet` 对「输了」和「还没有下文」**同时成立**。
  // 状态列改好了而筛选器没改的话:运营点「已结算 · 输」,照旧捞出一批还在等的局,
  // 而这一页的状态列上它们明明写着「待结算」—— 同一页自相矛盾,且两处代码单看都对。
  const sql = read('src/lib/providerRoundsSql.ts');
  const cond = regionFrom(sql, 'function statusCond', 'return Prisma.empty;',
    'providerRoundsSql 的 statusCond');
  const lose = cond.split('\n').find((l) => l.includes("status === 'ROUND_LOSE'"));
  assert.ok(lose, "statusCond 里找不到 ROUND_LOSE 那一行");
  assert.match(lose, /NOT \$\{pending\}/, '筛「输」时没有排除「待结算」');
  // 反过来「待结算」那一档必须真的用了这个谓词(而不是写了个恒真的条件)。
  const pendLine = cond.split('\n').find((l) => l.includes("status === 'ROUND_PENDING'"));
  assert.ok(pendLine && /\$\{pending\}/.test(pendLine), 'ROUND_PENDING 筛选没接上判据');
});

// ── ⑨ 「待结算 · 超时」单独可筛,两档互斥(2026-09-10 战役 T10,裁决 D-116)──────
//
// 原来超时只是「待结算」的黄色显示变体,下拉里只有一项「待结算」,选它会连黄的一起出来。
// PO 定:运营在状态列上看到什么标签,就能筛出什么标签 —— 选蓝的只出蓝的,选黄的只出黄的。
// 行为(SQL 真库)在 `scripts/e2e-rounds-fold.ts` ⑥;这里钉纯层口径与接线。

test('⑨ 「待结算 · 超时」是合法筛选值,且与「待结算」一样自研整源跳过', () => {
  assert.equal(isRoundStatusFilter('ROUND_PENDING_OVERDUE'), true, '筛选器不认这一档 = 运营点不到');
  const q = parseRoundsQuery((k) => (k === 'status' ? 'ROUND_PENDING_OVERDUE' : null));
  assert.equal(q.status, 'ROUND_PENDING_OVERDUE', '查询串里的这一档被当成「没筛」吞掉了');
  assert.equal(statusAppliesTo('ROUND_PENDING_OVERDUE', 'provider'), true);
  assert.equal(statusAppliesTo('ROUND_PENDING_OVERDUE', 'inhouse'), false,
    '自研局没有「还没有下文」,更谈不上超时 —— 不整源跳过的话一批自研局会按赢输漏进来');
});

test('⑨ 两档互斥:标签键把「还在等」的局恰好分成两份,别的状态不受超时标记影响', () => {
  assert.equal(roundTagKey('ROUND_PENDING', false), 'ROUND_PENDING');
  assert.equal(roundTagKey('ROUND_PENDING', true), 'ROUND_PENDING_OVERDUE');
  // 一个输入只产出一个键,互斥是函数的天然性质;要钉的是**别的状态**带着超时标记时
  // 不许被画成黄的 —— 上游把超时标记算错时,不该由这里把错误放大成「已结算的局在超时档里」。
  for (const k of ['ROUND_WIN', 'ROUND_DRAW', 'ROUND_LOSE', 'ROUND_VOID', 'ROUND_REFUNDED'] as const) {
    assert.equal(roundTagKey(k, true), k, `${k} 带着超时标记被画成了「待结算 · 超时」`);
  }
  // 两档同色的话,「能分开筛」在列表上看不出来。
  assert.ok(STATUS_TAGS.ROUND_PENDING_OVERDUE, '超时那一档的标签没登记');
  assert.notEqual(STATUS_TAGS.ROUND_PENDING_OVERDUE.color, STATUS_TAGS.ROUND_PENDING.color);
});

test('⑨ 超时边界:`pendingOverdueCutoff` 与 `pendingOverdue` 逐毫秒等价(刚好到点算超时)', () => {
  // SQL 侧拿 cutoff 用 `<=` 筛,显示层拿 `pendingOverdue` 用 `>=` 画。两者在边界上差一毫秒,
  // 刚好卡在阈值的那一局就会显示成黄的、却筛不出来。
  const now = new Date('2026-09-10T12:00:00Z');
  for (const h of [1, 24, 0.5, 72]) {
    const cut = pendingOverdueCutoff(now, h).getTime();
    for (const d of [-1, 0, 1]) {
      const t = new Date(cut + d);
      assert.equal(pendingOverdue(t, now, h), t.getTime() <= cut,
        `阈值 ${h} 小时、偏 ${d}ms:两种写法结论不同`);
    }
    assert.equal(pendingOverdue(new Date(cut), now, h), true, `阈值 ${h} 小时:刚好等于阈值没算超时`);
  }
});

test('⑨ 接线:下拉里两档各有一项、文案与状态列标签一致;状态列经 roundTagKey 取标签', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  const opts = regionFrom(src, 'const STATUS_OPTIONS = [', '];', 'RoundsTable 的 STATUS_OPTIONS');
  // 逐项各钉一条(纪律 ②⁷):合成「至少有一项」的话,删掉其中一项照样绿。
  for (const key of ['ROUND_PENDING', 'ROUND_PENDING_OVERDUE'] as const) {
    const m = opts.match(new RegExp(`\\{ value: '${key}', label: '([^']+)' \\}`));
    assert.ok(m, `状态下拉里没有 ${key} 这一项 —— 运营点不到`);
    assert.ok(m[1].startsWith(STATUS_TAGS[key].text),
      `下拉写「${m[1]}」而状态列标签是「${STATUS_TAGS[key].text}」—— 看到的与能筛的不是同一个词`);
  }
  // 勘误(2026-09-15,D-272):本条原写死 `<StatusTag status={roundTagKey(v, r.pendingOverdue)} />`
  // 这一整串字面量。D-272 把状态列改成先算 `key = roundTagKey(...)` 再按来源(`roundTagText`)
  // 覆盖文案,代码形状变了但意图没变(仍然、且只经 `roundTagKey` 出 key),锚点跟着改。
  assert.match(src, /const key = roundTagKey\(v, r\.pendingOverdue\);/,
    '状态列没走 roundTagKey —— 画标签与筛选各算一遍会漂');
  assert.match(src, /<StatusTag status=\{key\} text=\{roundTagText\(r\.source, key\)\} \/>/,
    '状态列没有拿 roundTagKey 算出的 key 去渲染 —— 可能中间被别的判定接管了');
});

test('⑨ SQL:两档各自接上判据且方向相反,边界走 pendingOverdueCutoff', () => {
  const sql = read('src/lib/providerRoundsSql.ts');
  const cond = regionFrom(sql, 'function statusCond', 'return Prisma.empty;', 'providerRoundsSql 的 statusCond');
  const line = (k: string) => cond.split('\n').find((l) => l.includes(`status === '${k}'`));
  const pend = line('ROUND_PENDING');
  const over = line('ROUND_PENDING_OVERDUE');
  assert.ok(pend, 'statusCond 里找不到 ROUND_PENDING 那一行');
  assert.ok(over, 'statusCond 里找不到 ROUND_PENDING_OVERDUE 那一行 —— 选它会退化成「不筛」');
  assert.match(pend, /\$\{pending\} AND NOT \$\{overdue\}/, '「待结算」没排除超时 —— 选它会连黄的一起出来');
  assert.match(over, /\$\{pending\} AND \$\{overdue\}/, '「待结算 · 超时」没接上两条判据');
  assert.doesNotMatch(over, /NOT \$\{overdue\}/, '「待结算 · 超时」写成了排除超时');
  const ov = regionFrom(sql, 'function overdueExpr', 'function statusCond', 'providerRoundsSql 的 overdueExpr');
  assert.match(ov, /pendingOverdueCutoff\(now, pendingRoundHours\)/, 'SQL 侧的阈值没走与显示层同一个换算');
  assert.match(ov, /a\.first_bet_at <= \$\{cutoff\}::timestamptz AT TIME ZONE 'UTC'/,
    '边界不是 <=(与 pendingOverdue 的 >= 不等价),或没做时区归一');
});

// ── 注单展示币种(2026-09-13 实撞)──────────────────────────────────────────
//
// 缘起:EliteHubz 第一笔真注单落库当天,`/admin/rounds` 整页 500,服务端日志
// `Error: Unsupported currency: MYR`。根因是注单行的 `currency` 记的是**供应商侧的
// 结算币种**(`ProviderTransaction.currency` 写各家配的 currency:cryptogame 配 USD、
// EliteHubz staging 配 MYR),而同一行的 `amount` 记的是**已经记进我方账本的那个数**
// —— 两者拼在一起是一个不成立的金额,而展示层拿它去查小数位就抛了。
//
// 本平台只有一种结算币种,供应商侧与它 1:1(PO 2026-09-13 确认)。
// **四个落点逐条钉**(纪律 ②⁷:合成「至少有一处调了」的话,删掉其中一处照样绿,
// 而那一处的运营会重新撞到白屏)。
test('注单展示币种:认不出的供应商币种回落成结算币种,绝不抛错', () => {
  assert.equal(roundDisplayCurrency('MYR'), ACCOUNT_CURRENCY);
  assert.equal(roundDisplayCurrency(''), ACCOUNT_CURRENCY);
  assert.equal(roundDisplayCurrency(null), ACCOUNT_CURRENCY);
  assert.equal(roundDisplayCurrency(undefined), ACCOUNT_CURRENCY);
  // 认得出的原样留着 —— 回落只救认不出的那一档,不去改写已经对的行
  assert.equal(roundDisplayCurrency('USD'), 'USD');
  assert.equal(roundDisplayCurrency('CNY'), 'CNY');
});

test('注单展示币种:回落之后金额按结算币种刻度算,不再抛', () => {
  // 200 最小单位 = 2.00(USD 两位小数)。改之前这一行会抛 Unsupported currency: MYR。
  assert.equal(fromMinorUnits(200n, roundDisplayCurrency('MYR')), '2.00');
  assert.doesNotThrow(() => fromMinorUnits(0n, roundDisplayCurrency('MYR')));
});

test('注单展示币种:**不许**把 money.ts 的 currencyMeta 改成 fail-soft', () => {
  // 那个函数在充提与账本路径上也被调用,「认不出就抛」在那些地方是对的(fail-closed)。
  // 把核心改软 = 拿一个展示问题换资金路径上的静默错误。
  assert.throws(() => currencyMeta('MYR'), /Unsupported currency/);
});

test('注单展示币种:列表与详情**四个落点**都接上了(逐条钉,不合并)', () => {
  const list = readFileSync(new URL('../src/lib/adminRoundList.ts', import.meta.url), 'utf8');
  const detail = readFileSync(new URL('../src/lib/adminRoundDetail.ts', import.meta.url), 'utf8');
  for (const [label, src, times] of [
    ['adminRoundList 自研段', list, 1],
    ['adminRoundList 三方段', list, 1],
    ['adminRoundDetail 自研段', detail, 1],
    ['adminRoundDetail 三方段', detail, 1],
  ] as const) {
    void label; void times;
    assert.ok(src.includes('roundDisplayCurrency'), `${label}:没有调 roundDisplayCurrency`);
  }
  // 每个文件各自的调用次数:列表两段、详情两段(含逐笔流水那一处 → 详情 3 次)
  assert.equal((list.match(/roundDisplayCurrency\(/g) ?? []).length, 2,
    'adminRoundList 应当恰好两处(自研段 + 三方段);少一处 = 那一段的运营仍会撞白屏');
  assert.equal((detail.match(/roundDisplayCurrency\(/g) ?? []).length, 3,
    'adminRoundDetail 应当恰好三处(自研段 + 三方段 + 逐笔流水);少一处 = 抽屉里那一处仍会抛');
  // 回落之后就不该再有「拿原始 currency 去格式化」的写法残留
  assert.doesNotMatch(list, /fromMinorUnits\([^)]*,\s*r\.currency\)/,
    'adminRoundList 还有直接用 r.currency 格式化的地方');
  assert.doesNotMatch(detail, /fromMinorUnits\([^)]*,\s*r\.currency\)/,
    'adminRoundDetail 还有直接用 r.currency 格式化的地方');
});

// ── 列表与抽屉必须同口径(2026-09-14 实撞,PO 截图)──────────────────────────
//
// 同一局在列表上是「待结算」、点开抽屉却是「已结算 · 输」。根因是抽屉调
// `roundStatusKey` 时**少传了 `awaiting` 这一维** —— 待到的派彩是 0,按赢输判必然
// 落进「输」,而那正是 `ROUND_PENDING` 这一档要消灭的那句错话。
//
// 这类缺陷两边代码单看都对,typecheck 也不会红(`awaiting` 是可选属性)。
// 所以钉两层:① 行为上证明少一维就会说反话;② 接线上证明两处都传了。

test('状态口径:**少传 awaiting 就会把「还没结算」说成「输了」**', () => {
  const base = { source: 'provider' as const, refunded: false, betCents: 10n, payoutCents: 0n };
  // 漏传(旧写法)→ 说成「输」
  assert.equal(roundStatusKey(base), 'ROUND_LOSE');
  // 传了 → 正确地说「还没有下文」
  assert.equal(roundStatusKey({ ...base, awaiting: true }), 'ROUND_PENDING');
  // 真结算了的局不受影响
  assert.equal(roundStatusKey({ ...base, awaiting: false }), 'ROUND_LOSE');
  assert.equal(roundStatusKey({ ...base, payoutCents: 30n, awaiting: false }), 'ROUND_WIN');
});

test('接线:列表与抽屉**都**把 awaiting 传给了状态判定(逐处钉,不合并)', () => {
  for (const [label, file] of [
    ['列表', 'src/lib/adminRoundList.ts'],
    ['抽屉', 'src/lib/adminRoundDetail.ts'],
  ] as const) {
    const src = read(file);
    const i = src.indexOf("roundStatusKey({ source: 'provider'");
    const j = src.indexOf("roundStatusKey({\n          source: 'provider'");
    const at = i >= 0 ? i : j;
    assert.ok(at >= 0, `${label}(${file})里找不到三方段的状态判定 —— 改写法了就回来改这条守卫`);
    const call = src.slice(at, src.indexOf('})', at) + 2);
    assert.match(call, /awaiting/,
      `${label}少传 awaiting —— 同一局会在另一处显示成不同状态(2026-09-14 就是这么撞出来的)`);
  }
});

test('接线:抽屉判 awaiting **要调纯层**,不许自己数类型字面值', () => {
  const src = read('src/lib/adminRoundDetail.ts');
  assert.match(src, /awaitingSettlement\(/,
    '抽屉没调 pendingRoundsSpec.awaitingSettlement —— 自己判就是第二套口径');
  // 原来这里钉的是 `nonClosingTxnTypes(` —— 抽屉自己拿「不算下文」名单数类型。那条判定是错的
  // (2026-09-18,T08 · D-286):它是全仓**第二份**「有没有下文」判据,认不出 BetNSettle 的输局
  // (一回调即完结、只有一行下注),抽屉于是说「待结算」。现在「有没有下文」只问纯层
  // `roundHasClosing`(它里面仍走登记表,COMPLETE 这类未登记字面值照旧算下文),所以钉它。
  assert.match(src, /roundHasClosing\(txns\)/,
    '「算不算下文」没调纯层 roundHasClosing —— 自己数类型就是第二份判据(会漏 BetNSettle 输局 / COMPLETE 这类完结锚)');
  assert.doesNotMatch(src, /nonClosingTxnTypes\(/,
    '抽屉又自己拿 nonClosingTxnTypes 数类型了 —— 那是第二份「有没有下文」判据,认不出 BetNSettle 输局');
  // 反向:不许在这个文件里手写类型字面值来判下文
  assert.doesNotMatch(src, /['"]COMPLETE['"]/,
    '抽屉里出现了手写的 COMPLETE 字面值 —— 那是第二份名单,登记表加新值时它不会跟着变');
});

// ── 结算信号按厂牌分档(2026-09-14,PRD `2026-09-14-settlement-signal-per-vendor.md`)──
//
// 聚合商一家网关下十几个厂牌,「输局发不发完结消息」逐家不同。整家登记成 explicit 的后果:
// 不发的那几家每一笔输局都显示「待结算」—— 实测 333 局待结算里 331 局是假信号,
// 而真正悬着的 2 局淹在里面没人看得见。

test('厂牌分档:登记了「不发完结」的厂牌,输局不再判待结算', () => {
  const base = { hasClosing: false, roundSettleTime: null, now: new Date('2026-09-14T00:00:00Z') };
  // 实测从不发完结 → 输局就是输了
  assert.equal(awaitingSettlement({ ...base, provider: 'elitehubz', vendorCode: 'JILI' }), false);
  assert.equal(awaitingSettlement({ ...base, provider: 'elitehubz', vendorCode: 'JDB' }), false);
  // 实测会发完结 → 没收到就是真的还在等(**这 1 局正是本次要保住的真信号**)
  assert.equal(awaitingSettlement({ ...base, provider: 'elitehubz', vendorCode: 'PRGM' }), true);
});

test('厂牌分档:**没登记的厂牌回落整家档位**,方向是「吵而不瞎」', () => {
  const base = { hasClosing: false, roundSettleTime: null, now: new Date('2026-09-14T00:00:00Z') };
  // Hacksaw / Spribe 刻意没登记(观测不足)→ 回落 elitehubz 的 explicit
  for (const v of ['HSW', 'SPRIBE', 'NEVER_SEEN_VENDOR', '', null, undefined]) {
    assert.equal(awaitingSettlement({ ...base, provider: 'elitehubz', vendorCode: v }), true,
      `厂牌 ${String(v)} 应当回落整家档位(explicit),而不是静默变成「不等了」`);
  }
  // 直连供应商没有厂牌这一层,行为一个字不变
  assert.equal(awaitingSettlement({ ...base, provider: 'cryptogame', vendorCode: 'JILI' }), false,
    'cryptogame 是 payoutOnly,不该被 elitehubz 的厂牌表影响');
});

test('厂牌分档:**有下文的局永远不判待结算**,厂牌档位不许翻这一条', () => {
  const now = new Date('2026-09-14T00:00:00Z');
  for (const v of ['JILI', 'JDB', 'PRGM', null]) {
    assert.equal(
      awaitingSettlement({ provider: 'elitehubz', vendorCode: v, hasClosing: true, roundSettleTime: null, now }),
      false, `厂牌 ${String(v)}:已有下文的局不该判待结算`);
  }
});

test('登记表:**每条厂牌登记都必须写依据**(随手可加的条目等于没有登记)', () => {
  let n = 0;
  for (const [prov, vendors] of Object.entries(VENDOR_SETTLEMENT_SIGNAL)) {
    for (const [vendor, entry] of Object.entries(vendors)) {
      n++;
      assert.ok(entry.evidence && entry.evidence.trim().length >= 10,
        `${prov}/${vendor} 的登记没写依据(或写得太短)—— 依据是这张表唯一的防腐剂`);
      assert.ok(['explicit', 'payoutOnly'].includes(entry.signal), `${prov}/${vendor} 的档位取值非法`);
    }
  }
  assert.ok(n >= 3, `登记表只有 ${n} 条,前置断言失败(扫描面塌了)`);
});

test('接线:SQL 侧的厂牌名单**从登记表派生**,且真的接进了返回的表达式', () => {
  const src = read('src/lib/providerRoundsSql.ts');
  assert.match(src, /payoutOnlyVendors\(/,
    'SQL 侧没调 payoutOnlyVendors —— 手写名单会与登记表漂');
  // ⚠️ **只验「函数名出现过」是一条空守卫**(2026-09-14 证伪时当场发现):
  // 把 `${vendorSilent}` 从返回值里删掉,上面那条照样绿,而列表侧的厂牌分档整个失效 ——
  // 表现正是本次要消灭的「列表说待结算、抽屉说已结算」。所以要钉**返回的那一行**。
  const at = src.indexOf('function pendingExpr(');
  assert.ok(at >= 0, '找不到 pendingExpr —— 改名了就回来改这条守卫');
  const body = src.slice(at, src.indexOf('\n}', at));
  const ret = body.slice(body.lastIndexOf('return '));
  assert.match(ret, /vendorSilent/,
    'pendingExpr 的返回值里没有厂牌那一段 —— 名单算出来了却没接进 SQL,等于没改');
  assert.match(ret, /providerSilent/,
    'pendingExpr 的返回值里没有供应商那一段 —— 原有的 payoutOnly 供应商判定被弄丢了');
  // 反向:不许在 SQL 里出现厂牌码字面值
  for (const v of ['JILI', 'JDB', 'PRGM']) {
    assert.doesNotMatch(src, new RegExp(`['"\`]${v}['"\`]`),
      `SQL 里出现了手写的厂牌码 ${v} —— 那是第二份名单,登记表改了它不会跟着变`);
  }
});

test('接线:**四个消费方都拿到了厂牌**(逐处钉,合并就漏得掉)', () => {
  // 抽屉:自己调 awaitingSettlement
  assert.match(read('src/lib/adminRoundDetail.ts'), /vendorCode:\s*ehVendorSegment\(/,
    '抽屉没把厂牌传进判定');
  // 悬单表 / AI 客服 / 抽屉的折叠路径:都经 foldPendingRounds,在那一处接一次
  assert.match(read('src/lib/pendingRoundsSpec.ts'), /vendorCode:\s*ehVendorSegment\(/,
    'foldPendingRounds 没把厂牌传进判定 —— 平台悬单表与 AI 客服会继续说「待结算」');
  // 列表走 SQL 那条路
  assert.match(read('src/lib/providerRoundsSql.ts'), /payoutOnlyVendors\(/, '列表侧没接厂牌');
});
