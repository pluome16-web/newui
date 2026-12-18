// 「资金监控」页 · HTTP + 直调 E2E(T29,战役「对账优化」)。只连 betting_test;
// 自建租户 + 自签会话(不依赖外部夹具),按 `BASE_URL` 打一个真在跑的实例
// (与 `e2e-recon-exceptions-http.ts` 同一套写法,已登记进 `scripts/test-rewards.mjs` 的 httpSteps)。
//
// 单独手跑:BASE_URL=http://localhost:3101 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-monitor.ts
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// ① 卡单三线:不造任何卡单 → 三线全 0;各造一张超时的 QUEUED 出款 / CONFIRMING 充值 /
//    SENT 出款 → 新接口三线计数各 +1,列表与计数一致。
// ② 燃料四格:`checkFuelLevels`(IO 编排层,`src/lib/fuelMonitor.ts`)直调 + 注入取余额桩 ——
//    queuedCount / predictedTxCount24h 来自真实 DB 计数(不是手填),只有 nativeBalance 由桩控制。
//    红(< 当前排队所需)/ 黄(够排队但 < 未来 24h 预计)/ 绿(两道都过)/ 核不了(取数失败)。
// ③ 签名器心跳:`signer:<tenantId>` SystemState 心跳(与服务状况页同一份,不是 `custody.observedAt`
//    ——已核实它只在国库地址变化时才写,不能当心跳,见 route.ts 文件头注释)。很新 → 正常;
//    超过门槛 → 停了;未配置签名器 → 「未启用」(不是红)。
// ④ 隔离:无 `recon.manage` 的操作员 → 403;租户 B 的操作员看不到 A 的数(401,压根拿不到 A 的会话);
//    未登录 → 401。
// ⑤ 旧接口(`funds/route.ts`)搬走的字段不再下发:`anomalies` / `health` / `externalBalance` /
//    `externalAsOf` / `sweep.mismatchCount` 一个都不在旧接口响应体里,防两处各算一次。
//    (2026-09-29 T28:偿付 / 账本两块也搬去「资金安全」页,旧接口只剩充提按状态三组数据。)
//    (2026-09-29 T18:旧接口删除 → 404;同一路径的对账总览接口同样不许下发这几样 —— 卡单只给链接,不另算。)
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { setTreasuryAddresses, setPayoutSecret } from '../src/lib/custody';
import { checkFuelLevels } from '../src/lib/fuelMonitor';
import { PAYOUT_FEE_CAP } from '../src/lib/payoutRetrySpec';
import { networkConfig } from '../src/lib/networks';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const ago = (min: number) => new Date(Date.now() - min * 60_000);

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t29-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t29-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T29 ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const NET_A = 'ARBITRUM_SEPOLIA' as const; // 卡单三线 / 签名器心跳用
  const NET_FUEL = 'NILE' as const;          // 燃料水位用(与上面隔开,queuedCount 不互相污染)
  const TREASURY_EVM = '0x' + '00'.repeat(19) + 'aa';
  const PAYEE = '0x' + '00'.repeat(19) + '01';
  const DEP_ADDR = '0x' + '00'.repeat(19) + '02';

  const t = await prisma.tenant.create({ data: { slug: `e2e-t29-${stamp}`, name: 'T29 资金监控 E2E' } });
  trackTenant(t.id);
  const tenantId = t.id;

  const withPerm = await seedOperator(tenantId, ['recon.manage'], 'with-perm');
  const noPerm = await seedOperator(tenantId, ['approvals.review'], 'no-perm'); // 本租户在职,但没有 recon.manage

  const t2 = await prisma.tenant.create({ data: { slug: `e2e-t29-b-${stamp}`, name: 'T29 资金监控 E2E · 租户B' } });
  trackTenant(t2.id);
  const opB = await seedOperator(t2.id, ['recon.manage'], 'tenant-b');

  const cookieOf = (token: string) => `${COOKIE}=${token}`;
  async function call(path: string, token?: string) {
    const res = await fetch(`${BASE}${path}`, { headers: token ? { cookie: cookieOf(token) } : {} });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* keep text */ }
    return { status: res.status, json: json as Record<string, unknown> | null, text };
  }

  await setTreasuryAddresses(tenantId, 'EVM', [TREASURY_EVM]);
  const cfgA = networkConfig(NET_A);
  const tokenA = cfgA.payoutToken!;

  // ════════════════════════════════════════════════════════════════════════
  // ① 卡单三线:先证明测量工具是对的 —— 空租户三线全 0
  // ════════════════════════════════════════════════════════════════════════
  console.log('① 卡单三线');
  const zero = await call('/api/admin/reconciliation/monitor', withPerm.token);
  check('空租户:接口 200', zero.status === 200, JSON.stringify(zero.json));
  const zd = zero.json?.data as Record<string, unknown> | undefined;
  const zAnom = zd?.anomalies as Record<string, unknown> | undefined;
  check('空租户:三线全 0', zAnom?.stuckQueuedTotal === 0 && zAnom?.stuckSentTotal === 0 && zAnom?.longConfirmingTotal === 0,
    JSON.stringify(zAnom));

  // 待打款:QUEUED,updatedAt 回拨到超时,从没被领过(退回 updatedAt 锚)
  const queuedTx = await prisma.transaction.create({
    data: {
      tenantId, userId: (await prisma.user.create({ data: { tenantId, username: `t29-u1-${stamp}`, passwordHash: 'x'.repeat(60) } })).id,
      type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: 5000n,
      network: NET_A, toAddress: PAYEE, payoutTokenContract: tokenA.contract, payoutTokenDecimals: tokenA.decimals,
      metadata: { netCents: '5000', feeCents: '0' }, payoutStatus: 'QUEUED', updatedAt: ago(20),
    } as never,
  });
  // 已广播未确认:SENT,updatedAt 回拨到超时
  const sentTx = await prisma.transaction.create({
    data: {
      tenantId, userId: queuedTx.userId, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: 3300n,
      network: NET_A, toAddress: PAYEE, txHash: '0x' + 'c3'.repeat(32), payoutTokenContract: tokenA.contract, payoutTokenDecimals: tokenA.decimals,
      metadata: { netCents: '3300', feeCents: '0' }, payoutStatus: 'SENT', updatedAt: ago(40),
    } as never,
  });
  // 充值长时间确认中:CONFIRMING,updatedAt 回拨到超时
  const confirmingOrder = await prisma.depositOrder.create({
    data: {
      tenantId, userId: queuedTx.userId, method: 'CRYPTO', channel: NET_A.toLowerCase(), externalId: `t29-dep-${stamp}:0`,
      status: 'CONFIRMING', address: DEP_ADDR, network: NET_A, tokenContract: tokenA.contract,
      txHash: '0x' + 'd4'.repeat(32), logIndex: 0, receivedBaseUnits: 100n * (10n ** BigInt(tokenA.decimals)),
      requestedCurrency: tokenA.symbol, requestedAmount: '100', confirmations: 0, updatedAt: ago(40),
    },
  });

  const withData = await call('/api/admin/reconciliation/monitor', withPerm.token);
  const wd = withData.json?.data as Record<string, unknown> | undefined;
  const wAnom = wd?.anomalies as { stuckQueuedTotal: number; stuckSentTotal: number; longConfirmingTotal: number;
    stuckQueued: { id: string }[]; stuckSent: { id: string }[]; longConfirming: { id: string }[] } | undefined;
  check('造三张之后:三线计数各 +1', wAnom?.stuckQueuedTotal === 1 && wAnom?.stuckSentTotal === 1 && wAnom?.longConfirmingTotal === 1,
    JSON.stringify(wAnom));
  check('列表与计数一致 · 待打款', !!wAnom?.stuckQueued.some((x) => x.id === queuedTx.id));
  check('列表与计数一致 · 已广播未确认', !!wAnom?.stuckSent.some((x) => x.id === sentTx.id));
  check('列表与计数一致 · 充值确认中', !!wAnom?.longConfirming.some((x) => x.id === confirmingOrder.id));

  // ════════════════════════════════════════════════════════════════════════
  // ② 燃料四格(直调 `checkFuelLevels`,queuedCount / predictedTxCount24h 来自真实 DB 计数)
  // ════════════════════════════════════════════════════════════════════════
  console.log('② 燃料四格');
  await setTreasuryAddresses(tenantId, 'TRON', ['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf']); // 合法格式即可,不上真链
  const cfgFuel = networkConfig(NET_FUEL);
  const tokenFuel = cfgFuel.payoutToken!;
  // 1 笔 QUEUED(needNow = PAYOUT_FEE_CAP.TRON × 1)
  await prisma.transaction.create({
    data: {
      tenantId, userId: queuedTx.userId, type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: 1000n,
      network: NET_FUEL, toAddress: PAYEE, payoutTokenContract: tokenFuel.contract, payoutTokenDecimals: tokenFuel.decimals,
      metadata: { netCents: '1000', feeCents: '0' }, payoutStatus: 'QUEUED',
    } as never,
  });
  // 21 笔归集回报(近 7 日),日均 3 笔 → needFuture = PAYOUT_FEE_CAP.TRON × 3
  await prisma.sweepRecord.createMany({
    data: Array.from({ length: 21 }, (_, i) => ({
      tenantId, network: NET_FUEL, fromAddress: `TFuelFrom${i}`, toAddress: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf',
      baseUnits: 1_000_000n, usdCents: 100n, txHash: `t29-fuel-sweep-${stamp}-${i}`, tokenContract: tokenFuel.contract.toLowerCase(),
      createdAt: ago(60 * 24 * 3), // 3 天前,落在「近 7 日」窗口内
    })),
  });

  const tenantRow = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const needNow = PAYOUT_FEE_CAP.TRON * 1n;
  const needFuture = PAYOUT_FEE_CAP.TRON * 3n;

  const fuelRedRows = await checkFuelLevels(tenantRow, async () => needNow - 1n);
  const fuelRed = fuelRedRows.find((r) => r.network === NET_FUEL);
  check('燃料 · 红:余额低于当前排队所需', fuelRed?.level === 'red', JSON.stringify(fuelRed));
  check('燃料 · 红:queuedCount 来自真实 DB 计数(=1)', fuelRed?.queuedCount === 1, String(fuelRed?.queuedCount));
  check('燃料 · 红:predictedTxCount24h 来自真实 7 日日均(21/7=3)', fuelRed?.predictedTxCount24h === 3, String(fuelRed?.predictedTxCount24h));

  const fuelYellowRows = await checkFuelLevels(tenantRow, async () => needNow);
  const fuelYellow = fuelYellowRows.find((r) => r.network === NET_FUEL);
  check('燃料 · 黄:够当前排队但不够未来 24h 预计', fuelYellow?.level === 'yellow', JSON.stringify(fuelYellow));

  const fuelGreenRows = await checkFuelLevels(tenantRow, async () => needFuture);
  const fuelGreen = fuelGreenRows.find((r) => r.network === NET_FUEL);
  check('燃料 · 绿:两道门槛都过', fuelGreen?.level === 'green', JSON.stringify(fuelGreen));

  const fuelUnknownRows = await checkFuelLevels(tenantRow, async () => { throw new Error('模拟取数失败'); });
  const fuelUnknown = fuelUnknownRows.find((r) => r.network === NET_FUEL);
  check('燃料 · 核不了:取数失败不当 0', fuelUnknown?.level === 'unknown' && fuelUnknown?.nativeBalance === null, JSON.stringify(fuelUnknown));

  // 没有已知金库地址的链:另建一个没登记过任何国库地址的租户,直接查不了(不报也不当 0)
  const tNoTreasury = await prisma.tenant.create({ data: { slug: `e2e-t29-notreasury-${stamp}`, name: 'T29 无金库地址' } });
  trackTenant(tNoTreasury.id);
  await prisma.transaction.create({
    data: {
      tenantId: tNoTreasury.id,
      userId: (await prisma.user.create({ data: { tenantId: tNoTreasury.id, username: `t29-u2-${stamp}`, passwordHash: 'x'.repeat(60) } })).id,
      type: 'WITHDRAWAL', status: 'PROCESSING', currency: 'USD', amount: 1000n,
      network: NET_FUEL, toAddress: PAYEE, payoutTokenContract: tokenFuel.contract, payoutTokenDecimals: tokenFuel.decimals,
      metadata: { netCents: '1000', feeCents: '0' }, payoutStatus: 'QUEUED',
    } as never,
  });
  const tNoTreasuryRow = await prisma.tenant.findUniqueOrThrow({ where: { id: tNoTreasury.id } });
  const noTreasuryRows = await checkFuelLevels(tNoTreasuryRow, async () => { throw new Error('不该被调用 —— 没有金库地址时不该去取余额'); });
  const noTreasuryRow = noTreasuryRows.find((r) => r.network === NET_FUEL);
  check('燃料 · 没有已知金库地址:查不了(不报也不当 0)', noTreasuryRow?.level === 'unknown' && noTreasuryRow?.nativeBalance === null, JSON.stringify(noTreasuryRow));

  // ════════════════════════════════════════════════════════════════════════
  // ③ 签名器心跳
  // ════════════════════════════════════════════════════════════════════════
  console.log('③ 签名器心跳');
  const unconfigured = await call('/api/admin/reconciliation/monitor', withPerm.token);
  const uHealth = (unconfigured.json?.data as Record<string, unknown> | undefined)?.health as Record<string, unknown> | undefined;
  check('未配置签名器 → 「未启用」(不是红)', (uHealth?.signerHeartbeat as { state: string } | undefined)?.state === 'unconfigured', JSON.stringify(uHealth?.signerHeartbeat));

  await setPayoutSecret(tenantId, 'e2e-t29-payout-secret-0123456789');
  // 服务端读的是带版本号的租户缓存(`versionedCache.ts`:改配置后 bump,别的进程最多 2 秒后重载)。写完签名器密钥
  // 立刻请求会读到旧配置(「未启用」)—— T28 之前这里就稳定红两条(T18 摸底查实)。按 `e2e-demo-mode.ts` 先例等一拍;
  // 只改测试,不改缓存。
  await new Promise((r) => setTimeout(r, 2500));
  await prisma.systemState.upsert({ where: { key: `signer:${tenantId}` }, create: { key: `signer:${tenantId}`, value: 'pm2' }, update: { value: 'pm2', updatedAt: new Date() } });
  const fresh = await call('/api/admin/reconciliation/monitor', withPerm.token);
  const fHealth = (fresh.json?.data as Record<string, unknown> | undefined)?.health as Record<string, unknown> | undefined;
  check('配置了签名器 + 刚领过单 → 正常', (fHealth?.signerHeartbeat as { state: string } | undefined)?.state === 'ok', JSON.stringify(fHealth?.signerHeartbeat));

  await prisma.systemState.update({ where: { key: `signer:${tenantId}` }, data: { updatedAt: ago(5) } });
  const stale = await call('/api/admin/reconciliation/monitor', withPerm.token);
  const sHealth = (stale.json?.data as Record<string, unknown> | undefined)?.health as Record<string, unknown> | undefined;
  check('配置了签名器 + 5 分钟没领单(> 门槛 45 秒) → 停了', (sHealth?.signerHeartbeat as { state: string } | undefined)?.state === 'stale', JSON.stringify(sHealth?.signerHeartbeat));

  // ════════════════════════════════════════════════════════════════════════
  // ④ 隔离:无权限 403 · 跨租户 401(压根拿不到 A 的会话)· 未登录 401
  // ════════════════════════════════════════════════════════════════════════
  console.log('④ 隔离');
  const forbidden = await call('/api/admin/reconciliation/monitor', noPerm.token);
  check('无 recon.manage 的本租户操作员 → 403', forbidden.status === 403, JSON.stringify(forbidden.json));

  const crossTenant = await call('/api/admin/reconciliation/monitor', opB.token);
  const bData = crossTenant.json?.data as Record<string, unknown> | undefined;
  const bAnom = bData?.anomalies as Record<string, unknown> | undefined;
  check('租户 B 的操作员拿到的是 B 自己的数(三线全 0,看不到 A 造的三张)', crossTenant.status === 200
    && bAnom?.stuckQueuedTotal === 0 && bAnom?.stuckSentTotal === 0 && bAnom?.longConfirmingTotal === 0, JSON.stringify(bAnom));

  const noAuth = await call('/api/admin/reconciliation/monitor');
  check('未登录 → 401', noAuth.status === 401, String(noAuth.status));

  // ════════════════════════════════════════════════════════════════════════
  // ⑤ 旧接口(`funds/route.ts`)搬走的字段不再下发
  // ════════════════════════════════════════════════════════════════════════
  console.log('⑤ 旧接口已删、总览不另算');
  const oldRes = await call('/api/admin/reconciliation/funds', withPerm.token);
  check('旧接口 funds 已删 → 404(T18:充提按状态三栏改由对账总览接口下发)', oldRes.status === 404, String(oldRes.status));
  const ovRes = await call('/api/admin/reconciliation/overview', withPerm.token);
  check('对账总览接口 200', ovRes.status === 200, String(ovRes.status));
  const ovData = ovRes.json?.data as Record<string, unknown> | undefined;
  for (const k of ['anomalies', 'health', 'externalBalance', 'externalAsOf', 'sweep']) {
    check(`对账总览不下发 ${k}(卡单 / 扫链 / 签名器 / 外部头寸在资金监控页,总览只给链接)`, ovData !== undefined && !(k in ovData));
  }
  check('对账总览响应体里没有卡单三线的字段', !/stuckQueuedTotal|stuckSentTotal|longConfirmingTotal|signerHeartbeat/.test(ovRes.text));
  const ovFunds = ovData?.funds as Record<string, unknown> | undefined;
  check('对账总览下发充提按状态三组数据(T18 接走)', ovFunds !== undefined && ['deposits', 'withdrawalsByStatus', 'withdrawalsByPayout'].every((k) => Array.isArray(ovFunds[k])));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T29 资金监控 E2E');
