import test from 'node:test';
import assert from 'node:assert/strict';
import { providerKeys, landingOf } from './providerLandings';
import { readFileSync } from 'node:fs';
import { TRIGGER_EVENTS_2A } from '../src/lib/promoRules';
import { BET_TRIGGER_SCOPE_NOTE } from '../src/lib/promoScopeCopy';
import { listSubscribers } from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';

// 投注类活动规则的**覆盖面**(2026-09-02 盘点)。
//
// `bet.settled` 只有自研引擎与六合彩两个 emit 源;三方游戏(cryptogame / EliteHubz)
// 发的是 `bet.placed` 与 `round.settled`。所以**三方的注不触发任何投注类活动规则**,
// 而运营完全配得出一条只针对三方游戏的规则 —— 活动开着、玩家一分拿不到、零报错。
//
// 此前唯一的"防线"是 `promoRules.ts` 的一句注释,说「向导的游戏选择器据此只列自研+彩票
// (`betTriggerGames`)」—— 实查:**那个东西全仓不存在,只有这句注释本身**。
// 也就是当时声称的防线从来没有过(纪律 ②ᵇ:指着不存在的东西的「已做」)。
//
// 现在的防线是**把它说给运营听**,而这三条守卫钉住那句话不会与代码事实脱节。

// 「`bet.settled` 的 emit 源恰好是自研引擎与六合彩」已并进 test/singleSiteRegistry.test.ts G2-03
// (2026-09-11 T09,精确模式:少一处也红)。覆盖面变了 → 那一行红 → 逼给运营看的那句话跟着改。

test('执行器订阅的事件 = 放行的触发事件,两边不许分叉', () => {
  // 文案说的是「投注触发只覆盖自研+六合彩」,而这句话成立的前提是
  // **执行器只订 `bet.settled`**。哪天它也订了 `bet.placed` 或 `round.settled`,
  // 三方就覆盖上了,这句话当场变成错的 —— 那时这条必须红。
  ensurePromoSubscribers();
  const exec = listSubscribers().find((s) => s.name === 'promo-executor');
  assert.ok(exec, '找不到 promo-executor 订阅者 —— 这条守卫在空转');
  assert.deepEqual([...exec!.events].sort(), [...TRIGGER_EVENTS_2A].sort(),
    '执行器订阅的事件与放行清单分叉了 —— 覆盖面变了,后台那句话要跟着改');
});

test('后台把这句话渲染给运营看,而且在默认可见的地方', () => {
  // ⚠️ 2026-09-11 重写:落点从列表页换成积木台(四步向导那一版已退役)。
  // **判据没变**:这句话必须在运营**选了「每注结算」的那一刻**就看得到,
  // 而不是收在某个折叠块里 —— 收起来等于没说,而它挡的正是
  // 「配了一条只对三方游戏生效的投注活动,活动开着、玩家一分拿不到、零报错」。
  const src = readFileSync('src/app/admin/promo-rules/PromoBuilder.tsx', 'utf8');
  assert.match(src, /\{BET_TRIGGER_SCOPE_NOTE\}/,
    '积木台没有渲染这句话 —— 那它就只是一个没人读的常量,和写在注释里没区别');
  // **不许塞进折叠区**:积木台里它挂在「选了每注结算」的条件渲染上,默认可见。
  assert.match(src, /trigger === 'trigger\.bet' \? \([\s\S]{0,400}?BET_TRIGGER_SCOPE_NOTE/,
    '这句话没有挂在「选了每注结算」那一刻 —— 运营配完才被告知等于没说');
  assert.ok(!/Collapse[\s\S]{0,200}?BET_TRIGGER_SCOPE_NOTE/.test(src),
    '这句话被收进折叠块了 —— 默认收起 = 运营看不到 = 没说');
  // 积木面板上那块「每注结算」触发积木自己也要带这句话的短版(悬停即见)。
  const blocks = readFileSync('src/lib/promoBlocks.ts', 'utf8');
  assert.match(blocks, /三方游戏不产生逐注事件|三方游戏的注不触发/,
    '「每注结算」那块积木的说明里没提覆盖面 —— 运营挑积木的那一刻就该知道');
});

test('这句话不许写 markdown —— antd 不解析,会显示成字面星号', () => {
  assert.ok(!/\*\*/.test(BET_TRIGGER_SCOPE_NOTE),
    `文案里有字面星号:${BET_TRIGGER_SCOPE_NOTE}`);
  assert.match(BET_TRIGGER_SCOPE_NOTE, /没有任何报错|零报错/,
    '没说出"零报错"这一点 —— 而那正是它危险的地方:运营以为配好了');
});

// 「删一个机制,除了删代码,还要 grep 它在运营文案里的名字」的**镜像**:
// 加一家供应商,也要回到运营文案里点名它。原来这里写死了各家的名字 ——
// 第四家接进来时这条照样全绿,而运营读到「三方游戏」时不知道自己接的那家算不算。
// 名字取自落点登记的 `copyName`(文案里的写法与 provider 键往往不同)。
test('这句话逐家点名三方供应商(按落点登记的 copyName 动态枚举)', () => {
  // 自研与六合彩不是供应商,逐条写在这里
  for (const name of ['自研', '六合彩']) {
    assert.ok(BET_TRIGGER_SCOPE_NOTE.includes(name), `这句话里没点名「${name}」`);
  }
  let named = 0;
  for (const p of providerKeys()) {
    const { copyName } = landingOf(p);
    assert.ok(BET_TRIGGER_SCOPE_NOTE.includes(copyName),
      `这句话里没点名「${copyName}」(供应商 ${p})—— 运营读到「三方游戏」时不知道自己接的那家算不算`);
    named += 1;
  }
  assert.ok(named >= 2, `前置断言:只核到 ${named} 家供应商,落点登记塌了`);
});
