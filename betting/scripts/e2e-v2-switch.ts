// 新版玩家前端 /v2 的租户开关 —— 路由守卫的 HTTP 层 E2E(betting_test 专用)。
// PRD `docs/prd/2026-12-19-new-ui-v2-integration.md` §3.2 · §3.4 · §4;战役验收清单 A1 A2 A9。
//
// 前置:另起一个指向 betting_test 的实例。手动跑:
//   node scripts/withTestEnv.mjs -- npx next dev -p 3510
//   node scripts/withTestEnv.mjs -- env BASE_URL=http://localhost:3510 npx tsx scripts/e2e-v2-switch.ts
// 回归聚合器 `npm run test:rewards` 起实例后带 BASE_URL 跑它。
//
// 为什么要走 HTTP:「开关关 → /v2 下任何地址 404」长在路由布局里(服务端组件 + notFound()),
// 只有真实实例按 Host 解析租户、真的渲染一次才看得到状态码;纯函数测试只覆盖读取函数本身。
//
// 夹具:每个租户绑一个本次运行独有的域名(`uniqueHost`,理由见 `e2eHostRequest.ts` 头注释:被测服务有租户缓存,
// 复用已请求过的域名会在头几秒拿到旧租户),开关值在建租户时就写好,运行中不改 —— 不依赖缓存失效时机。
// 夹具租户自建、`trackTenant` 登记,成功与异常两条出口都删。

import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';
import { uniqueHost, getWithHost } from './e2eHostRequest';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3510';

// 旧玩家外壳的两个标志:顶栏与手机底部 Tab(`TopBar` / `MobileTabBarClient` 的根类)。
const OLD_TOPBAR = 'class="au-topbar';
const OLD_TABBAR = 'class="au-tabbar';
// 电脑端(≥1024px)外壳:顶部主导航与页脚(`PcNavClient` / `PcFooter` 的根类)。
const OLD_PC_NAV = 'class="pc-nav';
const OLD_PC_FOOTER = 'class="pc-footer';
// /v2 首页的稳定标志:访客版根元素的 `data-screen="guest"`(P2 把占位页换成首页后,原「新版玩家前端」字样已不在;D-675)。
const PLACEHOLDER = 'data-screen="guest"';

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

type Case = { label: string; config: Prisma.InputJsonValue; host: string };

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(见文件头)`);

  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const mk = async (key: string, label: string, config: Prisma.InputJsonValue): Promise<Case> => {
    const tenant = await prisma.tenant.create({ data: { slug: `e2e-v2-${key}-${stamp}`, name: `v2 开关 E2E ${key}`, config } });
    trackTenant(tenant.id); // 建完立刻登记:收尾挂在「跑完」上,不挂在「跑绿」上
    const host = uniqueHost(`e2e-v2-${key}-`);
    await prisma.tenantDomain.create({ data: { tenantId: tenant.id, host } });
    return { label, config, host };
  };
  const on = await mk('on', 'A 开(playerUiV2: true)', { playerUiV2: true });
  const missing = await mk('missing', 'B 没配过(缺键)', { brandName: 'v2 E2E 乙站' });
  const off = await mk('off', 'C 关(playerUiV2: false)', { playerUiV2: false });
  const str = await mk('str', 'D 字符串 "true"', { playerUiV2: 'true' });

  // ── ① 开着:/v2 → 200,渲染占位页,且不套旧外壳 ──────────────────────────────
  const a = await getWithHost(BASE, on.host, '/v2');
  assert.equal(a.status, 200, `${on.label}:/v2 应 200,实为 ${a.status}`);
  assert.ok(a.text.includes(PLACEHOLDER), `${on.label}:/v2 没渲染占位页`);
  assert.ok(!a.text.includes(OLD_TOPBAR), `${on.label}:/v2 被套上了旧顶栏(根布局 isBare 没认 /v2)`);
  assert.ok(!a.text.includes(OLD_TABBAR), `${on.label}:/v2 被套上了旧底部 Tab(根布局 isBare 没认 /v2)`);
  assert.ok(!a.text.includes(OLD_PC_NAV), `${on.label}:/v2 被套上了旧电脑端主导航(根布局 isBare 没认 /v2)`);
  assert.ok(!a.text.includes(OLD_PC_FOOTER), `${on.label}:/v2 被套上了旧电脑端页脚(根布局 isBare 没认 /v2)`);
  ok(`${on.label}:/v2 → 200,占位页在,旧顶栏 / 底部 Tab / 电脑端主导航 / 页脚都不在`);

  // ── ② 关着(缺键 / false / 字符串 "true"):/v2 与 /v2 子路径一律 404 ─────────────
  for (const c of [missing, off, str]) {
    for (const path of ['/v2', '/v2/login', '/v2/games/slots']) {
      const r = await getWithHost(BASE, c.host, path);
      assert.equal(r.status, 404, `${c.label}:${path} 应 404(开关关),实为 ${r.status}`);
      assert.ok(!r.text.includes(PLACEHOLDER), `${c.label}:${path} 404 页里出现了 /v2 的内容`);
    }
    ok(`${c.label}:/v2、/v2/login、/v2/games/slots 都 404`);
  }

  // ── ③ 两个租户同一时刻:A 开 → 200,B 没配 → 404(开关只看本租户的 config)──────
  for (let round = 1; round <= 2; round++) {
    const [ra, rb] = await Promise.all([getWithHost(BASE, on.host, '/v2'), getWithHost(BASE, missing.host, '/v2')]);
    assert.equal(ra.status, 200, `第 ${round} 轮并发:${on.label} 的 /v2 应 200,实为 ${ra.status}`);
    assert.equal(rb.status, 404, `第 ${round} 轮并发:${missing.label} 的 /v2 应 404(B 租户 404),实为 ${rb.status}`);
  }
  ok('两个租户同一时刻请求:A 的 /v2 200、B 的 /v2 404(两轮)');

  // ── ④ 旧站不受影响:开着的租户上旧首页 / 优惠页照旧套旧外壳;/v2x 不被当成 /v2 ─────
  for (const path of ['/', '/promotions']) {
    const r = await getWithHost(BASE, on.host, path);
    assert.equal(r.status, 200, `${on.label}:旧页 ${path} 应 200,实为 ${r.status}`);
    assert.ok(r.text.includes(OLD_TOPBAR), `${on.label}:旧页 ${path} 丢了旧顶栏(isBare 误伤)`);
    assert.ok(r.text.includes(OLD_TABBAR), `${on.label}:旧页 ${path} 丢了旧底部 Tab(isBare 误伤)`);
    assert.ok(r.text.includes(OLD_PC_NAV), `${on.label}:旧页 ${path} 丢了旧电脑端主导航(isBare 误伤)`);
    assert.ok(r.text.includes(OLD_PC_FOOTER), `${on.label}:旧页 ${path} 丢了旧电脑端页脚(isBare 误伤)`);
  }
  // /v2x 没有页面,本来就 404;要看的是它**仍套旧外壳**(没被判成 /v2 的裸外壳)。
  const x = await getWithHost(BASE, on.host, '/v2x');
  assert.equal(x.status, 404, `/v2x 应 404(无此页),实为 ${x.status}`);
  assert.ok(x.text.includes(OLD_TOPBAR), '/v2x 的 404 页没有旧顶栏 —— isBare 把 /v2x 当成了 /v2(前缀撞名)');
  ok('旧首页 / 优惠页照旧套旧外壳;/v2x 不被当成 /v2');

  console.log(`\n✅ /v2 租户开关路由守卫 HTTP E2E 通过(${passed} 组)`);
}

runE2E(main, '/v2 租户开关路由守卫 HTTP E2E');
