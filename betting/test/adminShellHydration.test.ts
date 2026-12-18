import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import React from 'react';
import { renderToString } from 'react-dom/server';

/**
 * 后台外壳的**水合安全**(2026-09-09)。
 *
 * 缺陷形态:打开任意一个后台页,控制台常驻一条
 * `Prop \`className\` did not match. Server: "…ant-pro-layout…" Client: "…screen-xl…"`。
 * 根因是 ProLayout 用的断点 hook(`@ant-design/pro-utils` 的 `useBreakpoint`)把
 * `window.matchMedia` 的结果当 useState 初值 —— 服务端没有 window,浏览器首渲染就有值。
 *
 * **为什么值得钉**:React 18 的水合不匹配警告是**一次性的**
 * (`react-dom` 里模块级的 `didWarnInvalidHydration`,同一次页面加载只报第一条)——
 * 所以这条外壳级的警告不只是噪音,它**把后台每一页上其余的水合问题全都盖住了**。
 * 修好它之前,「后台页改完打开浏览器看一眼、零 console 报错」这条验收规矩执行不了。
 *
 * 三个方向各钉一条,**不合并**:替身自己的行为 · 它真的被接上了 · 上游还在原位。
 * 少任何一条都会让缺陷静默回来:替身写对了没接线 = 假配置面;接线对了上游升级挪了路径 =
 * 正则匹配不到、替换悄悄失效,而**没有任何东西会红**。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const require_ = createRequire(join(ROOT, 'test/'));
const SHIM = join(ROOT, 'vendor/pro-layout-breakpoint/useMediaQuery.js');
const UPSTREAM = require_.resolve('@ant-design/pro-utils/es/useMediaQuery/index.js');

/** 把某一份实现塞进探针组件,按**服务端渲染**跑一次,拿它首渲染返回的值。 */
async function firstRenderValue(modulePath: string): Promise<string> {
  const mod = await import(pathToFileURL(modulePath).href);
  const Probe = () => React.createElement('i', null, String(mod.useBreakpoint()));
  return renderToString(React.createElement(Probe));
}

test('① 替身的首渲染不读浏览器:即使 window.matchMedia 恒 matches,也必须返回 undefined', async () => {
  // 先 import(此时还没有 window)再造 window —— 顺序刻意如此:
  // 模块顶层的「有没有 window」判定按服务端走,而 hook **函数体内**读不读 window
  // 才是这条断言要分辨的东西。
  const shim = await firstRenderValue(SHIM);

  const w = globalThis as unknown as { window?: unknown };
  const had = 'window' in w;
  w.window = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) };
  try {
    const shimWithWindow = await firstRenderValue(SHIM);
    // 动态 import 有模块缓存,所以第二次拿的是同一份实例 —— 断言的是**渲染期**行为,不是加载期。
    assert.equal(shimWithWindow, '<i>undefined</i>', '替身首渲染读了 window —— 服务端与浏览器首帧又会不一致');
    assert.equal(shim, '<i>undefined</i>', '替身在没有 window 时也该返回 undefined');

    // ①′ **反向前置断言**:同一个探针喂上游那份必须拿到一个真断点名。
    // 没有这一条的话,探针自己恒 undefined(比如 import 失败被吞掉)也会全绿 ——
    // 那正是「守卫与被验对象同源、错误对称抵消」那一类。
    const upstream = await firstRenderValue(UPSTREAM);
    assert.match(upstream, /<i>(xs|sm|md|lg|xl|xxl)<\/i>/, '上游那份居然没读 window —— 探针失效,或上游已自行修复(修复了就该把这套替换撤掉)');
  } finally {
    if (!had) delete w.window; else w.window = undefined;
  }
});

test('② 替身真的被接上了:next.config 的正则能匹配上游那个文件的绝对路径', () => {
  const cfg = readFileSync(join(ROOT, 'next.config.mjs'), 'utf8');

  const m = cfg.match(/const PRO_UTILS_MEDIA_QUERY = \/(.+)\/;/);
  assert.ok(m, 'next.config.mjs 里没有那条替换正则了');
  const re = new RegExp(m[1]);
  // **钉的是「这条正则此刻真的匹配得上」**,不是「文件里出现过这个字符串」——
  // 上游升级把 useMediaQuery 挪走 / 改名时,替换会静默失效而页面看起来完全正常。
  assert.ok(re.test(UPSTREAM), `正则匹配不到上游文件(${UPSTREAM}) —— 替换已静默失效,水合警告会悄悄回来`);

  assert.match(cfg, /new webpack\.NormalModuleReplacementPlugin\(/, '模块替换插件没了');
  assert.match(cfg, /PRO_UTILS_MEDIA_QUERY,\s*\n\s*path\.join\(ROOT, 'vendor', 'pro-layout-breakpoint', 'useMediaQuery\.js'\)/, '替换目标不是那份替身');
  assert.ok(existsSync(SHIM), '替身文件不在了');
});

test('③ 替身的导出面覆盖上游 —— 少一个,打包时会报「导出不存在」', () => {
  const names = (src: string) => new Set(
    [...src.matchAll(/export (?:var|const|function) (\w+)/g)].map((x) => x[1])
      .concat([...src.matchAll(/export \{ ([^}]+) \}/g)].flatMap((x) => x[1].split(',').map((s) => s.trim()))),
  );
  const up = names(readFileSync(UPSTREAM, 'utf8'));
  const shim = names(readFileSync(SHIM, 'utf8'));
  assert.ok(up.size >= 3, `没从上游解析出导出名(拿到 ${up.size} 个)—— 断言会空转`);
  for (const n of up) assert.ok(shim.has(n), `替身少导出了 ${n}`);
});

test('④ 不许靠拿掉 disableMobile 来"解决"水合问题', () => {
  const shell = readFileSync(join(ROOT, 'src/app/admin/AdminShell.tsx'), 'utf8');
  // ProLayout 的移动端模式是**服务端按桌面渲染、浏览器换抽屉**,那是结构性的水合失败,
  // 比本单修的这条属性不匹配严重得多(admin-design.md 已明写它不许拿掉)。
  assert.match(shell.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'), /\n\s*disableMobile\n/, 'disableMobile 被拿掉了');
});
