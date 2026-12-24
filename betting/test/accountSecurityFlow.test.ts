import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import {
  copiedMsg, createDevicesFlow, createEmailFlow, createOverviewFlow, createPasswordFlow, createPinFlow, createTwoFactorFlow, enableReady, mailRow, otherSessions,
  passwordReady, pinReady, proofKinds, remainingText, securityFetch, securityNudge, withSessionCheck, type EmailInfo, type SecurityReply, type SecuritySend,
} from '../src/lib/accountSecurityFlow';
import { V2_NETWORK_ERROR } from '../src/lib/v2/api';
import { v2SecuritySend } from '../src/components/v2/pages/security/securitySend';
import { SecurityPage } from '../src/components/v2/pages/security/SecurityPage';
import { RecoveryCodes, TwoFactorForm, EmailForm, PasswordForm, PinForm } from '../src/components/v2/pages/security/SecurityForms';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';

// 安全中心的流程(v2-features T04):旧站与 /v2 共用 `lib/accountSecurityFlow.ts`。
// 桩按「方法 + 接口名 + 请求体」作答,参数不对就答错 —— 少传一个字段这里会红。

(globalThis as { React?: typeof React }).React = React;

type Call = { method: string; name: string; body?: object };
type Answer = SecurityReply<unknown> | 'offline';
/** 手动放行的桩:`next(回答)` 才让最早那个请求回来。 */
function gated() {
  const calls: Call[] = [];
  const waiting: Array<{ ok: (r: SecurityReply<never>) => void; no: (e: Error) => void }> = [];
  const send = ((method: string, name: string, body?: object) => {
    calls.push({ method, name, body });
    return new Promise((ok, no) => waiting.push({ ok, no }));
  }) as SecuritySend;
  const next = async (a: Answer) => {
    const w = waiting.shift();
    assert.ok(w, '没有在等的请求');
    if (a === 'offline') w.no(new TypeError('Failed to fetch')); else w.ok(a as SecurityReply<never>);
    await new Promise((r) => setImmediate(r));
  };
  return { send, calls, next };
}
const OK: Answer = { ok: true, data: {} };
const no = (error?: string): Answer => ({ ok: false, error });
const INFO: EmailInfo = { email: null, verified: false, pendingEmail: null, mailReady: true, totpEnabled: false, paymentPinSet: false };
const noop = () => {};

// ── 一次提交只发一次 ──────────────────────────────────────────────────────
// 每个提交动作各一条:`fill` 填好,`fire` 提交,期望的那一个请求逐字段写死。
type AnyFlow = { get: () => { busy: boolean; msg: { text: string } | null }; clear: () => void };
type Case = { name: string; call: Call; fallback: string; make: (s: SecuritySend) => AnyFlow; fire: (f: never, done: () => void) => Promise<void> };
const C = <F extends AnyFlow>(name: string, call: Call, fallback: string, make: (s: SecuritySend) => F, fire: (f: F, done: () => void) => Promise<void>): Case => ({ name, call, fallback, make, fire: fire as Case['fire'] });
const pwFlow = (s: SecuritySend) => { const f = createPasswordFlow(s, noop); f.set({ current: 'old-pass', next: 'new-pass-1', confirm: 'new-pass-1' }); return f; };
const pinFlow = (s: SecuritySend) => { const f = createPinFlow(s, noop); f.set({ loginPassword: 'login-pw', newPin: '135790' }); return f; };
const tfFlow = (recovery: boolean) => (s: SecuritySend) => { const f = createTwoFactorFlow(s, noop); f.set({ pw: 'login-pw', useRecovery: recovery }); f.setToken('12a3456'); f.setRecovery('abcde12345'); return f; };
const mailFlow = (info: EmailInfo) => (s: SecuritySend) => { const f = createEmailFlow(info, s, noop); f.set({ email: 'a@b.test' }); f.setProof('65 4321'); f.setCode('77x7777'); return f; };
const CASES: Case[] = [
  C('改登录密码', { method: 'POST', name: 'password', body: { current: 'old-pass', next: 'new-pass-1' } }, '修改失败', pwFlow, (f, d) => f.save(d)),
  C('设支付密码', { method: 'POST', name: 'payment-password', body: { loginPassword: 'login-pw', newPin: '135790' } }, '设置失败', pinFlow, (f, d) => f.save(d)),
  C('生成两步验证密钥', { method: 'POST', name: '2fa/setup', body: undefined }, '初始化失败', tfFlow(false), (f) => f.startSetup()),
  C('开启两步验证', { method: 'POST', name: '2fa/enable', body: { token: '123456', loginPassword: 'login-pw' } }, '验证码错误', tfFlow(false), (f, d) => f.enable(d)),
  C('用动态码关闭两步验证', { method: 'POST', name: '2fa/disable', body: { loginPassword: 'login-pw', token: '123456' } }, '验证码错误', tfFlow(false), (f, d) => f.disable(d)),
  C('用恢复码关闭两步验证', { method: 'POST', name: '2fa/disable', body: { loginPassword: 'login-pw', recoveryCode: 'ABCDE12345' } }, '验证码错误', tfFlow(true), (f, d) => f.disable(d)),
  C('重新生成恢复码', { method: 'POST', name: '2fa/recovery-codes', body: { loginPassword: 'login-pw', recoveryCode: 'ABCDE12345' } }, '操作失败', tfFlow(true), (f, d) => f.regenerate(d)),
  C('给新邮箱发码', { method: 'POST', name: 'email', body: { action: 'sendBindCode', email: 'a@b.test' } }, '操作失败', mailFlow(INFO), (f) => f.sendBindCode()),
  C('给旧邮箱发码', { method: 'POST', name: 'email', body: { action: 'sendIdentityCode' } }, '操作失败', mailFlow({ ...INFO, verified: true }), (f) => f.sendIdentityCode()),
  C('证明本人', { method: 'POST', name: 'email', body: { action: 'proveIdentity', kind: 'emailCode', code: '654321', email: 'a@b.test' } }, '操作失败', mailFlow({ ...INFO, verified: true }), (f) => f.prove()),
  C('确认邮箱', { method: 'POST', name: 'email', body: { action: 'confirm', code: '777777' } }, '操作失败', mailFlow(INFO), (f, d) => f.confirm(d)),
];

for (const c of CASES) {
  test(`${c.name}:同一刻连点只发一次,请求体逐字段对;回来之后才能再提交`, async () => {
    const g = gated();
    const f = c.make(g.send);
    const all = [1, 2, 3].map(() => c.fire(f as never, noop));
    assert.deepEqual(g.calls, [c.call], `${c.name}:提交锁没挡住连点,或请求体不对`);
    assert.equal(f.get().busy, true, '提交中没有标忙 —— 按钮不会锁');
    await g.next(no('x'));
    await Promise.all(all);
    assert.equal(f.get().busy, false);
    void c.fire(f as never, noop);
    assert.equal(g.calls.length, 2, '上一次回来后点不动了');
  });

  test(`${c.name}:失败显示接口原话,接口没说话才用兜底;填的内容留着,不算办成`, async () => {
    const g = gated();
    const f = c.make(g.send);
    const { busy: _b, msg: _m, ...before } = f.get();
    let done = 0;
    for (const [answer, want] of [[no('接口说的那句话,约 3 分钟后可再试'), '接口说的那句话,约 3 分钟后可再试'], [no(), c.fallback]] as const) {
      const p = c.fire(f as never, () => { done++; });
      assert.equal(f.get().msg, null, '重新提交时上一次的提示没清掉');
      await g.next(answer);
      await p;
      const { busy, msg, ...after } = f.get();
      assert.deepEqual([msg, busy], [{ tone: 'bad', text: want }, false], `${c.name} 失败时显示的话不对`);
      assert.deepEqual(after, before, `${c.name} 失败后已填的内容变了`);
    }
    assert.equal(done, 0);
  });

  test(`${c.name}:断网不重试、解锁、填的内容留着`, async () => {
    const g = gated();
    const f = c.make(g.send);
    const { busy: _b, msg: _m, ...before } = f.get();
    const p = c.fire(f as never, noop);
    const thrown = assert.rejects(p, /Failed to fetch/);
    await g.next('offline');
    await thrown;
    const { busy, msg, ...after } = f.get();
    assert.deepEqual([busy, msg, after, g.calls.length], [false, null, before, 1]);
  });

  test(`${c.name}:关掉即清空,在途的响应回来也不写回`, async () => {
    const g = gated();
    const f = c.make(g.send);
    const p = c.fire(f as never, noop);
    f.clear();
    const empty = JSON.stringify(f.get());
    for (const secret of ['old-pass', 'new-pass-1', 'login-pw', '135790', '123456', 'ABCDE12345', '654321', '777777', 'a@b.test']) assert.ok(!empty.includes(secret), `${c.name} 关掉后还留着填的内容`);
    await g.next({ ok: true, data: { secret: 'S3CRET', otpauthUrl: 'otpauth://x', recoveryCodes: ['C0DE'], masked: 'a…@b.test' } });
    await p;
    assert.equal(JSON.stringify(f.get()), empty, `${c.name} 关掉后,晚到的响应又写回了状态`);
  });
}

// ── 本地校验 ──────────────────────────────────────────────────────────────

test('改登录密码:太短、两次不一致在本地拦下,话与旧站一致,不发请求', async () => {
  const g = gated();
  const f = createPasswordFlow(g.send, noop);
  f.set({ current: 'x', next: '1234567', confirm: '1234567' });
  await f.save(noop);
  assert.equal(f.get().msg?.text, '新密码至少 8 位');
  f.set({ next: '12345678' });
  await f.save(noop);
  assert.equal(f.get().msg?.text, '两次密码不一致');
  assert.deepEqual([f.get().current, f.get().next, g.calls.length], ['x', '12345678', 0]);
});

test('支付密码:不是 6 位在本地拦下', async () => {
  const g = gated();
  const f = createPinFlow(g.send, noop);
  f.set({ loginPassword: 'x', newPin: '12345' });
  await f.save(noop);
  assert.deepEqual([f.get().msg?.text, g.calls.length], ['支付密码必须为 6 位数字', 0]);
});

test('按钮什么时候能点', () => {
  const base = { msg: null, busy: false };
  assert.deepEqual([passwordReady({ ...base, current: 'a', next: 'b', confirm: '' }), passwordReady({ ...base, current: 'a', next: 'b', confirm: 'c' })], [false, true]);
  assert.deepEqual([pinReady({ ...base, loginPassword: 'a', newPin: '12345' }), pinReady({ ...base, loginPassword: '', newPin: '123456' }), pinReady({ ...base, loginPassword: 'a', newPin: '123456' })], [false, false, true]);
  const t = { ...base, setup: null, token: '123456', pw: '', useRecovery: false, recovery: '', remaining: null };
  assert.deepEqual([enableReady(t), enableReady({ ...t, pw: 'x' }), enableReady({ ...t, pw: 'x', token: '1' })], [false, true, false]);
});

// ── 办成之后 ──────────────────────────────────────────────────────────────

test('办成才回调;恢复码只经回调给一次,不进表单状态', async () => {
  const g = gated();
  let done = 0;
  const pw = pwFlow(g.send);
  const p1 = pw.save(() => { done++; });
  await g.next(OK); await p1;
  assert.equal(done, 1);
  const tf = tfFlow(false)(g.send);
  const got: string[][] = [];
  for (const fire of [tf.enable, tf.regenerate]) {
    const p = fire((c) => got.push(c));
    await g.next({ ok: true, data: { recoveryCodes: ['CODE-A', 'CODE-B'] } }); await p;
  }
  assert.deepEqual(got, [['CODE-A', 'CODE-B'], ['CODE-A', 'CODE-B']]);
  assert.ok(!JSON.stringify(tf.get()).includes('CODE-A'));
});

test('两步验证:切换第二凭证清提示、不清密码;剩余个数取不到不报错', async () => {
  const g = gated();
  const f = tfFlow(false)(g.send);
  f.set({ msg: { tone: 'bad', text: 'x' } });
  f.switchSecond();
  assert.deepEqual([f.get().useRecovery, f.get().msg, f.get().pw], [true, null, 'login-pw']);
  const a = f.loadRemaining(); await g.next({ ok: true, data: { remaining: 2, low: true, other: 1 } }); await a;
  assert.deepEqual(f.get().remaining, { remaining: 2, low: true });
  const b = f.loadRemaining(); await g.next('offline'); await b;
  assert.deepEqual(f.get().remaining, { remaining: 2, low: true });
  assert.match(remainingText({ remaining: 2, low: true }), /只剩 2 个/);
  assert.equal(remainingText({ remaining: 9, low: false }), '备用恢复码还剩 9 个。');
});

test('邮箱:首绑填地址起步、换绑先证明本人;发出后到输码;换验证方式清掉已填的码', async () => {
  const g = gated();
  const bind = mailFlow(INFO)(g.send);
  assert.equal(bind.get().step, 'fill');
  const p = bind.sendBindCode(); await g.next({ ok: true, data: { masked: 'a…@b.test' } }); await p;
  assert.deepEqual([bind.get().step, bind.get().msg], ['code', { tone: 'ok', text: '验证码已发到 a…@b.test' }]);
  const all = { ...INFO, verified: true, totpEnabled: true, paymentPinSet: true };
  const change = mailFlow(all)(g.send);
  assert.equal(change.get().step, 'prove');
  const q = change.sendIdentityCode(); await g.next({ ok: true, data: { masked: 'o…@b.test' } }); await q;
  assert.equal(change.get().step, 'prove', '给旧邮箱发码之后不该跳到输新码那一步');
  change.setKind('paymentPin');
  assert.deepEqual([change.get().kind, change.get().proof, change.get().msg], ['paymentPin', '', null]);
  assert.deepEqual(proofKinds(all).map((k) => k.v), ['emailCode', 'totp', 'paymentPin']);
  assert.deepEqual(proofKinds({ ...all, totpEnabled: false, paymentPinSet: false }).map((k) => k.v), ['emailCode']);
});

// ── 设备 ──────────────────────────────────────────────────────────────────

const S = (id: string, current = false) => ({ id, deviceLabel: 'Chrome · macOS', ipMasked: null, createdAt: '2026-12-20T00:00:00Z', current });

test('踢设备:同一台连点只发一次,踢完重取列表;踢一台与退出全部的参数是两种形状', async () => {
  const g = gated();
  const f = createDevicesFlow(g.send, noop);
  let changed = 0;
  const first = f.revoke({ id: 's1' }, () => { changed++; });
  assert.equal(await f.revoke({ id: 's1' }), null);
  assert.deepEqual(g.calls, [{ method: 'POST', name: 'sessions/revoke', body: { id: 's1' } }]);
  assert.equal(f.get().busyId, 's1');
  await g.next(no('找不到这台设备'));
  await g.next({ ok: true, data: { sessions: [S('me', true)] } });
  await g.next({ ok: true, data: { events: [] } });
  assert.deepEqual(await first, { ok: false, error: '找不到这台设备' }, '接口的话要交还给页面');
  assert.deepEqual([changed, f.get().busyId, f.get().sessions?.length], [1, null, 1]);
  void f.revoke({ all: true });
  assert.deepEqual(g.calls.at(-1)?.body, { all: true });
  assert.deepEqual([otherSessions(null), otherSessions([S('me', true)]), otherSessions([S('me', true), S('b')])], [0, 0, 1]);
});

test('登录记录取不到不拖垮设备列表,反过来也一样;失败分别记', async () => {
  const g = gated();
  const f = createDevicesFlow(g.send, noop);
  const p = f.load();
  assert.deepEqual(g.calls.map((c) => c.name), ['sessions', 'login-events']);
  await g.next({ ok: true, data: { sessions: [S('me', true)] } });
  await g.next('offline'); await p;
  assert.deepEqual([f.get().sessions?.length, f.get().sessionsError, f.get().events, f.get().eventsError?.ok], [1, null, [], false]);
  const q = f.load(); await g.next(no('慢一点')); await g.next({ ok: true, data: { events: [] } }); await q;
  assert.deepEqual([f.get().sessions?.length, f.get().sessionsError?.error, f.get().eventsError], [1, '慢一点', null]);
});

// ── 总览 ──────────────────────────────────────────────────────────────────

test('总览:旧站多取一次设备数,新版不取;资料失败记下来,邮箱失败只是那一行没数据', async () => {
  const g = gated();
  const old = createOverviewFlow(g.send, true, noop);
  const p = old.load();
  assert.deepEqual(g.calls.map((c) => c.name), ['profile', 'sessions', 'email']);
  await g.next({ ok: true, data: { twoFactorEnabled: true, hasPaymentPassword: false } });
  await g.next({ ok: true, data: { sessions: [S('a'), S('b')] } });
  await g.next(no()); await p;
  assert.deepEqual(old.get(), { profile: { twoFactorEnabled: true, hasPaymentPassword: false }, mail: null, sessionCount: 2, failed: null });
  g.calls.length = 0;
  const v2 = createOverviewFlow(g.send, false, noop);
  const q = v2.load();
  assert.deepEqual(g.calls.map((c) => c.name), ['profile', 'email']);
  await g.next({ ok: false, error: '请先登录', status: 401 }); await g.next({ ok: true, data: INFO }); await q;
  assert.deepEqual([v2.get().profile, v2.get().failed], [null, { ok: false, error: '请先登录', status: 401 }]);
  const r = v2.load(); await g.next('offline'); await g.next(OK); await r;
  assert.deepEqual(v2.get().failed, { ok: false });
});

test('邮箱那一行与找回提示', () => {
  const row = (m: Partial<EmailInfo> | null) => { const r = mailRow(m && { ...INFO, ...m }); return [r.status, r.tone, r.action]; };
  assert.deepEqual(row(null), ['—', 'mut', '—']);
  assert.deepEqual(row({}), ['未绑定', 'mut', '绑定邮箱']);
  assert.deepEqual(row({ email: 'a' }), ['待验证', 'wait', '更换邮箱']);
  assert.deepEqual(row({ email: 'a', verified: true }), ['已验证', 'ok', '更换邮箱']);
  assert.deepEqual(row({ mailReady: false }), ['未绑定', 'mut', '查看']);
  const none = { twoFactorEnabled: false, hasPaymentPassword: false };
  assert.equal(securityNudge(none, INFO).nudge, 'none');
  assert.equal(securityNudge({ ...none, twoFactorEnabled: true }, INFO).text, null);
  assert.equal(securityNudge(none, null).text, null, '邮箱状态没取到时不许猜');
});

test('复制提示', () => assert.deepEqual([copiedMsg(true), copiedMsg(false)], [{ tone: 'ok', text: '已复制到剪贴板' }, { tone: 'plain', text: '请手动复制' }]));

// ── 传输:两套外观各一个 ──────────────────────────────────────────────────

async function withFetch<T>(impl: (url: string, init?: RequestInit) => Promise<Response>, run: () => Promise<T>): Promise<T> {
  const old = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  try { return await run(); } finally { globalThis.fetch = old; }
}
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });

test('旧站传输:请求形状与抽出来之前一样,断网照旧抛出', async () => {
  const seen: unknown[] = [];
  await withFetch(async (url, init) => { seen.push([url, init]); return json(400, { ok: false, error: '原话' }); }, async () => {
    assert.deepEqual(await securityFetch('POST', 'password', { a: 1 }), { ok: false, error: '原话' });
    await securityFetch('POST', '2fa/setup');
    await securityFetch('GET', 'profile');
  });
  assert.deepEqual(seen, [
    ['/api/account/password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' }],
    ['/api/account/2fa/setup', { method: 'POST' }],
    ['/api/account/profile', undefined],
  ]);
  await withFetch(async () => { throw new TypeError('Failed to fetch'); }, () => assert.rejects(securityFetch('GET', 'profile'), /Failed to fetch/));
});

test('新版传输:接口原话与状态码原样给流程;断网有一句话;密码错的 401 不算掉线,会话真没了才去登录', async () => {
  let gone = 0;
  const send = v2SecuritySend(() => { gone++; });
  const urls: string[] = [];
  let profile = 200;
  await withFetch(async (url) => {
    urls.push(url);
    return url.endsWith('/profile') ? json(profile, profile === 200 ? { ok: true, data: {} } : { ok: false, error: '请先登录' }) : json(401, { ok: false, error: '当前密码错误' });
  }, async () => {
    assert.deepEqual(await send('POST', 'password', {}), { ok: false, error: '当前密码错误', status: 401 });
    assert.deepEqual([gone, urls], [0, ['/api/account/password', '/api/account/profile']]);
    profile = 401;
    await send('POST', 'password', {});
    assert.equal(gone, 1, '会话没了却没去登录页');
    await send('GET', 'profile');
    assert.equal(gone, 2);
  });
  await withFetch(async () => { throw new TypeError('x'); }, async () => assert.deepEqual(await send('POST', 'password', {}), { ok: false, error: V2_NETWORK_ERROR, status: 0 }));
  assert.equal(gone, 2, '断网不是掉线');
  const pass = withSessionCheck((async () => ({ ok: false, error: '太频繁', status: 429 })) as SecuritySend, () => { gone++; });
  await pass('POST', 'password');
  assert.equal(gone, 2);
});

// ── 新版页面 ──────────────────────────────────────────────────────────────

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const render = (el: React.ReactElement) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
  createElement(V2SurfacesProvider, { member: { username: 'u', balance: '$1.00' }, wide: null, children: el })));
const idle = (async () => ({ ok: false })) as SecuritySend;

test('新版:首帧是加载中;表单里密码都是密码框', () => {
  assert.match(render(createElement(SecurityPage)), /<h1>安全中心<\/h1>[\s\S]*aria-label="加载中"/);
  const pw = render(createElement(PasswordForm, { send: idle, onSaved: noop }));
  assert.equal(pw.split('type="password"').length - 1, 3);
  assert.equal(render(createElement(PinForm, { send: idle, onSaved: noop })).split('type="password"').length - 1, 7, '登录密码 + 6 格支付密码');
  assert.match(render(createElement(TwoFactorForm, { send: idle, onSaved: noop, onCodes: noop, enabled: true })), /type="password"[\s\S]*关闭两步验证[\s\S]*重新生成恢复码/);
});

test('新版:恢复码没勾「保存好了」时「完成」不能点', () => {
  const html = render(createElement(RecoveryCodes, { codes: ['AAAA', 'BBBB'], onDone: noop }));
  assert.match(html, /<code>AAAA<\/code>[\s\S]*<code>BBBB<\/code>/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>完成</);
});

test('新版:没接邮件时只有说明(与旧站同一句),没有输入框', () => {
  const html = render(createElement(EmailForm, { send: idle, onSaved: noop, info: { ...INFO, mailReady: false, totpEnabled: true } }));
  assert.match(html, /本站尚未开通邮箱找回。绑定了也发不出验证信,所以这里暂时不开放。[\s\S]*两步验证:已开启[\s\S]*支付密码:未设置/);
  assert.doesNotMatch(html, /<input/);
});

// ── 接线 ──────────────────────────────────────────────────────────────────

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const OLD = 'src/app/(member)/account/security/SecurityClient.tsx';
const NEW = ['SecurityPage.tsx', 'SecurityForms.tsx', 'securitySend.ts'].map((f) => `src/components/v2/pages/security/${f}`);

test('两套外观都走这一份流程,自己不再直接发请求', () => {
  for (const flow of ['createPasswordFlow', 'createPinFlow', 'createTwoFactorFlow', 'createEmailFlow', 'createDevicesFlow', 'createOverviewFlow']) {
    assert.match(code(OLD), new RegExp(`${flow}\\((state, )?securityFetch`), `旧站没用 ${flow}`);
    assert.ok(NEW.some((f) => code(f).includes(`${flow}(`)), `新版没用 ${flow}`);
  }
  for (const f of [OLD, ...NEW]) assert.doesNotMatch(code(f), /\bfetch\(/, `${f} 又自己发请求了`);
});

test('React 壳:组件卸载(弹层关掉)时清空', () => {
  assert.match(code('src/components/account/useSecurityFlow.ts'), /useEffect\(\(\) => \(\) => flow\.clear\(\), \[flow\]\);/);
  assert.match(code(NEW[0]), /useEffect\(\(\) => \(\) => closePanel\(\), \[closePanel\]\);/, '离开页面时没关弹层 —— 填的密码会留在别的页上');
});

test('密码、动态码、密钥、恢复码不落地:这几个文件不碰地址栏、本地存储、控制台、埋点', () => {
  for (const f of ['src/lib/accountSecurityFlow.ts', 'src/components/account/useSecurityFlow.ts', ...NEW]) {
    assert.doesNotMatch(code(f), /localStorage|sessionStorage|indexedDB|document\.cookie|console\.|sendBeacon|pushState|replaceState|URLSearchParams|\btrack\w*\(/, f);
  }
});
