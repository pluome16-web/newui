import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkOutboundUrl, assertSafeOutboundUrl, assertTronRpcBase } from '../src/lib/outboundUrl';

// 出站地址闸 · 守卫。
//
// 盯的是**"我方服务器会去请求哪些地址"**这件事的边界。凡是租户能填、我方会去请求的地址,
// 都要过这道闸;放过一个内网地址,我方机房就成了对方的内网探针。

test('云元数据地址被拒 —— 这是 SSRF 最经典也最值钱的目标', () => {
  const v = checkOutboundUrl('https://169.254.169.254/latest/meta-data/');
  assert.equal(v.ok, false);
  assert.match(v.reason ?? '', /链路本地|内网/);
});

test('私网 / 回环 / IPv6 回环一律拒', () => {
  for (const u of [
    'https://10.0.0.5/rpc', 'https://192.168.1.1/', 'https://172.16.0.1/',
    'https://127.0.0.1:8545/', 'https://[::1]/', 'https://[fd00::1]/',
    'https://100.64.0.1/', // 运营商级 NAT
  ]) {
    assert.equal(checkOutboundUrl(u).ok, false, `${u} 被放行了`);
  }
});

test('**等价写法**也要拒:八进制 / 十进制 / 十六进制的 127.0.0.1', () => {
  // 今天挡住它们的是 `new URL()` 的 WHATWG 归一化(会把这四种写法都变成 127.0.0.1),
  // 不是我们自己写的判断 —— 这一点是证伪时查出来的(细节见 outboundUrl.ts 注释)。
  // 用例留着钉**行为**:谁把 `new URL` 换成手写解析器,归一化没了,这里立刻红。
  for (const u of [
    'https://0177.0.0.1/',      // 八进制
    'https://2130706433/',      // 十进制
    'https://0x7f000001/',      // 十六进制
    'https://127.1/',           // 短写法
  ]) {
    assert.equal(checkOutboundUrl(u).ok, false, `${u} 被放行了 —— 这是 127.0.0.1 的等价写法`);
  }
});

test('内部主机名被拒(localhost / *.internal / 元数据别名)', () => {
  for (const u of [
    'https://localhost:3000/', 'https://foo.internal/', 'https://db.local/',
    'https://metadata.google.internal/',
  ]) {
    assert.equal(checkOutboundUrl(u).ok, false, `${u} 被放行了`);
  }
});

test('非 https 被拒 —— 明文出站会把 API key 摊在链路上', () => {
  const v = checkOutboundUrl('http://api.openai.com/v1');
  assert.equal(v.ok, false);
  assert.match(v.reason ?? '', /https/);
});

test('URL 里带账号密码被拒(它会原样进日志和错误信息)', () => {
  const v = checkOutboundUrl('https://user:pass@rpc.example.com/');
  assert.equal(v.ok, false);
  assert.match(v.reason ?? '', /账号密码/);
});

test('正常的公网地址放行 —— 闸不能把真实用法也挡了', () => {
  for (const u of [
    'https://arbitrum-sepolia.infura.io/v3/abc123',   // 生产库里真实存在的那条
    'https://api.openai.com/v1/chat/completions',
    'https://api.anthropic.com/v1/messages',
    'https://openrouter.ai/api/v1/chat/completions',
    'https://8.8.8.8/',                                // 公网 IP 字面量
  ]) {
    assert.equal(checkOutboundUrl(u).ok, true, `${u} 被误拒:${checkOutboundUrl(u).reason}`);
  }
});

test('以 fc/fe8 开头的**正常域名**不能被误判成内网(判定函数只该看 IP)', () => {
  // isNonPublicIp 用 IPv6 前缀当特征(fc00::/7 唯一本地、fe80::/10 链路本地),
  // 直接拿域名喂它,`fcbank.com` 会被判成内网地址 —— 租户的正常节点域名被拒,
  // 报错还说"这是内网地址",没人能从这句话里看出真正的原因。
  for (const u of ['https://fcbank.com/', 'https://fe80-cdn.example.com/', 'https://fdn-rpc.io/']) {
    assert.equal(checkOutboundUrl(u).ok, true, `${u} 被误判成内网:${checkOutboundUrl(u).reason}`);
  }
});

test('抛错版本把原因带出来 —— 运营要能看懂该怎么改', () => {
  assert.throws(() => assertSafeOutboundUrl('https://10.0.0.1/'), /出站地址被拒绝.*内网/);
});

// ── 接线守卫(②⁗:纯函数写对、接错地方,故障形态一模一样)────────────────
test('托管 RPC 配置真的走了这道闸,而不是只在 llm 那边用', () => {
  const src = readFileSync('src/lib/custody.ts', 'utf8');
  const fn = src.slice(src.indexOf('export async function setRpcUrl'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /assertSafeOutboundUrl\(/, 'setRpcUrl 没有接出站地址闸 —— 租户仍可填内网地址');
  // 旧判定(只看 http(s):// 开头)必须已经撤掉:两道并存时,读代码的人
  // 会以为宽的那道就是全部口径。
  assert.doesNotMatch(body, /\^https\?/, 'setRpcUrl 还留着旧的宽松判定');
});

test('Tron 族自配节点:带路径直接拒(2026-09-03 实撞:/jsonrpc 让整条链静默扫不到)', () => {
  // 行为断言,真跑判定 —— 不 grep 源码(纪律 ②ˣ)。
  assert.throws(() => assertTronRpcBase('https://nile.trongrid.io/jsonrpc'), /站点根地址/);
  assert.throws(() => assertTronRpcBase('https://api.trongrid.io/v1'), /站点根地址/);
  assert.doesNotThrow(() => assertTronRpcBase('https://nile.trongrid.io'));
  assert.doesNotThrow(() => assertTronRpcBase('https://nile.trongrid.io/'));
});
