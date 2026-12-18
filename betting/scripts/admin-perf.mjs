#!/usr/bin/env node
// 后台性能测速。**对着一个真实实例跑**,产出「冷/热」两栏耗时表。
//
// ── 为什么要有它 ────────────────────────────────────────────────────────────
// 2026-08-27 运营反馈「后台切换页面很慢」。查下来主因是**开发模式的按需编译**
// (冷 3.1s / 热 25ms,差 100 倍),而不是产品本身 —— 但这件事当时只能靠手工
// curl 一遍才说得清。没有可重跑的量法,下一次同样的反馈还是只能靠猜,
// 而且任何性能退化(顺手加了个 N+1)都不会有人发现。
//
// ── 怎么用 ──────────────────────────────────────────────────────────────────
//   node scripts/admin-perf.mjs --base http://admin.localhost:3001 --cookie <token>
//
// ⚠️ **base 里要写真实域名**(平台后台是 `admin.localhost`)。第一版想用 `--host` 头
// 绕过去,而 Node 的 fetch **禁止设置 `Host` 头**(forbidden header)—— 那一版
// 七个页面全是 307,表里却只显示成「—」,看起来像跑过了。判据:见下面的前置断言。
//
// ⚠️ **必须对生产构建跑**(`NEXT_DIST_DIR=… npm run build` + `npm run start`)。
// 对 `next dev` 跑出来的数只反映编译器,不反映产品 —— 脚本会在标题里提醒这一点。
//
// 会话 token 用程序化签发(见 docs/operations.md「后台页面的实机验收」),不涉及密码。

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const BASE = args.base || 'http://admin.localhost:3001';
const COOKIE = args.cookie || '';
if (!COOKIE) {
  console.error('缺 --cookie。程序化签发一个会话再跑(见 docs/operations.md)。');
  process.exit(1);
}

// 按**运营动线**排,不按目录字母序 —— 这张表是给人看「他每天走的那条路快不快」。
const PAGES = [
  ['/platform', '平台概览'],
  ['/platform/tenants', '租户管理'],
  ['/platform/operators', '操作员管理'],
  ['/platform/games', '游戏目录'],
  // 「风控总览」页已于 2026-09-15 删除(平台后台不该有租户业务数据)。
  ['/platform/audit', '审计日志'],
  ['/platform/reports', '全平台报表'],
];

// 预算:热态页面 HTML < 100ms。依据是 2026-08-27 实测生产构建本地 18~30ms,
// 留了 3~5 倍余量 —— 挡得住「加了个 N+1」这类退化,又不会因为机器忙一下就误报。
const BUDGET_MS = 100;

async function timed(path) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}${path}`, {
    headers: { cookie: `bs_admin_session=${COOKIE}` },
    redirect: 'manual',
  });
  await res.arrayBuffer();
  return { ms: performance.now() - t0, status: res.status };
}

// ── 前置断言:会话没生效的话整张表会是「—」,看起来像跑过了(纪律②ᶻ″)──────
{
  const probe = await timed(PAGES[0][0]);
  if (probe.status !== 200) {
    console.error(
      `\n中止:${PAGES[0][0]} 返回 ${probe.status},不是 200 —— 会话没生效,这一轮量不到任何东西。\n` +
      '常见原因:base 用了 localhost 而平台后台只认 PLATFORM_ADMIN_HOST(默认 admin.localhost);' +
      '或者 token 过期了。\n',
    );
    process.exit(2);
  }
}

console.log(`\n后台页面 TTFB+下载(${BASE})`);
console.log('⚠️ 只有对**生产构建**跑才有意义;对 next dev 跑量的是编译器,不是产品。\n');
console.log('  页面                     首次      热态     状态   预算');
console.log('  ' + '─'.repeat(62));

let over = 0;
for (const [path, name] of PAGES) {
  const cold = await timed(path);
  const warm = await timed(path);
  const ok = warm.ms <= BUDGET_MS;
  if (!ok && warm.status === 200) over++;
  const mark = warm.status !== 200 ? '  —' : ok ? '  ✓' : '  ✗';
  console.log(
    `  ${name.padEnd(22)} ${(cold.ms.toFixed(0) + 'ms').padStart(7)}  ${(warm.ms.toFixed(0) + 'ms').padStart(7)}` +
    `   ${String(cold.status).padStart(3)}  ${mark}`,
  );
}
console.log('  ' + '─'.repeat(62));
console.log(`  预算:热态 < ${BUDGET_MS}ms。超预算 ${over} 页。`);
// 退出码给 CI 用:超预算即非零。人工跑时看表就够了。
process.exit(over > 0 ? 1 : 0);
