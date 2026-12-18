import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { PROVIDER_FIELDS } from '../src/lib/providerIntegrationSpec';
import {
  GAP_WINDOW_DAYS, PROVIDER_GAP_NOTE,
  foldReversalAnomalies, foldVendorGaps, gapWindow, gapWindowLabel,
  providerGapNote, vendorGapVerdict, reversalMetricRows,
  type VendorRoundFact,
} from '../src/lib/providerRoundGapSpec';
import { LOSS_ACCRUAL_TOLERANCE_HOURS } from '../src/lib/lossAccrualSpec';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/**
 * T06 · 「三方整局结算缺口」按厂牌重画,接上补计(战役「三方游戏修复」,
 * PRD `docs/prd/2026-09-15-provider-loss-accrual.md` §3.5,推翻
 * `docs/prd/2026-09-04-growth-audit-fixes.md` §3.4 旧口径)。
 *
 * ── 守卫按落点各钉一条,不合并成 `some` ──────────────────────────────────
 * 八列各自会各自出错(纪律 ②⁷):合并成一条「至少渲染了几列」的话,删掉其中一列照样绿。
 */

const AT = (h: number) => new Date(Date.UTC(2026, 8, 15, 12, 0, 0) - h * 3_600_000);
const NOW = new Date(Date.UTC(2026, 8, 15, 12, 0, 0));
const HOUR = 3_600_000;
const cutoffOf = () => new Date(NOW.getTime() - 24 * HOUR); // 统一按 24h 宽限测(悬单判定小时数默认值)
const sinceOf = (since: Date | null) => () => since;
const veryEarlySince = new Date(0); // 不挡任何局

function fact(p: Partial<VendorRoundFact> & { provider: string }): VendorRoundFact {
  return {
    vendor: null, firstBetAt: AT(48), dueAt: AT(48), netBetCents: 1000n,
    settledSources: new Set(), latePayoutAfterAccrual: false, counterpartyStillOpen: null,
    ...p,
  };
}

// ───────────────────────── 折叠:基本形态 ─────────────────────────

test('explicit 厂牌(elitehubz PRGM):没有结算事件 → 直接算仍缺口,③④⑤⑦⑧恒为 0', () => {
  const rows = foldVendorGaps(
    [fact({ provider: 'elitehubz', vendor: 'PRGM', netBetCents: 2500n })],
    NOW, cutoffOf, sinceOf(veryEarlySince),
  );
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.totalRounds, 1);
  assert.equal(r.stillGap, 1);
  assert.equal(r.gapBetCents, 2500n);
  assert.deepEqual([r.lossAccrued, r.pending, r.preLaunchExpired, r.latePayoutAfterAccrual, r.counterpartyMismatch], [0, 0, 0, 0, 0]);
});

test('explicit 厂牌:有结算事件(realtime)→ 算②实时有结算,不进缺口', () => {
  const rows = foldVendorGaps(
    [fact({ provider: 'elitehubz', vendor: 'PRGM', settledSources: new Set(['realtime']) })],
    NOW, cutoffOf, sinceOf(veryEarlySince),
  );
  assert.equal(rows[0].realtimeSettled, 1);
  assert.equal(rows[0].stillGap, 0);
});

test('payoutOnly 厂牌(JILI):有 lossAccrual 来源 → 算③我方补计,不是①仍缺口', () => {
  const rows = foldVendorGaps(
    [fact({ provider: 'elitehubz', vendor: 'JILI', settledSources: new Set(['lossAccrual']) })],
    NOW, cutoffOf, sinceOf(veryEarlySince),
  );
  assert.equal(rows[0].lossAccrued, 1);
  assert.equal(rows[0].realtimeSettled, 0);
  assert.equal(rows[0].stillGap, 0);
});

test('payoutOnly 厂牌:realtime 与 lossAccrual 都有(迟到重算场景)→ 算②实时有结算(实时优先)', () => {
  const rows = foldVendorGaps(
    [fact({ provider: 'cryptogame', settledSources: new Set(['lossAccrual', 'realtime']) })],
    NOW, cutoffOf, sinceOf(veryEarlySince),
  );
  assert.equal(rows[0].realtimeSettled, 1);
  assert.equal(rows[0].lossAccrued, 0, '有实时/补漏来源就不该算进「我方补计」那一档,即使同时也有 lossAccrual');
});

test('缺失 source 的老事件按 realtime 处理(T06 之前唯一存在的路径)', () => {
  // 用空字符串以外的模拟——数据层对缺失 source 已经归一成 'realtime',这里直接测该值。
  const rows = foldVendorGaps(
    [fact({ provider: 'cryptogame', settledSources: new Set(['realtime']) })],
    NOW, cutoffOf, sinceOf(veryEarlySince),
  );
  assert.equal(rows[0].realtimeSettled, 1);
});

// ───────────────────────── 三档:待补 / 上线前到期 / 仍缺口 ─────────────────────────

test('三档 ①上线前到期:到期时刻早于水位 → preLaunchExpired,不进 stillGap', () => {
  const since = new Date(NOW.getTime() - 10 * HOUR);
  const dueAt = new Date(NOW.getTime() - 20 * HOUR); // 早于水位
  const rows = foldVendorGaps([fact({ provider: 'cryptogame', dueAt })], NOW, cutoffOf, sinceOf(since));
  assert.equal(rows[0].preLaunchExpired, 1);
  assert.equal(rows[0].stillGap, 0);
});

test('三档 ②待补:到期不满补计容忍时长 → pending,不黄', () => {
  const dueAt = new Date(NOW.getTime() - (LOSS_ACCRUAL_TOLERANCE_HOURS * HOUR - 1000)); // 刚到期,还没满容忍时长
  const rows = foldVendorGaps([fact({ provider: 'cryptogame', dueAt })], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.equal(rows[0].pending, 1);
  assert.equal(rows[0].stillGap, 0);
});

test('三档 ③仍缺口:到期超过容忍时长仍无结算事件 → stillGap,黄', () => {
  const dueAt = new Date(NOW.getTime() - (LOSS_ACCRUAL_TOLERANCE_HOURS * HOUR + 1000));
  const rows = foldVendorGaps([fact({ provider: 'cryptogame', dueAt, netBetCents: 777n })], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.equal(rows[0].stillGap, 1);
  assert.equal(rows[0].gapBetCents, 777n);
  assert.equal(rows[0].tone, 'warn');
});

test('没有水位(还没首跑过,sinceOf 返回 null)→ 全部未结算局落仍缺口,不落上线前到期', () => {
  const dueAt = new Date(NOW.getTime() - 2 * HOUR); // 已过容忍时长
  const rows = foldVendorGaps([fact({ provider: 'cryptogame', dueAt })], NOW, cutoffOf, sinceOf(null));
  assert.equal(rows[0].preLaunchExpired, 0, '没有水位就不能判「早于水位」——宁可算缺口也不要误判成已知接受项');
  assert.equal(rows[0].stillGap, 1);
});

// ───────────────────────── ⑦⑧:迟到派彩 / 对方核对 ─────────────────────────

test('⑦ 补计后迟到派彩:只在 lossAccrual 来源的局里计,且必须真的标了 latePayoutAfterAccrual', () => {
  const rows = foldVendorGaps([
    fact({ provider: 'cryptogame', settledSources: new Set(['lossAccrual']), latePayoutAfterAccrual: true }),
    fact({ provider: 'cryptogame', settledSources: new Set(['lossAccrual']), latePayoutAfterAccrual: false }),
  ], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.equal(rows[0].lossAccrued, 2);
  assert.equal(rows[0].latePayoutAfterAccrual, 1, '两局都补计过,只有一局标了迟到派彩');
});

test('⑧ 对方仍非完结:只在 lossAccrual 来源且 counterpartyStillOpen===true 时计', () => {
  const rows = foldVendorGaps([
    fact({ provider: 'elitehubz', vendor: 'JILI', settledSources: new Set(['lossAccrual']), counterpartyStillOpen: true }),
    fact({ provider: 'elitehubz', vendor: 'JILI', settledSources: new Set(['lossAccrual']), counterpartyStillOpen: false }),
    fact({ provider: 'elitehubz', vendor: 'JILI', settledSources: new Set(['lossAccrual']), counterpartyStillOpen: null }),
  ], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.equal(rows[0].lossAccrued, 3);
  assert.equal(rows[0].counterpartyMismatch, 1, '只有 counterpartyStillOpen===true 那一局算核对不上');
});

// ───────────────────────── 折叠单位:供应商 + 厂牌 ─────────────────────────

test('折叠单位是 (provider, vendor):同供应商不同厂牌各占一行,不合并', () => {
  const rows = foldVendorGaps([
    fact({ provider: 'elitehubz', vendor: 'JILI', netBetCents: 100n }),
    fact({ provider: 'elitehubz', vendor: 'JDB', netBetCents: 200n }),
    fact({ provider: 'elitehubz', vendor: 'PRGM', netBetCents: 300n, settledSources: new Set(['realtime']) }),
  ], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.equal(rows.length, 3, '三个厂牌必须各占一行——合并会让一家正常一家不正常互相稀释');
  assert.equal(new Set(rows.map((r) => r.vendor)).size, 3);
});

test('cryptogame 没有厂牌这一层,vendor 恒 null,单独一行', () => {
  const rows = foldVendorGaps([fact({ provider: 'cryptogame', vendor: null })], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.equal(rows[0].vendor, null);
});

test('零缺口的厂牌也要出现在表里(否则分不出「这家没问题」和「这家没数据」)', () => {
  const rows = foldVendorGaps(
    [fact({ provider: 'elitehubz', vendor: 'JILI', settledSources: new Set(['realtime']) })],
    NOW, cutoffOf, sinceOf(veryEarlySince),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].stillGap, 0);
  assert.equal(rows[0].tone, 'ok');
});

// ───────────────────────── 宽限期与净下注 ─────────────────────────

test('还在宽限期内的局既不进任何档,也不进总局数', () => {
  const rows = foldVendorGaps([fact({ provider: 'cryptogame', firstBetAt: AT(1) })], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.deepEqual(rows, []);
});

test('净下注 ≤ 0(整局撤销)不进任何档', () => {
  const rows = foldVendorGaps([fact({ provider: 'cryptogame', netBetCents: 0n })], NOW, cutoffOf, sinceOf(veryEarlySince));
  assert.deepEqual(rows, []);
});

// ───────────────────────── 判定与机理说明 ─────────────────────────

test('vendorGapVerdict:仍缺口 = 0 恒绿;payoutOnly 与 explicit 的黄灯处置文案不同', () => {
  assert.equal(vendorGapVerdict('cryptogame', null, 0, 'payoutOnly').tone, 'ok');
  const po = vendorGapVerdict('elitehubz', 'JILI', 3, 'payoutOnly');
  assert.equal(po.tone, 'warn');
  assert.match(po.disposition, /补计任务/);
  const ex = vendorGapVerdict('elitehubz', 'PRGM', 2, 'explicit');
  assert.equal(ex.tone, 'warn');
  assert.match(ex.disposition, /供应商核对/);
});

test('供应商登记表:接入面登记过的每一家都必须写清它的整局结算机理', () => {
  const keys = Object.keys(PROVIDER_FIELDS);
  assert.ok(keys.length >= 2, `前置断言:接入面注册表塌了(只剩 ${keys.length} 家),下面的枚举等于没扫`);
  for (const k of keys) {
    assert.ok(PROVIDER_GAP_NOTE[k], `供应商 ${k} 没在 PROVIDER_GAP_NOTE 登记机理 —— 那一行的数没法解读`);
  }
  assert.notEqual(providerGapNote('cryptogame'), providerGapNote('elitehubz'));
});

test('窗口:7 天,界面文案由同一处产出', () => {
  const w = gapWindow(NOW);
  assert.equal((NOW.getTime() - w.from.getTime()) / 86_400_000, GAP_WINDOW_DAYS);
  assert.match(gapWindowLabel(), new RegExp(`最近 ${GAP_WINDOW_DAYS} 天`));
});

// ─────────────────────── D-5 迟到回滚的三个数(口径未变,原样保留)───────────────────────

test('D-5 三个数各自累加,不互相污染', () => {
  const t = foldReversalAnomalies([
    { effectFailures: 1, rebateLegacySkipped: 0, rebateLateAfterDailySettle: 2, referralLateAfterDailySettle: 1 },
    { effectFailures: 0, rebateLegacySkipped: 3, rebateLateAfterDailySettle: 5, referralLateAfterDailySettle: 0 },
  ]);
  assert.deepEqual(t, { events: 2, effectFailures: 1, rebateLegacySkipped: 3, rebateLateAfterDailySettle: 7, referralLateAfterDailySettle: 1 });
});

test('D-5 三个数各自成行,不合并成一个「异常数」', () => {
  const rows = reversalMetricRows(foldReversalAnomalies([
    { effectFailures: 0, rebateLegacySkipped: 0, rebateLateAfterDailySettle: 4, referralLateAfterDailySettle: 0 },
  ]));
  // 2026-09-17 加第四行:推广佣金按天结算后到的退款(PO 5A 不追)。与返水那一行各记各的。
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.key).sort(), ['effectFailures', 'rebateLateAfterDailySettle', 'rebateLegacySkipped', 'referralLateAfterDailySettle']);
});

test('D-5 接受项永远不画成黄的', () => {
  for (const value of [0, 4, 4000]) {
    const rows = reversalMetricRows({ events: 1, effectFailures: 0, rebateLegacySkipped: 0, rebateLateAfterDailySettle: value, referralLateAfterDailySettle: value });
    assert.equal(rows.find((r) => r.key === 'rebateLateAfterDailySettle')!.tone, 'accepted');
    assert.equal(rows.find((r) => r.key === 'referralLateAfterDailySettle')!.tone, 'accepted', '推广那一行也是接受项');
  }
});

// ───────────────────────── 渲染:不许出现 markdown 字面量 ─────────────────────────

test('渲染:出现在页面上的每一句话都不许带 markdown', () => {
  const shown: string[] = [
    gapWindowLabel(),
    ...Object.keys(PROVIDER_GAP_NOTE).map(providerGapNote),
    providerGapNote('从没登记过的新供应商'),
    ...[0, 3].flatMap((n) => (['payoutOnly', 'explicit'] as const).flatMap((s) => {
      const v = vendorGapVerdict('x', null, n, s);
      return [v.verdict, v.disposition];
    })),
    ...reversalMetricRows({ events: 1, effectFailures: 1, rebateLegacySkipped: 1, rebateLateAfterDailySettle: 1, referralLateAfterDailySettle: 1 })
      .flatMap((r) => [r.label, r.verdict, r.disposition, r.note]),
  ];
  assert.ok(shown.length >= 15, `前置断言:只收集到 ${shown.length} 句话,说明这条守卫的取样面塌了`);
  for (const line of shown) {
    assert.doesNotMatch(line, /\*\*/, `这句话会原样进 antd <Text>:${line}`);
    assert.doesNotMatch(line, /`/, `同上,反引号也不会被渲染成代码:${line}`);
  }
});

// ─────────────────── 接线:纯函数写对了、接错地方,故障形态一模一样 ───────────────────

test('接线 ①(缺口面):服务状况页真的按厂牌逐行渲染缺口表,八列都在', () => {
  const src = read('src/app/admin/services/ServicesClient.tsx');
  const region = regionFrom(src, "title=\"三方整局结算缺口 · 按厂牌 · 返佣覆盖\"", '</Card>', '接线①:缺口卡片');
  assert.match(region, /dataSource=\{gaps\?\.vendors \?\? \[\]\}/, '缺口表必须喂 vendors 数组(逐厂牌一行),不是一个合计数');
  assert.match(region, /columns=\{gapCols\}/);
  const cols = regionFrom(src, 'const gapCols: ColumnsType<GapVendorRow>', '];', '接线①:缺口表列定义');
  for (const t of ['供应商 · 厂牌', '总局数', '实时有结算', '我方补计', '待补', '上线前到期', '仍缺口', '补计后迟到派彩', '对方仍非完结', '判定']) {
    assert.ok(cols.includes(t), `缺口表少了「${t}」这一列`);
  }
});

test('接线 ②(迟到回滚面):服务状况页真的把三个数逐行渲染', () => {
  const src = read('src/app/admin/services/ServicesClient.tsx');
  const region = regionFrom(src, "title=\"冲正里没追回的量 · 只留痕\"", '</Card>', '接线②:迟到回滚卡片');
  assert.match(region, /dataSource=\{gaps\?\.reversal \?\? \[\]\}/);
  assert.match(region, /columns=\{reversalCols\}/);
});

test('接线 ③:两张表的判定文案来自 spec,页面不许自己重算语气', () => {
  const src = read('src/app/admin/services/ServicesClient.tsx');
  assert.match(src, /const toneColor: Record<MetricTone, string>/);
  assert.match(src, /dataIndex: 'verdict'/);
  assert.match(src, /dataIndex: 'disposition'/);
  const route = read('src/app/api/admin/services/gaps/route.ts');
  assert.match(route, /vendorGapVerdict\(v\.provider, v\.vendor, v\.stillGap, settlementSignalOf\(v\.provider, v\.vendor\)\)/,
    '缺口行的判定必须走 spec,别在路由里再写一遍');
});

test('接线 ④:缺口面不挂在 15 秒轮询上', () => {
  const src = read('src/app/admin/services/ServicesClient.tsx');
  const poll = regionFrom(src, 'const id = setInterval(load, 15000)', ';', '接线④:轮询那一行');
  assert.doesNotMatch(poll, /loadGaps/, '轮询里出现 loadGaps = 每 15 秒一轮全窗口扫描');
  assert.match(src, /onClick=\{\(\) => \{ load\(\); loadGaps\(\); \}\}/);
});

test('过期文案已删:页面上不再出现「只量出来 / 不会自动补」的旧口径字样', () => {
  const src = read('src/app/admin/services/ServicesClient.tsx');
  assert.doesNotMatch(src, /本面板不会自动补/, 'T06 起本面板已经接上补计,不再是「只量出来」');
});

// ─────────────────────────── 隔离 / 规模 / 非目标 ───────────────────────────

test('隔离:取数层每条查询都带租户作用域,且租户清单从会话推(不从请求取)', () => {
  const src = read('src/lib/providerRoundGap.ts');
  const rounds = regionFrom(src, 'async function roundFactsOf', '\n}\n', '隔离:局侧查询');
  assert.match(rounds, /WHERE t\."tenantId" = \$\{tenantId\}/);
  const settled = regionFrom(src, 'async function settledEventsOf', '\n}\n', '隔离:事件侧查询');
  assert.match(settled, /WHERE e\."tenantId" = \$\{tenantId\}/);
  const anomaly = regionFrom(src, 'async function anomalyFactsOf', '\n}\n', '隔离:冲正留痕查询');
  assert.match(anomaly, /where: \{ tenantId,/);

  const route = read('src/app/api/admin/services/gaps/route.ts');
  assert.match(route, /adminScope\('dashboard\.view'\)/);
  assert.match(route, /isPlatform\s*\?/);
  assert.match(route, /\[operator\.tenantId!\]/);
  assert.doesNotMatch(route, /req\.|searchParams|body/, '租户不许从请求里取');
});

test('规模:两侧查询都带时间窗,且都有上限;越界时不出数而不是出半截数', () => {
  const src = read('src/lib/providerRoundGap.ts');
  assert.match(src, /t\."createdAt" >= \$\{from\}/, '局侧必须带时间窗');
  assert.match(src, /e\."occurredAt" >= \$\{from\}/, '事件侧必须带时间窗');
  assert.match(src, /LIMIT \$\{GAP_ROUND_CAP \+ 1\}/);
  assert.match(src, /LIMIT \$\{GAP_SETTLED_CAP \+ 1\}/);
  assert.match(src, /vendors: overflow \? \[\] :/);
  assert.match(src, /reversal: overflow \? \[\] :/);
  assert.match(src, /GAP_ROUND_CAP` = /);
});

test('规模:取数层依赖的两条索引在 schema 里真的存在(写在注释里的索引不算数)', () => {
  const schema = read('prisma/schema.prisma');
  const pt = regionFrom(schema, 'model ProviderTransaction {', '\n}\n', '规模:ProviderTransaction 模型');
  assert.match(pt, /@@index\(\[tenantId, createdAt\]\)/);
  const ae = regionFrom(schema, 'model AnalyticsEvent {', '\n}\n', '规模:AnalyticsEvent 模型');
  assert.match(ae, /@@index\(\[tenantId, type, occurredAt\]\)/);
});

test('只读:面板本身不许自己补计提、不写任何东西(补计的写入在 lossAccrual.ts,不在这两个文件里)', () => {
  for (const f of ['src/lib/providerRoundGap.ts', 'src/lib/providerRoundGapSpec.ts']) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(src, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/,
      `${f}:缺口面板只读——补计的写入收在 lossAccrual.ts,别在这两个文件里重来一遍`);
    assert.doesNotMatch(src, /\$executeRaw/, `${f}:只读面板不许出现写语句`);
    assert.doesNotMatch(src, /AnalyticsEvents\./, `${f}:只读面板不发事件`);
  }
});
