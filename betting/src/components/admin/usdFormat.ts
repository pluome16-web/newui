// 后台金额格式**只有这一份来源**:表单值 / 句子里的文字 / 大字号看板三个字符串外壳
// (表格单元格外壳 `usdCell` 在 `index.tsx`,内部也调这里的 `fmtUsd`)。
// 别再写 `(cents/100).toFixed(2)` —— 那条路走的是浮点,大额会掉精度,而且不带千分位,
// 同一笔钱在表格里是 $12,345.60、在说明文字里是 $12345.60(2026-07-31 守卫抓出)。
//
// ── 为什么单独一个文件,而且一个 import 都没有(2026-09-14)──────────────────────
// `index.tsx` 那个出口连带导出 AdminTable / AdminQueryFilter,它们拽着 ProComponents ——
// 单测里加载一次约 11 秒。只要格式函数的地方(六合彩热力格)直接从这里取,就不必连带加载那一整套。
// 页面照旧从 `@/components/admin` 取,那边原样再导出。与 `adminTime.tsx` 同一个做法;
// `test/lotteryExposureHeat.test.ts` 钉着本文件不许 import 任何东西。

function splitCents(cents: string | number | bigint): { neg: boolean; whole: bigint; frac: string } {
  const n = BigInt(cents);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  return { neg, whole: abs / 100n, frac: String(abs % 100n).padStart(2, '0') };
}

/** 表单输入用:`1234.56`(无符号无千分位,能直接回填进 Input)。 */
export function centsToAmount(cents: string | number | bigint): string {
  const { neg, whole, frac } = splitCents(cents);
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** 句子里用:`$12,345.60`,与表格单元格数字完全一致。 */
export function fmtUsd(cents: string | number | bigint | null | undefined, dash = '—'): string {
  if (cents === null || cents === undefined) return dash;
  const { neg, whole, frac } = splitCents(cents);
  return `${neg ? '-' : ''}$${whole.toLocaleString()}.${frac}`;
}

/**
 * 大字号看板用:`$12,346`(**四舍五入到元,不是截断**)。
 *
 * 概览页的今日格是 25px 的大数,后面还要跟一个「· 12 笔」——
 * 带上分位就放不下,实机(2026-08-11)是「$2,250.00 ·」换行、「3 笔」掉到第二行,
 * 一格里的元素数量随金额长短变,整排卡片的行高就参差了(admin-design 那条)。
 * 精确到分的地方(表格、句子、悬停浮窗)照旧用 `fmtUsd`。
 */
export function fmtUsdWhole(cents: string | number | bigint | null | undefined, dash = '—'): string {
  if (cents === null || cents === undefined) return dash;
  const n = BigInt(cents);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const dollars = (abs + 50n) / 100n; // 四舍五入,不是向下取整
  return `${neg ? '-' : ''}$${dollars.toLocaleString()}`;
}
