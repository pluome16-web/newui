import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  lostGamesRowMembers, lostMemberIndex, LOST_MEMBER_TEXT,
  type GameNow,
} from '../src/lib/venueOverviewSpec';
import type { VenueRow } from '../src/lib/venueSpec';

// 战役 T06(2026-09-09,独立小单):**改分类立刻对齐场馆行** + **手工行掉出成员要标红**。
//
// 两半各自的失败形态都**完全静默**,而且方向相反:
//  · 不对齐 → 那一款**永久未归属**(不返水、打码 0%、经验也不涨)——停发;
//  · 掉出手工名单 → 它被下一档接住,**按另一个价继续发钱** ——错价,而且比未归属更隐蔽
//    (未归属至少会在生效值总览里标红,掉出名单原来连红都没有)。
//
// 判定在纯层,所以下面**喂真实数据形状跑一遍**(纪律 ②ˣ:grep 能证明某个符号出现过,
// 永远证明不了它此刻指的是什么);接线单独钉(②⁷/②⁗:函数写对、接错地方,故障形态一样)。

const read = (p: string) => readFileSync(p, 'utf8');
/** 注释里写着被扫的那个名字是常态,所以源码守卫一律先剥注释(纪律 ②′)。 */
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

const gamesRow = (key: string, categoryKey: string, gameCodes: string[]): VenueRow =>
  ({ key, categoryKey, rule: 'games', gameCodes, enabled: true });
const now = (categoryKey: string | null, venueKey: string | null): GameNow => ({ categoryKey, venueKey });

// ── ① 纯层:哪几款掉出了手工名单 ────────────────────────────────────────────

test('T06 ①:一级被改到别处的成员算掉出,还在这一级的不算', () => {
  const rows = [gamesRow('m1', 'inhouse', ['dice', 'plinko', 'limbo'])];
  const lost = lostGamesRowMembers(rows, new Map([
    ['dice', now('inhouse', 'm1')],      // 还在
    ['plinko', now('lottery', 'g:plinko')], // 一级被改到彩票 → 掉出,且被单游戏行接住了
    ['limbo', now('inhouse', 'm1')],     // 还在
  ]));
  assert.deepEqual(lost.get('m1')?.map((m) => m.code), ['plinko']);
  assert.equal(lost.get('m1')?.[0].reason, 'category_moved');
  // **「现在按哪一行算」必须说得出来** —— 只说"掉出去了"的话,运营看不出这是停发还是错价。
  assert.equal(lost.get('m1')?.[0].nowVenueKey, 'g:plinko');
  assert.equal(lost.get('m1')?.[0].categoryKey, 'lottery');
});

test('T06 ①:一款都没掉的行不进 Map(场馆页那一列才画得出 0 与 N 的区别)', () => {
  const rows = [gamesRow('m1', 'inhouse', ['dice'])];
  assert.equal(lostGamesRowMembers(rows, new Map([['dice', now('inhouse', 'm1')]])).size, 0);
});

test('T06 ①:归在没有稳定标识的自定义一级下 → 掉出,原因另算一档', () => {
  const rows = [gamesRow('m1', 'inhouse', ['dice'])];
  const lost = lostGamesRowMembers(rows, new Map([['dice', now(null, null)]]));
  assert.equal(lost.get('m1')?.[0].reason, 'no_category_key');
  // 未归属也是可能的结局(没有别的行收得下它),这一格要如实是 null。
  assert.equal(lost.get('m1')?.[0].nowVenueKey, null);
});

test('T06 ①:**看不见的码不下结论** —— 永远为真的假警报比不报更糟', () => {
  // 名单里那些调用方清单里没有的码(彩种目录码 `hk6`、已被平台停用的三方)。
  // 判成"掉出"的话那个红标记**永远**亮着,而一页里只要有一个永远红的,整页就没人看了。
  const rows = [gamesRow('m1', 'inhouse', ['dice', 'hk6'])];
  const lost = lostGamesRowMembers(rows, new Map([['dice', now('inhouse', 'm1')]]));
  assert.equal(lost.size, 0);
});

test('T06 ①:只看手工行 —— 自动行(vendor/game/subcat)没有"名单"这回事', () => {
  const rows: VenueRow[] = [
    { key: 'v:PP:egame', categoryKey: 'egame', rule: 'vendor', vendorKey: 'PP', enabled: true },
    { key: 'g:dice', categoryKey: 'inhouse', rule: 'game', gameCode: 'dice', enabled: true },
    { key: 's:1', categoryKey: 'egame', rule: 'subcat', subCategoryId: 's1', enabled: true },
  ];
  assert.equal(lostGamesRowMembers(rows, new Map([['dice', now('lottery', null)]])).size, 0);
});

test('T06 ①:**禁用的行不算掉出** —— 判的是一级,不是"此刻归到哪一行"', () => {
  // 禁用之后成员确实落到别处了,但那是运营自己按的开关、状态列里写着。
  // 拿"归属 ≠ 本行"当判据的话,每禁用一行就凭空多出一批"掉出"的假信号。
  const rows: VenueRow[] = [{ ...gamesRow('m1', 'inhouse', ['dice']), enabled: false }];
  assert.equal(lostGamesRowMembers(rows, new Map([['dice', now('inhouse', null)]])).size, 0);
});

test('T06 ①:六合彩玩法码按彩种归并后再比(与 `rowMatches` 同一份口径)', () => {
  const rows = [gamesRow('m1', 'lottery', ['hk6:tema'])];
  const lost = lostGamesRowMembers(rows, new Map([['hk6', now('inhouse', 'g:hk6')]]));
  assert.deepEqual(lost.get('m1')?.map((m) => m.code), ['hk6']);
});

test('T06 ①:按行 / 按游戏是同一份事实翻出来的两个视角,不许各算一遍', () => {
  const rows = [gamesRow('m1', 'inhouse', ['plinko']), gamesRow('m2', 'egame', ['eh:x'])];
  const byVenue = lostGamesRowMembers(rows, new Map([
    ['plinko', now('lottery', 'g:plinko')],
    ['eh:x', now('live', 'v:PP:live')],
  ]));
  const byGame = lostMemberIndex(byVenue);
  assert.equal(byGame.get('plinko')?.venueKey, 'm1');
  assert.equal(byGame.get('eh:x')?.venueKey, 'm2');
  // 两个视角的总数必须相等 —— 对不上的形态是「场馆页说掉了 2 款,总览只标得出 1 款」。
  assert.equal(byGame.size, [...byVenue.values()].reduce((n, v) => n + v.length, 0));
});

test('T06 ①:每一档掉出原因都有运营看得懂的话', () => {
  for (const r of ['category_moved', 'no_category_key'] as const) {
    assert.ok(LOST_MEMBER_TEXT[r]?.length > 0, `${r} 没有文案`);
  }
});

// ── ② 接线:改分类的**两条路**都要触发对齐 ──────────────────────────────────
//
// ⚠️ **按落点各钉一条,绝不合并成 `some`**(纪律 ②⁷):合并之后删掉其中一条照样绿,
//    而那正是「单款改了会自愈、批量改了不会」这个形态 —— 两处代码单看都对。

test('T06 ②:单款改分类 —— 平台 PUT / 租户 PUT / 清除 DELETE **三支各一条**', () => {
  const src = strip(read('src/app/api/admin/games/[code]/category/route.ts'));
  assert.match(src, /realignVenuesAfterCategoryChange\(\{ platform: true \}, \[gameCode\]\)/,
    '平台 PUT 没触发对齐 —— 平台指派对所有租户生效,这条漏掉影响面最大');
  assert.match(src, /realignVenuesAfterCategoryChange\(\{ tenantId \}, \[gameCode\]\)/,
    '租户 PUT 没触发对齐 —— 运营改完分类那一款会一直未归属');
  const at = src.indexOf('export async function DELETE');
  assert.ok(at > 0, 'DELETE 的锚点没找到 —— 这条守卫已经扫不到东西了');
  assert.match(src.slice(at), /realignVenuesAfterCategoryChange\(\s*isPlatform \? \{ platform: true \} : \{ tenantId: tenantId! \}/,
    '清除(DELETE)那一支没触发对齐 —— 清除本身就是一次改分类');
});

test('T06 ②:批量改分类也要触发对齐(与单款那条**独立**一条)', () => {
  const src = strip(read('src/app/api/admin/games/category/bulk/route.ts'));
  assert.match(src, /realignVenuesAfterCategoryChange\(\s*isPlatform \? \{ platform: true \} : \{ tenantId: tenantId! \}, codes,/,
    '批量归类没触发对齐,或没按侧传作用域');
  // **喂 `codes` 不是 `toUpdate`**:与清二级同一个理由 —— 「本就在这个分类里」的那些,
  // 行仍可能停在更早的一级上(上一轮对齐失败 / 先改分类后建行),只喂改动的那批就永远没人管它们。
  assert.ok(!/realignVenuesAfterCategoryChange\([^)]*toUpdate/.test(src),
    '对齐只喂了真改动的那批 —— 幂等命中的游戏,过期的行永远等不到人来对齐');
});

test('T06 ②:对齐逻辑**全仓只有一份**(两处调的是同一个函数)', () => {
  // 判据钉在**写语句**上,不是"文件里出现过这个函数名":另写一份判定的形态就是
  // 别处又出现一句 `rebateVenue.update({... categoryKey ...})`。
  const files = [
    'src/lib/venues.ts',
    'src/app/api/admin/games/[code]/category/route.ts',
    'src/app/api/admin/games/category/bulk/route.ts',
    'src/lib/venueOverviewSpec.ts',
  ];
  const hits = files.flatMap((f) => (strip(read(f)).match(/rebateVenue\.update\([^;]*data: \{ categoryKey/g) ?? []).map(() => f));
  assert.deepEqual(hits, ['src/lib/venues.ts'], `改一级的写语句出现在多处:${hits.join(',')}`);
  const lib = strip(read('src/lib/venues.ts'));
  // 而 `venues.ts` 里那一句必须长在**共用函数**里 —— 长在 `ensureAutoVenues` 里的话,
  // 改分类那两条路要么调不到,要么只能再抄一份。
  const at = lib.indexOf('export async function realignGameVenueRows');
  assert.ok(at > 0, '共用的对齐函数不见了');
  const end = lib.indexOf('\n}', at);
  assert.match(lib.slice(at, end), /rebateVenue\.update\(\{ where: \{ id: r\.id \}, data: \{ categoryKey: want \} \}\)/,
    '共用函数里没有那句写 —— 对齐被搬回调用方了');
  // 目录同步那条路也必须调它,不许自己再来一遍。
  assert.match(lib, /const recat = await realignGameVenueRows\(/, '目录同步不再走共用函数');
});

test('T06 ②:对齐完**必须 bump 场馆缓存**,而且 bump 长在共用函数里', () => {
  const lib = strip(read('src/lib/venues.ts'));
  const at = lib.indexOf('export async function realignGameVenueRows');
  const end = lib.indexOf('\n}', at);
  assert.match(lib.slice(at, end), /if \(out\.realigned > 0\) await venueCache\.bump\(\)/,
    '对齐完没 bump 缓存 —— 库里对上了,页面还端着旧归属,而运营点完就会去看那一页');
  // 放在调用方的话,新加一个触发点就要有人记得再写一次,漏了完全静默。
  assert.ok(!/gameVenuesRecategorized > 0\) await venueCache\.bump/.test(lib),
    'bump 又被搬回调用方了 —— 下一个触发点会忘');
});

test('T06 ②:对齐失败**不让改分类失败**,但必须回执给运营', () => {
  const lib = strip(read('src/lib/venues.ts'));
  const at = lib.indexOf('export async function realignGameVenueRows');
  const end = lib.indexOf('\n}', at);
  const body = lib.slice(at, end);
  assert.match(body, /out\.failed\+\+/, '对齐失败没被计数');
  assert.ok(!/throw /.test(body), '对齐失败会抛 —— 运营的正事(改分类)会被一次对齐失败整个打掉');

  // 回执:两条路都要把两个数回出去,**各钉一条**。
  const single = strip(read('src/app/api/admin/games/[code]/category/route.ts'));
  assert.equal((single.match(/venueRealignFailed: realign\.failed/g) ?? []).length, 6,
    '单款那条路的三支(平台 PUT / 租户 PUT / DELETE)没有各自把失败数写进审计与回执');
  const bulk = strip(read('src/app/api/admin/games/category/bulk/route.ts'));
  assert.match(bulk, /venueRealignFailed: realign\.failed,/, '批量那条路没回执失败数');

  // **回执要真的到运营眼前** —— 只回在 JSON 里等于没说(接口回了、界面不读)。
  const ui = strip(read('src/app/admin/games/GamesClient.tsx'));
  assert.match(ui, /if \(d\.venueRealignFailed\) \{/, '单款改分类的界面没读对齐失败数');
  assert.match(ui, /d\.venueRealignFailed \?/, '批量归类的回执文案没读对齐失败数');
});

test('T06 ②:两个信号面都读同一份「掉出名单」,页面里不重算', () => {
  const api = strip(read('src/app/api/admin/game-plane/effective/route.ts'));
  assert.match(api, /lostGamesRowMembers\(/, '生效值总览接口没算掉出成员');
  assert.match(api, /lostMemberIndex\(lostByVenue\)/, '按游戏那个视角不是翻出来的 —— 各算一遍必漂');

  // 场馆页(按行的数)与生效值总览(按游戏的标记)**各钉一条**,合并的话删一处照样绿。
  const venues = strip(read('src/app/admin/venues/VenuesClient.tsx'));
  assert.match(venues, /setLost\(j\.data\.lostByVenue \?\? \{\}\)/, '场馆页没读掉出名单');
  assert.match(venues, /lost\[r\.key\]\?\.length \?\? 0/, '场馆页那一列没画出这一行掉了几款');
  assert.ok(!/rule !== 'games'[\s\S]{0,40}gameCodes\.length/.test(venues),
    '场馆页拿「名单里写了几个」顶替了「掉了几款」');

  const plane = strip(read('src/app/admin/game-plane/GamePlaneForm.tsx'));
  assert.match(plane, /r\.lostFromVenueKey/, '生效值总览没标出哪几款掉出了名单');
  assert.match(plane, /LOST_MEMBER_TEXT\[r\.lostReason\]/, '总览没说清是哪一步导致掉出的');
  // 表宽必须跟着列数走(admin-design:`scroll.x` 恰好等于列宽之和)。
  // 2026-09-09(T102)加了「返水比例 / 打码贡献」两列(各 COL.chain),这里跟着走。
  // 「两处必须是同一组数」那条判据在 `test/venuePage.test.ts`(它把列宽逐项解析出来比对);
  // 这里钉的是**手工名单那一列加进去之后 scroll.x 真的跟着改了**,两条不同原理。
  assert.match(plane, /const EFF_SCROLL_X = COL_NAME \+ COL_NAME \+ COL_TEXT \+ COL\.tag \+ COL\.chain \+ COL\.chain \+ COL_TEXT;/,
    '加了一列没改 scroll.x —— 固定列会盖住左邻列');
});

test('T06 ②:**没有顺手放松「一行一个一级」**,也没顺手改未归属的系数', () => {
  // 本单明确不做的两件(派单 §3.3):放松 `rowMatches` 的一级判定会让 PRD 冻结的
  // 「一行一个一级」当场失效;把未归属的系数改成非 0 是拿"缓解"掩盖归属问题。
  const spec = strip(read('src/lib/venueSpec.ts'));
  assert.match(spec, /if \(row\.categoryKey !== f\.categoryKey\) return false;/,
    '`rowMatches` 的一级判定被放松了 —— 那是 PRD 冻结的「一行一个一级」');
  // 未归属 = 0 的**行为**已由 `test/turnoverCoef.test.ts` 钉着;这里钉的是本单
  // 「不许顺手改它来缓解归属问题」——锚在那一行判定本身上。
  const coef = strip(read('src/lib/turnoverCoef.ts'));
  assert.match(coef, /if \(scope\.venueKey === null\) return 0;/,
    '未归属不再返回 0 —— 本单明确不许拿改系数来"缓解"归属问题(派单 §3.3)');
});
