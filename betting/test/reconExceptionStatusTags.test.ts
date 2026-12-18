import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATUS_TAGS, reconExceptionStatusKey, reconExceptionSeverityKey } from '../src/components/admin';
import { TRANSITIONS } from '../src/lib/reconExceptionSpec';

/**
 * 差错台状态词(T4,PRD §5.4「状态词表」):
 * 「差错单五态(待处理 / 处理中 / 待复核 / 已关闭 / 已自愈)+「挂账」标记(叠加在待处理 / 处理中上,
 * 不是独立状态,§4.6)」+ §4.3 严重度两档(严重 / 一般)。
 *
 * 这份只钉「文案与 PRD 原文逐字相等」——颜色、前缀命名的理由写在 `components/admin/index.tsx` 那几行注释里,
 * 这里不重复判定逻辑,只当"文案没有跟着实现悄悄漂"的哨兵。
 */

test('差错单五态:文案与 PRD §5.4 原文逐字相等', () => {
  const EXPECTED: Record<string, string> = {
    OPEN: '待处理',
    CLAIMED: '处理中',
    PENDING_REVIEW: '待复核',
    CLOSED: '已关闭',
    AUTO_CLEARED: '已自愈',
  };
  for (const [status, text] of Object.entries(EXPECTED)) {
    const key = reconExceptionStatusKey(status);
    const tag = (STATUS_TAGS as Record<string, { text: string } | undefined>)[key];
    assert.ok(tag, `状态 ${status} → 键 ${key} 在 STATUS_TAGS 里找不到`);
    assert.equal(tag!.text, text, `状态 ${status} 的文案应为「${text}」`);
  }
});

test('挂账标记:文案与 PRD 原文相等,且是叠加标记不是状态机的第六态', () => {
  const key = reconExceptionStatusKey('PARKED');
  const tag = (STATUS_TAGS as Record<string, { text: string } | undefined>)[key];
  assert.ok(tag, '挂账标记在 STATUS_TAGS 里找不到');
  assert.equal(tag!.text, '挂账');
  // 状态机(reconExceptionSpec.ts 的 TRANSITIONS)只认五态,PARKED 不在其中 ——
  // 挂账是叠加在 OPEN/CLAIMED 上的标记,不改 status 字段。
  assert.ok(!('PARKED' in TRANSITIONS), '挂账被当成了状态机里的一个独立状态');
});

test('严重度两档:文案与 PRD §4.3 原文相等', () => {
  const EXPECTED: Record<string, string> = { CRITICAL: '严重', NORMAL: '一般' };
  for (const [severity, text] of Object.entries(EXPECTED)) {
    const key = reconExceptionSeverityKey(severity);
    const tag = (STATUS_TAGS as Record<string, { text: string } | undefined>)[key];
    assert.ok(tag, `严重度 ${severity} → 键 ${key} 在 STATUS_TAGS 里找不到`);
    assert.equal(tag!.text, text, `严重度 ${severity} 的文案应为「${text}」`);
  }
});

test('差错单状态/严重度键都带 RECON_EXC_ 前缀,不与既有充值对账 RECON_ 撞', () => {
  assert.equal(reconExceptionStatusKey('OPEN'), 'RECON_EXC_OPEN');
  assert.equal(reconExceptionSeverityKey('CRITICAL'), 'RECON_EXC_SEVERITY_CRITICAL');
  // 充值对账的键是 `RECON_${status}`(见 reconStatusKey),字面上不会与 `RECON_EXC_` 前缀冲突,
  // 但两者的裸状态字面值有重叠(如 OPEN/CLOSED 在别的域也存在),这条钉住前缀本身没有漂移。
  assert.ok(reconExceptionStatusKey('OPEN').startsWith('RECON_EXC_'));
  assert.ok(!reconExceptionStatusKey('OPEN').startsWith('RECON_EXC_SEVERITY_'));
});
