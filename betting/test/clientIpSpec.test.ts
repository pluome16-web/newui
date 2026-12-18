import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  resolveClientIp, resolveClientIpWithSource, detectIpTopology,
  flyClientIpMissing, ipAllowed, normalizeIp,
} from '../src/lib/clientIpSpec';

// ── 背景(2026-09-05 实测)────────────────────────────────────────────────────
// 演示站 wcc 的专属 IPv4 是 137.66.5.186。从本机(公网 175.139.204.135)发四次回调探针,
// 四条入站日志的来源 IP **全部是 137.66.5.186** —— 站点自己的地址;其中一次故意带
// `X-Forwarded-For: 9.9.9.9`,结果不变。Fly 文档同一句话:XFF 最右项是 app 自己的地址。
// 所以「永远取最右项」这条旧口径在 Fly 上是错的,而它同时喂着会话 IP / 限流 / 归属地 /
// 游戏方回调白名单四处。下面的常量就用那次实测的三个真实地址,别改成占位值。
const SITE = '137.66.5.186';      // 我方 app 在 Fly 上的公网地址(XFF 最右项)
const CALLER = '175.139.204.135'; // 真正的来源(本机公网出口)
const FLY = detectIpTopology({ FLY_APP_NAME: 'wcc' });
const GENERIC = detectIpTopology({ TRUSTED_PROXY: '1' });

const H = (o: Partial<{ forwardedFor: string; realIp: string; flyClientIp: string }>) => ({
  forwardedFor: o.forwardedFor ?? null, realIp: o.realIp ?? null, flyClientIp: o.flyClientIp ?? null,
});

// ── Fly:那条实测形态 ────────────────────────────────────────────────────────

test('Fly:解析出来的来源 IP 不许是站点自己的地址(2026-09-05 实测形态)', () => {
  // Fly 真实发出的一组头:Fly-Client-IP = 真来源,XFF 最右 = 我方自己
  const h = H({ flyClientIp: CALLER, forwardedFor: `${CALLER}, ${SITE}` });
  const got = resolveClientIpWithSource(h, FLY);
  assert.equal(got.ip, CALLER, '取到的不是真实来源');
  assert.notEqual(got.ip, SITE, '又取回了站点自己的地址 —— 这正是本次要修的那个缺陷');
  assert.equal(got.source, 'fly-client-ip', 'Fly 上必须优先用 Fly-Client-IP(它由代理设置,伪造不了)');
});

test('Fly:调用方自带的 Fly-Client-IP 不生效 —— 代理会覆盖它,我方也只认代理给的那一份', () => {
  // 这条守的是"优先级",不是"能不能伪造头":头到我方时已经被 fly-proxy 重写过。
  // 反过来若我方改成先读 XFF 最左项,伪造当场成立 —— 下面这条就是它的反证。
  const h = H({ flyClientIp: CALLER, forwardedFor: `9.9.9.9, ${CALLER}, ${SITE}` });
  assert.equal(resolveClientIp(h, FLY), CALLER, '被 XFF 里伪造的那一项带偏了');
});

test('Fly:没有 Fly-Client-IP 时退到 XFF「掐掉最右一项」,而不是直接取最右', () => {
  const h = H({ forwardedFor: `${CALLER}, ${SITE}` });
  const got = resolveClientIpWithSource(h, FLY);
  assert.equal(got.ip, CALLER);
  assert.equal(got.source, 'forwarded-for');
  // 链上只有我方自己那一项时,没有任何客户端信息可取 —— 不许把自己的地址当客户端
  const only = resolveClientIpWithSource(H({ forwardedFor: SITE }), FLY);
  assert.equal(only.ip, null, 'XFF 里只剩我方自己的地址时必须返回 null,不能拿它冒充客户端');
  assert.equal(only.source, 'none');
});

test('Fly:XFF 也没有时回落 x-real-ip', () => {
  assert.equal(resolveClientIp(H({ realIp: CALLER }), FLY), CALLER);
});

// ── 通用反代:老口径必须原样保住 ──────────────────────────────────────────────

test('通用反代:仍取 XFF 最右项,客户端伪造的最左项无效', () => {
  const h = H({ forwardedFor: `1.2.3.4, 5.6.7.8, 203.0.113.9` });
  assert.equal(resolveClientIp(h, GENERIC), '203.0.113.9',
    '取了最左项 = 玩家加一个请求头就能伪造归属地并影响自己的价值分');
});

test('不信任转发头时只读 x-real-ip,XFF 一个字都不许看', () => {
  const topo = detectIpTopology({});
  assert.equal(topo.trustForwarded, false, '没有反代、没开开关时不该信转发头');
  assert.equal(resolveClientIp(H({ forwardedFor: '1.2.3.4', realIp: '203.0.113.9' }), topo), '203.0.113.9');
  assert.equal(resolveClientIp(H({ forwardedFor: '1.2.3.4' }), topo), null);
});

test('取不到要返回 null,不能返回 "unknown" 之类混进下游', () => {
  assert.equal(resolveClientIp(H({}), FLY), null);
  assert.equal(resolveClientIp(H({}), GENERIC), null);
});

test('IPv4-mapped 要剥壳(每条取值路径都要剥,不是只剥一处)', () => {
  assert.equal(normalizeIp('::ffff:1.2.3.4'), '1.2.3.4');
  assert.equal(resolveClientIp(H({ flyClientIp: '::ffff:1.2.3.4' }), FLY), '1.2.3.4');
  assert.equal(resolveClientIp(H({ forwardedFor: `::ffff:1.2.3.4, ${SITE}` }), FLY), '1.2.3.4');
  assert.equal(resolveClientIp(H({ realIp: '::ffff:1.2.3.4' }), FLY), '1.2.3.4');
  assert.equal(resolveClientIp(H({ forwardedFor: '::ffff:1.2.3.4' }), GENERIC), '1.2.3.4');
});

// ── 拓扑判定 ────────────────────────────────────────────────────────────────

test('拓扑:FLY_APP_NAME 在就是 Fly,且不用再配 TRUSTED_PROXY', () => {
  const t = detectIpTopology({ FLY_APP_NAME: 'wcc' });
  assert.equal(t.platform, 'fly');
  assert.equal(t.trustForwarded, true,
    '跑在 fly-proxy 后面是平台事实 —— 再让人去配一个开关确认它,漏配的表现就是三样能力静默失真');
  assert.equal(detectIpTopology({}).platform, 'generic');
  // 回调白名单那一路显式传 true,不跟 TRUSTED_PROXY 走
  assert.equal(detectIpTopology({}, { trustForwarded: true }).trustForwarded, true);
  assert.equal(detectIpTopology({ FLY_APP_NAME: 'wcc' }, { trustForwarded: false }).trustForwarded, false);
});

test('自检:跑在 Fly 上却不是从 Fly-Client-IP 取到的,要报;两个方向都钉', () => {
  assert.equal(flyClientIpMissing(FLY, 'fly-client-ip'), false, '头来了还报 = 一条永远挂着的黄');
  assert.equal(flyClientIpMissing(FLY, 'forwarded-for'), true);
  assert.equal(flyClientIpMissing(FLY, 'none'), true);
  assert.equal(flyClientIpMissing(GENERIC, 'forwarded-for'), false, '不在 Fly 上不该提 Fly 的头');
});

// ── 入站白名单 ──────────────────────────────────────────────────────────────

test('白名单:清单空 = 不启用,一律放行', () => {
  assert.equal(ipAllowed(null, undefined), true);
  assert.equal(ipAllowed('8.8.8.8', ''), true);
  assert.equal(ipAllowed('8.8.8.8', '  ,  '), true);
});

test('白名单:配了就严格执行 —— 命中放行、回环放行、清单外与取不到一律拒', () => {
  const list = '188.166.177.123, 203.0.113.7';
  assert.equal(ipAllowed('188.166.177.123', list), true);
  assert.equal(ipAllowed('::ffff:203.0.113.7', list), true, 'IPv4-mapped 写法必须能命中');
  assert.equal(ipAllowed('127.0.0.1', list), true);
  assert.equal(ipAllowed('::1', list), true);
  assert.equal(ipAllowed('9.9.9.9', list), false);
  assert.equal(ipAllowed(null, list), false, '运营明确开了闸,"不知道是谁"还放行的话这道闸就是安慰剂');
});

test('白名单 × Fly:按对方给的真实 IP 配清单,回调必须放得进来', () => {
  // 这条是整件事的落点:清单里写的是对方服务器地址,而 Fly 上收到的头长这样。
  const PROVIDER = '188.166.177.123';
  const h = H({ flyClientIp: PROVIDER, forwardedFor: `${PROVIDER}, ${SITE}` });
  assert.equal(ipAllowed(resolveClientIp(h, FLY), PROVIDER), true,
    '对方全部回调被拒 = 玩家侧所有三方下注失败(fail-closed 静默锁死)');
  // 旧口径(取最右项)拿到的是站点自己的地址,配上清单就是这个结果 —— 反向钉住
  assert.equal(ipAllowed(SITE, PROVIDER), false,
    '这条若为真说明清单被写成了站点自己的地址,那不是修好,是把闸配歪了');
});

// ── 接线(纯函数守卫不覆盖调用点,见 change-discipline ②⁗)────────────────────

// 「接线:全仓不许再有第二处内联解析转发头」已并进 test/singleSiteRegistry.test.ts G2-04(2026-09-11 T09)。
// 扫描式而非名单式:EliteHubz 回调路由是后来加的、自己写了一份取 IP 的函数,名单式守卫对新代码是瞎的。

test('接线:两个游戏方回调都用共享的白名单判定,且都显式信任转发头', () => {
  // 逐个落点各钉一条(纪律 ②⁷:合并成「至少有一处」的话,删掉其中一个照样绿)
  const eh = readFileSync('src/app/api/integrations/elitehubz/wallet/[action]/route.ts', 'utf8');
  assert.match(eh, /ipAllowed\(ip, process\.env\.ELITEHUBZ_ALLOWED_IPS\)/, 'EliteHubz 没用共享白名单判定');
  assert.match(eh, /clientIp\(req\.headers,\s*\{\s*trustForwarded:\s*true\s*\}\)/,
    'EliteHubz 的回调白名单没显式信任转发头 —— 跟着 TRUSTED_PROXY 走会在没开它的实例上什么都看不到');
  const cg = readFileSync('src/integrations/cryptogame/signing.ts', 'utf8');
  assert.match(cg, /export const cgIpAllowed = ipAllowed/, 'cryptogame 又自己写了一份白名单判定');
  assert.match(cg, /sharedClientIp\(headers,\s*\{\s*trustForwarded:\s*true\s*\}\)/, 'cryptogame 没显式信任转发头');
});
