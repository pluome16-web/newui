import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { EVENT_TYPES } from '../src/lib/eventTypes';
import { eventLabel, FUNNEL_STEPS, BEHAVIOR_TYPES } from '../src/lib/analyticsSpec';
import { DomainError } from '../src/lib/domainError';
import { LAUNCH_FAILURE_REASONS, LAUNCH_FAILURE_REASON_LABELS, launchFailureReason } from '../src/lib/launchFailureSpec';

// task-03(2026-09-05,战役「游戏接入生产就绪」块 D3;盘点 #12 + #13)的守卫。
//
// 两件事,每件都是 typecheck / 单测 / E2E 全绿也看不见的形态:
//  ① 玩家游戏卡副标题写的是内部术语「第三方 · 无缝钱包」—— 226 张卡对玩家说同一句黑话;
//  ② 「打开游戏」埋点发在启动**之前**,对方接口挂一个月,「打开」照涨、漏斗照绿,失败零事件。
//
// 守卫按落点各钉一条(纪律 ②⁷:一条断言盖多个落点,少一个照样绿)。

const TILE = 'src/components/lobby/GameTile.tsx';
const LOBBY = 'src/components/lobby/LobbySections.tsx';
const GAMES = 'src/lib/games.ts';
const LAUNCH_PAGE = 'src/app/games/launch/[code]/page.tsx';
const INHOUSE_PAGE = 'src/app/games/[game]/page.tsx';
const LAUNCH_LIB = 'src/integrations/launch.ts';

const read = (f: string) => readFileSync(f, 'utf8');
/** 去注释:块注释 + 行注释;JSX 注释是块注释的一种,一并去掉。 */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');

// ── ① 副标题 ────────────────────────────────────────────────────────────────

test('副标题:游戏卡里再也没有「无缝钱包」(裸 grep 归零,含注释)', () => {
  // 完成判据写的是 `grep -c` —— 所以这里按**原文**判,注释里也不许留:
  // 留在注释里的下一步就是有人照着注释把它写回去。
  assert.equal(read(TILE).includes('无缝钱包'), false, `${TILE} 里还有「无缝钱包」`);
});

test('游戏卡名字下面没有小字(勘误 2026-09-20 晚:PO 定删除;原「副标题读 vendorName ?? providerLabel」随之退休)', () => {
  const src = code(TILE);
  assert.doesNotMatch(src, /<small\b/, '游戏卡名字下面又出现了小字(厂牌名 / 说明 / 多久前)—— PO 2026-09-20 晚要求删除');
  assert.doesNotMatch(src, /\bsub\b/, '游戏卡又接收 sub 副标题 —— PO 2026-09-20 晚要求删除');
  // 勘误(2026-09-22 PO 定):`hall` 档(游戏厅)把游戏名与厂牌名放到封面**外面**两行,**两端都是**。
  // 所以 `providerLabel` 回来了。2026-09-20 晚那条「名字下面不许有小字」**仍然管着 `default` 档**
  // (首页楼层 / 搜索结果),只是不再管游戏厅 —— 两档各自钉一条,别合并。
  const meta = regionFrom(src, '<span className="au-tile-hall-meta"', '</span>\n      )}', '游戏厅卡的封面外副标题');
  assert.match(meta, /providerLabel/, '游戏厅卡封面外那行不再写厂牌名(设计稿「游戏厅」要求有)');
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 2 条):同文件新增电脑端游戏厅卡 `PcGameCard`
  // (只由游戏厅网格的 `hidden lg:grid` 分支渲染,与 `hall` 档同一个口径写厂牌名)。计数改成**扣掉那一块之后**仍是 2 ——
  // 意图不变:默认档(首页楼层 / 搜索)的卡不许长出副标题。
  const pcAt = src.indexOf('export function PcGameCard(');
  assert.ok(pcAt > 0, '找不到 PcGameCard —— 下面的计数会把它算进默认档');
  const outsidePc = src.slice(0, pcAt);
  assert.equal((outsidePc.match(/providerLabel/g) ?? []).length, 2, 'providerLabel 出现在 `hall` 档那一块以外的地方 —— 默认档的卡会长出副标题(import 一次 + 用一次 = 2)');
  assert.equal((src.slice(pcAt).match(/providerLabel/g) ?? []).length, 1, '电脑端游戏厅卡的厂牌名不是恰好一处');
  assert.match(src, /variant === 'hall' && \(/, '封面外那两行没有限定在 `hall` 档 —— 首页楼层与搜索结果的卡会跟着长出副标题');
  // 名字条只有游戏名一行
  const bar = regionFrom(src, '<span className="au-tlab">', '</span>', '游戏卡名字条');
  assert.match(bar, /\{g\.name\}/, '名字条里没有游戏名');
  assert.ok(!/g\.(description|vendorName|provider)\b/.test(bar), '名字条里又塞了游戏名以外的东西');
});

test('vendorName 从目录一路带进 LobbyGame(类型 + 组装点各一条;卡片不再显示它,数据保留 —— 勘误 2026-09-20 晚)', () => {
  // 类型里没有它的话,中途任何一次 .map 把它丢掉都不报错(与 subCatId 同一教训)。
  const lobby = regionFrom(code(LOBBY), 'export interface LobbyGame {', '\n}', 'LobbyGame 类型');
  assert.match(lobby, /vendorName\?: string \| null;/, 'LobbyGame 没有 vendorName —— 卡片永远只能走兜底,JILI 会显示成注册表里的名字而不是对方给的');
  // 组装点:三方条目必须把目录里的 vendorName 抄过来。这是「接线」那一半(纪律 ②⁗)。
  const games = code(GAMES);
  const ext = regionFrom(games, 'const ext: CatalogGameMeta[] = provider.map', 'enabled: g.enabled,', '三方目录条目组装');
  assert.match(ext, /vendorName:\s*g\.vendorName,/, 'catalogMeta 的三方条目没带 vendorName');
  const meta = regionFrom(games, 'export interface CatalogGameMeta {', '\n}', 'CatalogGameMeta 类型');
  assert.match(meta, /vendorName\?: string \| null;/, 'CatalogGameMeta 没有 vendorName');
});

// ── ② 埋点次序 ──────────────────────────────────────────────────────────────

test('埋点:三方 launch 页在 launchProviderGame 成功返回之前不发「打开游戏」', () => {
  const src = code(LAUNCH_PAGE);
  // 从函数开头到 catch 之间 —— 包括启动调用本身 —— 一个 gameLaunched 都不许有。
  const before = regionFrom(src, 'export default async function LaunchPage', '} catch (e) {', '三方启动页:启动之前');
  assert.doesNotMatch(before, /gameLaunched\(/, '「打开游戏」又发在启动之前了 —— 启动失败也会算一次');
  // 启动调用真的在这一段里(否则上面那条是在拿空概念比)。
  assert.match(before, /await launchProviderGame\(\{/, '前置:这一段里应当含启动调用');
  // catch 之后必须仍然发,且只发一次(挪走不等于删掉)。
  const after = regionFrom(src, '} catch (e) {', null, '三方启动页:catch 及之后');
  assert.equal((after.match(/AnalyticsEvents\.gameLaunched\(/g) ?? []).length, 1, '成功后的「打开游戏」不是恰好一次');
  assert.equal((src.match(/AnalyticsEvents\.gameLaunched\(/g) ?? []).length, 1, '整页「打开游戏」不是恰好一次');
});

test('埋点:启动失败分支发 game.launch_failed,reason 只记类别不记原文', () => {
  const src = code(LAUNCH_PAGE);
  const catchBlock = regionFrom(src, '} catch (e) {', 'return (', '三方启动页:catch 块');
  assert.match(catchBlock, /AnalyticsEvents\.gameLaunchFailed\(/, 'catch 里没发 game.launch_failed —— 失败仍然零事件');
  assert.match(catchBlock, /reason:\s*launchFailureReason\(e\)/, 'reason 不是经 launchFailureReason 归类的');
  assert.doesNotMatch(catchBlock, /e\.message|String\(e\)/, 'catch 里把错误原文塞进事件了 —— 原文可能带对方地址');
  assert.match(catchBlock, /\.catch\(\(\) => \{\}\)/, '失败埋点没吞异常 —— 埋点挂了会把错误页也一起炸掉');
});

test('埋点(数同类):自研游戏页的「打开游戏」之后不再有任何会失败的 await', () => {
  // 自研页没有「启动」这一步:埋点之后只剩渲染。这条钉的是它**保持**这个形态 ——
  // 将来若在埋点后面加了会失败的闸(await),就得把埋点挪到闸后,与三方页同一口径。
  const src = code(INHOUSE_PAGE);
  const tail = regionFrom(src, 'AnalyticsEvents.gameLaunched(', null, '自研游戏页:埋点之后');
  assert.doesNotMatch(tail.slice(tail.indexOf('\n')), /\bawait\b/, '自研页在「打开游戏」之后又加了会失败的 await —— 埋点要挪到它后面');
  assert.ok(src.indexOf('isGameAvailable(') < src.indexOf('AnalyticsEvents.gameLaunched('), '自研页的可用性闸要在埋点之前');
});

// ── ③ 事件注册表(三处各一条)───────────────────────────────────────────────

test('注册表:game.launch_failed 在类型表里,payload 的 reason 只收类别', () => {
  const spec = EVENT_TYPES['game.launch_failed'];
  assert.ok(spec, '类型表里没有 game.launch_failed');
  assert.equal(spec.payload.safeParse({ game: 'elitehubz:JILI:1', kind: 'provider', reason: 'upstream_off' }).success, true);
  // 原文进不来:这是「只记类别」的结构性保证,不是靠调用方自觉。
  assert.equal(spec.payload.safeParse({ game: 'x', kind: 'provider', reason: 'EliteHubz 错误码 5 https://api.example/launch' }).success, false,
    'reason 收了自由文本 —— 对方地址会进事件表');
  for (const r of LAUNCH_FAILURE_REASONS) {
    assert.equal(spec.payload.safeParse({ game: 'x', kind: 'provider', reason: r }).success, true, `类别 ${r} 过不了 schema`);
  }
});

test('注册表:game.launch_failed 在标签表里(有中文名,不退回原始 type)', () => {
  assert.notEqual(eventLabel('game.launch_failed'), 'game.launch_failed', '标签表没登记 —— 后台下拉会显示英文 type');
  assert.equal(eventLabel('game.launch_failed'), '打开游戏失败');
});

test('注册表:game.launch_failed 锁死 telemetry + neverTrigger(照 game.launched 那一档)', () => {
  const spec = EVENT_TYPES['game.launch_failed'] as { tier: string; neverTrigger?: true; emittedInTx: boolean };
  assert.equal(spec.neverTrigger, true, '没锁死 —— 将来会有人把「启动失败补偿」挂上去,而它按设计可丢');
  assert.equal(spec.tier, 'telemetry');
  assert.equal(spec.emittedInTx, false);
});

test('注册表:失败不算「打开过游戏」,但算行为轨迹', () => {
  const step = FUNNEL_STEPS.find((s) => s.key === 'launchedGame')!;
  assert.deepEqual([...step.types], ['game.launched'], '漏斗「打开过游戏」把失败也数进去了');
  assert.ok((BEHAVIOR_TYPES as readonly string[]).includes('game.launch_failed'), '启动失败不在玩家行为轨迹里 —— 运营查「他为什么玩不了」时看不到');
});

// ── ④ 原因归类(行为断言 + 接线)────────────────────────────────────────────

test('归类:launch.ts 里每一句 throw new Error 都能被认出,不落 unknown', () => {
  const src = code(LAUNCH_LIB);
  const msgs = [...src.matchAll(/throw new Error\((?:'([^']+)'|`([^`$]+)(?:\$\{[^}]*\})?`)\)/g)].map((m) => m[1] ?? m[2]);
  assert.ok(msgs.length >= 4, `前置:launch.ts 里只找到 ${msgs.length} 句 throw —— 守卫会空转`);
  const seen = new Set<string>();
  for (const m of msgs) {
    const r = launchFailureReason(new Error(m));
    assert.notEqual(r, 'unknown', `launch.ts 的「${m}」认不出类别 —— 那边改了措辞,这边跟着改 LAUNCH_GATE_MESSAGES`);
    seen.add(r);
  }
  assert.equal(seen.size, msgs.length, '两句不同的闸落进了同一个类别');
});

test('归类:供应商侧 DomainError 分「未接入」与「拒绝」,且两家客户端的未接入措辞仍在', () => {
  assert.equal(launchFailureReason(new DomainError('EliteHubz 尚未接入 —— 平台后台必填项未配齐')), 'provider_not_configured');
  assert.equal(launchFailureReason(new DomainError('elitehubz 错误码 5')), 'provider_rejected');
  // 接线:两家客户端 code -1 那句必须还带「尚未接入」,否则未接入会被归成「拒绝」而这里全绿。
  for (const f of ['src/integrations/elitehubz/client.ts', 'src/integrations/cryptogame/client.ts']) {
    const src = code(f);
    const line = src.split('\n').find((l) => /ApiError\(-1,/.test(l));
    assert.ok(line, `${f} 里找不到 code -1 的未接入错误`);
    assert.match(line!, /尚未接入/, `${f} 的未接入措辞变了 —— launchFailureSpec 认不出它`);
  }
});

test('归类:网络类与未知类', () => {
  assert.equal(launchFailureReason(new TypeError('fetch failed')), 'network');
  const refused = Object.assign(new Error('request to x failed'), { cause: { code: 'ECONNREFUSED' } });
  assert.equal(launchFailureReason(refused), 'network');
  const aborted = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
  assert.equal(launchFailureReason(aborted), 'network');
  // 普通 TypeError(编程错误)不算网络 —— 否则一处空指针会被记成「供应商连不上」。
  assert.equal(launchFailureReason(new TypeError("Cannot read properties of undefined (reading 'x')")), 'unknown');
  assert.equal(launchFailureReason(new Error('随便什么')), 'unknown');
  assert.equal(launchFailureReason('not an error'), 'unknown');
  assert.equal(launchFailureReason(undefined), 'unknown');
});

test('归类:每个类别都有后台人话标签', () => {
  for (const r of LAUNCH_FAILURE_REASONS) assert.ok(LAUNCH_FAILURE_REASON_LABELS[r], `${r} 没有标签`);
});
