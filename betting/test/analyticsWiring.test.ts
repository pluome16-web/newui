import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PERMISSIONS, PLATFORM_MENUS, TENANT_MENUS } from '../src/lib/permissions';

// 埋点查询面的**接线**守卫(PRD 2026-08-02-analytics-query)。
//
// 纯口径的断言在 `analyticsSpec.test.ts`;这里守的是「口径写对了但接错了地方」——
// 项目记过这条(②⁗):抽出纯函数之后要再补一条钉住调用点的断言,
// 否则重构时把调用改错,守卫不会响,而故障形态一模一样。
//
// 源码守卫的已知局限(②ˣ):它证明不了字符串指的东西是什么。所以**行为层面的
// 权限与隔离由 `scripts/e2e-analytics.ts` 真跑一遍**,这里只钉"该出现的接线在不在"。

const read = (p: string) => readFileSync(p, 'utf8');
/** 去掉注释行 —— 「注释也算命中」栽过一次(#233),不能让说明文字把守卫喂饱。 */
function codeOnly(src: string): string {
  let inBlock = false;
  return src.split('\n').filter((l) => {
    const t = l.trim();
    if (inBlock) { if (t.includes('*/')) inBlock = false; return false; }
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; return false; }
    return !t.startsWith('//') && !t.startsWith('*');
  }).join('\n');
}

test('新权限已登记,且与 reports.view 是两个 key(能看报表 ≠ 能看行为轨迹)', () => {
  const keys = PERMISSIONS.map((p) => p.key);
  assert.ok(keys.includes('analytics.view'), 'analytics.view 没进权限表 —— 角色编辑里就配不了它');
  assert.ok(keys.includes('reports.view'), 'reports.view 不见了?');
  assert.notEqual('analytics.view', 'reports.view');
});

test('租户菜单必须有入口,且挂新权限', () => {
  // ⚠️ **勘误(2026-09-15 PO 定)**:本条原写「两张菜单表都要有入口」,平台侧那一半
  // 已随「平台后台删除行为数据页」推翻 —— 与「审批待办」同一种非对称:守卫要钉的是
  // 「平台侧没有这个入口」,而不是「两张菜单表都要有」(见下一条)。
  // 2026-08-02 实测:初版只加了租户表,平台超管点不到这个页面,这条守卫当场抓到 ——
  // 那次事故的教训(接口放行了但菜单没入口 = 能力存在却谁也点不到)对租户侧仍然成立。
  const item = TENANT_MENUS.find((m) => m.path === '/admin/analytics');
  assert.ok(item, '租户菜单里没有行为数据页 —— 页面存在但点不到,等于没做');
  assert.equal(item!.perm, 'analytics.view',
    `租户菜单挂在 ${item!.perm} 上 —— 挂成 reports.view 的话所有能看报表的人都能看玩家行踪`);
});

test('平台菜单不再有行为数据入口(2026-09-15 PO 定删除,与审批待办同一种非对称)', () => {
  assert.ok(!PLATFORM_MENUS.some((m) => m.path === '/platform/analytics'),
    '平台菜单里不该再有行为数据 —— 页面已删除,菜单还指着它的话构建会红');
});

test('页面服务端闸是 analytics.view', () => {
  const src = codeOnly(read('src/app/admin/analytics/page.tsx'));
  assert.match(src, /pageGuard\('analytics\.view'/, '没有服务端权限闸,或用了别的 key');
});

// ── 口径⑤:平台侧不给单人明细 ────────────────────────────────────────────
test('明细与时间线两个接口都带 tenantOnly —— 平台侧被现成的闸挡住', () => {
  for (const p of ['events', 'timeline']) {
    const src = codeOnly(read(`src/app/api/admin/analytics/${p}/route.ts`));
    assert.match(src, /adminScope\('analytics\.view',\s*\{\s*tenantOnly:\s*true\s*\}\)/,
      `${p} 接口没有 tenantOnly —— 平台超管就能拉到玩家逐条行为(口径⑤被绕过)`);
  }
});

test('聚合两个接口**不**带 tenantOnly(平台要能看聚合,否则等于把平台侧整块砍掉)', () => {
  for (const p of ['funnel', 'overview']) {
    const src = codeOnly(read(`src/app/api/admin/analytics/${p}/route.ts`));
    assert.doesNotMatch(src, /tenantOnly:\s*true/,
      `${p} 接口误加了 tenantOnly —— 平台侧看不到任何聚合了`);
  }
});

test('时间线接口**同时**要 users.view —— 不能因为多了新权限反而绕过旧的', () => {
  const src = codeOnly(read('src/app/api/admin/analytics/timeline/route.ts'));
  assert.match(src, /hasPermission\(operator, 'users\.view'\)/,
    '只判了 analytics.view —— 有它但没有 users.view 的角色会从这条路看到用户数据,而用户列表那边是进不去的');
});

test('时间线接口先确认这个人属于本租户(越权要给"无权"而不是"查无数据")', () => {
  const src = codeOnly(read('src/app/api/admin/analytics/timeline/route.ts'));
  assert.match(src, /tenantId:\s*operator\.tenantId/,
    '没有校验 userId 归属 —— 拿别租户的 id 过来会得到一个看起来正常的空结果');
});

// ── 时间窗后端再校验 ──────────────────────────────────────────────────────
test('四个接口都在后端校验时间窗(前端限制不是限制)', () => {
  for (const p of ['funnel', 'overview', 'events', 'timeline']) {
    const src = codeOnly(read(`src/app/api/admin/analytics/${p}/route.ts`));
    assert.match(src, /checkWindow\(/, `${p} 没校验时间窗 —— 直接传 days=365 就绕过去了`);
    // 光调用不够:结果要真的用来拒绝(判定构成 if + 命中后 return)
    assert.match(src, /if \(!w\.ok\) return jsonError\(w\.reason\)/,
      `${p} 调了 checkWindow 但没用它的结果 —— 与「假配置面」同形状`);
  }
});

// ── 下拉从注册表派生(口径⑥)────────────────────────────────────────────
test('事件类型下拉在服务端由注册表生成,客户端不另抄一份', () => {
  const page = codeOnly(read('src/app/admin/analytics/page.tsx'));
  assert.match(page, /eventTypeOptions\(\)/, '下拉不是从注册表派生的');
  const client = codeOnly(read('src/app/admin/analytics/AnalyticsClient.tsx'));
  assert.doesNotMatch(client, /EVENT_TYPES/,
    '客户端自己引了注册表 —— 两处各算一份,迟早漂');
});

// ── 空态与失败态(admin-design + 画像摘要那批的教训)──────────────────────
test('空态不许是裸「暂无数据」,且要说清"为什么是空的"', () => {
  const src = read('src/app/admin/analytics/AnalyticsClient.tsx');
  assert.doesNotMatch(src, /text="暂无数据"/, '出现了裸「暂无数据」—— 运营分不出"系统没收到"和"这个条件下确实没有"');
  assert.match(src, /埋点自 2026-08-02 起才开始收集/, '全空态没说清埋点是哪天开始收的');
  assert.match(src, /换个时间段或放宽筛选/, '筛空态没给下一步动作');
});

test('加载失败是常驻可重试的错误条,不是一闪而过的 toast(卡片不许空着)', () => {
  const src = codeOnly(read('src/app/admin/analytics/AnalyticsClient.tsx'));
  assert.match(src, /type="error"[\s\S]{0,200}重试/,
    '失败态没有常驻错误条 + 重试 —— 会退化成"卡片一直空着",与真的没数据分不清');
});

// ── 360 抽屉:钉「组件被渲染」而不是「文件存在」(admin-design 拆页纪律)──
test('行为时间线真的被 360 抽屉渲染了', () => {
  const src = codeOnly(read('src/app/admin/users/Profile360Drawer.tsx'));
  assert.match(src, /function UserTimeline\(/, '时间线组件不存在');
  assert.match(src, /<UserTimeline\s/, '组件写了但没人渲染 —— 这正是"能力消失"的形态,typecheck 与单测都不会响');
});

// ── 隔离:查询层不许有裸查询 ──────────────────────────────────────────────
test('查询层每个导出函数都以 tenantId 收口,没有"可选租户"的口子', () => {
  const src = codeOnly(read('src/lib/analyticsQuery.ts'));
  const exported = [...src.matchAll(/export async function (\w+)\(/g)].map((m) => m[1]);
  assert.ok(exported.length >= 4, `只扫到 ${exported.length} 个导出函数,扫描器八成坏了`);
  // **按函数体扫,不按调用点扫。**
  // 按调用点扫过一版,红在两处**误报**上:`where` 是上面拼好的变量、`...base` 是展开 ——
  // 源码守卫看不穿它们指的是什么(②ˣ)。把守卫放宽到"接受 where 变量"就等于假绿,
  // 所以改成粗一档但不会误判的口径:**碰事件表的函数体里必须出现租户作用域**。
  // 真正的隔离证明在 `scripts/e2e-analytics.ts`(跨租户真查一次),这里只拦"整个函数
  // 从头到尾没提过 tenantId"这种明显漏。
  const bodies = src.split(/(?=export async function |^async function |^function )/m);
  let scanned = 0;
  for (const b of bodies) {
    if (!b.includes('prisma.analyticsEvent.')) continue;
    scanned++;
    const name = b.match(/function (\w+)/)?.[1] ?? '(匿名)';
    assert.match(b, /tenantId/, `函数 ${name} 里查了事件表却从头到尾没有租户作用域`);
  }
  assert.ok(scanned >= 4, `只扫到 ${scanned} 个碰事件表的函数,扫描器八成坏了`);
});
