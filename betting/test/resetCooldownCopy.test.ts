import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resetCooldownNotice } from '../src/lib/passwordResetSpec';

// 重置密码后「多久不能提现」那一句,按租户「提现规则 → 重置密码后冷静期」的设置说(2026-10-07)。
// 此前重置页两处、重置成功提示、重置邮件四处都写死「24 小时」:运营把冷静期改成 48 或关掉,
// 玩家看到的仍是 24 —— 而客户问题 3 的答复里正告诉客户「时长可以在后台调整」。
// 判定喂数据跑(纪律 ②ˣ);源码只钉接线,四个落点逐处各一条(纪律 ②⁷)。

const read = (f: string) => readFileSync(f, 'utf8');
/** 去掉注释:注释里写着「原写死 24 小时」是勘误留痕,不算界面文案。 */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .split('\n').filter((l) => !/^\s*\/\//.test(l)).map((l) => l.replace(/\s\/\/.*$/, '')).join('\n');
/** 写死的「N 小时内…不能提现」 */
const HARDCODED = /\d+ ?小时内[^。\n]{0,6}不能提现/;

test('那一句按设置的时长说;关闭(0)或异常值时不说', () => {
  assert.match(resetCooldownNotice(24) ?? '', /密码重置后 24 小时内暂时不能提现/);
  assert.match(resetCooldownNotice(48) ?? '', /48 小时内/, '改成 48 后还在说别的时长');
  assert.match(resetCooldownNotice(1.5) ?? '', /1\.5 小时内/);
  for (const off of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(resetCooldownNotice(off), null, `冷静期 ${off} 时还在告诉玩家「暂时不能提现」—— 那是反话`);
  }
});

test('落点 ①:重置成功接口按租户设置给 cooldownNotice', () => {
  const src = code(read('src/app/api/auth/reset-password/route.ts'));
  assert.match(src, /cooldownNotice: resetCooldownNotice\(parseWithdrawalConfig\(tenant\.config\)\.resetCooldownHours\)/,
    '重置成功提示没按租户设置的冷静期说');
  assert.doesNotMatch(src, HARDCODED, '重置成功接口里还写死着小时数');
});

test('落点 ②:重置邮件按租户设置写那一行,关闭时不写', () => {
  const src = code(read('src/lib/passwordReset.ts'));
  assert.match(src, /const cooldown = resetCooldownNotice\(parseWithdrawalConfig\(args\.tenant\.config\)\.resetCooldownHours\);/,
    '重置邮件没按租户设置的冷静期说');
  assert.match(src, /\.\.\.\(cooldown \? \[cooldown\] : \[\]\),/, '冷静期关闭时邮件里仍会有那一行(或那一行没接进正文)');
  assert.doesNotMatch(src, HARDCODED, '重置邮件里还写死着小时数');
});

test('落点 ③:重置页从租户设置取时长传给客户端', () => {
  const src = code(read('src/app/reset-password/page.tsx'));
  assert.match(src, /const cooldownHours = parseWithdrawalConfig\(tenant\?\.config\)\.resetCooldownHours;/, '重置页没取租户的冷静期设置');
  assert.match(src, /<ResetClient [^>]*cooldownHours=\{cooldownHours\}/, '取了设置但没传给重置页');
});

test('落点 ④:重置页客户端 —— 提交前的提醒两处(手机 / 电脑)都按设置说,成功提示关闭时不渲染', () => {
  const src = code(read('src/app/reset-password/ResetClient.tsx'));
  assert.match(src, /const cooldown = resetCooldownNotice\(cooldownHours\);/, '重置页没按传进来的时长生成那一句');
  assert.equal((src.match(/\{cooldown\}/g) ?? []).length, 2, '提交前的提醒应有两处(手机一处、电脑一处)按设置说');
  assert.equal((src.match(/\{done\.cooldownNotice && /g) ?? []).length, 2, '成功提示两处都要在冷静期关闭时不渲染(否则空着一个提示框)');
  assert.doesNotMatch(src, HARDCODED, '重置页里还写死着小时数');
});
