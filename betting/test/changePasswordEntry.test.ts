import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

// 顶栏头像菜单「修改密码」(PO 2026-10-05,客户问题 3「会员修改密码在哪」):点进去直接弹出「修改登录密码」。
// 钉三段接线,逐段各一条(纪律 ②⁷):菜单有这一项且带参数 → 页面服务端读参数(白名单)→ 客户端挂载后打开、并把参数去掉。

const ROOT = join(__dirname, '..');
const code = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');

test('头像菜单有「修改密码」,紧跟在「安全中心」后面,落点带 open=password', () => {
  // 读源码而不 import:这个组件是 'use client'(引着 next/navigation),测试进程里 import 会整个文件中止。
  const menu = regionFrom(code('src/components/aurora/UserMenu.tsx'), 'export const MENU: Entry[] = [', '];', '头像菜单');
  const sec = menu.indexOf("{ href: '/account/security', label: '安全中心'");
  const pw = menu.indexOf("{ href: '/account/security?open=password', label: '修改密码'");
  assert.ok(sec >= 0, '前置断言:菜单里没找到「安全中心」');
  assert.ok(pw >= 0, '头像菜单里没有直达修改登录密码的「修改密码」—— 玩家要先进安全中心再找');
  const between = menu.slice(sec, pw);
  assert.equal((between.match(/\{ href:/g) ?? []).length, 1, '「修改密码」不是紧跟在「安全中心」后面');
});

test('安全中心页:服务端读 ?open=password(只认白名单)交给客户端,首渲染不读 window.location', () => {
  const page = code('src/app/(member)/account/security/page.tsx');
  assert.match(page, /=== 'password' \? 'password' as const : null/, '没按白名单取参数');
  assert.match(page, /<SecurityClient openOnLoad=\{openOnLoad\} \/>/, '参数没交给客户端');
});

test('客户端:挂载后再打开(初值仍是 null,不触发水合重画),打开后把地址里的参数去掉', () => {
  const c = code('src/app/(member)/account/security/SecurityClient.tsx');
  assert.match(c, /const \[open, setOpen\] = useState<Which \| null>\(null\);/, '弹层初值不再是 null —— 首渲染会与服务端不一致');
  assert.match(c, /if \(!openOnLoad\) return;\s*setOpen\(openOnLoad\);\s*window\.history\.replaceState\(null, '', window\.location\.pathname\);/,
    '没在挂载后打开,或打开后没把 ?open=password 去掉(关掉再刷新会自己弹出来)');
  assert.match(c, /\{open === 'password' && <PasswordModal onClose=\{close\} \/>\}/, '打开的不是「修改登录密码」那一个弹层');
});
