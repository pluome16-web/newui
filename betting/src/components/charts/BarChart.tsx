// Dependency-free responsive SVG bar chart.
export interface BarItem {
  label: string;
  value: number;
}

export function BarChart({
  data,
  color = '#16a34a',
  height = 220,
  unit = '',
  emptyText,
}: {
  data: BarItem[];
  color?: string;
  height?: number;
  unit?: string;
  /** 一句「为什么空」。不传则用通用文案;能说清周期/口径的地方请传。 */
  emptyText?: string;
}) {
  const W = 600;
  const H = height;
  const pad = { l: 8, r: 8, t: 12, b: 18 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  // 空态收在组件内(2026-07-31):调用点有 10 处,让每处各判一次 `data.length === 0`
  // 必然漏掉几处 —— 那几处会渲染出一张**没有任何线条的坐标系**,比空白更像"坏了"。
  //
  // 两条判据:
  // ① **占满图表本该占的高度**。原来固定 h-40 而图表 height 常是 220 —— 卡片按有数据的
  //    高度撑开,里面只有一行小字浮在上半部,看起来像加载没完成。
  // ② **说清"为什么空"**,不要裸「暂无数据」——与全后台表格空态同一条规范。
  if (data.length === 0) {
    return (
      <div
        className="flex flex-col items-center justify-center gap-1 rounded border border-dashed border-gray-200 text-gray-400"
        style={{ height: H }}
      >
        <span className="text-sm">{emptyText ?? '所选周期内没有数据,画不出趋势'}</span>
        <span className="text-xs">有数据后这里会显示柱状图</span>
      </div>
    );
  }

  // **负值必须画得出来**(2026-08-24 修)。原来 `max` 只取最大值、基线恒在底部,
  // 负数算出负高度被 `Math.max(0, h)` 抹成 0 —— **柱子整根消失,且不留任何痕迹**。
  // 实撞:租户对比页唯一租户 GGR 是 -$3,850,那张图看起来完全是空白,
  // 而它走的是"有数据"分支(所以连「没有数据」那句提示都不显示)—— 比空白更像坏了。
  // 现在:有负数时零基线浮到中间,负柱向下画;全是正数时行为与改前完全一致。
  const vals = data.map((d) => d.value);
  const hi = Math.max(0, ...vals);
  const lo = Math.min(0, ...vals);
  const span = Math.max(1, hi - lo);
  /** 零线的 y 坐标。全正时 = 底边(与改前一致),有负值时按比例上浮。 */
  const zeroY = pad.t + innerH * (hi / span);
  const slot = innerW / data.length;
  const bw = Math.max(2, Math.min(40, slot * 0.6));

  return (
    // `h-auto` 会让高度按 viewBox 的宽高比缩放:容器 1040px 宽时,600:220 算出来是 **380 高**,
    // 而不是这里设定的 220 —— 而空态那个 div 用的是真实的 `height`(220)。
    // 于是**空态和有数据时高度对不上**,正好是上面那段注释想避免的事(2026-08-24 实测发现)。
    // 改成显式给高:`preserveAspectRatio="none"` 本来就是让图形按容器拉伸,
    // 所以固定高度不会让柱子变形,只是不再凭宽高比放大。
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} preserveAspectRatio="none">
      {[0.25, 0.5, 0.75].map((g) => (
        <line key={g} x1={pad.l} x2={W - pad.r} y1={pad.t + innerH * g} y2={pad.t + innerH * g} stroke="#ffffff" strokeOpacity="0.05" />
      ))}
      {/* 零基线:只在真有负值时画,免得全正的图上多一条没意义的线 */}
      {lo < 0 && (
        <line x1={pad.l} x2={W - pad.r} y1={zeroY} y2={zeroY} stroke="#94a3b8" strokeOpacity="0.5" strokeDasharray="3 3" />
      )}
      {data.map((d, i) => {
        const h = Math.abs(d.value / span) * innerH;
        const cx = pad.l + slot * i + slot / 2;
        const 负 = d.value < 0;
        return (
          <rect
            key={i}
            x={cx - bw / 2}
            y={负 ? zeroY : zeroY - h}
            width={bw}
            height={Math.max(1, h)}
            rx="2"
            fill={负 ? '#dc2626' : color}
            fillOpacity="0.8"
          >
            <title>{`${d.label}: ${d.value}${unit}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}
