/**
 * 后台用户列表的**筛选参数解析口径**(纯函数,无 IO,可直接喂数据跑)。
 *
 * ── 为什么这一层必须存在 ────────────────────────────────────────────────────
 * 2026-08-03 实机验收当场抓到过一个缺陷,形状值得原样记住:
 *
 * > 把一个玩家的流失分置空,他从**不带任何筛选**的用户列表里消失了。
 * > 根因是 `Number(null) === 0`,而 0 是那个参数的合法值 —— 「没传」与「传了 0」同形,
 * > 于是 `churnScore >= 0` 被无条件挂上,所有 null 的人被静默过滤。
 * > 上线首日绝大多数人的分都是 null,表现就是**「用户管理页几乎是空的,且不报错」**。
 *
 * 那个筛选框 2026-08-29 让位给了「状态」(用户拍板),`parseChurnMin` 随之删除 ——
 * **但它的教训要跟着搬过来**:新的状态筛选有同一类风险,只是长得不一样。
 *
 * `status` 是字符串枚举,不会踩 `Number(null)` 那个坑,却会踩它的**兄弟**:
 * 传一个不在枚举里的值(前端改版拼错、有人手工构造 URL、旧书签带着已删的档位),
 * `where: { status: 'XXX' }` 命中 0 行 —— **列表空着、不报错**,
 * 而运营分不出是「没有这种人」还是「筛坏了」。
 *
 * 所以口径一句话:**认不出来的值一律当「没筛」,绝不当「筛一个不存在的档」。**
 */

/** 界面能筛的账号状态。**`CLOSED` 不在内** —— 见下方 `USER_STATUS_OPTIONS` 的说明。 */
export const USER_STATUS_FILTERS = ['ACTIVE', 'SUSPENDED'] as const;
export type UserStatusFilter = (typeof USER_STATUS_FILTERS)[number];

/**
 * 状态筛选的下拉选项(值 + 文案)。**界面与判定同一份** ——
 * 各写一遍的形态是下拉里有个档位,选了却筛不出东西。
 *
 * ⚠️ **不给 `CLOSED`**:`UserStatus` 枚举里有它,但**全仓零写入路径** ——
 * 产品里没有「注销账号」这个动作(用户 2026-08-29 确认不做)。
 * 给一个永远筛不出东西的选项比不给更糟:运营选了得到空列表,
 * 分不出是「没有这种人」还是「筛坏了」,还会以为产品有这个功能。
 * 将来真做了玩家自助注销,把它加回来的同时要一并加进 `USER_STATUS_FILTERS`。
 *
 * ⚠️ 文案用**玩家自己那一套**(已封禁),不复用通用档:`SUSPENDED` 这个字面值被三个
 * 枚举共用而三处语义不同 —— 玩家是「已封禁」、后台账号是「停用」、
 * 租户是「停用租户(只关下注充值、保留提现)」。与注册表 `STATUS_TAGS` 的 USER_* 档保持一致(2026-08-31:StatusBadge 已删,三张色表收成一张)。
 */
export const USER_STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: '全部状态' },
  { value: 'ACTIVE', label: '正常' },
  { value: 'SUSPENDED', label: '已封禁' },
];

/**
 * URL 参数 → 状态筛选值。**认不出来就返回 null(= 不筛)**。
 *
 * 返回 null 的四种输入,含义都是「没选」:
 *   没传 · 空串(`?status=`)· `all` · 任何不在白名单里的值
 *
 * 最后一种是这个函数存在的主要理由 —— 它把「筛一个不存在的档、列表空着」
 * 变成「当作没筛、列表照常」。宁可多显示,不可静默少显示:
 * 少显示的那一版**看起来完全正常**,而运营会据此以为「这个租户没有被封禁的人」。
 */
export function parseUserStatus(raw: string | null | undefined): UserStatusFilter | null {
  const s = (raw ?? '').trim();
  if (!s || s === 'all') return null;
  return (USER_STATUS_FILTERS as readonly string[]).includes(s) ? (s as UserStatusFilter) : null;
}
