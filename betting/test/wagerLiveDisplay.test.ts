import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import { wagerTagOf } from '../src/lib/wagerScopeView';
import { termChips } from '../src/lib/promoPlayerCopy';
import { WAGER_FULL_BPS, wagerContribOf, type WagerScopeV2 } from '../src/lib/wagerVenueSpec';

// 战役「打码实时读配置」T03(PRD `2026-09-09-wagering-live-config` §3.3b / §3.3c / §3.6)。
//
// 两件事,各自的失败形态都**只有把两个面并排看才发现**:
//
//  ① **展示与计算对不上**。推进侧 T01 起读租户当前配置,玩家看到的那句话必须与他
//     下一笔注实际会怎么算一致 —— 现在玩家能看到比例的只剩**游戏页标签**一处
//     (⚠️ 2026-09-11 奖金中心那块「打码范围」随 PO 决定删除,PRD
//     `2026-09-11-venue-name-vendor-only` §3.4;它的展示断言随之删除,「那一块不许回来」
//     由 `test/venueNameVendorOnly.test.ts` 钉着);
//  ② **「打码」在玩家眼前有两个意思**:返水中心的「打码 $5.00」是**流水**,
//     奖金中心的「打码 3×」是**解锁条件**。改法是**返水侧统一说「有效投注」**,
//     「打码」让给奖金专用 —— 所以这里**两个方向各钉一条,不许合并**:
//     返水侧不许再用它指流水 · 奖金侧必须还在用。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/**
 * 去注释:本批注释里大量出现被断言的那些词,不滤掉守卫会被自己的说明喂饱(纪律 ②ʸ)。
 *
 * ⚠️ **行尾注释也要滤**(写这条守卫时当场被 `vip/shared.tsx` 那行
 * `status: RewardStatus; // 免打码直入 / 打码中 …` 撞红):只滤「整行以 `//` 开头」的话,
 * 挂在代码后面的说明会被当成玩家文案。滤的条件是**这段 `//` 之后不含引号** ——
 * 那样 `'http://…'` 这类字符串里的双斜杠不会被误切。
 */
const code = (s: string) => s
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
  .map((l) => l.replace(/\s*\/\/[^'"`]*$/, '')).join('\n');

const SERVER = 'src/lib/wagerPlayerView.ts';
const PANEL = 'src/components/BonusPanel.tsx';
const KB = 'docs/knowledge-base-player.md';

/** 一份**当前配置**:这一行只算 50%,这款游戏根本不计打码。 */
const CFG: WagerScopeV2 = { v: 2, venues: { egame: 5000 }, excluded: ['dice'] };

// ══ ① 推进读当前配置;游戏页标签与推进同源 ════════════════════════════════════

test('① 跟随配置的奖金:推进按当前配置算,冻结快照不再说了算', () => {
  const scope = { v: 2 as const, venues: { egame: WAGER_FULL_BPS } }; // 冻结快照说 100%
  const calc = wagerContribOf({ grantScope: scope, config: CFG, gameCode: 'dice', venueKey: 'egame' });
  assert.equal(calc.bps, 0, '推进侧没按当前配置的排除名单算(T01 的判据)');
  assert.equal(calc.source, 'liveConfig');
});

test('① `null` 快照(活动选了「全部游戏」):推进恒 100%,不看配置', () => {
  const calc = wagerContribOf({ grantScope: null, config: CFG, gameCode: 'dice', venueKey: 'egame' });
  assert.equal(calc.bps, WAGER_FULL_BPS, '推进侧把 `null` 接进了配置读取 —— 那笔奖金承诺的是全部游戏都算');
});

test('① 游戏页那个标签也同源:直接调推进侧的判定,不自己写一份分档', () => {
  // 纯层守卫不覆盖接线(纪律 ②⁴):函数写对、接错地方,故障形态一模一样。
  const fn = regionFrom(code(read(SERVER)), 'export async function gameWagerTag(', '\n}\n', 'T03 · 游戏页标签');
  assert.match(fn, /wagerContribOf\(\{/, '游戏页标签没走推进侧那个判定函数');
  assert.match(fn, /config: wagerScopeV2Of\(tenant\.config\)/, '喂的不是租户当前配置');
  assert.ok(!/grant\.scope == null/.test(fn), '又在这一层写了一遍分档 —— 判定只许有一处');
});

// ══ ③ 返水侧不许再用「打码」指流水 ═════════════════════════════════════════
//
// 🔴 **逐落点各一条,不许合并**(纪律 ②⁷):写成「任一文件命中即通过」的话,
// 漏改其中一处照样绿,而玩家在那一处仍然看到两个意思打架的那个词。

for (const [label, file, must, mustNot] of [
  ['返水明细行的那个数', 'src/app/(promo)/vip/shared.tsx',
    /`有效投注 \$\{formatUsdCents\(r\.turnoverCents\)\}`/, /`打码 \$\{formatUsdCents/],
  ['返水比例区的说明', 'src/app/(promo)/vip/shared.tsx',
    /sub="有效投注自动计提返水/, /sub="打码自动计提返水/],
  ['返水中心页头(已登录)', 'src/app/(promo)/rebate/RebateCenter.tsx',
    /subtitle="有效投注自动计提返水/, /subtitle="打码自动计提返水/],
  ['返水中心页头(未登录)', 'src/app/(promo)/rebate/page.tsx',
    /subtitle="有效投注自动计提返水/, /subtitle="打码自动计提返水/],
  ['返水规则 · 日结那一条', 'src/app/(promo)/rebate/RebateCenter.tsx',
    /次日按当日累计有效投注统一计提/, /次日按当日累计打码统一计提/],
  ['返水规则 · 阶梯那一条', 'src/app/(promo)/rebate/RebateCenter.tsx',
    /的累计有效投注定档/, /的累计打码定档/],
  ['VIP 页头(已登录)', 'src/app/(promo)/vip/VipCenter.tsx',
    /subtitle="有效投注得经验/, /subtitle="打码得经验/],
  ['VIP 页头(未登录)', 'src/app/(promo)/vip/page.tsx',
    /subtitle="有效投注得经验/, /subtitle="打码得经验/],
] as const) {
  test(`③ 返水/经验侧 · ${label}(${file.split('/').pop()})说「有效投注」`, () => {
    const src = code(read(file));
    assert.match(src, must, `${label} 没改成「有效投注」`);
    assert.doesNotMatch(src, mustNot, `${label} 还在用「打码」指流水 —— 玩家会把它读成奖金解锁条件`);
  });
}

test('③ 全仓兜底:返水中心与 VIP 页的玩家文案里,「打码」只许出现在奖金语境', () => {
  // 上面那 8 条钉的是**已知的**落点;这一条防的是**新写的**那一处。
  // 白名单必须逐条带理由 —— 随手可加的豁免等于没有守卫。
  const ALLOW = [
    // 「无需二次打码」/「免二次打码」说的是:领到手的返水是真金,不用再打码解锁。
    // 那是**奖金语境**的正确用法,本单要保住它。
    '无需二次打码', '免二次打码',
  ];
  const files = repoFiles(/^src\/app\/\(promo\)\/(rebate|vip)\/.*\.tsx?$/);
  assert.ok(files.length >= 5, `扫描面塌了(只有 ${files.length} 个文件)—— 断言会恒真(纪律 ②ᶻ′)`);
  const bad: string[] = [];
  for (const f of files) {
    for (const [i, line] of code(read(f)).split('\n').entries()) {
      if (!line.includes('打码')) continue;
      if (ALLOW.some((a) => line.includes(a))) continue;
      bad.push(`${f}:${i + 1} ${line.trim().slice(0, 90)}`);
    }
  }
  assert.deepEqual(bad, [], `返水/VIP 页的玩家文案里又出现了「打码」:\n${bad.join('\n')}`);
  // 前置断言:白名单命中的那两句真的还在,否则这条守卫可能是因为整片被滤空才绿的。
  assert.ok(files.some((f) => read(f).includes('无需二次打码')), '白名单第一条已经不存在了 —— 该把它删掉');
});

// ══ ④ 奖金侧**必须还在用**「打码」═════════════════════════════════════════
//
// 🔴 与 ③ **两个方向,不许合并**:只钉「返水侧不许用」的话,把奖金那一侧一起改掉
// 也照样绿 —— 而那会毁掉这个词唯一正确的用法,玩家将再也读不出「解锁条件」这层意思。
// (「奖金中心的范围标题」那一行 2026-09-11 随打码范围一起删了。)

// ⚠️ **勘误(2026-09-13):活动页那一行原来钉的是错的东西,已从这个循环里搬走。**
// 原判定是 grep 源码里的模板字面量 `` `打码 ${p.terms.wageringMultiplier}×` ``。
// 它要守的事实是「奖金侧这句话里还有『打码』这个词」,而它实际钉住的是**那一行长什么样** ——
// 于是 2026-09-13 把这句话改成「奖金解锁需打码 5×」(为了与卡片上另一行
// 「提现附加条件:要投注满…N 倍才能提现」区分开,玩家原来看到两个数分不清是一个要求还是两个)
// 时,这条守卫红了 —— 而「打码」一个字都没少,被守的事实完全没被破坏。
// 「守卫要钉落点,不要钉实现机制」(frontend-aurora 那条的同款,这次栽在文案守卫上)。
// 改成**真跑一遍文案函数**再断言,重构不会误红,而真把这个词拿掉会红。
test('④ 奖金侧 · 活动页的条款行 仍然说「打码」', () => {
  const terms = {
    percent: null, maxBonus: null, minDeposit: null, wageringMultiplier: 5, expiryDays: 7,
    perUserMax: null, perUserPeriod: null, boostKind: null, boostBps: null, betWinOnly: null,
    betBasis: null, minBet: null, betGames: [], period: null, cashPayout: null, tiers: null,
    ladderPercents: null, challengeTarget: null, challengeUnit: null, challengeLabel: null,
    challengeGameName: null,
  } as const;
  const chips = termChips({ kind: 'deposit', description: null, terms, progress: null } as never);
  const hit = chips.find((c) => c.includes('打码'));
  assert.ok(hit, `活动页的条款行不再说「打码」了 —— 那一侧的用法是对的,本单只把这个词让给它专用。实际:${chips.join(' · ')}`);
  assert.match(hit!, /5×/, '说了「打码」却没带上倍数 —— 玩家读不出要打多少');
  // **与卡片上那条「提现附加条件」区分得开**:两处都只写「打码 N×」的话,
  // 玩家看到 5× 和 3 倍,分不出是一个要求还是两个(2026-09-13 实机验收指出)。
  assert.match(hit!, /奖金/, '没说清这道打码是「解锁奖金」用的 —— 与提现那一道分不开');
});

for (const [label, file, must] of [
  ['奖金中心的进度行', PANEL, /打码 \{formatUsd\(current\.progress\)\}/],
  ['奖金中心页头', 'src/app/(promo)/bonus/page.tsx', /礼金的打码进度/],
  ['游戏页的贡献标签', 'src/lib/wagerScopeView.ts', /`打码 \$\{rateBpsPct\(bps\)\}`/],
] as const) {
  test(`④ 奖金侧 · ${label} 仍然说「打码」`, () => {
    assert.match(code(read(file)), must,
      `${label} 的「打码」被一起改掉了 —— 那一侧的用法是对的,本单只把这个词让给它专用`);
  });
}

test('④ 标签文案本身没动:0 说「不计打码」,其余说比例', () => {
  assert.equal(wagerTagOf(0), '不计打码');
  assert.equal(wagerTagOf(5000), '打码 50%');
});

// ══ ⑤ AI 客服知识库同批改 ═══════════════════════════════════════════════════
//
// 不改的形态是**AI 客服拿旧词、旧规则跟玩家解释,而页面上看不出来**。

test('⑤ 知识库:不再说「比例是发放那一刻定死的」', () => {
  const kb = read(KB);
  assert.ok(!kb.includes('比例是**发放那一刻定死的**'),
    '知识库还教客服说「你这笔奖金的比例是发放那天定死的」—— T01 之后那是旧规则,现在是错的');
  const s92 = regionFrom(kb, '### 9.2 打码是怎么推进的', '### 9.3', 'T03 · 知识库 §9.2');
  assert.match(s92, /跟着本站的当前设置走/, '§9.2 没说清比例会跟着配置变');
  assert.match(s92, /全部游戏都算/, '§9.2 没交代「活动写明全部游戏」那一档不受配置影响');
});

test('⑤ 知识库:术语表把两个意思拆开,且「返水(打码返水)」那个标题没了', () => {
  const kb = read(KB);
  assert.ok(!kb.includes('## 11. 返水(打码返水)'),
    '§11 的标题还叫「打码返水」—— 正是这个词把 PO 绕进去了');
  const gloss = regionFrom(kb, '## 19. 术语表', null, 'T03 · 知识库术语表');
  assert.match(gloss, /\*\*有效投注\*\*/, '术语表里没有「有效投注」这一条');
  assert.match(gloss, /\*\*打码 \/ 流水 \/ Rollover\*\*/, '「打码」那一条被删了 —— 奖金侧仍然要解释它');
});

test('⑤ 知识库遵守自己的写法约定:本单加的话里不写具体数值', () => {
  // 「不写具体数值」是该文件顶部的第 1 条约定:写死一个数 = 让 AI 拿别家的数字回答本站玩家。
  const kb = read(KB);
  for (const [label, region] of [
    ['§9.2', regionFrom(kb, '### 9.2 打码是怎么推进的', '### 9.3', 'T03 · 知识库 §9.2')],
    ['术语表「有效投注」', regionFrom(kb, '| **有效投注** |', '\n', 'T03 · 知识库术语表新增行')],
  ] as const) {
    const nums = [...region.matchAll(/\d+\s*%|\$\s*\d|\d+\s*(?:倍|美元|USDT)/g)].map((m) => m[0]);
    assert.deepEqual(nums, [], `${label} 里写了具体数值:${nums.join(' / ')}`);
  }
  // 前置断言:切出来的确实是有内容的段落,不是空串(纪律 ②ᵃ)。
  assert.ok(regionFrom(kb, '### 9.2 打码是怎么推进的', '### 9.3', 'x').length > 200, '§9.2 切空了');
});
