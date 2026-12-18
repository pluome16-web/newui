import 'server-only';
import { prisma } from './prisma';
import { looksLikePlayerNo } from './playerNoSpec';
import { UNCLOSED_RECON_EXCEPTION_STATUSES } from './reconExceptionSpec';
import { dimensionOf as chainDimensionOf } from './chainEvidenceSpec';
import { formatBaseUnits } from './fundsMath';
import {
  inflowClaimFactsOf, summarizeUnidentifiedInflows, type InflowClaimFacts, type InflowSummaryBucket,
} from './reconExceptionInflowSpec';
import type { DepositNetwork } from '@prisma/client';

/**
 * 不明来款 · 差错台侧的**只读**查询(T12a,战役「对账优化」)。只读,不写库、不动钱;每条查询都带租户作用域。
 * 属于差错体系文件(文件名 `reconException*`),受 `test/reconExceptionImportGuard.test.ts` 约束:不许(哪怕间接)import 入账执行层。
 *
 *  · `inflowClaimContext` —— 认领弹窗同屏要核对的东西:发送方地址 · 交易哈希 · 到账时间 · 金额 / 代币(只读);
 *  · `searchClaimablePlayers` —— 选玩家:按玩家编号(完整 10 位精确)/ 用户名 / 昵称 / Telegram 搜,**只搜本租户**;
 *  · `unidentifiedInflowSummary` —— 给 T15 的「在途入 · 不明来款」汇总(按租户 × 网络 × 代币,挂账单单列)。
 */

export interface InflowClaimContext {
  claimable: boolean;
  /** 不能认领时给运营看的原因(快照缺项 / 法币单 / 已结束……)。 */
  refusal: string | null;
  facts: {
    network: string; txHash: string; logIndex: number; from: string; to: string;
    tokenSymbol: string; amount: string; valueBaseUnits: string;
  } | null;
  diffUsdCents: bigint | null;
  /** 链上到账时间:TRON 观测带区块时间;EVM 观测只带区块号(到账时间取不到时为 null,页面改显示区块号 + 首次发现时间)。 */
  arrivedAt: Date | null;
  blockNumber: number | null;
  firstSeenAt: Date;
}

/** 认领弹窗的核对信息。单不存在 → null(路由按 404 处理)。 */
export async function inflowClaimContext(tenantId: string, exceptionId: string): Promise<InflowClaimContext | null> {
  const row = await prisma.reconException.findFirst({ where: { id: exceptionId, tenantId } });
  if (!row) return null;
  const parsed = inflowClaimFactsOf(row);
  const statusOk = row.status === 'OPEN' || row.status === 'CLAIMED';
  const facts: InflowClaimFacts | null = parsed.ok ? parsed.facts : null;
  let arrivedAt: Date | null = null;
  let blockNumber: number | null = null;
  if (facts) {
    // 到账时间:取数层那条观测的原始数据(TRON:`block_timestamp` 毫秒;EVM:只有 `blockNumber`)。按事实键 + 本租户查。
    const snap = (row.theirsSnapshot ?? {}) as Record<string, unknown>;
    const factKey = typeof snap.factKey === 'string' ? snap.factKey : null;
    if (factKey) {
      const obs = await prisma.reconObservation.findFirst({
        where: { tenantId, dimension: chainDimensionOf(facts.network as DepositNetwork), factKey },
        orderBy: { observedAt: 'asc' }, select: { raw: true },
      });
      const raw = (obs?.raw ?? {}) as Record<string, unknown>;
      if (typeof raw.block_timestamp === 'number' && raw.block_timestamp > 0) arrivedAt = new Date(raw.block_timestamp);
      if (typeof raw.blockNumber === 'number') blockNumber = raw.blockNumber;
    }
  }
  const refusal = !statusOk
    ? (row.status === 'PENDING_REVIEW' ? '这张单已提交复核,复核结果出来前不能认领' : '这张单已经结束(已关闭 / 已自愈),不能认领')
    : parsed.ok ? null : parsed.reason;
  return {
    claimable: statusOk && parsed.ok,
    refusal,
    facts: facts ? {
      network: facts.network, txHash: facts.txHash, logIndex: facts.logIndex, from: facts.from, to: facts.to,
      tokenSymbol: facts.tokenSymbol, amount: formatBaseUnits(facts.valueBaseUnits, facts.decimals), valueBaseUnits: facts.valueBaseUnits.toString(),
    } : null,
    diffUsdCents: row.diffUsdCents,
    arrivedAt, blockNumber, firstSeenAt: row.firstSeenAt,
  };
}

export interface ClaimablePlayer { id: string; playerNo: string | null; username: string; displayName: string | null; status: string }

/** 选玩家下拉最多列这么多个 —— 是「搜索候选」不是列表页,输得更准就能找到;不分页、不轮转。 */
export const CLAIM_PLAYER_SEARCH_LIMIT = 20;

/**
 * 选玩家:**只搜本租户**(租户只信调用方从会话取的那个)。完整 10 位编号 → 精确查那一个人(与用户列表页同一判据
 * `looksLikePlayerNo`);否则按用户名 / 昵称 / Telegram 模糊查。玩家表没有手机号列(本卡不加列),Telegram 是现有的联系方式字段。
 * 响应只给定位用的四项(不给邮箱等联系方式原文)。
 */
export async function searchClaimablePlayers(tenantId: string, q: string): Promise<ClaimablePlayer[]> {
  const term = q.trim();
  if (!term) return [];
  const where = looksLikePlayerNo(term)
    ? { tenantId, playerNo: term }
    : {
        tenantId,
        OR: [
          { username: { contains: term, mode: 'insensitive' as const } },
          { displayName: { contains: term, mode: 'insensitive' as const } },
          { telegram: { contains: term, mode: 'insensitive' as const } },
        ],
      };
  return prisma.user.findMany({
    where,
    select: { id: true, playerNo: true, username: true, displayName: true, status: true },
    orderBy: { username: 'asc' },
    take: CLAIM_PLAYER_SEARCH_LIMIT,
  });
}

/**
 * **给 T15 的只读汇总**:在途入 · 不明来款(未关闭的**加密**不明来款单(D01;法币无主行走 `suspense`,不在此列),按租户 × 网络 × 代币合计金额与张数,挂账单单列)。
 * 租户范围由调用方显式给(`tenantIds`,来自会话或平台作用域),**不给就不查** —— 不做无租户的全库汇总。
 * 口径只有纯层 `summarizeUnidentifiedInflows` 一份,T15 直接调本函数,不自己再算。
 */
export async function unidentifiedInflowSummary(tenantIds: readonly string[]): Promise<InflowSummaryBucket[]> {
  if (tenantIds.length === 0) return [];
  const rows = await prisma.reconException.findMany({
    where: { tenantId: { in: [...tenantIds] }, dimension: 'D01', kind: 'unidentified_inflow', status: { in: [...UNCLOSED_RECON_EXCEPTION_STATUSES] } },
    select: { tenantId: true, dedupeKey: true, theirsSnapshot: true, diffMinor: true, diffUsdCents: true, diffUnit: true, parkedSince: true },
  });
  return summarizeUnidentifiedInflows(rows);
}
