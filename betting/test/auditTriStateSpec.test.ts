import test from 'node:test';
import assert from 'node:assert/strict';
import { auditTriState, type AuditTagStyle } from '../src/lib/auditTriStateSpec';

const MAPPING: Record<string, AuditTagStyle> = {
  ok: { color: 'green', text: '自洽' },
  warn: { color: 'orange', text: '需注意' },
  critical: { color: 'red', text: '有异常' },
};

test('level 为空 = 还没核对过,返回 null 让调用方渲染自己的占位文案', () => {
  assert.equal(auditTriState(null, 5, MAPPING), null);
  assert.equal(auditTriState(undefined, 5, MAPPING), null);
});

test('accountsChecked 为 0 时无条件返回「无对象」灰色,不看 level', () => {
  assert.deepEqual(auditTriState('ok', 0, MAPPING), { color: 'default', text: '无对象' });
  assert.deepEqual(auditTriState('critical', 0, MAPPING), { color: 'default', text: '无对象' });
});

test('accountsChecked 非 0(含 null/undefined,兼容旧数据没有这个字段)按 mapping 正常判', () => {
  assert.deepEqual(auditTriState('ok', 5, MAPPING), { color: 'green', text: '自洽' });
  assert.deepEqual(auditTriState('warn', null, MAPPING), { color: 'orange', text: '需注意' });
  assert.deepEqual(auditTriState('critical', undefined, MAPPING), { color: 'red', text: '有异常' });
});

test('level 不在 mapping 里 —— 原样带出,不吞掉', () => {
  assert.deepEqual(auditTriState('mystery', 3, MAPPING), { color: 'default', text: 'mystery' });
});
