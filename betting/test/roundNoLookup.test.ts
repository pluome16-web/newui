import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  roundNosByAnchor, anchorOfRoundNo, lotteryBetWhereOfAnchor, ROUND_NO_LOOKUP_CHUNK, type RoundNoReader,
} from '../src/lib/roundNoLookup';
import { lotteryAnchorKey } from '../src/lib/roundNo';
import { roundNoText, roundSearchOf, ROUND_NO_UNASSIGNED, PLAYER_NO_UNASSIGNED } from '../src/lib/adminRoundSpec';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { ourBetTxRefOf } from '../src/lib/cryptogameOrders';
import { regionFrom } from './sliceAt';

/**
 * 注单号**读侧**的纯层与接线(战役「注单编号与状态」T06,裁决 D-131 / D-133)。
 *
 * 行为(真库上号对不对得上、搜索命中哪一局、查号次数)由 `scripts/e2e-roundno-admin.ts` 跑;
 * 这里钉的是两样真库替不了的:① 查号层对**租户**与**批量**的承诺(喂一个会数调用次数的内存假表),
 * ② 三个露出面各自的接线 —— 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
 */

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 滤掉注释行 —— 注释里解释「为什么不许这么写」本身会写出被禁的那段(纪律 ②′ ③)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// ── 内存假表:照 Prisma 的 where 语义过滤,并记下每一次调用 ──────────────────────
interface Row { no: string; tenantId: string; source: 'INHOUSE' | 'PROVIDER' | 'LOTTERY'; anchorKey: string }
function fakeDb(rows: Row[]) {
  const calls: Array<{ op: string; where: Record<string, unknown> }> = [];
  const hit = (r: Row, where: Record<string, unknown>) => Object.entries(where).every(([k, v]) => {
    const cell = (r as unknown as Record<string, unknown>)[k];
    if (v && typeof v === 'object' && 'in' in v) return (v as { in: unknown[] }).in.includes(cell);
    return cell === v;
  });
  const db = {
    roundNo: {
      findMany: async (a: { where: Record<string, unknown> }) => {
        calls.push({ op: 'findMany', where: a.where });
        return rows.filter((r) => hit(r, a.where)).map((r) => ({ anchorKey: r.anchorKey, no: r.no }));
      },
      findFirst: async (a: { where: Record<string, unknown> }) => {
        calls.push({ op: 'findFirst', where: a.where });
        const r = rows.find((x) => hit(x, a.where));
        return r ? { source: r.source, anchorKey: r.anchorKey } : null;
      },
    },
  } as unknown as RoundNoReader;
  return { db, calls };
}

const T1 = 'tenant-1';
const T2 = 'tenant-2';
const NO_A = '2609101234567890';
const NO_B = '2609100000000001';
/** 别的租户的号,锚与 T1 的某一局**逐字相同**(锚在租户内唯一,跨租户可以撞)。 */
const NO_T2 = '2609109999999999';
const ROWS: Row[] = [
  { no: NO_A, tenantId: T1, source: 'INHOUSE', anchorKey: 'round-a' },
  { no: NO_B, tenantId: T1, source: 'INHOUSE', anchorKey: 'round-b' },
  { no: NO_T2, tenantId: T2, source: 'INHOUSE', anchorKey: 'round-shared' },
];

// ── A · 查号层 ────────────────────────────────────────────────────────────────
test('A1 一批锚一次查出;查不到的锚不在结果里', async () => {
  const { db, calls } = fakeDb(ROWS);
  const anchors = ['round-a', 'round-b', ...Array.from({ length: 18 }, (_, i) => `round-none-${i}`)];
  const got = await roundNosByAnchor(db, T1, 'INHOUSE', anchors);
  assert.equal(calls.length, 1, `20 个锚发了 ${calls.length} 次查询 —— 一页的查号必须是一次批量查,不能逐行`);
  assert.deepEqual([...got].sort(), [['round-a', NO_A], ['round-b', NO_B]]);
  assert.equal(got.has('round-none-0'), false, '查不到的锚不许出现在结果里(不许给空串占位)');
});

test('A2 查号次数只随「块数」变,不随行数变:超过一块才分块', async () => {
  const { db, calls } = fakeDb(ROWS);
  const n = ROUND_NO_LOOKUP_CHUNK * 2 + 5;
  await roundNosByAnchor(db, T1, 'INHOUSE', Array.from({ length: n }, (_, i) => `k${i}`));
  assert.equal(calls.length, 3, `${n} 个锚应分 3 块,实际 ${calls.length} 次`);
  const { db: db2, calls: c2 } = fakeDb(ROWS);
  await roundNosByAnchor(db2, T1, 'INHOUSE', ['round-a', 'round-a', '', 'round-a']);
  assert.equal(c2.length, 1, '重复锚去重后仍是一次');
  assert.deepEqual((c2[0].where.anchorKey as { in: string[] }).in, ['round-a'], '重复锚 / 空锚没去掉');
});

test('A3 空列表不发查询(某条线这一页一行都没有时,查号次数是 0)', async () => {
  const { db, calls } = fakeDb(ROWS);
  const got = await roundNosByAnchor(db, T1, 'PROVIDER', []);
  assert.equal(calls.length, 0);
  assert.equal(got.size, 0);
});

test('A4 按锚查带租户:别的租户同名锚的号查不到', async () => {
  const { db, calls } = fakeDb(ROWS);
  const got = await roundNosByAnchor(db, T1, 'INHOUSE', ['round-shared']);
  assert.equal(got.size, 0, '查到了别的租户的号 —— 查号层的租户条件没进查询');
  assert.equal(calls[0].where.tenantId, T1, '查询条件里没有租户');
  assert.equal(calls[0].where.source, 'INHOUSE', '查询条件里没有业务线 —— 三条线的锚会互相认错');
  await assert.rejects(() => roundNosByAnchor(db, '', 'INHOUSE', ['x']), /租户/, '缺租户没拒');
});

test('A5 按号反查:带不带分隔符都认、号的一部分不认、别的租户的号查不到', async () => {
  const { db, calls } = fakeDb(ROWS);
  const want = { source: 'INHOUSE', anchorKey: 'round-a' };
  assert.deepEqual(await anchorOfRoundNo(db, T1, NO_A), want, '不带分隔符');
  assert.deepEqual(await anchorOfRoundNo(db, T1, '260910-1234567890'), want, '带分隔符');
  assert.deepEqual(await anchorOfRoundNo(db, T1, '  260910 1234567890 '), want, '带空白');
  const before = calls.length;
  assert.equal(await anchorOfRoundNo(db, T1, NO_A.slice(0, 15)), null, '号的一部分被认成了号(PRD §3.1 不认部分匹配)');
  assert.equal(await anchorOfRoundNo(db, T1, '260910-12345'), null);
  assert.equal(calls.length, before, '认不出是号还发了查询');
  assert.equal(await anchorOfRoundNo(db, T1, NO_T2), null, '别的租户的号查到了 —— 号全平台唯一,不带租户就会查到');
  assert.equal(calls[calls.length - 1].where.tenantId, T1, '反查条件里没有租户');
  await assert.rejects(() => anchorOfRoundNo(db, '', NO_A), /租户/);
});

test('A6 六合彩锚的反函数:与 lotteryAnchorKey 往返一致(有组 / 无组老注)', () => {
  const grouped = { groupId: '9b2e7f3a-1c2d-4e5f-8a9b-0c1d2e3f4a5b', id: 'bet1' };
  assert.deepEqual(lotteryBetWhereOfAnchor(lotteryAnchorKey(grouped)), { groupId: grouped.groupId });
  const legacy = { groupId: null, id: 'cmbet0legacy' };
  assert.deepEqual(lotteryBetWhereOfAnchor(lotteryAnchorKey(legacy)), { id: legacy.id },
    '无组老注的锚还原不回那一注 —— 按号查老注会查到别的东西或者查不到');
});

// ── 口径:搜索框要查什么 / 那一格显示什么 ─────────────────────────────────────
test('S1 「注单号 / 局号」框:号反查到哪条线就只查那一局;查不到号照旧按局号查(D-133)', () => {
  assert.deepEqual(roundSearchOf('', null), { kind: 'none' });
  assert.deepEqual(roundSearchOf('  R-123 ', null), { kind: 'ref', ref: 'R-123' }, '不像注单号 → 按对方局号精确查');
  assert.deepEqual(roundSearchOf(NO_A, null), { kind: 'ref', ref: NO_A },
    '像注单号但本租户没有这个号 → 仍按对方局号查(对方局号也可能是 16 位数字),不许当成「查无此局」挡掉');
  assert.deepEqual(roundSearchOf(NO_A, { source: 'INHOUSE', anchorKey: 'round-a' }), { kind: 'inhouse', id: 'round-a' });
  assert.deepEqual(roundSearchOf(NO_A, { source: 'LOTTERY', anchorKey: 'g1' }), { kind: 'elsewhere' },
    '六合彩的号在游戏注单页必须查出空,不许回落成「不筛」');
  // 三方:锚拆回四段,且**对方局号里带 `|` 不被截断**;gameCode 为空(库里 NULL)拆出来是空串。
  const key = providerRoundKey({ provider: 'elitehubz', userId: 'u1', gameCode: null, roundRef: 'R|1|x', txRef: 't' });
  const s = roundSearchOf(NO_A, { source: 'PROVIDER', anchorKey: key });
  assert.deepEqual(s, { kind: 'provider', round: { provider: 'elitehubz', userId: 'u1', gameCode: '', roundId: 'R|1|x' } });
  if (s.kind !== 'provider') return;
  assert.equal(providerRoundKey({ ...s.round, roundRef: s.round.roundId, txRef: s.round.roundId }), key,
    '拆出来的四段拼不回原来的锚 —— 列表按它查到的就不是那一局');
  assert.deepEqual(roundSearchOf(NO_A, { source: 'PROVIDER', anchorKey: 'broken' }), { kind: 'elsewhere' });
});

test('T1 注单号那一格:有号带分隔符,没号是占位 —— 不回退成任何别的 id', () => {
  assert.equal(roundNoText(NO_A), '260910-1234567890');
  assert.equal(roundNoText(null), '编号未分配');
  assert.equal(roundNoText(undefined), ROUND_NO_UNASSIGNED);
  assert.equal(ROUND_NO_UNASSIGNED, PLAYER_NO_UNASSIGNED, '两处「编号未分配」说的是同一类事,文案不许各写一份');
});

test('O1 对方注单 → 我方 BET 的连接键:cryptogame 原样,EliteHubz 按写侧拼法还原', () => {
  assert.equal(ourBetTxRefOf({ provider: 'cryptogame', gameCode: 'game1', orderId: 'o1', betTxnId: 'tx-1' }), 'tx-1');
  // 期望值按写侧 `elitehubz/wallet.ts` 的 `ehTxRef` 格式**手写**(`{厂商}:{局号}:{交易号}:{Type}`),
  // 不调被测函数去造 —— 两边同源的话写错了也会对称抵消(纪律「守卫与被验对象同源」)。
  assert.equal(ourBetTxRefOf({ provider: 'elitehubz', gameCode: 'JILI_SuperAce', orderId: 'R9', betTxnId: 'tx-9' }), 'JILI:R9:tx-9:1');
  assert.equal(ourBetTxRefOf({ provider: 'elitehubz', gameCode: 'nounderscore', orderId: 'R9', betTxnId: 'tx-9' }), 'EH:R9:tx-9:1');
  assert.equal(ourBetTxRefOf({ provider: 'cryptogame', gameCode: 'g', orderId: 'o', betTxnId: '' }), null, '空交易号 → 连不上,不猜');
});

// ── 接线:三个露出面 + 抽屉,各钉一条(纪律 ②⁷)────────────────────────────────
/** 每一次查号都必须是一条顶层的 `const x = await roundNosByAnchor(` —— 写进 `.map` 回调里就是逐行查。 */
function assertBatchCalls(src: string, file: string, expected: number) {
  const all = [...src.matchAll(/roundNosByAnchor\(/g)].length;
  const stmt = [...src.matchAll(/^\s*const \w+ = await roundNosByAnchor\(/gm)].length;
  assert.equal(all, expected, `${file}:查号调用 ${all} 处,应为 ${expected}(每条线一次)`);
  assert.equal(stmt, all, `${file}:有查号调用不是顶层的 \`const x = await roundNosByAnchor(\` —— 多半被写进了逐行回调`);
  assert.doesNotMatch(src, /\.(map|forEach)\(\s*async/, `${file}:出现了 async 回调 —— 查号不许逐行发`);
}

test('W1 后台注单页读侧:两条线各查一次号,搜索经查号层反查', () => {
  const src = code(read('src/lib/adminRoundList.ts'));
  const body = regionFrom(src, 'export async function listAdminRounds', null, 'W1 listAdminRounds');
  assertBatchCalls(body, 'adminRoundList.ts', 2);
  assert.match(body, /roundNosByAnchor\(prisma, tenantId, 'INHOUSE',/);
  assert.match(body, /roundNosByAnchor\(prisma, tenantId, 'PROVIDER',/);
  assert.match(body, /anchorOfRoundNo\(prisma, tenantId, roundInput\)/, '搜索没经查号层按号反查');
  assert.match(body, /roundNo: \(r\.source === 'inhouse' \? inhouseNos : providerNos\)\.get\(anchorKey\) \?\? null,/,
    '没号时必须是 null(页面显示「编号未分配」),不许回退成别的 id');
  // 锚只经既有函数:自研 = GameRound.id,三方 = providerRoundKey 造出来的折叠键。
  assert.match(body, /anchorKey: r\.id,/);
  assert.match(body, /anchorKey: foldKey,/);
});

test('W2 六合彩注单接口:号一次查回、按号查在接口侧、不回落内部用户 id', () => {
  const src = code(read('src/app/api/admin/lottery/bets/route.ts'));
  assertBatchCalls(src, 'lottery/bets/route.ts', 1);
  assert.match(src, /roundNosByAnchor\(prisma, tid, 'LOTTERY', bets\.map\(\(b\) => lotteryAnchorKey\(b\)\)\)/,
    '六合彩的锚没走 lotteryAnchorKey(与发号 / 补号同一个函数)');
  assert.match(src, /anchorOfRoundNo\(prisma, tid, roundNoQ\)/, '按号查没走查号层');
  assert.match(src, /hit\.source !== 'LOTTERY'\) return jsonOk\(\{ items: \[\] \}\)/, '查不到 / 别的线的号没有返回空(会回落成不筛)');
  assert.match(src, /lotteryBetWhereOfAnchor\(hit\.anchorKey\)/);
  assert.match(src, /\.\.\.\(byRoundNo \?\? \{\}\)/, '按号查的条件没进 findMany —— 那就成了前端筛');
  // A1-06(硬截断 take:200)已于 2026-09-15 去掉上限,不再钉这个值 —— 见 scaleGuard.test.ts。
  assert.doesNotMatch(src, /\?\?\s*b\.userId/, '查不到玩家时回落成了内部用户 id(PRD §3.5 只显示号)');
  assert.doesNotMatch(src, /\bfor \(/, '接口里出现了循环 —— 查号不许逐行');
});

test('W3 360 抽屉的三方注单:经我方下注记录对号,不拿对方注单字段拼锚(D-133)', () => {
  const src = code(read('src/lib/cryptogameOrders.ts'));
  const body = regionFrom(src, 'async function roundNosOfOrders', 'export async function ordersForUser', 'W3 roundNosOfOrders');
  assertBatchCalls(body, 'cryptogameOrders.roundNosOfOrders', 1);
  assert.equal([...body.matchAll(/prisma\.providerTransaction\.findMany\(/g)].length, 1, '找我方 BET 要一次批量查');
  assert.match(body, /type: 'BET'/, '对的不是我方下注那一笔');
  assert.match(body, /providerRoundKey\(b\)/, '锚没从我方 BET 行算');
  assert.equal([...body.matchAll(/providerRoundKey\(/g)].length, 1, '出现了第二处拼锚 —— 多半是拿对方注单字段直拼');
  const orders = regionFrom(src, 'export async function ordersForUser', null, 'W3 ordersForUser');
  assert.match(orders, /const noOf = await roundNosOfOrders\(tenantId, userId, rows\);/);
  assert.match(orders, /roundNo: noOf\.get\(r\.id\) \?\? null,/);
});

test('W4 注单详情抽屉:号经查号层取,三方锚经 providerRoundKey', () => {
  const src = code(read('src/lib/adminRoundDetail.ts'));
  assertBatchCalls(src, 'adminRoundDetail.ts', 2);
  assert.match(src, /roundNosByAnchor\(prisma, tenantId, 'INHOUSE', \[r\.id\]\)/);
  assert.match(src, /const anchorKey = providerRoundKey\(\{/);
  assert.match(src, /roundNosByAnchor\(prisma, tenantId, 'PROVIDER', \[anchorKey\]\)/);
});

test('W5 三个露出面的那一格都用 roundNoText 画(没号 = 占位,不回退别的 id)', () => {
  const rounds = code(read('src/app/admin/rounds/RoundsTable.tsx'));
  const col = regionFrom(rounds, "title: '注单号'", "title: '游戏'", 'W5 RoundsTable 注单号列');
  assert.match(col, /dataIndex: 'roundNo'/);
  assert.match(col, /\{roundNoText\(no\)\}/);
  assert.doesNotMatch(col, /\bshort\(|\.id\b|\bkey\b/, '注单号那一列引用了局号 / 行键 —— 没号时会回退显示别的 id');
  assert.match(rounds, /label: '注单号',[\s\S]{0,300}\{roundNoText\(detail\.roundNo\)\}/, '抽屉里没有注单号那一行');

  const lottery = code(read('src/app/admin/lottery-bets/LotteryBetsClient.tsx'));
  const lcol = regionFrom(lottery, "title: '注单号'", "title: '期号'", 'W5 六合彩注单号列');
  assert.match(lcol, /\{roundNoText\(no\)\}/);
  assert.doesNotMatch(lcol, /\.id\b/);

  const drawer = code(read('src/app/admin/users/Profile360Drawer.tsx'));
  assert.match(drawer, /\{roundNoText\(o\.roundNo\)\}/, '360 抽屉三方注单明细没有注单号');
});

test('W6 六合彩注单页的表按规范改齐:注单号首列、每列有档位宽度、scroll.x = 列宽之和', () => {
  const src = code(read('src/app/admin/lottery-bets/LotteryBetsClient.tsx'));
  const cols = regionFrom(src, 'const COLUMNS', 'const SCROLL_X', 'W6 六合彩列定义');
  const titles = [...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  assert.equal(titles[0], '注单号', `六合彩注单页第一列是「${titles[0]}」—— 与游戏注单页同一个读序`);
  const widths = [...cols.matchAll(/width: (COL(?:_NAME|_TEXT)?(?:\.\w+)?)\b/g)].length;
  assert.equal(widths, titles.length, `${titles.length} 列里只有 ${widths} 列用了档位宽度`);
  assert.match(src, /scroll=\{\{ x: SCROLL_X \}\}/);
  assert.doesNotMatch(src, /max-content/, "scroll.x 又写回了 'max-content'(后台规范:写列宽之和)");
  assert.match(src, /const SCROLL_X = COLUMNS\.reduce\(/);
});
