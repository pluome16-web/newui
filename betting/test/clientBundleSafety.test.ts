import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { repoFiles } from './scanFiles';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// 客户端组件的**打包面**守卫(2026-08-05,一次失败的部署换来的)。
//
// 那次的形态:圈人合流要让站内信的控件引用营销那份条件字段白名单,我直接
// `import { CONDITION_FIELDS } from './promoRules'` —— 而 `promoRules` 的依赖链上有
// `stableJson` → `node:crypto`。浏览器打不进 `node:` 内置模块,`next build` 直接失败。
//
// **`npm run typecheck` 绿 · 866 条单测绿 · 只有真构建会红。** 代价是生产站点停机:
// deploy 脚本先停实例再构建,构建炸了就什么都起不来(它的设计是对的 —— 不会拿半成品去起服务)。
//
// 判据不能是「别引 promoRules」这种记名字的规则(下一次换个模块就漏)。
// 判据是**结构**:从每个 `'use client'` 文件出发,沿 import 走遍 src/ 内部,
// 整条闭包里不许出现 `node:` 内置模块,也不许出现 `server-only`。
//
// **反方向同样要守,而且后果更糟。** 服务端组件引 antd(或后台基元桶)——
// 规范文件里记着「antd 组件经 barrel import 进 RSC 会**运行时**炸,
// 且 typecheck / build 都不报,只有打开页面才 500」(PageTitle 教训)。
// 也就是说:这一半连真构建都拦不住,是**部署完之后运营点开页面才发现**。
// 当前零命中 —— 但零命中不等于装了守卫:今天 40 个后台服务端页写对了,
// 第 41 个没人拦。遍历机器已经有了,反方向只是换一组「不许出现的东西」。

/** 只跟到项目内部的模块;第三方包由 Next 自己处理(它们有 browser 字段/polyfill)。 */
function resolveLocal(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(ROOT, 'src', spec.slice(2));
  else if (spec.startsWith('./') || spec.startsWith('../')) base = resolve(dirname(join(ROOT, fromFile)), spec);
  else return null;
  for (const ext of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const p = `${base}${ext}`;
    if (existsSync(p)) return p.slice(ROOT.length + 1);
  }
  return existsSync(base) ? base.slice(ROOT.length + 1) : null;
}

/** 去掉行注释与块注释 —— **注释里引用一句 import 语句不是 import**。
 *
 *  2026-08-08 实撞:一个零依赖叶子模块的文件头注释里写了「`stableJson` 顶部
 *  `import … from 'node:crypto'`」来解释自己为什么要独立存在,而这道守卫把那行
 *  当成了真依赖,红在一个**完全正确**的模块上,报出的引用链还指着一个不存在的边。
 *  纪律 ②ʸ 的同一形态:扫描器分不出「主张」和「对主张的引用」。
 *  **红在正确代码上的守卫最终会被人关掉**,和没有守卫是一回事。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** 取一个文件里所有 `from '...'`(含 `export … from`)与 `import '...'` 的模块说明符。 */
function specsOf(src: string): string[] {
  const out: string[] = [];
  for (const m of stripComments(src).matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  return out;
}

// **正控:注释过滤不许把真代码一起吃掉**(先例:`siteMeta` 那次的豁免正控)。
// 只加过滤不加这条的话,过滤写宽一位就会让整道守卫静默失效 —— 而它防的是一次生产停机。
test('注释过滤只吃注释:真 import 一个都不许少', () => {
  const sample = [
    "// import { a } from 'fake-in-line-comment';",
    "/* import { b } from 'fake-in-block-comment'; */",
    "import { c } from './real-one';",
    "export { d } from './real-two';",
    "import './real-three';",
  ].join('\n');
  assert.deepEqual(specsOf(sample), ['./real-one', './real-two', './real-three']);
});

// 扫描面用共享取法。**这一条是 2026-08-05 补的,补之前它有个大洞**:
// 原来按 `git ls-files` 取,而**新加的文件在 add 之前不在这个集合里** ——
// 也就是说这道「一次生产停机换来的」打包面守卫,对每一批新代码都是瞎的,
// 恰恰在最需要它的时候。前置断言当时也没喊,因为存量文件把数量撑住了。
const FILES = repoFiles(/^src\/.+\.tsx?$/);

/** `'use client'` 必须在文件**开头**(Next 的要求),所以只看前几行。 */
const CLIENT_FILES = FILES.filter((f) => /^\s*(['"])use client\1/.test(read(f).trimStart()));

test('前置断言:扫描面还在(扫不到东西的「绿」没有意义)', () => {
  assert.ok(FILES.length > 200, `只扫到 ${FILES.length} 个源文件 —— git ls-files 过滤式大概烂了`);
  assert.ok(CLIENT_FILES.length > 20, `只找到 ${CLIENT_FILES.length} 个客户端组件 —— 'use client' 匹配式大概烂了`);
});

/**
 * 从若干入口出发走遍 src/ 内部的引用闭包,命中 `forbidden` 即记一条**完整引用链**。
 *
 * 报错要说清「谁 → 谁 → 炸在哪」—— 否则拿到一个孤零零的模块名,还得自己回去翻依赖链。
 * 两个方向共用这台机器:换的只是入口集合、「不许出现的东西」与**边界**。
 */
function walk(
  entries: string[],
  forbidden: (spec: string) => boolean,
  /** 走到这种文件就**不再往下**(边界之外的规则不一样)。 */
  stopAt: (file: string) => boolean = () => false,
) {
  const bad: string[] = [];
  let visited = 0;
  for (const entry of entries) {
    const seen = new Map<string, string[]>([[entry, [entry]]]);
    const queue = [entry];
    while (queue.length) {
      const cur = queue.shift()!;
      const path = seen.get(cur)!;
      visited++;
      for (const spec of specsOf(read(cur))) {
        if (forbidden(spec)) { bad.push(`${path.join(' → ')} → 【${spec}】`); continue; }
        const next = resolveLocal(cur, spec);
        if (!next || seen.has(next)) continue;
        seen.set(next, [...path, next]);
        if (!stopAt(next)) queue.push(next); // 记下但不再展开
      }
    }
  }
  return { bad, visited };
}

/** 后台的服务端组件(没写 `'use client'` 的那些)。 */
const SERVER_ADMIN = FILES.filter((f) => /^src\/app\/admin\/.+\.tsx$/.test(f) && !CLIENT_FILES.includes(f));

test('**服务端组件不许拽进 antd** —— 这一半连真构建都不拦,打开页面才 500', () => {
  // 前置断言:一个都没扫到 = 过滤式烂了,而它会**静默通过**
  assert.ok(SERVER_ADMIN.length >= 20,
    `只找到 ${SERVER_ADMIN.length} 个后台服务端组件 —— 过滤式大概烂了,这时的「绿」没有意义`);

  // **走到 `'use client'` 就停**:边界之外是浏览器端,那里用 antd 完全正当。
  // 第一版没有这道边界,守卫红在了一条**完全正确**的链上
  //(`analytics/page.tsx → AnalyticsClient.tsx → antd` —— 服务端页渲染一个客户端组件,
  // 这正是规范要求的写法)。**红在正确的代码上比不扫更糟**:它会被人关掉。
  const { bad, visited } = walk(
    SERVER_ADMIN,
    (s) => s === 'antd' || s.startsWith('antd/') || s === '@/components/admin',
    (f) => CLIENT_FILES.includes(f),
  );
  assert.ok(visited > SERVER_ADMIN.length, `依赖图没走开(只访问了 ${visited} 个节点)`);
  assert.deepEqual(bad, [],
    'RSC(服务端组件)里出现了 antd —— **typecheck 与 next build 都不会报**,'
    + '部署完之后运营点开那一页才 500(规范文件里的 PageTitle 教训):\n  '
    + bad.join('\n  ')
    + '\n修法:把用到 antd 的那段抽成带 `use client` 的组件,页面只取数并渲染它。');
});

test('**客户端组件的 import 闭包里不许有服务端专属模块** —— 这一类只有真构建会红', () => {
  const { bad, visited } = walk(CLIENT_FILES, (s) => s.startsWith('node:') || s === 'server-only');
  assert.ok(visited > CLIENT_FILES.length, `依赖图没走开(只访问了 ${visited} 个节点)—— 解析式大概失效了`);
  assert.deepEqual(bad, [],
    '客户端组件拽进了服务端专属模块,next build 会直接失败(而 typecheck 与单测全绿):\n  '
    + bad.join('\n  ')
    + '\n修法不是「别引那个文件」,是把要共用的纯常量/纯函数搬进零依赖叶子模块'
    + '(先例:`promoFields.ts` 从 `promoRules.ts` 里搬出条件字段白名单)');
});

test('圈人维度清单落在**零依赖叶子模块**上(它要被客户端组件引用)', () => {
  const leaf = read('src/lib/promoFields.ts');
  const specs = specsOf(leaf).filter((s) => !s.startsWith('node:') || true);
  assert.deepEqual(specs, [], `promoFields.ts 又有 import 了:${specs.join(', ')} —— 它必须保持零依赖`);
  assert.match(leaf, /export const CONDITION_FIELDS/, '条件字段白名单不在叶子模块里了');
  // 单一事实源:promoRules 必须从叶子模块取,不许自己再写一份
  const rules = read('src/lib/promoRules.ts');
  assert.match(rules, /from '\.\/promoFields'/, 'promoRules 没从叶子模块取白名单 —— 两份必然漂');
  assert.doesNotMatch(rules, /export const CONDITION_FIELDS/, 'promoRules 里又出现了一份白名单');
});

// ── 部署前置闸(纪律 ②⁗:守卫写对了,接错地方故障形态一模一样)──────────────
//
// 上面两条守卫只在有人跑 `npm test` 时才起作用。真正让它们在**部署这条路径上**
// 承重的,是 `deploy.mjs` 把检查放在「停实例」**之前** —— 顺序一旦被挪到后面,
// 守卫照样绿,而一次失败的构建仍然会让线上停机。所以顺序本身要被钉住。

test('**部署脚本必须先验再停** —— 顺序挪了,守卫全绿而线上照样会停机', () => {
  const src = read('scripts/deploy.mjs');
  const check = src.indexOf("step('前置检查");
  const stop = src.indexOf("step('停止本机 next 实例')");
  const build = src.indexOf("step('构建");
  assert.ok(check > 0, 'deploy.mjs 里没有前置检查 —— 构建失败会先把实例停掉再发现');
  assert.ok(stop > 0 && build > 0, '守卫扫错了:没找到停机/构建那两步');
  assert.ok(check < stop, '前置检查跑在停实例**之后** —— 那就白装了,失败时线上已经停了');
  assert.ok(stop < build, '停 → 建 的顺序被改了 —— 运行中的实例会读到被换掉的 .next(2026-07-25 白屏事故)');

  // 检查内容:typecheck 与单测都要跑。少任何一个,对应那一类就漏出去了
  const seg = src.slice(check, stop);
  assert.match(seg, /'run', 'typecheck'/, '前置检查不跑 typecheck');
  assert.match(seg, /\['test'\]/, '前置检查不跑单测 —— 打包面守卫正是在单测里');
  assert.match(seg, /status !== 0/, '检查结果没被判断 —— 跑了但不看,等于没跑');

  // 逃生口必须留痕:只在失败时提醒的话,没人知道这次部署没验过
  assert.match(src, /DEPLOY_SKIP_CHECKS/, '没有逃生口 —— 线上躺着而检查因无关原因红时会没法部署');
  assert.match(src, /skipChecks\) console\.log/, '跳过检查没写进**成功**输出 —— 事后无从知道这份构建没验过');
});

// ── 第三个方向:**服务端在读的判定模块,闭包里不许有 `'use client'`** ──────────
//
// 2026-08-15 换皮批 1 实撞,代价是玩家端 `/account` 整页 **500**:
//   `Attempted to call flatMap() from the server but flatMap is on the client`
// 根 layout(服务端)要判「这一页在移动端要不要让开顶栏」,于是 import 了
// `memberRoutes.ts`;而它的地址集合是从 `MemberMenu.tsx`(`'use client'`,表里带 antd 图标)
// `flatMap` 出来的 —— 一 import 就把客户端模块拉进了服务端边界。
// **typecheck 绿、1739 条单测绿、docs:check 绿,只有打开浏览器才看得见。**
//
// 上面两条守的是「客户端不许拽服务端专属模块」与「后台 RSC 不许拽 antd」——
// 这一条是它们漏掉的第三个方向:**共用判定模块被服务端消费时,它自己必须是纯的**。
// 注意判据不能写成「服务端文件不许 import 'use client' 文件」——
// 服务端页面**渲染**客户端组件正是规范写法,那样会红在正确的代码上(本文件开头记过这个坑)。
// 所以只钉这几个**明确要跨边界共用**的判定模块。
// 【已退役,不是暂停】2026-08-16 换皮终止后,**这条守卫没有合法目标了**。
//
// 它当初钉的是:服务端的根 layout 要读「这一页在移动端要不要让开顶栏」这个判定,
// 而那个判定的地址集合是从一个 `'use client'` 组件算出来的 —— 玩家端 `/account` 整页 500。
// 换皮回滚后,layout 回到 Aurora 版、**不再读任何判定模块**,而 `memberRoutes.ts` 又变回
// 「只被客户端组件读」,它 import `MemberMenu` 是完全正确的写法。
//
// 继续钉着的话,这条守卫会**红在一段正确的代码上** —— 那比不扫更糟,它迟早被人关掉
// (规则文件里写着这条判据)。所以退役,把教训留在 `.claude/rules/change-discipline.md`:
// **服务端要读的判定,必须是纯数据模块;它的引用闭包里出现 `'use client'` 就是一次运行时 500,
// 而 typecheck / 单测 / docs:check 全绿。** 哪天再出现「服务端读判定模块」的场景,照这条重写。
const SHARED_PREDICATES: string[] = [];

test('**服务端也在读的判定模块,闭包里不许有客户端组件** —— 打开页面才 500 的那一类', () => {
  // 目标集合为空 = 当前没有「服务端读的判定模块」,这条不适用(理由见上面那段注释)。
  if (SHARED_PREDICATES.length === 0) return;
  const entries = SHARED_PREDICATES.filter((f) => FILES.includes(f));
  assert.deepEqual(entries, SHARED_PREDICATES,
    `这些判定模块不在扫描面里(改名或搬走了?):${SHARED_PREDICATES.filter((f) => !FILES.includes(f)).join(' · ')}`
    + '\n—— 前置断言:扫不到目标时下面的遍历一次都不跑,守卫会空转');

  const { bad, visited } = walk(
    entries,
    // 这里没有「禁止的模块名」,禁的是**走到客户端文件**,所以在下面用 stopAt 的位置判
    () => false,
  );
  assert.equal(bad.length, 0, bad.join('\n'));
  assert.ok(visited >= entries.length, '遍历没跑起来');

  // 逐个入口走闭包,命中 `'use client'` 就是跨了边界
  const hits: string[] = [];
  for (const entry of entries) {
    const seen = new Map<string, string[]>([[entry, [entry]]]);
    const queue = [entry];
    while (queue.length) {
      const cur = queue.shift()!;
      const path = seen.get(cur)!;
      for (const spec of specsOf(read(cur))) {
        const next = resolveLocal(cur, spec);
        if (!next || seen.has(next)) continue;
        seen.set(next, [...path, next]);
        if (CLIENT_FILES.includes(next)) { hits.push(`${[...path, next].join(' → ')} 【'use client'】`); continue; }
        queue.push(next);
      }
    }
  }
  assert.deepEqual(hits, [],
    '服务端也在读的判定模块拽进了客户端组件 —— 页面会直接 500,而 typecheck / 单测 / 构建全绿:\n  '
    + hits.join('\n  ')
    + '\n修法:把它依赖的**纯数据**抽成一个没有 `use client`、没有 JSX 的模块(memberNav.ts 是样板),'
    + '\n组件那边按 key 查表把图标之类只能存在于客户端的东西拼回去。');
});
