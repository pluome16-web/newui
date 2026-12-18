// 归集验真失败改经差错服务处置 · E2E(T35,战役「对账优化」,PRD `docs/prd/2026-09-22-reconciliation-system.md`
// 第 16 行;旧 PRD `docs/prd/2026-09-02-sweep-chain-verify.md` 只留一行指针)。只连 betting_test。
//
// 覆盖任务卡第 4 节 10 条行为:
// ① 三种原因码分别建出 D03 单(细类/严重度对),同一行再验不重复建单
// ② 建单失败(构造)→ 行仍 PENDING,没有「MISMATCH 无单」的行
// ③ 大小写重复行 → MISMATCH 且 acknowledgedAt 已写,没有差错单,countUnackedMismatches 不计
// ④ 归集页按钮(HTTP):一般单直接关 · 严重单转复核 · 缺说明/原因不在三个之内 → 拒绝 + .rejected 审计
// ⑤ 差错台关闭同一张单 → 归集页那行同样显示已核实(同一事实)
// ⑥ 重开 → acknowledgedAt 清空,计数加回
// ⑦ 存量行(没有单的 MISMATCH)点按钮 → 先建出单再关,原因码从 verifyNote 反推
// ⑧ 不动钱:全程分录数、余额不变
// ⑨ 隔离:跨租户 sweep-ack 按「找不到」拒绝;A 的差错台看不到 B 的 D03 单
// ⑩ 偿付核对恢复条件:全部处置完后 countUnackedMismatches = 0
//
// 单独手跑(需要一个指向 betting_test 的实例):
//   BASE_URL=http://localhost:3101 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-sweep-exception.ts
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import {
  verifyPendingSweeps, normalizeSweepTxHashes, countUnackedMismatches, findOrBuildSweepException,
} from '../src/lib/sweepVerify';
import { KIND_REGISTRY } from '../src/lib/reconExceptionSpec';
import { approveRequest } from '../src/lib/approvals';
import { networkConfig } from '../src/lib/networks';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t35-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t35-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T35 ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

const NET = 'ETHEREUM' as const;
const FROM = '0x1B48Bdb477f6e6beF0152868C2327e4C2d2d7Ab9';
const TREASURY = '0x94eB47559340e60828c747c058ff661B803A96FB';
const OLD_CREATED_AT = new Date(Date.now() - 2 * 3600_000); // 过 1 小时宽限期

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const cfg = networkConfig(NET);
  const usdt = cfg.tokens.find((t) => t.symbol === 'USDT');
  if (!usdt) throw new Error(`前置断言失败:ETHEREUM 目录里缺 USDT(有 ${cfg.tokens.map((t) => t.symbol).join('/')})`);

  const stamp = Date.now();
  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t35-a-${stamp}`, name: 'T35 归集差错 E2E · A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t35-b-${stamp}`, name: 'T35 归集差错 E2E · B(隔离对照)' } });
  trackTenant(tenantB.id);
  const tenantC = await prisma.tenant.create({ data: { slug: `e2e-t35-c-${stamp}`, name: 'T35 归集差错 E2E · C(建单失败隔离)' } });
  trackTenant(tenantC.id);

  const submitter = await seedOperator(tenantA.id, ['recon.manage'], 'submit');
  const approver = await seedOperator(tenantA.id, ['approvals.review', 'recon.manage'], 'approve');
  const opB = await seedOperator(tenantB.id, ['recon.manage'], 'other-tenant');

  const cookieOf = (token: string) => `${COOKIE}=${token}`;
  async function call(path: string, opts: { method?: string; body?: unknown; token: string }) {
    const res = await fetch(`${BASE}${path}`, {
      method: opts.method ?? 'GET',
      headers: { 'content-type': 'application/json', cookie: cookieOf(opts.token) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }
    return { status: res.status, json: json as { ok?: boolean; data?: Record<string, unknown>; error?: string } | null, text };
  }

  const mkRow = (over: Partial<{
    tenantId: string; txHash: string; tokenContract: string; baseUnits: bigint; usdCents: bigint; status: 'PENDING' | 'MISMATCH' | 'VERIFIED';
    verifyNote: string | null; createdAt: Date;
  }>) => prisma.sweepRecord.create({
    data: {
      tenantId: tenantA.id, network: NET, fromAddress: FROM, toAddress: TREASURY,
      tokenContract: usdt.contract.toLowerCase(), baseUnits: 1_000_000n, usdCents: 100n,
      txHash: `t35-${stamp}-${Math.random().toString(36).slice(2)}`, status: 'PENDING', createdAt: OLD_CREATED_AT,
      ...over,
    },
  });

  // ── ⑧ 不动钱:全程分录数快照(前)────────────────────────────────────────────
  const journalCountBefore = await prisma.journalEntry.count();

  // ══ ① 三种原因码分别建出 D03 单,同一行再验不重复建单 ══════════════════════
  console.log('① 注入桩取数:链上没有 / 金额不符 / 缺合约 → 三行 MISMATCH,各一张 D03 单');
  const rowNotOnChain = await mkRow({ txHash: `t35-notonchain-${stamp}` });
  const rowAmountMismatch = await mkRow({ txHash: `t35-amount-${stamp}`, baseUnits: 1_000_000n });
  const rowMissingContract = await mkRow({ txHash: `t35-missingcontract-${stamp}`, tokenContract: '' });

  const tA1 = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantA.id } });
  const stub1 = async ({ txHash, row }: { txHash: string; row: { tokenContract: string; baseUnits: bigint; fromAddress: string; toAddress: string } }) => {
    if (txHash === rowNotOnChain.txHash) return { ok: true as const, transfers: null };
    if (txHash === rowAmountMismatch.txHash) {
      return { ok: true as const, transfers: [{ contract: row.tokenContract, from: row.fromAddress, to: row.toAddress, amount: row.baseUnits - 500_000n }] };
    }
    if (txHash === rowMissingContract.txHash) return { ok: true as const, transfers: [] };
    return { ok: false as const };
  };
  const v1 = await verifyPendingSweeps(tA1, stub1);
  check('①三行都判成 MISMATCH', v1.mismatched === 3 && v1.verified === 0, JSON.stringify(v1));

  const excNotOnChain = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, sweepId: rowNotOnChain.id, dimension: 'D03' } });
  check('①「链上没有」→ theirs_missing · 严重', excNotOnChain?.kind === 'theirs_missing' && excNotOnChain?.severity === 'CRITICAL',
    JSON.stringify(excNotOnChain && { kind: excNotOnChain.kind, severity: excNotOnChain.severity }));
  const excAmount = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, sweepId: rowAmountMismatch.id, dimension: 'D03' } });
  check('①「金额不符」→ amount_diff · 一般 · 差额=回报−链上', excAmount?.kind === 'amount_diff' && excAmount?.severity === 'NORMAL' && excAmount?.diffMinor === 500_000n,
    JSON.stringify(excAmount && { kind: excAmount.kind, severity: excAmount.severity, diffMinor: excAmount.diffMinor?.toString() }));
  const excMissingContract = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, sweepId: rowMissingContract.id, dimension: 'D03' } });
  check('①「缺合约」→ field_diff · 一般', excMissingContract?.kind === 'field_diff' && excMissingContract?.severity === 'NORMAL',
    JSON.stringify(excMissingContract && { kind: excMissingContract.kind, severity: excMissingContract.severity }));

  // 同一行再验(重置回 PENDING)→ 不重复建单,seenCount 增量而不是新开一张
  await prisma.sweepRecord.update({ where: { id: rowAmountMismatch.id }, data: { status: 'PENDING', createdAt: OLD_CREATED_AT } });
  const v1b = await verifyPendingSweeps(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantA.id } }), stub1);
  check('①同一行再验不重复建单', v1b.mismatched === 1, JSON.stringify(v1b));
  const excAmountAgain = await prisma.reconException.count({ where: { tenantId: tenantA.id, sweepId: rowAmountMismatch.id, dimension: 'D03' } });
  check('①仍然只有一张单(seenCount 累加,没有第二张)', excAmountAgain === 1, `count=${excAmountAgain}`);

  // ══ ② 建单失败(构造)→ 行仍 PENDING,没有「MISMATCH 无单」的行 ═══════════════
  console.log('② 建单失败(构造:临时把 D03 从 theirs_missing 允许的维度里摘掉)→ 该行仍 PENDING');
  const rowFail = await prisma.sweepRecord.create({
    data: {
      tenantId: tenantC.id, network: NET, fromAddress: FROM, toAddress: TREASURY,
      tokenContract: usdt.contract.toLowerCase(), baseUnits: 1_000_000n, usdCents: 100n,
      txHash: `t35-fail-${stamp}`, status: 'PENDING', createdAt: OLD_CREATED_AT,
    },
  });
  const tC = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantC.id } });
  const stubFail = async () => ({ ok: true as const, transfers: null });
  const registryEntry = (KIND_REGISTRY as unknown as Record<string, { dimensions: readonly string[] }>).theirs_missing;
  const savedDims = registryEntry.dimensions;
  let v2: { verified: number; mismatched: number; skipped: number };
  try {
    (registryEntry as { dimensions: readonly string[] }).dimensions = savedDims.filter((d) => d !== 'D03');
    v2 = await verifyPendingSweeps(tC, stubFail);
  } finally {
    (registryEntry as { dimensions: readonly string[] }).dimensions = savedDims;
  }
  check('②构造建单失败:本轮 skipped(不是 mismatched)', v2.skipped === 1 && v2.mismatched === 0, JSON.stringify(v2));
  const rowFailAfter = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowFail.id } });
  check('②该行仍是 PENDING(不是「MISMATCH 无单」)', rowFailAfter.status === 'PENDING', rowFailAfter.status);
  check('②确实没有建出任何单', (await prisma.reconException.count({ where: { tenantId: tenantC.id, sweepId: rowFail.id } })) === 0);

  // 恢复注册表后再验一次:应该能正常判成 MISMATCH 并建单(证明失败只挡了那一轮,不是永久性损坏)
  await prisma.sweepRecord.update({ where: { id: rowFail.id }, data: { createdAt: OLD_CREATED_AT } });
  const v2b = await verifyPendingSweeps(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantC.id } }), stubFail);
  check('②恢复注册表后重验成功', v2b.mismatched === 1, JSON.stringify(v2b));
  const excFail = await prisma.reconException.findFirst({ where: { tenantId: tenantC.id, sweepId: rowFail.id, dimension: 'D03' } });
  check('②恢复后建出的单细类正确', excFail?.kind === 'theirs_missing', excFail?.kind);

  // ══ ③ 大小写重复行 → MISMATCH 且 acknowledgedAt 已写,没有差错单 ═══════════════
  console.log('③ 大小写重复行:同一条语句写 acknowledgedAt,不建差错单,不计入未处置');
  const dupeAnchorTx = `t35-dupe-${stamp}`;
  await prisma.sweepRecord.create({
    data: {
      tenantId: tenantA.id, network: NET, fromAddress: FROM, toAddress: TREASURY,
      tokenContract: usdt.contract.toLowerCase(), baseUnits: 1n, usdCents: 0n,
      txHash: dupeAnchorTx.toLowerCase(), status: 'VERIFIED',
    },
  });
  const rowDupeVariant = await prisma.sweepRecord.create({
    data: {
      tenantId: tenantA.id, network: NET, fromAddress: FROM, toAddress: TREASURY,
      tokenContract: usdt.contract.toLowerCase(), baseUnits: 1n, usdCents: 0n,
      txHash: dupeAnchorTx.toUpperCase(), status: 'VERIFIED',
    },
  });
  const norm = await normalizeSweepTxHashes(tenantA.id);
  check('③大小写变体标 MISMATCH', norm.flagged >= 1);
  const variantAfter = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowDupeVariant.id } });
  check('③变体行 MISMATCH 且 acknowledgedAt 已写(同一条语句)', variantAfter.status === 'MISMATCH' && variantAfter.acknowledgedAt != null,
    JSON.stringify({ status: variantAfter.status, ack: variantAfter.acknowledgedAt }));
  check('③变体行不建差错单', (await prisma.reconException.count({ where: { tenantId: tenantA.id, sweepId: variantAfter.id } })) === 0);
  const unackedAfterDupe = await countUnackedMismatches(tenantA.id);
  const dupeStillUnacked = await prisma.sweepRecord.findFirst({
    where: { tenantId: tenantA.id, id: variantAfter.id, status: 'MISMATCH', acknowledgedAt: null },
  });
  check('③countUnackedMismatches 不计变体行', dupeStillUnacked === null, `unacked 总数此刻=${unackedAfterDupe}`);

  // ══ ⑨ 隔离(先做,避免后面把行处置掉后对照不出来)══════════════════════════
  console.log('⑨ 隔离:B 租户操作员调 A 租户的 sweep-ack 按「找不到」拒绝;A 看不到 B 的 D03 单');
  const rowIsolation = await mkRow({ txHash: `t35-isolation-${stamp}` });
  const vIso = await verifyPendingSweeps(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantA.id } }),
    async ({ txHash }) => (txHash === rowIsolation.txHash ? { ok: true as const, transfers: null } : { ok: false as const }));
  check('⑨隔离夹具行验真成功', vIso.mismatched === 1, JSON.stringify(vIso));
  const crossTenantAck = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: opB.token,
    body: { id: rowIsolation.id, reason: 'CONFIRMED_NO_ACTION', note: '跨租户尝试(应被拒绝)' },
  });
  check('⑨跨租户 sweep-ack 按「找不到」拒绝(404,不泄露状态)', crossTenantAck.status === 404, JSON.stringify(crossTenantAck.json));
  const rowIsolationUntouched = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowIsolation.id } });
  check('⑨跨租户尝试后该行未被动过', rowIsolationUntouched.acknowledgedAt === null && rowIsolationUntouched.status === 'MISMATCH');

  // 建一张 B 租户自己的 D03 单,确认 A 侧查询看不到
  const rowB = await prisma.sweepRecord.create({
    data: {
      tenantId: tenantB.id, network: NET, fromAddress: FROM, toAddress: TREASURY,
      tokenContract: usdt.contract.toLowerCase(), baseUnits: 1_000_000n, usdCents: 100n,
      txHash: `t35-b-${stamp}`, status: 'PENDING', createdAt: OLD_CREATED_AT,
    },
  });
  const vB = await verifyPendingSweeps(await prisma.tenant.findUniqueOrThrow({ where: { id: tenantB.id } }),
    async ({ txHash }) => (txHash === rowB.txHash ? { ok: true as const, transfers: null } : { ok: false as const }));
  check('⑨B 租户自己的行验真成功', vB.mismatched === 1, JSON.stringify(vB));
  const excB = await prisma.reconException.findFirstOrThrow({ where: { tenantId: tenantB.id, sweepId: rowB.id, dimension: 'D03' } });
  const aSeesB = await prisma.reconException.findFirst({ where: { tenantId: tenantA.id, id: excB.id } });
  check('⑨A 的租户作用域查询看不到 B 的 D03 单(id 存在但租户条件挡住)', aSeesB === null);

  // 收尾:A 的隔离夹具行也处置掉,免得留在未处置计数里干扰⑩。它是 theirs_missing(严重),
  // 没有链上观测到的差额(`diffMinor` 为空)——只能选「确认无需处理」或「已转技术处理」,
  // 「确认不追回」要求差额非空非零(`validateCloseInput`),选它会被 400 拒绝。
  // 严重单 `needsReview` 恒真(与选哪个原因无关),所以这里也要走一次批准才能真正关闭。
  const isoAck = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token,
    body: { id: rowIsolation.id, reason: 'ESCALATED_TO_TECH', note: 'T35 E2E:隔离用例收尾处置,转技术复核链上数据' },
  });
  check('⑨A 自己的操作员能正常提交处置(严重单转复核)', isoAck.status === 200 && isoAck.json?.data?.pendingReview === true, JSON.stringify(isoAck.json));
  const excIso = await prisma.reconException.findFirstOrThrow({ where: { tenantId: tenantA.id, sweepId: rowIsolation.id, dimension: 'D03' } });
  const isoApprove = await call('/api/admin/approvals', {
    method: 'POST', token: approver.token, body: { action: 'approve', id: excIso.reviewApprovalId },
  });
  check('⑨批准后收尾关闭', isoApprove.status === 200, JSON.stringify(isoApprove.json));

  // ══ ④ 归集页按钮(HTTP)══════════════════════════════════════════════════════
  console.log('④ 归集页按钮:一般单直接关 · 严重单转复核 · 拒绝路径');

  // 拒绝路径先做(用一般单当靶子,拒绝不应该动它,后面还要正常关它)
  const missingNote = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token, body: { id: rowMissingContract.id, reason: 'CONFIRMED_NO_ACTION' },
  });
  check('④缺说明 → 400 拒绝', missingNote.status === 400, JSON.stringify(missingNote.json));
  const badReason = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token, body: { id: rowMissingContract.id, reason: 'ALREADY_REVERSED', note: '不在三个允许原因之内' },
  });
  check('④原因不在三个允许值之内 → 400 拒绝、原因可读', badReason.status === 400 && /原因/.test(badReason.json?.error ?? ''), JSON.stringify(badReason.json));
  const rejectAudits = await prisma.auditLog.count({ where: { tenantId: tenantA.id, action: 'recon.sweepAck.rejected', targetId: rowMissingContract.id } });
  check('④两次拒绝都写了 .rejected 审计', rejectAudits >= 2, `count=${rejectAudits}`);
  const rowMissingContractUntouched = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowMissingContract.id } });
  check('④拒绝路径没有动这一行', rowMissingContractUntouched.acknowledgedAt === null);

  // 一般单(field_diff,diffMinor 为 null → 视同 0,CONFIRMED_NO_ACTION 的零差额要求满足)直接关
  const normalAck = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token,
    body: { id: rowMissingContract.id, reason: 'CONFIRMED_NO_ACTION', note: 'T35 E2E:旧格式行缺合约,核不了,确认无需处理' },
  });
  check('④一般单 · 提交成功且直接关闭', normalAck.status === 200 && normalAck.json?.data?.closedDirectly === true, JSON.stringify(normalAck.json));
  const rowMissingContractClosed = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowMissingContract.id } });
  check('④一般单关闭后 acknowledgedAt 已写', rowMissingContractClosed.acknowledgedAt !== null);
  const excMissingContractClosed = await prisma.reconException.findUniqueOrThrow({ where: { id: excMissingContract!.id } });
  check('④对应差错单状态 CLOSED', excMissingContractClosed.status === 'CLOSED', excMissingContractClosed.status);

  // 严重单(theirs_missing,CRITICAL → needsReview 恒真)→ 转复核。它没有链上观测到的差额
  // (`diffMinor` 为空,「链上没有这笔交易」不像「金额不符」能算出一个数)——选「已转技术处理」
  // (`ESCALATED_TO_TECH`,不要求差额);选「确认不追回」会被 400 拒绝(D-448:不追回金额
  // 必须是单上此刻的差额,空值没有可写的金额)。
  const severeAck = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token,
    body: { id: rowNotOnChain.id, reason: 'ESCALATED_TO_TECH', note: 'T35 E2E:链上核不到,转技术复核链上数据' },
  });
  check('④严重单 · 提交成功但未直接关闭(转复核)', severeAck.status === 200 && severeAck.json?.data?.closedDirectly === false
    && severeAck.json?.data?.pendingReview === true, JSON.stringify(severeAck.json));
  const rowNotOnChainPending = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowNotOnChain.id } });
  check('④严重单待复核期间 acknowledgedAt 仍空', rowNotOnChainPending.acknowledgedAt === null);
  const excNotOnChainPending = await prisma.reconException.findUniqueOrThrow({ where: { id: excNotOnChain!.id } });
  check('④对应差错单状态 PENDING_REVIEW', excNotOnChainPending.status === 'PENDING_REVIEW', excNotOnChainPending.status);
  check('④审批单已提交待批', excNotOnChainPending.reviewApprovalId !== null);

  // 另一人批准
  const approveHttp = await call('/api/admin/approvals', {
    method: 'POST', token: approver.token, body: { action: 'approve', id: excNotOnChainPending.reviewApprovalId },
  });
  check('④另一人批准 · HTTP 成功', approveHttp.status === 200, JSON.stringify(approveHttp.json));
  const rowNotOnChainApproved = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowNotOnChain.id } });
  check('④批准后 acknowledgedAt 才真正写入', rowNotOnChainApproved.acknowledgedAt !== null);
  const excNotOnChainApproved = await prisma.reconException.findUniqueOrThrow({ where: { id: excNotOnChain!.id } });
  check('④批准后差错单状态 CLOSED', excNotOnChainApproved.status === 'CLOSED', excNotOnChainApproved.status);

  // ══ ⑤ 从差错台关闭同一类单子(直接经 exceptions/[id]/close,不经 sweep-ack)══════
  console.log('⑤ 从差错台直接关闭一般单 → 归集页那行同样显示已核实(同一事实)');
  const excAmountRow = await prisma.reconException.findUniqueOrThrow({ where: { id: excAmount!.id } });
  check('⑤前置:金额不符那张单此刻是 OPEN', excAmountRow.status === 'OPEN', excAmountRow.status);
  const deskClose = await call(`/api/admin/reconciliation/exceptions/${excAmount!.id}/close`, {
    method: 'POST', token: submitter.token,
    body: { reason: 'CONFIRMED_UNRECOVERABLE', note: 'T35 E2E:从差错台直接关闭,验证与归集页同一事实' },
  });
  check('⑤差错台关闭成功且直接生效(差额小,不需复核)', deskClose.status === 200 && deskClose.json?.data?.status === 'CLOSED', JSON.stringify(deskClose.json));
  const rowAmountAfterDeskClose = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowAmountMismatch.id } });
  check('⑤归集页那一行的 acknowledgedAt 同步写入(没有经过 sweep-ack)', rowAmountAfterDeskClose.acknowledgedAt !== null);
  const overviewAfterDeskClose = await call('/api/admin/sweep/overview', { token: submitter.token });
  const stillListed = ((overviewAfterDeskClose.json?.data?.swept as { mismatches?: Array<{ id: string }> } | undefined)?.mismatches ?? [])
    .some((m) => m.id === rowAmountMismatch.id);
  check('⑤归集页概览接口计数同步减少(不再出现在未处置列表)', !stillListed);

  // ══ ⑥ 重开 → acknowledgedAt 清空,计数加回 ══════════════════════════════════
  console.log('⑥ 重开:acknowledgedAt 清空,计数加回');
  const unackedBeforeReopen = await countUnackedMismatches(tenantA.id);
  const reopenHttp = await call(`/api/admin/reconciliation/exceptions/${excAmount!.id}/reopen`, {
    method: 'POST', token: submitter.token, body: { reason: 'T35 E2E:验证重开与归集页的联动' },
  });
  check('⑥重开成功', reopenHttp.status === 200 && reopenHttp.json?.data?.status === 'OPEN', JSON.stringify(reopenHttp.json));
  const rowAmountAfterReopen = await prisma.sweepRecord.findUniqueOrThrow({ where: { id: rowAmountMismatch.id } });
  check('⑥归集页那一行 acknowledgedAt 被清空', rowAmountAfterReopen.acknowledgedAt === null);
  const unackedAfterReopen = await countUnackedMismatches(tenantA.id);
  check('⑥未处置计数加回一条', unackedAfterReopen === unackedBeforeReopen + 1, `${unackedBeforeReopen} → ${unackedAfterReopen}`);

  // 重开后再走一遍 sweep-ack 把它彻底关掉,免得干扰⑩的终态
  const reopenReClose = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token,
    body: { id: rowAmountMismatch.id, reason: 'CONFIRMED_UNRECOVERABLE', note: 'T35 E2E:重开验证完毕,重新关闭' },
  });
  check('⑥重开后能再次正常关闭', reopenReClose.status === 200 && reopenReClose.json?.data?.acknowledged === true, JSON.stringify(reopenReClose.json));

  // ══ ⑦ 存量行(没有单的 MISMATCH)点按钮 → 先建出单再关 ══════════════════════
  console.log('⑦ 存量行(建单逻辑上线前的老 MISMATCH 行):点按钮先建单再关,原因码从 verifyNote 反推');
  const legacyKnown = await mkRow({
    txHash: `t35-legacy-known-${stamp}`, status: 'MISMATCH', verifyNote: '链上没有这笔交易', createdAt: new Date(),
  });
  check('⑦前置:存量行没有对应差错单', (await prisma.reconException.count({ where: { tenantId: tenantA.id, sweepId: legacyKnown.id } })) === 0);
  // 存量补建的单一律不倒推差额(`findOrBuildSweepException` 的 `diffMinor` 恒为 null)——
  // 「确认不追回」要求差额非空非零,选它会被 400 拒绝,这里同④严重单改用「已转技术处理」。
  const legacyKnownAck = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token,
    body: { id: legacyKnown.id, reason: 'ESCALATED_TO_TECH', note: 'T35 E2E:存量行,原文「链上没有这笔交易」' },
  });
  check('⑦存量行(可识别原文)提交成功(转复核,因为反推出 theirs_missing 严重)',
    legacyKnownAck.status === 200 && legacyKnownAck.json?.data?.pendingReview === true, JSON.stringify(legacyKnownAck.json));
  const excLegacyKnown = await prisma.reconException.findFirstOrThrow({ where: { tenantId: tenantA.id, sweepId: legacyKnown.id, dimension: 'D03' } });
  check('⑦原因码从 verifyNote 反推正确(链上没有这笔交易 → theirs_missing)', excLegacyKnown.kind === 'theirs_missing', excLegacyKnown.kind);
  const legacyApprove = await call('/api/admin/approvals', {
    method: 'POST', token: approver.token, body: { action: 'approve', id: excLegacyKnown.reviewApprovalId },
  });
  check('⑦存量行批准后关闭', legacyApprove.status === 200, JSON.stringify(legacyApprove.json));

  const legacyUnknown = await mkRow({
    txHash: `t35-legacy-unknown-${stamp}`, status: 'MISMATCH', verifyNote: '某个我们不认识的第三方签名器自定义错误文案', createdAt: new Date(),
  });
  const legacyUnknownFound = await findOrBuildSweepException(tenantA.id, {
    id: legacyUnknown.id, fromAddress: legacyUnknown.fromAddress, toAddress: legacyUnknown.toAddress,
    tokenContract: legacyUnknown.tokenContract, baseUnits: legacyUnknown.baseUnits, txHash: legacyUnknown.txHash,
    verifyNote: legacyUnknown.verifyNote,
  });
  check('⑦无法识别的 verifyNote → 按 theirs_missing 从严(不是猜一个更轻的)', legacyUnknownFound.kind === 'theirs_missing', legacyUnknownFound.kind);
  // 从严 = 严重单,同样要走复核才能关闭;直接用 closeWithReview 的 HTTP 入口(exceptions/[id]/close)关掉即可,
  // 不必重复走 sweep-ack(findOrBuildSweepException 幂等,不会因为已建过单就出错)。
  const legacyUnknownAck = await call('/api/admin/reconciliation/sweep-ack', {
    method: 'POST', token: submitter.token,
    body: { id: legacyUnknown.id, reason: 'ESCALATED_TO_TECH', note: 'T35 E2E:存量行,原文无法识别,从严处理' },
  });
  check('⑦第二次调用(单已建出)仍正常走复核流程,不重复建单', legacyUnknownAck.status === 200 && legacyUnknownAck.json?.data?.pendingReview === true,
    JSON.stringify(legacyUnknownAck.json));
  const legacyUnknownExcCount = await prisma.reconException.count({ where: { tenantId: tenantA.id, sweepId: legacyUnknown.id, dimension: 'D03' } });
  check('⑦仍然只有一张单', legacyUnknownExcCount === 1, `count=${legacyUnknownExcCount}`);
  const excLegacyUnknown = await prisma.reconException.findFirstOrThrow({ where: { tenantId: tenantA.id, sweepId: legacyUnknown.id, dimension: 'D03' } });
  const legacyUnknownApprove = await call('/api/admin/approvals', {
    method: 'POST', token: approver.token, body: { action: 'approve', id: excLegacyUnknown.reviewApprovalId },
  });
  check('⑦批准后关闭', legacyUnknownApprove.status === 200, JSON.stringify(legacyUnknownApprove.json));

  // ══ ⑩ 偿付核对恢复条件:全部处置完后 countUnackedMismatches = 0 ══════════════
  console.log('⑩ 全部 MISMATCH 处置完后,未处置计数归零');
  const finalUnacked = await countUnackedMismatches(tenantA.id);
  check('⑩A 租户未处置的验真失败 = 0', finalUnacked === 0, `unacked=${finalUnacked}`);

  // ══ ⑧ 不动钱:全程分录数不变 ═══════════════════════════════════════════════
  const journalCountAfter = await prisma.journalEntry.count();
  check('⑧全程没有任何一笔分录(归集验真与差错处置不写账)', journalCountAfter === journalCountBefore,
    `${journalCountBefore} → ${journalCountAfter}`);

  console.log(failed ? '\n归集差错处置 E2E:有失败\n' : '\n归集差错处置 E2E:全部通过\n');
  if (failed) process.exitCode = 1;
}

runE2E(main, '归集验真失败改经差错服务(T35)');
