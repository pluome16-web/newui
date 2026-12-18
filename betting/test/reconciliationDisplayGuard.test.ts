import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findStaleTimeFormatOnSnapshotLine, usesAuditTriStateNearLedgerAuditLabel } from './reconciliationDisplayGuardScan';
import { auditTriState, type AuditTagStyle } from '../src/lib/auditTriStateSpec';

// T17 共用展示原语的两条展示守卫(PRD §5.4,量测类)。
//
// 扫描面:租户对账页 `ReconciliationClient.tsx` + 平台偿付页 `SolvencyOverviewClient.tsx`
// —— 任务卡指定的两个落地页,快照读数原语与三态标签原语都先落在这两页。
// 选它们两个而不是全后台的理由:这一批原语此前只在这两页有"陈旧冒充新鲜"
// "空集判真"的具体实例(盘点 #4/#10),其余页面不读 `ledger-audit` / `solvency-check`
// / `system-balance-rollup` 这三条快照,谈不上"退回旧形态"。

// 2026-09-29(T28):租户侧的偿付 / 账本快照读数从旧对账页搬到「资金安全」页,扫描面跟着换。
const RECON_FILE = 'src/app/admin/reconciliation/safety/SafetyClient.tsx';
const SOLVENCY_FILE = 'src/app/platform/solvency/SolvencyOverviewClient.tsx';

// ── 守卫①:截至/最后核对/核对于 不许只用 T.time(只有时分秒,没有日期)────────

test('守卫①·fixture:标签行用裸 T.time(旧形态)必须命中', () => {
  const bad = `<Text type="secondary" style={{ fontSize: 12 }}>截至 {T.time(d.externalAsOf, '—')}</Text>`;
  const hits = findStaleTimeFormatOnSnapshotLine(bad);
  assert.equal(hits.length, 1, `应该命中一次,实际:${JSON.stringify(hits)}`);
  assert.match(hits[0].text, /截至/);
});

test('守卫①·fixture:换成 SnapshotAt(新形态)必须不命中', () => {
  const good = `<SnapshotAt label="截至" at={d.externalAsOf} periodMs={SYSTEM_BALANCE_ROLLUP_PERIOD_MS} />`;
  assert.deepEqual(findStaleTimeFormatOnSnapshotLine(good), []);
});

test('守卫①·fixture:构造的反例(不同标签词、不同变量名)同样必须命中', () => {
  const bad = `      <Text>最后核对 {T.time(row.checkedAt, '从未')}</Text>`;
  assert.equal(findStaleTimeFormatOnSnapshotLine(bad).length, 1);
  const bad2 = `{d.ok ? \`核对于 \${T.time(x.at, '—')}\` : '—'}`;
  assert.equal(findStaleTimeFormatOnSnapshotLine(bad2).length, 1);
});

test('守卫①·fixture:T.time 出现但没有那三个词 —— 不该误伤(扫链「最近一次尝试」等不在本单范围内)', () => {
  const src = `<Text type="secondary">最近一次尝试 {T.time(c.attemptedAt, '')}</Text>`;
  assert.deepEqual(findStaleTimeFormatOnSnapshotLine(src), []);
});

test('守卫①·真实文件:对账页 + 平台偿付页当前 0 处违规(修复后基线)', () => {
  const files = [RECON_FILE, SOLVENCY_FILE];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    // 扫描面塌了(文件读空)不该被当成"通过"——两个文件都该有正常体量。
    assert.ok(src.length > 2000, `${f} 读到的内容异常短(${src.length} 字节),扫描面可能塌了`);
    const hits = findStaleTimeFormatOnSnapshotLine(src);
    assert.deepEqual(hits, [], `${f} 仍有「截至/最后核对/核对于」同行裸用 T.time:\n${hits.map((h) => `  L${h.line}: ${h.text}`).join('\n')}`);
  }
});

// ── 守卫②:三态标签在对象数为 0 时不许给绿色 ─────────────────────────────

test('守卫②·判据函数:accountsChecked=0 时,不管 level/mapping 说什么都不许绿色', () => {
  // 反例:故意给一份把 'ok' 映射成绿色、且刻意用 'green' 这个词的 mapping ——
  // 证明"对象数为 0"的 override 确实压过了调用方的 mapping,而不是侥幸没撞上绿色这个值。
  const greenMapping: Record<string, AuditTagStyle> = {
    ok: { color: 'green', text: '自洽' },
    warn: { color: 'orange', text: '需注意' },
    critical: { color: 'red', text: '有异常' },
  };
  for (const level of ['ok', 'warn', 'critical', 'anything-else']) {
    const t = auditTriState(level, 0, greenMapping);
    assert.ok(t, `accountsChecked=0 时应返回一个标签态,level=${level}`);
    assert.notEqual(t!.color, 'green', `level=${level} 且对象数为 0 时不许绿色,实际:${JSON.stringify(t)}`);
    assert.equal(t!.text, '无对象');
  }
});

test('守卫②·判据函数:证明测量工具是对的 —— 不带 override 的裸三元表达式会给绿色(反证)', () => {
  // 这条不是测 auditTriState,是测「如果退回旧的手写三元表达式会怎样」——
  // 证明守卫①的那条真实文件断言不是空转:旧形态确实会产出绿色,新形态确实不会。
  const level = 'ok';
  const accountsChecked = 0;
  // 旧形态:只看 level,不看 accountsChecked。
  const legacyColor = level === 'ok' ? 'green' : level === 'warn' ? 'orange' : 'red';
  assert.equal(legacyColor, 'green', '旧形态(不看对象数)在 0 个对象时仍会给绿色 —— 这正是 #10 要修的缺陷');
});

test('守卫②·fixture:源码里"账本自洽"附近没有 auditTriState/AuditTag —— 必须命中(旧形态)', () => {
  const bad = `
    <Statistic
      title="账本自洽"
      valueStyle={{ color: level === 'ok' ? '#52c41a' : '#ff4d4f' }}
      value={level === 'ok' ? '自洽' : '有异常'}
    />
  `;
  assert.equal(usesAuditTriStateNearLedgerAuditLabel(bad), false);
});

test('守卫②·fixture:源码里"账本自洽"附近调了 auditTriState/AuditTag —— 必须不命中(新形态)', () => {
  const good1 = `
    const t = auditTriState(d.ledger.audit?.level, d.ledger.audit?.accountsChecked, mapping);
    return <Statistic title="账本自洽" value={t?.text ?? '还没核对过'} />;
  `;
  assert.equal(usesAuditTriStateNearLedgerAuditLabel(good1), true);

  const good2 = `
    { title: '账本自洽', render: (_, r) => <AuditTag level={r.ledger?.level} accountsChecked={r.ledger?.accountsChecked} mapping={LEDGER_TAG} /> },
  `;
  assert.equal(usesAuditTriStateNearLedgerAuditLabel(good2), true);
});

test('守卫②·真实文件:对账页 + 平台偿付页的「账本自洽」都经三态标签原语判定', () => {
  const files = [RECON_FILE, SOLVENCY_FILE];
  for (const f of files) {
    const full = readFileSync(f, 'utf8');
    assert.ok(full.length > 2000, `${f} 读到的内容异常短(${full.length} 字节),扫描面可能塌了`);
    // 资金安全页的页头说明与文件头注释里也有「账本自洽」四个字(「账本自洽吗」),扫描器认第一处 ——
    // 所以从账本卡组件起扫,找不到这个锚点就红(不是空转)。
    const anchor = f === RECON_FILE ? full.indexOf('function LedgerCard(') : 0;
    assert.ok(anchor >= 0, `${f} 找不到账本卡组件 —— 守卫已失去目标`);
    const src = full.slice(anchor);
    assert.ok(usesAuditTriStateNearLedgerAuditLabel(src),
      `${f} 的「账本自洽」附近找不到 auditTriState(/<AuditTag —— 退回手写三元表达式的话,对象数为 0 时没有东西拦住绿色`);
  }
});
