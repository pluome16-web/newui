import 'server-only';
import { ethers } from 'ethers';
import type { DepositNetwork, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { networkConfig, familyOf } from './networks';
import { treasuryAddressSet, tenantRpcUrl, tenantTronApiKey } from './custody';
import { fundedDepositTargets } from './fundedAddresses';
import { usdCentsFromBaseUnits } from './fundsMath';
import { getTronTxConfirm } from './tronRead';
import {
  ERC20_TRANSFER_TOPIC, parseErc20Transfers, verifySweepAgainstTransfers, isSweepTransfer,
  type TransferFact, type SweepVerdict,
} from './sweepVerifySpec';
import { SWEEP_MISMATCH_KIND, sweepMismatchDiff, sweepMismatchReasonFromNote } from './sweepExceptionSpec';
import { reconExceptionKind } from './reconExceptionSpec';
import { openOrRecur } from './reconExceptions';

/**
 * 归集回报的链上验真 + 补录(PRD 2026-09-02-sweep-chain-verify)。判定在
 * `sweepVerifySpec.ts`(纯层);这里只管取数、落库、游标。两步**正交且各自幂等**(R9):
 *
 * · **验真**:对 PENDING 行按 txHash 查 receipt(R4:已知 txHash 用
 *   `eth_getTransactionReceipt` 一次调用,不受 lookback 深度限制 —— 老行也验得了;
 *   getLogs 分页是「不知道 txHash 找回来」的工具,用在这儿是工具用反)。
 * · **补录**:按「to = 国库地址」的 topic 索引扫 Transfer(国库地址个位数;
 *   按 from=充值地址集合过滤方向就反了,成本差一个量级),链上有而库里无 → 插入
 *   (VERIFIED / source='chain')。撞锚已存在 → 跳过,已存在的 PENDING 行由验真步转正。
 *
 * **红线:绝不 `postJournal`**(ADR-20)—— 这里只写 SweepRecord。
 * 挂在每日偿付核对轮上(`solvency.runSolvencyCheck`),不另起定时任务。
 */

/** 回报后给上块留的宽限:太新的行不验 —— 刚广播就判「链上没有」是误杀。 */
const VERIFY_GRACE_MS = 60 * 60 * 1000;
/** 每轮每租户最多验多少行(防极端灌行把一轮拖死;正常≈每日归集笔数)。 */
const VERIFY_BATCH = 500;
/** getLogs 单页块数(Infura/Alchemy 常见上限 ~10k,留余量;与 payoutProbe 同口径)。 */
const LOGS_PAGE = 9_000;
const MAX_BACKFILL_BLOCKS = Number(process.env.SWEEP_BACKFILL_MAX_BLOCKS || process.env.PAYOUT_PROBE_MAX_BLOCKS || 200_000);

const lc = (s: string) => s.toLowerCase();

// ── 可注入取数面(E2E 用桩;真实取数打外网,测试里既慢又不可断言)────────────

/** 按 txHash 取这笔交易的 Transfer 事实。`ok:false` = RPC 不可用(保持 PENDING);
 *  `transfers:null` = 链上没有这笔交易。 */
export type SweepReceiptFetcher = (args: {
  network: DepositNetwork;
  txHash: string;
  rpcUrl: string | null;
  tronApiKey: string | null;
  row: { fromAddress: string; toAddress: string; tokenContract: string; baseUnits: bigint };
  // `note` = 取数层已经知道的**具体**失败原因,优先于判定层那句通用文案。
  // 为什么需要它:Tron 分支把 `getTronTxConfirm` 的三种结局(回滚 / 没有匹配的
  // Transfer / 对上了)压成了同一个空数组,而判定层只会印「交易里没有『该充值地址
  // → 该国库地址』的这个代币转账」—— 那句话**声称验了 from,而 Tron 侧根本不验
  // from**(R8 明写的接受)。运营照这句话去查充值地址,查的是一个没被检查过的维度。
}) => Promise<{ ok: true; transfers: TransferFact[] | null; note?: string } | { ok: false }>;

export const defaultSweepReceiptFetcher: SweepReceiptFetcher = async ({ network, txHash, rpcUrl, tronApiKey, row }) => {
  try {
    if (familyOf(network) === 'TRON') {
      const cfg = networkConfig(network);
      const base = cfg.rpcUrl || rpcUrl;
      if (!base) return { ok: false };
      const r = await getTronTxConfirm(base, tronApiKey, txHash, {
        tokenContract: row.tokenContract, toAddress: row.toAddress, minBaseUnits: 1n,
      });
      if (!r) return { ok: false };
      if (!r.mined) return { ok: true, transfers: null }; // 宽限期后仍未上块 = 链上没有
      if (!r.success) return { ok: true, transfers: [], note: '链上这笔交易执行失败(回滚),没有真的转出钱' };
      if (!r.match) {
        return { ok: true, transfers: [],
          note: '这笔交易里没有「转入该国库地址」的这个代币转账(Tron 侧只核对 收款方+代币,不核对付款方)' };
      }
      // ⚠️ Tron 的 from 维**不验**(R8 明写的接受):`getTronTxConfirm` 只匹配
      // to+contract;from 的归属已由 POST 校验钉在本租户充值地址集合里,
      // 链上伪造 from 换不来任何数字上的好处。这里把 from 原样回填以复用统一判定。
      return {
        ok: true,
        transfers: [{ contract: row.tokenContract, from: row.fromAddress, to: row.toAddress, amount: r.match.valueBaseUnits }],
      };
    }
    if (!rpcUrl) return { ok: false };
    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const receipt = await provider.getTransactionReceipt(txHash);
    if (!receipt) return { ok: true, transfers: null }; // 节点对不存在的 tx 返回 null —— 与 RPC 挂(抛异常)是两回事
    return { ok: true, transfers: parseErc20Transfers(receipt.logs.map((l) => ({ address: l.address, topics: [...l.topics], data: l.data }))) };
  } catch {
    return { ok: false };
  }
};

/** 补录扫描面:链头 + 「打进国库」的 Transfer(含 txHash)。 */
export interface SweepChainScanner {
  head(args: { network: DepositNetwork; rpcUrl: string }): Promise<number>;
  transfersTo(args: {
    network: DepositNetwork; rpcUrl: string;
    contracts: string[]; treasury: string[];
    fromBlock: number; toBlock: number;
  }): Promise<Array<TransferFact & { txHash: string }>>;
}

export const defaultSweepChainScanner: SweepChainScanner = {
  async head({ rpcUrl }) {
    return new ethers.JsonRpcProvider(rpcUrl).getBlockNumber();
  },
  async transfersTo({ rpcUrl, contracts, treasury, fromBlock, toBlock }) {
    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const toTopics = treasury.map((a) => ethers.zeroPadValue(lc(a), 32));
    const logs = await provider.getLogs({
      address: contracts, fromBlock, toBlock,
      topics: [ERC20_TRANSFER_TOPIC, null, toTopics],
    });
    return parseErc20Transfers(logs.map((l) => ({ address: l.address, topics: [...l.topics], data: l.data })))
      .map((t, i) => ({ ...t, txHash: logs[i].transactionHash }));
  },
};

// ── POST 归属校验(R5/R6)────────────────────────────────────────────────────

/**
 * 回报的 from/to 是否属于这个租户。违规返回一句可读原因,合法返回 null。
 * **单条 exists 查询,不拉全量**(R6 —— 拉全量会把 #7 刚收窄的又放大)。
 * EVM 地址比较不区分大小写(库里是 checksum 格式,R5);TRON base58 大小写敏感,精确比。
 */
export async function sweepReportViolation(
  tenant: Tenant,
  args: { network: DepositNetwork; fromAddress: string; toAddress: string },
): Promise<string | null> {
  const treasury = treasuryAddressSet(tenant);
  const isTron = familyOf(args.network) === 'TRON';
  const toOk = isTron
    ? treasury.tron.includes(args.toAddress)
    : treasury.evm.some((a) => lc(a) === lc(args.toAddress));
  if (!toOk) return '收款地址不是本租户登记/自报的国库地址';
  const from = await prisma.depositOrder.findFirst({
    where: {
      tenantId: tenant.id, status: 'CREDITED',
      address: isTron ? args.fromAddress : { equals: args.fromAddress, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (!from) return '出款地址不是本租户真收到过钱的充值地址';
  return null;
}

// ── 验真轮(R4)──────────────────────────────────────────────────────────────

/** 大小写重复行的固定说明文案(`normalizeSweepTxHashes` 写、`sweep-ack` 反推读,两处共一份)。 */
export const DUPLICATE_CASE_VERIFY_NOTE = '同一 txHash 的大小写变体重复行(归一化后与另一行撞锚),不计入累计 —— 已核实无需再处理';

/**
 * 存量 txHash 归一化自愈(验收 B1/B3 阻塞)。入库口已经小写化;这一步兜住两种存量:
 * 旧构建写进来的大写行,以及归一化之前已经被大小写变体灌进来的重复行。
 * ① 没撞锚的行直接小写;② 小写后会与另一行撞锚的 = 变体重复行,**标 MISMATCH 不删行**
 * (审计痕迹;MISMATCH 不计入累计、进处置清单)。每租户每轮跑一次,幂等。
 * 不挂人工步骤:漏做的形态是静默双计,自愈比交接清单可靠。
 *
 * **T35 追加**:这类行是「系统判定无需处理」,**同一条语句**里一并写 `acknowledgedAt`——
 * 不建差错单(任务卡第②段第5条)。`backfilledAck` 兜存量:此前已被标过 MISMATCH、但
 * `acknowledgedAt` 还是空的重复行(靠 `verifyNote` 原文 + 大小写变体条件圈定,幂等)。
 */
export async function normalizeSweepTxHashes(tenantId: string): Promise<{ lowered: number; flagged: number; backfilledAck: number }> {
  const lowered = await prisma.$executeRaw`
    UPDATE "SweepRecord" s SET "txHash" = lower(s."txHash")
    WHERE s."tenantId" = ${tenantId} AND s."txHash" <> lower(s."txHash")
      AND NOT EXISTS (
        SELECT 1 FROM "SweepRecord" o
        WHERE o."tenantId" = s."tenantId" AND o."network" = s."network"
          AND o."tokenContract" = s."tokenContract" AND o."txHash" = lower(s."txHash") AND o."id" <> s."id")`;
  const flagged = await prisma.$executeRaw`
    UPDATE "SweepRecord" s
    SET "status" = 'MISMATCH'::"SweepRecordStatus",
        "verifyNote" = ${DUPLICATE_CASE_VERIFY_NOTE},
        "acknowledgedAt" = now()
    WHERE s."tenantId" = ${tenantId} AND s."txHash" <> lower(s."txHash") AND s."status" <> 'MISMATCH'::"SweepRecordStatus"`;
  const backfilledAck = await prisma.$executeRaw`
    UPDATE "SweepRecord" s
    SET "acknowledgedAt" = now()
    WHERE s."tenantId" = ${tenantId} AND s."txHash" <> lower(s."txHash")
      AND s."status" = 'MISMATCH'::"SweepRecordStatus" AND s."verifyNote" = ${DUPLICATE_CASE_VERIFY_NOTE}
      AND s."acknowledgedAt" IS NULL`;
  return { lowered, flagged, backfilledAck };
}

/** 差错单细类需要的代币精度:精度未知(合约不在当前链配置里)时返回 `null`,调用方留空美元分。 */
function tokenDecimalsFor(network: DepositNetwork, tokenContract: string): number | null {
  const cfg = networkConfig(network);
  const lower = tokenContract.toLowerCase();
  return cfg.tokens.find((t) => t.contract.toLowerCase() === lower)?.decimals ?? null;
}

export async function verifyPendingSweeps(
  tenant: Tenant,
  fetchReceipt: SweepReceiptFetcher = defaultSweepReceiptFetcher,
): Promise<{ verified: number; mismatched: number; skipped: number }> {
  await normalizeSweepTxHashes(tenant.id);
  const rows = await prisma.sweepRecord.findMany({
    where: { tenantId: tenant.id, status: 'PENDING', createdAt: { lt: new Date(Date.now() - VERIFY_GRACE_MS) } },
    orderBy: { createdAt: 'asc' },
    take: VERIFY_BATCH,
  });
  let verified = 0; let mismatched = 0; let skipped = 0;
  for (const row of rows) {
    const cfg = networkConfig(row.network);
    const rpcUrl = tenantRpcUrl(tenant, row.network) ?? cfg.rpcUrl ?? null;
    const res = await fetchReceipt({
      network: row.network, txHash: row.txHash, rpcUrl, tronApiKey: tenantTronApiKey(tenant),
      row: { fromAddress: row.fromAddress, toAddress: row.toAddress, tokenContract: row.tokenContract, baseUnits: row.baseUnits },
    });
    if (!res.ok) { skipped += 1; continue; } // RPC 挂 → 保持 PENDING,既不误判也不误清
    const verdict: SweepVerdict = verifySweepAgainstTransfers(
      { fromAddress: row.fromAddress, toAddress: row.toAddress, tokenContract: row.tokenContract, baseUnits: row.baseUnits },
      res.transfers,
    );
    if (verdict.status === 'VERIFIED') {
      await prisma.sweepRecord.update({ where: { id: row.id }, data: { status: 'VERIFIED', verifyNote: null } });
      verified += 1;
      continue;
    }
    // MISMATCH:更新 SweepRecord + 建 D03 差错单必须在**同一事务**里(任务卡第②段第4条)——
    // 事务失败(如 openOrRecur 抛非冲突异常)要整体回滚,这一行保持 PENDING、下一轮重验,
    // 不许出现「标了 MISMATCH 但没建单」。取数层给了具体原因就用它 —— 判定层那句是
    // 所有链共用的兜底文案。
    const noteToStore = res.note ?? verdict.note;
    const kind = SWEEP_MISMATCH_KIND[verdict.reason];
    const diff = sweepMismatchDiff(verdict.reason, {
      reportedBaseUnits: row.baseUnits,
      onChainBaseUnits: verdict.onChainBaseUnits ?? 0n,
      tokenContract: row.tokenContract,
      decimals: tokenDecimalsFor(row.network, row.tokenContract),
    });
    try {
      await prisma.$transaction(async (tx) => {
        await tx.sweepRecord.update({ where: { id: row.id }, data: { status: 'MISMATCH', verifyNote: noteToStore } });
        await openOrRecur({
          tenantId: tenant.id, source: 'SYSTEM', dimension: 'D03', kind,
          dedupeKey: `D03:${kind}:sweep:${row.id}`,
          oursSnapshot: {
            fromAddress: row.fromAddress, toAddress: row.toAddress, tokenContract: row.tokenContract,
            baseUnits: row.baseUnits.toString(), txHash: row.txHash,
          },
          theirsSnapshot: {
            onChainBaseUnits: verdict.reason === 'amount_mismatch' ? (verdict.onChainBaseUnits ?? 0n).toString() : null,
            _verifyNote: noteToStore,
          },
          diffMinor: diff.diffMinor, diffUsdCents: diff.diffUsdCents, diffUnit: diff.diffUnit,
          sweepId: row.id, actor: null, actorLabel: '系统 · 归集验真', tx,
        });
      });
      mismatched += 1;
    } catch (e) {
      // 事务整体回滚(含 openOrRecur 抛出的任何异常):这一行仍是 PENDING,下一轮重验 ——
      // 单行建单失败不许拖垮同一租户这一轮里其余的行(与 `ledgerAuditExceptions.ts` 的
      // `isolate` 同一纪律)。计进 `skipped`(与「RPC 挂」同一含义:本轮没结论,下轮再试)。
      skipped += 1;
      console.error(`[sweep-verify] 建 D03 差错单失败,行 ${row.id} 本轮保持 PENDING:`, e instanceof Error ? e.message : e);
    }
  }
  return { verified, mismatched, skipped };
}

// ── 补录轮(R4/R9,仅 EVM —— Tron 归集本体未实现,自报行基本不存在,扫了是空转)──

const cursorKey = (tenantId: string, network: DepositNetwork) => `sweep-backfill:${tenantId}:${network}`;

export async function backfillSweeps(
  tenant: Tenant,
  scanner: SweepChainScanner = defaultSweepChainScanner,
): Promise<{ backfilled: number; networksScanned: number; failures: number }> {
  const treasury = treasuryAddressSet(tenant);
  if (treasury.evm.length === 0) return { backfilled: 0, networksScanned: 0, failures: 0 };
  const funded = await fundedDepositTargets(tenant.id);
  const fundedLower = new Set(funded.filter((f) => familyOf(f.network) === 'EVM').map((f) => lc(f.address)));
  if (fundedLower.size === 0) return { backfilled: 0, networksScanned: 0, failures: 0 };
  const networks = [...new Set(funded.map((f) => f.network))].filter((n) => familyOf(n) === 'EVM');

  let backfilled = 0; let networksScanned = 0; let failures = 0;
  for (const network of networks) {
    const cfg = networkConfig(network);
    const rpcUrl = tenantRpcUrl(tenant, network) ?? cfg.rpcUrl ?? null;
    if (!rpcUrl || cfg.tokens.length === 0) continue;
    const contractsLower = new Set(cfg.tokens.map((t) => lc(t.contract)));
    try {
      const head = await scanner.head({ network, rpcUrl });
      // 游标只推进到 head − confirmations:推到 head 的话,链重组会让最后几块
      // 「已扫过但事实变了」,漏的形态是永久的且零信号(与扫链游标同一取舍)。
      const safeHead = head - cfg.confirmations;
      const state = await prisma.systemState.findUnique({ where: { key: cursorKey(tenant.id, network) } });
      let from = (() => {
        try { const v = JSON.parse(state?.value ?? 'null') as { block?: number } | null; return typeof v?.block === 'number' ? v.block + 1 : null; } catch { return null; }
      })() ?? Math.max(0, safeHead - MAX_BACKFILL_BLOCKS);
      while (from <= safeHead) {
        const to = Math.min(from + LOGS_PAGE - 1, safeHead);
        const events = await scanner.transfersTo({
          network, rpcUrl, contracts: cfg.tokens.map((t) => t.contract),
          treasury: treasury.evm, fromBlock: from, toBlock: to,
        });
        const rows = events
          .filter((e) => isSweepTransfer(e, { fundedLower, knownContractsLower: contractsLower }))
          .map((e) => {
            const tk = cfg.tokens.find((t) => lc(t.contract) === lc(e.contract))!;
            return {
              tenantId: tenant.id, network,
              fromAddress: e.from, toAddress: e.to,
              baseUnits: e.amount, usdCents: usdCentsFromBaseUnits(e.amount, tk.decimals),
              txHash: lc(e.txHash), tokenContract: lc(e.contract),
              status: 'VERIFIED' as const, source: 'chain',
            };
          });
        if (rows.length > 0) {
          // 撞锚已存在(signer 已报过)→ 跳过,不改它 —— PENDING 行由验真步转正(R9)。
          const ins = await prisma.sweepRecord.createMany({ data: rows, skipDuplicates: true });
          backfilled += ins.count;
        }
        // 每页推进游标:中途挂了下轮从断点继续,不重扫已扫段。
        await prisma.systemState.upsert({
          where: { key: cursorKey(tenant.id, network) },
          create: { key: cursorKey(tenant.id, network), value: JSON.stringify({ block: to }) },
          update: { value: JSON.stringify({ block: to }) },
        });
        from = to + 1;
      }
      networksScanned += 1;
    } catch {
      failures += 1; // RPC 挂 → 这条链本轮不动,游标停在断点
    }
  }
  return { backfilled, networksScanned, failures };
}

/** 未处置的验真失败行数(告警条件 + 对账页提醒计数 + 资金归集页)。处置(acknowledge)后不再计入。 */
export async function countUnackedMismatches(tenantId: string): Promise<number> {
  return prisma.sweepRecord.count({ where: { tenantId, status: 'MISMATCH', acknowledgedAt: null } });
}

// ── 归集页按钮的「找到或建出」(T35 第②段第7条)────────────────────────────────

/**
 * 一条 MISMATCH 行对应的 D03 差错单:有就找到,没有(存量行,建单这套逻辑上线之前
 * 验真出来的行)就用 `verifyNote` 原文反推原因码建一张(推不出按 `theirs_missing` 从严)。
 * 调用方是 `sweep-ack` 路由 —— 归集页按钮处置一律经这一个函数拿到差错单 id,再交给
 * `reconCloseReview.closeWithReview` 关。同一条 `sweepId` 只会有一张 D03 单(`dedupeKey`
 * 已编进 `sweepId`,`verifyPendingSweeps` 侧不会对已 MISMATCH 的行重建)。
 */
export async function findOrBuildSweepException(
  tenantId: string,
  row: { id: string; fromAddress: string; toAddress: string; tokenContract: string; baseUnits: bigint; txHash: string; verifyNote: string | null },
) {
  const existing = await prisma.reconException.findFirst({ where: { tenantId, sweepId: row.id, dimension: 'D03' } });
  if (existing) return existing;
  const inferredReason = sweepMismatchReasonFromNote(row.verifyNote);
  const kind = inferredReason ? SWEEP_MISMATCH_KIND[inferredReason] : reconExceptionKind('theirs_missing');
  const { exception } = await openOrRecur({
    tenantId, source: 'SYSTEM', dimension: 'D03', kind,
    dedupeKey: `D03:${kind}:sweep:${row.id}`,
    oursSnapshot: {
      fromAddress: row.fromAddress, toAddress: row.toAddress, tokenContract: row.tokenContract,
      baseUnits: row.baseUnits.toString(), txHash: row.txHash,
    },
    theirsSnapshot: { _verifyNote: row.verifyNote },
    // 存量行没有留档链上观测值,差额留空 —— 不倒推、不猜。
    diffMinor: null, diffUsdCents: null, diffUnit: null,
    sweepId: row.id, actor: null, actorLabel: '系统 · 归集验真(存量补建)',
  });
  return exception;
}
