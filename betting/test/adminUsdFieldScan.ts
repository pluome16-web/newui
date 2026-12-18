// 后台「`fmtUsd` 喂 `*Usd` 字段」这一类形态的**扫描器**(无 IO,纯字符串扫描)——
// `test/adminUsdFieldFormat.test.ts` 用它回答「这段源码里有没有这个误用」。
//
// T2·对账页白屏单修(2026-09)的根因:接口对本页所有 `*Usd` 字段统一发**美元小数串**
// (`fromMinorUnits` 的产物),而漂移明细三列(`balanceUsd`/`postingsSumUsd`/`diffUsd`)
// 被单独喂进了按**分**解析的 `fmtUsd`(`src/components/admin/usdFormat.ts`)——
// 非整数金额时 `BigInt(...)` 直接抛 `SyntaxError`,把整页炸白屏。
//
// 判据:字段名以 `Usd` 结尾(仓库既有命名口径,`*Cents` 才是分)又被喂给 `fmtUsd`,
// 一律判定为误用。纯字符串扫描,不依赖类型系统(类型标注为 `string` 时两边都成立,
// typecheck 本来就看不出来 —— 这正是本单要补的那道守卫)。
//
// 两种命中形态,守卫按 `test/adminUsdFieldFormat.test.ts` 的两组 fixture 证明两个方向都对:
// ① 列定义形态:`dataIndex: 'xxxUsd'` 与该列的 `render` 里出现 `fmtUsd(`(如本页此前的三列);
// ② 直接访问形态:`fmtUsd(a.b.xxxUsd)` / `fmtUsd(xxxUsd)` —— 参数本身就是以 Usd 结尾的属性/变量。

export interface UsdFieldMisuse {
  /** 1-based 行号,与编辑器对得上。 */
  line: number;
  /** 命中的字段名(如 `balanceUsd`)。 */
  field: string;
  /** 命中原文,截断到可读长度,便于断言消息定位。 */
  snippet: string;
}

function lineOf(src: string, index: number): number {
  return src.slice(0, index).split('\n').length;
}

/** 判据:字段名以 `Usd` 结尾,且不是 `xxxUsdCents` 这种复合(本仓库没有这种命名,留作保险)。 */
function looksLikeUsdField(name: string): boolean {
  return /Usd$/.test(name) && !/Cents$/.test(name);
}

export function findUsdFieldFmtUsdMisuse(src: string): UsdFieldMisuse[] {
  const out: UsdFieldMisuse[] = [];

  // ① 列定义形态:dataIndex 以 Usd 结尾,窗口内(到下一个 dataIndex 或 600 字符为止)
  // 出现 `fmtUsd(`。窗口按「下一个 dataIndex」截断,不会跨到相邻列。
  const dataIndexRe = /dataIndex:\s*'([A-Za-z0-9_]*Usd)'/g;
  let m: RegExpExecArray | null;
  while ((m = dataIndexRe.exec(src))) {
    const field = m[1];
    if (!looksLikeUsdField(field)) continue;
    const windowRaw = src.slice(m.index, m.index + 600);
    const nextDataIndex = windowRaw.indexOf('dataIndex:', 10);
    const win = nextDataIndex > 0 ? windowRaw.slice(0, nextDataIndex) : windowRaw;
    if (/fmtUsd\(/.test(win)) {
      out.push({ line: lineOf(src, m.index), field, snippet: win.trim().slice(0, 140) });
    }
  }

  // ② 直接访问形态:fmtUsd(expr) 且 expr 的最后一段(点号分隔)以 Usd 结尾。
  const directRe = /fmtUsd\(\s*([A-Za-z_][A-Za-z0-9_.]*)\s*[,)]/g;
  while ((m = directRe.exec(src))) {
    const expr = m[1];
    const last = expr.split('.').pop() ?? '';
    if (looksLikeUsdField(last)) {
      out.push({ line: lineOf(src, m.index), field: expr, snippet: m[0] });
    }
  }

  return out;
}
