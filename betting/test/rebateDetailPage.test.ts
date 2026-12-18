import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
// **全文 grep 的断言必须先剥注释**:这两条当场栽在这上面 —— 组件的文件头注释里
// 原样写着「没有翻页控件」与「绝不 import `rebateDetailFeed`」,守卫于是扫到了
// **自己要禁的那个名字的引用**(纪律 ②ʸ:扫描器分不出「主张」和「对主张的引用」)。
import { stripComments } from './providerLandings';

// 返水明细独立页(手机端,无限滚动)的守卫。
// PRD `docs/prd/2026-09-12-rebate-detail-page.md`。
//
// 这里钉的都属于「改坏了不报错、只会悄悄错」:
//  · 空批不许交给滚动哨兵 —— 失败形态是**少掉半年历史而页面看起来正常**;
//  · 自动加载必须有可点的兜底 —— `IntersectionObserver` 在某些环境里一次回调都不来;
//  · 失败之后要能继续,且不许空转打接口;
//  · 客户端组件只许 import 纯层(引了有 IO 的那层 = 打包炸,那道守卫是一次生产停机换来的)。
//
// 行为口径(归属日 / 分组 / 完整的天 / 游标)在 `test/rebateDetailSpec.test.ts`
// **喂真实数据跑纯函数**,这里只钉接线与形态 —— grep 证明不了一个符号此刻指的是什么(纪律 ②ˣ)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const CLIENT = 'src/app/(promo)/rebate/detail/RebateDetailFeedClient.tsx';
const PAGE = 'src/app/(promo)/rebate/detail/page.tsx';
const ROUTE = 'src/app/api/vip/rebate/detail/route.ts';
const FEED = 'src/lib/rebateDetailFeed.ts';

// ── ① 这一页没有翻页控件(这是这一单的需求本体)────────────────────────────────

test('明细页没有任何翻页控件 —— 往下滑就一直出', () => {
  const ui = stripComments(read(CLIENT));
  for (const banned of ['上一页', '下一页', '第 ', 'setPage']) {
    assert.ok(!ui.includes(banned), `明细页又长出翻页控件了(命中「${banned}」)—— PO 定的是往下滑刷新`);
  }
});

// ── ② 自动加载 + 可点的兜底,共用同一个取数函数 ───────────────────────────────

test('滚动哨兵与「加载更多」按钮走**同一个** load —— 各写一份必然漂', () => {
  const ui = read(CLIENT);
  assert.match(ui, /new IntersectionObserver\(\(es\) => \{ if \(es\[0\]\?\.isIntersecting\) void load\(\); \}/,
    '滚动哨兵没接 load');
  // 兜底按钮:自动加载在某些环境里一次回调都不来,只做自动的话列表永远停在第一批且零提示。
  assert.match(ui, /<button className="au-ghost" onClick=\{\(\) => void load\(\)\}>加载更多<\/button>/,
    '「加载更多」按钮没了 —— `IntersectionObserver` 不回调的环境里列表会永远停在第一批');
  assert.match(ui, /<button className="au-ghost" onClick=\{\(\) => void load\(\)\}>加载失败,重试<\/button>/,
    '失败之后没有重试出口(静默停住与"到底了"在屏幕上长得一样)');
});

test('哨兵在「失败 / 停下来等点」时**不挂** —— 否则弱网下一直空转打接口', () => {
  const ui = read(CLIENT);
  const eff = regionFrom(ui, 'const el = sentinel.current;', 'const pickVenue', '哨兵 effect');
  assert.match(eff, /if \(!el \|\| !hasMore \|\| err \|\| stalled\) return;/, '哨兵没有在失败 / 停顿态下停掉');
});

// ── ③ 空批:一次动作内部续,不交给哨兵(本单最容易静默的一条)──────────────────

test('空批在**一次 load 内部**往前续,不交给滚动哨兵', () => {
  const load = regionFrom(read(CLIENT), 'const load = useCallback', 'const el = sentinel.current;', 'load');
  assert.match(load, /for \(let hop = 0; hop < MAX_EMPTY_HOPS; hop\+\+\)/,
    '空批不再在一次动作里续 —— 高度不变、哨兵不再触发,加载会悄悄停住而玩家以为到底了');
  assert.match(load, /if \(d\.rows\.length > 0 \|\| !d\.hasMore\) break;/, '拿到行 / 到底了之后没有停下来');
  assert.match(load, /if \(acc\.length === 0 && more\) setStalled\(true\)/,
    '续满了还是空时没有留一个可点的出口 —— 那时哨兵已经不会再触发了');
});

test('换场馆要清空已加载的行 + 游标回第一批', () => {
  const pick = regionFrom(read(CLIENT), 'const pickVenue =', 'const days =', '换场馆');
  assert.match(pick, /setRows\(\[\]\)/, '换场馆没清空 —— 两个场馆的行会拌在一起');
  assert.match(pick, /void load\(\{ venueKey: key \}\)/, '换场馆没有从第一批重新取');
});

// ── ④ 客户端边界:只许 import 纯层 ────────────────────────────────────────────

test('客户端组件只 import 纯层,不许碰有 IO 的那层', () => {
  const ui = stripComments(read(CLIENT));
  assert.match(ui, /from '@\/lib\/rebateDetailSpec'/, '没用纯层的口径');
  assert.ok(!ui.includes('rebateDetailFeed'), '客户端组件引了有 IO 的取数层 —— 打包会把 prisma 拖进浏览器');
});

// ── ⑤ 首批服务端直出,与接口调**同一个**取数函数(两处各钉一条)────────────────

test('首批由页面服务端直出', () => {
  const page = read(PAGE);
  assert.match(page, /await rebateDetailFeed\(\{/, '首批没有服务端直出');
  assert.match(page, /cursor: null/, '首批带了游标');
  assert.match(page, /await resolveRebateVenueKey\(user\.tenantId, user\.id, searchParams\.venue \?\? null\)/,
    '`?venue=` 没走校验 —— 无效值会让页面永远空着');
  assert.ok(!page.includes('<h1'), '页面自己写了 h1 —— 标题在外框(优惠中心只许一个 h1)');
  assert.match(page, /if \(!user\) \{/, '未登录那一支没了');
});

test('后续批次由接口给,与首批**同一个**取数函数', () => {
  // 合成一条的话,删掉其中一处照样绿(纪律 ②⁷)。
  assert.match(read(ROUTE), /await rebateDetailFeed\(\{/, '接口没调共用取数函数');
  assert.match(read(ROUTE), /decodeRebateCursor\(q\.get\('cursor'\)\)/, '游标没走纯层的解析(解不出来要回落第一批)');
  assert.match(read(ROUTE), /await resolveRebateVenueKey\(user\.tenantId, user\.id, q\.get\('venue'\)\)/, '接口的 `venue` 没走校验');
});

// ── ⑤′ 最新那一天的合计:服务端给真值,不是「已加载行之和」(2026-09-12,PO 定)──────
// 修的是一个**玩家会直接看错数**的形态:那一页的最新那一天永远只加载了一部分,
// 只求和的话第一眼看到的今日返水偏小(实测一天 200 笔的账号显示 $100,真值 $500),
// 而那是他最在意的数、他看一眼就关掉。

test('客户端把权威合计喂进纯层(接线)', () => {
  const ui = stripComments(read(CLIENT));
  assert.match(ui, /groupRebateByDay\(rows, t\.tzOffsetMin, dayTotals\)/,
    '最新那一天还在用"已加载行之和" —— 玩家第一眼看到的今日返水会偏小');
});

test('换场馆要换成新的那份权威合计 —— 合计是按场馆算的', () => {
  const pick = regionFrom(read(CLIENT), 'const load = useCallback', 'const el = sentinel.current;', 'load');
  assert.match(pick, /setDayTotals\(firstPage\?\.dayTotals\)/,
    '换场馆后还用旧的那份 —— 那一天会显示上一个场馆的合计,而它看起来完全正常');
});

test('服务端只在**首批**算,且「最新那一天」按归属日取最大(不是第一行的日期)', () => {
  const feed = stripComments(read(FEED));
  // 第一行可能是一条补结的日结行:到账最晚、归属日却很早。拿它当"最新那天"会算错另一天。
  assert.match(feed, /for \(const r of rows\) \{[\s\S]*?const d = rebateDayOf\(r, tz\);[\s\S]*?if \(latest === null \|\| d > latest\) latest = d;/,
    '「最新那一天」不是按归属日取最大的 —— 补结的日结行会把它带偏');
  assert.match(feed, /if \(!cursor\) \{/, '权威合计没有限定在首批 —— 每批都算是白花查询');
});

test('**合计走事件表,不许改用 `RebateSettlement`** —— 那是另一套口径', () => {
  // 计提表有现成的 dateKey + rebateCents,看着更省。但冲正会减计提表、而明细里那一行还在
  // —— 于是「当日合计」小于「下面各行加起来」,玩家拿计算器一加就对不上。
  const total = regionFrom(read(FEED), 'export async function rebateDayTotal(', 'export interface RebateDetailFeed', '当日合计');
  assert.match(total, /prisma\.analyticsEvent\.findMany/, '当日合计没读事件表');
  assert.ok(!total.includes('rebateSettlement'), '当日合计改读计提表了 —— 冲正时会与下面各行之和对不上');
  assert.match(total, /if \(rebateDayOf\(row, tzOffsetMin\) !== day\) continue;/,
    '归属日没在内存里用同一个函数精确过滤 —— SQL 里另写一份必然与客户端漂移');
});

// ── ⑥ 隔离:双作用域 ─────────────────────────────────────────────────────────

test('取数只在本人本租户范围内 —— `venue` 只是筛选维度', () => {
  const feed = read(FEED);
  assert.match(feed, /const scope = \{ tenantId, userId, type: TYPE \}/, '事件查询没有双作用域');
  // 租户身份来自会话,不从 query 取(接口里那两个参数只影响筛选与游标)。
  assert.match(read(ROUTE), /const user = await requireUser\(\)/, '接口没有取会话用户');
  assert.ok(!read(ROUTE).includes("q.get('tenant"), '接口从 query 取租户 —— 隔离红线');
});

// ── ⑦ 领取记录:沿用老口径,但把那个静默截断说出来 ────────────────────────────

test('领取记录说明只展示最近 100 次(这个截断原来一个字都没提示)', () => {
  const ui = read(CLIENT);
  assert.match(ui, /const CLAIM_LIMIT = 100;/, '上限常量没了');
  assert.match(ui, /records\.length >= CLAIM_LIMIT && \([\s\S]*?仅展示最近 \{CLAIM_LIMIT\} 次领取/,
    '没有告诉玩家领取记录是截断的 —— 在一个号称"能拉到底"的页面里更像缺陷');
});
