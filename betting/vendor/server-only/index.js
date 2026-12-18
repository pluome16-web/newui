// `server-only` 的**空实现**,只服务于 Node 直跑(单测与 E2E)。
//
// ── 为什么需要它(2026-08-05 查出)────────────────────────────────────────
// npm 上的真包 `server-only` 的 main 会**无条件抛错**(「只能从 Server Component 引」),
// 它靠 `react-server` 这个 exports 条件才变成空实现。而 tsx / node 直跑时没有这个条件,
// 于是**凡是 import 链上有它的文件,整个在 import 阶段就中止** ——
// 实测 14 个单测文件 + **全部 E2E 脚本**都跑不起来。
//
// 更糟的是这件事**看不出来**:`npm test` 的汇总只报「fail N」,
// 而「这个文件一条断言都没跑」与「跑了 N 条断言红了」在输出里长得一模一样。
// 判据:**看 `# tests` 总数,不只看 `# fail`** —— 总数掉了就是有文件没跑起来。
//
// ── 为什么换掉它是安全的 ──────────────────────────────────────────────────
// **Next 不解析这个包。** 它自带一份 `next/dist/compiled/server-only`,并在 webpack
// 配置里按「打包层」做 alias(服务端层给真实现、客户端层直接报错)—— 见
// `node_modules/next/dist/build/webpack-config.js` 里那段
// 「Alias server-only and client-only to proper exports based on bundling layers」。
// 也就是说:**生产构建的客户端边界守卫一点没被削弱**,它从来就不看根目录这个包。
//
// 客户端边界另有一道更强的结构守卫:`test/clientBundleSafety.test.ts` 从每个
// `'use client'` 出发走遍引用闭包,命中 `node:` 或 `server-only` 就红,并给出完整引用链。
// 那道守卫比这个包的运行时抛错更早、也更说得清("A → B → C → 【node:crypto】")。
module.exports = {};
