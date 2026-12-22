import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RuleSpecSchema, EVENT_FIELDS_BY_TRIGGER, TRIGGER_EVENTS_2A } from '../src/lib/promoRules';
import { CONDITION_FIELDS } from '../src/lib/promoFields';
import { CHALLENGE_ALL_GAMES } from '../src/lib/promoBlocks';
import { describeWithdrawalBlock } from '../src/lib/promoWithdrawalSpec';
import { readbackSpec } from '../src/lib/specReadback';
import { eventTermLines, participationTerms, withdrawalTermsOf, gameLabel } from '../src/lib/promoPlayerTerms';
import { PROMO_KINDS } from '../src/lib/promoKinds';
import { termChips } from '../src/lib/promoPlayerCopy';

// 玩家侧条款渲染(PRD 2026-08-08 §3.5)。**这是放开 AI 的硬前置。**
//
// 要钉的核心只有一条:**活动条件有几条,玩家就该看到几句** ——
// 少一句的形态是卡片写着「投注送 3%」、看不到「须赔率不低于 5 倍」,
// 玩家照着做拿不到钱,而后台三面全绿(与 2026-08-01「玩家页三句话全错」同族)。

const fmt = (c: string | number) => `$${(Number(c) / 100).toFixed(2)}`;
const one = (field: string, op: string, value: unknown) => eventTermLines([{ field, op, value }], fmt);

/** 每个事件字段的一组代表性取值 —— 守卫要拿真值跑,不是 grep 源码(纪律 ②ˣ)。 */
const SAMPLE: Record<string, unknown> = {
  'event.usdCents': 5000,
  'event.depositIndex': 1,
  'event.betUsdCents': 1000,
  'event.win': true,
  'event.game': 'dice',
  'event.multiplier': 5,
  // 批 1:当天第几笔。**样本用 1** —— 「每日首存加赠」就是这一档,
  // 而它正是唯一被改写成人话的那个分支(`仅限每天的第一笔充值`)。
  'event.depositIndexToday': 1,
  // 批 3:这两个是**枚举**,样本必须用真实取值 —— 编一个不存在的值会让
  // 「查不到就显示代号」那条兜底把断言蒙过去,而真配这个值时玩家看到的是代号。
  'event.method': 'crypto',
  'event.network': 'ARBITRUM',
  'event.currency': 'USDT',
  'event.provider': 'inhouse',
  // 批 3:分类与场馆的取值是**租户自己的 key**,没有全站通用的代表值 ——
  // 这里用真实存在的一个内置分类 key,场馆则用一个形如运营会起的 key。
  'event.category': 'live',
  'event.venue': 'venue-live',
  // 账户类三型(批 4)。两个是非题与 `event.win` 同形;地址类型是枚举,
  // 样本必须用真实取值(编一个不存在的值会被「查不到就显示代号」那条兜底蒙过去)。
  'event.referred': true,
  'event.twoFactor': true,
  'event.addressFamily': 'TRON',
};

// ── 承重:每个字段都有落点 ──────────────────────────────────────────────────

test('前置:事件字段清单不为空(为空的话下面每条都空转)', () => {
  const all = TRIGGER_EVENTS_2A.flatMap((e) => EVENT_FIELDS_BY_TRIGGER[e]);
  assert.ok(all.length >= 6, `只有 ${all.length} 个事件字段,夹具不足`);
});

for (const ev of TRIGGER_EVENTS_2A) {
  for (const field of EVENT_FIELDS_BY_TRIGGER[ev]) {
    // **逐字段一条断言**(不用一个 every 盖全部):合并的话少一个字段照样可能被别的掩盖,
    // 而玩家丢掉的正是那一个(纪律 ②⁷)。
    test(`玩家条款有落点:${field}`, () => {
      assert.ok(field in SAMPLE, `${field} 没有代表值 —— 加字段时要连样本一起加`);
      const lines = one(field, ['event.game', 'event.win', 'event.method', 'event.network', 'event.currency', 'event.provider', 'event.category', 'event.venue',
        // 账户类三型(批 4):`CONDITION_OPS_OF` 只给它们 eq(两个是非题)/ eq·ne·in(地址类型),
        // 拿 gte 去测等于在测一个运营配不出来的组合。
        'event.referred', 'event.twoFactor', 'event.addressFamily'].includes(field) ? 'eq' : 'gte', SAMPLE[field]);
      assert.equal(lines.length, 1, `${field} 没翻出玩家话 —— 玩家会看不到这条门槛`);
      assert.ok(lines[0].text.trim().length > 0);
      assert.ok(!lines[0].text.includes('event.'), `${field} 的条款漏出了裸字段名:${lines[0].text}`);
    });
  }
}

test('条件有几条就出几句 —— 一条都不许静默丢', () => {
  const conds = [
    { field: 'event.game', op: 'in', value: ['dice', 'limbo'] },
    { field: 'event.betUsdCents', op: 'gte', value: 1000 },
    { field: 'event.multiplier', op: 'gte', value: 5 },
    { field: 'event.win', op: 'eq', value: true },
  ];
  const lines = eventTermLines(conds, fmt);
  assert.equal(lines.length, conds.length, `${conds.length} 条条件只翻出 ${lines.length} 句`);
  assert.deepEqual(lines.map((l) => l.field), conds.map((c) => c.field), '顺序或归属对不上');
});

// ── 玩家话读起来对不对(喂真值跑,不 grep) ────────────────────────────────

test('多游戏用名字列出来,不是一串游戏码', () => {
  const [line] = one('event.game', 'in', ['dice', 'limbo']);
  const names = CHALLENGE_ALL_GAMES.filter((g) => ['dice', 'limbo'].includes(g.value)).map((g) => g.label);
  assert.equal(names.length, 2, '前置:游戏名常量里找不到这两款');
  for (const n of names) assert.ok(line.text.includes(n), `条款里没有游戏名「${n}」:${line.text}`);
  assert.ok(!line.text.includes('dice'), '把游戏码原样给玩家了 —— 那是一串没意义的英文');
});

test('六合彩玩法也翻成中文(玩法码 hk6:xxx 对玩家更是天书)', () => {
  const play = CHALLENGE_ALL_GAMES.find((g) => g.value.startsWith('hk6:'));
  assert.ok(play, '前置:游戏清单里没有六合彩玩法');
  const [line] = one('event.game', 'eq', play.value);
  assert.ok(line.text.includes(play.label), `没翻成中文:${line.text}`);
});

test('赔率倍数有话说 —— 这条以前整个消失,而它决定发不发钱', () => {
  const [line] = one('event.multiplier', 'gte', 5);
  assert.match(line.text, /5\s*倍/);
});

test('首充说「仅限首次充值」,不说「这是第几笔充值等于 1」', () => {
  assert.equal(one('event.depositIndex', 'eq', 1)[0].text, '仅限首次充值');
  assert.match(one('event.depositIndex', 'eq', 3)[0].text, /第 3 笔/);
});

test('金额走注入的换算,不在纯层里再写一份除法', () => {
  assert.match(one('event.usdCents', 'gte', 5000)[0].text, /\$50\.00/);
  assert.match(one('event.betUsdCents', 'gte', 1000)[0].text, /\$10\.00/);
});

test('中奖/未中奖是两句不同的话(布尔翻成「等于 是」是机器话)', () => {
  assert.ok(!one('event.win', 'eq', true)[0].text.includes('是'));
  assert.notEqual(one('event.win', 'eq', true)[0].text, one('event.win', 'eq', false)[0].text);
});

test('没写过改写的运算符也能出话(泛化兜底 —— 新字段不会静默丢条款)', () => {
  const [line] = one('event.betUsdCents', 'lte', 5000);
  assert.ok(line, 'lte 没有专门改写,泛化也没兜住');
  assert.match(line.text, /\$50\.00/);
  assert.ok(!line.text.includes('event.'));
});

// ── `eventTermLines` 只管 event.* ──────────────────────────────────────────
// 勘误(X23 · D-750):原标题「player.* 一句都不出」。玩家条件现在由 `playerTermLines` 分两类出句
// (test/promoPlayerConditions.test.ts);这里仍钉「不经这个函数出」—— 泛化兜底会把价值档原样写给玩家。

test('eventTermLines 不出 player.* —— 泛化兜底会写成「价值档等于 S」', () => {
  const playerFields = CONDITION_FIELDS.filter((f) => f.startsWith('player.'));
  assert.ok(playerFields.length >= 5, `前置:只有 ${playerFields.length} 个圈人字段`);
  for (const f of playerFields) {
    assert.equal(eventTermLines([{ field: f, op: 'gte', value: 1 }], fmt).length, 0, `${f} 被渲染给玩家了`);
  }
});

// ── 接线:纯函数写对了、接错地方,故障形态一模一样(纪律 ②⁗)────────────────

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

test('读侧解析器真的调了它,并把结果带进 terms', () => {
  const src = read('src/lib/promoPlayer.ts');
  assert.match(src, /eventTermLines\(spec\.conditions/, 'promoPlayer 没调条款渲染 —— 纯函数写对了也没人用');
  assert.match(src, /playerTermLines\(spec\.conditions/, '玩家条件没接进卡片(X23)');
  assert.match(src, /eventTerms:/, '结果没进 terms');
});

// ── 卡片上方那半句与按钮:2026-08-08 实机撞到的两条 ────────────────────────
// 参与条件块对了,而**标题句与按钮还是老反解**,同一张卡片自相矛盾 ——
// 「仅限 骰子、登高」下面写着「玩任意支持的游戏」,而标题句字更大、在上面。

test('多游戏活动的标题句说出每一款,不说「任意支持的游戏」', () => {
  // ⚠️ 2026-08-09 勘误:原来钉 `PromotionsClient.tsx`。标题句已抽进共享文案层,
  // 后台预览与玩家页共用 —— 钉在旧文件上会红在正确的代码上。
  const copy = read('src/lib/promoPlayerCopy.ts');
  assert.match(copy, /gamesPhrase\(p\.terms\.betGames\)/, '标题句没读 betGames —— 多游戏会被说成「任意游戏」');
  assert.ok(
    !/betGame \? `玩\$\{p\.terms\.betGame\.name\}` : '玩任意支持的游戏'/.test(copy),
    '老的单游戏三元还在 —— 它把多游戏活动说成不限游戏',
  );
});

test('游戏跳转只有一份判定,六合彩不会落到 /games/hk6:xxx(那是 404)', () => {
  const client = read('src/app/(promo)/promotions/PromotionsClient.tsx');
  assert.match(client, /function gameHrefOf\(/, '找不到跳转判定函数 —— 守卫已失去目标');
  // 投注类与挑战类**都**必须走它:各写一份的那天,只会有一边被修
  const uses = [...client.matchAll(/gameHrefOf\(/g)].length;
  assert.ok(uses >= 3, `gameHrefOf 只被用了 ${uses} 次(定义 1 + 投注类 1 + 挑战类 1)`);
  assert.ok(
    !/href=\{[^}]*`\/games\/\$\{[^}]*betGame/.test(client),
    '投注类按钮又直接拼 /games/<code> 了 —— 六合彩玩法码会落到 404',
  );
});

test('游戏名只有一份表,且它认得六合彩玩法', () => {
  const src = read('src/lib/promoPlayer.ts');
  // **带「勘误」二字的行要滤掉**(纪律 ②ʸ):留痕里必然原样写着被扫的那个名字,
  // 不滤的话这条守卫恒红 —— 而删掉留痕的代价是下一个人不知道旧的错在哪。
  const lines = src.split('\n').filter((l) => !l.includes('勘误'));
  const hit = lines.find((l) => l.includes('GAME_META'));
  assert.equal(hit, undefined, `读侧又用回了不含彩票玩法的那份名字表:${hit}`);
  // 前置:滤完之后还得剩下足够多的行,否则这条断言是在空集合上恒真
  assert.ok(lines.length > 100, `滤后只剩 ${lines.length} 行 —— 守卫已空转`);
  assert.match(src, /gameLabel\(/, '没走统一的名字表');
  const play = CHALLENGE_ALL_GAMES.find((g) => g.value.startsWith('hk6:'));
  assert.ok(play && gameLabel(play.value) === play.label, '六合彩玩法翻不出中文');
});

test('活动页真的把每一条都渲染出来,且不截断', () => {
  const page = read('src/app/(promo)/promotions/page.tsx');
  assert.match(page, /eventTerms: p\.terms\.eventTerms/, '页面没把条款透传给客户端');
  const client = read('src/app/(promo)/promotions/PromotionsClient.tsx');
  assert.match(client, /p\.terms\.eventTerms\.map/, '客户端没渲染条款');
  // 截断是这条守卫真正要防的:并进 `termChips` 的话会被 slice(0,4) 砍掉
  assert.ok(
    !/eventTerms[\s\S]{0,200}slice\(/.test(client),
    '条款被截断了 —— 砍掉的可能正是决定发不发钱的那一条',
  );
});

// ── 玩家侧文案只许有一份(2026-08-09,AI 建活动 D 段)────────────────────────
//
// 后台「玩家会看到什么」预览与玩家活动页显示的必须是**同一句话**。
// 各拼一遍的形态最阴:预览写对、玩家页写错 —— 而运营刚刚亲眼确认过预览,
// 于是那句错话没有任何人会再去看第二遍(2026-08-01 投注类被渲染成充值奖励,
// 就是「文案与配置各说各话」这一类)。
//
// 守卫钉两个方向,少一个都能静默复现:
//  ① 拼句子的那几个函数**只许长在共享层**,别处不许再出现同名定义;
//  ② 两个消费方**都真的在调它** —— 只有 ① 的话,某一方改成自己内联拼一段,
//     函数名不出现,守卫照样绿。

test('玩家活动卡的文案只有一份实现,而且两个消费方都在调它', () => {
  const copyLayer = readFileSync(new URL('../src/lib/promoPlayerCopy.ts', import.meta.url), 'utf8');
  for (const fn of ['headline', 'termChips', 'gamesPhrase', 'challengeGoal', 'toCopyTerms']) {
    assert.match(copyLayer, new RegExp(`export function ${fn}[\\s<(]`),
      `promoPlayerCopy.ts 里没有 ${fn} —— 共享层被改名或搬走了,下面几条断言就在测别的东西`);
  }

  // ① 别处不许再定义同名函数(玩家页当年就是在自己文件里拼的)
  const others = [
    'src/app/(promo)/promotions/PromotionsClient.tsx',
    'src/app/(promo)/promotions/page.tsx',
    'src/app/api/admin/promo-rules/player-preview/route.ts',
  ];
  for (const rel of others) {
    const src = readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    for (const fn of ['headline', 'termChips', 'challengeGoal', 'toCopyTerms']) {
      assert.doesNotMatch(src, new RegExp(`function ${fn}\\s*[<(]`),
        `${rel} 自己定义了 ${fn} —— 玩家看到的话就有两份,而漂移的那一份通常是玩家看的这一份`);
    }
  }

  // ② 两个渲染面都必须真的调共享层。**逐个文件断言**,不用 some ——
  // 合并成「至少有一处在调」的话,少了一处照样绿(纪律 ②⁷)。
  const client = readFileSync(new URL('../src/app/(promo)/promotions/PromotionsClient.tsx', import.meta.url), 'utf8');
  assert.match(client, /from '@\/lib\/promoPlayerCopy'/, '玩家活动页没有走共享文案层');
  assert.match(client, /headline\(/, '玩家活动页没有调 headline');
  const preview = readFileSync(new URL('../src/app/api/admin/promo-rules/player-preview/route.ts', import.meta.url), 'utf8');
  assert.match(preview, /from '@\/lib\/promoPlayerCopy'/, '后台预览没有走共享文案层');
  assert.match(preview, /headline\(/, '后台预览没有调 headline');

  // ③ 预览必须走**玩家页同一个翻译函数**,不许自己从 spec 造 terms。
  const promoPlayer = readFileSync(new URL('../src/lib/promoPlayer.ts', import.meta.url), 'utf8');
  assert.match(promoPlayer, /function previewCard[\s\S]{0,400}ruleToPromo\(/,
    '预览没有调 ruleToPromo —— 它一旦自己翻一遍,预览就在描述一个不存在的玩家页');
});


const depositSpec = (over: Record<string, unknown> = {}) => RuleSpecSchema.parse({
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null, weekdays: [0, 6], daily: { fromMin: 1320, toMin: 120 } },
  conditions: [], limits: {}, budgetRef: { kind: 'rule', mode: 'strict' },
  actions: [{ type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '1000' }, params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  withdrawal: { review: { days: 7 }, wagering: { basis: 'BONUS', multiplier: 3 }, timeLock: { hours: 1 } },
  ...over,
});

test('参与前展示零点换日和三项提现条件', () => {
  const spec = depositSpec();
  const text = participationTerms(spec).join('\n');
  assert.match(text, /00:00 重新判断星期/);
  const w = withdrawalTermsOf(spec).join('\n');
  assert.match(w, /7 天/); assert.match(w, /3 倍/); assert.match(w, /1 小时/);
  assert.match(w, /可以照常申请/);
});

// ── 2026-09-13 实机验收的三条(每条都证伪过:拆掉对应实现即红)────────────────

test('提现附加条件与「参与条件」分开两块,不许混在一起', () => {
  // 混在一起的形态是:标题写着「参与条件」的框里列着「拿到奖励后 1 小时内不能提现」——
  // 那不是参与条件,是拿到之后的义务。玩家读不出这是他领了之后要背的。
  const spec = depositSpec();
  const join = participationTerms(spec).join('\n');
  assert.doesNotMatch(join, /提现/, '提现条件又跑回「参与条件」那一块了');
  assert.ok(withdrawalTermsOf(spec).length === 3, '三条出款义务没有全部出现在自己那一块');
});

test('提现文案对玩家说「你」,不说「这个玩家」', () => {
  // 原来是把给运营的那句原样搬过来:「拿到奖励后 7 天内,**这个玩家**的每笔提现都要人工稽核」。
  // 判定共用、措辞分叉:两版的条目数必须永远相等(收敛条件写在 describeWithdrawalBlockForPlayer 头部)。
  const spec = depositSpec();
  const mine = withdrawalTermsOf(spec);
  assert.equal(mine.length, describeWithdrawalBlock(spec.withdrawal).length,
    '玩家版与运营版条目数不等 —— 有一条义务只有一边说得出来');
  assert.doesNotMatch(mine.join('\n'), /这个玩家/, '玩家看到的是写给运营的第三人称句子');
  assert.match(mine.join('\n'), /你的每笔提现/);
  // **人工稽核不是禁止提现**:写成禁止的话玩家根本不去申请,而那正是我们要他做的事。
  assert.match(mine.join('\n'), /可以照常申请/);
});

test('「每天 00:00 重新判断星期」只在真的限定了星期时才说', () => {
  // 没限定星期的跨夜活动是**连着有效**的(22:00 → 次日 02:00)。无条件贴这句话,
  // 等于在同一行里先说「到次日 02:00」再说「零点换一次」,自己跟自己打架。
  const withDays = participationTerms(depositSpec()).join('\n');
  assert.match(withDays, /每天 00:00 重新判断星期/);
  const noDays = participationTerms(depositSpec({
    window: { startsAt: null, endsAt: null, daily: { fromMin: 1320, toMin: 120 } },
  })).join('\n');
  assert.match(noDays, /22:00 到次日 02:00/, '不限星期的跨夜活动应当说「到次日」');
  assert.doesNotMatch(noDays, /重新判断星期/, '给一条没限定星期的活动编了一条不存在的换日规则');
});

// ── 逐注口径 vs 整局口径:同名字段两种含义(对价 ②,2026-09-13 落地)──────────
// `fieldLabelFor` 这个名字 `promoRules.ts` 的注释早就写着,而它**从来没被实现过** ——
// 代价是玩家卡片对一条「每局结算」活动写「单注不低于 $10.00」,而它判的是本局总投注。
test('整局结算的条款说「本局」,逐注说「本注」—— 两个方向各钉一条', () => {
  const conds = [
    { field: 'event.betUsdCents', op: 'gte', value: 1000 },
    { field: 'event.multiplier', op: 'gte', value: 5 },
  ];
  const perBet = eventTermLines(conds, fmt).map((l) => l.text).join('\n');
  assert.match(perBet, /单注不低于/); assert.match(perBet, /本注赔付/);
  assert.doesNotMatch(perBet, /本局/, '逐注活动被说成了整局');

  const perRound = eventTermLines(conds, fmt, undefined, 'round.settled').map((l) => l.text).join('\n');
  assert.match(perRound, /本局总投注不低于/, '整局活动仍说「单注不低于」—— 玩家一注 $10 就以为满足了门槛');
  assert.match(perRound, /本局赔付倍数/);
  assert.doesNotMatch(perRound, /本注|单注/, '整局活动里还留着逐注的说法');

  // **不省略事件时的行为必须与省略时一致** —— 既有调用点全都不传,改动不许波及它们。
  assert.equal(eventTermLines(conds, fmt, undefined, 'bet.settled').map((l) => l.text).join('\n'), perBet);
});

test('后台回读也按触发口径说话(运营与玩家看到的是同一句)', () => {
  // 数同类:玩家卡片修好而右栏还写「本注投注额 不低于 $10」的话,两个人对着同一条活动
  // 说的是两件事。`fieldHintFor` 的唯一消费方也在这里 —— 没接的话它就是个假配置面。
  const spec = RuleSpecSchema.parse({
    trigger: { kind: 'event', event: 'round.settled' },
    window: { startsAt: '2026-01-01T00:00:00.000Z', endsAt: null },
    conditions: [{ field: 'event.betUsdCents', op: 'gte', value: 1000 }],
    limits: { perUser: { max: 1, period: 'day' } }, budgetRef: { kind: 'rule', mode: 'strict' },
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'percentOf', of: 'event.betUsdCents', percent: 5, capCents: '2000' }, params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 5, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  });
  const flat = readbackSpec(spec as never, 0).flatMap((b) => b.lines).map((l) => `${l.label}=${l.value}${l.note ?? ''}`).join('\n');
  assert.match(flat, /本局总投注额/, '右栏对每局结算活动仍说「本注投注额」');
  assert.doesNotMatch(flat, /本注投注额/, '右栏还留着逐注的说法');
  assert.match(flat, /按本局总投注额计算/, '「按什么算」那句话还在说充值额');
});

// ── 卡片摘要:每一档品类都要有自己的话(2026-09-19 实机当场抓到)──────────────────
//
// **这条是踩出来的,不是想出来的。** 批 4 加 `signup` 档(注册 / 当日首次登录 / 绑定收款地址)时
// 补了 kind 分档与按钮,**漏了 `termChips` 里的摘要分支**,于是它掉进原来那个兜底 `else`
// —— 那是返现的口径。实机看到的卡片写着「每周结算 · 返现金 · 免打码 · 单期最高 $0.01」,
// 而真实配置是「注册成功时送锁定奖金 · 3 倍打码」。**三句话全错、默认可达、后台三面全绿。**
// 与 2026-08-01 把投注活动渲染成充值奖励逐字同型。
//
// 所以这里钉的是**每一档都被点过名**:新增品类而忘了给它写话,必红。
test('卡片摘要:每一档品类都有自己的话,没有一档掉进别人的口径', () => {
  const src = readFileSync(join(__dirname, '../src/lib/promoPlayerCopy.ts'), 'utf8')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  const body = src.slice(src.indexOf('export function termChips'));
  for (const k of PROMO_KINDS) {
    assert.ok(new RegExp(`p\\.kind === '${k}'`).test(body),
      `品类 ${k} 在 termChips 里没有自己的判定 —— 它会套用别的品类的话`
      + '(2026-08-01 与 2026-09-19 各出过一次,玩家看到的三句话全错而后台全绿)');
  }
});

// 行为面:账户类的摘要不许出现结算类的词。源码扫描只保证「写了判定」,
// 保证不了「那句话说得对」——这一条喂真形状进去跑(纪律 ②ˣ)。
test('账户类活动的摘要不说「每周结算 / 返现金 / 单期」', () => {
  const chips = termChips({
    kind: 'signup', terms: { wageringMultiplier: 3, expiryDays: 7 }, games: [],
  } as never);
  const joined = chips.join(' ');
  for (const bad of ['每周结算', '每日结算', '返现金', '单期最高']) {
    assert.ok(!joined.includes(bad), `账户类摘要里出现了结算类的词「${bad}」:${joined}`);
  }
  assert.ok(joined.includes('打码'), `账户类摘要该说打码要求,实际是:${joined}`);
});

// 免打码要说出来 —— 红线①′ 撤销同批(2026-09-19)。
//
// 撤销之前事件触发只能发锁定奖金、必有打码,所以「没有打码倍数」这种形状不存在;
// 撤销之后「充值送免打码现金」配得出来,而各档原来都写 `if (wageringMultiplier) push(...)`
// —— **没有打码时整格消失**。玩家看不到「免打码」这个最大的卖点,也分不清这笔钱能不能直接提,
// 而「卡片上没写」与「这笔钱要打码」在他眼里长得一模一样。
for (const kind of ['deposit', 'bet', 'signup'] as const) {
  test(`${kind} 档:免打码现金必须在卡片上说出来,不能整格消失`, () => {
    const chips = termChips({ kind, terms: { cashPayout: true }, games: [] } as never);
    assert.ok(chips.some((c) => c.includes('免打码')),
      `${kind} 档配了免打码现金,卡片却没说 —— 玩家分不清能不能直接提:${chips.join(' / ')}`);
  });
}
