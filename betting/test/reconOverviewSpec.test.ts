import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OVERVIEW_DIMENSIONS, CELL_STATE_ORDER, CARD_DISPLAY_ORDER, DEGRADED_UNRESOLVABLE_PCT,
  resolveOverviewRange, overviewDays, worstCellState, sheetOutcomeState, dailySignalState,
  latestRunPerCell, openCircuitCells, overviewCellKey, unresolvableShareOver, summarizeDay, dayCellDisplay,
  objectCardVerdict, cardDisplayOf, overviewTagKey, splitRunDimension,
  type OverviewRunRow, type CardDisplay, type DayCellDisplay,
} from '../src/lib/reconOverviewSpec';
import { RECON_RULE_REGISTRY } from '../src/lib/reconRuleRegistry';
import { STATUS_TAGS } from '../src/components/admin';

// 对账总览 · 展示纯层(T18 第①段)。HTTP 那一端(隔离 / 权限 / 逐格 = 库 / 与各页同一份)在 `scripts/e2e-recon-overview.ts`;
// 这里钉纯函数的每个分支。

// ── 维度清单 ─────────────────────────────────────────────────────────────────────

test('维度清单:对账规则登记表的每个维度都在总览里各一次,名字照登记表', () => {
  const dims = OVERVIEW_DIMENSIONS.map((d) => d.dimension);
  assert.equal(new Set(dims).size, dims.length, `总览维度有重复:${dims.join(',')}`);
  for (const [dim, entry] of Object.entries(RECON_RULE_REGISTRY)) {
    const hit = OVERVIEW_DIMENSIONS.filter((d) => d.dimension === dim);
    assert.equal(hit.length, 1, `登记表的 ${dim} 不在总览里(维度卡片按登记表列,新登记的维度不许在总览上消失)`);
    assert.equal(hit[0].label, entry.label, `${dim} 的名字没照登记表`);
  }
  // 登记表之外只许有 D07(法币日汇总:展示与信号,不在登记表里)
  assert.deepEqual(dims.filter((d) => !(d in RECON_RULE_REGISTRY)), ['D07']);
});

test('维度清单:流水上传(D08)按批次、不进日历;其余都进', () => {
  for (const d of OVERVIEW_DIMENSIONS) assert.equal(d.inCalendar, d.source !== 'batch', `${d.dimension} 进不进日历判错了`);
  assert.equal(OVERVIEW_DIMENSIONS.find((d) => d.dimension === 'D08')?.source, 'batch');
  assert.equal(OVERVIEW_DIMENSIONS.find((d) => d.dimension === 'D22')?.source, 'sheet');
  assert.equal(OVERVIEW_DIMENSIONS.find((d) => d.dimension === 'D23')?.source, 'sheet');
  assert.equal(OVERVIEW_DIMENSIONS.find((d) => d.dimension === 'D07')?.source, 'daily');
});

test('ReconRun.dimension 拆维度与对象:只拆第一个冒号', () => {
  assert.deepEqual(splitRunDimension('D05:sgpay'), { dimension: 'D05', object: 'sgpay' });
  assert.deepEqual(splitRunDimension('D01:ARBITRUM_SEPOLIA'), { dimension: 'D01', object: 'ARBITRUM_SEPOLIA' });
  assert.equal(splitRunDimension('D01'), null);
  assert.equal(splitRunDimension('D01:'), null);
});

// ── 区间 ─────────────────────────────────────────────────────────────────────────

test('区间:默认最近 30 天(含今天)· 最多 31 天 · 只给一头拒', () => {
  const r = resolveOverviewRange({}, '2031-01-30');
  assert.deepEqual(r, { ok: true, from: '2031-01-01', to: '2031-01-30' });
  assert.equal(resolveOverviewRange({ from: '2031-01-01', to: '2031-01-31' }, '2031-02-01').ok, true);
  assert.equal(resolveOverviewRange({ from: '2031-01-01', to: '2031-02-01' }, '2031-02-01').ok, false);
  assert.equal(resolveOverviewRange({ from: '2031-01-01' }, '2031-02-01').ok, false);
  assert.deepEqual(overviewDays('2031-01-30', '2031-02-02'), ['2031-01-30', '2031-01-31', '2031-02-01', '2031-02-02']);
});

// ── 一格取哪一行 ─────────────────────────────────────────────────────────────────

const row = (p: Partial<OverviewRunRow> & { id: string; finishedAt: Date }): OverviewRunRow => ({
  dimension: 'D01:TRON', windowDate: '2031-01-01', trigger: 'SCHEDULED',
  consistentCount: 1, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, error: null, ...p,
});
const at = (m: number) => new Date(Date.UTC(2031, 0, 2, 0, m));

test('按 (维度, 窗口) 跨轮次取最新一行:回补行更晚就取回补行;轮次不参与分格', () => {
  const rows = [
    row({ id: 'a', trigger: 'SCHEDULED', finishedAt: at(0), mismatchCount: 1 }),
    row({ id: 'b', trigger: 'RECHECK_T1', finishedAt: at(5), unresolvableCount: 1 }),
    row({ id: 'c', trigger: 'BACKFILL', finishedAt: at(9) }),
    row({ id: 'd', dimension: 'D01:NILE', finishedAt: at(1) }),
  ];
  const m = latestRunPerCell(rows);
  assert.equal(m.size, 2, '同一 (维度, 窗口) 三个轮次应该只成一格');
  assert.equal(m.get(overviewCellKey('D01:TRON', '2031-01-01'))?.latest.id, 'c');
  assert.equal(m.get(overviewCellKey('D01:TRON', '2031-01-01'))?.runs, 3);
  // 输入顺序无关
  assert.equal(latestRunPerCell([...rows].reverse()).get(overviewCellKey('D01:TRON', '2031-01-01'))?.latest.id, 'c');
  // 时刻相同比 id(与 reconEvidence.latestRun 的 orderBy 同一排序)
  const tie = latestRunPerCell([row({ id: 'x1', finishedAt: at(3) }), row({ id: 'x2', finishedAt: at(3) })]);
  assert.equal(tie.get(overviewCellKey('D01:TRON', '2031-01-01'))?.latest.id, 'x2');
});

test('熔断格:这一天任一轮次最新一条熔断还开着就算;放行过的不算', () => {
  const b = (id: string, trigger: string, status: string, m: number, windowDate = '2031-01-01', dimension = 'D01:TRON') =>
    ({ id, dimension, windowDate, trigger, status, createdAt: at(m) });
  const open = openCircuitCells([
    b('1', 'RECHECK_T1', 'OPEN', 0),
    b('2', 'SCHEDULED', 'OPEN', 0, '2031-01-02'), b('3', 'SCHEDULED', 'RELEASED', 5, '2031-01-02'),
    b('4', 'SCHEDULED', 'OPEN', 0, '2031-01-01', 'D05:sgpay'),
  ]);
  assert.deepEqual([...open].sort(), [overviewCellKey('D01:TRON', '2031-01-01'), overviewCellKey('D05:sgpay', '2031-01-01')].sort());
});

// ── 最差 / 汇总 ──────────────────────────────────────────────────────────────────

test('最差:熔断 > 不一致 > 核不了 > 待判 > 无信号 > 一致;全空 = null(留空)', () => {
  assert.deepEqual([...CELL_STATE_ORDER], ['circuit_open', 'mismatch', 'unresolvable', 'pending', 'info', 'consistent']);
  assert.equal(worstCellState(['consistent', 'mismatch', null]), 'mismatch');
  assert.equal(worstCellState(['pending', 'unresolvable']), 'unresolvable');
  assert.equal(worstCellState(['mismatch', 'circuit_open']), 'circuit_open');
  assert.equal(worstCellState([null, null]), null);
  assert.equal(worstCellState([]), null);
});

test('调节表 / 日汇总映射:平 = 一致 · 不平 = 不一致 · 核不了;D07 有金额不符 = 不一致,没有 = 无信号(不说一致)', () => {
  assert.equal(sheetOutcomeState('BALANCED'), 'consistent');
  assert.equal(sheetOutcomeState('UNBALANCED'), 'mismatch');
  assert.equal(sheetOutcomeState('UNRESOLVABLE'), 'unresolvable');
  assert.equal(dailySignalState(2), 'mismatch');
  assert.equal(dailySignalState(0), 'info');
});

test('一天汇总:没人跑 = 留空;都一致但有已接入的对象没跑 = 部分没跑(不绿);未接入的不算缺', () => {
  const none = summarizeDay([{ connected: true, state: null }, { connected: false, state: null }]);
  assert.deepEqual(none, { state: null, missing: 1, present: 0 });
  assert.equal(dayCellDisplay(none), 'blank');
  const part = summarizeDay([{ connected: true, state: 'consistent' }, { connected: true, state: null }]);
  assert.equal(dayCellDisplay(part), 'partial');
  const allOk = summarizeDay([{ connected: true, state: 'consistent' }, { connected: false, state: null }]);
  assert.equal(dayCellDisplay(allOk), 'consistent', '未接入的对象本来就不会跑,不该把汇总拉成「部分没跑」');
  const red = summarizeDay([{ connected: true, state: 'consistent' }, { connected: true, state: 'mismatch' }, { connected: true, state: null }]);
  assert.equal(dayCellDisplay(red), 'mismatch');
  assert.equal(red.missing, 1);
});

// ── 维度卡片 ─────────────────────────────────────────────────────────────────────

test('核不了占比:整轮异常 = 超;四个数全 0 = 不超;恰好 20% 不超,超过才超', () => {
  const c = (consistentCount: number, unresolvableCount: number, error: string | null = null) =>
    ({ consistentCount, mismatchCount: 0, unresolvableCount, pendingCount: 0, error });
  assert.equal(unresolvableShareOver(c(0, 0, 'boom')), true);
  assert.equal(unresolvableShareOver(c(0, 0)), false);
  assert.equal(unresolvableShareOver(c(4, 1)), false, `恰好 ${DEGRADED_UNRESOLVABLE_PCT}% 不超`);
  assert.equal(unresolvableShareOver(c(3, 1)), true);
});

test('对象卡片状态:未接入 / 没跑 / 熔断与不一致照原样 / 降级黄两种来源 / 其余照当前结论', () => {
  const cell = (windowDate: string, state: 'consistent' | 'mismatch' | 'unresolvable' | 'pending' | 'circuit_open', unresolvableOver = false) =>
    ({ windowDate, state, unresolvableOver });
  assert.equal(objectCardVerdict(false, [cell('d2', 'consistent')]).display, 'not_connected');
  assert.equal(objectCardVerdict(true, []).display, 'no_run');
  assert.equal(objectCardVerdict(true, [cell('d2', 'mismatch'), cell('d1', 'unresolvable')]).display, 'mismatch');
  assert.equal(objectCardVerdict(true, [cell('d2', 'circuit_open', true)]).display, 'circuit_open');
  const two = objectCardVerdict(true, [cell('d2', 'unresolvable'), cell('d1', 'unresolvable')]);
  assert.equal(two.display, 'degraded');
  assert.match(two.degradedReason ?? '', /连续 2 轮核不了/);
  const share = objectCardVerdict(true, [cell('d2', 'unresolvable', true), cell('d1', 'consistent')]);
  assert.equal(share.display, 'degraded');
  assert.match(share.degradedReason ?? '', /占比超过 20%/);
  assert.equal(objectCardVerdict(true, [cell('d2', 'unresolvable'), cell('d1', 'consistent')]).display, 'unresolvable', '一轮核不了且占比不超 = 核不了(不降级)');
  assert.equal(objectCardVerdict(true, [cell('d2', 'consistent'), cell('d1', 'unresolvable')]).display, 'consistent', '当前结论取最近一个窗口');
  assert.equal(objectCardVerdict(true, [cell('d2', 'consistent')]).latestWindowDate, 'd2');
});

test('整张卡:取对象里最差;有对象没接入 / 没跑时不许绿;一个对象都没有 = 还没有对象', () => {
  assert.equal(CARD_DISPLAY_ORDER[CARD_DISPLAY_ORDER.length - 2], 'consistent', '「一致」必须排在所有非结论档之后');
  assert.equal(cardDisplayOf([{ display: 'consistent' }, { display: 'not_connected' }]), 'not_connected');
  assert.equal(cardDisplayOf([{ display: 'consistent' }, { display: 'no_run' }]), 'no_run');
  assert.equal(cardDisplayOf([{ display: 'consistent' }, { display: 'degraded' }, { display: 'pending' }]), 'degraded');
  assert.equal(cardDisplayOf([{ display: 'consistent' }, { display: 'consistent' }]), 'consistent');
  assert.equal(cardDisplayOf([]), 'no_object');
});

// ── 标签词 ───────────────────────────────────────────────────────────────────────

test('标签词:每个状态在每个维度下都映射到登记表里的键;**只有「一致」是绿的**(PRD §3.9 非一致不许绿)', () => {
  const displays: (CardDisplay | DayCellDisplay)[] = [...new Set<CardDisplay | DayCellDisplay>([...CARD_DISPLAY_ORDER, ...CELL_STATE_ORDER, 'partial'])];
  const tags = STATUS_TAGS as Record<string, { color: string; text: string }>;
  for (const d of OVERVIEW_DIMENSIONS) {
    for (const s of displays) {
      const k = overviewTagKey(d.dimension, s);
      assert.ok(k && tags[k], `${d.dimension} · ${s} 映射到的键「${k}」不在 STATUS_TAGS 里`);
      if (s === 'consistent') assert.equal(tags[k].color, 'green', `${d.dimension} 的一致应是绿的`);
      else assert.notEqual(tags[k].color, 'green', `${d.dimension} · ${s} 显示成了绿色 —— 非一致不许绿`);
    }
    assert.equal(overviewTagKey(d.dimension, 'blank'), null, '没跑的格子必须留空,不许有标签');
  }
  // 同一结论在维度页里的说法照原样
  assert.equal(overviewTagKey('D04', 'mismatch'), 'RECON_RUN_FROZEN');
  assert.equal(overviewTagKey('D06', 'mismatch'), 'RECON_RUN_BALANCE_OVER');
  assert.equal(overviewTagKey('D22', 'mismatch'), 'RECON_SHEET_UNBALANCED');
  assert.equal(overviewTagKey('D01', 'not_connected'), 'RECON_OVERVIEW_NOT_CONNECTED');
  assert.equal(tags.RECON_OVERVIEW_NOT_CONNECTED.text, '未接入对账');
});
