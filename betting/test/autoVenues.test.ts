import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  planAutoVenues, autoVenueKey, autoVenueName, autoVenueNameHistory, isAutoVenueKey,
  autoGameVenueKey, planAutoGameVenues,
  type AutoVenueFact, type ExistingVenueRow,
} from '../src/lib/autoVenueSpec';
import {
  tenantCategoryKey, isBuiltinCategoryKey, isSynthesizedCategoryKey, TENANT_CATEGORY_KEY_PREFIX,
} from '../src/lib/categoryKeySpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';

// 战役「返水按场馆定价」T02:自动建 `vendor` 场馆行 + 根因修(自建一级分类补稳定标识)。
//
// 判定都在纯层,所以这里**喂真实数据形状跑一遍**(纪律 ②ˣ:grep 能证明某个符号
// 出现过,永远证明不了它此刻指的是什么)。接线单独钉(②⁗:函数写对、接错地方,
// 故障形态一模一样)。

const f = (gameCode: string, categoryKey?: string, vendorKey?: string): AutoVenueFact =>
  ({ gameCode, categoryKey, vendorKey });
const row = (rule: string, vendorKey: string | null, categoryKey: string): ExistingVenueRow =>
  ({ rule, vendorKey, categoryKey });

// ── ① 该建哪几行 ───────────────────────────────────────────────────────────

test('T02 ①:同一个 (厂商, 一级) 只出一行,不同组合各出一行', () => {
  const plan = planAutoVenues([
    f('eh:a', 'egame', 'REDT'),
    f('eh:b', 'egame', 'REDT'),   // 同组合,不该再出一行
    f('eh:c', 'live', 'REDT'),    // 同厂商不同一级 → 另一行
    f('eh:d', 'egame', 'PP'),     // 同一级不同厂商 → 另一行
  ], []);
  assert.deepEqual(plan.missing.map((p) => autoVenueKey(p.vendorKey, p.categoryKey)),
    ['v:PP:egame', 'v:REDT:egame', 'v:REDT:live']);
  assert.deepEqual(plan.unassigned, []);
});

test('T02 ①:解析不出一级或厂商的游戏进「未归属」,不会建出半行', () => {
  const plan = planAutoVenues([
    f('t_cat_game', undefined, 'REDT'),  // 一级解析不出(根因修之前的自建分类)
    f('no_vendor', 'egame', undefined),  // 厂商解析不出
    f('ok', 'egame', 'PP'),
  ], []);
  assert.deepEqual(plan.unassigned, ['t_cat_game', 'no_vendor']);
  assert.deepEqual(plan.missing.map((p) => p.vendorKey), ['PP']);
});

test('T02 ①:**禁用的行照样占位** —— 禁用一行再同步一次,不许把它重建回来', () => {
  // 这是本单最承重的一条:`planAutoVenues` 收的 `existing` 里含禁用行,
  // 判定不许过滤 enabled。过滤了的话「禁用」这个动作会在下一轮同步里被静默撤销
  // (页面上那一行自己变回启用),而没有任何东西会报错。
  const disabled = row('vendor', 'REDT', 'egame'); // 服务层传进来的就是全部行,含禁用的
  const plan = planAutoVenues([f('eh:a', 'egame', 'REDT')], [disabled]);
  assert.deepEqual(plan.missing, [], '这一格已经有行(哪怕它是禁用的),不该再建');
});

test('T02 ①:手工建的 `vendor` 行也占位(重叠规则①,库上还有唯一约束兜底)', () => {
  const plan = planAutoVenues([f('eh:a', 'egame', 'PP')], [row('vendor', 'PP', 'egame')]);
  assert.deepEqual(plan.missing, []);
});

test('T02 ①:`subcat` / `games` 行不占厂商格 —— 它们是另一维,占了会让整家厂商没有行', () => {
  const plan = planAutoVenues([f('eh:a', 'egame', 'PP')], [
    row('subcat', null, 'egame'),
    row('games', null, 'egame'),
  ]);
  assert.deepEqual(plan.missing.map((p) => p.vendorKey), ['PP']);
});

test('T02 ①:同一份输入每次算出同一个顺序(去随机性,便于逐轮对照)', () => {
  const facts = [f('c', 'live', 'B'), f('a', 'egame', 'A'), f('b', 'egame', 'B')];
  const once = planAutoVenues(facts, []).missing.map((p) => autoVenueKey(p.vendorKey, p.categoryKey));
  const twice = planAutoVenues([...facts].reverse(), []).missing.map((p) => autoVenueKey(p.vendorKey, p.categoryKey));
  assert.deepEqual(once, twice);
});

// ── ② 自动行的 key 与手工行结构上不会撞 ────────────────────────────────────

test('T02 ②:自动行 key 落在手工 key 的字符集之外(`key_taken` 冲突不可能发生)', () => {
  // 手工行的 key 由 `api/admin/venues/route.ts` 的 zod 限死,这里逐字复制那条正则 ——
  // 复制是有意的:两边不是同一份代码,守卫要能在**那条正则被放宽**时红。
  const MANUAL = /^[a-z0-9][a-z0-9_-]{1,39}$/;
  const source = readFileSync('src/app/api/admin/venues/route.ts', 'utf8');
  assert.ok(source.includes('/^[a-z0-9][a-z0-9_-]{1,39}$/'),
    '后台建手工行的 key 正则变了 —— 自动行 key「不可能撞手工 key」这条结论要重新验');
  for (const [v, c] of [['REDT', 'egame'], ['pp', 't_cm3x9abc'], ['inhouse', 'lottery']] as const) {
    assert.ok(!MANUAL.test(autoVenueKey(v, c)), `${autoVenueKey(v, c)} 竟然是一个合法的手工 key`);
    assert.ok(isAutoVenueKey(autoVenueKey(v, c)));
  }
  assert.ok(!isAutoVenueKey('redtiger-egame'), '手工形态的 key 不该被认成自动行');
});

test('T02 ②:自动行名字**只写厂商名**(2026-09-11 PO 定;此前是「一级 × 厂商」)', () => {
  // PRD `2026-09-11-venue-name-vendor-only`:场馆在各显示面上都已按一级分组,名字里再写类别是冗余。
  // ⚠️ 原来这条钉的是 2026-09-08 定的「一级 × 厂商」顺序 —— 需求变了,判据跟着翻面;
  // 那一版没有丢,它进了下一条那个「系统生成过的名字」集合,存量行靠它改名。
  const n = autoVenueName({ vendorLabel: 'Red Tiger', categoryLabel: '🎰 电子' });
  assert.equal(n, 'Red Tiger', '自动行名字不是只写厂商名');
  assert.ok(!n.includes('电子'), '名字里又带上了一级类别');
});

test('T02 ②′:「自动生成过的名字」集合 —— 存量改名只认这个集合里的名字', () => {
  // 判据:当前名字 ∈ 集合 才动它;不在里面 = 运营改过名,一个字节都不碰。
  const labels = { vendorLabel: 'Red Tiger', categoryLabel: '🎰 电子' };
  const h = autoVenueNameHistory(labels);
  assert.ok(h.includes('Red Tiger · 🎰 电子'), '认不出 2026-09-08 之前那一版格式');
  assert.ok(h.includes(autoVenueName(labels)), '集合里没有当前这一版');
  // 2026-09-11 起多一版:库里现有的自动场馆**全是**「一级 × 厂商」,认不出它就一行都改不了名。
  assert.ok(h.includes('🎰 电子 × Red Tiger'), '认不出 2026-09-08 ~ 09-11 那一版 —— 存量场馆一行都改不了名');
  assert.ok(!h.includes('我自己起的名字'), '集合把没生成过的名字也算进去了 —— 会抹掉运营改的名字');
});

test('T02 ②‴:**类别**的曾用名同样要在集合里,而且要与厂商曾用名**交叉**', () => {
  // 2026-09-08 当天两次改名:先把厂商「自研」改叫「平台」,再把八个一级类别去掉 emoji。
  // 一行可能**两次都经历过**,那时它的名字是「旧厂商 + 旧类别」——
  // 只按对角线取(旧厂商+新类别、新厂商+旧类别)恰好漏掉那一格,而漏掉的后果是
  // 那一行永远停在旧名字,零报错。
  const h = autoVenueNameHistory({
    vendorLabel: '平台', categoryLabel: '原创',
    vendorAliases: ['自研'], categoryAliases: ['⚡ 原创'],
  });
  assert.ok(h.includes('⚡ 原创 × 自研'), '漏了「旧厂商 + 旧类别」那一格(交叉没做)');
  assert.ok(h.includes('⚡ 原创 × 平台'), '漏了「新厂商 + 旧类别」');
  assert.ok(h.includes('原创 × 自研'), '漏了「旧厂商 + 新类别」');
  assert.equal(autoVenueName({ vendorLabel: '平台', categoryLabel: '原创' }), '平台'); // 2026-09-11 起只写厂商名
  // 反向:没登记曾用名时不许凭空认出旧写法。
  assert.ok(!autoVenueNameHistory({ vendorLabel: '平台', categoryLabel: '原创' }).includes('⚡ 原创 × 平台'));
});

test('T02 ②″:厂商**曾用名**也要在集合里 —— 少了它那一行永远停在旧名字', () => {
  // 2026-09-08 实撞:同一天先改格式、再把伪厂商从「自研」改叫「平台」。
  // 第二次改时库里那一行已经是第一次改完的名字(`⚡ 原创 × 自研`),
  // 判据若只认「上一版格式 + 当前厂商名」,就认不出它,而且零报错(默默跳过)。
  const labels = { vendorLabel: '平台', categoryLabel: '⚡ 原创', vendorAliases: ['自研'] };
  const h = autoVenueNameHistory(labels);
  assert.ok(h.includes('⚡ 原创 × 自研'), '认不出「改格式之后、改厂商名之前」那一版');
  assert.ok(h.includes('自研 · ⚡ 原创'), '认不出最早那一版');
  assert.equal(autoVenueName(labels), '平台'); // 2026-09-11 起只写厂商名
  // 不传别名时**必须**认不出来 —— 这条是上面那条的证伪面:
  // 别名要是可有可无的,少传一次就是「那一行永远不改名」而没有任何信号。
  assert.ok(!autoVenueNameHistory({ vendorLabel: '平台', categoryLabel: '⚡ 原创' }).includes('⚡ 原创 × 自研'));
});

// ── ③ 根因修:自建一级分类的稳定标识 ───────────────────────────────────────

test('T02 ③:合成标识不撞任何一个内置键', () => {
  // 内置键从**真源**读(BUILTIN_CATEGORIES 那张表),不手抄 —— 手抄的清单必然漂,
  // 而漂了之后这条断言会在一个已经不存在的集合上永远为真。
  const src = readFileSync('src/lib/gameCategories.ts', 'utf8');
  const builtin = [...src.matchAll(/\{ key: '([a-z]+)', label:/g)].map((m) => m[1]);
  assert.ok(builtin.length >= 8, `只解析出 ${builtin.length} 个内置键 —— 守卫可能没扫到目标`);
  for (const k of builtin) {
    assert.ok(!isSynthesizedCategoryKey(k), `内置键 ${k} 被当成了合成标识`);
    assert.ok(isBuiltinCategoryKey(k), `内置键 ${k} 没被判成内置`);
    assert.notEqual(tenantCategoryKey('whatever'), k);
  }
  assert.ok(tenantCategoryKey('cm3x9abc').startsWith(TENANT_CATEGORY_KEY_PREFIX));
});

test('T02 ③:「是不是内置」的判据 —— 合成标识 = 自建;没有标识 = 自建;内置键 = 内置', () => {
  // 这三档合起来才是完整的:少了第一档,补 key 之后**每一个自建分类都会显示成「内置」**、
  // 删除按钮跟着消失(能力凭空没了,而 typecheck 与单测全绿)。
  assert.equal(isBuiltinCategoryKey('egame'), true);
  assert.equal(isBuiltinCategoryKey(tenantCategoryKey('cm3x9abc')), false);
  assert.equal(isBuiltinCategoryKey(null), false);
  assert.equal(isBuiltinCategoryKey(undefined), false);
  assert.equal(isBuiltinCategoryKey(''), false);
});

// ── ④ 接线:纯函数写对了,还要真的接在那几处 ────────────────────────────────

test('T02 ④:建分类的接口真的在生成标识,列表的 `builtin` 真的走新判据', () => {
  const src = readFileSync('src/app/api/admin/game-categories/route.ts', 'utf8');
  assert.match(src, /tenantCategoryKey\(row\.id\)/,
    'POST 建分类没有生成稳定标识 —— 那类分类下的游戏在场馆模型里会静默变成不返水 + 打码 0%');
  assert.match(src, /builtin: isBuiltinCategoryKey\(c\.key\)/,
    '列表的 builtin 没走单源判据');
  assert.doesNotMatch(src, /builtin:\s*!!c\.key/,
    '`builtin: !!c.key` 回来了 —— 补 key 之后它会把每一个自建分类都标成「内置」并藏掉删除按钮');
});

test('T02 ④:删分类那道闸走新判据,不再是「有没有 key」', () => {
  const src = readFileSync('src/app/api/admin/game-categories/[id]/route.ts', 'utf8');
  assert.match(src, /if \(isBuiltinCategoryKey\(category\.key\)\) return jsonError/,
    '删除闸没走单源判据');
  assert.doesNotMatch(src, /if \(category\.key\) return jsonError/,
    '`if (category.key)` 回来了 —— 每一个自建分类都会变成不可删,而且拒绝文案会说它是「内置分类」');
});

test('T02 ④:写 `GameCategory.key` 的地方只许有两处(否则「不是合成的就是内置的」失真)', () => {
  // 判据是本条断言的前提:`isBuiltinCategoryKey` 认的是「有 key 且不带 t_ 前缀」。
  // 第三处写入(比如有人按 label 生成一个 slug 当 key)会让那类行被判成「内置」——
  // 表现同样是删除按钮消失,而且没有任何东西会报错。
  const writers = [
    ['src/lib/gameCategories.ts', /create: \{ key: c\.key,/],       // 内置 8 个
    ['src/lib/categoryKeys.ts', /data: \{ key: tenantCategoryKey\(c\.id\) \}/], // 回填
    ['src/app/api/admin/game-categories/route.ts', /data: \{ key: tenantCategoryKey\(row\.id\) \}/], // 新建
  ] as const;
  for (const [file, re] of writers) assert.match(readFileSync(file, 'utf8'), re, `${file} 的写入点变了`);
  // 反方向:全仓 `GameCategory` 的写入对象里,`key` 只许取这两种值。
  // **只看写入位**(`data:` / `create:` 里的那个 key),不看 `where:` —— 后者是读条件,
  // 混进来的话「按 key 查一行」也会被算成写入点,守卫会红在正确的代码上而被人关掉。
  const files = [
    'src/lib/gameCategories.ts', 'src/lib/categoryKeys.ts',
    'src/app/api/admin/game-categories/route.ts', 'src/app/api/admin/game-categories/[id]/route.ts',
    'scripts/category-key-backfill.ts',
  ];
  const ALLOWED = /^(c\.key|tenantCategoryKey\([\w.]+\))$/;
  const bad: string[] = [];
  let scanned = 0;
  for (const file of files) {
    // `data` / `create` 前要有**词边界**(2026-09-14 修)。原来没有,于是审计记录的
    // `metadata: { key: category.key, … }` —— `metadata` 以 `data` 结尾 —— 被当成了分类 key 的写入位,
    // 守卫红在一行只是「把 key 记进审计日志」的正确代码上(删分类接口,PRD 2026-09-14)。
    // 红在正确的代码上比不扫更糟:它会被人关掉。
    for (const m of readFileSync(file, 'utf8').matchAll(/\b(?:data|create):\s*\{[^{}]*?\bkey:\s*([^,}\n]+)/g)) {
      scanned++;
      if (!ALLOWED.test(m[1].trim())) bad.push(`${file}: key: ${m[1].trim()}`);
    }
  }
  assert.ok(scanned >= 3, `只扫到 ${scanned} 个写入位 —— 守卫可能没扫到目标,先确认再说通过`);
  assert.deepEqual(bad, [], `分类 key 出现了第三种写法:${bad.join('、')}`);
});

test('T02 ④:自动建行真的接在目录同步上,且判定走纯层不自己写一份', () => {
  const venues = readFileSync('src/lib/venues.ts', 'utf8');
  assert.match(venues, /planAutoVenues\(facts, existing\)/,
    'ensureAutoVenues 没调纯层判定 —— 自己写一份的话「禁用不复活」那条会漂');
  assert.match(venues, /autoManaged: true/, '建出来的行没有标「自动」,于是它可以被删掉');
  const catalog = readFileSync('src/integrations/elitehubz/catalog.ts', 'utf8');
  assert.match(catalog, /await ensureAutoVenuesAllTenants\(\)/,
    '目录同步没有接自动建行 —— 新厂商的游戏永远未归属');
  // 顺序承重:先补分类标识、再建行。反了的话本轮建不出自建分类那几行。
  const sweep = venues.slice(venues.indexOf('export async function ensureAutoVenuesAllTenants'));
  assert.ok(sweep.indexOf('backfillCategoryKeys()') < sweep.indexOf('prisma.tenant.findMany'),
    '补标识必须在列租户之前,否则自建分类那几行这一轮建不出来');
});

// ── ⑤ 降级判据:该黄的要黄,**正常的不许黄** ────────────────────────────────

const eh = (over: Record<string, unknown>) => DEGRADED_OF['elitehubz-catalog-sync']!({
  total: 100, upserted: 100, skippedUnknownType: 0, coversSkipped: 0,
  suspectedDelist: 0, maintenance: 0, duplicateConflicts: 0, vendorsFetchFailed: 0,
  venuesCreated: 0, venuesFailed: 0, venuesTenantErrors: 0, venuesUnassigned: 0,
  venuesSweepFailed: 0, categoryKeysFilled: 0, categoryKeysEmpty: 0,
  ...over,
});

test('T02 ⑤:建了 0 行是常态,**不许标黄**(一行永远黄着,整页就没人看了)', () => {
  assert.equal(eh({}), null);
  assert.equal(eh({ venuesCreated: 0, venuesUnassigned: 0 }), null);
});

test('T02 ⑤:建了 12 行也不标黄 —— 接一家新厂商本来就会建出一批', () => {
  assert.equal(eh({ venuesCreated: 12, categoryKeysFilled: 3 }), null);
});

test('T02 ⑤:建行失败 / 整租户塌了 / 整轮没跑 / 标识没补上 —— 四种都要黄,且说得出首例', () => {
  const fail = eh({ venuesFailed: 3, venuesFirstError: 'v:PP:egame: boom' });
  assert.match(String(fail), /3 行/);
  assert.match(String(fail), /boom/, '没带首例 —— 「3 行建不出来」这句话无法开始排查');
  assert.match(String(eh({ venuesTenantErrors: 2 })), /2 个租户/);
  assert.match(String(eh({ venuesSweepFailed: 1 })), /没跑起来/);
  assert.match(String(eh({ categoryKeysEmpty: 1 })), /稳定标识/);
});

// ── 单游戏自动行(2026-09-08 PRD:平台自研游戏每款一行)────────────────────────

test('单游戏行 ①:key 是 `g:<归并后的游戏码>`,与另外三种 key 结构上撞不上', () => {
  assert.equal(autoGameVenueKey('dice'), 'g:dice');
  // 六合彩玩法码要归并 —— 不归并的话特码、正码各建一行,而它们是同一门生意(D-7)。
  assert.equal(autoGameVenueKey('hk6:tema'), 'g:hk6');
  assert.equal(autoGameVenueKey('hk6:zhengma'), 'g:hk6');
  // 撞不上:手工 key 的 zod 不放行冒号;`v:` 是厂商行;`m:` 是物化脚本的手工行。
  const MANUAL = /^[a-z0-9][a-z0-9_-]{1,39}$/;
  assert.ok(!MANUAL.test(autoGameVenueKey('dice')));
  assert.ok(!autoGameVenueKey('dice').startsWith('v:'));
  assert.ok(!autoGameVenueKey('dice').startsWith('m:'));
  // 而 `isAutoVenueKey` 要认得它 —— 认不出的话它会被当成手工行(可删),
  // 删了下一轮又建回来,「删除」这个动作等于什么也没做完。
  assert.ok(isAutoVenueKey('g:dice'));
});

test('单游戏行 ②:已有的行占位(含禁用的),同一款不重复建', () => {
  const facts = [
    { gameCode: 'dice', categoryKey: 'inhouse', name: '骰子' },
    { gameCode: 'limbo', categoryKey: 'inhouse', name: 'Limbo' },
  ];
  const existing = [{ rule: 'game', categoryKey: 'inhouse', gameCode: 'dice' }];
  const plan = planAutoGameVenues(facts, existing);
  assert.deepEqual(plan.missing.map((m) => m.gameCode), ['limbo'], '已有的那一款被重复建了');
});

test('单游戏行 ②′:**运营手工建的 `games` 行不算占位**(PRD D-8/3b)', () => {
  // 这两种行是并存关系,由优先级决定谁收下游戏。把手工行当占位,
  // 会让「运营删掉手工行之后自动行接管」这件事永远不发生 —— 而且零报错。
  //
  // ⚠️ 手工行这里**必须带上 `gameCode`**(证伪时补的):不带的话「只认 rule==='game'」与
  // 「rule 是 game 或 games 都算」两种写法算出来一模一样(都被 `&& r.gameCode` 滤掉),
  // 这条断言就是空的 —— 走到了那一行,但初始状态显不出差异(纪律 ②⁶)。
  const facts = [{ gameCode: 'plinko', categoryKey: 'inhouse', name: 'Plinko' }];
  const manual = [{ rule: 'games', categoryKey: 'inhouse', gameCode: 'plinko' }];
  assert.deepEqual(planAutoGameVenues(facts, manual).missing.map((m) => m.gameCode), ['plinko'],
    '手工「指定游戏」行被当成了占位 —— 运营删掉它之后自动行永远不会接管');
});

test('单游戏行 ③:解析不出一级类别 = 建不出行(fail-closed),而且要说出是哪几款', () => {
  const plan = planAutoGameVenues([
    { gameCode: 'dice', categoryKey: 'inhouse', name: '骰子' },
    { gameCode: 'ghost', name: '没有一级的那款' },
  ], []);
  assert.deepEqual(plan.missing.map((m) => m.gameCode), ['dice']);
  assert.deepEqual(plan.unassigned, ['ghost'], '建不出行的那款没被报出来 —— 它会静默不返水');
});

test('单游戏行 ④:六合彩各玩法只建一行,且 gameCode 落库的是归并后的彩种码', () => {
  const plan = planAutoGameVenues([
    { gameCode: 'hk6:tema', categoryKey: 'lottery', name: '香港六合彩' },
    { gameCode: 'hk6:zhengma', categoryKey: 'lottery', name: '香港六合彩' },
    { gameCode: 'hk6', categoryKey: 'lottery', name: '香港六合彩' },
  ], []);
  assert.equal(plan.missing.length, 1, '六合彩按玩法建出了多行');
  assert.equal(plan.missing[0].gameCode, 'hk6', '落库的不是归并后的彩种码');
});

test('单游戏行 ⑤:同一份输入每次算出同一个顺序(去随机性)', () => {
  const facts = [
    { gameCode: 'plinko', categoryKey: 'inhouse', name: 'Plinko' },
    { gameCode: 'coinflip', categoryKey: 'inhouse', name: '抛硬币' },
    { gameCode: 'dice', categoryKey: 'inhouse', name: '骰子' },
  ];
  assert.deepEqual(planAutoGameVenues(facts, []).missing.map((m) => m.gameCode), ['coinflip', 'dice', 'plinko']);
});
