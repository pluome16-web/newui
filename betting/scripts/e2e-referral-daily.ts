// 全民推广按天佣金 · 服务层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-09-17-referral-turnover-commission.md` §3.2 ~ §3.4、§4。
//
// ── 这里验的,纯层单测与源码守卫都证明不了 ────────────────────────────────────
// 纯层能证明「排布 / 封顶 / 加成分摊算得对」,守卫能证明「接在结算上」。
// 只有真跑一遍才能证明**跑完之后库里那几行、账上那几笔是对的**:
//   ① 三级链:大类比例 + 场馆单独行(整行盖过大类)+ 结算前的部分退款按原注那天扣减;
//   ② 下线未达有效门槛 X → 各级 0 金额行、原因 not_effective(行照写);
//   ③ 推广人非 ACTIVE → 这一级 0、原因 referrer_inactive,再上一级照常;
//   ④ 场馆单独行某一级填 0 → no_rate;
//   ⑤ 日封顶 + 活动加成:原价与加成价各过同一道封顶,只扣「封顶后的差额」,入账 = 原价 + 实扣;
//   ⑥ 入账:REFERRAL 待领账户与行合计逐分相等,凭证借贷相抵;
//   ⑦ 幂等:重跑与并发两路都只入账一次、行不重复;
//   ⑧ 起算当天:起算时刻之前的下注不计;没起算的租户一行不写;
//   ⑨ 里程碑:累计充值 ≥ X 且一级累计有效投注 ≥ Y 才计人,已发档位不重发;
//   ⑩ 结算后到的退款:冲正不改佣金,只计 referralLateAfterDailySettle;
//   ⑪ 配置缺失(起算过却没有级数)→ 抛错,不静默当 0;
//   ⑫ 终身封顶把**旧逐局佣金**算进已付(关卡验收 N-1:这条此前没有任何载体钉着,拆掉全绿)。
//
// 反复跑安全:自带专属租户与专属假供应商(固定标识),开头清一次,收尾走 runE2E。
import assert from 'node:assert/strict';
import type { Tenant } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig, tenantTzOffsetMin } from '../src/lib/tenant';
import { _clearVenueCacheForTest, venueOfGame } from '../src/lib/venues';
import { _clearCatalogCacheForTest } from '../src/lib/catalogCache';
import { rebateDateKey, rebatePrevDateKey, rebateDayWindowUtc } from '../src/lib/rebate';
import { settleReferralDay, settleReferralDaily } from '../src/lib/referralDaily';
import { getReferralPending } from '../src/lib/referrals';
import { reverseRoundEffects } from '../src/lib/roundReversal';
import { seedRebateVenue } from './e2eFixture';
import { runE2E, trackTenant, onCleanup, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const SLUG = 'e2e-referral-daily';
const SLUG_IDLE = 'e2e-referral-daily-idle';
const SLUG_CAP = 'e2e-referral-daily-cap';
const PROVIDER = 'e2e-refday';
const VENDOR = 'RDV';
const G = { egame: `${PROVIDER}:eg1`, live: `${PROVIDER}:lv1` };

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function need(cond: boolean, why: string): void {
  if (!cond) throw new Error(`夹具不足:${why}`);
}

async function cleanup() {
  for (const slug of [SLUG, SLUG_IDLE, SLUG_CAP]) {
    const t = await prisma.tenant.findUnique({ where: { slug }, select: { id: true } });
    if (t) await purgeTenants([t.id]);
  }
  await prisma.providerTransaction.deleteMany({ where: { provider: PROVIDER } });
  await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  _clearVenueCacheForTest();
  _clearCatalogCacheForTest();
}

async function reload(slug = SLUG): Promise<Tenant> {
  return prisma.tenant.findUniqueOrThrow({ where: { slug } });
}

let seq = 0;
async function user(tenantId: string, name: string, referredById: string | null, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') {
  return prisma.user.create({
    data: { tenantId, username: `${SLUG}-${name}`, passwordHash: 'x'.repeat(60), referredById, status },
  });
}
async function deposit(tenantId: string, userId: string, cents: bigint, at: Date) {
  await prisma.depositOrder.create({
    data: {
      tenantId, userId, method: 'CRYPTO', channel: 'mock-crypto', externalId: `${SLUG}-dep-${++seq}`,
      requestedCurrency: 'USDT', requestedAmount: String(Number(cents) / 100), status: 'CREDITED',
      creditedUsdCents: cents, creditedAt: at,
    },
  });
}
async function bet(tenantId: string, userId: string, gameCode: string, cents: bigint, at: Date) {
  const txRef = `${SLUG}-bet-${++seq}`;
  await prisma.providerTransaction.create({
    data: { provider: PROVIDER, tenantId, userId, type: 'BET', gameCode, txRef, amount: cents, currency: 'USD', createdAt: at },
  });
  return txRef;
}
async function refund(tenantId: string, userId: string, gameCode: string, betTxRef: string, cents: bigint, at: Date) {
  await prisma.providerTransaction.create({
    data: {
      provider: PROVIDER, tenantId, userId, type: 'REFUND', gameCode, txRef: `${SLUG}-ref-${++seq}`,
      amount: cents, currency: 'USD', referenceTxRef: betTxRef, createdAt: at,
    },
  });
}
const rowsOf = (tenantId: string, referrerId: string) =>
  prisma.referralDailyEarning.findMany({ where: { tenantId, referrerId }, orderBy: [{ level: 'asc' }, { refereeId: 'asc' }, { venueKey: 'asc' }] });
const pendingOf = async (tenantId: string, userId: string) =>
  (await getReferralPending(tenantId, userId)).find((p) => p.currency === 'USD')?.balance ?? 0n;

async function main() {
  await cleanup();
  onCleanup('假供应商目录', async () => {
    await prisma.providerTransaction.deleteMany({ where: { provider: PROVIDER } });
    await prisma.providerGame.deleteMany({ where: { provider: PROVIDER } });
  });

  const t0 = await prisma.tenant.create({ data: { slug: SLUG, name: '推广按天佣金 E2E', config: {} } });
  trackTenant(t0.id);
  const tid = t0.id;
  for (const [code, category] of [[G.egame, 'egame'], [G.live, 'live']] as const) {
    await prisma.providerGame.create({
      data: { provider: PROVIDER, externalCode: code.split(':')[1], code, name: `E2E ${code}`, category, vendorCode: VENDOR, vendorName: `E2E ${VENDOR}` },
    });
  }
  _clearCatalogCacheForTest();
  const kEgame = await seedRebateVenue(tid, { categoryKey: 'egame', vendorKey: VENDOR });
  const kLive = await seedRebateVenue(tid, { categoryKey: 'live', vendorKey: VENDOR });
  need((await venueOfGame(tid, G.egame, 'provider'))?.key === kEgame, '电子游戏归不到场馆 —— 后面全是空转');
  need((await venueOfGame(tid, G.live, 'provider'))?.key === kLive, '真人游戏归不到场馆');

  // 链:R1 → P1 → P2(停用)→ P3;R2(未达门槛)→ P1;R3 → P4(起算前下注)
  const P3 = await user(tid, 'p3', null);
  const P2 = await user(tid, 'p2', P3.id, 'SUSPENDED');
  const P1 = await user(tid, 'p1', P2.id);
  const P4 = await user(tid, 'p4', null);
  const R1 = await user(tid, 'r1', P1.id);
  const R2 = await user(tid, 'r2', P1.id);
  const R3 = await user(tid, 'r3', P4.id);

  const tz = tenantTzOffsetMin(t0);
  const yesterday = rebatePrevDateKey(rebateDateKey(new Date(), tz));
  const [dayStart] = rebateDayWindowUtc(yesterday, tz);
  const at = (h: number) => new Date(dayStart.getTime() + h * 3600_000);
  const since = at(12);

  // 充值:R1 累计 $30(两笔,都在当天结束前)、R2 $5 < X、R3 $50
  await deposit(tid, R1.id, 1_000n, at(1));
  await deposit(tid, R1.id, 2_000n, at(2));
  await deposit(tid, R2.id, 500n, at(1));
  await deposit(tid, R3.id, 5_000n, at(1));

  // 注单:R1 电子 $10,000(其中 $2,000 在结算前退款)+ 真人 $5,000;R2 电子 $1,000;R3 起算前 $3,000
  const b1 = await bet(tid, R1.id, G.egame, 1_000_000n, at(13));
  await refund(tid, R1.id, G.egame, b1, 200_000n, at(14));
  await bet(tid, R1.id, G.live, 500_000n, at(15));
  await bet(tid, R2.id, G.egame, 100_000n, at(13));
  await bet(tid, R3.id, G.egame, 300_000n, at(10));

  // 活动加成:P1 +100%,额度 $20
  await prisma.promoRateBoost.create({
    data: {
      tenantId: tid, userId: P1.id, ruleId: 'e2e-rule', ruleName: 'E2E 返佣加成', grantKey: `${SLUG}-boost`,
      kind: 'referral', boostBps: 10_000, quotaCents: 2_000n, expiresAt: new Date(Date.now() + 86_400_000),
    },
  });

  // ⑧ 没起算:一行不写
  {
    await updateTenantConfig(tid, (cfg) => {
      cfg.loyalty = {
        referralRateLevels: 3,
        referralRateByCategory: { egame: [5000, 2000, 1000], live: [8000, 0, 0] },
        referralRateByVenue: { [kLive]: [3000, 3000, 0] },
        referralMinDepositCents: 2_000, referralMinTurnoverCents: 10_000,
        referralDailyCapCents: 7_000,
        referralMilestones: [{ invites: 1, rewardCents: 500 }], referralMilestoneWagering: 0,
      };
    });
    const r = await settleReferralDaily(tid, new Date());
    check('⑧ 没起算的租户:结算一行不写', r.rows === 0 && (await prisma.referralDailyEarning.count({ where: { tenantId: tid } })) === 0);
  }

  await updateTenantConfig(tid, (cfg) => {
    (cfg.loyalty as Record<string, unknown>).referralTurnoverSince = since.toISOString();
  });
  const tenant = await reload();

  // 第一次结算
  const first = await settleReferralDay(tenant, yesterday, since);
  check('结算有产出', first.referrers >= 2, `referrers=${first.referrers} rows=${first.rows}`);

  // ① P1 一级:电子净 $8,000 × $50/万 = $40;真人按场馆单独行 $30/万 × $5,000 = $15
  const p1 = await rowsOf(tid, P1.id);
  const p1Egame = p1.find((r) => r.refereeId === R1.id && r.venueKey === kEgame)!;
  const p1Live = p1.find((r) => r.refereeId === R1.id && r.venueKey === kLive)!;
  check('① 结算前退款按原注那天扣减:电子有效投注 = $8,000', p1Egame?.turnoverCents === 800_000n, String(p1Egame?.turnoverCents));
  check('① 场馆单独行整行盖过大类:真人一级按 $30/万', p1Live?.baseCents === 1_500n, String(p1Live?.baseCents));
  check('① 大类比例:电子一级原价 $40', p1Egame?.baseCents === 4_000n, String(p1Egame?.baseCents));

  // ② R2 未达门槛
  const p1R2 = p1.filter((r) => r.refereeId === R2.id);
  check('② 未达有效门槛:行照写、金额 0、原因 not_effective', p1R2.length === 1 && p1R2[0].amountCents === 0n && p1R2[0].zeroReason === 'not_effective');

  // ⑤ 封顶 + 加成:原价 $55,加成价 $110 → 封顶 $70 → 想要额外 $15,额度 $20 → 实扣 $15 → 入账 $70
  const p1Total = p1.reduce((s, r) => s + r.amountCents, 0n);
  check('⑤ 封顶 + 加成:入账 = 封顶 $70', p1Total === 7_000n, String(p1Total));
  const boost = await prisma.promoRateBoost.findFirstOrThrow({ where: { tenantId: tid, userId: P1.id } });
  check('⑤ 加成只扣封顶后的差额 $15', boost.usedCents === 1_500n, String(boost.usedCents));
  check('⑤ 每行 amount ≥ base', p1.every((r) => r.amountCents >= r.baseCents));

  // ③ P2 停用
  const p2 = await rowsOf(tid, P2.id);
  // P2 名下 3 行:R1 两个场馆(推广人停用)+ R2 那一行(R2 的链也经过 P2)。原因有先后:下线无效先于推广人停用。
  const p2R1 = p2.filter((r) => r.refereeId === R1.id);
  const p2R2 = p2.filter((r) => r.refereeId === R2.id);
  check('③ 推广人停用:这一级各行 0', p2.length === 3 && p2.every((r) => r.amountCents === 0n), `rows=${p2.length}`);
  check('③ 有效下线的行原因 referrer_inactive', p2R1.length === 2 && p2R1.every((r) => r.zeroReason === 'referrer_inactive'));
  check('③ 无效下线的行原因仍是 not_effective(先判下线)', p2R2.length === 1 && p2R2[0].zeroReason === 'not_effective');
  check('③ 停用那一级没有入账', (await pendingOf(tid, P2.id)) === 0n);

  // ④ P3 三级:电子 $8,000 × $10/万 = $8;真人场馆单独行第 3 级 0 → no_rate
  const p3 = await rowsOf(tid, P3.id);
  const p3Egame = p3.find((r) => r.venueKey === kEgame);
  const p3Live = p3.find((r) => r.venueKey === kLive);
  check('④ 三级电子 $8', p3Egame?.amountCents === 800n, String(p3Egame?.amountCents));
  check('④ 场馆单独行第 3 级填 0 → no_rate', p3Live?.amountCents === 0n && p3Live?.zeroReason === 'no_rate');

  // ⑥ 入账
  check('⑥ P1 待领 = 行合计 $70', (await pendingOf(tid, P1.id)) === 7_000n);
  check('⑥ P3 待领 = $8', (await pendingOf(tid, P3.id)) === 800n);
  const journals = await prisma.journalEntry.findMany({
    where: { tenantId: tid, metadata: { path: ['reason'], equals: 'referral_commission' } },
    include: { postings: true },
  });
  check('⑥ 一个推广人一天一笔凭证', journals.length === 2, String(journals.length));
  check('⑥ 凭证借贷相抵', journals.every((j) => j.postings.reduce((s, p) => s + p.amount, 0n) === 0n));

  // ⑧ 起算前的下注不计:P4 一行都没有
  check('⑧ 起算时刻之前的下注不计佣', (await prisma.referralDailyEarning.count({ where: { tenantId: tid, referrerId: P4.id } })) === 0);

  // ⑦ 幂等:重跑 + 并发两路
  {
    const before = await prisma.referralDailyEarning.count({ where: { tenantId: tid } });
    const again = await settleReferralDay(tenant, yesterday, since);
    await Promise.all([settleReferralDay(tenant, yesterday, since), settleReferralDay(tenant, yesterday, since)]);
    const after = await prisma.referralDailyEarning.count({ where: { tenantId: tid } });
    check('⑦ 重跑:没有新写的推广人', again.referrers === 0);
    check('⑦ 重跑 + 并发:行数不变', before === after, `${before} → ${after}`);
    check('⑦ 重跑 + 并发:待领不变', (await pendingOf(tid, P1.id)) === 7_000n && (await pendingOf(tid, P3.id)) === 800n);
  }

  // ⑨ 里程碑:R1 满足 X 与 Y、R2 不满足 → P1 邀 1 人达标,发一次 $5;P4 的下线没有一级行 → 不达标
  {
    const awards = await prisma.referralMilestoneAward.findMany({ where: { tenantId: tid } });
    check('⑨ 结算后顺手发里程碑:P1 达标一次', awards.length === 1 && awards[0].userId === P1.id, JSON.stringify(awards.map((a) => a.userId)));
    await settleReferralDay(tenant, yesterday, since);
    check('⑨ 已发档位不重发', (await prisma.referralMilestoneAward.count({ where: { tenantId: tid } })) === 1);
  }

  // ⑩ 结算后到的退款:佣金不动,只计数
  {
    const out = await prisma.$transaction((tx) => reverseRoundEffects(tx, {
      tenantId: tid, userId: R1.id, reason: 'e2e_late_refund',
      wagering: { skip: 'E2E 只验推广那一样,这笔注没有推进打码' },
      vipXp: { skip: 'E2E 只验推广那一样,没有涨经验' },
      referral: { roundAnchors: [], dateKey: yesterday },
      rebate: { skip: 'E2E 只验推广那一样,这个租户没配返水' },
    }));
    check('⑩ 结算后到的退款:计入 referralLateAfterDailySettle', out.referralLateAfterDailySettle === 1);
    check('⑩ 佣金不追回', (await pendingOf(tid, P1.id)) === 7_000n);
    const none = await prisma.$transaction((tx) => reverseRoundEffects(tx, {
      tenantId: tid, userId: R2.id, reason: 'e2e_late_refund',
      wagering: { skip: 'E2E 只验推广那一样,这笔注没有推进打码' },
      vipXp: { skip: 'E2E 只验推广那一样,没有涨经验' },
      referral: { roundAnchors: [], dateKey: yesterday },
      rebate: { skip: 'E2E 只验推广那一样,这个租户没配返水' },
    }));
    check('⑩ 那天没给过佣金的下线(只有 0 金额行)不计数', none.referralLateAfterDailySettle === 0);
  }

  // ⑪ 起算过却没有级数:抛错,不静默当 0
  {
    const idle = await prisma.tenant.create({
      data: { slug: SLUG_IDLE, name: '推广按天佣金 E2E · 配置缺失', config: { loyalty: { referralTurnoverSince: since.toISOString() } } },
    });
    trackTenant(idle.id);
    let threw = false;
    try { await settleReferralDay(idle, yesterday, since); } catch { threw = true; }
    check('⑪ 起算过却没有级数 / 门槛 → 抛错(服务状况页记租户失败)', threw);
  }

  // ⑫ 终身封顶含旧逐局佣金:封顶 $10,旧逐局已付 $9 → 这一天应得 $10 只能入 $1
  {
    const cap = await prisma.tenant.create({
      data: {
        slug: SLUG_CAP, name: '推广按天佣金 E2E · 终身封顶含旧行',
        config: { loyalty: {
          referralRateLevels: 1, referralRateByCategory: { egame: [10_000] }, referralMinDepositCents: 0, referralMinTurnoverCents: 0,
          referralLifetimeCapCents: 1_000, referralTurnoverSince: since.toISOString(),
        } },
      },
    });
    trackTenant(cap.id);
    const kCap = await seedRebateVenue(cap.id, { categoryKey: 'egame', vendorKey: VENDOR });
    need((await venueOfGame(cap.id, G.egame, 'provider'))?.key === kCap, '⑫ 电子游戏归不到场馆');
    const CP = await prisma.user.create({ data: { tenantId: cap.id, username: `${SLUG_CAP}-p`, passwordHash: 'x'.repeat(60) } });
    const CR = await prisma.user.create({ data: { tenantId: cap.id, username: `${SLUG_CAP}-r`, passwordHash: 'x'.repeat(60), referredById: CP.id } });
    await prisma.referralEarning.create({ data: { tenantId: cap.id, referrerId: CP.id, refereeId: CR.id, currency: 'USD', amount: 900n, basisBps: 100 } });
    await bet(cap.id, CR.id, G.egame, 100_000n, at(13));
    const r = await settleReferralDay(await prisma.tenant.findUniqueOrThrow({ where: { id: cap.id } }), yesterday, since);
    check('⑫ 终身封顶把旧逐局佣金算进已付:应得 $10、封顶剩 $1 → 只入 $1', r.creditedCents === 100n, `入账 ${r.creditedCents}`);
  }

  assert.equal(failed, 0, '有用例失败,见上面的 ✗');
  console.log('推广按天佣金 E2E 全部通过');
}

runE2E(main, '推广按天佣金 E2E');
