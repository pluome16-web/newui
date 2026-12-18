/**
 * 降级登记表的**产出语料**:把每个谓词喂一组摘要真跑,收集它能说出的每一句话。
 *
 * 为什么不 grep 源码行(纪律 ②ˣ):降级文案有一半不在这个文件里 —— 六合彩的补救动作从
 * `lotteryDrawActions` 生成、拨测那两条从 `providerProbeSpec` 生成、首例错误是运行期拼上去的。
 * 源码行里有没有星号,证明不了页面上那句话里有没有星号。
 *
 * 喂法分两层,取并集:
 * · **统一口味**:所有字段同一个值(全 1 / 全大数 / 全字符串 / 全嵌套对象 / 对象数组…)——
 *   走得到「几个字段一起成立」的分支(如「全部查询失败」要 scanned 与 errors 同时非零且相等);
 * · **单点口味**:只有一个字段有值、其余全空 —— 走得到「前面的分支先 return 了」的后半截
 *   (目录同步那条一路 `if (…) return`,统一口味永远停在第一句)。
 * 读到的字段路径由 Proxy 观测出来,反复喂到不再出现新路径为止(分支里才读的字段第一轮看不见)。
 *
 * **这个枚举器自己会不会漏分支,由 `sourceFragments` 用另一种原理核**:把源码里每一段
 * 中文字面量切出来,要求每一段都出现在语料里。两者不同源(一个真跑、一个解析字面量),
 * 漏了分支的形态是「某段字面量在语料里找不到」,当场红,而不是那句话里的星号被静默放过。
 */

type Pred = (summary: unknown) => string | null;
type Getter = (path: string, mk: (prefix: string) => unknown) => unknown;

const ISO = '2026-09-13T00:00:00.000Z';
/** 判别值要列全:`level === 'critical'`、`lastErrorKind === 'ourRequest'` 这类,不喂这个词就走不进去。 */
const SCALARS: readonly unknown[] = [1, 1_000_000, 'x', 'critical', 'warn', 'ourRequest', ISO, true, [1, 2]];

function runOnce(pred: Pred, get: Getter, seen: Set<string>, out: Set<string>): void {
  const mk = (prefix: string): unknown => new Proxy({}, {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      const path = prefix ? `${prefix}.${prop}` : prop;
      seen.add(path);
      return get(path, mk);
    },
  });
  try {
    const r = pred(mk(''));
    if (typeof r === 'string') out.add(r);
  } catch { /* 谓词对某种口味抛错不算产出;抛之前读到的路径已经记下 */ }
}

/** 一个谓词能说出的全部句子(去重)。 */
export function corpusOf(pred: Pred): string[] {
  const seen = new Set<string>();
  const out = new Set<string>();
  const uniform: Getter[] = [
    ...SCALARS.map((v): Getter => () => v),
    (p, mk) => mk(p),
    // 对象数组(`tables: [{ table, gb }]` 那种):顶层给数组、里面的叶子给大数
    (p, mk) => (p.includes('.') ? 1_000_000 : [mk(p)]),
    // 顶层是对象、里面的叶子是数 / 字符串(`reconcile.theirsOnly` 与 `reconcile.error` 要分开走)
    (p, mk) => (p.includes('.') ? 1 : mk(p)),
    (p, mk) => (p.includes('.') ? 'x' : mk(p)),
  ];
  /** 只有 `targets` 里的路径有值,祖先给对象,其余全空。 */
  const only = (assign: Map<string, unknown>): Getter => (path, mk) => {
    if (assign.has(path)) {
      const v = assign.get(path);
      return v === 'OBJ' ? mk(path) : v;
    }
    return [...assign.keys()].some((t) => t.startsWith(`${path}.`)) ? mk(path) : undefined;
  };
  let before = -1;
  for (let round = 0; round < 8 && seen.size !== before; round++) {
    before = seen.size;
    for (const g of uniform) runOnce(pred, g, seen, out);
    const paths = [...seen];
    for (const target of paths) {
      for (const v of [...SCALARS, 'OBJ']) runOnce(pred, only(new Map([[target, v]])), seen, out);
    }
    // 两个字段同时有值、一个是数一个是字符串:「有 N 期失败 + 首例错误」这类要两件事一起成立的句子。
    // 数 + 布尔(T05,2026-09-18):「N 期滞留 + 本轮预算是否用尽」—— 布尔判别值(`=== true`)
    // 只有真的喂 true 才走得进去,喂 1 / 'x' 永远落在另一支(与 SCALARS 那条「判别值要列全」同一件事)。
    for (let a = 0; a < paths.length; a++) {
      for (let b = a + 1; b < paths.length; b++) {
        for (const [va, vb] of [[1, 'x'], ['x', 1], [1, 1], ['x', 'x'], [1, true], [true, 1]] as const) {
          runOnce(pred, only(new Map<string, unknown>([[paths[a], va], [paths[b], vb]])), seen, out);
        }
      }
    }
  }
  return [...out].sort();
}

/** 页面上会被当成 markdown 原样显示的记号:加粗星号、代码反引号。 */
export const MARKDOWN = /\*\*|`/;

/**
 * 源码里的字符串字面量内容(单引号 / 双引号 / 模板串按 `${}` 切段),**跳过注释**。
 * 只做这件事:给「枚举器有没有走遍分支」提供一份不同源的对照。
 */
export function stringChunks(src: string): string[] {
  const chunks: string[] = [];
  let i = 0;
  // 模板串嵌套:栈里记「这一层 `${` 打开时的花括号深度」
  const tplStack: number[] = [];
  let brace = 0;
  const readQuoted = (q: string) => {
    let buf = '';
    i++;
    while (i < src.length && src[i] !== q) {
      if (src[i] === '\\') { buf += src[i + 1] ?? ''; i += 2; continue; }
      buf += src[i++];
    }
    i++;
    chunks.push(buf);
  };
  const readTemplate = () => {
    // 调用时 i 指向 ` 或者 `}`(从 ${} 回来)之后的第一个字符
    let buf = '';
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { buf += src[i + 1] ?? ''; i += 2; continue; }
      if (c === '`') { i++; chunks.push(buf); return; }
      if (c === '$' && src[i + 1] === '{') { chunks.push(buf); i += 2; tplStack.push(brace); brace++; return; }
      buf += c; i++;
    }
  };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (c === "'" || c === '"') { readQuoted(c); continue; }
    if (c === '`') { i++; readTemplate(); continue; }
    if (c === '{') { brace++; i++; continue; }
    if (c === '}') {
      brace--;
      i++;
      if (tplStack.length && tplStack[tplStack.length - 1] === brace) { tplStack.pop(); readTemplate(); }
      continue;
    }
    i++;
  }
  return chunks;
}

/** 字面量里「像一句给人看的话」的那些段:含至少 4 个汉字。 */
export function sourceFragments(src: string): string[] {
  return [...new Set(
    stringChunks(src).map((s) => s.trim()).filter((s) => (s.match(/[一-鿿]/g) ?? []).length >= 4),
  )];
}
