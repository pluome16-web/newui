/**
 * 活动报名制 · 纯判据层(2026-09-13,PRD `2026-09-13-promo-opt-in.md`)
 *
 * **无 IO、无 `server-only`、无 `node:`** —— 所以守卫能喂真实时刻进来跑,
 * 而不是 grep 源码(纪律 ②ˣ:grep 能证明某个符号出现过,永远证明不了它此刻指的是什么)。
 *
 * 这一层只回答两个问题:
 *   ① 这条活动要不要报名?
 *   ② 给定「他什么时候报的名」和「这件事什么时候发生的」,这件事算不算数?
 *
 * **方向一律是收紧**:取不到报名记录 = 没报名 = 不发(fail-closed)。
 * 报名是一道决定谁能拿到钱的闸,而「查不到」与「没报名」在这里必须是同一个结论 ——
 * 倒过来(查不到就放行)的形态是:报名表一出问题,全站活动对所有人无条件发放。
 */

/** 规则里有没有声明报名。**有这个块就是要报名**,块是空的也算(见 DSL 里的说明)。 */
export function requiresOptIn(spec: { optIn?: Record<string, never> } | null | undefined): boolean {
  return !!spec?.optIn;
}

/**
 * 事件类(充值 / 投注)与进度类:**事件发生在报名之后才算**。
 *
 * `enrolledAt` 为 null/undefined = 没报名 → 一律不算。
 *
 * ⚠️ **相等算参加**(`>=` 而不是 `>`)。两个理由:
 *   ① 玩家点完「参与」立刻去充值,时间戳完全可能同秒 —— 判 `>` 会把他那一笔吞掉,
 *      而他做的每一步都对;
 *   ② 边界只影响同一毫秒,而「少发一笔」是静默的、「多发一笔」也是静默的,
 *      两者都要选一边;选宽的那边,玩家不会来投诉一个他本来就该拿到的东西。
 *
 * ⚠️ **不要改成「按天比」**。报名与事件都是时刻,时刻之间直接比与时区无关;
 * 一旦引入「哪一天」就必须回答按谁的时区(ADR-42),而那是周期路径才需要的口径。
 */
export function eventCountsForEnrollment(
  enrolledAt: Date | null | undefined,
  occurredAt: Date,
): boolean {
  if (!enrolledAt) return false;
  return occurredAt.getTime() >= enrolledAt.getTime();
}

/**
 * 周期结算类(亏损返现等):**报名时刻要早于等于本期的周期起点**,
 * 也就是「期中报名 → 本期不算,下一期才算」(PO 2026-09-13 拍板)。
 *
 * 为什么不按「报名后那段时间分摊」:那要改净亏的聚合窗口,复杂度高一个量级,
 * 而且玩家很难理解自己为什么只拿到一部分(PRD §9 第 7 条)。
 *
 * ⚠️ **周期起点由周期路径自己给,这里不算它**。周期键锚在日历边界上是
 * `cashbackPeriods` 那一层的事(#219 的教训:周期键锚在「此刻」会每天前移);
 * 这个函数只做比较,不许在这里根据「今天」推算周期起点 ——
 * 那会把一个已经锚好的量重新变成会漂的量。
 */
export function periodCountsForEnrollment(
  enrolledAt: Date | null | undefined,
  periodStart: Date,
): boolean {
  if (!enrolledAt) return false;
  return enrolledAt.getTime() <= periodStart.getTime();
}

/**
 * 玩家卡片上那行「你已于 X 月 X 日参与本活动」。`null` = 还没报名。
 *
 * ⚠️ **日期按租户时区算,`offsetMin` 必填**(ADR-42)。两个理由,都不是洁癖:
 *   ① 站点的「哪一天」由租户时区定,与服务器进程时区、玩家浏览器时区都无关;
 *   ② 这句话**由服务端直出进 HTML**。用 `getMonth()`/`getDate()` 那种跟着本地时区走的
 *      取法,服务端算出来的和浏览器水合时算出来的会不一样 → React 丢掉服务端 HTML
 *      整棵重画,而生产构建里只留一个压缩错误码,页面看起来完全正常。
 *      所以这里**只做纯算术**,不碰任何「本地时区」API。
 */
export function enrolledNoteText(enrolledAt: Date | null | undefined, offsetMin: number): string | null {
  if (!enrolledAt) return null;
  const shifted = new Date(enrolledAt.getTime() + offsetMin * 60_000);
  return `你已于 ${shifted.getUTCMonth() + 1} 月 ${shifted.getUTCDate()} 日参与本活动`;
}

/**
 * 玩家卡片上那句说明:这条活动要先点参与。
 * 抽在这里是因为玩家页与后台预览**必须同一份文案** —— 各写一遍的形态是
 * 运营在后台看到的条款与玩家看到的不是同一句话。
 */
export const OPT_IN_TERM_TEXT = '需要你点「参与活动」后才开始算,参与之前的充值与投注不计入';

/** 玩家卡片上那颗按钮。 */
export const OPT_IN_CTA_TEXT = '参与活动';

/**
 * 后台:运营给一条**已经存在的**活动勾上报名时,提交前那张资金要点卡要出的红字。
 *
 * ⚠️ **判据是「这条活动以前就有」,不是「此刻是不是生效中」**(2026-09-13 实现时改的,
 * PRD §3.4 原文写的是后者)。理由:本仓库的服务层明写着
 * **「生效中的规则不可直接编辑 —— 请先『暂停』再改」**(`promoRuleAdmin.ts`),
 * 所以运营勾上这个框的那一刻,规则状态**必然已经是草稿**。
 * 照 PRD 原文判 `status === 'ACTIVE'` 的话,这行红字**一次都不会出现** ——
 * 而那正是「配置面看起来做了、实际上永远不触发」的形态。
 *
 * 「以前就有」覆盖的正是危险场景:这条活动跑过、有人已经在拿钱,加上报名之后
 * **没点过参与的人当场停发**。新建的活动不给这句话 —— 那时它还没有任何参与者,
 * 弹出来是纯噪音,而噪音多了真警告就没人看(与健康行「只在非零时出现」同一条判据)。
 */
export function optInActivationWarning(a: {
  /** 这条活动是不是已经存在(编辑既有规则 = true;新建 = false)。 */
  ruleExisted: boolean;
  optInBefore: boolean;
  optInAfter: boolean;
}): string | null {
  if (!a.ruleExisted) return null;
  if (a.optInBefore || !a.optInAfter) return null;
  return '这条活动之前不需要参与。勾上之后,没在活动页点过「参与活动」的玩家立刻不再发放 —— 已经发出去的不受影响。';
}

/** 后台活动列表健康行那句「N 人已报名」。0 人也要出 —— 那正是运营最该看见的一档。 */
export function enrollmentHealthText(enrolled: number): string {
  return enrolled > 0
    ? `这条活动需要玩家点「参与」,目前 ${enrolled} 人已报名。`
    : '这条活动需要玩家点「参与」,目前还没有人报名 —— 没人报名就一分也发不出去,去推广一下。';
}
