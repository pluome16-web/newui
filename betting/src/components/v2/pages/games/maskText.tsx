import type { V2LobbyGame } from './browse';

// /v2 大厅里「维护中 / 疑似退市」遮罩文案的**唯一画法**(卡片标题、横幅卡、宽屏卡、搜索结果都调这里)。
// 文案由服务端 `maskLabelOf` 算好(`maskLabel`),这里只决定怎么接在名字后面。设计稿没有遮罩样式,不另造蒙版。

/** 名字后接遮罩文案:「骰子 · 维护中」;没遮罩就是原文。 */
export function maskedName(g: Pick<V2LobbyGame, 'maskLabel'>, text: string): string {
  return g.maskLabel ? `${text} · ${g.maskLabel}` : text;
}

/** 读屏用的名字:「骰子(维护中)」。 */
export function maskedLabel(g: Pick<V2LobbyGame, 'name' | 'maskLabel'>): string {
  return g.maskLabel ? `${g.name}(${g.maskLabel})` : g.name;
}
