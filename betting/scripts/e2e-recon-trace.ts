// 资金追踪只读页 E2E(T19a,战役「对账优化」,D-597 / D-598 / D-599)。只连 betting_test;
// 自建租户 + 自签会话;链上全用桩(`recordRun` / `recordObservation` 直写取数层结论),不调任何真实 RPC / 通道。
// HTTP 部分按 `BASE_URL` 打一个真在跑的实例(PLATFORM_ADMIN_HOST 置空)。
//
// 单独手跑:BASE_URL=http://localhost:3171 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-trace.ts
//
// ── 它证明什么(任务卡第 3 节 ①–⑦ + D-599)──────────────────────────────────────────
// ① 加密充值全链:下单(真实 `creditCryptoTransfer` 入账)→ 链上观测 → 入账凭证 → 归集(标推断)→ 差错单 → 审计,
//    按哈希 / 订单号 / 玩家 / 地址四种方式查到同一条时间线,节点顺序按时刻;节点来源逐个读库核对;
//    同一地址更早的那次归集不被推断成这笔的去向。
// ② EVM 哈希大写 / 混写仍命中;喂错一位的哈希查不到;法币单按我方单号与 SGPay 单号都命中。
// ③ 提现:按出款哈希查到提现申请与出款回执(状态 = 库里的出款状态)与扣款凭证。
// ④ 冷地址无观测:节点写明原因(当天取过数 → 「不在取数范围内」带选址规模;当天没取数 → 「还没有取数记录」),不空白。
// ⑤ 可见范围:返回体里没有操作员邮箱 / IP、审批单人为确认内容、风控标记、差错单评论与附件、单据 metadata(直接断言)。
// ⑥ 隔离与权限:别的租户同一哈希查不到;别的租户查只看到自己的;无权限 403;未登录 401;
//    新建的「客服」角色(预置模板)能看,原有客服角色(没勾 deposits.view)403;客服没有提现权限 → 提现节点不给链接并说明。
// ⑦ 充值订单页搜索行为不变:同一组查询(整串小写哈希 / 大写哈希 / 单号前缀 / 地址)结果与改前口径一致(子串、区分大小写)。
// D-599 深链:带 `?type=&q=` 打开页面即查(服务端首屏里就有结果);参数非法照常空搜索框、不报错;未登录跳登录。
// L-209:所有模块 import 之后才摘平台第三方 key,并拦截一切非本地请求,末尾断言非本地请求 0 次。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { creditCryptoTransfer } from '../src/lib/deposits';
import { requestWithdrawal, approveWithdrawal, claimQueuedPayouts, markPayoutSent, confirmPayout } from '../src/lib/withdrawals';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { openOrRecur } from '../src/lib/reconExceptions';
import { writeAudit } from '../src/lib/audit';
import { networkConfig } from '../src/lib/networks';
import { DEFAULT_ROLE_TEMPLATES } from '../src/lib/permissions';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

// ── L-209:import 全部完成之后才摘 key、装拦截(Prisma 首次加载会从 .env 补回已删的变量)──
const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
const savedKeys: Record<string, string | undefined> = {};
for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
const externalCalls: string[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|\?|$)/.test(url)) {
    externalCalls.push(url.replace(/\?.*$/, '?…'));
    throw new Error('E2E 拦截:不许发非本地请求');
  }
  return origFetch(input, init);
}) as typeof fetch;

const BASE = process.env.BASE_URL ?? 'http://localhost:3171';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const hex = (n: number) => crypto.randomBytes(n).toString('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const ARB = 'ARBITRUM_SEPOLIA' as const;
const ETH = 'ETHEREUM' as const;
const CFG = networkConfig(ARB);
const TOKEN = CFG.payoutToken ?? CFG.tokens[0];
const ETH_TOKEN = networkConfig(ETH).tokens.find((t) => t.symbol === TOKEN.symbol) ?? networkConfig(ETH).tokens[0];

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t19a-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t19a-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T19a ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex'); // 只进内存与 Cookie 头,不打印
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

interface TraceNodeJson { key: string; at: string; kind: string; status: { domain: string | null; value: string; text: string }; inferred: boolean; ref: string; detail: string; link: { href: string } | null; linkNote: string | null }
interface TraceJson { nodes: TraceNodeJson[]; players: { id: string; username: string }[]; notices: string[]; emptyText: string | null }

async function getRaw(token: string | null, path: string, manual = false) {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `${COOKIE}=${token}`;
  const r = await fetch(`${BASE}${path}`, { headers, redirect: manual ? 'manual' : 'follow' });
  const text = await r.text();
  let location = r.headers.get('location');
  if (!location && manual) {
    // 页面流式输出时 Next 把 redirect 写进 200 正文(digest / meta refresh),与 `e2e-fiat-recon-page.ts` 同一写法
    const t = text.replace(/&amp;/g, '&');
    const m = t.match(/NEXT_REDIRECT;(?:replace|push);([^;"]+);/) ?? t.match(/http-equiv="refresh" content="\d+;url=([^"]+)"/);
    if (m) location = m[1];
  }
  return { status: r.status, text, location };
}
async function trace(token: string | null, type: string, q: string) {
  const r = await getRaw(token, `/api/admin/reconciliation/trace?${new URLSearchParams({ type, q }).toString()}`);
  let body: { ok?: boolean; data?: TraceJson; error?: string } = {};
  try { body = JSON.parse(r.text); } catch { /* 非 JSON */ }
  return { status: r.status, text: r.text, body };
}
const keysOf = (t: { body: { data?: TraceJson } }) => (t.body.data?.nodes ?? []).map((n) => n.key);
const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

async function main() {
  onCleanup('还原平台第三方 key 与 fetch(不打印)', async () => {
    globalThis.fetch = origFetch;
    for (const k of KEY_ENVS) { if (savedKeys[k] !== undefined) process.env[k] = savedKeys[k]; else delete process.env[k]; }
  });
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const today = tenantDayStr(new Date(), 0);
  const CHAIN_DIM = chainDimensionOf(ARB);
  const treasury = `0x${hex(20)}`;
  const tA = await prisma.tenant.create({
    data: {
      slug: `e2e-t19a-a-${stamp}`, name: 'T19a 资金追踪 E2E · A', status: 'ACTIVE',
      config: { timezone: 0, custody: { enabled: [ARB], evm: { verified: true }, treasury: { evm: [treasury] } } },
    },
  });
  trackTenant(tA.id);
  const tB = await prisma.tenant.create({ data: { slug: `e2e-t19a-b-${stamp}`, name: 'T19a 资金追踪 E2E · B(隔离对照)', status: 'ACTIVE', config: { timezone: 0 } } });
  trackTenant(tB.id);

  const FULL = ['deposits.view', 'transactions.view', 'withdrawals.view', 'recon.manage', 'audit.view'];
  const full = await seedOperator(tA.id, FULL, 'full');
  const csTpl = DEFAULT_ROLE_TEMPLATES.find((t) => t.name === '客服')!.permissions;
  const csNew = await seedOperator(tA.id, [...csTpl], 'cs-new');
  const csOld = await seedOperator(tA.id, csTpl.filter((k) => k !== 'deposits.view'), 'cs-old');
  const noPerm = await seedOperator(tA.id, ['recon.manage'], 'noperm');
  const opB = await seedOperator(tB.id, FULL, 'b');
  check('前置:预置「客服」模板带 deposits.view(PO 定 D-598)', csTpl.includes('deposits.view'), j(csTpl));

  const mkUser = (tenantId: string, tag: string) => prisma.user.create({ data: { tenantId, username: `t19a-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const p1 = await mkUser(tA.id, 'p1'); // 加密全链
  const p2 = await mkUser(tA.id, 'p2'); // 法币
  const p3 = await mkUser(tA.id, 'p3'); // 提现
  const p4 = await mkUser(tA.id, 'p4'); // 冷地址(当天取过数)
  const p5 = await mkUser(tA.id, 'p5'); // 冷地址(那条链当天没取数)
  const pB = await mkUser(tB.id, 'pb');

  const addr1 = `0x${hex(20)}`;
  const addr4 = `0x${hex(20)}`;
  const addr5 = `0x${hex(20)}`;
  await prisma.depositAddress.create({ data: { tenantId: tA.id, userId: p1.id, family: 'EVM', address: addr1 } });
  await prisma.depositAddress.create({ data: { tenantId: tA.id, userId: p4.id, family: 'EVM', address: addr4 } });
  await prisma.depositAddress.create({ data: { tenantId: tA.id, userId: p5.id, family: 'EVM', address: addr5 } });

  // ══ ① 夹具:加密全链 ════════════════════════════════════════════════════════
  const tx1 = `0x${hex(32)}`;
  // 同一地址**更早**的一次归集:它不是这笔充值的去向,不许被推断出来
  const sweepBefore = await prisma.sweepRecord.create({
    data: { tenantId: tA.id, network: ARB, fromAddress: addr1, toAddress: treasury, baseUnits: 1_000_000n, usdCents: 100n, txHash: `0x${hex(32)}`, tokenContract: TOKEN.contract.toLowerCase(), createdAt: new Date(Date.now() - 3_600_000) },
  });
  const c1 = await creditCryptoTransfer({ network: ARB, token: TOKEN, txHash: tx1, logIndex: 0, toAddress: addr1, baseUnits: 25_000_000n, confirmations: CFG.confirmations });
  check('前置:① 真实入账路径入账成功', c1.status === 'credited' && !!c1.orderId, j(c1));
  const order1 = await prisma.depositOrder.findUniqueOrThrow({ where: { id: c1.orderId! } });
  await prisma.depositOrder.update({ where: { id: order1.id }, data: { metadata: { ...(order1.metadata as object), manualReason: `SECRET-ACK-${stamp}` } } });
  // 取数层结论(桩):当天这条链取过数,带选址规模 —— ④ 的冷地址说明读它
  await recordRun({
    tenantId: tA.id, dimension: CHAIN_DIM, windowDate: today, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
    consistentCount: 1, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, expectedCount: 5, scannedCount: 3,
    scanPlan: { version: 1, mode: 'SELECTED', planned: 5, fullSet: 40, truncated: 2, counts: { treasury: 1, active: 2, creditedRotation: 1, neverCreditedRotation: 1 }, capacity: { family: 'EVM' } },
    startedAt: new Date(), finishedAt: new Date(),
  });
  const obs1 = await recordObservation({
    tenantId: tA.id, dimension: CHAIN_DIM, windowDate: today, sourceKind: 'SAME_SOURCE', factKey: `${tx1}:0`,
    raw: { transactionHash: tx1, logIndex: 0, from: `0x${hex(20)}`, to: addr1, value: '25000000', blockNumber: 1, token: TOKEN.symbol },
  });
  // 入账之后的那次归集(fromAddress 故意写成大写:EVM 地址不区分大小写)
  const sweepAfter = await prisma.sweepRecord.create({
    data: { tenantId: tA.id, network: ARB, fromAddress: `0x${addr1.slice(2).toUpperCase()}`, toAddress: treasury, baseUnits: 25_000_000n, usdCents: 2500n, txHash: `0x${hex(32)}`, tokenContract: TOKEN.contract.toLowerCase(), createdAt: new Date(Date.now() + 60_000) },
  });
  const { exception: exc1 } = await openOrRecur({
    tenantId: tA.id, source: 'SYSTEM', dimension: 'D01', kind: 'status_diff', dedupeKey: `t19a-${stamp}-1`,
    oursSnapshot: { secret: `SECRET-SNAP-${stamp}` }, theirsSnapshot: {}, chainRef: tx1, orderId: order1.id, playerId: p1.id, windowDay: today,
    actor: null, actorLabel: '系统',
  });
  await prisma.reconExceptionNote.create({ data: { tenantId: tA.id, exceptionId: exc1.id, authorId: full.op.id, kind: 'comment', body: `SECRET-NOTE-${stamp}` } });
  const secretEmail = `secret-op-${stamp}@e2e.local`;
  const secretIp = '10.77.19.1';
  await writeAudit({ tenantId: tA.id, actorLabel: secretEmail, action: 'deposit.credit', targetType: 'DepositOrder', targetId: order1.id, metadata: { reason: `SECRET-ACK-${stamp}` }, ip: secretIp });
  await prisma.riskFlag.create({ data: { tenantId: tA.id, userId: p1.id, type: 'large_deposit', severity: 'HIGH', detail: { note: `SECRET-RISK-${stamp}` } } });

  // ══ ② 夹具:法币(SGPay)单 ══════════════════════════════════════════════════
  const sgNo = `SG${stamp}`;
  const fiat = await prisma.depositOrder.create({
    data: {
      tenantId: tA.id, userId: p2.id, method: 'FIAT', channel: 'sgpay', status: 'CREDITED', requestedCurrency: 'CNY', requestedAmount: '100',
      creditedUsdCents: 1400n, payerRef: sgNo, externalId: `mid:${sgNo}`, creditedAt: new Date(), metadata: { sgpayCredit: { providerNo: sgNo } },
    },
  });

  // ══ ③ 夹具:提现 → 出款确认(真实路径)══════════════════════════════════════
  await prisma.$transaction(async (tx) => {
    const userAcc = await getOrCreateAccount(tx, { tenantId: tA.id, type: 'USER', currency: 'USD', userId: p3.id });
    const extAcc = await getOrCreateAccount(tx, { tenantId: tA.id, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'e2e-recon-trace 测试夹具:脚本要能反复重跑',
      tenantId: tA.id, type: 'DEPOSIT', metadata: { reason: 'e2e-t19a-fund' },
      postings: [{ account: extAcc, amount: -100_000n }, { account: userAcc, amount: 100_000n }],
    });
  });
  const wd = await requestWithdrawal({
    tenantId: tA.id, userId: p3.id, usdAmount: 5_000n, feeCents: 200n, netCents: 4_800n,
    payoutCurrency: TOKEN.symbol, payoutAmount: '48', rate: 1, network: ARB, toAddress: `0x${hex(20)}`,
    payoutTokenContract: TOKEN.contract, payoutTokenDecimals: TOKEN.decimals,
  });
  await approveWithdrawal({ transactionId: wd.id, tenantId: tA.id, actorLabel: secretEmail, isPlatform: false });
  await claimQueuedPayouts(tA.id, 50);
  const txW = `0x${hex(32)}`;
  await markPayoutSent({ transactionId: wd.id, tenantId: tA.id, isPlatform: false, txHash: txW, actorLabel: secretEmail });
  const conf = await confirmPayout(wd.id, `${ARB}:${txW}:0`);
  check('前置:③ 出款确认成功', conf === 'ok', conf);
  await prisma.approvalRequest.create({
    data: {
      tenantId: tA.id, actionKey: 'withdrawal.approve', dedupeKey: `t19a-${stamp}`, payload: { ackRisk: `SECRET-APPROVAL-${stamp}` }, payloadHash: sha256(String(stamp)),
      targetType: 'Transaction', targetId: wd.id, requestedBy: full.op.id, requestedByLabel: secretEmail, requiredCount: 1, status: 'APPROVED',
    },
  });

  // ══ ④ 夹具:冷地址两笔(一笔当天取过数、一笔那条链当天没取数)════════════════════
  const tx4 = `0x${hex(32)}`;
  const c4 = await creditCryptoTransfer({ network: ARB, token: TOKEN, txHash: tx4, logIndex: 0, toAddress: addr4, baseUnits: 3_000_000n, confirmations: CFG.confirmations });
  const tx5 = `0x${hex(32)}`;
  const c5 = await creditCryptoTransfer({ network: ETH, token: ETH_TOKEN, txHash: tx5, logIndex: 0, toAddress: addr5, baseUnits: 3_000_000n, confirmations: networkConfig(ETH).confirmations });
  check('前置:④ 两笔冷地址充值入账成功', c4.status === 'credited' && c5.status === 'credited', j({ c4, c5 }));

  // ══ ⑥ 夹具:租户 B 用**同一个哈希** tx1 的充值单 + 观测 + 差错单 ═══════════════════
  const orderB = await prisma.depositOrder.create({
    data: {
      tenantId: tB.id, userId: pB.id, method: 'CRYPTO', channel: 'arbitrum_sepolia', status: 'CREDITED', requestedCurrency: TOKEN.symbol, requestedAmount: '7',
      creditedUsdCents: 700n, network: ARB, address: `0x${hex(20)}`, txHash: tx1, logIndex: 0, creditedAt: new Date(),
    },
  });
  const obsB = await recordObservation({ tenantId: tB.id, dimension: CHAIN_DIM, windowDate: today, sourceKind: 'SAME_SOURCE', factKey: `${tx1}:0`, raw: { transactionHash: tx1, logIndex: 0, from: '0xb', to: '0xb', value: '7000000', token: TOKEN.symbol } });
  const { exception: excB } = await openOrRecur({
    tenantId: tB.id, source: 'SYSTEM', dimension: 'D01', kind: 'status_diff', dedupeKey: `t19a-${stamp}-b`, oursSnapshot: {}, theirsSnapshot: {},
    chainRef: tx1, orderId: orderB.id, playerId: pB.id, windowDay: today, actor: null, actorLabel: '系统',
  });
  const bIds = [orderB.id, obsB.id, excB.id];

  // ── ① 按哈希查:节点来源逐个读库核对 ─────────────────────────────────────────
  console.log('① 加密全链:按哈希查');
  const h1 = await trace(full.token, 'hash', tx1);
  check('① 按哈希查 200', h1.status === 200, h1.text.slice(0, 200));
  const nodes1 = h1.body.data?.nodes ?? [];
  const obsRow = await prisma.reconObservation.findFirstOrThrow({ where: { tenantId: tA.id, factKey: `${tx1}:0` } });
  const excAudits = await prisma.auditLog.findMany({ where: { tenantId: tA.id, targetId: { in: [order1.id, exc1.id] } }, select: { id: true } });
  const expected1 = [
    `deposit_order:${order1.id}`, `chain_observation:${obsRow.id}`, `journal:${order1.creditJournalId}`,
    `sweep:${sweepAfter.id}`, `exception:${exc1.id}`, ...excAudits.map((a) => `audit:${a.id}`),
  ];
  check('① 夹具自检:观测写库成功、凭证已挂上订单、审计 ≥ 2 条', obs1.wasNew && !!order1.creditJournalId && excAudits.length >= 2, j({ wasNew: obs1.wasNew, cj: order1.creditJournalId, audits: excAudits.length }));
  check('① 时间线节点 = 读库算出的那一组(订单 · 观测 · 入账凭证 · 归集 · 差错单 · 审计)', sameSet(keysOf(h1), expected1), j({ got: keysOf(h1), want: expected1 }));
  check('① 同一地址更早的那次归集没被推断成去向', !keysOf(h1).includes(`sweep:${sweepBefore.id}`));
  const sweepN = nodes1.find((n) => n.key === `sweep:${sweepAfter.id}`);
  check('① 归集节点标「推断」且说明写明依据', sweepN?.inferred === true && (sweepN?.detail ?? '').startsWith('推断'), j(sweepN));
  check('① 其余节点都不是推断', nodes1.filter((n) => n.kind !== 'sweep').every((n) => !n.inferred));
  const ats = nodes1.map((n) => Date.parse(n.at));
  check('① 节点按时刻升序', ats.every((t, i) => i === 0 || t >= ats[i - 1]), j(nodes1.map((n) => [n.kind, n.at])));
  const depN = nodes1.find((n) => n.key === `deposit_order:${order1.id}`);
  check('① 订单节点状态 = 库里的订单状态', depN?.status.value === order1.status, j(depN?.status));

  console.log('① 四种查法同一条时间线');
  const o1 = await trace(full.token, 'order', order1.id);
  const u1 = await trace(full.token, 'player', p1.username);
  const a1 = await trace(full.token, 'address', `0x${addr1.slice(2).toUpperCase()}`);
  check('① 按订单号查 = 按哈希查', sameSet(keysOf(o1), keysOf(h1)), j({ order: keysOf(o1) }));
  check('① 按玩家查 = 按哈希查', sameSet(keysOf(u1), keysOf(h1)), j({ player: keysOf(u1) }));
  check('① 按地址查(大写地址)= 按哈希查 + 这个地址更早那次归集(地址直接命中、不推断)',
    sameSet(keysOf(a1), [...keysOf(h1), `sweep:${sweepBefore.id}`])
      && a1.body.data?.nodes.find((n) => n.key === `sweep:${sweepBefore.id}`)?.inferred === false
      && a1.body.data?.nodes.find((n) => n.key === `sweep:${sweepAfter.id}`)?.inferred === true,
    j({ address: keysOf(a1) }));
  check('① 按玩家 / 地址查都带出玩家名', (u1.body.data?.players ?? []).some((p) => p.id === p1.id) && (a1.body.data?.players ?? []).some((p) => p.id === p1.id));

  // ── ② 哈希大小写 · 喂错哈希 · 法币两种单号 ────────────────────────────────────
  console.log('② 归一与法币');
  const hUp = await trace(full.token, 'hash', `0x${tx1.slice(2).toUpperCase()}`);
  const hMixed = await trace(full.token, 'hash', `  0X${tx1.slice(2, 20).toUpperCase()}${tx1.slice(20)}  `);
  check('② EVM 哈希全大写仍命中同一条时间线', sameSet(keysOf(hUp), keysOf(h1)), j(keysOf(hUp)));
  check('② 大小写混写 + 首尾空白仍命中', sameSet(keysOf(hMixed), keysOf(h1)), j(keysOf(hMixed)));
  const wrong = `${tx1.slice(0, -1)}${tx1.endsWith('0') ? '1' : '0'}`;
  const hWrong = await trace(full.token, 'hash', wrong);
  check('② 喂错一位的哈希查不到任何节点,并给出核对建议', hWrong.status === 200 && (hWrong.body.data?.nodes.length ?? -1) === 0 && !!hWrong.body.data?.emptyText, j(hWrong.body.data));
  const fOurs = await trace(full.token, 'order', fiat.id);
  const fSg = await trace(full.token, 'order', sgNo);
  check('② 法币单按我方单号命中', keysOf(fOurs).includes(`deposit_order:${fiat.id}`), j(keysOf(fOurs)));
  check('② 法币单按 SGPay 单号命中同一张', keysOf(fSg).includes(`deposit_order:${fiat.id}`) && sameSet(keysOf(fSg), keysOf(fOurs)), j(keysOf(fSg)));
  const fWrong = await trace(full.token, 'order', `${sgNo}X`);
  check('② 喂错单号查不到', (fWrong.body.data?.nodes.length ?? -1) === 0, j(keysOf(fWrong)));
  const bad = await trace(full.token, 'nope', tx1);
  check('② 查询类型不认 → 400 且原因可读', bad.status === 400 && (bad.body.error ?? '').includes('查询类型'), bad.text);

  // ── ③ 提现 ───────────────────────────────────────────────────────────────
  console.log('③ 提现与出款回执');
  const wRow = await prisma.transaction.findUniqueOrThrow({ where: { id: wd.id } });
  const w1 = await trace(full.token, 'hash', txW);
  const wKeys = keysOf(w1);
  check('③ 按出款哈希查到提现申请与出款回执', wKeys.includes(`withdrawal:${wd.id}`) && wKeys.includes(`payout:${wd.id}`), j(wKeys));
  const payN = w1.body.data?.nodes.find((n) => n.key === `payout:${wd.id}`);
  check('③ 出款回执状态 = 库里的出款状态(CONFIRMED)', wRow.payoutStatus === 'CONFIRMED' && payN?.status.value === wRow.payoutStatus, j({ db: wRow.payoutStatus, node: payN?.status }));
  check('③ 扣款凭证在线上', !!wRow.journalEntryId && wKeys.includes(`journal:${wRow.journalEntryId}`), j({ je: wRow.journalEntryId, wKeys }));
  check('③ 提现节点直达提现页 ?id=', w1.body.data?.nodes.find((n) => n.key === `withdrawal:${wd.id}`)?.link?.href === `/admin/withdrawals?id=${wd.id}`);

  // ── ④ 冷地址 ─────────────────────────────────────────────────────────────
  console.log('④ 冷地址没有链上观测');
  const c4r = await trace(full.token, 'hash', tx4);
  const miss4 = c4r.body.data?.nodes.find((n) => n.kind === 'chain_observation_missing');
  check('④ 当天取过数:节点写「这个地址当天不在取数范围内,没有链上观测」并带选址规模',
    !!miss4 && miss4.detail.includes(`这个地址当天(${today})不在取数范围内,没有链上观测`) && miss4.detail.includes('计划 5') && miss4.detail.includes('截掉 2'), j(miss4));
  const c5r = await trace(full.token, 'hash', tx5);
  const miss5 = c5r.body.data?.nodes.find((n) => n.kind === 'chain_observation_missing');
  check('④ 那条链当天没取数:节点写明「还没有链上取数记录」', !!miss5 && miss5.detail.includes('还没有链上取数记录'), j(miss5));
  check('④ 有观测的那笔(tx1)不出「没有观测」节点', !nodes1.some((n) => n.kind === 'chain_observation_missing'));

  // ── ⑤ 可见范围 ───────────────────────────────────────────────────────────
  console.log('⑤ 可见范围');
  for (const [label, r] of [['按哈希', h1], ['按玩家', u1], ['按地址', a1], ['提现', w1]] as const) {
    const t = r.text;
    const leaks = [secretEmail, secretIp, `SECRET-ACK-${stamp}`, `SECRET-NOTE-${stamp}`, `SECRET-SNAP-${stamp}`, `SECRET-RISK-${stamp}`, `SECRET-APPROVAL-${stamp}`]
      .filter((s) => t.includes(s));
    check(`⑤ ${label}:返回体里没有操作员邮箱 / IP / 人为确认内容 / 评论 / 差错快照 / 风控标记 / 审批确认`, leaks.length === 0, j(leaks));
    const keys = ['"actorLabel"', '"ip"', '"metadata"', '"notes"', '"attachments"', '"closeNote"', '"oursSnapshot"', '"theirsSnapshot"', '"payload"', '"riskFlags"', '"requestedByLabel"']
      .filter((k) => t.includes(k));
    check(`⑤ ${label}:返回体里不存在这些字段`, keys.length === 0, j(keys));
  }

  // ── ⑥ 隔离与权限 ──────────────────────────────────────────────────────────
  console.log('⑥ 隔离与权限');
  check('⑥ 租户 A 查同一哈希:一个 B 的行都没有', !bIds.some((id) => h1.text.includes(id)), j(bIds));
  const hB = await trace(opB.token, 'hash', tx1);
  check('⑥ 租户 B 查同一哈希:只看到自己的单子与差错单',
    keysOf(hB).includes(`deposit_order:${orderB.id}`) && keysOf(hB).includes(`exception:${excB.id}`) && !hB.text.includes(order1.id) && !hB.text.includes(exc1.id), j(keysOf(hB)));
  const bOrder = await trace(opB.token, 'order', order1.id);
  check('⑥ 租户 B 按 A 的单号查不到', (bOrder.body.data?.nodes.length ?? -1) === 0, j(keysOf(bOrder)));
  const bPlayer = await trace(opB.token, 'player', p1.id);
  check('⑥ 租户 B 按 A 的玩家 id 查不到', (bPlayer.body.data?.nodes.length ?? -1) === 0 && (bPlayer.body.data?.players.length ?? -1) === 0, j(bPlayer.body.data));
  const r403 = await trace(noPerm.token, 'hash', tx1);
  check('⑥ 没有 deposits.view → 403', r403.status === 403, `${r403.status}`);
  const r401 = await trace(null, 'hash', tx1);
  check('⑥ 未登录 → 401', r401.status === 401, `${r401.status}`);
  const csN = await trace(csNew.token, 'hash', tx1);
  check('⑥ 新建的「客服」角色(预置模板)能看', csN.status === 200 && sameSet(keysOf(csN), keysOf(h1)), `${csN.status}`);
  const csO = await trace(csOld.token, 'hash', tx1);
  check('⑥ 原有客服角色(没勾 deposits.view)→ 403', csO.status === 403, `${csO.status}`);
  const csW = await trace(csNew.token, 'hash', txW);
  const csWn = csW.body.data?.nodes.find((n) => n.key === `withdrawal:${wd.id}`);
  check('⑥ 客服没有提现权限:提现节点不给链接,并写明缺哪个权限', !!csWn && csWn.link === null && (csWn.linkNote ?? '').includes('查看提现'), j(csWn));
  const csDep = csN.body.data?.nodes.find((n) => n.key === `deposit_order:${order1.id}`);
  check('⑥ 客服有充值订单权限:订单节点给链接', csDep?.link?.href === '/admin/deposits', j(csDep?.link));

  // ── D-599 深链:带参数打开即查 ────────────────────────────────────────────────
  console.log('D-599 深链');
  const page = await getRaw(csNew.token, `/admin/reconciliation/trace?${new URLSearchParams({ type: 'hash', q: tx1 }).toString()}`);
  check('D-599 带 ?type=hash&q= 打开页面 200,首屏(服务端直出)里已有这笔订单与差错单', page.status === 200 && page.text.includes(order1.id) && page.text.includes(exc1.id), `${page.status}`);
  check('D-599 首屏同样不带敏感值', ![secretEmail, secretIp, `SECRET-ACK-${stamp}`].some((s) => page.text.includes(s)));
  const pageBad = await getRaw(csNew.token, '/admin/reconciliation/trace?type=nope&q=');
  check('D-599 参数非法:照常 200、显示空搜索框的引导语、不报错', pageBad.status === 200 && pageBad.text.includes('输入一个哈希、单号、玩家或地址开始查') && !pageBad.text.includes(order1.id), `${pageBad.status}`);
  const pageB = await getRaw(opB.token, `/admin/reconciliation/trace?${new URLSearchParams({ type: 'hash', q: tx1 }).toString()}`);
  check('D-599 租户 B 打开同一个深链只看到自己的', pageB.status === 200 && pageB.text.includes(orderB.id) && !pageB.text.includes(order1.id), `${pageB.status}`);
  const pageAnon = await getRaw(null, `/admin/reconciliation/trace?type=hash&q=${tx1}`, true);
  check('D-599 未登录打开页面 → 跳登录', (pageAnon.location ?? '').includes('login'), `${pageAnon.status} ${pageAnon.location}`);
  const pageOld = await getRaw(csOld.token, `/admin/reconciliation/trace?type=hash&q=${tx1}`, true);
  // 登录后的页面先流式输出外壳,拒绝时的跳转可能落在 200 正文里 —— 判据是「被弹去首页的拒绝地址」,不是状态码(先例同上)
  check('D-599 原有客服角色打开页面 → 弹回首页(带拒绝原因)且正文不带数据', /denied/.test(pageOld.location ?? '') && !pageOld.text.includes(order1.id), `${pageOld.status} → ${pageOld.location}`);

  // ── ⑦ 充值订单页搜索行为不变 ──────────────────────────────────────────────────
  console.log('⑦ 充值订单页搜索(不改)');
  const dep = async (q: string) => {
    const r = await getRaw(full.token, `/api/admin/deposits?${new URLSearchParams({ q }).toString()}`);
    const b = JSON.parse(r.text) as { data?: { orders: { id: string }[] } };
    return (b.data?.orders ?? []).map((o) => o.id);
  };
  check('⑦ 充值订单页 q=整串哈希(小写)→ 命中', (await dep(tx1)).includes(order1.id));
  check('⑦ 充值订单页 q=大写哈希 → 仍按子串区分大小写、不命中(改前口径,本卡不改)', !(await dep(tx1.toUpperCase())).includes(order1.id));
  check('⑦ 充值订单页 q=单号前 12 位 → 命中(前缀)', (await dep(order1.id.slice(0, 12))).includes(order1.id));
  check('⑦ 充值订单页 q=地址中段 → 命中(子串)', (await dep(addr1.slice(5, 25))).includes(order1.id));

  // ── L-209 与收尾 ─────────────────────────────────────────────────────────
  check('L-209 整个进程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
  console.log('\n收尾:删除夹具数据并回查残留');
  const all = [tA.id, tB.id];
  await purgeTenants(all);
  const leftovers = (await countTenantRows(all)).filter((r) => r.count > 0);
  check('收尾 租户作用域各表零残留', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身已删', (await prisma.tenant.count({ where: { id: { in: all } } })) === 0);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T19a 资金追踪 E2E');
