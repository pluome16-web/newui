import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// 对账移交单必须被路线图引用(战役「对账优化」台账 T11 行 · D-549,T11a 装)。
//
// 移交单 `handoff-对账模块-SGPay对账.md` 是法币充值战役交给对账战役的清单,它第 ④ 项「导出文件导入核对」
// 在对账战役一期**明确不做**(文件上传 / 解析是新攻击面,移交单原文也写着低优先)。不做的事如果只活在
// 战役目录里,战役一收口就没人再看 —— 所以要求路线图(唯一计划源)有一行指着它。
// 这一行被删掉、或者移交单改名 / 挪走而路线图没跟,这里红。

const ROOT = join(__dirname, '..');
const HANDOFF = 'docs/campaigns/2026-09-02-法币充值支付/handoff-对账模块-SGPay对账.md';

test('对账移交单还在原处(改名 / 挪走要同步路线图里的引用)', () => {
  assert.ok(existsSync(join(ROOT, HANDOFF)), `${HANDOFF} 不存在了 —— 路线图里指向它的那一行也要跟着改`);
});

test('路线图有一行引用对账移交单,并写明第 ④ 项仍是低优先、不在对账战役一期', () => {
  const roadmap = readFileSync(join(ROOT, 'docs/roadmap.md'), 'utf8');
  const rows = roadmap.split('\n').filter((l) => l.includes(HANDOFF));
  assert.equal(rows.length, 1, `docs/roadmap.md 里引用 ${HANDOFF} 的行应恰好 1 行,实得 ${rows.length}`);
  const row = rows[0];
  assert.ok(row.startsWith('| '), '引用必须在任务池的表格行里(不是散文里顺手一提)');
  assert.match(row, /第 ④ 项/, '没写明引用的是移交单第 ④ 项');
  assert.match(row, /低优先/, '没写明第 ④ 项仍是低优先');
  assert.match(row, /不在对账战役一期/, '没写明它不在对账战役一期');
});
