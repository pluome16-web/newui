// 下注全链路延迟基线(betting_test 专用)。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/bench-play.ts [次数]
//
// 为什么要有它:营销体系重构(PRD 2026-07-19-promo-engine)阶段 2b 的出口 gate 是
// 「下注 p99 不劣化」——L2 的 dispatch 会挂在下注的 post-commit 链上。项目此前从未
// 测过 p99,没有改造前的基线就无法判定该 gate。**必须在动 L1/L2 之前跑**,改造后
// 用同一脚本对比。结论写入 docs/operations.md。
//
// 测量边界:playGame 事务 + play/route.ts:56-95 的 6 个 post-commit await
// (risk/bigWin/referral/vipLevel/rebate/analytics),即 dispatch 未来要插入的那一段。
// 不含 HTTP/认证/zod/序列化(常量开销,重构不影响)。
//
// 2026-09-17 推广返佣改为按天结算(定时任务 `referral-daily`),下注链路上不再有逐局计佣 ——
// 所以这里去掉了那一步。与此前的基线对比时注意这一差别。
//
// ⚠️ 租户必须配成「营销全开」:VIP/返水两个 hook 都在函数第一行检查开关
// (rebateAccrual.ts:32 `if (!vipEnabled(tenant)) return`),空 config 租户下它们
// 零 DB 往返,测出来的基线会系统性偏低、且恰好漏掉 L2 未来的主要订阅者。

import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playGame } from '../src/games/engine';
import { evaluateBetRisk, evaluateBigWin } from '../src/lib/risk';
import { materializeVipLevel } from '../src/lib/vipXp';
import { accrueRealtimeRebate } from '../src/lib/rebateAccrual';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const GAME = 'dice';
const CUR = 'USD';
const WARMUP = 20; // 丢弃预热轮(JIT + 连接池),否则 max 会污染尾部分位

// 营销全开:VIP(含 XP 阶梯)+ 实时返水(matrix)。返佣按天结算,不在下注链路上。
const MARKETING_CONFIG = {
  vip: {
    enabled: true,
    tiers: [
      { name: 'V0', xpThresholdCents: 0, dailyRebateCapCents: 100000 },
      { name: 'V1', xpThresholdCents: 1000, dailyRebateCapCents: 200000 },
    ],
    xpPerGame: { [GAME]: 100 }, // 让 vipXpDelta > 0,事务内的 XP 累加也跑到
  },
  gamePlane: { default: { rebate: { mode: 'realtime', pricing: 'matrix', matrix: { 0: 50, 1: 80 } } } },
};

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

async function cleanup(tenantId: string, userIds: string[]) {
  // SeedState 无 tenantId 且无关系(playGame 每个用户必建一行)→ 必须在删 user 前按 userId 清
  await prisma.seedState.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.notification.deleteMany({ where: { tenantId } }); // betVelocity 告警会写
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.gameRound.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  const n = Math.max(1, Math.floor(Number(process.argv[2] ?? 1000)) || 1000);

  const slug = `bench-play-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Bench Play', config: MARKETING_CONFIG } });
  const referrer = await prisma.user.create({
    data: { tenantId: tenant.id, username: `bench-ref-${Date.now()}`, passwordHash: 'x'.repeat(60) },
  });
  const user = await prisma.user.create({
    data: {
      tenantId: tenant.id, username: `bench-${Date.now()}`, passwordHash: 'x'.repeat(60),
      referredById: referrer.id, // 让返佣链真正遍历
    },
  });

  try {
    // 本金:BigInt 直算,不让浮点碰金额(CLAUDE.md 红线)
    const seedCents = BigInt(n) * 200n + 10_000n;
    await prisma.$transaction(async (tx) => {
      const u = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: CUR, userId: user.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: CUR });
      await postJournal(tx, {
        repeatable: 'bench-play 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: tenant.id, type: 'DEPOSIT', reference: `bench:${user.id}`,
        postings: [{ account: ext, amount: -seedCents }, { account: u, amount: seedCents }],
      });
    });

    const txOnly: number[] = []; // playGame 事务
    const post: number[] = [];   // post-commit 段(配对差值:同一次迭代 t2-t1)
    const full: number[] = [];   // 全链路

    for (let i = 0; i < n + WARMUP; i++) {
      const bet = 100n; // $1
      const t0 = performance.now();
      const { round, outcome } = await playGame({
        gameCode: GAME, userId: user.id, tenantId: tenant.id, currency: CUR,
        betAmount: bet, params: { target: 50, direction: 'over' },
        tenant,
      });
      const t1 = performance.now();

      // 复现 play/route.ts:56-95 的 6 个 post-commit await(各自吞异常)
      try { await evaluateBetRisk({ tenant, userId: user.id, currency: CUR, betAmount: bet }); } catch { /* ignore */ }
      try { await evaluateBigWin({ tenant, userId: user.id, currency: CUR, payoutAmount: round.payoutAmount, source: GAME }); } catch { /* ignore */ }
      try { await materializeVipLevel(tenant, user.id); } catch { /* ignore */ }
      try { await accrueRealtimeRebate({ tenant, userId: user.id, gameCode: GAME, kind: 'inhouse', betCents: bet, anchor: `round:${round.id}` }); } catch { /* ignore */ }
      // bet.settled 已在 playGame 事务内 emit(#163),post-commit 段不再复现它
      const t2 = performance.now();

      if (i < WARMUP) continue; // 丢弃预热
      txOnly.push(t1 - t0);
      post.push(t2 - t1);
      full.push(t2 - t0);
    }

    // 自证 hook 真的跑到了 DB(否则基线是空转出来的假数字)
    const rebates = await prisma.rebateSettlement.count({ where: { tenantId: tenant.id } });

    const s = (a: number[]) => [...a].sort((x, y) => x - y);
    const ts = s(txOnly), ps = s(post), fs = s(full);
    const fmt = (v: number) => v.toFixed(1).padStart(7);
    const row = (label: string, a: number[]) =>
      `${label} ${fmt(pct(a, 50))} ${fmt(pct(a, 90))} ${fmt(pct(a, 95))} ${fmt(pct(a, 99))} ${fmt(a[a.length - 1])}  (ms)`;

    console.log(`\n下注全链路延迟基线 — n=${n}(丢弃预热 ${WARMUP}),游戏=${GAME},营销全开,库=betting_test`);
    console.log(`hook 落库自证:RebateSettlement=${rebates} 行`);
    console.log('                    p50      p90      p95      p99      max');
    console.log(row('playGame 事务  ', ts));
    console.log(row('post-commit 段 ', ps));
    console.log(row('全链路         ', fs));
    console.log(`\n→ 阶段 2b gate:全链路 p99 增量 ≤ post-commit 段现值(${pct(ps, 99).toFixed(1)}ms)的 2 倍。`);
    console.log('   注:串行单线程,不含并发行锁/advisory 竞争。\n');
  } finally {
    await cleanup(tenant.id, [user.id, referrer.id]);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
