/**
 * 六合彩期次「修改期次」(改排期)的判定口径(纯层:无 IO、无 `server-only`,前后端共用,单测直接喂)。
 * PRD `docs/prd/2026-09-24-lottery-draw-reschedule.md` §3.1–3.3。
 *
 * ── 为什么要有这一层 ────────────────────────────────────────────────────────
 * 官方临时推迟开奖时,后台原来改不了一期的开奖日期 / 截止 / 开盘,只能作废退款重建(整期白卖)。
 * 「哪个状态能改哪几项、改完变成什么状态、跨生肖年怎么办」都是口径,要能喂数据跑一遍才证得了
 * (纪律 ②ˣ),所以收在这里;`lottery.ts` 的 `rescheduleDraw` 只负责取数、上锁、落库。
 * 期次管理页的弹窗也读 `rescheduleFields` 决定显示哪几格 —— 页面不另写一份状态判定。
 *
 * **建期与改期共用 `checkDrawSchedule`**:开奖日 ≥ 截止那天、开盘 < 截止,两条路只有一份话术。
 */
import { lotteryDayOf, isDrawDate, drawDateOrFallback, type YearMappingCheck } from './lotteryConfig';
import { ZODIAC_LABEL, type Zodiac } from './lotteryRules';
import { STATUS_LABEL, type DrawStatus } from './lotteryDrawActions';

export type RescheduleField = 'issue' | 'openAt' | 'closeAt' | 'drawDate';

/**
 * 每个状态能改哪几项(PRD §3.1 那张表)。不在表里的状态一项都不能改。
 * 已封盘(待录号)的 `closeAt` 含义特殊:填了 = **重新开放投注到该时刻**(PO 定 C2)。
 */
const FIELDS: Partial<Record<DrawStatus, readonly RescheduleField[]>> = {
  DRAFT: ['issue', 'openAt', 'closeAt', 'drawDate'],
  SCHEDULED: ['openAt', 'closeAt', 'drawDate'],
  OPEN: ['closeAt', 'drawDate'],
  CLOSED: ['closeAt', 'drawDate'],
};

export function rescheduleFields(status: DrawStatus): readonly RescheduleField[] {
  return FIELDS[status] ?? [];
}

/** 已封盘期给了新的截止时间 = 重开投注。页面与服务层用同一个判定。 */
export function closeAtReopens(status: DrawStatus): boolean {
  return status === 'CLOSED';
}

/** 生肖年的变化会改变已下注单的押中范围 —— 这几个状态的期次可能已有注单,跨年一律拒(PO 定 A1)。 */
const BETS_MAY_EXIST: readonly DrawStatus[] = ['OPEN', 'CLOSED'];

export const FIELD_LABEL: Record<RescheduleField, string> = {
  issue: '期号', openAt: '开盘时间', closeAt: '截止投注时间', drawDate: '开奖日期',
};

/** 期号最长多少字(与后台期号搜索词上限同一个量级;期号形如 `2026-076`)。 */
export const ISSUE_MAX = 64;

/**
 * 建期与改期共用的排期校验。通过返回 null,不通过返回给运营的一句话。
 * 只查三条「排期自洽」规则;**不**查截止是否已过(建期允许先建草稿,开盘时才拦),
 * 改期那一条在 `planReschedule` 里单独判。
 */
export function checkDrawSchedule(v: { drawDate: string; closeAt: Date; openAt: Date | null }): string | null {
  if (!isDrawDate(v.drawDate)) return '开奖日期格式不对,应为 YYYY-MM-DD';
  // 开奖必然在封盘之后。跨度**不设上限**(补录、官方延期都是真实场景,PRD 2026-09-12 审核 R-7)。
  const closeDay = lotteryDayOf(v.closeAt);
  if (v.drawDate < closeDay) return `开奖日期 ${v.drawDate} 早于截止投注时间那一天(${closeDay},按香港时间 UTC+8)`;
  if (v.openAt && v.openAt >= v.closeAt) return '开盘时间必须早于截止时间';
  return null;
}

export interface MappingSnapshot { zodiacYear?: string; wuxing?: Record<string, number[]> }

/** 两份生肖 / 五行映射是否同一套(五行按键排序、号码排序后比,不看写入顺序)。 */
export function sameMapping(a: MappingSnapshot, b: { zodiacYear: string; wuxing: Record<string, number[]> }): boolean {
  if (!a.zodiacYear || !a.wuxing) return false;
  if (a.zodiacYear !== b.zodiacYear) return false;
  const canon = (w: Record<string, number[]>) => JSON.stringify(
    Object.keys(w).sort().map((k) => [k, [...(w[k] ?? [])].sort((x, y) => x - y)]),
  );
  return canon(a.wuxing) === canon(b.wuxing);
}

export interface RescheduleDraw {
  status: DrawStatus;
  issue: string;
  openAt: Date | null;
  closeAt: Date;
  drawDate: string | null;
  mappings: MappingSnapshot;
}

/** 请求里带来的改动。`openAt: null` = 清空开盘时间;字段不带 = 不改。 */
export interface ReschedulePatch {
  issue?: string;
  drawDate?: string;
  closeAt?: Date;
  openAt?: Date | null;
}

export interface RescheduleRemap {
  fromYear: string | null;
  zodiacYear: string;
  wuxing: Record<string, number[]>;
}

export type RescheduleVerdict =
  | { ok: false; message: string }
  | {
    ok: true;
    /** 真的变了的字段(没变的已剔除)。 */
    changed: RescheduleField[];
    next: { issue: string; drawDate: string; closeAt: Date; openAt: Date | null };
    /** 改完之后的状态。 */
    status: DrawStatus;
    /** 已封盘期被重新开放投注。 */
    reopen: boolean;
    /** 新开奖日期落在另一套映射上(只有草稿 / 待开盘会走到这里),服务层据此重拍快照、对调本命肖赔率。 */
    remap: RescheduleRemap | null;
    /** 待开盘期因映射变了退回草稿(赔率要重新确认)。 */
    backToDraft: boolean;
    /** 给运营看的提示(不拦):五行缺配、退回草稿。 */
    warnings: string[];
  };

const zodiacName = (z: string | null | undefined) => (z ? ZODIAC_LABEL[z as Zodiac] ?? z : '未知');

/**
 * 判一次「修改期次」。`resolveMapping` 是按开奖日期取年份映射的严格版(服务端传 `requireYearMapping` 绑好配置)。
 * `voidPending` = 本期挂着待确认的作废申请 —— 动作表已经不给这个动作,这里再挡一次给出原因。
 */
export function planReschedule(args: {
  draw: RescheduleDraw;
  patch: ReschedulePatch;
  now: Date;
  voidPending: boolean;
  resolveMapping: (drawDate: string) => YearMappingCheck;
}): RescheduleVerdict {
  const { draw, patch, now } = args;
  const allowed = rescheduleFields(draw.status);
  if (allowed.length === 0) return { ok: false, message: '只有草稿、待开盘、投注中、已封盘(待录号)的期次可以修改' };
  if (draw.status === 'CLOSED' && args.voidPending) {
    return { ok: false, message: '本期有待确认的作废申请,不能修改期次 —— 请先撤回或驳回该申请' };
  }

  const curDrawDate = drawDateOrFallback(draw.drawDate, draw.closeAt);
  const next = { issue: draw.issue, drawDate: curDrawDate, closeAt: draw.closeAt, openAt: draw.openAt };
  const changed: RescheduleField[] = [];

  if (patch.issue !== undefined) {
    const issue = patch.issue.trim();
    if (issue !== draw.issue) {
      if (!issue) return { ok: false, message: '期号不能为空' };
      if (issue.length > ISSUE_MAX) return { ok: false, message: `期号不超过 ${ISSUE_MAX} 个字` };
      next.issue = issue; changed.push('issue');
    }
  }
  if (patch.drawDate !== undefined && patch.drawDate !== curDrawDate) { next.drawDate = patch.drawDate; changed.push('drawDate'); }
  if (patch.closeAt !== undefined && patch.closeAt.getTime() !== draw.closeAt.getTime()) { next.closeAt = patch.closeAt; changed.push('closeAt'); }
  if (patch.openAt !== undefined && (patch.openAt?.getTime() ?? null) !== (draw.openAt?.getTime() ?? null)) {
    next.openAt = patch.openAt; changed.push('openAt');
  }
  if (changed.length === 0) return { ok: false, message: '没有要修改的内容' };

  const refused = changed.filter((f) => !allowed.includes(f));
  if (refused.length > 0) {
    return { ok: false, message: `期次当前是「${statusWord(draw.status)}」,不能改${refused.map((f) => FIELD_LABEL[f]).join('、')}` };
  }
  // 改到过去的截止时间没有正当用途:草稿 / 待开盘会永久卡死(开盘只开未过期的),投注中会立刻封盘。
  // 要提前封盘用「立即封盘」。
  if (changed.includes('closeAt') && next.closeAt <= now) return { ok: false, message: '截止投注时间必须晚于现在' };
  const bad = checkDrawSchedule(next);
  if (bad) return { ok: false, message: bad };

  const warnings: string[] = [];
  let remap: RescheduleRemap | null = null;
  let backToDraft = false;
  if (changed.includes('drawDate')) {
    const m = args.resolveMapping(next.drawDate);
    if (!m.ok) return { ok: false, message: m.message };
    if (!sameMapping(draw.mappings, m)) {
      if (BETS_MAY_EXIST.includes(draw.status)) {
        const yearPart = draw.mappings.zodiacYear !== m.zodiacYear
          ? `落在另一个生肖年(${zodiacName(draw.mappings.zodiacYear)} → ${zodiacName(m.zodiacYear)})`
          : '对应的五行号码与本期快照不同';
        return {
          ok: false,
          message: `新开奖日期 ${next.drawDate} ${yearPart},本期注单是按原来的生肖 / 五行号码下的,改了会改变玩家押中的范围 —— 不能改;请作废后按新日期重建`,
        };
      }
      remap = { fromYear: draw.mappings.zodiacYear ?? null, zodiacYear: m.zodiacYear, wuxing: m.wuxing };
      if (m.wuxingFallback) {
        warnings.push(`${next.drawDate.slice(0, 4)} 年的映射没有填五行号码,本期已按系统默认五行快照 —— 请到「六合彩配置」页补齐后作废本期、用同一期号重建(开盘前作废会让出期号),否则「五行」玩法与展示用的是默认号码`);
      }
      if (draw.status === 'SCHEDULED') {
        backToDraft = true;
        warnings.push('开奖日期换了生肖 / 五行年份,本期已退回草稿 —— 请重新核对本期赔率并「确认赔率并开盘」');
      }
    }
  }

  const reopen = closeAtReopens(draw.status) && changed.includes('closeAt');
  const status: DrawStatus = reopen ? 'OPEN' : backToDraft ? 'DRAFT' : draw.status;
  return { ok: true, changed, next, status, reopen, remap, backToDraft, warnings };
}

const statusWord = (s: DrawStatus) => STATUS_LABEL[s] ?? s;
