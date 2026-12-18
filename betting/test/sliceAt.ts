import assert from 'node:assert/strict';

// 源码守卫的**按锚点取片段**,只有这一份。
//
// ── 为什么必须收成一个函数(2026-08-09 证伪实测)────────────────────────────
// 守卫里最常见的写法是「找到锚点 → 从这儿切一段 → 断言这段里没有 X」:
//
//     const i = src.indexOf('export async function foo');
//     const body = src.slice(i, src.indexOf('\n}', i));
//     assert.doesNotMatch(body, /bad/);
//
// 锚点一旦消失(改名、重排、加一行注释、跑一次 prettier),`indexOf` 返回 **-1**,
// 而 `slice(-1, x)` 在多数情况下切出**空串** —— 空串里当然不含 `bad`,
// **断言恒真,测试全绿**。守卫守的东西没了,却没有任何信号。
//
// 实测三处(全部当场证伪:改掉锚点后测试仍 100% 通过):
//   · `profileSummary`「打开抽屉只读缓存,绝不生成」—— 锚点里嵌着 4 空格缩进,
//     在 useEffect 里加一行注释就失效;
//   · `referralMilestoneSweep`「封禁只跳过这一轮」—— `applyReferralMilestones` 改个名就失效;
//   · `upstreamCatalogSync`「种子表不覆盖已同步的名称」—— upsert 的 `update:` 键重排就失效。
//
// **为什么正向断言不需要这道保护**:锚点没了切出空串,`assert.match(空串, /要有的东西/)`
// 会失败 → 测试红 → 有人会来看。**只有负向断言会静默变绿**,而负向断言恰恰是
// 「不许出现 X」这类最承重的红线。
//
// 判据(与纪律 ②′ 同源):**片段取不到就应该炸,而不是返回空串继续跑。**

/**
 * 从 `start` 锚点切到 `end` 锚点(不含 end);`end` 省略则切到文件末尾。
 *
 * 两个锚点**任一找不到都直接断言失败**,并说清是哪个守卫的哪个锚点丢了 ——
 * 这样重构改名时,红的是「锚点找不到」,而不是某条业务断言莫名其妙地绿着。
 *
 * @param label 出错时给人看的话:哪个守卫在找什么。别省,省了就得回来翻代码。
 */
export function regionFrom(src: string, start: string, end: string | null, label: string): string {
  const i = src.indexOf(start);
  assert.ok(i >= 0, `${label}:找不到起点锚点「${start.slice(0, 60)}」—— 守卫已失去目标,不是代码没问题`);
  if (end === null) return src.slice(i);
  const j = src.indexOf(end, i + start.length);
  assert.ok(j > i, `${label}:找不到终点锚点「${end.slice(0, 60)}」—— 守卫会切出错误范围`);
  return src.slice(i, j);
}

/**
 * 切出**一个**导出异步函数的函数体:从它的签名行到**下一个** `export async function`
 * (没有下一个就到文件末尾)。
 *
 * 为什么不能用 `regionFrom(src, start, null)` 代替:那会一路切到文件末尾,把后面所有
 * 函数都并进来 —— 对「这一段里不许出现 X」这类负向断言是致命的**两个方向都错**:
 * X 长在**别的**函数里会命中(假红),而把 X 从本函数挪到下一个函数照样不红(假绿)。
 *
 * 与 `regionFrom` 同一条判据:找不到起点直接断言失败;切出来太短也失败 ——
 * 「负向断言 + 空片段 = 恒真」是本文件存在的唯一理由。
 */
export function fnBody(src: string, name: string, label: string): string {
  const start = `export async function ${name}`;
  const i = src.indexOf(start);
  assert.ok(i >= 0,
    `${label}:在源码里找不到函数「${name}」—— 守卫已失去目标(改名了?),不是代码没问题`);
  const j = src.indexOf('\nexport async function ', i + start.length);
  const body = src.slice(i, j > i ? j : src.length);
  assert.ok(body.length > 200,
    `${label}:「${name}」只切出 ${body.length} 字,守卫会空转 —— 锚点或函数形态变了`);
  return body;
}

/**
 * 从 `src[openIdx]` 那个 `{` 开始,取**平衡花括号**内的内容(不含首尾花括号),
 * 并返回匹配到的那个 `}` 的下标。
 *
 * ── 为什么需要它(N4,2026-09-15 战役「三方游戏修复」T05 · D-267)────────────
 * 「记录点是否真的落在 `try{}` 块内部」这类判据,**不能**用 `assert.match(fn, /try \{[\s\S]*\}
 * catch \(e\) \{[\s\S]*console\.error\(/)` 这种全文正则 —— 它只检查这几个字符串**出现过**,
 * 不检查**出现的位置**:在 `try` 之前插一句会抛的代码,`try {...} catch...console.error(`
 * 这串文字原样还在,正则照样命中,而记录点其实早就不在这道 try 的保护范围里了
 * (2026-09-15 T01 关卡验收证伪时实撞)。要判"位置",就得真的按括号配对切出 try 块的边界,
 * 而不是找一个字符串锚点后 `\n  }` 硬切(那是同一份文件"标签平衡"那条教训的另一种写法)。
 */
export function braceBlock(src: string, openIdx: number): { body: string; closeIdx: number } {
  assert.equal(src[openIdx], '{', `braceBlock:下标 ${openIdx} 处不是 "{"`);
  let depth = 0;
  let i = openIdx;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  assert.ok(depth === 0, 'braceBlock:花括号不平衡,切到文件末尾都没有配对上');
  return { body: src.slice(openIdx + 1, i), closeIdx: i };
}
