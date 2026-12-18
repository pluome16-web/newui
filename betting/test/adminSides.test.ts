import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ADMIN_PREFIX, ADMIN_SIDES, sideOfPath, isAdminSurface, sideOfOperator,
  loginPathOf, homePathOf, isLoginPath, accessVerdict,
} from '../src/lib/adminSides';
import { isAdminPath } from '../src/lib/acquisitionSpec';

const ROOT = join(__dirname, '..');

/**
 * 平台后台 / 租户后台的**地址前缀判定**(PRD `2026-08-12-admin-url-split` 批 A)。
 *
 * 这一层替代的是 `TENANT_ONLY_PATHS` —— 一张**零消费者**的清单:注释与测试都写着
 * 「平台超管访问会被重定向」,而那个重定向从来不存在。所以本文件的断言一律钉**行为**,
 * 不钉「某个名字出现在某张表里」——后者正是被替代掉的那种守卫。
 */

test('两侧前缀各自成立,且不互相包含', () => {
  assert.equal(ADMIN_PREFIX.platform, '/platform');
  assert.equal(ADMIN_PREFIX.tenant, '/admin');
  assert.equal(ADMIN_SIDES.length, 2);
  // 一侧是另一侧的前缀的话,`sideOfPath` 会把子集那一侧整个吃掉。
  for (const a of ADMIN_SIDES) {
    for (const b of ADMIN_SIDES) {
      if (a === b) continue;
      assert.ok(!ADMIN_PREFIX[a].startsWith(ADMIN_PREFIX[b]),
        `${ADMIN_PREFIX[a]} 以 ${ADMIN_PREFIX[b]} 开头 —— 两侧会互相吞`);
    }
  }
});

test('前缀匹配精确到路径段 —— /administrators 不算后台', () => {
  assert.equal(sideOfPath('/admin'), 'tenant');
  assert.equal(sideOfPath('/admin/users'), 'tenant');
  assert.equal(sideOfPath('/platform'), 'platform');
  assert.equal(sideOfPath('/platform/tenants'), 'platform');

  // 裸 `startsWith('/admin')` 会把下面这些判成后台 —— 那时的表现是「那一页不渲染玩家外壳、
  // 也不记获客」,而没有任何东西会响(与玩家端规范里 `.au-hall` / `.au-hall-ic` 同一个坑)。
  for (const p of ['/administrators', '/adminx', '/platformx', '/platforms', '/', '/games', '/api/admin/users']) {
    assert.equal(sideOfPath(p), null, `${p} 不该被判成后台`);
  }
});

test('「这是后台地址」只有一个判据,获客判定复用它', () => {
  for (const p of ['/admin', '/admin/users', '/platform', '/platform/tenants']) {
    assert.ok(isAdminSurface(p), `${p} 应判成后台`);
    // acquisitionSpec 的 isAdminPath 必须与它逐个一致 —— 两份实现必然漂移,
    // 而漂移的表现是「平台运营点自己的后台被记成获客流量」,污染渠道效果报表。
    assert.equal(isAdminPath(p), isAdminSurface(p), `${p}:获客判定与后台判据不一致`);
  }
  for (const p of ['/', '/games', '/wallet', '/administrators']) {
    assert.ok(!isAdminSurface(p), `${p} 不该判成后台`);
    assert.equal(isAdminPath(p), isAdminSurface(p), `${p}:获客判定与后台判据不一致`);
  }
});

test('操作员归属只看 tenantId 是不是 null(与 adminScope.isPlatform 同源)', () => {
  assert.equal(sideOfOperator(null), 'platform');
  assert.equal(sideOfOperator('tenant-abc'), 'tenant');
  assert.equal(sideOfOperator(undefined), 'platform'); // 仅类型兜底;准入判定另有三态处理
});

test('登录页与首页各属各侧', () => {
  assert.equal(loginPathOf('platform'), '/platform/login');
  assert.equal(loginPathOf('tenant'), '/admin/login');
  assert.equal(homePathOf('platform'), '/platform');
  assert.equal(homePathOf('tenant'), '/admin');
  assert.ok(isLoginPath('/admin/login') && isLoginPath('/platform/login'));
  assert.ok(!isLoginPath('/admin') && !isLoginPath('/admin/login/x'));
});

test('准入判定:未登录去本侧登录页,走错门回自己那侧首页', () => {
  // 未登录 —— **各自跳自己那一侧**。跳错侧的表现是平台运营被送到租户登录页,
  // 而那个页面按设计不认他的账号(§3.2),于是他会以为自己密码错了。
  assert.deepEqual(accessVerdict({ pathname: '/platform/tenants', operatorTenantId: undefined }),
    { ok: false, reason: 'unauthenticated', redirectTo: '/platform/login' });
  assert.deepEqual(accessVerdict({ pathname: '/admin/users', operatorTenantId: undefined }),
    { ok: false, reason: 'unauthenticated', redirectTo: '/admin/login' });

  // 走错门 —— 回自己那侧首页,**不登出**(自己人误点书签是常态)。
  assert.deepEqual(accessVerdict({ pathname: '/admin/users', operatorTenantId: null }),
    { ok: false, reason: 'wrong-side', redirectTo: '/platform' });
  assert.deepEqual(accessVerdict({ pathname: '/platform/tenants', operatorTenantId: 't1' }),
    { ok: false, reason: 'wrong-side', redirectTo: '/admin' });

  // 各回各家
  assert.deepEqual(accessVerdict({ pathname: '/platform/tenants', operatorTenantId: null }), { ok: true });
  assert.deepEqual(accessVerdict({ pathname: '/admin/users', operatorTenantId: 't1' }), { ok: true });

  // 非后台地址本判定一律不管(玩家端不该被它拦)。
  assert.deepEqual(accessVerdict({ pathname: '/games', operatorTenantId: undefined }), { ok: true });
});

test('**「未登录」与「平台操作员」是两态,不许压成一态**', () => {
  // `undefined`(没登录)与 `null`(平台操作员)在 JS 里都是 falsy。
  // 压成一态的话,**未登录访问平台页会被当成平台身份直接放行** —— 一道认证闸凭空消失,
  // 而所有"正常路径"的用例照样绿(它们都带着真实身份)。
  const anon = accessVerdict({ pathname: '/platform', operatorTenantId: undefined });
  const plat = accessVerdict({ pathname: '/platform', operatorTenantId: null });
  assert.equal(anon.ok, false, '未登录访问平台页必须被拦');
  assert.equal(plat.ok, true, '平台操作员访问平台页应放行');
});

// ── 接线:纯函数守卫不覆盖调用点(纪律 ②⁗)────────────────────────────────
//
// 上面全是纯函数。判定写对而**接错地方**,故障形态一模一样,而且这三处的失败
// 各自只有肉眼或数据对账才看得见 —— 所以逐处单独钉,不合并成一条(纪律 ②⁷)。

test('接线①:根布局的「不渲染玩家外壳」走统一判据', () => {
  const src = readFileSync(join(ROOT, 'src/app/layout.tsx'), 'utf8');
  assert.match(src, /const isBare = isAdminSurface\(pathname\)/,
    'isBare 没走统一判据 —— 漏掉一侧的表现是那个后台被套上极光背景/顶栏三行/底部 Tab,只有打开浏览器才看得见');
});

test('接线②:根布局的 metadata 走统一判据', () => {
  const src = readFileSync(join(ROOT, 'src/app/layout.tsx'), 'utf8');
  assert.match(src, /if \(isAdminSurface\(headers\(\)\.get\('x-pathname'\) \?\? ''\)\) return \{\};/,
    'metadata 没走统一判据 —— 漏掉的表现是后台标签页显示玩家端站点标题');
});

test('接线③:获客判定走统一判据(不是自己再写一份前缀)', () => {
  const src = readFileSync(join(ROOT, 'src/lib/acquisitionSpec.ts'), 'utf8');
  assert.match(src, /export function isAdminPath\(pathname: string\): boolean \{\s*return isAdminSurface\(pathname\);\s*\}/,
    '获客判定自己写了第二份前缀 —— 漏掉一侧的表现是平台运营点自己的后台被记成获客流量,污染渠道报表');
});

test('根布局里不许再出现裸的 /admin 前缀判断', () => {
  const src = readFileSync(join(ROOT, 'src/app/layout.tsx'), 'utf8');
  // 前置断言:文件都没读到的话下面那条负向断言会恒真(纪律 ②ᵃ)。
  assert.ok(src.includes('isAdminSurface'), 'layout.tsx 里没找到统一判据 —— 守卫已失去目标');
  assert.doesNotMatch(src, /startsWith\('\/admin/,
    '又出现了裸的 /admin 前缀判断 —— 那是这次要消灭的「同一句话写三遍」');
});

// ── 两侧的外壳与登录入口(批 A 后半)────────────────────────────────────────
//
// 这一段钉的全是**「同一件事只有一份实现」**。拆地址最容易顺手做的事就是把
// layout / 登录表单复制一份到另一侧 —— 两份一定会漂,而漂掉那一半的失败形态是
// **准入闸静默失效**(某侧忘了改,走错门照样进得去)或**登录话术泄露另一侧的存在**。
// 按侧分开写,不合并成 `some`(纪律 ②⁷:合并之后守的就从「每一侧」变成「还剩至少一侧」)。

const readSrc = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转(本项目踩过三次)。 */
const codeOnly = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

for (const [side, file, home] of [
  ['tenant', 'src/app/admin/layout.tsx', '/admin'],
  ['platform', 'src/app/platform/layout.tsx', '/platform'],
] as const) {
  test(`接线④-${side}:${home} 的 layout 走共用外壳,且只声明自己那一侧`, () => {
    const src = codeOnly(readSrc(file));
    assert.match(src, /AdminRootLayout/, `${file} 没走共用外壳 —— 复制一份准入判定出来,漂掉的那一半会静默放行走错门的人`);
    assert.match(src, new RegExp(`side="${side}"`), `${file} 没声明自己是 ${side} 侧`);
    // 自己再写一遍准入 = 共用外壳白做。判定只许在 AdminRootLayout 里。
    assert.doesNotMatch(src, /getOperator|accessVerdict|redirect\(/,
      `${file} 自己写了准入判定 —— 两份判定必然漂,而漂掉的形态是这一侧的闸悄悄失效`);
  });
}

test('接线⑤:准入判定在共用外壳里走 accessVerdict(不是自己拼前缀)', () => {
  const src = codeOnly(readSrc('src/components/admin/AdminRootLayout.tsx'));
  assert.match(src, /accessVerdict\(\{/, '共用外壳没调 accessVerdict —— 那 12 条纯函数断言就没有任何调用点在用');
  assert.match(src, /redirect\(verdict\.redirectTo\)/, '拿到判决却没按它跳 —— 判决对、跳错地方,故障形态一模一样(纪律 ②⁗)');
  // **三态**:未登录必须是 undefined,不能写成 `operator?.tenantId`(那会把未登录压成 null = 平台身份)。
  assert.match(src, /operator \? operator\.tenantId : undefined/,
    '未登录被压成了平台身份 —— 未登录访问平台页会被直接放行,而所有带真实身份的用例照样绿');
});

for (const [side, file] of [
  ['tenant', 'src/app/admin/login/page.tsx'],
  ['platform', 'src/app/platform/login/page.tsx'],
] as const) {
  test(`接线⑥-${side}:登录页只是壳,表单不许各写一份`, () => {
    const src = codeOnly(readSrc(file));
    assert.match(src, /AdminLoginForm/, `${file} 没用共用表单`);
    assert.match(src, new RegExp(`side="${side}"`), `${file} 没声明自己是 ${side} 侧 —— 会把人登进另一侧`);
    // 与 memberCenter ④ 同一判据:出现这些就是又写了一遍。
    assert.doesNotMatch(src, /<Form|fetch\(/, `${file} 自己又写了一份登录表单 —— 改两步验证/错误提示时只会想起改一处`);
  });
}

test('接线⑦:租户登录页的话术不许泄露平台后台的存在', () => {
  const src = codeOnly(readSrc('src/app/admin/login/page.tsx'));
  assert.ok(src.includes('AdminLoginForm'), '前置断言:没读到目标文件');
  // 租户运营看得到这一页。出现「平台」= 告诉他们平台后台存在,而那是不可逆的(PRD §3.2)。
  assert.doesNotMatch(src, /平台/, '租户登录页出现了「平台」——「租户不知道平台后台存在」正是分两个入口的目的');
});

test('接线⑧:登录接口按侧校验,且走错门与密码错**同一句话**', () => {
  const src = codeOnly(readSrc('src/app/api/admin/auth/login/route.ts'));
  assert.match(src, /sideOfOperator\(operator\.tenantId\) !== side/,
    '登录接口不认「从哪个入口来的」—— 两个登录页就只是两张长得不同的皮');
  // **承重的是这一句**:回话必须复用 `invalid()`(账号或密码错误)。
  // 写成「请去平台后台登录」的话,一次尝试就把平台后台的存在与地址告诉了租户运营。
  assert.match(src, /!== side\) return invalid\(\);/,
    '走错门回了一句专门的话 —— 那等于向租户确认了平台后台的存在(不可逆),而自己人走错门只是多试一次');
});

test('平台侧的三个落点真的存在(否则走错门会被跳到 404)', () => {
  // `accessVerdict` 把平台操作员从 `/admin/*` 赶回 `/platform` —— 那儿没有页面的话,
  // 表现是「平台运营登录后什么都看不到」,而所有纯函数断言照样全绿。
  for (const p of ['src/app/platform/layout.tsx', 'src/app/platform/page.tsx', 'src/app/platform/login/page.tsx']) {
    assert.ok(existsSync(join(ROOT, p)), `${p} 不存在 —— 平台侧被赶回一个 404`);
  }
});

// ── 批 C:共用页拆成两份 ──────────────────────────────────────────────
//
// 拆页最大的风险不是难看,是**能力消失**:某一侧的页面拆完之后没被建出来,或者
// 建了却没渲染那个组件 —— 而菜单、typecheck、单测全都不会响,表现是运营某天要用
// 某个功能,发现哪儿都找不到了(拆页纪律第 5 条)。
//
// 所以这里钉的是**「组件真的被渲染」**,不是「文件存在」;而且**按侧各写一条**——
// 合成一条 `some` 的话,删掉其中一侧照样绿(纪律 ②⁷)。

/** 两侧都有的页面:目录名 → 那一页必须渲染的组件。
 *  ⚠️ **2026-09-15 PO 定**:`analytics`(行为数据)与 `risk`(风控告警/总览)两项
 *  已从这张表移除 —— 平台侧页面删除,只剩租户侧 `/admin/analytics`、`/admin/risk`。
 *  它们随之改由下面「每个租户专属页都自带租户侧闸」那条覆盖(两个页面本来就已经
 *  声明 `side: 'tenant'`,不需要额外改代码)。 */
const SHARED_PAGES: Readonly<Record<string, string>> = {
  '': 'DashboardView',            // 概览:两侧各看各的,平台版渲染跨租户聚合
  games: 'GamesClient',
  operators: 'OperatorsClient',
  roles: 'OperatorsClient',
  notifications: 'AdminNotificationsClient',
  reports: 'ReportsClient',
  audit: 'AuditTable',
  services: 'ServicesClient',
  'deployment-guide': 'DeploymentGuideClient',
  security: 'AdminTwoFactor',
  // 「修改密码」与「账号安全」同一类:管的是**你自己这个账号**,与你在哪一侧无关,
  // 所以两侧各有一个 page.tsx、共用同一份表单组件(2026-08-27 加)。
  'change-password': 'ChangePasswordForm',
};

test('共用页清单是 11 项(少了说明有页面在拆的过程中掉了)', () => {
  assert.equal(Object.keys(SHARED_PAGES).length, 11);
});

for (const [dir, component] of Object.entries(SHARED_PAGES)) {
  for (const side of ADMIN_SIDES) {
    const file = `src/app/${side === 'platform' ? 'platform' : 'admin'}${dir ? `/${dir}` : ''}/page.tsx`;
    test(`拆页-${side}:${dir || '(概览)'} 这一页真的渲染了 ${component}`, () => {
      assert.ok(existsSync(join(ROOT, file)), `${file} 不存在 —— ${side} 侧丢了这个能力`);
      const src = codeOnly(readSrc(file));
      assert.match(src, new RegExp(`<${component}\\b`),
        `${file} 里没有渲染 ${component} —— 文件在但没人 import 正是「能力消失」的形态`);
    });
  }
}

test('平台侧每一页都自报 side —— 准入不许只靠上一层 layout', () => {
  // `AdminRootLayout` 已经用 `accessVerdict` 挡过一次。这里再要求页面自己声明,
  // 是因为**数据隔离是本项目铁律**:上一层改坏了,这些页面会静默地对错误的人渲染,
  // 而 typecheck 与单测都看不见。代价是一行。
  //
  // `security`(我的账号安全)**刻意豁免**:它管的是「你自己这个账号」,与你在哪一侧无关 ——
  // 挂了 side 反而会让走错门的人连自己的两步验证都开不了。
  // 「修改密码」与 `security` 同理豁免:它是**首次登录强制改密**唯一放行的落点,
  // 挂上 side 会让「走错门的人」连改密码都做不到 —— 而强制态下他没有别的去处,
  // 那就是把人锁死在一个空页面上。
  const EXEMPT = new Set(['security', 'change-password', '']);
  let checked = 0;
  for (const dir of Object.keys(SHARED_PAGES)) {
    if (EXEMPT.has(dir)) continue;
    const src = codeOnly(readSrc(`src/app/platform/${dir}/page.tsx`));
    assert.match(src, /side: 'platform'/,
      `src/app/platform/${dir}/page.tsx 没有自己声明 side —— 准入全押在 layout 上了`);
    checked++;
  }
  // 前置断言:豁免表被写宽的话上面的循环会空转而全绿(纪律 ②ᶻ″)。
  assert.ok(checked >= 7, `只检查了 ${checked} 页,豁免表可能被写宽了`);
});

test('拆的是装配,**不是展示组件** —— 两侧共用同一份,不许各抄一份', () => {
  // 抄成两份必然漂,而漂掉的形态是同一笔钱在两个后台长得不一样。
  // 判据:平台侧的页面**只有 page.tsx**,展示组件仍住在 admin 那边被它 import。
  for (const dir of Object.keys(SHARED_PAGES)) {
    if (!dir) continue; // 概览的两个视图组件本来就分属两侧,不在此列
    const files = readdirSync(join(ROOT, 'src/app/platform', dir));
    // 前置断言(T08):目录读成空时下面那条 deepEqual 也会红,但报的是「多了展示组件」,
    // 把人引去查平台侧目录而不是扫描器(纪律 ②ᵉ:点不到名的红不算数)。
    assert.ok(files.length > 0, `前置断言:扫描面为空 —— src/app/platform/${dir} 一个文件都没读到`);
    assert.ok(files.includes('page.tsx'), `前置断言:src/app/platform/${dir} 的扫描面里没有 page.tsx —— 扫描面塌了`);
    assert.deepEqual(files, ['page.tsx'],
      `src/app/platform/${dir} 下多了 ${files.filter((f) => f !== 'page.tsx').join(', ')} —— ` +
      '展示组件被抄了一份到平台侧,两份一定会漂');
  }
});

// ── 批 D:`TENANT_ONLY_PATHS` 退役,由**目录结构**接手 ──────────────────────
//
// 那张清单列了 25 条「仅租户」路径,注释写着「平台超管访问会被重定向」。
// 实际状况(2026-08-13 逐页核过)两个方向都是虚的:
//   · 它**在 `src/` 里零消费者** —— 没有任何代码读它,重定向不是它做的;
//   · 25 条里 **2 条(`/admin/llm`、`/admin/support`)那时一道闸都没有**
//     ——没有会话检查、没有权限检查、也没有租户检查;另外 5 条各自手写了一份;
//   · 而两个真·租户专属页(`/admin/promo-rules`、`/admin/user-profile`)从没被登记。
//
// 「加一页忘了登记不会红,登记了没人执行也不会红」——所以判据换成**目录结构**:
// `/admin` 下不是共用页的,就是租户专属页,必须自己带租户侧闸。没有清单可漏登记。

/** `/admin` 下**不属于**租户专属的目录:共用页(见 SHARED_PAGES)+ 登录页。 */
const ADMIN_NOT_TENANT_ONLY = new Set([...Object.keys(SHARED_PAGES), 'login']);

test('**每个租户专属页都自带租户侧闸** —— 判据是目录结构,不是一张要人维护的清单', () => {
  const dirs = readdirSync(join(ROOT, 'src/app/admin'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(ROOT, 'src/app/admin', e.name, 'page.tsx')))
    .map((e) => e.name)
    .filter((d) => !ADMIN_NOT_TENANT_ONLY.has(d));

  // 前置断言:目录扫不到 / 排除表被写宽的话,下面的循环会空转而全绿(纪律 ②ᶻ″)。
  assert.ok(dirs.length >= 20, `只扫到 ${dirs.length} 个租户专属页,扫描面可能塌了`);

  const naked: string[] = [];
  for (const d of dirs) {
    const src = codeOnly(readSrc(`src/app/admin/${d}/page.tsx`));
    // 两种写法都算:`pageGuard(..., { side: 'tenant' })` 或老的 `{ tenantOnly: true }`
    // (后者在 pageGuard 里就是前者的别名,行为完全一致)。
    if (!/side:\s*'tenant'|tenantOnly:\s*true/.test(src)) naked.push(`/admin/${d}`);
  }
  assert.deepEqual(naked, [],
    '这些租户专属页没有租户侧闸 —— 平台运营能打开一个不属于他的页面,' +
    `而页面看起来一切正常(数据由接口的 tenantOnly 兜着,但人已经站错了地方):${naked.join(', ')}`);
});

test('租户专属页都有菜单入口 —— 进得去但点不到,等于没做', () => {
  // 这条继承自被删清单的那个断言(它当年守的是对的,只是挂在一张会漂的表上)。
  const src = readSrc('src/lib/permissions.ts');
  const i = src.indexOf('export const TENANT_MENUS: MenuDef[] = [');
  assert.ok(i > 0, '前置断言:没找到租户菜单表');
  const menu = new Set([...src.slice(i, src.indexOf('\n];', i)).matchAll(/path: '([^']+)'/g)].map((m) => m[1]));
  assert.ok(menu.size >= 30, `租户菜单只解析出 ${menu.size} 项,解析口径可能变了`);

  const dirs = readdirSync(join(ROOT, 'src/app/admin'), { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(ROOT, 'src/app/admin', e.name, 'page.tsx')))
    .map((e) => e.name)
    .filter((d) => !ADMIN_NOT_TENANT_ONLY.has(d));
  // 前置断言(T08 · S-04):下面是「零命中」断言,目录读成空时它恒绿。上一条测试的下界守的是
  // 它自己那一次 readdirSync,管不到这一行。已知实例取一个真·租户专属页。
  assert.ok(dirs.length >= 20, `前置断言:扫描面为空或塌了,只扫到 ${dirs.length} 个租户专属页`);
  assert.ok(dirs.includes('promo-rules'), '前置断言:扫描面里没有 promo-rules(租户专属页)—— 扫描面塌了');
  // **入口在头像下拉、不在左菜单的租户专属页**(登记式,不是放行):判定的意图一直是「进得去就要点得到」,
  // 而不是「必须是左菜单」。「我的通知」(TW3,2026-09-21,PO 裁定方案 A)不属于任何权限,所以不进权限菜单表,
  // 入口是头像下拉 —— 这里登记它,**并去外壳里核实那条跳转真的在**(登记了没人渲染 = 又回到进得去点不到)。
  // 与 `security` / `change-password` 那两个共用页的入口是同一个地方,只是它们有平台侧的同名页所以在 SHARED_PAGES 里。
  const AVATAR_MENU_PAGES = ['inbox'];
  const shell = codeOnly(readSrc('src/app/admin/AdminShell.tsx'));
  for (const d of AVATAR_MENU_PAGES) {
    assert.ok(dirs.includes(d), `登记的头像菜单页 ${d} 已不是租户专属页 —— 登记项该删了(陈旧的登记会静默变成放行)`);
    assert.ok(shell.includes(`router.push(\`\${ADMIN_PREFIX[side]}/${d}\`)`),
      `/admin/${d} 登记了头像菜单入口,但外壳里没有到它的跳转 —— 进得去但点不到`);
  }
  const orphan = dirs.filter((d) => !menu.has(`/admin/${d}`) && !AVATAR_MENU_PAGES.includes(d)).map((d) => `/admin/${d}`);
  assert.deepEqual(orphan, [], `这些页面存在但左菜单里没有入口:${orphan.join(', ')}`);
});

test('两侧共用的外壳里不许写死某一侧的地址', () => {
  // `AdminShell` 两侧都渲染。里面写死 `/admin/...` 的失败形态**都很像「按钮坏了」**:
  //  · 登出 → 平台运营被送到租户登录页,而那个页面按设计不认他的账号(PRD §3.2),
  //    他只会以为自己密码错了 —— 这条最阴,因为它发生在他已经登出、无法自证的时刻;
  //  · 账号安全 → 点进去被准入闸弹回首页。
  // 两条都不报错。所以判据是:外壳里的跳转一律从 `adminSides` 取,不许出现字面前缀。
  const src = codeOnly(readSrc('src/app/admin/AdminShell.tsx'));
  assert.ok(src.includes('loginPathOf') && src.includes('ADMIN_PREFIX'),
    '前置断言:外壳没在用 adminSides 的地址口径 —— 守卫已失去目标');
  assert.doesNotMatch(src, /router\.push\(\s*['"`]\/(admin|platform)/,
    '共用外壳里出现了写死某一侧的跳转 —— 另一侧的人点了会走进一扇打不开的门,而且不报错');
});

test('`TENANT_ONLY_PATHS` 这个名字不许回来', () => {
  // 删一个机制,要连它的名字一起删(纪律 ②ᶻ)—— 否则下一个人会照着它再造一张清单。
  const src = readSrc('src/lib/permissions.ts');
  assert.doesNotMatch(src, /TENANT_ONLY_PATHS/,
    '`TENANT_ONLY_PATHS` 又回来了 —— 它的职责已由「目录结构 + 每页自带闸」接手,再列一张表就是回到零消费者那天');
  assert.ok(src.includes('export const TENANT_MENUS'), '前置断言:没读到目标文件');
});

/**
 * **纯层不许被 `server-only` 污染。**
 *
 * 一旦它(或它的依赖)引到 `server-only`,`tsx --test` 下 import 会让**整个测试文件中止**,
 * 而汇总只报 fail 数 —— 表现是「这一层零覆盖且没人知道」(纪律 ②ᶜ,项目为此有过 14 个文件零覆盖)。
 * 另外它还要能在 middleware(edge runtime)里跑,那里没有 Node API。
 */
test('adminSides 保持纯净(不引 server-only、不碰 prisma)', () => {
  const src = readFileSync(join(ROOT, 'src/lib/adminSides.ts'), 'utf8');
  assert.doesNotMatch(src, /^\s*import 'server-only'/m, "adminSides 引了 server-only —— 整个测试文件会中止");
  assert.doesNotMatch(src, /from '\.\/prisma'/, 'adminSides 引了 prisma —— 它必须是纯判定层');
  assert.ok(src.includes('export function sideOfPath'), '前置断言:没读到目标文件');
});

/**
 * **注释不许再断言「平台操作员进得去租户页」**(2026-09-01 盘点 #7)。
 *
 * 那句话在本文件的头注释里活了很久,而且是**用来论证「两层都要留」的论据** ——
 * 下一个人读它会推出「前缀这一层没真拦住什么,`accessVerdict` 是冗余的」,而那正是删掉它的理由。
 * 实机复核(平台超管在 `admin.localhost`):`/admin/users` → 307 → `/platform`,前缀层确实在挡。
 *
 * 判定分两条,**缺任一条这个守卫都会变成恒真**:
 *  ① 行为断言(上面「走错门」那组已经钉了 `/admin/users` + 平台身份 → wrong-side);
 *  ② 本条:源码里不许再出现那句话 —— 但**要放过带「勘误」的行**,
 *     否则"保留旧说法以便下一个人知道错在哪"这件事本身会触发守卫(纪律 ②ʸ,项目一天栽过六次)。
 */
test('#7 注释不许再声称「平台操作员仍然进得去 /admin/*」(勘误行豁免)', () => {
  const src = readFileSync(join(ROOT, 'src/lib/adminSides.ts'), 'utf8');
  const lines = src.split('\n');

  // 前置断言:目标真的在这个文件里,别在空集上逐条通过
  assert.ok(lines.some((l) => l.includes('域名管「人」')), '前置断言:没读到那段头注释,守卫在空转');
  assert.ok(lines.some((l) => l.includes('勘误')), '前置断言:勘误留痕没了 —— 旧说法被直接删掉,下一个人不知道错在哪');

  const offenders = lines
    .map((l, i) => ({ l, n: i + 1 }))
    .filter(({ l }) => !l.includes('勘误'))          // 勘误留痕豁免(②ʸ)
    .filter(({ l }) => /仍然进得去|仍然可以进|照样进得去/.test(l));

  assert.deepEqual(offenders.map((o) => o.n), [],
    `这些行又在声称平台操作员进得去租户页,而实机是 307 弹回 /platform:${offenders.map((o) => `${o.n}: ${o.l.trim()}`).join(' | ')}`);
});

/**
 * **两道门禁的拒绝口径必须一致**(2026-09-01 盘点 #6)。
 *
 * 后台登录有两处「走错门」:走错**登录入口**(side 不符)与走错**域名**(域名分离)。
 * 前者一直回「账号或密码错误」,注释写了三行为什么必须这样 ——
 * 「回一句『请去平台后台登录』等于向租户运营确认了平台后台的存在,而那是不可逆的」。
 * 而后者曾经明说「请在平台后台域名登录」,**正是前者明令禁止的那句**,且它出现在
 * 密码校验通过之后 —— 同时确认了「凭据有效」和「账号属于哪一侧」。
 *
 * 这条钉**落点**不钉文案:文案会改,「两处走错门只有一种回话」不会变。
 */
test('#6 域名分离被拒时,回话与「走错入口」同一口径(不提示去哪个门)', () => {
  const src = readFileSync(join(ROOT, 'src/app/api/admin/auth/login/route.ts'), 'utf8');
  // 只看代码行:注释里要留痕说明旧写法错在哪,不能因此判红(纪律 ②ʸ)
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  assert.match(code, /operatorMatchesContext\(/, '前置断言:没找到域名分离那道闸,守卫在空转');
  assert.match(code, /sideOfOperator\(operator\.tenantId\) !== side/, '前置断言:没找到走错入口那道闸');

  for (const leak of ['请在平台后台域名登录', '请在该租户的后台域名登录']) {
    assert.ok(!code.includes(leak),
      `登录返回里又出现「${leak}」—— 它在密码校验之后,等于确认了凭据有效且账号属于哪一侧;` +
      '与同文件「走错入口」那道闸的口径相反');
  }
  // 两道闸都必须走同一个 invalid();数一下它至少被三处用到(密码错 / 走错入口 / 走错域名)
  assert.ok((code.match(/return invalid\(\);/g) ?? []).length >= 3,
    'invalid() 的落点少于 3 处 —— 有一道门禁没走统一口径');
});
