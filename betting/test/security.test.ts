import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSecret, totpNow, verifyTotp, otpauthUrl } from '../src/lib/totp';
import { referralRateConfig } from '../src/lib/referralConfig';

test('totp: generated code verifies; wrong code rejected', () => {
  const secret = generateSecret();
  assert.ok(secret.length >= 16);
  const code = totpNow(secret);
  assert.match(code, /^\d{6}$/);
  assert.equal(verifyTotp(secret, code), true);
  assert.equal(verifyTotp(secret, '000000'), code === '000000');
  assert.equal(verifyTotp(secret, 'abc'), false);
  assert.match(otpauthUrl(secret, 'user@demo.com'), /^otpauth:\/\/totp\//);
});

test('totp: tolerates ±1 time step skew', () => {
  const secret = generateSecret();
  const now = 1_700_000_000_000;
  const prev = totpNow(secret, now - 30_000);
  assert.equal(verifyTotp(secret, prev, now), true); // previous step still valid
});

test('referral: 配了按配的走,**没配 = 0 = 不发**(2026-08-08 起 fail-closed)', () => {
  // 2026-09-17 新规则(按大类的每 $10,000 返多少分):没配级数 = 0 级 = 不发。旧的单级比例字段已退役。
  const tenant = { config: { loyalty: { referralRateLevels: 1, referralRateByCategory: { live: [8000] } } } } as never;
  assert.deepEqual(referralRateConfig(tenant).byCategory.live, [8000]);
  // 这条此前断言未配回退 500(5%),那在当时是对的。用户 2026-08-08 拍板改成
  // 「没配返佣就不该发钱」—— 一个白标平台不该在租户还没设计好政策时就替他出账。
  assert.equal(referralRateConfig(null).levels, 0);
  assert.equal(referralRateConfig({ config: {} } as never).levels, 0);
  assert.equal(referralRateConfig({ config: { loyalty: { referralCommissionBps: 800 } } } as never).levels, 0, '旧单级字段不再产生佣金');
});
