import { isDomainError } from './domainError';
import { NextResponse } from 'next/server';
import { isDynamicUsageError } from 'next/dist/export/helpers/is-dynamic-usage-error';
import { isStaticGenBailoutError } from 'next/dist/client/components/static-generation-bailout';

// BigInt-safe JSON: serialize bigints as strings.
function replacer(_key: string, value: unknown) {
  return typeof value === 'bigint' ? value.toString() : value;
}

/**
 * 把一份服务端数据转成**与接口响应完全同形**的纯 JSON 值。
 *
 * ── 为什么必须有这个函数(2026-08-27)────────────────────────────────────────
 * 后台页正在从「客户端 useEffect 打接口」改成「服务端组件直出首屏」。两条路取的是
 * 同一份读侧数据,但**落到前端时形状不同**:
 *   · 接口那条路经过 `JSON.stringify(…, replacer)` —— BigInt 变字符串、Date 变 ISO 串;
 *   · 服务端直传 props 那条路**不经过任何序列化**,BigInt 会让 RSC 边界当场报错
 *     (React 根本不能序列化 BigInt),Date 则会以真的 Date 对象递过去,
 *     而前端类型是按 JSON 写的(`string`)。
 * 各写各的转换必然漂,而漂掉的形态是「首屏」和「翻页之后」长得不一样 ——
 * 两处代码单看都对。所以直传那条路**必须走同一个序列化器**,由构造保证同形。
 *
 * 代价是一次 stringify + parse。相对它省掉的那一整个网络往返,可以忽略。
 *
 * ⚠️ **返回类型必须跟着变**(`JsonSafe<T>`,不是 `T`)。第一版写的是 `T` ——
 * 运行时明明已经把 BigInt 转成了字符串,类型上却还说是 bigint,
 * 那是我自己造了一个类型谎言:调用方按 bigint 用它,typecheck 全绿,运行时当场炸。
 */
export type JsonSafe<T> =
  T extends bigint ? string
    : T extends Date ? string
      : T extends (infer U)[] ? JsonSafe<U>[]
        : T extends object ? { [K in keyof T]: JsonSafe<T[K]> }
          : T;

export function toJsonSafe<T>(data: T): JsonSafe<T> {
  return JSON.parse(JSON.stringify(data, replacer)) as JsonSafe<T>;
}

export function jsonOk(data: unknown, init?: ResponseInit) {
  const body = JSON.stringify({ ok: true, data }, replacer);
  return new NextResponse(body, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
}

export function jsonError(message: string, status = 400) {
  return new NextResponse(JSON.stringify({ ok: false, error: message }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * Next 借 `throw` 往外递的内部控制流信号 —— 不是这条请求出错了,是 Next 在跟它自己的外层说话。
 * 接住它就等于把话截断,所以 `handleError` 必须原样抛回去(2026-09-10)。
 *
 * ── 撞到的是哪一种 ─────────────────────────────────────────────────────────
 * `next build` 会试着静态预渲染每个路由处理器;处理器里一调 `cookies()`/`headers()`,
 * Next 就抛 `DynamicServerError`(消息「Dynamic server usage: …」)。原来它落进下面
 * 「未预期异常」那一档:每个读会话的接口在构建日志里刷一行红字,看起来像构建失败,
 * 真错误被淹在里面。功能上一直无害 —— Next 在抛之前已把 `revalidate` 置 0,这些路由
 * 照样是 ƒ(Dynamic);抛回去之后由 Next 构建侧自己的 `isDynamicUsageError` 认成
 * 「动态路由」,不打日志(`next/dist/export/routes/app-route.js`)。
 *
 * ── 同一个判据还挡住另外两种 ───────────────────────────────────────────────
 * · `redirect()` / `notFound()`:Next 在处理器外层把它们翻成跳转 / 404 响应
 *   (`app-route/helpers/resolve-handler-error.js`);被接住就会变成一个 500。
 *   今天 `src/app/api` 里没人调它们,这是给以后留的门。
 * · 声明了 `dynamic = 'error'` 的路由读了动态数据:Next 抛 `StaticGenBailoutError`
 *   让构建失败;被接住的话,「这个路由必须是静态的」那道闸就静默失效了。
 *
 * ── 为什么引 Next 自己的判定函数,不自己比 digest / 消息 ───────────────────
 * 判据是**类型**,不是消息内容(与下面四档同一条原则)。自己抄一份 digest 字符串,
 * Next 升级改了它就静默对不上 —— 表现是噪音回来、redirect 变 500,零报错;
 * 引 Next 的函数则跟着它的定义走,文件被挪走时是**构建当场失败**,会叫。
 * 两处都是 Next 14.2 的内部路径(没有公开导出,`unstable_rethrow` 要到 15 才有);
 * 升级时 `test/apiHandleError.test.ts` 会拿真的 `cookies()` / `redirect()` 产出的错误再验一遍。
 *
 * PPR 的 `postpone` 信号没列:本项目没开 PPR,路由处理器也走不到它。开 PPR 时回来补。
 */
function isNextControlFlow(e: unknown): boolean {
  return isDynamicUsageError(e) || isStaticGenBailoutError(e);
}

/**
 * 异常 → HTTP 响应(批六重写,2026-08-25 架构复评)。
 *
 * ── 改前是什么样 ──────────────────────────────────────────────────────────
 * **任何**异常都映射成 400,`e.message` 原样回给客户端,且**一行日志都不写**。
 * 两个后果:① 500 从来不出现 → 错误率监控恒绿,发现故障靠"下一个运营什么时候
 * 打开后台";② 数据库驱动的报错文本(带表名/列名,有时带参数值)直接进响应体。
 *
 * ── 改后的判据:**类型**,不是消息内容 ────────────────────────────────────
 * · `DomainError` 子类 = 我承诺这条消息写给玩家看 → 原样透出 + 它自己的状态码;
 * · 其余一切 = 内部异常 → **落日志** + 对外一句通用文案 + 500。
 *
 * 认证/授权那两条保留字符串判据:它们由 `adminScope`/`requireUser` 抛的是裸
 * `Error('UNAUTHENTICATED')`,是跨层的既有约定,不属于业务文案。
 *
 * **方向是安全的那一边**:新写的业务错误类忘了继承 `DomainError`,后果是
 * 玩家看到"服务器错误"而我们收到日志 —— 而不是内部细节泄漏出去。
 *
 * 排在这四档之前的还有一档:Next 自己的控制流信号,原样抛回(见 `isNextControlFlow`)。
 */
export function handleError(e: unknown) {
  if (isNextControlFlow(e)) throw e;
  const msg = e instanceof Error ? e.message : String(e);
  if (msg === 'UNAUTHENTICATED') return jsonError('请先登录', 401);
  if (msg === 'FORBIDDEN') return jsonError('无权限', 403);
  if (isDomainError(e)) return jsonError(e.message, e.status);

  // 内部异常:**这里是全站唯一会写服务端错误日志的地方**,别绕过它直接 jsonError。
  // 带上错误名与堆栈首行 —— 只有消息的话,同名报错分不出来自哪条路径。
  const name = e instanceof Error ? e.name : typeof e;
  const where = e instanceof Error && e.stack ? (e.stack.split('\n')[1] ?? '').trim() : '';
  console.error(`[api] 未预期异常 ${name}: ${msg}${where ? ` @ ${where}` : ''}`);
  return jsonError('服务器错误,请稍后重试', 500);
}
