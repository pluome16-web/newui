// T02 实机验收夹具(betting_test 专用)· 战役「注单编号与状态整改」。
//
// 不是产品代码:只在 betting_test 里造 6 个三方局(8 行流水)+ 两个验收算子(各一条程序化会话),
// 用完 `--clean` 精确拆掉。放在战役目录而不是 scripts/,因为它只服务这一次验收。
// 会话手法照抄 `src/lib/adminSession.ts`(随机 token → 存 sha256 → cookie `bs_admin_session`),全程不涉及密码。
//
// 用法(在指挥官 worktree 根目录跑 —— 那里有 tsx 与 Prisma 客户端;DATABASE_URL 必须指向 betting_test):
//   npx tsx docs/campaigns/2026-09-08-注单编号与状态/verify/t02-live/t02-live-fixture.ts          # 造;可重跑,每次按「此刻」重算时间
//   npx tsx docs/campaigns/2026-09-08-注单编号与状态/verify/t02-live/t02-live-fixture.ts --clean  # 拆
import crypto from 'node:crypto';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const TX_PREFIX = 't02live-';
const TENANT_SLUG = 'test1';
const TENANT_EMAIL = 't02-live-tenant@e2e.local';
const PLATFORM_EMAIL = 't02-live-platform@e2e.local';
const TENANT_ROLE = 'T02 实机验收(注单只读)';
const PLATFORM_ROLE = 'T02 实机验收(平台报表只读)';
const H = 3_600_000;
const BET = 1_000n; // $10.00

interface Leg { type: 'BET' | 'COMPLETE' | 'ADJUST'; amount: bigint; agoMs: number }
interface Probe {
  key: string;
  provider: 'cryptogame' | 'elitehubz';
  legs: Leg[];
  /** cryptogame 的预定结算时刻,相对此刻(正 = 未来)。EliteHubz 不给。 */
  settleInMs?: number;
  expectRounds: string;
  expectPending: string;
}

const PROBES: Probe[] = [
  { key: 'S1', provider: 'cryptogame', legs: [{ type: 'BET', amount: BET, agoMs: 10 * 60_000 }], settleInMs: 6 * H,
    expectRounds: '待结算(蓝)', expectPending: '不在' },
  { key: 'S2', provider: 'cryptogame', legs: [{ type: 'BET', amount: BET, agoMs: 3 * H }], settleInMs: -2 * H,
    expectRounds: '已结算 · 输(灰)← V3 探针 / 坑 B', expectPending: '不在(D-112)' },
  { key: 'S3', provider: 'elitehubz', legs: [{ type: 'BET', amount: BET, agoMs: 1 * H }],
    expectRounds: '待结算(蓝)', expectPending: '不在(未满阈值)' },
  { key: 'S4', provider: 'elitehubz', legs: [{ type: 'BET', amount: BET, agoMs: 30 * H }],
    expectRounds: '待结算 · 超时(黄)', expectPending: '在' },
  { key: 'S5', provider: 'elitehubz', legs: [{ type: 'BET', amount: BET, agoMs: 30 * H }, { type: 'COMPLETE', amount: 0n, agoMs: 29.5 * H }],
    expectRounds: '已结算 · 输(灰)← 坑 A 探针', expectPending: '不在' },
  { key: 'S6', provider: 'elitehubz', legs: [{ type: 'BET', amount: BET, agoMs: 1 * H }, { type: 'ADJUST', amount: 100n, agoMs: 50 * 60_000 }],
    expectRounds: '待结算(蓝)—— 旁挂调整不结清', expectPending: '不在(未满阈值)' },
];

function mintToken(): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(32).toString('hex');
  return { token, tokenHash: crypto.createHash('sha256').update(token).digest('hex') };
}

async function clean(): Promise<{ tx: number; sessions: number; operators: number }> {
  const tx = await prisma.providerTransaction.deleteMany({ where: { txRef: { startsWith: TX_PREFIX } } });
  const ops = await prisma.operator.findMany({ where: { email: { in: [TENANT_EMAIL, PLATFORM_EMAIL] } }, select: { id: true } });
  // 这两个算子是本夹具专用的,它们名下的会话只可能是本夹具铸的 —— 按算子删不会误伤别人的验收会话。
  const ss = await prisma.operatorSession.deleteMany({ where: { operatorId: { in: ops.map((o) => o.id) } } });
  const od = await prisma.operator.deleteMany({ where: { email: { in: [TENANT_EMAIL, PLATFORM_EMAIL] } } });
  await prisma.adminRole.deleteMany({ where: { name: { in: [TENANT_ROLE, PLATFORM_ROLE] } } });
  return { tx: tx.count, sessions: ss.count, operators: od.count };
}

async function gameCodeOf(provider: string, fallback: string): Promise<string> {
  const g = await prisma.providerGame.findFirst({ where: { provider }, select: { code: true }, orderBy: { code: 'asc' } });
  return g?.code ?? fallback;
}

async function seed(): Promise<void> {
  const t = await prisma.tenant.findUnique({ where: { slug: TENANT_SLUG } });
  if (!t) throw new Error(`betting_test 里没有租户 ${TENANT_SLUG}`);
  const user = await prisma.user.findFirst({ where: { tenantId: t.id }, orderBy: { createdAt: 'asc' } });
  if (!user) throw new Error(`租户 ${TENANT_SLUG} 下一个玩家都没有`);

  const codes = {
    cryptogame: await gameCodeOf('cryptogame', 'cg_t02live'),
    elitehubz: await gameCodeOf('elitehubz', 'eh_t02live'),
  };

  await clean(); // 重跑 = 按此刻重算所有时间,避免隔夜后「1 小时前」变成超时

  const now = Date.now();
  const data = PROBES.flatMap((p) => p.legs.map((l) => ({
    provider: p.provider, tenantId: t.id, userId: user.id, gameCode: codes[p.provider],
    roundRef: `T02V-${p.key}`, txRef: `${TX_PREFIX}${p.key}-${l.type}`, type: l.type, amount: l.amount,
    currency: 'USD', createdAt: new Date(now - l.agoMs),
    roundSettleTime: p.settleInMs === undefined ? null : new Date(now + p.settleInMs),
  })));
  await prisma.providerTransaction.createMany({ data });

  const tRole = await prisma.adminRole.upsert({
    where: { tenantId_name: { tenantId: t.id, name: TENANT_ROLE } },
    update: { permissions: ['rounds.view'] },
    create: { tenantId: t.id, name: TENANT_ROLE, permissions: ['rounds.view'] },
  });
  // 平台级角色 tenantId 为 null,复合唯一键的 upsert 写不了 null —— 照 t14 的做法先查再建。
  const pRole = (await prisma.adminRole.findFirst({ where: { tenantId: null, name: PLATFORM_ROLE } }))
    ?? (await prisma.adminRole.create({ data: { tenantId: null, name: PLATFORM_ROLE, permissions: ['reports.view'] } }));

  const noLogin = 'x-not-a-valid-bcrypt-hash-verify-only'; // 不会用它登录,也不留一个能登的口子
  const tOp = await prisma.operator.upsert({
    where: { email: TENANT_EMAIL },
    update: { tenantId: t.id, roleId: tRole.id, status: 'ACTIVE' },
    create: { email: TENANT_EMAIL, tenantId: t.id, roleId: tRole.id, status: 'ACTIVE', passwordHash: noLogin },
  });
  const pOp = await prisma.operator.upsert({
    where: { email: PLATFORM_EMAIL },
    update: { tenantId: null, roleId: pRole.id, status: 'ACTIVE' },
    create: { email: PLATFORM_EMAIL, tenantId: null, roleId: pRole.id, status: 'ACTIVE', passwordHash: noLogin },
  });

  const tTok = mintToken();
  const pTok = mintToken();
  const expiresAt = new Date(now + 6 * H);
  await prisma.operatorSession.create({ data: { operatorId: tOp.id, tokenHash: tTok.tokenHash, expiresAt } });
  await prisma.operatorSession.create({ data: { operatorId: pOp.id, tokenHash: pTok.tokenHash, expiresAt } });

  console.log(`\n已造:租户 ${TENANT_SLUG} · 玩家 ${user.username ?? user.id} · 游戏码 cryptogame=${codes.cryptogame} / elitehubz=${codes.elitehubz}`);
  console.log(`流水 ${data.length} 行(6 个局,局号 T02V-S1 … T02V-S6)\n`);
  console.log('局号      供应商      后台注单页应显示                       平台悬单表');
  for (const p of PROBES) console.log(`T02V-${p.key}   ${p.provider.padEnd(10)}  ${p.expectRounds.padEnd(34)} ${p.expectPending}`);
  console.log('\n—— 在 http://localhost:3001 的 DevTools Console 里粘贴(二选一,切换身份就再粘另一条)——');
  console.log(`租户侧(看 /admin/rounds):              document.cookie = "bs_admin_session=${tTok.token}; path=/"`);
  console.log(`平台侧(看 /platform/provider-settlement):document.cookie = "bs_admin_session=${pTok.token}; path=/"`);
  console.log('\n会话 6 小时后过期。拆:加 --clean 再跑一次。');
}

async function main(): Promise<void> {
  if (!/betting_test/.test(process.env.DATABASE_URL ?? '')) throw new Error('只跑 betting_test —— DATABASE_URL 没指向它,拒绝执行');
  if (process.argv.includes('--clean')) {
    const r = await clean();
    console.log(`已拆:流水 ${r.tx} 行(应为 8)· 会话 ${r.sessions} 条 · 算子 ${r.operators} 个 · 两个验收角色`);
  } else {
    await seed();
  }
}

main()
  .catch((e: unknown) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
