// 亏损返现「同一笔现金在下一期净亏里只扣一次」真库 E2E(betting_test 专用)。
// X1 第二段(PRD `docs/prd/2026-12-19-cashback-double-deduct.md` §4 / §8,修法 A)。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 周期结算类活动(亏损返现 / 救援金 / 累计存款阶梯)的**现金档**在同一事务里写两行:
// `RewardGrant`(creditCash.grant)+ 占位 `BonusGrant`(COMPLETED / ruleId 非空 / sourceType='cashback',
// #231 的跨路径锚)。净亏的 ②a(活动现金)与 ②b(活动锁定奖金)曾各命中一行 → 同一笔现金扣两次 →
// 下一期返现少发(实测 7% × 3500 = 245),零报错、账本平。
//
// 既有 `e2e-promo-basis-scope.ts` ⑤ 没抓到它,因为那里的奖金行是**手造**的(sourceType='promo'),
// 占位行从没进过夹具。所以这里的发放**一律经真实入口** `runSweepExecutorForTenant`,不手造发放行。
//
// ── 量法 ──────────────────────────────────────────────────────────────────
// 扣减**只从 `netLossByUser` 的返回值反推**(发放前那次返回值 − 发放后那次返回值),
// 测试里**不自己算 ②a / ②b** —— 自己算就成了「守卫与被验对象同源」。
// 对照组(锁定奖金 10%)与实验组(现金 7%)金额不同(5000 / 3500),被扣几倍能直接读出来。
//
// ── 时钟 ──────────────────────────────────────────────────────────────────
// P1 = 执行器在「此刻」结算的那一期(上一个自然周);P2 = 此刻所在的那一周。发放行的 createdAt 是真实
// 此刻,所以落在 P2 —— 下一期(P2)净亏里扣它。「下一期真结算」把执行器的此刻拨到 +7 天。
// 跑的过程中若恰好跨过周界,发放行会掉出 P2:开头与发放后各有一条自检,失败时直接说是夹具跨了周界。
//
// 运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-cashback-single-deduct.ts

import { prisma } from '../src/lib/prisma';
import { netLossByUser } from '../src/lib/cashback';
import { previousPeriodTz } from '../src/lib/cashbackPeriods';
import { contentHashOf } from '../src/lib/promoRules';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup, countTenantRows } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** 夹具租户 config 为空 → `reportTzOf` 回落 480;执行器切窗口用的也是它。两处必须同值。 */
const FIXTURE_TZ = 480;
const H = 3_600_000;

let failed = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failed++; process.exitCode = 1; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
/** 前置条件不成立时后面的断言没有意义 —— 直接中止(runE2E 照样清夹具)。 */
function must(label: string, cond: boolean, extra = ''): asserts cond {
  if (!cond) throw new Error(`前置条件不成立:${label}${extra ? ` — ${extra}` : ''}`);
  console.log(`· ${label}${extra ? ` — ${extra}` : ''}`);
}

const sweepSpec = (cash: boolean, percent: number) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [cash
    ? { type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent, capCents: '1000000' }, params: {} }
    : { type: 'grantLockedBonus', amount: { kind: 'percentOf', of: 'event.usdCents', percent, capCents: '1000000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  // 周期结算不许设 limits.perUser(见 e2e-promo-sweep-executor.ts 的说明)。
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

async function main() {
  const now = new Date();
  const P1 = previousPeriodTz('WEEKLY', now, FIXTURE_TZ);
  const nextNow = new Date(now.getTime() + 7 * 24 * H);
  const P2 = previousPeriodTz('WEEKLY', nextNow, FIXTURE_TZ);
  must('时钟自检:P2 紧接 P1,且此刻落在 P2 里(发放行的 createdAt 会落进 P2)',
    P2.start.getTime() === P1.end.getTime() && now >= P2.start && now < P2.end,
    `P1=${P1.key} P2=${P2.key} now=${now.toISOString()}`);

  const slug = `e2e-cb1-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  // 回查残留:先登记 → 最后跑(runCleanups 后登记的先跑),在租户被清掉之后数一遍。
  let tenantId = '';
  onCleanup('回查夹具残留', async () => {
    if (!tenantId) return;
    const left = (await countTenantRows([tenantId])).filter((r) => r.count > 0);
    const tenantRow = await prisma.tenant.count({ where: { id: tenantId } });
    console.log(`回查:租户 ${slug} 残留 ${left.length} 张表有行、租户行 ${tenantRow} 条${left.length ? `(${left.map((r) => `${r.model}=${r.count}`).join(', ')})` : ''}`);
    if (left.length > 0 || tenantRow > 0) process.exitCode = 1;
  });
  const t = await prisma.tenant.create({ data: { slug, name: 'Cashback single deduct', config: {} } });
  tenantId = t.id;
  trackTenant(t.id);

  const mkUser = (n: string) => prisma.user.create({ data: { tenantId: t.id, username: `${slug}-${n}`, passwordHash: 'x'.repeat(60) } });
  const mkRound = (userId: string, bet: bigint, payout: bigint, at: Date) => prisma.gameRound.create({ data: {
    tenantId: t.id, userId, game: 'dice', currency: 'USD', betAmount: bet, payoutAmount: payout,
    serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: at,
  } });

  // 主玩家:P1 净亏 50000(两组发放的基数),P2 毛净亏 100000(被扣的那一期)。
  const me = await mkUser('me');
  await mkRound(me.id, 60_000n, 10_000n, new Date(P1.start.getTime() + 12 * H));
  await mkRound(me.id, 100_000n, 0n, new Date(P2.start.getTime() + 1 * H));
  // 边界玩家:**只在 P2 有亏损**(P1 没有 → 不进本期发放人群,不会被执行器发钱),各挂一种奖金行。
  const uNull = await mkUser('null');     // sourceType 为空的 ACTIVE 活动锁定奖金 → 该扣
  const uDone = await mkUser('done');     // 已打完码(COMPLETED)的活动锁定奖金 → 该扣
  const uManual = await mkUser('manual'); // 人工调额(ruleId 为空)的现金 + 锁定 → 不扣
  const uVoid = await mkUser('void');     // 活动锁定奖金但 EXPIRED / CANCELLED → 不扣
  for (const u of [uNull, uDone, uManual, uVoid]) await mkRound(u.id, 10_000n, 0n, new Date(P2.start.getTime() + 1 * H));

  // 原生规则(sourceCampaignId=null,退役后的常态)· 规则档预算配成无限额(budgetCents=null = 已配置)。
  const mkRule = async (name: string, cash: boolean, percent: number, status: 'ACTIVE' | 'PAUSED') => {
    const spec = sweepSpec(cash, percent);
    const rule = await prisma.promoRule.create({ data: {
      tenantId: t.id, spec, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(spec), source: 'OPERATOR',
      status, priority: 100, minEventVersion: 1, sourceCampaignId: null, displayName: name, visible: false,
    } });
    await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
    return rule;
  };
  const ctl = await mkRule('对照 · 锁定奖金 10%', false, 10, 'ACTIVE');
  const exp = await mkRule('实验 · 现金 7%', true, 7, 'PAUSED');

  const p2Loss = () => netLossByUser(t.id, P2.start, P2.end);
  const fmt = (m: Map<string, bigint>, id: string) => String(m.get(id) ?? 0n);

  // ── 基线:发放之前 ────────────────────────────────────────────────────
  const b0 = await p2Loss();
  must('基线:主玩家 P2 净亏 = 毛额 100000(还没有任何发放)', b0.get(me.id) === 100_000n, fmt(b0, me.id));

  // ── 对照组:锁定奖金档经真实入口发一期 ──────────────────────────────────
  const sCtl = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sCtl);
  must('对照组:执行器发出 1 笔', sCtl.granted === 1 && sCtl.failed === 0, `granted=${sCtl.granted} failed=${sCtl.failed} firstError=${sCtl.firstError ?? '-'}`);
  const ctlGrant = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: t.id, ruleId: ctl.id, userId: me.id } });
  must('对照组:发的是锁定奖金 5000(P1 净亏 50000 × 10%)', ctlGrant.primitive === 'grantLockedBonus' && ctlGrant.amountCents === 5_000n,
    `${ctlGrant.primitive} ${ctlGrant.amountCents}`);
  const b1 = await p2Loss();
  const dedCtl = b0.get(me.id)! - b1.get(me.id)!;
  check('对照组(锁定奖金):下一期净亏扣减 = 发放额(1 倍)', dedCtl === ctlGrant.amountCents,
    `发放 ${ctlGrant.amountCents} · 扣减 ${dedCtl}${dedCtl === 2n * ctlGrant.amountCents ? '(被扣 2 倍)' : ''}`);

  // ── 实验组:暂停对照规则,现金档经真实入口发同一期 ──────────────────────
  await prisma.promoRule.update({ where: { id: ctl.id }, data: { status: 'PAUSED' } });
  await prisma.promoRule.update({ where: { id: exp.id }, data: { status: 'ACTIVE' } });
  const sExp = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sExp);
  must('实验组:执行器发出 1 笔', sExp.granted === 1 && sExp.failed === 0, `granted=${sExp.granted} failed=${sExp.failed} firstError=${sExp.firstError ?? '-'}`);
  const expGrant = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: t.id, ruleId: exp.id, userId: me.id } });
  must('实验组:发的是现金 3500(P1 净亏 50000 × 7%)', expGrant.primitive === 'creditCash.grant' && expGrant.amountCents === 3_500n,
    `${expGrant.primitive} ${expGrant.amountCents}`);
  // 陷阱真的在夹具里:同一笔现金另有一条占位 BonusGrant(没有它,这条用例证明不了任何事)。
  const anchor = await prisma.bonusGrant.findFirst({ where: { tenantId: t.id, userId: me.id, ruleId: exp.id } });
  must('实验组:占位 BonusGrant 在库里(COMPLETED / ruleId 非空 / sourceType=cashback / 同额)',
    anchor !== null && anchor.status === 'COMPLETED' && anchor.sourceType === 'cashback' && anchor.amountCents === expGrant.amountCents,
    anchor ? `${anchor.status} ${anchor.sourceType} ${anchor.amountCents}` : '没有');
  must('时钟自检:两组发放行都落在 P2 里(没跨周界)',
    [ctlGrant.createdAt, expGrant.createdAt, anchor.createdAt].every((d) => d >= P2.start && d < P2.end),
    [ctlGrant.createdAt, expGrant.createdAt, anchor.createdAt].map((d) => d.toISOString()).join(' / '));
  const b2 = await p2Loss();
  const dedExp = b1.get(me.id)! - b2.get(me.id)!;
  check('实验组(现金):下一期净亏扣减 = 发放额(1 倍)', dedExp === expGrant.amountCents,
    `发放 ${expGrant.amountCents} · 扣减 ${dedExp}${dedExp === 2n * expGrant.amountCents ? ' —— 实验组被扣 2 倍(现金档占位行被 ②b 又扣了一次)' : ''}`);

  // ── 重试:同一期再跑一次执行器,零新增、扣减不变 ─────────────────────────
  const sRe = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sRe);
  const b3 = await p2Loss();
  check('重试:同期重跑零新增(deduped=1),扣减不变', sRe.granted === 0 && sRe.deduped === 1 && b3.get(me.id) === b2.get(me.id),
    `granted=${sRe.granted} deduped=${sRe.deduped} · ${fmt(b2, me.id)} → ${fmt(b3, me.id)}`);

  // ── 边界(PRD §4):逐人挂一种奖金行,扣减同样从返回值反推 ─────────────────
  const inP2 = new Date(P2.start.getTime() + 2 * H);
  const exp7 = new Date(P2.end.getTime() + 7 * 24 * H);
  await prisma.bonusGrant.createMany({ data: [
    { tenantId: t.id, userId: uNull.id, currency: 'USD', amountCents: 700n, wageringRequiredCents: 2_100n, status: 'ACTIVE', sourceType: null, ruleId: ctl.id, expiresAt: exp7, createdAt: inP2 },
    { tenantId: t.id, userId: uDone.id, currency: 'USD', amountCents: 600n, wageringRequiredCents: 1_800n, wageringProgressCents: 1_800n, convertedCents: 600n, status: 'COMPLETED', sourceType: 'promo', ruleId: ctl.id, expiresAt: exp7, completedAt: inP2, createdAt: inP2 },
    { tenantId: t.id, userId: uManual.id, currency: 'USD', amountCents: 400n, wageringRequiredCents: 1_200n, status: 'ACTIVE', sourceType: 'manual', ruleId: null, expiresAt: exp7, createdAt: inP2 },
    { tenantId: t.id, userId: uVoid.id, currency: 'USD', amountCents: 300n, wageringRequiredCents: 900n, status: 'EXPIRED', sourceType: 'promo', ruleId: ctl.id, expiresAt: inP2, createdAt: inP2 },
    { tenantId: t.id, userId: uVoid.id, currency: 'USD', amountCents: 200n, wageringRequiredCents: 600n, status: 'CANCELLED', sourceType: 'promo', ruleId: ctl.id, expiresAt: exp7, createdAt: inP2 },
  ] });
  await prisma.rewardGrant.create({ data: {
    tenantId: t.id, userId: uManual.id, idempotencyKey: `${slug}-manual`, primitive: 'creditCash.grant',
    amountCents: 500n, currency: 'USD', sourceType: 'manual', ruleId: null, createdAt: inP2,
  } });
  const b4 = await p2Loss();
  const ded = (id: string) => b3.get(id)! - b4.get(id)!;
  check('边界:sourceType 为空的 ACTIVE 活动锁定奖金仍被扣(防 `<> \'cashback\'` 把空值一起排除)', ded(uNull.id) === 700n,
    `发放 700 · 扣减 ${ded(uNull.id)}`);
  check('边界:已打完码(COMPLETED)的真活动锁定奖金仍被扣(只排除占位行,不是排除所有 COMPLETED)', ded(uDone.id) === 600n,
    `发放 600 · 扣减 ${ded(uDone.id)}`);
  check('边界:人工调额(ruleId 为空,现金 500 + 锁定 400)不扣', ded(uManual.id) === 0n, `扣减 ${ded(uManual.id)}`);
  check('边界:已作废(EXPIRED 300 / CANCELLED 200)的活动锁定奖金不扣', ded(uVoid.id) === 0n, `扣减 ${ded(uVoid.id)}`);
  check('边界行只落在各自身上(主玩家的净亏一分没变)', b4.get(me.id) === b3.get(me.id), `${fmt(b3, me.id)} → ${fmt(b4, me.id)}`);

  // ── 下一期真结算:执行器此刻拨到 +7 天,结算 P2 ──────────────────────────
  const sNext = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, nextNow, sNext);
  const paid = await prisma.rewardGrant.findFirst({
    where: { tenantId: t.id, ruleId: exp.id, userId: me.id, idempotencyKey: `promo:${exp.id}:${P2.key}:${me.id}` },
  });
  // 「只扣一次」的金额:P2 毛额(基线返回值)减去两组**各自的发放额一次**,再按实验规则的 7% 算。
  const onceBasis = b0.get(me.id)! - ctlGrant.amountCents - expGrant.amountCents;
  const onceAmount = onceBasis * 7n / 100n;
  check('下一期真结算:实验组实发 = 只扣一次算出的金额(91500 × 7% = 6405)',
    paid !== null && paid.amountCents === onceAmount && onceAmount === 6_405n,
    `实发 ${paid?.amountCents ?? '没发'} · 只扣一次应为 ${onceAmount}${paid && paid.amountCents === (onceBasis - expGrant.amountCents) * 7n / 100n ? ' —— 少发,等于实验组被扣 2 倍' : ''}`);
  check('下一期真结算:实发基数与 netLossByUser 返回值一致(结算与预估同一个口径)',
    paid !== null && (paid.sourceMeta as { eventInput?: { basisCents?: string } } | null)?.eventInput?.basisCents === String(b4.get(me.id)),
    `sourceMeta.basisCents=${(paid?.sourceMeta as { eventInput?: { basisCents?: string } } | null)?.eventInput?.basisCents ?? '-'} · 返回值 ${fmt(b4, me.id)}`);

  // ── 账本:只读聚合的修复不碰账本,既有「和 = 0」不退化 ─────────────────
  const post = await prisma.posting.aggregate({ where: { journalEntry: { tenantId: t.id } }, _sum: { amount: true } });
  check('账本借贷相抵(postings 和 = 0)', (post._sum.amount ?? 0n) === 0n, String(post._sum.amount ?? 0n));

  console.log(failed ? `\n亏损返现只扣一次 E2E:${failed} 条失败\n` : '\n亏损返现只扣一次 E2E:全部通过\n');
}

runE2E(main, '亏损返现只扣一次 E2E');
