import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  planVenueCleanup, planDigestSource, promoRuleRefusals,
  type PlanVenueRow, type TenantPlanInput, type PlanGame,
} from '../src/lib/categoryDeletePlanSpec';
import { VENUE_KEYED_BLOCKS, venueKeyedEntries, removeVenueKeys } from '../src/lib/venueKeyedConfig';
import type { GameVenueFacts } from '../src/lib/venueSpec';
import { regionFrom, fnBody } from './sliceAt';

// 删一级分类 / 删自建二级时场馆行与配置的处理口径
// (PRD `docs/prd/2026-09-14-category-delete-venue-cleanup.md` §3.2–§3.6)。
// 行为断言喂真实数据形状进纯层跑;最后几条钉接线(两个删除接口必须带指纹走事务执行)。

const read = (f: string) => readFileSync(f, 'utf8');

const facts = (gameCode: string, categoryKey?: string, vendorKey?: string, sub?: [string, string]): GameVenueFacts =>
  ({ gameCode, categoryKey, vendorKey, subCategoryId: sub?.[0], subCategoryParentKey: sub?.[1] });

const row = (p: Partial<PlanVenueRow> & Pick<PlanVenueRow, 'key' | 'categoryKey' | 'rule'>): PlanVenueRow => ({
  id: `id:${p.key}`, name: p.key, enabled: true, autoManaged: false, sortOrder: 10,
  vendorKey: null, subCategoryId: null, gameCode: null, gameCodes: [], ...p,
});

const game = (code: string, kind: PlanGame['kind'], before: GameVenueFacts, after: GameVenueFacts): PlanGame =>
  ({ code, name: `名:${code}`, kind, before, after });

const input = (over: Partial<TenantPlanInput>): TenantPlanInput => ({
  tenantId: 't1', tenantLabel: '租户一',
  target: { kind: 'category', categoryKey: 't_x', subCategoryIds: [] },
  venues: [], games: [], config: {}, levels: [0, 1], promoRules: [],
  vendorLabels: new Map([['cg', 'CryptoGame'], ['jili', 'JILI']]),
  categoryLabels: new Map([['cryptoindex', '加密指数'], ['egame', '电子']]),
  ...over,
});

// ── 共用清单 ──────────────────────────────────────────────────────────────

test('按场馆 key 记价的清单:七块,含 turnoverCoef.byVenue(同步那份原来漏的就是它)', () => {
  const paths = VENUE_KEYED_BLOCKS.map(([a, b]) => `${a}.${b}`);
  // 2026-09-17 加第六块 `rebate.venueMarginBps`(场馆利润空间,PRD 2026-09-17-venue-margin):
  // 它也按场馆 key 记,删场馆 / 删分类时要一起清。清单变了就改这里的期望 —— 这条钉的是「每一块都在」,
  // 删掉任何一块照样红。
  // 2026-09-17 加第七块 `loyalty.referralRateByVenue`(推广比例的场馆单独行,PRD 2026-09-17-referral-turnover-commission §3.1)。
  assert.deepEqual(paths, ['rebate.matrix', 'rebate.tiers', 'rebate.settleMode', 'rebate.venueMarginBps', 'loyalty.referralRateByVenue', 'wager.byVenue', 'turnoverCoef.byVenue']);
});

test('清单只动场馆 key 的块:排除名单、逐游戏例外、系数旧平表一个都不碰', () => {
  const cfg = {
    rebate: { matrix: { a: { 0: 1 } }, excluded: ['a'], dailyCapByLevel: [1, 2] },
    wager: { byVenue: { a: 5000 }, excluded: ['a'] },
    turnoverCoef: { byVenue: { a: 5000 }, byGame: { a: 0 } },
  };
  assert.deepEqual(venueKeyedEntries(cfg).map((e) => e.path).sort(),
    ['rebate.matrix.a', 'turnoverCoef.byVenue.a', 'wager.byVenue.a']);
  const n = removeVenueKeys(cfg as Record<string, unknown>, (k) => k === 'a');
  assert.equal(n, 3);
  assert.deepEqual(cfg.rebate.excluded, ['a']);
  assert.deepEqual(cfg.wager.excluded, ['a']);
  assert.deepEqual(cfg.turnoverCoef.byGame, { a: 0 });
  // 旧平表(值全是数字、没有 byVenue 子键):键是游戏码,不收
  assert.deepEqual(venueKeyedEntries({ turnoverCoef: { a: 5000 } }), []);
});

// ── 删一级 ────────────────────────────────────────────────────────────────

const PRICED_BOTH = {
  rebate: {
    matrix: { 'v:cg:t_x': { 0: 100, 1: 200 }, 'v:cg:cryptoindex': { 0: 100, 1: 200 } },
    settleMode: { 'v:cg:t_x': 'realtime', 'v:cg:cryptoindex': 'realtime' },
  },
  turnoverCoef: { byVenue: { 'v:cg:t_x': 8000, 'v:cg:cryptoindex': 8000 }, byGame: {} },
};

test('删一级:自动厂商行删、按行记的价清掉;回落行已在且同价 → 换场馆但「价不变」', () => {
  const plan = planVenueCleanup(input({
    venues: [
      row({ key: 'v:cg:t_x', categoryKey: 't_x', rule: 'vendor', vendorKey: 'cg', autoManaged: true }),
      row({ key: 'v:cg:cryptoindex', categoryKey: 'cryptoindex', rule: 'vendor', vendorKey: 'cg', autoManaged: true }),
    ],
    games: [game('cg:a', 'provider', facts('cg:a', 't_x', 'cg'), facts('cg:a', 'cryptoindex', 'cg'))],
    config: PRICED_BOTH,
  }));
  assert.deepEqual(plan.deleteRows.map((r) => r.key), ['v:cg:t_x']);
  assert.deepEqual(plan.createRows, []);
  assert.deepEqual(plan.refusals, []);
  assert.deepEqual(plan.configKeys.map((k) => k.path),
    ['rebate.matrix.v:cg:t_x', 'rebate.settleMode.v:cg:t_x', 'turnoverCoef.byVenue.v:cg:t_x']);
  assert.equal(plan.moves.length, 1);
  assert.equal(plan.moves[0].from?.key, 'v:cg:t_x');
  assert.equal(plan.moves[0].to?.key, 'v:cg:cryptoindex');
  assert.equal(plan.moves[0].to?.created, false);
  assert.equal(plan.moves[0].priceChanged, false);
});

test('删一级:回落行不存在 → 当场建(名字与目录同步同源),预演写明「新建 · 返水不发」', () => {
  const plan = planVenueCleanup(input({
    venues: [row({ key: 'v:cg:t_x', categoryKey: 't_x', rule: 'vendor', vendorKey: 'cg', autoManaged: true, sortOrder: 30 })],
    games: [game('cg:a', 'provider', facts('cg:a', 't_x', 'cg'), facts('cg:a', 'cryptoindex', 'cg'))],
    config: PRICED_BOTH,
  }));
  assert.deepEqual(plan.createRows, [
    { key: 'v:cg:cryptoindex', name: 'CryptoGame', vendorKey: 'cg', categoryKey: 'cryptoindex', categoryLabel: '加密指数', sortOrder: 40 },
  ]);
  const m = plan.moves[0];
  assert.equal(m.to?.key, 'v:cg:cryptoindex');
  assert.equal(m.to?.created, true);
  // 这里的配置里其实给 cryptoindex 配了价 —— 但本测试刻意没有那一行场馆,换一份没价的配置才是「新建」的真实形态:
  const bare = planVenueCleanup(input({
    venues: [row({ key: 'v:cg:t_x', categoryKey: 't_x', rule: 'vendor', vendorKey: 'cg', autoManaged: true })],
    games: [game('cg:a', 'provider', facts('cg:a', 't_x', 'cg'), facts('cg:a', 'cryptoindex', 'cg'))],
    config: { rebate: { matrix: { 'v:cg:t_x': { 0: 100, 1: 200 } } } },
  }));
  assert.equal(bare.moves[0].before.rebate.status, 'priced');
  assert.equal(bare.moves[0].after.rebate.status, 'unpriced');
  assert.equal(bare.moves[0].priceChanged, true);
});

test('删一级:名下有手工厂商行 / 指定游戏行 → 拒绝;单游戏行对齐,与这次删除无关的过期单游戏行不碰', () => {
  const plan = planVenueCleanup(input({
    venues: [
      row({ key: 'm-vendor', categoryKey: 't_x', rule: 'vendor', vendorKey: 'cg' }),
      row({ key: 'm-games', categoryKey: 't_x', rule: 'games', gameCodes: ['dice'] }),
      row({ key: 'g:dice', categoryKey: 't_x', rule: 'game', gameCode: 'dice', autoManaged: true }),
      row({ key: 'g:plinko', categoryKey: 'inhouse', rule: 'game', gameCode: 'plinko', autoManaged: true }),
    ],
    games: [
      game('dice', 'inhouse', facts('dice', 't_x', 'inhouse'), facts('dice', 'inhouse', 'inhouse')),
      game('plinko', 'inhouse', facts('plinko', 'lottery', 'inhouse'), facts('plinko', 'lottery', 'inhouse')),
    ],
  }));
  assert.deepEqual(
    plan.refusals.map((r) => (r.kind === 'manual_row' ? r.venueKey : r.kind)).sort(),
    ['m-games', 'm-vendor'],
  );
  assert.deepEqual(plan.deleteRows, []);
  assert.deepEqual(plan.realignRows.map((r) => [r.key, r.from, r.to]), [['g:dice', 't_x', 'inhouse']]);
});

test('删一级:它下面被级联删掉的二级,`subcat` 行一起删', () => {
  const plan = planVenueCleanup(input({
    target: { kind: 'category', categoryKey: 't_x', subCategoryIds: ['sub-x'] },
    venues: [row({ key: 's-x', categoryKey: 't_x', rule: 'subcat', subCategoryId: 'sub-x' })],
  }));
  assert.deepEqual(plan.deleteRows.map((r) => r.key), ['s-x']);
  assert.deepEqual(plan.refusals, []);
});

// ── 删二级 ────────────────────────────────────────────────────────────────

test('删二级:`subcat` 行随二级删(推翻审查 #8);同款游戏还是平台级二级成员 → 回落到平台级那一行,不建厂商行', () => {
  const plan = planVenueCleanup(input({
    target: { kind: 'subcategory', subCategoryIds: ['sub-t'] },
    venues: [
      row({ key: 's-tenant', categoryKey: 'egame', rule: 'subcat', subCategoryId: 'sub-t' }),
      row({ key: 's-plat', categoryKey: 'egame', rule: 'subcat', subCategoryId: 'sub-p' }),
      row({ key: 'v:jili:egame', categoryKey: 'egame', rule: 'vendor', vendorKey: 'jili', autoManaged: true }),
    ],
    games: [game('jili:a', 'provider',
      facts('jili:a', 'egame', 'jili', ['sub-t', 'egame']),
      facts('jili:a', 'egame', 'jili', ['sub-p', 'egame']))],
    config: { rebate: { matrix: { 's-tenant': { 0: 300 } } } },
  }));
  assert.deepEqual(plan.deleteRows.map((r) => r.key), ['s-tenant']);
  assert.deepEqual(plan.createRows, []);
  assert.deepEqual(plan.configKeys.map((k) => k.path), ['rebate.matrix.s-tenant']);
  assert.equal(plan.moves[0].from?.key, 's-tenant');
  assert.equal(plan.moves[0].to?.key, 's-plat');
});

// ── 活动引用(§3.5)────────────────────────────────────────────────────────

test('活动引用:eq / in / ne 三种比较都拦;只按条件字段取值判,活动名里出现同样字样不算', () => {
  const rules = [
    { id: 'r-eq', name: 'A', status: 'ACTIVE', conditions: [{ field: 'event.category', op: 'eq', value: 't_x' }] },
    { id: 'r-in', name: 'B', status: 'DRAFT', conditions: [{ field: 'event.venue', op: 'in', value: ['v:cg:t_x', 'other'] }] },
    { id: 'r-ne', name: 'C', status: 'PAUSED', conditions: [{ field: 'event.venue', op: 'ne', value: 'v:cg:t_x' }] },
    { id: 'r-name', name: '含 v:cg:t_x 字样的活动名', status: 'ACTIVE', conditions: [{ field: 'event.game', op: 'eq', value: 'v:cg:t_x' }] },
    { id: 'r-bad', name: 'D', status: 'ACTIVE', conditions: null },
    // 已结束是终态、改不了:让它挡的话分类永远删不掉,而它不再匹配任何事件 —— 不挡
    { id: 'r-ended', name: 'E', status: 'ENDED', conditions: [{ field: 'event.category', op: 'eq', value: 't_x' }] },
  ];
  const got = promoRuleRefusals(rules, 't_x', new Set(['v:cg:t_x']));
  assert.deepEqual(got.map((r) => (r.kind === 'promo_rule' ? r.ruleId : '')), ['r-eq', 'r-in', 'r-ne']);
  // 接进计划:被删的场馆 key 来自计划本身(不是调用方另传)
  const plan = planVenueCleanup(input({
    venues: [row({ key: 'v:cg:t_x', categoryKey: 't_x', rule: 'vendor', vendorKey: 'cg', autoManaged: true })],
    promoRules: rules,
  }));
  assert.deepEqual(plan.refusals.map((r) => (r.kind === 'promo_rule' ? r.ruleId : '')), ['r-eq', 'r-in', 'r-ne']);
});

// ── 指纹 ──────────────────────────────────────────────────────────────────

test('指纹:输入顺序不影响;价变了指纹变;改名不变', () => {
  const venues = [
    row({ key: 'v:cg:t_x', categoryKey: 't_x', rule: 'vendor', vendorKey: 'cg', autoManaged: true }),
    row({ key: 'v:cg:cryptoindex', categoryKey: 'cryptoindex', rule: 'vendor', vendorKey: 'cg', autoManaged: true }),
  ];
  const games = [
    game('cg:a', 'provider', facts('cg:a', 't_x', 'cg'), facts('cg:a', 'cryptoindex', 'cg')),
    game('cg:b', 'provider', facts('cg:b', 't_x', 'cg'), facts('cg:b', 'cryptoindex', 'cg')),
  ];
  const d = (over: Partial<TenantPlanInput>) => planDigestSource([planVenueCleanup(input({ venues, games, config: PRICED_BOTH, ...over }))]);
  const base = d({});
  assert.equal(d({ venues: [...venues].reverse(), games: [...games].reverse() }), base);
  assert.equal(d({ tenantLabel: '改了名', venues: venues.map((v) => ({ ...v, name: `新名 ${v.key}` })) }), base);
  const repriced = {
    ...PRICED_BOTH,
    rebate: { ...PRICED_BOTH.rebate, matrix: { ...PRICED_BOTH.rebate.matrix, 'v:cg:cryptoindex': { 0: 100, 1: 900 } } },
  };
  assert.notEqual(d({ config: repriced }), base);
});

test('删平台级二级:没给它建过场馆行的租户,不会因为二级成员变了被顺手补厂商行', () => {
  const plan = planVenueCleanup(input({
    target: { kind: 'subcategory', subCategoryIds: ['sub-p'] },
    venues: [],
    games: [game('jili:a', 'provider', facts('jili:a', 'egame', 'jili', ['sub-p', 'egame']), facts('jili:a', 'egame', 'jili'))],
  }));
  assert.deepEqual(plan.createRows, []);
  assert.deepEqual(plan.moves, []);
});

test('指纹:回落行被抢先建出(同样没定价)→ 指纹不变,删除照常成功;抢建的那行若已定价 → 指纹变', () => {
  const games = [game('cg:a', 'provider', facts('cg:a', 't_x', 'cg'), facts('cg:a', 'cryptoindex', 'cg'))];
  const orphan = row({ key: 'v:cg:t_x', categoryKey: 't_x', rule: 'vendor', vendorKey: 'cg', autoManaged: true });
  const raced = row({ key: 'v:cg:cryptoindex', categoryKey: 'cryptoindex', rule: 'vendor', vendorKey: 'cg', autoManaged: true });
  const cfg = { rebate: { matrix: { 'v:cg:t_x': { 0: 100 } } } };
  const planned = planVenueCleanup(input({ venues: [orphan], games, config: cfg }));
  const afterRace = planVenueCleanup(input({ venues: [orphan, raced], games, config: cfg }));
  assert.equal(planned.createRows.length, 1);
  assert.equal(afterRace.createRows.length, 0);
  assert.equal(planDigestSource([afterRace]), planDigestSource([planned]));
  const pricedRace = planVenueCleanup(input({
    venues: [orphan, raced], games,
    config: { rebate: { matrix: { ...cfg.rebate.matrix, 'v:cg:cryptoindex': { 0: 500 } } } },
  }));
  assert.notEqual(planDigestSource([pricedRace]), planDigestSource([planned]));
});

// ── 接线(钉调用点)──────────────────────────────────────────────────────────

test('接线:删一级接口的 DELETE 必须带指纹、经事务执行,不许再直接删分类行', () => {
  const del = regionFrom(read('src/app/api/admin/game-categories/[id]/route.ts'), 'export async function DELETE', null, '删一级 DELETE');
  assert.match(del, /if \(!digest\) return jsonError/);
  assert.match(del, /await executeDelete\(subjectOf\(category\), digest\)/);
  assert.doesNotMatch(del, /prisma\.gameCategory\.delete/);
});

test('接线:删二级接口的 DELETE 必须带指纹、经事务执行,不许再直接删二级行', () => {
  const del = regionFrom(read('src/app/api/admin/game-subcategories/route.ts'), 'export async function DELETE', null, '删二级 DELETE');
  assert.match(del, /if \(!digest\) return jsonError/);
  assert.match(del, /await executeDelete\(subject, digest\)/);
  assert.doesNotMatch(del, /prisma\.gameSubCategory\.delete/);
});

test('接线:执行在事务里,先比指纹再写', () => {
  const body = fnBody(read('src/lib/categoryDelete.ts'), 'executeDelete', 'executeDelete');
  assert.match(body, /prisma\.\$transaction\(/);
  const check = body.indexOf('digestOf(plans) !== digest');
  const firstWrite = body.indexOf('tx.rebateVenue.deleteMany');
  assert.ok(check > 0 && firstWrite > check, '指纹比对必须排在第一句写入之前');
});

test('接线:目录同步清孤儿键读的是同一份清单,不再手写块名', () => {
  // 它不是导出函数,`fnBody` 认不出来 —— 用两个锚点切(任一锚点丢了 `regionFrom` 直接炸,不会切出空串恒绿)。
  const body = regionFrom(read('src/lib/venues.ts'), 'async function clearOrphanVenueRates', '// ── 单游戏行的一级对齐', 'clearOrphanVenueRates');
  assert.match(body, /venueKeyedEntries\(/);
  assert.match(body, /removeVenueKeys\(/);
  assert.doesNotMatch(body, /rebate\?\.matrix/);
});
