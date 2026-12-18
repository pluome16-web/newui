// AI 客服业务数据接口(档二)的验收夹具 —— **betting_test 专用**。
//
// 造的是「能把三处最容易说错的口径全都验到」的一组真实业务行:
//   · 充值:一笔已到账 + 一笔**链上确认中**(数据源选错时查不到的正是这种)
//   · 提现:审核中 / **已打款链上确认中** / 已拒绝(带原因)—— 中间那笔是最容易
//     说成「已到账」的一格,而玩家钱包里其实还没钱
//   · 投注:自研一局(已结算·赢)+ 六合彩一注(待开奖)
//   · 余额:入账 1000 USD,并留一笔在途提现 → available 与 frozen 必须是两个数
//
// 跑法(DATABASE_URL 必须指向 betting_test):
//   npx tsx scripts/fixtures-support-dataapi.ts <租户 slug> <数据接口密钥>
//   npx tsx scripts/fixtures-support-dataapi.ts --clean <租户 slug>
import { prisma } from '../src/lib/prisma';
import { encryptSecret } from '../src/lib/secretBox';
import { postJournal, getOrCreateAccount } from '../src/lib/ledger';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

async function main(slug: string, secret: string) {
  assertTestDb();
  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  if (!tenant) throw new Error(`租户不存在:${slug}`);

  const user = await prisma.user.create({
    data: {
      tenantId: tenant.id,
      username: `dataapi_${Date.now()}`,
      email: `dataapi_${Date.now()}@fixture.local`,
      passwordHash: 'x'.repeat(60),
      displayName: '数据接口测试玩家',
      vipLevel: 3,
    },
  });

  // 余额:入账 1000 USD。**走账本**(postJournal),不直接改 Account.balance ——
  // 两个函数的首参都是事务客户端,postings 用的是 accountId 而不是账户描述。
  await prisma.$transaction(async (tx) => {
    const userAcct = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: 'USD', userId: user.id });
    const extAcct = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'fixtures-support-dataapi 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId: tenant.id,
      type: 'DEPOSIT',
      reference: 'fixture_seed',
      postings: [
        { account: userAcct, amount: 100_000n },
        { account: extAcct, amount: -100_000n },
      ],
    });
  });

  await prisma.depositOrder.createMany({
    data: [
      {
        tenantId: tenant.id, userId: user.id, method: 'CRYPTO', channel: 'mock-crypto',
        status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '500',
        creditedUsdCents: 50_000n, network: 'ETHEREUM',
      },
      {
        // ⭐ 这条是关键:玩家最常问的「我充的钱怎么还没到」就是它。
        // 从 Transaction 查的话这条根本不存在,AI 会回答"你没有充值记录"。
        tenantId: tenant.id, userId: user.id, method: 'CRYPTO', channel: 'mock-crypto',
        status: 'CONFIRMING', requestedCurrency: 'USDT', requestedAmount: '800', network: 'ARBITRUM',
      },
    ],
  });

  // 待审核提现:**必须同时走账本扣减**,因为我们是「申请即冻结」(ADR-13)——
  // 只建 Transaction 行而不扣余额的话,available 与 frozen 的关系就是假的,
  // 验收会「看着通过」但根本没验到 §3.3 ① 那条口径(available 已不含在途提现)。
  await prisma.$transaction(async (tx) => {
    const userAcct = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: 'USD', userId: user.id });
    const extAcct = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'fixtures-support-dataapi 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId: tenant.id, type: 'WITHDRAWAL', reference: 'fixture_freeze',
      postings: [
        { account: userAcct, amount: -20_000n },
        { account: extAcct, amount: 20_000n },
      ],
    });
    await tx.transaction.create({
      data: { tenantId: tenant.id, userId: user.id, type: 'WITHDRAWAL', status: 'PENDING', currency: 'USD', amount: 20_000n },
    });
  });
  await prisma.transaction.create({
    // ⭐ 最容易说错的一格:status 已 COMPLETED,但钱还在链上确认、没进玩家钱包。
    data: {
      tenantId: tenant.id, userId: user.id, type: 'WITHDRAWAL', status: 'COMPLETED',
      currency: 'USD', amount: 30_000n, payoutStatus: 'SENT', network: 'ETHEREUM',
    },
  });
  await prisma.transaction.create({
    data: {
      tenantId: tenant.id, userId: user.id, type: 'WITHDRAWAL', status: 'CANCELLED',
      currency: 'USD', amount: 10_000n,
      metadata: { rejectReason: '收款地址与历史不符,请联系客服核实' },
    },
  });

  await prisma.gameRound.create({
    data: {
      tenantId: tenant.id, userId: user.id, game: 'dice', currency: 'USD',
      betAmount: 1_000n, payoutAmount: 1_950n, status: 'SETTLED',
      serverSeed: 'fixture-seed', serverSeedHash: 'fixture-hash', clientSeed: 'fixture-client', nonce: 1,
    },
  });
  const draw = await prisma.lotteryDraw.create({
    data: {
      tenantId: tenant.id, lotteryCode: 'hk6', issue: `FX${Date.now()}`, status: 'OPEN',
      openAt: new Date(), closeAt: new Date(Date.now() + 3_600_000), plays: {},
    },
  });
  await prisma.lotteryBet.create({
    data: {
      tenantId: tenant.id, userId: user.id, drawId: draw.id, play: 'tema', option: '18',
      oddsMilli: 43_000, amountCents: 500n, status: 'PENDING',
    },
  });

  // 域名:数据接口按 **Host** 解析租户(生产每个租户一个域名),所以验收时
  // 必须让请求的 Host 能落到这个租户 —— 否则会回退到 DEFAULT_TENANT_SLUG,
  // 表现是「密钥配了却一直 403」,而这**正是正确行为**,不是缺陷。
  // 用 `localhost` 而不是一个编造的域名:对方的客户端是 `fetch(url)`,**会真的做 DNS 解析**
  // —— 编造的主机名解析不了,表现是清一色 TimeoutError,而那与"我方端点挂了"长得一模一样。
  // (上一轮我用 node:http 手动指定 IP + Host 头绕过了 DNS,所以没暴露这一点。)
  // betting_test 里 localhost 本来就没被占用;清理时会连这条域名一起删。
  const host = `localhost`;
  await prisma.tenantDomain.deleteMany({ where: { host } });
  await prisma.tenantDomain.create({ data: { tenantId: tenant.id, host } });

  // 数据接口密钥(加密存,与后台保存走同一个 secretBox)
  const cfg = { ...((tenant.config as Record<string, unknown>) ?? {}) };
  const si = { ...((cfg.supportIntegration as Record<string, unknown>) ?? {}) };
  si.dataApi = { secretEncrypted: encryptSecret(secret) };
  cfg.supportIntegration = si;
  await prisma.tenant.update({ where: { id: tenant.id }, data: { config: cfg as never } });

  console.log('租户 id :', tenant.id);
  console.log('玩家 id :', user.id);
  console.log('密钥    :', secret);
  console.log('Host    :', host, `→ 直接用 http://${host}:3001/api/integrations/support/data`);
  console.log('');
  console.log('清理:npx tsx scripts/fixtures-support-dataapi.ts --clean ' + slug);
}

async function clean(slug: string) {
  assertTestDb();
  const t = await prisma.tenant.findUnique({ where: { slug } });
  if (!t) { console.log('没有这个租户,跳过'); return; }
  const users = await prisma.user.findMany({ where: { tenantId: t.id }, select: { id: true } });
  const ids = users.map((u) => u.id);
  // 顺序按外键依赖来:注单 → 期次 → 交易/充值单 → 账本 → 账户 → 用户。
  await prisma.lotteryBet.deleteMany({ where: { tenantId: t.id } });
  await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id } });
  await prisma.gameRound.deleteMany({ where: { tenantId: t.id } });
  await prisma.transaction.deleteMany({ where: { tenantId: t.id } });
  await prisma.depositOrder.deleteMany({ where: { tenantId: t.id } });
  await prisma.posting.deleteMany({ where: { account: { tenantId: t.id } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId: t.id } });
  await prisma.account.deleteMany({ where: { tenantId: t.id } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.tenantDomain.deleteMany({ where: { tenantId: t.id } });
  console.log('已清理玩家与业务数据:', slug);
}

const args = process.argv.slice(2);
(args[0] === '--clean' ? clean(args[1]) : main(args[0], args[1]))
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
