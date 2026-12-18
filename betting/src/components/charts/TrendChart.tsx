'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 整行趋势折线图:**逐日横轴 + 金额纵轴 + 网格 + 悬停浮窗**。
 * 设计稿 `docs/prototypes/2026-08-11-tenant-dashboard.html` ④⑤ 两块。
 *
 * ── 为什么不是改 `LineChart.tsx` ──────────────────────────────────────────
 * 那个是**窄栏迷你线**:固定 `W=600`、无轴、`pad` 只有 8px,报表页把它塞在
 * 200px 宽的格子里(5 个页面在用)。给它加轴等于把 5 个消费方的版式一起改掉,
 * 而那些格子根本放不下 14 个日期标签。**形态不同就是两个组件**,不是一个组件加开关。
 *
 * ── 一个只有真机才看得见的坑 ─────────────────────────────────────────────
 * 原型用 `viewBox="0 0 1120 170" preserveAspectRatio="none"` + `width:100%`。
 * 那样 x 会被拉伸而 y 不会 —— **文字跟着横向变形**(原型宽度恰好接近 1120,
 * 所以看不出来;窗口一窄就明显)。这里改成量出容器真实宽度再按像素画,
 * 顺带能按宽度决定日期标签隔几个显示。
 */

export interface TrendSeries {
  name: string;
  color: string;
  /** 单位:美元(不是分)。金额加减在服务端 BigInt 里做完,这里只是坐标。 */
  data: number[];
  fill?: boolean;
}

const PAD = { l: 56, r: 16, t: 12, b: 24 };
const GRIDS = 4;

/** 与 `dashboardSpec.niceStep` 同一口径的客户端副本 —— 纵轴刻度取 1/2/2.5/5/10 × 10^n。 */
function niceStep(rawMax: number): number {
  const target = rawMax / GRIDS;
  if (!Number.isFinite(target) || target <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(target)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= target) return m * pow;
  return 10 * pow;
}

/**
 * 纵轴刻度:返回步长与零线以下铺几格(总格数恒 `GRIDS`)。
 *
 * ⚠️ **勘误(2026-09-17,期次数据报表实机撞到)**:原写法按「正负两侧里绝对值较大的那个 ÷ GRIDS」取一次步长,
 * 再把下面几格封顶到 `GRIDS − 1`。正负两侧**都大**时装不下:实测 +$479 与 −$700 算出步长 200、下铺 3 格,
 * 纵轴只画 −$600 ~ +$200 —— 高于 $200 的盈利与低于 −$600 的亏损**被裁出绘图区**,图上看是那几期「平平无奇」。
 * 后台首页的逐日趋势同一个组件,正负两边都大的那几天一样会中招。
 * 现在:步长从 niceStep 起**逐档放大**,直到「上面要的格数 + 下面要的格数 ≤ GRIDS」。只有一侧的数据结果与原写法相同。
 */
export function trendAxis(values: number[]): { step: number; below: number } {
  const hi = Math.max(0, ...values);
  const neg = Math.max(0, -Math.min(0, ...values));
  let step = niceStep(Math.max(hi, neg));
  for (let guard = 0; guard < 40; guard++) {
    const below = Math.ceil(neg / step);
    const above = Math.ceil(hi / step);
    if (below + above <= GRIDS && below <= GRIDS - 1) return { step, below };
    step = niceStep(step * GRIDS * 1.0001); // 下一档 nice 值
  }
  return { step, below: Math.min(GRIDS - 1, Math.ceil(neg / step)) };
}

const money = (v: number, cents = false) =>
  `$${v.toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 })}`;

export function TrendChart({ days, series, height = 170 }: { days: string[]; series: TrendSeries[]; height?: number }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(1080);
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setW(Math.max(320, el.clientWidth - 32)); // 减掉 .wrap 的左右内边距
    measure();
    // 侧栏收起/窗口缩放都会改宽度;不跟着量的话轴会错位。
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = days.length;
  const H = height;
  const all = series.flatMap((s) => s.data);
  // **纵轴必须能往下走。** GGR 是「投注 − 派彩」,玩家赢麻了的那天就是负的
  // (2026-08-11 拿生产数据实测:某天 −$4,216)。只从 0 起画的话那条线跑到
  // 绘图区外面被裁掉 —— 图上看是「那天没有数据」,而真相是那天亏了四千。
  // 所以刻度先算出来,再决定上下各铺几格,总格数恒定 GRIDS,轴不会随数据忽高忽低。
  const { step, below } = trendAxis(all);
  const min = -step * below;
  const max = step * (GRIDS - below);
  const x = (i: number) => (n <= 1 ? PAD.l : PAD.l + (i * (w - PAD.l - PAD.r)) / (n - 1));
  const y = (v: number) => H - PAD.b - ((v - min) / (max - min)) * (H - PAD.t - PAD.b);
  /** 第 g 条网格线的值(从下往上)。 */
  const gridVal = (g: number) => min + step * g;

  // 窄屏放不下 14 个 MM-DD:隔一个显示,但**首尾必留**(端点是读图的锚)。
  const everyN = Math.max(1, Math.ceil((n * 46) / Math.max(1, w - PAD.l - PAD.r)));

  const onMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const el = wrapRef.current?.querySelector('svg');
    if (!el || n === 0) return;
    const r = el.getBoundingClientRect();
    const fx = ((e.clientX - r.left) / r.width) * w;
    const stepPx = n > 1 ? (w - PAD.l - PAD.r) / (n - 1) : 1;
    setHover(Math.max(0, Math.min(n - 1, Math.round((fx - PAD.l) / stepPx))));
  }, [n, w]);

  const i = hover;
  const tipLeft = i === null ? 0 : Math.min(w - 130, Math.max(6, x(i) + 14));

  return (
    <div className="db-chart-wrap" ref={wrapRef} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={series.map((s) => s.name).join('、')}>
        {Array.from({ length: GRIDS + 1 }, (_, g) => (
          <g key={g}>
            {/* $0 那条线加重 —— 有负值时它是「赚还是亏」的分界,不是随便一条网格 */}
            <line x1={PAD.l} x2={w - PAD.r} y1={y(gridVal(g))} y2={y(gridVal(g))}
              stroke={gridVal(g) === 0 ? '#dfe2ec' : '#f0f1f6'} strokeWidth={1} />
            <text x={PAD.l - 8} y={y(gridVal(g)) + 3.5} textAnchor="end">{money(gridVal(g))}</text>
          </g>
        ))}
        {series.map((s) => {
          const pts = s.data.map((v, k) => `${x(k)},${y(v)}`).join(' ');
          // 面积填充锚在 $0 基线上,不锚在画布底部 —— 否则负值那段会被填成正的。
          const base = y(0);
          return (
            <g key={s.name}>
              {s.fill && n > 1 && (
                <polygon points={`${PAD.l},${base} ${pts} ${w - PAD.r},${base}`} fill={s.color} opacity={0.09} />
              )}
              <polyline points={pts} fill="none" stroke={s.color} strokeWidth={2} />
              {n > 0 && <circle cx={x(n - 1)} cy={y(s.data[n - 1] ?? 0)} r={3.5} fill={s.color} />}
            </g>
          );
        })}
        {days.map((d, k) => {
          if (!(k % everyN === 0 || k === n - 1)) return null;
          // 标签比右边距长时(期号这类 8 个字符)居中会被切掉一半 —— 那一个改右对齐。日期「MM-DD」放得下,行为不变。
          const overflow = x(k) + (d.length * 6.5) / 2 > w;
          return <text key={d + k} x={x(k)} y={H - 7} textAnchor={overflow ? 'end' : 'middle'}>{d}</text>;
        })}
        {i !== null && (
          <>
            <line className="db-gline" x1={x(i)} x2={x(i)} y1={PAD.t} y2={H - PAD.b} />
            {series.map((s) => (
              <circle key={s.name} cx={x(i)} cy={y(s.data[i] ?? 0)} r={4} fill={s.color} stroke="#fff" strokeWidth={1.5} />
            ))}
          </>
        )}
      </svg>
      {i !== null && (
        <div className="db-tip" style={{ left: tipLeft, top: 10 }}>
          <div className="d">{days[i]}</div>
          {series.map((s) => (
            <div className="r" key={s.name}>
              <i style={{ background: s.color }} />{s.name} <b className="db-num">{money(s.data[i] ?? 0, true)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
