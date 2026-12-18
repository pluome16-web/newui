// 「这一注不算数了」的冲正共用件 E2E —— betting_test 专用(2026-09-04 盘点 #1)。
//
// 单测只能证明**算术**对(纯层 `roundReversalSpec`),证不了这几件事:
//   · 返水真的从 `RebateSettlement` 减掉了、水位真的写回了锚行;
//   · **逐样独立**是真的独立 —— Postgres 里裸 try/catch 是假隔离(一条语句报错就把
//     整个事务判死),这里靠 SAVEPOINT,而「存点到底管不管用」只有真库能答;
//   · 日结把回滚**归到原注那一天**(D-6),而不是归到回滚到达那天。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-round-reversal.ts

import { prisma } from '../src/lib/prisma';
import { accrueRealtimeRebate, settleDailyRebate } from '../src/lib/rebateAccrual';
import { reverseRoundEffects } from '../src/lib/roundReversal';
import { rebateDateKey, rebateDayWindowUtc } from '../src/lib/rebate';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import { seedRebateVenue } from './e2eFixture';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); failed++; process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
const eq = (label: string, got: unknown, want: unknown) =>
  check(label, got === want, `实得 ${String(got)},应为 ${String(want)}`);

// ── 返水改按**场馆**定价(2026-09-07 战役 T04)────────────────────────────────
// 改之前两份 config 配的都是 `gamePlane.default`,而新模型**没有默认行** ——
// 归不到场馆的注不计提,所以 `mkTenant` 现在顺手给每个租户建一行场馆。
//
// ⚠️ 派单里标了「未验证 · 推断」的那条(下面这两份 config 是不是同一个租户、会不会
// 撞场馆表的唯一约束)**实测不成立**:`mkTenant` 每次 `prisma.tenant.create` 一个
// 新租户(slug 带时间戳与随机数),七个用例七个租户。唯一约束是
// `(tenantId, vendorKey, categoryKey)`,**按租户分**,所以「一行实时一行日结」
// 各自建在各自的租户里,一点也不冲突。
//
// 日封顶的**存储**也搬了(PRD D-10):`vip.tiers[].dailyRebateCapCents` → `rebate.dailyCapByLevel`。
// 留在旧位置的话这几个用例等于没有封顶,而 ①② 靠它不被截断才算得出 500 / 200 / 300。
const CG_VENUE = autoVenueKey('cryptogame', 'cryptoindex');
const rebateCfg = (settle: 'realtime' | 'daily') => ({
  mode: 'matrix' as const,
  matrix: { [CG_VENUE]: { '0': 50 } },
  settleMode: { [CG_VENUE]: settle },
  dailyCapByLevel: [10_000_000],
});
const RT_CONFIG = {
  vip: { enabled: true, tiers: [{ name: 'V0', xpThresholdCents: 0 }] },
  rebate: rebateCfg('realtime'),
};
const DAILY_CONFIG = {
  vip: { enabled: true, tiers: [{ name: 'V0', xpThresholdCents: 0 }] },
  rebate: rebateCfg('daily'),
};

const created: string[] = [];
async function mkTenant(tag: string, config: object): Promise<Tenant> {
  const t = await prisma.tenant.create({
    data: { slug: `rev-${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name: `reversal ${tag}`, config },
  });
  created.push(t.id);
  // 每个用例一个新租户,所以每个租户都要有自己那一行场馆(唯一约束按租户分,不会撞)。
  await seedRebateVenue(t.id, { categoryKey: 'cryptoindex', vendorKey: 'cryptogame' });
  return t;
}

/**
 * `cg:x` 的目录行。**必须有**:三方那一路的厂商键取自 `ProviderGame.vendorCode ?? provider`,
 * 目录里没有这一行的话厂商键是 undefined → 厂商规则匹配不上 → 未归属 → 一分不计提,
 * 而配置看起来完全正确(fail-closed 的静默形态)。
 * 目录是**平台级**表(没有 tenantId),所以用固定码 upsert、跑完删掉。
 */
const CG_CODE = 'cg:x';
async function ensureCatalogRow() {
  await prisma.providerGame.upsert({
    where: { code: CG_CODE },
    update: {},
    create: { provider: 'cryptogame', code: CG_CODE, externalCode: 'x', name: 'CG X(E2E)', category: 'cryptoindex' },
  });
}
async function mkUser(tenantId: string, tag: string) {
  return prisma.user.create({
    data: { tenantId, username: `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60) },
  });
}
const settlementOf = (tenantId: string, userId: string) =>
  prisma.rebateSettlement.findFirstOrThrow({ where: { tenantId, userId }, orderBy: { dateKey: 'asc' } });

/** 一个「四样都表态」的最小计划:除返水外三样都是空操作(本脚本验的是返水那一样)。 */
function planFor(tenantId: string, userId: string, rebate: { anchors: string[]; dateKey: string; ratioNum?: bigint; ratioDen?: bigint }) {
  return {
    tenantId, userId, reason: 'e2e_reversal',
    wagering: { skip: '本用例没有活跃奖金,打码流水另有 e2e-refund-wagering 专门验' as string },
    vipXp: { deltaCents: 0n },
    referral: { skip: '本用例不造返佣计提,返佣冲正另有 e2e-promo-siblings 专门验' as string },
    rebate,
  };
}

async function main() {
  await ensureCatalogRow();
  // **前置断言:夹具真的能产出所需的区分度**(纪律「前置断言 = 夹具足够」)。
  // 目录行缺了的话下面每一条返水断言都会红在「实得 0」上,而根因指向别处。
  const probe = await prisma.providerGame.findUnique({ where: { code: CG_CODE }, select: { provider: true, category: true } });
  check('前置:cg:x 在目录里、且归「加密指数」', probe?.provider === 'cryptogame' && probe?.category === 'cryptoindex', JSON.stringify(probe));

  // ── ① 全额回滚:计提多少减多少,有效打码额一起退 ───────────────────────
  {
    const t = await mkTenant('full', RT_CONFIG);
    const u = await mkUser(t.id, 'full');
    const asOf = new Date('2026-06-10T04:00:00Z');
    await accrueRealtimeRebate({ tenant: t, userId: u.id, gameCode: 'cg:x', kind: 'provider', betCents: 100_000n, anchor: 'cg:betA', asOf });
    const before = await settlementOf(t.id, u.id);
    eq('①a 计提落地:返水 500 分($100 × 50bps)', before.rebateCents, 500n);
    eq('①a 计提落地:有效打码额 100000 分', before.turnoverCents, 100_000n);

    const dateKey = rebateDateKey(asOf, tenantTzOffsetMin(t));
    const out = await prisma.$transaction((tx) => reverseRoundEffects(tx, planFor(t.id, u.id, { anchors: ['cg:betA'], dateKey })));
    eq('①b 冲正命中锚行', out.rebate.hit, 1);
    eq('①b 冲正减掉的返水', out.rebate.reversedCents, 500n);
    eq('①b 没有任何一样失败', out.failed.length, 0);
    const after = await settlementOf(t.id, u.id);
    eq('①c 返水已减到 0', after.rebateCents, 0n);
    eq('①c 有效打码额已减到 0(玩家「累计打码」不再算被撤销的注)', after.turnoverCents, 0n);
    eq('①c 不触账本:全程零分录', await prisma.journalEntry.count({ where: { tenantId: t.id } }), 0);

    // 重投同一笔回滚:不许二次减
    await prisma.$transaction((tx) => reverseRoundEffects(tx, planFor(t.id, u.id, { anchors: ['cg:betA'], dateKey })));
    const again = await settlementOf(t.id, u.id);
    eq('①d 同一笔回滚重投不二次减(幂等)', again.rebateCents, 0n);
  }

  // ── ② 部分回滚:按累计比例分两次减,合计恰好等于计提额 ────────────────
  {
    const t = await mkTenant('partial', RT_CONFIG);
    const u = await mkUser(t.id, 'partial');
    const asOf = new Date('2026-06-10T04:00:00Z');
    const dateKey = rebateDateKey(asOf, tenantTzOffsetMin(t));
    await accrueRealtimeRebate({ tenant: t, userId: u.id, gameCode: 'cg:x', kind: 'provider', betCents: 100_000n, anchor: 'cg:betB', asOf });

    const r1 = await prisma.$transaction((tx) => reverseRoundEffects(tx, planFor(t.id, u.id,
      { anchors: ['cg:betB'], dateKey, ratioNum: 40_000n, ratioDen: 100_000n })));
    eq('②a 退 40% → 减 200 分', r1.rebate.reversedCents, 200n);
    const mid = await settlementOf(t.id, u.id);
    eq('②a 剩余返水 300 分', mid.rebateCents, 300n);
    eq('②a 剩余有效打码额 60000 分', mid.turnoverCents, 60_000n);

    // 第二笔:**传累计**(40000 + 60000),不是本次额
    const r2 = await prisma.$transaction((tx) => reverseRoundEffects(tx, planFor(t.id, u.id,
      { anchors: ['cg:betB'], dateKey, ratioNum: 100_000n, ratioDen: 100_000n })));
    eq('②b 再退到全额 → 只减剩下的 300 分', r2.rebate.reversedCents, 300n);
    const end = await settlementOf(t.id, u.id);
    eq('②b 两笔合计恰好等于当初计提额', end.rebateCents, 0n);
    eq('②b 有效打码额也归零', end.turnoverCents, 0n);
  }

  // ── ③ 存量锚行(没有那几列):跳过并计数,**不静默** ─────────────────
  {
    const t = await mkTenant('legacy', RT_CONFIG);
    const u = await mkUser(t.id, 'legacy');
    const dateKey = '2026-06-11';
    await prisma.rebateSettlement.create({
      data: { tenantId: t.id, userId: u.id, dateKey, groupKey: 'rt:default', groupName: '默认', mode: 'realtime', turnoverCents: 100_000n, rebateCents: 500n },
    });
    // 存量形态:改动之前计提出来的锚行,四列全空
    await prisma.rebateAccrualLog.create({ data: { tenantId: t.id, userId: u.id, anchor: 'cg:legacy' } });

    const out = await prisma.$transaction((tx) => reverseRoundEffects(tx, planFor(t.id, u.id, { anchors: ['cg:legacy'], dateKey })));
    eq('③a 存量行被计数(留痕的分子)', out.rebate.legacySkipped, 1);
    eq('③a 一分没减(减多少无从谈起)', out.rebate.reversedCents, 0n);
    const row = await settlementOf(t.id, u.id);
    eq('③b 计提行原样不动', row.rebateCents, 500n);
  }

  // ── ④ 迟到回滚(D-5 接受项):不追,但必须计数 ──────────────────────────
  {
    const t = await mkTenant('late', DAILY_CONFIG);
    const u = await mkUser(t.id, 'late');
    const dateKey = '2026-06-12';
    // 日结已经跑过那一天那一组 → 行建出来就不再重算
    await prisma.rebateSettlement.create({
      data: { tenantId: t.id, userId: u.id, dateKey, groupKey: 'dy:default', groupName: '默认', mode: 'daily', turnoverCents: 100_000n, rebateCents: 500n },
    });
    const late = await prisma.$transaction((tx) => reverseRoundEffects(tx, planFor(t.id, u.id, { anchors: ['cg:late'], dateKey })));
    eq('④a 没有实时计提锚行', late.rebate.noAccrual, 1);
    eq('④a **迟到回滚被计数**(接受「不追」,不接受「看不见」)', late.rebate.lateAfterDailySettle, 1);

    // 反方向:那一天还没日结 → 不许算成缺口(「正常的不许黄」)
    const early = await prisma.$transaction((tx) => reverseRoundEffects(tx, planFor(t.id, u.id, { anchors: ['cg:early'], dateKey: '2026-06-13' })));
    eq('④b 未日结的那天不算迟到(否则这个数永远是噪音)', early.rebate.lateAfterDailySettle, 0);
  }

  // ── ⑤ 逐样独立:一样失败,其余照撤,**事务没被判死** ────────────────────
  //
  // ⚠️ 注入的必须是**真的数据库错误**(这里:重复幂等锚 → 23505 唯一约束冲突)。
  // 第一版注入的是我方 JS 抛的 `throw new Error(...)` —— 那种错**不会**让 Postgres
  // 把事务判死,于是「有没有存点」两种写法结果完全一样,证伪当场没红(纪律 ②⁶:
  // 走到那一行不够,初始状态还要能让走到与不走到显出差异)。
  {
    const t = await mkTenant('isolate', RT_CONFIG);
    const u = await mkUser(t.id, 'isolate');
    const referrer = await mkUser(t.id, 'isolate-ref');
    const asOf = new Date('2026-06-14T04:00:00Z');
    const dateKey = rebateDateKey(asOf, tenantTzOffsetMin(t));
    await accrueRealtimeRebate({ tenant: t, userId: u.id, gameCode: 'cg:x', kind: 'provider', betCents: 100_000n, anchor: 'cg:betC', asOf });
    await prisma.user.update({ where: { id: u.id }, data: { vipXp: 1_000n } });

    // 造一笔返佣计提,再把它的冲正幂等锚**先占掉** —— 返佣那一样冲正时会撞唯一约束。
    const earning = await prisma.referralEarning.create({
      data: { tenantId: t.id, referrerId: referrer.id, refereeId: u.id, roundId: 'cg:roundC', level: 1, currency: 'USD', amount: 100n, basisBps: 500 },
    });
    await prisma.journalEntry.create({
      data: { tenantId: t.id, type: 'ADJUSTMENT', reference: 'e2e-occupy', idempotencyKey: `referral:reverse:${earning.id}` },
    });

    const out = await prisma.$transaction(async (tx) => {
      const r = await reverseRoundEffects(tx, {
        tenantId: t.id, userId: u.id, reason: 'e2e_isolate',
        wagering: { skip: '本用例没有活跃奖金,只验「一样失败不打断其余」' },
        vipXp: { deltaCents: 400n },
        referral: { roundAnchors: ['cg:roundC'], dateKey }, // ← 这一样会撞唯一约束(真·数据库错误)
        rebate: { anchors: ['cg:betC'], dateKey },
      });
      // **这一句才是关键**:没有存点的话,上面那条 23505 已经把整个事务判死,
      // 这里会 25P02(current transaction is aborted)。
      await tx.user.update({ where: { id: u.id }, data: { wageredPoints: 7n } });
      return r;
    });
    eq('⑤a 返佣那一样失败了,且被计数(不静默)', out.failed.length, 1);
    check('⑤a 失败信息认得出是哪一样', out.failed[0]?.effect === 'referral', out.failed[0]?.message ?? '');
    eq('⑤b **后面那一样照样撤了**(返水在返佣之后跑)', out.rebate.reversedCents, 500n);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    eq('⑤b 前面那一样也照样撤了(经验 1000 − 400)', after.vipXp, 600n);
    eq('⑤c **事务没被判死**:失败之后的写入照样落库(SAVEPOINT 真的在起作用)', after.wageredPoints, 7n);
    const st = await settlementOf(t.id, u.id);
    eq('⑤d 返水确实落库了(不是只在返回值里)', st.rebateCents, 0n);
    eq('⑤e 失败那一样一分没冲:计提行还在', await prisma.referralEarning.count({ where: { tenantId: t.id } }), 1);
  }

  // ── ⑥ 日结:回滚归到**原注那一天**,而不是到达那天(D-6)───────────────
  {
    const t = await mkTenant('daily', DAILY_CONFIG);
    const u = await mkUser(t.id, 'daily');
    const clampUser = await mkUser(t.id, 'clamp');
    const tz = tenantTzOffsetMin(t);
    const dayD = '2026-06-16';
    const dayD1 = '2026-06-17';
    const at = (key: string, hours: number) => new Date(rebateDayWindowUtc(key, tz)[0].getTime() + hours * 3_600_000);
    const pt = (userId: string, type: string, txRef: string, amount: bigint, createdAt: Date, referenceTxRef?: string) =>
      prisma.providerTransaction.create({
        data: {
          provider: 'cryptogame', tenantId: t.id, userId, type, gameCode: 'cg:x', roundRef: txRef,
          txRef, amount, currency: 'USD', createdAt, ...(referenceTxRef ? { referenceTxRef } : {}),
        },
      });

    await pt(u.id, 'BET', `${t.slug}-bD`, 100_000n, at(dayD, 4));
    // 回滚**次日**到达 —— 照 REFUND 自己的 createdAt 归日的话,吃掉的是玩家 D+1 的营业额
    await pt(u.id, 'REFUND', `${t.slug}-rD`, 40_000n, at(dayD1, 4), `${t.slug}-bD`);
    await pt(u.id, 'BET', `${t.slug}-bD1`, 50_000n, at(dayD1, 6));
    // 夹到 0:回滚额大于当日下注额(多笔注被撤,极端但不该出现负营业额)
    await pt(clampUser.id, 'BET', `${t.slug}-bC`, 10_000n, at(dayD, 4));
    await pt(clampUser.id, 'REFUND', `${t.slug}-rC`, 30_000n, at(dayD1, 4), `${t.slug}-bC`);

    // now = D+2:BACKFILL_DAYS=3 覆盖 D+1 / D / D−1
    await settleDailyRebate(t.id, at('2026-06-18', 6));
    const rowD = await prisma.rebateSettlement.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, dateKey: dayD } });
    const rowD1 = await prisma.rebateSettlement.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id, dateKey: dayD1 } });
    eq('⑥a D 的营业额 = 下注 − 回滚(回滚归到原注那一天)', rowD.turnoverCents, 60_000n);
    eq('⑥a D 的返水按净额算(60000 × 50bps)', rowD.rebateCents, 300n);
    eq('⑥b **D+1 一分不动**(不许拿次日营业额去抵前一日的回滚)', rowD1.turnoverCents, 50_000n);
    eq('⑥b D+1 的返水照常', rowD1.rebateCents, 250n);
    const rowC = await prisma.rebateSettlement.findFirstOrThrow({ where: { tenantId: t.id, userId: clampUser.id, dateKey: dayD } });
    eq('⑥c 回滚超过当日下注额时夹到 0(负营业额会让费率档与封顶一起算反)', rowC.turnoverCents, 0n);
    eq('⑥c 夹到 0 之后返水也是 0', rowC.rebateCents, 0n);
  }

  // ── ⑦ 「跳过」必须是真的跳过(六合彩不许扣两遍经验的机制面)───────────────
  //
  // 六合彩整期冲正靠的就是这一条:它那条 SQL 已经把 vipXp 与 wageredPoints 一起退了,
  // 所以计划里写 `vipXp: { skip: '...' }`。**如果「跳过」其实还是撤了,就是同一期扣两遍。**
  // ⚠️ 初始经验必须**非 0**:从 0 起步的话,撤与不撤都是 0(GREATEST 夹底),
  // 两条路径同值 = 这条用例什么也证明不了(纪律 ②⁶)。
  {
    const t = await mkTenant('skip', RT_CONFIG);
    const u = await mkUser(t.id, 'skip');
    await prisma.user.update({ where: { id: u.id }, data: { vipXp: 5_000n } });
    await prisma.$transaction((tx) => reverseRoundEffects(tx, {
      tenantId: t.id, userId: u.id, reason: 'e2e_skip',
      wagering: { skip: '本用例只验「跳过」是不是真的跳过,不造打码流水' },
      vipXp: { skip: '整期冲正的那条 SQL 已把经验一起退了,再撤一次就是同一期扣两遍' },
      referral: { skip: '本用例只验「跳过」是不是真的跳过,不造返佣计提' },
      rebate: { skip: '本用例只验「跳过」是不是真的跳过,不造返水计提' },
    }));
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    eq('⑦ 声明了跳过就一分不动(六合彩不扣两遍经验的机制面)', after.vipXp, 5_000n);
  }

  // ── ⑧ 返佣按天结算之后才到的回滚:不追回,但要计数(PRD 2026-09-17 §3.3 · PO 5A)────
  //
  // 新规则下佣金按「下线当天有效投注」次日结算。原注那一天已经给推广人结出过钱的话,
  // 这笔回滚迟到了 —— 不追回(接受项),但**必须变成一个数**,否则就是「看不见」。
  // 三个方向各钉一条:结过且有钱 → 1 · 结过但那天 0 元(没钱可追)→ 0 · 那天没结过 → 0。
  // ⚠️ 0 元行必须造出来:只造「有钱」与「没行」两种的话,把 `amountCents > 0` 这个条件删掉照样绿(纪律 ②⁶)。
  {
    const t = await mkTenant('reflate', RT_CONFIG);
    const u = await mkUser(t.id, 'reflate');
    const referrer = await mkUser(t.id, 'reflate-ref');
    const row = (dateKey: string, amountCents: bigint) => prisma.referralDailyEarning.create({
      data: {
        tenantId: t.id, referrerId: referrer.id, refereeId: u.id, dateKey, level: 1, currency: 'USD',
        venueKey: CG_VENUE, venueName: 'E2E 场馆', categoryKey: 'cryptoindex',
        turnoverCents: 100_000n, ratePerWanCents: amountCents > 0n ? 10_000 : 0,
        baseCents: amountCents, amountCents, zeroReason: amountCents > 0n ? null : 'not_effective',
      },
    });
    await row('2026-06-20', 100n);
    await row('2026-06-21', 0n);
    const late = (dateKey: string) => prisma.$transaction((tx) => reverseRoundEffects(tx, {
      tenantId: t.id, userId: u.id, reason: 'e2e_referral_late',
      wagering: { skip: '本用例只验返佣迟到计数,不造打码流水' },
      vipXp: { skip: '本用例只验返佣迟到计数,不动经验' },
      referral: { roundAnchors: [], dateKey },
      rebate: { skip: '本用例只验返佣迟到计数,不造返水计提' },
    }));
    const settled = await late('2026-06-20');
    eq('⑧a 原注那天已结出佣金 → 迟到计数 1', settled.referralLateAfterDailySettle, 1);
    eq('⑧a 不追回:冲正金额 0', settled.referralReversedCents, 0n);
    eq('⑧a 没有任何一样失败', settled.failed.length, 0);
    const kept = await prisma.referralDailyEarning.findFirstOrThrow({ where: { tenantId: t.id, refereeId: u.id, dateKey: '2026-06-20' } });
    eq('⑧a 不追回:按天佣金行原样保留', kept.amountCents, 100n);
    eq('⑧a 不追回:零分录', await prisma.journalEntry.count({ where: { tenantId: t.id } }), 0);
    eq('⑧b 那天结过但佣金为 0 → 不计迟到(没有钱被多发)', (await late('2026-06-21')).referralLateAfterDailySettle, 0);
    eq('⑧c 那天还没结 → 不计迟到', (await late('2026-06-22')).referralLateAfterDailySettle, 0);
  }

  console.log(failed === 0 ? '\n全部通过' : `\n${failed} 条未通过`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => {
    // **收尾挂在「跑完」上,不是「跑绿」上** —— 挂在绿上的话,一次失败就把整批夹具
    // 永久留在共享库里,而下一轮的红出现在别人身上(纪律:共享夹具那一条)。
    for (const id of created) {
      // **投递行要先于事件行删** —— 只删 AnalyticsEvent 会给投递队列留下孤儿,
      // 每跑一轮攒一批(`test/schedulerSplit.test.ts` 钉住这条,写这个脚本时当场被它抓到)。
      await prisma.eventDispatch.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.referralEarning.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: id } } }).catch(() => {});
      await prisma.journalEntry.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.rebateAccrualLog.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.rebateSettlement.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.providerTransaction.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.user.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.rebateVenue.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.tenant.delete({ where: { id } }).catch(() => {});
    }
    // 目录行是平台级的,不挂在任何租户上 —— 单独删,否则每跑一轮都留一条。
    await prisma.providerGame.deleteMany({ where: { code: CG_CODE } }).catch(() => {});
    await prisma.$disconnect();
  });
