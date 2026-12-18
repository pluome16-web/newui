// Dependency-free responsive SVG line chart with gradient fill.
export interface ChartPoint {
  label: string;
  value: number;
}

export function LineChart({
  data,
  color = '#16a34a',
  height = 220,
  unit = '',
  emptyText,
}: {
  data: ChartPoint[];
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
        <span className="text-xs">有数据后这里会显示曲线</span>
      </div>
    );
  }

  const values = data.map((d) => d.value);
  const max = Math.max(1, ...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;

  const x = (i: number) => pad.l + (data.length === 1 ? innerW / 2 : (i / (data.length - 1)) * innerW);
  const y = (v: number) => pad.t + innerH - ((v - min) / span) * innerH;

  const linePath = data.map((d, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(d.value).toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${x(data.length - 1).toFixed(1)} ${pad.t + innerH} L ${x(0).toFixed(1)} ${pad.t + innerH} Z`;
  const gid = `g-${color.replace('#', '')}`;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      // 与 BarChart 同一处修正(2026-08-24 数同类):`h-auto w-full` 让高度按 viewBox 宽高比
      // 缩放 —— 容器宽 1040 时把 220 放大成 380,而空态那个 div 用的是真实 height,两者对不上。
      width="100%"
      height={H}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.35" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((g) => (
        <line key={g} x1={pad.l} x2={W - pad.r} y1={pad.t + innerH * g} y2={pad.t + innerH * g} stroke="#ffffff" strokeOpacity="0.05" />
      ))}
      <path d={areaPath} fill={`url(#${gid})`} />
      <path d={linePath} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {data.map((d, i) => (
        <circle key={i} cx={x(i)} cy={y(d.value)} r="2.5" fill={color}>
          <title>{`${d.label}: ${d.value}${unit}`}</title>
        </circle>
      ))}
    </svg>
  );
}
