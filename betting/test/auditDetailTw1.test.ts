import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  renderAuditDetail, AUDIT_DETAIL_DEFAULT_TZ_MIN, DEDICATED_AUDIT_ACTIONS,
} from '../src/lib/auditDetailSpec';
import { auditCsv, auditCsvColumns, auditExportDetailText } from '../src/lib/adminAuditExport';
import { siteDateTime } from '../src/lib/siteTime';
import { auditActionLabel } from '../src/lib/auditActionLabels';
import { regionFrom } from './sliceAt';

// TW1(战役「风控与审计整改」,走查 #2 #5 #6 #10):审计页详情读法与列顺序。
// 每条喂的都是**写审计的调用点真实写的形状**(出处见各条),不是编的。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const line = (d: ReturnType<typeof renderAuditDetail>, label: string) => d.lines.find(([l]) => l === label)?.[1];
const allText = (d: ReturnType<typeof renderAuditDetail>) => [d.summary, ...d.lines.flat()].join(' | ');

// ── #6 操作员登录被锁定 ─────────────────────────────────────────────────────────

// 出处:`operatorLockAlert.onOperatorLocked` `metadata: { until: lockedUntil.toISOString(), via, ip }`
const LOCKED = { until: '2026-09-20T17:57:38.000Z', via: 'login_password', ip: '203.0.113.7' };

test('#6 admin.login_locked:专用渲染器存在;锁定截止按租户时区、原因是人话、IP 不进详情', () => {
  assert.ok(DEDICATED_AUDIT_ACTIONS.includes('admin.login_locked'), '专用渲染器不存在 —— 详情会回落成「键: 值」');
  const d = renderAuditDetail('admin.login_locked', LOCKED, 480);
  assert.equal(d.dedicated, true);
  assert.equal(line(d, '锁定到'), '2026-09-21 01:57(UTC+8)');
  assert.equal(line(d, '锁定原因'), '连续输错登录密码');
  assert.ok(!allText(d).includes('203.0.113.7'), 'IP 进了详情 —— 「来源 IP」那一列已经有它');
  assert.ok(!/until|via|ip:|T17:57|Z\b/.test(allText(d)), `详情里还有英文键 / ISO 串:${allText(d)}`);
});

test('#6 锁定截止**换偏移会变**(证明真的读了租户偏移,不是写死)', () => {
  const at = (tz: number) => line(renderAuditDetail('admin.login_locked', LOCKED, tz), '锁定到');
  assert.equal(at(480), '2026-09-21 01:57(UTC+8)');
  assert.equal(at(0), '2026-09-20 17:57(UTC+0)');
  assert.equal(at(-300), '2026-09-20 12:57(UTC-5)');
  assert.notEqual(at(480), at(0));
  // 与页面「时间」列同一个格式化函数的输出(单一出口)
  assert.equal(at(480)!.replace(/\(UTC\+8\)$/, ''), siteDateTime(LOCKED.until, 480));
});

test('#6 不传偏移的默认口径 = 平台固定 UTC+8(单测钉着,别悄悄换成本机时区)', () => {
  assert.equal(AUDIT_DETAIL_DEFAULT_TZ_MIN, 480);
  assert.equal(line(renderAuditDetail('admin.login_locked', LOCKED), '锁定到'), '2026-09-21 01:57(UTC+8)');
});

test('#6 三个触发路径各自是人话;认不出的值原样显示;缺字段不崩、不出空行', () => {
  const why = (via: unknown) => line(renderAuditDetail('admin.login_locked', { until: LOCKED.until, via }, 480), '锁定原因');
  assert.equal(why('login_password'), '连续输错登录密码');
  assert.equal(why('login_totp'), '连续输错两步验证动态码');
  assert.equal(why('change_password'), '连续输错改密码时的当前密码');
  assert.equal(why('brand_new_route'), 'brand_new_route');
  const noUntil = renderAuditDetail('admin.login_locked', { until: null, via: 'login_password', ip: null }, 480);
  assert.equal(line(noUntil, '锁定到'), undefined, '没有截止时刻不该显示一行空的');
  assert.ok(!allText(noUntil).includes('null'));
  const junk = renderAuditDetail('admin.login_locked', { until: 'not-a-date', via: 'login_totp' }, 480);
  assert.equal(line(junk, '锁定到'), undefined, '不是有效时刻就不显示,不能显示 Invalid Date / —');
  assert.doesNotThrow(() => renderAuditDetail('admin.login_locked', {}, 480));
});

// ── #5 导出审计日志 ────────────────────────────────────────────────────────────

// 出处:`api/admin/audit/export/route.ts` `metadata: { rows, total, window: { from, to }, filters: { action, actor, targetType, targetId } }`
const EXPORT_BARE = {
  rows: 1, total: 1,
  window: { from: '2026-09-14T16:00:00.000Z', to: null },
  filters: { action: null, actor: null, targetType: null, targetId: null },
};

test('#5 audit.export:中文名称行;没设的筛选条件一个都不出现,不写「—」', () => {
  assert.ok(DEDICATED_AUDIT_ACTIONS.includes('audit.export'), '专用渲染器不存在');
  const d = renderAuditDetail('audit.export', EXPORT_BARE, 480);
  assert.equal(d.dedicated, true);
  assert.deepEqual(d.lines, [
    ['导出条数', '1 条'],
    ['时间范围', '2026-09-15 00:00 至今(UTC+8)'],
  ]);
  const t = allText(d);
  assert.ok(!t.includes('—'), `出现了「—」占位:${t}`);
  assert.ok(!/rows|total|window|filters|null|undefined/.test(t), `详情里还有英文键 / null:${t}`);
  assert.ok(!/T16:00|\.000Z/.test(t), '时间还是 ISO 的 UTC 串');
});

test('#5 只列设了的筛选条件(逐项各设一次;设的出现、其余不出现)', () => {
  const withFilter = (f: Record<string, unknown>) =>
    renderAuditDetail('audit.export', { ...EXPORT_BARE, filters: { ...EXPORT_BARE.filters, ...f } }, 480);
  assert.equal(line(withFilter({ action: 'user.adjust' }), '动作类型'), auditActionLabel('user.adjust'));
  assert.ok(!/user\.adjust/.test(line(withFilter({ action: 'user.adjust' }), '动作类型') ?? ''), '动作类型显示成了英文键');
  assert.equal(line(withFilter({ action: 'user.adjust' }), '操作者'), undefined);
  assert.equal(line(withFilter({ actor: 'ops@a.com' }), '操作者'), 'ops@a.com');
  assert.equal(line(withFilter({ targetType: 'user' }), '对象类型'), 'user');
  assert.equal(line(withFilter({ targetType: 'user', targetId: 'u1' }), '对象 ID'), 'u1');
  const all = withFilter({ action: 'user.adjust', actor: 'ops@a.com', targetType: 'user', targetId: 'u1' });
  assert.deepEqual(all.lines.map(([l]) => l), ['导出条数', '时间范围', '动作类型', '操作者', '对象类型', '对象 ID']);
  // 没登记的动作键不显示成空:给兜底文案(带原键)
  assert.match(line(withFilter({ action: 'brand.new' }), '动作类型') ?? '', /brand\.new/);
});

test('#5 时间范围**换偏移会变**;有上界时「至」上界;偏移标签整句只写一次', () => {
  const at = (tz: number) => line(renderAuditDetail('audit.export', {
    ...EXPORT_BARE, window: { from: '2026-09-14T16:00:00.000Z', to: '2026-09-21T15:59:59.999Z' },
  }, tz), '时间范围');
  assert.equal(at(480), '2026-09-15 00:00 至 2026-09-21 23:59(UTC+8)');
  assert.equal(at(0), '2026-09-14 16:00 至 2026-09-21 15:59(UTC+0)');
  assert.notEqual(at(480), at(0));
  assert.equal((at(480)!.match(/UTC/g) ?? []).length, 1);
  assert.equal(line(renderAuditDetail('audit.export', EXPORT_BARE, 480), '时间范围'), '2026-09-15 00:00 至今(UTC+8)');
  // 不传偏移 = 平台固定 UTC+8
  assert.equal(line(renderAuditDetail('audit.export', EXPORT_BARE), '时间范围'), line(renderAuditDetail('audit.export', EXPORT_BARE, 480), '时间范围'));
});

test('#5 命中数与导出数不同才单列;缺字段 / 形状不对不崩、不出空行', () => {
  assert.equal(line(renderAuditDetail('audit.export', { ...EXPORT_BARE, rows: 20, total: 20 }, 480), '命中条数'), undefined);
  assert.equal(line(renderAuditDetail('audit.export', { ...EXPORT_BARE, rows: 20, total: 35 }, 480), '命中条数'), '35 条');
  for (const junk of [{}, { rows: 3 }, { window: 'x', filters: 5 }, { rows: 'a', window: { from: 'bad' } }]) {
    assert.doesNotThrow(() => renderAuditDetail('audit.export', junk, 480));
    const t = allText(renderAuditDetail('audit.export', junk, 480));
    assert.ok(!/undefined|NaN|Invalid/.test(t), `形状不对时出现了 ${t}`);
  }
});

// ── CSV 与页面同一份渲染 ────────────────────────────────────────────────────────

test('CSV 详情列与页面详情同一份渲染,且用这份导出自己的租户偏移(换偏移会变)', () => {
  const page = (tz: number) => renderAuditDetail('admin.login_locked', LOCKED, tz).lines.map(([l, v]) => `${l}:${v}`).join(';');
  assert.equal(auditExportDetailText('admin.login_locked', LOCKED, 480), page(480));
  assert.equal(auditExportDetailText('admin.login_locked', LOCKED, 0), page(0));
  assert.notEqual(auditExportDetailText('admin.login_locked', LOCKED, 480), auditExportDetailText('admin.login_locked', LOCKED, 0));
  // 经 CSV 列定义走一遍:详情那一列的偏移就是列表头那个偏移
  const row = { action: 'admin.login_locked', actor: '系统', targetType: 'operator', targetId: 'o1', metadata: LOCKED, ip: '203.0.113.7', createdAt: '2026-09-20T17:57:38.000Z' };
  for (const tz of [480, 0]) {
    const col = auditCsvColumns(tz).find((c) => c.header === '详情')!;
    assert.equal(col.pick(row), page(tz));
  }
  assert.ok(auditCsv([row], 480).includes('锁定到:2026-09-21 01:57(UTC+8)'));
  assert.equal(auditCsvColumns(480).map((c) => c.header).join(','), '时间(UTC+8),操作者,动作,动作键,对象类型,对象ID,详情,来源IP', 'CSV 表头被改了(本单不动导出表头)');
});

// ── #10 放松管控详情措辞 ────────────────────────────────────────────────────────

test('#10 转审批那条:「放松管控」不说两遍;直接保存那条仍冠「放松管控:」', () => {
  // 转审批:`writePendingApprovalAudit` 的 summary = `relaxSummaryText(items)` = 「放松管控 N 项:…」
  const pending = renderAuditDetail('tenant.limits.update.pending_approval', {
    weakened: true, weakenedPaths: ['withdrawal.addressCooldownHours'], approvalId: 'a1', requiredCount: 2,
    summary: '放松管控 1 项:新地址冷静期(小时) 24 → 0',
  }, 480);
  assert.equal(pending.summary, '待审批:需 2 人批准 · 放松管控 1 项:新地址冷静期(小时) 24 → 0');
  assert.ok(!pending.summary.includes('放松管控:放松管控'), pending.summary);
  // 经审批生效:summary = 「经审批生效的放松管控 N 项:…」
  const done = renderAuditDetail('tenant.limits.update', {
    weakened: true, weakenedPaths: ['withdrawal.addressCooldownHours'], via: 'approval',
    summary: '经审批生效的放松管控 1 项:新地址冷静期(小时) 24 → 0', changes: [],
  }, 480);
  assert.equal(done.summary, '经审批生效的放松管控 1 项:新地址冷静期(小时) 24 → 0');
  // 直接保存(闸关着):summary 只有「改前 → 改后」,不带这几个字,仍要冠
  const direct = renderAuditDetail('tenant.limits.update', {
    weakened: true, weakenedPaths: ['withdrawal.addressCooldownHours'],
    summary: '新地址冷静期(小时) 24 → 0',
    changes: [{ path: 'withdrawal.addressCooldownHours', label: '新地址冷静期(小时)', from: '24', to: '0', gate: true, weakened: true }],
  }, 480);
  assert.equal(direct.summary, '放松管控:新地址冷静期(小时) 24 → 0');
  // 没放松:不冠
  assert.equal(renderAuditDetail('tenant.update', { summary: '品牌名 甲 → 乙', changes: [] }, 480).summary, '品牌名 甲 → 乙');
  // 悬停里那一行说明(「放松管控:本次改动含放松项…」)不动
  assert.ok(line(direct, '放松管控'));
});

// ── #2 审计页列顺序 ─────────────────────────────────────────────────────────────

test('#2 审计页列顺序:「时间」第一列,其余顺序不变;六列都取自宽度表,scroll.x 覆盖全部六项', () => {
  const src = read('src/app/admin/audit/AuditTable.tsx');
  const cols = regionFrom(src, 'const columns: ColumnsType<AuditLog> = [', '// 空态文案', '审计页列定义');
  const titles = [...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(titles, ['时间', '操作', '操作者', '对象', '详情', '来源 IP'], '列顺序不对:「时间」要第一列,其余按原来的顺序');
  // 每列宽度取自 W,scroll.x = 六项之和(admin-design 规矩不变)
  for (const k of ['time', 'actor', 'action', 'target', 'detail', 'ip']) {
    assert.match(cols, new RegExp(`width: W\\.${k}\\b`), `列 ${k} 没有取 W.${k}`);
  }
  assert.match(src, /const SCROLL_X = W\.time \+ W\.actor \+ W\.action \+ W\.target \+ W\.detail \+ W\.ip;/, 'scroll.x 不是六列宽度之和');
});

test('接线:页面的详情格把租户偏移传进渲染入口(与「时间」列同一个 useAdminTime)', () => {
  const src = read('src/app/admin/audit/AuditTable.tsx');
  assert.match(src, /<DetailCell action=\{l\.action\} metadata=\{l\.metadata\} tzOffsetMin=\{T\.tzOffsetMin\} \/>/, '详情格没传租户时区偏移');
  assert.match(src, /render: \(v: string\) => T\.cell\(v\)/, '「时间」列不再走 useAdminTime 的 cell');
  const exp = read('src/lib/adminAuditExport.ts');
  assert.match(exp, /auditExportDetailText\(r\.action, r\.metadata, tzOffsetMin\)/, 'CSV 详情没传这份导出自己的租户偏移');
});
