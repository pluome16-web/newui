// cryptogame 无缝钱包 E2E。betting_test 专用(战役「三方游戏修复」T05:原为 HTTP 层,
// 需要另起 :3101 实例、停跑过四天没人发现;2026-09-15 改直调,进日常必跑的回归表)。
//
// **本脚本就是"假游戏方"**:按对方手册 §3 的签名规范构造回调请求,驱动
// authenticate → bet → 1:N win → 部分/多笔 rollback 全链路 —— 对方文档已定版到
// 足以自建对手盘,沙箱凭据到位前整条链路先在这里测干净(PRD CG-4)。
// 覆盖四层:路由、签名、幂等、账本 —— 服务层测试绕过的恰是前两层。
//
// ── 为什么直调函数、不走 HTTP(T05,2026-09-15)────────────────────────────
// 钱包动作**直接调回调路由的处理函数**(`POST(new Request(…), { params })`)——不需要起实例、
// 不需要 build,能进发布流水线那张不跑 HTTP 的表。签名仍然独立实现、走真签名串(见下方
// `sign()` 的注释),验的不是「HTTP 能不能通」,是「签名过了之后 / 没过的时候」各条分支的
// 行为——这条没有变。对账段(⑩)那个模拟对手盘本来就是本脚本自建的 `node:http` 服务器
// (不经这条回调路由),不受这次改动影响。
//
// ── 凭据从哪来(2026-09-04,供应商接入面 task-10;2026-09-15 T05 更新等待方式)────
// 以前由聚合器往实例与本脚本各注一份 cryptogame 的运营商账号 / 签名密钥**环境变量**。
// 凭据搬进后台之后配置层不读 env 了(PO 决定 #13:**不给配置层加 env 回退**),所以现在是
// 本脚本**经唯一写入口写 `ProviderIntegration` 那一行**(`providerIntegrationFixture.configureIntegration`),
// 进门先拍快照,`finally` 原样放回。对账段用的模拟对手盘地址(`apiBase`)同样写那一行,
// 不再往 `process.env` 里塞接口地址。本脚本自己签名用的 OP_ID / SECRET 是**常量**:
// 它扮演的是对方,写进行里的就是这两个值。
// **直调后脚本与被测代码同一个进程**:写入口 `updateProviderIntegration` 落库后立即把
// 进程内缓存也写成新值(`cache.set(...)`,`src/lib/providerIntegration.ts:463`),不像
// 另起一个 `next start` 实例时那样要等它自己的 5s TTL——所以下面不再有任何轮询等待,
// 写完就能直接断言。
//
// 运行(单独):先把主树 .env 读进进程环境、DATABASE_URL 换成 betting_test,再 `npx tsx scripts/e2e-cryptogame.ts`

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { syncCryptoGameCatalog, cgCode, CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { dispatchPendingBatch } from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';
import { POST as cgPOST } from '../src/app/api/integrations/cryptogame/wallet/[action]/route';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { DEGRADED_OF } from '../src/lib/cronDegraded';

const OP_ID = 'op_e2e';
const SECRET = 'cg-e2e-secret';
/** 对账段之前 `apiBase` 是必填项但用不到,先填一个不会被打到的占位地址;对账段再换成模拟对手盘。 */
const APIBASE_PLACEHOLDER = 'http://127.0.0.1:9/e2e-placeholder-never-called';
const CG_VALUES = { operatorId: OP_ID, secretKey: SECRET, apiBase: APIBASE_PLACEHOLDER, currency: 'USD' };

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };
const CENTS = (d: number) => BigInt(Math.round(d * 100));
import { seedRebateVenue } from './e2eFixture';
import { autoVenueKey } from '../src/lib/autoVenueSpec';
import { assertTestDb } from './assertTestDb';
import { settleReferralDay } from '../src/lib/referralDaily';
import { rebateDateKey } from '../src/lib/rebate';
import { tenantTzOffsetMin } from '../src/lib/tenant';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** cg 的注落的那一行场馆(cryptogame × 加密指数)。分桶键 = `rt:` + 它。 */
const CG_VENUE = autoVenueKey('cryptogame', 'cryptoindex');

const created: string[] = [];

// 本脚本扮演游戏方加签,口径必须与 signing.ts 逐字一致:
//   METHOD \n path \n body \n ts \n nonce   (2026-07-27 定版,见 signing.ts 文件头)
// **这里独立实现是刻意的** —— 若直接 import 生产的 cgSign,签名口径改错时两边一起错、E2E 照样绿。
function sign(method: string, path: string, rawBody: string, ts: string, nonce: string, secret = SECRET) {
  return crypto.createHmac('sha256', secret)
    .update(`${method.toUpperCase()}\n${path}\n${rawBody}\n${ts}\n${nonce}`).digest('hex');
}

const WALLET_PATH = '/api/integrations/cryptogame/wallet';

interface CallOpts { nonce?: string; ts?: string; badSign?: boolean; opId?: string; signPath?: string }

/** 直调回调路由(见文件头「为什么直调函数、不走 HTTP」)。地址是给 `Request` 一个合法 URL,
 *  从不真的联网。 */
async function call(action: string, body: Record<string, unknown>, opts: CallOpts = {}) {
  const rawBody = JSON.stringify(body);
  const ts = opts.ts ?? String(Date.now());
  const nonce = opts.nonce ?? crypto.randomBytes(12).toString('hex');
  const path = `${WALLET_PATH}/${action}`;
  // signPath:故意拿别的端点的路径去签,用来验"跨端点重放"确实被签名挡住
  const s = opts.badSign ? 'deadbeef'.repeat(8) : sign('POST', opts.signPath ?? path, rawBody, ts, nonce);
  const req = new Request(`http://e2e.local${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Operator-Id': opts.opId ?? OP_ID,
      'X-Timestamp': ts,
      'X-Nonce': nonce,
      'X-Sign': s,
    },
    body: rawBody,
  });
  const res = await cgPOST(req, { params: { action } });
  return (await res.json()) as Record<string, unknown> & { code: number };
}

const num = (v: unknown) => Number(String(v ?? 'NaN'));

async function fund(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, { repeatable: 'e2e-cryptogame 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉', tenantId, type: 'DEPOSIT', reference: `seed:${userId}:${Math.random()}`, postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }] });
  });
}

async function shelve(tenantId: string, gameCode: string) {
  await prisma.tenantGame.upsert({
    where: { tenantId_gameCode: { tenantId, gameCode } },
    update: { allowed: true, published: true },
    create: { tenantId, gameCode, allowed: true, published: true },
  });
}

async function mintToken(tenantId: string, userId: string, gameCode: string, minutes = 60) {
  const token = crypto.randomBytes(24).toString('hex');
  await prisma.providerGameToken.create({
    data: { token, provider: 'cryptogame', tenantId, userId, gameCode, currency: 'USD', expiresAt: new Date(Date.now() + minutes * 60_000) },
  });
  return token;
}

async function cleanup(tenantId: string) {
  await prisma.rebateAccrualLog.deleteMany({ where: { tenantId } });
  await prisma.rebateSettlement.deleteMany({ where: { tenantId } });
  await prisma.referralEarning.deleteMany({ where: { tenantId } });
  // 按天佣金行只有 tenantId 字符串列,不随租户级联删除。
  await prisma.referralDailyEarning.deleteMany({ where: { tenantId } });
  await prisma.rewardGrant.deleteMany({ where: { tenantId } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId } });
  await prisma.providerTransaction.deleteMany({ where: { tenantId } });
  await prisma.providerGameToken.deleteMany({ where: { tenantId } });
  await prisma.tenantGame.deleteMany({ where: { tenantId } });
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId } });
  await prisma.account.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

/**
 * 验证本脚本写进那一行的凭据已经生效。判据用 `authenticate` 带假 token:签名过了才会
 * 走到 token 校验(1010),签名没过是 1003 —— 所以 1010 = 已经在用我们刚写的密钥。
 *
 * 直调后不再轮询(见文件头「凭据从哪来」):`configureIntegration` 落库时已经把进程内
 * 缓存同步写成新值,这里改成一次性验证,红了就是两边 CUSTODY_ENC_KEY 不一样。
 */
async function assertOurCredsLoaded(): Promise<void> {
  const res = await call('authenticate', { token: 'bogus-warmup', gameCode: 'sanguo' });
  assert.equal(res.code, 1010,
    `没有读到本脚本写进 ProviderIntegration 的 cryptogame 凭据(code=${res.code})—— 两边 CUSTODY_ENC_KEY 是不是不一样?`);
}

async function main() {
  // 直调后本脚本与被测路由同一个进程,`.env` 里配的 `CRYPTOGAME_ALLOWED_IPS` 也会作用在
  // 这次调用上(不像原先打 HTTP 到 :3101 时,回环连接会被 IP 白名单闸特别放行 ——
  // `new Request(...)` 直调没有真实 socket,取不到来源 IP,回环豁免不成立、会被 1009 拒)。
  // 与 `e2e-wallet-fund-gates.ts`(同一战役 T01)同一个处理:进门清掉、跑完放回,只动
  // 本进程环境,不碰 `.env`。
  const envSaved = process.env.CRYPTOGAME_ALLOWED_IPS;
  delete process.env.CRYPTOGAME_ALLOWED_IPS;
  // 进门先拍快照:这一行是平台级单例,不是本脚本的私产;`finally` 原样放回(异常出口同样放回)。
  const integrationBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: CG_VALUES, enabled: true }, 'e2e-cryptogame');
    await assertOurCredsLoaded();
    await runScenarios();
  } finally {
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, integrationBefore);
    if (envSaved === undefined) delete process.env.CRYPTOGAME_ALLOWED_IPS;
    else process.env.CRYPTOGAME_ALLOWED_IPS = envSaved;
  }
}

async function runScenarios() {
  await syncCryptoGameCatalog();
  ensurePromoSubscribers();

  const t = await prisma.tenant.create({
    data: {
      slug: `cg-e2e-${Date.now()}`, name: 'CG E2E',
      config: {
        vip: { enabled: true },
        // 全民推广(2026-09-17 新规则):一级、加密指数大类每 $10,000 返 $1,000(10%)、有效下线门槛 0。
        loyalty: { referralRateLevels: 1, referralRateByCategory: { cryptoindex: [100_000] }, referralMinDepositCents: 0, referralMinTurnoverCents: 0 },
        // cryptogame × 加密指数**这一行场馆** 10% 实时返水(2026-09-07 战役 T04:分桶从
        // 「哪一层定的价」换成场馆 key)。钉住的东西没变、而且更硬了:场馆行同时要求
        // 一级 = `cryptoindex` **且** 厂商 = `cryptogame`,分类算错(兜底成老虎机)时
        // 这一行压根匹配不上 → **未归属 → 一分不计提**,下面那条 groupKey 断言直接红。
        rebate: {
          mode: 'matrix',
          matrix: { [CG_VENUE]: { '0': 1000 } },
          settleMode: { [CG_VENUE]: 'realtime' },
        },
      },
    },
  });
  created.push(t.id);
  // 新模型没有默认行:不建这一行场馆,cg 的注就是「未归属」,一分不返(fail-closed)。
  await seedRebateVenue(t.id, { categoryKey: 'cryptoindex', vendorKey: 'cryptogame' });
  const pass = 'x'.repeat(60);
  const boss = await prisma.user.create({ data: { tenantId: t.id, username: 'cg-boss', passwordHash: pass } });
  const alice = await prisma.user.create({ data: { tenantId: t.id, username: 'cg-alice', passwordHash: pass, referredById: boss.id } });
  const frozen = await prisma.user.create({ data: { tenantId: t.id, username: 'cg-frozen', passwordHash: pass, status: 'SUSPENDED' } });
  await fund(t.id, alice.id, 1000);
  await fund(t.id, frozen.id, 100);
  // boss 也注资:⑦ 的撞号用例要走到 (provider,txRef) 唯一约束那一行 —— 不注资会被
  // 更早的"余额不足"拦住,守卫根本没被测到(②‴:用例必须真的走到那行)。
  await fund(t.id, boss.id, 100);
  await shelve(t.id, cgCode('sanguo'));   // pachinko 刻意不上架(1007 用例)

  try {
    // ── ① 签名面:四种拒绝 + 「验签失败不消费 nonce」────────────────────────
    const authBody = { token: 'whatever', gameCode: 'sanguo', currency: 'USD' };
    assert.equal((await call('authenticate', authBody, { badSign: true })).code, 1003, '错签名 1003');
    assert.equal((await call('authenticate', authBody, { ts: String(Date.now() - 120_000) })).code, 1004, '旧时间戳 1004');
    assert.equal((await call('authenticate', authBody, { opId: 'op_wrong' })).code, 1003, '错 operatorId 1003');
    const sharedNonce = crypto.randomBytes(12).toString('hex');
    assert.equal((await call('authenticate', authBody, { nonce: sharedNonce, badSign: true })).code, 1003);
    const afterBad = await call('authenticate', authBody, { nonce: sharedNonce });
    assert.notEqual(afterBad.code, 1004, '验签失败不得消费 nonce —— 修正签名后同 nonce 必须能过(对方手册 §3)');
    assert.equal((await call('authenticate', authBody, { nonce: sharedNonce })).code, 1004, '成功消费后同 nonce 重放 1004');
    // **跨端点重放**:拿一份为 /win 签好的签名,原样打到 /rollback。
    // 旧签名串(不含 method+path)下这是**能验过**的 —— 只靠 nonce 缓存挡,而那是易失结构;
    // 新串把端点绑进签名,与 nonce 是否还在无关,恒 1003。这条就是本次改签名的理由本身。
    const crossBody = { playerId: alice.id, gameCode: 'sanguo', roundId: 'RX', transactionId: 'CGX-1', referenceTransactionId: 'CGB-1', amount: '1.00', currency: 'USD' };
    assert.equal(
      (await call('rollback', crossBody, { signPath: `${WALLET_PATH}/win` })).code, 1003,
      '**为 /win 签的签名打到 /rollback → 1003**(端点已绑进签名,不再依赖 nonce 缓存)',
    );
    assert.equal(await prisma.providerTransaction.count({ where: { provider: 'cryptogame', txRef: 'CGX-1' } }), 0, '跨端点重放零副作用');
    ok('签名面:1003/1004 全对,且验签失败不消费 nonce');

    // ── ② authenticate:token 换身份 ─────────────────────────────────────────
    const token = await mintToken(t.id, alice.id, cgCode('sanguo'));
    const auth = await call('authenticate', { token, gameCode: 'sanguo', currency: 'USD' });
    assert.equal(auth.code, 0);
    assert.equal(auth.playerId, alice.id, 'playerId = 我方 userId');
    assert.equal(num(auth.balance), 1000, '初始余额 $1000');
    // 令牌类问题 = 1010(可恢复,游戏端引导重新 launch),**不是 1002**(1002 = 玩家不存在,
    // 报错退出不可恢复)。对方 v1.0 §3.2 把两者拆开且处置方式相反,2026-07-28 对齐。
    assert.equal((await call('authenticate', { token: 'bogus', gameCode: 'sanguo' })).code, 1010, '假 token → 1010 会话/令牌失效');
    const tokPach = await mintToken(t.id, alice.id, cgCode('pachinko'));
    assert.equal((await call('authenticate', { token: tokPach, gameCode: 'pachinko' })).code, 1007, '未上架游戏 1007');
    ok('authenticate:换身份/余额正确,假 token 1002,未上架 1007');

    // ── ③ bet:扣款 + 幂等重放返回首次结果 ──────────────────────────────────
    // 该局预定结算时刻(对方 /bet 载荷带,归日基准)。取整秒避免毫秒精度干扰断言。
    const SETTLE_AT = Math.floor(Date.now() / 1000) * 1000 + 60_000;
    // 明确不同的"另一天",用来证明 /win 携带的归日**优先于**回查继承(而非碰巧相等)。
    const CARRIED_AT = SETTLE_AT + 86_400_000;
    const bet1 = { playerId: alice.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'CGB-1', amount: '20.00', currency: 'USD', betTime: Date.now(), roundSettleTime: SETTLE_AT };
    const b1 = await call('bet', bet1);
    assert.equal(b1.code, 0);
    assert.equal(num(b1.balance), 980, '$1000 - $20');
    const b1r = await call('bet', bet1);
    assert.equal(b1r.code, 0, '重复 bet 回 code 0(首次结果),不回 1005 —— Q3 我方口径');
    assert.equal(num(b1r.balance), 980, '重放不重复扣款');
    const rows = await prisma.providerTransaction.findMany({ where: { provider: 'cryptogame', tenantId: t.id, txRef: 'CGB-1' } });
    assert.equal(rows.length, 1, '幂等:只有一行');
    assert.equal(rows[0].gameCode, cgCode('sanguo'), '行上带平台游戏码(分组聚合用)');
    // **归日基准落库**(v1.0 §5.2/§10 口径 A,2026-07-28 B4):`/bet.roundSettleTime` 必须存下来,
    // 商业结算才能按对方同一个值归日(不存就只能事后回填对方 settleDate —— 结算 PRD v2 的硬伤)。
    assert.equal(rows[0].roundSettleTime?.getTime(), SETTLE_AT, 'BET 落库带该局预定结算时刻(归日基准)');
    ok('bet:扣款正确,重放幂等(code 0 + 首次结果),归日基准已落库');

    // ── ④ 1:N 派彩:两笔 WIN 回指同一 BET ───────────────────────────────────
    const w1 = await call('win', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'CGW-1', referenceTransactionId: 'CGB-1', amount: '10.00', winTime: Date.now() });
    assert.equal(w1.code, 0); assert.equal(num(w1.balance), 990);
    // **8 位小数派彩必须能入账**(v1.0 §3:对方按账本精度原样输出,如 `6.00000000`)。
    // 旧实现按字符串限死 ≤2 位小数,对方这么发会**每一笔派彩都被拒** —— 联调第一天就炸,
    // 且表现为"我方拒付玩家已赢的钱"。这条断言就是那个缺陷的直接反证。
    const w2 = await call('win', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'CGW-2', referenceTransactionId: 'CGB-1', amount: '6.00000000', winTime: Date.now(), roundSettleTime: CARRIED_AT });
    assert.equal(w2.code, 0, '8 位小数尾零派彩按数值等价收下(6.00000000 == 6.00)');
    assert.equal(num(w2.balance), 996, '金额按数值解析,不因小数位写法改变入账');
    // **派彩归日**(v1.1 §5.3/§10):对方 v1.1 起 /win 也带 roundSettleTime → 我方优先采用回调
    // 携带值,缺失时回查原 BET 继承(v1.1 部署前的兜底)。两分支都钉:
    //  · CGW-1 不带 → 落库应=原注 SETTLE_AT(回查继承);
    //  · CGW-2 带 CARRIED_AT(与原注差一天)→ 落库应=CARRIED_AT,证明"回调优先"真的生效
    //    (若实现退回"永远继承",这条会红:落成 SETTLE_AT)。
    const winRow1 = await prisma.providerTransaction.findFirst({ where: { provider: 'cryptogame', tenantId: t.id, txRef: 'CGW-1' } });
    assert.equal(winRow1?.roundSettleTime?.getTime(), SETTLE_AT, 'WIN 不带归日 → 回查原 BET 继承(v1.1 前兜底)');
    const winRow = await prisma.providerTransaction.findFirst({ where: { provider: 'cryptogame', tenantId: t.id, txRef: 'CGW-2' } });
    assert.equal(winRow?.roundSettleTime?.getTime(), CARRIED_AT, 'WIN 带归日 → 优先采用回调携带值(v1.1),不回查继承');
    const wins = await prisma.providerTransaction.findMany({ where: { provider: 'cryptogame', tenantId: t.id, type: 'WIN' }, orderBy: { txRef: 'asc' } });
    assert.equal(wins.length, 2, '1 BET : 2 WIN');
    assert.ok(wins.every((w) => w.referenceTxRef === 'CGB-1'), '每笔 WIN 都回指原 BET');
    assert.equal(num((await call('win', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'CGW-1', referenceTransactionId: 'CGB-1', amount: '10.00' })).balance), 996, 'WIN 重放幂等');
    ok('1:N 派彩:两笔 WIN 各自入账、都回指原 BET、重放幂等');

    // ── ⑤ 回滚超集:部分金额 + 同一 BET 多笔 + 超额拒绝 ─────────────────────
    await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R2', transactionId: 'CGB-2', amount: '50.00', currency: 'USD' }); // 996-50=946
    const r1 = await call('rollback', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R2', transactionId: 'CGR-1', referenceTransactionId: 'CGB-2', amount: '20.00' });
    assert.equal(r1.code, 0); assert.equal(num(r1.balance), 966, '部分回滚 $20');
    const r2 = await call('rollback', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R2', transactionId: 'CGR-2', referenceTransactionId: 'CGB-2', amount: '30.00' });
    assert.equal(r2.code, 0); assert.equal(num(r2.balance), 996, '第二笔回滚 $30(累计 = 原注)');
    const r3 = await call('rollback', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R2', transactionId: 'CGR-3', referenceTransactionId: 'CGB-2', amount: '0.01' });
    assert.equal(r3.code, 1008, '超出原注剩余额度必须拒(Σ ≤ bet 是资金不变量)');
    assert.equal(num((await call('rollback', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R2', transactionId: 'CGR-2', referenceTransactionId: 'CGB-2', amount: '30.00' })).balance), 996, '回滚重放幂等');
    assert.equal((await call('rollback', { playerId: alice.id, gameCode: 'sanguo', roundId: 'RX', transactionId: 'CGR-9', referenceTransactionId: 'CGB-404' })).code, 1006, '原 bet 不存在 1006(对方契约)');
    ok('回滚超集:部分 ×2 → 打满,超额 1008,重放幂等,查无原注 1006');

    // ── ⑥ 拒绝面:余额不足 / 冻结 / 币种 / 小数位 / 未上架 / 未知动作 ─────────
    // 金额要在**余额之上、单笔上限之下**($996 < x < 平台默认 $5,000),否则先撞上限回 1008,
    // 这条用例就测不到余额闸了(2026-07-27 三方接上单笔上限后的连带修正)。
    assert.equal((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R3', transactionId: 'CGB-3', amount: '1200.00' })).code, 1001, '余额不足 1001');
    assert.equal(await prisma.providerTransaction.count({ where: { provider: 'cryptogame', tenantId: t.id, txRef: 'CGB-3' } }), 0, '被拒的 bet 零残留');
    // 冻结 = 1011(提示联系客服),**不是 1002**(玩家不存在→报错退出)。v1.0 §3.2 拆码后对齐。
    assert.equal((await call('bet', { playerId: frozen.id, gameCode: 'sanguo', roundId: 'R4', transactionId: 'CGB-4', amount: '1.00' })).code, 1011, '冻结账户拒注 → 1011 账户冻结');
    const wf = await call('win', { playerId: frozen.id, gameCode: 'sanguo', roundId: 'R0', transactionId: 'CGW-F', referenceTransactionId: 'CGB-0', amount: '5.00' });
    assert.equal(wf.code, 0, '冻结只拦新下注,派彩照常入账(钱是玩家赢的)');
    assert.equal((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R5', transactionId: 'CGB-5', amount: '1.00', currency: 'CNY' })).code, 1008, '币种不符 1008');
    // 金额按**数值等价**解析(v1.0 §3:对方按账本精度原样输出最多 8 位小数,如 `10.00000000`,
    // 并明写"勾对按数值比较,勿按字符串相等")。两侧都要钉:
    //   · 分位后**全零** → 收(否则对方每一笔派彩都会被我方拒,联调第一天就炸);
    //   · 分位后**有非零** → 仍拒 1008(绝不截断,截断会让两边账本差出尾数、永远对不平)。
    assert.equal((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R5', transactionId: 'CGB-5', amount: '1.005' })).code, 1008, '分位后非零 → 宁拒不截 1008');
    assert.equal((await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'R5', transactionId: 'CGB-5', amount: '1.000000001' })).code, 1008, '超 8 位小数 → 1008');
    assert.equal((await call('bet', { playerId: alice.id, gameCode: 'pachinko', roundId: 'R5', transactionId: 'CGB-5', amount: '1.00' })).code, 1007, '未上架游戏拒注 1007');
    assert.equal((await call('nosuch', { a: 1 })).code, 1008, '未知动作 1008');
    ok('拒绝面:1001/1002/1007/1008 各就各位,拒绝零资金残留');

    // ── ⑦ 跨玩家 txRef 撞号:绝不装成功 ─────────────────────────────────────
    // 对方契约保证 transactionId 全局唯一;违约时若回 code 0,对方以为扣款成立、
    // 我方实际一分没扣 —— 玩家免费下注。必须 1008 让它在联调期就炸出来。
    const clash = await call('bet', { playerId: boss.id, gameCode: 'sanguo', roundId: 'R9', transactionId: 'CGB-1', amount: '5.00' });
    assert.equal(clash.code, 1008, '他人已用过的 txRef → 1008,不装成功');
    assert.equal(await prisma.providerTransaction.count({ where: { provider: 'cryptogame', tenantId: t.id, userId: boss.id } }), 0, '撞号方零残留');
    ok('跨玩家 txRef 撞号:1008 + 零资金移动(不给"确认了却没扣款"留活口)');

    // ── ⑦b 跨租户隔离(PRD 自审 F2 补:此前只测了同租户跨玩家)──────────────
    // 顺带把「单笔投注上限」压在这个租户上:它是新建的,建时就配好上限 →
    // 首次 loadGameLimits 即读到真值,不受那 5s 缓存影响(改库再下注会假绿)。
    const t2 = await prisma.tenant.create({
      data: { slug: `cg-e2e2-${Date.now()}`, name: 'CG E2E 2', config: { gameLimits: { maxBetCents: 1000 } } },
    });
    created.push(t2.id);
    const dave = await prisma.user.create({ data: { tenantId: t2.id, username: 'cg-dave', passwordHash: pass } });
    await fund(t2.id, dave.id, 100);
    await shelve(t2.id, cgCode('sanguo'));
    assert.equal((await call('bet', { playerId: dave.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'CGB-1', amount: '5.00' })).code, 1008, '他租户复用 txRef 同样 1008');
    const t2bet = await call('bet', { playerId: dave.id, gameCode: 'sanguo', roundId: 'R1', transactionId: 'T2B-1', amount: '5.00' });
    assert.equal(t2bet.code, 0); assert.equal(num(t2bet.balance), 95, '他租户正常下注走自己的账本');
    assert.equal(await prisma.providerTransaction.count({ where: { provider: 'cryptogame', tenantId: t2.id } }), 1, '租户 2 只有自己那笔');
    assert.equal(await prisma.providerTransaction.count({ where: { provider: 'cryptogame', tenantId: t.id, txRef: 'T2B-1' } }), 0, '租户 1 账本零污染');
    ok('跨租户隔离:txRef 撞号拒绝 · 各自账本互不可见');

    // ── ⑦c 单笔投注上限(2026-07-27)────────────────────────────────────────
    // 游戏方明说 pilot 不强制限额、由平台侧风控处理 —— 这道闸只能长在我方回调里。
    // 用例走 HTTP,证明它真在回调路径上,而不只是某个函数里写着。
    const over = await call('bet', { playerId: dave.id, gameCode: 'sanguo', roundId: 'RLIM', transactionId: 'T2B-OVER', amount: '10.01' });
    assert.equal(over.code, 1008, '超过单笔上限 $10 → 1008(不可重试语义;v1.0 定版无超限专码,1011 已被账户冻结占用,维持 1008)');
    assert.equal(await prisma.providerTransaction.count({ where: { provider: 'cryptogame', txRef: 'T2B-OVER' } }), 0, '被拒的注不落库');
    const daveAcc = await prisma.account.findFirst({ where: { tenantId: t2.id, userId: dave.id, type: 'USER' } });
    assert.equal(daveAcc?.balance, CENTS(95), '**被拒时一分钱都没动**');
    const atCap = await call('bet', { playerId: dave.id, gameCode: 'sanguo', roundId: 'RLIM', transactionId: 'T2B-ATCAP', amount: '10.00' });
    assert.equal(atCap.code, 0, '正好等于上限应放行(边界不能写成 >=)');
    assert.equal(num(atCap.balance), 85, '等于上限那笔正常扣款');
    ok('单笔投注上限:超限 1008 且零副作用,等于上限放行(三方游戏此前完全没有这道闸)');

    // ── ⑦d 平台停用该款游戏后:**派彩仍到账,新局才被拒**(盘点 #3 / task-16)──
    //
    // 口径:**钱是玩家赢的**。运营对一款有人在玩的游戏点「停用」(后台真有这个按钮),
    // 停用前开的那一局赢的钱必须进得来 —— 与「派彩不查冻结」同一条判据,停用只拦**新局**。
    // 修之前 `cgWin` 的 `resolveGame()` 要求 `enabled` 且排在 `findOwnTx()` 之前,于是
    // 停用后派彩被 1007 拒、玩家余额零变化,**而我方账目看起来完全正常**;对方拿到拒绝后
    // 重试或标坏账,两边状态永久分叉。
    //
    // **自建租户 + 自建玩家 + 另一款游戏**:⑧⑨ 那几条把租户 t 的流水/派彩/返水锚写死成
    // 具体数字了,借用它们会把这一段的副作用算进那些总数里(共享夹具互相顶,本仓库实撞过)。
    // 停用的是 `ProviderGame`(**平台级**,不是本租户私产),所以复原挂在 `finally` 上。
    const t3 = await prisma.tenant.create({ data: { slug: `cg-e2e3-${Date.now()}`, name: 'CG E2E 停用' } });
    created.push(t3.id);
    const erin = await prisma.user.create({ data: { tenantId: t3.id, username: 'cg-erin', passwordHash: pass } });
    await fund(t3.id, erin.id, 100);
    const KILL = 'cryptopaigow';
    await shelve(t3.id, cgCode(KILL));
    const balErin = async () =>
      (await prisma.account.findFirst({ where: { tenantId: t3.id, userId: erin.id, type: 'USER' } }))?.balance ?? 0n;
    // 前置断言:目录行真的在且**启用** —— 否则下面每一条都会以 game_not_open 整齐地红,
    // 而红的理由与要验的东西完全无关(夹具要先证明自己有区分度)。
    const killRow = await prisma.providerGame.findUnique({ where: { code: cgCode(KILL) } });
    assert.ok(killRow?.enabled, `前置:待停用的目录行 ${cgCode(KILL)} 不在,或本来就是停用态`);
    const kb = { playerId: erin.id, gameCode: KILL, roundId: 'RK', transactionId: 'CGK-B1', amount: '10.00', currency: 'USD' };
    assert.equal((await call('bet', kb)).code, 0, '⑦d 布景:停用前先正常下一注');
    const balBeforeKill = await balErin();
    assert.equal(balBeforeKill, CENTS(90), '⑦d 布景:$100 - $10');
    // 实跑数字留痕(同 e2e-elitehubz ⑤):断言只在红的时候说话,数字每次都要能看见。
    let kNums = '';
    await prisma.providerGame.update({
      where: { code: cgCode(KILL) },
      data: { enabled: false, disabledReason: 'maintenance', disabledAt: new Date(), disabledBy: 'e2e-cryptogame' },
    });
    try {
      const kw = await call('win', { playerId: erin.id, gameCode: KILL, roundId: 'RK', transactionId: 'CGK-W1', referenceTransactionId: 'CGK-B1', amount: '30.00' });
      assert.equal(kw.code, 0, `⑦d 停用后派彩必须到账(code 0),实际 ${kw.code}`);
      assert.equal(await balErin(), balBeforeKill + CENTS(30), '⑦d 停用后玩家赢的 $30 真的进了余额');
      assert.equal(num(kw.balance), 120, '⑦d 回给对方的余额与我方账本一致($90 + $30)');

      const kr = await call('bet', kb);
      assert.equal(kr.code, 0, '⑦d 停用后**已受理的注**重投仍回首次结果 —— 拒绝性检查已在幂等短路之后');
      assert.equal(await balErin(), balBeforeKill + CENTS(30), '⑦d 重投不重复扣款');

      // 对照:停用闸**还在**,只是挪了位置 —— 停用期间开**新局**必须被拒。
      // 少了这一条,把停用闸整个删掉也能让上面四条全绿(纪律 ②‴)。
      const kn = await call('bet', { playerId: erin.id, gameCode: KILL, roundId: 'RK2', transactionId: 'CGK-B2', amount: '10.00', currency: 'USD' });
      assert.equal(kn.code, 1007, `⑦d 对照:停用期间开新局必须被拒(1007),实际 ${kn.code} —— 绿不了说明停用闸被整个删掉了`);
      assert.equal(await balErin(), balBeforeKill + CENTS(30), '⑦d 对照:被拒的新注一分没扣');
      kNums = `余额 ${Number(balBeforeKill) / 100} → ${Number(await balErin()) / 100}`
        + ` · win=${kw.code} 重投bet=${kr.code} 新局=${kn.code}`;
    } finally {
      // 挂在「跑完」上而不是「跑绿」上:中途失败也要复原,否则后面每个用例莫名其妙地红。
      await prisma.providerGame.update({
        where: { code: cgCode(KILL) },
        data: { enabled: true, disabledReason: null, disabledAt: null, disabledBy: null },
      });
    }
    const p3 = await prisma.posting.findMany({ where: { journalEntry: { tenantId: t3.id } }, select: { amount: true } });
    assert.equal(p3.reduce((sum, r) => sum + r.amount, 0n), 0n, '⑦d 停用期间记的账仍然借贷相抵');
    ok('停用一款正在玩的游戏:派彩到账 $30 · 已受理的注重投回首次结果 · 新局仍被 1007 拒(盘点 #3 已修)'
      + `\n     ${kNums} · 本租户 postings ${p3.length} 条,和为 0`);

    // ── ⑧ 账本借贷相抵 + 分租户拆账口径 ─────────────────────────────────────
    const postings = await prisma.posting.findMany({ where: { journalEntry: { tenantId: t.id } }, select: { amount: true } });
    assert.equal(postings.reduce((s, r) => s + r.amount, 0n), 0n, '全部 postings 和为 0');
    const [bets, winsSum, rolls] = await Promise.all([
      prisma.providerTransaction.aggregate({ where: { provider: 'cryptogame', tenantId: t.id, type: 'BET' }, _sum: { amount: true } }),
      prisma.providerTransaction.aggregate({ where: { provider: 'cryptogame', tenantId: t.id, type: 'WIN' }, _sum: { amount: true } }),
      prisma.providerTransaction.aggregate({ where: { provider: 'cryptogame', tenantId: t.id, type: 'REFUND' }, _sum: { amount: true } }),
    ]);
    // turnover=70(20+50) payout=21(10+6+5) rollback=50(20+30) → GGR = -1
    assert.equal(bets._sum.amount, CENTS(70), '租户流水 $70');
    assert.equal(winsSum._sum.amount, CENTS(21), '租户派彩 $21');
    assert.equal(rolls._sum.amount, CENTS(50), '租户退款 $50');
    assert.equal((bets._sum.amount ?? 0n) - (winsSum._sum.amount ?? 0n) - (rolls._sum.amount ?? 0n), -CENTS(1), '分租户 GGR = 流水-派彩-退款(对方 §2 同口径)');
    ok('账本借贷相抵;分租户 GGR 口径与对方 §2 一致(拆账地基)');

    // ── ⑨ 营销接线:事件 → 订阅者 → 返水(锚带 cg: 前缀);返佣按天从 cg 注单汇总 ────
    await dispatchPendingBatch(); await dispatchPendingBatch();
    const rb = await prisma.rebateAccrualLog.findMany({ where: { tenantId: t.id }, orderBy: { anchor: 'asc' } });
    assert.deepEqual(rb.map((r) => r.anchor), ['cg:CGB-1', 'cg:CGB-2'], '返水锚 = cg:{txRef}(不与 PP 的 pp: 共域)');
    const rbRows = await prisma.rebateSettlement.findMany({ where: { tenantId: t.id, userId: alice.id } });
    assert.deepEqual([...new Set(rbRows.map((r) => r.groupKey))], [`rt:${CG_VENUE}`],
      '返水没落在「cryptogame × 加密指数」那一行场馆 —— 分类或厂商解析错了,新模型下的表现是未归属、一分不返');
    assert.equal(rbRows.reduce((s, r) => s + r.rebateCents, 0n), CENTS(7), '$70 流水 × 10% = $7');
    // 勘误(2026-09-17):原来这里断言逐局返佣(整轮只计一次 / `cg:{game}:{roundId}` 锚 / 按整局净亏 × 10%)。
    // 逐局净亏计佣已随 PRD `2026-09-17-referral-turnover-commission` 删除,改成按天从注单汇总有效投注;
    // 留下来仍然承重的是「cg 的注能被按天结算汇总到、归到 cryptoindex 场馆、回滚要扣掉」—— 用真结算接住。
    const refDateKey = rebateDateKey(new Date(), tenantTzOffsetMin(t));
    const refDay = await settleReferralDay(t, refDateKey, t.createdAt);
    const refRows = await prisma.referralDailyEarning.findMany({ where: { tenantId: t.id, dateKey: refDateKey } });
    // 期望值由 ⑧ 从流水表直接聚合出来的数推出(不调用被测的汇总内核):有效投注 = 流水 − 回滚。
    const expectTurnover = (bets._sum.amount ?? 0n) - (rolls._sum.amount ?? 0n);
    assert.equal(expectTurnover, CENTS(20), '前置:本租户 cg 净流水应为 $70 − $50 = $20');
    assert.equal(refRows.length, 1, `按天结算应恰好 1 行(alice → boss · 加密指数场馆 · 一级),实际 ${refRows.length} 行`);
    assert.equal(refRows[0].referrerId, boss.id, '佣金记给推广人');
    assert.equal(refRows[0].refereeId, alice.id, '下线是 alice');
    assert.equal(refRows[0].venueKey, CG_VENUE, '返佣没落在「cryptogame × 加密指数」那一行场馆 —— 分类或厂商解析错了');
    assert.equal(refRows[0].turnoverCents, expectTurnover, `有效投注应为 $20(回滚要扣掉),实际 $${Number(refRows[0].turnoverCents) / 100}`);
    assert.equal(refRows[0].amountCents, expectTurnover / 10n, `佣金应为 $20 × 10% = $2,实际 $${Number(refRows[0].amountCents) / 100}`);
    assert.equal(refDay.creditedCents, expectTurnover / 10n, '入账金额与行金额一致');
    ok(`营销接线:返水 cg: 锚 + cryptoindex 组 + 金额对;返佣按天汇总 cg 有效投注 $${Number(expectTurnover) / 100}(已扣回滚)→ 佣金 $${Number(refDay.creditedCents) / 100}`);

    // ── ⑩ 对账 + 孤儿扣款自愈(对方 recon API 由本进程的迷你服务器扮演)──────────
    // 布景:再下两注并把落库时间拨回 20 分钟前 —— CGB-ORPH 对方"查无此单"(孤儿),
    // CGB-OK 对方有(正常)。对方流水镜像我方全量,但抹掉 ORPH、加一笔我方没有的
    // THEIRS-EXTRA、把 CGW-1 金额错报成 11.00 —— 三类差异各摆一个。
    await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'RO', transactionId: 'CGB-ORPH', amount: '10.00' }); // 996→986
    await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'RK', transactionId: 'CGB-OK', amount: '5.00' });    // →981
    // **CGB-LOST:新旧判据的分界**(2026-07-28,B2)。对方流水里没有这笔交易(旧判据的
    // 单笔查询会返回 1006 → 误判成孤儿去退款),但对方**注单存在且已结算为输**
    // (final-state = LOST / refundable=false)。真实世界的对应场景:输局无 WIN 回调、
    // 且该笔 BET 因对方侧原因未进本批流水。退了就是白送玩家一笔钱。
    await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'RL', transactionId: 'CGB-LOST', amount: '4.00' });  // →977
    await prisma.providerTransaction.updateMany({
      where: { provider: 'cryptogame', txRef: { in: ['CGB-ORPH', 'CGB-OK', 'CGB-LOST'] } },
      data: { createdAt: new Date(Date.now() - 20 * 60_000) },
    });

    const oursAll = await prisma.providerTransaction.findMany({ where: { provider: 'cryptogame', tenantId: t.id } });
    const mirror = oursAll
      .filter((o) => o.txRef !== 'CGB-ORPH' && o.txRef !== 'CGB-LOST')
      .map((o) => ({
        transactionId: o.txRef,
        type: o.type === 'REFUND' ? 'ROLLBACK' : o.type,
        amount: o.txRef === 'CGW-1' ? '11.00' : (Number(o.amount) / 100).toFixed(2),
        status: 'CONFIRMED', playerId: o.userId, gameCode: 'sanguo', roundId: o.roundRef,
      }));
    mirror.push({ transactionId: 'THEIRS-EXTRA', type: 'WIN', amount: '3.00', status: 'CONFIRMED', playerId: alice.id, gameCode: 'sanguo', roundId: 'RX' });
    const knownTheirs = new Set(mirror.map((m) => m.transactionId));

    let mockEpoch = 'epoch-A';
    const mock = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as Record<string, unknown>;
        res.setHeader('content-type', 'application/json');
        if (req.url?.endsWith('/provider/recon/transactions')) {
          res.end(JSON.stringify({ code: 0, data: { items: mirror, nextCursor: null, hasMore: false } }));
        } else if (req.url?.endsWith('/provider/recon/transaction')) {
          const id = String(body.transactionId ?? '');
          res.end(knownTheirs.has(id)
            ? JSON.stringify({ code: 0, data: { transactionId: id, status: 'CONFIRMED' } })
            : JSON.stringify({ code: 1006, message: 'transaction_not_found' }));
        } else if (req.url?.endsWith('/provider/order/final-state')) {
          // 对方 v1.0 §8.7:**退款的唯一放行位**。三态都要能演练:
          //  · 我方有、对方无该注 → NOT_FOUND / refundable=true(可退,真孤儿);
          //  · 对方有该注且已派彩 → WON / refundable=false(**禁止退款**,否则与补推双付);
          //  · `CGB-LOST` 用来钉「查无交易但注单存在」这条分叉 —— 旧判据(单笔查询 1006)
          //    会误判成孤儿去退款,新判据必须拦住它。
          const id = String(body.betTxnId ?? '');
          // `ledgerEpoch`(对方 v1.4 §8.7):账本纪元。清库后必变 —— 我方据此区分
          // 「真孤儿」与「因清库而查无此单」。`mockEpoch` 可在用例里改,用来演练纪元变更。
          const ep = { ledgerEpoch: mockEpoch };
          if (id === 'CGB-LOST') {
            res.end(JSON.stringify({ code: 0, data: { ...ep, betTxnId: id, found: true, betState: 'LOST', settled: true, refundable: false } }));
          } else if (knownTheirs.has(id)) {
            res.end(JSON.stringify({ code: 0, data: { ...ep, betTxnId: id, found: true, betState: 'WON', settled: true, refundable: false } }));
          } else {
            res.end(JSON.stringify({ code: 0, data: { ...ep, betTxnId: id, found: false, betState: 'NOT_FOUND', settled: false, refundable: true } }));
          }
        } else {
          res.end(JSON.stringify({ code: 1008, message: 'unknown' }));
        }
      });
    });
    await new Promise<void>((r) => mock.listen(0, r));
    const mockPort = (mock.address() as { port: number }).port;
    // 对手盘地址写进后台那一行(不再设 env):写入口同步刷新本进程快照,下面的 recon 出站立刻打到模拟器。
    await configureIntegration(CRYPTOGAME_PROVIDER, { values: { ...CG_VALUES, apiBase: `http://127.0.0.1:${mockPort}` }, enabled: true }, 'e2e-cryptogame');

    try {
      const { reconcileTransactions, sweepOrphanBets, ORPHAN_WATERMARK_KEY, ORPHAN_RETRY_KEY } = await import('../src/lib/cryptogameRecon');
      // T02(D-262):孤儿扫描改成「水位之后按时间取」,水位与重试名单存在全库唯一的 SystemState 里。
      // 进门清掉,本段的布景注才一定在扫描面里(别的脚本留下的水位可能比它们晚)。
      const clearOrphanProgress = () => prisma.systemState.deleteMany({ where: { key: { in: [ORPHAN_WATERMARK_KEY, ORPHAN_RETRY_KEY] } } });
      await clearOrphanProgress();
      const rep = await reconcileTransactions(Date.now() - 3_600_000, Date.now() + 60_000);
      assert.ok(rep.missingOurs.includes('THEIRS-EXTRA'), '对方有我方无 → 进差异清单');
      assert.ok(rep.missingTheirs.includes('CGB-ORPH'), '我方有对方无 → 孤儿候选');
      assert.equal(rep.mismatched.length, 1, '恰好一笔金额不符');
      assert.equal(rep.mismatched[0].txRef, 'CGW-1', '金额错报被按数值比对抓住');
      ok('对账勾对:三类差异(对方多/我方多/金额不符)各就各位');

      // 开关默认关:**不许动钱**。这一步就是"孤儿自愈开关"的行为证伪。
      delete process.env.CRYPTOGAME_ORPHAN_REFUND;
      const offRun = await sweepOrphanBets({ graceMs: 60_000 });
      assert.equal(offRun.skippedFlagOff, true, '开关关 → 明确报告跳过(不静默)');
      assert.equal(await prisma.providerTransaction.count({ where: { provider: 'cryptogame', txRef: 'orphan:CGB-ORPH' } }), 0, '开关关 → 零退款');

      process.env.CRYPTOGAME_ORPHAN_REFUND = '1';
      const onRun = await sweepOrphanBets({ graceMs: 60_000 });
      // **退款放行位 = final-state.refundable**(v1.0 §8.7,2026-07-28 B2)。三笔分别验:
      //  · CGB-ORPH:对方无此注(NOT_FOUND/refundable=true)→ 退;
      //  · CGB-OK:对方有且已派彩(WON/refundable=false)→ 不退;
      //  · CGB-LOST:**对方流水里查无此交易、但注单存在且已结算(LOST/refundable=false)**
      //    → 不退。这一笔是新旧判据的分界:旧判据(单笔查询 1006)会误判成孤儿退款,
      //    与对方补推构成双付。它红了就说明放行位退回了旧判据。
      // **只断言本脚本自己造的那三笔**(2026-08-09 修)。孤儿扫描按设计是**全库**的,
      // 而这个脚本管不了全库 —— 测试库里任何一笔手工 UAT 留下的、没有结算的注,
      // 过了宽限期都会被它(正确地)退掉,于是 `deepEqual(全量, ['CGB-ORPH'])` 会因为
      // 一笔与本用例无关的残留而红,报错还指着孤儿判据(实撞:08-07 留下的 `uat-bet-*`)。
      // 断言的粒度要等于「这个脚本真正掌控的那个单位」。
      const mine = onRun.refunded.filter((r) => r.startsWith('CGB-'));
      assert.deepEqual(mine, ['CGB-ORPH'], '本脚本这三笔里,只退 refundable=true 的那笔');
      assert.ok(!onRun.refunded.includes('CGB-LOST'), '**注单已结算为输(refundable=false)绝不退款** —— 否则与补推双付');
      assert.ok(onRun.confirmedTheirs >= 2, 'CGB-OK 与 CGB-LOST 都被 final-state 挡下(confirmedTheirs 计数)');
      const balAfter = await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } });
      assert.equal(balAfter?.balance, CENTS(987), '孤儿 $10 退回(977+10);CGB-OK 与 CGB-LOST 分文不动');
      const again = await sweepOrphanBets({ graceMs: 60_000 });
      assert.deepEqual(again.refunded, [], '重复 sweep 零双退(退款行回指原注,再扫即跳过)');
      const postings2 = await prisma.posting.findMany({ where: { journalEntry: { tenantId: t.id } }, select: { amount: true } });
      assert.equal(postings2.reduce((s, r) => s + r.amount, 0n), 0n, '自愈后账本仍借贷相抵');
      ok('孤儿自愈:开关关不动钱 → 开后只退查无此单 → 重扫零双退 → 账本相抵');

      // ── C3-13 · 「撞了唯一约束就跳过」收窄之后的两个方向(2026-09-09 T06)──────
      //
      // 收窄前:这个 catch 的判据只有错误码,而它罩着的是**整个退款事务** ——
      // `postJournal` 的 `JournalEntry @@unique([tenantId,idempotencyKey])`、
      // `providerTransaction` 的 `(provider,txRef)`、以及 `reverseRoundEffects`
      // 内部所有写入。任何一张表抛 P2002 都被当成「已经退过了」跳过,而那笔
      // **既不进 refunded 也不进任何计数** —— 玩家被扣的钱没退回、服务状况页全绿。
      //
      // 这里用「预先占掉记账幂等键」造出「别的锚重了」:那条凭证不带 postings、
      // 一分钱不动,只是让 postJournal 撞上唯一约束。
      {
        await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'RC3', transactionId: 'CGB-ORPH3', amount: '4.00' });
        await prisma.providerTransaction.updateMany({
          where: { provider: 'cryptogame', txRef: 'CGB-ORPH3' }, data: { createdAt: new Date(Date.now() - 20 * 60_000) },
        });
        await prisma.journalEntry.create({
          data: { tenantId: t.id, type: 'ADJUSTMENT', reference: 'e2e:c3-13-squat', idempotencyKey: 'cryptogame:orphan-refund:CGB-ORPH3' },
        });
        const balBefore = (await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } }))!.balance;

        const clash = await sweepOrphanBets({ graceMs: 60_000 });
        assert.ok(!clash.refunded.includes('CGB-ORPH3'), '锚重了却报告成已退款');
        assert.ok(clash.failed >= 1,
          '撞了别的唯一约束被静默跳过 —— 玩家被扣的钱退不出去,而没有任何计数记下这件事(分诊 C3-13 的原样)');
        assert.match(clash.firstError ?? '', /CGB-ORPH3/,
          '失败首例没带上 ——「N 笔没退成」这句话无法开始排查');
        const balClash = (await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } }))!.balance;
        assert.equal(balClash, balBefore, '退款事务整体回滚,失败的那一轮不许动钱');
        assert.equal(
          await prisma.providerTransaction.count({ where: { provider: 'cryptogame', txRef: 'orphan:CGB-ORPH3' } }), 0,
          '退款腿没落地,却也没被算成失败的话,下一轮还会重试 —— 这里先确认它确实没落地');
        // **计数要有消费方**:服务状况页读的就是这个谓词(grep 不到消费方 = 假配置面)。
        //
        // ⚠️ **断言必须锚在「退款没成」这一维上,不能只判「谓词非 null」**(2026-09-09 实撞):
        // `epochAlert` 是一条**持久**的 SystemState 行,上一轮纪元用例写进去之后
        // 刻意不自动清(等人工核对)。于是在共享的 betting_test 里,这个谓词长期非 null ——
        // 只判非 null 的话,把 `failed` 那一段整个删掉照样绿(纪律 ②‴:守卫要红,
        // 得有一条用例真的走到它)。第一版就是这么写的,是这条 E2E 自己把它抓出来的。
        assert.match(DEGRADED_OF['cryptogame-orphan-sweep'](clash) ?? '', /笔孤儿注退款没成/,
          '有笔没退成而服务状况页不提这件事 —— 这一栏又变成没人读的计数');

        // 反方向:锚解开之后,同一笔必须退得出去,且这一轮**不许黄**
        // (正常的一轮被判成降级的话,这一行会永远黄着,真信号就埋在里面)。
        await prisma.journalEntry.deleteMany({ where: { tenantId: t.id, reference: 'e2e:c3-13-squat' } });
        const healed = await sweepOrphanBets({ graceMs: 60_000 });
        assert.ok(healed.refunded.includes('CGB-ORPH3'), '锚解开后仍退不出去 —— 收窄把正常路径也挡了');
        assert.equal(healed.failed, 0, '干净的一轮被算出失败');
        // 同上:这里判的也只有「退款没成」那一维 —— 别的维(纪元告警)可能因为
        // 上一轮用例留下的持久告警行而仍在开口,那是它自己的设计,不该由这条断言背。
        assert.doesNotMatch(DEGRADED_OF['cryptogame-orphan-sweep'](healed) ?? '', /笔孤儿注退款没成/,
          '干净的一轮被判成「有笔没退成」—— 这一行会常年黄着,真信号被埋掉');
        const balHealed = (await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } }))!.balance;
        assert.equal(balHealed, balBefore + CENTS(4), '自愈退款金额不对');
        ok('孤儿退款 C3-13:别的锚重了 → 不发钱但有计数+首例+页面开口;锚解开 → 照常退、不许黄');
      }

      // 并发下的**幂等**:两个 sweep 同时跑,只许退一笔,且不许把「竞态落败」记成失败。
      // (收窄后的 catch 正是靠「先回查归属」区分这两件事 —— 记成失败的话这一行会常年黄着。)
      {
        await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'RC4', transactionId: 'CGB-ORPH4', amount: '2.00' });
        await prisma.providerTransaction.updateMany({
          where: { provider: 'cryptogame', txRef: 'CGB-ORPH4' }, data: { createdAt: new Date(Date.now() - 20 * 60_000) },
        });
        const balBefore = (await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } }))!.balance;
        const [a, b] = await Promise.all([sweepOrphanBets({ graceMs: 60_000 }), sweepOrphanBets({ graceMs: 60_000 })]);
        const refunds = await prisma.providerTransaction.count({ where: { provider: 'cryptogame', txRef: 'orphan:CGB-ORPH4' } });
        assert.equal(refunds, 1, '并发 sweep 双退了');
        const balPar = (await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } }))!.balance;
        assert.equal(balPar, balBefore + CENTS(2), '并发退款金额不对(双退或没退)');
        assert.equal(a.failed + b.failed, 0, '幂等竞态落败被记成了失败 —— 这一行会常年黄着,真信号被埋掉');
        ok('孤儿退款 C3-13:两个 sweep 并发 → 恰好退一笔,竞态落败不计失败');
      }

    // ── **账本纪元闸**(对方 v1.4 §8.7)——这条路径**自动打钱**,必须有自动回归 ──────
    // 对方清库后,所有历史注都会返回 NOT_FOUND/refundable=true,与真孤儿无法区分。
    // 实测量化(生产 2026-07-30):当时 25 笔真实下注、合计 $405 在扫描窗口内。
    await call('bet', { playerId: alice.id, gameCode: 'sanguo', roundId: 'REP', transactionId: 'CGB-ORPH2', amount: '3.00' });
    await prisma.providerTransaction.updateMany({
      where: { provider: 'cryptogame', txRef: 'CGB-ORPH2' }, data: { createdAt: new Date(Date.now() - 20 * 60_000) },
    });
    const balBeforeEpoch = (await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } }))!.balance;

    // T02(D-262):前面几轮已把水位推过这些注,不清的话纪元段一笔候选都扫不到、纪元变更根本不会被看见。
    await clearOrphanProgress();
    mockEpoch = 'epoch-B'; // 模拟对方清库/重建
    const epochRun = await sweepOrphanBets({ graceMs: 60_000 });
    assert.deepEqual(epochRun.refunded, [], '**纪元变更后必须零退款** —— 否则对方清一次库我方就自动赔一轮');
    assert.ok(epochRun.epochChanged, '纪元变更没有产生信号 —— 静默通过比退错钱更糟');
    const balAfterEpoch = (await prisma.account.findFirst({ where: { tenantId: t.id, userId: alice.id, type: 'USER' } }))!.balance;
    assert.equal(balAfterEpoch, balBeforeEpoch, '纪元变更期间余额不许动');

    // 对方不返回纪元(旧版本 / 字段被摘掉)→ 同样不许退(fail-closed)
    mockEpoch = '';
    const noEpochRun = await sweepOrphanBets({ graceMs: 60_000 });
    assert.deepEqual(noEpochRun.refunded, [], '拿不到纪元时仍退款 —— "不知道对方账本是不是那本"就自动打钱');
    assert.ok(noEpochRun.blockedNoEpoch > 0, '无纪元拒退没有计数 —— 长期静默会让人以为一切正常');
    ok('账本纪元闸:纪元变更零退款 + 整轮中止信号 + 无纪元 fail-closed');

    // (2026-08-06)分租户拆账原来在这里断言,已随 `tenantSplit` 退役 ——
    // 它按落库时刻/毫秒区间取数、不排除孤儿、不分流超窗回滚,与日/月账单四处口径不同。
    // 新的分租户成本分摊在结算层(`tenantAllocForPeriod`),口径与账单同源,
    // 断言在 `test/cryptogameDayBuckets.test.ts`(结构性不变量)与结算 E2E 里。

      // 商业结算层的 E2E 独立成 `scripts/e2e-cryptogame-settlement.ts` ——
      // 它是服务层(不经钱包 HTTP),挂在这条链路后面的话,钱包侧任一断言红就连带测不到。
    } finally {
      mock.close();
      delete process.env.CRYPTOGAME_ORPHAN_REFUND;
    }

    console.log(`\n✅ cryptogame 钱包 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('❌ E2E 失败:', e); process.exit(1); });
