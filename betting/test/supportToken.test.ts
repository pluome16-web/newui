import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  signSupportToken, buildSupportTokenPayload, checkSupportOrigin,
  supportConfigView, isSupportEnabled, supportWidgetParams,
  SUPPORT_TOKEN_TTL_MS,
} from '../src/lib/supportIntegration';
import { regionFrom } from './sliceAt';

// AI 客服身份凭条 · 守卫(PRD 2026-08-10)。
//
// 这里最重要的一条是**跨仓库对拍**:签名口径在 betting-saas 与 ai-support 各有一份
// 实现(ADR-02 禁止共享代码),它们唯一的对拍点就是下面那个固定向量。
// 对面改了口径而我们不知道时,只有这条会红 —— 别的测试全绿,而线上表现是
// **所有玩家进客服都变成匿名**,且除了浏览器控制台之外零信号。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// ── 固定测试向量 ──────────────────────────────────────────────────────────
// 2026-08-10 生成后,**用 ai-support 仓库里真实的 `verifySignatureOnly` 跑通过**
// (`ok=true`,且 payload 逐字段解回原值;换错密钥被拒)。不是我方自说自话。
const VECTOR_SECRET = 'test-widget-secret-0123456789';
const VECTOR_PAYLOAD = {
  tenantId: 'tnt_support_demo',
  userId: 'usr_betting_demo',
  name: '张三',
  attrs: {
    vip: 'V3', regDays: '137', balanceBand: '1000–10000 USD',
    lastDeposit: '3 天前成功', pendingWithdraw: '有 1 笔待审核',
  },
  exp: 1786000000000,
  jti: '00000000-0000-4000-8000-000000000001',
};
const VECTOR_TOKEN =
  'eyJ0ZW5hbnRJZCI6InRudF9zdXBwb3J0X2RlbW8iLCJ1c2VySWQiOiJ1c3JfYmV0dGluZ19kZW1vIiwibmFtZSI6IuW8oOS4iSIsImF0dHJzIjp7InZpcCI6IlYzIiwicmVnRGF5cyI6IjEzNyIsImJhbGFuY2VCYW5kIjoiMTAwMOKAkzEwMDAwIFVTRCIsImxhc3REZXBvc2l0IjoiMyDlpKnliY3miJDlip8iLCJwZW5kaW5nV2l0aGRyYXciOiLmnIkgMSDnrJTlvoXlrqHmoLgifSwiZXhwIjoxNzg2MDAwMDAwMDAwLCJqdGkiOiIwMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDEifQ.eedb78224c58287fa8227ccb145594135c26965a8e98059491c0d9e397899f48';

test('**跨仓库口径对拍**:同一份 payload 必须签出与 ai-support 验得过的那串完全一致的凭条', () => {
  assert.equal(signSupportToken(VECTOR_SECRET, VECTOR_PAYLOAD), VECTOR_TOKEN);
});

test('签名对的是 base64 串整体,不是字段拼接 —— 拼接口径有歧义(a|bc 与 ab|c 同串)', () => {
  const [b64, sig] = VECTOR_TOKEN.split('.');
  assert.equal(JSON.parse(Buffer.from(b64, 'base64url').toString()).userId, 'usr_betting_demo');
  assert.equal(sig.length, 64, '签名不是 hex 编码的 SHA-256');
  assert.match(sig, /^[0-9a-f]+$/, '签名必须是小写 hex —— 大写或 base64 对面验不过');
});

test('换一个密钥必然签出不同的串(否则等于没在签)', () => {
  assert.notEqual(signSupportToken('another-secret', VECTOR_PAYLOAD), VECTOR_TOKEN);
});

test('payload 改一个字节,凭条就得变(签的确实是内容,不是常量)', () => {
  const tampered = { ...VECTOR_PAYLOAD, userId: 'usr_betting_demX' };
  assert.notEqual(signSupportToken(VECTOR_SECRET, tampered), VECTOR_TOKEN);
});

// ── payload 组装 ──────────────────────────────────────────────────────────
test('有效期 5 分钟,且必须远低于 ai-support 的 1 小时上限(超了对面判畸形直接拒)', () => {
  assert.equal(SUPPORT_TOKEN_TTL_MS, 5 * 60_000);
  const p = buildSupportTokenPayload({
    supportTenantId: 't', userId: 'u', now: 1_000_000, jti: 'j',
  });
  assert.equal(p.exp, 1_000_000 + 5 * 60_000);
  assert.ok(SUPPORT_TOKEN_TTL_MS < 60 * 60_000, '超过 ai-support 的 exp 上限,凭条会被整批拒掉');
});

test('空昵称不许塞进 payload —— 对面按 name 是否存在决定显示「匿名」还是名字', () => {
  const a = buildSupportTokenPayload({ supportTenantId: 't', userId: 'u', name: '   ', now: 0, jti: 'j' });
  assert.equal('name' in a, false);
  const b = buildSupportTokenPayload({ supportTenantId: 't', userId: 'u', name: ' 张三 ', now: 0, jti: 'j' });
  assert.equal(b.name, '张三');
});

test('空 attrs 不许塞进 payload(对面对每个字段都要付 token 费)', () => {
  const p = buildSupportTokenPayload({ supportTenantId: 't', userId: 'u', attrs: {}, now: 0, jti: 'j' });
  assert.equal('attrs' in p, false);
});

test('**payload 的 tenantId 是 ai-support 的租户 id,不是 slug** —— 填反的症状是 widget 弹得出但认不了人', () => {
  const p = buildSupportTokenPayload({ supportTenantId: 'tnt_abc123', userId: 'u', now: 0, jti: 'j' });
  assert.equal(p.tenantId, 'tnt_abc123');
});

// ── 客服系统地址 ──────────────────────────────────────────────────────────
test('地址:https 公网放行;http 公网拒绝', () => {
  assert.equal(checkSupportOrigin('https://support.example.com').ok, true);
  assert.equal(checkSupportOrigin('https://support.example.com:8443').ok, true);
  assert.equal(checkSupportOrigin('http://support.example.com').ok, false);
});

test('**回环必须放行** —— 研发期 ai-support 就跑在 localhost,拒掉它本机根本联调不了', () => {
  assert.equal(checkSupportOrigin('http://localhost:3210').ok, true);
  assert.equal(checkSupportOrigin('http://127.0.0.1:3210').ok, true);
});

test('内网地址走 https 也拒 —— 玩家页面里挂一个内网脚本源没有任何合理场景', () => {
  assert.equal(checkSupportOrigin('https://10.0.0.5').ok, false);
  assert.equal(checkSupportOrigin('https://support.internal').ok, false);
});

test('只收 origin:带路径 / 带查询 / 末尾斜杠一律拒(我们要在后面拼 /widget.js)', () => {
  for (const bad of [
    'https://support.example.com/',
    'https://support.example.com/chat',
    'https://support.example.com?a=1',
    'https://support.example.com/widget.js',
  ]) {
    assert.equal(checkSupportOrigin(bad).ok, false, `「${bad}」应被拒`);
  }
});

test('地址里带账号密码要拒(会随日志和错误信息漏出去),且拒绝理由要说得出怎么改', () => {
  const v = checkSupportOrigin('https://u:p@support.example.com');
  assert.equal(v.ok, false);
  assert.match(v.reason ?? '', /账号密码/);
  assert.match(checkSupportOrigin('http://support.example.com').reason ?? '', /https/);
});

test('空地址与乱串要拒,不许静默通过', () => {
  assert.equal(checkSupportOrigin('').ok, false);
  assert.equal(checkSupportOrigin('   ').ok, false);
  assert.equal(checkSupportOrigin('support.example.com').ok, false, '没写协议应当拒并提示要带 https://');
});

// ── 开通判定:半开一律当未开通 ────────────────────────────────────────────
const tenantWith = (支持: Record<string, unknown>) => ({ config: { supportIntegration: 支持 } } as never);
const FULL = {
  enabled: true, origin: 'https://support.example.com',
  slug: 'demo', supportTenantId: 'tnt_abc', secretEncrypted: 'v1:x:y:z',
};

test('四项配齐且开关打开 → 开通', () => {
  assert.equal(isSupportEnabled(tenantWith(FULL)), true);
  assert.deepEqual(supportWidgetParams(tenantWith(FULL)), {
    origin: 'https://support.example.com', slug: 'demo',
  });
});

test('**少任何一项都算未开通** —— 半开的表现是悬浮球点了没反应,比没有更糟', () => {
  for (const k of ['origin', 'slug', 'supportTenantId', 'secretEncrypted'] as const) {
    const partial = { ...FULL, [k]: '' };
    assert.equal(isSupportEnabled(tenantWith(partial)), false, `缺「${k}」时不该判为已开通`);
    assert.equal(supportWidgetParams(tenantWith(partial)), null, `缺「${k}」时玩家端必须零注入`);
  }
});

test('总开关关掉 = 零注入(不是隐藏按钮)', () => {
  assert.equal(isSupportEnabled(tenantWith({ ...FULL, enabled: false })), false);
  assert.equal(supportWidgetParams(tenantWith({ ...FULL, enabled: false })), null);
});

test('没配过 / config 为空 / 租户为 null,三种都要安全落到未开通', () => {
  assert.equal(isSupportEnabled(null), false);
  assert.equal(isSupportEnabled({ config: {} } as never), false);
  assert.equal(isSupportEnabled({ config: null } as never), false);
  assert.equal(isSupportEnabled(tenantWith({})), false);
});

test('**配置视图绝不回显密钥**,只报配没配', () => {
  const v = supportConfigView(tenantWith(FULL));
  assert.equal(v.secretConfigured, true);
  assert.equal(JSON.stringify(v).includes('v1:x:y:z'), false, '视图里带出了密文');
  assert.equal('secret' in v, false);
  assert.equal('secretEncrypted' in v, false);
});

// ── 结构守卫 ──────────────────────────────────────────────────────────────
test('**attrs 只能由构建器产出** —— 签发处不许自己手拼一个对象', () => {
  const src = read('src/lib/supportIntegration.ts');
  const fn = regionFrom(src, 'export async function issueSupportToken(', '// ── 配置写入', '客服凭条签发');
  assert.match(fn, /await loadSupportAttrs\(/, '签发处没走构建器');
  assert.doesNotMatch(fn, /attrs:\s*\{/, '签发处手拼了 attrs 对象 —— 白名单被绕过');
});

test('密钥落库必须加密;明文密钥不许出现在任何返回给前端的形状里', () => {
  const src = read('src/lib/supportIntegration.ts');
  assert.match(src, /encryptSecret\(/, '写入没走加密');
  assert.match(src, /decryptSecret\(/, '读取没走解密');
  const view = regionFrom(src, 'export function supportConfigView(', 'export function isSupportEnabled(', '配置视图');
  assert.doesNotMatch(view, /decryptSecret/, '配置视图里解了密 —— 密钥会跟着响应体出去');
});

test('写配置必须走 updateTenantConfig(锁内读改写),不许事务外整包写', () => {
  const src = read('src/lib/supportIntegration.ts');
  // 本文件只提供 patch 函数,真正的写入由调用方在 updateTenantConfig 里执行;
  // 所以这里钉的是「本文件不许自己 update Tenant」。
  assert.doesNotMatch(src, /prisma\.tenant\.update/, 'supportIntegration 自己写了 Tenant —— 会与别的写者互相丢更新');
  assert.match(src, /applySupportConfigPatch/, '缺少给 updateTenantConfig 用的 mutate 函数');
});

test('密钥的空串语义是「不改」而不是「清空」—— 表单每次提交都会带一个空密码框', () => {
  const src = read('src/lib/supportIntegration.ts');
  const fn = regionFrom(src, 'export function applySupportConfigPatch(', '\n}\n', '配置写入');
  assert.match(fn, /patch\.secret !== undefined && patch\.secret\.trim\(\)/,
    '空串没有被当成「不改」,运营改一次开关就会把密钥抹掉');
  assert.match(fn, /patch\.clearSecret/, '没有显式的清空通道');
});
