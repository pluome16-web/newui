import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

/**
 * 「站点基础」页的**即时保存动作不许冲掉同页未保存的输入**(2026-12-21 T09d)。
 *
 * ── 缺陷长什么样 ──────────────────────────────────────────────────────────
 * `SettingsForm` 的回填 effect 依赖 `tenant`:任何一次 `setTenant` 都会让它重跑
 * `form.setFieldsValue(...)`,把运营正在改、还没点「保存设置」的品牌名 / 大奖倍率换回服务端旧值,
 * 没有任何提示。本页有三个「点了就存」的动作 —— 新版玩家前端开关、两个 Logo 槽的上传 / 清除。
 * 修前实机(CDP 真实键入):改品牌名不保存 → 上传方形 Logo → 品牌名被换回旧值;开关那条路径当时
 * 只 `setV2On`、没换 `tenant`,所以没冲掉 —— 本守卫把它也钉住,免得下一个人「顺手统一成 hydrate」。
 *
 * ── 修法(守卫钉的就是这三样)────────────────────────────────────────────
 *  ① 回填要显式要求:`hydrate` 置 `refillWanted`,effect 见不到它就不写;
 *  ② Logo 两个槽存完走 `refreshTenant`(静默换数据、不回填、不翻 loading),不走 `load`;
 *  ③ 开关成功路径只回读开关自己(`setV2On`),不换 `tenant`、不回填、不 reload 整页。
 *
 * 结构守卫,按函数体切片(`regionFrom`:锚点丢了直接红,不会切出空串静默变绿)。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const FILE = 'src/app/admin/settings/SettingsForm.tsx';
const src = readFileSync(join(ROOT, FILE), 'utf8');

/** 去掉行注释与块注释:注释里会写到 `hydrate` / `load` 这些词(解释为什么不调),不能让它们点红守卫。 */
const code = (s: string) => s
  .replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
  .split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, '$1')).join('\n');

/** 会触发整表回填(或整页重读后回填)的写法。逐条列,报错时点名命中的是哪一条。 */
const REFILL_TRIGGERS: Array<[RegExp, string]> = [
  [/\bhydrate\(/, 'hydrate(…) —— 它会要求整表回填'],
  [/\bsetTenant\(/, 'setTenant(…) —— 换 tenant 会让回填 effect 重跑'],
  [/\badopt\(/, 'adopt(…) —— 换 tenant'],
  [/\bload\b/, 'load —— 整页重读并回填(含当作 notifyTenantSave 的 reload 参数传进去)'],
  [/\brefreshTenant\b/, 'refreshTenant —— 换 tenant'],
  [/setFieldsValue|resetFields/, '直接写表单'],
  [/refillWanted/, '直接要求回填'],
];

test('① 新版玩家前端开关:成功路径只回读开关自己,不换 tenant、不回填', () => {
  const body = code(regionFrom(src, 'async function toggleV2(', 'async function onFinish(', 'T09d 开关路径(toggleV2)'));
  for (const [re, what] of REFILL_TRIGGERS) {
    assert.ok(!re.test(body),
      `「启用新版玩家前端」开关路径(toggleV2)里出现了 ${what}:切开关会把品牌名等未保存的输入换回旧值`);
  }
  // 正向:开关位置仍按服务端回的那一份回读(口径不变)。
  assert.match(body, /setV2On\(playerUiV2Enabled\(json\.data\?\.config\)\)/,
    '开关路径不再按服务端回读开关位置(playerUiV2Enabled)');
});

test('② Logo 两个槽存完走静默刷新,不走 load', () => {
  const jsx = code(regionFrom(src, 'return (\n    <Card loading={loading}>', null, 'T09d 站点基础 JSX'));
  const handlers = [...jsx.matchAll(/<LogoUpload[\s\S]*?onChanged=\{([^}]*)\}/g)].map((m) => m[1].trim());
  assert.equal(handlers.length, 2, `应有两个 Logo 槽,实际找到 ${handlers.length} 个 onChanged`);
  for (const h of handlers) {
    assert.equal(h, 'refreshTenant',
      `Logo 槽存完调的是 ${h} 而不是 refreshTenant:上传 / 清除 Logo 会把品牌名等未保存的输入换回旧值`);
  }
});

test('③ refreshTenant:只换数据,不要求回填、不翻 loading', () => {
  const body = code(regionFrom(src, 'async function refreshTenant()', 'async function toggleV2(', 'T09d 静默刷新(refreshTenant)'));
  assert.match(body, /\badopt\(json\.data\)/, 'refreshTenant 没有用 adopt 换数据');
  for (const [re, what] of [
    [/\bhydrate\(/, 'hydrate(…)'],
    [/refillWanted/, 'refillWanted'],
    [/setLoading\(/, 'setLoading(…) —— 会把整张表单换成骨架屏'],
    [/setFieldsValue|resetFields/, '直接写表单'],
  ] as Array<[RegExp, string]>) {
    assert.ok(!re.test(body), `refreshTenant 里出现了 ${what}:Logo 存完会冲掉未保存的输入`);
  }
});

test('④ 回填只在被显式要求时写:hydrate 置位、adopt 不置位、effect 先判再写', () => {
  const hydrate = code(regionFrom(src, 'function hydrate(t: Tenant)', 'function adopt(t: Tenant)', 'T09d hydrate'));
  assert.match(hydrate, /refillWanted\.current = true;/, 'hydrate 不再要求回填 —— 首次加载 / 保存后表单不会回显');
  const adopt = code(regionFrom(src, 'function adopt(t: Tenant)', 'useIsomorphicLayoutEffect(() => {', 'T09d adopt'));
  assert.ok(!/refillWanted/.test(adopt), 'adopt 也要求回填了 —— 即时保存动作会冲掉未保存的输入');
  const effect = code(regionFrom(src, 'useIsomorphicLayoutEffect(() => {', '}, [tenant, loading, form]);', 'T09d 回填 effect'));
  const gate = effect.indexOf('if (!refillWanted.current) return;');
  const write = effect.indexOf('form.setFieldsValue(');
  assert.ok(gate >= 0, '回填 effect 不再判 refillWanted —— 任何 setTenant 都会整表回填');
  assert.ok(write > gate, '回填 effect 在判 refillWanted 之前就写表单了');
});
