import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { stripComments } from './riskFlagWriteScan';
import {
  AUDIT_TARGET_TYPE_LABELS, auditTargetTypeLabel, auditTargetTypeOptions, isRegisteredTargetType,
  normalizeTargetType, unregisteredAuditTargetTypeText,
} from '../src/lib/auditActionLabels';

// 审计对象类型(`AuditLog.targetType`)登记表的完整性扫描(2026-09-21,战役「风控与审计整改」T-tw78 #1)。
// 模型仿 `test/auditActionScan.ts` 对动作键的做法,但**轻量得多**(不建新的扫描器基础设施 ——
// 手工核对过全仓的 `targetType: '...'` 写法全是简单的直接字面量赋值,没有模板拼接的真实写法,
// 用 `repoFiles` + `stripComments` 直接正则扫就够,不需要括号配对/间接点登记那一整套)。
//
// ── 唯一的已知假阳性 ─────────────────────────────────────────────────────────────
// `orderBy: { targetType: 'asc' }`(Prisma 排序方向,不是真实的对象类型值)。
// 判据:真实的对象类型值不会恰好是 `asc`/`desc` 这两个词,按值本身排除比按上下文位置排除更稳
// (位置排除依赖 `orderBy:` 紧邻,换一种写法就漏)。

const ROOT = join(__dirname, '..');
const ORDER_DIRECTION_FALSE_POSITIVES = new Set(['asc', 'desc']);

/** 扫全仓 `src/**\/*.ts(x)` 里 `targetType: '...'` 的字面量写法,返回去重后的原始拼写集合。 */
function scanTargetTypeLiterals(): { value: string; file: string }[] {
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  const out: { value: string; file: string }[] = [];
  const re = /targetType:\s*'([^']+)'/g;
  for (const f of files) {
    const src = stripComments(readFileSync(join(ROOT, f), 'utf8'));
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      if (ORDER_DIRECTION_FALSE_POSITIVES.has(m[1])) continue;
      out.push({ value: m[1], file: f });
    }
  }
  return out;
}

test('扫描面没有空转:真的扫到了 targetType 字面量(前置断言,防止扫描面塌了却全绿)', () => {
  const hits = scanTargetTypeLiterals();
  assert.ok(hits.length >= 20, `只扫到 ${hits.length} 处 targetType 字面量 —— 扫描器多半在空转`);
});

test('① 每个真实写过的对象类型(排除 orderBy 的 asc/desc 假阳性)都在登记表里登记过(大小写不敏感)', () => {
  const hits = scanTargetTypeLiterals();
  const missing = hits.filter((h) => !isRegisteredTargetType(h.value));
  assert.deepEqual(missing, [], `以下写库处的对象类型没有登记中文名(会在下拉与列表里显示「未登记的类型」):\n${missing.map((h) => `  ${h.value}(${h.file})`).join('\n')}`);
});

test('② 登记表里每一项都真的有字面量写过(死键——防表烂掉,与「删机制不许留死名字」同纪律)', () => {
  const hits = new Set(scanTargetTypeLiterals().map((h) => normalizeTargetType(h.value)));
  const dead = Object.keys(AUDIT_TARGET_TYPE_LABELS).filter((k) => !hits.has(k));
  assert.deepEqual(dead, [], `登记表里这些键找不到任何写库处在用(改名 / 删除后忘了清):${dead.join('、')}`);
});

// ── 纯函数(喂真实数据形状,不是 grep)──────────────────────────────────────────

test('normalizeTargetType:大小写归一 + 去首尾空白', () => {
  assert.equal(normalizeTargetType('Tenant'), 'tenant');
  assert.equal(normalizeTargetType('TENANT'), 'tenant');
  assert.equal(normalizeTargetType(' tenant '), 'tenant');
  assert.equal(normalizeTargetType('tenant'), 'tenant');
});

test('isRegisteredTargetType / auditTargetTypeLabel:两个方向 —— 大小写不同的同一类型合并命中;未登记的回落原文,不留空白', () => {
  // 已登记,且大小写不影响判定(合并方向)。
  assert.equal(isRegisteredTargetType('tenant'), true);
  assert.equal(isRegisteredTargetType('Tenant'), true);
  assert.equal(isRegisteredTargetType('TENANT'), true);
  assert.equal(auditTargetTypeLabel('tenant'), '租户');
  assert.equal(auditTargetTypeLabel('Tenant'), '租户');
  assert.equal(auditTargetTypeLabel('TENANT'), '租户');
  // 未登记:不静默留空,带原始拼写方便运营去问(回落方向)。
  assert.equal(isRegisteredTargetType('zzz_never_registered'), false);
  assert.equal(auditTargetTypeLabel('zzz_never_registered'), unregisteredAuditTargetTypeText('zzz_never_registered'));
  assert.equal(auditTargetTypeLabel('zzz_never_registered'), '未登记的类型(zzz_never_registered)');
  assert.notEqual(auditTargetTypeLabel('zzz_never_registered'), '', '未登记的类型不许显示成空白');
});

test('auditTargetTypeOptions:按归一化去重,值是归一化后的小写键,标签是中文名', () => {
  const opts = auditTargetTypeOptions(['tenant', 'Tenant', 'user', 'TENANT']);
  // 三种大小写的 tenant 只剩一项
  assert.deepEqual(opts.map((o) => o.value).sort(), ['tenant', 'user']);
  const tenantOpt = opts.find((o) => o.value === 'tenant');
  assert.equal(tenantOpt?.label, '租户');
  const userOpt = opts.find((o) => o.value === 'user');
  assert.equal(userOpt?.label, '玩家');
  // 未登记类型也要出现在下拉里(不静默丢弃),标签带原始拼写
  const withUnknown = auditTargetTypeOptions(['SomeWeirdType']);
  assert.deepEqual(withUnknown, [{ label: '未登记的类型(SomeWeirdType)', value: 'someweirdtype' }]);
});
