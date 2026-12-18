import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  autoMarginBps, marginOf, maxRebateBps, effectiveCoefBps,
  allMembersExcluded, rebateOverMargin, marginSummary, sanitizeVenueMargins, marginPctText, marginOverText,
} from '../src/lib/venueMarginSpec';
import { removeVenueKeys, venueKeyedEntries } from '../src/lib/venueKeyedConfig';
import { venueRowCoefBps, normalizeCoefMap } from '../src/lib/turnoverCoef';
import { regionFrom } from './sliceAt';

// 场馆利润空间(PRD `docs/prd/2026-09-17-venue-margin.md`,ADR-52,推广返佣改造第 2 项)。
//
// 两类断言:
//  ① **判定口径喂真实配置形状跑**(纪律 ②ˣ,不 grep 源码)—— 自动值 / 未填 / 填 0 · 矩阵只看当前等级 ·
//     系数跳过被排除的游戏 · 整数乘积比较 · 两条汇总口径 · 接口丢自动行的键;
//  ② **接线按落点逐处各钉一条**(纪律 ②⁷)—— 接口 · 页面服务端 · 客户端判定 / 提交 / 两张表各一列 / 两条汇总。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const code = (s: string) => s
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const edge = (m: Record<string, number>) => (c: string) => m[c];

// ── ① 判定口径 ──────────────────────────────────────────────────────────────

test('自动值:成员全是自研 → 取最小庄家优势;说不清 / 空 / 混着没有优势的 → 不自动', () => {
  const e = edge({ dice: 100, limbo: 150 });
  assert.equal(autoMarginBps(['dice', 'limbo'], e), 100);
  assert.equal(autoMarginBps(['limbo'], e), 150);
  assert.equal(autoMarginBps(null, e), null, '成员列不清(三方厂商行 / 自建分类行)不许自动取值');
  assert.equal(autoMarginBps([], e), null, '空场馆按「其余」处理,要运营填');
  assert.equal(autoMarginBps(['dice', 'hk6'], e), null, '混着六合彩(没有庄家优势常量)不许自动取值');
  assert.equal(autoMarginBps(['dice', 'pg:fortune'], e), null, '混着三方游戏不许自动取值');
});

test('利润空间来源:自动压过残留存值 · 填 0 是真值 · 留空与乱码都算未填', () => {
  const block = { venueMarginBps: { a: 340, z: 0, bad: 3.4 as number, big: 20000 } };
  assert.deepEqual(marginOf(block, 'a', 100), { kind: 'auto', bps: 100 }, '场馆构成变成全自研后,残留的 340 不许生效');
  assert.deepEqual(marginOf(block, 'a', null), { kind: 'set', bps: 340 });
  assert.deepEqual(marginOf(block, 'z', null), { kind: 'set', bps: 0 }, '填 0 就是 0,不许当成未填');
  assert.deepEqual(marginOf(block, 'none', null), { kind: 'unset' });
  assert.deepEqual(marginOf(block, 'bad', null), { kind: 'unset' }, '小数(绕过接口的写入)当未填');
  assert.deepEqual(marginOf(block, 'big', null), { kind: 'unset' }, '越界当未填');
});

test('安全比例已删(2026-09-17 PO 定「甲」):配置键、接口、页面输入框都不许回来;存量键保存时清掉', () => {
  const block = code(read('src/lib/rebateVenueSpec.ts'));
  assert.doesNotMatch(block, /marginSafetyBps/, '返水配置类型 / 键清单里还有安全比例');
  const route = code(read('src/app/api/admin/tenant/route.ts'));
  assert.doesNotMatch(route, /marginSafetyBps: z\./, '接口 zod 还收安全比例');
  assert.match(route, /delete rb\.marginSafetyBps;/, '存量配置里的安全比例键没在保存时清掉');
  const client = code(read(CLIENT));
  assert.doesNotMatch(client, /safetyPct|marginSafetyBps|安全比例/, '返水规则页还有安全比例的输入或提交');
  assert.doesNotMatch(code(read('src/app/admin/referrals/ReferralSettingsForm.tsx')), /safetyBps|安全比例/, '返佣设置页还在用安全比例');
});

test('返水最高档:矩阵只看当前 VIP 等级(已删等级的旧值不算)· 阶梯取最高一档 · 没定价 = 0', () => {
  const matrixRow = { '0': 50, '1': 120, '9': 900 };
  assert.equal(maxRebateBps({ pricing: 'matrix', matrixRow }, [0, 1]), 120, '等级 9 已从等级表删掉,不许因它误报');
  assert.equal(maxRebateBps({ pricing: 'matrix', matrixRow }, [0, 1, 9]), 900);
  assert.equal(maxRebateBps({ pricing: 'tiered', tierRow: [{ bps: 30 }, { bps: 80 }, { bps: 60 }] }, [0]), 80);
  assert.equal(maxRebateBps({ pricing: 'matrix' }, [0, 1]), 0);
  assert.equal(maxRebateBps({ pricing: 'tiered', tierRow: [] }, [0]), 0);
});

test('有效系数:行价与行内例外取最大,**跳过被返水排除的游戏**', () => {
  const ex = [{ gameCode: 'g1', bps: 10000 }, { gameCode: 'g2', bps: 8000 }];
  assert.equal(effectiveCoefBps(5000, ex, () => false), 10000);
  assert.equal(effectiveCoefBps(5000, ex, (c) => c === 'g1'), 8000, '被排除的 g1 不参与取最大');
  assert.equal(effectiveCoefBps(5000, ex, () => true), 5000);
});

test('行价:没配 = 100%,配了读配置(复用系数模块的容错)', () => {
  const map = normalizeCoefMap({ byVenue: { half: 5000, junk: 'x' }, byGame: {} });
  assert.equal(venueRowCoefBps(map, 'half'), 5000);
  assert.equal(venueRowCoefBps(map, 'none'), 10000);
  assert.equal(venueRowCoefBps(map, 'junk'), 10000, '乱码当没配');
});

test('成员全部被排除才不判;成员列不清时照判(偏严)', () => {
  assert.equal(allMembersExcluded(['a', 'b'], () => true), true);
  assert.equal(allMembersExcluded(['a', 'b'], (c) => c === 'a'), false);
  assert.equal(allMembersExcluded(null, () => true), false);
  assert.equal(allMembersExcluded([], () => true), false);
});

test('超额:直接和利润空间比 · 推广比例一起算 · 系数减半不再超 · 未填不判 · 填 0 有返水就超 · 擦边值不被取整抹掉', () => {
  const set = (bps: number) => ({ kind: 'set' as const, bps });
  const over = rebateOverMargin({ maxRebateBps: 120, coefBps: 10000, margin: set(100) });
  assert.deepEqual(over, { perStakeBps: 120, referralPerStakeBps: 0, marginBps: 100, over: true }, '返水 1.2% × 100% > 利润空间 1% 应判超额');
  // 推广比例一起算(PRD 2026-09-17-referral-turnover-commission §3.6):返水 0.5% + 推广每 $10,000 返 $60(0.6%)
  // = 1.1% > 1%;只算返水的话 0.5% 不超。单位对齐:推广每万返的分 = 基点 × 100。
  const withRef = rebateOverMargin({ maxRebateBps: 50, coefBps: 10000, margin: set(100), referralPerWan: 6000 });
  assert.deepEqual(withRef, { perStakeBps: 50, referralPerStakeBps: 60, marginBps: 100, over: true }, '推广比例没算进超额判定');
  assert.equal(rebateOverMargin({ maxRebateBps: 50, coefBps: 10000, margin: set(100), referralPerWan: 5000 })?.over, false, '恰好等于利润空间不算超');
  assert.equal(rebateOverMargin({ maxRebateBps: 50, coefBps: 10000, margin: set(100), referralPerWan: 5001 })?.over, true, '擦边值不许被取整抹掉');
  assert.equal(rebateOverMargin({ maxRebateBps: 80, coefBps: 10000, margin: set(100) })?.over, false,
    '0.8% 没超过利润空间 1% —— 按旧的「× 70% 安全比例」会判超,现在不许');
  assert.equal(marginOverText(withRef!), '返水最高 0.50% + 推广合计 0.60% 超过利润空间');
  assert.equal(marginOverText(over!), '返水最高 1.20% 超过利润空间');
  assert.doesNotMatch(marginOverText(over!), /上限/, '标签不许再出现「上限」');
  assert.equal(rebateOverMargin({ maxRebateBps: 120, coefBps: 5000, margin: set(100) })?.over, false,
    '系数没乘进去:系数 50% 时每 $1 注额只返 0.6%,不该判超额');
  assert.equal(rebateOverMargin({ maxRebateBps: 999, coefBps: 10000, margin: { kind: 'unset' } }), null,
    '未填利润空间的行不许判超额');
  assert.equal(rebateOverMargin({ maxRebateBps: 1, coefBps: 10000, margin: set(0) })?.over, true,
    '填 0 的场馆有任何返水都应判超额');
  assert.equal(rebateOverMargin({ maxRebateBps: 0, coefBps: 10000, margin: set(0) })?.over, false);
  // 返水 201 × 系数 5000 = 每 $1 注额 1.005 ‱:取整后是 100 ‱,与利润空间 100 ‱ 相等,但确实超了。
  assert.equal(rebateOverMargin({ maxRebateBps: 201, coefBps: 5000, margin: set(100) })?.over, true,
    '擦边超额被取整抹掉了:比较必须用整数乘积,不能先各自取整');
  assert.equal(rebateOverMargin({ maxRebateBps: 101, coefBps: 10000, margin: { kind: 'auto', bps: 100 } })?.over, true,
    '自动行(自研场馆)返水超过庄家优势也必须判超额');
});

test('两条汇总:未填不计禁用行与自动行;超额只不计禁用行(含自动行)', () => {
  const rows = [
    { enabled: true, source: { kind: 'unset' as const }, over: false },
    { enabled: false, source: { kind: 'unset' as const }, over: false },
    { enabled: true, source: { kind: 'auto' as const, bps: 100 }, over: true },
    { enabled: true, source: { kind: 'set' as const, bps: 50 }, over: true },
    { enabled: false, source: { kind: 'set' as const, bps: 50 }, over: true },
  ];
  assert.deepEqual(marginSummary(rows), { unset: 1, over: 2 },
    '汇总口径错:未填应只数启用中的非自动行(1),超额应数启用中的全部红标行、含自动行(2)');
});

test('接口侧:自动行的键丢掉不拒绝 · 非自动行越界 / 小数列进 invalid · 其余原样保留', () => {
  const r = sanitizeVenueMargins({ auto1: 999, a: 340, z: 0, bad: 3.4, big: 10001, neg: -1 }, new Set(['auto1']));
  assert.deepEqual(r.kept, { a: 340, z: 0 }, '保留的利润空间不对:自动行要丢、越界要挑出、0 要保留');
  assert.deepEqual(r.dropped, [{ venueKey: 'auto1', value: 999 }], '自动行的键没被丢掉(或丢错了)');
  assert.deepEqual([...r.invalid].sort(), ['bad', 'big', 'neg'], '越界 / 小数的值没被挑出来拒绝');
});

test('按场馆记价的清单:删场馆时利润空间这一格被清掉', () => {
  const cfg = { rebate: { venueMarginBps: { gone: 340, keep: 200 }, matrix: {} } } as Record<string, unknown>;
  assert.ok(venueKeyedEntries(cfg).some((e) => e.path === 'rebate.venueMarginBps.gone'), '新块没进 VENUE_KEYED_BLOCKS');
  const n = removeVenueKeys(cfg, (k) => k === 'gone');
  assert.equal(n, 1, '删场馆时利润空间这一格没被清掉');
  assert.deepEqual((cfg.rebate as { venueMarginBps: Record<string, number> }).venueMarginBps, { keep: 200 },
    '删场馆清错了利润空间的键');
});

// ── ② 接线(逐落点)────────────────────────────────────────────────────────

const ROUTE = 'src/app/api/admin/tenant/route.ts';
const PAGE = 'src/app/admin/rebate-rules/page.tsx';
const CLIENT = 'src/app/admin/rebate-rules/RebateRulesClient.tsx';

test('接线 · 接口:合并前调 sanitizeVenueMargins,自动行键换成 kept', () => {
  const src = code(read(ROUTE));
  const put = regionFrom(src, 'export async function PUT', 'const updated = await updateTenantConfig', '利润空间 · PUT 合并前');
  assert.match(put, /sanitizeVenueMargins\(d\.rebate\.venueMarginBps, autoKeys\)/, '接口没调纯层判定利润空间');
  assert.match(put, /d\.rebate\.venueMarginBps = kept;/, '自动行的键没被丢掉(kept 没写回)');
  assert.match(put, /autoKeys = new Set\(Object\.entries\(facts\)\.filter\(\(\[, f\]\) => f\.autoBps !== null\)/, '自动行集合不是按取数料的 autoBps 判的');
});

test('接线 · 接口:非自动行越界 → 业务拒绝并说出行名', () => {
  const src = code(read(ROUTE));
  assert.match(src, /class VenueMarginRangeError extends DomainError \{\}/, '越界拒绝没继承 DomainError(会变成 500)');
  const put = regionFrom(src, 'export async function PUT', 'const updated = await updateTenantConfig', '利润空间 · 越界拒绝');
  assert.match(put, /if \(invalid\.length > 0\) \{\s*throw new VenueMarginRangeError\(`[^`]*\$\{invalid\.map\(venueName\)\.join\('、'\)\}`\)/, '越界拒绝没说出行名');
});

test('接线 · 接口:被丢掉的自动行值单写一条审计', () => {
  const src = code(read(ROUTE));
  const audit = regionFrom(src, 'await writeAudit({', 'return jsonOk(', '利润空间 · 审计');
  assert.match(audit, /if \(droppedAutoMargins\.length > 0\) \{\s*await writeAudit\(\{[\s\S]*?action: 'tenant\.venue_margin\.dropped_auto'[\s\S]*?droppedAutoMargins,/,
    '丢掉的自动行值没进审计');
});

test('接线 · 页面服务端:首屏算取数料并传给客户端', () => {
  const src = code(read(PAGE));
  assert.match(src, /const marginFacts = await venueMarginFacts\(tenantId, venues, tenant\.config\);/);
  assert.match(src, /marginFacts=\{marginFacts\}/, '取数料没传给客户端');
});

test('接线 · 客户端:每行判定调纯层(不在页面里自己算)', () => {
  const src = code(read(CLIENT));
  const block = regionFrom(src, 'const marginRows = useMemo(', 'const marginCounts = useMemo(', '利润空间 · 逐行判定');
  assert.match(block, /marginOf\(\{ venueMarginBps: formMarginBps \}, v\.key, f\?\.autoBps \?\? null\)/);
  assert.match(block, /effectiveCoefBps\(/);
  assert.match(block, /allMembersExcluded\(/);
  // 2026-09-17:推广各级合计一起喂进同一个判定(两页同一个函数,PRD 2026-09-17-referral-turnover-commission §3.6)。
  assert.match(block, /rebateOverMargin\(\{ maxRebateBps: maxBps, coefBps, margin: source, referralPerWan: referralRateSumFor\(referralRates, v\.key, v\.categoryKey\) \}\)/);
  assert.match(block, /maxRebateBps\(\{\s*pricing: 'matrix'[\s\S]*?\}, levelNums\)/, '矩阵最高档没按当前等级(levelNums)取');
});

test('接线 · 客户端:保存时提交利润空间', () => {
  const src = code(read(CLIENT));
  const save = regionFrom(src, 'async function save()', 'function addPicked()', '利润空间 · 保存');
  assert.match(save, /venueMarginBps: formMarginBps,/, '保存没提交利润空间');
});

test('接线 · 客户端:矩阵表有「利润空间」列,scroll.x 加上它', () => {
  const src = code(read(CLIENT));
  const cols = regionFrom(src, 'const matrixColumns = [', 'const tierColumns = [', '利润空间 · 矩阵列');
  assert.match(cols, /title: '利润空间', key: 'margin', width: W\.margin,[\s\S]*?marginCell\(r\)/, '矩阵表缺利润空间列');
  assert.match(src, /const matrixScrollX = [^;]*W\.margin/, '矩阵表 scroll.x 没加利润空间列宽');
});

test('接线 · 客户端:阶梯表有「利润空间」列,scroll.x 加上它', () => {
  const src = code(read(CLIENT));
  const cols = regionFrom(src, 'const tierColumns = [', 'const empty = (', '利润空间 · 阶梯列');
  assert.match(cols, /title: '利润空间', key: 'margin', width: W\.margin,[\s\S]*?marginCell\(r\)/, '阶梯表缺利润空间列');
  assert.match(src, /const tierScrollX = [^;]*W\.margin/, '阶梯表 scroll.x 没加利润空间列宽');
});

test('接线 · 客户端:「未填」汇总读纯层计数', () => {
  const src = code(read(CLIENT));
  assert.match(src, /\{marginCounts\.unset > 0 && \(\s*<Alert[\s\S]*?\$\{marginCounts\.unset\} 个场馆未填利润空间/, '未填汇总没读 marginSummary 的计数');
});

test('接线 · 客户端:「超额」汇总读纯层计数', () => {
  const src = code(read(CLIENT));
  assert.match(src, /\{marginCounts\.over > 0 && \(\s*<Alert[\s\S]*?\$\{marginCounts\.over\} 个场馆的返水与推广佣金合计超过利润空间\(下表红色标记\)/, '超额汇总没读 marginSummary 的计数');
  assert.match(src, /const marginCounts = useMemo\(\(\) => marginSummary\(/);
});
