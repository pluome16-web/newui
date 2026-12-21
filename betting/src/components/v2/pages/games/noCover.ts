// /v2 大厅「没有封面图」时的兜底(P3 返修,D-677):**照旧大厅手机游戏卡的做法** —— 按 code 散列取一组渐变 + 游戏自己的 emoji。
// 旧做法在 `src/components/lobby/GameTile.tsx` 的 `gameGrad` + `{g.emoji}`。这里不能直接 import 它:那个文件经
// `@/components/ui/icons` 传递引入 `@ant-design/icons`,/v2 不许带进 antd(PRD §0,`test/v2Imports.test.ts`)。
// 所以把色表逐字抄过来,由 `test/v2Games.test.ts` 逐 code 与旧 `gameGrad` 对拍 —— 改了一边另一边会红,口径仍只有旧那一份。
// 宽屏也用这一份:旧电脑卡的 `pcArtOf` 渐变靠 Aurora 电脑端主题变量(`--p1` / `--bg1`),/v2 没有这些变量。

const GRADS: ReadonlyArray<readonly [string, string]> = [
  ['#7C3AED', '#2B1550'], ['#0EA5E9', '#082F49'], ['#E0399B', '#4C0A33'],
  ['#10B981', '#064E3B'], ['#F59E0B', '#7C2D12'], ['#FF5B9A', '#5B1030'],
  ['#5B8CFF', '#101B4D'], ['#9A7BFF', '#2D1A63'], ['#2DD4BF', '#0A3D38'],
  ['#F7971E', '#7A2410'],
];

/** 与旧 `gameGrad(code)` 同值:按 code 散列取 [起色, 止色]。 */
export function v2NoCoverGrad(code: string): readonly [string, string] {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
  return GRADS[h % GRADS.length];
}

/** 封面位的铺底:`linear-gradient(160deg, 起, 止)`(旧手机卡 `--tile-grad` 同一写法)。 */
export function v2NoCoverBackground(code: string): string {
  const [from, to] = v2NoCoverGrad(code);
  return `linear-gradient(160deg, ${from}, ${to})`;
}
