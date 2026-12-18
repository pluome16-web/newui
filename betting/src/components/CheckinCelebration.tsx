'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { formatUsd } from '@/lib/money';

/* ---------------- 撒花(canvas,无依赖) ----------------
   从弹窗中心向上喷发 ~140 枚极光色纸屑(矩形/圆点),重力下落 + 旋转 + 淡出。
   reduced-motion 时整层跳过。 */
function ConfettiCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const cvs = ref.current;
    if (!cvs) return;
    const ctx = cvs.getContext('2d');
    if (!ctx) return;
    cvs.width = window.innerWidth;
    cvs.height = window.innerHeight;
    // 前三色跟换肤主色走(令牌缺省值 = 原来写死的那三个色),后三色是金 / 赢 / 输的装饰色,不随皮肤变。
    // 画布不认 `var()`,所以在这里读一次计算值;取不到就退回原色。
    const cs = getComputedStyle(document.documentElement);
    const tok = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
    const colors = [
      tok('--au-confetti-1', '#22D3EE'), tok('--au-confetti-2', '#7C9CFF'), tok('--au-confetti-3', '#F0ABFC'),
      '#F59E0B', '#34E3A2', '#FF7D9C',
    ];
    const parts = Array.from({ length: 140 }, () => ({
      x: cvs.width / 2 + (Math.random() - 0.5) * 120,
      y: cvs.height / 2 - 60,
      vx: (Math.random() - 0.5) * 16,
      vy: -7 - Math.random() * 10,
      size: 5 + Math.random() * 6,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.35,
      color: colors[(Math.random() * colors.length) | 0],
      rect: Math.random() < 0.6,
    }));
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const el = t - t0;
      ctx.clearRect(0, 0, cvs.width, cvs.height);
      const alpha = Math.max(0, 1 - el / 2000);
      for (const p of parts) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.3; p.vx *= 0.99; p.rot += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = p.color;
        if (p.rect) ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        else { ctx.beginPath(); ctx.arc(0, 0, p.size / 2.4, 0, Math.PI * 2); ctx.fill(); }
        ctx.restore();
      }
      if (el < 2100) raf = requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, cvs.width, cvs.height);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={ref} className="pointer-events-none absolute inset-0" aria-hidden />;
}

/* ---------------- 签到成功庆祝(无边框无面板,纯文字 + 撒花) ----------------
   页面轻微压暗聚焦,发光大金额直接悬浮在页面中央回弹弹入,同时全屏撒花;
   2.4s 后自动淡出消失(点任意处可提前关闭)。
   首页签到条(CheckinStrip)与「我的」签到面板(CheckinPanel)共用。 */
export function CheckinCelebration({ amount, streak, onDone }: { amount: string; streak: number; onDone: () => void }) {
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const t1 = setTimeout(() => setLeaving(true), 2000);
    const t2 = setTimeout(onDone, 2400);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [onDone]);

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center transition-opacity duration-300"
      style={{ background: 'rgba(5,6,14,.6)', backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)', opacity: leaving ? 0 : 1 }}
      onClick={onDone}
      role="alert"
    >
      <ConfettiCanvas />
      <div className="animate-au-pop relative mx-6 text-center" style={{ textShadow: '0 2px 30px rgba(0,0,0,.5)' }}>
        <p className="text-xs font-bold" style={{ color: 'var(--au-tag)' }}>✦ 签到成功 ✦</p>
        <p className="au-glow-num mt-4 text-7xl font-extrabold leading-none" style={{ filter: 'drop-shadow(0 8px 40px var(--au-accglow))' }}>+{formatUsd(amount)}</p>
        <p className="mt-5 text-sm font-bold text-white">已连续签到 <b className="font-mono text-base" style={{ color: 'var(--au-tag)' }}>{streak}</b> 天</p>
        <div className="mt-3 flex justify-center gap-1.5" aria-hidden>
          {Array.from({ length: 7 }, (_, i) => (
            <i key={i} className="h-[5px] w-[20px] rounded" style={{ background: i < Math.min(streak, 7) ? 'var(--au-tag)' : 'rgba(255,255,255,.22)' }} />
          ))}
        </div>
        <p className="mt-3 text-xs font-medium text-white/70">{streak >= 7 ? '已是最高档,明天继续领' : '明天再来,奖励更高'}</p>
      </div>
    </div>,
    document.body,
  );
}
