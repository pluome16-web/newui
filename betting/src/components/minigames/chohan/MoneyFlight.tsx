'use client';
// 派彩飞行:从席心飞向余额牌,每落一张通知一次(余额数字跟着跳),全部落袋后回调 onDone。
// 飞不起来(拿不到起止位置)时直接 onDone —— 落袋那一刻的余额刷新与全站通知不能因此丢掉。

import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { motion } from 'framer-motion';
import * as sfx from './audio';
import { FLIGHT_SKINS } from './chohanView';

type VarStyle = CSSProperties & Record<`--${string}`, string>;

/** 钞票张数按派彩的数量级给(只决定动画,不参与任何金额运算)。 */
export function noteCountFor(payoutCents: bigint): number {
  if (payoutCents <= 0n) return 0;
  const cap = typeof window !== 'undefined' && window.innerWidth <= 480 ? 14 : 26;
  return Math.max(5, Math.min(cap, 1 + payoutCents.toString().length * 3));
}

function strengthFor(payoutCents: bigint): number {
  if (payoutCents <= 0n) return 0;
  return Math.min(1, Math.max(0, (payoutCents.toString().length - 2) / 4));
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

interface Note {
  key: string;
  i: number;
  skin: string;
  path: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  size: number;
  spin: number;
  delay: number;
  dur: number;
}

export function MoneyFlight({ flightId, payoutCents, getOrigin, getTarget, onArrive, onDone }: {
  flightId: number;
  payoutCents: bigint;
  getOrigin: () => DOMRect | null;
  getTarget: () => DOMRect | null;
  onArrive: (i: number, total: number) => void;
  onDone: () => void;
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const cb = useRef({ getOrigin, getTarget, onArrive, onDone });
  cb.current = { getOrigin, getTarget, onArrive, onDone };

  useEffect(() => () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
  }, []);

  useEffect(() => {
    if (!flightId || payoutCents <= 0n) return;
    const from = cb.current.getOrigin();
    const to = cb.current.getTarget();
    if (!from || !to) {
      cb.current.onDone();
      return;
    }

    const total = noteCountFor(payoutCents);
    const strength = strengthFor(payoutCents);
    const x0 = from.left + from.width / 2;
    const y0 = from.top + from.height / 2;
    const tx = to.left + to.width / 2;
    const ty = to.top + to.height / 2;

    const batch: Note[] = Array.from({ length: total }, (_, i) => {
      const burst = rand(24, 70) * (0.7 + strength * 0.6);
      const ang = rand(0, Math.PI * 2);
      const sx = x0 + Math.cos(ang) * burst;
      const sy = y0 + Math.sin(ang) * burst * 0.8;
      const ex = tx + rand(-10, 10);
      const ey = ty + rand(-8, 8);
      const cx = (sx + ex) / 2 + rand(-130, 130);
      const cy = Math.min(sy, ey) - rand(70, 200);
      return {
        key: `${flightId}-${i}`,
        i,
        skin: FLIGHT_SKINS[i % FLIGHT_SKINS.length],
        path: `path("M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}")`,
        x0: sx, y0: sy, x1: ex, y1: ey,
        size: Math.round(rand(20, 33) * (0.85 + strength * 0.4)),
        spin: Math.round(rand(220, 720)) * (Math.random() < 0.5 ? -1 : 1),
        delay: Math.round(i * rand(26, 50)),
        dur: Math.round(rand(560, 880)),
      };
    });

    setNotes(batch);
    sfx.cash(strength);

    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
    let last = 0;
    for (const n of batch) {
      const at = n.delay + n.dur;
      last = Math.max(last, at);
      timers.current.push(setTimeout(() => {
        sfx.coinTick(n.i);
        cb.current.onArrive(n.i, total);
      }, at));
    }
    timers.current.push(setTimeout(() => {
      setNotes([]);
      cb.current.onDone();
    }, last + 240));
    // 一次飞行只由 flightId 触发;金额随 flightId 一起变,不单独重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flightId]);

  if (!notes.length) return null;

  return (
    <div className="ch-money-layer" aria-hidden="true">
      {notes.map((n) => {
        const sec = n.dur / 1000;
        const delay = n.delay / 1000;
        const style: VarStyle = {
          offsetPath: n.path,
          '--ch-n-x0': `${n.x0.toFixed(1)}px`,
          '--ch-n-y0': `${n.y0.toFixed(1)}px`,
          '--ch-n-x1': `${n.x1.toFixed(1)}px`,
          '--ch-n-y1': `${n.y1.toFixed(1)}px`,
          '--ch-n-dur': `${n.dur}ms`,
          '--ch-n-delay': `${n.delay}ms`,
          '--ch-n-size': `${n.size}px`,
        };
        return (
          <span key={n.key} className="ch-money-note" style={style}>
            <motion.img
              className="ch-money-skin"
              src={n.skin}
              alt=""
              draggable={false}
              initial={{ opacity: 0, scale: 0.25, rotate: 0 }}
              animate={{ opacity: [0, 1, 1, 1, 0], scale: [0.25, 1.18, 1, 0.88, 0.42], rotate: n.spin }}
              transition={{
                duration: sec,
                delay,
                ease: 'easeOut',
                times: [0, 0.16, 0.34, 0.82, 1],
                rotate: { duration: sec, delay, ease: 'linear' },
              }}
            />
          </span>
        );
      })}
    </div>
  );
}
