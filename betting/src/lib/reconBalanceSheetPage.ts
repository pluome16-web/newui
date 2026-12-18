import 'server-only';
import { prisma } from './prisma';
import { CURRENT_SHEET_ORDER, findAnchorSheet } from './reconBalanceSheetRead';
import { parseChannelKey, reconUnbalancedDedupeKey } from './reconBalanceSheetSpec';
import { reconExceptionKind } from './reconExceptionSpec';
import {
  buildSheetView, channelLabel, parseStoredItems, resolveRange,
  type CloseQuery, type SheetView,
} from './reconBalanceSheetViewSpec';

/**
 * **余额调节页 · 取数**(T15 第③段,战役「对账优化」)。`server-only`。**只读第②段落好的 `ReconBalanceSheet`,不现算**
 * (不读链、不读订单去重算应有余额);每条查询都带 `tenantId`,租户只由调用方从会话传进来。
 *
 * 当前结论口径与自愈同一份:同一 (租户, 通道, 日) 可有多行,**取 `createdAt` 最新(相同再按 `id`)那一行**
 * (排序常量 `reconBalanceSheetRead.CURRENT_SHEET_ORDER`,`latestSheet` 同一个);页面按日期 × 通道列出,每格一行。
 * 起算日走 `reconBalanceSheetRead.findAnchorSheet`(算表时读期初的同一个函数)。
 * 页面上的链接只额外查两样:这一天这个通道的 `recon_unbalanced` 差错单 id(按去重键)、归集记录的链上哈希(拼资金追踪深链)。
 */

export interface ClosePageData {
  range: { from: string; to: string };
  query: CloseQuery;
  /** 本租户出过调节表的全部通道(筛选下拉用;全集,不随日期范围收窄)。 */
  channels: { channelKey: string; label: string; latestDay: string }[];
  rows: SheetView[];
}

export async function loadClosePage(
  tenantId: string, query: CloseQuery, granted: ReadonlySet<string>, today = new Date().toISOString().slice(0, 10),
): Promise<ClosePageData> {
  const groups = await prisma.reconBalanceSheet.groupBy({
    by: ['channelKey', 'unit'], where: { tenantId }, _max: { windowDate: true },
  });
  const channels = groups
    .map((g) => ({ channelKey: g.channelKey, label: channelLabel(g.channelKey, g.unit), latestDay: g._max.windowDate ?? '' }))
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  const latestDay = groups.reduce<string | null>((m, g) => (g._max.windowDate && (!m || g._max.windowDate > m) ? g._max.windowDate : m), null);
  const range = resolveRange(query, latestDay, today);

  // 先取轻量的 (id, 通道, 日, 时刻) 定出每格的当前行,再按 id 取全字段 —— 重算多的日子不把整行 itemsJson 全拉一遍。
  const light = await prisma.reconBalanceSheet.findMany({
    where: { tenantId, windowDate: { gte: range.from, lte: range.to }, ...(query.channelKey ? { channelKey: query.channelKey } : {}) },
    select: { id: true, channelKey: true, windowDate: true },
    orderBy: CURRENT_SHEET_ORDER,
  });
  const current = new Map<string, { id: string; versions: number }>();
  for (const r of light) {
    const k = `${r.channelKey}|${r.windowDate}`;
    const hit = current.get(k);
    if (hit) hit.versions += 1; else current.set(k, { id: r.id, versions: 1 });
  }
  const ids = [...current.values()].map((v) => v.id);
  const full = ids.length === 0 ? [] : await prisma.reconBalanceSheet.findMany({ where: { tenantId, id: { in: ids } } });
  const rows = query.outcome ? full.filter((r) => r.outcome === query.outcome) : full;

  const anchors = new Map<string, { sheetId: string; windowDate: string } | null>();
  for (const ck of new Set(rows.map((r) => r.channelKey))) {
    if (parseChannelKey(ck)?.family !== 'crypto') { anchors.set(ck, null); continue; }
    const a = await findAnchorSheet(prisma, tenantId, ck);
    anchors.set(ck, a ? { sheetId: a.id, windowDate: a.windowDate } : null);
  }

  const dedupeKeys = rows.map((r) => reconUnbalancedDedupeKey(r.channelKey, r.windowDate));
  const excs = dedupeKeys.length === 0 ? [] : await prisma.reconException.findMany({
    where: { tenantId, kind: reconExceptionKind('recon_unbalanced'), dedupeKey: { in: dedupeKeys } },
    select: { id: true, dedupeKey: true },
  });
  const excByKey = new Map(excs.map((e) => [e.dedupeKey, e.id]));

  const sweepIds = new Set<string>();
  for (const r of rows) {
    for (const it of parseStoredItems(r.itemsJson) ?? []) for (const ref of it.refs) if (ref.type === 'sweep') sweepIds.add(ref.id);
  }
  const sweeps = sweepIds.size === 0 ? [] : await prisma.sweepRecord.findMany({
    where: { tenantId, id: { in: [...sweepIds] } }, select: { id: true, txHash: true },
  });
  const sweepHashes = new Map(sweeps.filter((s) => s.txHash).map((s) => [s.id, s.txHash]));

  const views = rows.map((r) => buildSheetView(r, {
    granted, sweepHashes,
    anchor: anchors.get(r.channelKey) ?? null,
    unbalancedExceptionId: excByKey.get(reconUnbalancedDedupeKey(r.channelKey, r.windowDate)) ?? null,
    versions: current.get(`${r.channelKey}|${r.windowDate}`)?.versions ?? 1,
  }));
  views.sort((a, b) => (a.windowDate !== b.windowDate ? (a.windowDate < b.windowDate ? 1 : -1) : a.channelLabel < b.channelLabel ? -1 : a.channelLabel > b.channelLabel ? 1 : 0));
  return { range, query, channels, rows: views };
}
