'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { sfx } from '@/lib/sound';
import { PLINKO_TABLES, type PlinkoRisk } from '@/games/plinkoTables';
import { CountUp } from './CountUp';

// 四款自研游戏的常驻画布(设计系统 G1:进页即渲染,参数即所见)。
// 所有演绎动画只是可视化,结果一律以服务端返回为准;reduced-motion 直接出结果。

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// 两段式实心渐变(不依赖透明度叠加背景)。低倍率槽此前用 rgba() 字符串拼接十六进制
// 透明度后缀,产出的是无效 CSS(浏览器整条丢弃 → 背景变透明 → 昼间模式白字不可见)。
// 统一改为不透明色对,任何主题背景下对比度都有保证。
function multGrad(m: number): [string, string] {
  if (m >= 10) return ['#E0399B', '#7C1554'];
  if (m >= 2) return ['#F59E0B', '#92450B'];
  // 1 倍槽跟换肤主色走(令牌缺省 = 原来的 #22D3EE → #0E6478);其余档是赔率语义色,不随皮肤变。
  if (m >= 1) return ['var(--au-slot1-from)', 'var(--au-slot1-to)'];
  return ['#6B7280', '#374151'];
}
function fmtBucket(m: number): string {
  return m >= 100 ? String(Math.round(m)) : String(m);
}

/* ================= Plinko ================= */
export interface PlinkoDrop { path: number[]; bucket: number; multiplier: number; win: boolean; roundKey: number }

export function PlinkoCanvas({ rows, risk, drop, onSettled }: {
  rows: 8 | 12 | 16;
  risk: PlinkoRisk;
  drop: PlinkoDrop | null;
  onSettled?: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  // 小球状态:step = 已通过的钉排数;rights = 已右移次数;settled = 落槽
  const [anim, setAnim] = useState<{ step: number; rights: number; settled: boolean; key: number } | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const pitch = Math.max(14, Math.min(30, Math.floor((width - 24) / (rows + 2))));
  const rowH = Math.max(16, Math.round(pitch * 0.78));
  const table = PLINKO_TABLES[risk][rows];

  // 下注结果到达 → 沿服务端真实 path 逐排演绎
  useEffect(() => {
    if (!drop) return;
    timers.current.forEach(clearTimeout);
    timers.current = [];
    if (prefersReducedMotion()) {
      setAnim({ step: rows, rights: drop.bucket, settled: true, key: drop.roundKey });
      onSettled?.();
      return;
    }
    setAnim({ step: 0, rights: 0, settled: false, key: drop.roundKey });
    const stepMs = Math.max(55, Math.floor(900 / rows));
    let rights = 0;
    for (let i = 1; i <= rows; i++) {
      const r = (rights += drop.path[i - 1] ?? 0);
      timers.current.push(setTimeout(() => {
        setAnim({ step: i, rights: r, settled: false, key: drop.roundKey });
        sfx.tick();
      }, i * stepMs));
    }
    timers.current.push(setTimeout(() => {
      setAnim({ step: rows, rights: drop.bucket, settled: true, key: drop.roundKey });
      onSettled?.();
    }, rows * stepMs + 80));
    return () => { timers.current.forEach(clearTimeout); timers.current = []; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drop?.roundKey, rows]);

  const showBall = anim && !anim.settled;
  const ballX = anim ? (2 * anim.rights - anim.step) * (pitch / 2) : 0;
  const ballY = anim ? anim.step * rowH : 0;
  const hit = anim?.settled && drop ? drop.bucket : -1;

  return (
    <div ref={boxRef} className="relative flex w-full flex-col items-center">
      {/* 小球(演绎中显示) */}
      <div
        className="pointer-events-none absolute z-[2] h-3 w-3 rounded-full"
        style={{
          left: '50%',
          top: 2,
          transform: `translate(calc(-50% + ${ballX}px), ${ballY}px)`,
          transition: 'transform .07s linear',
          background: 'linear-gradient(135deg, var(--au-acc-from), var(--au-acc-to))',
          boxShadow: '0 0 12px var(--au-accglow)',
          opacity: showBall ? 1 : 0,
        }}
        aria-hidden
      />
      {/* 钉板 */}
      <div className="flex flex-col items-center" style={{ gap: rowH - 5, paddingTop: 10 }} aria-hidden>
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="flex justify-center" style={{ gap: pitch - 5 }}>
            {Array.from({ length: r + 3 }, (_, i) => (
              <span key={i} className="h-[5px] w-[5px] rounded-full" style={{ background: 'var(--au-sub)', opacity: .5 }} />
            ))}
          </div>
        ))}
      </div>
      {/* 赔率槽 */}
      <div className="mt-3 flex justify-center" style={{ gap: 3 }}>
        {table.map((m, b) => {
          const [from, to] = multGrad(m);
          return (
            <div
              key={b}
              className={`grid place-items-center rounded-lg font-mono font-extrabold text-white transition-transform${hit === b ? ' animate-win-pop' : ''}`}
              style={{
                width: pitch - 3,
                height: Math.max(24, pitch),
                fontSize: pitch >= 24 ? 10 : 8,
                background: `linear-gradient(160deg, ${from}, ${to})`,
                boxShadow: hit === b ? '0 0 0 2px #fff, 0 4px 14px -4px rgba(0,0,0,.5)' : 'none',
              }}
              title={`×${m}`}
            >
              {fmtBucket(m)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ================= Dice ================= */
export function DiceCanvas({ target, dir, onTarget, result }: {
  target: number;
  dir: 'over' | 'under';
  onTarget: (n: number) => void;
  result: { roll: number; win: boolean; roundKey: number } | null;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [pos, setPos] = useState(50); // 结果指针位置(%)

  useEffect(() => {
    if (!result) return;
    if (prefersReducedMotion()) { setPos(result.roll); return; }
    setPos(50);
    const id = setTimeout(() => setPos(result.roll), 30);
    return () => clearTimeout(id);
  }, [result?.roundKey, result?.roll]); // eslint-disable-line react-hooks/exhaustive-deps

  function pctFromEvent(e: React.PointerEvent): number {
    const rect = trackRef.current!.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    return Math.min(98, Math.max(2, Math.round(pct)));
  }

  // 胜区/败区双色:over → 右侧赢;under → 左侧赢。
  // 注意:CSS 自定义属性 var(--x) 后面不能直接拼十六进制透明度后缀(var(--x)55 是无效
  // token,整条声明被丢弃)——用 color-mix() 正确地按当前主题令牌混透明度。
  const winC = 'var(--au-up)';
  const loseC = 'var(--au-down)';
  const mix = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, transparent)`;
  const grad = dir === 'over'
    ? `linear-gradient(90deg, ${mix(loseC, 55)} 0%, ${mix(loseC, 33)} ${target}%, ${mix(winC, 33)} ${target}%, ${mix(winC, 66)} 100%)`
    : `linear-gradient(90deg, ${mix(winC, 66)} 0%, ${mix(winC, 33)} ${target}%, ${mix(loseC, 33)} ${target}%, ${mix(loseC, 55)} 100%)`;

  return (
    <div className="w-full px-2 py-6">
      <div
        ref={trackRef}
        className="relative h-4 cursor-pointer rounded-full"
        style={{ background: grad, touchAction: 'none' }}
        onPointerDown={(e) => { dragging.current = true; (e.target as HTMLElement).setPointerCapture?.(e.pointerId); onTarget(pctFromEvent(e)); }}
        onPointerMove={(e) => { if (dragging.current) onTarget(pctFromEvent(e)); }}
        onPointerUp={() => { dragging.current = false; }}
        role="slider"
        aria-valuemin={2}
        aria-valuemax={98}
        aria-valuenow={target}
        aria-label="目标值"
      >
        {/* 结果指针 */}
        {result && (
          <div key={result.roundKey} className="absolute -top-9 z-[2] -translate-x-1/2 text-center" style={{ left: `${pos}%`, transition: 'left .5s cubic-bezier(.2,.8,.3,1)' }}>
            <b className="font-mono text-lg font-extrabold tabular-nums" style={{ color: result.win ? winC : loseC }}>{result.roll.toFixed(2)}</b>
            <i className="mx-auto mt-0.5 block h-7 w-[3px] rounded" style={{ background: result.win ? winC : loseC }} />
          </div>
        )}
        {/* 目标手柄(可拖) */}
        <div
          className="absolute top-1/2 grid h-9 w-9 -translate-x-1/2 -translate-y-1/2 cursor-grab place-items-center rounded-xl font-mono text-xs font-extrabold active:cursor-grabbing"
          style={{
            left: `${target}%`,
            background: 'linear-gradient(135deg, var(--au-acc-from), var(--au-acc-to))',
            color: 'var(--au-onacc)',
            boxShadow: '0 6px 18px -4px var(--au-accglow)',
          }}
        >
          {target}
        </div>
      </div>
      <div className="mt-4 flex justify-between font-mono text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
        <span>0</span><span>25</span><span>50</span><span>75</span><span>100</span>
      </div>
      <p className="mt-3 text-center font-mono text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
        {dir === 'over' ? `掷出高于 ${target} 获胜` : `掷出低于 ${target} 获胜`} · 拖动手柄或用左侧滑杆调整
      </p>
    </div>
  );
}

/* ================= Limbo ================= */
export function LimboCanvas({ target, result }: {
  target: number;
  result: { crash: number; win: boolean; roundKey: number } | null;
}) {
  return (
    <div className="flex w-full flex-col items-center justify-center gap-3 py-8">
      {result ? (
        <>
          <span key={result.roundKey} className="animate-rocket text-5xl" aria-hidden>🚀</span>
          <div key={`n-${result.roundKey}`} className="font-mono text-6xl font-extrabold tabular-nums" style={{ color: result.win ? 'var(--au-up)' : 'var(--au-down)' }}>
            <CountUp target={result.crash} ms={prefersReducedMotion() ? 0 : 700} format={(n) => `×${n.toFixed(2)}`} />
          </div>
          <p className="font-mono text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
            崩盘点 {result.crash.toFixed(2)} · 目标 ×{target || '—'} · {result.win ? '达标' : '未达标'}
          </p>
        </>
      ) : (
        <>
          <span className="text-5xl opacity-80" aria-hidden>🚀</span>
          <div className="au-glow-num font-mono text-6xl font-extrabold tabular-nums">×{Number.isFinite(target) && target >= 1.01 ? target : '—'}</div>
          <p className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>崩盘倍数 ≥ 目标即获胜 · 上限 ×1,000,000</p>
        </>
      )}
    </div>
  );
}

/* ================= Coinflip ================= */
export function CoinflipCanvas({ side, result }: {
  side: 'heads' | 'tails';
  result: { landed: 'heads' | 'tails'; win: boolean; roundKey: number } | null;
}) {
  const face = result ? result.landed : side;
  const ring = result ? (result.win ? 'var(--au-up)' : 'var(--au-down)') : 'var(--au-brd)';
  return (
    <div className="flex w-full flex-col items-center justify-center gap-4 py-8" style={{ perspective: 600 }}>
      <div
        key={result?.roundKey ?? 'idle'}
        className={result && !prefersReducedMotion() ? 'animate-coin-flip' : undefined}
        style={{ transformStyle: 'preserve-3d' }}
        aria-hidden
      >
        <div
          className="grid h-28 w-28 place-items-center rounded-full text-3xl font-black"
          style={{
            background: face === 'heads'
              ? 'linear-gradient(145deg, var(--au-acc-from), var(--au-acc-to))'
              : 'linear-gradient(145deg, var(--au-coin-b-from), var(--au-coin-b-to))',
            color: '#fff',
            boxShadow: `0 0 0 4px ${ring}, 0 18px 44px -14px var(--au-accglow)`,
          }}
        >
          {face === 'heads' ? '正' : '反'}
        </div>
      </div>
      <p className="font-mono text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
        {result
          ? `开出${result.landed === 'heads' ? '正面' : '反面'} · ${result.win ? '猜对了 🎉' : '猜错了'}`
          : `已选 ${side === 'heads' ? '正面' : '反面'} · 赢约 ×2`}
      </p>
    </div>
  );
}
