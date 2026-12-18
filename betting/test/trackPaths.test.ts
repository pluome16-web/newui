import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { normalizeTrackPath, TRACK_PATHS, NOT_TRACKED } from '../src/lib/trackPaths';
import { isAdminSurface } from '../src/lib/adminSides';

// 页面浏览埋点的路径归一化(地基批 3)· 守卫。
//
// 这条链路的终点是一张**只追加、永不修改**的事件表,所以「多存了一点东西」不是
// 小事:等发现时已经收不回来。下面的断言全部围绕同一件事 ——
// **玩家可控的输入不许原样落进事件表**。

test('query 与 hash 一律砍掉 —— PII 最常见的藏身处', () => {
  assert.equal(normalizeTrackPath('/account?token=abc123'), '/account');
  assert.equal(normalizeTrackPath('/vip?ref=USER_INVITE_CODE'), '/vip');
  assert.equal(normalizeTrackPath('/wallet/deposit#addr=0xdeadbeef'), '/wallet/deposit');
  assert.equal(normalizeTrackPath('/promotions?a=1#b=2'), '/promotions');
});

test('动态段模板化,不存具体值', () => {
  assert.equal(normalizeTrackPath('/games/dice'), '/games/:game');
  assert.equal(normalizeTrackPath('/games/category/cmxxxxx'), '/games/category/:cat');
  assert.equal(normalizeTrackPath('/games/launch/cg%3Asweet'), '/games/launch/:code');
  assert.equal(normalizeTrackPath('/lottery/hk6'), '/lottery/:code');
  assert.equal(normalizeTrackPath('/minigames/luckywheel'), '/minigames/:code');
  // 前缀更长的规则要先匹配:`/games/category/x` 不能被当成 `/games/:game`
  assert.notEqual(normalizeTrackPath('/games/category/x'), '/games/:game');
});

test('白名单外一律 null —— **不降级成 /other**', () => {
  // 降级看着更"完整",实则把「新页面没登记」和真实行为混成一个桶,而后者不存在。
  assert.equal(normalizeTrackPath('/admin/users'), null);
  assert.equal(normalizeTrackPath('/api/wallet/withdraw'), null);
  assert.equal(normalizeTrackPath('/some/deep/unknown/path'), null);
});

test('站外与协议相对地址一律拒(收了就是在替别人记账)', () => {
  assert.equal(normalizeTrackPath('https://evil.com/x'), null);
  assert.equal(normalizeTrackPath('evil.com'), null);
  // `//evil.com/x` 这种**恰好也过不了白名单**,所以拿它证伪 `//` 那道闸不会变红
  // (2026-08-02 实测:删掉那行,这条照样绿 —— 它是被白名单拦下的,不是被那行)。
  // 真正由那行决定的是**看起来像站内路径的协议相对地址**:
  assert.equal(normalizeTrackPath('//evil.com/x'), null);
  assert.equal(normalizeTrackPath('//games/dice'), null,
    '`//games/dice` 是协议相对地址(指向 games 这台主机),不是本站的 /games/dice —— ' +
    '放它进来等于把一次站外跳转记成站内页面浏览');
});

test('非字符串 / 空 / 超长一律拒', () => {
  assert.equal(normalizeTrackPath(null), null);
  assert.equal(normalizeTrackPath(123), null);
  assert.equal(normalizeTrackPath(''), null);
  assert.equal(normalizeTrackPath('/' + 'a'.repeat(600)), null);
});

test('尾斜杠归一 —— `/vip/` 与 `/vip` 是同一页,分两行会让统计对不上', () => {
  assert.equal(normalizeTrackPath('/vip/'), '/vip');
  assert.equal(normalizeTrackPath('/'), '/');
});

// ── 接线守卫 ────────────────────────────────────────────────────────────────
test('归一化只在服务端做 —— 客户端 beacon 不许自带白名单', () => {
  // 白名单是**安全边界**。放客户端等于没放(谁都能直接 POST),而更坏的是
  // 两边各一份、慢慢漂移:客户端放行了服务端拒掉,表现为"某些页面统计恒为 0"。
  const beacon = readFileSync('src/components/aurora/TrackBeacon.tsx', 'utf8');
  assert.doesNotMatch(beacon, /normalizeTrackPath|TRACK_PATHS/, 'beacon 里出现了白名单判定 —— 它只该原样发,归一化归服务端');
  const route = readFileSync('src/app/api/track/route.ts', 'utf8');
  assert.match(route, /normalizeTrackPath\(/, '/api/track 没有做路径归一化');
});

test('/api/track 的四条硬约束都在:登录闸 / 会话取租户 / 两型白名单 / 限流', () => {
  const route = readFileSync('src/app/api/track/route.ts', 'utf8');
  assert.match(route, /if \(!user\) return jsonError\('未登录', 401\)/, '匿名没有被拒 —— 等于开了个无鉴权写库面');
  assert.match(route, /tenantId: user\.tenantId/, '租户不是从会话取的');
  assert.doesNotMatch(route, /parsed\.data\.tenantId|body\.tenantId/, '从请求体取租户 = 多租户隔离被绕过');
  assert.match(route, /z\.enum\(\['page\.viewed', 'session\.heartbeat'\]\)/, 'type 白名单不是这两型 —— 放开就能伪造资金类事件');
  assert.match(route, /persistentRateLimit\(`track:\$\{user\.id\}`/, '没有按用户限流');
});

test('心跳有时间闸 —— 否则在线时长是玩家自己说了算(批 3 自审查)', () => {
  // 实测:没有闸时连发 12 次心跳全部落库 = 「在线 60 分钟」而实际 2 秒。
  // 这个数字将来要进画像、分层、圈人 —— **能被本人随手放大 30 倍的特征比没有更糟**,
  // 因为它看起来是事实,没人会怀疑。闸按固定时间窗去重,让「心跳数 × 间隔」被真实时间钉住。
  const route = readFileSync('src/app/api/track/route.ts', 'utf8');
  assert.match(route, /persistentRateLimit\(`track:hb:\$\{user\.id\}`, 1, HEARTBEAT_MINUTES \* 60_000\)/,
    '心跳没有按心跳间隔去重 —— 在线时长可被玩家自己灌');
  assert.match(route, /if \(!beat\.ok\) return jsonOk\(\{ ok: false, reason: 'heartbeat-throttled' \}\)/,
    '闸没命中就落库了 —— 判定在但没接上,与「假配置面」同形状');
});

test('心跳间隔:客户端与服务端两份常量必须同值', () => {
  // 客户端 beacon 不能 import server-only 的归档模块,所以那边是一份**手写同值常量**。
  // 漂了的后果:在线时长整体乘错倍数,且完全无声(数字仍然"看起来正常")。
  const beacon = readFileSync('src/components/aurora/TrackBeacon.tsx', 'utf8');
  const m = beacon.match(/const HEARTBEAT_MS = (\d+) \* 60 \* 1000;/);
  assert.ok(m, 'beacon 里找不到心跳间隔常量 —— 改了写法要同步这条守卫');
  const archive = readFileSync('src/lib/analyticsArchive.ts', 'utf8');
  const m2 = archive.match(/export const HEARTBEAT_MINUTES = (\d+);/);
  assert.ok(m2, '归档模块里找不到心跳间隔常量');
  assert.equal(m![1], m2![1], `客户端 ${m![1]} 分钟 vs 服务端 ${m2![1]} 分钟 —— 在线时长会整体乘错倍数`);
});

// ── 白名单 ↔ 真实路由的结构一致性 ──────────────────────────────────────────
// 这两条替换了原来那条「白名单里应该有 / /games /promotions …」的手写清单。
// 那条**永远抓不到本节要抓的缺陷**:它只断言几个碰巧写对的地址在表里,
// 而 2026-08-02 真实发生的是**三条写了不存在的地址**(`/messages` / `/bonuses` /
// `/transactions`)、同时**三个真页面漏登记**(`/notifications` / `/bonus` / 一个已退役的演示页)——
// 手写清单里那 6 条全绿,站内信与奖金中心的浏览量却永久为 0。
//
// 教训一般化:**一张手抄的表要与另一处事实保持一致时,守卫必须去读那处事实**,
// 不能再抄一遍(抄第三遍只是把漂移的机会从两处变成三处)。

/** 扫 app router 的玩家端页面,还原成对外 URL:去掉路由分组 `(x)`,`[p]` 归一成 `:x`。 */
function playerPages(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name === 'api') continue; // 接口不是页面
        walk(full);
      } else if (e.name === 'page.tsx') {
        const url = full
          .replace(/^src\/app/, '')
          .replace(/\/page\.tsx$/, '')
          .replace(/\/\([^)]*\)/g, '') // 路由分组只加外壳,不进 URL
          .replace(/\/\[[^\]]+\]/g, '/:x');
        // 后台不是玩家页。**判据走 `isAdminSurface`,不在这里数目录名** ——
        // 2026-08-13 拆出 `/platform` 时,原来那句 `e.name === 'admin'` 漏掉了新的一侧,
        // 于是平台后台的两页被当成"没登记的玩家页"报了出来。哪些地址算后台只许有一个判据。
        if (!isAdminSurface(url || '/')) out.push(url === '' ? '/' : url);
      }
    }
  };
  walk('src/app');
  return [...new Set(out)];
}

const norm = (s: string) => s.replace(/\/:[a-zA-Z]+/g, '/:x');

test('白名单里不许有幽灵条目 —— 每一条都要有真实页面产生它', () => {
  const real = new Set(playerPages());
  const ghosts = (TRACK_PATHS as readonly string[]).map(norm).filter((p) => !real.has(p));
  assert.deepEqual(ghosts, [],
    `白名单里这些地址没有任何页面会产生 → 它们的浏览量恒为 0,而表面上看像"已经配了":\n  ${ghosts.join('\n  ')}`);
});

test('真实玩家页要么进白名单、要么进豁免表并写明理由(漏登记 = 那页浏览量恒为 0)', () => {
  const listed = new Set((TRACK_PATHS as readonly string[]).map(norm));
  const missing = playerPages().filter((p) => !listed.has(p) && !(p in NOT_TRACKED));
  assert.deepEqual(missing, [],
    `这些玩家页既没登记也没豁免 —— 玩家去了不记,且没有任何地方说过这是有意的:\n  ${missing.join('\n  ')}`);
  // 豁免表本身也不许长草:写了理由的地址必须真的存在
  const real = new Set(playerPages());
  const stale = Object.keys(NOT_TRACKED).filter((p) => !real.has(p));
  assert.deepEqual(stale, [], `豁免表里这些页面已经不存在了:\n  ${stale.join('\n  ')}`);
  // 理由不许是空话(留个空字符串就等于没写)
  for (const [p, why] of Object.entries(NOT_TRACKED)) {
    assert.ok(why.trim().length >= 8, `${p} 的豁免理由太短,等于没写`);
  }
});

test('扫到的页面数量下界 —— 防止上面两条因为扫不到文件而空转全绿', () => {
  // 负向守卫的经典失效形态:目录结构一变,扫描结果为空,「没有幽灵」「没有遗漏」双双成立。
  assert.ok(playerPages().length >= 20, `只扫到 ${playerPages().length} 个玩家页,扫描器八成坏了`);
});
