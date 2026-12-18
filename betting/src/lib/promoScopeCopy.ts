/**
 * 活动规则**覆盖面**的对运营文案 —— 纯常量模块,**没有任何 import**。
 *
 * ── 为什么单独一个文件(2026-09-02)──────────────────────────────────────
 * 这句话要在后台页面(`'use client'`)里渲染。第一版把它放在 `promoRules.ts` 里,
 * 而那条链是 `promoRules → stableJson → node:crypto` —— **浏览器打不进 `node:` 内置模块,
 * `next build` 会直接失败**。当场被 `test/clientBundleSafety.test.ts` 拦下,
 * 而那道守卫本身是一次**生产停机**换来的(构建炸在「停实例之后」)。
 *
 * 所以规矩是:**给客户端组件看的文案,放在没有任何 import 的模块里。**
 * 判定口径仍然留在 `promoRules.ts`(服务端),两边由 `test/betTriggerScope.test.ts` 钉住一致。
 */

// ⚠️ 直出给 antd 的文案,**不许写 markdown**:antd 不解析,`**x**` 会显示成字面星号
// (本项目在这上面栽过四次)。
export const BET_TRIGGER_SCOPE_NOTE =
  '「每注结算」只对自研游戏与六合彩生效 —— 三方游戏(PP / cryptogame / EliteHubz)不发逐注事件,'
  + '配成只针对三方游戏的话,这条规则永远不会发放,而且没有任何报错。三方游戏要用「每局结算」,它按整局算。';

/** 「每局结算」的覆盖面(批 4a,2026-09-12)。与上面那句**成对**:一句说逐注、一句说整局,
 *  两句都必须与代码事实一致(`test/betTriggerScope.test.ts` 钉)。 */
export const ROUND_TRIGGER_SCOPE_NOTE =
  '「每局结算」只对三方游戏(PP / cryptogame / EliteHubz)生效,按整局算:'
  + '投注额是本局总投注,倍数是本局派彩除以总投注。'
  + '三方不提供逐注数据,所以连赢、连输这类逐注任务在这一档下用不了。'
  + '自研游戏与六合彩要用「每注结算」。';
