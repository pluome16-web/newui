import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TENANT_MENUS, canSeeMenu, menuPerms } from '../src/lib/permissions';
import { repoFiles } from './scanFiles';

/**
 * 六合彩后台拆页(2026-09-11 战役「六合彩修复」T14,PO 定 D-164 / D-165)。
 *
 * 原来「开奖管理」一页两个 Tab。拆成两个菜单:
 *   · 期次管理 `/admin/lottery-draws`:建期 / 本期赔率 / 开盘 / 封盘 / 作废 / 冲正,只给 lottery.manage;
 *   · 开奖管理 `/admin/lottery`(原地址):录入 / 审核,三种六合彩权限任一可进。
 *
 * 拆页前就有一个缺陷(L-99):**页面**允许三种权限任一进入,**菜单**只认 lottery.manage ——
 * 只有录号或审核权的运营在侧栏里根本看不到自己要干活的那一页。形态是「谁能进这一页」
 * 在页面与菜单**两处各判一次**、口径不同,两边单看都对,typecheck 与单测都看不见。
 *
 * 所以这里钉「菜单可见条件 = 页面准入条件」,**两个方向都断**:
 *   · 菜单比页面窄(今天那个缺陷)→ 有权限的人找不到入口;
 *   · 菜单比页面宽 → 看得到、点进去被弹回首页,比没有入口更糟。
 * 取数用**两种原理**:菜单那边直接 import 菜单表算;页面那边读 `page.tsx` 源码解析准入条件。
 * 两边不共用任何一份常量 —— 共用的话,守卫与被验对象同源,错误会对称抵消。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

/**
 * 从 `page.tsx` 解析「持有哪些权限能进这一页」。只认两种写法,认不出来**直接炸**,不猜:
 *   ① `pageGuard('<键>', …)` 且文件里没有别的 `redirect(` → 只认这一个键;
 *   ② `pageGuard(undefined, …)` + `const canX = hasPermission(op, '<键>')` +
 *      唯一一条 `if (!canA && !canB …) redirect(` → 认条件里那几个键(任一可进)。
 */
function pageEntryPerms(file: string): string[] {
  const src = code(read(file));
  const g = src.match(/pageGuard\(\s*(?:'([^']+)'|undefined)\s*,/);
  assert.ok(g, `${file}:没找到 pageGuard(…) —— 准入写法变了,本守卫已失去目标`);
  const redirects = (src.match(/\bredirect\(/g) ?? []).length;
  if (g[1]) {
    assert.equal(redirects, 0,
      `${file}:pageGuard 已带权限键 '${g[1]}',文件里却另有 redirect(…) —— 准入不止一处判定,本守卫的解析口径盖不住,先改守卫`);
    return [g[1]];
  }
  const vars = new Map([...src.matchAll(/const (\w+) = hasPermission\(op, '([^']+)'\)/g)].map((m) => [m[1], m[2]]));
  const conds = [...src.matchAll(/if \(([^)]*)\) redirect\(/g)];
  assert.equal(conds.length, 1, `${file}:pageGuard 没带权限键,应当恰好有一条「if (…) redirect(」自己判准入,实际 ${conds.length} 条`);
  assert.equal(redirects, 1, `${file}:除了那条准入判定之外还有别的 redirect(…) —— 解析口径盖不住,先改守卫`);
  const cond = conds[0][1];
  assert.match(cond, /^\s*!\w+(\s*&&\s*!\w+)*\s*$/, `${file}:准入条件不再是「!a && !b …」(任一可进)的形状:${cond}`);
  return [...cond.matchAll(/!(\w+)/g)].map((m) => {
    const k = vars.get(m[1]);
    assert.ok(k, `${file}:准入条件里的 ${m[1]} 不是 hasPermission(op, '…') 的结果`);
    return k!;
  });
}

const menuOf = (path: string) => {
  const m = TENANT_MENUS.find((x) => x.path === path);
  assert.ok(m, `${path} 不在租户菜单里 —— 页面进得去但侧栏点不到`);
  return m!;
};

/** 逐页各一条(纪律 ②⁷):合成「至少有一页对得上」的话,另一页漂了照样绿。 */
function menuMatchesPage(path: string, file: string) {
  const menu = new Set(menuPerms(menuOf(path)));
  const page = new Set(pageEntryPerms(file));
  assert.ok(page.size >= 1, `${file}:没解析出任何准入权限 —— 解析口径塌了`);
  const narrower = [...page].filter((k) => !menu.has(k));
  assert.deepEqual(narrower, [],
    `${path}:菜单比页面窄 —— 只持有 ${narrower.join(' / ')} 的运营进得去这一页,侧栏里却看不到它(L-99 的形态)`);
  const wider = [...menu].filter((k) => !page.has(k));
  assert.deepEqual(wider, [],
    `${path}:菜单比页面宽 —— 只持有 ${wider.join(' / ')} 的运营在侧栏看得到这一项,点进去会被弹回首页`);
}

test('菜单可见条件 = 页面准入条件:开奖管理 /admin/lottery', () => {
  menuMatchesPage('/admin/lottery', 'src/app/admin/lottery/page.tsx');
});

test('菜单可见条件 = 页面准入条件:期次管理 /admin/lottery-draws', () => {
  menuMatchesPage('/admin/lottery-draws', 'src/app/admin/lottery-draws/page.tsx');
});

test('菜单可见条件 = 页面准入条件:盘中敞口看板 /admin/lottery-exposure', () => {
  menuMatchesPage('/admin/lottery-exposure', 'src/app/admin/lottery-exposure/page.tsx');
});

test('菜单可见条件 = 页面准入条件:期次数据报表 /admin/lottery-reports', () => {
  menuMatchesPage('/admin/lottery-reports', 'src/app/admin/lottery-reports/page.tsx');
});

test('三种单权限运营各自看到的六合彩菜单(D-165)', () => {
  const lottery = TENANT_MENUS.filter((m) => m.group === 'lottery');
  const see = (perms: string[]) => lottery.filter((m) => canSeeMenu(m, perms)).map((m) => m.path);
  assert.deepEqual(see(['lottery.enter']), ['/admin/lottery'], '只有录号权的运营应当只看到开奖管理');
  assert.deepEqual(see(['lottery.review']), ['/admin/lottery'], '只有审核权的运营应当只看到开奖管理');
  assert.deepEqual(see(['lottery.manage']),
    ['/admin/lottery-draws', '/admin/lottery', '/admin/lottery-bets', '/admin/lottery-exposure', '/admin/lottery-reports', '/admin/lottery-config'],
    '有 lottery.manage 的运营应当看到六合彩组全部六项(2026-09-14 敞口看板与数据报表从注单页拆出)');
  assert.deepEqual(see([]), [], '没有六合彩权限的运营一项都不该看到');
});

test('期次管理排在开奖管理前面(先建期、后开奖)', () => {
  const i = TENANT_MENUS.findIndex((m) => m.path === '/admin/lottery-draws');
  const j = TENANT_MENUS.findIndex((m) => m.path === '/admin/lottery');
  assert.ok(i >= 0 && j >= 0, '六合彩组缺了期次管理或开奖管理');
  assert.equal(j, i + 1, '期次管理应当紧挨在开奖管理前面');
});

test('外壳的菜单过滤走 canSeeMenu(接线,纪律 ②⁗)', () => {
  // canSeeMenu 写对了而外壳没用它,故障形态与没写一模一样:录号运营照样看不到开奖管理。
  const src = code(read('src/app/admin/AdminShell.tsx'));
  assert.match(src, /menuSet\.filter\(\(m\) => canSeeMenu\(m, permissions\)\)/, '外壳的菜单过滤没走 canSeeMenu —— anyPerms 不会生效');
  assert.doesNotMatch(src, /permissions\.includes\(m\.perm\)/, '外壳又在按单一 perm 过滤菜单 —— 「任一权限」的菜单项会对录号 / 审核运营消失');
});

test('「彩种未启用」提醒两页都挂(建期与开奖都受它影响)', () => {
  // 逐页各一条:合成一条的话,删掉其中一页的照样绿。
  for (const f of ['src/app/admin/lottery/LotteryClient.tsx', 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx']) {
    assert.match(code(read(f)), /<LotteryDisabledAlert[\s/>]/, `${f} 没渲染「彩种未启用」提醒`);
  }
});

test('赔率编辑器两个使用方各自渲染、共用同一份(组件只搬不抄)', () => {
  for (const f of ['src/app/admin/lottery-draws/LotteryDrawsClient.tsx', 'src/app/admin/lottery-config/LotteryConfigTabs.tsx']) {
    const src = code(read(f));
    assert.match(src, /import \{ OddsEditor \} from '\.\.\/lottery\/OddsEditor'/, `${f} 的赔率编辑器不是从共享那一份 import 的`);
    assert.match(src, /<OddsEditor[\s/>]/, `${f} 没渲染赔率编辑器 —— ${f.includes('draws') ? '本期赔率' : '默认赔率模板'}对运营已消失`);
  }
});

test('拆页涉及的每个组件在仓库里恰好一份定义', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length >= 200, `扫描面塌了(只拿到 ${files.length} 个 src 文件)`);
  assert.ok(files.includes('src/app/admin/lottery-draws/LotteryDrawsClient.tsx'), '前置断言:扫描面里没有本批新文件');
  for (const name of ['DrawsTab', 'ReviewTab', 'OddsEditor', 'OddsTab', 'SettingsTab', 'LotteryDisabledAlert', 'useLotteryAdmin']) {
    const hits = files.filter((f) => new RegExp(`function ${name}\\b`).test(code(read(f))));
    assert.equal(hits.length, 1, `${name} 应当恰好一份定义,实际在:${hits.join(', ') || '(没有)'}`);
  }
});
