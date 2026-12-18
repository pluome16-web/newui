import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { signerAuthNotice, isFailFresh, SIGNER_FAIL_FRESH_MS } from '../src/lib/signerAuthSpec';

// 「签名器在敲门但进不来」的守卫(2026-09-01,用户实撞一小时)。
//
// 原形态:租户后台把三种情况显示成同一句话「签名器未在线」——
//   ① 租户就是不跑签名器(走人工打款)—— 正常
//   ② 签名器在跑,但后台没配密钥   —— 一分钟能修
//   ③ 签名器在跑,但密钥对不上     —— 一分钟能修
// 当天真实形态是 ③:`.env` 里是 8 位旧串、后台是新的 32 位串,连敲一小时。
// 最后靠人从签名器日志、数据库、链上三个方向对出来 ——
// **而平台在第一次 401 的那一秒就已经知道了。**

const NOW = Date.parse('2026-09-01T13:00:00Z');
const fail = (reason: 'no_secret' | 'mismatch', agoMs = 60_000, count = 40) =>
  ({ at: new Date(NOW - agoMs).toISOString(), count, reason } as const);

test('两种失败必须说成两句话 —— 修法不同', () => {
  const a = signerAuthNotice(fail('no_secret'), NOW);
  const b = signerAuthNotice(fail('mismatch'), NOW);
  assert.ok(a && b);
  assert.notEqual(a.title, b.title, '两种原因说成了同一句话 —— 那正是这条修复要消灭的');
  assert.match(a.title, /还没配密钥/);
  assert.match(b.title, /对不上/);
  // 两条都要给出**去哪改**,否则运营看到也不知道下一步
  for (const n of [a, b]) assert.match(n.detail, /PAYOUT_SECRET/, '没说清签名器那一边改哪里');
  for (const n of [a, b]) assert.match(n.detail, /资金托管/, '没说清后台那一边改哪里');
});

test('没有失败记录时绝不报 —— 「不跑签名器」是租户的正当选择', () => {
  // 一页里只要有一行永远亮着,整页就没人看了(cronDegraded 那一轮的学费)。
  assert.equal(signerAuthNotice(null, NOW), null);
});

test('陈旧的失败不再报 —— 签名器被关掉之后不该还挂着提示', () => {
  assert.ok(isFailFresh(fail('mismatch', 60_000), NOW), '一分钟前的失败应算「正在发生」');
  assert.ok(!isFailFresh(fail('mismatch', SIGNER_FAIL_FRESH_MS + 1000), NOW), '超过窗口仍算新鲜');
  assert.equal(signerAuthNotice(fail('mismatch', SIGNER_FAIL_FRESH_MS + 1000), NOW), null);
});

test('文案里不许出现密钥内容或指纹', () => {
  // 这是个能被在线爆破的端点,任何「你猜得对不对」的反馈都是帮凶。
  const n = signerAuthNotice(fail('mismatch'), NOW)!;
  const all = n.title + n.detail;
  for (const leak of ['指纹', '长度', 'sha256', '前缀']) {
    assert.ok(!all.includes(leak), `文案里出现了 ${leak} —— 会给爆破者反馈`);
  }
});

// ── 接线守卫:判定写对了但没接上,故障形态一模一样(纪律 ②⁗)──────────────
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('两条签名器接口都在认证失败时记一笔,成功时清掉', () => {
  for (const p of ['src/app/api/internal/payouts/route.ts', 'src/app/api/internal/sweep/route.ts']) {
    const code = strip(readFileSync(p, 'utf8'));
    const auth = regionFrom(code, 'async function authTenant', '\n}', `${p} 的认证函数`);
    assert.match(auth, /noteSignerAuthFailure\(tenant\.id, 'no_secret'\)/, `${p}:没配密钥那一支没记`);
    assert.match(auth, /noteSignerAuthFailure\(tenant\.id, 'mismatch'\)/, `${p}:密钥不匹配那一支没记`);
    // **成功时必须清** —— 不清就是一行永远红。
    assert.match(auth, /clearSignerAuthFailure\(tenant\.id\)/, `${p}:认证成功时没有清掉失败记录`);
    // 反向:租户都不存在时不许记 —— 否则猜个 slug 就能往库里造行。
    assert.match(auth, /if \(!tenant\) return null;/, `${p}:未知租户也会被记一笔`);
  }
});

test('服务状况页与托管就绪条都用这套判定,而不是各写一句', () => {
  const sh = strip(readFileSync('src/lib/serviceHealth.ts', 'utf8'));
  assert.match(sh, /signerAuthNotice\(authFail\)/, '服务状况页没用共用判定');
  assert.match(sh, /readSignerAuthFailure\(tenant\.id\)/, '服务状况页没去读失败记录');
  const api = strip(readFileSync('src/app/api/admin/custody/route.ts', 'utf8'));
  assert.match(api, /signerAuth: signerAuthNotice\(authFail\)/, '托管接口没带出认证状态');
  const ui = strip(readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8'));
  assert.match(ui, /view\?\.signerAuth\s*$|view\?\.signerAuth\n|view\?\.signerAuth/, '就绪条没有读它');
});

// ── 一次性回显 + 生成按钮 ────────────────────────────────────────────────────
test('保存成功后一次性回显 —— 那个框只写不读,不回显你就没法填到第二个地方', () => {
  const raw = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  const ui = strip(raw);
  assert.match(ui, /setJustSaved\(typed\)/, '保存后没有把刚填的值留下来回显');
  assert.match(ui, /PAYOUT_SECRET="\$\{justSaved\}"/, '没有给出可直接粘贴的 .env 行');
  assert.match(ui, /只显示这一次/, '没有说清它只出现一次');
  // **不许落库、不许从接口重取** —— 回显的只能是「你刚刚自己输入的那个值」。
  assert.ok(!ui.includes('justSaved') || !/view\?\.payoutSecret\b/.test(ui),
    '页面试图从接口读回密钥 —— 那个字段必须保持只写不读');
});

test('生成按钮用密码学随机,不是 Math.random', () => {
  const ui = strip(readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8'));
  assert.match(ui, /crypto\.getRandomValues/, '生成按钮没了,或用了非密码学随机');
  assert.ok(!/Math\.random\(\)[\s\S]{0,80}setSignerSecret/.test(ui), '用 Math.random 生成密钥');
});
