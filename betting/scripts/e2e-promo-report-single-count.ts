// 活动数据下钻 / 活动 ROI 报表「周期结算现金只计一次」真库 E2E(betting_test 专用)。
// X2(任务卡 `docs/campaigns/2026-12-19-new-ui-v2/task-X2-活动报表现金返现重复计.md`;口径 D-688 修法 A 的同一条判别)。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 周期结算类活动(亏损返现 / 救援金 / 累计存款阶梯)的**现金档**在同一事务里写两行:
// `RewardGrant`(creditCash.grant,真花出去的钱)+ 占位 `BonusGrant`(COMPLETED / ruleId 非空 /
// sourceType='cashback' / amount = converted = 发放额,#231 的跨路径幂等锚)。
// 两张报表曾把这两行各算一次:锁定侧(BonusGrant)一次、现金侧(RewardGrant)一次 ——
// 一笔 3500 的现金返现,这条活动的花费(已转真金 + 现金)显示成 7000(X1 复现 `verify/X1/repro.md` §5)。
// 口径(PO 定):`sourceType='cashback'` 的 BonusGrant 是占位锚,不是锁定奖金;花费只记在现金侧一次。
//
// 发放**一律经真实入口** `runSweepExecutorForTenant`(占位行只有真实入口才写得出来,手造的话证明不了任何事)。
// 对照:同一租户另一条锁定奖金档规则经真实入口发一笔(sourceType='promo'),外加一行 sourceType 为空的
// 活动锁定奖金(防排除写成 `<> 'cashback'` 把空值一起排掉)与一行 ruleId 为空的存量占位行(不补存量、不动)。
//
// 断言按落点分开(纪律 ②⁷):下钻两处(锁定聚合 / 锁定趋势)、ROI 两处(规则行 / 概览与趋势)各自一条,
// 证伪时拆哪一处就只红哪一处。
//
// 运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-promo-report-single-count.ts

import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { promoRuleStats } from '../src/lib/promoRuleStats';
import { campaignRoi } from '../src/lib/tenantReports';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup, countTenantRows } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const H = 3_600_000;
const DAY = 24 * H;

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
/** 花费被算成几倍:报给人看的那半句,让红的时候一眼读出是不是本缺陷的形态。 */
const times = (got: bigint, want: bigint) => (want > 0n && got === 2n * want ? ' —— 花费被算成 2 倍(占位行在锁定侧又算了一次)' : '');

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
  const slug = `e2e-x2-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  // 回查残留:先登记 → 最后跑(runCleanups 后登记的先跑),在租户被清掉之后数一遍。
  const tenantIds: string[] = [];
  onCleanup('回查夹具残留', async () => {
    if (tenantIds.length === 0) return;
    const left = (await countTenantRows(tenantIds)).filter((r) => r.count > 0);
    const tenantRows = await prisma.tenant.count({ where: { id: { in: tenantIds } } });
    console.log(`回查:租户 ${slug}(${tenantIds.length} 个)残留 ${left.length} 张表有行、租户行 ${tenantRows} 条${left.length ? `(${left.map((r) => `${r.model}=${r.count}`).join(', ')})` : ''}`);
    if (left.length > 0 || tenantRows > 0) process.exitCode = 1;
  });
  const t = await prisma.tenant.create({ data: { slug, name: 'Promo report single count', config: {} } });
  tenantIds.push(t.id);
  trackTenant(t.id);
  // 别的租户:拿本租户的 ruleId 去查,必须查不到(下钻)/ 一行都不出现(ROI)。
  const other = await prisma.tenant.create({ data: { slug: `${slug}-other`, name: 'Promo report other tenant', config: {} } });
  tenantIds.push(other.id);
  trackTenant(other.id);

  const me = await prisma.user.create({ data: { tenantId: t.id, username: `${slug}-me`, passwordHash: 'x'.repeat(60) } });
  // 上一个自然周里净亏 50000(两条规则的基数)。执行器结算的是「此刻」的上一期,7 天前一定落在里面。
  await prisma.gameRound.create({ data: {
    tenantId: t.id, userId: me.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n,
    serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: new Date(now.getTime() - 7 * DAY),
  } });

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

  // ── 对照组:锁定奖金档经真实入口发一期 ──────────────────────────────────
  const sCtl = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sCtl);
  must('对照组:执行器发出 1 笔', sCtl.granted === 1 && sCtl.failed === 0, `granted=${sCtl.granted} failed=${sCtl.failed} firstError=${sCtl.firstError ?? '-'}`);
  const ctlGrant = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: t.id, ruleId: ctl.id, userId: me.id } });
  must('对照组:发的是锁定奖金 5000(净亏 50000 × 10%)', ctlGrant.primitive === 'grantLockedBonus' && ctlGrant.amountCents === 5_000n,
    `${ctlGrant.primitive} ${ctlGrant.amountCents}`);

  // ── 实验组:暂停对照规则,现金档经真实入口发同一期 ──────────────────────
  await prisma.promoRule.update({ where: { id: ctl.id }, data: { status: 'PAUSED' } });
  await prisma.promoRule.update({ where: { id: exp.id }, data: { status: 'ACTIVE' } });
  const sExp = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sExp);
  must('实验组:执行器发出 1 笔', sExp.granted === 1 && sExp.failed === 0, `granted=${sExp.granted} failed=${sExp.failed} firstError=${sExp.firstError ?? '-'}`);
  const expGrant = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: t.id, ruleId: exp.id, userId: me.id } });
  const CASH = expGrant.amountCents;
  must('实验组:发的是现金 3500(净亏 50000 × 7%)', expGrant.primitive === 'creditCash.grant' && CASH === 3_500n,
    `${expGrant.primitive} ${CASH}`);
  // 陷阱真的在夹具里:同一笔现金另有一条占位 BonusGrant(没有它,这条用例证明不了任何事)。
  const anchor = await prisma.bonusGrant.findFirst({ where: { tenantId: t.id, userId: me.id, ruleId: exp.id } });
  must('实验组:占位 BonusGrant 在库里(COMPLETED / sourceType=cashback / amount = converted = 发放额)',
    anchor !== null && anchor.status === 'COMPLETED' && anchor.sourceType === 'cashback'
      && anchor.amountCents === CASH && anchor.convertedCents === CASH,
    anchor ? `${anchor.status} ${anchor.sourceType} ${anchor.amountCents}/${anchor.convertedCents}` : '没有');

  // ── 重试:同一期再跑一次执行器,零新增(报表的数随后断言,重试不许改变它们)──
  const sRe = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sRe);
  must('重试:同期重跑零新增(deduped=1)', sRe.granted === 0 && sRe.deduped === 1, `granted=${sRe.granted} deduped=${sRe.deduped}`);

  // ── 对照行:sourceType 为空的活动锁定奖金(该计入)+ ruleId 为空的存量占位行(不补存量 → 照旧计入)──
  const exp7 = new Date(now.getTime() + 7 * DAY);
  await prisma.bonusGrant.createMany({ data: [
    { tenantId: t.id, userId: me.id, currency: 'USD', amountCents: 700n, wageringRequiredCents: 2_100n, status: 'ACTIVE', sourceType: null, ruleId: ctl.id, expiresAt: exp7 },
    { tenantId: t.id, userId: me.id, currency: 'USD', amountCents: 900n, wageringRequiredCents: 0n, convertedCents: 900n, status: 'COMPLETED', sourceType: 'cashback', ruleId: null, campaignId: null, expiresAt: now, completedAt: now },
  ] });
  const CTL_LOCKED = ctlGrant.amountCents + 700n;

  // ══ 活动数据下钻 ══════════════════════════════════════════════════════
  const dExp = await promoRuleStats(t.id, exp.id, { now });
  must('下钻:实验规则查得到', dExp !== null);
  const dExpSpend = dExp.locked.convertedCents + dExp.cash.amountCents;
  check('下钻·锁定聚合:现金那笔只计一次(花费 = 已转真金 + 现金 = 发放额,锁定侧 0 笔)',
    dExpSpend === CASH && dExp.locked.grants === 0 && dExp.locked.grantedCents === 0n && dExp.cash.amountCents === CASH,
    `花费 ${dExpSpend} · 锁定侧 ${dExp.locked.grants} 笔 名义 ${dExp.locked.grantedCents} 已转 ${dExp.locked.convertedCents} · 现金 ${dExp.cash.amountCents}${times(dExpSpend, CASH)}`);
  const trendLocked = dExp.trend.reduce((s, p) => s + p.lockedCents, 0n);
  const trendCash = dExp.trend.reduce((s, p) => s + p.cashCents, 0n);
  check('下钻·锁定趋势:现金那笔只出现在现金线上(锁定线 0)',
    trendLocked === 0n && trendCash === CASH,
    `锁定线合计 ${trendLocked} · 现金线合计 ${trendCash}${times(trendLocked + trendCash, CASH)}`);
  const dCtl = await promoRuleStats(t.id, ctl.id, { now });
  must('下钻:对照规则查得到', dCtl !== null);
  check('下钻·对照:锁定奖金照常计入锁定侧(含 sourceType 为空的那行)',
    dCtl.locked.grants === 2 && dCtl.locked.grantedCents === CTL_LOCKED,
    `锁定侧 ${dCtl.locked.grants} 笔 / ${dCtl.locked.grantedCents}(应为 2 笔 / ${CTL_LOCKED})`);
  check('下钻·别的租户:拿本租户的 ruleId 查不到(返回 null)', (await promoRuleStats(other.id, exp.id, { now })) === null);

  // ══ 活动 ROI 报表 ═════════════════════════════════════════════════════
  const roi = await campaignRoi(t.id, 7);
  const expRows = roi.campaigns.filter((c) => c.ruleId === exp.id);
  const expRow = expRows[0];
  const roiSpend = expRow ? expRow.convertedCents + expRow.cashCents : -1n;
  check('ROI·规则行:现金那笔只计一次(一行,已转真金 + 现金 = 发放额,名义发放 0)',
    expRows.length === 1 && roiSpend === CASH && expRow.grantedCents === 0n && expRow.cashCents === CASH,
    `${expRows.length} 行 · 花费 ${roiSpend} · 名义 ${expRow?.grantedCents ?? '-'} 已转 ${expRow?.convertedCents ?? '-'} 现金 ${expRow?.cashCents ?? '-'}${times(roiSpend, CASH)}`);
  const ctlRow = roi.campaigns.find((c) => c.ruleId === ctl.id);
  check('ROI·对照:锁定奖金那行照常计入(含 sourceType 为空的那行)',
    ctlRow !== undefined && ctlRow.grants === 2 && ctlRow.grantedCents === CTL_LOCKED,
    `${ctlRow ? `${ctlRow.grants} 笔 / ${ctlRow.grantedCents}` : '没有这一行'}(应为 2 笔 / ${CTL_LOCKED})`);
  const legacyRow = roi.campaigns.find((c) => c.ruleId === null && c.campaignId === null);
  check('ROI·存量:ruleId 为空的旧占位行照旧计入「非活动发放」(不补存量,本单不动它)',
    legacyRow !== undefined && legacyRow.grantedCents === 900n && legacyRow.convertedCents === 900n,
    legacyRow ? `名义 ${legacyRow.grantedCents} 已转 ${legacyRow.convertedCents}` : '没有这一行');
  const s = roi.summary;
  const trendSum = roi.trend.reduce((acc, d) => acc + d.grantedCents, 0n);
  const WANT_GRANTED = CTL_LOCKED + 900n;
  check('ROI·概览:名义发放合计不含现金占位行,且与发放趋势合计一致',
    s.grantedCents === WANT_GRANTED && s.cashCents === CASH && trendSum === WANT_GRANTED,
    `概览名义 ${s.grantedCents} · 趋势合计 ${trendSum}(应为 ${WANT_GRANTED})· 现金 ${s.cashCents}${s.grantedCents === WANT_GRANTED + CASH ? ' —— 花费被算成 2 倍(占位行进了名义发放)' : ''}`);
  const otherRoi = await campaignRoi(other.id, 7);
  check('ROI·别的租户:一行都不出现', otherRoi.campaigns.length === 0 && otherRoi.summary.cashCents === 0n,
    `${otherRoi.campaigns.length} 行 · 现金 ${otherRoi.summary.cashCents}`);

  console.log(failed ? `\n活动报表现金只计一次 E2E:${failed} 条失败\n` : '\n活动报表现金只计一次 E2E:全部通过\n');
}

runE2E(main, '活动报表现金只计一次 E2E');
