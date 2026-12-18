// 不明来款 · 补金额 / 堵漏 / 挂账 / 认领给玩家 E2E(T12a,战役「对账优化」,D-583 / D-586 / D-587 / D-588)。
// 只连 betting_test;自建租户 + 自签会话;链上全用桩(`recordRun` / `recordObservation` 直接写取数层结论,
// D01 的按哈希点查注入 `pointQuery` 桩),不调任何真实 RPC。HTTP 部分按 `BASE_URL` 打一个真在跑的实例。
//
// 单独手跑:BASE_URL=http://localhost:3171 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-unidentified-inflow.ts
//
// ── 它证明什么(任务卡第 3 节 ①–⑩)──────────────────────────────────────────────
// ① 补金额:国库转入 → 不明来款单上金额 / 代币 / 美元分与桩一致(读库);≥ 门槛(= 人工入账单笔上限)→ 严重;
//    存量「已关闭、没金额」的单这一轮补不上金额、也不被重开。
// ② 堵漏:对不明来款单「确认无需处理」被拒(原因可读、单子没动);「确认不追回」可选,按 T30 门槛进复核 / 直接关。
// ③ 挂账:挂账 → parkedSince 有值、状态不变、时间线 + 审计各一条;取消挂账;并发两次只成一次。
// ④ 90 天:parkedSince 拨到 91 天前 → 升严重 + 时间线 + 审计(再扫一次不重复);之后照常认领(规则不变),
//    挂账中的单直接认领 / 确认不追回 → parkedSince 清空 + 时间线一条。
// ⑤ 认领:玩家余额 + 金额(读余额与分录,借贷相抵)· 订单号写回 · 单关为「已补入账」· 分录幂等键 = D20 已登记格式(直接断言)。
// ⑥ 不重复:同一张单认领两次 / 两个运营并发认领 → 只入账一次;同一哈希已被人工补记过 → 认领被拒。
// ⑦ 代币:快照是 USDC、这条链的出款币是 USDT → 按 USDC 入账(订单币种 / 合约读库)。
// ⑧ 闸:上限 $1,000、总开关关 → $500 当场入账;$5,000 进审批、提交人自批被拒、第二人批后入账;
//    总开关开 → $500 也进审批;上限配 0 → $5,000 跟总开关走(关着 = 当场入账)。
// ⑨ 隔离与权限:别的租户的单认领 / 挂账不了;玩家必须是本租户(搜不到、提交被拒);无 recon.manage 403;未登录 401。
// ⑩ D20 回归:认领后跑一轮 D01(含 D20),不产生「单据↔凭证断链」;已认领的单不被重开。
// 另:关单失败有信号 —— 入账成功、关单失败(审计写入注入故障)→ 单子转「处理中」+ 时间线 + 审计各一条;
//    重试只补关单、不入第二次。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { runD01ForTenantNetwork, ledgerLinkCheckForOrder, type PointQuery } from '../src/lib/cryptoRecon';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { d01DedupeKeyForChainFact } from '../src/lib/cryptoReconSpec';
import { closeReasonAppliesToKind } from '../src/lib/reconExceptionSpec';
import { networkConfig } from '../src/lib/networks';
import { promoteStaleParkedExceptions } from '../src/lib/reconExceptionEscalate';
import { submitInflowClaim } from '../src/lib/inflowClaim';
import { _setAuditFailureForTest } from '../src/lib/audit';
import { runE2E, trackTenant, purgeTenants, countTenantRows } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';
import type { DepositNetwork } from '@prisma/client';

assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3171';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (n: number) => crypto.randomBytes(n).toString('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const ARB: DepositNetwork = 'ARBITRUM_SEPOLIA';
const ETH: DepositNetwork = 'ETHEREUM';
const ARB_USDC = networkConfig(ARB).tokens.find((t) => t.symbol === 'USDC');
const ETH_CFG = networkConfig(ETH);
const ETH_USDC = ETH_CFG.tokens.find((t) => t.symbol === 'USDC');
const usdc = (dollars: number) => BigInt(dollars) * 1_000_000n; // USDC 6 位精度(下面有夹具自检)

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t12a-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t12a-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T12a ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

interface Resp { status: number; body: Record<string, unknown> }
async function call(token: string | null, path: string, body?: unknown): Promise<Resp> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers.cookie = `${COOKIE}=${token}`;
  const r = await fetch(`${BASE}${path}`, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let parsed: Record<string, unknown> = {};
  try { parsed = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { parsed = { raw: text }; }
  return { status: r.status, body: parsed };
}
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
const errOf = (r: Resp) => String(r.body.error ?? '');

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  // ── 夹具自检:代币前提不成立就别往下跑(否则 ⑦ 测的不是「非出款币」)──────────────
  check('夹具自检:ARBITRUM_SEPOLIA 有 USDC 且 6 位精度', !!ARB_USDC && ARB_USDC.decimals === 6, j(ARB_USDC));
  check('夹具自检:ETHEREUM 出款币是 USDT', ETH_CFG.payoutToken?.symbol === 'USDT', j(ETH_CFG.payoutToken));
  check('夹具自检:ETHEREUM 另有 USDC(6 位)且合约与出款币不同', !!ETH_USDC && ETH_USDC.decimals === 6 && ETH_USDC.contract !== ETH_CFG.payoutToken?.contract, j(ETH_USDC));
  if (failed) throw new Error('夹具前提不成立');

  const stamp = Date.now();
  const treasury = `0x${hex(20)}`;
  const tenantA = await prisma.tenant.create({
    data: {
      slug: `e2e-t12a-a-${stamp}`, name: 'T12a 不明来款 E2E · A', status: 'ACTIVE',
      config: {
        timezone: 0,
        custody: { enabled: [ARB, ETH], evm: { verified: true }, treasury: { evm: [treasury] } },
        deposit: { manualCreditMaxUsd: 1000 },
        approvals: { enabled: false },
      },
    },
  });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({
    data: { slug: `e2e-t12a-b-${stamp}`, name: 'T12a 不明来款 E2E · B(隔离对照)', status: 'ACTIVE', config: { timezone: 0 } },
  });
  trackTenant(tenantB.id);

  const pno = () => `9${crypto.randomInt(100_000_000, 999_999_999)}`;
  const playerA = await prisma.user.create({ data: { tenantId: tenantA.id, username: `t12a-pa-${stamp}`, passwordHash: 'x'.repeat(60), playerNo: pno(), telegram: `tg_t12a_${stamp}` } });
  const playerB = await prisma.user.create({ data: { tenantId: tenantB.id, username: `t12a-pb-${stamp}`, passwordHash: 'x'.repeat(60), playerNo: pno() } });
  const depAddrA = `0x${hex(20)}`;
  await prisma.depositAddress.create({ data: { tenantId: tenantA.id, userId: playerA.id, family: 'EVM', address: depAddrA, derivationIndex: 992_000 + Math.floor(Math.random() * 7000), watchUntil: new Date(Date.now() + 86_400_000) } });

  const opA = await seedOperator(tenantA.id, ['recon.manage', 'approvals.review', 'deposits.review'], 'opa');
  const opC = await seedOperator(tenantA.id, ['recon.manage'], 'opc');
  const approver = await seedOperator(tenantA.id, ['approvals.review', 'recon.manage'], 'approver');
  const noPerm = await seedOperator(tenantA.id, ['approvals.review', 'deposits.review'], 'noperm');
  const opB = await seedOperator(tenantB.id, ['recon.manage', 'approvals.review'], 'opb');

  const balanceOf = async (userId: string, tenantId = tenantA.id) =>
    (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
  const excOf = (id: string) => prisma.reconException.findUniqueOrThrow({ where: { id } });
  const notesOf = (id: string) => prisma.reconExceptionNote.findMany({ where: { tenantId: tenantA.id, exceptionId: id }, orderBy: { createdAt: 'asc' } });
  const auditsOf = (action: string, targetId: string) => prisma.auditLog.findMany({ where: { tenantId: tenantA.id, action, targetId } });
  const claimOrders = (exceptionId: string) => prisma.depositOrder.findMany({
    where: { tenantId: tenantA.id, metadata: { path: ['claimExceptionId'], equals: exceptionId } }, orderBy: { createdAt: 'asc' },
  });
  const setConfig = async (mut: (c: Record<string, unknown>) => void) => {
    await updateTenantConfig(tenantA.id, mut);
    await sleep(2600); // 实例的租户配置缓存 ≤2s 重载
  };

  // ══ 链上夹具:今天(UTC)窗口已核完 + 一批国库转入观测(桩)═══════════════════════════
  const today = tenantDayStr(new Date(), 0);
  for (const net of [ARB, ETH]) {
    await recordRun({
      tenantId: tenantA.id, dimension: chainDimensionOf(net), windowDate: today, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
      consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
    });
  }
  /** 「链上」这一侧的全部转账:点查桩只认这里登记过的(网络 · 哈希 · 日志位),金额按登记值比。 */
  const chain = new Map<string, { baseUnits: bigint; to: string }>();
  const txOf = () => `0x${hex(32)}`;
  async function inflow(net: DepositNetwork, dollars: number, opts: { token?: string; logIndex?: number } = {}) {
    const txHash = txOf();
    const logIndex = opts.logIndex ?? 0;
    const baseUnits = usdc(dollars);
    const from = `0x${hex(20)}`;
    await recordObservation({
      tenantId: tenantA.id, dimension: chainDimensionOf(net), windowDate: today, sourceKind: 'SAME_SOURCE',
      factKey: `${txHash}:${logIndex}`,
      raw: { transactionHash: txHash, logIndex, from, to: treasury, value: baseUnits.toString(), token: opts.token ?? 'USDC', blockNumber: 7_000_000 + logIndex },
    });
    chain.set(`${net}:${txHash}:${logIndex}`, { baseUnits, to: treasury });
    return { net, txHash, logIndex, baseUnits, from, dollars };
  }
  const tx500a = await inflow(ARB, 500);            // ⑤ ⑧a
  const tx5000a = await inflow(ARB, 5000);          // ① 严重 · ⑧b 强制审批
  const tx500b = await inflow(ARB, 500, { logIndex: 3 }); // ⑧c 总开关开
  const tx5000b = await inflow(ARB, 5000);          // ⑧d 上限 0
  const tx500c = await inflow(ARB, 500);            // ② 确认不追回 → 复核
  const tx50n = await inflow(ARB, 50);              // ② 确认无需处理被拒 · ⑨ 隔离
  const tx60m = await inflow(ARB, 60);              // ⑥ 已被人工补记
  const tx70c = await inflow(ARB, 70);              // ⑥ 并发
  const tx40p = await inflow(ARB, 40);              // ③ ④ 挂账 → 90 天 → 认领
  const tx30u = await inflow(ARB, 30);              // ④ 挂账 → 确认不追回
  const tx20f = await inflow(ARB, 20);              // 关单失败有信号
  const txStock = await inflow(ARB, 10);            // ① 存量已关闭单不重开
  const txEth = await inflow(ETH, 80);              // ⑦ 非出款币

  // 存量:T12a 之前建的、已关闭、没金额的不明来款单(同一事实键)
  const stockKey = d01DedupeKeyForChainFact('unidentified_inflow', ARB, { txHash: txStock.txHash, logIndex: 0, factKey: `${txStock.txHash}:0` });
  const stock = await prisma.reconException.create({
    data: {
      tenantId: tenantA.id, source: 'SYSTEM', status: 'CLOSED', severity: 'NORMAL', dimension: 'D01', kind: 'unidentified_inflow',
      dedupeKey: stockKey, chainRef: txStock.txHash, oursSnapshot: {}, theirsSnapshot: {}, closeReason: 'CONFIRMED_NO_ACTION',
      firstSeenAt: new Date(), lastSeenAt: new Date(), seenCount: 1, dueAt: new Date(), escalationLevel: 0, version: 0, closedAt: new Date(),
    },
  });

  // 存量:T12a 之前建的、**还开着**、没金额的不明来款单(这一轮窗口里没有它的观测,补不上金额)——
  // 原来的漏洞就在这种单上:差额为空 = 「确认无需处理」的门(D-583)。
  const stockOpenTx = txOf();
  const stockOpen = await prisma.reconException.create({
    data: {
      tenantId: tenantA.id, source: 'SYSTEM', status: 'OPEN', severity: 'NORMAL', dimension: 'D01', kind: 'unidentified_inflow',
      dedupeKey: `D01:unidentified_inflow:${ARB}:${stockOpenTx}:0`, chainRef: stockOpenTx, oursSnapshot: {},
      theirsSnapshot: { txHash: stockOpenTx, logIndex: 0, from: `0x${hex(20)}`, to: treasury, valueBaseUnits: usdc(15).toString(), tokenSymbol: 'USDC', decimals: 6 },
      firstSeenAt: new Date(), lastSeenAt: new Date(), seenCount: 1, dueAt: new Date(Date.now() + 86_400_000), escalationLevel: 0, version: 0,
    },
  });

  const excBefore = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
  check('夹具自检:开跑前差错单只有那两张存量单', excBefore === 2, String(excBefore));

  /** 点查桩:按(租户 · 网络 · 哈希 · 日志位)查登记过的链上转账,金额与我方订单记的比。喂错任何一项 → 查不到。 */
  const pointQuery: PointQuery = async ({ tenant, network, txHash, logIndex, receivedBaseUnits }) => {
    if (tenant.id !== tenantA.id) return { found: false };
    const hit = chain.get(`${network}:${txHash.toLowerCase()}:${logIndex ?? 0}`);
    if (!hit) return { found: false };
    return { found: true, equalAmount: hit.baseUnits === receivedBaseUnits };
  };
  const probe = await pointQuery({ tenant: tenantA, network: ARB, txHash: txOf(), logIndex: 0, receivedBaseUnits: usdc(500) });
  check('桩自检:喂一个没登记的哈希 → 查不到', 'found' in probe && probe.found === false, j(probe));
  const probeIdx = await pointQuery({ tenant: tenantA, network: ARB, txHash: tx500a.txHash, logIndex: 9, receivedBaseUnits: tx500a.baseUnits });
  check('桩自检:哈希对、日志位错 → 查不到', 'found' in probeIdx && probeIdx.found === false, j(probeIdx));
  const probeNet = await pointQuery({ tenant: tenantA, network: ETH, txHash: tx500a.txHash, logIndex: 0, receivedBaseUnits: tx500a.baseUnits });
  check('桩自检:哈希对、网络错 → 查不到', 'found' in probeNet && probeNet.found === false, j(probeNet));

  const rArb = await runD01ForTenantNetwork(tenantA, ARB, today, { pointQuery });
  const rEth = await runD01ForTenantNetwork(tenantA, ETH, today, { pointQuery });
  console.log('D01 首轮:', j({ arb: rArb.status, eth: rEth.status }));

  const byTx = async (t: { txHash: string }) => prisma.reconException.findFirstOrThrow({
    where: { tenantId: tenantA.id, dimension: 'D01', kind: 'unidentified_inflow', chainRef: t.txHash },
  });
  const e500a = await byTx(tx500a), e5000a = await byTx(tx5000a), e500b = await byTx(tx500b), e5000b = await byTx(tx5000b);
  const e500c = await byTx(tx500c), e50n = await byTx(tx50n), e60m = await byTx(tx60m), e70c = await byTx(tx70c);
  const e40p = await byTx(tx40p), e30u = await byTx(tx30u), e20f = await byTx(tx20f), eEth = await byTx(txEth);

  // ══ ① 补金额 ═══════════════════════════════════════════════════════════════
  console.log('\n① 补金额');
  check('① $500 单:差额 = 链上最小单位', e500a.diffMinor === tx500a.baseUnits, j(e500a.diffMinor));
  check('① $500 单:代币 = USDC', e500a.diffUnit === 'USDC', String(e500a.diffUnit));
  check('① $500 单:美元分 = 50000', e500a.diffUsdCents === 50_000n, j(e500a.diffUsdCents));
  check('① $500 单:低于门槛($1,000)→ 普通', e500a.severity === 'NORMAL', e500a.severity);
  check('① $5,000 单:美元分 = 500000', e5000a.diffUsdCents === 500_000n, j(e5000a.diffUsdCents));
  check('① $5,000 单:≥ 门槛 → 严重', e5000a.severity === 'CRITICAL', e5000a.severity);
  const snap500a = e500a.theirsSnapshot as Record<string, unknown>;
  check('① 快照带网络 / 哈希 / 日志位 / 发送方', snap500a.network === ARB && snap500a.txHash === tx500a.txHash && snap500a.logIndex === 0 && snap500a.from === tx500a.from, j(snap500a));
  check('① ETHEREUM 的 USDC 单:代币 = USDC、差额 = 80 USDC', eEth.diffUnit === 'USDC' && eEth.diffMinor === usdc(80), j({ u: eEth.diffUnit, m: eEth.diffMinor }));
  const stockAfter = await excOf(stock.id);
  check('① 存量已关闭、没金额的单:这一轮不重开', stockAfter.status === 'CLOSED', stockAfter.status);
  check('① 存量已关闭、没金额的单:也不被补写金额(关它的人看到的就是没金额的单)', stockAfter.diffMinor === null, j(stockAfter.diffMinor));

  // ══ ② 堵漏 ═════════════════════════════════════════════════════════════════
  console.log('\n② 「确认无需处理」按细类禁用 ·「确认不追回」按门槛');
  const rNoAction = await call(opA.token, `/api/admin/reconciliation/exceptions/${e50n.id}/close`, { reason: 'CONFIRMED_NO_ACTION', note: '看着像测试转账' });
  check('② 不明来款「确认无需处理」→ 被拒', rNoAction.status >= 400, j(rNoAction));
  check('② 拒绝原因可读(说清这是真实到账的钱、该怎么处理)', errOf(rNoAction).includes('真实到账的钱') && errOf(rNoAction).includes('认领'), errOf(rNoAction));
  const e50nAfter = await excOf(e50n.id);
  check('② 被拒后单子没动(仍待处理、没关单原因)', e50nAfter.status === 'OPEN' && e50nAfter.closeReason === null, j({ s: e50nAfter.status, r: e50nAfter.closeReason }));
  // 一期不做原路退回(D-588):下拉(页面用 `closeReasonAppliesToKind` 过滤)与服务端都不认「不明来款 · 已原路退回」
  check('② 下拉不列「不明来款 · 已原路退回」(页面过滤用的同一个函数)', closeReasonAppliesToKind('REFUNDED_TO_SENDER', 'unidentified_inflow') === false);
  const rRefund = await call(opA.token, `/api/admin/reconciliation/exceptions/${e50n.id}/close`, { reason: 'REFUNDED_TO_SENDER', note: '已经退回发送方' });
  const e50nAfterRefund = await excOf(e50n.id);
  check('② 服务端拒绝「已原路退回」:一期不做原路退回,指路认领 / 挂账 / 确认不追回', rRefund.status >= 400 && errOf(rRefund).includes('一期不做原路退回') && errOf(rRefund).includes('认领给玩家'), j(rRefund));
  check('② 拒绝后单子没动(仍待处理、没进复核)', e50nAfterRefund.status === 'OPEN' && e50nAfterRefund.reviewApprovalId === null, j({ s: e50nAfterRefund.status, r: e50nAfterRefund.reviewApprovalId }));
  const rNoActionStock = await call(opA.token, `/api/admin/reconciliation/exceptions/${stockOpen.id}/close`, { reason: 'CONFIRMED_NO_ACTION', note: '老单没金额' });
  const stockOpenAfter = await excOf(stockOpen.id);
  check('② 存量没金额、还开着的不明来款单「确认无需处理」→ 也被拒(原漏洞所在)', rNoActionStock.status >= 400 && stockOpenAfter.status === 'OPEN', j({ r: rNoActionStock, s: stockOpenAfter.status }));
  check('② 存量没金额的单被拒原因同样可读', errOf(rNoActionStock).includes('真实到账的钱'), errOf(rNoActionStock));
  const rUnrecStock = await call(opA.token, `/api/admin/reconciliation/exceptions/${stockOpen.id}/close`, { reason: 'CONFIRMED_UNRECOVERABLE', note: '老单没金额' });
  check('② 存量没金额的单「确认不追回」→ 被拒,且指路认领 / 挂账(不指去已禁用的「确认无需处理」)',
    rUnrecStock.status >= 400 && errOf(rUnrecStock).includes('挂账') && !errOf(rUnrecStock).includes('确认无需处理'), errOf(rUnrecStock));
  const rUnrec = await call(opA.token, `/api/admin/reconciliation/exceptions/${e500c.id}/close`, { reason: 'CONFIRMED_UNRECOVERABLE', note: '发送方失联' });
  check('② $500「确认不追回」可选 → 过 T30 门槛($100)进复核', rUnrec.status === 200 && dataOf(rUnrec).pending === true, j(rUnrec));
  const e500cAfter = await excOf(e500c.id);
  check('② $500「确认不追回」→ 单子进「待复核」,没被一个人关掉', e500cAfter.status === 'PENDING_REVIEW', e500cAfter.status);

  // ══ ③ 挂账 ═════════════════════════════════════════════════════════════════
  console.log('\n③ 挂账 / 取消挂账 / 并发');
  const park = (tok: string, id: string, action: 'park' | 'unpark', version?: number) =>
    call(tok, `/api/admin/reconciliation/exceptions/${id}/park`, { action, reason: `E2E ${action}`, ...(version !== undefined ? { version } : {}) });
  const notes40Before = (await notesOf(e40p.id)).length;
  const rPark = await park(opA.token, e40p.id, 'park');
  const e40Parked = await excOf(e40p.id);
  check('③ 挂账成功', rPark.status === 200, j(rPark));
  check('③ 挂账后 parkedSince 有值', e40Parked.parkedSince !== null, j(e40Parked.parkedSince));
  check('③ 挂账后状态不变(仍待处理)', e40Parked.status === 'OPEN', e40Parked.status);
  check('③ 挂账写时间线一条', (await notesOf(e40p.id)).length === notes40Before + 1);
  check('③ 挂账写审计一条', (await auditsOf('recon.exception.parked', e40p.id)).length === 1);
  const rParkAgain = await park(opA.token, e40p.id, 'park');
  check('③ 已挂账再挂 → 被拒', rParkAgain.status >= 400, j(rParkAgain));
  const rUnpark = await park(opA.token, e40p.id, 'unpark');
  const e40Unparked = await excOf(e40p.id);
  check('③ 取消挂账成功、parkedSince 清空', rUnpark.status === 200 && e40Unparked.parkedSince === null, j({ r: rUnpark.status, p: e40Unparked.parkedSince }));
  check('③ 取消挂账写审计一条', (await auditsOf('recon.exception.unparked', e40p.id)).length === 1);
  // 并发:两个运营拿同一个版本号同时挂账 → 只成一次
  const v = e40Unparked.version;
  const [c1, c2] = await Promise.all([park(opA.token, e40p.id, 'park', v), park(opC.token, e40p.id, 'park', v)]);
  const okCount = [c1, c2].filter((r) => r.status === 200).length;
  check('③ 并发挂账两次 → 只成一次', okCount === 1, j([c1.status, c2.status, errOf(c1), errOf(c2)]));
  check('③ 并发挂账后挂账审计共 2 条(第一次 1 + 这次 1)', (await auditsOf('recon.exception.parked', e40p.id)).length === 2);

  // ══ ④ 90 天 ════════════════════════════════════════════════════════════════
  console.log('\n④ 挂账满 90 天升严重 · 挂账中直接处置清标记');
  const now = new Date();
  await prisma.reconException.update({ where: { id: e40p.id }, data: { parkedSince: new Date(now.getTime() - 91 * 86_400_000) } });
  const notes40PrePromote = (await notesOf(e40p.id)).length;
  const promoted = await promoteStaleParkedExceptions(now, { onlyTenantIds: [tenantA.id] });
  const e40Promoted = await excOf(e40p.id);
  check('④ 满 90 天 → 升严重', e40Promoted.severity === 'CRITICAL', `${e40Promoted.severity} · 本次升级 ${promoted} 张`);
  check('④ 升严重写时间线一条', (await notesOf(e40p.id)).length === notes40PrePromote + 1);
  check('④ 升严重写审计一条', (await auditsOf('recon.exception.park_escalated', e40p.id)).length === 1);
  await promoteStaleParkedExceptions(now, { onlyTenantIds: [tenantA.id] });
  check('④ 再扫一次不重复升级(审计仍 1 条)', (await auditsOf('recon.exception.park_escalated', e40p.id)).length === 1);
  check('④ 升严重后挂账标记仍在(状态不变)', (await excOf(e40p.id)).parkedSince !== null && (await excOf(e40p.id)).status === 'OPEN');
  const bal40Before = await balanceOf(playerA.id);
  const notes40PreClaim = (await notesOf(e40p.id)).length;
  const r40 = await call(opA.token, `/api/admin/reconciliation/exceptions/${e40p.id}/claim-inflow`, { userId: playerA.id, reason: '玩家提供了转账截图' });
  const e40Claimed = await excOf(e40p.id);
  check('④ 满 90 天后照常认领:≤ 上限 + 总开关关 → 当场入账(规则与 90 天前一样)', r40.status === 200 && dataOf(r40).pending === false && dataOf(r40).closed === true, j(r40));
  check('④ 挂账中的单认领成功 → parkedSince 清空', e40Claimed.parkedSince === null, j(e40Claimed.parkedSince));
  check('④ 挂账中的单认领成功 → 单子关为「已补入账」', e40Claimed.status === 'CLOSED' && e40Claimed.closeReason === 'ALREADY_CREDITED', j({ s: e40Claimed.status, r: e40Claimed.closeReason }));
  const notes40After = await notesOf(e40p.id);
  check('④ 时间线有一条「挂账标记随之清除」', notes40After.slice(notes40PreClaim).filter((n) => n.body.includes('挂账标记随之清除')).length === 1, j(notes40After.slice(notes40PreClaim).map((n) => n.body)));
  check('④ 玩家余额 + $40', (await balanceOf(playerA.id)) - bal40Before === 4_000n);
  // 挂账中直接「确认不追回」($30 < $100 普通单,一人即可关)
  await park(opA.token, e30u.id, 'park');
  const rU30 = await call(opA.token, `/api/admin/reconciliation/exceptions/${e30u.id}/close`, { reason: 'CONFIRMED_UNRECOVERABLE', note: '发送方失联' });
  const e30After = await excOf(e30u.id);
  check('④ 挂账中直接「确认不追回」→ 关单成功', rU30.status === 200 && e30After.status === 'CLOSED', j(rU30));
  check('④ 挂账中直接「确认不追回」→ parkedSince 清空', e30After.parkedSince === null, j(e30After.parkedSince));
  const closedAudit30 = (await auditsOf('recon.exception.closed', e30u.id))[0];
  check('④ 关单审计里记下清掉的挂账时间', !!(closedAudit30?.metadata as Record<string, unknown> | undefined)?.parkedClearedFrom, j(closedAudit30?.metadata));

  // ══ ⑤ / ⑧a 认领当场入账 ════════════════════════════════════════════════════════
  console.log('\n⑤ / ⑧a 上限 $1,000、总开关关:$500 认领当场入账');
  const ctxRes = await call(opA.token, `/api/admin/reconciliation/exceptions/${e500a.id}/claim-inflow?q=${encodeURIComponent(playerA.playerNo!)}`);
  const ctxData = dataOf(ctxRes);
  const facts = ((ctxData.context as Record<string, unknown> | undefined)?.facts ?? {}) as Record<string, unknown>;
  check('⑤ 弹窗核对信息:发送方地址 / 哈希 / 金额 / 代币与链上一致', facts.from === tx500a.from && facts.txHash === tx500a.txHash && facts.amount === '500' && facts.tokenSymbol === 'USDC', j(facts));
  check('⑤ 弹窗核对信息:到账时间取不到时给区块号', (ctxData.context as Record<string, unknown>).blockNumber === 7_000_000, j(ctxData.context));
  const byNo = (ctxData.players ?? []) as { id: string }[];
  check('⑤ 按玩家编号搜到本租户这位玩家', byNo.length === 1 && byNo[0].id === playerA.id, j(byNo));
  const byTg = dataOf(await call(opA.token, `/api/admin/reconciliation/exceptions/${e500a.id}/claim-inflow?q=${encodeURIComponent(`tg_t12a_${stamp}`)}`)).players as { id: string }[];
  check('⑤ 按 Telegram 搜到本租户这位玩家', byTg.length === 1 && byTg[0].id === playerA.id, j(byTg));
  const bal500Before = await balanceOf(playerA.id);
  const r500 = await call(opA.token, `/api/admin/reconciliation/exceptions/${e500a.id}/claim-inflow`, { userId: playerA.id, reason: '玩家工单 #1', amount: '99999', txHash: '0xdead' });
  check('⑧a $500 认领 → 当场入账(没进审批)', r500.status === 200 && dataOf(r500).pending === false && dataOf(r500).credited === true, j(r500));
  const orders500 = await claimOrders(e500a.id);
  const o500 = orders500[0];
  check('⑤ 恰好一张认领订单、已入账', orders500.length === 1 && o500.status === 'CREDITED', j(orders500.map((o) => o.status)));
  check('⑤ 请求里夹带的金额 / 哈希被忽略:订单金额与哈希取自链上快照', o500?.requestedAmount === '500' && o500?.txHash === tx500a.txHash && o500?.receivedBaseUnits === tx500a.baseUnits, j({ a: o500?.requestedAmount, h: o500?.txHash }));
  check('⑤ 订单记到本租户这位玩家', o500?.userId === playerA.id && o500?.tenantId === tenantA.id);
  const bal500After = await balanceOf(playerA.id);
  check('⑤ 玩家余额 + $500(读余额)', bal500After - bal500Before === 50_000n, `${bal500Before} → ${bal500After}`);
  const je500 = await prisma.journalEntry.findMany({ where: { tenantId: tenantA.id, idempotencyKey: { startsWith: 'deposit:' }, postings: { some: { account: { userId: playerA.id } } } }, include: { postings: true } });
  const je500Own = je500.filter((e) => e.idempotencyKey === `deposit:credit:${o500?.id}`);
  check('⑤ 分录恰好一条,幂等键 = deposit:credit:<订单号>(D20 已登记格式)', je500Own.length === 1, j(je500.map((e) => e.idempotencyKey)));
  check('⑤ 分录借贷相抵(postings 合计 0)', je500Own.length === 1 && je500Own[0].postings.reduce((s, p) => s + p.amount, 0n) === 0n);
  check('⑤ 分录给玩家的那条 = 50000 分', je500Own.length === 1 && je500Own[0].postings.some((p) => p.amount === 50_000n));
  const link500 = o500 ? await ledgerLinkCheckForOrder(tenantA.id, o500) : null;
  check('⑤ D20 核对函数认这条分录(幂等键在它查的格式里 + 判一致)', !!link500 && link500.idempotencyKeys.includes(`deposit:credit:${o500.id}`) && link500.verdict.outcome === 'consistent', j(link500));
  const e500aAfter = await excOf(e500a.id);
  check('⑤ 订单号写回差错单', e500aAfter.orderId === o500?.id, j(e500aAfter.orderId));
  check('⑤ 差错单关为「已补入账」', e500aAfter.status === 'CLOSED' && e500aAfter.closeReason === 'ALREADY_CREDITED', j({ s: e500aAfter.status, r: e500aAfter.closeReason }));
  check('⑤ 入账审计 deposit.inflowClaim 一条', (await prisma.auditLog.count({ where: { tenantId: tenantA.id, action: 'deposit.inflowClaim', targetId: o500?.id } })) === 1);
  const flag500 = await prisma.riskFlag.findMany({ where: { tenantId: tenantA.id, userId: playerA.id, type: 'manual_credit' } });
  check('⑤ 挂人工入账风控标记,来源 = 不明来款认领', flag500.some((f) => (f.detail as Record<string, unknown>).source === 'unidentified_claim' && (f.detail as Record<string, unknown>).orderId === o500?.id), j(flag500.map((f) => f.detail)));

  // ══ ⑥ 不重复 ═══════════════════════════════════════════════════════════════
  console.log('\n⑥ 同一张单认领两次 / 并发认领 / 已被人工补记');
  const balDupBefore = await balanceOf(playerA.id);
  const rDup = await call(opC.token, `/api/admin/reconciliation/exceptions/${e500a.id}/claim-inflow`, { userId: playerA.id, reason: '再认一次' });
  check('⑥ 已认领关单的单再认领 → 被拒', rDup.status >= 400, j(rDup));
  check('⑥ 再认领后没有第二张订单、余额不变', (await claimOrders(e500a.id)).length === 1 && (await balanceOf(playerA.id)) === balDupBefore);
  const balConcBefore = await balanceOf(playerA.id);
  const conc = await Promise.all([
    call(opA.token, `/api/admin/reconciliation/exceptions/${e70c.id}/claim-inflow`, { userId: playerA.id, reason: '并发 A1' }),
    call(opC.token, `/api/admin/reconciliation/exceptions/${e70c.id}/claim-inflow`, { userId: playerA.id, reason: '并发 C1' }),
    call(opA.token, `/api/admin/reconciliation/exceptions/${e70c.id}/claim-inflow`, { userId: playerA.id, reason: '并发 A2' }),
    call(opC.token, `/api/admin/reconciliation/exceptions/${e70c.id}/claim-inflow`, { userId: playerA.id, reason: '并发 C2' }),
  ]);
  console.log('   并发四次结果:', j(conc.map((r) => [r.status, r.body.error ?? dataOf(r).recovered])));
  const credited70 = (await claimOrders(e70c.id)).filter((o) => o.status === 'CREDITED');
  check('⑥ 四个请求并发认领 → 只有一张已入账订单', credited70.length === 1, j((await claimOrders(e70c.id)).map((o) => o.status)));
  const je70 = await prisma.journalEntry.count({ where: { tenantId: tenantA.id, idempotencyKey: { in: (await claimOrders(e70c.id)).map((o) => `deposit:credit:${o.id}`) } } });
  check('⑥ 并发认领 → 只记一条分录', je70 === 1, String(je70));
  check('⑥ 并发认领 → 余额只加一次 $70', (await balanceOf(playerA.id)) - balConcBefore === 7_000n, String((await balanceOf(playerA.id)) - balConcBefore));
  check('⑥ 并发认领 → 至少一个请求成功', conc.some((r) => r.status === 200));
  // 同一哈希先被人工补记(手工补记入口,真 HTTP)
  const rManual = await call(opA.token, '/api/admin/deposits/manual-credit', { network: ARB, txHash: tx60m.txHash, toAddress: depAddrA, amount: '60', reason: '扫链漏了', logIndex: 0 });
  check('⑥ 夹具:同一哈希先被人工补记成功', rManual.status === 200 && dataOf(rManual).pending !== true, j(rManual));
  const balManualBefore = await balanceOf(playerA.id);
  const rAfterManual = await call(opA.token, `/api/admin/reconciliation/exceptions/${e60m.id}/claim-inflow`, { userId: playerA.id, reason: '认领已补记的那笔' });
  check('⑥ 同一哈希已被人工补记 → 认领被拒', rAfterManual.status >= 400, j(rAfterManual));
  check('⑥ 拒绝原因可读(说清哈希已入过账)', /已|入账|使用/.test(errOf(rAfterManual)), errOf(rAfterManual));
  check('⑥ 被拒后没有认领订单、余额不变', (await claimOrders(e60m.id)).length === 0 && (await balanceOf(playerA.id)) === balManualBefore);
  check('⑥ 被拒留痕(deposit.inflowClaim.rejected)', (await prisma.auditLog.count({ where: { tenantId: tenantA.id, action: 'deposit.inflowClaim.rejected', createdAt: { gte: new Date(Date.now() - 60_000) } } })) >= 1);

  // ══ ⑦ 代币 ═════════════════════════════════════════════════════════════════
  console.log('\n⑦ 快照是 USDC、链的出款币是 USDT → 按 USDC 入账');
  const rEthClaim = await call(opA.token, `/api/admin/reconciliation/exceptions/${eEth.id}/claim-inflow`, { userId: playerA.id, reason: 'USDC 转到了 ETH 国库' });
  const oEth = (await claimOrders(eEth.id))[0];
  check('⑦ 认领成功', rEthClaim.status === 200 && dataOf(rEthClaim).closed === true, j(rEthClaim));
  check('⑦ 订单币种 = USDC(不是出款币 USDT)', oEth?.requestedCurrency === 'USDC', String(oEth?.requestedCurrency));
  check('⑦ 订单合约 = ETHEREUM 的 USDC 合约', oEth?.tokenContract === ETH_USDC!.contract, String(oEth?.tokenContract));
  check('⑦ 订单网络 = ETHEREUM、金额 80', oEth?.network === ETH && oEth?.requestedAmount === '80', j({ n: oEth?.network, a: oEth?.requestedAmount }));

  // ══ ⑧b 超上限强制审批 ════════════════════════════════════════════════════════
  console.log('\n⑧b $5,000 超上限:总开关关也进审批 · 自批被拒 · 第二人批后入账');
  const bal5kBefore = await balanceOf(playerA.id);
  const r5k = await call(opA.token, `/api/admin/reconciliation/exceptions/${e5000a.id}/claim-inflow`, { userId: playerA.id, reason: '大额来款,玩家线下确认' });
  check('⑧b $5,000 → 进审批(pending)', r5k.status === 200 && dataOf(r5k).pending === true && dataOf(r5k).overLimit === true, j(r5k));
  check('⑧b 进审批时一分没入', (await balanceOf(playerA.id)) === bal5kBefore && (await claimOrders(e5000a.id)).length === 0);
  const ap5k = await prisma.approvalRequest.findFirst({ where: { tenantId: tenantA.id, actionKey: 'recon.inflowClaim', targetId: tx5000a.txHash, status: 'PENDING' } });
  check('⑧b 审批单存在、需 1 人批(总开关关也强制)', !!ap5k && ap5k.requiredCount === 1, j(ap5k && { r: ap5k.requiredCount, s: ap5k.status }));
  check('⑧b 差错单时间线有「已提交认领审批」', (await notesOf(e5000a.id)).some((n) => n.body.includes('已提交认领审批')));
  const rSelf = await call(opA.token, '/api/admin/approvals', { action: 'approve', id: ap5k?.id });
  check('⑧b 提交人自批 → 被拒(原因是「自己提交的」,不是别的参数错)', rSelf.status >= 400 && errOf(rSelf).includes('自己'), j(rSelf));
  check('⑧b 自批被拒后仍一分没入', (await balanceOf(playerA.id)) === bal5kBefore);
  const rAppr = await call(approver.token, '/api/admin/approvals', { action: 'approve', id: ap5k?.id });
  check('⑧b 第二人批准成功', rAppr.status === 200, j(rAppr));
  const ap5kAfter = await prisma.approvalRequest.findUnique({ where: { id: ap5k?.id ?? '-' } });
  check('⑧b 审批单执行成功', ap5kAfter?.status === 'APPROVED', j({ s: ap5kAfter?.status, f: ap5kAfter?.failReason, m: ap5kAfter?.executedMeta }));
  check('⑧b 批后玩家余额 + $5,000', (await balanceOf(playerA.id)) - bal5kBefore === 500_000n, String((await balanceOf(playerA.id)) - bal5kBefore));
  const e5000aAfter = await excOf(e5000a.id);
  check('⑧b 批后差错单关为「已补入账」', e5000aAfter.status === 'CLOSED' && e5000aAfter.closeReason === 'ALREADY_CREDITED', j({ s: e5000aAfter.status, r: e5000aAfter.closeReason }));

  // ══ 关单失败有信号(本进程注入审计故障;入账那条审计不拦,只拦关单那条)════════════════════
  console.log('\n关单失败有信号');
  const bal20Before = await balanceOf(playerA.id);
  _setAuditFailureForTest((a) => a === 'recon.exception.closed');
  let failOutcome: Awaited<ReturnType<typeof submitInflowClaim>> | null = null;
  try {
    failOutcome = await submitInflowClaim({ tenantId: tenantA.id, operatorId: opA.op.id, actorLabel: opA.op.email }, { exceptionId: e20f.id, userId: playerA.id, reason: '关单会失败的那次' });
  } finally {
    _setAuditFailureForTest(null);
  }
  const failRes = failOutcome && !failOutcome.pending ? failOutcome.result : null;
  check('关单失败:入账成功但返回 closed=false + 原因', !!failRes && failRes.closed === false && !!failRes.closeError, j(failOutcome));
  check('关单失败:余额已 + $20(钱入了)', (await balanceOf(playerA.id)) - bal20Before === 2_000n);
  const e20After = await excOf(e20f.id);
  check('关单失败:单子没关,转「处理中」(有人盯)', e20After.status === 'CLAIMED' && e20After.closeReason === null, j({ s: e20After.status, r: e20After.closeReason }));
  check('关单失败:时间线有一条说明', (await notesOf(e20f.id)).some((n) => n.body.includes('关单失败')), j((await notesOf(e20f.id)).map((n) => n.body)));
  check('关单失败:审计 recon.exception.inflow_claim_close_failed 一条', (await auditsOf('recon.exception.inflow_claim_close_failed', e20f.id)).length === 1);
  const rRetry = await call(opA.token, `/api/admin/reconciliation/exceptions/${e20f.id}/claim-inflow`, { userId: playerA.id, reason: '重试关单' });
  check('关单失败后重试:只补关单(recovered)', rRetry.status === 200 && dataOf(rRetry).recovered === true && dataOf(rRetry).closed === true, j(rRetry));
  check('关单失败后重试:余额没有再加', (await balanceOf(playerA.id)) - bal20Before === 2_000n);
  check('关单失败后重试:仍只有一张已入账订单', (await claimOrders(e20f.id)).filter((o) => o.status === 'CREDITED').length === 1);
  check('关单失败后重试:差错单关为「已补入账」', (await excOf(e20f.id)).closeReason === 'ALREADY_CREDITED');

  // ══ ⑨ 隔离与权限 ════════════════════════════════════════════════════════════
  console.log('\n⑨ 隔离与权限');
  const e50nV = (await excOf(e50n.id)).version;
  const xGet = await call(opB.token, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow`);
  check('⑨ 别的租户读 A 的单认领信息 → 404', xGet.status === 404, j(xGet));
  const xPost = await call(opB.token, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow`, { userId: playerB.id, reason: '跨租户' });
  check('⑨ 别的租户认领 A 的单 → 被拒', xPost.status >= 400, j(xPost));
  const xPark = await park(opB.token, e50n.id, 'park');
  check('⑨ 别的租户挂账 A 的单 → 被拒', xPark.status >= 400, j(xPark));
  const e50nX = await excOf(e50n.id);
  check('⑨ 跨租户请求后 A 的单一字没动', e50nX.version === e50nV && e50nX.parkedSince === null && e50nX.status === 'OPEN', j({ v: e50nX.version, p: e50nX.parkedSince }));
  check('⑨ 跨租户请求后 B 的玩家余额为 0', (await balanceOf(playerB.id, tenantB.id)) === 0n);
  const sB1 = dataOf(await call(opA.token, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow?q=${encodeURIComponent(playerB.username)}`)).players as unknown[];
  const sB2 = dataOf(await call(opA.token, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow?q=${encodeURIComponent(playerB.playerNo!)}`)).players as unknown[];
  check('⑨ 选玩家:按用户名搜别的租户的玩家 → 搜不到', Array.isArray(sB1) && sB1.length === 0, j(sB1));
  check('⑨ 选玩家:按编号搜别的租户的玩家 → 搜不到', Array.isArray(sB2) && sB2.length === 0, j(sB2));
  const rWrongPlayer = await call(opA.token, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow`, { userId: playerB.id, reason: '选了别的租户的玩家' });
  check('⑨ 提交别的租户的玩家 → 被拒', rWrongPlayer.status >= 400 && (await claimOrders(e50n.id)).length === 0, j(rWrongPlayer));
  for (const [name, r] of [
    ['读认领信息', await call(noPerm.token, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow`)],
    ['提交认领', await call(noPerm.token, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow`, { userId: playerA.id, reason: 'x' })],
    ['挂账', await park(noPerm.token, e50n.id, 'park')],
  ] as const) check(`⑨ 无 recon.manage ${name} → 403`, r.status === 403, String(r.status));
  for (const [name, r] of [
    ['读认领信息', await call(null, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow`)],
    ['提交认领', await call(null, `/api/admin/reconciliation/exceptions/${e50n.id}/claim-inflow`, { userId: playerA.id, reason: 'x' })],
    ['挂账', await call(null, `/api/admin/reconciliation/exceptions/${e50n.id}/park`, { action: 'park', reason: 'x' })],
  ] as const) check(`⑨ 未登录 ${name} → 401`, r.status === 401, String(r.status));
  check('⑨ 越权 / 未登录请求后仍没有认领订单', (await claimOrders(e50n.id)).length === 0);

  // ══ ⑧c 总开关开:$500 也进审批 ════════════════════════════════════════════════
  console.log('\n⑧c 总开关开 → $500 也进审批');
  await setConfig((c) => { c.approvals = { enabled: true }; });
  const bal500bBefore = await balanceOf(playerA.id);
  const r500b = await call(opA.token, `/api/admin/reconciliation/exceptions/${e500b.id}/claim-inflow`, { userId: playerA.id, reason: '总开关开着' });
  check('⑧c $500 → 进审批(pending,不是超上限)', r500b.status === 200 && dataOf(r500b).pending === true && dataOf(r500b).overLimit === false, j(r500b));
  check('⑧c 进审批时一分没入、没建订单', (await balanceOf(playerA.id)) === bal500bBefore && (await claimOrders(e500b.id)).length === 0);

  // ══ ⑧d 上限配 0 = 不限 → 跟总开关走(关着 = 当场入账)══════════════════════════════
  console.log('\n⑧d 上限 0 + 总开关关 → $5,000 当场入账');
  await setConfig((c) => { c.approvals = { enabled: false }; c.deposit = { ...((c.deposit as Record<string, unknown>) ?? {}), manualCreditMaxUsd: 0 }; });
  const bal5kbBefore = await balanceOf(playerA.id);
  const r5kb = await call(opA.token, `/api/admin/reconciliation/exceptions/${e5000b.id}/claim-inflow`, { userId: playerA.id, reason: '上限不限' });
  check('⑧d $5,000 → 当场入账(没进审批)', r5kb.status === 200 && dataOf(r5kb).pending === false && dataOf(r5kb).closed === true, j(r5kb));
  check('⑧d 余额 + $5,000', (await balanceOf(playerA.id)) - bal5kbBefore === 500_000n);

  // ══ ⑩ D20 回归 ═════════════════════════════════════════════════════════════
  console.log('\n⑩ 认领后跑一轮 D01(含 D20)');
  const r2Arb = await runD01ForTenantNetwork(tenantA, ARB, today, { pointQuery });
  const r2Eth = await runD01ForTenantNetwork(tenantA, ETH, today, { pointQuery });
  console.log('   D01 第二轮:', j({ arb: r2Arb.status, eth: r2Eth.status }));
  const d20 = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, dimension: 'D20' }, select: { kind: true, orderId: true, theirsSnapshot: true } });
  check('⑩ 认领后没有任何「单据↔凭证断链」单', d20.length === 0, j(d20));
  const claimed = await prisma.depositOrder.findMany({ where: { tenantId: tenantA.id, metadata: { path: ['source'], equals: 'unidentified_claim' }, status: 'CREDITED' } });
  check('⑩ 夹具自检:这一轮确实核到了认领订单(≥ 7 张已入账认领单)', claimed.length >= 7, String(claimed.length));
  for (const o of claimed) {
    const lk = await ledgerLinkCheckForOrder(tenantA.id, o);
    if (lk.verdict.outcome !== 'consistent') check(`⑩ 认领订单 ${o.id} D20 判一致`, false, j(lk));
  }
  const theirsMissing = await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D01', kind: 'theirs_missing' } });
  check('⑩ 认领订单按(网络 · 哈希 · 日志位)点查得到,不被判「我方有对方无」', theirsMissing === 0, String(theirsMissing));
  const reopened = await prisma.reconException.count({ where: { tenantId: tenantA.id, id: { in: [e500a.id, e5000a.id, e40p.id, e70c.id, e20f.id, eEth.id, e5000b.id] }, status: { not: 'CLOSED' } } });
  check('⑩ 已认领关单的单这一轮没被重开', reopened === 0, String(reopened));

  // ── 收尾:删夹具并回查 ─────────────────────────────────────────────────────
  console.log('\n收尾:删除夹具数据并回查残留');
  const all = [tenantA.id, tenantB.id];
  await purgeTenants(all);
  const leftovers = (await countTenantRows(all)).filter((r) => r.count > 0);
  check('收尾 租户作用域各表零残留', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身已删', (await prisma.tenant.count({ where: { id: { in: all } } })) === 0);
  const opsLeft = await prisma.operator.count({ where: { email: { contains: `t12a-` }, tenantId: { in: all } } });
  check('收尾 夹具操作员已删', opsLeft === 0, String(opsLeft));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T12a 不明来款认领与挂账 E2E');
