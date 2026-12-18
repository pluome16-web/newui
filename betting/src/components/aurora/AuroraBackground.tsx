// Aurora Glass 背景层:三颗极光球固定在视口后方(静态)。
// 昼夜配色由 --au-a1/2/3 令牌驱动;prefers-reduced-transparency 时整层隐藏。
// 注意:此层曾做无限缓漂动画,但背景一动,上层 `.glass` 的 backdrop-filter 需每帧重算全屏模糊,
// 空闲时也持续占满 GPU/CPU(笔记本发热)。故改为静止——磨砂玻璃只在滚动时重算,空闲零开销。
export function AuroraBackground() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden">
      <div className="au-orb au-orb-1" style={{ width: 420, height: 420, top: -120, left: '18%' }} />
      <div className="au-orb au-orb-2" style={{ width: 360, height: 360, top: '42%', right: -80 }} />
      <div className="au-orb au-orb-3" style={{ width: 300, height: 300, bottom: '4%', left: '32%' }} />
    </div>
  );
}
