'use client';
// 平面六面骰:开盅记录、结果浮层这种二十几像素的地方用它(那个尺寸看不出 3D,不值得开 WebGL);
// 拿不到 WebGL / 减少动效时席心那两颗也回落到它。配色与 Dice3D 的贴图一致:一点、四点红,其余黑。

const PIP_ON: Record<number, number[]> = {
  1: [5],
  2: [1, 9],
  3: [1, 5, 9],
  4: [1, 3, 7, 9],
  5: [1, 3, 5, 7, 9],
  6: [1, 3, 4, 6, 7, 9],
};

export function Die({ face, size = 'md', jitter = 0 }: { face: number; size?: 'md' | 'xs'; jitter?: number }) {
  const n = Math.min(6, Math.max(1, Math.round(face) || 1));
  const on = PIP_ON[n];
  const red = n === 1 || n === 4;
  return (
    <span
      className={`ch-die ch-die-${size} ${red ? 'is-red' : ''} ${n === 1 ? 'is-ichi' : ''}`}
      data-face={n}
      style={jitter ? { transform: `rotate(${jitter}deg)` } : undefined}
      role="img"
      aria-label={`${n} 点`}
    >
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} className={`ch-pip ${on.includes(i + 1) ? 'is-on' : ''}`} />
      ))}
    </span>
  );
}

export function MiniDice({ d1, d2 }: { d1: number; d2: number }) {
  return (
    <span className="ch-mini-dice">
      <Die face={d1} size="xs" />
      <Die face={d2} size="xs" />
    </span>
  );
}
