import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode, isValidRecoveryCodeShape,
  recoveryCodesLow, RECOVERY_CODE_COUNT, RECOVERY_CODE_LEN,
} from '../src/lib/recoveryCodeSpec';
import {
  generateEmailCode, hashEmailCode, emailCodeVerdict, canResend,
  EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_TTL_MS, EMAIL_CODE_RESEND_MS,
} from '../src/lib/emailCodeSpec';

const read = (p: string) => readFileSync(p, 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

// ── ② 备用恢复码 ───────────────────────────────────────────────────────────
test('一批码互不重复 —— 重复会撞唯一约束,而那会让整批落库失败', () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, RECOVERY_CODE_COUNT);
  assert.equal(new Set(codes).size, RECOVERY_CODE_COUNT, '同一批里出现了重复的码');
  for (const c of codes) assert.equal(c.length, RECOVERY_CODE_LEN);
});

test('字符集里没有会抄错的形状(0/O 与 1/I 各去掉一个)', () => {
  // 玩家要把这些码抄到纸上或记事本里。歧义字符会让他抄错、然后以为码失效了。
  // 口径与客服一次性码同一套:去掉 `0` `O` `1` `I`。
  // ⚠️ **`L` 是留着的**,而且这是对的 —— 它只与 `1` 混淆,而 `1` 已经不在集里。
  // (写这条断言时我一度把 L 也列进去,结果红在一个完全正确的字符集上。)
  const all = generateRecoveryCodes(200).join('');
  for (const ch of ['0', 'O', '1', 'I']) {
    assert.ok(!all.includes(ch), `字符集里有容易抄错的 ${ch}`);
  }
});

test('两个玩家拿到同一个码时 hash 不相同 —— 否则唯一约束会撞', () => {
  const code = 'ABCDEFGHJK';
  assert.notEqual(hashRecoveryCode('user-a', code), hashRecoveryCode('user-b', code));
  // 同一个人同一个码必须稳定,否则存进去就再也对不上。
  assert.equal(hashRecoveryCode('user-a', code), hashRecoveryCode('user-a', code));
});

test('玩家从记事本粘进来的样子也能对上(空格/换行/小写)', () => {
  assert.equal(normalizeRecoveryCode(' abcd-efgh jk \n'), 'ABCDEFGHJK');
  assert.equal(hashRecoveryCode('u', 'abcdefghjk'), hashRecoveryCode('u', 'ABCDEFGHJK'));
  // **但不做字符替换**:把 0 当成 O 那种"贴心"会让两个不同的码归一成同一个。
  assert.ok(!isValidRecoveryCodeShape('0BCDEFGHJK'), '含非字符集字符的码被当成了合法形态');
  assert.ok(!isValidRecoveryCodeShape('ABCDEFGHJ'), '少一位也算合法');
});

test('剩余数量的提醒阈值', () => {
  assert.equal(recoveryCodesLow(3), false);
  assert.equal(recoveryCodesLow(2), true);
  assert.equal(recoveryCodesLow(0), true, '一个都不剩时反而不提醒 —— 那时它已经完全不是退路了');
});

// ── ③ 邮箱验证码 ───────────────────────────────────────────────────────────
test('6 位码含前导零(它是字符串不是数字)', () => {
  let seenLeadingZero = false;
  for (let i = 0; i < 500; i++) {
    const c = generateEmailCode();
    assert.match(c, /^\d{6}$/, `生成了不是 6 位数字的码:${c}`);
    if (c.startsWith('0')) seenLeadingZero = true;
  }
  assert.ok(seenLeadingZero, '500 次里一个前导零都没有 —— 大概率是被当成数字截断了');
});

test('两个玩家同时拿到 123456 时 hash 不撞(tokenHash 上有唯一约束)', () => {
  assert.notEqual(hashEmailCode('u1', 'bind', '123456'), hashEmailCode('u2', 'bind', '123456'));
  // 同一个人的两段也可能同时活着,所以 kind 也要掺。
  assert.notEqual(hashEmailCode('u1', 'bind', '123456'), hashEmailCode('u1', 'identity', '123456'));
});

test('码行的可用判定:过期 / 用过 / 试穿 各说各的话', () => {
  const now = new Date('2026-08-30T10:00:00Z');
  const live = { expiresAt: new Date(now.getTime() + 60_000), usedAt: null, attempts: 0 };
  assert.equal(emailCodeVerdict(live, now).ok, true);
  assert.equal(emailCodeVerdict(null, now).ok, false);
  // **三种失败要给不同的话** —— 合成一句的话,玩家会一直重试一个已经死掉的码。
  const expired = emailCodeVerdict({ ...live, expiresAt: new Date(now.getTime() - 1) }, now);
  const used = emailCodeVerdict({ ...live, usedAt: now }, now);
  const out = emailCodeVerdict({ ...live, attempts: EMAIL_CODE_MAX_ATTEMPTS }, now);
  assert.equal(expired.ok, false); assert.equal(used.ok, false); assert.equal(out.ok, false);
  const msgs = new Set([expired, used, out].map((v) => (v as { message: string }).message));
  assert.equal(msgs.size, 3, '过期 / 用过 / 试穿 给了同一句话');
});

test('试错次数到上限就作废 —— 没有这道闸,6 位码是可以硬试的', () => {
  const now = new Date();
  const base = { expiresAt: new Date(now.getTime() + EMAIL_CODE_TTL_MS), usedAt: null };
  assert.equal(emailCodeVerdict({ ...base, attempts: EMAIL_CODE_MAX_ATTEMPTS - 1 }, now).ok, true);
  assert.equal(emailCodeVerdict({ ...base, attempts: EMAIL_CODE_MAX_ATTEMPTS }, now).ok, false);
});

test('重发节流', () => {
  const now = new Date('2026-08-30T10:00:00Z');
  assert.equal(canResend(null, now).ok, true, '从没发过也拦住了');
  assert.equal(canResend(new Date(now.getTime() - EMAIL_CODE_RESEND_MS + 1000), now).ok, false);
  assert.equal(canResend(new Date(now.getTime() - EMAIL_CODE_RESEND_MS), now).ok, true);
});

// ── 承重的实现口径(源码守卫)────────────────────────────────────────────────
test('认领恢复码用 updateMany 判 count===1,不许先查后写', () => {
  // 先查后写的话,两个并发登录都会看到"还没用",于是**同一个码被用两次**,
  // 而两次都返回成功。与 completeReset 同一条并发口径。
  const src = strip(read('src/lib/recoveryCodes.ts'));
  const body = regionFrom(src, 'export async function claimRecoveryCode', 'return r.count === 1', '认领守卫');
  assert.match(body, /updateMany\(/, '没用 updateMany 认领');
  assert.match(body, /usedAt:\s*null/, 'where 里没带 usedAt: null —— 那样已用的码也能再认领一次');
  assert.doesNotMatch(body, /findFirst|findUnique/, '先查后写了');
});

test('作废旧的验证码行必须带 kind —— 否则会把刚验过的旧邮箱那条一起作废', () => {
  // 不带 kind 的话:「发新邮箱的码」会作废「刚验过旧邮箱那条」,
  // 而后者的存在正是"第一步已通过"的凭据 —— 整条换绑会莫名回到起点。
  const src = strip(read('src/lib/emailVerify.ts'));
  const body = regionFrom(src, 'async function issueCode', 'const ready = isMailReady', '作废作用域守卫');
  const inval = regionFrom(body, 'emailVerifyToken.updateMany', 'create', '作废作用域守卫(where)');
  assert.match(inval, /kind:\s*args\.kind/, '作废旧行时没带 kind');
});

test('验证通过之前不写 User.email(2026-08-30 的方向反转)', () => {
  // 改之前是一提交就写 email 并清空 emailVerifiedAt。那条设计的前提是
  // 「换绑不需要再认证」;现在第一步要先证明本人,前提不成立了,
  // 所以旧邮箱保持有效到新地址验证通过 —— 中途放弃不会让玩家失去退路。
  const src = strip(read('src/lib/emailVerify.ts'));
  const send = regionFrom(src, 'export async function sendBindCode', 'export type ConfirmResult', '落库时机守卫');
  assert.doesNotMatch(send, /user\.update\(/, '发码阶段就写了 User —— 那会当场断掉旧邮箱的找回能力');
  const confirm = regionFrom(src, 'export async function confirmBind', null, '落库时机守卫(确认)');
  assert.match(confirm, /data:\s*\{\s*email,\s*emailVerifiedAt/, '确认阶段没有把邮箱写进 User');
  assert.match(confirm, /pg_advisory_xact_lock/, '唯一性的权威判定没有在锁内');
});

test('开启 2FA 与发恢复码在同一个事务里', () => {
  // 分开做的话,中间失败会留下一个「开了 2FA 却没有恢复码」的账号 ——
  // 而那正好是这一批要消灭的那种出不去的门。
  const src = strip(read('src/app/api/account/2fa/enable/route.ts'));
  const body = regionFrom(src, 'const codes = await', 'writeAudit', '事务守卫');
  assert.match(body, /\$transaction\(/, '开启与发码没有放在同一个事务里');
  assert.match(body, /twoFactorEnabled:\s*true/, '事务里没有开启 2FA');
  assert.match(body, /issueRecoveryCodes\(/, '事务里没有发恢复码');
});

test('关闭 2FA 会把恢复码一并删掉', () => {
  const src = strip(read('src/app/api/account/2fa/disable/route.ts'));
  assert.match(src, /dropRecoveryCodes\(/, '关闭 2FA 没删恢复码 —— 留着就是一个悬空的凭证');
});

test('恢复码与动态码是两个字段,不靠形状分辨', () => {
  // 6 位数字和 10 位字母数字确实分得开,但「靠形状推断」是本仓库反复栽跟头的形态。
  // ⚠️ **不要只认一种写法**。第一版只挡 `.length === 6 ?`,而证伪时随手写的
  // `token.length !== 6 ? … : recoveryCode` 就绕过去了 —— 一条断言只盖住"我记得的那种写法"。
  // 现在钉的是**分支条件本身**:走哪条路只看 `recoveryCode` 这个字段在不在,
  // 分支区间里不许出现任何 `.length`(那必然是在按形状猜)。
  const sites: Array<[string, string, string]> = [
    ['src/app/api/auth/login/route.ts', 'if (recoveryCode) {', 'totpStep = verifyTotpStep'],
    ['src/app/api/account/2fa/disable/route.ts', "if ('token' in body) {", 'await prisma.$transaction'],
  ];
  for (const [f, start, end] of sites) {
    const src = strip(read(f));
    assert.match(src, /recoveryCode/, `${f} 不接受恢复码`);
    const branch = regionFrom(src, start, end, `二选一守卫(${f})`);
    assert.doesNotMatch(branch, /\.length/, `${f} 在按长度猜这是动态码还是恢复码`);
  }
});
