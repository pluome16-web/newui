// T10 实机验收(六合彩注单状态文案收成一份 · 撤单截止):在 betting_test 的 test1 租户里
// 造「作废 / 冲正 / 撤单 / 和局 / 中奖 / 截止已过仍投注中」几种注单,签发一个玩家会话与一个后台会话,
// 并把 AI 客服取数那一处的原文打印出来。跑完 `--clean` 只拆自己造的那一份。
//
// 期次与注单**直接按落库形状建**,不走作废 / 冲正的资金流程:本单验的是「同一个落库形状,三处怎么说」,
// 形状照抄 `lottery.ts` —— 作废 = 期次 VOIDED + 注单 PENDING→VOIDED;
// 冲正 = 期次 SETTLED→REVERSED + 注单 WON/LOST/DRAWN→VOIDED(`payoutCents` 不清零)。
//
// 会话手法照抄 `src/lib/session.ts` / `src/lib/adminSession.ts`(随机 token → 存 sha256),**全程不涉及密码**。
//
// 用法:
//   DATABASE_URL=…betting_test npx tsx scripts/t10-verify.ts          造数据 + 签会话 + 打印 AI 客服原文
//   DATABASE_URL=…betting_test npx tsx scripts/t10-verify.ts --ai     只打印 AI 客服原文(改完代码复读)
//   DATABASE_URL=…betting_test npx tsx scripts/t10-verify.ts --clean  拆掉
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { runSupportDataQuery } from '../src/lib/supportDataApi';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const USERNAME = 't10-verify-player';
const EMAIL = 't10-verify@e2e.local';
const ROLE = 'T10 验收(六合彩注单)';
const PERMS = ['lottery.manage'];
const ISSUE = 'T10-V-';

const sha = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

async function printAi(tenantId: string) {
  const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const user = await prisma.user.findFirstOrThrow({ where: { tenantId, username: USERNAME } });
  const r = await runSupportDataQuery(tenant, { v: 1, type: 'orders', userId: user.id, limit: 10 } as never, 'https://play.e2e.local');
  if (!r.ok) throw new Error(`AI 客服查询被拒:${r.denial}`);
  const rows = (r.body as { rows: Array<{ id: string; status: string; amount: string; payout?: string }> }).rows;
  const bets = await prisma.lotteryBet.findMany({ where: { id: { in: rows.map((x) => x.id) } }, select: { id: true, status: true, drawId: true, payoutCents: true } });
  const draws = await prisma.lotteryDraw.findMany({ where: { id: { in: bets.map((b) => b.drawId) } }, select: { id: true, issue: true, status: true } });
  const betOf = new Map(bets.map((b) => [b.id, b]));
  const drawOf = new Map(draws.map((d) => [d.id, d]));
  console.log('AI 客服 orders(期号 · 期次状态 · 注单状态 · 派彩 → AI 原文):');
  for (const x of rows) {
    const b = betOf.get(x.id); const d = b ? drawOf.get(b.drawId) : undefined;
    console.log(`  ${d?.issue} · ${d?.status} · ${b?.status} · ${x.payout} → 「${x.status}」`);
  }
}

async function main() {
  const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: 'test1' } });

  if (process.argv.includes('--clean')) {
    const u = await prisma.user.findFirst({ where: { tenantId: t.id, username: USERNAME } });
    if (u) {
      await prisma.lotteryBet.deleteMany({ where: { tenantId: t.id, userId: u.id } });
      await prisma.session.deleteMany({ where: { userId: u.id } });
      await prisma.user.delete({ where: { id: u.id } });
    }
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id, issue: { startsWith: ISSUE } } });
    const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
    if (op) {
      await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
      await prisma.operator.delete({ where: { id: op.id } });
    }
    await prisma.adminRole.deleteMany({ where: { tenantId: t.id, name: ROLE } });
    const left = await prisma.lotteryDraw.count({ where: { tenantId: t.id, issue: { startsWith: ISSUE } } })
      + await prisma.user.count({ where: { tenantId: t.id, username: USERNAME } })
      + await prisma.operator.count({ where: { email: EMAIL } });
    console.log(`已清:注单 / 期次 / 玩家 / 会话 / 算子 / 角色 · 残留 ${left}`);
    return;
  }
  if (process.argv.includes('--ai')) { await printAi(t.id); return; }

  const user = await prisma.user.create({ data: { tenantId: t.id, username: USERNAME, passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only', role: 'PLAYER', status: 'ACTIVE' } });
  const now = Date.now();
  const draw = (suffix: string, status: 'VOIDED' | 'REVERSED' | 'SETTLED' | 'OPEN', closeAt: Date) =>
    prisma.lotteryDraw.create({ data: { tenantId: t.id, issue: `${ISSUE}${suffix}`, status, closeAt, drawDate: closeAt.toISOString().slice(0, 10) } });
  const past = new Date(now - 3 * 86_400_000);
  const dVoid = await draw('VOID', 'VOIDED', past);
  const dRev = await draw('REV', 'REVERSED', past);
  const dSet = await draw('SET', 'SETTLED', past);
  const dOpen = await draw('OPEN', 'OPEN', new Date(now - 5 * 60_000));   // 截止已过 5 分钟、封盘任务还没来
  let h = 0;
  const bet = (drawId: string, status: 'PENDING' | 'WON' | 'LOST' | 'DRAWN' | 'CANCELED' | 'VOIDED', payoutCents: bigint) =>
    prisma.lotteryBet.create({ data: { tenantId: t.id, userId: user.id, drawId, play: 'tema', option: '07', oddsMilli: 40_000, amountCents: 1000n, payoutCents, status, createdAt: new Date(now - 3 * 86_400_000 + (h++) * 60_000) } });
  await bet(dVoid.id, 'VOIDED', 0n);          // 作废退款
  await bet(dRev.id, 'VOIDED', 4000n);        // 冲正:原来中了 $40
  await bet(dRev.id, 'VOIDED', 0n);           // 冲正:原来没中
  await bet(dSet.id, 'CANCELED', 0n);         // 撤单
  await bet(dSet.id, 'DRAWN', 1000n);         // 和局
  await bet(dSet.id, 'WON', 4000n);           // 中奖
  const pending = await bet(dOpen.id, 'PENDING', 0n);

  const pTok = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { userId: user.id, tokenHash: sha(pTok), expiresAt: new Date(now + 6 * 3_600_000) } });

  const role = await prisma.adminRole.upsert({
    where: { tenantId_name: { tenantId: t.id, name: ROLE } },
    update: { permissions: PERMS }, create: { tenantId: t.id, name: ROLE, permissions: PERMS },
  });
  const op = await prisma.operator.upsert({
    where: { email: EMAIL },
    update: { tenantId: t.id, roleId: role.id, status: 'ACTIVE' },
    create: { email: EMAIL, tenantId: t.id, roleId: role.id, status: 'ACTIVE', passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only' },
  });
  const aTok = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha(aTok), expiresAt: new Date(now + 6 * 3_600_000) } });

  console.log(`PENDING_BET=${pending.id}`);
  console.log(`PLAYER_COOKIE=bs_session=${pTok}`);
  console.log(`ADMIN_COOKIE=bs_admin_session=${aTok}`);
  await printAi(t.id);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
