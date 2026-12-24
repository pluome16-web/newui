// T10 · 六合彩注单状态说法收成一份;撤单按钮与服务端同一个截止判断。
//
// 三组断言,两个方向都钉:
//   ① 每个消费方**逐处**从 `lotteryBetStatus` 取(合成「至少有一处」的话,删掉一处照样绿 —— 纪律 ②⁷);
//   ② 冲正单列、不说退款,且「期次 REVERSED = 冲正」这条区分依据真的成立(按动作表 + 写入点钉);
//   ③ 「能不能撤」全组合喂一遍,并钉住撤单接口与玩家接口两个调用点(纪律 ②⁗)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LOTTERY_BET_STATUSES, LOTTERY_BET_VIEW_KEYS, LOTTERY_BET_STATUS_LABEL,
  lotteryBetViewKey, lotteryBetStatusLabel, lotteryBetViewWhere, canCancelLotteryBet,
} from '../src/lib/lotteryBetStatus';
import {
  LOTTERY_STATUS_LABEL, lotteryStatusLabel, orderStatusPredicate, STATUS_VALUES,
} from '../src/lib/supportDataShape';
import { STATUS_TAGS, lotteryBetStatusKey } from '../src/components/admin';
import { regionFrom } from './sliceAt';

const read = (p: string) => readFileSync(p, 'utf8');
/** 去掉注释:注释里解释「原来叫已过期」不算又写了一份表。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const LABELS = Object.values(LOTTERY_BET_STATUS_LABEL);
/** 旧的各自那几张表里出现过、而现在不该再作为字面量出现的词。 */
const OLD_WORDS = ['已作废', '和局退回', '已取消', '已过期'];

/**
 * `words` 默认 = 六合彩词表 + 旧表里的词。AI 客服那个文件里「已作废」是**自研游戏**的合法词
 * (`roundStatusLabel('VOID')`),所以它只查六合彩词表本身。
 */
function assertNoOwnTable(file: string, words: string[] = [...LABELS, ...OLD_WORDS]) {
  const src = code(read(file));
  assert.match(src, /from '@\/lib\/lotteryBetStatus'|from '\.\/lotteryBetStatus'/, `${file} 没有从 lotteryBetStatus 取状态说法`);
  for (const w of words) {
    assert.ok(!src.includes(`'${w}'`), `${file} 里又写了一份自己的状态词「${w}」—— 四处说法会再次各说各的`);
  }
}

// ── ① 逐处从同一份取 ──────────────────────────────────────────────────────────

test('① 玩家接口 api/lottery/bets:说法与撤单按钮都从 lotteryBetStatus 取', () => {
  const f = 'src/app/api/lottery/bets/route.ts';
  assertNoOwnTable(f);
  const src = code(read(f));
  assert.match(src, /statusKey = lotteryBetViewKey\(b\.status, d\?\.status \?\? null\)/, `${f} 没按期次状态分档(冲正会被说成作废)`);
  assert.match(src, /statusLabel: LOTTERY_BET_STATUS_LABEL\[statusKey/, `${f} 的 statusLabel 不是从 lotteryBetStatus 取的`);
  assert.doesNotMatch(src, /STATUS_LABEL: Record/, `${f} 又长出一张自己的状态表`);
});

test('① 玩家页「我的投注」状态筛选:清单从 lotteryBetStatus 取,筛选值发给服务端(2026-09-15 改服务端分页)', () => {
  const f = 'src/app/lottery/[code]/LotteryPlay.tsx';
  assertNoOwnTable(f);
  const src = code(read(f));
  assert.match(src, /const STATUS_OPTIONS[^=]*= LOTTERY_BET_VIEW_KEYS\.map\(\(k\) => \[k, LOTTERY_BET_STATUS_LABEL\[k\]\]\)/, `${f} 的状态筛选清单不是从 lotteryBetStatus 生成的`);
  // 「选『整期冲正』筛不出来,选『期次作废退款』会混进冲正」这条不变量还在,只是承重的地方
  // 搬到了服务端:前端不再自己筛(`b.statusKey === fStatus` 已删),只把 `fStatus` 当查询参数
  // 发给 `/api/lottery/bets`,真正的 REVERSED / VOIDED 拆分交给 `lotteryBetsQuery.ts` 的
  // `planLotteryBetsQuery`(那边有专门的单测,见 `test/lotteryBetsQuery.test.ts`)。
  assert.doesNotMatch(src, /b\.statusKey === fStatus/, `${f} 又在前端按 statusKey 筛了一遍 —— 服务端分页配前端筛选比不改更糟(scaleGuard 纪律)`);
  assert.match(src, /status=\$\{encodeURIComponent\(fStatus\)\}/, `${f} 没有把状态筛选发给服务端`);
});

test('① 后台注单页:文案从 lotteryBetStatus 取,颜色走 STATUS_TAGS 的 LOTTERY_* 档,不再借通用键', () => {
  const f = 'src/app/admin/lottery-bets/LotteryBetsClient.tsx';
  assertNoOwnTable(f);
  const src = code(read(f));
  // `\b` 承重:`LOTTERY_BET_STATUS_LABEL` 里就含着 BET_STATUS 这个子串。
  assert.doesNotMatch(src, /'EXPIRED'|'CANCELLED'|\bBET_STATUS\b/,`${f} 又把六合彩状态映射到通用键(作废会显示成「已过期」)`);
  assert.match(src, /<StatusTag status=\{lotteryBetStatusKey\(v\)\}/, `${f} 的状态列没走 lotteryBetStatusKey`);
  assert.match(src, /options=\{LOTTERY_BET_VIEW_KEYS\.map\(\(k\) => \(\{ value: k, label: LOTTERY_BET_STATUS_LABEL\[k\] \}\)\)\}/, `${f} 的状态筛选下拉不是从 lotteryBetStatus 生成的`);
});

test('① 后台注单接口:statusKey 按期次状态分档', () => {
  const f = 'src/app/api/admin/lottery/bets/route.ts';
  const src = code(read(f));
  assert.match(src, /statusKey: lotteryBetViewKey\(b\.status, drawOf\.get\(b\.drawId\)\?\.status \?\? null\)/, `${f} 没按期次状态给 statusKey`);
  assert.match(src, /lotteryBetViewWhere\(statusQ\)/, `${f} 的状态筛选没走 lotteryBetViewWhere(筛「整期冲正」会筛不出来)`);
});

test('① 后台 STATUS_TAGS:LOTTERY_* 每一档的文案与 lotteryBetStatus 逐字相同', () => {
  for (const k of LOTTERY_BET_VIEW_KEYS) {
    const tag = (STATUS_TAGS as Record<string, { text: string }>)[lotteryBetStatusKey(k)];
    assert.ok(tag, `STATUS_TAGS 没有 ${lotteryBetStatusKey(k)} —— 后台注单页会显示英文枚举`);
    assert.equal(tag.text, LOTTERY_BET_STATUS_LABEL[k], `后台 ${k} 写「${tag.text}」,玩家与 AI 说「${LOTTERY_BET_STATUS_LABEL[k]}」`);
  }
  // 通用档不许被六合彩改掉(D-110 ②:不并进通用词表)。
  assert.equal(STATUS_TAGS.EXPIRED.text, '已过期');
  assert.equal(STATUS_TAGS.PENDING.text, '待处理');
});

test('① AI 客服 supportDataShape:词表就是 lotteryBetStatus 那一份,枚举声明七档都在', () => {
  const f = 'src/lib/supportDataShape.ts';
  assertNoOwnTable(f, LABELS);
  assert.equal(LOTTERY_STATUS_LABEL, LOTTERY_BET_STATUS_LABEL, `${f} 的 LOTTERY_STATUS_LABEL 不是 lotteryBetStatus 那一份`);
  for (const k of LOTTERY_BET_VIEW_KEYS) {
    assert.ok(STATUS_VALUES.orders.includes(LOTTERY_BET_STATUS_LABEL[k]), `AI 客服能力声明漏了「${LOTTERY_BET_STATUS_LABEL[k]}」`);
  }
});

// 勘误(2026-12-24,战役 v2-features T02):投注合并查询原样搬到 `src/lib/betRecords.ts`(与玩家页 /v2/bets 共用),改指新文件。
test('① AI 客服与玩家页共用的取数 betRecords:行状态带着期次状态算', () => {
  const f = 'src/lib/betRecords.ts';
  const src = code(read(f));
  assert.match(src, /status: lotteryStatusLabel\(b\.status, lotteryDrawStatus\.get\(b\.drawId\) \?\? null\)/, `${f} 算六合彩行状态时没带期次状态(冲正会被说成作废退款)`);
  assert.match(src, /\.\.\.lotteryDrawWhere,/, `${f} 按「作废 / 冲正」筛时没按期次分(两档会互相混进来)`);
});

// ── ② 冲正单列,不说退款;区分依据成立 ────────────────────────────────────────

test('② 冲正:注单 VOIDED + 期次 REVERSED → 整期冲正,说法里没有「退款」', () => {
  assert.equal(lotteryBetViewKey('VOIDED', 'REVERSED'), 'REVERSED');
  assert.ok(!LOTTERY_BET_STATUS_LABEL.REVERSED.includes('退款'), `冲正那档写成了「${LOTTERY_BET_STATUS_LABEL.REVERSED}」—— 玩家会以为还有钱要到`);
  const ai = lotteryStatusLabel('VOIDED', 'REVERSED');
  assert.ok(!ai.includes('退款'), `AI 客服对冲正的注说「${ai}」`);
  assert.equal(ai, LOTTERY_BET_STATUS_LABEL.REVERSED);
  // 作废仍是作废退款,两档说法不同
  assert.equal(lotteryBetViewKey('VOIDED', 'VOIDED'), 'VOIDED');
  assert.equal(lotteryBetViewKey('VOIDED', null), 'VOIDED');
  assert.notEqual(LOTTERY_BET_STATUS_LABEL.VOIDED, LOTTERY_BET_STATUS_LABEL.REVERSED);
  // 期次 REVERSED 只改 VOIDED 那一档:撤单仍是撤单(冲正不动撤单的注)
  assert.equal(lotteryBetViewKey('CANCELED', 'REVERSED'), 'CANCELED');
  assert.equal(lotteryBetViewKey('NOT_A_STATUS', 'REVERSED'), null);
  assert.equal(lotteryBetStatusLabel('NOT_A_STATUS', null), '状态未知');
});

test('② 筛选口径:作废与冲正落库条件互斥,AI 反解出来的谓词一致', () => {
  assert.deepEqual(lotteryBetViewWhere('REVERSED'), { status: 'VOIDED', drawReversed: true });
  assert.deepEqual(lotteryBetViewWhere('VOIDED'), { status: 'VOIDED', drawReversed: false });
  assert.deepEqual(lotteryBetViewWhere('WON'), { status: 'WON', drawReversed: null });
  assert.deepEqual(orderStatusPredicate(LOTTERY_BET_STATUS_LABEL.REVERSED)?.lottery, { status: 'VOIDED', drawReversed: true });
  assert.deepEqual(orderStatusPredicate(LOTTERY_BET_STATUS_LABEL.VOIDED)?.lottery, { status: 'VOIDED', drawReversed: false });
});

// ⚠️ 原「② 区分依据成立」的两条动作表 / 写入点用例已随「六合彩冲正」功能整体下线(2026-09-22)删除:
// `reverse` 已从 `DrawAction` 类型与 `lottery.ts` 里一并移除,不再有新的冲正写入点可钉。
// `REVERSED` 状态本身与上面两条「② 冲正单列,不说退款」/「② 筛选口径」的显示逻辑**仍保留**
// (存量已冲正数据的展示口径,见 `src/lib/lotteryBetStatus.ts` 头部说明)。

// ── ③ 能不能撤 ────────────────────────────────────────────────────────────────

test('③ canCancelLotteryBet:注单状态 × 期次状态 × 截止时间全组合,只有「待开奖 · 投注中 · 未截止」能撤', () => {
  const now = new Date('2026-09-13T12:00:00Z');
  const closes: Array<[string, Date | string | null]> = [
    ['截止已过', new Date(now.getTime() - 60_000)],
    ['恰好截止', new Date(now.getTime())],
    ['未截止', new Date(now.getTime() + 60_000)],
    ['未截止(字符串)', new Date(now.getTime() + 60_000).toISOString()],
    ['无截止时间', null],
  ];
  const draws: Array<string | null> = ['DRAFT', 'SCHEDULED', 'OPEN', 'CLOSED', 'ENTERED', 'SETTLING', 'SETTLED', 'VOIDED', 'REVERSED', null];
  let yes = 0;
  for (const bet of LOTTERY_BET_STATUSES) {
    for (const d of draws) {
      for (const [name, closeAt] of closes) {
        const want = bet === 'PENDING' && d === 'OPEN' && name.startsWith('未截止');
        assert.equal(canCancelLotteryBet({ betStatus: bet, drawStatus: d, closeAt }, now), want, `注单 ${bet} · 期次 ${d} · ${name}`);
        if (want) yes++;
      }
    }
  }
  assert.equal(yes, 2, '前置断言:全组合里应恰好两格能撤(未截止 × 两种写法)');
});

test('③ 接线:撤单接口 cancelBet 用 canCancelLotteryBet 当拒绝条件', () => {
  const fn = code(regionFrom(read('src/lib/lottery.ts'), 'export async function cancelBet', '// ── 录入 / 审核 / 结算', 'T10 cancelBet'));
  assert.match(fn, /if \(!draw \|\| !canCancelLotteryBet\(\{ betStatus: 'PENDING', drawStatus: draw\.status, closeAt: draw\.closeAt \}, new Date\(\)\)\) \{\s*throw new LotteryError/, 'cancelBet 没用 canCancelLotteryBet 判能不能撤 —— 按钮与服务端又会一宽一窄');
  assert.doesNotMatch(fn, /draw\.closeAt <= /, 'cancelBet 里又手写了一遍截止判断');
});

test('③ 接线:玩家接口的 canCancel 调 canCancelLotteryBet(含截止时间)', () => {
  const src = code(read('src/app/api/lottery/bets/route.ts'));
  assert.match(src, /canCancel: canCancelLotteryBet\(\{ betStatus: b\.status, drawStatus: d\?\.status \?\? null, closeAt: d\?\.closeAt \?\? null \}, now\)/, '玩家接口的 canCancel 没调 canCancelLotteryBet —— 截止已过、封盘任务未到时按钮还在');
  assert.match(src, /select: \{[^}]*closeAt: true/, '玩家接口没取期次截止时间,canCancel 判不了截止');
});
