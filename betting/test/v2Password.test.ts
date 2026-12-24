import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import type { Tenant } from '@prisma/client';
import { V2SurfacesProvider } from '../src/components/v2/common/V2Surfaces';
import { ForgotPage } from '../src/components/v2/pages/password/ForgotPage';
import { ResetPage } from '../src/components/v2/pages/password/ResetPage';
import { MAIL_PENDING } from '../src/app/forgot-password/useForgotPassword';
import { UNIFORM_FORGOT_ANSWER } from '../src/lib/passwordResetSpec';

/**
 * /v2 找回密码 / 设置新密码(v2-features T03)。
 *
 * 邮件链接那一段**真的跑** `requestEmailReset`:只把数据库换成内存替身(按 where 真查,租户、邮箱、已验证、状态都参与),
 * 发信出口换成收信箱。请求体里的来源标记谁都能填,所以承重的是「填什么都只在两档固定地址之间选」。
 */
(globalThis as { React?: typeof React }).React = React;
process.env.CUSTODY_ENC_KEY ||= 'test-only-key-for-v2-password';
const require = createRequire(import.meta.url);
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

type UserRow = { id: string; tenantId: string; email: string; emailVerifiedAt: Date | null; status: string };
const users: UserRow[] = [
  { id: 'u1', tenantId: 'ta', email: 'real@t.test', emailVerifiedAt: new Date(), status: 'ACTIVE' },
  { id: 'u2', tenantId: 'tb', email: 'elsewhere@t.test', emailVerifiedAt: new Date(), status: 'ACTIVE' },
];
const written: unknown[] = []; // 替身收到的全部写入,用来查令牌原文有没有落库
const write = async (a: unknown) => { written.push(a); return {}; };
const tx = { passwordResetToken: { updateMany: write, create: write } };
const fakePrisma = {
  $use: () => undefined,
  $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  user: {
    findFirst: async ({ where }: { where: { tenantId: string; email: string; emailVerifiedAt: { not: null }; status: string } }) =>
      users.find((u) => u.tenantId === where.tenantId && u.email === where.email && u.status === where.status && u.emailVerifiedAt !== null) ?? null,
  },
  auditLog: { create: write },
  analyticsEvent: { create: write, createMany: write },
  $executeRaw: write,
};
const prismaPath = require.resolve('../src/lib/prisma.ts');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { prisma: fakePrisma } } as unknown as NodeJS.Module;

const { requestEmailReset, resetPagePath } = require('../src/lib/passwordReset.ts') as typeof import('../src/lib/passwordReset');
const { setMailTransport } = require('../src/lib/mailer.ts') as typeof import('../src/lib/mailer');
const { encryptSecret } = require('../src/lib/secretBox.ts') as typeof import('../src/lib/secretBox');

const tenant = (id: string, v2: unknown) => ({
  id, name: '己站',
  config: { playerUiV2: v2, mail: { host: 'smtp.t.test', port: 587, secure: false, from: 'a@t.test', user: encryptSecret('u'), pass: encryptSecret('p') } },
}) as unknown as Tenant;

async function ask(t: Tenant, email: string, from?: unknown) {
  const box: string[] = [];
  const restore = setMailTransport(async (_c, m) => { box.push(m.text); });
  try {
    const r = await requestEmailReset({ tenant: t, rawEmail: email, host: 'site.test', from });
    await new Promise((f) => setTimeout(f, 10));
    const url = /https?:\/\/\S+/.exec(box[0] ?? '')?.[0] ?? null;
    return { r, mails: box.length, text: box[0] ?? '', url };
  } finally {
    restore();
  }
}
const pageOf = (url: string | null) => url?.replace(/token=[A-Za-z0-9_-]{43}$/, 'token=<T>');

test('邮件链接:从新版发起且本站开着新版 → 指新版的重设页', async () => {
  const { url, mails } = await ask(tenant('ta', true), 'real@t.test', 'v2');
  assert.equal(mails, 1, '没收到信 —— 下面的断言会空转');
  assert.equal(pageOf(url), 'https://site.test/v2/reset-password?token=<T>');
});

test('邮件链接:本站没开新版 → 来源写着 v2 也指旧站', async () => {
  for (const off of [false, undefined, 'true', 1]) {
    assert.equal(pageOf((await ask(tenant('ta', off), 'real@t.test', 'v2')).url), 'https://site.test/reset-password?token=<T>', `playerUiV2=${String(off)}`);
  }
});

for (const bad of [undefined, null, '', 'V2', 'v2 ', 'old', 1, true, {}, ['v2'], '__proto__', '/v2/reset-password', '//evil.example', 'https://evil.example/x', '@evil.example', '/../evil', 'v2\nhttps://evil.example']) {
  test(`邮件链接:来源是 ${JSON.stringify(bad) ?? 'undefined'} → 旧站地址,信里没有这个值`, async () => {
    const { url, text, mails } = await ask(tenant('ta', true), 'real@t.test', bad);
    assert.equal(mails, 1);
    assert.equal(pageOf(url), 'https://site.test/reset-password?token=<T>', '来源标记影响了地址(只许在两档之间选)');
    assert.ok(!text.includes('evil'), '外部传来的内容进了邮件');
  });
}

test('不泄露账号:邮箱存在 / 不存在 / 是别的租户的 / 格式不对,回答逐字节相同,且与来源无关', async () => {
  for (const from of ['v2', undefined, 'https://evil.example']) {
    const out: Record<string, string> = {};
    for (const [k, mail, sent] of [['存在', 'real@t.test', 1], ['不存在', 'nobody@t.test', 0], ['别的租户的', 'elsewhere@t.test', 0], ['格式不对', 'x', 0]] as const) {
      const got = await ask(tenant('ta', true), mail, from);
      assert.equal(got.mails, sent, `${k}:该${sent ? '' : '不'}发信`);
      out[k] = JSON.stringify(got.r);
    }
    assert.deepEqual([...new Set(Object.values(out))], [JSON.stringify({ answer: UNIFORM_FORGOT_ANSWER })], JSON.stringify(out));
  }
});

test('令牌原文只出现在信里:落库、审计、埋点、控制台都没有', async () => {
  written.length = 0;
  const logs: string[] = [];
  const kept = { log: console.log, error: console.error, warn: console.warn };
  for (const k of ['log', 'error', 'warn'] as const) console[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  let token = '';
  try { token = (await ask(tenant('ta', true), 'real@t.test', 'v2')).url!.split('token=')[1]; } finally { Object.assign(console, kept); }
  assert.equal(token.length, 43);
  assert.ok(JSON.stringify(written).includes(crypto.createHash('sha256').update(token).digest('hex')), '前置:没抓到落库的那一行(库里该只有哈希)');
  assert.ok(!JSON.stringify(written).includes(token) && !logs.join('\n').includes(token), '令牌原文漏出去了');
});

test('接线:接口把来源原样交给服务层,乱值不报 400;浏览器端的两档与服务端的两档是同两个地址', () => {
  const route = code('src/app/api/auth/forgot-password/route.ts');
  assert.match(route, /from: z\.unknown\(\)\.optional\(\)/, '来源被校验了形状 —— 乱值会换一句回答');
  assert.match(route, /from: parsed\.data\.from,/, '来源没传给 requestEmailReset');
  const hook = code('src/app/forgot-password/useForgotPassword.ts');
  const pair = /RESET_PAGE = \{ old: '([^']+)', v2: '([^']+)' \}/.exec(hook);
  assert.deepEqual(pair?.slice(1), [resetPagePath(undefined, { playerUiV2: true }), resetPagePath('v2', { playerUiV2: true })]);
  assert.match(hook, /JSON\.stringify\(from \? \{ email, captcha, from \} : \{ email, captcha \}\)/, '旧站的请求体变了');
  assert.doesNotMatch(code('src/app/forgot-password/ForgotClient.tsx'), /from: ?'v2'/, '旧站也带上了新版的来源标记');
  assert.match(code('src/components/v2/pages/password/ForgotPage.tsx'), /useForgotPassword\(\{ mailReady, from: 'v2'/, '新版没带来源标记');
});

// ── 页面 ────────────────────────────────────────────────────────────────────

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const render = (el: ReactElement, wide: boolean | null = false) => renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never },
  createElement(V2SurfacesProvider, { member: null, wide, children: el })));

test('找回页:三种方式全部列出;没接邮件时邮箱那一栏只有说明(与旧站同一句),没有走不通的表单', () => {
  const on = render(createElement(ForgotPage, { mailReady: true, supportWidget: true }));
  const off = render(createElement(ForgotPage, { mailReady: false, supportWidget: false }));
  for (const html of [on, off]) for (const w of ['邮箱', '两步验证', '支付密码']) assert.match(html, new RegExp(`aria-pressed="(?:true|false)">${w}<`), `少了 ${w}`);
  assert.match(on, /type="email"/);
  assert.ok(!on.includes(MAIL_PENDING));
  assert.ok(off.includes(MAIL_PENDING) && !off.includes('<form'), '没接邮件却给了表单(或没说明)');
  assert.match(on, /data-action="info\/联系客服">联系在线客服</);
  assert.ok(!off.includes('在线客服') && off.includes('联系本站客服'), '没接客服却叫玩家找在线客服');
});

test('找回页:宽度没判定前不出验证码图,判定后只有一张(题号在 cookie 里,多出一张就对不上)', () => {
  const imgs = (wide: boolean | null) => render(createElement(ForgotPage, { mailReady: true, supportWidget: false }), wide).split('/api/captcha').length - 1;
  assert.equal(imgs(null), 0);
  assert.equal(imgs(false), 1);
});

test('重设页:不带令牌直接指路,没有手输框;带令牌先核对,不先给表单', () => {
  const none = render(createElement(ResetPage, { initialToken: '', cooldownHours: 24 }));
  assert.match(none, /请从重置邮件里的链接打开本页/);
  assert.match(none, /href="\/v2\/forgot-password">重新申请</);
  assert.ok(!none.includes('<input'));
  const some = render(createElement(ResetPage, { initialToken: 'x'.repeat(43), cooldownHours: 24 }));
  assert.match(some, /aria-label="加载中"/);
  assert.ok(!some.includes('x'.repeat(43)), '令牌被画进了页面');
});

test('两页的话与旧站同一句;重设成功整页去 /v2/login', () => {
  const squash = (p: string) => code(p).replace(/\s+/g, ' ');
  const [oldF, newF] = [squash('src/app/forgot-password/ForgotClient.tsx'), squash('src/components/v2/pages/password/ForgotPage.tsx')];
  for (const s of ['选一种你设置过的方式验证身份，然后设置新密码。', '以上方式都不可用?目前没有其他找回渠道。不确定自己设置过哪一种,可以']) {
    assert.ok(oldF.includes(s) && newF.includes(s), `两边不是同一句:${s}`);
  }
  const [oldR, newR] = [squash('src/app/reset-password/ResetClient.tsx'), squash('src/components/v2/pages/password/ResetPage.tsx')];
  for (const s of ['验证,请设置新密码。`', '验证身份后在这里设置新密码。', '上的登录都会失效,需要用新密码重新登录。', '开了两步验证的话,登录时仍然要输动态码。']) {
    assert.ok(oldR.includes(s) && newR.includes(s), `两边不是同一句:${s}`);
  }
  assert.match(newR, /\{resetCooldownNotice\(cooldownHours\)\}/, '冷静期那一句没按本站设置说');
  assert.match(newR, /done\.cooldownNotice \? /);
  assert.match(newR, /<a className="v2s-btn primary" href="\/v2\/login">去登录<\/a>/);
});
