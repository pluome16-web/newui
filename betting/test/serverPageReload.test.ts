import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import { pageBeyondEnd, SERVER_PAGE_INIT } from '../src/components/admin/serverPage';

/**
 * 服务端分页列表的**刷新必须带着屏幕上那一份页码与日期**(2026-09-11)。
 *
 * ── 缘起 ─────────────────────────────────────────────────────────────────
 * 提现审核的取数函数写的是 `load(st, u, i, pg = page)`,而它被 `useCallback` 记住、
 * 依赖只有 `[message]` —— 默认值里的 `page` 永远是**首次渲染**那一份(第 1 页、没有日期)。
 * 于是通过 / 拒绝 / 回填哈希 / 退回 / 重新打款之后的刷新、工具栏的「刷新」、切状态档,
 * 都跳回第 1 页并**悄悄丢掉日期筛选**,而查询表单上还显示着那组日期。零报错,
 * typecheck 不看、单测不渲染,只有在第 2 页点一次「通过」才看得见。
 *
 * ── 守卫钉什么 ───────────────────────────────────────────────────────────
 * ① 「末页被清空要退一页」的判定(纯函数,喂数跑);
 * ② **每个**用 `useServerPage` 的列表页:取数函数若读了页码 state,依赖里必须有它;
 *    从 ref 取的,ref 必须每次渲染同步 —— 这是缺陷本身的形状,按页逐条钉(纪律 ②⁷);
 * ③ 提现审核每个刷新落点传的都是当前那一份(动作后 / 工具栏 / 状态档),逐条钉;
 * ④ 交易记录的类型档:换档回第一页、日期保留(同一次数同类查出的另一半);
 * ⑤ 每个带行操作的服务端分页页:末页被清空时退到新的末页(按页逐条钉,页面机械认出)。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 滤掉注释 —— 注释里写着「原来是 `pg = page`」,不能让它参与判定。 */
const code = (s: string) => s.split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l))
  .map((l) => l.replace(/\s\/\/\s.*$/, ''))
  .join('\n');

/** 从 `open`(指向一个 `(`)找配对的 `)`;字符串与模板字符串里的括号不算。 */
function matchParen(src: string, open: number): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/** 切出 `const load = useCallback(…)`:函数体(含参数)与依赖数组。取不到就炸,不空转。 */
function loadOf(src: string, file: string): { fn: string; deps: string[] } {
  const anchor = 'const load = useCallback';
  const at = src.indexOf(`${anchor}(`);
  assert.ok(at >= 0, `${file}:用了 useServerPage,却找不到「${anchor}(」—— 这一页的取数写法变了,守卫认不出来,要跟着改(别让它空转)`);
  const open = at + anchor.length;
  const close = matchParen(src, open);
  assert.ok(close > open, `${file}:load 的 useCallback 括号配不上 —— 守卫的切分失效了`);
  const call = src.slice(open + 1, close);
  const deps = /,\s*\[([^\]]*)\]\s*,?\s*$/.exec(call);
  assert.ok(deps, `${file}:取不到 load 的依赖数组`);
  return { fn: call.slice(0, deps.index), deps: deps[1].split(',').map((d) => d.trim()).filter(Boolean) };
}

test('① 末页被清空要退一页:越界才退,退到新的末页;没越界不动', () => {
  const at = (page: number, pageSize: number) => ({ ...SERVER_PAGE_INIT, page, pageSize });
  assert.equal(pageBeyondEnd(at(2, 20), 21), null, '第 2 页还有 1 条,不该退');
  assert.equal(pageBeyondEnd(at(2, 20), 20), 1, '刚好 20 条时第 2 页已不存在,该退到第 1 页');
  assert.equal(pageBeyondEnd(at(3, 20), 0), 1, '一条都不剩时退到第 1 页(那里显示空态才是对的)');
  assert.equal(pageBeyondEnd(at(1, 20), 0), null, '第 1 页永远不退 —— 它本身就是空态该出现的地方');
  assert.equal(pageBeyondEnd(at(3, 50), 101), null, '每页 50 条、101 条 = 3 页,第 3 页还在');
  assert.equal(pageBeyondEnd(at(4, 50), 101), 3, '跳过头不止一页时,退到真正的末页而不是只退一页');
});

const PAGES = repoFiles(/^src\/app\/.*\.tsx$/).filter((f) => /useServerPage\(/.test(code(read(f))));

test('② 前置:扫到了全部用服务端分页的列表页', () => {
  assert.ok(PAGES.length >= 6, `只扫到 ${PAGES.length} 个用 useServerPage 的页 —— 扫描面塌了,下面的逐页断言在空转`);
  for (const known of [
    'src/app/admin/withdrawals/WithdrawalsManager.tsx',
    'src/app/admin/transactions/TransactionsTable.tsx',
    'src/app/admin/deposits/DepositsClient.tsx',
  ]) {
    assert.ok(PAGES.includes(known), `前置断言:扫描面里没有 ${known}`);
  }
});

for (const file of PAGES) {
  test(`② ${file.replace('src/app/', '')}:取数函数读到的页码与日期是当前那一份`, () => {
    const src = code(read(file));
    const st = /const \{ state: (\w+)[^}]*\} = useServerPage\(/.exec(src);
    assert.ok(st, `${file}:认不出 useServerPage 的 state 变量名 —— 写法变了,守卫要跟着改`);
    const state = st[1];
    const { fn, deps } = loadOf(src, file);
    // `typeof page` 是类型位置,不是读值;`page:` 是对象键。两者都不算「读了 state」。
    const reads = new RegExp(`(?<![.\\w$])${state}\\b(?!\\s*:)`)
      .test(fn.replace(new RegExp(`typeof\\s+${state}\\b`, 'g'), ''));
    if (reads) {
      assert.ok(deps.includes(state),
        `${file}:load 读了 \`${state}\`(多半是默认参数 \`= ${state}\`),而 useCallback 的依赖 [${deps.join(', ')}] 里没有它 —— `
        + '读到的永远是首次渲染那份页码与日期。提现审核 2026-09-11:通过/拒绝之后跳回第 1 页、日期筛选悄悄丢掉,'
        + '就是这个形状。要么把页码作为参数显式传入(不给默认值),要么从每次渲染都同步的 ref 取');
    }
    // 只查「装页码的」ref。原判定把 load 里出现的**每一个** `xxxRef.current` 都当成页码来源,
    // 2026-09-11 返佣批红在用户管理页的 `referrerRef` 上 —— 那是「上级」筛选框提交时写入的筛选值,
    // 取数时读到的就是屏幕上那一份筛选条件,不存在「首次渲染那份」的旧值问题;要求它 `= page` 同步是错的,
    // 而躲开它(把筛选值挪出 ref)只会让下一个在 load 里放筛选值的人再撞一次。
    // 认页码 ref 两条路,任一命中就查(只留一条的话,换个声明写法 / 换个读法就漏):
    //   · 声明:`useRef(<页码 state>)` 或 `useRef<ServerPageState>`;
    //   · 位置:在 load 里处在页码来源的位置 —— 默认参数 `= xRef.current`、兜底 `?? xRef.current`、展开 `...xRef.current`。
    const pageRefs = new Set<string>();
    for (const m of src.matchAll(new RegExp(`\\b(\\w+Ref)\\s*=\\s*useRef(?:<ServerPageState>\\s*\\([^)]*\\)|\\(\\s*${state}\\s*\\))`, 'g'))) pageRefs.add(m[1]);
    for (const m of fn.matchAll(/(?:[^=!<>]=|\?\?|\.\.\.)\s*(\w+Ref)\.current\b/g)) pageRefs.add(m[1]);
    for (const m of fn.matchAll(/\b(\w+Ref)\.current\b/g)) {
      if (!pageRefs.has(m[1])) continue;
      assert.match(src, new RegExp(`\\b${m[1]}\\.current = ${state};`),
        `${file}:load 从 ${m[1]} 取页码,但找不到每次渲染同步它的那一行「${m[1]}.current = ${state};」—— 不同步的 ref 与闭包一样是旧值`);
    }
  });
}

const W = 'src/app/admin/withdrawals/WithdrawalsManager.tsx';

test('③ 提现审核 · 通过/拒绝/回填哈希/退回/重新打款之后:带着屏幕上那一份 page 刷新', () => {
  const act = regionFrom(code(read(W)), 'async function act(', 'async function submitReject', '提现审核 · 动作后刷新');
  assert.match(act, /await load\(status, userQ, idQ, page\)/,
    '动作之后的刷新没带当前 page —— 运营在第 2 页点完「通过」会被弹回第 1 页,日期筛选也丢了');
});

test('③ 提现审核 · 工具栏「刷新」:带着屏幕上那一份 page', () => {
  assert.match(code(read(W)), /reload: \(\) => load\(status, userQ, idQ, page\)/,
    '工具栏刷新没带当前 page —— 点一下刷新就回第 1 页、日期筛选丢掉,而表单上还显示着日期');
});

test('③ 提现审核 · 切状态档:回第一页,日期与每页条数保留,页码器同步', () => {
  const eff = regionFrom(code(read(W)), 'const seeded = useRef(!!initialRows);', '}, [load, status]);', '提现审核 · 状态档');
  assert.match(eff, /const next = \{ \.\.\.page, page: 1 \};/, '切状态档没从当前 page 派生第 1 页 —— 日期会丢,或者停在一个新状态下不存在的页码上');
  assert.match(eff, /setPage\(next\);/, '切状态档没把页码器拨回第 1 页 —— 列表是第 1 页,页码器还亮着原来那一页');
  assert.match(eff, /load\(status, userQ, idQ, next\)/, '切状态档取数没用刚派生的那一份');
});

// ⑤ **有行操作的列表页,取数都要接「末页被清空就退一页」**(2026-09-11,PO 定同批补齐)。
// 行操作停在原页刷新,而刚处理掉的恰好是末页最后一行时,那一页就不存在了 —— 不退的话表格是空的、
// 空态说「没有……」,页脚却写着「共 N 条」。「有没有行操作」按页面里有没有写请求(POST/DELETE…)
// 机械判定,新加一个带操作的分页列表页会自动进这张表,不靠人记得。
const MUTATING = PAGES.filter((f) => /method: '(POST|DELETE|PUT|PATCH)'/.test(code(read(f))));

test('⑤ 前置:认出了全部带行操作的服务端分页页', () => {
  for (const known of [
    W,
    'src/app/admin/deposits/DepositsClient.tsx',
    'src/app/admin/users/UsersManager.tsx',
    'src/app/admin/promo-rules/BonusGrants.tsx',
  ]) {
    assert.ok(MUTATING.includes(known), `前置断言:${known} 没被认成「带行操作」—— 判定口径塌了,下面的逐页断言在空转`);
  }
});

for (const file of MUTATING) {
  test(`⑤ ${file.replace('src/app/', '')}:末页被清空时退到新的末页(接线)`, () => {
    const { fn } = loadOf(code(read(file)), file);
    assert.match(fn, /const back = [^;]*pageBeyondEnd\(\w+, /,
      `${file}:取数没接末页回退 —— 处理完最后一页的最后一行,表格变空、页脚却写着「共 N 条」`);
    assert.match(fn, /fetchPage\(\{ \.\.\.\w+, page: back \}\)/,
      `${file}:算出了该退到哪一页,却没按那一页重新取数 —— 表格仍是空的`);
  });
}

test('④ 交易记录 · 切类型档:回第一页,日期与每页条数保留,页码器同步', () => {
  const T = 'src/app/admin/transactions/TransactionsTable.tsx';
  const eff = regionFrom(code(read(T)), 'const seeded = useRef(!!initialRows);', '}, [type]);', '交易记录 · 类型档');
  assert.match(eff, /const next = \{ \.\.\.page, page: 1 \};/, '切类型档没回第 1 页 —— 在第 3 页切到「提现」取的是提现的第 3 页,不够三页就是一张空表');
  assert.match(eff, /setPage\(next\);/, '切类型档没把页码器拨回第 1 页');
  assert.match(eff, /load\(type, userQ, idQ, next\)/, '切类型档取数没用刚派生的那一份');
});
