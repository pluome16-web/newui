import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { capsOf, PROVIDER_CAPS, providerGameCode } from '../src/lib/providerCapabilities';

// 供应商能力登记(2026-08-07 收口)。原来返佣订阅者里写死 `provider === 'cryptogame'`,
// 两处后果都不小:下一家会落进存量的 `pp` 幂等域(重投双发/误抑制),以及若它也是
// 1 注 N 派彩,会按首个派彩快照计提返佣 → 净亏高估 → 超额发钱且零报错。
//
// 本组的第一要务是**证明这次改动没有改变任何既有行为**。

test('**在册各家的能力与改动前逐字相同**(这次是收口重构,不是改行为)', () => {
  // 用全量深比较是有意的:**加新能力字段时这条会红**,逼人回来确认既有几家该填什么 ——
  // 默认值悄悄套到存量供应商身上,正是「改了口径而没人发现」的形态。
  // 2026-09-04(task-13)加了 `catalogSync`(目录同步函数名):cryptogame 是 providerGames.ts 里的
  // 种子同步,EliteHubz 是 integrations/elitehubz/catalog.ts 的真拉接口。
  // 2026-09-05(T15)加了 `vendorCurrencyGate`(上架受不受厂牌币种闸管):
  // cryptogame 是**直连供应商**,它自己就是那一家、没有「厂牌」这一层 → false;
  // EliteHubz 是**聚合商**,一家网关下 13 个厂牌、币种逐厂牌不同 → true。
  // ⚠️ 给 cryptogame 填 true 的后果不是报错,是它每一款游戏都永远显示「币种未同步」。
  // 2026-09-08(战役「注单编号与状态」T02,裁决 D-105)加了 `settlementSignal`
  //(这家**怎么告诉我方「这一局结了」**):
  // cryptogame 的结算信号**只走派彩路径**,输局天然一行都不产生(取证:`providerRoundGapSpec`
  // 的 `PROVIDER_GAP_NOTE.cryptogame`「全输局天然没有终结事件」;`cryptogame/wallet.ts`
  // 只落 BET/WIN/REFUND,没有完结锚)→ `payoutOnly`;
  // EliteHubz 有独立的「局已完结」动词,不发钱也落 `COMPLETE` 行 → `explicit`。
  // ⚠️ 给 cryptogame 填 `explicit` 的后果不是报错,是它**每一笔输局**都显示「待结算」
  // 并在阈值后标黄 —— 而输局是这家最常见的正常结局,一页里有一行永远黄着整页就没人看了。
  assert.deepEqual(capsOf('cryptogame'), { codePrefix: 'cg', multiWinPerRound: true, compositeRoundRef: true, catalogSync: 'syncCryptoGameCatalog', vendorCurrencyGate: false, settlementSignal: 'payoutOnly' });
  assert.deepEqual(capsOf('elitehubz'), { codePrefix: 'eh', multiWinPerRound: true, compositeRoundRef: true, catalogSync: 'syncEliteHubzCatalog', vendorCurrencyGate: true, settlementSignal: 'explicit' });
});

test('**平台游戏码只从这里拼**(task-13):各家前缀与改动前 cgCode/ehCode 的产出逐字相同', () => {
  assert.equal(providerGameCode('cryptogame', 'sanguo'), 'cg:sanguo');
  assert.equal(providerGameCode('elitehubz', 'SBOBET_101'), 'eh:SBOBET_101');
});

test('**存量事件不带 provider 时仍回 pp** —— 已落库的 `pp:{txRef}` 锚一个都不能变', () => {
  // 2026-09-04:`pp` 那家(我方直连的 PP 电子模拟器)整家退役,已从 `PROVIDER_CAPS` 删除;
  // 回落档 `LEGACY_CAP` **刻意保留**,因为队列里的存量事件重放时必须拼出与当年逐字相同的锚。
  // 也钉住它**不在**在册表里 —— 否则退役会在启动/拨测/出站分类那几张动态枚举的表里悄悄复活。
  assert.ok(!('pragmatic' in PROVIDER_CAPS), '退役的那家又回到在册能力表里了');
  assert.equal(capsOf(undefined).codePrefix, 'pp');
  assert.equal(capsOf(null).codePrefix, 'pp');
  assert.equal(capsOf('').codePrefix, 'pp');
});

test('**未登记的下一家:前缀用它自己的名字,绝不落进 pp 的幂等域**', () => {
  const c = capsOf('somenewvendor');
  assert.equal(c.codePrefix, 'somenewvendor');
  assert.notEqual(c.codePrefix, 'pp', '撞进 PP 的锚域 = 重投双发或该发的被误判成已发');
  assert.notEqual(c.codePrefix, 'cg');
});

test('**未登记的下一家默认重查整局**(安全侧:从我方账本重算总是准的,快照才是近似)', () => {
  assert.equal(capsOf('somenewvendor').multiWinPerRound, true,
    '默认走快照的话,下一家若是 1 注 N 派彩会静默超额发返佣');
});

// ── 结构守卫:在库的供应商必须登记 ────────────────────────────────────────
test('**providerGames 里每个 *_PROVIDER 常量都必须在能力表里**(漏登记 = 走兜底,静默)', () => {
  const src = readFileSync('src/lib/providerGames.ts', 'utf8');
  const consts = [...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
  assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了`);
  for (const p of consts) {
    assert.ok(PROVIDER_CAPS[p], `供应商 ${p} 没有登记在 PROVIDER_CAPS(src/lib/providerCapabilities.ts)—— 它会走兜底档,而没有任何信号`);
  }
});

// 反方向(task-13 起键改成字面量后才需要):表里每个键都必须是某个 *_PROVIDER 常量的值 ——
// 键打错一个字母(`elitehubs`)时,上面那条会红在「elitehubz 没登记」,这条红在「elitehubs 是谁」,两边一起说清。
test('**PROVIDER_CAPS 里每个键都对应 providerGames 的一个 *_PROVIDER 常量**(字面量键不许拼错)', () => {
  const src = readFileSync('src/lib/providerGames.ts', 'utf8');
  const consts = new Set([...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]));
  for (const k of Object.keys(PROVIDER_CAPS)) {
    assert.ok(consts.has(k), `PROVIDER_CAPS 里的键「${k}」在 providerGames.ts 里没有对应的 *_PROVIDER 常量 —— 键写错了,或常量被删了表没跟`);
  }
});

// ── 接线守卫(纯函数测试看不见调用点,②⁗)────────────────────────────────
test('**返佣订阅者不许再写死厂商名**', () => {
  const src = readFileSync('src/lib/promoSubscribers.ts', 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.match(src, /capsOf\(/, '没接能力表');
  assert.doesNotMatch(src, /provider === 'cryptogame'/, '又写死厂商名了 —— 下一家会静默走错档');
  assert.doesNotMatch(src, /provider: 'cryptogame'/, '重查整局的查询写死了厂商,下一家查不到自己的注');
  // 「重查整局走 multiWinPerRound」那条随旧逐局返佣订阅者一起删除(2026-09-17,守卫退休条款 ①:它断的代码已不存在)。
});
