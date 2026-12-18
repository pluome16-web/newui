// E2E · 退款/冲正反转打码(BON-M1 批 1)。**只在 betting_test 跑**(下方断言)。
//
// 直接调服务层(不走 HTTP):被验的是资金行为本身 —— 退款之后打码进度、经验、流水
// 三者是否精确回到下注前。HTTP 层的钱包契约由 e2e-cryptogame.ts 覆盖,不重复。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-refund-wagering.ts
import { PrismaClient } from '@prisma/client';
import { recordWagering, reverseWagering } from '../src/lib/bonus';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { reverseDeposit } from '../src/lib/deposits';
import { runExecutorForEvent, emptyExecSummary } from '../src/lib/promoExecutor';
import { _clearPromoRuleCacheForTest } from '../src/lib/promoRuleCache';
import { contentHashOf } from '../src/lib/promoRules';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const prisma = new PrismaClient();
const CENTS100 = 10_000n; // $100
const created: string[] = [];
let failed = 0;

function ok(cond: boolean, label: string, detail?: string) {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failed++; console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`);
}
const eq = (a: bigint, b: bigint, label: string) => ok(a === b, label, `期望 ${b},实际 ${a}`);

async function mkTenant(slug: string) {
  const t = await prisma.tenant.create({ data: { slug, name: slug } });
  created.push(t.id);
  return t;
}
async function mkUser(tenantId: string, username: string) {
  return prisma.user.create({ data: { tenantId, username, passwordHash: 'x'.repeat(60) } });
}
/** 建一笔锁定奖金(直接落库,不经活动引擎 —— 本脚本验的是打码反转,不是发放)。 */
async function mkGrant(tenantId: string, userId: string, amount: bigint, required: bigint, scope?: unknown) {
  return prisma.bonusGrant.create({
    data: {
      tenantId, userId, currency: 'USD', amountCents: amount,
      wageringRequiredCents: required, expiresAt: new Date(Date.now() + 30 * 86_400_000),
      sourceType: 'manual', ...(scope ? { wageringGameScope: scope as object } : {}),
    },
  });
}
const progressOf = async (id: string) =>
  (await prisma.bonusGrant.findUniqueOrThrow({ where: { id }, select: { wageringProgressCents: true } })).wageringProgressCents;

async function main() {

  // ── ① 全额退款:进度精确回到下注前 ──────────────────────────────────────
  console.log('\n① 全额退款 → 进度精确回退');
  {
    const t = await mkTenant(`rw-a-${Date.now()}`);
    const u = await mkUser(t.id, 'a1');
    const g = await mkGrant(t.id, u.id, 1000n, 10000n);
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 500n, refKey: 'pp:BET-1', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    eq(await progressOf(g.id), 500n, '下注后进度 = 注额');
    await prisma.$transaction(async (tx) => {
      await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-1', reason: 'test' });
    });
    eq(await progressOf(g.id), 0n, '退款后进度回到 0');
    const e = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'pp:BET-1' } });
    ok(e.outcome === 'REVERSED', '流水标记 REVERSED');
    eq(e.reversedCents, 500n, '流水冲正额 = 推进额');
  }

  // ── ② 跨多笔奖金级联:各退各的 ─────────────────────────────────────────
  console.log('\n② 一注跨两笔奖金 → 每笔各退各的');
  {
    const t = await mkTenant(`rw-b-${Date.now()}`);
    const u = await mkUser(t.id, 'b1');
    const g1 = await mkGrant(t.id, u.id, 100n, 300n);           // 先建 = FIFO 先吃
    await new Promise((r) => setTimeout(r, 10));
    const g2 = await mkGrant(t.id, u.id, 100n, 1000n);
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 500n, refKey: 'pp:BET-2', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    eq(await progressOf(g1.id), 300n, '第一笔吃满 300');
    eq(await progressOf(g2.id), 200n, '溢出的 200 级联到第二笔');
    ok((await prisma.wagerEntry.count({ where: { tenantId: t.id, refKey: 'pp:BET-2' } })) === 2, '写了两行流水');
    // **级联的语义**:第一笔被这一注「刚好打满」→ 当场达标转真金(COMPLETED)。
    // 于是退款时它走「不追讨」分支:进度保持不动、计入泄漏额并告警;只有仍在打码中的
    // 第二笔真正退回。这正是 bonus_leak 告警存在的理由 —— 不是缺陷,是产品拍板的口径。
    let leaked = 0n;
    await prisma.$transaction(async (tx) => {
      const r = await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-2', reason: 'test' });
      leaked = r.unrecoverableCents;
    });
    ok((await prisma.bonusGrant.findUniqueOrThrow({ where: { id: g1.id } })).status === 'COMPLETED', '第一笔已转真金');
    eq(await progressOf(g1.id), 300n, '已转真金的那笔进度不动(不追讨)');
    eq(leaked, 300n, '它的 300 计入泄漏额 → 触发告警');
    eq(await progressOf(g2.id), 0n, '仍在打码中的第二笔退回 0');
  }

  // ── ③ 按游戏贡献比例折算过的:退折算后的值,不是原注额 ──────────────────
  console.log('\n③ 贡献比例 50% → 退的是折算后的值');
  {
    const t = await mkTenant(`rw-c-${Date.now()}`);
    const u = await mkUser(t.id, 'c1');
    // ⚠️ **2026-09-09(战役「打码实时读配置」T01)改**:贡献比例不再来自奖金上那份冻结
    // 快照,而是来自调用方传进来的**当前配置**(PRD §3.1)。快照只剩「是不是 `null`」这
    // 一个用途 —— 所以这里仍然要给一份**非 null** 的快照(`null` = 活动选了「全部游戏」,
    // 恒 100%,那样这一条就退化成 ① 了),50% 则由 `wagerConfig` 给。
    const g = await mkGrant(t.id, u.id, 1000n, 10000n, { v: 2 });
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, {
        tenantId: t.id, userId: u.id, amountCents: 400n, refKey: 'pp:BET-3', gameCode: 'slow',
        venueKey: undefined, wagerConfig: { v: 2, coef: { byVenue: {}, byGame: { slow: 5000 } } },
      });
    });
    const advanced = await progressOf(g.id);
    eq(advanced, 200n, '400 注额 × 50% = 200 进度');
    await prisma.$transaction(async (tx) => {
      await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-3', reason: 'test' });
    });
    eq(await progressOf(g.id), 0n, '退的是折算后的 200(不是 400,否则会退成负数被夹到 0 而掩盖错误)');
    const e = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'pp:BET-3' } });
    eq(e.progressCents, 200n, '流水记的是折算后的推进额');
    ok(e.contribBps === 5000, '流水留了当时的贡献比例');
  }

  // ── ④ 部分退款两次:累计恰好等于原推进额,不超退 ────────────────────────
  console.log('\n④ 部分退款 40% + 60% → 累计不超退');
  {
    const t = await mkTenant(`rw-d-${Date.now()}`);
    const u = await mkUser(t.id, 'd1');
    const g = await mkGrant(t.id, u.id, 1000n, 10000n);
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 1000n, refKey: 'cg:BET-4', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    // **按调用方的真实传参方式写**(cgRollback 传「累计已回滚额」):
    // 初版这里传的是本次额(400 然后 1000),那只验证了反转函数自己的语义,没验调用方 ——
    // 而真实调用方当时传的是本次额,两笔 400+600 退完打码残留 40%(2026-07-29 自审实测复现)。
    let already = 0n;
    for (const [amt, expect, label] of [[400n, 600n, '退 40% 后剩 600'], [600n, 0n, '再退 60%(合计全额)→ 恰好归零']] as const) {
      await prisma.$transaction(async (tx) => {
        await reverseWagering(tx, {
          tenantId: t.id, userId: u.id, refKey: 'cg:BET-4',
          ratioNum: already + amt, ratioDen: 1000n, reason: 'partial',
        });
      });
      already += amt;
      eq(await progressOf(g.id), expect, label);
    }
    const e = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'cg:BET-4' } });
    eq(e.reversedCents, 1000n, '累计冲正 = 原推进额(不超退)');
  }

  // ── ⑤ 重复退款三次:只回退一次(幂等)────────────────────────────────
  console.log('\n⑤ 同一笔退款到达三次 → 只回退一次');
  {
    const t = await mkTenant(`rw-e-${Date.now()}`);
    const u = await mkUser(t.id, 'e1');
    const g = await mkGrant(t.id, u.id, 1000n, 10000n);
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 300n, refKey: 'pp:BET-5', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    // 先垫高进度,证明重复退款没有继续往下扣(否则归零后看不出区别)
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 700n, refKey: 'pp:BET-5b', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    eq(await progressOf(g.id), 1000n, '两注共 1000');
    for (let i = 0; i < 3; i++) {
      await prisma.$transaction(async (tx) => {
        await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-5', reason: 'dup' });
      });
    }
    eq(await progressOf(g.id), 700n, '只退了第一注的 300,重复两次零影响');
  }

  // ── ⑥ 奖金已转真金:钱不动 + 标 UNRECOVERABLE(告警由调用方发)──────────
  console.log('\n⑥ 奖金已转真金 → 一分不动 + 留证');
  {
    const t = await mkTenant(`rw-f-${Date.now()}`);
    const u = await mkUser(t.id, 'f1');
    const g = await mkGrant(t.id, u.id, 1000n, 500n); // 要求低,一注即达标转真金
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 500n, refKey: 'pp:BET-6', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    const after = await prisma.bonusGrant.findUniqueOrThrow({ where: { id: g.id } });
    ok(after.status === 'COMPLETED', '达标后奖金转真金');
    const progressBefore = after.wageringProgressCents;
    let leaked = 0n;
    await prisma.$transaction(async (tx) => {
      const r = await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-6', reason: 'test' });
      leaked = r.unrecoverableCents;
    });
    eq(await progressOf(g.id), progressBefore, '进度一分不动(不追讨)');
    eq(leaked, 500n, '返回泄漏额,调用方据此告警');
    const e = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'pp:BET-6' } });
    ok(e.outcome === 'UNRECOVERABLE', '流水标 UNRECOVERABLE');
  }

  // ── ⑦ 奖金已过期/取消:非泄漏,不告警 ─────────────────────────────────
  console.log('\n⑦ 奖金已过期 → 标 MOOT 且不算泄漏(不误报)');
  {
    const t = await mkTenant(`rw-g-${Date.now()}`);
    const u = await mkUser(t.id, 'g1');
    const g = await mkGrant(t.id, u.id, 1000n, 10000n);
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 500n, refKey: 'pp:BET-7', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    await prisma.bonusGrant.update({ where: { id: g.id }, data: { status: 'EXPIRED' } });
    let leaked = 0n;
    await prisma.$transaction(async (tx) => {
      const r = await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-7', reason: 'test' });
      leaked = r.unrecoverableCents;
    });
    eq(leaked, 0n, '过期奖金不算泄漏(报了就是误报,会稀释真告警)');
    const e = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'pp:BET-7' } });
    ok(e.outcome === 'MOOT', '流水标 MOOT');
  }

  // ── ⑧ 下注时没有活跃奖金:退款静默通过,不报错 ─────────────────────────
  console.log('\n⑧ 无奖金时退款 → 静默通过');
  {
    const t = await mkTenant(`rw-h-${Date.now()}`);
    const u = await mkUser(t.id, 'h1');
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 500n, refKey: 'pp:BET-8', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    const r = await prisma.$transaction(async (tx) =>
      reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-8', reason: 'test' }));
    ok(r.entries === 0 && r.reversedCents === 0n, '零流水零反转,不是错误');
  }

  // ── ⑨ 跨批聚合锚(U1 的核心):同锚多次推进 → 流水累加,一次退干净 ────────
  console.log('\n⑨ 六合彩式聚合锚跨批推进 → 流水累加、冲正退干净');
  {
    const t = await mkTenant(`rw-i-${Date.now()}`);
    const u = await mkUser(t.id, 'i1');
    const g = await mkGrant(t.id, u.id, 2000n, 20000n);
    const anchor = 'lottery:D1:U1:special';
    // 模拟结算分两批,同一 用户×玩法 各推进一次(真实场景:该组合注单数 > 批容量)
    for (const cents of [300n, 700n]) {
      await prisma.$transaction(async (tx) => {
        await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: cents, refKey: anchor, gameCode: 'lot', venueKey: undefined, wagerConfig: undefined });
      });
    }
    eq(await progressOf(g.id), 1000n, '两批共推进 1000');
    const rows = await prisma.wagerEntry.findMany({ where: { tenantId: t.id, refKey: anchor } });
    ok(rows.length === 1, '同锚只有一行(唯一约束)');
    eq(rows[0].progressCents, 1000n, '**流水累加了两批**(用 skipDuplicates 的话这里会是 300 → 冲正少退 700)');
    await prisma.$transaction(async (tx) => {
      await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: anchor, reason: 'lottery_reverse' });
    });
    eq(await progressOf(g.id), 0n, '一次冲正退干净');
  }

  // ── ⑩ 租户隔离:反转只动本租户 ────────────────────────────────────────
  console.log('\n⑩ 租户隔离');
  {
    const t1 = await mkTenant(`rw-j1-${Date.now()}`);
    const t2 = await mkTenant(`rw-j2-${Date.now()}`);
    const u1 = await mkUser(t1.id, 'j1');
    const u2 = await mkUser(t2.id, 'j2');
    const g1 = await mkGrant(t1.id, u1.id, 1000n, 10000n);
    const g2 = await mkGrant(t2.id, u2.id, 1000n, 10000n);
    const sameRef = 'pp:SAME-REF'; // 两个租户用同一个注单号(不同 provider 实例可能撞号)
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t1.id, userId: u1.id, amountCents: 400n, refKey: sameRef, gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
      await recordWagering(tx, { tenantId: t2.id, userId: u2.id, amountCents: 400n, refKey: sameRef, gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    await prisma.$transaction(async (tx) => {
      await reverseWagering(tx, { tenantId: t1.id, userId: u1.id, refKey: sameRef, reason: 'test' });
    });
    eq(await progressOf(g1.id), 0n, '本租户退回');
    eq(await progressOf(g2.id), 400n, '**他租户纹丝不动**');
  }

  // ── ⑪ 账本零影响:反转不产生任何分录 ──────────────────────────────────
  console.log('\n⑪ 反转不碰账本');
  {
    const t = await mkTenant(`rw-k-${Date.now()}`);
    const u = await mkUser(t.id, 'k1');
    await mkGrant(t.id, u.id, 1000n, 10000n);
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 500n, refKey: 'pp:BET-11', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
      // 造一条无关分录,证明计数口径本身有效
      const acc = await getOrCreateAccount(tx, { tenantId: t.id, type: 'HOUSE', currency: 'USD' });
      const ext = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, { repeatable: 'e2e-refund-wagering 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉', tenantId: t.id, type: 'ADJUSTMENT', postings: [{ account: ext, amount: -1n }, { account: acc, amount: 1n }] });
    });
    const before = await prisma.journalEntry.count({ where: { tenantId: t.id } });
    await prisma.$transaction(async (tx) => {
      await reverseWagering(tx, { tenantId: t.id, userId: u.id, refKey: 'pp:BET-11', reason: 'test' });
    });
    const after = await prisma.journalEntry.count({ where: { tenantId: t.id } });
    ok(before > 0 && before === after, '反转零分录(它只改进度与流水,不动钱)');
  }

  // ── ⑫ 充值退单:该笔充值发出的奖金一并作废(批 3)────────────────────────
  console.log('\n⑫ 充值冲正 → 该笔充值发的奖金作废(旧 Campaign 直发的存量行 sourceType=deposit)');
  {
    const t = await mkTenant(`rw-l-${Date.now()}`);
    const u = await mkUser(t.id, 'l1');
    // 一笔已加值的充值单 + 它发出的锁定奖金。⚠️ `sourceType: 'deposit'` 是**旧 Campaign 直发(07-28 已删)
    // 留下的存量形状**,今天没有生产代码这么写 —— 生产写法的那一组在 ⑭(走真实执行器发放)。
    const order = await prisma.depositOrder.create({
      data: {
        tenantId: t.id, userId: u.id, method: 'CRYPTO', requestedCurrency: 'USDT',
        requestedAmount: '100', creditedUsdCents: CENTS100, status: 'CREDITED', fxRate: 1,
        channel: 'onchain',
      },
    });
    const g = await prisma.bonusGrant.create({
      data: {
        tenantId: t.id, userId: u.id, currency: 'USD', amountCents: 500n,
        wageringRequiredCents: 5000n, expiresAt: new Date(Date.now() + 30 * 86_400_000),
        sourceType: 'deposit', sourceRef: order.id,
      },
    });
    // 先给账户加值,冲正要扣回去(否则防穿透会拦)
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: 'USD', userId: u.id });
      const ea = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, { repeatable: 'e2e-refund-wagering 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉', tenantId: t.id, type: 'DEPOSIT', postings: [{ account: ea, amount: -CENTS100 }, { account: ua, amount: CENTS100 }] });
      // 顺带推进一点打码,验证流水随奖金作废置 MOOT
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 300n, refKey: 'pp:BET-12', gameCode: 'x', venueKey: undefined, wagerConfig: undefined });
    });
    await reverseDeposit({ orderId: order.id, tenantId: t.id, reason: 'chargeback' });
    const after = await prisma.bonusGrant.findUniqueOrThrow({ where: { id: g.id } });
    ok(after.status === 'CANCELLED', `该充值发出的奖金应作废,实 ${after.status}`);
    const e = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'pp:BET-12' } });
    ok(e.outcome === 'MOOT', '奖金没了 → 它的打码流水置 MOOT(不是泄漏,不告警)');
    ok(
      (await prisma.depositOrder.findUniqueOrThrow({ where: { id: order.id } })).status === 'REVERSED',
      '充值单置 REVERSED',
    );
  }

  // ── ⑬ 充值退单但奖金已转真金:不追讨 + 出告警 ──────────────────────────
  console.log('\n⑬ 充值冲正 + 奖金已转真金 → 不追讨,出风控告警');
  {
    const t = await mkTenant(`rw-m-${Date.now()}`);
    const u = await mkUser(t.id, 'm1');
    const order = await prisma.depositOrder.create({
      data: {
        tenantId: t.id, userId: u.id, method: 'CRYPTO', requestedCurrency: 'USDT',
        requestedAmount: '100', creditedUsdCents: CENTS100, status: 'CREDITED', fxRate: 1,
        channel: 'onchain',
      },
    });
    const g = await prisma.bonusGrant.create({
      data: {
        tenantId: t.id, userId: u.id, currency: 'USD', amountCents: 500n,
        wageringRequiredCents: 300n, expiresAt: new Date(Date.now() + 30 * 86_400_000),
        sourceType: 'deposit', sourceRef: order.id,
      },
    });
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: 'USD', userId: u.id });
      const ea = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: 'USD' });
      const ba = await getOrCreateAccount(tx, { tenantId: t.id, type: 'BONUS', currency: 'USD', userId: u.id });
      await postJournal(tx, { repeatable: 'e2e-refund-wagering 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉', tenantId: t.id, type: 'DEPOSIT', postings: [{ account: ea, amount: -CENTS100 }, { account: ua, amount: CENTS100 }] });
      await postJournal(tx, { repeatable: 'e2e-refund-wagering 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉', tenantId: t.id, type: 'ADJUSTMENT', postings: [{ account: ea, amount: -500n }, { account: ba, amount: 500n }] });
      await recordWagering(tx, { tenantId: t.id, userId: u.id, amountCents: 300n, refKey: 'pp:BET-13', gameCode: 'x', venueKey: undefined, wagerConfig: undefined }); // 达标转真金
    });
    ok((await prisma.bonusGrant.findUniqueOrThrow({ where: { id: g.id } })).status === 'COMPLETED', '奖金已转真金');
    const balBefore = (await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, type: 'USER', userId: u.id } })).balance;
    await reverseDeposit({ orderId: order.id, tenantId: t.id, reason: 'chargeback' });
    const balAfter = (await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, type: 'USER', userId: u.id } })).balance;
    eq(balBefore - balAfter, CENTS100, '只扣回充值本金,**不追讨已转真金的奖金**');
    const flag = await prisma.riskFlag.findFirst({ where: { tenantId: t.id, userId: u.id, type: 'bonus_leak' } });
    ok(!!flag, '产生「退款后奖金已兑付」风控告警(运营看得见)');
  }

  // ── ⑭ 充值冲正 → **营销执行器**发的充值奖金作废(生产写法,2026-09-30)────────
  // ⑫ 造的是 `sourceType: 'deposit'`,而今天唯一的生产写入方(营销执行器)写的是 `promo`。
  // 作废函数原来只认 `deposit` —— ⑫ 一直绿,生产上一笔都没作废过。所以这一组**不手造奖金行**,
  // 走真实发放路径(`runExecutorForEvent`),奖金行长什么样由执行器说了算。
  console.log('\n⑭ 充值冲正 → 营销执行器发的充值奖金作废,别的充值的奖金不动');
  {
    const t = await mkTenant(`rw-n-${Date.now()}`);
    const u = await mkUser(t.id, 'n1');
    const spec = {
      trigger: { kind: 'event', event: 'deposit.credited' },
      window: { startsAt: null, endsAt: null },
      conditions: [],
      actions: [{
        type: 'grantLockedBonus',
        amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
      }],
      limits: {},
      budgetRef: { kind: 'rule', mode: 'strict' },
    };
    // 原生规则(sourceCampaignId=null):今天运营在后台建出来的就是这一种
    const rule = await prisma.promoRule.create({
      data: {
        tenantId: t.id, spec, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec),
        source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 2,
        sourceCampaignId: null, displayName: '充值送 50%', visible: false,
      },
    });
    await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
    _clearPromoRuleCacheForTest();

    /** 一笔已加值的充值 + 执行器按它发奖金(与生产同一个入口:deposit.credited 事件 → 执行器)。 */
    const depositAndGrant = async (tag: string) => {
      const order = await prisma.depositOrder.create({
        data: {
          tenantId: t.id, userId: u.id, method: 'CRYPTO', requestedCurrency: 'USDT',
          requestedAmount: '100', creditedUsdCents: CENTS100, status: 'CREDITED', fxRate: 1,
          channel: 'onchain',
        },
      });
      await prisma.$transaction(async (tx) => {
        const ua = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: 'USD', userId: u.id });
        const ea = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: 'USD' });
        await postJournal(tx, { repeatable: 'e2e-refund-wagering 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉', tenantId: t.id, type: 'DEPOSIT', postings: [{ account: ea, amount: -CENTS100 }, { account: ua, amount: CENTS100 }] });
      });
      const s = emptyExecSummary();
      await runExecutorForEvent({
        id: `ev-${tag}-${order.id}`, tenantId: t.id, userId: u.id, type: 'deposit.credited', version: 2,
        payload: { orderId: order.id, usdCents: String(CENTS100), depositIndex: 1, method: 'crypto' },
        occurredAt: new Date(),
      }, s);
      ok(s.granted === 1, `充值 ${tag}:执行器发出 1 笔奖金,实 ${s.granted}`);
      const g = await prisma.bonusGrant.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, sourceRef: order.id } });
      return { order, g };
    };
    const a = await depositAndGrant('A');
    const b = await depositAndGrant('B');
    // 先钉住生产写法 —— 执行器哪天改了写法,这里先红,而不是 ⑭ 静默变成测另一件事
    ok(a.g.sourceType === 'promo', `执行器写的 sourceType 应为 promo,实 ${a.g.sourceType}`);
    ok(a.g.status === 'ACTIVE' && a.g.amountCents === 5_000n, '奖金 A:锁定中,$100 × 50% = $50');
    const bonusBal = async () =>
      (await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, type: 'BONUS', userId: u.id } })).balance;
    eq(await bonusBal(), 10_000n, '冲正前奖金账户 = 两笔奖金');

    await reverseDeposit({ orderId: a.order.id, tenantId: t.id, reason: 'chargeback' });

    const ga = await prisma.bonusGrant.findUniqueOrThrow({ where: { id: a.g.id } });
    ok(ga.status === 'CANCELLED', `充值 A 被冲正 → 它发的奖金作废,实 ${ga.status}`);
    const gb = await prisma.bonusGrant.findUniqueOrThrow({ where: { id: b.g.id } });
    ok(gb.status === 'ACTIVE', `充值 B 没被冲正 → 它的奖金不动,实 ${gb.status}`);
    eq(await bonusBal(), 5_000n, '奖金账户只收回 A 那一笔');
    // 账本:没收分录 BONUS −A / EXTERNAL +A,借贷相抵
    const fj = await prisma.journalEntry.findFirstOrThrow({
      where: { tenantId: t.id, idempotencyKey: `bonus:forfeit:${a.g.id}` },
      include: { postings: { include: { account: { select: { type: true } } } } },
    });
    eq(fj.postings.reduce((s, p) => s + p.amount, 0n), 0n, '没收分录借贷相抵(sum = 0)');
    eq(fj.postings.find((p) => p.account.type === 'BONUS')?.amount ?? 0n, -5_000n, '奖金账户 −$50');
    eq(fj.postings.find((p) => p.account.type === 'EXTERNAL')?.amount ?? 0n, 5_000n, '外部账户 +$50(回到平台)');
    ok(!(await prisma.riskFlag.findFirst({ where: { tenantId: t.id, userId: u.id, type: 'bonus_leak' } })),
      '奖金还锁着 → 作废即可,不是泄漏,不告警');
  }

  console.log(failed === 0 ? '\n✅ 退款反转打码 E2E 通过(14 组)' : `\n❌ ${failed} 条断言失败`);
}

main()
  .catch((e) => { console.error('❌ E2E 失败:', e); failed++; })
  .finally(async () => {
    for (const id of created) {
      await prisma.rewardGrant.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.rewardBudget.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.riskFlag.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.depositOrder.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.wagerEntry.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.bonusGrant.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: id } } }).catch(() => {});
      await prisma.journalEntry.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.account.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.eventDispatch.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.promoRule.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.user.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.tenant.delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
    process.exit(failed === 0 ? 0 : 1);
  });
