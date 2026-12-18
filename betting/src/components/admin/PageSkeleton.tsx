/**
 * 后台的**路由级骨架**(`/admin/loading.tsx` 与 `/platform/loading.tsx` 共用这一份)。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────────
 * Next App Router 切换服务端路由时,会**继续显示旧页面**直到新页面就绪。没有
 * `loading.tsx` 就没有过渡态:点了菜单,屏幕上什么都不变,几百毫秒后整页突然换掉。
 * 2026-08-27 实测这个空窗在本地 dev 是 3.1s(按需编译)、线上约 200ms ——
 * 运营的说法是「切换页面时内容加载很慢」,而其中很大一部分其实是「点了没有回应」。
 *
 * ── 两条实现口径 ────────────────────────────────────────────────────────────
 * ① **骨架必须与真实页面同构**(页头 + 卡片 + 筛选条 + 表格行),不是一个转圈。
 *    转圈只说「在等」,同构骨架还说「等的是什么形状」—— 后者不会让人以为跳错了页。
 * ② **延迟 120ms 淡入**。快导航(热态 25ms)时骨架会闪一下,闪比不闪更糟。
 *    用纯 CSS 动画做,不用 setTimeout —— 这是服务端组件,没有 effect 可用。
 */
export function PageSkeleton() {
  return (
    <div style={{ animation: 'adminSkeletonIn .18s ease-out .12s both' }}>
      <style>{`
        @keyframes adminSkeletonIn { from { opacity: 0 } to { opacity: 1 } }
        @keyframes adminSkeletonPulse { 0%,100% { opacity: .55 } 50% { opacity: .95 } }
        .admin-sk { background: rgba(0,0,0,.06); border-radius: 4px; animation: adminSkeletonPulse 1.4s ease-in-out infinite; }
        /* 动效降级:仓库规范硬条,循环动画一律包在 no-preference 里 */
        @media (prefers-reduced-motion: reduce) {
          .admin-sk { animation: none }
        }
      `}</style>

      {/* 页头:与 AdminPageHeader 同构(大标题 + 副标题 + 右上角操作) */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, marginBottom: 16 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="admin-sk" style={{ height: 28, width: 180, marginBottom: 8 }} />
          <div className="admin-sk" style={{ height: 14, width: 'min(420px, 60%)' }} />
        </div>
        <div className="admin-sk" style={{ height: 32, width: 104, flex: '0 0 auto' }} />
      </div>

      {/* 卡片:筛选条 + 表头 + 若干行。行数取 6 —— 够撑出一屏的形状,又不会在
          小结果集页面上显得比真实内容还长。 */}
      <div style={{ background: '#fff', borderRadius: 8, padding: 24, border: '1px solid rgba(5,5,5,.06)' }}>
        <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
          <div className="admin-sk" style={{ height: 32, width: 220 }} />
          <div className="admin-sk" style={{ height: 32, width: 120 }} />
          <div className="admin-sk" style={{ height: 32, width: 120 }} />
        </div>
        <div className="admin-sk" style={{ height: 40, marginBottom: 8 }} />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="admin-sk" style={{ height: 44, marginBottom: 6, opacity: 1 - i * 0.06 }} />
        ))}
      </div>
    </div>
  );
}
