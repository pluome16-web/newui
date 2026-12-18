'use client';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { formatUsd } from '@/lib/money';
import { SECTORS, SECTOR_DEG, prefersReducedMotion, prizeRank, seededRng } from './engine/wheelMath';
import type { PrizeRank } from './engine/audio';
import * as sfx from './engine/audio';

// 转盘本体 —— 盘面、指针、中心抽奖钮、外圈灯珠。
// 旋转走 rAF 手写缓动而不是 CSS transition:连抽要「先快转几圈再刹车」的分段曲线,
// 且指针「哒哒」声必须跟着实际角度走(每跨一个扇区响一声,音调随角速度下降)。
// 转的是 .lw-disc,指针和中心钮都在它外面 —— 放进盘里文字会跟着转到头朝下。
// 灯珠亮灭由 rAF 直接写 --lw-lit,不走 React(每帧都在变,走 setState 会把盘面一起刷)。

const BULB_COUNT = 12;
const BULB_STYLE: CSSProperties[] = Array.from({ length: BULB_COUNT }, (_, i) => {
  const rad = ((i * 360) / BULB_COUNT) * (Math.PI / 180);
  return {
    left: `calc(50% + ${Math.sin(rad).toFixed(6)} * (50% - var(--lw-rim-gold) - var(--lw-rim-band) / 2))`,
    top: `calc(50% - ${Math.cos(rad).toFixed(6)} * (50% - var(--lw-rim-gold) - var(--lw-rim-band) / 2))`,
  };
});

const FANFARE_MS: Record<PrizeRank, number> = { small: 900, mid: 1300, big: 1700, grand: 2300 };

function paintBulbs(root: HTMLDivElement | null, values: number[], tone: string) {
  if (!root) return;
  if (tone) root.dataset.tone = tone;
  else delete root.dataset.tone;
  const kids = root.children;
  const n = Math.min(kids.length, values.length);
  for (let i = 0; i < n; i++) (kids[i] as HTMLElement).style.setProperty('--lw-lit', values[i].toFixed(3));
}

/** 顺时针彗星尾:head 是浮点下标,灯 i 落在头后面就越暗。 */
function chaseValues(head: number, trail = 2.6): number[] {
  const out = new Array<number>(BULB_COUNT);
  for (let i = 0; i < BULB_COUNT; i++) {
    const behind = (head - i + BULB_COUNT * 8) % BULB_COUNT;
    out[i] = behind < trail ? (1 - behind / trail) ** 1.25 : 0.04;
  }
  return out;
}

function ringDist(i: number, j: number) {
  const d = Math.abs(i - j);
  return Math.min(d, BULB_COUNT - d);
}

function fanfareValues(rank: PrizeRank, t: number): number[] {
  const out = new Array<number>(BULB_COUNT).fill(0);
  if (rank === 'small') {
    const on = t < 0.32 || (t >= 0.48 && t < 0.8);
    const v = on ? 1 : 0.08;
    out[0] = v;
    out[1] = v * 0.85;
    out[BULB_COUNT - 1] = v * 0.85;
    return out;
  }
  if (rank === 'mid') return out.fill(Math.sin(t * Math.PI * 6.2) > 0.15 ? 1 : 0.12);
  if (rank === 'big') {
    if (t < 0.5) {
      const span = 6 * (1 - t / 0.5);
      for (let i = 0; i < BULB_COUNT; i++) out[i] = ringDist(i, 0) <= span ? 1 : 0.06;
      return out;
    }
    const pulse = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin((t - 0.5) * Math.PI * 8));
    for (let i = 0; i < BULB_COUNT; i++) out[i] = ringDist(i, 0) <= 1 ? 1 : pulse * 0.5;
    return out;
  }
  if (t < 0.58) return out.fill(Math.sin(t * Math.PI * 18) > 0 ? 1 : 0.16);
  return out.fill(0.88 + 0.12 * Math.sin(t * Math.PI * 5));
}

function fanfareTone(rank: PrizeRank): string {
  if (rank === 'grand') return 'grand';
  if (rank === 'big') return 'gold';
  return '';
}

// 单抽直接缓出;连抽前 s 段匀速狂转,之后刹车
const LINEAR_SHARE: Record<number, number> = { 1: 0, 10: 0.45, 50: 0.62 };
const DURATION: Record<number, number> = { 1: 3400, 10: 4200, 50: 5200 };
const TURNS: Record<number, number> = { 1: 5, 10: 12, 50: 20 };

/**
 * 分段缓动:前 s 段匀速,其后三次缓出,两段在接缝处一阶导连续。
 * 令匀速段速度 a 等于缓出段起始速度,解得 a = 3 / (1 + 2s);s=0 退化成 easeOutCubic。
 */
function makeEase(s: number): (p: number) => number {
  if (s <= 0) return (p) => 1 - Math.pow(1 - p, 3);
  const a = 3 / (1 + 2 * s);
  const head = a * s;
  return (p) => {
    if (p <= s) return a * p;
    const q = (p - s) / (1 - s);
    return head + (1 - head) * (1 - Math.pow(1 - q, 3));
  };
}

function speedAt(ease: (p: number) => number, p: number) {
  const h = 0.004;
  const a = Math.max(0, p - h);
  const b = Math.min(1, p + h);
  return (ease(b) - ease(a)) / (b - a);
}

export interface WheelProps {
  prizes: string[];
  spinToken: number;
  targetIndex: number;
  times: number;
  /** 落点格内抖动的种子(取本局 nonce),只影响停在格子里的哪个位置。 */
  jitterSeed: number;
  canSpin: boolean;
  affordable: string;
  onSpin: () => void;
  onSettled: () => void;
  children?: ReactNode;
}

export default function Wheel({ prizes, spinToken, targetIndex, times, jitterSeed, canSpin, affordable, onSpin, onSettled, children }: WheelProps) {
  const discRef = useRef<HTMLDivElement>(null);
  const bulbsRef = useRef<HTMLDivElement>(null);
  const rotationRef = useRef(0);
  const rafRef = useRef(0);
  const lightsRafRef = useRef(0);
  const lightsTimerRef = useRef(0);
  const lightsModeRef = useRef<'idle' | 'chase' | 'fanfare' | 'off'>('idle');
  const settledRef = useRef(onSettled);
  settledRef.current = onSettled;

  const gradient = useMemo(() => {
    const stops: string[] = [];
    for (let i = 0; i < SECTORS; i++) {
      const from = (i * SECTOR_DEG).toFixed(3);
      const to = ((i + 1) * SECTOR_DEG).toFixed(3);
      stops.push(`var(${i % 2 === 0 ? '--lw-sector-a' : '--lw-sector-b'}) ${from}deg ${to}deg`);
    }
    return `conic-gradient(from ${(-SECTOR_DEG / 2).toFixed(3)}deg, ${stops.join(', ')})`;
  }, []);

  const stop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
  }, []);

  const stopLights = useCallback(() => {
    if (lightsRafRef.current) cancelAnimationFrame(lightsRafRef.current);
    lightsRafRef.current = 0;
    if (lightsTimerRef.current) window.clearTimeout(lightsTimerRef.current);
    lightsTimerRef.current = 0;
  }, []);

  const startIdle = useCallback(() => {
    stopLights();
    lightsModeRef.current = 'idle';
    const root = bulbsRef.current;
    if (prefersReducedMotion()) {
      paintBulbs(root, new Array<number>(BULB_COUNT).fill(0.38), '');
      return;
    }
    const loop = (now: number) => {
      if (lightsModeRef.current !== 'idle') return;
      paintBulbs(root, chaseValues((now / 240) % BULB_COUNT, 2.5), '');
      lightsRafRef.current = requestAnimationFrame(loop);
    };
    lightsRafRef.current = requestAnimationFrame(loop);
  }, [stopLights]);

  const startFanfare = useCallback((rank: PrizeRank) => {
    stopLights();
    lightsModeRef.current = 'fanfare';
    const root = bulbsRef.current;
    const tone = fanfareTone(rank);
    if (prefersReducedMotion()) {
      paintBulbs(root, new Array<number>(BULB_COUNT).fill(0.72), tone);
      lightsTimerRef.current = window.setTimeout(() => startIdle(), 400);
      return;
    }
    const dur = FANFARE_MS[rank];
    const t0 = performance.now();
    const loop = (now: number) => {
      if (lightsModeRef.current !== 'fanfare') return;
      const t = Math.min((now - t0) / dur, 1);
      paintBulbs(root, fanfareValues(rank, t), tone);
      if (t < 1) lightsRafRef.current = requestAnimationFrame(loop);
      else startIdle();
    };
    lightsRafRef.current = requestAnimationFrame(loop);
  }, [startIdle, stopLights]);

  useEffect(() => {
    startIdle();
    return () => {
      stopLights();
      lightsModeRef.current = 'off';
    };
  }, [startIdle, stopLights]);

  useEffect(() => stop, [stop]);

  useEffect(() => {
    if (!spinToken || targetIndex < 0) return undefined;
    const el = discRef.current;
    if (!el) return undefined;

    const dur = DURATION[times] ?? DURATION[1];
    const turns = TURNS[times] ?? TURNS[1];
    const ease = makeEase(LINEAR_SHARE[times] ?? 0);

    // 指针固定在 12 点:要让第 i 格转到 12 点,盘就得倒转 i 格;再叠一点格内抖动,免得每次都停正中
    const jitter = (seededRng(jitterSeed * 7919 + spinToken)() - 0.5) * SECTOR_DEG * 0.5;
    const from = rotationRef.current;
    const base = from - (from % 360);
    const aim = base + turns * 360 - targetIndex * SECTOR_DEG + jitter;
    const to = aim < from ? aim + 360 : aim;
    const span = to - from;
    const rank = prizeRank(targetIndex);

    stopLights();
    stop();

    // 减少动效:不转长动画,直接停到结果
    if (prefersReducedMotion()) {
      el.style.transform = `rotate(${to}deg)`;
      rotationRef.current = to;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        settledRef.current();
        startFanfare(rank);
      });
      return stop;
    }

    const v0 = Math.max(speedAt(ease, 0.001), 0.001);
    let lastTickSector = Math.floor(from / SECTOR_DEG);
    const t0 = performance.now();
    lightsModeRef.current = 'chase';

    const frame = (now: number) => {
      const p = Math.min((now - t0) / dur, 1);
      const rot = from + span * ease(p);
      el.style.transform = `rotate(${rot}deg)`;

      const sector = Math.floor(rot / SECTOR_DEG);
      if (sector !== lastTickSector) {
        lastTickSector = sector;
        sfx.tick(Math.min(speedAt(ease, p) / v0, 1));
      }

      const head = (((rot / 30) % BULB_COUNT) + BULB_COUNT) % BULB_COUNT;
      let vals = chaseValues(head, p > 0.78 ? 2.1 : 3.1);
      if (p > 0.78) {
        const g = (p - 0.78) / 0.22;
        const focus = chaseValues(0, 1.7);
        vals = vals.map((v, i) => v * (1 - g) + focus[i] * g);
      }
      paintBulbs(bulbsRef.current, vals, '');

      if (p < 1) {
        rafRef.current = requestAnimationFrame(frame);
      } else {
        rafRef.current = 0;
        rotationRef.current = to;
        settledRef.current();
        startFanfare(rank);
      }
    };

    rafRef.current = requestAnimationFrame(frame);
    return stop;
    // spinToken 是唯一的触发源:落点相同的连续两抽也必须重新转起来
  }, [spinToken]);

  return (
    <div className="lw-wheel">
      <div className="lw-disc" ref={discRef} style={{ backgroundImage: gradient }}>
        {prizes.map((prize, i) => (
          <div
            className={`lw-slice lw-slice-${prizeRank(i)}`}
            key={i}
            style={{ '--lw-a': `${i * SECTOR_DEG}deg` } as CSSProperties}
          >
            <span className="lw-slice-amount">{formatUsd(prize)}</span>
            <span className="lw-slice-coin" aria-hidden="true" />
          </div>
        ))}
      </div>

      {/* 指针位高亮:不跟着盘转,永远罩住 12 点那一格 */}
      <span className="lw-aim-glow" aria-hidden="true" />

      <div className="lw-rim" aria-hidden="true">
        <span className="lw-rim-metal" />
        <div className="lw-bulbs" ref={bulbsRef}>
          {BULB_STYLE.map((style, i) => (
            <span className="lw-bulb" key={i} style={style} />
          ))}
        </div>
      </div>

      <div className="lw-pointer" aria-hidden="true" />

      {/* 中奖奖牌挂在盘里:它要对准的是转盘圆心 */}
      {children}

      <button
        type="button"
        className="lw-hub"
        onClick={onSpin}
        disabled={!canSpin}
        aria-label={`抽奖,当前余额可抽 ${affordable} 次`}
      >
        <span className="lw-hub-count">x{affordable}</span>
        <span className="lw-hub-label">抽奖</span>
      </button>
    </div>
  );
}
