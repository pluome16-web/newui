// 生成客户端一次性使用的随机标识(幂等键 / 操作锚)—— **全站唯一出口**
// (与 clipboard.ts 同一处理:见该文件顶部注释)。
//
// 为什么不能直接 `crypto.randomUUID()`:它**只在安全来源(https / localhost)存在**。
// 演示环境走 `http://`(见 operations.md「局域网联调」),那里 `crypto.randomUUID` 是
// undefined,调用当场抛 TypeError —— 玩家端提现表单在 `useEffect` 里直接调它生成幂等键,
// 一进页面就整页崩(2026-09-15 演示环境实撞:点「取款」直接 "Application error",
// 本机 localhost 算安全来源,开发时复现不了)。后台两处生成 `opRef` 同一个病。
//
// 消费方(zod schema)只把它当任意足够长的字符串比较,不校验 UUID 格式,所以退路
// 不必伪造 UUID 形状 —— 拼时间戳 + 两段随机数即可,足够避免同一毫秒内的碰撞。
export function randomId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
