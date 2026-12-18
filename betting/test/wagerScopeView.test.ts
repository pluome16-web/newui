import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom, fnBody } from './sliceAt';
import { wagerTagOf, tagGrantOf, localGameName } from '../src/lib/wagerScopeView';
import { WAGER_FULL_BPS } from '../src/lib/wagerVenueSpec';

// 打码的**玩家可见面**(战役 T10,PRD `2026-09-07-rebate-venue-split` §3.6)。
//
// ⚠️ 2026-09-11:奖金中心每笔奖金下面那块「打码范围」随 PO 决定删除
// (PRD `2026-09-11-venue-name-vendor-only` §3.4)。本文件原来钉着它的说法函数
// (`describeWagerScope*`)、接口接线与存量 v1 旧胶囊 —— 那几组随功能一起删了,
// 「那一块不许回来」由 `test/venueNameVendorOnly.test.ts` 钉着。留下的是游戏页那一块:
//  ① 🔴 **玩家侧不许出现游戏码**(`localGameName` 查不到回 undefined,不回码本身);
//  ② 说法层不许自己去查配置;
//  ③ **游戏页标签**:有进行中奖金才显示,取哪一笔是产品判断;
//  ④ **两个落点各钉一条**(自研详情页 · 三方启动页),不合并成「至少有一处」;
//  ⑦ 玩家文案规矩。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
/** 去注释:本批注释里大量出现被断言的那些名字,不滤掉守卫会被自己的说明喂饱。 */
const code = (s: string) => s
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const VIEW = 'src/lib/wagerScopeView.ts';
const SERVER = 'src/lib/wagerPlayerView.ts';
const PANEL = 'src/components/BonusPanel.tsx';
const INHOUSE = 'src/app/games/[game]/page.tsx';
const INHOUSE_UI = 'src/app/games/[game]/GamePlay.tsx';
const LAUNCH = 'src/app/games/launch/[code]/page.tsx';

// ══ ① 🔴 玩家侧不许出现游戏码 ═══════════════════════════════════════════════

test('🔴 六合彩:名单里存的是玩法码,归并成彩种后仍然要有名字', () => {
  // **2026-09-08 实机撞到**:`venueGameKey` 把 `hk6:tema` 归并成 `hk6`,而
  // `gameLabel` 的名字表里只有玩法码、没有彩种码 —— 归并之后反而查不到名字,
  // 六合彩被显示成「已下架的游戏」。**那不是漏名字,是对玩家说了一句假话**:
  // 那款彩票好好地在架上。单测原来抓不到(喂的是自己编的名字表),只有打开页面才看得见。
  // (2026-09-11 起返水明细实时行的游戏名 `gameNames.loadGameNames` 也走它。)
  assert.equal(localGameName('hk6'), '香港六合彩');
  assert.ok(localGameName('dice'), '自研游戏也要有名字');
  // 而查不到的必须回 undefined —— 回码本身就是把 P-13 那条缺陷放回来。
  assert.equal(localGameName('ZZZ_NOT_A_GAME_9999'), undefined);
  assert.equal(localGameName('cg:sanguo'), undefined, '三方游戏名在目录里,不该由本地表编一个出来');
});

// ══ ② 说法层不许自己去查配置 ════════════════════════════════════════════════

test('② 说法层是纯层 —— 想在这一层偷读配置或查库,类型上就做不到', () => {
  // 纯层一旦摸到 `Tenant.config`,断言就要连着数据库跑,而这个文件是「说法的唯一事实源」。
  const src = code(read(VIEW));
  assert.ok(!/wagerBlockOf|tenant\.config|listVenues|prisma/.test(src),
    'wagerScopeView 自己去查配置了 —— 它只许吃调用方喂进来的那一份');
});

// ══ ③ 游戏页标签 ════════════════════════════════════════════════════════════

test('③ 标签文案:0 说「不计打码」,其余说比例', () => {
  // 0 那一档写成「打码 0%」的话,玩家会以为多打一点总能推进一点。
  assert.equal(wagerTagOf(0), '不计打码');
  assert.equal(wagerTagOf(-1), '不计打码');
  assert.equal(wagerTagOf(5000), '打码 50%');
  assert.equal(wagerTagOf(WAGER_FULL_BPS), '打码 100%');
});

test('③ 标签只吃一个数 —— 结构上不可能漏出游戏码', () => {
  const src = code(read(VIEW));
  const fn = regionFrom(src, 'export function wagerTagOf(', '\n}\n', 'T10 · 打码标签');
  assert.ok(!/gameCode|venueKey|code\b/.test(fn), '标签函数摸到了码 —— 那就有漏出去的路径了');
});

test('③ 没有进行中奖金时不显示这个标签(PRD §3.6)', () => {
  const fn = fnBody(code(read(SERVER)), 'gameWagerTag', 'T10 · 游戏页标签');
  assert.match(fn, /if \(!user\) return null;/, '未登录也该不显示');
  assert.match(fn, /if \(!grant\) return null;/,
    '没有进行中奖金时仍然显示了标签 —— 那一刻这个数对玩家没有信息量,而游戏头标签位很挤');
});

test('③ 标签与打码进度读**同一个**判定,不另算一遍', () => {
  // 另算的形态是「页面写 50%、进度按 0% 走」,而两处代码单看都对。
  const fn = fnBody(code(read(SERVER)), 'gameWagerTag', 'T10 · 游戏页标签');
  // 标签**直接调 `recordWagering` 用的那个 `wagerContribOf`**,连三档分支都不自己写(PRD §3.3c)。
  assert.match(fn, /wagerContribOf\(\{/, '没走 recordWagering 用的那个判定函数');
  assert.match(fn, /grantScope: grant\.scope/, '没把那笔奖金自己的那一列喂进去 —— 三档会合并');
  assert.match(fn, /config: wagerScopeV2Of\(tenant\.config\)/,
    '喂的不是租户当前配置 —— 玩家在游戏页看到的比例与他这一笔注实际会怎么算不符');
  assert.ok(!/grant\.scope == null/.test(fn),
    '又在这一层自己写了一遍分档 —— 判定必须只有 `wagerContribSourceOf` 一处');
  // 三态 venueKey:写成 `.catch(() => undefined)` 再 `?.key ?? null` 的话,
  // 一次查库失败会被折成 `null` = fail-closed,玩家看到「不计打码」。
  assert.match(fn, /try \{ venueKey = \(await venueOfGame\([^)]*\)\)\?\.key \?\? null; \} catch \{ venueKey = undefined; \}/,
    '三态 venueKey 的写法变了 —— 与 games/engine.ts 必须逐字同形');
});

// ══ ④ 多笔奖金取哪一笔(PRD 审查 #11)══════════════════════════════════════
//
// 这条写错**不会红**,而玩家在游戏页看到的会是另一笔奖金的比例 —— 他照着打,进度却不涨。

test('④ 取奖金中心**排在最前**的那一笔', () => {
  assert.equal(tagGrantOf(['第一笔', '第二笔', '第三笔']), '第一笔');
  assert.equal(tagGrantOf(['只有一笔']), '只有一笔');
  assert.equal(tagGrantOf([]), undefined);
});

test('④ 接线:游戏页标签真的按这条口径取,不是自己写了个下标', () => {
  const fn = fnBody(code(read(SERVER)), 'gameWagerTag', 'T10 · 游戏页标签');
  assert.match(fn, /tagGrantOf\(summary\.active\)/, '没走 tagGrantOf,或者喂的不是 getBonusSummary 的 active');
  assert.match(fn, /getBonusSummary\(tenant\.id, user\.id\)/,
    '另查了一遍 grants —— 两处排序会悄悄分叉,而两处代码单看都对');
  assert.ok(!/orderBy|createdAt|prisma\.bonusGrant/.test(fn), '在标签这一侧自己排了一遍序');
});

test('④ 「排在最前」的定义只有一处:发放时间升序,与 FIFO 推进同一条', () => {
  const bonus = code(read('src/lib/bonus.ts'));
  assert.match(bonus, /grants\.filter\(\(g\) => g\.status === 'ACTIVE'\)\.sort\(\(a, b\) => a\.createdAt\.getTime\(\) - b\.createdAt\.getTime\(\)\)/,
    'getBonusSummary 的 ACTIVE 排序变了 —— 游戏页标签与奖金中心的「进行中」会指向不同的两笔');
  const panel = code(read(PANEL));
  assert.match(panel, /active\.find\(\(a\) => a\.position === 0\)/,
    '奖金中心的「进行中」不再是第 0 笔 —— 与游戏页标签取的那一笔对不上');
});

// ══ ⑤ 两个落点各钉一条(纪律 ②⁷:合并成「至少有一处」的话删掉一个照样绿)════════

test('⑤ 落点一 · 自研游戏详情页挂了打码标签,且真的渲染出去', () => {
  const page = code(read(INHOUSE));
  assert.match(page, /gameWagerTag\(tenant, meta\.code, 'inhouse', user\)/, '自研详情页没取打码标签');
  assert.match(page, /wagerTag=\{wagerTag\}/, '取了但没往下传 —— 玩家看不到(纪律 ②⁴ 接线)');
  const ui = code(read(INHOUSE_UI));
  assert.match(ui, /\[vipTag, wagerTag\]\.filter\(Boolean\)\.join\(' · '\)/,
    'GamePlay 收了 wagerTag 却没渲染进游戏头');
});

test('⑤ 落点二 · 三方启动页挂了打码标签,且真的渲染出去', () => {
  const page = code(read(LAUNCH));
  assert.match(page, /gameWagerTag\(tenant, code, 'provider', user\)/, '三方启动页没取打码标签');
  assert.match(page, /const sub = \[cat\.label, vipTag, wagerTag\]/,
    '取了但没拼进游戏头的副标题 —— 玩家看不到');
});

// ══ ⑦ 玩家端文案规矩 ═══════════════════════════════════════════════════════

test('⑦ 打码相关的玩家文案:没有 markdown 星号、没有 HTML 实体、不指方位', () => {
  // 既有那条全仓守卫(memberCenter)只扫 `(member)` / `games` / `components/aurora`,
  // 这两个文件**都不在它的扫描面里**,所以这里自己扫一遍。
  const files = [VIEW, PANEL];
  for (const f of files) {
    const src = read(f);
    for (const [i, line] of src.split('\n').entries()) {
      const t = line.trim();
      if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
      const strs = [...line.matchAll(/(['"`])((?:[^\\]|\\.)*?)\1/g)].map((m) => m[2]);
      for (const s of strs) {
        assert.ok(!/\*\*/.test(s), `${f}:${i + 1} 玩家文案里有 markdown 星号,页面会原样显示:${s.slice(0, 60)}`);
        assert.ok(!/&(gt|lt|amp|nbsp|quot);/.test(s), `${f}:${i + 1} 玩家文案里有 HTML 实体:${s.slice(0, 60)}`);
        assert.ok(!/(右下角|左上角|右上角|左下角|下方|上方|右侧的|左侧的)/.test(s),
          `${f}:${i + 1} 玩家文案指了方位 —— 方位在本项目里随屏宽变(FP-04),要说入口的名字:${s.slice(0, 60)}`);
      }
    }
  }
  // 前置断言:文案真的在扫描面里(纪律 ②ᶻ′,别让守卫空转)。
  assert.ok(repoFiles(/^src\/lib\/wagerScopeView\.ts$/).length === 1, 'wagerScopeView.ts 不在仓库扫描面里');
  assert.ok(read(VIEW).includes('不计打码'), '扫描面里没有打码文案 —— 这条守卫在空转');
});
