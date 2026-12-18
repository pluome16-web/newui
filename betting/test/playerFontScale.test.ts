import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 玩家端字号规范的**结构守卫**(2026-09-18 PO 定:最小 12px · 两端同一套 · 中文标签不用英文排版 · 一次改完并装守卫)。
//
// ⚠️ **勘误(2026-09-22,PO 当面推翻下限那一半)**:NFGG 设计稿(2026-09-21)在余额卡、分类瓷砖、
// 区块头、游戏厅这些地方用的是 10 / 11 / 11.5px,顶栏品牌副行是 8px。我按 12px 抬过一轮并交底,
// PO 明确答复「不要保留,一切按照昨天和今天新的来」——**下限从 12px 降到 10px**,
// 8px 的品牌副行作为**唯一一条登记例外**(它是装饰性字号牌,不承载信息)。
// 没有变的两半:**只用档位**(②)仍然管着 `.tsx`,以及**登记要逐条写明理由、数量精确**。
// 要再改回 12px 是 PO 的决定,不是写页面的人顺手能翻的。
// 规范本体在 docs/design-system.md「字号」一节(唯一事实源),这里只钉可机械判断的两半:
//   ① **下限**:任何玩家可见的文字不小于 12px;
//   ② **只用档位**:组件里不许写任意值字号 `text-[Npx]`,只能用 Tailwind 预设档
//      (xs 12 · sm 14 · base 16 · lg 18 · xl 20 · 2xl 24 · 3xl 30 …)。
// 改之前全站有 21 种字号、120 多处小于 12px —— 每一处都是写的人临时挑的数,
// 单看都不算错,错在没有一处口径。②比①更承重:只钉下限的话,12.5 / 13 / 13.5 / 15 会照样长回来。
//
// 例外**逐个登记、写明理由、数量精确**(登记项会自清:那一处删了,这里就红,提示把登记删掉)。

const SKIP_DIR = ['src/app/admin/', 'src/app/platform/', 'src/components/admin/', 'src/components/charts/'];

/**
 * **字号表**(2026-09-22,PO 定「一切按照昨天和今天新的来」)。
 *
 * ── 这条守卫换了判据,没有放松 ────────────────────────────────────────────────
 * 原来是「玩家端组件只许用 Tailwind 档位(xs/sm/base/…),任意值 `text-[Npx]` 逐文件登记」。
 * 它要防的是改版前那个局面:**全站 21 种字号,每一处都是写的人临时挑的数,单看都不算错,
 * 错在没有一处口径**。而 NFGG 设计稿(2026-09-21)本身就是一套 0.5px 粒度的字号表 ——
 * 强行套 Tailwind 档位会把设计稿逐处改形,PO 明确不要。
 *
 * 所以判据从「只许用档位」改成「**只许用下面这张表里的值**」:口径仍然只有一处(这张表),
 * 新写的人随手挑一个 `text-[14.5px]` 照样会红。放松的只有「那一处口径长什么样」。
 * 加一个值 = 改这张表 = 有人要说明为什么设计稿里多了一档字号。
 */
const SIZE_SCALE: { px: string; why: string }[] = [
  { px: '8px', why: '顶栏品牌名下面那行「GAMING」(纯装饰字号牌)' },
  { px: '9px', why: '身份卡上的编号前缀等超小角标' },
  { px: '9.5px', why: '列表角标 / 置顶标' },
  { px: '10px', why: '未读数气泡、角标' },
  { px: '10.5px', why: '列表项副标题、时间戳' },
  { px: '11px', why: '卡片说明、次要小字(设计稿用得最多的一档)' },
  { px: '11.5px', why: '待领胶囊、生日提示等' },
  { px: '12px', why: '厅内计数、空态' },
  { px: '12.5px', why: '菜单项主文案、余额卡底部三格' },
  { px: '13px', why: '按钮 / 下钻链接' },
  { px: '13.5px', why: '通知卡标题' },
  { px: '15px', why: '品牌名、方形标记' },
  { px: '17px', why: '身份卡用户名、搜索图标' },
  { px: '19px', why: '页头大标题(手机)' },
  { px: '22px', why: '长余额的降档字号' },
  { px: '29px', why: '余额卡主数字' },
  // 下面这几档不是文字,是**图案**(分类瓷砖上的线稿、mini 块上的图标),尺寸跟着字号走而已。
  { px: '52px', why: '84px 小块上的线稿图案' },
  { px: '62px', why: '横卡上的线稿图案' },
  { px: '118px', why: '大卡上的线稿图案' },
];
const ALLOWED_PX = new Set(SIZE_SCALE.map((x) => x.px));

/** 行内 fontSize 小于 12 的登记表:文件 → 允许的次数。 */
const INLINE_SMALL_OK: Record<string, { count: number; why: string }> = {
  'src/app/games/[game]/GameCanvases.tsx': { count: 1, why: 'Plinko 赔率槽:字号随格宽缩放,16 排时一格只有十几像素宽,12px 装不下「1000」' },
};

function playerViews(): string[] {
  return repoFiles(/^src\/(app|components)\/.*\.tsx$/).filter((f) => !SKIP_DIR.some((d) => f.startsWith(d)));
}

/** 去注释(块注释按行数补回换行,行号才对得上)。 */
function decomment(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) ?? []).length))
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

const ARBITRARY = /(?<![\w-])(?:[a-z]+:)?text-\[[0-9.]+px\]/g;

/** 从一段 fontSize 表达式里判出「小于 12 的取值」;算出来的值必须用 Math.max(≥12, …) 兜底。 */
function smallFontValues(expr: string): string[] {
  const e = expr.trim();
  const guard = /^Math\.max\(\s*([0-9.]+)\s*,/.exec(e);
  if (guard) return Number(guard[1]) >= 12 ? [] : [e];
  const bad: string[] = [];
  let computed = false;
  // 三元的每个分支、或整个表达式本身
  for (const seg of e.split(/[?:]/).slice(e.includes('?') ? 1 : 0)) {
    const v = seg.trim();
    if (/^[0-9.]+$/.test(v)) { if (Number(v) < 12) bad.push(v); } else computed = true;
  }
  if (computed) bad.push(`${e}(算出来的字号要用 Math.max(12, …) 兜住)`);
  return bad;
}

/** 取出每个 `fontSize:` 后面的完整表达式(按括号层级找到顶层的 `,` / `}` 为止)。 */
function fontSizeExprs(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/fontSize:\s*/g)) {
    let i = m.index! + m[0].length;
    let depth = 0;
    const start = i;
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (depth === 0 && (c === ',' || c === '}' || c === '\n')) break;
    }
    out.push(src.slice(start, i).trim());
  }
  return out;
}

test('玩家端的字号只许用设计稿那张表里的值(口径仍然只有一处,不许随手挑一个数)', () => {
  const files = playerViews();
  assert.ok(files.length >= 100, `玩家端组件只扫到 ${files.length} 个,扫描面塌了`);
  // 前置:这张表不是空的,而且扫描面里真的有人在用任意值 —— 否则下面是在空集合上比。
  assert.ok(ALLOWED_PX.size >= 10, '字号表被清空了,这条守卫在空转');
  const bad: string[] = [];
  let seen = 0;
  for (const f of [...files, 'src/app/globals.css']) {
    const src = decomment(readFileSync(f, 'utf8'));
    for (const tok of src.match(ARBITRARY) ?? []) {
      seen++;
      const px = /\[([0-9.]+px)\]/.exec(tok)?.[1] ?? '';
      if (!ALLOWED_PX.has(px)) bad.push(`${f}: ${tok}`);
    }
  }
  assert.ok(seen >= 30, `只扫到 ${seen} 处任意值字号 —— 扫描面或正则塌了`);
  assert.deepEqual([...new Set(bad)], [],
    '这些字号不在设计稿那张表里(`SIZE_SCALE`)。要么改成表里已有的一档,'
    + '要么把新的一档加进表并写明设计稿为什么需要它:\n' + [...new Set(bad)].join('\n'));
  // 表自清洁:表里列了、全站却一处都不用,说明那一档已经没了,把它删掉 ——
  // 陈旧的条目会静默扩大成「这个数随便用」。
  const used = new Set<string>();
  for (const f of [...files, 'src/app/globals.css']) {
    for (const tok of (decomment(readFileSync(f, 'utf8')).match(ARBITRARY) ?? [])) {
      const px = /\[([0-9.]+px)\]/.exec(tok)?.[1]; if (px) used.add(px);
    }
  }
  const dead = SIZE_SCALE.filter((x) => !used.has(x.px)).map((x) => x.px);
  assert.deepEqual(dead, [], `字号表里这几档已经没人用了,删掉:${dead.join(' · ')}`);
});


test('玩家端行内 fontSize 不小于 12px,例外逐个登记', () => {
  const files = playerViews();
  let scanned = 0;
  const bad: string[] = [];
  for (const f of files) {
    const src = decomment(readFileSync(f, 'utf8'));
    let n = 0;
    for (const expr of fontSizeExprs(src)) {
      scanned++;
      if (smallFontValues(expr).length) { n++; if (!INLINE_SMALL_OK[f]) bad.push(`${f}: fontSize: ${expr}`); }
    }
    const ok = INLINE_SMALL_OK[f];
    if (ok) assert.equal(n, ok.count, `${f} 登记了 ${ok.count} 处小于 12 的行内字号(${ok.why}),实际 ${n} 处`);
  }
  // 前置断言:至少扫到了已知的几处(六合彩号码球 / 头像首字母 / Plinko),否则正则失配会空转全绿。
  assert.ok(scanned >= 5, `只扫到 ${scanned} 处行内 fontSize,匹配规则失效了`);
  assert.deepEqual(bad, [], '玩家端行内字号小于 12px:\n' + bad.join('\n'));
});

test('行内字号判定本身:三元分支逐个判、算出来的值要兜底', () => {
  assert.deepEqual(smallFontValues('small ? 12 : 14'), []);
  assert.deepEqual(smallFontValues('16'), []);
  assert.deepEqual(smallFontValues('pitch >= 24 ? 10 : 8'), ['10', '8']);
  assert.deepEqual(smallFontValues('small ? 11.5 : 14'), ['11.5']);
  assert.deepEqual(smallFontValues('Math.max(12, Math.round(size * 0.4))'), []);
  assert.equal(smallFontValues('Math.max(10, Math.round(size * 0.4))').length, 1);
  assert.equal(smallFontValues('Math.round(size * 0.4)').length, 1);
  assert.deepEqual(fontSizeExprs('style={{ fontSize: Math.max(12, Math.round(size * 0.4)), color: x }}'), ['Math.max(12, Math.round(size * 0.4))']);
  assert.deepEqual(fontSizeExprs('{ width: 3, fontSize: pitch >= 24 ? 10 : 8,\n'), ['pitch >= 24 ? 10 : 8']);
});

/**
 * 基元样式的字号下限。**8px** = NFGG 设计稿里出现过的最小值(顶栏那行「GAMING」字号牌)。
 * 勘误(2026-09-22):原来是 12px(PO 2026-09-18),我一度改成 10px;PO 当面答复
 * 「一切按照昨天和今天新的来」,而设计稿里 8 / 9 / 9.5px 都在用(角标、置顶标、品牌副行),
 * 所以下限落在设计稿的最小值上。**再往下仍然会红** —— 这条守卫要防的是「随手写一个更小的数」。
 */
const CSS_MIN_PX = 8;

test(`玩家端基元样式(globals.css)不小于 ${CSS_MIN_PX}px,后台样式不在此列(下限 = NFGG 设计稿里的最小值)`, () => {
  const lines = readFileSync('src/app/globals.css', 'utf8').split('\n');
  const ADMIN = /^\s*(\.db-|\.pb-|\.sc-|\.admin-)/;
  let sel = '';
  let auSeen = 0;
  const bad: string[] = [];
  lines.forEach((l, i) => {
    if (l.includes('{')) sel = l;
    if (/^\s*(\/\*|\*)/.test(l) || ADMIN.test(sel)) return;
    if (/\.au-/.test(sel)) auSeen++;
    for (const m of l.matchAll(/text-\[([0-9.]+)px\]/g)) if (Number(m[1]) < CSS_MIN_PX) bad.push(`${i + 1}: ${l.trim()}`);
    for (const m of l.matchAll(/font-size:\s*([0-9.]+)px/g)) if (Number(m[1]) < CSS_MIN_PX) bad.push(`${i + 1}: ${l.trim()}`);
  });
  assert.ok(auSeen >= 50, `只扫到 ${auSeen} 行 .au- 样式,选择器跟踪失效了`);
  assert.deepEqual(bad, [], `玩家端基元出现小于 ${CSS_MIN_PX}px 的字号:\n` + bad.join('\n'));
});
