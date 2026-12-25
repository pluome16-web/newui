import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  demoModeCfg, demoModeEnabled, demoSlotUserId, demoSlotsAvailable, isDemoAccount, demoHomeVariant, demoActiveSlot, DEMO_HOME_LOTTO,
} from '../src/lib/demoModeConfig';
import { regionFrom } from './sliceAt';

/**
 * 手机「演示」面板(PRD `docs/prd/2026-09-23-mobile-demo-panel.md`)。
 *
 * 演示账号是**共享**的 —— 开着演示模式的站点上任何访客都能免密进来。所以这里钉三件事:
 * ① 判定口径(纯函数,喂真实形状跑);
 * ② **每一个**能把钱挪出去 / 能把别人锁在门外的接口开头都拦了(逐个接口各一条,纪律 ②⁷;合成「至少有一处」的话漏掉一个照样绿);
 * ③ 演示面板只在开关开着、只在手机上出现,外观那段复用换肤面板(不另写选项表)。
 * 真库上的行为(提现被拒 / 找回不签令牌 / 支付密码失败不计数 / 关掉即恢复)在 `scripts/e2e-demo-mode.ts`。
 */

const read = (f: string) => readFileSync(f, 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// ── ① 判定口径 ─────────────────────────────────────────────────────────────
test('① 未配 = 关;只认 enabled === true', () => {
  for (const c of [null, undefined, {}, { demoMode: null }, { demoMode: { enabled: 'true' } }, { demoMode: { enabled: 1 } }]) {
    assert.equal(demoModeEnabled(c), false, `${JSON.stringify(c)} 被当成开着`);
  }
  assert.equal(demoModeEnabled({ demoMode: { enabled: true } }), true);
});

test('① 开关关着时:账号即使配了也不生效(演示号回到普通玩家)', () => {
  const off = { demoMode: { enabled: false, slot1UserId: 'u1' } };
  assert.deepEqual(demoSlotsAvailable(off), []);
  assert.equal(demoSlotUserId(off, 1), null);
  assert.equal(isDemoAccount(off, 'u1'), false, '关掉之后 u1 仍被当成演示号 —— 提现 / 改设置会一直被拦');
  assert.equal(demoModeCfg(off).slot1UserId, 'u1', '后台要能回显关着时配的是谁');
});

test('① 修订一:只有一个演示账号,「演示 1 / 演示 2」登的是同一个;存量 slot2 不再读', () => {
  const on = { demoMode: { enabled: true, slot1UserId: 'u1', slot2UserId: 'u2' } };
  assert.deepEqual(demoSlotsAvailable(on), [1, 2]);
  assert.equal(demoSlotUserId(on, 1), 'u1');
  assert.equal(demoSlotUserId(on, 2), 'u1', '演示 2 登的不是同一个账号 —— 修订一之后演示 2 只换首页版式');
  assert.equal(isDemoAccount(on, 'u1'), true);
  assert.equal(isDemoAccount(on, 'u2'), false, '存量 slot2 还被当成演示号(会被莫名拦提现)');
  assert.deepEqual(demoSlotsAvailable({ demoMode: { enabled: true, slot1UserId: '' } }), [], '没配账号却出了按钮');
});

test('① 开奖版:三件事同时成立才出(开关 · 演示号 · 标记),缺一不许', () => {
  const on = { demoMode: { enabled: true, slot1UserId: 'u1' } };
  const off = { demoMode: { enabled: false, slot1UserId: 'u1' } };
  assert.equal(demoHomeVariant({ tenantConfig: on, userId: 'u1', cookie: DEMO_HOME_LOTTO }), 'lotto');
  assert.equal(demoHomeVariant({ tenantConfig: on, userId: 'u1', cookie: null }), 'default', '没点演示 2 就出了开奖版');
  assert.equal(demoHomeVariant({ tenantConfig: on, userId: 'someone', cookie: DEMO_HOME_LOTTO }), 'default', '普通玩家塞个 Cookie 就能看到开奖版 —— 正常玩家首页被改了');
  assert.equal(demoHomeVariant({ tenantConfig: off, userId: 'u1', cookie: DEMO_HOME_LOTTO }), 'default', '开关关了还在出开奖版');
  assert.equal(demoHomeVariant({ tenantConfig: on, userId: null, cookie: DEMO_HOME_LOTTO }), 'default', '未登录出了开奖版');
  assert.equal(demoActiveSlot({ tenantConfig: on, userId: 'u1', cookie: DEMO_HOME_LOTTO }), 2);
  assert.equal(demoActiveSlot({ tenantConfig: on, userId: 'u1', cookie: 'x' }), 1);
  assert.equal(demoActiveSlot({ tenantConfig: on, userId: 'someone', cookie: DEMO_HOME_LOTTO }), null);
});

// ── ② 拦截点逐个接口 ───────────────────────────────────────────────────────
/** 某个处理函数的函数体(到下一个 export 为止)。锚点丢了直接炸,不返回空串(纪律 ②ᵃ)。 */
function handlerBody(file: string, method: string): string {
  const src = read(file);
  const start = `export async function ${method}(`;
  const i = src.indexOf(start);
  assert.ok(i >= 0, `${file} 里找不到 ${method} 处理函数`);
  const next = src.indexOf('\nexport ', i + start.length);
  return code(next < 0 ? src.slice(i) : src.slice(i, next));
}
/** 「拿到会话用户之后的**第一件事**就是拦」:中间只许隔注释。 */
const guardedRightAfterUser = /const user = await requireUser(?:EvenIfSiteSuspended)?\(\);\s*await assertNotDemoAccount\(user\b/;

const GUARDED: [string, string][] = [
  ['src/app/api/account/2fa/setup/route.ts', 'POST'],
  ['src/app/api/account/2fa/enable/route.ts', 'POST'],
  ['src/app/api/account/2fa/disable/route.ts', 'POST'],
  ['src/app/api/account/2fa/recovery-codes/route.ts', 'GET'],
  ['src/app/api/account/2fa/recovery-codes/route.ts', 'POST'],
  ['src/app/api/account/email/route.ts', 'POST'],
  ['src/app/api/account/password/route.ts', 'POST'],
  ['src/app/api/account/payment-password/route.ts', 'POST'],
  ['src/app/api/account/profile/route.ts', 'PUT'],
  ['src/app/api/account/username/route.ts', 'PUT'],
  ['src/app/api/account/sessions/revoke/route.ts', 'POST'],
  ['src/app/api/wallet/addresses/route.ts', 'POST'],
  ['src/app/api/wallet/addresses/route.ts', 'DELETE'],
  ['src/app/api/wallet/withdraw/route.ts', 'POST'],
  ['src/app/api/wallet/deposit/route.ts', 'POST'],
];
for (const [file, method] of GUARDED) {
  test(`② ${method} ${file.replace('src/app/api/', '')}:拿到用户后第一件事就拦演示号`, () => {
    assert.match(handlerBody(file, method), guardedRightAfterUser, `${file} ${method} 没在开头调 assertNotDemoAccount —— 任何访客都能借演示号做这件事`);
  });
}

test('② 提现路由:演示拦截排在支付密码校验与额度预检**之前**(那两步本身有写入)', () => {
  const body = handlerBody('src/app/api/wallet/withdraw/route.ts', 'POST');
  const iGuard = body.indexOf('assertNotDemoAccount(');
  for (const later of ['paymentPassword', 'assertWithdrawalLimits(', 'checkWithdrawalLimits(', 'recordPaymentFailure(']) {
    const j = body.indexOf(later);
    if (j >= 0) assert.ok(iGuard >= 0 && iGuard < j, `提现路由里 ${later} 跑在演示拦截前面 —— 别人能借它锁死演示号的支付密码 / 往地址簿里写地址`);
  }
  assert.ok(body.includes('paymentPassword'), '前置:提现路由里找不到支付密码校验 —— 这条守卫在空转');
});

test('② 建单函数兜底:演示闸在事务之外、不挂在 if (args.tenant) 下面', () => {
  const src = code(read('src/lib/withdrawals.ts'));
  const fn = regionFrom(src, 'export async function requestWithdrawal(', 'return await prisma.$transaction(', 'requestWithdrawal 演示闸');
  assert.match(fn, /if \(isDemoAccount\([^)]*args\.userId\)\) throw new WithdrawalError\(DEMO_ACCOUNT_WITHDRAW_MESSAGE\)/, '建单函数开头没有演示闸');
  assert.doesNotMatch(fn, /if \(args\.tenant\)/, '演示闸被挂到了 if (args.tenant) 下面 —— 不传 tenant 的调用方会绕过它');
});

test('② 找回类(未登录接口):三个入口都按「查无此人」处理演示号', () => {
  const src = code(read('src/lib/passwordReset.ts'));
  const reg = (start: string, end: string, label: string) => regionFrom(src, start, end, label);
  assert.match(reg('export async function requestEmailReset(', 'issueToken(', '邮箱找回'), /isDemoAccount\(args\.tenant\.config, user\.id\)\) return \{ answer: UNIFORM_FORGOT_ANSWER \}/,
    '邮箱找回没拦演示号(或回话与查无此人不同)');
  assert.match(reg('export async function recoverByCredential(', "if (args.kind === 'paymentPin')", '凭证找回'), /const user = found && isDemoAccount\(args\.tenant\.config, found\.id\) \? null : found;/,
    '凭证找回没把演示号当成查无此人 —— 支付密码失败会被计数,别人能把它锁死');
  assert.match(reg('export async function completeReset(', 'await prisma.$transaction(', '完成重置'), /isDemoAccount\(demoTenant\?\.config, user\.id\)\) return \{ ok: false/,
    '完成重置没拦演示号(开演示模式之前签的令牌还能用)');
});

test('② 演示登录接口:关着的站点 404,且只信 Host', () => {
  const src = code(read('src/app/api/auth/demo-login/route.ts'));
  assert.match(src, /const tenant = await resolveTenant\(\);\s*if \(!tenant \|\| !demoModeEnabled\(tenant\.config\)\) return jsonError\('Not Found', 404\);/, '开关判定不在最前面,或关着时不是 404');
  assert.match(src, /where: \{ id: userId, tenantId: tenant\.id, role: 'PLAYER', status: 'ACTIVE' \}/, '演示账号没按本租户 / 玩家 / ACTIVE 过滤');
  assert.doesNotMatch(src, /body\.tenantId|parsed\.data\.tenantId|searchParams/, '租户来源不许来自参数');
});

test('② 后台保存走「放松管控」保存壳,不直写(否则就是绕过审批的后门)', () => {
  const src = code(read('src/app/api/admin/demo-mode/route.ts'));
  assert.match(src, /saveTenantConfigWithRelaxGate\(/, '演示模式保存没走放松管控保存壳');
  assert.doesNotMatch(src, /updateTenantConfig\(/, '演示模式保存直写了租户配置 —— 审批闸开着时会被绕过');
  assert.match(src, /adminScope\('settings\.manage', \{ tenantOnly: true \}\)/, '权限不是系统配置那一档');
});

// ── ③ 玩家端 ───────────────────────────────────────────────────────────────
test('③ layout 只在开关开着(有可用槽位)时渲染演示面板', () => {
  const src = code(read('src/app/layout.tsx'));
  assert.match(src, /const demoSlots = demoSlotsAvailable\(tenant\?\.config\);/, 'layout 没按开关算槽位');
  assert.match(src, /\{demoSlots\.length > 0 && \(\s*<DemoPanel /, '演示面板不是按开关条件渲染 —— 关着的站点也会下发');
});

test('③ 只在手机:默认隐藏,只在 max-width:1023.98px 里显示', () => {
  const css = read('src/app/globals.css');
  const i = css.indexOf('.nfgg-demo { display: none; }');
  assert.ok(i >= 0, '演示面板默认没有隐藏 —— 电脑端也会出现');
  assert.match(css.slice(i), /@media \(max-width: 1023\.98px\) \{\s*\.nfgg-demo \{ display: block; \}/, '手机档没有把它显示出来');
});

test('③ 外观那段复用换肤面板的 SkinControls,不另写一份选项表', () => {
  const src = code(read('src/components/aurora/DemoPanel.tsx'));
  assert.match(src, /<SkinControls \/>/, '演示面板没渲染共用的 SkinControls');
  assert.doesNotMatch(src, /\bSKINS\b|\bMOODS\b|\bFONTS\b/, '演示面板自己又写了一份配色 / 气质 / 字体选项 —— 两份必然漂');
  const skin = code(read('src/components/aurora/SkinPanel.tsx'));
  assert.match(skin, /export function SkinControls\(/, 'SkinControls 不再从换肤面板导出');
  assert.match(skin, /<SkinControls \/>/, '换肤面板自己没用 SkinControls —— 两处又分家了');
});

test('③ 按钮文案是「演示 1 / 演示 2 · 开奖 / 未登录」;「未登录」清版式标记 + 走共用的 playerLogout', () => {
  const src = code(read('src/components/aurora/DemoPanel.tsx'));
  assert.match(src, /s === 2 \? '演示 2 · 开奖' : '演示 1'/, '按钮不叫「演示 1 / 演示 2 · 开奖」');
  assert.match(src, /document\.cookie = `\$\{DEMO_HOME_COOKIE\}=; Max-Age=0; path=\/`/, '「未登录」没清版式标记 —— 下次登进来首页带着上次的开奖版');
  assert.match(src, /'未登录'/);
  assert.doesNotMatch(src, /登录 1|登录 2/, '还留着原型的「登录 1 / 登录 2」(PO 2026-09-23 改名)');
  assert.match(src, /await playerLogout\(\)/, '「未登录」没走共用登出(会漏掉断开 AI 客服)');
});

// ── 修订一:开奖版的接线(PRD §11)────────────────────────────────────────────
test('§11 演示登录接口:演示 2 写开奖版标记、演示 1 清掉', () => {
  const src = code(read('src/app/api/auth/demo-login/route.ts'));
  assert.match(src, /if \(parsed\.data\.slot === 2\) \{\s*cookies\(\)\.set\(DEMO_HOME_COOKIE, DEMO_HOME_LOTTO,/, '演示 2 没写开奖版标记');
  assert.match(src, /\} else \{\s*cookies\(\)\.delete\(DEMO_HOME_COOKIE\);/, '演示 1 没清开奖版标记');
});

test('§11 首页:版式只经 demoHomeVariant 判,开奖卡只在 lotto 时取、只在 lotto 时渲染', () => {
  const lib = code(read('src/lib/homePage.ts'));
  assert.match(lib, /const variant = demoHomeVariant\(\{ tenantConfig: tenant\.config, userId: uid, cookie: args\.demoCookie \}\);/, '首页没按单源判定版式');
  assert.match(lib, /variant === 'lotto' \? block\('开奖卡', \(\) => loadLottery\(tenant, uid\), null\) : Promise\.resolve\(null\)/, '开奖卡不是只在开奖版里取(正常玩家首页会白查六合彩)');
  const page = code(read('src/app/page.tsx'));
  assert.match(page, /\{data\.variant === 'lotto' && data\.account \? \(/, '首页不是按版式二选一');
  assert.match(page, /<HomeBalanceCard account=\{data\.account\}/, '余额卡版没了 —— 正常玩家首页被改了');
  assert.match(page, /<HomeLotteryCard lottery=\{data\.lottery\}/, '开奖版没有开奖卡');
});

test('§11 开奖卡阶段与六合彩页同一个纯层,首渲染用服务端时钟', () => {
  const src = code(read('src/components/home/HomeLotteryCard.tsx'));
  assert.match(src, /lotteryPlayerPhase\(\{ currentDraw: lottery\.currentDraw, nextDraw: lottery\.nextDraw \}, now\)/, '开奖卡自己另判了阶段');
  assert.match(src, /useState\(lottery\.serverNowMs\)/, '首渲染没用服务端时钟 —— 水合会整棵重画');
});

test('③ 浮钮停在左下角、底部 Tab 栏上方(与客服浮钮对称),不压顶栏下方的内容', () => {
  // 勘误(2026-09-23 实机):原来在右侧顶栏下方,压住了开奖版余额窄条的「去存款」。
  const css = read('src/app/globals.css');
  const rule = regionFrom(css, '  .nfgg-demo-btn {', '}', '演示浮钮样式');
  assert.match(rule, /left: calc\(var\(--au-tabbar-x\) \+ 4px\);/, '演示浮钮不在左侧');
  // 勘误(2026-09-23):六合彩页的注单坞出现时两颗一起往上让(`--nfgg-dockh`,别的页不设 = 0),公式多了一截;「与客服浮钮同高」不变。
  assert.match(rule, /bottom: calc\(var\(--au-tabbar-b\) \+ var\(--au-tabbar-h, 64px\) \+ 10px \+ var\(--nfgg-dockh, 0px\)\);/, '演示浮钮没停在 Tab 栏上方(与客服浮钮同高)');
  assert.doesNotMatch(rule, /\btop:|\bright:/, '演示浮钮又用了 top / right 定位 —— 会压住顶栏下方的内容或右下角的客服 / 「我的」');
});
