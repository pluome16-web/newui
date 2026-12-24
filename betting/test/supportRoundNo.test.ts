import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SUPPORT_DATA_KEYS, SUPPORT_DECLARED_FIELDS, PEER_MAX_FIELDS_PER_TYPE, SUPPORT_LIST_TYPES,
  buildCapabilities, roundNoField, providerRoundKeyParts, supportOrderRowOfRound,
  type SupportProviderRound, type SupportListType,
} from '../src/lib/supportDataShape';
import { providerRoundKey, type ProviderRoundKeyInput } from '../src/lib/providerCapabilities';
import { formatRoundNo } from '../src/lib/roundNoSpec';
import { regionFrom } from './sliceAt';

/**
 * 注单号露出到 AI 客服与六合彩玩家页(战役「注单编号与状态」T08,PRD §3.5,D-106 / D-108 / D-129 / D-131)。
 *
 * 行为(真库上按号查不查得到、别人的号查不查得到、一页查几次号)由 `scripts/e2e-support-filters.ts` ⑭ 跑;
 * 这里钉三样真库替不了的:① 对方协议的两条硬约束(追加的字段必须声明、合并后不超上限)·
 * ② 纯层(号那个键怎么出、三方锚怎么拆)· ③ 接线 —— 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
 */

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 滤掉注释 —— 注释里解释「为什么不许这么写」本身会写出被禁的那段(纪律 ②′ ③)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
/** 先按**原文**切(有的锚是注释),再滤注释。 */
const region = (file: string, start: string, end: string | null, label: string) =>
  code(regionFrom(read(file), start, end, label));

// 勘误(2026-12-24,战役 v2-features T02):投注合并查询原样搬到 `src/lib/betRecords.ts`(与玩家页 /v2/bets 共用),锚点改指新文件,判据没松。
const API = 'src/lib/betRecords.ts';
const NO = '2609111234567890';

// ── ① 对方协议 ───────────────────────────────────────────────────────────────

/**
 * 对方 `orders` 的**预置**字段(ai-support `src/lib/integration/presetTypes.ts` 的 orders 那一条,2026-09-11 取证)。
 * 手抄一份是有意的:它是**对方**的事实,我方仓库里没有别的出处;对方改了预置,这里要跟着核一次。
 */
const PEER_ORDER_PRESET = ['id', 'product', 'amount', 'currency', 'status', 'createdAt', 'settledAt', 'payout'];

/** 列表类 → 我方响应白名单里的那一类(`SUPPORT_DATA_KEYS` 用单数)。 */
const KEYS_OF: Record<SupportListType, keyof typeof SUPPORT_DATA_KEYS> = {
  deposits: 'deposit', withdrawals: 'withdrawal', orders: 'order', bonuses: 'bonus',
  rebates: 'rebate', referrals: 'referral', campaigns: 'campaign',
};

test('协议:订单行的键 = 对方预置 + 我方声明的追加字段,一个不多一个不少', () => {
  const declared = (SUPPORT_DECLARED_FIELDS.orders ?? []).map((f) => f.key);
  assert.ok(declared.includes('roundNo'), '注单号没有在 ping 里声明 —— 对方按声明取值,没声明的键静默丢弃,AI 永远看不见它');
  // 响应里多出来、却没声明的键:对方 `dataApi.pickFields` 静默丢弃,两边零报错。
  const extra = SUPPORT_DATA_KEYS.order.filter((k) => !PEER_ORDER_PRESET.includes(k));
  assert.deepEqual(extra, declared, '响应里追加的键与 ping 里声明的追加字段对不上');
  // 预置字段一个都不许丢(对方:预置字段不可删)。
  for (const k of PEER_ORDER_PRESET) assert.ok((SUPPORT_DATA_KEYS.order as readonly string[]).includes(k), `预置字段 ${k} 不见了`);
});

test('协议:每个声明的追加字段都真的在响应白名单里,且合并后不超对方上限', () => {
  for (const t of SUPPORT_LIST_TYPES) {
    const fields = SUPPORT_DECLARED_FIELDS[t];
    if (!fields) continue;
    const keys = SUPPORT_DATA_KEYS[KEYS_OF[t]] as readonly string[];
    for (const f of fields) {
      assert.ok(keys.includes(f.key), `${t}.${f.key} 声明了却不在响应白名单里 —— 对方会记「声明了但响应里没有这个键」`);
      assert.ok(f.label.zh && f.label.en, `${t}.${f.key} 缺中文或英文名`);
    }
    // 超了对方**整类的字段声明被丢弃、退回预置**(ai-support `typeSpec.resolveTypes`)—— 注单号跟着没了。
    assert.ok(keys.length <= PEER_MAX_FIELDS_PER_TYPE, `${t} 合并后 ${keys.length} 个字段,超过对方上限 ${PEER_MAX_FIELDS_PER_TYPE}`);
  }
});

test('协议:ping 只在订单类上带 fields,其余各类照旧只写 key + filters', () => {
  const caps = buildCapabilities('https://play.example.com');
  const orders = caps.types.find((x) => x.key === 'orders');
  assert.deepEqual(orders?.fields, [{ key: 'roundNo', label: { zh: '注单号', en: 'Bet No.' } }]);
  for (const t of caps.types) {
    if (t.key === 'orders') continue;
    assert.ok(!('fields' in t), `${t.key} 带出了 fields —— 没登记的类型应沿用对方预置`);
  }
});

// ── ② 纯层 ───────────────────────────────────────────────────────────────────

test('号那个键:有号给带分隔符的展示形态,没号就没有这个键(不给空串、不回退别的 id)', () => {
  assert.deepEqual(roundNoField(NO), { roundNo: '260911-1234567890' });
  assert.equal(roundNoField(NO).roundNo, formatRoundNo(NO));
  for (const none of [null, undefined, '']) assert.deepEqual(roundNoField(none), {}, `${String(none)} 应当没有这个键`);
});

const ROUND: SupportProviderRound = {
  key: 'elitehubz|u1|eh:x|R1', provider: 'elitehubz', gameCode: 'eh:x', anchorId: 'ptx_1',
  firstBetAt: new Date('2026-09-11T01:00:00.000Z'), currency: 'USD', betCents: 500n, payoutCents: 1500n,
  statusKey: 'ROUND_WIN', settledAt: new Date('2026-09-11T01:05:00.000Z'),
};

test('三方那一行:带号时 roundNo 排在最后(其余键顺序与改前一致),不带号时没有这个键', () => {
  const withNo = supportOrderRowOfRound(ROUND, 'Super Ace', NO);
  assert.equal(withNo.roundNo, '260911-1234567890');
  assert.equal(Object.keys(withNo).at(-1), 'roundNo');
  const without = supportOrderRowOfRound(ROUND, 'Super Ace');
  assert.ok(!('roundNo' in without), '没号的行带出了 roundNo 键');
  const rest: Record<string, unknown> = { ...withNo };
  delete rest.roundNo;
  assert.deepEqual(Object.keys(rest), Object.keys(without), '加号之后别的键的顺序变了');
  assert.deepEqual(rest, { ...without }, '加号之后别的键的值变了');
});

test('三方锚的拆分:与 providerRoundKey 往返一致(游戏码为空 · 局号里带 |)', () => {
  const cases: ProviderRoundKeyInput[] = [
    { provider: 'elitehubz', userId: 'u1', gameCode: 'eh:x', roundRef: 'R1', txRef: 't1' },
    { provider: 'cryptogame', userId: 'u2', gameCode: null, roundRef: null, txRef: 'tx-only' },
    { provider: 'elitehubz', userId: 'u3', gameCode: 'eh:y', roundRef: 'A|B|C', txRef: 't3' },
  ];
  for (const c of cases) {
    const key = providerRoundKey(c);
    const p = providerRoundKeyParts(key);
    assert.ok(p, `${key} 拆不开`);
    assert.equal(p.provider, c.provider);
    assert.equal(p.userId, c.userId, '玩家段拆错 —— 按号查时核归属靠的就是它');
    assert.equal(p.gameCode, c.gameCode ?? '');
    assert.equal(p.ref, c.roundRef ?? c.txRef);
    assert.equal(`${p.provider}|${p.userId}|${p.gameCode}|${p.ref}`, key);
  }
  for (const bad of ['', 'a', 'a|b', 'a|b|c']) assert.equal(providerRoundKeyParts(bad), null, `${bad} 应当拆不开`);
});

// ── ③ 接线 ───────────────────────────────────────────────────────────────────

/**
 * 每一次查号都必须是一条顶层的 `const x = await roundNosByAnchor(` —— 写进逐行回调里就是逐行查。
 * `noLoops`:这一段里压根不该有循环(`queryProviderRounds` 为游戏名本来就有一个 for,不适用)。
 */
function assertBatchCalls(src: string, where: string, expected: number, noLoops = true) {
  const all = [...src.matchAll(/roundNosByAnchor\(/g)].length;
  const stmt = [...src.matchAll(/^\s*const \w+ = await roundNosByAnchor\(/gm)].length;
  assert.equal(all, expected, `${where}:查号调用 ${all} 处,应为 ${expected}`);
  assert.equal(stmt, all, `${where}:有查号调用不是顶层的 \`const x = await roundNosByAnchor(\` —— 多半被写进了逐行回调`);
  assert.doesNotMatch(src, /\.(map|forEach)\(\s*async/, `${where}:出现了 async 回调 —— 查号不许逐行发`);
  if (noLoops) assert.doesNotMatch(src, /\bfor \(/, `${where}:出现了循环 —— 查号不许逐行发`);
}

const ORDERS = () => region(API, 'async function queryOrders', '\n}\n', 'betRecords.ts 的 queryOrders');
const PROVIDER = () => region(API, 'async function queryProviderRounds', '\n/**\n * `filters.id`', 'betRecords.ts 的 queryProviderRounds');

test('AI 客服 · 按号查:像注单号才反查,原 id 照样认,号的一部分不认', () => {
  const orders = ORDERS();
  assert.match(orders, /const byRoundNo = f\.id && looksLikeRoundNo\(f\.id\) \? await anchorOfRoundNo\(prisma, tenantId, f\.id\) : null;/,
    '按号反查没走查号层(只认完整 16 位、只在本租户里查的承诺在那里)');
  // 原 id 保留一版(PRD §3.5「以免对方平台断」):两张表的 id 条件里都还有 f.id 本身。
  assert.match(orders, /id: \{ in: \[f\.id, \.\.\.\(byRoundNo\?\.source === 'INHOUSE' \? \[byRoundNo\.anchorKey\] : \[\]\)\] \}/,
    '自研:原 id 没了,或者号没落到 GameRound.id');
  assert.match(orders, /OR: \[\{ id: f\.id \}, \.\.\.\(byRoundNo\?\.source === 'LOTTERY' \? \[lotteryBetWhereOfAnchor\(byRoundNo\.anchorKey\)\] : \[\]\)\]/,
    '六合彩:原 id 没了,或者号没经 lotteryBetWhereOfAnchor 落到那一次提交');
  assert.match(orders, /\.\.\.scope, \.\.\.inhouseIdWhere,/, '自研的 id 条件没进查询');
  assert.match(orders, /\.\.\.scope, \.\.\.lotteryIdWhere,/, '六合彩的 id 条件没进查询');
  assert.match(orders, /queryProviderRounds\([^)]*byRoundNo\)/, '三方那一支没拿到反查出的锚');
  assert.doesNotMatch(orders, /startsWith|contains|endsWith/, '按号查出现了部分匹配(PRD §3.1 不认部分号码)');
});

test('AI 客服 · 三方按号查:先核锚里的玩家,再在这个玩家名下取下注,以 providerRoundKey 为准', () => {
  assert.match(PROVIDER(), /findScopedBet\(tenantId, userId, f\.id\)\s*\?\? \(byRoundNo\?\.source === 'PROVIDER' \? await betOfProviderAnchor\(tenantId, userId, byRoundNo\.anchorKey\) : null\)/,
    '三方:原 id 与注单号不是「先原 id、再按号」');
  const fn = region(API, 'async function betOfProviderAnchor', '\n}\n', 'betRecords.ts 的 betOfProviderAnchor');
  assert.match(fn, /if \(!p \|\| p\.userId !== userId\) return null;/, '没核这个号属于当前玩家');
  assert.match(fn, /tenantId, userId, provider: p\.provider/, '取下注没带租户 + 当前玩家双作用域');
  assert.match(fn, /return bet && providerRoundKey\(bet\) === anchorKey \? bet : null;/, '认不认一局没以 providerRoundKey 为准');
});

test('AI 客服 · 输出带号:每条线一页一次查号,号经 roundNoField 出', () => {
  const orders = ORDERS();
  assertBatchCalls(orders, 'queryOrders', 2);
  assert.match(orders, /roundNosByAnchor\(prisma, tenantId, 'INHOUSE', rounds\.map\(\(r\) => r\.id\)\)/, '自研的锚不是 GameRound.id');
  assert.match(orders, /roundNosByAnchor\(prisma, tenantId, 'LOTTERY', lotteryBets\.map\(\(b\) => lotteryAnchorKey\(b\)\)\)/,
    '六合彩的锚没走 lotteryAnchorKey(与发号同一个函数)');
  assert.match(orders, /select: \{[^}]*\bgroupId: true/, '六合彩没取 groupId —— 锚会全部退成一注一号');
  // 逐条线各钉一条(纪律 ②⁷)。
  assert.match(orders, /\.\.\.roundNoField\(inhouseNos\.get\(r\.id\)\)/, '自研行没带号');
  assert.match(orders, /\.\.\.roundNoField\(lotteryNos\.get\(lotteryAnchorKey\(b\)\)\)/, '六合彩行没带号');
  const pr = PROVIDER();
  assertBatchCalls(pr, 'queryProviderRounds', 1, false);
  assert.match(pr, /roundNosByAnchor\(prisma, tenantId, 'PROVIDER', rounds\.map\(\(r\) => r\.key\)\)/, '三方的锚不是折叠键');
  assert.match(pr, /supportOrderRowOfRound\(r, [^\n]*, providerNos\.get\(r\.key\)\)/, '三方行没带号');
});

test('六合彩玩家接口:号一次查回,锚经 lotteryAnchorKey,服务端分页(scaleGuard A1-08 已改)', () => {
  const src = code(read('src/app/api/lottery/bets/route.ts'));
  assertBatchCalls(src, 'api/lottery/bets/route.ts', 1);
  assert.match(src, /roundNosByAnchor\(prisma, user\.tenantId, 'LOTTERY', bets\.map\(\(b\) => lotteryAnchorKey\(b\)\)\)/);
  assert.match(src, /roundNo: nos\.get\(lotteryAnchorKey\(b\)\) \?\? null,/, '没号时必须是 null,不许回退成别的 id');
  // 2026-09-15(盘点 A1-08):`take: 100` 硬截断已改成服务端分页,where 也从字面量
  // 变成按筛选拼出来的对象 —— 这条断言只钉「租户 + 玩家双作用域」这个不变量,
  // 不再钉 where 的具体字面形状(分页/筛选那半由 `test/scaleGuard.test.ts` 的
  // A1-08 与 `test/lotteryBetsQuery.test.ts` 钉)。
  assert.match(src, /tenantId: user\.tenantId, userId: user\.id,/, '「我的投注」丢了租户 + 玩家双作用域');
  assert.doesNotMatch(src, /take: 100\b/, 'take: 100 应该已经改成服务端分页的变量,不该是字面量硬截断');
});

test('六合彩玩家页:移动卡片与桌面表格各显示注单号(分屏宽各钉一条),撤单仍用注单 id', () => {
  const src = read('src/app/lottery/[code]/LotteryPlay.tsx');
  // 2026-09-15(盘点 A1-08 服务端分页改造)勘误:桌面表格外层多包了一层
  // `<div className="overflow-x-auto">`(配合底部新增的「上一页/下一页」分页控件),
  // 终点锚从 `hidden lg:block overflow-x-auto` 改成能唯一定位的注释;
  // 撤单也从直调 `onCancel` 改成先包一层 `handleCancel`(撤单成功后要重拉当前页/当前批,
  // 详见该组件顶部注释),断言跟着改。
  // 勘误(2026-09-23,手机六合彩照 NFGG H5 设计稿 `betsHtml` 改版):移动卡片换成 `.nfgg-lo-bet`,起点锚跟着换;
  // 「不把 375px 卡片撑宽」原来靠 `min-w-0 truncate`,现在那一行是 `flex-wrap`(号太长就折到下一行),改钉 CSS。
  const mobile = regionFrom(src, '<div className="nfgg-lo-bets">', '{/* 桌面:表格 + 传统分页 */}', '移动卡片');
  assert.match(mobile, /\{roundNoText\(b\.roundNo\)\}/, '移动卡片没有注单号(或没号时不显示占位)');
  assert.match(mobile, /<CopyButton value=\{formatRoundNo\(b\.roundNo\)\}/, '移动卡片的注单号不能复制');
  assert.match(read('src/app/globals.css'), /\.nfgg-lo-bet>\.b2\{display:flex;align-items:center;gap:7px;flex-wrap:wrap;/, '移动卡片那一行不折行 —— 号会把 375px 卡片撑宽');
  assert.match(mobile, /handleCancel\(b\.id\)/, '移动卡片撤单不再用注单 id');
  const desktop = regionFrom(src, '{/* 桌面:表格 + 传统分页 */}', '</table>', '桌面表格');
  assert.match(desktop, /<th[^>]*whitespace-nowrap[^>]*>注单号<\/th>/, '桌面表头没有「注单号」');
  assert.match(desktop, /\{roundNoText\(b\.roundNo\)\}/, '桌面表格没有注单号');
  assert.match(desktop, /<CopyButton value=\{formatRoundNo\(b\.roundNo\)\}/, '桌面表格的注单号不能复制');
  assert.match(desktop, /handleCancel\(b\.id\)/, '桌面撤单不再用注单 id');
});
