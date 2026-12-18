/**
 * 后台资金列表(充值 / 提现 / 交易)的**分页与日期口径**(纯函数,无 IO)。
 *
 * ── 为什么要有这一层(2026-08-30 盘点 ②)────────────────────────────────
 * 三个列表原来都是 `take: 100` 硬截断,**没有分页、没有日期筛选、没有任何提示**。
 * 前端那个 20 条一页的分页器翻的是这 100 条 —— 翻到第 5 页就到底了,
 * 而"到底"看起来就是"全部就这些"。
 *
 * 运营查三个月前的一笔充值、做对账、处理客诉时**根本够不着**,
 * 而这三张表恰恰是全库增长最快的。按后台规范那条判据:
 * **「这一页的对象运营需不需要『全都够得着』?」** —— 需要,所以必须服务端分页。
 *
 * ⚠️ **日期边界按租户时区解释**(ADR-42)。运营选「8 月 30 日」时,
 * 按服务器时区解释会整体偏移(默认租户 UTC+8,偏 8 小时),表现是
 * **边界那几笔单子跑到隔壁那一天**,而两边看都像对的。
 */

/** 每页条数的上限。再大就不是"翻页"而是"导出",那是另一件事。 */
export const FUNDS_PAGE_MAX = 100;
export const FUNDS_PAGE_DEFAULT = 20;

export interface FundsPage { skip: number; take: number; page: number; pageSize: number }

/**
 * 解析分页参数。**认不出来的一律回落到第一页**,不是报错也不是筛空 ——
 * 与用户列表那条状态筛选同一条口径(`adminUserListSpec`):
 * 静默筛空的表现是运营分不出"没有这种数据"和"参数坏了"。
 */
export function parseFundsPage(rawPage: string | null | undefined, rawSize: string | null | undefined): FundsPage {
  const p = Number(rawPage);
  const s = Number(rawSize);
  const page = Number.isInteger(p) && p >= 1 ? p : 1;
  const pageSize = Number.isInteger(s) && s >= 1 && s <= FUNDS_PAGE_MAX ? s : FUNDS_PAGE_DEFAULT;
  return { skip: (page - 1) * pageSize, take: pageSize, page, pageSize };
}

/**
 * 把运营选的「本地日期」(`YYYY-MM-DD`)换成 UTC 的绝对时刻区间。
 *
 * @param tzOffsetMin 租户时区相对 UTC 的分钟数(`tenantTzOffsetMin`,默认 +480)
 * @returns `{ gte, lt }`,任一端没选就为 undefined;两端都没选返回 `{}`
 *
 * 结束那一天是**含当天**的:运营选「到 8 月 30 日」时要的是 8 月 30 日整天,
 * 所以取的是 8 月 31 日 00:00 之前(`lt`),不是 8 月 30 日 00:00 之前。
 * 用 `lte 当天 23:59:59` 是错的 —— 那会漏掉最后一秒里的行,而那种漏没人看得见。
 */
export function dateRangeToUtc(
  from: string | null | undefined, to: string | null | undefined, tzOffsetMin: number,
): { gte?: Date; lt?: Date } {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  const out: { gte?: Date; lt?: Date } = {};
  const midnightUtc = (d: string) => new Date(`${d}T00:00:00.000Z`).getTime() - tzOffsetMin * 60_000;
  if (from && day.test(from)) out.gte = new Date(midnightUtc(from));
  if (to && day.test(to)) out.lt = new Date(midnightUtc(to) + 86_400_000);
  return out;
}

/**
 * 两源合并列表(交易记录 = 充值单 + 提现单)取第 N 页时,**每一源要取多少条**。
 *
 * 答案是 `skip + take`:合并序里第 `[skip, skip+take)` 段的行,
 * 在任一源内部的排名都不可能超过 `skip+take`,所以取这么多就够、也不会漏。
 *
 * ⚠️ **不能各取 `take` 条**:某一源在这一页里占了 18 条时,另一源只取 20 条会漏行。
 * 也**不是**原来那种「各取固定 100 条」—— 那让整个列表封顶在 100。
 */
export function mergeFetchSize(skip: number, take: number): number {
  return skip + take;
}
