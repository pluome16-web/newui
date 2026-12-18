import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  evidenceScanPlan, evidenceScanCapacity, evidenceScanCapacityDetail, evidenceScanPlanRecord, SCAN_PLAN_RECORD_VERSION,
  type EvidenceScanPlanRecord, type ScanPlanAddress,
} from '../src/lib/chainEvidenceSpec';
import {
  latestChainRunByCell, runCellKey, scanRangeOf, parseScanPlanRecord, scanRangeText, scanRangeTone, scanRangeHint, scanRangeHeaderHint,
  parseD04ItemsQuery, latestObservationPerFact, d04DoubtItemOf, d04FrozenItemOf, tokenAmountText, frozenDedupeKeyPrefix,
  D04_ITEMS_MAX_PAGE_SIZE,
} from '../src/lib/cryptoReconRunsViewSpec';
import { tokenFrozenDedupeKey } from '../src/lib/cryptoBalanceScreenSpec';
import { formatBaseUnits } from '../src/lib/fundsMath';

// ════════════════════════════════════════════════════════════════════════════
// 取数范围(T9b,战役「对账优化」,D-570 / D-572):写入形状 · 读侧关联同格最新 CHAIN 行 · 旧行为空 → 未记录 ·
// 截掉 > 0 不绿 · 文案;地址余额与冻结页签展开明细的纯层。读库逐一比对在 `scripts/e2e-crypto-recon-scanplan.ts`。
// ════════════════════════════════════════════════════════════════════════════

const DAY = 86_400_000;
const addr = (i: number): ScanPlanAddress => ({ address: `A${i}`, derivationIndex: i, createdAt: new Date(0) });
const planInput = (n: number, capacity: number) => ({
  addresses: Array.from({ length: n }, (_, i) => addr(i)), treasury: ['T0'], creditedFirstAt: new Map<string, Date>(),
  activeInWindow: [] as string[], dayIndex: 0, capacity, cutoff: new Date(10 * DAY), keyOf: (a: string) => a,
});
const cap = (over: Partial<Parameters<typeof evidenceScanCapacityDetail>[1]> = {}) =>
  evidenceScanCapacityDetail('TRON', { sameSourceBudget: 400, thirdPartyBudget: 300, thirdPartyGapMs: 1200, tokenCount: 2, ...over });

test('容量明细:与改前同一个换算(两份预算取较小者 ÷ 每地址请求数),来源数值原样带上;注入容量如实标出', () => {
  const c = cap();
  assert.equal(c.capacity, evidenceScanCapacity('TRON', 300, 2));
  assert.deepEqual(c, { capacity: 150, injected: false, requestsPerAddress: 2, sameSourceBudget: 400, thirdPartyBudget: 300, thirdPartyGapMs: 1200 });
  const e = evidenceScanCapacityDetail('EVM', { sameSourceBudget: 100, thirdPartyBudget: 400, thirdPartyGapMs: 400, tokenCount: 5 });
  assert.equal(e.capacity, evidenceScanCapacity('EVM', 100, 5));
  assert.equal(e.requestsPerAddress, 2);
  const inj = cap({ injectedCapacity: 3 });
  assert.equal(inj.capacity, 3);
  assert.equal(inj.injected, true);
});

test('写入形状 · 全扫:装得下也写一份(截掉 0、各档 null),带版本与容量,不含地址清单与任何 key', () => {
  const plan = evidenceScanPlan(planInput(7, 100)); // 第 0 组:A0 + 金库
  assert.equal(plan.mode, 'FULL');
  const rec = evidenceScanPlanRecord(plan, cap());
  assert.deepEqual(rec, {
    version: SCAN_PLAN_RECORD_VERSION, mode: 'FULL', planned: plan.planned, fullSet: plan.fullSet, truncated: 0, counts: null,
    capacity: cap(),
  });
  assert.ok(!('toScan' in rec), '不落地址清单');
  assert.ok(!/key|secret|token/i.test(JSON.stringify(Object.keys(rec.capacity))), '容量里只有数值字段');
});

test('写入形状 · 选址:截掉数 = 计划 − 实排,各档个数原样', () => {
  const inp = { ...planInput(14, 1), creditedFirstAt: new Map([['A0', new Date(0)], ['A7', new Date(0)]]) };
  const plan = evidenceScanPlan(inp);
  assert.equal(plan.mode, 'SELECTED');
  const rec = evidenceScanPlanRecord(plan, cap({ injectedCapacity: 1 }));
  assert.equal(rec.mode, 'SELECTED');
  assert.equal(rec.planned - rec.truncated, plan.toScan.length);
  assert.equal(rec.truncated, plan.truncated);
  assert.ok(rec.truncated > 0);
  assert.deepEqual(rec.counts, plan.counts);
  assert.deepEqual(parseScanPlanRecord(JSON.parse(JSON.stringify(rec))), rec, '存进 JSON 再读回来逐字段相同');
});

test('读侧关联:同 (窗口日, 轮次) 多行 CHAIN 取数行只取最新那一行;不同轮次各是各的', () => {
  const rows = [
    { id: 'a', windowDate: '2026-09-01', trigger: 'SCHEDULED', finishedAt: new Date('2026-09-02T01:00:00Z'), scanPlan: null },
    { id: 'b', windowDate: '2026-09-01', trigger: 'SCHEDULED', finishedAt: new Date('2026-09-02T03:00:00Z'), scanPlan: null },
    { id: 'c', windowDate: '2026-09-01', trigger: 'RECHECK_T1', finishedAt: new Date('2026-09-02T02:00:00Z'), scanPlan: null },
  ];
  const m = latestChainRunByCell(rows);
  assert.equal(m.get(runCellKey('2026-09-01', 'SCHEDULED'))?.id, 'b');
  assert.equal(m.get(runCellKey('2026-09-01', 'RECHECK_T1'))?.id, 'c');
  // 输入顺序无关
  assert.equal(latestChainRunByCell([...rows].reverse()).get(runCellKey('2026-09-01', 'SCHEDULED'))?.id, 'b');
  // 同时刻比 id
  const tie = [{ ...rows[0], id: 'x' }, { ...rows[0], id: 'y' }];
  assert.equal(latestChainRunByCell(tie).get(runCellKey('2026-09-01', 'SCHEDULED'))?.id, 'y');
});

test('旧行为空 → 「未记录」,不当 0、不当全扫;没有取数行 → 「—」;形状认不出 → 「无法解读」', () => {
  const un = scanRangeOf({ id: 'r1', scanPlan: null });
  assert.deepEqual(un, { kind: 'unrecorded', chainRunId: 'r1' });
  assert.equal(scanRangeText(un), '未记录');
  assert.ok(!/全扫|0 个/.test(scanRangeText(un)));
  assert.equal(scanRangeTone(un), 'muted');
  assert.match(scanRangeHint(un).join(''), /上线前/);
  assert.deepEqual(scanRangeOf(null), { kind: 'no_chain_run' });
  assert.equal(scanRangeText(scanRangeOf(undefined)), '—');
  for (const bad of [{}, { version: 2, mode: 'FULL' }, { version: 1, mode: 'FULL', planned: 1, fullSet: 1, truncated: 2, counts: null, capacity: cap() },
    { version: 1, mode: 'FULL', planned: 1, fullSet: 1, truncated: 0, counts: null }, 'x', 3]) {
    const r = scanRangeOf({ id: 'r2', scanPlan: bad });
    assert.equal(r.kind, 'unreadable', JSON.stringify(bad));
    assert.equal(scanRangeText(r), '无法解读');
  }
});

test('文案与色调:全扫 N 个 · 选址 实排 / 计划(截掉 T);截掉 > 0 → 警示色,任何一档都不是绿', () => {
  const full: EvidenceScanPlanRecord = { version: 1, mode: 'FULL', planned: 120, fullSet: 120, truncated: 0, counts: null, capacity: cap() };
  const r1 = scanRangeOf({ id: 'f', scanPlan: full });
  assert.equal(scanRangeText(r1), '全扫 120 个');
  assert.equal(scanRangeTone(r1), 'normal');
  const sel: EvidenceScanPlanRecord = {
    version: 1, mode: 'SELECTED', planned: 1340, fullSet: 2000, truncated: 1140,
    counts: { treasury: 2, active: 38, creditedRotation: 300, neverCreditedRotation: 1000 }, capacity: cap(),
  };
  const r2 = scanRangeOf({ id: 's', scanPlan: sel });
  assert.equal(scanRangeText(r2), '选址 200 / 计划 1,340(截掉 1,140)');
  assert.equal(scanRangeTone(r2), 'warn');
  const hint = scanRangeHint(r2).join('\n');
  assert.match(hint, /全集 2,000 个 · 计划 1,340 个 · 实排 200 个 · 截掉 1,140 个/);
  assert.match(hint, /金库 2 · 当天有动账 38 · 入过账轮转 300 · 没入过账轮转 1,000/);
  assert.match(hint, /本轮容量 150 个地址 = min\(同源预算 400, 第三方预算 300\) ÷ 每个地址 2 次请求/);
  assert.match(hint, /1,200 毫秒/);
  const selNoCut = scanRangeOf({ id: 'n', scanPlan: { ...sel, truncated: 0 } });
  assert.equal(scanRangeText(selNoCut), '选址 1,340 个');
  assert.equal(scanRangeTone(selNoCut), 'normal');
  assert.match(scanRangeHint(scanRangeOf({ id: 'i', scanPlan: { ...full, capacity: cap({ injectedCapacity: 3 }) } })).join(''), /测试注入/);
  // 页面不许出现绿:取数范围格只用纯层给的色调,且组件里没有 success / green
  const tab = readFileSync('src/app/admin/reconciliation/crypto/CryptoRunsTab.tsx', 'utf8');
  const cell = tab.slice(tab.indexOf('function scanRangeCell'), tab.indexOf('export function cryptoRunColumns'));
  assert.match(cell, /scanRangeTone\(r\)/);
  assert.match(cell, /scanRangeText\(r\)/);
  assert.ok(!/success|green/.test(cell), '取数范围格不许有绿色');
});

test('列头说明:D04 页签写明余额筛查不按这份计划读', () => {
  assert.match(scanRangeHeaderHint('D04'), /地址余额筛查不按这份计划读/);
  assert.doesNotMatch(scanRangeHeaderHint('D01'), /地址余额筛查/);
});

test('明细接口参数:网络白名单 · 窗口日 · 分区 · 页码 / 每页上限', () => {
  const ok = parseD04ItemsQuery({ network: 'ARBITRUM_SEPOLIA', windowDate: '2026-09-01', section: 'doubt' });
  assert.deepEqual(ok, { ok: true, network: 'ARBITRUM_SEPOLIA', windowDate: '2026-09-01', section: 'doubt', page: 1, pageSize: 20 });
  assert.equal(parseD04ItemsQuery({ network: 'BITCOIN', windowDate: '2026-09-01', section: 'doubt' }).ok, false);
  assert.equal(parseD04ItemsQuery({ network: 'TRON', windowDate: '2026-9-1', section: 'doubt' }).ok, false);
  assert.equal(parseD04ItemsQuery({ network: 'TRON', windowDate: '2026-09-01', section: 'all' }).ok, false);
  assert.equal(parseD04ItemsQuery({ network: 'TRON', windowDate: '2026-09-01', section: 'frozen', page: '0' }).ok, false);
  assert.equal(parseD04ItemsQuery({ network: 'TRON', windowDate: '2026-09-01', section: 'frozen', pageSize: String(D04_ITEMS_MAX_PAGE_SIZE + 1) }).ok, false);
  assert.equal(parseD04ItemsQuery({ network: 'TRON', windowDate: '2026-09-01', section: 'frozen', page: '3', pageSize: String(D04_ITEMS_MAX_PAGE_SIZE) }).ok, true);
});

test('覆盖存疑:同一地址 × 代币多次观测只留最新一条,按事实键排序', () => {
  const t = (h: number) => new Date(Date.UTC(2026, 8, 1, h));
  const out = latestObservationPerFact([
    { id: '1', factKey: 'b:c', observedAt: t(1) }, { id: '2', factKey: 'a:c', observedAt: t(1) },
    { id: '3', factKey: 'b:c', observedAt: t(5) }, { id: '4', factKey: 'a:c', observedAt: t(0) },
  ]);
  assert.deepEqual(out.map((r) => r.id), ['2', '3']);
});

test('明细行:金额按代币精度换算(与 formatBaseUnits 同一份),缺字段给 null 不补 0;冻结单去重键前缀与写入处同一拼法', () => {
  const dec = (c: string) => (c === '0xabc' ? 6 : null);
  const d = d04DoubtItemOf({ id: 'o1', factKey: 'k', observedAt: new Date(0), raw: {
    address: '0xAAA', tokenContract: '0xabc', symbol: 'USDC', actualBaseUnits: '11000000', expectedBaseUnits: '10000000', diffBaseUnits: '1000000', readAt: '2030-01-02T12:00:00.000Z',
  } }, dec);
  assert.deepEqual([d.actual, d.expected, d.diff, d.diffBaseUnits], ['11', '10', '1', '1000000']);
  assert.equal(tokenAmountText(-1_500_000n, 6), `-${formatBaseUnits(1_500_000n, 6)}`);
  assert.equal(tokenAmountText(7n, null), '7(最小单位)');
  const empty = d04DoubtItemOf({ id: 'o2', factKey: 'k2', observedAt: new Date(0), raw: {} }, dec);
  assert.deepEqual([empty.address, empty.actual, empty.expected], [null, null, null]);
  const f = d04FrozenItemOf({ id: 'e1', status: 'OPEN', windowDay: '2026-09-01', createdAt: new Date(0), theirsSnapshot: {
    role: 'deposit', address: '0xAAA', tokenContract: '0xabc', symbol: 'USDC', frozenBalanceBaseUnits: '10000000', frozenBalanceUsdCents: '1000',
  } }, dec);
  assert.deepEqual([f.frozenAmount, f.frozenUsdCents, f.role], ['10', '1000', 'deposit']);
  const f0 = d04FrozenItemOf({ id: 'e2', status: 'OPEN', windowDay: null, createdAt: new Date(0), theirsSnapshot: { frozenBalanceBaseUnits: null } }, dec);
  assert.equal(f0.frozenAmount, null, '拿不到余额写 null,不写 0');
  const key = tokenFrozenDedupeKey('ARBITRUM_SEPOLIA', '0xAAA', '0xABC', 'EVM');
  assert.ok(key.startsWith(frozenDedupeKeyPrefix('ARBITRUM_SEPOLIA')));
  assert.ok(!key.startsWith(frozenDedupeKeyPrefix('ARBITRUM')), '尾部冒号:ARBITRUM 不吃进 ARBITRUM_SEPOLIA');
});

test('写入点:TRON / EVM 收尾都把计划摘要写进 recordRun 的 scanPlan;接口取租户只信会话', () => {
  for (const f of ['src/lib/chainEvidence.ts', 'src/lib/chainEvidenceEvm.ts']) {
    const src = readFileSync(f, 'utf8');
    assert.match(src, /scanPlan: planSummary \?\? null,/, `${f} 收尾没写 scanPlan`);
    assert.match(src, /planSummary = scanPlanSummaryOf\(plan, capacity\);/, `${f} 摘要没带容量`);
  }
  const route = readFileSync('src/app/api/admin/reconciliation/crypto/d04-items/route.ts', 'utf8');
  assert.match(route, /adminScope\('recon\.manage', \{ tenantOnly: true \}\)/);
  assert.ok(!/sp\.get\('tenant/.test(route), '接口不许从参数取租户');
});
