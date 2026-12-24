import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import {
  RESET_TOKEN_TTL_MS, RESET_VIA, RESET_VIA_LABEL, isResetVia,
  UNIFORM_FORGOT_ANSWER, UNIFORM_CREDENTIAL_FAIL,
  tokenVerdict, cooldownVerdict, cooldownMessage, cooldownMessageWithHours,
  RESET_COOLDOWN_HOURS_DEFAULT, normalizeEmail,
  maskEmail,
} from '../src/lib/passwordResetSpec';
import { checkMailHost, checkPublicHost } from '../src/lib/outboundUrl';
import { EVENT_TYPES } from '../src/lib/eventTypes';
import { APPROVAL_ACTIONS } from '../src/lib/approvalSpec';
import { WITHDRAWAL_DEFAULTS, parseWithdrawalConfig } from '../src/lib/withdrawalConfigSpec';
import { PERMISSIONS } from '../src/lib/permissions';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('{/*');
}).join('\n');

// 忘记密码 / 密码重置(2026-08-05,PRD `docs/prd/2026-08-05-password-reset.md`)。
//
// 这一批**唯一会静默产出灾难**的地方:某条恢复路径少做一步。
// 四条路(邮箱 / 两步验证 / 支付密码 / 客服协助)成功后要做同样的四件事,
// 漏掉「吊销全部会话」的那条,表现是**玩家改了密码而接管者还在线** ——
// 改密码看起来生效了,实际什么都没挡住,零报错。
// 所以判定全是纯函数,接线逐条钉住。

const NOW = new Date('2026-08-05T12:00:00Z');

// ── 令牌有效性 ─────────────────────────────────────────────────────────────

test('令牌:有效 / 用过 / 过期 / 查无 / 账号非 ACTIVE,五种结局各有说法', () => {
  const live = { expiresAt: new Date(NOW.getTime() + 60_000), usedAt: null };
  assert.equal(tokenVerdict(live, 'ACTIVE', NOW).ok, true);

  assert.equal(tokenVerdict(null, 'ACTIVE', NOW).reason, 'notFound');
  assert.equal(tokenVerdict({ ...live, usedAt: NOW }, 'ACTIVE', NOW).reason, 'used');
  assert.equal(tokenVerdict({ expiresAt: new Date(NOW.getTime() - 1), usedAt: null }, 'ACTIVE', NOW).reason, 'expired');
  assert.equal(tokenVerdict(live, 'SUSPENDED', NOW).reason, 'accountInactive');

  // **每种失败都要说得出「接下来怎么办」** —— 一句「无效」会让玩家反复试同一条链接。
  for (const r of ['notFound', 'used', 'expired', 'accountInactive'] as const) {
    const v = tokenVerdict(r === 'notFound' ? null : { ...live, usedAt: r === 'used' ? NOW : null }, 'ACTIVE', NOW);
    if (v.reason !== r) continue;
    assert.ok(v.message.length >= 10, `${r} 的文案太短,说不出下一步`);
  }
});

test('**恰好到期算过期**(不留「刚好等于」的缝)', () => {
  const at = { expiresAt: NOW, usedAt: null };
  assert.equal(tokenVerdict(at, 'ACTIVE', NOW).reason, 'expired');
  assert.equal(tokenVerdict({ expiresAt: new Date(NOW.getTime() + 1), usedAt: null }, 'ACTIVE', NOW).ok, true);
});

test('令牌存活 30 分钟 —— 邮件链接与客服码共用同一个值', () => {
  assert.equal(RESET_TOKEN_TTL_MS, 30 * 60_000);
});

// ── 冷静期 ─────────────────────────────────────────────────────────────────

test('**四条路径统一 24 小时**(第四轮拍板,分级已取消)', () => {
  assert.equal(RESET_COOLDOWN_HOURS_DEFAULT, 24);
  // 默认值必须真的接进提现配置 —— 常量对了但没人读 = 假配置面。
  // 默认值这一半现在**直接比值**(2026-08-31:默认值搬进了纯层 `withdrawalConfigSpec`,
  // 单测引得动了)—— 比 grep 源码强:grep 只能证明那个符号出现过,永远证明不了
  // 它此刻等于什么(纪律 ②ˣ)。
  assert.equal(WITHDRAWAL_DEFAULTS.resetCooldownHours, RESET_COOLDOWN_HOURS_DEFAULT,
    '提现默认配置没用同一个常量 —— 两处必然漂');
  // 解析那一半 2026-09-19(战役「风控与审计整改」T13a)从 `withdrawals.ts`(server-only)搬进了纯层
  // `parseWithdrawalConfig` —— 原来钉的源码行 `resetCooldownHours: num(w.resetCooldownHours` 随之搬走,
  // 这里改成**直接比值**(比 grep 强:纪律 ②ˣ),并钉 `withdrawals.ts` 的 `withdrawalConfig` 仍是调它、没另写一份。
  assert.equal(parseWithdrawalConfig({ withdrawal: { resetCooldownHours: 5 } }).resetCooldownHours, 5,
    '配置解析没读这个键 —— 租户改了也不生效');
  assert.equal(parseWithdrawalConfig({}).resetCooldownHours, RESET_COOLDOWN_HOURS_DEFAULT, '没配时不是默认 24 小时');
  const w = code(read('src/lib/withdrawals.ts'));
  assert.match(w, /return parseWithdrawalConfig\(tenant\?\.config\)/, 'withdrawalConfig 不再调纯层的解析 —— 又有第二份口径了');
});

test('冷静期:窗口内拦、窗口外放、边界那一刻放行', () => {
  const at = new Date(NOW.getTime() - 23 * 3_600_000);
  const v = cooldownVerdict(at, 24, NOW);
  assert.equal(v.blocked, true);
  assert.deepEqual(v.openAt, new Date(at.getTime() + 24 * 3_600_000));

  const exact = new Date(NOW.getTime() - 24 * 3_600_000);
  assert.equal(cooldownVerdict(exact, 24, NOW).blocked, false, '整 24 小时那一刻仍被拦 —— 玩家会觉得系统在耍他');
  assert.equal(cooldownVerdict(new Date(NOW.getTime() - 25 * 3_600_000), 24, NOW).blocked, false);
});

test('**从没重置过的人不受任何影响**(这条错了就是全站提现瘫痪)', () => {
  assert.equal(cooldownVerdict(null, 24, NOW).blocked, false);
  assert.equal(cooldownVerdict(undefined, 24, NOW).blocked, false);
});

test('冷静期 0 / 负数 / NaN 一律当关闭', () => {
  const at = new Date(NOW.getTime() - 60_000);
  assert.equal(cooldownVerdict(at, 0, NOW).blocked, false);
  assert.equal(cooldownVerdict(at, -5, NOW).blocked, false);
  assert.equal(cooldownVerdict(at, Number.NaN, NOW).blocked, false);
});

test('**拒绝文案必须带具体开放时刻,并按租户时区显示**', () => {
  const openAt = new Date('2026-08-06T04:30:00Z');
  const msg = cooldownMessage(openAt, 480); // UTC+8 → 12:30
  assert.match(msg, /8 月 6 日 12:30/, '时区没换算 —— 跨时区玩家看到的是服务器时间');
  assert.match(msg, /24 小时/);
  assert.doesNotMatch(msg, /Invalid/);

  // 租户改了时长,文案里的数字要跟着变(不然界面说 24、实际拦 48)
  assert.match(cooldownMessageWithHours(openAt, 480, 48), /48 小时/);
});

// ── 枚举安全 ───────────────────────────────────────────────────────────────

test('**统一回答不许暗示邮箱存在**(它是账号枚举防护的全部)', () => {
  assert.match(UNIFORM_FORGOT_ANSWER, /如果/, '回答没有条件语气 —— 直说「已发出」等于确认这个邮箱存在');
  assert.doesNotMatch(UNIFORM_FORGOT_ANSWER, /不存在|未注册|没有找到/);
  // 凭证那两条同理:不许分成「没这个用户名」「没开两步验证」
  assert.doesNotMatch(UNIFORM_CREDENTIAL_FAIL, /不存在|未开启|没有设置/);
  assert.match(UNIFORM_CREDENTIAL_FAIL, /客服/, '失败时没给出路 —— 玩家只会以为账号出了问题');
});

test('邮箱归一化:大小写与空白统一,格式明显不对的返回 null', () => {
  assert.equal(normalizeEmail('  A@Example.COM '), 'a@example.com');
  assert.equal(normalizeEmail('no-at-sign'), null);
  assert.equal(normalizeEmail('a@b'), null, '没有点的域名放过了');
  assert.equal(normalizeEmail(''), null);
  assert.equal(normalizeEmail(null), null);
  assert.equal(normalizeEmail(`${'x'.repeat(250)}@a.com`), null, '超长邮箱没拦');
});

test('**邮箱脱敏**:只给前两位 + 域名,拿不走完整值', () => {
  assert.equal(maskEmail('player@example.com'), 'pl…@example.com');
  assert.equal(maskEmail('ab@x.com'), 'ab@x.com', '两位以内的本地名不加省略号');
  assert.equal(maskEmail(null), null);
});

// ── SMTP 主机闸 ────────────────────────────────────────────────────────────

test('**SMTP 地址闸复用的是主机公网性判定,不是整条 checkOutboundUrl**', () => {
  assert.equal(checkMailHost('smtp.example.com').ok, true);
  assert.equal(checkMailHost('localhost').ok, false);
  assert.equal(checkMailHost('127.0.0.1').ok, false);
  assert.equal(checkMailHost('169.254.169.254').ok, false, '云元数据地址放过了 —— 我方服务器会变成内网探针');
  assert.equal(checkMailHost('metadata.google.internal').ok, false);
  // 域名不许被当成 IPv6 前缀误判(既有判定里的那个坑)
  assert.equal(checkPublicHost('fcbank.com').ok, true);

  // **凭据不许进地址**:粘一整条 smtp:// URL 会把密码带进日志
  const v = checkMailHost('smtp://user:pass@smtp.example.com:587');
  assert.equal(v.ok, false);
  assert.ok(v.reason && v.reason.includes('账号密码'), '拒绝了但没说清该怎么填');
});

// ── 注册表对齐 ─────────────────────────────────────────────────────────────

test('四条路径的枚举、标签、事件 payload 三处一致(少一处就有一条路没法审计)', () => {
  assert.deepEqual([...RESET_VIA], ['email', 'totp', 'paymentPin', 'agent']);
  for (const v of RESET_VIA) {
    assert.ok(RESET_VIA_LABEL[v], `${v} 没有人话标签`);
    assert.equal(isResetVia(v), true);
    // 两型埋点都要认得四条路 —— 认不出的那条在漏斗里会整条消失
    for (const t of ['password.reset.requested', 'password.reset.completed'] as const) {
      assert.equal(EVENT_TYPES[t].payload.safeParse({ via: v }).success, true, `${t} 不收 via=${v}`);
    }
  }
  assert.equal(isResetVia('sms'), false, 'via 没有被枚举锁住,拼错了不会红');
  assert.equal(EVENT_TYPES['password.reset.requested'].payload.safeParse({ via: 'sms' }).success, false);
});

// ── 接线(纯函数守卫不覆盖调用点,纪律 ②⁗)─────────────────────────────────

test('**四条路径都走同一个 applyReset**,且它同时做了四件事', () => {
  const src = code(read('src/lib/passwordReset.ts'));
  // 四件事缺任何一件都是灾难,逐条钉
  const body = src.slice(src.indexOf('export async function applyReset'), src.indexOf('// ── 路径一'));
  assert.match(body, /passwordHash,/, 'applyReset 不写新密码了');
  assert.match(body, /passwordResetAt: args\.now/, '不落重置时刻 —— **提现冷静期整条失效且零报错**');
  assert.match(body, /passwordResetVia: args\.via/, '不落路径 —— 审计与埋点分不清是哪条路');
  assert.match(body, /revokeAllSessions\(/, '不吊销会话 —— 接管者那台设备的登录还活着,改密码等于没改');
  assert.match(body, /failedLoginCount: 0/, '不清失败计数 —— 刚证明过身份的人还被上一轮失败挡着');
  // **不许解除两步验证**:那会让重置成为绕过 2FA 的路
  assert.doesNotMatch(body, /twoFactorEnabled:\s*false/, '重置顺手关掉了两步验证 —— 等于拆掉最强的那道锁');

  // 唯一终点:completeReset 必须调它,且不许有第二处改 passwordHash 的重置路径
  assert.match(src, /await applyReset\(/, 'completeReset 没有调 applyReset');
});

test('**改密码的写入点只有既有的两处 + applyReset**(第三处出现 = 有条路会漏步骤)', () => {
  const files = repoFiles(/^(src|scripts)\/.+\.(ts|tsx)$/);
  assert.ok(files.length > 100, `只扫到 ${files.length} 个源文件 —— 扫描面塌了,这时的「绿」没有意义`);

  const hits: string[] = [];
  let scanned = 0;
  for (const f of files) {
    const src = code(read(f));
    for (const m of src.matchAll(/\b(?:prisma|tx|db|client|args\.tx)\.user\.update(?:Many)?\(/g)) {
      scanned++;
      if (/passwordHash/.test(src.slice(m.index, m.index + 400))) hits.push(f);
    }
  }
  assert.ok(scanned >= 10, `只扫到 ${scanned} 处用户更新 —— 匹配式大概烂了,这时的「绿」没有意义`);

  // 合法的三处:注册(建号不算 update,不会命中)、安全中心改密码、重置。
  const allowed = new Set(['src/lib/passwordReset.ts', 'src/app/api/account/password/route.ts']);
  const rogue = [...new Set(hits)].filter((f) => !allowed.has(f));
  assert.deepEqual(rogue, [],
    `这些地方在改密码但没走 applyReset:${rogue.join(', ')} —— `
    + '每一条这样的路径都可能漏掉「吊销会话」或「落冷静期时刻」,而两者都不会报错');
});

test('**提现冷静期闸接在所有提现路径的共同入口上**', () => {
  const src = code(read('src/lib/withdrawals.ts'));
  const gate = src.slice(src.indexOf('export async function assertWithdrawalLimits'));
  assert.match(gate, /cooldownVerdict\(/, '冷静期判定没接进提现闸 —— 重置后可以立刻把钱转走');
  assert.match(gate, /cfg\.resetCooldownHours/, '闸没读配置值');
  assert.match(gate, /throw new WithdrawalError\(cooldownMessageWithHours\(/,
    '拦住了但没用带时间的文案 —— 玩家不知道什么时候能提');
  // 判定不许在这里重写一份
  assert.doesNotMatch(gate, /passwordResetAt\.getTime\(\)\s*\+/, '提现闸里自己算了一遍冷静期 —— 两处必然漂移');
});

test('**TOTP 恢复消费防重放步**(与登录同源,否则同一个码能用两次)', () => {
  const src = code(read('src/lib/passwordReset.ts'));
  assert.match(src, /lastTotpStep != null && step <= user\.lastTotpStep/,
    '恢复路径没有拒绝用过的动态码 —— 偷看到一个码的人能先重置密码再登录');
  assert.match(src, /data: \{ lastTotpStep: step \}/, '验过之后没有把步数写回 —— 防重放只判不记等于没判');
  // 登录侧的那一半必须还在(两边同源,少一边就漏)
  assert.match(code(read('src/app/api/auth/login/route.ts')), /lastTotpStep/, '登录侧的防重放没了');
});

test('**注册表单与 zod 同批交付**(少一半 = 邮箱收不到或被静默丢掉)', () => {
  assert.match(code(read('src/app/api/auth/register/route.ts')), /email: z\.string\(\)/, 'zod 不放行 email —— 玩家填了会被静默丢掉');
  assert.match(code(read('src/app/api/auth/register/route.ts')), /email,\n/, 'create 里没写 email');
  const form = code(read('src/components/AuthForm.tsx'));
  assert.match(form, /body\.email = email\.trim\(\)/, '注册表单没把邮箱提交上去');
  // **用 includes 做字面匹配**:标签里有全角括号,写进正则会被当成捕获组,
  // 于是断言实际找的是「邮箱可选」—— 恒不命中。守卫红在自己的写法上,
  // 而这一次它红对了目标(证伪时才发现是括号的问题)。
  assert.ok(form.includes('label="邮箱(可选)"'), '注册表单没有邮箱输入框');
});

test('**「忘记密码」入口无条件常驻**,不许挂在「配了邮件没有」上', () => {
  const form = code(read('src/components/AuthForm.tsx'));
  assert.match(form, /href="\/forgot-password"/, '登录表单里没有找回入口');
  // 入口所在的那段不许出现邮件配置判断 —— 那正是第六轮查出的致命规则:
  // 租户没配邮件时,玩家连两步验证/支付密码/客服三条路都进不去。
  const seg = form.slice(Math.max(0, form.indexOf('/forgot-password') - 400), form.indexOf('/forgot-password') + 200);
  assert.doesNotMatch(seg, /mailReady|isMailReady|mailConfigured/,
    '找回入口被邮件配置挡住了 —— 另外三条路根本不依赖邮件');
});

test('**找回页不做可用性探测**(判断哪些方式可用 = 泄漏账号是否存在)', () => {
  const src = code(read('src/app/forgot-password/ForgotClient.tsx'));
  assert.doesNotMatch(src, /recover-options/, '又出现了「查这个账号有哪几条路」的探测接口');
  assert.doesNotMatch(src, /totpEnabled|paymentPinSet/, '页面按账号状态决定显示哪些方式 —— 那是一份软柿子名单');
  // 客服兜底必须常驻,不是条件显示
  assert.match(src, /以上方式都不可用/, '没有客服兜底提示');
  // 三种方式都要在
  // 勘误(v2-features T03):三种方式的清单随流程搬进了 `useForgotPassword`(新旧两版共用),这里跟着看那一份,并断言旧页用的就是它。
  const flow = code(read('src/app/forgot-password/useForgotPassword.ts'));
  for (const k of ['email', 'totp', 'paymentPin']) {
    assert.ok(flow.includes(`{ key: '${k}'`), `找回页少了 ${k} 这条路`);
  }
  assert.doesNotMatch(flow, /recover-options|totpEnabled|paymentPinSet/, '共用流程里出现了按账号探测');
  assert.match(src, /const tabs = FORGOT_TABS;/, '旧页没从共用清单渲染');
});

test('**客服协助重置已下线(2026-09-22,D-409)**:玩家文案不许再承诺「客服给码 / 客服代为找回」', () => {
  // 功能删了,而找回页、重置页和统一失败话术还在叫玩家去找客服要一个「一次性重置码」——
  // 玩家照着去问,客服给不出。删机制时没数到玩家文案,这条把它钉住。
  // 注释整块剥掉再扫(注释里会原样提到被删的说法,那是留痕,不是文案)。
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  const copy = (src: string) => src
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:])\/\/[^\n]*/gm, (m, p1) => p1 + blank(m.slice(p1.length)));
  const STALE = /一次性码|一次性重置码|重置码|协助找回|协助处理/;
  // 逐处各钉一条:合成一条正则扫全部的话,改好一处就会掩盖另一处(纪律 ②⁷)。
  assert.doesNotMatch(copy(read('src/app/forgot-password/ForgotClient.tsx')), STALE,
    '找回页还在承诺客服能给码或代为找回');
  assert.doesNotMatch(copy(read('src/app/reset-password/ResetClient.tsx')), STALE,
    '重置页还在让玩家填客服给的码');
  assert.doesNotMatch(UNIFORM_CREDENTIAL_FAIL, STALE, '统一失败话术还在叫玩家找客服协助找回');
  // 手输框的指纹:没有任何地方再能改 token —— 唯一来源是 `?token=`。
  assert.doesNotMatch(code(read('src/app/reset-password/ResetClient.tsx')), /setToken/,
    '重置页又出现了手输重置码的框 —— 那个码已经没有来源');
  // 反方向:不带 token 打开重置页要告诉玩家从哪里进来,而不是一张填不了的表。
  // 勘误(v2-features T03):这段流程搬进了 `useResetPassword`(新旧两版共用),落点跟着改;旧说法的扫描也加上两份流程文件。
  for (const f of ['src/app/forgot-password/useForgotPassword.ts', 'src/app/reset-password/useResetPassword.ts']) {
    assert.doesNotMatch(copy(read(f)), STALE, `${f} 还在承诺客服能给码`);
    assert.doesNotMatch(code(read(f)), /setToken/, `${f} 又能手输重置码了`);
  }
  assert.match(code(read('src/app/reset-password/ResetClient.tsx')), /= useResetPassword\(initialToken\);/, '旧页没用共用流程');
  assert.match(code(read('src/app/reset-password/useResetPassword.ts')), /state: 'bad', message: NO_TOKEN/,
    '不带 token 打开重置页时没有指路');
});

test('**玩家端两个新页不许用 antd**(它是后台的;玩家端只有 Aurora)', () => {
  for (const f of [
    'src/app/forgot-password/ForgotClient.tsx',
    'src/app/reset-password/ResetClient.tsx',
  ]) {
    const src = read(f);
    assert.doesNotMatch(src, /from 'antd'/, `${f} 引了 antd —— 玩家端设计系统是 Aurora`);
    assert.match(src, /<h1/, `${f} 没有 h1 —— 读屏软件播报不出这是哪一页`);
    assert.equal((src.match(/<h1/g) ?? []).length, 1, `${f} 有多个 h1`);
  }
});

test('**邮件配置是租户侧的,没有平台兜底**(用户拍板 C)', () => {
  const src = code(read('src/lib/mailer.ts'));
  assert.doesNotMatch(src, /process\.env\.(SMTP|MAIL)/, '出现了平台级邮件 env —— C 口径是「只有租户自带」');
  assert.match(src, /reason: 'not-configured'/, '「没配」没有用返回值表达 —— 抛异常会让每个调用方都要 try/catch');
  // 凭据必须加密存
  assert.match(src, /encryptSecret\(input\.user\.trim\(\)\)/, 'SMTP 账号没加密存');
  assert.match(src, /encryptSecret\(input\.pass\.trim\(\)\)/, 'SMTP 密码没加密存');
  assert.doesNotMatch(code(read('src/lib/mailer.ts')), /pass: m\.pass/, '脱敏视图里回显了密码');
});

test('**邮件链接用本次请求的 Host**(多域名租户取错 = 玩家落到别的租户站点)', () => {
  const src = code(read('src/lib/mailer.ts'));
  assert.match(src, /export function absoluteUrl\(host/, '没有统一的绝对地址拼接');
  assert.doesNotMatch(src, /domains\[0\]/, '取了 domains[0] —— 多域名租户会把玩家送到另一个域名');
  // ⚠️ `emailVerify.ts` 2026-08-30 起**不再发链接**(改成 6 位验证码),
  // 所以它不在这份清单里了 —— 现在还发链接的只有密码重置那一条。
  // 留着它的话,这条守卫会红在一个完全正确的文件上,而红在正确代码上的守卫会被人关掉。
  for (const f of ['src/lib/passwordReset.ts']) {
    assert.match(code(read(f)), /absoluteUrl\(args\.host/, `${f} 没用统一的拼接函数`);
  }
  // 路由必须把 Host 传下去 —— 少这一步,上面写得再对也没用(纪律 ②⁗)
  assert.match(code(read('src/app/api/auth/forgot-password/route.ts')), /host: req\.headers\.get\('host'\)/,
    '找回接口没把 Host 传给服务层');
});

test('发信出口可替换 —— 否则这条链路永远进不了回归', () => {
  const src = code(read('src/lib/mailer.ts'));
  assert.match(src, /export function setMailTransport/, '没有可替换的发送出口:E2E 只能连真 SMTP,也就等于不测');
  assert.match(src, /transport \?\? nodemailerTransport/, '替换后没有真的生效');
});

test('**配置项都进了部署清单**(不然运营根本不知道有这些开关)', () => {
  const src = read('src/lib/deploymentConfig.ts');
  for (const key of ['mail.smtp', 'withdrawal.resetCooldownHours']) {
    assert.ok(src.includes(`'${key}'`), `${key} 没进部署配置清单`);
  }
  // 「不配会怎样」必须写清楚 —— 它是排障第一线索
  assert.match(src, /永久没有邮箱找回能力/, 'mail.smtp 的后果说明太轻描淡写');
});

test('令牌与验证令牌两张表都不上报中心(短命凭据,没有理由离开租户服务器)', () => {
  const src = read('src/lib/reporting.ts');
  assert.match(src, /'PasswordResetToken', 'EmailVerifyToken'/, '两张令牌表没进捕获排除 —— 凭据会随捕获链上报');
});

// ── 渲染层(2026-08-05 实机验收当场拍到的两类)─────────────────────────────
//
// 这两条都是 **typecheck 绿 · 单测绿 · E2E 35 条全绿** 也抓不到的:
// 一个是 CSS display 被覆盖,一个是文本里的星号 —— 只有打开浏览器看一眼才发现。
// 装在这里,是为了让下一次不必再靠肉眼。

test('**按钮基元的 display 不许被 block 覆盖**(文字会掉出按钮外)', () => {
  // `.au-btn` / `.au-ghost` 是 `inline-flex + items-center` 靠 flex 垂直居中,
  // 且高度固定(h-9)、`leading-none`。加 `block` 会把 display 换掉 →
  // flex 居中失效 → 文字贴到 36px 盒子的顶边,看起来「不在按钮里」。
  // 想撑满一行用 `w-full` 就够了(inline-flex + w-full 一样占满)。
  //
  // 2026-08-05 实机拍到:重置成功页的「去登录」文字浮在按钮上方。同一写法三处。
  const files = repoFiles(/^src\/.+\.tsx$/);
  assert.ok(files.length > 50, `只扫到 ${files.length} 个组件文件 —— 扫描面塌了`);
  // **扫描面必须包含本批的新文件** —— 这条断言就是 2026-08-05 那次「守卫写空了」的疫苗:
  // 当时用 `git ls-files` 取集合,而新加的三个页面都还没 add,于是一个都没扫到。
  assert.ok(files.includes('src/app/reset-password/ResetClient.tsx'),
    '扫描面里没有新加的页面 —— 按 git 跟踪状态取集合的话,新代码永远逃过守卫');

  const bad: string[] = [];
  for (const f of files) {
    for (const m of read(f).matchAll(/className="([^"]*\bau-(?:btn|ghost)\b[^"]*)"/g)) {
      // 只看**同一个 className 串**里有没有 block —— 别处的 block 与它无关
      if (/\bblock\b/.test(m[1])) bad.push(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual(bad, [],
    'au-btn / au-ghost 的 display 被 block 覆盖 —— 按钮里的文字会掉到盒子外面'
    + '(2026-08-05 实机拍到)。撑满一行用 w-full,不要用 block:\n  ' + bad.join('\n  '));
});

test('**玩家端文案里不许有 markdown 星号**(会原样显示成 ** )', () => {
  // 与后台 `deploymentConfig` 那条守卫同一类 —— 那边 2026-07 就栽过一次
  // (常量里的 `**…**` 进 antd <Text> 显示成字面星号),这次轮到玩家端。
  // 要强调就用 `<strong>`;**不要靠运行时 .replace 剥星号** —— 那是把问题藏起来,
  // 下一处忘了剥就又露出来了。
  const files = [
    'src/app/forgot-password/ForgotClient.tsx',
    'src/app/reset-password/ResetClient.tsx',
    'src/app/(member)/account/RecoveryTip.tsx',
    'src/app/(member)/account/security/SecurityClient.tsx',
    'src/components/AuthForm.tsx',
  ];
  // 注释里写 markdown 是给人看的,不进界面 —— 但**必须真的把注释剥掉再扫**。
  // 2026-08-30 实撞:原来是逐行看「这一行是不是以 // 或 /* 开头」,
  // 而**多行块注释的中间行**两样都不是,于是一段 `{/* … **强调** … */}` 里的
  // 第二行被当成了代码,守卫红在一条完全正确的注释上。
  // 红在正确的代码上比不扫更糟 —— 它会被人关掉(纪律:打包面守卫那次的教训)。
  // 现在按块剥离,并用等长空白替换以保住行号。
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  const bad: string[] = [];
  for (const f of files) {
    assert.ok(existsSync(join(ROOT, f)), `${f} 不在了 —— 守卫的目标搬走了,回来改这份清单`);
    const src = read(f)
      .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, blank)  // JSX 注释 {/* … */}
      .replace(/\/\*[\s\S]*?\*\//g, blank)                // 块注释 /* … */
      .replace(/(^|[^:])\/\/[^\n]*/gm, (m, p1) => p1 + blank(m.slice(p1.length)));
    src.split('\n').forEach((line, i) => {
      if (/\*\*[^*]+\*\*/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim().slice(0, 70)}`);
    });
  }
  assert.deepEqual(bad, [],
    '玩家会看到字面的 ** 符号(2026-08-05 实机同批拍到)。要强调用 <strong>:\n  ' + bad.join('\n  '));
});

// ── 支付密码输入(2026-08-05 用户要求改成 6 格)───────────────────────────

test('**支付密码的输入只有一份实现** —— 四个入口不许各写各的', () => {
  // 落点:安全中心设置 · 提现授权 · 绑定收款地址 · 忘记密码找回。
  // 改之前这四处长得都不一样(假分格 / 普通密码框 / 另一种),而粘贴、退格、
  // 移动端数字键盘的坑各有各的 —— 修好一处不代表修好四处。
  const entries = [
    'src/app/(member)/account/security/SecurityClient.tsx',
    'src/components/wallet/WithdrawForm.tsx',
    'src/components/wallet/AddressBookManager.tsx',
    'src/components/v2/pages/addresses/AddressesPage.tsx',
    'src/components/v2/pages/withdraw/WithdrawPage.tsx',
    'src/app/forgot-password/ForgotClient.tsx',
  ];
  for (const f of entries) {
    assert.ok(existsSync(join(ROOT, f)), `${f} 不在了 —— 守卫的目标搬走了,回来改这份清单`);
    assert.match(code(read(f)), /<PinInput\b/, `${f} 没用共用的 PinInput`);
  }

  // 反向:别处不许再手搓一个「6 位数字密码框」。判据钉在**那个组合**上
  // (maxLength=6 + inputMode=numeric + type=password),它就是手搓 PIN 的指纹。
  const rogue: string[] = [];
  const scanned = repoFiles(/^src\/.+\.tsx$/);
  // 前置断言(T08 · S-11):下面是「零命中」断言,扫描面塌成 0 时它恒绿。
  assert.ok(scanned.length > 100, `前置断言:扫描面为空或塌了,只扫到 ${scanned.length} 个 src/*.tsx 文件`);
  for (const known of ['src/components/ui/PinInput.tsx', 'src/components/wallet/WithdrawForm.tsx']) {
    assert.ok(scanned.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了`);
  }
  for (const f of scanned) {
    if (f.endsWith('ui/PinInput.tsx')) continue; // 扫全仓的守卫要排除自己
    for (const m of code(read(f)).matchAll(/<input[^>]*>/g)) {
      const t = m[0];
      if (/maxLength=\{6\}/.test(t) && /inputMode="numeric"/.test(t) && /type="password"/.test(t)) {
        rogue.push(f);
      }
    }
  }
  assert.deepEqual([...new Set(rogue)], [],
    `这些地方又手搓了一个 6 位密码框:${rogue.join(', ')} —— 用 <PinInput>,否则粘贴/退格/键盘的行为又要各错一遍`);
});

test('**UI 的位数与后端 zod 同源**(改一边不改另一边 = 永远提交失败)', () => {
  // 「支付密码 = 6 位数字」是后端定的。UI 写死 6 格而后端改成 4 位或 8 位的话,
  // 玩家会填满六格然后被拒,而界面上没有任何东西解释为什么。
  const api = code(read('src/app/api/account/payment-password/route.ts'));
  const m = api.match(/newPin: z\.string\(\)\.regex\(\/\^\\d\{(\d+)\}\$\//);
  assert.ok(m, '后端那条 zod 的形状变了 —— 守卫扫不到位数了,回来对齐');
  const apiLen = Number(m![1]);

  const pin = read('src/components/ui/PinInput.tsx');
  const m2 = pin.match(/const LEN = (\d+);/);
  assert.ok(m2, 'PinInput 的 LEN 常量没了');
  assert.equal(Number(m2![1]), apiLen,
    `界面画 ${m2![1]} 格而后端要 ${apiLen} 位 —— 玩家填满了也提交不了,且界面不解释为什么`);
});
