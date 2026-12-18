// 后台「游戏注单」三方局折叠的 E2E(betting_test 专用,自建租户夹具、跑完删)。
//
// ── 为什么必须有它 ──────────────────────────────────────────────────────────
// 2026-09-07 起注单页的三方侧改成**数据库侧折叠**(`providerRoundsSql.pageProviderRounds`),
// 因为服务端分页 / 精确总数 / 按赢输筛选这三件事都必须在折叠**之后**才知道。
// 于是折叠键在仓库里有了**第二处实现**(SQL 的 GROUP BY 复现
// `providerCapabilities.providerRoundKey`)。两处漂开的形态是:页脚说 328 局、
// 翻到底只有 300,或者某两局被并成一行 —— 而两边代码单看都对,typecheck 与单测全绿。
//
// 所以这条脚本喂**同一批**流水给两套折叠,逐局比对(局数 / 金额 / 退款标记 / 时间)。
// 没有这条断言,SQL 那份漂了不会有任何东西红。
//
// 覆盖的形态(每一条都单独造):多笔 WIN · 部分回滚 · 退还本金 · 跨窗口边界的局 ·
// 两个玩家同局号 · 无 roundRef(靠 txRef 自成一局)。
//
// ── ⑥ 「还在等下文吗」也有两份实现(2026-09-10,战役「注单编号与状态」T10)──────
// SQL 的 `pendingExpr` 与纯层 `pendingRoundsSpec.awaitingSettlement`。原来只有一条读源码的守卫
// (查写法是不是 `NOT IN`)—— 证明得了写法,证明不了此刻两边算出同一个答案(纪律 ②ˣ)。
// 所以同一批局喂两侧逐局比;再把「待结算」/「待结算 · 超时」两个筛选项(D-116,两档互斥)
// 在 SQL 侧筛出来的,与 JS 侧用 `awaitingSettlement` + `pendingOverdue` 算出来的划分逐局比。
// 形状:cryptogame 只有下注 × {预定结算时刻在未来 · 已过 · 为空} · 押得久但时刻未到;
// EliteHubz 只有下注 × {阈值内 · 阈值外} · 下注 + 完结锚 · 下注 + 旁挂调整;阈值 −1 / ±0 / +1 分钟各一局。
// `now` 由调用方传进 SQL(不读真时钟),所以「刚好等于阈值」那一局是确定的,没有时钟抖动。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-rounds-fold.ts
//
// ── ⑦ 导出(2026-09-15,战役「三方游戏修复」T04 · 盘点 #4 #9)────────────────────────
// 25 局夹具 → 导出全集 25 行(对照:同一批经分页解析只有 20 行)· 上限调到 10 → 拒绝、话里有上限与命中数 ·
// 带局内明细与启动来源的行六列有值 · 状态列中文 · 只含本租户。
//
// ── T08:⑦ 的局内明细夹具经写侧 `parseRoundInfo` 产出(不再直写对方原始大写格式);X3′ 断列表「玩法」与抽屉明细有值。
//
// ── ⑧ 已退役供应商(T04 · 盘点 #33)──────────────────────────────────────────────
// 直连 PP 当年派彩行没写游戏码:补码之后与下注折成一局、不是悬单;悬单表不列已退役供应商;
// 作废出口拒绝且账本一分不动(凭证数、流水行数前后相同)。
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { pageProviderRounds } from '../src/lib/providerRoundsSql';
import { groupProviderRounds } from '../src/lib/providerRoundsSpec';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { foldPendingRounds, pendingRoleOf, pendingTableRounds } from '../src/lib/pendingRoundsSpec';
import {
  pendingOverdue, pendingOverdueCutoff, roundStatusKey, roundTagKey, ROUND_TAG_TEXT, type RoundTagKey,
} from '../src/lib/adminRoundSpec';
import { listAdminRounds } from '../src/lib/adminRoundList';
import { getAdminRoundDetail } from '../src/lib/adminRoundDetail';
import { parseRoundInfo } from '../src/lib/roundInfoSpec';
import { roundsCsv, roundsCsvColumns, ROUNDS_EXPORT_MAX, RoundsExportTooLargeError } from '../src/lib/adminRoundExport';
import { providerLimitsFor } from '../src/lib/providerLimits';
import { PENDING_LIMITS_PROVIDER, voidPendingRound, PendingVoidError } from '../src/lib/pendingRounds';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CENTS = (d: number) => BigInt(Math.round(d * 100));
let n = 0; const ok = (m: string) => { console.log('  ✓', m); n++; };

const SLUG = `e2e-rf-${Date.now()}`;
const PROV = 'elitehubz';

/** 相对锚点的时刻。锚点钉死在**自然月中间**,不从 `Date.now()` 派生跨月的约束
 *  —— 夹具里凡是从此刻派生出两个互相有约束的日期,月末就会必红(纪律:时钟维度)。 */
const ANCHOR = new Date('2026-05-15T00:00:00.000Z');
const at = (hours: number) => new Date(ANCHOR.getTime() + hours * 3_600_000);

async function main() {
  const tenant = await prisma.tenant.create({
    data: { slug: SLUG, name: '注单折叠夹具', status: 'ACTIVE', defaultCurrency: 'USD', config: {} },
  });
  try {
    // 阈值读**与注单页同一个值**(平台级 `pendingRoundHours`)—— ⑥ 里整页那一段走 `listAdminRounds`,
    // 它自己读这个值;夹具按别的数造边界局的话,对账比的就不是同一件事。
    const { pendingRoundHours: H } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
    assert.ok(Number.isFinite(H) && H >= 1, `前置:pendingRoundHours=${H} —— 夹具的「10 分钟前」要落在阈值内`);
    await scenarios(tenant.id, H);
    await awaitingScenarios(tenant.id, H);
    await exportScenarios(tenant.id);
    await retiredScenarios(tenant.id, H);
    console.log(`\n✅ e2e-rounds-fold 全绿(${n} 条)`);
  } finally {
    // **收尾挂在「跑完」上而不是「跑绿」上**:挂在绿上的话,一次失败就把整批夹具
    // 永久留在共享库里,而下一轮的红出现在别人身上(纪律 ②:共享夹具那条)。
    await prisma.providerTransaction.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.gameRound.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
  }
}

async function mkUser(tenantId: string, username: string) {
  return prisma.user.create({
    data: { tenantId, username, email: `${username}@e2e.local`, passwordHash: 'x', status: 'ACTIVE' },
  });
}

type TxnSeed = {
  userId: string; gameCode: string | null; roundRef: string | null; txRef: string;
  type: string; amount: bigint; at: Date;
  /** 不给 = `PROV`。 */
  provider?: string;
  /** cryptogame 的预定结算时刻;不给 = null。 */
  roundSettleTime?: Date | null;
};

async function seed(tenantId: string, rows: TxnSeed[]) {
  await prisma.providerTransaction.createMany({
    data: rows.map((r) => ({
      provider: r.provider ?? PROV, tenantId, userId: r.userId, gameCode: r.gameCode,
      roundRef: r.roundRef, txRef: r.txRef, type: r.type, amount: r.amount,
      currency: 'USD', createdAt: r.at, roundSettleTime: r.roundSettleTime ?? null,
    })),
  });
}

async function scenarios(tenantId: string, H: number) {
  const alice = await mkUser(tenantId, `${SLUG}-alice`);
  const bob = await mkUser(tenantId, `${SLUG}-bob`);

  const rows: TxnSeed[] = [
    // ① 普通一局:一注两笔派彩(多笔 WIN)
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R1', txRef: 'T1a', type: 'BET', amount: CENTS(10), at: at(1) },
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R1', txRef: 'T1b', type: 'WIN', amount: CENTS(6), at: at(2) },
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R1', txRef: 'T1c', type: 'WIN', amount: CENTS(9), at: at(3) },
    // ② 部分回滚:派彩发了又收回一半
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R2', txRef: 'T2a', type: 'BET', amount: CENTS(20), at: at(4) },
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R2', txRef: 'T2b', type: 'WIN', amount: CENTS(30), at: at(5) },
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R2', txRef: 'T2c', type: 'WINBACK', amount: CENTS(15), at: at(6) },
    // ③ 退还本金(这一局要被判成「已退款」)
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R3', txRef: 'T3a', type: 'BET', amount: CENTS(8), at: at(7) },
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: 'R3', txRef: 'T3b', type: 'REFUND', amount: CENTS(8), at: at(8) },
    // ④ **两个玩家同局号**:必须是两局,各归各(T04 / 盘点 #6)
    { userId: bob.id, gameCode: 'eh:slot1', roundRef: 'R1', txRef: 'T4a', type: 'BET', amount: CENTS(50), at: at(9) },
    { userId: bob.id, gameCode: 'eh:slot1', roundRef: 'R1', txRef: 'T4b', type: 'WIN', amount: CENTS(0), at: at(10) },
    // ⑤ 同一玩家、同局号、**不同游戏**:也必须是两局
    { userId: alice.id, gameCode: 'eh:slot2', roundRef: 'R1', txRef: 'T5a', type: 'BET', amount: CENTS(3), at: at(11) },
    // ⑥ 没有 roundRef:靠 txRef 自成一局
    { userId: alice.id, gameCode: 'eh:slot1', roundRef: null, txRef: 'T6a', type: 'CREDIT', amount: CENTS(2), at: at(12) },
  ];
  await seed(tenantId, rows);

  // ── ① SQL 折叠 == 内存折叠 ────────────────────────────────────────────────
  const sql = await pageProviderRounds({ now: new Date(), tenantId, take: 100, pendingRoundHours: H });
  const raw = await prisma.providerTransaction.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' } });
  const mem = groupProviderRounds(raw, 100);

  assert.equal(sql.rows.length, mem.length, `局数不一致:SQL ${sql.rows.length} vs 内存 ${mem.length}`);
  assert.equal(sql.total, mem.length, `总数与折叠出的局数不一致:total=${sql.total} 局数=${mem.length}`);
  ok(`局数一致(${mem.length} 局)且 total 与之相等`);

  const keyOfSql = (r: (typeof sql.rows)[number]) => providerRoundKey({
    provider: r.provider, userId: r.userId, gameCode: r.gameCode, roundRef: r.roundId, txRef: r.roundId,
  });
  const memByKey = new Map(mem.map((m) => [m.key, m]));
  for (const r of sql.rows) {
    const m = memByKey.get(keyOfSql(r));
    assert.ok(m, `SQL 折出来一局而内存里没有:${keyOfSql(r)}`);
    assert.equal(r.betCents, m.bet, `${m.key} 投注不一致`);
    assert.equal(r.payoutCents, m.payout, `${m.key} 派彩不一致`);
    assert.equal(r.refunded, m.refunded, `${m.key} 退款标记不一致`);
    assert.equal(r.createdAt.getTime(), m.createdAt.getTime(), `${m.key} 时间不一致`);
  }
  ok('逐局比对:投注 / 派彩 / 退款标记 / 时间全部相同');

  // ── ② 同局号不并行 ────────────────────────────────────────────────────────
  const r1 = sql.rows.filter((r) => r.roundId === 'R1');
  assert.equal(r1.length, 3, `局号 R1 应该是 3 局(alice·slot1 / bob·slot1 / alice·slot2),实际 ${r1.length}`);
  ok('两个玩家同局号 + 同玩家跨游戏同局号:各归各,没有被并成一行');

  // ── ③ 状态筛选(HAVING)──────────────────────────────────────────────────
  const refunded = await pageProviderRounds({ now: new Date(), tenantId, take: 100, pendingRoundHours: H, status: 'ROUND_REFUNDED' });
  assert.deepEqual(refunded.rows.map((r) => r.roundId), ['R3'], '「已退款」筛出来的不是那一局');
  assert.equal(refunded.total, 1, '「已退款」的总数不对');
  const win = await pageProviderRounds({ now: new Date(), tenantId, take: 100, pendingRoundHours: H, status: 'ROUND_WIN' });
  const winIds = win.rows.map((r) => r.roundId).sort();
  // R1(alice):投 10 派 15 → 赢;R2:投 20 派 15 → 输;R3 退款不算;
  // bob 的 R1:投 50 派 0 → 输;alice slot2 R1:投 3 派 0 → 输;T6a:投 0 派 2 → 赢。
  assert.deepEqual(winIds, ['R1', 'T6a'], `「赢」筛出来的是 ${winIds.join(',')}`);
  ok('状态筛选:赢 / 已退款 各自筛得对,且总数跟着筛选走');

  // ── ④ 跨窗口的局:金额必须完整 ────────────────────────────────────────────
  // R2 的三笔分别在 at(4) at(5) at(6)。把窗口起点卡在 at(6) —— 只有最后一笔在窗口内。
  // 行级筛的话投注会变成 0(BET 在窗外);正确行为是**先定候选局、再算全部流水**。
  const cross = await pageProviderRounds({ now: new Date(), tenantId, take: 100, pendingRoundHours: H, from: at(5.5) });
  const r2 = cross.rows.find((r) => r.roundId === 'R2');
  assert.ok(r2, '窗口内应该出现 R2(它的最后一笔在窗口里)');
  assert.equal(r2.betCents, CENTS(20), `跨窗口的局投注被截断了:${r2.betCents}(应为 2000)`);
  assert.equal(r2.payoutCents, CENTS(15), `跨窗口的局派彩被截断了:${r2.payoutCents}(应为 1500)`);
  ok('跨窗口边界的局:金额按整局算完整,没有只统计窗口内那几笔');

  // ── ⑤ 归属按最后一笔 ─────────────────────────────────────────────────────
  // 窗口起点卡在 R2 最后一笔之后 → 这一局整体落在窗口外。
  const after = await pageProviderRounds({ now: new Date(), tenantId, take: 100, pendingRoundHours: H, from: at(6.5) });
  assert.ok(!after.rows.some((r) => r.roundId === 'R2'), 'R2 的最后一笔在窗口外,不该出现');
  ok('一局归哪个窗口按它最后一笔的时间(= 列表上显示的那个时间)');
}

type PendingTag = Extract<RoundTagKey, 'ROUND_PENDING' | 'ROUND_PENDING_OVERDUE'>;
interface Shape {
  ref: string;
  provider: 'cryptogame' | 'elitehubz';
  legs: Array<{ type: string; amount: bigint; agoMs: number }>;
  /** 预定结算时刻,相对 NOW(正 = 未来);null = 对方没给。 */
  settleInMs: number | null;
  /** 期望:还在等下文吗。 */
  awaiting: boolean;
  /** 期望:落进哪个筛选档;不在等 = null。 */
  tag: PendingTag | null;
  /** 游戏码;不给 = 按供应商取 `cg:w` / `eh:w`。`null` = 库里就是 NULL(老行)。 */
  gameCode?: string | null;
}

// ── ⑥ 「还在等」:SQL === 纯层;两个筛选项互斥划分两侧逐局相同(T10 · D-116)──────
async function awaitingScenarios(tenantId: string, H: number) {
  const MIN = 60_000;
  const HR = 3_600_000;
  // 「此刻」也钉在锚点上(与 ①–⑤ 同一个自然月),由我们传给 SQL —— 不读真时钟。
  const NOW = at(24 * 10);
  const ago = (ms: number) => new Date(NOW.getTime() - ms);
  const B = CENTS(10);
  const bet = (agoMs: number) => ({ type: 'BET', amount: B, agoMs });
  const carol = await mkUser(tenantId, `${SLUG}-carol`);

  const shapes: Shape[] = [
    { ref: 'W-CG-FUTURE', provider: 'cryptogame', legs: [bet(10 * MIN)], settleInMs: 6 * HR, awaiting: true, tag: 'ROUND_PENDING' },
    { ref: 'W-CG-PAST', provider: 'cryptogame', legs: [bet(3 * HR)], settleInMs: -2 * HR, awaiting: false, tag: null },
    // 缺预定结算时刻 = 按已结算处理(D-115)。
    { ref: 'W-CG-NULL', provider: 'cryptogame', legs: [bet(3 * HR)], settleInMs: null, awaiting: false, tag: null },
    // 押了很久但对方给的时刻还没到:还在等,而且已经超时 —— 超时那一档不只属于 EliteHubz。
    { ref: 'W-CG-OLD', provider: 'cryptogame', legs: [bet((H + 6) * HR)], settleInMs: HR, awaiting: true, tag: 'ROUND_PENDING_OVERDUE' },
    { ref: 'W-EH-FRESH', provider: 'elitehubz', legs: [bet(10 * MIN)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING' },
    { ref: 'W-EH-STALE', provider: 'elitehubz', legs: [bet((H + 6) * HR)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING_OVERDUE' },
    { ref: 'W-EH-COMPLETE', provider: 'elitehubz', legs: [bet((H + 6) * HR), { type: 'COMPLETE', amount: 0n, agoMs: (H + 5.5) * HR }],
      settleInMs: null, awaiting: false, tag: null },
    { ref: 'W-EH-ADJUST', provider: 'elitehubz', legs: [bet(10 * MIN), { type: 'ADJUST', amount: 1n, agoMs: 5 * MIN }],
      settleInMs: null, awaiting: true, tag: 'ROUND_PENDING' },
    // 阈值边界:−1 分钟 / 刚好 / +1 分钟。「刚好」算超时(`pendingOverdue` 用 `>=`)。
    { ref: 'W-EDGE-IN', provider: 'elitehubz', legs: [bet(H * HR - MIN)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING' },
    { ref: 'W-EDGE-EQ', provider: 'elitehubz', legs: [bet(H * HR)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING_OVERDUE' },
    { ref: 'W-EDGE-OUT', provider: 'elitehubz', legs: [bet(H * HR + MIN)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING_OVERDUE' },
    // 盘点 #15(T04):带局号、局内一笔下注都没有的纯钱包动作(EliteHubz `/wallet` 扣 / 加)—— 不是在等下文。
    // 扣的那一局押得比阈值还久:改之前它会被判成「待结算」且永不变黄(没有下注时刻)。
    { ref: 'W-EH-WALLET-ADJ', provider: 'elitehubz', legs: [{ type: 'ADJUST', amount: 1n, agoMs: (H + 6) * HR }],
      settleInMs: null, awaiting: false, tag: null },
    { ref: 'W-EH-WALLET-CR', provider: 'elitehubz', legs: [{ type: 'CREDIT', amount: 1n, agoMs: 10 * MIN }],
      settleInMs: null, awaiting: false, tag: null },
    // 厂牌分支真库对账(T04 · 盘点 #15):JILI / JDB 登记为不发完结 → 无下文不算在等;
    // PRGM 登记为发完结 → 在等;无下划线老码与 NULL 码回落整家(explicit)→ 在等。
    { ref: 'W-V-JILI', provider: 'elitehubz', gameCode: 'eh:JILI_591', legs: [bet(10 * MIN)], settleInMs: null, awaiting: false, tag: null },
    { ref: 'W-V-JDB', provider: 'elitehubz', gameCode: 'eh:JDB_7001', legs: [bet(10 * MIN)], settleInMs: null, awaiting: false, tag: null },
    { ref: 'W-V-PRGM', provider: 'elitehubz', gameCode: 'eh:PRGM_vs20', legs: [bet(10 * MIN)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING' },
    { ref: 'W-V-OLD', provider: 'elitehubz', gameCode: 'eh:oldslot', legs: [bet(10 * MIN)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING' },
    { ref: 'W-V-NULL', provider: 'elitehubz', gameCode: null, legs: [bet(10 * MIN)], settleInMs: null, awaiting: true, tag: 'ROUND_PENDING' },
  ];

  await seed(tenantId, shapes.flatMap((s) => s.legs.map((l, i) => ({
    provider: s.provider, userId: carol.id,
    gameCode: s.gameCode !== undefined ? s.gameCode : s.provider === 'cryptogame' ? 'cg:w' : 'eh:w',
    roundRef: s.ref, txRef: `${SLUG}-${s.ref}-${i}`, type: l.type, amount: l.amount, at: ago(l.agoMs),
    roundSettleTime: s.settleInMs === null ? null : new Date(NOW.getTime() + s.settleInMs),
  }))));
  // 一局自研:A4 的对象。没有它的话「一条自研局都不出现」在一个没有自研局的夹具上恒真。
  await prisma.gameRound.create({
    data: {
      tenantId, userId: carol.id, game: 'dice', currency: 'USD', betAmount: B, payoutAmount: 0n,
      serverSeed: 'e2e', serverSeedHash: 'e2e', clientSeed: 'e2e', nonce: 0, createdAt: ago(HR),
    },
  });

  // 不一致先收集、最后一起报 —— 一次证伪要看得见它让哪几条判据同时红,而不是只看见第一条。
  const fails: string[] = [];
  const check = (id: string, cond: boolean, msg: string) => { if (!cond) fails.push(`${id} ${msg}`); };
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const refsOf = (tag: PendingTag) => shapes.filter((s) => s.tag === tag).map((s) => s.ref).sort();

  // ── 两侧各算一遍 ──
  const base = { tenantId, now: NOW, pendingRoundHours: H, userIds: [carol.id], take: 100 };
  const all = await pageProviderRounds(base);
  assert.equal(all.rows.length, shapes.length, `前置:carol 应折出 ${shapes.length} 局,实际 ${all.rows.length}`);

  const raw = await prisma.providerTransaction.findMany({
    where: { tenantId, userId: carol.id }, orderBy: { createdAt: 'desc' },
  });
  const mem = new Map(groupProviderRounds(raw, 100).map((g) => [g.key, g]));
  // 纯层的「还在等吗」= 悬单折叠(不设阈值闸)的成员。它含厂牌切法与「局内要有下注」——
  // 裸 `awaitingSettlement` 两样都不看,拿它对账证明不了 #15 那一维(T04 改)。
  const pureAwaiting = new Set(
    foldPendingRounds(raw, { cutoff: new Date(8.64e15), now: NOW, limit: Infinity }).map((g) => g.key),
  );
  // 纯层的输入按纯层自己的词汇折:`pendingRoleOf` 判下文 / 下注,预定结算时刻取最晚(同 `foldPendingRounds`)。
  const pure = new Map<string, { provider: string; hasClosing: boolean; settleAt: Date | null; firstBetAt: Date | null }>();
  for (const t of raw) {
    const k = providerRoundKey(t);
    const g = pure.get(k) ?? { provider: t.provider, hasClosing: false, settleAt: null, firstBetAt: null };
    const role = pendingRoleOf(t.type);
    if (role === 'closes') g.hasClosing = true;
    if (role === 'stake' && (!g.firstBetAt || t.createdAt < g.firstBetAt)) g.firstBetAt = t.createdAt;
    if (t.roundSettleTime && (!g.settleAt || t.roundSettleTime > g.settleAt)) g.settleAt = t.roundSettleTime;
    pure.set(k, g);
  }

  const jsTag = new Map<string, RoundTagKey>();
  for (const r of all.rows) {
    const k = providerRoundKey({ provider: r.provider, userId: r.userId, gameCode: r.gameCode, roundRef: r.roundId, txRef: r.roundId });
    const p = pure.get(k);
    const m = mem.get(k);
    const s = shapes.find((x) => x.ref === r.roundId);
    assert.ok(p && m && s, `SQL 折出了一局而纯层 / 夹具里没有:${k}`);
    const awaitingPure = pureAwaiting.has(k);
    check('D1', r.awaiting === awaitingPure, `${r.roundId}:SQL 说还在等=${r.awaiting},纯层 foldPendingRounds 说 ${awaitingPure}`);
    check('D1', awaitingPure === s.awaiting, `${r.roundId}:纯层说还在等=${awaitingPure},夹具期望 ${s.awaiting}`);
    check('D1', (r.firstBetAt?.getTime() ?? null) === (p.firstBetAt?.getTime() ?? null), `${r.roundId}:最早下注时刻两侧不一致`);
    const statusKey = roundStatusKey({
      source: 'provider', refunded: m.refunded, awaiting: awaitingPure, betCents: m.bet, payoutCents: m.payout,
    });
    jsTag.set(r.roundId, roundTagKey(statusKey, awaitingPure && pendingOverdue(p.firstBetAt, NOW, H)));
  }

  // ── 两个筛选项:SQL 侧筛出来的 vs JS 侧的互斥划分 ──
  const pendRes = await pageProviderRounds({ ...base, status: 'ROUND_PENDING' });
  const overRes = await pageProviderRounds({ ...base, status: 'ROUND_PENDING_OVERDUE' });
  const sqlPend = pendRes.rows.map((r) => r.roundId).sort();
  const sqlOver = overRes.rows.map((r) => r.roundId).sort();
  const jsPend = [...jsTag].filter(([, t]) => t === 'ROUND_PENDING').map(([ref]) => ref).sort();
  const jsOver = [...jsTag].filter(([, t]) => t === 'ROUND_PENDING_OVERDUE').map(([ref]) => ref).sort();
  const sqlAwaiting = all.rows.filter((r) => r.awaiting).map((r) => r.roundId).sort();

  check('A1', same(sqlPend, refsOf('ROUND_PENDING')), `选「待结算」SQL 出 [${sqlPend}],应为还在等且未超时的 [${refsOf('ROUND_PENDING')}]`);
  check('A2', same(sqlOver, refsOf('ROUND_PENDING_OVERDUE')), `选「待结算 · 超时」SQL 出 [${sqlOver}],应为 [${refsOf('ROUND_PENDING_OVERDUE')}]`);
  const both = sqlPend.filter((x) => sqlOver.includes(x));
  check('A3', both.length === 0, `两档有交集 [${both}] —— 同一局在两个筛选项里都出现`);
  check('A3', same([...sqlPend, ...sqlOver].sort(), sqlAwaiting), `两档并集 [${[...sqlPend, ...sqlOver].sort()}] ≠ 全部还在等的局 [${sqlAwaiting}]`);
  check('A3', pendRes.total === sqlPend.length && overRes.total === sqlOver.length, '筛选后的总数没跟着筛选走');
  check('D2', same(sqlPend, jsPend), `「待结算」:SQL [${sqlPend}] vs JS 划分 [${jsPend}]`);
  check('D2', same(sqlOver, jsOver), `「待结算 · 超时」:SQL [${sqlOver}] vs JS 划分 [${jsOver}]`);

  // ── A5 阈值两侧 ──
  const firstBet = (ref: string) => ago(shapes.find((s) => s.ref === ref)!.legs[0].agoMs);
  check('A5', sqlPend.includes('W-EDGE-IN') && !sqlOver.includes('W-EDGE-IN'), '阈值 −1 分钟那局没落在「待结算」(SQL)');
  check('A5', sqlOver.includes('W-EDGE-OUT') && !sqlPend.includes('W-EDGE-OUT'), '阈值 +1 分钟那局没落在「待结算 · 超时」(SQL)');
  check('A5', sqlOver.includes('W-EDGE-EQ') && !sqlPend.includes('W-EDGE-EQ'), '刚好等于阈值那局没算超时(SQL)—— 与 pendingOverdue 的 >= 不一致');
  check('A5', !pendingOverdue(firstBet('W-EDGE-IN'), NOW, H) && pendingOverdue(firstBet('W-EDGE-OUT'), NOW, H)
    && pendingOverdue(firstBet('W-EDGE-EQ'), NOW, H), '显示层 pendingOverdue 对边界三局的结论与夹具不符');

  // ── 整页(listAdminRounds):自研整源跳过 + 画出来的标签就是所选的那一档 ──
  const listed = (status: '' | PendingTag) => listAdminRounds({
    tenantFilter: { tenantId }, user: carol.username, status, now: NOW, pageSize: '50',
  });
  const everything = await listed('');
  assert.ok(everything.rounds.some((r) => r.source === 'inhouse'),
    '前置:不筛状态时应看得到 carol 的那局自研 —— 否则 A4 在没有自研局的夹具上恒真');
  for (const st of ['ROUND_PENDING', 'ROUND_PENDING_OVERDUE'] as const) {
    const res = await listed(st);
    const inhouse = res.rounds.filter((r) => r.source === 'inhouse');
    check('A4', inhouse.length === 0, `选「${st}」整页出现了 ${inhouse.length} 条自研局`);
    const prov = res.rounds.filter((r) => r.source === 'provider');
    const tags = [...new Set(prov.map((r) => roundTagKey(r.statusKey, r.pendingOverdue)))];
    check('D2', tags.length === 0 || (tags.length === 1 && tags[0] === st), `选「${st}」整页画出来的标签是 [${tags}] —— 筛选项与状态列标签对不上`);
    check(st === 'ROUND_PENDING' ? 'A1' : 'A2', same(prov.map((r) => r.id).sort(), refsOf(st)),
      `整页选「${st}」出 [${prov.map((r) => r.id).sort()}],应为 [${refsOf(st)}]`);
  }

  assert.equal(fails.length, 0, `「还在等」对账有 ${fails.length} 条不一致:\n  ${fails.join('\n  ')}`);
  ok(`D1 ${shapes.length} 种形状逐局:SQL 的「还在等」=== 纯层悬单折叠(含纯钱包动作与五种厂牌码,且与夹具期望相同)`);
  ok('A1/A2 两个筛选项各自只出自己那一档(SQL 与整页两层)');
  ok('A3 两档无交集,并集 = 全部还在等的局,总数跟着筛选走');
  ok('A4 选任一档,整页一条自研局都不出现');
  ok('A5 阈值 −1 分钟 → 待结算;刚好 / +1 分钟 → 待结算 · 超时;SQL 与显示层一致');
  ok('D2 SQL 侧的划分 === JS 侧 awaitingSettlement + pendingOverdue 的划分,整页标签与所选档一致');
}

// ── ⑦ 导出:全集不截断 · 超限拒绝 · 六列有值 · 状态中文 · 只含本租户(T04 · 盘点 #4 #9)────
async function exportScenarios(tenantId: string) {
  const dave = await mkUser(tenantId, `${SLUG}-dave`);
  const base = at(24 * 20).getTime();
  // 局内明细**经写侧那次归一化产出**(钱包落 BET 行前调的就是 `parseRoundInfo`),不再直写对方原始大写格式
  // (T08 · L-139:原来这里直写 `Match / BetType …`,绕过了写侧归一化,读侧「再解析一遍恒为 null」的缺陷因此藏了三天)。
  const legs = parseRoundInfo([{
    Match: 'Spain vs Germany', BetType: '1X2', Selection: 'Germany', OddsType: 'Decimal', Odds: 2.1,
    BetPerLine: '0.5', Lines: '20',
  }]);
  assert.ok(legs && legs[0].betType === '1X2', '前置:写侧解析不出对方的示例 —— 夹具说明不了读侧');
  const N = 25;
  await prisma.providerTransaction.createMany({
    data: Array.from({ length: N }, (_, i) => i).flatMap((i) => [
      {
        provider: PROV, tenantId, userId: dave.id, gameCode: 'eh:PRGM_x', roundRef: `X-${i}`, txRef: `${SLUG}-X-${i}-b`,
        type: 'BET', amount: CENTS(1), currency: 'USD', createdAt: new Date(base + i * 60_000),
        roundInfo: legs as unknown as Prisma.InputJsonValue, betIp: '203.0.113.7', betDevice: 'mobile',
      },
      {
        provider: PROV, tenantId, userId: dave.id, gameCode: 'eh:PRGM_x', roundRef: `X-${i}`, txRef: `${SLUG}-X-${i}-w`,
        type: 'WIN', amount: CENTS(i % 2 ? 2 : 0), currency: 'USD', createdAt: new Date(base + i * 60_000 + 1000),
      },
    ]),
  });

  // 隔离:另一个租户里同名玩家的一局,不许出现在本租户的导出里。
  const other = await prisma.tenant.create({
    data: { slug: `${SLUG}-other`, name: '注单折叠夹具·隔离', status: 'ACTIVE', defaultCurrency: 'USD', config: {} },
  });
  try {
    const odave = await mkUser(other.id, `${SLUG}-dave`);
    await prisma.providerTransaction.create({
      data: {
        provider: PROV, tenantId: other.id, userId: odave.id, gameCode: 'eh:PRGM_x', roundRef: 'X-OTHER',
        txRef: `${SLUG}-X-OTHER-b`, type: 'BET', amount: CENTS(1), currency: 'USD', createdAt: new Date(base),
      },
    });

    const q = { tenantFilter: { tenantId }, user: dave.username, now: at(24 * 30) };
    const all = await listAdminRounds({ ...q, exportMax: ROUNDS_EXPORT_MAX });
    assert.equal(all.total, N, `前置:dave 应命中 ${N} 局,实际 ${all.total}`);
    assert.equal(all.rounds.length, N, `导出全集只取回 ${all.rounds.length} 局(命中 ${N})—— 又被截断了`);
    const lines = roundsCsv(all.rounds, 480).replace('﻿', '').trim().split('\r\n');
    assert.equal(lines.length - 1, N, `CSV 数据行 ${lines.length - 1},应为 ${N}`);
    ok(`X1 导出全集:命中 ${N} 局 → CSV ${N} 行`);

    // 对照:同一批经分页解析(页大小超过 100 回落成 20)—— 证明夹具真能显出 #4 那个差异
    const paged = await listAdminRounds({ ...q, pageSize: String(ROUNDS_EXPORT_MAX) });
    assert.equal(paged.rounds.length, 20, `前置对照:经分页解析应回落成 20 行,实际 ${paged.rounds.length} —— 夹具说明不了 #4`);
    ok('X1 对照:同一批经分页解析只有 20 行(改之前导出就是这样)');

    await assert.rejects(
      listAdminRounds({ ...q, exportMax: 10 }),
      (e: unknown) => {
        assert.ok(e instanceof RoundsExportTooLargeError, `超限抛的不是业务拒绝:${String(e)}`);
        assert.match(e.message, /25/, `拒绝文案没说命中数:${e.message}`);
        assert.match(e.message, /10/, `拒绝文案没说上限:${e.message}`);
        return true;
      },
    );
    ok('X2 上限调到 10:拒绝导出(业务拒绝),文案含上限 10 与命中数 25');

    const cols = roundsCsvColumns(480);
    const col = (h: string) => { const c = cols.find((x) => x.header === h); assert.ok(c, `导出没有「${h}」列`); return c!; };
    for (const h of ['选项', '赔率', '每线注额×线数', '对局', '启动本局时的IP', '启动本局时的设备']) {
      const empty = all.rounds.filter((r) => { const v = col(h).pick(r); return v === null || v === ''; });
      assert.equal(empty.length, 0, `「${h}」有 ${empty.length} 行是空的 —— 夹具每一局都带着值`);
    }
    ok('X3 带局内明细与启动来源的局:选项 / 赔率 / 每线注额×线数 / 对局 / IP / 设备 六列全部有值');

    // X3′(T08):列表「玩法」一格与抽屉明细也读得出来 —— 与导出同一份存库形状,逐处各断一次。
    const noInfo = all.rounds.filter((r) => !r.betTypeLabel);
    assert.equal(noInfo.length, 0, `列表「玩法」有 ${noInfo.length} 局是空的 —— 读侧没读出存库的明细`);
    const d0 = await getAdminRoundDetail({ tenantFilter: { tenantId }, key: all.rounds[0].key });
    assert.ok(d0?.roundInfo && d0.roundInfo[0].betType === '1X2' && d0.roundInfo[0].selection === 'Germany',
      `抽屉读不出存库的明细(得到 ${JSON.stringify(d0?.roundInfo)})—— 页面会说「供应商未提供本局明细」`);
    ok('X3′ 同一份存库明细:列表「玩法」每局有值 · 抽屉明细读得出玩法与选项');

    const states = new Set<string>();
    for (const r of all.rounds) {
      const v = col('状态').pick(r) ?? '';
      assert.doesNotMatch(v, /ROUND_/, `状态列输出了英文键:${v}`);
      assert.equal(v, ROUND_TAG_TEXT[roundTagKey(r.statusKey, r.pendingOverdue)], '状态列与注单页状态列标签不是同一句话');
      states.add(v);
    }
    assert.ok(states.has(ROUND_TAG_TEXT.ROUND_WIN) && states.has(ROUND_TAG_TEXT.ROUND_LOSE),
      `前置:夹具应同时有赢和输,实际 [${[...states]}]`);
    ok(`X4 状态列是中文、与状态列标签同词([${[...states].join(' / ')}])`);

    const leaked = all.rounds.filter((r) => r.userId === odave.id || r.id === 'X-OTHER');
    assert.equal(leaked.length, 0, '导出里出现了别的租户的局');
    ok('X5 导出只含本租户(另一租户同名玩家的局不在里面)');
  } finally {
    await prisma.providerTransaction.deleteMany({ where: { tenantId: other.id } });
    await prisma.user.deleteMany({ where: { tenantId: other.id } });
    await prisma.tenant.delete({ where: { id: other.id } });
  }
}

// ── ⑧ 已退役供应商:补游戏码 · 悬单表不列 · 作废拒绝且账本一分不动(T04 · 盘点 #33)──────
async function retiredScenarios(tenantId: string, H: number) {
  const erin = await mkUser(tenantId, `${SLUG}-erin`);
  // 作废出口读的是**此刻**(不收 now 参数),所以这一段的时刻相对真时钟;只有「比阈值更久」一个约束,不跨日历。
  const long = new Date(Date.now() - (H + 6) * 3_600_000);
  const later = new Date(long.getTime() + 60_000);
  await seed(tenantId, [
    // 当年结清的一局:下注带游戏码,派彩行游戏码为空、同局号
    { provider: 'pragmatic', userId: erin.id, gameCode: 'pp:vs20', roundRef: 'PP-SETTLED', txRef: `${SLUG}-pp-b1`, type: 'BET', amount: CENTS(10), at: long },
    { provider: 'pragmatic', userId: erin.id, gameCode: null, roundRef: 'PP-SETTLED', txRef: `${SLUG}-pp-w1`, type: 'WIN', amount: CENTS(12), at: later },
    // 已退役供应商一局真的没有下文的
    { provider: 'pragmatic', userId: erin.id, gameCode: 'pp:vs20', roundRef: 'PP-LONE', txRef: `${SLUG}-pp-b2`, type: 'BET', amount: CENTS(5), at: long },
    // 在册供应商的真悬单
    { provider: 'elitehubz', userId: erin.id, gameCode: 'eh:PRGM_vs20', roundRef: 'EH-LONE', txRef: `${SLUG}-eh-b1`, type: 'BET', amount: CENTS(7), at: long },
  ]);
  const rows = await prisma.providerTransaction.findMany({ where: { tenantId, userId: erin.id } });
  const now = new Date();
  const input = { cutoff: pendingOverdueCutoff(now, H), now };

  const folded = foldPendingRounds(rows, input).map((r) => r.roundRef).sort();
  assert.deepEqual(folded, ['EH-LONE', 'PP-LONE'], `补码后的折叠结果是 [${folded}] —— PP-SETTLED 不该是悬单`);
  ok('R1 已退役 PP 的派彩行没写游戏码:补码后与下注折成一局、判已结清,不是悬单');

  const table = pendingTableRounds(rows, input).map((r) => r.roundRef);
  assert.deepEqual(table, ['EH-LONE'], `悬单表列出了 [${table}]`);
  ok('R2 悬单表:已退役供应商的局一条都不列;在册供应商的真悬单照常列出');

  const [journals, txns] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId } }),
    prisma.providerTransaction.count({ where: { tenantId } }),
  ]);
  await assert.rejects(
    voidPendingRound({
      provider: 'pragmatic', tenantId, userId: erin.id, gameCode: 'pp:vs20', roundRef: 'PP-LONE',
      txRef: `${SLUG}-pp-b2`, reason: 'e2e-rounds-fold 退役供应商', operatorLabel: 'e2e-rounds-fold',
    }),
    (e: unknown) => {
      assert.ok(e instanceof PendingVoidError, `拒绝的不是业务拒绝:${String(e)}`);
      assert.match(e.message, /已退役/, `拒绝文案没说是已退役供应商:${e.message}`);
      return true;
    },
  );
  const [journals2, txns2] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId } }),
    prisma.providerTransaction.count({ where: { tenantId } }),
  ]);
  assert.equal(journals2, journals, `作废被拒之后凭证数从 ${journals} 变成 ${journals2}`);
  assert.equal(txns2, txns, `作废被拒之后流水行数从 ${txns} 变成 ${txns2}`);
  ok('R3 作废出口:已退役供应商的局拒绝(PendingVoidError),凭证与流水一行都没多');
}

main().catch((e) => { console.error(e); process.exit(1); });
