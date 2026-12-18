import 'server-only';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { loadLotteryConfig } from './lottery';
import { drawDateOrFallback } from './lotteryConfig';
import { mappingOfDraw } from './lotteryPlayerSpec';
import {
  checkHistoryLines, historyIssueRange, mergeAdminHistory, parseHistoryText, summarizeHistory, validateHistoryTokens,
  type AdminHistoryRow, type HistoryLine, type HistoryPreview,
} from './lotteryHistorySpec';

// 六合彩 · **导入的历史开奖**:预览 / 确认导入 / 列表 / 改 / 删 / 玩家端取数
// (2026-09-13 战役「六合彩修复」T15,PRD 2026-09-11-lottery-history-and-rules §3.1)。
//
// **这是 `LotteryHistoryDraw` 这张表唯一的读写处**(读者白名单 `test/lotteryHistoryReaders.test.ts`)。
// 报表、仪表盘、结算、返水、风控**一处都不许读它** —— 导入的是没有钱的历史,混进去就是假数。
//
// 口径全在纯层 `lotteryHistorySpec.ts`,这里只取数、加锁、落库。
// **不碰 `lottery.ts`**(只 import 读配置那一个函数),**不往 `LotteryDraw` 写任何东西**;
// 对期次表只有两处只读查询,都只看 **SETTLED**:哪些开奖日期上有已结算的正式期次(判重,D-218)·
// 后台「历史开奖」列表把已结算正式期次与导入行合并展示(2026-09-26)。

const DEFAULT_CODE = 'hk6';
type Db = Pick<typeof prisma, 'lotteryDraw' | 'lotteryHistoryDraw'>;

/** 业务拒绝(找不到 / 改了之后判重不过)。消息写给运营看。 */
export class LotteryHistoryError extends DomainError {}

/** 哪些开奖日期上有**已结算**的正式期次(只查传进来的这些日期)。存量 `drawDate` 为空的期退到 closeAt 那一天。 */
async function settledDaysAmong(db: Db, tenantId: string, lotteryCode: string, days: readonly string[]): Promise<Set<string>> {
  if (days.length === 0) return new Set();
  const rows = await db.lotteryDraw.findMany({
    where: { tenantId, lotteryCode, status: 'SETTLED', OR: [{ drawDate: { in: [...days] } }, { drawDate: null }] },
    select: { drawDate: true, closeAt: true },
  });
  const want = new Set(days);
  return new Set(rows.map((r) => drawDateOrFallback(r.drawDate, r.closeAt)).filter((d) => want.has(d)));
}

/** 跑三类判重所需的外部事实,只取本批涉及的期号与日期。 */
async function checkContext(db: Db, tenantId: string, lotteryCode: string, lines: readonly HistoryLine[], excludeId?: string) {
  const issues = [...new Set(lines.map((l) => l.issue).filter((v): v is string => !!v))];
  const days = [...new Set(lines.map((l) => l.drawDate).filter((v): v is string => !!v))];
  const [cfg, existing, settledDates] = await Promise.all([
    loadLotteryConfig(tenantId, lotteryCode),
    issues.length || days.length
      ? db.lotteryHistoryDraw.findMany({
        where: { tenantId, lotteryCode, OR: [{ issue: { in: issues } }, { drawDate: { in: days } }] },
        select: { id: true, issue: true, drawDate: true },
      })
      : Promise.resolve([]),
    settledDaysAmong(db, tenantId, lotteryCode, days),
  ]);
  return {
    cfg,
    importedIssues: new Map(existing.map((r) => [r.issue, r.id])),
    importedDates: new Map(existing.map((r) => [r.drawDate, { id: r.id, issue: r.issue }])),
    settledDates,
    excludeId,
  };
}

async function previewWith(db: Db, tenantId: string, lotteryCode: string, text: string): Promise<HistoryPreview> {
  const { lines, batchError } = parseHistoryText(text);
  // 超过 500 行时不再逐行查库:整批已经不能导,别为一份注定被拒的批次打一次大查询。
  if (batchError && lines.length > 0) return summarizeHistory(lines.map((l) => ({ ...l, zodiacYear: null })), batchError);
  const rows = checkHistoryLines(lines, await checkContext(db, tenantId, lotteryCode, lines));
  return summarizeHistory(rows, batchError);
}

/** 预览:只解析、只判重,不落库。 */
export async function previewHistoryImport(tenantId: string, text: string, lotteryCode = DEFAULT_CODE): Promise<HistoryPreview> {
  return previewWith(prisma, tenantId, lotteryCode, text);
}

/** 同一租户同一彩种的导入 / 改 / 删串行 —— 「导入之间同日也拒」「期号不重」在锁内复检才算数。 */
async function lockTenantHistory(tx: { $executeRaw: typeof prisma.$executeRaw }, tenantId: string, lotteryCode: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`lottery-history:${tenantId}:${lotteryCode}`}, 0))`;
}

/**
 * 确认导入:**服务端重新解析、重新判重,不信预览结果**(预览到提交之间可能有人建了同一天的期次、
 * 或别人先导了同一批)。有任何错行 → 整批不导(Q-F1 = A),把新的预览原样还给页面。
 */
export async function commitHistoryImport(
  tenantId: string, text: string, actor: string, lotteryCode = DEFAULT_CODE,
): Promise<{ imported: false; preview: HistoryPreview } | { imported: true; count: number; range: { from: string; to: string } | null }> {
  return prisma.$transaction(async (tx) => {
    await lockTenantHistory(tx, tenantId, lotteryCode);
    const preview = await previewWith(tx, tenantId, lotteryCode, text);
    if (!preview.ok) return { imported: false as const, preview };
    // 生肖年快照 = 纯层按**此刻**的运营年份映射算出的那个(D-222);运营之后改年界**不回算**这些行
    // (与正式期次 `LotteryDraw.mappings` 同一处理)。
    const data = preview.rows.map((r) => ({
      tenantId, lotteryCode, issue: r.issue!, drawDate: r.drawDate!, drawNumbers: r.normals!, specialNumber: r.special!,
      zodiacYear: r.zodiacYear!, createdBy: actor, updatedBy: actor,
    }));
    await tx.lotteryHistoryDraw.createMany({ data });
    return { imported: true as const, count: data.length, range: historyIssueRange(data) };
  });
}

/**
 * 后台列表 = 已结算正式期次 ∪ 导入历史(2026-09-26 PO 选「合并列表」,合并口径在纯层 `mergeAdminHistory`),
 * 按开奖日期倒序,服务端分页。
 *
 * 两表各取全量再在内存里合并、切页:一个租户一个彩种的已结算期一年一百多期,导入历史一批 ≤ 500 行、
 * 累计几千行封顶,每行只取展示那几格 —— 为跨两表分页写 UNION 裸 SQL 不值当。量级变了(万行级)再换。
 * 正式期次这里**只读**(生肖年读建期快照 `mappings`,与玩家端 `playerRecentDraws` 同一个函数)。
 */
export async function listHistoryDraws(
  tenantId: string, args: { page?: string | null; pageSize?: string | null }, lotteryCode = DEFAULT_CODE,
): Promise<{ rows: AdminHistoryRow[]; total: number; page: number; pageSize: number }> {
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(args.pageSize ?? '', 10) || 20));
  const page = Math.max(1, Number.parseInt(args.page ?? '', 10) || 1);
  const [cfg, draws, imported] = await Promise.all([
    loadLotteryConfig(tenantId, lotteryCode),
    prisma.lotteryDraw.findMany({
      where: { tenantId, lotteryCode, status: 'SETTLED' },
      orderBy: [{ drawDate: { sort: 'desc', nulls: 'last' } }, { settledAt: 'desc' }],
      select: { id: true, issue: true, drawDate: true, closeAt: true, drawNumbers: true, specialNumber: true, mappings: true, settledAt: true },
    }),
    prisma.lotteryHistoryDraw.findMany({
      where: { tenantId, lotteryCode },
      select: { id: true, issue: true, drawDate: true, drawNumbers: true, specialNumber: true, zodiacYear: true, updatedBy: true, updatedAt: true },
    }),
  ]);
  const all = mergeAdminHistory(
    draws.map((d) => {
      const day = drawDateOrFallback(d.drawDate, d.closeAt);
      return {
        id: d.id, issue: d.issue, drawDate: day, normals: d.drawNumbers, special: d.specialNumber,
        zodiacYear: mappingOfDraw(cfg, d.mappings, day).zodiacYear, settledAt: d.settledAt,
      };
    }),
    imported.map((r) => ({
      id: r.id, issue: r.issue, drawDate: r.drawDate, normals: r.drawNumbers, special: r.specialNumber,
      zodiacYear: r.zodiacYear, updatedBy: r.updatedBy, updatedAt: r.updatedAt,
    })),
  );
  return { total: all.length, page, pageSize, rows: all.slice((page - 1) * pageSize, page * pageSize) };
}

export interface HistoryEditInput { issue: string; drawDate: string; normals: number[]; special: number }

/**
 * 编辑:按**此刻**的运营年份映射重算生肖年(新日期所在那一年没配 → 拒绝,原因与导入同一句)、
 * 重跑三类判重(排除自己)。返回改前改后,供审计与页面。
 * 这也是「运营改了年界后想纠正已导入的行」的唯一办法 —— 快照本身不自动回算。
 */
export async function updateHistoryDraw(tenantId: string, id: string, input: HistoryEditInput, actor: string, lotteryCode = DEFAULT_CODE) {
  return prisma.$transaction(async (tx) => {
    await lockTenantHistory(tx, tenantId, lotteryCode);
    const before = await tx.lotteryHistoryDraw.findFirst({ where: { id, tenantId, lotteryCode } });
    if (!before) throw new LotteryHistoryError('这条历史开奖不存在或已被删除', 404);
    const tokens = [input.issue, input.drawDate, ...input.normals.map(String), String(input.special)];
    const line = validateHistoryTokens(tokens, 1, tokens.join(' '));
    const [row] = checkHistoryLines([line], await checkContext(tx, tenantId, lotteryCode, [line], id));
    if (row.errors.length > 0) throw new LotteryHistoryError(row.errors.join(';'));
    const after = await tx.lotteryHistoryDraw.update({
      where: { id: before.id },
      data: { issue: row.issue!, drawDate: row.drawDate!, drawNumbers: row.normals!, specialNumber: row.special!, zodiacYear: row.zodiacYear!, updatedBy: actor },
    });
    return { before, after };
  });
}

/** 删除。返回被删的那一行供审计。 */
export async function deleteHistoryDraw(tenantId: string, id: string, lotteryCode = DEFAULT_CODE) {
  return prisma.$transaction(async (tx) => {
    await lockTenantHistory(tx, tenantId, lotteryCode);
    const row = await tx.lotteryHistoryDraw.findFirst({ where: { id, tenantId, lotteryCode } });
    if (!row) throw new LotteryHistoryError('这条历史开奖不存在或已被删除', 404);
    await tx.lotteryHistoryDraw.deleteMany({ where: { id: row.id, tenantId } });
    return row;
  });
}

/**
 * 玩家近期开奖用:按开奖日期倒序取导入历史。
 * 为什么取 `limit` 而不是 30:合并时同一天以已结算正式期次为准、导入那条被剔掉,
 * 而正式期次最多 30 期、导入历史一天最多一条 —— 最多被剔 30 条,取 60 就保证剔完还够 30。
 */
export async function historyForPlayer(tenantId: string, lotteryCode = DEFAULT_CODE, limit = 60) {
  const rows = await prisma.lotteryHistoryDraw.findMany({
    where: { tenantId, lotteryCode }, orderBy: { drawDate: 'desc' }, take: limit,
    select: { issue: true, drawDate: true, drawNumbers: true, specialNumber: true, zodiacYear: true },
  });
  return rows;
}
