// 会话 Cookie 的 `Secure` 判据(玩家端与后台共用一份,别各判一次)。
//
// ── 为什么要有这个文件(2026-07-30 实测踩坑)──────────────────────────────────
// 原判据是 `process.env.NODE_ENV === 'production'`,也就是**生产构建一律加 Secure**。
// 浏览器对 `Secure` 的规矩是:**非 HTTPS 页面直接丢弃这种 Cookie**。
// 唯一例外是 `localhost` —— 浏览器把它当安全上下文,所以本机怎么点都正常。
//
// 后果:游戏方在自己机器上用 `http://192.168.0.18:3000` 访问,
// **登录接口返回 200 且会话已入库**,但 Cookie 被浏览器扔掉 ——
// 之后每个请求都是未登录,页面表现为「登录没反应 / 一直提示请先登录」。
// **同一份构建,我方 localhost 全绿、对方换个地址全废** —— 这正是「谁能发现」那类盲区:
// 本机验证天然覆盖不到它。
//
// ── 判据:**fail-closed** ────────────────────────────────────────────────────
// 只有**明确声明本站走明文 HTTP**(`APP_URL` 以 `http://` 开头)时才关掉 Secure。
// 站点地址没配、配错、或配成 https —— **一律保留 Secure**。
// 这样「运维忘了配」的后果是「联调不方便」,而不是「生产的会话票据在明文里裸奔」。
//
// 与 `next.config.mjs` 里 HSTS 的判据**故意不对称**:HSTS 是「声明了 https 才发」(opt-in),
// 这里是「声明了 http 才关」(opt-out)。两条都朝着**安全那一侧**兜底,不是笔误。
export function cookieSecure(): boolean {
  if (process.env.NODE_ENV !== 'production') return false; // 本地 dev 本来就是明文
  return !(process.env.APP_URL || '').startsWith('http://');
}
