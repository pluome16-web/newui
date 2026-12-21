// 玩家画像「奖金完成率 / 拿奖后复充」不把周期结算现金的占位行当锁定奖金 —— 真库 E2E(betting_test 专用)。
// X3(任务卡 `docs/campaigns/2026-12-19-new-ui-v2/task-X3-画像奖金指标排除现金返现占位行.md`;口径同 X2 / D-688)。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 周期结算类活动的**现金档**每发一笔现金,同一事务里另写一行占位 `BonusGrant`(sourceType='cashback'、
// COMPLETED、ruleId 非空,#231 的幂等锚)。画像 `bonusMetrics` 曾把它算成「一笔打完码的锁定奖金」:
//   ① 小样本门槛(终态 < 3 笔 = 数据不足)被占位行凑过去,整条「奖金健康」轴出分;
//   ② 完成率被抬高;③ 复充分母多出占位行。
// 「奖金完成率」可被租户配进价值轴 → 价值档 → 活动圈人条件,所以它间接影响发钱。
//
// 夹具:一个玩家,经**真实入口** `runSweepExecutorForTenant` 领两期现金返现(两条现金档规则各一笔 → 两行占位),
// 外加手造的普通锁定奖金(sourceType 为空 / 'promo',防排除写成 `<> 'cashback'` 把空值一起排掉)。
// 普通奖金发在 30 天前、29 天前有一笔到账充值(命中复充);占位行发在「此刻」、其后无充值。
// 评估时点取「此刻 + 20 天」,让占位行也落进复充分母的 14 天删失线之内 —— 否则 ③ 测不到任何东西。
//
// 断言按落点分开(纪律 ②⁷):① 门槛 · ② 完成率(两条落在完成率查询)· ③ 复充(落在复充查询)。
//
// 运行:node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-profile-cashback-placeholder.ts

import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { loadMetricValues } from '../src/lib/profileMetrics';
import { getProfile360 } from '../src/lib/profile360';
import { DEFAULT_PROFILE_CONFIG } from '../src/lib/profileConfig';
import type { MetricValue } from '../src/lib/profileMetricDefs';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup, countTenantRows } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const H = 3_600_000;
const DAY = 24 * H;
const BUG = ' —— 占位行被算成锁定奖金';
/** 普通锁定奖金被一起排除(判别写成 `<> 'cashback'`、漏了 sourceType 为空)时的形态:有普通终态奖金却读成无数据 / 样本不足。 */
const DROPPED = ' —— 普通锁定奖金被一起排除了(判别漏了 sourceType 为空)';

let failed = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failed++; process.exitCode = 1; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
function must(label: string, cond: boolean, extra = ''): asserts cond {
  if (!cond) throw new Error(`前置条件不成立:${label}${extra ? ` — ${extra}` : ''}`);
  console.log(`· ${label}${extra ? ` — ${extra}` : ''}`);
}
const show = (v: MetricValue | undefined) => (v === undefined ? '无' : JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${x}n` : x)));

const cashSweepSpec = (percent: number) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent, capCents: '1000000' }, params: {} }],
  // 周期结算不许设 limits.perUser(见 e2e-promo-sweep-executor.ts 的说明)。
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

// loadMetricValues 返回 uid →(metric:window → value)。
const REFS = [
  { metric: 'bonusCompletion' as const, window: 'lifetime' as const },
  { metric: 'bonusRedeposit' as const, window: 'lifetime' as const },
];

async function main() {
  const now = new Date();
  const evalAt = new Date(now.getTime() + 20 * DAY);
  const slug = `e2e-x3-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenantIds: string[] = [];
  onCleanup('回查夹具残留', async () => {
    if (tenantIds.length === 0) return;
    const left = (await countTenantRows(tenantIds)).filter((r) => r.count > 0);
    const tenantRows = await prisma.tenant.count({ where: { id: { in: tenantIds } } });
    console.log(`回查:租户 ${slug}(${tenantIds.length} 个)残留 ${left.length} 张表有行、租户行 ${tenantRows} 条${left.length ? `(${left.map((r) => `${r.model}=${r.count}`).join(', ')})` : ''}`);
    if (left.length > 0 || tenantRows > 0) process.exitCode = 1;
  });
  const t = await prisma.tenant.create({ data: { slug, name: 'Profile cashback placeholder', config: {} } });
  tenantIds.push(t.id);
  trackTenant(t.id);
  const other = await prisma.tenant.create({ data: { slug: `${slug}-other`, name: 'Profile cashback other tenant', config: {} } });
  tenantIds.push(other.id);
  trackTenant(other.id);

  const me = await prisma.user.create({ data: { tenantId: t.id, username: `${slug}-me`, passwordHash: 'x'.repeat(60), createdAt: new Date(now.getTime() - 60 * DAY) } });
  // 上一个自然周里净亏 50000(现金返现的基数)。
  await prisma.gameRound.create({ data: {
    tenantId: t.id, userId: me.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n,
    serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: new Date(now.getTime() - 7 * DAY),
  } });

  // ── 两条现金档规则,各经真实入口发一期 → 两行占位 BonusGrant ─────────────────
  const mkRule = async (name: string, percent: number, status: 'ACTIVE' | 'PAUSED') => {
    const spec = cashSweepSpec(percent);
    const rule = await prisma.promoRule.create({ data: {
      tenantId: t.id, spec, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(spec), source: 'OPERATOR',
      status, priority: 100, minEventVersion: 1, sourceCampaignId: null, displayName: name, visible: false,
    } });
    await prisma.rewardBudget.create({ data: { tenantId: t.id, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
    return rule;
  };
  const r1 = await mkRule('现金返现 7%', 7, 'ACTIVE');
  const r2 = await mkRule('救援金 5%', 5, 'PAUSED');
  const s1 = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, s1);
  must('第一条现金规则:执行器发出 1 笔', s1.granted === 1 && s1.failed === 0, `granted=${s1.granted} failed=${s1.failed} firstError=${s1.firstError ?? '-'}`);
  await prisma.promoRule.update({ where: { id: r1.id }, data: { status: 'PAUSED' } });
  await prisma.promoRule.update({ where: { id: r2.id }, data: { status: 'ACTIVE' } });
  const s2 = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, s2);
  must('第二条现金规则:执行器发出 1 笔', s2.granted === 1 && s2.failed === 0, `granted=${s2.granted} failed=${s2.failed} firstError=${s2.firstError ?? '-'}`);
  const cash = await prisma.rewardGrant.count({ where: { tenantId: t.id, userId: me.id, primitive: 'creditCash.grant' } });
  const anchors = await prisma.bonusGrant.findMany({ where: { tenantId: t.id, userId: me.id, ruleId: { in: [r1.id, r2.id] } } });
  // 陷阱真的在夹具里:没有占位行,这条用例证明不了任何事。
  must('夹具:两笔现金 + 两行占位 BonusGrant(COMPLETED / sourceType=cashback)',
    cash === 2 && anchors.length === 2 && anchors.every((a) => a.status === 'COMPLETED' && a.sourceType === 'cashback'),
    `现金 ${cash} 笔 · 占位 ${anchors.map((a) => `${a.status}/${a.sourceType}`).join(',') || '无'}`);

  // ── 普通锁定奖金:2 笔终态(1 完成 1 过期),sourceType 为空,发在 30 天前;29 天前一笔到账充值 ──
  const t30 = new Date(now.getTime() - 30 * DAY);
  const t29 = new Date(now.getTime() - 29 * DAY);
  await prisma.bonusGrant.createMany({ data: [
    { tenantId: t.id, userId: me.id, currency: 'USD', amountCents: 1_000n, wageringRequiredCents: 3_000n, wageringProgressCents: 3_000n, convertedCents: 1_000n, status: 'COMPLETED', sourceType: null, expiresAt: now, completedAt: t29, createdAt: t30 },
    { tenantId: t.id, userId: me.id, currency: 'USD', amountCents: 1_000n, wageringRequiredCents: 3_000n, status: 'EXPIRED', sourceType: null, expiresAt: t29, createdAt: t30 },
  ] });
  await prisma.depositOrder.create({ data: {
    tenantId: t.id, userId: me.id, method: 'FIAT', channel: 'e2e-x3', status: 'CREDITED', requestedCurrency: 'USD', requestedAmount: '100',
    creditedUsdCents: 10_000n, createdAt: t29,
  } });

  // ══ ① 2 笔普通终态 + 2 行占位:仍是「数据不足」═══════════════════════════════
  const v1 = (await loadMetricValues(t.id, [me.id], REFS, DEFAULT_PROFILE_CONFIG, evalAt)).get(me.id)?.get('bonusCompletion:lifetime');
  const p1 = await getProfile360(t, me.id, evalAt);
  const axis1 = p1?.axes.find((a) => a.dimension === 'bonusHealth');
  check('① 门槛:普通终态奖金只有 2 笔 → 奖金完成率与「奖金健康」轴都是数据不足(占位行不帮他过门槛)',
    v1 !== undefined && 'insufficient' in v1 && axis1?.state === 'insufficient',
    `完成率 ${show(v1)} · 轴 ${axis1?.state ?? '无'}/${axis1?.score ?? '-'}${v1 && 'v' in v1 ? BUG : ''}${v1 && 'noData' in v1 ? DROPPED : ''}`);

  // ══ 再补 1 笔普通终态奖金(sourceType='promo',完成)═════════════════════════
  await prisma.bonusGrant.create({ data: {
    tenantId: t.id, userId: me.id, currency: 'USD', amountCents: 1_000n, wageringRequiredCents: 3_000n, wageringProgressCents: 3_000n,
    convertedCents: 1_000n, status: 'COMPLETED', sourceType: 'promo', expiresAt: now, completedAt: t29, createdAt: t30,
  } });
  const vals = await loadMetricValues(t.id, [me.id], REFS, DEFAULT_PROFILE_CONFIG, evalAt);
  const comp = vals.get(me.id)?.get('bonusCompletion:lifetime');
  const redep = vals.get(me.id)?.get('bonusRedeposit:lifetime');
  // 只按普通奖金:完成 2 / 终态 3 = 6666 bps;把两行占位算进去 = 4 / 5 = 8000。
  check('② 完成率 = 只按普通锁定奖金算的值(2/3 = 6666 bps)',
    comp !== undefined && 'v' in comp && comp.v === 6666,
    `完成率 ${show(comp)}(应为 6666)${comp && 'v' in comp && comp.v === 8000 ? BUG : ''}${comp && !('v' in comp) ? DROPPED : ''}`);
  // 只按普通奖金:3 笔都在 29 天前命中充值 → 3/3 = 10000;占位行进分母 = 3/5 = 6000。
  check('③ 复充分母不含占位行(3/3 = 10000 bps)',
    redep !== undefined && 'v' in redep && redep.v === 10000,
    `复充 ${show(redep)}(应为 10000)${redep && 'v' in redep && redep.v === 6000 ? `${BUG}(进了复充分母)` : ''}${redep && !('v' in redep) ? DROPPED : ''}`);

  // ══ 别的租户:拿本租户的玩家 id 查,一笔都查不到 ════════════════════════════
  const ov = (await loadMetricValues(other.id, [me.id], REFS, DEFAULT_PROFILE_CONFIG, evalAt)).get(me.id)?.get('bonusCompletion:lifetime');
  check('别的租户:拿本租户玩家 id 查完成率 → 无数据', ov !== undefined && 'noData' in ov, show(ov));
  check('别的租户:画像 360 查不到这个玩家', (await getProfile360(other, me.id, evalAt)) === null);

  console.log(failed ? `\n画像奖金指标排除现金占位行 E2E:${failed} 条失败\n` : '\n画像奖金指标排除现金占位行 E2E:全部通过\n');
}

runE2E(main, '画像奖金指标排除现金占位行 E2E');
