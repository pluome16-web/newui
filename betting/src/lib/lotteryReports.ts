import 'server-only';
import { prisma } from './prisma';
import { validLotteryBetWhere } from './lotteryValidBet';
import type { Mappings } from './lotteryRules';
import {
  aggregateOptions, comboTop, defaultExposureDrawId, exposureAlerts, exposureUnavailableMessage, familySummaries,
  normalFamily, queryOptions, selectableDraws, specialFamily,
  type ExposureBet, type OptionQuery, type OptionRow,
} from './lotteryExposureSpec';
import { PLAYER_UNKNOWN } from './adminRoundSpec';

// 六合彩盘中敞口看板的取数(纯读聚合,无 schema 改动)。全部 tenant 作用域。
// 期次数据报表 2026-09-17 重做后搬去 `lotteryDrawReport.ts`(PRD 2026-09-17-lottery-draw-report),本文件只剩敞口看板。
// 金额一律 BigInt 分;派彩 = 注额 × oddsMilli / 1000(与结算同口径)。
const DEFAULT_CODE = 'hk6';

// ── ① 单期敞口看板(盘中风控)──────────────────────────────────────────────
// PRD 2026-09-17-lottery-exposure-by-family。计算口径全在无 IO 的 `lotteryExposureSpec`,这里只取数。
// 期次:可选 = 在售 + 已封盘待开奖;传了 drawId 就只按它取(刷新锁定正在看的期次,不重套默认规则)。
const EXPOSURE_DRAW_SELECT = { id: true, issue: true, status: true, closeAt: true } as const;
type ExposureDrawRef = { id: string; issue: string; status: string; closeAt: Date };

async function resolveExposureDraw(tenantId: string, drawId?: string) {
  const candidates = selectableDraws(await prisma.lotteryDraw.findMany({
    where: { tenantId, lotteryCode: DEFAULT_CODE, status: { in: ['OPEN', 'CLOSED'] } },
    select: EXPOSURE_DRAW_SELECT,
  }) as ExposureDrawRef[]);
  const defaultDrawId = defaultExposureDrawId(candidates);
  const targetId = drawId || defaultDrawId;
  const draws = candidates.map((d) => ({ id: d.id, issue: d.issue, status: d.status, closeAt: d.closeAt }));
  if (!targetId) return { draws, defaultDrawId, draw: null, unavailable: null };
  const draw = await prisma.lotteryDraw.findFirst({ where: { id: targetId, tenantId } });
  const message = exposureUnavailableMessage(draw?.status ?? null);
  if (!draw || message) {
    return { draws, defaultDrawId, draw: null, unavailable: { drawId: targetId, issue: draw?.issue ?? null, status: draw?.status ?? null, message: message! } };
  }
  return { draws, defaultDrawId, draw, unavailable: null };
}

/** 取某期有效注(撤单 / 作废不算)。看板两个视图共用这一处。 */
async function loadExposureBets(tenantId: string, drawId: string): Promise<ExposureBet[]> {
  const rows = await prisma.lotteryBet.findMany({
    where: { tenantId, drawId, ...validLotteryBetWhere() },
    select: { userId: true, play: true, option: true, oddsMilli: true, amountCents: true, detail: true, createdAt: true },
  });
  return rows.map((b) => ({ ...b, detail: (b.detail ?? {}) as Record<string, unknown> }));
}

type CapSnap = Record<string, { maxOptionCents?: unknown } | undefined>;

export async function drawExposure(tenantId: string, drawId?: string) {
  const now = new Date();
  const sel = await resolveExposureDraw(tenantId, drawId);
  const base = { draws: sel.draws, defaultDrawId: sel.defaultDrawId, unavailable: sel.unavailable, computedAt: now };
  if (!sel.draw) return { ...base, draw: null };
  const d = sel.draw;

  const bets = await loadExposureBets(tenantId, d.id);
  const rows = aggregateOptions(bets, (d.plays ?? {}) as CapSnap, now);
  const totalStake = bets.reduce((s, b) => s + b.amountCents, 0n);
  const special = specialFamily(bets, (d.mappings ?? {}) as unknown as Mappings);
  const normal = normalFamily(bets);
  const firstBetAt = bets.reduce<Date | null>((min, b) => (!min || b.createdAt < min ? b.createdAt : min), null);
  const alerts = exposureAlerts({ rows, totalStakeCents: totalStake, drawStatus: d.status, firstBetAt, now });

  // 单人集中预警要显示账号(只显示账号,不挂链接 —— PRD §3.6)。
  const uids = [...new Set(alerts.filter((a) => a.kinds.includes('concentrated')).map((a) => a.topUserId))];
  const users = uids.length > 0
    ? await prisma.user.findMany({ where: { tenantId, id: { in: uids } }, select: { id: true, username: true } })
    : [];
  const uname = new Map(users.map((u) => [u.id, u.username]));

  return {
    ...base,
    draw: { id: d.id, issue: d.issue, status: d.status, closeAt: d.closeAt, betCount: bets.length, bettors: new Set(bets.map((b) => b.userId)).size },
    totalStakeCents: totalStake,
    families: familySummaries({ rows, totalStakeCents: totalStake, special, normal }),
    special,
    normal,
    combo: comboTop(rows),
    alerts: alerts.map(({ topUserId, ...a }) => ({
      ...a,
      topUsername: a.kinds.includes('concentrated') ? (uname.get(topUserId) ?? PLAYER_UNKNOWN) : null,
    })),
  };
}

/** 全部投注项(服务端分页)。drawId 必填:与页面上半部分看的是同一期。 */
export async function drawExposureOptions(tenantId: string, drawId: string, q: OptionQuery) {
  const now = new Date();
  const sel = await resolveExposureDraw(tenantId, drawId);
  if (!sel.draw) return { computedAt: now, unavailable: sel.unavailable, total: 0, rows: [] as OptionRow[] };
  const bets = await loadExposureBets(tenantId, sel.draw.id);
  const all = aggregateOptions(bets, (sel.draw.plays ?? {}) as CapSnap, now);
  const page = queryOptions(all, q);
  return { computedAt: now, unavailable: null, total: page.total, rows: page.rows.map(({ topUserId: _u, ...r }) => r) };
}
