// 游戏画面地址的「换不换」判定(无 IO 纯层,行为可直接断言)。
//
// 背景:三方启动页是**服务端组件**,每渲染一次就向供应商重新申请一局新会话
//(`launchProviderGame` → `mintLaunchToken` 每次随机),所以 `gameURL` 是个
// **每次都不同**的值。把它当普通 prop 直接喂给 iframe 的话,**任何一次整页重渲
// 都会把玩家正在玩的那一局换掉** —— 表现是"页面过一会儿自己刷新"。
// 2026-09-04 实撞:顶栏余额胶囊在三方游戏页轮询,余额一变就 `router.refresh()`,
// 于是玩家每赢/输一笔,游戏就被重启一次(本地库里同一款游戏 +30s/+10s/+13s/+7s 连续铸令牌)。
//
// 判定只有一条:**同一款游戏就不换地址,换了游戏才换**。
// 抽成纯函数是为了让它能被真跑一遍 —— 源码守卫分不出「useState 还在,但初值被改成了每次都取新的」。
export type FrameState = { code: string; src: string };

/** 同一款游戏 → 原样返回**同一个对象**(引用相同,React 的 setState 会自行短路);换了游戏 → 用新的。 */
export function nextFrameState(prev: FrameState, incoming: FrameState): FrameState {
  return prev.code === incoming.code ? prev : incoming;
}
