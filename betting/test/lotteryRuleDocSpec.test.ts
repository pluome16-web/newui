import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULE_DOC_MAX_CHARS, countRuleChars, groupThousands, ruleDocAccess, ruleDocIntent } from '../src/lib/lotteryRuleDocSpec';
import { playerDrawsPayload } from '../src/lib/lotteryPlayerSpec';
import { normalizeConfig } from '../src/lib/lotteryConfig';

// 玩法规则的口径(战役「六合彩修复」T16,PRD §3.2):字数怎么数 · 20,000 字上限 · 只有空白 = 清空 · 权限 · 首屏只带 hasRules。

test('字数按字符(码点)数:emoji 算 1 个字,与运营看到的一致', () => {
  assert.equal(countRuleChars('😀中a'), 3);
  assert.equal('😀中a'.length, 4, '前置:UTF-16 长度确实不同,否则这条证明不了什么');
});

test('上限 20,000 字:恰好 20,000 可存;20,001 拒绝并说清现在多少、要删多少', () => {
  assert.equal(RULE_DOC_MAX_CHARS, 20_000);
  assert.deepEqual(ruleDocIntent('字'.repeat(20_000)), { kind: 'save', chars: 20_000 });
  const over = ruleDocIntent('字'.repeat(20_001));
  assert.equal(over.kind, 'tooLong');
  assert.equal(over.kind === 'tooLong' && over.message, '玩法规则最多 20,000 字,现在是 20,001 字 —— 删掉 1 字后再保存');
  // 按码点:19,999 个字 + 1 个 emoji = 20,000 字,不能因为 UTF-16 长度 20,001 被误拒
  assert.equal(ruleDocIntent(`${'字'.repeat(19_999)}😀`).kind, 'save');
});

test('只有空白 = 清空(删掉那一行 → 玩家端入口消失);有一个字就是保存', () => {
  for (const blank of ['', '   ', '\n\t \n']) assert.deepEqual(ruleDocIntent(blank), { kind: 'clear' });
  assert.deepEqual(ruleDocIntent(' x '), { kind: 'save', chars: 3 });
});

test('千分位不依赖区域设置', () => {
  assert.deepEqual([0, 999, 1000, 20001, 1234567].map(groupThousands), ['0', '999', '1,000', '20,001', '1,234,567']);
});

test('权限:读写都要 lottery.manage;只有录号 / 审核权的账号都不行', () => {
  const as = (...perms: string[]) => ruleDocAccess((k) => perms.includes(k));
  assert.deepEqual(as('lottery.manage'), { canRead: true, canWrite: true });
  assert.deepEqual(as('lottery.review'), { canRead: false, canWrite: false });
  assert.deepEqual(as('lottery.enter'), { canRead: false, canWrite: false });
});

test('玩家首屏:hasRules 只是布尔,不传 = false(入口不渲染),响应体里没有原文', () => {
  const cfg = normalizeConfig({ enabled: true });
  const now = new Date('2026-06-01T00:00:00Z');
  const base = { cfg, draw: null, recent: [], pendingPrev: null, now };
  assert.equal(playerDrawsPayload(base).hasRules, false);
  const p = playerDrawsPayload({ ...base, hasRules: true });
  assert.equal(p.hasRules, true);
  assert.ok(!('content' in p) && !('rules' in p), '首屏响应体不许带规则原文');
});
