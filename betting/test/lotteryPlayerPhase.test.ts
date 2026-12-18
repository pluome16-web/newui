// 六合彩玩家页「不在卖时」的三种展示(2026-09-17 PO 定:1A 2A 3A 4A 5A)。
//   ① 已封盘、未开奖 → closed:期数区「等待开奖 + 开奖日」,投注区只读,按钮「已封盘」;
//   ② 已开奖、下一期已排好 → upcoming:距开盘倒计时,投注区显示**下一期的赔率**且只读,按钮「未开盘」;
//   ③ 已开奖、没有下一期(或只有草稿)→ idle:投注区收起换成说明卡;
//   三种都每 30 秒自己刷新。改之前 ② ③ 在玩家页上长得一模一样,按钮一律写「已封盘」,页面停着也不刷新。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  lotteryPlayerPhase, openInMs, shouldPollLottery, lockedBetLabel, drawDateLabel, hms,
} from '../src/lib/lotteryPlayerPhase';
import { defaultLotteryConfig } from '../src/lib/lotteryConfig';
import { DEFAULT_WUXING_HORSE } from '../src/lib/lotteryRules';
import { playerDrawsPayload, type PlayerDrawRow } from '../src/lib/lotteryPlayerSpec';
import { regionFrom } from './sliceAt';

const ROOT = join(__dirname, '..');
const code = (p: string) => readFileSync(join(ROOT, p), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const NOW = Date.parse('2026-09-17T12:00:00Z');
const cur = (closeAt: string) => ({ issue: '2026-100', closeAt, drawDate: '2026-09-18' });
const nxt = (openAt: string | null) => ({ issue: '2026-101', openAt, drawDate: '2026-09-20' });

test('阶段判定:在卖 / 已封盘 / 即将开盘 / 暂无下期', () => {
  assert.equal(lotteryPlayerPhase({ currentDraw: cur('2026-09-17T13:00:00Z'), nextDraw: nxt(null) }, NOW).kind, 'open');
  // 截止那一刻就算封盘(与下注接口 closeAt > now 才收注同向)
  assert.equal(lotteryPlayerPhase({ currentDraw: cur('2026-09-17T12:00:00Z'), nextDraw: null }, NOW).kind, 'closed');
  const closedWithNext = lotteryPlayerPhase({ currentDraw: cur('2026-09-17T11:00:00Z'), nextDraw: nxt('2026-09-17T14:00:00Z') }, NOW);
  assert.equal(closedWithNext.kind, 'closed');
  assert.equal(closedWithNext.kind === 'closed' && closedWithNext.next?.issue, '2026-101', '已封盘时丢了下一期 —— 横幅说不出下期什么时候开');
  assert.equal(lotteryPlayerPhase({ currentDraw: null, nextDraw: nxt('2026-09-17T14:00:00Z') }, NOW).kind, 'upcoming');
  assert.equal(lotteryPlayerPhase({ currentDraw: null, nextDraw: null }, NOW).kind, 'idle', '② ③ 又分不开了');
  assert.equal(lotteryPlayerPhase({ currentDraw: undefined, nextDraw: undefined }, NOW).kind, 'idle');
});

test('距开盘:没设开盘时间、或开盘时间已过但还没开 → 「即将开盘」,不显示负数或 00:00:00', () => {
  assert.equal(openInMs(nxt('2026-09-17T13:00:00Z'), NOW), 3_600_000);
  assert.equal(openInMs(nxt(null), NOW), null);
  assert.equal(openInMs(nxt('2026-09-17T12:00:00Z'), NOW), null);
  assert.equal(openInMs(nxt('2026-09-17T11:59:00Z'), NOW), null);
});

test('按钮文案三档各不相同,只有已封盘说「已封盘」;不在卖的三档都要刷新', () => {
  assert.equal(lockedBetLabel('closed'), '已封盘');
  assert.equal(lockedBetLabel('upcoming'), '未开盘');
  assert.equal(lockedBetLabel('idle'), '暂未开售');
  const open = lotteryPlayerPhase({ currentDraw: cur('2026-09-17T13:00:00Z'), nextDraw: null }, NOW);
  assert.equal(shouldPollLottery(open), false);
  for (const kind of ['closed', 'upcoming', 'idle'] as const) {
    const p = kind === 'closed' ? lotteryPlayerPhase({ currentDraw: cur('2026-09-17T11:00:00Z'), nextDraw: null }, NOW)
      : kind === 'upcoming' ? lotteryPlayerPhase({ currentDraw: null, nextDraw: nxt(null) }, NOW)
        : lotteryPlayerPhase({ currentDraw: null, nextDraw: null }, NOW);
    assert.equal(shouldPollLottery(p), true, `${kind} 不刷新 —— 开奖结果 / 下一期开盘玩家看不到`);
  }
});

test('开奖日按字符串取,不经时区换算;倒计时小时不封顶', () => {
  assert.equal(drawDateLabel('2026-09-08'), '9月8日');
  assert.equal(drawDateLabel(null), null);
  assert.equal(drawDateLabel('坏值'), null);
  assert.equal(hms(72 * 3_600_000 + 61_000), '72:01:01');
  assert.equal(hms(-5), '00:00:00');
});

// ── 接口组装:没有当前期时,赔率取下一期的快照(PO 2A),不取模板 ──
const nextRow: PlayerDrawRow & { openAt: Date | null } = {
  id: 'd-next', issue: '2026-101', drawDate: '2026-09-20', closeAt: new Date('2026-09-20T12:00:00Z'), openAt: new Date('2026-09-18T01:00:00Z'),
  plays: { tema: { enabled: true, odds: { '01': 47000 }, minCents: 100, maxCents: 100000 } }, mappings: {},
};

test('接口:只有下一期 → 赔率是下一期的快照,并返回下一期的期号 / 开盘时间 / 开奖日', () => {
  const cfg = defaultLotteryConfig('HORSE', DEFAULT_WUXING_HORSE);
  cfg.enabled = true;
  const p = playerDrawsPayload({ cfg, draw: null, next: nextRow, recent: [], pendingPrev: null, now: new Date(NOW) });
  assert.equal(p.config.plays.tema?.odds['01'], 47000, '显示的是模板赔率,不是下一期开盘后的真实赔率');
  assert.notEqual(cfg.plays.tema?.odds['01'], 47000, '夹具失效:模板赔率必须与下一期快照不同');
  assert.deepEqual(p.nextDraw, { issue: '2026-101', openAt: nextRow.openAt, drawDate: '2026-09-20' });
  const none = playerDrawsPayload({ cfg, draw: null, recent: [], pendingPrev: null, now: new Date(NOW) });
  assert.equal(none.nextDraw, null);
  assert.deepEqual(none.config.plays, cfg.plays, '两者都没有时回退模板');
});

test('接口:有当前期时赔率仍取当前期,且当前期带开奖日', () => {
  const cfg = defaultLotteryConfig('HORSE', DEFAULT_WUXING_HORSE);
  cfg.enabled = true;
  const draw: PlayerDrawRow = { ...nextRow, id: 'd-cur', issue: '2026-100', drawDate: '2026-09-18', plays: { tema: { enabled: true, odds: { '01': 48000 }, minCents: 100, maxCents: 100000 } } };
  const p = playerDrawsPayload({ cfg, draw, next: nextRow, recent: [], pendingPrev: null, now: new Date(NOW) });
  assert.equal(p.config.plays.tema?.odds['01'], 48000, '有当前期时读成了下一期的赔率');
  assert.equal(p.currentDraw?.drawDate, '2026-09-18');
});

// ── 接线 ──
test('接线:「下一期」与自动开盘同一个「该开的排队期」口径,草稿期不算', () => {
  const src = code('src/lib/lottery.ts');
  const next = regionFrom(src, 'export async function nextScheduledDraw', '\n}\n', '玩家页下一期');
  const auto = regionFrom(src, 'export async function openDueDraws', '\n}\n', '自动开盘');
  assert.match(next, /where: dueScheduledWhere\(/, '下一期没走共用口径 —— 预告的下一期与实际开出来的会是两期');
  assert.match(auto, /where: dueScheduledWhere\(/, '自动开盘没走共用口径');
  assert.doesNotMatch(next, /DRAFT/, '草稿期对玩家不可见(PO 5A)');
  const route = code('src/app/api/lottery/draws/route.ts');
  assert.match(route, /nextScheduledDraw\(user\.tenantId\)/, '接口没取下一期');
  assert.match(route, /playerDrawsPayload\(\{[^}]*\bnext\b/, '取到的下一期没传进 playerDrawsPayload');
});

const PLAY = 'src/app/lottery/[code]/LotteryPlay.tsx';

test('接线:玩家页按阶段判定渲染,不在卖时自己刷新', () => {
  const src = code(PLAY);
  assert.match(src, /const phase = lotteryPlayerPhase\(\{ currentDraw: draw, nextDraw: data\?\.nextDraw \}, now\)/, '玩家页没走阶段判定');
  assert.match(src, /const open = phase\.kind === 'open';/, '「能不能投」不是从阶段判定来的');
  assert.match(src, /shouldPollLottery\(phase\)/, '没接自动刷新判定');
  assert.match(src, /setInterval\(refresh, LOTTERY_IDLE_POLL_MS\)/, '自动刷新没装定时器');
  assert.match(src, /document\.visibilityState === 'visible'/, '后台标签页也在刷新 / 切回来不刷新');
  // 勘误(2026-09-23,手机六合彩照 NFGG H5 设计稿 `issueHtml` 改版):原来钉 `<IdleCard>` / `<LockedBanner>` / `<PhaseStatus>`
  // 三个组件。设计稿把「期数区 + 说明横幅 + 暂无下期卡」合成**一张按阶段整块换形态的期次卡**(`NfggIssueCard`),
  // 三个组件随之删除。四阶段的口径与说法一条没变,下面逐条改钉新落点(手机那一半;电脑端由 pcLottery 钉)。
  assert.match(src, /\{phase\.kind !== 'idle' && \(<>/, '③ 暂无下期没有收起投注区');
  assert.match(src, /<NfggIssueCard phase=\{phase\} openMs=\{openMs\}/, '期数区没按阶段显示');
  const card = regionFrom(src, 'function NfggIssueCard(', 'function tabSections(', '手机期次卡');
  assert.match(card, /data-p="closed"[\s\S]*?已封盘 · 等待开奖[\s\S]*?下一期 \$\{nx\.issue\}/, '① 已封盘那一档没说「等待开奖」与下一期什么时候开');
  assert.match(card, /data-p="upcoming"[\s\S]*?hms\(openMs\)/, '② 即将开盘那一档没有距开盘倒计时');
  assert.match(card, /data-p="idle"[\s\S]*?开盘时间待公布/, '③ 暂无下期那一档没说开盘时间待公布');
  assert.doesNotMatch(src, /'暂无期次'/, '「暂无期次」回来了');
  // 已开奖、下一期还没开时,那一行是「刚开出的那期」,叫「上期」不对;手机只写两个字(多两个字特码会被挤出 375 屏,实机撞过)。
  assert.match(card, /phase\.kind === 'upcoming' \|\| phase\.kind === 'idle' \? '最新' : '上期'/, '「最新 / 上期」没按阶段区分');
});

test('接线:两处投注按钮(桌面 / 移动)各自按阶段说话,不再一律「已封盘」', () => {
  const src = code(PLAY);
  const desktop = regionFrom(src, 'const submitBtn = (', ');', '桌面投注按钮');
  assert.match(desktop, /lockedBetLabel\(phase\.kind\)/, '桌面按钮文案没按阶段');
  // 勘误(2026-09-23):手机注单坞按设计稿 `dockHtml` 改版,锚点跟着换(原锚 `{insufficient && open` 那一行已不存在)。
  const mobile = regionFrom(src, "{phase.kind !== 'open' ? (\n                <button type=\"button\" className=\"go\"", '</div>', '移动投注按钮');
  assert.match(mobile, /lockedBetLabel\(phase\.kind\)/, '移动按钮文案没按阶段');
  assert.doesNotMatch(src, /\{!open \? '已封盘'/, '还有按钮一律写「已封盘」');
});

test('接线:不在卖时投注项点不进去(面板挡点击 + 处理函数再挡一次)', () => {
  const src = code(PLAY);
  assert.match(src, /const toggleItem = \(k: string\) => \{ if \(open\)/, '点选投注项没挡');
  assert.match(src, /const setPick = \(k: string, v: number\) => \{ if \(open\)/, '改投注项金额没挡');
  assert.match(src, /style=\{open \? undefined : \{ pointerEvents: 'none', opacity: 0\.55 \}\}/, '面板不在卖时没置灰挡点击');
});
