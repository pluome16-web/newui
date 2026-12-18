// L1 并发正确性 E2E(#154)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-rewards-concurrency.ts
//
// ⚠️ **本机走聚合器时要显式喂库址**(2026-09-18 实撞):`npm run test:rewards` 的推导是把
// `.env` 里的 `/betting?` 换成 `/betting_test?`,而这套部署的库名是 Neon 默认的 `neondb` ——
// 推导不生效,它会拒绝启动(`test-rewards.mjs` 的错误提示里写了这条)。那时用:
//   E2E_DATABASE_URL='postgresql://…/betting_test?…' npm run test:rewards
//
// ⚠️ **别想着「到生产机器上跑它」**(同日实测):生产镜像是 `.next/standalone` 裁过的,
// `/app/src` 不存在、`node_modules/.bin` 也不在(没有 `tsx`),而本文件全部从
// `../src/lib/` 下 import —— 在那台机器上不是"没跑",是**跑不起来**。
//
// ⚠️ 上面那句话原来写的是 `import '../src/lib/` 加一个星号,而 `/` 紧跟 `*` 就是
// **块注释的开头** —— `test/dbScriptScan.ts` 的 `stripNonCode` 于是从那里一路吃到
// 文件里下一个 `*/`,把真代码(`assertTestDb();` 与 prisma 的 import)一起吃掉,
// 结果两条守卫报「这个脚本不连库了 / 没装闸」。**一句注释里的两个字符,让全仓扫描器
// 对这个文件瞎了**。教训:往源码注释里写通配路径时,别让 `/` 和 `*` 挨在一起。
//
// 为什么单独一个脚本:e2e-rewards / e2e-rewards-dualtrack 全程 **并发=1**。
// 于是 T4 铺开的这几条正确性论断此前**只有推理没有测量**:
//   · probe→claim 两步幂等闸在并发首发下只放行一个(只读探针不加锁,靠 skipDuplicates 决胜)
//   · strict 预算零超发(FOR UPDATE 与 commit 累加原子)
//   · soft 预算的超发上界 =(并发数−1)×单笔  ← 文档里写死的数,从没量过
//   · 领取类的 lock 幂等(FOR UPDATE + 输家读到 0)
//   · 返佣按天结算:同一推广人同一结算日的 advisory lock + 锁内「该日已有行」判据
//   · VipReward / CheckinClaim 的 skipDuplicates 幂等闸
//
// 手法:Promise.all 同时开 N 个真事务(真的 DB 级并发,不是模拟)。竞态不保证每次都
// 撞上,故对最关键的一条重复多轮。**断言写成不变量**(恰好一笔 / 不超上界),
// 而不是写成对某次调度的期望。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getUserBalance } from '../src/lib/ledger';
import { creditCash, keys, RewardBudgetError } from '../src/lib/rewards';
import { claimCheckin } from '../src/lib/checkin';
import { claimReferral } from '../src/lib/referrals';
import { settleReferralDay } from '../src/lib/referralDaily';
import { rebateDateKey } from '../src/lib/rebate';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import { grantVipReward } from '../src/lib/vipRewards';
import { accrueRealtimeRebate } from '../src/lib/rebateAccrual';
import { claimRebate } from '../src/lib/rebateClaim';
import { readFile } from 'node:fs/promises';
import { creditFiatDeposit } from '../src/lib/deposits';
import { contentHashOf } from '../src/lib/promoRules';
import { seedRebateVenue } from './e2eFixture';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** `dice` 落的那一行场馆(自研 × 原创)。分桶键 = `rt:` + 它。 */
const DICE_VENUE = autoVenueKey('inhouse', 'inhouse');

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

const N = 8; // 并发度。压过 Prisma 连接池会变成排队而非并发,别贪大。

async function mkTenant(name: string, config: object = {}) {
  const t = await prisma.tenant.create({
    data: { slug: `cc-${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, name, config },
  });
  created.push(t.id);
  return t;
}
async function mkUser(tenantId: string, tag: string, extra: object = {}) {
  return prisma.user.create({
    data: { tenantId, username: `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60), ...extra },
  });
}

/** 同时发起 N 个操作,收集成功/失败。失败也要留下来 —— 「失败了几个」本身是断言对象。 */
async function burst<T>(n: number, fn: (i: number) => Promise<T>): Promise<{ okCount: number; errCount: number; results: (T | Error)[] }> {
  const results = await Promise.all(
    Array.from({ length: n }, (_, i) => fn(i).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))))),
  );
  return {
    okCount: results.filter((r) => !(r instanceof Error)).length,
    errCount: results.filter((r) => r instanceof Error).length,
    results,
  };
}

async function cleanup(tenantId: string) {
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.referralMilestoneAward.deleteMany({ where: { tenantId } });
  await prisma.rewardBudget.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.checkinClaim.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId } });
  await prisma.depositOrder.deleteMany({ where: { tenantId } });
  await prisma.campaign.deleteMany({ where: { tenantId } });
  // ⚠️ **`PromoRule` 没有指向 `Tenant` 的外键**(schema 里只有一个裸 `tenantId` 列),
  // 所以 `tenant.delete` 不会级联掉它 —— 不显式删的话,每跑一轮就在 betting_test 里
  // 留下几条属于「已删租户」的 ACTIVE 规则。它们不会被任何执行器看到(租户没了),
  // 但正是「在共享夹具里留东西」那一类(change-discipline「共享夹具 = 只有我在用」):
  // 攒下去之后,下一个按「库里有几条 ACTIVE 规则」下断言的人会被它们顶红。
  // 本行同时补掉了 ⑨ 那一组既有的遗留(它建规则而这里从来没删)。
  await prisma.promoRule.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

/**
 * 推广返佣按天结算的夹具(PRD `2026-09-17-referral-turnover-commission`):
 * 新规则起算 10 分钟前、有效下线门槛 X = Y = 0(本组不验门槛)、比例按「原创」大类配。
 * `dice` 落「自研 × 原创」场馆行,所以先建那一行。
 */
function referralLoyalty(ratesPerWan: number[], extra: object = {}) {
  return {
    referralRateLevels: ratesPerWan.length,
    referralRateByCategory: { inhouse: ratesPerWan },
    referralMinDepositCents: 0, referralMinTurnoverCents: 0,
    referralTurnoverSince: new Date(Date.now() - 10 * 60_000).toISOString(),
    ...extra,
  };
}

/** 给下线造一局当天的已结算注单,返回它所在的结算日(租户时区)。 */
async function betToday(tenantId: string, userId: string, betCents: bigint): Promise<string> {
  const at = new Date();
  await prisma.gameRound.create({
    data: {
      tenantId, userId, game: 'dice', currency: 'USD', betAmount: betCents, payoutAmount: 0n,
      serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, createdAt: at,
    },
  });
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  return rebateDateKey(at, tenantTzOffsetMin(tenant));
}

/** 预热:先单发一笔把 EXTERNAL/USER 账户建出来。否则测的是 getOrCreateAccount 的
 *  建账 advisory lock 争用,而不是我们想测的幂等闸/预算护栏。 */
async function warmAccounts(tenantId: string, userId: string) {
  await prisma.$transaction((tx) => creditCash.grant(tx, {
    tenantId, userId, amountCents: 1n, reason: 'admin_adjust',
    idempotencyKey: `warm:${userId}`, budgetRef: { kind: 'none', reason: 'warmup' },
    sourceType: 'warmup',
  }));
}

async function main() {
  try {
    // ── ① 幂等闸:N 个并发首发同一 key,恰好一个成功 ───────────────────────
    // 这是 probe→claim 两步结构的核心风险:探针**不加锁**,并发时会双双探空,
    // 全靠 createMany(skipDuplicates) 决胜。重复多轮,因为良性调度会掩盖问题。
    const ROUNDS = 3;
    for (let round = 1; round <= ROUNDS; round++) {
      const t = await mkTenant('idem');
      const u = await mkUser(t.id, 'idem');
      await warmAccounts(t.id, u.id);
      const key = `cc:idem:${round}`;
      const r = await burst(N, () => prisma.$transaction((tx) => creditCash.grant(tx, {
        tenantId: t.id, userId: u.id, amountCents: 1_000n, reason: 'admin_adjust',
        idempotencyKey: key, budgetRef: { kind: 'scope', scopeKey: 'cc:idem', mode: 'soft' },
        sourceType: 'concurrency',
      })));
      const grantedCount = r.results.filter((x) => !(x instanceof Error) && x.granted).length;
      assert.equal(r.errCount, 0, `第 ${round} 轮:并发首发不得抛错(重复应短路而非报错)`);
      assert.equal(grantedCount, 1, `第 ${round} 轮:恰好一个并发者拿到发放权`);
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id, idempotencyKey: key } }), 1, '幂等行恰好 1 条');
      assert.equal(await getUserBalance(u.id, t.id, 'USD'), 1n + 1_000n, '只入账一笔(1 分预热 + 一笔)');
      assert.equal(
        (await prisma.rewardBudget.findFirstOrThrow({ where: { tenantId: t.id, scopeKey: 'cc:idem' } })).grantedCents,
        1_000n, '预算只累加一笔(输家不得计入)',
      );
    }
    ok(`幂等闸:${N} 并发 × ${ROUNDS} 轮同键首发,每轮恰好一笔入账、预算只加一次`);

    // ── ② strict 预算:零超发 ──────────────────────────────────────────────
    {
      const t = await mkTenant('strict');
      const u = await mkUser(t.id, 'strict');
      await warmAccounts(t.id, u.id);
      const AMOUNT = 1_000n, CAP = 5n;
      await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: 'cc:strict', currency: 'USD', budgetCents: AMOUNT * CAP, grantedCents: 0n } });
      const r = await burst(N, (i) => prisma.$transaction((tx) => creditCash.grant(tx, {
        tenantId: t.id, userId: u.id, amountCents: AMOUNT, reason: 'admin_adjust',
        idempotencyKey: `cc:strict:${i}`, budgetRef: { kind: 'scope', scopeKey: 'cc:strict', mode: 'strict' },
        sourceType: 'concurrency',
      }), { timeout: 20_000, maxWait: 15_000 }));
      const budgetErrs = r.results.filter((x) => x instanceof Error && x instanceof RewardBudgetError).length;
      assert.equal(r.okCount, Number(CAP), `strict:恰好 ${CAP} 笔通过`);
      assert.equal(budgetErrs, N - Number(CAP), '其余全部因预算被拒(且是 RewardBudgetError,不是别的错)');
      assert.equal(await getUserBalance(u.id, t.id, 'USD'), 1n + AMOUNT * CAP, 'strict:到账**恰好**等于额度,零超发');
      assert.equal(
        (await prisma.rewardBudget.findFirstOrThrow({ where: { tenantId: t.id, scopeKey: 'cc:strict' } })).grantedCents,
        AMOUNT * CAP, 'strict:已发额度恰好等于上限',
      );
      // #158 的结构性保证在并发下同样成立:被拒的键不得残留
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id } }), 1 + Number(CAP), '被预算拒的键不留幂等行(含 1 条预热)');
      ok(`strict 预算:${N} 并发抢 ${CAP} 个名额 → 零超发,且被拒的键不烧`);
    }

    // ── ③ soft 预算:实测超发上界 ─────────────────────────────────────────
    // 文档(rewardBudget.ts)写死「超发上界 =(并发数−1)×单笔」。这里第一次量它。
    // 不断言"一定发生超发"(那会随调度 flaky),只断言**不越过上界**并打印实测值。
    {
      const t = await mkTenant('soft');
      const u = await mkUser(t.id, 'soft');
      await warmAccounts(t.id, u.id);
      const AMOUNT = 1_000n, CAP = 5n;
      await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: 'cc:soft', currency: 'USD', budgetCents: AMOUNT * CAP, grantedCents: 0n } });
      const r = await burst(N, (i) => prisma.$transaction((tx) => creditCash.grant(tx, {
        tenantId: t.id, userId: u.id, amountCents: AMOUNT, reason: 'admin_adjust',
        idempotencyKey: `cc:soft:${i}`, budgetRef: { kind: 'scope', scopeKey: 'cc:soft', mode: 'soft' },
        sourceType: 'concurrency',
      }), { timeout: 20_000, maxWait: 15_000 }));
      const over = r.okCount - Number(CAP);
      console.log(`     ↳ soft 实测:通过 ${r.okCount} 笔 / 额度 ${CAP} 笔 → 超发 ${over} 笔(理论上界 ${N - 1})`);
      assert.ok(r.okCount >= Number(CAP), 'soft:至少发满额度(不得比 strict 还保守)');
      assert.ok(over <= N - 1, `soft:超发不得越过文档写死的上界 (并发数−1)=${N - 1},实测 ${over}`);
      assert.equal(await getUserBalance(u.id, t.id, 'USD'), 1n + AMOUNT * BigInt(r.okCount), 'soft:到账与通过笔数一致(超发也必须记账)');
      ok(`soft 预算:超发 ${over} 笔,未越过 (并发数−1) 上界 —— 文档里的数第一次被量到`);
    }

    // ── ④ 领取类:lock 幂等(不落 key,靠 FOR UPDATE + 输家读到 0)──────────
    {
      // 夹具早年要显式打开 L1 双轨开关,否则跑的是旧路径、这一组白测(第一版漏了它,
      // 靠「领取类不落幂等键」那条断言 0 !== 1 才暴露)。2026-07-25 双轨退役后
      // 发放只有一条路径,开关连同它的坑一起没了。
      // 待领佣金由按天结算入账:下线当天有效投注 $100 × 每 $10,000 返 $1,000(10%)= $10。
      const t = await mkTenant('claim', { loyalty: referralLoyalty([100_000], { referralMinClaimCents: 1 }) });
      await seedRebateVenue(t.id, { categoryKey: 'inhouse', vendorKey: 'inhouse' });
      const a = await mkUser(t.id, 'clmA');
      const b = await mkUser(t.id, 'clmB', { referredById: a.id });
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
      const dayKey = await betToday(t.id, b.id, 10_000n);
      await settleReferralDay(tenant, dayKey, new Date(Date.now() - 10 * 60_000));
      const pending = (await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, userId: a.id, type: 'REFERRAL' } })).balance;
      assert.equal(pending, 1_000n, '前置:待结算 $10');

      const r = await burst(6, () => claimReferral(tenant, a.id));
      const totalClaimed = r.results
        .filter((x): x is { currency: string; amount: bigint }[] => !(x instanceof Error))
        .flat().reduce((s, c) => s + c.amount, 0n);
      assert.equal(await getUserBalance(a.id, t.id, 'USD'), pending, '并发领取:USER 只增加一次待结算额');
      assert.equal((await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, userId: a.id, type: 'REFERRAL' } })).balance, 0n, 'REFERRAL 清零');
      assert.equal(totalClaimed, pending, '各并发者上报的领取额合计 = 实际到账(输家必须报 0,不能报"领了"）');
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id } }), 1, '领取类不落幂等键(仅计提那 1 条)');
      ok('领取类 lock 幂等:6 并发领取,只出一笔钱、REFERRAL 不为负、输家不虚报');
    }

    // ── ⑤ 返佣按天结算:同一结算日并发重跑 ──────────────────────────────
    // 旧逐局计佣验的是「同一局并发计提只入账一次」;2026-09-17 改按天结算后,等价的性质是
    // 「同一推广人同一结算日并发跑多次,只入账一次、明细行不重复」。定时任务每小时跑一次、
    // 往前补 3 天,多实例 / 手动补跑时同一天并发结是常态。
    // 防线:(推广人, 日) advisory lock → 锁内查「该日已有行」→ 行唯一约束 → 入账幂等键。
    {
      const t = await mkTenant('ref', { loyalty: referralLoyalty([100_000, 50_000]) });
      await seedRebateVenue(t.id, { categoryKey: 'inhouse', vendorKey: 'inhouse' });
      const a = await mkUser(t.id, 'refA');
      const b = await mkUser(t.id, 'refB', { referredById: a.id });
      const c = await mkUser(t.id, 'refC', { referredById: b.id });
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
      const dayKey = await betToday(t.id, c.id, 10_000n);
      const since = new Date(Date.now() - 10 * 60_000);
      const r = await burst(6, () => settleReferralDay(tenant, dayKey, since));
      assert.equal(r.errCount, 0, '同日并发结算不得抛错(重复应短路而非报错)');
      const wrote = r.results.filter((x) => !(x instanceof Error) && x.referrers > 0);
      assert.equal(wrote.reduce((s, x) => s + (x instanceof Error ? 0 : x.referrers), 0), 2, '6 次并发合计恰好写入两位推广人各一次');
      assert.equal(await prisma.referralDailyEarning.count({ where: { tenantId: t.id } }), 2, '同一天并发:恰好两级各一行明细');
      assert.equal((await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, userId: b.id, type: 'REFERRAL' } })).balance, 1_000n, 'L1 只入账一次($100 × 10%)');
      assert.equal((await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, userId: a.id, type: 'REFERRAL' } })).balance, 500n, 'L2 只入账一次($100 × 5%)');
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id } }), 2, '幂等行两条(每位推广人一条)');

      // 顺序重跑同一天:仍是一次
      const again = await settleReferralDay(tenant, dayKey, since);
      assert.equal(again.referrers, 0, '重跑同一天不得再写');
      assert.equal(await prisma.referralDailyEarning.count({ where: { tenantId: t.id } }), 2, '重跑后明细行不变');
      assert.equal((await prisma.account.findFirstOrThrow({ where: { tenantId: t.id, userId: b.id, type: 'REFERRAL' } })).balance, 1_000n, '重跑后 L1 余额不变');
      ok('返佣按天结算:6 并发同一结算日 + 顺序重跑 → 两级各只入账一次、明细不重复');
    }

    // ── ⑥ 签到:同日并发 ─────────────────────────────────────────────────
    {
      const cfg = { checkinSchedule: [1, 1, 2, 2, 3, 3, 8] };
      const t = await mkTenant('ck', cfg);
      const u = await mkUser(t.id, 'ck');
      const r = await burst(6, () => claimCheckin(u.id, t.id, cfg));
      assert.equal(r.okCount, 1, '同日并发签到:恰好一个成功');
      assert.equal(await getUserBalance(u.id, t.id, 'USD'), 100n, '只发一天的 $1');
      assert.equal(await prisma.checkinClaim.count({ where: { tenantId: t.id } }), 1, 'CheckinClaim 恰好 1 行');
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id } }), 1, '幂等行恰好 1 条');
      ok('签到:6 并发同日领取 → 恰好一笔');
    }

    // ── ⑦ VIP 礼金:同键并发(createMany 幂等闸)─────────────────────────
    {
      const t = await mkTenant('vip', { vip: { enabled: true, rewards: { weekly: { wagerX: 0 } } } });
      const u = await mkUser(t.id, 'vip', { vipLevel: 3 });
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
      const r = await burst(6, () => grantVipReward(tenant, { userId: u.id, type: 'WEEKLY', periodKey: '2026-07-13', tierLevel: 3, amountCents: 2_500n }));
      const trueCount = r.results.filter((x) => x === true).length;
      assert.equal(r.errCount, 0, '并发不得抛错(P2002 已改 skipDuplicates,事务不再被毒化)');
      assert.equal(trueCount, 1, '恰好一个并发者返回 true(决定谁发通知)');
      assert.equal(await prisma.vipReward.count({ where: { tenantId: t.id } }), 1, 'VipReward 恰好 1 行');
      assert.equal(await getUserBalance(u.id, t.id, 'USD'), 2_500n, '只发一笔');
      const vr = await prisma.vipReward.findFirstOrThrow({ where: { tenantId: t.id }, select: { journalId: true } });
      assert.ok(vr.journalId, '赢家必须完成 journalId 回写(不能留半条记录)');
      ok('VIP 礼金:6 并发同键 → 恰好一笔、恰好一个 true、回写完整');

      // ── C3-25 · 「兜底 catch 把别的约束说成已发放」收窄之后(2026-09-09 T06)────
      //
      // 收窄前:`catch (e) { if (code === 'P2002') return false; }` 罩着整个发放事务,
      // 而真发放走的是 `createMany({skipDuplicates})` —— VipReward 早就不抛 P2002 了。
      // 所以还能抛到那个 catch 的**只剩事务里的别人**(记账的 JournalEntry、
      // 发放原语的 RewardGrant、锁定奖金的 BonusGrant)。那种情形下**一分钱没发**,
      // 而函数返回 false = 调用方按「跳过」计数:不发钱、不报错、也不计数。

      // ① 合法重投仍然幂等(收窄不许把这条路也带坏)。
      {
        const before = await getUserBalance(u.id, t.id, 'USD');
        const again = await grantVipReward(tenant, { userId: u.id, type: 'WEEKLY', periodKey: '2026-07-13', tierLevel: 3, amountCents: 2_500n });
        assert.equal(again, false, '同键重投应返回 false(不是新发)');
        assert.equal(await prisma.vipReward.count({ where: { tenantId: t.id } }), 1, '重投多插了一行');
        assert.equal(await getUserBalance(u.id, t.id, 'USD'), before, '重投把钱又发了一遍');
        ok('VIP 礼金:同键串行重投 → 仍然幂等,零新增、零多发');
      }

      // ② 「别的表撞了唯一约束」必须**抛出去**,不许再被翻译成「已发放」。
      //
      // 造法就是分诊里点名的那个卡死边界:域行与发放锚被人删过一半 ——
      // 删掉 VipReward 与 RewardGrant、**留下记账凭证**,于是重跑会一路走到
      // `postJournal` 才撞上 `JournalEntry @@unique([tenantId, idempotencyKey])`。
      // 收窄前:返回 false,巡检任务把它当「跳过」,这笔礼金永远发不出去且零信号。
      {
        const key = keys.vip(u.id, 'WEEKLY', '2026-07-13');
        const entry = await prisma.journalEntry.findFirst({ where: { tenantId: t.id, idempotencyKey: key }, select: { id: true } });
        assert.ok(entry, '前置断言:发放凭证得先在,否则下面造不出「别的锚重了」这个局面');
        await prisma.vipReward.deleteMany({ where: { tenantId: t.id, userId: u.id, type: 'WEEKLY', periodKey: '2026-07-13' } });
        await prisma.rewardGrant.deleteMany({ where: { tenantId: t.id, idempotencyKey: key } });

        const balBefore = await getUserBalance(u.id, t.id, 'USD');
        let threw: unknown = null;
        try {
          await grantVipReward(tenant, { userId: u.id, type: 'WEEKLY', periodKey: '2026-07-13', tierLevel: 3, amountCents: 2_500n });
        } catch (e) { threw = e; }
        assert.ok(threw,
          '别的表撞了唯一约束却被翻译成「已发放」—— 一分钱没发,调用方按「跳过」计数,'
          + '这笔礼金永远发不出去而服务状况页全绿(分诊 C3-25 的原样)');
        assert.equal((threw as { code?: string }).code, 'P2002', '抛出来的应当是原始的唯一冲突,不许包成别的');
        assert.equal(await getUserBalance(u.id, t.id, 'USD'), balBefore, '失败的那一轮不许动钱');
        ok('VIP 礼金 C3-25:别的锚重了 → 抛出去(调用方的 noteItem 才数得到),且不动钱');
      }
    }

    // ── ⑧ 返水领取:并发不得把没入账的钱标成已领 ───────────────────────────
    // 这条路径的不变量比 referral claim 更细:锁内 SELECT 出 N 行 → 只更新**选中的 id**,
    // 不 re-scan(否则会圈进 SELECT 之后新插入、未计入本次 amount 的行 → 钱没发却标已领)。
    // 并发下必须仍然成立:到账合计 == claimedCents 增量合计,一分不多一分不少。
    {
      const t = await mkTenant('rb', { vip: { enabled: true, rebateClaimMinCents: 1 } });
      const u = await mkUser(t.id, 'rb');
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
      for (let i = 0; i < 4; i++) {
        await prisma.rebateSettlement.create({
          data: {
            tenantId: t.id, userId: u.id, dateKey: `2026-07-1${i}`, groupKey: 'egame', groupName: '电子',
            mode: 'daily', turnoverCents: 100_000n, rebateCents: 1_000n, claimedCents: 0n,
          },
        });
      }
      const r = await burst(6, () => claimRebate(tenant, u.id));
      const totalReported = r.results
        .filter((x): x is { amountCents: bigint } => !(x instanceof Error))
        .reduce((s, x) => s + x.amountCents, 0n);
      const rows = await prisma.rebateSettlement.findMany({ where: { tenantId: t.id }, select: { rebateCents: true, claimedCents: true } });
      const claimedSum = rows.reduce((s, x) => s + x.claimedCents, 0n);
      assert.equal(await getUserBalance(u.id, t.id, 'USD'), 4_000n, '并发领取:到账恰好 $40(4 行 × $10),不多不少');
      assert.equal(claimedSum, 4_000n, 'claimedCents 增量合计 = 到账合计');
      assert.equal(totalReported, 4_000n, '各并发者上报合计 = 实际到账(输家必须抛错,不能虚报)');
      assert.ok(rows.every((x) => x.claimedCents <= x.rebateCents), '**任何一行都不得 claimed > rebate**(标了未入账的钱)');
      assert.equal(await prisma.rewardGrant.count({ where: { tenantId: t.id } }), 0, '领取类不落幂等键');
      ok('返水领取:6 并发 → 到账/claimedCents/上报三者一致,无行被超标');
    }

    // ── ⑧ 返水幂等锚(#160):同锚并发 + 重放 → 恰好一次计提 ──────────────
    // 这是阶段 1「至少一次投递」的返水侧地基:锚=业务事实键,直调与 dispatch 两条
    // 路径推导出同一个值,故重投递/双触发/backfill 重发全部在此短路。
    {
      // 返水改按**场馆**定价(2026-09-07 战役 T04):改之前配的是 `gamePlane.default`,
      // 而新模型**没有默认行** —— 归不到场馆的注不计提,所以先建一行「自研 × 原创」。
      // 日封顶的**存储**也跟着搬了(PRD D-10):从 `vip.tiers[].dailyRebateCapCents`
      // 换成 `rebate.dailyCapByLevel`,留在旧位置的话这里等于没有封顶。
      const t = await mkTenant('rbt', {
        vip: { enabled: true, tiers: [{ name: 'V0', xpThresholdCents: 0 }] },
        rebate: {
          mode: 'matrix',
          matrix: { [DICE_VENUE]: { '0': 50 } },
          settleMode: { [DICE_VENUE]: 'realtime' },
          dailyCapByLevel: [100_000],
        },
      });
      await seedRebateVenue(t.id, { categoryKey: 'inhouse', vendorKey: 'inhouse' });
      const u = await mkUser(t.id, 'rbt');
      const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: t.id } });
      const call = (anchor: string) => accrueRealtimeRebate({ tenant, userId: u.id, gameCode: 'dice', kind: 'inhouse', betCents: 10_000n, anchor });

      // 同一锚 6 并发:恰好一次计提($100 × 50bps = $0.50)
      const r = await burst(6, () => call('round:cc-same'));
      assert.equal(r.errCount, 0, '重复锚必须静默 no-op,不得抛错(至少一次投递的常态路径)');
      const st1 = await prisma.rebateSettlement.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id } });
      assert.equal(st1.turnoverCents, 10_000n, '同锚并发:打码额只累计一次');
      assert.equal(st1.rebateCents, 50n, '同锚并发:返水只计提一次');
      assert.equal(await prisma.rebateAccrualLog.count({ where: { tenantId: t.id } }), 1, '锚行恰好 1 条');
      assert.equal(await prisma.analyticsEvent.count({ where: { tenantId: t.id, type: 'rebate.settled' } }), 1, '明细事件恰好 1 条(重放不得刷玩家明细页)');

      // 顺序重放同锚:仍是一次
      await call('round:cc-same');
      const st2 = await prisma.rebateSettlement.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id } });
      assert.equal(st2.turnoverCents, 10_000n, '重放不得再累计');

      // 不同锚(同局第二笔合法下注,PP bonus-buy 形态):必须正常计提 —— A2 的核心,
      // roundRef 级锚会把这笔误判重复 → 静默少发,这里钉死不允许
      await call('pp:tx-2');
      const st3 = await prisma.rebateSettlement.findFirstOrThrow({ where: { tenantId: t.id, userId: u.id } });
      assert.equal(st3.turnoverCents, 20_000n, '不同锚 = 不同业务事实,必须计提(防"防多发引入少发")');
      assert.equal(st3.rebateCents, 100n);
      ok('返水幂等锚:6 并发同锚恰好一次;重放 no-op;不同锚正常计提(A2)');
    }

    // ── 充值笔序在并发下必须严格递增(A2 审查发现)───────────────────────────
    // FIRST_N 按**笔序**取 ladder 档位。两笔并发入账,若各自事务都看不到对方未提交
    // 的行,就会双双算出同一个笔序 → 双双拿**同一档**(偏高的那档)= 多发。
    // 这与 #171 的首充双发同源,但 FIRST_N **走不到那把 per-(user×活动) 锁** ——
    // 它按笔发是合法的,唯一约束按 sourceRef 去重,两笔 sourceRef 不同,挡不住。
    // 方向要紧:修 P0-3 之前是双双算成"更靠后的笔序"(少发),修完变成多发。
    {
      const t = await mkTenant('depidx');
      const u = await mkUser(t.id, 'depidx');
      // ⚠️ 预热是**必须的**,不是提速:`getOrCreateAccount` 只在账户**不存在**时才取
      // advisory lock(ledger.ts:22 `if (existing) return existing`)。不预热的话第一笔
      // 入账建账并持锁到事务结束,第二笔被迫排队 —— 于是笔序"看起来"是对的,
      // 而生产上老用户的账户早就存在、根本没有这把锁。不预热 = 断言恒绿且毫无意义。
      await warmAccounts(t.id, u.id);
      // (退役批次2)夹具由 legacy FIRST_N 活动换成 L3 原生 ladder 规则 —— 不变量不变:
      // 执行器同样按事件里的 depositIndex 取档,笔序算重了照样"双双拿高档 = 多发"。
      const ladderSpec = {
        trigger: { kind: 'event', event: 'deposit.credited' },
        window: { startsAt: null, endsAt: null },
        conditions: [],
        actions: [{
          type: 'grantLockedBonus',
          amount: { kind: 'ladder', byIndex: 'event.depositIndex', percents: [50, 30] },
          params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
        }],
        limits: {},
        budgetRef: { kind: 'rule', mode: 'strict' },
      };
      const lHash = contentHashOf(ladderSpec);
      const lRule = await prisma.promoRule.create({
        data: {
          tenantId: t.id, spec: ladderSpec, triggerKind: 'EVENT', version: 1, contentHash: lHash, source: 'OPERATOR',
          status: 'ACTIVE', priority: 100, minEventVersion: 2, sourceCampaignId: null,
          displayName: '前N笔递减', visible: false,
        },
      });
      await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: `promo:${lRule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
      const orders = await Promise.all([0, 1].map((k) => prisma.depositOrder.create({
        data: {
          tenantId: t.id, userId: u.id, method: 'FIAT', channel: `cc-depidx-${k}`,
          requestedCurrency: 'CNY', requestedAmount: '700', status: 'CREATED',
        },
      })));
      await burst(2, (i) => creditFiatDeposit({ orderId: orders[i].id, tenantId: t.id }));

      const grants = await prisma.bonusGrant.findMany({ where: { tenantId: t.id, userId: u.id }, select: { amountCents: true } });
      assert.equal(grants.length, 2, 'FIRST_N 按笔发,两笔各一个 grant');
      const amounts = grants.map((g) => g.amountCents).sort((a, b) => (a < b ? 1 : -1));
      // 充值 700 CNY ≈ 98 USD = 9800 分 → 50% = 4900,30% = 2940
      assert.deepEqual(amounts, [4_900n, 2_940n], '两笔必须落在**不同**档位(50% / 30%),不得双双拿 50%');

      // ⚠️ **上面这条行为断言单靠自己抓不到锁被删** —— 它在有锁和无锁时都绿。
      // 原因(A2 审查实测):无锁时不变量是被 `postJournal` 行锁住玩家账户余额行、
      // 而 `depositIndexInTx` 恰好排在它后面撑着的。把那行"只是查个数"的调用往上挪
      // 到 postJournal 之前,笔序立刻变成 `[1, 2, 2]`(5/5 稳定复现);加锁后再挪也稳定不重复。
      // 所以真正的守卫是**源码级断言**:锁必须在函数体里,不许退回靠顺序。
      const depSrc = await readFile(new URL('../src/lib/deposits.ts', import.meta.url), 'utf8');
      const fnBody = depSrc.slice(depSrc.indexOf('async function depositIndexInTx'));
      assert.match(
        fnBody.slice(0, fnBody.indexOf('\n}')),
        /pg_advisory_xact_lock/,
        'depositIndexInTx 必须自带 advisory lock —— 删掉它,不变量就退化成"依赖本函数排在 postJournal 之后"的隐形顺序依赖(实测 [1,2,2])',
      );
      ok('充值笔序并发严格递增:FIRST_N 两笔并发落不同档 + 锁在源码里(不靠调用顺序)');
    }

    // ── ⑩ **按身份限领:两个关联账号并发充值,合起来只发一笔**(批 1,2026-09-18)─────
    //
    // 这是批 1 唯一**只有并发才看得见**的不变量。串行时事务外那次 `priorGrantCounts`
    // 就把第二笔挡住了;并发时两笔各自读到同一个旧快照、双双判为可发,**唯一的防线是
    // 锁内复检**。而锁内复检只在「把这一串关联账号的 per-user 键全锁上」时才成立 ——
    // 只锁自己那把的话,两个账号拿的是两把不同的锁,双双通过,同一个人领到两笔,
    // 而账本 postings 和为 0、预算各自计数、幂等表全部自洽:**零信号**。
    //
    // 关联边用**共享提现地址**(按身份的默认那一维):一笔 WITHDRAWAL 带同一个 toAddress
    // 就足以让 `risk.linkedAccountIdsFor` 把两个号判成一个人 —— 口径不在这里重造。
    //
    // ⚠️ **必须带对照组**:没有对照组的话,把「按身份」实现成「谁都不发」照样绿,
    //    而那是把一条正常活动摁死。所以第二组是两个**无关联**账号,必须各发一笔。
    {
      const mkIdentityRule = async (tenantId: string, name: string) => {
        const spec = {
          trigger: { kind: 'event', event: 'deposit.credited' },
          window: { startsAt: null, endsAt: null },
          conditions: [],
          actions: [{
            type: 'grantLockedBonus',
            amount: { kind: 'fixed', amountCents: '1000' },
            params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
          }],
          // **按身份 · 终身 1 次**:这就是被验的那个组合。
          limits: { perUser: { max: 1, scope: 'identity' } },
          budgetRef: { kind: 'rule', mode: 'strict' },
        };
        const rule = await prisma.promoRule.create({
          data: {
            tenantId, spec, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(spec),
            source: 'OPERATOR', status: 'ACTIVE', priority: 100, minEventVersion: 2,
            sourceCampaignId: null, displayName: name, visible: false,
          },
        });
        await prisma.rewardBudget.create({
          data: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n },
        });
        return rule;
      };
      const depositBurst = async (tenantId: string, users: { id: string }[]) => {
        const orders = await Promise.all(users.map((u, k) => prisma.depositOrder.create({
          data: {
            tenantId, userId: u.id, method: 'FIAT', channel: `cc-ident-${k}-${Date.now()}`,
            requestedCurrency: 'CNY', requestedAmount: '700', status: 'CREATED',
          },
        })));
        await burst(orders.length, (i) => creditFiatDeposit({ orderId: orders[i].id, tenantId }));
      };

      // ⑩a 关联组:同一个提现地址 → 两笔并发充值合起来只许发一笔
      {
        const t = await mkTenant('identlim');
        const a = await mkUser(t.id, 'ident-a');
        const b = await mkUser(t.id, 'ident-b');
        await warmAccounts(t.id, a.id);
        await warmAccounts(t.id, b.id);
        const ADDR = `TIdentShared${Date.now()}`;
        for (const u of [a, b]) {
          await prisma.transaction.create({
            data: {
              tenantId: t.id, userId: u.id, type: 'WITHDRAWAL', status: 'COMPLETED',
              currency: 'USD', amount: 100n, toAddress: ADDR,
            },
          });
        }
        await mkIdentityRule(t.id, '按身份限领·关联组');
        await depositBurst(t.id, [a, b]);

        const grants = await prisma.rewardGrant.count({ where: { tenantId: t.id, ruleId: { not: null } } });
        assert.equal(grants, 1,
          `按身份限领被并发穿了:两个共享提现地址的账号各拿到一笔(实际 ${grants} 笔)。`
          + '锁内复检必须把这一串关联账号的 per-user 键全锁上 —— 只锁自己那把时两边拿的是不同的锁');
        ok('按身份限领:两个同提现地址的账号并发充值 → 合起来恰好一笔');
      }

      // ⑩b **对照组**:两个无关联账号 → 必须各发一笔(否则「按身份」等于把活动摁死)
      {
        const t = await mkTenant('identctl');
        const a = await mkUser(t.id, 'ctl-a');
        const b = await mkUser(t.id, 'ctl-b');
        await warmAccounts(t.id, a.id);
        await warmAccounts(t.id, b.id);
        await mkIdentityRule(t.id, '按身份限领·对照组');
        await depositBurst(t.id, [a, b]);

        const grants = await prisma.rewardGrant.count({ where: { tenantId: t.id, ruleId: { not: null } } });
        assert.equal(grants, 2,
          `对照组只发了 ${grants} 笔 —— 两个毫无关联的账号被当成同一个人,`
          + '「按身份」实现成了「谁都不发」,那是把一条正常活动摁死(比穿透更容易被当成"防住了")');
        ok('按身份限领对照组:两个无关联账号并发充值 → 各一笔(没有误伤)');
      }

      // ⑩c **源码级断言**:多把锁必须**排序后**逐个取。
      // 与上面 ⑨ 那条「锁必须在函数体里」同一条理由 —— 行为断言在良性调度下也会绿,
      // 而不排序的多把锁是 ABBA 死锁的构成条件(表现是高峰期偶发 500,不是发错钱)。
      {
        const src = await readFile(new URL('../src/lib/promoExecutor.ts', import.meta.url), 'utf8');
        const seg = src.slice(src.indexOf('const lockUsers = pick.perUserScope'));
        const body = seg.slice(0, seg.indexOf('await tx.$executeRaw', seg.indexOf('for (const k of keysToLock)')) + 60);
        assert.match(body, /\.sort\(\)/,
          '关联账号的那几把 advisory 锁没有排序 —— 只要两个事务取锁顺序相反就构成 ABBA 死锁'
          + '(与 postJournal 按 accountId 排序加锁同一条家法)');
        assert.match(body, /for \(const k of keysToLock\)/, '没有逐个取锁 —— 只锁一把等于没锁');
        ok('按身份限领:多把锁排序后逐个取(源码级,防退回只锁自己那把)');
      }
    }

    console.log(`\n✅ L1 并发正确性通过(${passed} 组断言)· 幂等闸 · strict/soft 预算 · 领取类 ×2 · 返佣按天结算 · 签到 · VIP · 返水锚 · 充值笔序 · **按身份限领(含对照组)**\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
