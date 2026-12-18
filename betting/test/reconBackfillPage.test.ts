import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { regionFrom } from './sliceAt';
import {
  BACKFILL_HOURS_PER_DAY, BACKFILL_MAX_DAYS, BACKFILL_PACE_NOTE, BACKFILL_SCOPE_TEXT, BACKFILL_STATUS_LABEL,
  backfillEstimateText, backfillJobNote, type BackfillJobView,
} from '../src/lib/reconBackfillSpec';

// 对账「历史回补」页面(T9c 第③段,战役「对账优化」):加密 / 法币渠道对账页的「历史回补」按钮 · 发起弹窗 · 「回补任务」抽屉。
//
// 这里钉三类东西:
// ① **渲染**:抽屉「说明」列与行展开里,失败那天与原因**原样**出现在渲染出的 HTML 里(卡第 2 节第 11 条;
//    卡第 4 节③段证伪「页面不显示失败原因 → 渲染断言红」就落在这一条)。组件只依赖 antd 与纯层,直接渲染;
// ② **一份口径**:页面上「每小时推进一天」与调度器登记的频率一致;状态标签文案与纯层 `BACKFILL_STATUS_LABEL` 逐字一致;
// ③ **接线**:两页页头真的挂了入口;抽屉的说明列 / 行展开真的用的是 ① 那两个组件;发起失败的原因原样进弹窗。
// 真实交互(点按钮 → 弹窗 → 发起 → 抽屉进度 → 取消)在实机,见 `docs/campaigns/2026-09-02-对账优化/verify/t9c/live-verify.md`。

// tsconfig 是 Next 的 `"jsx": "preserve"`,tsx 走 classic runtime,项目组件从不 `import React` —— 测试环境补一个全局
// (与 `lotteryExposureHeat.test.ts` 同一个适配;赋值必须在动态 import 组件之前)。
(globalThis as unknown as { React: typeof React }).React = React;

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const FAILURE = '2026-09-21 这一天链上取数出错,任务已停在这一天;之前跑完的日子结论保留,可对剩下的日期重新发起回补。(原文:TronGrid 返回的不是 JSON)';

function job(p: Partial<BackfillJobView> = {}): BackfillJobView {
  return {
    id: 'job-1', dimension: 'CRYPTO:TRON', kind: 'CRYPTO', targetLabel: 'TRON · 加密勾对(D01–D03,连同取数)',
    fromDate: '2026-09-20', toDate: '2026-09-22', status: 'FAILED', statusLabel: '失败',
    progressDone: 1, progressTotal: 3, progressLabel: '已完成 1 / 共 3 天',
    failedDay: '2026-09-21', error: FAILURE,
    requestedBy: { id: 'op-1', label: '运营甲(op@e2e.local)' },
    createdAt: '2026-09-28T01:00:00.000Z', startedAt: '2026-09-28T02:00:00.000Z', finishedAt: '2026-09-28T03:00:00.000Z',
    diff: { changed: 1, compared: 3, first: 0, changes: [{ windowDate: '2026-09-20', dimension: 'D01:TRON', before: 'consistent', after: 'mismatch' }] },
    ...p,
  };
}

const STATE_TEXT = { consistent: '一致', mismatch: '不一致', unresolvable: '核不了', pending: '待判', circuit_open: '已熔断' } as const;

// ── ① 渲染 ────────────────────────────────────────────────────────────────────

test('①说明列:失败的任务 → 失败那天与原因原文出现在页面上', async () => {
  const { BackfillNoteCell } = await import('../src/app/admin/reconciliation/backfillCells');
  const html = renderToStaticMarkup(React.createElement(BackfillNoteCell, { job: job() }));
  assert.ok(html.includes('失败:2026-09-21 这一天链上取数出错'), `说明列没写失败那天(原因以那天开头时不重复日期):${html}`);
  assert.ok(html.includes('TronGrid 返回的不是 JSON'), `说明列没带原因原文:${html}`);
  assert.ok(html.includes('data-backfill-note="FAILED"'), '说明格的状态锚点没了(实机量测靠它)');
});

test('①行展开:失败那天 + 原因全文(不截断)+ 发起人 + 结论变了的是哪几格', async () => {
  const { BackfillJobDetail } = await import('../src/app/admin/reconciliation/backfillCells');
  const html = renderToStaticMarkup(React.createElement(BackfillJobDetail, { job: job(), stateText: STATE_TEXT }));
  assert.ok(html.includes('data-backfill-failure'), `失败块没渲染:${html}`);
  assert.ok(html.includes('2026-09-21'), '行展开没写失败那天');
  assert.ok(html.includes(FAILURE.replace(/</g, '&lt;')), '行展开的原因不是全文原样');
  assert.ok(html.includes('运营甲(op@e2e.local)'), '行展开没写发起人');
  assert.ok(html.includes('2026-09-20 · D01:TRON') && html.includes('一致 → 不一致'), `变了的格子没列出来:${html}`);
});

test('①没失败的任务:不渲染失败块,说明列给各自一句(不留空)', async () => {
  const { BackfillNoteCell, BackfillJobDetail } = await import('../src/app/admin/reconciliation/backfillCells');
  for (const status of ['QUEUED', 'RUNNING', 'DONE', 'CANCELLED'] as const) {
    const j = job({ status, statusLabel: BACKFILL_STATUS_LABEL[status], failedDay: null, error: null });
    const note = renderToStaticMarkup(React.createElement(BackfillNoteCell, { job: j }));
    assert.ok(note.includes(`data-backfill-note="${status}"`) && note.includes(backfillJobNote(j)), `${status}:${note}`);
    const detail = renderToStaticMarkup(React.createElement(BackfillJobDetail, { job: j, stateText: STATE_TEXT }));
    assert.ok(!detail.includes('data-backfill-failure'), `${status} 不该有失败块`);
  }
});

test('①结论变了列:变了几格;悬停文案写明可比 / 首轮', async () => {
  const { BackfillDiffCell } = await import('../src/app/admin/reconciliation/backfillCells');
  const html = renderToStaticMarkup(React.createElement(BackfillDiffCell, { job: job() }));
  assert.ok(html.includes('1 格') && html.includes('data-backfill-diff="1"'), html);
});

// ── 纯层页面口径 ───────────────────────────────────────────────────────────────

test('说明文案:每个状态一句,失败 = 「<失败那天> 失败:<原因原文>」(原因已以那天开头则不重复)', () => {
  const base = { fromDate: '2026-09-20', toDate: '2026-09-22', progressTotal: 3 };
  assert.equal(backfillJobNote({ ...base, status: 'FAILED', progressDone: 1, error: 'X 原因' }), '2026-09-21 失败:X 原因');
  assert.equal(backfillJobNote({ ...base, status: 'FAILED', progressDone: 1, error: null }), '2026-09-21 失败:(没有记下原因)');
  assert.equal(backfillJobNote({ ...base, status: 'FAILED', progressDone: 1, error: '2026-09-21 这一天链上取数出错' }), '失败:2026-09-21 这一天链上取数出错', '原因以失败那天开头时不再重复日期');
  assert.match(backfillJobNote({ ...base, status: 'CANCELLED', progressDone: 2, error: null }), /已跑完的 2 天结论保留/);
  assert.match(backfillJobNote({ ...base, status: 'RUNNING', progressDone: 1, error: null }), /下一天:2026-09-21/);
  assert.match(backfillJobNote({ ...base, status: 'DONE', progressDone: 3, error: null }), /全部跑完/);
  assert.match(backfillJobNote({ ...base, status: 'QUEUED', progressDone: 0, error: null }), /排队中/);
});

test('预计时长:按天数 × 每天小时数;不合法 / 颠倒 → 不显示', () => {
  assert.equal(backfillEstimateText('2026-09-01', '2026-09-31'), null, '9 月 31 日不存在');
  assert.equal(backfillEstimateText('2026-09-03', '2026-09-01'), null);
  assert.match(backfillEstimateText('2026-09-01', '2026-09-03') ?? '', /^共 3 天,约 3 小时跑完/);
});

test('弹窗「要多久」那句:31 天约 31 小时 · 与日常对账共用取数额度', () => {
  assert.ok(BACKFILL_PACE_NOTE.includes(`${BACKFILL_MAX_DAYS} 天约 ${BACKFILL_MAX_DAYS} 小时`), BACKFILL_PACE_NOTE);
  assert.match(BACKFILL_PACE_NOTE, /每小时推进一天/);
  assert.match(BACKFILL_PACE_NOTE, /共用同一份取数额度/);
  assert.match(BACKFILL_SCOPE_TEXT.CRYPTO, /D01[\s\S]*D02[\s\S]*D03/);
  assert.match(BACKFILL_SCOPE_TEXT.FIAT, /D05[\s\S]*D21/);
});

// ── ② 一份口径 ─────────────────────────────────────────────────────────────────

test('②页面说「每小时推进一天」= 调度器登记 recon-backfill 的频率(改了一边另一边就在说假话)', () => {
  const sched = read('src/lib/scheduler.ts');
  const region = regionFrom(sched, "    key: 'recon-backfill',", '\n  },', 'scheduler recon-backfill');
  assert.match(region, /intervalMs: HOUR,/, 'recon-backfill 的频率不再是每小时 —— 同步改 BACKFILL_HOURS_PER_DAY 与页面文案');
  assert.match(sched, /^const HOUR = 3_600_000;$/m, 'HOUR 常量变了');
  assert.equal(BACKFILL_HOURS_PER_DAY, 1);
});

test('②状态标签:登记表 RECON_BACKFILL_* 五档与纯层 BACKFILL_STATUS_LABEL 逐字一致', () => {
  const src = read('src/components/admin/index.tsx');
  for (const [k, label] of Object.entries(BACKFILL_STATUS_LABEL)) {
    assert.match(src, new RegExp(`\\n  RECON_BACKFILL_${k}: \\{ color: '[a-z]+', text: '${label}' \\},`), `RECON_BACKFILL_${k} 没登记或文案与纯层不一致(纯层:${label})`);
  }
});

// ── ③ 接线 ─────────────────────────────────────────────────────────────────────

test('③两页页头都挂了入口:加密页 CRYPTO、法币页 FIAT', () => {
  for (const [file, kind] of [['src/app/admin/reconciliation/crypto/CryptoReconClient.tsx', 'CRYPTO'], ['src/app/admin/reconciliation/fiat/FiatReconClient.tsx', 'FIAT']] as const) {
    const header = regionFrom(read(file), '<AdminPageHeader', '/>\n', file);
    assert.ok(header.includes(`extra={<BackfillEntry kind="${kind}" />}`), `${file} 页头没挂「历史回补」入口`);
  }
});

test('③抽屉:说明列用 BackfillNoteCell、行展开用 BackfillJobDetail;状态走登记表;取消只对未结束的给', () => {
  const src = read('src/app/admin/reconciliation/BackfillEntry.tsx');
  const drawer = regionFrom(src, 'function BackfillJobsDrawer', null, 'BackfillJobsDrawer');
  assert.match(drawer, /title: '说明', key: 'note'[^\n]*<BackfillNoteCell job=\{j\} \/>/, '说明列没接失败原因单元格');
  assert.match(drawer, /expandedRowRender: \(j\) => <BackfillJobDetail job=\{j\}/, '行展开没接失败原因全文');
  assert.match(drawer, /<StatusTag status=\{reconBackfillStatusKey\(j\.status\)\}/, '状态没走登记表');
  const cancel = regionFrom(src, 'function CancelButton', 'function BackfillJobsDrawer', 'CancelButton');
  assert.match(cancel, /if \(!isBackfillActive\(job\.status\)\)/, '已结束的任务也给了可点的取消');
});

test('③发起弹窗:接口拒绝的原因原样进弹窗;不能回补的几项照接口给的原因列出、不给入口', () => {
  const src = read('src/app/admin/reconciliation/BackfillEntry.tsx');
  const modal = regionFrom(src, 'function BackfillStartModal', '// ── 回补任务抽屉', 'BackfillStartModal');
  assert.match(modal, /if \(!r\.ok\) \{ setError\(r\.error\); return; \}/, '发起失败的原因没存下来');
  assert.match(modal, /\{error && <Alert type="error"[^\n]*description=\{error\}/, '发起失败的原因没原样显示');
  assert.match(modal, /data\.unsupported\.map\(\(u\) => <li key=\{u\.code\}>\{u\.label\}\(\{u\.code\}\):\{u\.why\}<\/li>\)/, '不能回补的几项没照接口原因列出');
  assert.doesNotMatch(modal, /unsupported[^\n]*<Button/, '不能回补的项给了按钮 —— 那是假配置面');
  assert.match(modal, /\{BACKFILL_PACE_NOTE\}/, '弹窗没写「要多久」');
});
