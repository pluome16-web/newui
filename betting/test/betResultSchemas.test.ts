import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GAMES, resultSchemaFor, storedResultSchemaFor } from '../src/games/registry';
import { betResultSchemaFor, assertBetResult, checkBetResult, buildLotteryBetResult, LOTTERY_BET_RESULT } from '../src/lib/betResultSchemas';
import type { PlayContext } from '../src/games/types';
import { PROVIDER_CAPS } from '../src/lib/providerCapabilities';

// 结果字段字典(地基批 2 · 兑现 ADR-18「不许裸 JSON」)· 守卫
//
// ── 这些断言到底在防什么 ──────────────────────────────────────────────────
// 「每个 def 都有 resultSchema」是 typecheck 的事,不在这里重复。抓不到的是
// **字典与产出脱钩**:有人给 dice 的 result 多塞一个字段、或把 `landed` 改名成
// `face`,而字典没跟着改 —— 类型系统看不见(result 是 `Record<string, unknown>`),
// 页面照常渲染,只有下游(营销条件 / AI 特征 / 对账)某天才发现字段对不上。
// 所以这里**真的把 play() 跑起来**,拿产出去喂字典。

const PARAMS: Record<string, Record<string, unknown>> = {
  dice: { target: 50, direction: 'over' },
  limbo: { target: 2 },
  coinflip: { side: 'heads' },
  plinko: { rows: 12, risk: 'medium' },
};

function ctxFor(code: string, nonce: number, edgeBps: number): PlayContext {
  return { serverSeed: 'a'.repeat(64), clientSeed: `cs-${code}`, nonce, params: PARAMS[code], houseEdgeBps: edgeBps };
}

test('每个自研游戏都有参数夹具 —— 新增游戏必须在此补一行,否则下面的对拍是空转', () => {
  assert.deepEqual(GAMES.map((g) => g.code).sort(), Object.keys(PARAMS).sort());
});

// 核心:**产出必须过自己的字典**。跑 40 手不是为了跑量,是为了**真的走到不同分支** ——
// 只跑一手的话,「只在某一种结果下才出现的字段」漏进字典也照样绿。
//
// 「不同分支」逐游戏定义,不能一刀切成「输赢都要有」:plinko 的每个槽赔率都 > 0、
// 而它的 win 判据就是 `multiplier > 0`,所以**它永远不输**(实测 40 手全 true)。
// 一刀切的话这条守卫会红在一个正确的实现上,而修法多半是把断言删掉 —— 那就等于
// 白写。对 plinko 换成「至少落到两个不同的槽」,盯的仍然是同一件事:字段被走遍。
const COVERAGE: Record<string, { of: (o: { win: boolean; result: Record<string, unknown> }) => unknown; why: string }> = {
  dice: { of: (o) => o.win, why: '输赢两条分支' },
  limbo: { of: (o) => o.win, why: '输赢两条分支' },
  coinflip: { of: (o) => o.win, why: '输赢两条分支' },
  plinko: { of: (o) => o.result.bucket, why: '至少两个不同落槽(它永不输:每槽赔率都 > 0)' },
};

test('play() 的产出符合各自的 resultSchema,且对拍真的走到了不同分支', () => {
  for (const g of GAMES) {
    const cov = COVERAGE[g.code];
    assert.ok(cov, `${g.code} 没声明覆盖判据 —— 新增游戏必须补,否则对拍是空转`);
    const seen = new Set<unknown>();
    for (let n = 1; n <= 40; n++) {
      const out = g.play(ctxFor(g.code, n, g.edgeBps));
      const r = g.resultSchema.safeParse(out.result);
      assert.equal(r.success, true, `${g.code} nonce=${n} 不过字典:${r.success ? '' : JSON.stringify(r.error.issues)}`);
      seen.add(cov.of(out));
    }
    assert.ok(seen.size >= 2, `${g.code} 40 手没覆盖到${cov.why},这轮对拍没意义`);
  }
});

// 每份字典必须是 strict 的。**两层都要**:def 自己严,registry 再兜一次 ——
// zod 的 `.extend()` 会继承 base 的宽严(实测:strict base extend 后仍拒多余字段,
// loose base extend 后照样放行),所以只靠 registry 那句 `.strict()` 的话,
// 「有人写了个不严的 def」会被兜住;而只靠 def 自己严的话,兜底那句看起来像废话、
// 某天就会被当成冗余删掉 —— 删掉之后第一个写松字典的人就静默漏了。
test('每份产出字典都是 strict 的(不许有人写一个放行未知字段的 def)', () => {
  for (const g of GAMES) {
    const out = g.play(ctxFor(g.code, 11, g.edgeBps));
    assert.equal(
      g.resultSchema.safeParse({ ...out.result, sneaky: 1 }).success, false,
      `${g.code} 的 resultSchema 不是 .strict() —— 未声明字段会静默混进结果`,
    );
  }
});

test('落库形状 = 产出 + win/multiplier,且多一个字段就被拒(strict 才是「不许裸 JSON」的实际含义)', () => {
  for (const g of GAMES) {
    const out = g.play(ctxFor(g.code, 7, g.edgeBps));
    const stored = { ...out.result, win: out.win, multiplier: out.multiplier };
    assert.equal(storedResultSchemaFor(g.code)!.safeParse(stored).success, true, g.code);
    assert.equal(storedResultSchemaFor(g.code)!.safeParse({ ...stored, sneaky: 1 }).success, false, `${g.code} 多余字段应被拒`);
    // 缺 win/multiplier 也要拒 —— 引擎那次 merge 不是可选的。
    assert.equal(storedResultSchemaFor(g.code)!.safeParse(out.result).success, false, `${g.code} 缺 win/multiplier 应被拒`);
    // 两个形状必须分开:拿「产出字典」去校验落库对象必须红。
    // (plinko 的产出里本来就有同名 multiplier,extend 覆盖同值,不适用这条。)
    if (g.code !== 'plinko') {
      assert.equal(resultSchemaFor(g.code)!.safeParse(stored).success, false, `${g.code} 产出字典不该接受落库形状`);
    }
  }
});

test('betResultSchemaFor 分流:自研 / 三方 / 彩票 / 认不出', () => {
  assert.equal(betResultSchemaFor('dice').kind, 'schema');
  // 三方:#164 契约 result 恒为 null,没有字典可言,也不该有
  assert.equal(betResultSchemaFor('cg:sweetbonanza').kind, 'provider-null');
  assert.equal(betResultSchemaFor('eh:aviator').kind, 'provider-null');
  assert.equal(betResultSchemaFor('dice', 'provider').kind, 'provider-null');
  // 彩票 code 形如 hk6:tema,必须落到彩票字典而不是 unknown
  const lot = betResultSchemaFor('hk6:tema');
  assert.equal(lot.kind, 'schema');
  assert.equal(lot.kind === 'schema' && lot.schema, LOTTERY_BET_RESULT);
  // 认不出 ≠「没有约束所以放行」,调用方要能区分
  assert.equal(betResultSchemaFor('nope').kind, 'unknown');
});

test('彩票字典拒绝非法结算态与多余字段', () => {
  const ok = { drawId: 'd1', issue: '2026-076', play: 'tema', option: '07', outcome: 'WON' };
  assert.equal(LOTTERY_BET_RESULT.safeParse(ok).success, true);
  assert.equal(LOTTERY_BET_RESULT.safeParse({ ...ok, outcome: 'PENDING' }).success, false);
  // 设计文档初稿就手抄猜错过一次,把 oddsMilli 写进 result —— 它其实在 multiplier 上
  assert.equal(LOTTERY_BET_RESULT.safeParse({ ...ok, oddsMilli: 4750 }).success, false);
});

test('assertBetResult:不过就抛,且三方/未知不抛(闸的形状本身)', () => {
  const g = GAMES[0];
  const out = g.play(ctxFor(g.code, 5, g.edgeBps));
  const stored = { ...out.result, win: out.win, multiplier: out.multiplier };
  assert.doesNotThrow(() => assertBetResult(g.code, stored, 'inhouse'));
  assert.throws(() => assertBetResult(g.code, { ...stored, sneaky: 1 }, 'inhouse'), /结果字段与字典不符/);
  assert.throws(() => assertBetResult(g.code, out.result, 'inhouse'), /结果字段与字典不符/); // 缺 win/multiplier
  // 三方 result 恒 null、未知 code 交给调用方判 —— 都不该在这道闸上抛
  assert.doesNotThrow(() => assertBetResult('cg:x', null, 'provider'));
  assert.doesNotThrow(() => assertBetResult('nope', { whatever: 1 }));
});

// ── 接线守卫 ────────────────────────────────────────────────────────────────
// 上面全是纯判定。判定再严,**没接到写入点上就是一份没人读的字典**(假配置面的
// 标准形态)。
//
// **产出 `bet.settled.result` 的路径一共三条,不是两条** —— 初版守卫只钉了两条,
// 断言文本还写着「两条写入路径」,等于用守卫把一个错误说法固定了下来
// (2026-08-02 自审查「数同类」时查出)。三条各用各的闸,理由见 betResultSchemas 文件头。
test('三条 emit 路径都有闸,且各自是对的那一种', () => {
  const engine = readFileSync('src/games/engine.ts', 'utf8');
  const lottery = readFileSync('src/lib/lottery.ts', 'utf8');
  const backfill = readFileSync('src/lib/promoBackfill.ts', 'utf8');

  // ① 自研引擎:运行期抛(result 来自裸对象,类型拦不住;半径 = 一玩家一注)
  assert.match(engine, /assertBetResult\(def\.code, storedResult, 'inhouse'\)/, '自研引擎没接闸');
  // 落库与 emit **各引用一次同一个变量**,共两处。分别构造的话「校验过的」和
  // 「写出去的」可以是两个不同的东西 —— 闸看着接了,漏的还是漏。
  assert.equal((engine.match(/result: storedResult,/g) ?? []).length, 2, '落库与 emit 没有共用同一个已过闸对象');

  // ② 彩票:编译期构造器。**必须不是运行期抛** —— 结算是批量后台作业且调用方
  //    try/catch 吞异常,抛 = 整期永久不派彩且零信号(批 2 自审查出的 P1)。
  assert.match(lottery, /buildLotteryBetResult\(\{/, '彩票没走类型化构造器');
  assert.match(lottery, /result: betResult,/, '彩票 emit 没用构造出来的对象');
  assert.doesNotMatch(lottery, /assertBetResult\(/, '彩票不许用会抛的闸:整期回滚 + 调用方吞异常 = 永久静默停派彩');

  // ③ 补漏:计数不拦 —— 读的是存量行,抛会卡死作业,跳会静默少发
  assert.match(backfill, /checkBetResult\(/, '补漏路径没有任何结果校验 —— 存量形状漂移在这条路上完全无声');
  assert.doesNotMatch(backfill, /assertBetResult\(/, '补漏不许用会抛的闸:一条老行会让补漏作业永久卡死');
  // 钉**赋值**而不是钉名字:`legacyResultRows` 在 interface 声明里也出现,
  // 只匹配名字的话「把它从返回值里删掉」照样绿(2026-08-02 证伪实测 ②ˣ)。
  assert.match(backfill, /legacyResultRows: bs\.legacy/, '不合规条数没有抬进汇总 —— 计了没人看见等于没计');
});

test('彩票构造器把字段集钉死在编译期(运行期再校一次作为回归锚)', () => {
  const ok = buildLotteryBetResult({ drawId: 'd1', issue: '2026-076', play: 'tema', option: '07', outcome: 'LOST' });
  assert.equal(LOTTERY_BET_RESULT.safeParse(ok).success, true);
  // 构造器的类型 = 字典的推断类型:两者脱钩的话这条会红
  assert.deepEqual(Object.keys(ok).sort(), ['drawId', 'issue', 'option', 'outcome', 'play']);
});

test('checkBetResult 不抛,只报结论(补漏路径靠它)', () => {
  const g = GAMES[0];
  const out = g.play(ctxFor(g.code, 9, g.edgeBps));
  const stored = { ...out.result, win: out.win, multiplier: out.multiplier };
  assert.equal(checkBetResult(g.code, stored, 'inhouse').ok, true);
  const bad = checkBetResult(g.code, { ...stored, sneaky: 1 }, 'inhouse');
  assert.equal(bad.ok, false);
  assert.match(bad.ok === false ? bad.issues : '', /sneaky/);
  // 存量老局常见形态:空对象 / null —— 必须是「不合规」而不是抛
  assert.equal(checkBetResult(g.code, {}, 'inhouse').ok, false);
  assert.equal(checkBetResult(g.code, null, 'inhouse').ok, false);
  assert.equal(checkBetResult('nope', { anything: 1 }).ok, true); // 认不出 → 无从判定,不算不合规
});

// ── 三方前缀按能力表判,不写死(2026-09-04,task-13 裁定②)──────────────────────
// 之前写死 `cg:` / `pp:`,**漏了 `eh:`**:EliteHubz 的注单码形如 `eh:aviator`,恰好匹配彩票那条正则,
// 被当成彩票形状去校验 → result 为 null → 在促销补漏里计进「legacy」。第四家接进来同样不认识。
test('各家前缀都被认成三方(含 eh:),逐家各一条;彩票与自研不受影响', () => {
  assert.ok(Object.keys(PROVIDER_CAPS).length >= 2, '前置断言:能力表少于两家,扫描面塌了');
  for (const [p, c] of Object.entries(PROVIDER_CAPS)) {
    assert.deepEqual(betResultSchemaFor(`${c.codePrefix}:anything`), { kind: 'provider-null' },
      `供应商 ${p} 的前缀 ${c.codePrefix}: 没被认成三方 —— 它的注单会被当成彩票/未知去校验`);
  }
  // 显式再钉 eh:(就是这条漏过),不靠上面的循环
  assert.deepEqual(betResultSchemaFor('eh:aviator'), { kind: 'provider-null' });
  assert.equal(betResultSchemaFor('hk6:tema').kind, 'schema', '彩票仍走彩票字典');
  assert.equal(betResultSchemaFor('dice').kind, 'schema', '自研仍走自研字典');
  const src = readFileSync('src/lib/betResultSchemas.ts', 'utf8').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.doesNotMatch(src, /startsWith\('(cg|pp|eh):'\)/, '又把前缀写死回去了 —— 事实源只有 PROVIDER_CAPS.codePrefix');
  assert.match(src, /PROVIDER_CAPS/, '没读能力表');
});
