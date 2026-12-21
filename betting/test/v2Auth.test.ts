import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  V2_AUTH_TEXT, V2_PASSWORD_MIN, V2_USERNAME_MAX, V2_USERNAME_MIN, v2AfterAuthHref, v2LoginRequest, v2LoginStep,
  v2RegisterBody, v2RegisterProblem, v2RegisterStep, type V2LoginFields, type V2RegisterFields,
} from '../src/components/v2/pages/auth/authFlow';
import { regionFrom } from './sliceAt';

// /v2 登录与注册页(战役「新玩家前端 /v2 接入」P1):回跳只经 safeV2Next · 接口原文透出 · 两步验证两个字段 ·
// 注册规则与接口 zod 同一口径 · 页面接线(开关闸、已登录直接回跳、只按外壳 wide 分岔)。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const VIEW = 'src/components/v2/pages/auth/V2AuthView.tsx';
const MOBILE = 'src/components/v2/pages/auth/AuthMobile.tsx';
const PC = 'src/components/v2/pages/auth/AuthPc.tsx';
const LOGIN_PAGE = 'src/app/v2/(auth)/login/page.tsx';
const REGISTER_PAGE = 'src/app/v2/(auth)/register/page.tsx';

// ── 回跳 ──────────────────────────────────────────────────────────────────

const GOOD_NEXT = ['/v2', '/v2/me', '/v2/games/slots?play=abc', '/v2#top'];
const BAD_NEXT = ['//evil.example', '/admin', 'https://evil.example/v2', '/v2/../admin', '/v2x', '\\\\evil.example', 'javascript:alert(1)'];

for (const n of GOOD_NEXT) {
  test(`回跳:登录成功去 /v2 站内地址 ${n}`, () => {
    assert.deepEqual(v2LoginStep({ ok: true, data: {} }, n), { kind: 'go', href: n });
    assert.deepEqual(v2RegisterStep({ ok: true, data: {} }, n), { kind: 'go', href: n });
  });
}

for (const n of BAD_NEXT) {
  test(`回跳:站外 / 非 /v2 地址 ${JSON.stringify(n)} 登录 / 注册成功后一律落 /v2`, () => {
    assert.deepEqual(v2LoginStep({ ok: true, data: {} }, n), { kind: 'go', href: '/v2' }, `登录成功后跳去了 ${n}(开放跳转)`);
    assert.deepEqual(v2RegisterStep({ ok: true, data: {} }, n), { kind: 'go', href: '/v2' }, `注册成功后跳去了 ${n}(开放跳转)`);
    assert.equal(v2AfterAuthHref(n), '/v2', `关闭登录层去了 ${n}`);
  });
}

test('回跳:没带 next(null)成功后回 /v2', () => {
  assert.deepEqual(v2LoginStep({ ok: true, data: {} }, null), { kind: 'go', href: '/v2' });
});

// ── 登录:接口结果 → 下一步 ──────────────────────────────────────────────

test('登录:428 → 补两步验证输入框,提示是接口原文', () => {
  assert.deepEqual(v2LoginStep({ ok: false, status: 428, message: '需要两步验证动态码' }, '/v2/me'), { kind: 'twoFactor', message: '需要两步验证动态码' });
});

for (const [status, message] of [
  [401, '账号或密码错误'], [403, '账户已被停用'], [429, '登录失败次数过多,约 15 分钟后可再试'], [401, '动态码错误'],
  [401, '备用恢复码不正确或已被使用'], [0, '网络异常,请稍后再试'],
] as const) {
  test(`登录:${status}「${message}」原样显示,不跳转`, () => {
    assert.deepEqual(v2LoginStep({ ok: false, status, message }, '/v2/me'), { kind: 'error', message });
  });
}

test('注册:失败原样显示接口原文,不跳转', () => {
  assert.deepEqual(v2RegisterStep({ ok: false, status: 409, message: '该账号已被注册' }, '/v2'), { kind: 'error', message: '该账号已被注册' });
});

// ── 登录:请求体 ──────────────────────────────────────────────────────────

const LOGIN: V2LoginFields = { username: 'alice', password: 'pw123456', needTwoFactor: false, token: '', recoveryCode: '' };

test('登录:账号或密码空着不发请求,提示与接口同一句', () => {
  assert.deepEqual(v2LoginRequest({ ...LOGIN, username: '' }), { problem: V2_AUTH_TEXT.loginEmpty });
  assert.deepEqual(v2LoginRequest({ ...LOGIN, password: '' }), { problem: V2_AUTH_TEXT.loginEmpty });
});

test('登录:没到两步验证这一步时,框里有字也不带 token / recoveryCode', () => {
  assert.deepEqual(v2LoginRequest({ ...LOGIN, token: '123456', recoveryCode: 'ABCD' }), { body: { username: 'alice', password: 'pw123456' } });
});

test('两步验证:填动态码 → 只带 token', () => {
  assert.deepEqual(v2LoginRequest({ ...LOGIN, needTwoFactor: true, token: ' 123456 ' }), { body: { username: 'alice', password: 'pw123456', token: '123456' } });
});

test('两步验证:填恢复码 → 只带 recoveryCode(不塞进 token,不靠形状猜)', () => {
  const r = v2LoginRequest({ ...LOGIN, needTwoFactor: true, recoveryCode: '123456' });
  assert.deepEqual(r, { body: { username: 'alice', password: 'pw123456', recoveryCode: '123456' } }, '6 位数字填在恢复码框里,也必须走 recoveryCode');
});

test('两步验证:两个都空 / 两个都填 → 不发请求,中文提示', () => {
  assert.deepEqual(v2LoginRequest({ ...LOGIN, needTwoFactor: true }), { problem: V2_AUTH_TEXT.twoFactorEmpty });
  assert.deepEqual(v2LoginRequest({ ...LOGIN, needTwoFactor: true, token: '1', recoveryCode: '2' }), { problem: V2_AUTH_TEXT.twoFactorBoth });
});

// ── 注册:本地检查与请求体 ───────────────────────────────────────────────

const REG: V2RegisterFields = {
  username: 'alice_1', password: 'pw123456', confirmPassword: 'pw123456', telegram: '', captcha: 'ab12', ref: '', refPrefilled: false, agreed: true,
};

test('注册:全合规 → 没有提示', () => {
  assert.equal(v2RegisterProblem(REG), null);
  assert.equal(v2RegisterProblem({ ...REG, username: 'a'.repeat(V2_USERNAME_MAX) }), null);
  assert.equal(v2RegisterProblem({ ...REG, username: 'abc', password: 'x'.repeat(V2_PASSWORD_MIN), confirmPassword: 'x'.repeat(V2_PASSWORD_MIN) }), null);
});

for (const [label, patch, want] of [
  ['账号太短', { username: 'ab' }, V2_AUTH_TEXT.usernameShort],
  ['账号太长', { username: 'a'.repeat(V2_USERNAME_MAX + 1) }, V2_AUTH_TEXT.usernameLong],
  ['账号含中文', { username: '张三abc' }, V2_AUTH_TEXT.usernameChars],
  ['账号含连字符', { username: 'ab-cd' }, V2_AUTH_TEXT.usernameChars],
  ['密码 7 位', { password: 'x'.repeat(7), confirmPassword: 'x'.repeat(7) }, V2_AUTH_TEXT.passwordShort],
  ['两次密码不一致', { confirmPassword: 'pw1234567' }, V2_AUTH_TEXT.mismatch],
  ['验证码空', { captcha: '  ' }, V2_AUTH_TEXT.captcha],
  ['没勾条款', { agreed: false }, V2_AUTH_TEXT.terms],
] as const) {
  test(`注册:${label} → 「${want}」,不发请求`, () => {
    assert.equal(v2RegisterProblem({ ...REG, ...patch }), want);
  });
}

test('注册:提示全是中文(不出现英文字段名 / 英文报错)', () => {
  for (const [k, v] of Object.entries(V2_AUTH_TEXT)) assert.doesNotMatch(v, /[A-Za-z]{2,}/, `${k}:「${v}」`);
});

test('注册:请求体 —— 选填空着不带;邀请码规范化后带上,预填标记只在带码时带', () => {
  assert.deepEqual(v2RegisterBody(REG), { username: 'alice_1', password: 'pw123456', confirmPassword: 'pw123456', captcha: 'ab12' });
  assert.deepEqual(v2RegisterBody({ ...REG, telegram: ' @tg ', ref: ' abcd-2345 ef ', refPrefilled: true }), {
    username: 'alice_1', password: 'pw123456', confirmPassword: 'pw123456', captcha: 'ab12', telegram: '@tg', ref: 'ABCD2345EF', refPrefilled: true,
  });
  assert.deepEqual(v2RegisterBody({ ...REG, ref: '', refPrefilled: true }).refPrefilled, undefined, '没带码却带了「预填」标记');
  assert.equal(v2RegisterBody({ ...REG, ref: 'ABCD2345EF', refPrefilled: false }).refPrefilled, undefined);
});

// ── 口径对账:本地规则 = 接口 zod(一份口径)────────────────────────────

test('口径:注册本地规则的数字与提示句 = 注册接口 zod', () => {
  const zod = regionFrom(read('src/app/api/auth/register/route.ts'), 'const schema = z', '.refine(', '注册接口 zod');
  assert.ok(zod.includes(`username: z.string().min(${V2_USERNAME_MIN}, '${V2_AUTH_TEXT.usernameShort}').max(${V2_USERNAME_MAX}).regex(/^[a-zA-Z0-9_]+$/, '${V2_AUTH_TEXT.usernameChars}')`), '账号规则与接口对不上');
  assert.ok(zod.includes(`password: z.string().min(${V2_PASSWORD_MIN}, '${V2_AUTH_TEXT.passwordShort}').max(128, '${V2_AUTH_TEXT.passwordLong}')`), '密码规则与接口对不上');
  assert.ok(zod.includes(`captcha: z.string().min(1, '${V2_AUTH_TEXT.captcha}')`), '验证码提示与接口对不上');
  assert.ok(read('src/app/api/auth/register/route.ts').includes(`{ message: '${V2_AUTH_TEXT.mismatch}', path: ['confirmPassword'] }`), '两次密码提示与接口对不上');
  assert.ok(read('src/app/api/auth/login/route.ts').includes(`jsonError('${V2_AUTH_TEXT.loginEmpty}')`), '登录缺账号密码的提示与接口对不上');
});

// ── 接线 ──────────────────────────────────────────────────────────────────

test('接线:登录 / 注册成功去 step.href 后 router.refresh() 让外壳重取会话(唯一跳转出口),不拿 next 原文跳', () => {
  const src = code(read(VIEW));
  assert.match(src, /finish\(v2LoginStep\(res, next\)\)/, '登录结果没经 v2LoginStep');
  assert.match(src, /finish\(v2RegisterStep\(res, next\)\)/, '注册结果没经 v2RegisterStep');
  const fin = regionFrom(src, "if (step.kind === 'go') {", '}', 'finish 的成功分支');
  // 先跳再 refresh:反过来时 refresh 被跳转顶掉,外壳停在未登录(实机撞到)。
  assert.ok(fin.indexOf('router.replace(step.href)') >= 0 && fin.indexOf('router.replace(step.href)') < fin.indexOf('router.refresh()'), '成功分支不是「跳 step.href 后 refresh」');
  assert.doesNotMatch(src, /router\.(?:push|replace)\(next\b/, '拿地址栏 next 原文直接跳了');
  // 勘误(X12 · D-712):原断言「关闭登录层去 router.push(v2AfterAuthHref(next))」被任务卡 X12 第 2 节第 1 项改掉 ——
  // 关闭改为「有站内上一页回上一页,否则回 /v2」(与页头「‹」同一口径)。原写法从「我的」(访客,next=/v2/me)进登录后关不掉:
  // 关闭去 /v2/me,又被它的登录闸送回登录页。新口径由 test/v2AuthCover.test.ts「X12 关闭」钉;这里只钉关闭不再拿 next 跳。
  const close = regionFrom(src, 'const close = useCallback(', '}, [router, canGoBack]);', 'close');
  assert.ok(!/next/.test(close), '关闭登录层又按 next 跳了(从「我的」进来会关不掉)');
});

test('接线:同一时刻只许一次提交在路上(连点只发一次)', () => {
  const src = code(read(VIEW));
  const body = regionFrom(src, 'const submit = useCallback(async () => {', '}, [isLogin', 'submit');
  assert.match(body, /=> \{\s*if \(inFlight\.current\) return;/, 'submit 第一句不是在途闸');
  assert.ok((body.match(/inFlight\.current = true;/g) ?? []).length === 2, '登录 / 注册两条路都要在发请求前上闸');
});

// 勘误(X12 · D-712):原判定「宽屏进 V2AuthLayer、手机在 #stage」(D-678 ①:手机登录卡铺在 #stage 文档流里、背后空白)被 PO 推翻
// (§7 Q11 5①B:手机也照设计稿盖在首页上,遮罩盖住底栏),因为 D-678 ① 只是指挥官当时为赶进度接受的做法,PO 定一切以新设计稿为准(D-673 ⑦)。
// 新期望:手机进外壳的 V2AuthCover(仍画在 #stage 里、不 createPortal —— 服务端直出第一帧就有表单这一条保住),背后挂首页 AuthHomeBehind;
// 渲染结构(浮层 / 遮罩 / 背后首页 / 直出有表单)由 test/v2AuthCover.test.ts 喂真实组件钉,这里只钉分岔接线。
test('接线:只按外壳给的 wide 分岔,不自己读屏宽;宽屏进 V2AuthLayer、手机进 V2AuthCover(在 #stage,不 portal),两边背后都挂 AuthHomeBehind', () => {
  const files = [VIEW, MOBILE, PC].map((f) => code(read(f)));
  for (const s of files) assert.doesNotMatch(s, /innerWidth|matchMedia|clientWidth|screen\.width/, '页面自己判了屏宽');
  assert.match(files[0], /const \{ wide, canGoBack \} = useV2Surfaces\(\);/);
  assert.match(files[0], /if \(wide === true\) \{\s*return \(\s*<>\s*<V2AuthLayer onClose=\{close\}>\s*<AuthPc ui=\{ui\} onEnter=\{onEnter\} \/>\s*<\/V2AuthLayer>\s*<AuthHomeBehind banners=\{banners\} \/>/, '宽屏没进 V2AuthLayer / 背后没挂首页');
  assert.match(files[0], /return \(\s*<>\s*<V2AuthCover onClose=\{close\}>\s*<AuthMobile ui=\{ui\} onEnter=\{onEnter\} \/>\s*<\/V2AuthCover>\s*<AuthHomeBehind banners=\{banners\} \/>/, '手机没进 V2AuthCover / 背后没挂首页(浮层须在首页之前)');
  assert.doesNotMatch(files[1], /V2AuthLayer|createPortal/, '手机画法不该进登录层 / 自己 createPortal(服务端直出会没有表单)');
});

test('接线:两步验证两个字段分开(token / recoveryCode 各一个输入框)', () => {
  for (const f of [MOBILE, PC]) {
    const s = read(f);
    assert.match(s, /field="token"|key: 'token'/, `${f}:没有动态码框`);
    assert.match(s, /field="recoveryCode"|key: 'recoveryCode'/, `${f}:没有恢复码框`);
  }
});

test('接线:验证码图地址用计数器(不首渲染出图,不用时间戳)', () => {
  const src = read(VIEW);
  assert.match(src, /`\$\{V2_CAPTCHA_URL\}\?ts=\$\{captchaNonce\}`/);
  assert.match(src, /captchaNonce > 0 \?/, '首渲染就出图了(两棵树各出一张题 / 水合不一致)');
  assert.doesNotMatch(src, /captcha[^\n]*Date\.now/);
});

test('接线:页面第一句开关闸;已登录在服务端直接回 safeV2Next(next)', () => {
  for (const f of [LOGIN_PAGE, REGISTER_PAGE]) {
    const body = regionFrom(code(read(f)), 'export default async function', null, f);
    assert.match(body, /\)\s*\{\s*await requirePlayerUiV2\(\);/, `${f}:第一句不是开关闸`);
    assert.match(body, /if \(await signedInHere\(\)\) redirect\(safeV2Next\(next\)\);/, `${f}:已登录没在服务端回跳`);
  }
  const helper = code(read('src/app/v2/(auth)/signedIn.ts'));
  assert.match(helper, /user\.tenantId === tenant\.id/, '已登录判定没认本域名租户');
});

test('接线:注册页邀请码服务端读 ?ref=(规范化),传给表单;表单提交经 v2RegisterBody', () => {
  const page = code(read(REGISTER_PAGE));
  assert.match(page, /normalizeReferralCodeInput\(firstParam\(searchParams\.ref\)\)/);
  assert.match(page, /linkRef=\{ref\}/);
  assert.match(code(read(VIEW)), /v2Register\(v2RegisterBody\(input\)\)/);
});

test('接线(T02c):注册页推广码预填走 api.ts 的 v2ReferralPrefill,不再自己 fetch;玩家动过这一栏就不覆盖', () => {
  const view = code(read(VIEW));
  assert.ok(!/fetch\(/.test(view), 'V2AuthView 里还有自己的 fetch');
  const effect = regionFrom(view, 'if (isLogin || linkRef) return;', '}, [isLogin, linkRef]);', '预填 effect');
  assert.match(effect, /const res = await v2ReferralPrefill\(\);/);
  assert.match(effect, /const raw = res\.ok \? res\.data\?\.code : null;/);
  assert.match(effect, /typeof raw === 'string' \? normalizeReferralCodeInput\(raw\) : ''/, '预填码没按同一口径规范化');
  assert.match(effect, /if \(!alive \|\| !code \|\| refTouched\.current\) return;/, '玩家动过这一栏也被覆盖');
});

test('设计稿核对:注册页不放邮箱框(app.html 与 pc-h5.html 都没有,PO D-673 ⑤「没有就不放」)', () => {
  for (const f of [VIEW, MOBILE, PC, 'src/components/v2/pages/auth/authFlow.ts']) {
    assert.doesNotMatch(code(read(f)), /email|邮箱/i, `${f} 出现了邮箱`);
  }
});

test('演示残留:登录 / 注册不搬「填入示例 / 恢复默认」按钮与演示邀请码', () => {
  for (const f of [VIEW, MOBILE, PC]) {
    assert.doesNotMatch(code(read(f)), /demo-fill|填入示例|恢复默认|oi213o4po214|Demo026/, f);
  }
});

test('文案:页面里不写「暂未开放」(那一句只在 comingSoon.ts)', () => {
  for (const f of [VIEW, MOBILE, PC]) assert.doesNotMatch(code(read(f)), /暂未开放/, f);
});
