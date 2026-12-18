// 存量回填:给 v1 时代已发放、但没有 RewardGrant 幂等行的记录补键(T6 / #153)。
//
// 用法(**默认 dry-run,不写库**):
//   npx tsx scripts/rewards-backfill.ts --tenant <slug|id>
//   npx tsx scripts/rewards-backfill.ts --tenant <slug|id> --apply
//   npx tsx scripts/rewards-backfill.ts --all --apply          # 所有租户
//   npx tsx scripts/rewards-backfill.ts --orphans --apply      # 清理没有租户的孤儿行
//
// ── 这个脚本**不是**为了防重复发钱 ─────────────────────────────────────────
// 说清楚价值边界,免得后来人高估它:切 v2 后重放历史发放,**域内锚点本身就已经拦住了**
//   deposit → BonusGrant(campaignId, sourceRef) 唯一键 · cashback → settleCashback 的 dup 预检
//   referral → ReferralEarning 整轮判据 · vip → VipReward 唯一键 + 事务外快路径预查
//   milestone → ReferralMilestoneAward 唯一键 · checkin → lastCheckinAt 双判据
// 所以不回填也不会双花。回填真正买到的是三件事:
//   ① 消除「切换后重放历史单」撞域表唯一键的形态 —— deposit 那条会在事务内 P2002 → 整事务
//      ABORT 后被 campaigns.ts 的 catch 吞掉(钱安全,但正是 ADR-21 约束 1 禁止的形状);
//   ② 让 RewardGrant 成为**完整**的发放审计表,而不是"只有切换之后的";
//   ③ 把历史数据从「单锚点」变成「双独立锚点」—— 域表一旦被归档/裁剪(报表留存策略迟早会做),
//      单锚点就没了,那时历史期次可被重发。这一条才是真正的资金风险,只是尚未到来。
//
// ── 幂等 ────────────────────────────────────────────────────────────────
// 全部 createMany({skipDuplicates}),可反复跑。键的构造**必须与 src/lib/rewards.ts 的
// keys.* 完全一致** —— 不一致的后果不是报错,而是切换后重放**又插一条新键**(旧的对不上)。
// e2e-rewards-migration.ts 用「回填后重放不得新增 RewardGrant 行」来钉死这一点。

import type { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { keys } from '../src/lib/rewards';

type Row = {
  tenantId: string; userId: string; idempotencyKey: string; primitive: string;
  amountCents: bigint; currency: string; sourceType: string;
  sourceMeta: Prisma.InputJsonValue; createdAt: Date;
};

export interface BackfillReport { unit: string; found: number; inserted: number; note?: string }

/** 统一打标:回填行必须能被认出来、能被回滚、且**保留原始发生时间**
 *  (用 now() 会让整批看起来发生在迁移当天,任何按时间的口径都会被污染)。 */
function mark(from: string, srcId: string): Prisma.InputJsonObject {
  return { backfill: true, from, srcId };
}

async function insert(rows: Row[], apply: boolean): Promise<number> {
  if (!apply || rows.length === 0) return 0;
  let n = 0;
  // 分批,避免一次塞进上万行
  for (let i = 0; i < rows.length; i += 500) {
    const res = await prisma.rewardGrant.createMany({ data: rows.slice(i, i + 500), skipDuplicates: true });
    n += res.count;
  }
  return n;
}

// ── 单元 1:campaigns(充值送)+ cashback(返现)────────────────────────────
// 锚:BonusGrant。MANUAL **不回填** —— v1 的手动发放 sourceRef=null、本就没有 per-user
// 幂等(运营可给同一人重复发),硬造一个键等于凭空收紧既有行为。
async function unitCampaigns(tenantId: string, apply: boolean): Promise<BackfillReport[]> {
  const grants = await prisma.bonusGrant.findMany({
    where: { tenantId, sourceType: { in: ['deposit', 'cashback'] }, campaignId: { not: null }, sourceRef: { not: null } },
    select: { id: true, userId: true, campaignId: true, sourceType: true, sourceRef: true, amountCents: true, currency: true, createdAt: true },
  });
  const campIds = [...new Set(grants.map((g) => g.campaignId as string))];
  const camps = new Map(
    (await prisma.campaign.findMany({ where: { id: { in: campIds }, tenantId }, select: { id: true, payoutMode: true } }))
      .map((c) => [c.id, c.payoutMode]),
  );

  const dep: Row[] = [], cb: Row[] = [];
  for (const g of grants) {
    const campaignId = g.campaignId as string;
    if (!camps.has(campaignId)) continue; // 跨租户/已删活动,跳过
    const base = {
      tenantId, userId: g.userId, amountCents: g.amountCents, currency: g.currency,
      createdAt: g.createdAt,
    };
    if (g.sourceType === 'deposit') {
      dep.push({
        ...base, idempotencyKey: keys.deposit(campaignId, g.sourceRef as string),
        primitive: 'grantLockedBonus', sourceType: 'deposit', sourceMeta: mark('BonusGrant', g.id),
      });
    } else {
      // v1 的 sourceRef = `${periodKey}:${userId}`。periodKey 自身含冒号(`D:2026-07-01`),
      // 故按**尾部的 userId** 反切,不能 split(':')。
      const ref = g.sourceRef as string;
      const suffix = `:${g.userId}`;
      if (!ref.endsWith(suffix)) continue; // 形状不符,宁可漏也不要造错键
      const periodKey = ref.slice(0, -suffix.length);
      cb.push({
        ...base, idempotencyKey: keys.cashback(campaignId, g.userId, periodKey),
        // 返现的原语按活动的 payoutMode 分:BONUS → 锁定奖金;CASH → 直入余额
        // (CASH 在 v1/v2 都额外写一条假 BonusGrant,所以这里同样能扫到)。
        primitive: camps.get(campaignId) === 'BONUS' ? 'grantLockedBonus' : 'creditCash.grant',
        sourceType: 'cashback', sourceMeta: mark('BonusGrant', g.id),
      });
    }
  }
  return [
    { unit: 'campaigns:deposit', found: dep.length, inserted: await insert(dep, apply) },
    { unit: 'campaigns:cashback', found: cb.length, inserted: await insert(cb, apply) },
    { unit: 'campaigns:manual', found: 0, inserted: 0, note: 'v1 无 per-user 幂等(sourceRef=null),不回填' },
  ];
}

// ── 单元 3:referral 计提 + 里程碑 ─────────────────────────────────────────
async function unitReferral(tenantId: string, apply: boolean): Promise<BackfillReport[]> {
  const earns = await prisma.referralEarning.findMany({
    where: { tenantId, roundId: { not: null } },
    select: { id: true, referrerId: true, refereeId: true, roundId: true, level: true, amount: true, currency: true, basisBps: true, createdAt: true },
  });
  const accrual: Row[] = earns.map((e) => ({
    tenantId, userId: e.referrerId, idempotencyKey: keys.referral(e.roundId as string, e.level),
    primitive: 'accrueClaimable', amountCents: e.amount, currency: e.currency, sourceType: 'referral',
    sourceMeta: { ...mark('ReferralEarning', e.id), refereeId: e.refereeId, level: e.level, basisBps: e.basisBps, roundId: e.roundId },
    createdAt: e.createdAt,
  }));

  // 里程碑:原语按当时走的是现金还是锁定奖金 —— 用有没有对应 BonusGrant 反推,
  // 而不是读**当前**配置(referralMilestoneWagering 改过就会推错)。
  const awards = await prisma.referralMilestoneAward.findMany({
    where: { tenantId }, select: { id: true, userId: true, threshold: true, amountCents: true, createdAt: true },
  });
  const msBonus = new Set(
    (await prisma.bonusGrant.findMany({
      where: { tenantId, sourceType: 'referral_milestone' }, select: { userId: true, sourceRef: true },
    })).map((b) => `${b.userId}|${b.sourceRef}`),
  );
  const milestone: Row[] = awards.map((a) => ({
    tenantId, userId: a.userId, idempotencyKey: keys.milestone(a.userId, a.threshold),
    primitive: msBonus.has(`${a.userId}|milestone:${a.threshold}`) ? 'grantLockedBonus' : 'creditCash.grant',
    amountCents: a.amountCents, currency: 'USD', sourceType: 'referral_milestone',
    sourceMeta: { ...mark('ReferralMilestoneAward', a.id), threshold: a.threshold },
    createdAt: a.createdAt,
  }));

  return [
    { unit: 'referral:accrual', found: accrual.length, inserted: await insert(accrual, apply) },
    { unit: 'referral:milestone', found: milestone.length, inserted: await insert(milestone, apply) },
    { unit: 'referral:claim', found: 0, inserted: 0, note: '领取类不落键(ADR-21 第 3 条),无需回填' },
  ];
}

// ── 单元 4:vip 四件套 ────────────────────────────────────────────────────
async function unitVip(tenantId: string, apply: boolean): Promise<BackfillReport[]> {
  const rewards = await prisma.vipReward.findMany({
    where: { tenantId },
    select: { id: true, userId: true, type: true, periodKey: true, tierLevel: true, amountCents: true, journalId: true, grantId: true, createdAt: true },
  });
  const rows: Row[] = rewards.map((r) => ({
    tenantId, userId: r.userId, idempotencyKey: keys.vip(r.userId, r.type, r.periodKey),
    // journalId 有值 = 免打码直入余额;grantId 有值 = 建了锁定奖金。用**落库事实**判,
    // 不读当前 rewards.<kind>.wagerX 配置(改过就会推错)。
    primitive: r.grantId ? 'grantLockedBonus' : 'creditCash.grant',
    amountCents: r.amountCents, currency: 'USD',
    // sourceType 与 v2 一致:`vip_${kind}`,kind 由 type 反查。
    sourceType: `vip_${({ LEVEL_UP: 'levelUp', WEEKLY: 'weekly', MONTHLY: 'monthly', BIRTHDAY: 'birthday' } as const)[r.type]}`,
    sourceMeta: { ...mark('VipReward', r.id), rewardType: r.type, periodKey: r.periodKey, tierLevel: r.tierLevel },
    createdAt: r.createdAt,
  }));
  return [{ unit: 'vip', found: rows.length, inserted: await insert(rows, apply) }];
}

/** 一个租户的全部回填。导出供 e2e 直接调用(不走 CLI)。 */
export async function backfillTenant(tenantId: string, apply: boolean): Promise<BackfillReport[]> {
  return [
    ...(await unitCampaigns(tenantId, apply)),
    ...(await unitReferral(tenantId, apply)),
    ...(await unitVip(tenantId, apply)),
    {
      unit: 'checkin',
      found: 0,
      inserted: 0,
      // **有意不回填 —— 决定见 docs/decisions.md ADR-22**(对 PRD §4 一条验收项的确认偏离)。
      // 三条:①每人最多补 1 天,历史逐日记录根本不存在,补上只会"看起来完整";
      // ②金额只能靠 checkinSchedule × streak 反推,而 tenant.config 无改动历史 ——
      //   没办法区分准确行与错误行;③签到的锚点 lastCheckinAt 在 User 行上、不是流水表,
      //   不会被留存策略裁剪,故"第二锚点"的价值(返现/返佣回填的真正理由)在这里不成立。
      // 切换当天由 checkin.ts 的**双判据**兜住,次日起新键自然生成。
      note: '有意不回填(ADR-22):历史无逐日记录、金额只能反推且无法辨错;由 lastCheckinAt 双判据兜住',
    },
    { unit: 'rebate', found: 0, inserted: 0, note: '领取类不落键,无需回填' },
  ];
}

/** 删租户后残留的孤儿行(三张新表都没有 tenant 关系与 onDelete: Cascade)。 */
export async function cleanOrphans(apply: boolean): Promise<BackfillReport[]> {
  const live = new Set((await prisma.tenant.findMany({ select: { id: true } })).map((t) => t.id));
  const out: BackfillReport[] = [];
  const targets = [
    ['RewardGrant', () => prisma.rewardGrant.findMany({ select: { tenantId: true } }), (ids: string[]) => prisma.rewardGrant.deleteMany({ where: { tenantId: { in: ids } } })],
    ['RewardBudget', () => prisma.rewardBudget.findMany({ select: { tenantId: true } }), (ids: string[]) => prisma.rewardBudget.deleteMany({ where: { tenantId: { in: ids } } })],
    ['CheckinClaim', () => prisma.checkinClaim.findMany({ select: { tenantId: true } }), (ids: string[]) => prisma.checkinClaim.deleteMany({ where: { tenantId: { in: ids } } })],
    ['ReferralMilestoneAward', () => prisma.referralMilestoneAward.findMany({ select: { tenantId: true } }), (ids: string[]) => prisma.referralMilestoneAward.deleteMany({ where: { tenantId: { in: ids } } })],
    ['RebateAccrualLog', () => prisma.rebateAccrualLog.findMany({ select: { tenantId: true } }), (ids: string[]) => prisma.rebateAccrualLog.deleteMany({ where: { tenantId: { in: ids } } })],
  ] as const;
  for (const [name, read, del] of targets) {
    const rows = await read();
    const orphanIds = [...new Set(rows.map((r) => r.tenantId).filter((id) => !live.has(id)))];
    const found = rows.filter((r) => !live.has(r.tenantId)).length;
    out.push({ unit: `orphans:${name}`, found, inserted: apply && orphanIds.length ? (await del(orphanIds)).count : 0 });
  }
  return out;
}

function print(reports: BackfillReport[], apply: boolean) {
  const verb = apply ? '写入' : '将写入';
  for (const r of reports) {
    const tail = r.note ? `  — ${r.note}` : '';
    console.log(`  ${r.unit.padEnd(24)} 命中 ${String(r.found).padStart(6)}   ${verb} ${String(r.inserted || (apply ? 0 : r.found)).padStart(6)}${tail}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const orphans = argv.includes('--orphans');
  const all = argv.includes('--all');
  const tenantArg = argv[argv.indexOf('--tenant') + 1];

  if (!apply) console.log('\n【dry-run】未加 --apply,不会写库。\n');

  if (orphans) {
    console.log('孤儿行清理:');
    print(await cleanOrphans(apply), apply);
    return;
  }

  let tenants: { id: string; slug: string }[];
  if (all) {
    tenants = await prisma.tenant.findMany({ select: { id: true, slug: true } });
  } else {
    if (!tenantArg) throw new Error('用法:--tenant <slug|id> | --all | --orphans  [--apply]');
    const t = await prisma.tenant.findFirst({ where: { OR: [{ id: tenantArg }, { slug: tenantArg }] }, select: { id: true, slug: true } });
    if (!t) throw new Error(`租户不存在:${tenantArg}`);
    tenants = [t];
  }

  for (const t of tenants) {
    console.log(`\n租户 ${t.slug} (${t.id}):`);
    print(await backfillTenant(t.id, apply), apply);
  }
  console.log(apply ? '\n完成。可反复跑(skipDuplicates)。\n' : '\n加 --apply 才会真正写入。\n');
}

// 直接运行时才跑 CLI;被 e2e import 时不执行。
if (process.argv[1]?.endsWith('rewards-backfill.ts')) {
  main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
