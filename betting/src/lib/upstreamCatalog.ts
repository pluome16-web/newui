// 上游游戏目录的**判定口径**(纯函数,无 IO、无 import)。
//
// 为什么单独一个模块:这条口径 2026-07-31 连着错了两次,而**源码守卫两次都没红**——
// 因为它错的形态是「字符串还在,指的东西变了」,grep 从原理上分不出来:
//
//   ① 原判据「清单里有、我方没有 = 新增」错了(对方 `game/list` 一直返回全量游戏,
//      判开放只看 `enabled`)→ threedragons 每 10 分钟报一次「对方新增」,生产上常亮;
//   ② 改成按 `enabled` 过滤后,`theirs` 的值从布尔变成了对象,而遍历还写着
//      `for (const [code, enabled] of theirs)` —— 解构出来的是**整个对象**,恒为真,
//      这道闸等于没有。TypeScript 不报(`&&` 接受任意类型),守卫里的 `/enabled\s*&&/`
//      照样命中。**告警继续常亮,而我以为修好了。**
//
// 所以判定必须能被真实数据形状喂进去跑一遍 —— 这是唯一分得出上面两种情况的东西。

export interface UpstreamGame {
  /** 对方对**本 operator** 是否开放。判开放只看这个,不看它出没出现在清单里。 */
  enabled: boolean;
  name?: string;
  coverUrl?: string;
}

/**
 * 「对方已开放、而我方目录里还没有」的 gameCode —— 也就是**真的该告警**的那些。
 *
 * 常亮的告警等于没有告警,而且更糟:真有新游戏开放时,它会被埋在同一条永远红着的
 * 消息里,没人会再去看。判据:**告警的条件必须是「异常」,不能是「正常状态的一部分」。**
 */
export function newlyOpenedCodes(
  theirs: Map<string, UpstreamGame>,
  ourExternalCodes: Set<string>,
): string[] {
  const out: string[] = [];
  for (const [code, g] of theirs) {
    if (g.enabled && !ourExternalCodes.has(code)) out.push(code);
  }
  return out;
}
