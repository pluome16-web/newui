// 规范化 JSON 序列化 —— **零依赖叶子模块**(除类型外什么都不引)。
//
// 2026-08-08 从 `stableJson.ts` 拆出来,原文一字未改。拆的理由只有一个:
// `stableJson` 顶部要引 node 的 crypto 模块,而**客户端组件引不了
// `node:` 内置模块**(引了 typecheck 与单测全绿、只有真构建会红,那是一次生产停机的教训)。
// 活动模板的反解要在浏览器里做「反解 → 重建 → 比对」的等价校验,必须用得上这份序列化。
//
// **全站仍然只有这一份实现**:`stableJson` 从这里再导出,既有 import 路径不受影响。
// 两份稳定序列化必然漂移,且漂移是静默的 —— 两边算出不同结果时不报错,只是
// 去重键对不上、内容指纹比不中。

/** 规范化 JSON:对象键排序、递归。同一份语义必须得到同一个字符串。 */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

/**
 * 比较两份数据在**存库之后**是否等价。
 *
 * 先过一遍 `JSON.parse(JSON.stringify(x))` 再规范化 —— 这一步不是多余的:
 * 代码里构造的对象常带 `key: undefined`(如 `capCents: p.capUsd ? … : undefined`),
 * 而 jsonb 存出来的那份**根本没有这个键**。不先抹平的话,两份语义完全相同的配置
 * 会被判成不等,而调用方(模板反解的等价校验)会因此把一条本可读的配置判成"读不了"。
 */
export function sameAfterJson(a: unknown, b: unknown): boolean {
  return canonicalJson(JSON.parse(JSON.stringify(a ?? null)))
    === canonicalJson(JSON.parse(JSON.stringify(b ?? null)));
}
