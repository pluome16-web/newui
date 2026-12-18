import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHALLENGE_ALL_GAMES, gameOptionsFor } from '../src/lib/promoBlocks';
import { join } from 'node:path';
import { promoEventInputFor, basisCentsFor, depositIndexOf } from '../src/lib/promoEventInput';
import { formulaBasisField, TRIGGER_EVENTS_2A, type Formula } from '../src/lib/promoRules';
import { EVENT_TYPES } from '../src/lib/eventTypes';
import { BET_TRIGGER_GAMES } from '../src/lib/promoBlocks';
import { promoKindOf, playerActionOf, betTermsOf, PROMO_KINDS } from '../src/lib/promoPlayer';
import { GAMES } from '../src/games/registry';
import { regionFrom } from './sliceAt';

// 投注触发(地基批 1)的守卫。**判定口径一律喂真实 payload 形状跑**(改动纪律 ②ˣ):
// grep 能证明某个符号出现过,永远证明不了它此刻指的是什么 —— 上一次靠 grep 判"已修复"
// 而告警一直在响的教训(upstreamCatalog),就是这么来的。

/** 玩家可见面守卫用的投注规则 spec(与模板产出同形)。 */
const BET_SPEC_FOR_PLAYER = {
  trigger: { kind: 'event', event: 'bet.settled' },
  window: { startsAt: '2026-08-01T00:00:00.000Z', endsAt: null },
  conditions: [
    { field: 'event.game', op: 'eq', value: 'dice' },
    { field: 'event.win', op: 'eq', value: true },
    { field: 'event.betUsdCents', op: 'gte', value: 1000 },
  ],
  actions: [{ type: 'grantLockedBonus', amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '2000' }, params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  limits: { perUser: { max: 5, period: 'day' } },
  budgetRef: { kind: 'rule', mode: 'strict' },
};

const BET_PAYLOAD = {
  game: 'dice', kind: 'inhouse', currency: 'USD',
  betCents: '2000', payoutCents: '4000', win: true, multiplier: 2,
  result: {}, roundId: 'round-1',
};

test('输入映射:投注事件 → bet 输入(锚取业务事实键 roundId)', () => {
  const r = promoEventInputFor('bet.settled', BET_PAYLOAD, 'ev-1');
  assert.ok(r.ok, '合法投注事件应映射成功');
  assert.deepEqual(r.input, {
    kind: 'bet', anchor: 'round-1', betUsdCents: 2000n, payoutUsdCents: 4000n,
    // 批 3:逐注事件只有自研与彩票会发,所以厂商恒为 inhouse。
    win: true, outcome: 'WON', game: 'dice', multiplier: 2, provider: 'inhouse',
  });
});

// ── 三态事实(游戏挑战活动的输入,2026-08-03)────────────────────────────────
// `win` 是两态的:和局(退本金)在它眼里长得和输一模一样,plinko 弹进 0.2 倍的槽也是 true。
// 带状态活动只看 `outcome` —— 按**净额**判。这三条断的是三种错发结局。
test('**和局 → DRAWN**(退本金),不是 LOST —— 否则连中两次遇和局就前功尽弃', () => {
  const r = promoEventInputFor('bet.settled', { ...BET_PAYLOAD, payoutCents: '2000', win: false, multiplier: 1 }, 'e');
  assert.ok(r.ok && r.input.kind === 'bet');
  assert.equal(r.input.outcome, 'DRAWN');
  assert.equal(r.input.win, false, 'win 仍是供应商口径,两个字段不是同一件事');
});

test('**中了但净亏 → LOST**(plinko 0.2 倍)—— 跟着 win 走的话连中活动每注都中', () => {
  const r = promoEventInputFor('bet.settled', { ...BET_PAYLOAD, game: 'plinko', payoutCents: '400', win: true, multiplier: 0.2 }, 'e');
  assert.ok(r.ok && r.input.kind === 'bet');
  assert.equal(r.input.outcome, 'LOST', '净亏的注被算成「中」= 白送钱');
});

test('未中 → LOST(基线,三态齐活)', () => {
  const r = promoEventInputFor('bet.settled', { ...BET_PAYLOAD, payoutCents: '0', win: false }, 'e');
  assert.ok(r.ok && r.input.kind === 'bet' && r.input.outcome === 'LOST');
});

test('输入映射:roundId 缺失时退回事件行 id(锚不能为空)', () => {
  const { roundId: _drop, ...noRound } = BET_PAYLOAD;
  const r = promoEventInputFor('bet.settled', noRound, 'ev-2');
  assert.ok(r.ok && r.input.kind === 'bet' && r.input.anchor === 'ev-2', '没有业务键时必须退回事件 id,不能没有锚');
});

test('输入映射:非 USD 投注 fail-closed(不换算、可计数)', () => {
  const r = promoEventInputFor('bet.settled', { ...BET_PAYLOAD, currency: 'CNY' }, 'ev-3');
  assert.ok(!r.ok && r.reason === 'non-usd',
    '非 USD 必须走 non-usd 分支 —— 拿汇率近似出一个基数去发钱,是账目自洽但金额错的静默形态');
});

test('输入映射:坏 payload 与未知事件型各走各的分支', () => {
  assert.equal(promoEventInputFor('bet.settled', { ...BET_PAYLOAD, betCents: '0' }, 'e').ok, false);
  assert.equal(promoEventInputFor('bet.settled', { ...BET_PAYLOAD, win: 'yes' }, 'e').ok, false);
  const un = promoEventInputFor('vip.levelup', {}, 'e');
  assert.ok(!un.ok && un.reason === 'unsupported');
});

test('输入映射:充值事件口径与旧执行器逐字一致', () => {
  const ok = promoEventInputFor('deposit.credited', { orderId: 'o1', usdCents: '5000', depositIndex: 1 }, 'e');
  assert.ok(ok.ok && ok.input.kind === 'deposit' && ok.input.anchor === 'o1');
  // 旧判据:usdCents<=0 || depositIndex<=0 || !orderId → 不处理
  assert.equal(promoEventInputFor('deposit.credited', { orderId: 'o1', usdCents: '0', depositIndex: 1 }, 'e').ok, false);
  assert.equal(promoEventInputFor('deposit.credited', { orderId: 'o1', usdCents: '5000', depositIndex: 0 }, 'e').ok, false);
  assert.equal(promoEventInputFor('deposit.credited', { usdCents: '5000', depositIndex: 1 }, 'e').ok, false);
});

// ── 基数配对:formulaBasisField ↔ basisCentsFor ──────────────────────────────
// 这两个是**同一件事的两半**(公式想读哪个字段 / 这条事件里那个字段是多少)。
// 一半改了另一半没改,后果是「按错误的基数算钱」:账目自洽、金额是错的、零信号。
test('基数配对:公式声明的字段能在对应事件里取到值,跨事件取 0', () => {
  const bet = promoEventInputFor('bet.settled', BET_PAYLOAD, 'e');
  const dep = promoEventInputFor('deposit.credited', { orderId: 'o1', usdCents: '5000', depositIndex: 3 }, 'e');
  assert.ok(bet.ok && dep.ok);

  const betPct: Formula = { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '2000' };
  const depPct: Formula = { kind: 'percentOf', of: 'event.usdCents', percent: 5, capCents: '2000' };
  assert.equal(basisCentsFor(bet.input, formulaBasisField(betPct)), 2000n, '投注公式在投注事件里取投注额');
  assert.equal(basisCentsFor(dep.input, formulaBasisField(depPct)), 5000n, '充值公式在充值事件里取充值额');
  // 跨事件 → 0 → 上层判 zero-amount 跳过(**不发钱**),而不是拿另一个量顶上
  assert.equal(basisCentsFor(bet.input, formulaBasisField(depPct)), 0n, '充值公式在投注事件里必须取 0');
  assert.equal(basisCentsFor(dep.input, formulaBasisField(betPct)), 0n, '投注公式在充值事件里必须取 0');
  // fixed 不读事件
  assert.equal(basisCentsFor(bet.input, formulaBasisField({ kind: 'fixed', amountCents: '100' })), 0n);
  // ladder 的笔序:投注事件没有"第几笔"语义 → 1
  assert.equal(depositIndexOf(bet.input), 1);
  assert.equal(depositIndexOf(dep.input), 3);
});

// ── 接线断言(纯函数守卫不覆盖接线,②⁗)────────────────────────────────────
test('接线:promo-executor 订阅了 bet.settled', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'promoSubscribers.ts'), 'utf8');
  const i = src.indexOf("name: 'promo-executor'");
  assert.ok(i > 0, 'promo-executor 订阅者不存在');
  // ⚠️ **切到那一行为止,不要用固定字符窗口**(2026-09-12 修)。原来是 `slice(i, i+400)`,
  // 于是**在订阅者上方多写几行注释就会红** —— 当天加整局订阅时撞上了,而订阅本身没动。
  // 固定窗口是个会随无关改动漂的锚。
  const evAt = src.indexOf('events:', i);
  assert.ok(evAt > i && evAt - i < 2000, '找不到 promo-executor 的 events —— 守卫已失去锚点');
  // ⚠️ **不能只切到行尾**(批 4 修,2026-09-19):`events` 加到六型之后换了行,
  // 只切一行的话下面每一条订阅断言都在一个只有 `events: [` 的空串上判 ——
  // **断言全红**(这次是红的,所以看得见;换成负向断言就是恒真而无人察觉,纪律 ②ᵃ)。
  // 现在切到数组闭合那一处,取不到就直接失败,不让它退化成空串。
  const evEnd = src.indexOf(']', evAt);
  assert.ok(evEnd > evAt, '找不到 promo-executor 的 events 数组结尾 —— 守卫已失去锚点');
  const block = src.slice(evAt, evEnd);
  assert.match(block, /'bet\.settled'/,
    'promo-executor 没订阅 bet.settled —— 投注类活动配得出来但永远不会被触发');
  // 批 4a:三方整局。少了它,选了「每局结算」的活动配得出来但永远不触发。
  assert.match(block, /'round\.settled'/,
    'promo-executor 没订阅 round.settled —— 三方整局活动配得出来但永远不会被触发');
  // 批 4:账户类三型。**逐型各一条**(纪律 ②⁷)—— 合并成「至少订了一个账户类事件」的话,
  // 删掉其中一型照样绿,而那一型的活动配得出来、永远不触发、零报错。
  assert.match(block, /'user\.registered'/, 'promo-executor 没订阅 user.registered —— 注册送配得出来但永远不会被触发');
  assert.match(block, /'user\.login'/, 'promo-executor 没订阅 user.login —— 当日首次登录送配得出来但永远不会被触发');
  assert.match(block, /'wallet\.bound'/, 'promo-executor 没订阅 wallet.bound —— 绑定送配得出来但永远不会被触发');
});

// ── 短路的**位置**是承重的,不只是"存在" ────────────────────────────────────
// bet.settled 频率远高于充值。短路若排在业务查询之后,没配投注活动的租户每一注仍要白跑
// riskBand / 预算快照 / tenant / priorGrant / player 五组查询 —— 功能对、成本错,
// 而这种错不会报警,只会让投递越来越慢。所以断言的是**先后顺序**。
test('短路:按事件型筛选必须排在所有业务查询之前', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'promoExecutor.ts'), 'utf8');
  // **按标记定位,不按字面表达式**(②ˣ):候选集合会随功能增加(2026-08-03 加了游戏挑战的
  // progIdx),写死 `if (idx.length === 0) return` 的话,一改条件守卫就去匹配到后面某一行,
  // 于是「短路在业务查询之后」反而被判成通过 —— 这条守卫就是这么先红的。
  const lines = src.split('\n');
  const scLine = lines.findIndex((l) => l.includes('← 短路:零业务查询'));
  assert.ok(scLine > 0, '按事件型筛选后的短路返回不见了');
  assert.match(lines[scLine], /if \(.*length === 0.*\) return;/,
    '标了「短路」的那一行已经不是「没有候选就返回」了 —— 标记与代码脱节比没有标记更糟');
  const shortCircuit = lines.slice(0, scLine + 1).join('\n').length;
  for (const call of ['materializedRiskBands(', 'readBudgetSnapshots(', 'priorGrantCounts(', 'playerContextFor(']) {
    const at = src.indexOf(`await ${call}`);
    assert.ok(at > 0, `${call} 调用点不见了 —— 守卫可能没扫到目标`);
    assert.ok(at > shortCircuit, `${call} 排在短路之前 —— 没有投注活动的租户每注仍会白跑这组查询`);
  }
});

// ── minEventVersion 必须按**事件自己的版本**派生,不能写死 ─────────────────────
// 2026-08-01 实机验收当场抓到的 P0(单测/E2E 全绿也发现不了 —— 它们自己写
// minEventVersion,绕过了服务层的派生):原口径 `EVENT ? 2 : 1` 里的 2 是
// **deposit.credited 的版本**;`bet.settled` 是 v1,规则被打上下限 2 →
// `selectPromoRules` 第一道门直接跳过 → **后台建出来的投注活动永远不发**,
// 而 skip 原因只是 below-min-event-version,不进任何异常计数。
test('minEventVersion:每个触发事件的下限 = 该事件注册表里的版本(不许写死)', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'promoRuleAdmin.ts'), 'utf8');
  const code = src.split('\n').filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*'); }).join('\n');
  assert.match(code, /EVENT_TYPES\[[^\]]*trigger\.event\]\.version/,
    'minEventVersion 不是从事件注册表派生的 —— 写死的数字对别的触发事件必然是错的');
  // 行为面:两个事件的版本确实不同,所以"写死一个数"必然错一个
  const versions = TRIGGER_EVENTS_2A.map((e) => EVENT_TYPES[e].version);
  assert.ok(new Set(versions).size > 1,
    '触发事件的版本目前全都相同 —— 这条守卫暂时挡不住写死;新增事件时要回来复核');
});

// ── 覆盖面:三方游戏不许进选择器 ────────────────────────────────────────────
test('游戏选择器:与自研注册表一致,且不含任何三方游戏', () => {
  const codes = BET_TRIGGER_GAMES.map((g) => g.value).sort();
  const registry = GAMES.map((g) => g.code).sort();
  assert.deepEqual(codes, registry,
    '投注加奖的游戏选项与自研注册表不一致 —— 新增自研游戏要同步这份清单,否则运营选不到它');
  // 三方 provider 的 code 一律不许出现:它们发的是 round.settled,选了也永不触发
  const providerLike = codes.filter((c) => /^(pp|pragmatic|cg|cryptogame)/i.test(c));
  assert.deepEqual(providerLike, [], `三方游戏出现在投注加奖选项里:${providerLike.join(', ')} —— 能配但永不生效`);
});

// ── 玩家可见面(2026-08-01 补:审查抓到的 P1)────────────────────────────────
// 上线时 `ruleToPromo` 的三元把投注规则归进了 `deposit` → 玩家页渲染出
// 「充值按 5% 赠送」+ 按钮「去充值」,而充多少次都不会命中。**与 #227 附带项修过的
// invocation 是同一个缺陷类**,注释就写在 promoPlayer.ts 里,仍然复发了一次 ——
// 根因是加新触发类型时没有「数同类」:玩家可见面也是它的消费方之一。
test('玩家可见面:每种触发形态映射到正确的品类(投注 ≠ 充值)', () => {
  const bet = { ...BET_SPEC_FOR_PLAYER };
  assert.equal(promoKindOf(bet as never), 'bet', '投注触发必须是 bet 品类 —— 归进 deposit 会渲染出「去充值」');
  assert.equal(promoKindOf({ ...bet, trigger: { kind: 'event', event: 'deposit.credited' } } as never), 'deposit');
  assert.equal(promoKindOf({ ...bet, trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' } } as never), 'cashback');
});

// ── 2026-09-13:**同一个缺陷又复发了一次**,这次的载体是「每局结算」───────────
// 2026-09-12 加 `round.settled` 时,`promoKindOf` 里那句 `if (event !== 'bet.settled')
// return 'deposit'` 把它静默归进了充值活动 —— 玩家卡片写「充值按 5% 赠送锁定奖金」
// + 一颗「去充值」按钮,而它按整局投注额算,充多少次都不会命中。
// **上面那条守卫为什么没红**:它逐个列举了三种触发,而列举里没有新加的那个 ——
// 「至少这三种是对的」不等于「每一种都是对的」(纪律 ②⁷)。
// 所以这一条改成**扫全量事件表**:扩 `TRIGGER_EVENTS_2A` 而没回来表态就红。
test('玩家可见面:每一个触发事件都要显式表态该去充值还是去下注', () => {
  const bet = { ...BET_SPEC_FOR_PLAYER };
  // ⚠️ **值域在批 4 多了两档**:`'bind'`(去绑收款地址)与 `null`(不用他再做什么)。
  // 写成 `'deposit' | 'bet'` 的话,注册类要么被迫谎报一个动作、要么这条守卫拦住升档。
  // `null` **必须显式写出来**,不能靠「表里没有」表示 —— 上面那行 `assert.ok(want)`
  // 判的正是「有没有人回来表过态」,用缺席表示 null 会让漏表态的那一型悄悄通过。
  const EXPECT: Record<string, 'deposit' | 'bet' | 'bind' | null> = {
    'deposit.credited': 'deposit',
    'bet.settled': 'bet',
    'round.settled': 'bet',
    // 注册与登录都已经发生了,没有可点的下一步 —— 给按钮就是把玩家引到一个
    // 不会触发这条活动的地方(2026-08-01 那次事故的形态)。
    'user.registered': null,
    'user.login': null,
    'wallet.bound': 'bind',
  };
  const KIND: Record<string, string> = {
    'deposit.credited': 'deposit',
    'bet.settled': 'bet',
    'round.settled': 'bet',
    'user.registered': 'signup',
    'user.login': 'signup',
    'wallet.bound': 'signup',
  };
  for (const ev of TRIGGER_EVENTS_2A) {
    assert.ok(ev in EXPECT, `新触发事件 ${ev} 没在这里表态 —— 它会静默按充值活动渲染给玩家`);
    assert.ok(ev in KIND, `新触发事件 ${ev} 没表态品类 —— 卡片会套用别的品类的主句`);
    const spec = { ...bet, trigger: { kind: 'event', event: ev } } as never;
    assert.equal(playerActionOf(spec), EXPECT[ev], `${ev} 的参与入口指错了(玩家会被带去做另一件事)`);
    // 品类同源:**逐型比对完整品类**,不再只判「是不是 deposit」——
    // 只判 deposit 的话,账户类被归进 `bet` 也照样绿,而玩家会读到「按本注投注额的 X% 赠送」。
    assert.equal(promoKindOf(spec), KIND[ev],
      `${ev} 的卡片品类不对 —— 玩家会读到另一个品类的主句(2026-08-01 那次事故的形态)`);
  }
});

test('玩家可见面:投注类条款从 conditions 如实反解(游戏 / 中奖 / 最低注)', () => {
  const t = betTermsOf(BET_SPEC_FOR_PLAYER as never);
  // 勘误(2026-08-08):展示名的来源从游戏注册表换成了**向导用的那份常量**
  // (`CHALLENGE_ALL_GAMES`,含六合彩玩法)。换的理由不是好看:注册表不含 `hk6:*`,
  // 六合彩活动的卡片与按钮会写着 `hk6:tema`,按钮还落到一个 404(实机撞到)。
  // 名字表收成一份之后,运营在向导里选的名字与玩家看到的是同一个。
  const dice = CHALLENGE_ALL_GAMES.find((g) => g.value === 'dice')!;
  assert.deepEqual(t.betGame, { code: 'dice', name: dice.label }, '限定游戏要带展示名 —— CTA 文案用它');
  assert.deepEqual(t.betGames, [{ code: 'dice', name: dice.label }], '限定的全部游戏要带出来');
  assert.equal(t.betWinOnly, true);
  assert.equal(t.minBetCents, '1000');
  // 不限游戏时 betGame 必须为 null(CTA 回落到游戏厅),而不是瞎猜一个
  const all = betTermsOf({ ...BET_SPEC_FOR_PLAYER, conditions: [] } as never);
  assert.equal(all.betGame, null);
  assert.deepEqual(all.betGames, [], '不限游戏时集合要为空,而不是瞎猜一个');
  assert.equal(all.betWinOnly, false);
  assert.equal(all.minBetCents, null);
});

// **接线**(②⁗:纯函数守卫不覆盖接线):玩家端筛选器必须覆盖每一个品类,
// 否则新品类的卡片在「全部」以外的任何筛选下都消失,而单测照样绿。
test('玩家可见面:客户端筛选器覆盖全部品类', () => {
  const src = readFileSync(join(__dirname, '..', 'src', 'app', '(promo)', 'promotions', 'PromotionsClient.tsx'), 'utf8');
  // ⚠️ **本段 2026-09-20 重写 —— 原来的判定是错的,不是「新品类没加」。**
  // 原文:`src.slice(src.indexOf('const FILTERS'), src.indexOf('] as const;', …))`。
  // 那个收尾锚 `] as const;` **在这个文件里的 FILTERS 之后根本不存在**(数组写的是 `];`),
  // `indexOf` 返回 **-1**,于是切片变成「从 FILTERS 一直到文件末尾减一个字符」——
  // 断言实际在问「这个品类名在下半个文件里出现过没有」。六个旧品类恰好都在下面的 JSX 里
  // 出现过,所以它一直是绿的;加第七档时它红了,而红的理由与「筛选器缺不缺品类」无关
  // (新品类的标签与排序都写在 FILTERS **上面**)。这是纪律 ②ᵃ 的原样复发。
  //
  // 现在改成钉**结构**:FILTERS 必须由 `PROMO_KINDS` 派生(那样结构上不可能漏),
  // 且每一档都要在 `KIND_LABEL` 里有自己的标签。两条都用 `regionFrom` 取片段 ——
  // 锚点丢了会直接炸,不会再退化成一句恒真的话。
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop 第 8 条所在的 §3.2 第 9 条):电脑端那一排「活动类型筛选胶囊」
  // 照原型换成了左侧「游戏分类」竖条(与手机同一套分组),`FILTERS` 连同它的派生写法一起删了 ——
  // 按类型筛这件事**已经不存在**,「筛选后整类消失」这种形态也就没有了(守卫退休条款 ①)。
  // 留下来的承重点是**类型标签**:每张电脑活动卡头上都写着 `KIND_LABEL[p.kind]`,
  // 漏一档的话那一类卡片头上是空的。所以改钉:表覆盖全部品类 + 电脑卡真的读它。
  const labels = regionFrom(src, 'const KIND_LABEL', '\n};', 'PromotionsClient 的 KIND_LABEL');
  for (const k of PROMO_KINDS) {
    assert.ok(labels.includes(`${k}:`), `活动类型标签缺品类 ${k} —— 电脑端那一类活动卡头上的类型标签会是空的`);
  }
  const card = regionFrom(src, 'function DesktopPromoCard(', 'export function PromotionsClient(', '电脑活动卡');
  assert.match(card, /\{KIND_LABEL\[p\.kind\]\}/, '电脑活动卡头上没有读类型标签');
  // CTA 分支:投注类不许指向充值页(那是把玩家引到一个不会触发活动的地方)
  // **锚要唯一**:`p.kind === 'bet' ?` 在图标那行也出现,拿它切片会切到图标块 ——
  // 「守卫按名字匹配时,先问这个名字是不是别处的前缀」(frontend-aurora 那条的同款)。
  const ctaAt = src.indexOf("p.state === 'available' && (p.kind === 'bet'");
  assert.ok(ctaAt > 0, '投注类 CTA 分支不见了 —— 玩家看不到任何行动入口');
  const cta = src.slice(ctaAt, ctaAt + 700);
  assert.ok(/\/games/.test(cta), '投注类 CTA 必须指向游戏(厅或具体游戏页)');
  assert.ok(!/\/wallet/.test(cta), '投注类 CTA 不得指向充值页');
});

// ── 批 4a:三方整局触发(2026-09-12)──────────────────────────────────────────
//
// 这一组全部喂**真实事件形状**跑判定,不 grep 源码 —— grep 能证明写了个 `round.settled`
// 分支,永远证明不了它此刻算出来的锚是什么、倍数是多少(纪律 ②ˣ)。

test('批4a:三方整局事件 → 复用 kind:bet 的出参,口径变成整局', () => {
  const r = promoEventInputFor('round.settled', {
    kind: 'provider', provider: 'elitehubz', game: 'eh:slot1',
    roundRef: 'R-1', txRef: 'T-1',
    betTotalCents: '1000', winTotalCents: '2500', currency: 'USD',
  }, 'ev-1');
  assert.ok(r.ok, '三方整局事件没被受理');
  assert.equal(r.input.kind, 'bet', '出参不是既有那套 —— 另起一套会让运营学两遍同样的条件');
  if (r.input.kind !== 'bet') return;
  assert.equal(r.input.betUsdCents, 1000n, '本局总投注');
  assert.equal(r.input.payoutUsdCents, 2500n, '本局派彩');
  assert.equal(r.input.win, true, '有派彩 = 这一局中了');
  assert.equal(r.input.multiplier, 2.5, '整局倍数 = 派彩 ÷ 总投注');
  assert.equal(r.input.game, 'eh:slot1');
});

test('批4a:锚必须带供应商前缀 —— 两家的局号各自唯一,不加前缀会跨厂商撞锚', () => {
  const mk = (provider: string) => promoEventInputFor('round.settled', {
    kind: 'provider', provider, game: 'g', roundRef: 'SAME-1', txRef: 't',
    betTotalCents: '100', winTotalCents: '0', currency: 'USD',
  }, 'ev');
  const a = mk('elitehubz'); const b = mk('cryptogame');
  assert.ok(a.ok && b.ok);
  if (!a.ok || !b.ok || a.input.kind !== 'bet' || b.input.kind !== 'bet') return;
  assert.notEqual(a.input.anchor, b.input.anchor,
    '两家用了同一个局号就撞成同一把锚 —— 后到的那家会被当成重复事件,一分不发');
});

test('批4a:同一局多条事件 → 锚恒定(免费旋转多次派彩不许发两笔)', () => {
  // 契约:「每 round ≥1 条(bonus/free-spin 多 win 合法)」。两条事件的累计值不同,
  // 但锚必须是同一把 —— 锚一变,幂等键就挡不住,第二次派彩会再发一笔奖金。
  const at = (bet: string, win: string, ev: string) => promoEventInputFor('round.settled', {
    kind: 'provider', provider: 'pp', game: 'g', roundRef: 'R-9', txRef: ev,
    betTotalCents: bet, winTotalCents: win, currency: 'USD',
  }, ev);
  const first = at('1000', '0', 'ev-a');
  const second = at('1000', '5000', 'ev-b');
  assert.ok(first.ok && second.ok);
  if (!first.ok || !second.ok || first.input.kind !== 'bet' || second.input.kind !== 'bet') return;
  assert.equal(first.input.anchor, second.input.anchor,
    '同一局两条事件算出了两把锚 —— 免费旋转转出几次派彩就发几笔奖金');
});

test('批4a:取不到局号 → 判畸形不处理(宁可漏发,不能重发)', () => {
  const r = promoEventInputFor('round.settled', {
    kind: 'provider', provider: 'pp', game: 'g', txRef: 't',
    betTotalCents: '100', winTotalCents: '0', currency: 'USD',
  }, 'ev-x');
  assert.equal(r.ok, false, '没有局号却被受理了 —— 那只能退回事件 id 当锚,而同一局多条事件就会各发一笔');
});

test('批4a:非 USD 整局事件按 non-usd 跳过,与逐注同一条口径', () => {
  const r = promoEventInputFor('round.settled', {
    kind: 'provider', provider: 'pp', game: 'g', roundRef: 'R', txRef: 't',
    betTotalCents: '100', winTotalCents: '0', currency: 'EUR',
  }, 'ev');
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.reason, 'non-usd');
});

test('批4a:游戏清单按触发口径分叉,三方那档不许回落成自研', () => {
  const provider = [{ value: 'eh:slot1', label: '老虎机' }];
  assert.deepEqual([...gameOptionsFor('trigger.round', provider)], provider,
    '每局结算没有用租户目录');
  assert.deepEqual([...gameOptionsFor('trigger.round', undefined)], [],
    '取不到目录时回落成了自研清单 —— 运营会选到一个永远不触发这条活动的游戏');
  assert.ok(gameOptionsFor('trigger.bet').length > 0, '每注结算的清单空了');
  assert.ok(gameOptionsFor('trigger.bet').some((o) => o.value === 'dice'), '每注结算该有自研游戏');
  assert.ok(!gameOptionsFor('trigger.bet').some((o) => o.value === 'eh:slot1'),
    '自研那档混进了三方游戏 —— 它们不发逐注事件,配了永不触发');
});
