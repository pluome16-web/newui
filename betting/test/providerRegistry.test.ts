import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROVIDER_CAPS, providerGameCode } from '../src/lib/providerCapabilities';
import { PROVIDER_ADAPTERS, adapterOf } from '../src/integrations/providerRegistry';
import { regionFrom } from './sliceAt';

// 供应商分发点收进登记表(2026-09-04,task-13 · PRD §3.7 读法②)。
//
// 目标只有一句:**接第四家时,忘了配的地方要自己叫。** 所以这里的守卫全部按
// `test/providerCapabilities.test.ts:43` 那个形状写 —— 从 `providerGames.ts` 动态枚举
// `*_PROVIDER` 常量,再逐张表查,**每张表各一条断言**(②⁷:合并成 some 的话少一张照样绿),
// 报错要说得出**缺的是哪张表、在哪个文件**。
//
// 两张表:纯表 `PROVIDER_CAPS`(providerCapabilities.ts,零 import)登记可序列化元数据;
// 服务端表 `PROVIDER_ADAPTERS`(providerRegistry.ts,server-only)登记聚合器与目录同步函数本体。

const GAMES = 'src/lib/providerGames.ts';
const CAPS = 'src/lib/providerCapabilities.ts';
const REGISTRY = 'src/integrations/providerRegistry.ts';
const LAUNCH = 'src/integrations/launch.ts';
const EH_CATALOG = 'src/integrations/elitehubz/catalog.ts';

const read = (p: string) => readFileSync(p, 'utf8');
/** 去掉注释行 —— 守卫只看代码,注释里解释历史用的旧写法不算命中(②ʸ)。 */
const code = (src: string) => src.split('\n').filter((l) => { const t = l.trim(); return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); }).join('\n');

function providerConsts(): string[] {
  const consts = [...read(GAMES).matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
  assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了`);
  return consts;
}

// ── 登记完整性:三张断言各守一张表 ────────────────────────────────────────────
test('**providerGames 里每个 *_PROVIDER 常量都在 PROVIDER_ADAPTERS 里**(漏登记 = 启动报「暂不支持」)', () => {
  for (const p of providerConsts()) {
    assert.ok(adapterOf(p),
      `供应商 ${p} 没有登记在 PROVIDER_ADAPTERS(${REGISTRY})—— 启动会报「暂不支持的游戏供应商」,目录同步函数也无处挂`);
  }
});

test('**PROVIDER_ADAPTERS 的键集 == PROVIDER_CAPS 的键集**(服务端表与纯表不许漂)', () => {
  assert.deepEqual(Object.keys(PROVIDER_ADAPTERS).sort(), Object.keys(PROVIDER_CAPS).sort(),
    `PROVIDER_ADAPTERS(${REGISTRY})与 PROVIDER_CAPS(${CAPS})键集不等 —— 一家只登记了一半`);
});

test('**目录同步:纯表登记的函数名 == 服务端表接线的函数 .name**(逐家;名字对不上 = 登记的和接线的不是同一个函数)', () => {
  for (const [p, caps] of Object.entries(PROVIDER_CAPS)) {
    const wired = PROVIDER_ADAPTERS[p]?.syncCatalog?.name ?? null;
    assert.equal(wired, caps.catalogSync,
      `供应商 ${p}:PROVIDER_CAPS.catalogSync=「${caps.catalogSync}」(${CAPS}),而 PROVIDER_ADAPTERS.syncCatalog 是「${wired}」(${REGISTRY})`);
  }
});

// ── 行为不变:各家的启动适配器与原 switch 逐家相同、每次新建 ───────────────────
test('**各家的启动适配器与原 switch 逐家相同**,且每次调用新建实例', () => {
  const classes: Record<string, string> = {};
  for (const [p, a] of Object.entries(PROVIDER_ADAPTERS)) {
    const x = a.aggregator();
    const y = a.aggregator();
    assert.notEqual(x, y, `${p} 的适配器被缓存成单例了 —— 原 switch 是逐次 new`);
    assert.equal(typeof x.launchUrl, 'function', `${p} 的适配器没有 launchUrl`);
    classes[p] = x.constructor.name;
  }
  // 逐家钉住类名:这次是收口重构,分发结果一个都不许变。
  assert.deepEqual(classes, {
    cryptogame: 'CryptoGameAggregator',
    elitehubz: 'EliteHubzAggregator',
  });
});

test('adapterOf:未登记的供应商与原型链上的名字都返回 undefined', () => {
  assert.equal(adapterOf('fourth'), undefined);
  assert.equal(adapterOf('toString'), undefined, '裸对象索引会把 Object.prototype 上的名字当成登记项');
  assert.equal(adapterOf('constructor'), undefined);
});

// ── launch.ts 不再有任何按厂商的分支 ───────────────────────────────────────────
test('**launch.ts 没有 switch(game.provider) / case *_PROVIDER / 任何 *_PROVIDER 常量**,按登记表分发,未登记抛「暂不支持」', () => {
  const src = code(read(LAUNCH));
  assert.doesNotMatch(src, /switch\s*\(\s*game\.provider/, 'switch 回来了');
  assert.doesNotMatch(src, /case\s+\w*_PROVIDER/, 'case 分支回来了');
  assert.doesNotMatch(src, /\w+_PROVIDER\b/, 'launch.ts 里出现了 *_PROVIDER 常量 —— 又长出按厂商的分支');
  const body = regionFrom(src, 'export async function launchProviderGame(', 'export function isProviderGameCode(', 'launch 分发');
  assert.match(body, /const adapter = adapterOf\(game\.provider\);/, '没按登记表分发');
  assert.match(body, /if \(!adapter\) throw new Error\(`暂不支持的游戏供应商: \$\{game\.provider\}`\);/, '未登记的供应商没有明确报错(会变成 undefined 上调方法的裸 500)');
  assert.match(body, /return adapter\.aggregator\(\)\.launchUrl\(args\);/, '拿到适配器却没调它的 launchUrl');
});

// ── 前缀只有一处事实源 ────────────────────────────────────────────────────────
test('**providerGameCode 是平台游戏码的唯一构造点**:在册各家与未登记的下一家', () => {
  assert.equal(providerGameCode('cryptogame', 'sanguo'), 'cg:sanguo');
  assert.equal(providerGameCode('elitehubz', 'aviator'), 'eh:aviator');
  // 未登记走 capsOf 的安全侧:前缀 = 供应商名本身,绝不落进存量的 pp 域
  assert.equal(providerGameCode('fourth', 'x'), 'fourth:x');
});

test('**providerGames.ts 里没有第二份前缀字面量**:各 xxCode 与种子建行都走 providerGameCode', () => {
  const games = code(read(GAMES));
  // **前缀清单从能力表动态取**(task-14):原来写死 `(pp|cg|eh)`,下一家用了别的前缀
  // 再自己拼一遍时,这两条照样全绿 —— 而后果正是这条守卫要防的「幂等锚有了第二份」。
  const prefixes = [...new Set(Object.values(PROVIDER_CAPS).map((c) => c.codePrefix))];
  assert.ok(prefixes.length >= 2, `前置断言:只取到 ${prefixes.length} 个前缀,能力表塌了`);
  const alt = prefixes.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  assert.doesNotMatch(games, new RegExp('`(' + alt + '):\\$\\{'), 'providerGames.ts 又自己拼前缀了');
  assert.doesNotMatch(games, new RegExp("'(" + alt + "):'"), 'providerGames.ts 出现了前缀字面量');
  for (const [fn, c] of [['cgCode', 'CRYPTOGAME_PROVIDER'], ['ehCode', 'ELITEHUBZ_PROVIDER']] as const) {
    const body = regionFrom(games, `export function ${fn}(externalCode: string): string {`, '\n}', `${fn} 薄封装`);
    assert.match(body, new RegExp(`return providerGameCode\\(${c}, externalCode\\);`), `${fn} 没走 providerGameCode —— 前缀又有了第二份`);
  }
  const cg = regionFrom(games, 'export async function syncCryptoGameCatalog(', 'export interface CatalogEntry', 'cg 种子建行');
  assert.match(cg, /code: providerGameCode\(CRYPTOGAME_PROVIDER, g\.externalCode\),/, 'cryptogame 种子建行没走 providerGameCode');
});

test('**EliteHubz 目录建行与封面登记都走 providerGameCode**(各一条,不合并)', () => {
  const eh = code(read(EH_CATALOG));
  assert.doesNotMatch(eh, /ehCode\(/, 'EH 目录同步又用回了薄封装 —— 建行码的构造点要与另两家同源');
  assert.match(eh, /code: providerGameCode\(ELITEHUBZ_PROVIDER, g\.Code\),/, 'EH 建行没走 providerGameCode');
  assert.match(eh, /covers\.push\(\{ code: providerGameCode\(ELITEHUBZ_PROVIDER, g\.Code\), url: thumb\.trim\(\) \}\)/, 'EH 封面登记的码没走 providerGameCode(与建行码不同源会让封面挂不到游戏上)');
});

// ── 纯表必须保持纯:零 import ──────────────────────────────────────────────────
test('**providerCapabilities.ts 零 import**(server-only / prisma / providerGames 都进不来;本文件能 import 它就是证明)', () => {
  const src = code(read(CAPS));
  assert.doesNotMatch(src, /^\s*import\s/m, 'providerCapabilities.ts 出现了 import —— 纯表不再纯,且与 providerGames.ts 互引会在 CJS 下把键静默变成 "undefined"');
  assert.doesNotMatch(src, /server-only/);
  // 服务端表则**必须**是 server-only 的:它引着 prisma 链,进了客户端包会炸。
  assert.match(read(REGISTRY), /^import 'server-only';/m, 'providerRegistry.ts 丢了 server-only');
});

// ── 接线:登记了目录同步函数**且**有调度任务的家,scheduler.ts 必须真的调那个函数(裁定①)──
// 不是「每个登记了同步函数的家都要有调度任务」:曾经的直连 PP 就登记了同步函数却零调度任务
//(它那 8 款由 prisma/seed.ts 建行),而**不为让守卫绿而去给它造一个任务**。那家已退役,
// 判定仍按「这家在 scheduler.ts 里有没有 `provider: 'x'` 的任务」决定要不要查 —— 下一家同理。
test('**有调度任务的供应商,scheduler.ts 里必须有任务调它登记的目录同步函数**(逐家;无任务的家不在判定内)', () => {
  const sched = code(read('src/lib/scheduler.ts'));
  const withJobs = new Set([...sched.matchAll(/^\s+provider: '([^']+)',/gm)].map((m) => m[1]));
  assert.ok(withJobs.has('cryptogame') && withJobs.has('elitehubz'), `前置断言:scheduler.ts 里带 provider 字段的任务只剩 ${[...withJobs].join(',')},扫描面塌了`);
  let checked = 0;
  for (const [p, caps] of Object.entries(PROVIDER_CAPS)) {
    if (!caps.catalogSync || !withJobs.has(p)) continue;
    checked++;
    assert.match(sched, new RegExp(`\\b${caps.catalogSync}\\(`),
      `供应商 ${p} 在 scheduler.ts 有调度任务,却没有任何任务调它登记的目录同步函数 ${caps.catalogSync}() —— 登记了没接线,目录永远不更新且零报错`);
  }
  assert.ok(checked >= 2, `前置断言:只查到 ${checked} 家,守卫空转`);
});
