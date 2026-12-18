import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 操作员账号安全四件的**接线守卫**(战役「风控与审计整改」批 3 · T36)。
// 纯判定在 `operatorSecuritySpec.test.ts`(行为断言);这里钉「判定接进了路由 / 外壳 / 页面」,
// 「接上之后世界对不对」由 `scripts/e2e-operator-security-http.ts` 真发 HTTP 验(纪律 ②⁗:纯函数守卫不覆盖接线)。
//
// 写法约定(纪律 ②ᵃ):按锚点取片段一律走 `regionFrom`,锚点丢了直接炸,不返回空串继续跑;
// 三个调用点 / 四个页面**逐处各一条**(纪律 ②⁷),不合成「至少有一处」。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释(块注释保留换行、整行 `//` 清空):负向断言命中注释就是恒红 / 恒真的空转(纪律 ②′)。 */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .map((l) => (l.trim().startsWith('//') ? '' : l))
    .join('\n');
}
const src = (p: string) => code(read(p));

const LOGIN = 'src/app/api/admin/auth/login/route.ts';
const CHPWD = 'src/app/api/admin/auth/change-password/route.ts';
const LOCK = 'src/lib/operatorLockAlert.ts';
const LOGIN_ALERT = 'src/lib/operatorLoginAlert.ts';
const RECIPIENTS = 'src/lib/operatorAlertRecipients.ts';
const LAYOUT = 'src/components/admin/AdminRootLayout.tsx';
const DISABLE = 'src/app/api/admin/2fa/disable/route.ts';
const RESET = 'src/app/api/admin/operators/[id]/reset-2fa/route.ts';
const PATCH = 'src/app/api/admin/operators/[id]/route.ts';
const CLIENT = 'src/app/admin/operators/OperatorsClient.tsx';

// ── ① 锁号:三个调用点各一条,且没有人绕过它 ────────────────────────────────

test('① 调用点 1/3:登录密码错 → failOperatorAttempt(via: login_password)', () => {
  const s = src(LOGIN);
  const region = regionFrom(s, 'if (!operator || !passOk) {', 'return invalid();', '登录密码错分支');
  assert.match(region, /failOperatorAttempt\(operator,\s*\{\s*via:\s*'login_password'/,
    '登录密码错的分支没有调 failOperatorAttempt(via: login_password) —— 被撞库的账号连错锁定后没有审计也没有通知');
});

test('① 锁定期内拒绝登录:话术读解锁时刻(lockedRetryText),路由里不留一句写死的「请稍后再试」(TW4 · #12)', () => {
  const s = src(LOGIN);
  const line = s.split('\n').find((l) => l.includes('isLocked(operator.lockedUntil)'));
  assert.ok(line, '登录路由里没有锁定判断了');
  assert.match(line!, /jsonError\(lockedRetryText\(operator\.lockedUntil, new Date\(\)\), 429\)/,
    '锁定期内的拒绝话术没有走 lockedRetryText —— 玩家看不到能几点再试');
  assert.doesNotMatch(s, /账户已临时锁定/, '路由里又写了一份锁定话术 —— 话术只有 operatorSecuritySpec 一份');
  assert.match(s, /from '@\/lib\/operatorSecuritySpec'/);
});

test('① 调用点 2/3:登录动态码错 → failOperatorAttempt(via: login_totp)', () => {
  const s = src(LOGIN);
  const region = regionFrom(s, 'if (totpStep === null)', "return jsonError('动态码错误', 401)", '登录动态码错分支');
  assert.match(region, /failOperatorAttempt\(operator,\s*\{\s*via:\s*'login_totp'/,
    '登录动态码错的分支没有调 failOperatorAttempt(via: login_totp)');
});

test('① 调用点 3/3:改密码时旧密码错 → failOperatorAttempt(via: change_password)', () => {
  const s = src(CHPWD);
  const region = regionFrom(s, 'verifyPasswordOrBurn(currentPassword', "return jsonError('当前密码不正确'", '改密码旧密码错分支');
  assert.match(region, /failOperatorAttempt\(operator,\s*\{\s*via:\s*'change_password'/,
    '改密码旧密码错的分支没有调 failOperatorAttempt(via: change_password)');
});

test('① 全仓没有别处直接调 recordOperatorFailure —— 直接调 = 静默丢掉「刚被锁」这个信号', () => {
  const offenders: string[] = [];
  let scanned = 0;
  for (const f of repoFiles(/^src\/.*\.(ts|tsx)$/)) {
    scanned += 1;
    // 定义处(auth.ts)与唯一的合法调用者(operatorLockAlert.ts)除外
    if (f === 'src/lib/auth.ts' || f === LOCK) continue;
    if (/\brecordOperatorFailure\(/.test(src(f))) offenders.push(f);
  }
  assert.ok(scanned > 200, `前置断言:只扫到 ${scanned} 个源文件,扫描面塌了`);
  assert.deepEqual(offenders, [], `这些文件直接调了 recordOperatorFailure,锁号后果(审计 + 通知)会被丢掉:${offenders.join(', ')}`);
  // 反向:合法调用者确实调了它(否则「没人绕过」只是因为谁也没调)
  assert.match(src(LOCK), /await recordOperatorFailure\(op\)/, 'failOperatorAttempt 不再调 recordOperatorFailure');
});

test('① recordOperatorFailure:lock 只在失败次数跨过阈值的那一次为真,且只有那一次才落 lockedUntil', () => {
  // 「一次锁定只通知一次」不靠去重键,靠 `lock` 只在跨阈值那一次为真(PRD §3.1)。
  // lock 恒真 = 每次失败都锁 + 每次失败都通知;这一条把它钉在源头(2026-09-20 证伪时发现:
  // 只有 E2E 抓得到,源码守卫是绿的 —— 补上)。
  const s = src('src/lib/auth.ts');
  const body = regionFrom(s, 'export async function recordOperatorFailure', 'export async function clearOperatorFailures', 'recordOperatorFailure');
  assert.match(body, /const lock = n >= LOGIN_LOCK_THRESHOLD;/, 'lock 不再是「失败次数 >= 阈值」—— 一次锁定会被通知多次,或者永远不通知');
  assert.match(body, /failedLoginCount: lock \? 0 : n, \.\.\.\(lock \? \{ lockedUntil:/, '锁定落库不再只发生在 lock 为真的那一次');
  assert.match(s, /LOGIN_LOCK_THRESHOLD = 5\b/, '阈值变了(PRD 定的是连错 5 次)—— 改阈值是产品决定,不是本单的事');
});

test('① failOperatorAttempt:只在 lock 为真的那一次做后果;后果函数按 lock 门控', () => {
  const s = src(LOCK);
  const body = regionFrom(s, 'export async function failOperatorAttempt', 'export async function onOperatorLocked', 'failOperatorAttempt');
  assert.match(body, /const lock = await recordOperatorFailure\(op\);\s*if \(lock\) await onOperatorLocked\(op, ctx\);/,
    '后果不再由 lock 门控 —— 每次失败都通知,或者从不通知,两种都是缺陷');
});

test('① onOperatorLocked:审计 admin.login_locked(带 until / via / ip);平台操作员只审计、不通知', () => {
  const s = src(LOCK);
  const body = regionFrom(s, 'export async function onOperatorLocked', null, 'onOperatorLocked');
  assert.match(s, /LOGIN_LOCKED_ACTION = 'admin\.login_locked'/);
  assert.match(body, /action: LOGIN_LOCKED_ACTION/);
  assert.match(body, /metadata: \{ until: [^}]*via: ctx\.via, ip \}/, '审计 metadata 缺 until / via / ip 之一');
  assert.match(body, /targetType: 'operator'[\s\S]*targetId: op\.id/);
  // 平台操作员的早退必须排在**任何发送**之前
  const auditAt = body.indexOf('await writeAudit(');
  const platformAt = body.indexOf('if (op.tenantId === null) return;');
  const sendAt = body.indexOf('sendOperatorNotice(');
  assert.ok(auditAt >= 0 && platformAt > auditAt, '平台操作员的早退必须在审计之后(平台操作员要审计)');
  assert.ok(sendAt > platformAt, '平台操作员的早退必须在发送之前(平台操作员没有站内信收件箱)');
});

// ── ①② 收件人解析:只有一份,带租户 / 在职条件 ───────────────────────────────

test('①② 收件人解析:带 tenantId 与在职条件,逐人发送,①② 都走它', () => {
  const s = src(RECIPIENTS);
  const q = regionFrom(s, 'prisma.operator.findMany(', 'select:', '收件人查询');
  assert.match(q, /tenantId: args\.tenantId/, '收件人解析没带租户条件 —— 换个租户的管理员会收到别家的账号被锁');
  assert.match(q, /status: 'ACTIVE'/, '收件人解析没排除停用者');
  assert.match(s, /pickHolders\(/);
  assert.match(s, /alertRecipientIds\(args\.selfId, holders\)/);
  assert.match(s, /await sendToOperator\(/, '收件人逐人发送走 sendToOperator');
  // 两个消费方都走同一个解析函数,谁也不许自己另写一份 where
  for (const f of [LOCK, LOGIN_ALERT]) {
    const t = src(f);
    assert.match(t, /operatorAlertRecipients\(\{ tenantId[^}]*selfId: op(erator)?\.id \}\)/, `${f} 没走共用的收件人解析`);
    assert.doesNotMatch(t, /prisma\.operator\.findMany/, `${f} 自己查操作员当收件人 —— 口径有了第二份`);
  }
});

// ── ② 陌生设备提醒:判定只有一份(共享的 loginDeviceSpec) ─────────────────────

test('② 判定只有一份:recordOperatorLogin 调 loginDeviceSpec 的四个判定函数,操作员侧没有自己的判定', () => {
  const s = src(LOGIN_ALERT);
  assert.match(s, /from '\.\/loginDeviceSpec'/, '不再从共享的 loginDeviceSpec 取判定');
  for (const fn of ['deviceIdentity', 'loginVerdict', 'alertQuotaVerdict', 'loginAlertConfig']) {
    assert.match(s, new RegExp(`\\b${fn}\\(`), `recordOperatorLogin 没有调 ${fn}(...) —— 判定被绕开了`);
  }
  // 这一行是接线:verdict 必须来自共享函数
  assert.match(s, /const verdict = loginVerdict\(\{ known, deviceHash: dev\.hash, country \}\)/);
  // 自己另写一份判定的痕迹:自己定义同名函数 / 自己拿集合判「新设备」「新国家」
  assert.doesNotMatch(s, /\b(function|const|let)\s+(loginVerdict|deviceIdentity|alertQuotaVerdict|loginAlertConfig)\b/,
    '操作员侧重新定义了共享判定函数的同名实现');
  assert.doesNotMatch(s, /\.devices\.has\(|\.countries\.has\(/,
    '操作员侧自己拿已知集合判「新设备 / 新国家」—— 判定必须只在 loginVerdict 里');
});

test('② 平台操作员(tenantId === null)在任何数据库读写之前直接返回:不落行、不通知', () => {
  const s = src(LOGIN_ALERT);
  const body = regionFrom(s, 'export async function recordOperatorLogin', null, 'recordOperatorLogin');
  const nullAt = body.indexOf('operator.tenantId === null');
  const firstDb = body.indexOf('prisma.');
  assert.ok(nullAt >= 0, '没有 tenantId === null 的早退');
  assert.ok(firstDb > nullAt, '早退必须排在第一次数据库访问之前');
  assert.match(body.slice(nullAt, firstDb), /kind: 'skipped'/);
});

test('② 总开关(loginAlert.enabled)关着 → 照判、照落行,只是不通知:关闭分支里不许 return', () => {
  const s = src(LOGIN_ALERT);
  const body = regionFrom(s, 'export async function recordOperatorLogin', null, 'recordOperatorLogin');
  const off = regionFrom(body, 'if (!cfg.enabled) {', '} else {', '总开关关闭分支');
  assert.doesNotMatch(off, /\breturn\b/, '总开关关着时提前 return 了 —— 那一行不会落库(玩家侧语义是照落行,被闸拦下的行是事后追查最有用的东西)');
  // 落行发生在分支之后、且带 notifiedAt
  const offAt = body.indexOf('if (!cfg.enabled) {');
  const createAt = body.indexOf('operatorLoginEvent.create', offAt);
  assert.ok(createAt > offAt, '总开关分支之后没有落行');
  assert.match(body.slice(createAt, createAt + 200), /notifiedAt: notified \? now : null/);
});

test('② 不存原始 IP、不存 UA 原文:落行的数据里只有设备指纹 / 标签 / 脱敏 IP', () => {
  const s = src(LOGIN_ALERT);
  const base = regionFrom(s, 'const base = {', '};', '落行的公共字段');
  assert.doesNotMatch(base, /\bip:|userAgent|\buaRaw\b/, '落行数据里出现原始 IP / UA —— 本表刻意只存 deviceHash / deviceLabel / ipMasked');
  assert.match(base, /ipMasked/);
});

test('② 落行与查询都带租户条件(隔离面)', () => {
  const s = src(LOGIN_ALERT);
  assert.match(regionFrom(s, 'prisma.operatorLoginEvent.findMany(', 'select:', '基线查询'), /tenantId,\s*operatorId/, '基线查询没带租户条件');
  assert.match(regionFrom(s, 'prisma.operatorLoginEvent.count(', 'notifiedAt', '每日条数查询'), /tenantId,\s*operatorId/, '每日条数查询没带租户条件');
  assert.match(regionFrom(s, 'const base = {', '};', '落行公共字段'), /tenantId,\s*operatorId/, '落行没带租户');
});

test('② 登录接口:在建会话之后调 recordOperatorLogin,且失败不挡登录', () => {
  const s = src(LOGIN);
  const sessionAt = s.indexOf('await createAdminSession(operator.id)');
  const recordAt = s.indexOf('await recordOperatorLogin(');
  assert.ok(sessionAt > 0 && recordAt > sessionAt,
    'recordOperatorLogin 必须在 createAdminSession 之后 —— 冷启动种子读当前有效会话,本次这台设备要已经在里面');
  const call = regionFrom(s, 'await recordOperatorLogin(', "action: 'admin.login'", '登录提醒调用');
  assert.match(call, /\.catch\(/, '提醒失败会挡住登录 —— 判定 / 落行 / 发信任何一步失败都不许让人登不进去');
});

test('② 保留期清理沿用玩家侧同一个任务,扩一张表,按租户 + 时间删', () => {
  const s = src('src/lib/loginAlert.ts');
  const body = regionFrom(s, 'export async function cleanupLoginEvents', null, 'cleanupLoginEvents');
  assert.match(body, /prisma\.operatorLoginEvent\.deleteMany\(\{\s*where: \{ tenantId: t\.id, createdAt: \{ lt: before \} \}/,
    '清理任务没有扩到 OperatorLoginEvent(或没带租户条件)—— 这张表会无限增长');
  assert.match(body, /prisma\.loginEvent\.deleteMany/, '玩家侧那张不许被顺手删掉');
  // 不新增定时任务:登录记录清理仍然只有一个 key
  const jobs = read('src/lib/scheduler.ts');
  assert.equal((jobs.match(/key: 'login-event-cleanup'/g) ?? []).length, 1);
  assert.doesNotMatch(jobs, /operator-login-event|operatorLoginEvent/, '新增了操作员登录记录的独立清理任务 —— 沿用玩家侧那个,不新增定时任务');
});

// ── ③ 强制两步验证:闸只有一处,顺序对,放行只有账号安全页 ────────────────────

test('③ 强制闸在共用外壳里:判定走 mustBindTwoFactor,放行走 securityPathOf,不放行别的页', () => {
  const s = src(LAYOUT);
  const gate = regionFrom(s, 'const securityPath = securityPathOf(side);', 'const isPlatform', '强制 2FA 闸');
  assert.match(gate, /const twoFactorOn = await operator2faPolicyFor\(operator!\);/, '外壳没有按后台两步验证开关取值(PRD 2026-09-24)');
  assert.match(gate, /if \(mustBindTwoFactor\(operator!, twoFactorOn\)\) \{/, '外壳里没有强制 2FA 的判定,或没把开关值传进去');
  assert.match(gate, /if \(pathname !== securityPath\) redirect\(securityPath\);/, '强制态下别的页没有被弹回账号安全页(或账号安全页自己被重定向成死循环)');
  assert.match(gate, /return <AdminProviders>\{children\}<\/AdminProviders>;/, '强制态下这一页不该套外壳(侧边栏一挂上去强制就成了建议)');
});

test('③ 顺序:先强制改密、后强制绑 2FA(改密块的 return 在 2FA 闸之前)', () => {
  const s = src(LAYOUT);
  const pwd = s.indexOf('if (operator!.mustChangePassword) return <AdminProviders>{children}</AdminProviders>;');
  const pwdRedirect = s.indexOf('if (operator!.mustChangePassword && pathname !== changePwdPath) redirect(changePwdPath);');
  const bind = s.indexOf('mustBindTwoFactor(operator!, twoFactorOn)');
  assert.ok(pwdRedirect >= 0 && pwd > pwdRedirect, '强制改密的闸变形了');
  assert.ok(bind > pwd, '强制 2FA 的闸排到了强制改密之前 —— 既要改密又要绑 2FA 的超管会被扔到看不到改密入口的页面');
});

for (const f of ['src/app/admin/layout.tsx', 'src/app/platform/layout.tsx']) {
  test(`③ 两侧 layout 不许自己判强制 2FA(${f})`, () => {
    assert.doesNotMatch(src(f), /mustBindTwoFactor|twoFactorEnabled/, `${f} 自己判了强制 2FA —— 判定只许在共用外壳里一处`);
  });
}

for (const [side, f] of [['tenant', 'src/app/admin/security/page.tsx'], ['platform', 'src/app/platform/security/page.tsx']] as const) {
  test(`③ 账号安全页(${side})把「是不是强制态 · 是不是超管」交给组件,判定不在页面里另写`, () => {
    const s = src(f);
    // 页头的强制态与外壳必须拿同一个开关值(PRD 2026-09-24 §3.2):漏传的形态是外壳已放行、页头仍写「请先绑定」。
    assert.match(s, /const twoFactorOn = await operator2faPolicyFor\(op\);/);
    assert.match(s, /const forced = mustBindTwoFactor\(op, twoFactorOn\);/);
    assert.match(s, /<AdminTwoFactor forced=\{forced\} isSuper=\{op\.isSuper\} twoFactorOn=\{twoFactorOn\}/);
    assert.match(s, new RegExp(`homePathOf\\('${side}'\\)`));
    assert.match(s, new RegExp(`loginPathOf\\('${side}'\\)`));
  });
}

test('③ 账号安全组件:强制态写明为什么 · 有退出登录 · 绑完整页重载 · 超管看不到必被拒的「关闭」按钮', () => {
  const s = src('src/app/admin/security/AdminTwoFactor.tsx');
  assert.match(s, /message=\{FORCE_BIND_NOTICE\}/, '强制态页头没有说明为什么被拦在这里');
  assert.match(s, /fetch\('\/api\/admin\/auth\/logout'/, '强制态没有退出登录 —— 没有外壳就没有别处能退出');
  assert.match(s, /if \(forced\) setTimeout\(\(\) => \{ window\.location\.href = homePath;/, '绑完没有整页重载 —— 外壳装不上');
  assert.match(s, /\{enabled && isSuper && \(/, '超管开了 2FA 之后应显示「不能自己关」的说明');
  assert.match(s, /\{enabled && !isSuper && \(/, '「关闭」按钮只该给非超管');
});

test('③ disable:超管直接拒绝(DomainError 子类、排在动态码校验之前);非超管行为不变', () => {
  const s = src(DISABLE);
  assert.match(s, /class SuperOperatorTwoFactorLocked extends DomainError/);
  assert.match(s, /super\(SUPER_DISABLE_REJECT, 403\)/);
  const post = regionFrom(s, 'export async function POST', null, 'disable POST');
  const rejectAt = post.indexOf('if (op.isSuper) throw new SuperOperatorTwoFactorLocked();');
  const totpAt = post.indexOf('verifyTotpStep(');
  const reqAt = post.indexOf('await requireOperator()');
  assert.ok(reqAt >= 0 && rejectAt > reqAt, 'disable 没有对超管的拒绝');
  assert.ok(totpAt > rejectAt, '拒绝排在了动态码校验之后 —— 被拒的人会先被要求输码、再被告知「关不了」');
  assert.match(post, /twoFactorEnabled: false, twoFactorSecret: null/, '非超管的关闭逻辑被改动了');
});

// ── ④ 替人重置:三闸共用、事务内清三列 + 删全部会话 + 写审计 ────────────────────

test('④ 重置接口:权限 operators.manage,判定走纯层 resetTwoFactorVerdict,拒绝原样透出', () => {
  const s = src(RESET);
  assert.match(s, /adminScope\('operators\.manage'\)/, '重置接口的权限不是 operators.manage');
  assert.match(s, /resetTwoFactorVerdict\(\{ actor: operator, target, reason \}\)/);
  assert.match(s, /if \(!verdict\.ok\) return jsonError\(verdict\.message, verdict\.status\);/);
  assert.doesNotMatch(s, /approval|submitApproval/i, '替人重置不进审批闸(PO 定):与替人改密码同形');
});

test('④ 重置接口:一个事务内清空三列、删该操作员**全部**会话、写审计 operator.2fa_reset(带原因 / 邮箱 / wasSuper)', () => {
  const s = src(RESET);
  const tx = regionFrom(s, 'await prisma.$transaction(async (tx) => {', 'if (!reset) return', '重置事务');
  assert.match(tx, /twoFactorEnabled: false, twoFactorSecret: null, lastTotpStep: null/, '事务里没有清空三列');
  assert.match(tx, /tx\.operatorSession\.deleteMany\(\{ where: \{ operatorId: target\.id \} \}\)/,
    '事务里没有删除该操作员全部会话 —— 拿着旧会话的人还在里面');
  assert.match(tx, /await writeAudit\(\{\s*tx,/, '审计没有走事务客户端 —— 审计与业务不同生同死');
  assert.match(tx, /action: 'operator\.2fa_reset'/);
  assert.match(tx, /metadata: \{ reason: verdict\.reason, email: target\.email, wasSuper: target\.isSuper \}/);
  // 条件更新兜并发,且只在「开着」时才写
  assert.match(tx, /where: \{ id: target\.id, tenantId: target\.tenantId, twoFactorEnabled: true \}/);
  assert.match(tx, /if \(r\.count === 0\) return false;/);
  // 审计只有事务里这一处 —— 没开 2FA 的分支绝不写审计
  assert.equal((s.match(/writeAudit\(/g) ?? []).length, 1, '重置接口里出现了第二处 writeAudit —— 「对未开 2FA 的目标不写审计」可能被绕开');
});

test('④ 重置接口:通知在事务外、只给被重置的本人、平台操作员只有审计', () => {
  const s = src(RESET);
  const after = regionFrom(s, 'if (!reset) return', 'return jsonOk({ reset: true })', '事务后');
  assert.match(after, /if \(target\.tenantId !== null\)/, '平台操作员也被通知了 —— 通知表要求租户非空');
  assert.match(after, /recipientIds: \[target\.id\]/, '重置通知只给被重置的本人');
  assert.match(after, /sendOperatorNotice\(/);
});

test('④ 三道账号闸只有一份:PATCH 与重置接口共用 operatorManageVerdict,PATCH 里没有内联的旧闸', () => {
  const patch = src(PATCH);
  const region = regionFrom(patch, 'export async function PATCH', 'export async function DELETE', 'PATCH');
  assert.match(region, /operatorManageVerdict\(operator, target\)/, 'PATCH 不再走共用的三道闸');
  assert.match(region, /operatorManageMessage\(gate\.block, 'edit'\)/);
  assert.doesNotMatch(region, /target\.isSuper && !operator\.isSuper/, 'PATCH 里又出现了内联的「非超管不能动超管」—— 两套并存');
  assert.doesNotMatch(region, /target\.id === operator\.id/, 'PATCH 里又出现了内联的「不能改自己」—— 两套并存');
  // 重置接口不许自己再写一遍
  const reset = src(RESET);
  assert.doesNotMatch(reset, /target\.isSuper && !operator\.isSuper|target\.id === operator\.id|target\.tenantId !== operator\.tenantId/,
    '重置接口自己写了账号闸 —— 必须只走 resetTwoFactorVerdict(它内部走 operatorManageVerdict)');
});

// ── ④ 界面:入口 · 置灰说明 · 原因必填 ───────────────────────────────────────

test('④ 操作员管理页:「重置两步验证」入口、置灰说明走共用判定、Tooltip 包在可交互容器上、原因必填', () => {
  const s = src(CLIENT);
  assert.match(s, /resetTwoFactorGreyReason\(\{ id: meId, isSuper: meIsSuper \}, op\)/, '置灰判定没有走与服务端同一份的纯函数');
  assert.match(s, /重置两步验证/);
  assert.match(s, /\/api\/admin\/operators\/\$\{resetOp\.id\}\/reset-2fa/);
  // 点不动必须说明原因:Tooltip 在外层可交互容器上,disabled 按钮本身不收鼠标事件
  assert.match(s, /<Tooltip title=\{grey\}>\s*<span style=\{\{ display: 'inline-block', cursor: 'not-allowed' \}\}>\s*<Button[^>]*disabled/,
    '置灰的按钮没有把 Tooltip 包在外层可交互容器上 —— 提示永远弹不出来');
  // 原因必填(纯空白也拒)
  assert.match(s, /name="reason"[\s\S]*required: true, whitespace: true/);
  // 超管行原来只有「—」:现在必须有这个动作(超管丢了验证器,出口就在这)
  const col = regionFrom(s, "if (op.isSuper || op.role?.name === TENANT_SUPER_ROLE_NAME) {", 'return (', '超管行');
  // 形状随 TW6 改了(超管行的容器补了一个固定宽度的前导槽,让「重置两步验证」与别的行左缘对齐);意图不变:超管行必须渲染这个动作。
  assert.match(col, /return <Space size=\{0\}><span style=\{OPS_LEAD_SLOT\} \/>\{resetBtn\}<\/Space>;/, '超管行没有「重置两步验证」');
});

for (const f of [
  'src/app/admin/operators/page.tsx', 'src/app/platform/operators/page.tsx',
  'src/app/admin/roles/page.tsx', 'src/app/platform/roles/page.tsx',
]) {
  test(`④ 页面把当前操作员的 id / 是否超管交给组件(${f})`, () => {
    assert.match(src(f), /meId=\{op\.id\} meIsSuper=\{op\.isSuper\}/, `${f} 没给 OperatorsClient 传 meId / meIsSuper —— 置灰判定拿不到「我是谁」`);
  });
}

// ── 通用 ───────────────────────────────────────────────────────────────────

test('本单新增的文件里业务拒绝不抛裸 Error(一律 DomainError 子类)', () => {
  for (const f of [
    'src/lib/operatorSecuritySpec.ts', RECIPIENTS, LOCK, LOGIN_ALERT, RESET, DISABLE,
  ]) {
    assert.doesNotMatch(src(f), /throw new Error\(/, `${f} 抛了裸 Error —— 会被接口层当成 500 + 一句与事实无关的「服务器错误」`);
  }
});

test('新增文件都进了扫描面(代表性文件在集合里,不靠存量撑数量)', () => {
  const files = new Set(repoFiles(/^src\/(lib|app)\/.*\.(ts|tsx)$/));
  for (const f of [LOCK, LOGIN_ALERT, RECIPIENTS, 'src/lib/operatorSecuritySpec.ts', RESET]) {
    assert.ok(files.has(f), `${f} 不在扫描面里 —— 本守卫对它是瞎的`);
  }
});

// ── ⑥ 后台两步验证开关(PRD `docs/prd/2026-09-24-operator-2fa-switch.md`)──────────────────

const POLICY = 'src/lib/operatorTwoFactorPolicy.ts';
const PLATFORM_SWITCH = 'src/app/api/platform/security/operator-2fa/route.ts';
const TENANT_SWITCH = 'src/app/api/admin/tenants/[id]/operator-2fa/route.ts';

test('⑥ 登录:问不问动态码由开关决定,取值在动态码分支之前、判定走 loginRequiresTotp', () => {
  const s = src(LOGIN);
  const at = s.indexOf('const twoFactorOn = await operator2faPolicyFor(operator);');
  const gate = s.indexOf('if (loginRequiresTotp(operator, twoFactorOn)');
  const verify = s.indexOf('verifyTotpStep(');
  assert.ok(at >= 0, '登录没有按开关取值');
  assert.ok(gate > at && verify > gate, '动态码分支不在开关判定之内 —— 关着时仍会问码');
  assert.doesNotMatch(s, /if \(operator\.twoFactorEnabled && operator\.twoFactorSecret\)/, '旧的「绑过就问」判定又回来了,开关对登录不生效');
});

test('⑥ 取开关值的只有四处:登录 · 共用外壳 · 两个账号安全页(新增消费方要来这里登记)', () => {
  const callers = repoFiles(/^src\/.*\.tsx?$/)
    .filter((f) => f !== POLICY)
    .filter((f) => /operator2faPolicyFor\(/.test(src(f)))
    .sort();
  assert.deepEqual(callers, [
    'src/app/admin/security/page.tsx',
    LOGIN,
    'src/app/platform/security/page.tsx',
    LAYOUT,
  ].sort());
});

test('⑥ 开关的存储位置只在纯层与读写模块里出现,别处不许自己读 SystemState 键或 config.security', () => {
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    if (f === POLICY || f === 'src/lib/operatorSecuritySpec.ts') continue;
    assert.doesNotMatch(src(f), /operator2fa:enabled|OPERATOR_2FA_PLATFORM_KEY|\.operator2fa\b/, `${f} 自己读了两步验证开关的存储 —— 取值只许走 operator2faPolicyFor`);
  }
});

test('⑥ 读开关出错按「开启」处理(fail-closed),且留日志', () => {
  const body = regionFrom(src(POLICY), 'export async function operator2faPolicyFor', 'class Operator2faSwitchForbidden', 'operator2faPolicyFor');
  const katch = regionFrom(body, '} catch (e) {', null, 'catch 分支');
  assert.match(katch, /console\.error\(/, '读失败没有留日志 —— 静默失败');
  assert.match(katch, /return true;/, '读失败没有按开启处理 —— 库连不上会变成不问动态码');
  assert.doesNotMatch(katch, /return false/);
});

for (const [name, f] of [['平台总开关', PLATFORM_SWITCH], ['租户覆盖', TENANT_SWITCH]] as const) {
  for (const method of ['GET', 'PUT'] as const) {
    test(`⑥ ${name} ${method}:只放行平台超管(assertPlatformSuper 在读写之前)`, () => {
      const s = src(f);
      const body = regionFrom(s, `export async function ${method}(`, method === 'GET' ? 'export async function PUT' : null, `${name} ${method}`);
      const guard = body.indexOf('assertPlatformSuper(');
      const work = Math.min(...['readPlatformOperator2fa(', 'setPlatformOperator2fa(', 'readTenantOperator2fa(', 'setTenantOperator2faMode(']
        .map((k) => body.indexOf(k)).filter((i) => i >= 0));
      assert.ok(guard >= 0, `${name} ${method} 没有平台超管闸`);
      assert.ok(guard < work, `${name} ${method} 先读写再判权限`);
    });
  }
}

test('⑥ 租户覆盖接口:目标租户只取路径参数,不从请求体取', () => {
  const s = src(TENANT_SWITCH);
  assert.match(s, /setTenantOperator2faMode\(params\.id, /);
  assert.doesNotMatch(s, /tenantId:\s*z\./, '请求体里声明了租户 id');
});

test('⑥ 平台总开关卡片只给平台超管渲染', () => {
  const s = src('src/app/platform/security/page.tsx');
  assert.match(s, /\{op\.tenantId === null && op\.isSuper && <PlatformTwoFactorSwitch initialEnabled=\{twoFactorOn\} \/>\}/);
});
