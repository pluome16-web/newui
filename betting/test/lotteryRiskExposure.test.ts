import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reversalIssuesByTenant, voidAfterCloseIssuesByTenant, type LotteryVoidGroup } from '../src/lib/lotteryRiskSpec';
import { fnBody, regionFrom } from './sliceAt';

/**
 * 平台报表「风险敞口」的两列:**冲正(期)** 与 **封盘后作废(期)**(战役「六合彩修复」T20,
 * PRD `docs/prd/2026-09-11-lottery-fixes.md` · 审核件 R-4 = A)。
 *
 * 前半是**口径**:喂「一期 N 个玩家」的真实数据形状跑一遍(纪律 ②ˣ —— grep 源码
 * 只能证明某个符号出现过,证明不了它此刻数的是期还是人次)。取数在带 `server-only`
 * 的 `platformReports.ts` 里,所以口径住在无 IO 的 `lotteryRiskSpec.ts`(纪律 ②ᶜ)。
 *
 * 后半是**接线**:纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
 * 两列**各钉各的,一条断言不许盖两列** —— 合并成「至少有一列在」的话,
 * 删掉其中一列照样绿,而那正是「有一处漏了」的形态(纪律 ②⁷)。
 */

const T1 = 'tenant-a';
const T2 = 'tenant-b';

// ── 口径 ────────────────────────────────────────────────────────────────────

test('① 冲正按**期数**计:一期 50 个玩家算 1,不是 50', () => {
  // SQL 已按 (租户, 期次) 折成一行,n = 该期的分录条数 = 人次。
  const rows = [
    { tid: T1, drawId: 'draw-2026090', n: 50 },
    { tid: T1, drawId: 'draw-2026091', n: 37 },
    { tid: T2, drawId: 'draw-2026090', n: 4 },
  ];
  const by = reversalIssuesByTenant(rows);
  assert.equal(by.get(T1), 2,
    '「冲正(期)」数成了人次:租户 A 冲正了 2 期(50 人 + 37 人),这一列必须是 2 而不是 87');
  assert.equal(by.get(T2), 1, '「冲正(期)」:租户 B 只冲正 1 期,必须是 1 而不是 4');
  assert.equal(by.get('tenant-none'), undefined, '「冲正(期)」不许给没有冲正的租户凭空造出一行');
});

test('② 封盘后作废按**期数**计:一期 50 个玩家算 1,不是 50', () => {
  const rows: LotteryVoidGroup[] = [
    { tid: T1, drawId: 'draw-2026090', afterClose: true, n: 50 },
    { tid: T1, drawId: 'draw-2026091', afterClose: true, n: 12 },
    { tid: T2, drawId: 'draw-2026092', afterClose: true, n: 9 },
  ];
  const by = voidAfterCloseIssuesByTenant(rows);
  assert.equal(by.get(T1), 2,
    '「封盘后作废(期)」数成了人次:租户 A 封盘后作废了 2 期(50 人 + 12 人),这一列必须是 2 而不是 62');
  assert.equal(by.get(T2), 1, '「封盘后作废(期)」:租户 B 只有 1 期,必须是 1 而不是 9');
});

test('③ 投注中及之前作废**不计入**「封盘后作废(期)」', () => {
  const rows: LotteryVoidGroup[] = [
    { tid: T1, drawId: 'draw-open-1', afterClose: false, n: 30 }, // 投注中作废 = 正常运营动作
    { tid: T1, drawId: 'draw-open-2', afterClose: false, n: 8 },
    { tid: T2, drawId: 'draw-closed', afterClose: true, n: 6 },
  ];
  const by = voidAfterCloseIssuesByTenant(rows);
  assert.equal(by.get(T1), undefined,
    '没有 afterClose 标记的作废被数进了「封盘后作废(期)」—— 投注中作废是正常运营动作,不是风险信号');
  assert.equal(by.get(T2), 1, '「封盘后作废(期)」把带 afterClose 标记的那一期漏掉了');
});

test('④ 同一期的两种作废形态不会互相污染:同期次只算一次,人次再多也一样', () => {
  // 极端形状:同一期先后被两批分录写到(崩溃后续跑),期次相同 → 仍然只算 1 期。
  const by = voidAfterCloseIssuesByTenant([
    { tid: T1, drawId: 'draw-x', afterClose: true, n: 500 },
    { tid: T1, drawId: 'draw-x', afterClose: true, n: 500 },
  ]);
  assert.equal(by.get(T1), 1, '「封盘后作废(期)」把同一期的两批分录算成了两期');
  const rev = reversalIssuesByTenant([
    { tid: T1, drawId: 'draw-y', n: 500 },
    { tid: T1, drawId: 'draw-y', n: 500 },
  ]);
  assert.equal(rev.get(T1), 1, '「冲正(期)」把同一期的两批分录算成了两期');
});

// ── 接线:取数 ──────────────────────────────────────────────────────────────

const REPORTS = readFileSync(new URL('../src/lib/platformReports.ts', import.meta.url), 'utf8');
const EXPOSURE = fnBody(REPORTS, 'riskExposure', '风险敞口取数');

test('⑤ 接线·冲正:SQL 按期次分组,期数由 reversalIssuesByTenant 算,字段名带 Issue', () => {
  assert.match(EXPOSURE, /lottery_reverse'\s+GROUP BY 1, 2/,
    '冲正那条 SQL 没有按期次分组了 —— 只按租户分组的话,纯函数收到的是一个没有期次的大组,「按期数」当场失效');
  assert.match(EXPOSURE, /metadata->>'drawId' AS draw_id[\s\S]{0,400}lottery_reverse/,
    '冲正那条 SQL 不再投影 drawId —— 期次取不出来,这一列会退回按人次数');
  assert.match(EXPOSURE, /reversalIssuesByTenant\(/,
    '冲正那一列不再走 lotteryRiskSpec.reversalIssuesByTenant —— 口径被搬回 server-only 文件里就等于零单测(纪律 ②ᶜ)');
  assert.match(EXPOSURE, /reversalIssueCount: revIssuesBy\.get\(t\.id\) \?\? 0/,
    '冲正那一列没有把纯函数的结果接到返回字段 reversalIssueCount 上(函数写对、接错地方,故障形态一模一样)');
});

test('⑥ 接线·封盘后作废:SQL 取 PAYOUT + afterClose 标记,期数由 voidAfterCloseIssuesByTenant 算', () => {
  assert.match(EXPOSURE, /lottery_void'\s+GROUP BY 1, 2, 3/,
    '封盘后作废那条 SQL 没有按 (租户, 期次, 是否封盘后) 分组了 —— 「按期数」与「投注中不计入」两条口径都要靠它折出来');
  assert.match(EXPOSURE, /type = 'PAYOUT'[\s\S]{0,200}lottery_void/,
    '封盘后作废那条 SQL 的凭证类型不再是 PAYOUT —— 作废退款记的是 PAYOUT 不是 ADJUSTMENT,写错的话这一列恒为 0 且零报错');
  assert.match(EXPOSURE, /COALESCE\(\(metadata->>'afterClose'\) = 'true', false\) AS after_close/,
    '封盘后作废那条 SQL 不再带出 afterClose 标记 —— 那样投注中作废会被一起数进风险指标');
  assert.match(EXPOSURE, /voidAfterCloseIssuesByTenant\(/,
    '封盘后作废那一列不再走 lotteryRiskSpec.voidAfterCloseIssuesByTenant —— 口径回到 server-only 文件里就等于零单测(纪律 ②ᶜ)');
  assert.match(EXPOSURE, /voidAfterCloseIssueCount: voidIssuesBy\.get\(t\.id\) \?\? 0/,
    '封盘后作废那一列没有把纯函数的结果接到返回字段 voidAfterCloseIssueCount 上');
});

test('⑦ 两条语句**各写各的**,没有被合成一条(改一个,另一个要看得出来)', () => {
  // 数的是**过滤条件本身**,不是这个词出现了几次 —— 注释里也会提到它。
  const reverseStmts = EXPOSURE.match(/metadata->>'reason' = 'lottery_reverse'/g) ?? [];
  const voidStmts = EXPOSURE.match(/metadata->>'reason' = 'lottery_void'/g) ?? [];
  assert.equal(reverseStmts.length, 1, '冲正的过滤条件不再恰好出现一次 —— 两件事的口径被耦合进同一条语句了?');
  assert.equal(voidStmts.length, 1, '封盘后作废的过滤条件不再恰好出现一次 —— 两件事的口径被耦合进同一条语句了?');
});

// ── 接线:页面 ──────────────────────────────────────────────────────────────

const VIEW = readFileSync(new URL('../src/app/admin/reports/PlatformReports.tsx', import.meta.url), 'utf8');
const EXP_COLS = regionFrom(VIEW, 'export function RiskExposureView', 'const addrCols', '风险敞口列定义');

test('⑧ 页面·冲正那一列:列名写明单位是期,读的是 reversalIssueCount', () => {
  assert.match(EXP_COLS, /title: '冲正\(期\)', dataIndex: 'reversalIssueCount'/,
    '「冲正」这一列丢了、改了列名不带单位、或不再读 reversalIssueCount —— 两列并排而单位不同,超管会把 50 人次读成 50 次');
  assert.match(EXP_COLS, /dataIndex: 'reversalIssueCount', align: 'right', render: \(v: number\) => v > 0 \? <Text style=\{\{ color: '#d46b08' \}\}>\{v\}<\/Text> : v/,
    '「冲正(期)」的渲染变了:>0 要上橙色(风险信号),0 要原样渲染成 0 而不是让格子空掉');
  assert.doesNotMatch(VIEW, /reversalCount/,
    '页面里还留着旧字段名 reversalCount —— 它的单位是人次,接口已经不返回了,留着只会让人以为这一列还是次数');
});

test('⑨ 页面·封盘后作废那一列:列名写明单位是期,读的是 voidAfterCloseIssueCount', () => {
  assert.match(EXP_COLS, /title: '封盘后作废\(期\)', dataIndex: 'voidAfterCloseIssueCount'/,
    '「封盘后作废(期)」这一列丢了或改了名 —— 那是「看了开奖结果再作废对庄家不利的那一期」唯一的平台侧信号');
  assert.match(EXP_COLS, /dataIndex: 'voidAfterCloseIssueCount', align: 'right', render: \(v: number\) => v > 0 \? <Text style=\{\{ color: '#d46b08' \}\}>\{v\}<\/Text> : v/,
    '「封盘后作废(期)」的渲染变了:>0 要上橙色(与冲正那一列同一套视觉),0 要原样渲染成 0');
});

test('⑩ 页面·说明段落要说清这两列按期算(不然「1」会被读成「只有一个玩家」)', () => {
  const intro = regionFrom(VIEW, '平台层面资金/声誉风险集中在哪', 'Row gutter', '风险敞口说明段');
  assert.match(intro, /按期算/, '风险敞口的说明里没写这两列按期算 —— 单位只写在列名括号里,一眼扫过去看不见');
  assert.match(intro, /封盘后作废/, '风险敞口的说明里没解释「封盘后作废」是什么,新列等于只有一个列名');
});
