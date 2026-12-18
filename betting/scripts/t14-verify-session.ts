// T14 实机验收夹具:平台算子 + 程序化会话 + 一批 EliteHubz 日汇总标本。
//
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),
// **全程不涉及密码**。收尾**只删自己铸的那条会话**(按 tokenHash 精确删)——
// betting_test 上常有多个验收会话并行,按账号一把清会把别人的会话一起删掉。
//
// 平台单例行(`ProviderIntegration` 的 elitehubz)**进门拍快照、出门原样放回**:
// 本脚本要往 config 里写一个分成率,而那一行是全实例共用的。
// ⚠️ 快照要用**改动前那一刻**那一份 —— 同一轮里拍第二次再拿它复原,复原到的是已经被自己改过的状态。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t14-verify-session.ts [--rate]   # 造(--rate = 顺便配上分成率)
//   DATABASE_URL=…betting_test npx tsx scripts/t14-verify-session.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import { EH_SETTLE_CAL } from '../src/lib/elitehubzSettlement';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const EMAIL = 't14-verify@e2e.local';
const ROLE = 'T14 验收(仅结算报表)';
/** 本脚本造的日单打这个前缀的证据键,收尾只删自己造的那几天。 */
const DAYS_BACK = [1, 2, 3, 6, 9, 14];

const entry = (key: string, bet: string, payout = '0') => ({
  cls: 'oursOnly', key, gameCode: 'JILI_SUPERACE', roundRef: key, orderId: null,
  tenantId: 'tnt-demo', userId: 'usr-demo',
  ours: { bet, payout }, theirs: null,
  txAnchor: 'unknown', keyRelaxed: false, hasOtherLegs: false, theirsZeroAmount: false,
});

async function main() {
  const clean = process.argv.includes('--clean');
  const withRate = process.argv.includes('--rate');
  const today = EH_SETTLE_CAL.dayKeyOf(new Date());
  const days = DAYS_BACK.map((d) => EH_SETTLE_CAL.shiftDay(today, -d));

  if (clean) {
    const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
    if (op) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.delete({ where: { id: op.id } });
    }
    await prisma.adminRole.deleteMany({ where: { tenantId: null, name: ROLE } });
    const r = await prisma.providerDailyStatement.deleteMany({
      where: { provider: ELITEHUBZ_PROVIDER, settleDate: { in: days } },
    });
    console.log(`已清:算子 / 角色 / 会话;删掉 ${r.count} 天 EliteHubz 日单标本`);
    console.log('⚠️ ProviderIntegration.config 的分成率请用造夹具时打印的快照手工放回(见 --rate 输出)');
    await prisma.$disconnect();
    return;
  }

  // ── 平台算子(tenantId = null):结算是平台↔游戏方的商务数据 ──────────────
  // ⚠️ 平台角色的 tenantId 是 **null**,而 Prisma 的复合唯一入参不接受 null ——
  //    `upsert({ where: { tenantId_name: { tenantId: null, … } } })` 直接报类型错。
  //    所以这里 findFirst + create。
  const role = (await prisma.adminRole.findFirst({ where: { tenantId: null, name: ROLE } }))
    ?? (await prisma.adminRole.create({ data: { tenantId: null, name: ROLE, permissions: ['reports.view'] } }));
  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: { tenantId: null, roleId: role.id, status: 'ACTIVE' },
    create: {
      email: EMAIL, tenantId: null, roleId: role.id, status: 'ACTIVE',
      passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only',
    },
  });

  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: {
      operatorId: op.id,
      tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });

  // ── EliteHubz 日汇总标本 ────────────────────────────────────────────────
  // 窗口内(1/2/3 天前)与窗口外(6/9/14 天前)各几天 —— 「陈年未对上」只该收后者。
  for (const [i, day] of days.entries()) {
    const outOfWindow = DAYS_BACK[i] > 3;
    const rec = {
      at: new Date().toISOString(),
      diffFlag: i % 3 === 2 ? 'CLEAN' : 'DIFF',
      counts: {
        matched: 40 + i * 7,
        theirsOnly: i === 1 ? 1 : 0,
        oursOnly: i % 3 === 2 ? 0 : 1 + (outOfWindow ? 1 : 0),
        amountDiff: i === 4 ? 1 : 0,
        theirsZeroAmount: i === 1 ? 1 : 0,
        keyRelaxed: 0, txAnchorMismatch: i === 3 ? 1 : 0, otherLegs: i === 5 ? 1 : 0,
      },
      oursTotals: { bet: String(1_200_00 + i * 3_37), payout: String(1_050_00 + i * 2_11) },
      theirsTotals: { bet: String(1_200_00 + i * 3_37 - (i === 1 ? 500 : 0)), payout: String(1_050_00 + i * 2_11) },
      entries: i % 3 === 2 ? [] : [
        entry(`JILI_SUPERACE:r${i}01`, String(2_50 + i * 11)),
        ...(outOfWindow ? [entry(`JILI_SUPERACE:r${i}02`, String(9_90 + i * 7))] : []),
      ],
      truncated: i === 5 ? 12 : 0,
    };
    await prisma.providerDailyStatement.upsert({
      where: { provider_settleDate: { provider: ELITEHUBZ_PROVIDER, settleDate: day } },
      create: {
        provider: ELITEHUBZ_PROVIDER, settleDate: day,
        diffFlag: rec.diffFlag as never, pulledAt: new Date(), raw: { reconcile: rec } as never,
      },
      update: { diffFlag: rec.diffFlag as never, pulledAt: new Date(), raw: { reconcile: rec } as never },
    });
  }

  if (withRate) {
    const row = await prisma.providerIntegration.findUnique({ where: { provider: ELITEHUBZ_PROVIDER } });
    console.log('分成率改动前的 config 快照(收尾时原样放回):', JSON.stringify(row?.config ?? null));
    const cfg = { ...((row?.config as Record<string, unknown>) ?? {}), revShareBp: '1500' };
    await prisma.providerIntegration.update({ where: { provider: ELITEHUBZ_PROVIDER }, data: { config: cfg as never } });
    console.log('已把 EliteHubz 分成率设为 1500 基点(15%)');
  }

  console.log(`cookie bs_admin_session=${token}`);
  console.log(`标本日:${days.join(' ')}(前 3 天在回看窗口内,后 3 天在窗口外)`);
  await prisma.$disconnect();
}
main();
