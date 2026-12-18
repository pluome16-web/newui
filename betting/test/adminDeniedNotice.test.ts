import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DENIED_PATH_PARAM, DENIED_WHY_PARAM, DASHBOARD_PERMISSION,
  deniedNoticeText, deniedRedirectPath, noDashboardLanding,
} from '../src/lib/adminDeniedNotice';
import { PLATFORM_MENUS, TENANT_MENUS, permissionLabel, type MenuDef } from '../src/lib/permissions';
import { fnBody, regionFrom } from './sliceAt';

/**
 * TW2 · 没权限时的落地页:被弹回时带原因、首页没有「查看概览」权限时不抛错
 * (战役「风控与审计整改」G3 走查清单 #39 #40 #48)。
 *
 * 这一份钉三件事:
 *   ① 纯层 `adminDeniedNotice` 的两个方向(登记表里的路径 → 中文名与所需权限;**登记表里没有的一律走通用话且不含原文**);
 *   ② 接线:发出参数的地方**只有两处**(`pageGuard` 权限不够那一支 · `AdminRootLayout` 走错门那一支),
 *      未登录 / 强制改密 / 强制两步验证三种弹回**不带参数**;
 *   ③ 两个首页真的读了参数、渲染了说明页(渲染层的行为断言在 `adminAdmissionBehavior.test.ts`)。
 * 准入判定本身一个字没改,「操作员 × 地址 → 结论」的行为断言也在那一份。
 */

const ROOT = join(__dirname, '..');
const readSrc = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转。 */
const codeOnly = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const GENERIC_PERMISSION = '你没有权限打开那个页面,请联系管理员开通。';

/** 把 `deniedRedirectPath` 编出来的地址读回成页面 `searchParams` 的形状。 */
function paramsOf(url: string): Record<string, string> {
  const q = url.split('?')[1] ?? '';
  return Object.fromEntries(new URLSearchParams(q).entries());
}

// ── ① 纯层:编码 ───────────────────────────────────────────────────────────

test('①a 权限不够:地址上带 why=permission;被拒地址恰好是本侧菜单登记的路径才带 denied', () => {
  const url = deniedRedirectPath({ side: 'tenant', why: 'permission', pathname: '/admin/risk-policy' });
  assert.equal(url.split('?')[0], '/admin', '落点必须是自己那侧的首页');
  assert.deepEqual(paramsOf(url), { [DENIED_WHY_PARAM]: 'permission', [DENIED_PATH_PARAM]: '/admin/risk-policy' });
});

test('①b 被拒地址不在本侧菜单登记表里(含脚本 / 超长串 / 外链 / 另一侧的地址)→ 一律不写进地址,只留 why', () => {
  const evil = ['/admin/<script>alert(1)</script>', `/admin/${'a'.repeat(5000)}`, '//evil.example', 'https://evil.example/x',
    '/admin/risk-policy/../../etc', '/admin/nonexistent', '', '/platform/tenants'];
  for (const pathname of evil) {
    const url = deniedRedirectPath({ side: 'tenant', why: 'permission', pathname });
    assert.deepEqual(paramsOf(url), { [DENIED_WHY_PARAM]: 'permission' },
      `「${pathname.slice(0, 40)}」被写进了弹回地址 —— 地址上只许放登记表里的路径`);
    assert.ok(url.length < 80, '弹回地址被撑长了');
  }
  assert.deepEqual(paramsOf(deniedRedirectPath({ side: 'tenant', why: 'permission', pathname: null })), { [DENIED_WHY_PARAM]: 'permission' });
  assert.deepEqual(paramsOf(deniedRedirectPath({ side: 'tenant', why: 'permission' })), { [DENIED_WHY_PARAM]: 'permission' });
});

test('①c 走错门:落点是自己那侧首页,只带 why=side,**不带被拒地址**(话术是固定的)', () => {
  assert.equal(deniedRedirectPath({ side: 'platform', why: 'side', pathname: '/admin/risk-policy' }), '/platform?why=side');
  assert.equal(deniedRedirectPath({ side: 'tenant', why: 'side', pathname: '/platform/tenants' }), '/admin?why=side');
});

// ── ① 纯层:读回 ───────────────────────────────────────────────────────────

test('①d 读回(正向):登记表里的路径 → 出对应中文名与所需权限的中文名', () => {
  const t = deniedNoticeText('tenant', { why: 'permission', denied: '/admin/risk-policy' });
  assert.equal(t, `你没有权限打开「风控策略」(需要「${permissionLabel('settings.manage')}」权限),请联系管理员开通。`);
  // 平台侧也按自己那张登记表查
  const p = deniedNoticeText('platform', { why: 'permission', denied: '/platform/tenants' });
  assert.equal(p, `你没有权限打开「租户管理」(需要「${permissionLabel('tenants.manage')}」权限),请联系管理员开通。`);
});

test('①e 读回(正向):菜单项认多个权限(开奖管理)→ 列全,并说「中的任一项权限」', () => {
  const lottery = TENANT_MENUS.find((m) => m.path === '/admin/lottery') as MenuDef;
  assert.ok(lottery.anyPerms && lottery.anyPerms.length >= 2, '前置断言:开奖管理不再是多权限项,这条用例失去目标');
  const t = deniedNoticeText('tenant', { why: 'permission', denied: '/admin/lottery' }) as string;
  for (const k of [lottery.perm, ...(lottery.anyPerms as string[])]) {
    assert.ok(t.includes(`「${permissionLabel(k)}」`), `没写出权限「${permissionLabel(k)}」`);
  }
  assert.ok(t.includes('中的任一项权限'));
});

test('①f 读回(**反向**):登记表里没有的路径 → 通用话,且**不含参数原文**', () => {
  const evil = ['<script>alert(1)</script>', 'a'.repeat(5000), '//evil.example', 'https://evil.example/x',
    '/admin/nonexistent', '/admin/risk-policy ', '/admin/RISK-POLICY', '/platform/tenants', '"><img src=x onerror=alert(1)>'];
  for (const denied of evil) {
    const t = deniedNoticeText('tenant', { why: 'permission', denied });
    assert.equal(t, GENERIC_PERMISSION, `「${denied.slice(0, 40)}」没有走通用话`);
  }
  // 数组(?denied=a&denied=b)、缺省、空串
  for (const denied of [['/admin/risk-policy', '/admin/users'], undefined, '']) {
    assert.equal(deniedNoticeText('tenant', { why: 'permission', denied }), GENERIC_PERMISSION);
  }
});

test('①g 读回:why 缺省或认不出 → null(不渲染,不占位);数组形态也不认', () => {
  for (const sp of [{}, { why: '' }, { why: 'other' }, { why: 'PERMISSION' }, { why: ['permission'] }, { denied: '/admin/risk-policy' }]) {
    assert.equal(deniedNoticeText('tenant', sp), null, `${JSON.stringify(sp)} 不该渲染提示`);
  }
});

test('①h 走错门话术:平台账号说「属于租户后台」;**租户账号的话术不出现「平台」**(不向租户透露平台后台存在)', () => {
  const p = deniedNoticeText('platform', { why: 'side' }) as string;
  assert.ok(p.includes('租户后台') && p.includes('平台账号不能打开'), p);
  const t = deniedNoticeText('tenant', { why: 'side' }) as string;
  assert.ok(t.includes('打不开'), t);
  assert.doesNotMatch(t, /平台/, '租户侧的走错门提示出现了「平台」—— 那等于向租户确认平台后台存在(PRD 2026-08-12 §3.2,不可逆)');
});

test('①i 每个登记的菜单项:编码 → 读回 → 文案里有它的中文名与它认的每个权限名;租户侧文案不出现「平台」', () => {
  const cases: [('tenant' | 'platform'), readonly MenuDef[]][] = [['tenant', TENANT_MENUS], ['platform', PLATFORM_MENUS]];
  let n = 0;
  for (const [side, menus] of cases) {
    for (const m of menus) {
      const url = deniedRedirectPath({ side, why: 'permission', pathname: m.path });
      const t = deniedNoticeText(side, paramsOf(url));
      assert.ok(t && t !== GENERIC_PERMISSION, `${m.path} 读回来是通用话 —— 登记表里有它却没查到`);
      assert.ok((t as string).includes(`「${m.label}」`), `${m.path} 的话里没有它的中文名「${m.label}」`);
      for (const k of [m.perm, ...(m.anyPerms ?? [])]) {
        assert.ok((t as string).includes(`「${permissionLabel(k)}」`), `${m.path} 的话里没有权限名「${permissionLabel(k)}」`);
      }
      assert.doesNotMatch(t as string, /\*\*|`|<|>/, `${m.path} 的话里有 markdown / 标签记号`);
      if (side === 'tenant') assert.doesNotMatch(t as string, /平台/, `${m.path}:租户侧文案出现「平台」`);
      n++;
    }
  }
  assert.ok(n >= 60, `只覆盖了 ${n} 个菜单项,扫描面可能塌了`);
});

// ── ① 纯层:没有「查看概览」权限时的落点 ──────────────────────────────────────

test('①j 没有 dashboard.view:落点是**他自己能用的第一个菜单项**,不是首页自己', () => {
  // 租户运营:只有「用户与权限」+「审计」→ 菜单登记表顺序里先到的是操作员管理
  const a = noDashboardLanding('tenant', ['operators.manage', 'audit.view']);
  assert.deepEqual(a.landing, { path: '/admin/operators', label: '操作员管理' });
  assert.equal(a.permissionName, permissionLabel(DASHBOARD_PERMISSION), '缺的权限名必须取自权限登记表');
  // 只有 dashboard.view 的极端:首页自己(/admin)排在登记表第一位,必须被排除 → 落到下一项
  const b = noDashboardLanding('tenant', [DASHBOARD_PERMISSION]);
  assert.equal(b.landing?.path, '/admin/services');
  // 平台侧
  const c = noDashboardLanding('platform', ['audit.view']);
  assert.deepEqual(c.landing, { path: '/platform/audit', label: '审计日志' });
});

test('①k 一个可见项都没有 → landing 为 null(页面只显示说明与「联系管理员」);落点不会跨侧', () => {
  assert.equal(noDashboardLanding('tenant', []).landing, null);
  assert.equal(noDashboardLanding('platform', []).landing, null);
  // 平台专属权限交给租户侧的首页 → 租户菜单里没有任何一项认它,不许指到平台页
  assert.equal(noDashboardLanding('tenant', ['tenants.manage']).landing, null);
  assert.ok(noDashboardLanding('tenant', ['operators.manage']).landing?.path.startsWith('/admin/'));
  assert.ok(noDashboardLanding('platform', ['operators.manage']).landing?.path.startsWith('/platform/'));
});

// ── ② 接线:参数只在两处发出 ────────────────────────────────────────────────

test('②a pageGuard:权限不够那一支带原因;未登录 / 走错侧那两支不带', () => {
  const src = codeOnly(readSrc('src/lib/adminSession.ts'));
  const body = fnBody(src, 'pageGuard(', 'pageGuard');
  // 权限不够:redirect 目标来自 deniedRedirectPath,且 why 是 permission、被拒地址取自 x-pathname
  const perm = regionFrom(body, 'if (key && !hasPermission(op, key))', 'return op;', 'pageGuard 权限不够那一支');
  assert.match(perm, /deniedRedirectPath\(\{ side: mine, why: 'permission', pathname: headers\(\)\.get\('x-pathname'\) \}\)/,
    'pageGuard 权限不够那一支没有带原因 —— 没权限的人会被静默弹回(走查 #39)');
  // 未登录 / 走错侧:仍是原来的裸地址
  assert.match(body, /if \(!op\) redirect\(loginPathOf\(want \?\? 'tenant'\)\);/, '未登录那一支被改动了');
  assert.match(body, /if \(want && mine !== want\) redirect\(homePathOf\(mine\)\);/, '走错侧那一支被改动了');
  // 整个文件里只有一处发出参数
  assert.equal((src.match(/deniedRedirectPath\(/g) ?? []).length, 1, 'adminSession 里发出弹回参数的地方不是恰好一处');
});

test('②b AdminRootLayout:只有走错门那一支带 why=side;未登录 / 强制改密 / 强制两步验证三种弹回不带参数', () => {
  const src = codeOnly(readSrc('src/components/admin/AdminRootLayout.tsx'));
  assert.equal((src.match(/deniedRedirectPath\(/g) ?? []).length, 1, 'AdminRootLayout 里发出弹回参数的地方不是恰好一处');
  const gate = regionFrom(src, 'if (!verdict.ok) {', 'const changePwdPath = changePasswordPathOf(side);', 'AdminRootLayout 准入判决那一段');
  assert.match(gate, /verdict\.reason === 'wrong-side'/, '带原因的那支没有绑在 wrong-side 上');
  assert.match(gate, /deniedRedirectPath\(\{ side: sideOfOperator\(operator!\.tenantId\), why: 'side' \}\)/,
    '走错门那一支没有按「自己所在的一侧」带 why=side');
  assert.match(gate, /redirect\(verdict\.redirectTo\);\s*\}?\s*$/, '未登录那一支不再是原样的 redirect(verdict.redirectTo)');
  // 三种「各有自己页面说明」的弹回:目标地址原样、不带任何参数
  for (const re of [
    /if \(operator!\.mustChangePassword && pathname !== changePwdPath\) redirect\(changePwdPath\);/,
    /if \(pathname !== securityPath\) redirect\(securityPath\);/,
    /if \(operator\) redirect\(homePathOf\(sideOfOperator\(operator\.tenantId\)\)\);/,
  ]) assert.match(src, re, `这一支弹回被改动了:${re}`);
});

test('②c accessVerdict 的返回值没被改:走错门仍然只回自己那侧首页(参数在调用处拼)', () => {
  const src = codeOnly(readSrc('src/lib/adminSides.ts'));
  assert.doesNotMatch(src, /adminDeniedNotice|why=|denied/, 'adminSides.ts 里出现了弹回参数 —— 那份纯函数返回值由 test/adminSides.test.ts 钉着,参数只许在调用处拼');
});

// ── ③ 两个首页 ─────────────────────────────────────────────────────────────

for (const [side, file, viewer] of [
  ['tenant', 'src/app/admin/page.tsx', 'tenant'],
  ['platform', 'src/app/platform/page.tsx', 'platform'],
] as const) {
  test(`③-${side}:首页先判「查看概览」权限(不再抛 FORBIDDEN),没有就渲染说明页;读 ?why= 渲染可关闭提示`, () => {
    const src = codeOnly(readSrc(file));
    assert.match(src, /hasPermission\(operator, DASHBOARD_PERMISSION\)/, `${file} 没有先判权限`);
    assert.match(src, new RegExp(`noDashboardLanding\\('${viewer}', operatorPermissions\\(operator\\)\\)`), `${file} 的落点没按自己那侧的菜单算`);
    assert.match(src, /<HomeNoAccess\b/, `${file} 没渲染说明页`);
    assert.match(src, new RegExp(`deniedNoticeText\\('${viewer}', searchParams \\?\\? \\{\\}\\)`), `${file} 没按自己那侧读弹回参数`);
    assert.match(src, /<DeniedNoticeBar\b/, `${file} 没渲染提示条`);
    // 判定与原来 adminScope 抛 FORBIDDEN 的是同一个函数,不另写第二套
    assert.doesNotMatch(src, /adminScope\(/, `${file} 仍在调会抛 FORBIDDEN 的 adminScope`);
    assert.doesNotMatch(src, /throw new Error/, `${file} 自己抛错了`);
  });
}

test('③c 说明页与提示条是 client 组件,不 import 判定层(客户端不许沾 server-only 的引用闭包),提示条可关闭', () => {
  for (const f of ['src/app/admin/HomeNoAccess.tsx', 'src/app/admin/DeniedNoticeBar.tsx']) {
    const src = readSrc(f);
    assert.match(src, /^'use client';/, `${f} 必须是 client 组件(antd 经 RSC 会运行时炸)`);
    assert.doesNotMatch(codeOnly(src), /from '@\/lib\/(?!adminColumnWidths)/, `${f} import 了 lib 判定层`);
  }
  const bar = codeOnly(readSrc('src/app/admin/DeniedNoticeBar.tsx'));
  assert.match(bar, /closable/, '提示条不可关闭');
  assert.match(bar, /replaceState/, '关闭时没有抹掉地址上的参数 —— 刷新会再冒出来');
});
