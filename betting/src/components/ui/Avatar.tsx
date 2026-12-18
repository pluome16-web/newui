import { UserOutlined } from '@/components/ui/icons';

// 玩家头像的**唯一画法**。
//
// ## 为什么必须只有一份
//
// 2026-07-26 用户实拍:改了头像,顶栏那个和个人中心左菜单那个**都没变**。
// 查下来全站有 5 处画头像圆,而只有 2 处读了 `avatarUrl`,其余 3 处各自写了一遍
// 「渐变底 + 首字母」—— 玩家换了头像,那 3 处永远是首字母,不报错、不闪烁,
// 只是**看起来像没保存成功**。
//
// 这类漏最难防的地方在于:每一处单看都写得对,错在"少了一个分支"。所以做法不是
// 逐处补,而是**把回退逻辑收进这一个组件**:有图用图、没图用首字母、连名字都没有用图标。
// 以后再加第 6 处,只要用它就不可能忘。
//
// `avatarUrl` 可能是 data URL(玩家上传,后端限 ~150KB)或以 / 开头的站内路径,
// 两种都能直接进 <img src>。

export function Avatar({
  avatarUrl, initial, size = 32, className = '', ring = false,
}: {
  avatarUrl?: string | null;
  /** 名字首字母(大写)。没有头像时显示它 */
  initial?: string;
  /** 直径(px) */
  size?: number;
  className?: string;
  /** 顶栏那种可点的头像:hover 略放大 */
  ring?: boolean;
}) {
  const common = `shrink-0 rounded-full object-cover ${ring ? 'transition-transform hover:scale-105' : ''} ${className}`;
  const px = { width: size, height: size };

  if (avatarUrl) {
    // eslint-disable-next-line @next/next/no-img-element -- data URL,无需 next/image 优化
    return <img src={avatarUrl} alt="" aria-hidden className={common} style={px} />;
  }

  return (
    <span
      aria-hidden
      className={`flex items-center justify-center font-black text-white ${common}`}
      style={{ ...px, fontSize: Math.max(12, Math.round(size * 0.4)), background: 'linear-gradient(135deg, var(--au-a3), var(--au-a1))' }}
    >
      {initial || <UserOutlined />}
    </span>
  );
}
