import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fnBody } from './sliceAt';

// 玩家侧的**业务拒绝**必须是 `DomainError`,不能是裸 `Error`(2026-09-05)。
//
// ── 这一类缺陷长什么样 ────────────────────────────────────────────────────
// `handleError` 只对 `DomainError` 子类原样透出消息 + 4xx;裸 `Error` 一律落到最后一支:
// 写一条 `[api] 未预期异常 …` 日志 + 回「服务器错误,请稍后重试」+ **HTTP 500**。
// 于是「今天已经签过了」这种再正常不过的拒绝,在玩家那一侧变成一句与事实无关的话,
// 在监控那一侧变成一次服务器故障 —— 真故障淹在这些假 500 里。
//
// 两边都不报错:typecheck 不看异常类型,单测不发 HTTP,E2E 断的是发没发钱。
// betting_test 实机点第二次「立即签到」才看得见(T13 当天撞到)。
//
// ── 为什么按落点逐条钉,不合并 ────────────────────────────────────────────
// 纪律 ②⁷:一条断言盖多个落点时,删掉其中一处照样绿 —— 守卫守的就从「每一处」
// 悄悄变成「还剩至少一处」。所以每个 throw 各一条,外加一条「这个函数体里
// 一个裸 Error 都不许有」兜住将来新加的拒绝。
//
// 片段一律走 `fnBody`(找不到函数就直接失败):负向断言 + 空片段 = 恒真,
// 那正是这类守卫最爱的死法(纪律 ②ᵃ)。

/** 去注释:本文件的断言里就写着被扫的那些字样,注释里提一嘴不算实现(也不算违规)。 */
function code(p: string): string {
  return readFileSync(p, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

// ── 签到:三处拒绝 ───────────────────────────────────────────────────────

test('签到:claimCheckin 函数体里不许出现裸 Error', () => {
  const body = fnBody(code('src/lib/checkin.ts'), 'claimCheckin', '签到领取');
  assert.doesNotMatch(body, /throw new Error\(/,
    'claimCheckin 里又出现了裸 Error —— 玩家会看到「服务器错误,请稍后重试」,'
    + '而服务端记一条假 500。业务拒绝一律用 CheckinError / CheckinDisabledError');
});

test('签到拒绝①:账号不可用 → CheckinError', () => {
  const body = fnBody(code('src/lib/checkin.ts'), 'claimCheckin', '签到领取');
  assert.match(body, /status !== 'ACTIVE'\) throw new CheckinError\('账户不可用'\)/,
    '被封禁/冻结的玩家点签到,看到的是「服务器错误」而不是「账户不可用」');
});

test('签到拒绝②:今天已签(lastCheckinAt 判据)→ CheckinError', () => {
  // 双判据并存,**两条各钉一条**:老用户走这一条(没有 CheckinClaim 行),
  // 新用户走下面那一条。合并的话删掉其中一条照样绿,而那一半玩家看到的是 500。
  const body = fnBody(code('src/lib/checkin.ts'), 'claimCheckin', '签到领取');
  assert.match(body, /isSameDay\(user\.lastCheckinAt, now, tz\)\) throw new CheckinError\(/,
    'lastCheckinAt 那道旧判据仍在抛裸 Error');
});

test('签到拒绝③:今天已签(发放侧幂等命中)→ CheckinError', () => {
  const body = fnBody(code('src/lib/checkin.ts'), 'claimCheckin', '签到领取');
  assert.match(body, /if \(!res\.granted\) throw new CheckinError\(/,
    '幂等锚命中那一支仍在抛裸 Error —— 这是重复点击最常走到的一条');
});

test('签到:CheckinError 真的继承 DomainError', () => {
  // 只钉调用点的话,把 CheckinError 写成 `class CheckinError extends Error` 照样绿
  // (纪律 ②⁗:守卫要连接线一起钉)。判据是**类型**不是名字 —— 生产构建会压缩改名。
  assert.match(code('src/lib/checkin.ts'), /class CheckinError extends DomainError/,
    'CheckinError 没继承 DomainError —— handleError 认不出它,照样 500');
});

// ── 返水领取:数同类查出的第二处(领取模式复刻 referral,而那边早就是 DomainError)──

test('返水:claimRebate 函数体里不许出现裸 Error', () => {
  const body = fnBody(code('src/lib/rebateClaim.ts'), 'claimRebate', '返水领取');
  assert.doesNotMatch(body, /throw new Error\(/,
    'claimRebate 里又出现了裸 Error —— 同一个「领取」动作,返佣页说得出原因,返水页说「服务器错误」');
});

test('返水拒绝①:没得领 → RebateClaimError', () => {
  const body = fnBody(code('src/lib/rebateClaim.ts'), 'claimRebate', '返水领取');
  assert.match(body, /amount <= 0n\) throw new RebateClaimError\('当前无可领取返水'\)/,
    '双标签页/重放领第二次时,玩家看到的是「服务器错误」');
});

test('返水拒绝②:没到门槛 → RebateClaimError', () => {
  const body = fnBody(code('src/lib/rebateClaim.ts'), 'claimRebate', '返水领取');
  assert.match(body, /amount < min\) throw new RebateClaimError\(/,
    '门槛不足这一支仍在抛裸 Error —— 玩家看不到「满 $X 可领取」这句关键提示');
});

test('返水:RebateClaimError 真的继承 DomainError', () => {
  assert.match(code('src/lib/rebateClaim.ts'), /class RebateClaimError extends DomainError/,
    'RebateClaimError 没继承 DomainError');
});

// ── 回溯扫描:判据从「比对文案」搬到「比对类型」 ──────────────────────────

test('回溯扫描:归属校验抛 RescanOwnershipError(403),不是裸 Error', () => {
  const body = fnBody(code('src/lib/depositRescan.ts'), 'rescanOwnAddress', '地址回溯扫描');
  assert.match(body, /throw new RescanOwnershipError\('地址不属于当前账户'\)/,
    '归属校验又变回裸 Error —— 路由已不再比对文案,这一改就是 500');
  const src = code('src/lib/depositRescan.ts');
  assert.match(src, /class RescanOwnershipError extends DomainError/, '类没继承 DomainError');
  assert.match(src, /super\(message, 403\)/, '状态码不是 403 —— 已登录但不许看别人的地址');
});

test('回溯扫描:路由不许再拿错误文案当判据', () => {
  // 文案比较是「改一个字就静默变 500」的写法,而改文案的人不会想到路由里有它。
  const src = code('src/app/api/wallet/deposit/rescan/route.ts');
  assert.doesNotMatch(src, /e\.message === '地址不属于当前账户'/,
    '路由又用文案认错误了 —— 判据要落在类型上(见 domainError.ts 头注释)');
  assert.match(src, /return handleError\(e\);/, '路由没走统一的 handleError');
});
