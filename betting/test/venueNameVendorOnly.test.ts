import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { autoVenueName, autoVenueNameHistory } from '../src/lib/autoVenueSpec';
import { rebateDetailNames, EMPTY_NAME_BOOK, type RebateDetailNameRow, type RebateVenueLabel } from '../src/lib/rebateLabelSpec';
import { regionFrom } from './sliceAt';

// PRD `docs/prd/2026-09-11-venue-name-vendor-only.md`(PO 2026-09-11 批,D-1 = A · D-2 = A):
//   ① 自动场馆只写厂商名,存量靠「系统生成过的名字」认行改名;
//   ② 返水明细:实时行写游戏名、次日行写厂商名,场馆名取当前名字,撞名的筛选按钮补类别;
//   ③ 奖金中心的打码范围删掉,**不许回来**。
// 前两段喂真实数据形状真跑(纯层);后面是接线与「不许回来」的守卫。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (s: string) => s
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => { const t = l.trim(); return !t.startsWith('//') && !t.startsWith('*'); }).join('\n');

// ── ① 命名 ────────────────────────────────────────────────────────────────

test('① 自动场馆名 = 厂商名;三版历史格式都认得出(存量改名的前提)', () => {
  const labels = { vendorLabel: 'Dream Gaming', categoryLabel: '真人' };
  assert.equal(autoVenueName(labels), 'Dream Gaming', '自动场馆名不是厂商名 —— 又拼回了「类别 × 厂商」');
  const h = autoVenueNameHistory(labels);
  for (const old of ['真人 × Dream Gaming', 'Dream Gaming · 真人', 'Dream Gaming']) {
    assert.ok(h.includes(old), `认不出「${old}」—— 那一版的存量场馆改不了名`);
  }
  assert.ok(!h.includes('运营起的名字'), '把没生成过的名字也算进去了 —— 会抹掉运营改的名字');
});

// ── ② 返水明细一行的名字 ─────────────────────────────────────────────────

const venues = new Map<string, RebateVenueLabel>([
  ['v:PP:live', { name: 'Pragmatic Play', categoryLabel: '真人' }],
  ['v:PP:egame', { name: 'Pragmatic Play', categoryLabel: '电子' }],
  ['v:DG:live', { name: 'Dream Gaming', categoryLabel: '真人' }],
]);
const games = new Map([['pp:sweet', 'Sweet Bonanza'], ['echo:code', 'echo:code']]);
const book = { ...EMPTY_NAME_BOOK, categories: { live: '真人' } };
const R = (o: Partial<RebateDetailNameRow> & { groupKey: string }): RebateDetailNameRow => ({
  mode: 'realtime', gameCode: null, snapshot: null, ...o,
});

test('② 实时行写游戏名;老实时行(没存游戏码)、游戏查不到、次日行都写场馆名', () => {
  const out = rebateDetailNames([
    R({ groupKey: 'v:DG:live', gameCode: 'pp:sweet' }),
    R({ groupKey: 'v:DG:live' }),                                // 老实时记录,没有游戏码
    R({ groupKey: 'v:DG:live', gameCode: 'gone:game' }),         // 游戏已下架,目录里查不到
    R({ groupKey: 'v:DG:live', gameCode: 'echo:code' }),         // 查出来的名字就是码本身
    R({ groupKey: 'v:DG:live', mode: 'daily', gameCode: 'pp:sweet' }), // 次日行即使带码也不写游戏名
  ], { book, venues, games });
  assert.deepEqual(out.map((o) => o.gameName), ['Sweet Bonanza', null, null, null, null],
    '游戏名只该出现在带码、查得到、名字不是码本身的实时行上');
  assert.ok(out.every((o) => o.groupName === 'Dream Gaming'), '行的场馆名不对');
});

test('② 场馆名取**当前**名字,不取计提快照;场馆删了才用快照;老分组键走老名册', () => {
  const out = rebateDetailNames([
    R({ groupKey: 'v:DG:live', snapshot: '真人 × Dream Gaming' }), // 改名前记下的旧快照
    R({ groupKey: 'v:GONE:live', snapshot: '真人 × 已删厂商' }),     // 场馆已删
    R({ groupKey: 'live', snapshot: null }),                        // 场馆模型之前的老分组键
  ], { book, venues, games });
  assert.equal(out[0].groupName, 'Dream Gaming', '取了计提快照 —— 改名之后老明细会永远写旧名');
  assert.equal(out[1].groupName, '真人 × 已删厂商', '场馆删了却没回落到快照');
  assert.equal(out[2].groupName, '真人', '老分组键没走老名册');
});

test('② 筛选按钮:撞名的补「 · 类别」,不撞名的只写场馆名(D-1 = A)', () => {
  const out = rebateDetailNames([
    R({ groupKey: 'v:PP:live' }), R({ groupKey: 'v:PP:egame' }), R({ groupKey: 'v:DG:live' }), R({ groupKey: 'v:PP:live' }),
  ], { book, venues, games });
  assert.deepEqual(out.map((o) => o.chipName),
    ['Pragmatic Play · 真人', 'Pragmatic Play · 电子', 'Dream Gaming', 'Pragmatic Play · 真人'],
    '撞名的筛选按钮没补类别 —— 两个按钮一模一样');
  // 只有一个 Pragmatic Play 出现在本页时不补。
  const single = rebateDetailNames([R({ groupKey: 'v:PP:live' }), R({ groupKey: 'v:DG:live' })], { book, venues, games });
  assert.deepEqual(single.map((o) => o.chipName), ['Pragmatic Play', 'Dream Gaming'], '没撞名也补了类别');
});

// ── ③ 接线 ────────────────────────────────────────────────────────────────

test('③ 实时计提事件带上游戏码(明细实时行写游戏名的来源)', () => {
  const acc = code(read('src/lib/rebateAccrual.ts'));
  const rt = regionFrom(acc, 'export async function accrueRealtimeRebate', 'const BACKFILL_DAYS', 'venue-name · 实时计提');
  assert.match(rt, /gameCode: args\.gameCode,/, '实时计提事件没带游戏码 —— 明细实时行只能写场馆名');
  const ev = code(read('src/lib/analyticsEvents.ts'));
  assert.match(ev, /\.\.\.\(p\.gameCode \? \{ gameCode: p\.gameCode \} : \{\}\)/, '事件没把游戏码写进 payload');
});

test('③ 明细接口:场馆名取当前场馆表,游戏名走共用取法,算法在纯层', () => {
  // ⚠️ **2026-09-12 这段解析搬了家**:从 `api/vip/rewards/route.ts` 搬进
  // `lib/rebateDetailFeed.rebateDetailRows` —— 因为手机端那一页(`/rebate/detail`,游标分页)
  // 也要它,而留在 route 里就只能抄第二份,那形态是**同一个场馆在两页上叫两个名字**。
  // 守卫跟着搬,要守的事实一个字没变(改名之后老明细不许写旧名)。
  const feed = code(read('src/lib/rebateDetailFeed.ts'));
  assert.match(feed, /listVenues\(tenantId\)/, '明细没读当前场馆表 —— 改名之后老明细写旧名');
  assert.match(feed, /loadGameNames\(gameCodes\)/, '明细没查游戏名');
  assert.match(feed, /rebateDetailNames\(/, '明细的取名没走纯层那一份');
  for (const f of ['groupName: labels[i].groupName', 'gameName: labels[i].gameName', 'chipName: labels[i].chipName']) {
    assert.ok(feed.includes(f), `取名层没把「${f.split(':')[0]}」给出去`);
  }
});

test('③ 两个明细接口都吃**同一份**取名 —— 桌面端与手机端各钉一条', () => {
  // 合成「至少有一处调了」的话,删掉其中一端照样绿,而那正是"有一处漏了"的形态(纪律 ②⁷)。
  assert.match(code(read('src/app/api/vip/rewards/route.ts')), /rebateDetailRows\(user\.tenantId, events\)/,
    '桌面端那个接口(最近 300 条)没吃共用取名');
  assert.match(code(read('src/lib/rebateDetailFeed.ts')), /rebateDetailRows\(tenantId, page\)/,
    '手机端那个游标接口没吃共用取名');
});

test('③ 明细页面:行名 = 游戏名或场馆名,筛选按钮用接口给的按钮名(页面不拼)', () => {
  const ui = code(read('src/app/(promo)/vip/shared.tsx'));
  assert.match(ui, /\{r\.gameName \?\? r\.groupName\}/, '明细行没显示游戏名');
  // 勘误(2026-09-23):原来钉电脑端内嵌明细里那句 `name: r.chipName ?? r.groupName`。内嵌明细按 PO 定删除(PC 原型没有),
  // 场馆筛选只剩明细页一处 —— 那里按钮名由**服务端**算好(`rebateDetailFeed`),页面只显示,改钉这两段接线。
  assert.match(code(read('src/lib/rebateDetailFeed.ts')), /name: labels\[i\]\.chipName \?\? labels\[i\]\.groupName/, '筛选按钮没用接口给的按钮名 —— 撞名时两个按钮一模一样');
  assert.match(code(read('src/app/(promo)/rebate/detail/RebateDetailFeedClient.tsx')), /venues\.map\(\(v\) => <option key=\{v\.key\} value=\{v\.key\}>\{v\.name\}<\/option>\)/, '明细页筛选没用服务端给的按钮名(页面自己拼了)');
});

// ── ④ 奖金中心的打码范围不许回来(PRD §3.4,D-2 = A)─────────────────────────

test('④ 奖金中心页面:没有「打码范围」,也没有那句「范围外顺延」', () => {
  const panel = read('src/components/BonusPanel.tsx');
  const c = code(panel);
  assert.doesNotMatch(c, /打码范围/, '奖金中心又挂回了「打码范围」');
  assert.doesNotMatch(c, /function Chips\(|wagerScope|scopeChips/, '打码范围的渲染又回来了');
  assert.doesNotMatch(c, /范围外的游戏打码/, 'D-2:那句「范围外顺延」又回来了');
  // 前置:这确实是奖金中心那个组件,进度行还在(否则上面三条可能是因为读错文件才绿的)。
  assert.match(c, /打码 \{formatUsd\(current\.progress\)\}/, '读到的不是奖金中心组件');
});

test('④ 奖金接口与取数层:只喂那一块的字段与函数都没了', () => {
  const route = code(read('src/app/api/account/bonus/route.ts'));
  assert.doesNotMatch(route, /wagerScope|describeScope|scope:/, '奖金接口又返回打码范围字段了');
  assert.match(route, /progressPct:/, '读到的不是奖金接口');
  assert.doesNotMatch(code(read('src/lib/wagerPlayerView.ts')), /wagerScopeViews/, '奖金中心那一份取数又回来了');
  assert.doesNotMatch(code(read('src/lib/wagerScopeView.ts')), /describeWagerScope/, '打码范围的说法函数又回来了');
});

test('④ 客服知识库不再教玩家去奖金中心看「打码范围」', () => {
  const kb = read('docs/knowledge-base-player.md');
  const s92 = regionFrom(kb, '### 9.2 打码是怎么推进的', '### 9.3', 'venue-name · 知识库 §9.2');
  assert.doesNotMatch(s92, /奖金中心里那一笔奖金下面写着「打码范围」/, '知识库还在让玩家去看一块已经删掉的东西');
  assert.match(s92, /打开某一款游戏/, '知识库没告诉玩家现在去哪看打码比例');
});
