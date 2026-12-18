import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { cgSign } from '../src/integrations/cryptogame/signing';
import { uaPlatform } from '../src/integrations/gameAggregator';

// cryptogame 对接契约的**双方约定项**。改这里任何一条都必须先跟游戏方书面确认 ——
// 单方改动的后果不是报错,是「所有请求签名不匹配」或「金额口径悄悄错位」。

const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// ── 签名口径:METHOD \n path \n body \n ts \n nonce(2026-07-27 与游戏方定版)──────
test('签名串必须含方法与路径,且顺序固定', () => {
  const secret = 'k';
  const got = cgSign('post', '/api/x/bet', '{"a":1}', '1700000000000', 'n1', secret);
  const want = crypto.createHmac('sha256', secret)
    .update('POST\n/api/x/bet\n{"a":1}\n1700000000000\nn1').digest('hex');
  assert.equal(got, want, '签名串口径与双方约定不一致 —— 上线即全部验签失败');
});

test('方法一律大写归一', () => {
  const s = 'k';
  assert.equal(cgSign('post', '/p', 'b', '1', 'n', s), cgSign('POST', '/p', 'b', '1', 'n', s));
});

test('**换一个端点签名必须不同** —— 这是本次改签名的全部理由', () => {
  const s = 'k';
  const win = cgSign('POST', '/api/integrations/cryptogame/wallet/win', '{"a":1}', '1', 'n', s);
  const rb = cgSign('POST', '/api/integrations/cryptogame/wallet/rollback', '{"a":1}', '1', 'n', s);
  assert.notEqual(win, rb,
    '同一份请求体在两个端点签名相同 —— 跨端点重放又只能靠 nonce 缓存挡,而我方是单进程内存');
});

test('路径不做归一:尾斜杠/大小写都算不同', () => {
  const s = 'k';
  assert.notEqual(cgSign('POST', '/p', 'b', '1', 'n', s), cgSign('POST', '/p/', 'b', '1', 'n', s));
  assert.notEqual(cgSign('POST', '/p', 'b', '1', 'n', s), cgSign('POST', '/P', 'b', '1', 'n', s));
});

test('验签取的是真实请求的方法与路径,不是调用点传的', () => {
  // 让调用点没机会传错:cgVerifyInbound 收整个 Request 自行取 method/pathname。
  // 传参式的话,某个路由改了地址而忘了改传参 → 签名恒不匹配,报错只显示"签名错误"。
  const src = strip(readFileSync('src/integrations/cryptogame/signing.ts', 'utf8'));
  assert.match(src, /cgVerifyInbound\(req: Request/, '验签入参必须是 Request');
  assert.match(src, /new URL\(req\.url\)\.pathname/, '路径必须从请求本身取');
  assert.match(src, /cgSign\(req\.method,\s*path,/, '验签没把方法与路径算进去');

  const route = strip(readFileSync('src/app/api/integrations/cryptogame/wallet/[action]/route.ts', 'utf8'));
  assert.match(route, /cgVerifyInbound\(req,/, '回调路由没把 Request 交给验签');
});

test('出站加签必须带上真实请求路径', () => {
  const client = strip(readFileSync('src/integrations/cryptogame/client.ts', 'utf8'));
  assert.match(client, /cgOutboundHeaders\(path,\s*rawBody\)/,
    '出站加签没带路径 —— 我方发出的请求会被对方验签拒绝');
});

// ── 金额:退款必须带金额(对方书面确认恒传)────────────────────────────────
test('退款回调缺金额时拒绝,不再兜底"退剩余全额"', () => {
  const src = strip(readFileSync('src/integrations/cryptogame/wallet.ts', 'utf8'));
  assert.match(src, /amount_required/,
    '**退款没有金额时仍在猜** —— 对方真漏传一次,玩家撤一项我方会退全部三项的钱');
  assert.ok(!/explicit \? cgToCents/.test(src), '旧的"没传就退剩余全额"兜底还在');
});

// ── 端类型:此前写死 web,手机玩家拿桌面布局且零报错 ──────────────────────
test('端类型按 User-Agent 判,不是写死', () => {
  assert.equal(uaPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)'), 'mobile');
  assert.equal(uaPlatform('Mozilla/5.0 (Linux; Android 14) Mobile'), 'mobile');
  assert.equal(uaPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X)'), 'web');
  // **必须用真实 iPad UA** —— 它含 "Mobile"(会命中 mobile 规则),平板那一行才真的承重。
  // 2026-07-27 证伪实测:用简写的 `(iPad; CPU OS 17_0)` 时,删掉平板判断照样返回 web,守卫空转。
  assert.equal(
    uaPlatform('Mozilla/5.0 (iPad; CPU OS 12_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1'),
    'web', '平板归桌面档');
  assert.equal(uaPlatform(null), 'web', '取不到 UA 时回退桌面,不能抛错挡住启动');

  const client = strip(readFileSync('src/integrations/cryptogame/client.ts', 'utf8'));
  assert.match(client, /platform: args\.platform/, 'launch 没有透传端类型(又写死了)');
  const page = strip(readFileSync('src/app/games/launch/[code]/page.tsx', 'utf8'));
  assert.match(page, /uaPlatform\(/, '启动页没把真实端类型传下去 —— 纯函数写对了也没人用');
});

// ── 对账:显式声明只要已确认的流水 ────────────────────────────────────────
test('拉流水显式带 status=CONFIRMED', () => {
  // 对方此前默认返回全部状态(含待重试/失败),会污染差异判定;他们已把缺省改成 CONFIRMED,
  // 但写在请求里,口径就不依赖对方的缺省值哪天再变。
  const src = strip(readFileSync('src/lib/cryptogameRecon.ts', 'utf8'));
  // **不能只搜 `status: 'CONFIRMED'`** —— TheirTx 的类型声明里就有这串,守卫会恒真
  // (2026-07-27 证伪实测:把请求参数删掉照样全绿)。钉在请求体那一行上。
  assert.match(src, /limit: 1000, status: 'CONFIRMED'/, '拉流水的请求里没有显式声明只要已确认的');
});

test('入站 IP 白名单:不配不启用,配了严格执行(回环恒放行,未知拒)', async () => {
  const { cgIpAllowed } = await import('../src/integrations/cryptogame/signing');
  // 不配 = 不启用:什么来源都放行(签名仍在守,这是刻意的 fail 方向)
  assert.equal(cgIpAllowed('1.2.3.4', undefined), true, '未配置 → 放行');
  assert.equal(cgIpAllowed(null, ''), true, '空串同未配置');
  // 配了:命中放行,清单外拒
  assert.equal(cgIpAllowed('192.168.0.114', '192.168.0.114'), true, '命中清单');
  assert.equal(cgIpAllowed('192.168.0.99', '192.168.0.114'), false, '清单外 → 拒');
  // 回环恒放行(本机自测与 E2E 的通道;IPv6 映射形态也要认)
  assert.equal(cgIpAllowed('127.0.0.1', '192.168.0.114'), true, '回环放行');
  assert.equal(cgIpAllowed('::1', '192.168.0.114'), true, 'IPv6 回环放行');
  assert.equal(cgIpAllowed('::ffff:127.0.0.1', '192.168.0.114'), true, 'IPv6 映射回环放行');
  assert.equal(cgIpAllowed('::ffff:192.168.0.114', '192.168.0.114'), true, 'IPv6 映射的清单 IP 也命中');
  // **取不到来源 IP 且清单已配 → 拒**(fail-closed:开了闸就不许"不知道是谁"溜进来)
  assert.equal(cgIpAllowed(null, '192.168.0.114'), false, '未知来源 → 拒');
  // 多值清单
  assert.equal(cgIpAllowed('10.0.0.2', '192.168.0.114, 10.0.0.2'), true, '逗号清单第二项命中');
});

test('来源 IP 解析:XFF 尾项优先,限制如实钉住(直连拓扑防误连不防伪造)', async () => {
  const { cgClientIp } = await import('../src/integrations/cryptogame/signing');
  // 2026-07-28 探针实测:Next 直连时只在**缺头**时注入 socket 地址,带头则原样透传。
  // 所以这道闸在无反代拓扑下挡误连、不挡伪造头 —— 主闸是 HMAC 签名。
  // 本测试钉住解析行为本身(尾项优先),防止将来改动悄悄换口径。
  const h = new Headers({ 'x-forwarded-for': '1.1.1.1, 192.168.0.18' });
  assert.equal(cgClientIp(h), '192.168.0.18', '多跳取尾项(离我方最近一跳)');
  assert.equal(cgClientIp(new Headers({ 'x-forwarded-for': '192.168.0.114' })), '192.168.0.114', '单项照常');
  assert.equal(cgClientIp(new Headers({ 'x-real-ip': '10.0.0.9' })), '10.0.0.9', '无 XFF 回落 x-real-ip');
  assert.equal(cgClientIp(new Headers()), null, '都没有 → null(白名单启用时被拒,fail-closed)');
});

// ── launch 错误码映射:1002 与 1010 处置相反,不许混用(2026-08-17 实撞)──────────
//
// 对方 §6:1002 = 玩家不存在(**不可恢复**,re-launch 无效)· 1010 = 会话/令牌失效(可恢复)。
// `wallet.ts` 顶部把这条规矩写得很清楚,入站侧 2026-07-28 就拆开了 —— 而**出站 launch
// 那一处漏了**,一直把 1002 翻成「玩家会话已失效,请重新进入游戏」。
// 演示环境首次联通时对方回 1002,于是所有人照着文案反复重进,而 1002 重进多少次都不会好:
// 真实成因是对方没拿到我方 authenticate 应答(回调地址未登记/不可达)。
// **错的文案比没有文案更贵** —— 它把排查方向从第一秒就指反了。
test('launch 的 1002 不许被翻成「会话失效」,且 1010 必须有自己的分支', () => {
  const src = strip(readFileSync('src/integrations/cryptogame/client.ts', 'utf8'));
  const line1002 = src.split('\n').find((l) => l.includes('code === 1002'));
  assert.ok(line1002, '没找到 1002 的分支 —— 守卫在空转');
  assert.ok(!/会话/.test(line1002), `1002 的文案又把「玩家不存在」说成会话问题:${line1002.trim()}`);
  assert.ok(!/重新进入游戏/.test(line1002), `1002 是不可恢复码,文案不许引导玩家重进:${line1002.trim()}`);
  const line1010 = src.split('\n').find((l) => l.includes('code === 1010'));
  assert.ok(line1010, '1010(会话失效,可恢复)没有自己的分支 —— 会落到通用文案里,玩家得不到「重进即可」的指引');
  assert.match(line1010, /重新进入游戏/, '1010 才是该引导玩家重进的那一档');
});
