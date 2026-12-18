// T09 实机验收夹具:在**自建租户**里造风控标记与待审提现,看风控告警页「类型」列与提现审核页的
// 复核原因是不是全是中文、没登记的那条是不是人话兜底。
//
//   · seed    —— 自建租户 `t09-live` + 一名玩家 + 一名租户超管算子与会话(不涉密码);
//                风控标记:任务单点名的 6 种各一条 + 一条库里有、登记表里没有的类型;
//                待审提现三笔:① 累积原因(风控判定失败 + 高风险用户)② 只有存量单值 `pass_through`
//                ③ 单值是没登记的类型。
//   · --clean —— 删会话、算子、租户(`purgeTenants` 连带全部数据),打印残留数(应为 0)。
//
// 只许连 betting_test(第一行断言)。不碰 po-walk / po-walk-bulk,不碰任何平台级单例。
//
// 用法(在仓库根目录):
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-15-三方游戏修复/verify/t09/t09-live-fixture.ts seed
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-15-三方游戏修复/verify/t09/t09-live-fixture.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../../../../../src/lib/prisma';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';

const SLUG = 't09-live';
const EMAIL = 't09-live-op@e2e.local';
const UNREGISTERED = 'legacy_retired_probe';

async function seed() {
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } })
    ?? await prisma.tenant.create({ data: { slug: SLUG, name: 'T09 验收租户' } });
  const user = await prisma.user.create({ data: { tenantId: t.id, username: `t09p-${Date.now()}`, passwordHash: 'x'.repeat(60) } });

  const flags: Array<[string, 'LOW' | 'MEDIUM' | 'HIGH', Record<string, unknown>]> = [
    ['unanchored_credit', 'HIGH', { provider: 'elitehubz', txRef: 'T09-A', amountCents: '5000' }],
    ['voided_round_credit', 'HIGH', { provider: 'elitehubz', roundRef: 'R-T09', verb: 'win', cents: '1200' }],
    ['negative_balance', 'MEDIUM', { balanceCents: '-500', debtCents: '500', source: 'eh_refund' }],
    ['risk_eval_error', 'MEDIUM', { note: 'T09 验收' }],
    ['manual_credit', 'MEDIUM', { network: 'TRON', txHash: 'T09-HASH', amount: '10' }],
    ['payout_transfer_contested', 'HIGH', { transactionId: 'T09-TX', note: 'T09 验收' }],
    [UNREGISTERED, 'LOW', { note: '库里有、登记表里没有' }],
  ];
  for (const [type, severity, detail] of flags) {
    await prisma.riskFlag.create({ data: { tenantId: t.id, userId: user.id, type, severity, detail: detail as object } });
  }

  const wd = async (metadata: Record<string, unknown>, amount: bigint) => prisma.transaction.create({
    data: { tenantId: t.id, userId: user.id, type: 'WITHDRAWAL', status: 'PENDING', currency: 'USD', amount, metadata: metadata as object },
  });
  await wd({
    riskReview: true, riskType: 'high_risk_user', riskSeverity: 'HIGH',
    reviewReasons: [{ type: 'risk_eval_error', severity: 'MEDIUM' }, { type: 'high_risk_user', severity: 'HIGH' }],
  }, 3_000n);
  await wd({ riskReview: true, riskType: 'pass_through', riskSeverity: 'HIGH' }, 2_000n);
  await wd({ riskReview: true, riskType: UNREGISTERED, riskSeverity: 'LOW' }, 1_000n);

  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: { tenantId: t.id, isSuper: true, status: 'ACTIVE' },
    create: { email: EMAIL, tenantId: t.id, isSuper: true, status: 'ACTIVE', passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only' },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });
  console.log(`租户 ${t.id} · 玩家 ${user.username} · 标记 ${flags.length} 条 · 待审提现 3 笔`);
  console.log(`会话 cookie:bs_admin_session=${token}`);
}

async function clean() {
  const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
  if (op) {
    const s = await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    console.log(`已删算子与 ${s.count} 条会话`);
  }
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (t) { await purgeTenants([t.id]); console.log('已删自建租户及其全部数据'); }
  const left = await prisma.tenant.count({ where: { slug: SLUG } }) + await prisma.operator.count({ where: { email: EMAIL } });
  console.log(`残留:${left}(应为 0)`);
}

async function main() {
  if (!/\/betting_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('本夹具只许连 betting_test');
  const mode = process.argv[2];
  if (mode === '--clean') { await clean(); return; }
  if (mode !== 'seed') throw new Error('用法:seed | --clean');
  await seed();
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
