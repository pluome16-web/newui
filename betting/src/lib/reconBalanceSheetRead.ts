import 'server-only';
import type { Prisma, ReconBalanceSheet } from '@prisma/client';
import { prisma } from './prisma';
import { parseReconUnbalancedDedupeKey } from './reconBalanceSheetSpec';
import type { ReconUnbalancedFacts } from './reconExceptionSelfHealSpec';

/**
 * **准调节表 · 只读取数**(T15 第②段,战役「对账优化」)。`server-only`。
 *
 * 单独成文件是为了让差错台自愈巡检(`reconExceptionEscalate.ts`)读「某通道某天的当前结论」时,
 * import 闭包里只有这一张表的读 —— 不把算表的执行层(读链、读订单、建单)拖进
 * `test/reconExceptionImportGuard.test.ts` 的扫描面。第③段的调节页也从这里读。
 *
 * 口径(schema 注释):`ReconBalanceSheet` 只追加,同一 `(tenantId, channelKey, windowDate)` 可有多行,
 * **当前结论 = `createdAt` 最新的一行(相同再按 `id`)**。
 */

/**
 * **「当前结论」的排序 —— 唯一一份**:同一 (租户, 通道, 日) 多行时取第一行。自愈事实({@link latestSheet})与
 * 调节页批量取数(`reconBalanceSheetPage.loadClosePage`)都用它;两处各写一份的话,页面显示的结论可能与自愈看的不是同一行。
 */
export const CURRENT_SHEET_ORDER: Prisma.ReconBalanceSheetOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

/**
 * **起算日那一行**(期初口径 C,D-600):同通道按 `windowDate` 升序第一张 `openingMinor` 非空的行。
 * **唯一一份判据**:算表时读期初(`reconBalanceSheet.writeSheet`,在事务里、传 `tx`)与调节页标「起算日 X」都调它 ——
 * 两处各写一份 where / orderBy 的话,页面标出来的起算日可能与实际进式的那一个不是同一天。
 */
export async function findAnchorSheet(
  db: Prisma.TransactionClient, tenantId: string, channelKey: string,
): Promise<{ id: string; windowDate: string; openingMinor: bigint | null } | null> {
  return db.reconBalanceSheet.findFirst({
    where: { tenantId, channelKey, openingMinor: { not: null } },
    orderBy: [{ windowDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, windowDate: true, openingMinor: true },
  });
}

/** 某租户某通道某天的当前结论;一行都没有 = `null`。租户条件写在查询点上。 */
export async function latestSheet(tenantId: string, channelKey: string, windowDate: string): Promise<ReconBalanceSheet | null> {
  return prisma.reconBalanceSheet.findFirst({
    where: { tenantId, channelKey, windowDate },
    orderBy: CURRENT_SHEET_ORDER,
  });
}

/**
 * `recon_unbalanced` 自愈要看的事实(D-503「当日差错处置后重算平了即自愈」):按去重键拆出通道与日期,
 * 取那一天的当前结论。判定在纯层 `reconExceptionSelfHealSpec.selfHealVerdict`,这里不判。
 */
export async function gatherReconUnbalancedFacts(tenantId: string, dedupeKey: string): Promise<ReconUnbalancedFacts> {
  const key = parseReconUnbalancedDedupeKey(dedupeKey);
  if (!key) return { keyParsed: false };
  const row = await latestSheet(tenantId, key.channelKey, key.windowDate);
  if (!row) return { keyParsed: true, sheetFound: false };
  return { keyParsed: true, sheetFound: true, outcome: row.outcome, sheetId: row.id };
}
