'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { motion } from 'framer-motion';
import * as sfx from './engine/audio';
import { pieceCountFor, prefersReducedMotion, seededRng, strengthFor } from './engine/wheelMath';

// 派彩飞行:飞的是当前档位的徽章,从转盘中心 / 结算面板飞到顶栏余额。
// 轨迹交给 CSS offset-path(二次贝塞尔,GPU 合成),出场 / 自旋 / 落袋交给 framer-motion。
// 每一片落袋时叮一声并回调 onArrive —— 顶栏数字由落袋事件驱动,声音、画面、数字三者才对得齐。

interface Piece {
  key: string;
  i: number;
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

export interface MoneyFlightProps {
  flightId: number;
  payoutCents: bigint;
  skin: string;
  getOrigin: () => DOMRect | null;
  getTarget: () => DOMRect | null;
  onArrive: (i: number, total: number) => void;
  onDone: () => void;
}

export default function MoneyFlight({ flightId, payoutCents, skin, getOrigin, getTarget, onArrive, onDone }: MoneyFlightProps) {
  const [pieces, setPieces] = useState<Piece[]>([]);
  const timers = useRef<number[]>([]);

  const clearTimers = useCallback(() => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    if (!flightId) return;
    const from = getOrigin();
    const to = getTarget();
    // 量不到起点终点、或玩家要求减少动效:不飞,直接落袋(余额照样要落到最终值)
    if (!from || !to || payoutCents <= 0n || prefersReducedMotion()) {
      onDone();
      return;
    }

    const total = pieceCountFor(payoutCents);
    const strength = strengthFor(payoutCents);
    const rand = seededRng(flightId * 2654435761);
    const between = (a: number, b: number) => a + rand() * (b - a);
    const x0 = from.left + from.width / 2;
    const y0 = from.top + from.height / 2;
    const tx = to.left + to.width / 2;
    const ty = to.top + to.height / 2;

    const batch: Piece[] = Array.from({ length: total }, (_, i) => {
      // 先向四周炸开一点,再被「吸」向余额:控制点决定弧线的高度与偏摆
      const burst = between(24, 70) * (0.7 + strength * 0.6);
      const ang = between(0, Math.PI * 2);
      const sx = x0 + Math.cos(ang) * burst;
      const sy = y0 + Math.sin(ang) * burst * 0.8;
      const ex = tx + between(-10, 10);
      const ey = ty + between(-8, 8);
      const cx = (sx + ex) / 2 + between(-130, 130);
      const cy = Math.min(sy, ey) - between(70, 200);
      return {
        key: `${flightId}-${i}`,
        i,
        path: `path("M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}")`,
        x0: sx,
        y0: sy,
        x1: ex,
        y1: ey,
        size: Math.round(between(22, 34) * (0.85 + strength * 0.4)),
        spin: Math.round(between(200, 620)) * (rand() < 0.5 ? -1 : 1),
        delay: Math.round(i * between(26, 50)),
        dur: Math.round(between(560, 880)),
      };
    });

    setPieces(batch);
    sfx.cash(strength);

    clearTimers();
    let last = 0;
    batch.forEach((n) => {
      const at = n.delay + n.dur;
      last = Math.max(last, at);
      timers.current.push(window.setTimeout(() => {
        sfx.coinTick(n.i);
        onArrive(n.i, total);
      }, at));
    });
    timers.current.push(window.setTimeout(() => {
      setPieces([]);
      onDone();
    }, last + 240));
    // 只跟 flightId 走:一次派彩一轮飞行
  }, [flightId]);

  if (!pieces.length) return null;

  return (
    <div className="lw-fly-layer" aria-hidden="true">
      {pieces.map((n) => (
        <span
          key={n.key}
          className="lw-fly-piece"
          style={{
            offsetPath: n.path,
            '--f-x0': `${n.x0.toFixed(1)}px`,
            '--f-y0': `${n.y0.toFixed(1)}px`,
            '--f-x1': `${n.x1.toFixed(1)}px`,
            '--f-y1': `${n.y1.toFixed(1)}px`,
            '--f-dur': `${n.dur}ms`,
            '--f-delay': `${n.delay}ms`,
          } as CSSProperties}
        >
          <motion.img
            className="lw-fly-skin"
            src={skin}
            alt=""
            draggable={false}
            style={{ '--f-size': `${n.size}px` } as CSSProperties}
            initial={{ opacity: 0, scale: 0.25, rotate: 0 }}
            animate={{ opacity: [0, 1, 1, 1, 0], scale: [0.25, 1.18, 1, 0.88, 0.42], rotate: n.spin }}
            transition={{
              duration: n.dur / 1000,
              delay: n.delay / 1000,
              ease: 'easeOut',
              times: [0, 0.16, 0.34, 0.82, 1],
              rotate: { duration: n.dur / 1000, delay: n.delay / 1000, ease: 'linear' },
            }}
          />
        </span>
      ))}
    </div>
  );
}
