// T11 实机验收夹具(betting_test 专用)。在 test1 租户下造:
//   · 玩家 t11-ui:六种注单(中奖 / 待开奖 / 和局 / 撤单 / 作废 / 冲正)+ 一笔三方 BET $50,并铸一条玩家会话;
//   · 算子 t11-verify@e2e.local:只有 dashboard.view,并铸一条后台会话。
// 期望(修后):「我的数据」今日盈亏 +$415.00、注单数 4;输赢榜这一行主玩品类「三方厅」。
// 修前同一批数据:+$600.00、注单数 7、主玩品类「六合彩」。
//
// 用法(会话要活到人看完,所以清理是单独一步):
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t11/scripts/ui-seed.ts
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t11/scripts/ui-seed.ts --clean
// --clean 只删本夹具造的东西:玩家 t11-ui 名下全部数据、T11-UI 期次、验收算子与它的角色 / 会话。
import crypto from 'node:crypto';
import { prisma } from '../../../../../../src/lib/prisma';
import { purgeUsers } from '../../../../../../scripts/e2eCleanup';
import { assertTestDb } from '../../../../../../scripts/assertTestDb';

assertTestDb();

const PLAYER = 't11-ui';
const EMAIL = 't11-verify@e2e.local';
const ROLE = 'T11 验收(概览)';
const ISSUE = 'T11-UI';
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function clean(tenantId: string) {
  const u = await prisma.user.findFirst({ where: { tenantId, username: PLAYER } });
  if (u) await purgeUsers([u.id]);
  await prisma.lotteryDraw.deleteMany({ where: { tenantId, issue: ISSUE } });
  const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
  if (op) {
    await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
  }
  await prisma.adminRole.deleteMany({ where: { tenantId, name: ROLE } });
}

async function main() {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });
  await clean(t.id);
  if (process.argv.includes('--clean')) {
    const left = await prisma.user.count({ where: { tenantId: t.id, username: PLAYER } })
      + await prisma.lotteryDraw.count({ where: { tenantId: t.id, issue: ISSUE } })
      + await prisma.operator.count({ where: { email: EMAIL } });
    console.log(`已清 T11 验收夹具,残留 ${left}`);
    return;
  }

  const now = new Date();
  const user = await prisma.user.create({ data: { tenantId: t.id, username: PLAYER, passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only' } });
  const draw = await prisma.lotteryDraw.create({
    // 期次落 VOIDED、封盘时间在过去:不进排期、不会被调度器开盘,不打扰同库上并行的六合彩验收。
    data: { tenantId: t.id, issue: ISSUE, closeAt: new Date(now.getTime() - 3_600_000), status: 'VOIDED' },
  });
  const bet = (status: 'PENDING' | 'WON' | 'DRAWN' | 'CANCELED' | 'VOIDED', dollars: number, payoutDollars: number) =>
    prisma.lotteryBet.create({
      data: {
        tenantId: t.id, userId: user.id, drawId: draw.id, play: 'tema', option: '01', oddsMilli: 48_500,
        amountCents: BigInt(dollars * 100), payoutCents: BigInt(payoutDollars * 100), status,
        settledAt: status === 'PENDING' ? null : now,
      },
    });
  await bet('WON', 10, 485);
  await bet('PENDING', 10, 0);
  await bet('DRAWN', 10, 10);
  await bet('CANCELED', 100, 0);
  await bet('VOIDED', 100, 0);
  await bet('VOIDED', 100, 485);
  await prisma.providerTransaction.create({
    data: { provider: 'mock', tenantId: t.id, userId: user.id, type: 'BET', txRef: `t11-ui-${Date.now()}`, amount: 5_000n, currency: 'USD', gameCode: 'slot1' },
  });

  const playerToken = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { userId: user.id, tokenHash: sha(playerToken), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });

  const role = await prisma.adminRole.create({ data: { tenantId: t.id, name: ROLE, permissions: ['dashboard.view'] } });
  const op = await prisma.operator.create({
    data: { email: EMAIL, tenantId: t.id, roleId: role.id, status: 'ACTIVE', passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only' },
  });
  const opToken = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha(opToken), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });

  console.log(`PLAYER_COOKIE=bs_session=${playerToken}`);
  console.log(`ADMIN_COOKIE=bs_admin_session=${opToken}`);
}

main().then(() => prisma.$disconnect(), async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
