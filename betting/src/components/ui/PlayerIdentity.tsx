import Link from 'next/link';

/**
 * 玩家身份的两个小原语:**玩家编号** 与 **VIP 等级胶囊**。
 *
 * ── 为什么收成组件(2026-08-29 用户要求「三处都要展示」「两端样式一致」)──────
 * 编号要出现在三处(移动端「我的」· 桌面个人中心左栏 · 个人资料页),
 * VIP 胶囊出现在两处 —— 各写一遍的形态是「有的带『编号』前缀有的不带、
 * 字号差一档、移动端是淡色胶囊而桌面是金色渐变」。
 * 本仓库为同一形状栽过:全站 5 处画头像圆,只有 2 处读了 `avatarUrl`
 * (见 frontend-aurora「同一个视觉元素…必须收进一个共用组件」)。
 *
 * ⚠️ VIP 胶囊里那对金色是**裸十六进制**,与全站「颜色只用 `--au-*` 令牌」相悖。
 * 它是从桌面左栏原样搬过来的(用户要求移动端对齐桌面),**没有新增违规、只是收拢了** ——
 * 收进来之后它只剩这一处,将来要令牌化改一个地方就够。搬的时候刻意不顺手改色,
 * 那会让「样式一致」这件事没法在实机上一眼比对。
 */

/**
 * 玩家编号。**永不变的身份标识**,玩家报给客服的就是它。
 *
 * `null` = 存量账号还没回填(见 `playerNoSpec`)。**这时整个不渲染** ——
 * 显示一个「编号:—」只会让玩家去问客服「我的编号为什么是空的」,
 * 而那件事他既不需要知道、也帮不上忙。
 *
 * 等宽 + `tabular-nums`:10 位数字要能逐位念给客服,也要在列表里上下对齐
 * (与全站金额同一条排版口径,见 frontend-aurora「数字一律 font-mono」)。
 */
export function PlayerNo({ value, className = '' }: { value: string | null; className?: string }) {
  if (!value) return null;
  return (
    <p className={`font-mono text-xs tabular-nums ${className}`} style={{ color: 'var(--au-sub)' }}>
      编号 {value}
    </p>
  );
}

/**
 * VIP 等级胶囊。**两端同一份样式**(2026-08-29 用户要求移动端对齐桌面)。
 *
 * `href` 有值时渲染成链接。移动端传 `/vip` —— 那边没有左菜单,
 * 这个胶囊是玩家进 VIP 页的入口之一;桌面左栏本来就有「VIP 俱乐部」菜单项,
 * 所以不传,免得同一屏里两个入口指向同一处。
 *
 * `label` 为 null(租户关了 VIP)时整个不渲染 —— 一个空胶囊比没有更糟。
 */
export function VipBadge({ label, href }: { label: string | null; href?: string }) {
  if (!label) return null;
  const cls = 'inline-flex items-center rounded-pill px-2 py-0.5 font-mono text-xs font-extrabold';
  const style = { background: 'linear-gradient(135deg,#F7C948,#F59E0B)', color: 'var(--au-onacc)' } as const;
  if (!href) return <span className={cls} style={style}>{label}</span>;
  return <Link href={href} className={cls} style={style}>{label}</Link>;
}
