import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

/**
 * 「邮件服务」页点「发送自检邮件」**不许冲掉同页未保存的输入**(2026-12-21 X8)。
 *
 * ── 缺陷长什么样 ──────────────────────────────────────────────────────────
 * `MailForm` 的回填 effect 依赖 `view`:任何一次 `setView` 都会让它重跑 `form.setFieldsValue(...)`。
 * 修前自检成功后调 `load()`(翻 loading → 换 view → 回填),于是运营改了还没点「保存」的
 * 服务器地址 / 发件人邮箱 / 显示名被换回服务端旧值,没有任何提示。
 * 修前实机(CDP 真实键入,X8):改三个字段不保存 → 自检成功 → 三个字段全被换回;
 * 自检失败路径在 `!j.ok` 处提前 return,不冲掉 —— 本守卫把整条 `sendTest` 都钉住,
 * 免得下一个人在失败分支里「顺手 reload 一下刷新失败数」又把它带回来。
 *
 * ── 修法(与 T09d `SettingsForm` 同一写法,守卫钉的就是这三样)──────────────
 *  ① 自检路径里不许整页重读 / 要求回填 / 直接写表单,成功后只走 `refreshView`;
 *  ② `refreshView` 静默换数据:不要求回填、不翻 loading;
 *  ③ 回填只在被显式要求时写:只有 `hydrate` 置位、只有 `load` 调 `hydrate`,effect 先判再写。
 *
 * 结构守卫,按函数体切片(`regionFrom`:锚点丢了直接红,不会切出空串静默变绿)。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const FILE = 'src/app/admin/config/MailForm.tsx';
const src = readFileSync(join(ROOT, FILE), 'utf8');

/** 去掉行注释与块注释:注释里会写到 `load` / `hydrate` 这些词(解释为什么不调),不能让它们点红守卫。 */
const code = (s: string) => s
  .replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
  .split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '$1')).join('\n');

/** 会触发整表回填(或整页重读后回填)的写法。逐条列,报错时点名命中的是哪一条。 */
const REFILL_TRIGGERS: Array<[RegExp, string]> = [
  [/\bload\b/, 'load —— 整页重读(翻骨架屏)并整表回填'],
  [/\bhydrate\b/, 'hydrate —— 它会要求整表回填'],
  [/refillWanted/, '直接要求回填'],
  [/setFieldsValue|resetFields/, '直接写表单'],
  [/setLoading\(/, 'setLoading(…) —— 整张卡换成骨架屏、表单卸掉一次'],
];

test('① 测试发送路径(sendTest):成功 / 失败两支都不许整表回填,成功后只静默刷新卡片状态', () => {
  const body = code(regionFrom(src, 'async function sendTest()', 'return (\n    <Card loading={loading}', 'X8 测试发送路径(sendTest)'));
  for (const [re, what] of REFILL_TRIGGERS) {
    assert.ok(!re.test(body),
      `「发送自检邮件」测试发送路径(sendTest)里出现了 ${what}:点一次自检会把服务器地址 / 发件人等未保存的输入换回旧值`);
  }
  // 正向:成功后仍刷新卡片状态(最近 24h 失败数 / 是否已开通),只是换成不回填的那一条。
  assert.match(body, /message\.success\(j\.data\.message\);\s*await refreshView\(\);/,
    '测试发送成功后不再调 refreshView —— 卡片上的失败数 / 开通状态不会刷新');
});

test('② refreshView:只换数据,不要求回填、不翻 loading', () => {
  const body = code(regionFrom(src, 'async function refreshView()', 'useIsomorphicLayoutEffect(() => {', 'X8 静默刷新(refreshView)'));
  assert.match(body, /\bsetView\(r\.data\)/, 'refreshView 没有用 setView 换数据');
  for (const [re, what] of REFILL_TRIGGERS) {
    assert.ok(!re.test(body), `静默刷新(refreshView)里出现了 ${what}:自检成功后会冲掉未保存的输入`);
  }
});

test('③ 回填只在被显式要求时写:只有 hydrate 置位、只有 load 调 hydrate、effect 先判再写', () => {
  const all = code(src);
  const hydrate = code(regionFrom(src, 'const hydrate = useCallback(', 'const load = useCallback(', 'X8 hydrate'));
  assert.match(hydrate, /refillWanted\.current = true;/, 'hydrate 不再要求回填 —— 首次加载 / 保存后表单不会回显');
  assert.equal((all.match(/refillWanted\.current = true/g) ?? []).length, 1,
    '「要求回填」(refillWanted.current = true)出现在 hydrate 以外的地方 —— 即时动作会冲掉未保存的输入');
  const load = code(regionFrom(src, 'const load = useCallback(', 'useEffect(() => { load(); }', 'X8 load'));
  assert.match(load, /\bhydrate\(r\.data\)/, 'load 不再经 hydrate —— 首次加载 / 保存后表单不会回显');
  // hydrate 只许被 load 调:声明一处 + load 里一处 + load 的依赖数组一处。
  const calls = (all.match(/\bhydrate\(/g) ?? []).length;
  assert.equal(calls, 1, `hydrate(…) 被调用了 ${calls} 次,应只在 load 里调一次 —— 多出来的那处会整表回填`);
  const effect = code(regionFrom(src, 'useIsomorphicLayoutEffect(() => {', '}, [view, loading, form]);', 'X8 回填 effect'));
  const gate = effect.indexOf('if (!refillWanted.current) return;');
  const write = effect.indexOf('form.setFieldsValue(');
  assert.ok(gate >= 0, '回填 effect 不再判 refillWanted(显式要求)—— 任何 setView 都会整表回填');
  assert.ok(write > gate, '回填 effect 在判 refillWanted 之前就写表单了');
  assert.match(effect.slice(gate), /refillWanted\.current = false;/, '回填后没有复位 refillWanted —— 下一次静默刷新会再回填一次');
});
