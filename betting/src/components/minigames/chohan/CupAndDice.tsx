'use client';
// 席心:两颗骰子 + 一只倒扣的盅。盖上 / 摇晃 / 揭开由 phase 驱动;摇的时候骰子被盅挡住。

import { motion } from 'framer-motion';
import { Dice3D } from './Dice3D';
import { COVER_MS, LIFT_MS } from './chohanView';
import type { Phase } from './useChohanGame';

const SPRING_COVER = { type: 'spring', stiffness: 380, damping: 28, mass: 0.9 } as const;
const SPRING_LIFT = { type: 'spring', stiffness: 220, damping: 18, mass: 1.05 } as const;

export function CupAndDice({ phase, dice }: { phase: Phase; dice: [number, number] }) {
  const shaking = phase === 'shaking';
  const down = phase === 'covering' || phase === 'shaking';

  return (
    <div className={`ch-arena ${down ? 'is-covered' : ''} ${shaking ? 'is-shaking' : ''}`} data-ch-arena>
      <span className="ch-spot" aria-hidden="true" />
      <Dice3D phase={phase} dice={dice} />

      <motion.div
        className="ch-cup"
        initial={false}
        animate={
          shaking
            ? { y: [0, -12, 4, -8, 2, 0], x: [0, 10, -12, 8, -9, 0], rotate: [0, 9, -11, 7, -8, 0] }
            : down
              ? { y: 0, x: 0, rotate: 0 }
              // 抬起时往右上挪开让出骰子;用自身尺寸的百分比而不是像素 —— 席面高度随屏幕变
              : { y: '-64%', x: '12%', rotate: -12 }
        }
        transition={
          shaking
            ? { duration: 0.16, repeat: Infinity, ease: 'linear' }
            : down
              ? { ...SPRING_COVER, duration: COVER_MS / 1000 }
              : { ...SPRING_LIFT, duration: LIFT_MS / 1000 }
        }
      >
        <span className="ch-cup-shadow" aria-hidden="true" />
        <span className="ch-cup-shell" aria-hidden="true" />
      </motion.div>
    </div>
  );
}
