import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseWatermark, parseRetryList, startProgress, dropMissingRetries, outcomeOf, recordOutcome, ORPHAN_RETRY_CAP,
  type OrphanCounters, type OrphanMark, type OrphanOutcome,
} from '../src/lib/orphanSweepSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { regionFrom } from './sliceAt';

// 战役「三方游戏修复」T02 · 盘点 #12 · 裁决 D-245:孤儿退款不再饿死(水位 + 重试名单,不加列)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const mark = (i: number, base = Date.UTC(2026, 8, 14)): OrphanMark => ({ at: new Date(base + i * 1000).toISOString(), id: `b${String(i).padStart(4, '0')}` });
const C0: OrphanCounters = { failed: 0, finalStateFailed: 0, blockedNoEpoch: 0, epochChanged: false };

// ── ① 纯簿记 ────────────────────────────────────────────────────────────────

test('① 结论从计数变化推出:纪元 / 缺纪元 → 停;退款没成 / 查终态失败 → 重试;其余 → 有结论', () => {
  assert.equal(outcomeOf(C0, C0), 'resolved');
  assert.equal(outcomeOf(C0, { ...C0, finalStateFailed: 1 }), 'retry');
  assert.equal(outcomeOf(C0, { ...C0, failed: 1 }), 'retry');
  assert.equal(outcomeOf(C0, { ...C0, blockedNoEpoch: 1 }), 'stall');
  assert.equal(outcomeOf(C0, { ...C0, epochChanged: true }), 'stall');
  assert.equal(outcomeOf(C0, { ...C0, epochChanged: true, finalStateFailed: 1 }), 'stall', '整本账的问题优先于这一笔');
});

test('① 水位只能连续地推:停住之后后面的有结论也不推', () => {
  const { progress: p } = startProgress(null, [], new Date(0));
  recordOutcome(p, mark(1), 'resolved', false);
  recordOutcome(p, mark(2), 'retry', false);
  assert.deepEqual(p.watermark, mark(2), '进了名单的注水位照样推过(名单记着它)');
  assert.deepEqual(p.retry, [mark(2)]);
  recordOutcome(p, mark(3), 'stall', false);
  recordOutcome(p, mark(4), 'resolved', false);
  assert.deepEqual(p.watermark, mark(2), '停住之后又推了水位 —— 那笔停住的注再也扫不到');
});

test('① 从名单里重查的注不推水位;有结论就出名单', () => {
  const { progress: p } = startProgress(mark(10), [mark(3)], new Date(0));
  recordOutcome(p, mark(3), 'resolved', true);
  assert.deepEqual(p.retry, []);
  assert.deepEqual(p.watermark, mark(10), '重查一笔旧注把水位拉回去了');
});

test('① 名单满了:计数 + 停住水位,不再往名单里塞', () => {
  const full = Array.from({ length: ORPHAN_RETRY_CAP }, (_, i) => mark(i));
  const { progress: p } = startProgress(mark(ORPHAN_RETRY_CAP - 1), full, new Date(0));
  recordOutcome(p, mark(ORPHAN_RETRY_CAP + 5), 'retry', false);
  assert.equal(p.retry.length, ORPHAN_RETRY_CAP);
  assert.equal(p.retryListFull, 1);
  assert.equal(p.stalled, true);
  assert.deepEqual(p.watermark, mark(ORPHAN_RETRY_CAP - 1), '名单满了还推水位 = 那笔没结论的注被跳过');
});

test('① 离开 48 小时窗口的名单条目剔除并计数;库里找不到的出名单', () => {
  const windowStart = new Date(Date.UTC(2026, 8, 14) + 5_000);
  const { progress, expired } = startProgress(null, [mark(1), mark(9), mark(12)], windowStart);
  assert.equal(expired, 1);
  assert.deepEqual(progress.retry.map((e) => e.id), ['b0009', 'b0012']);
  dropMissingRetries(progress, ['b0012']);
  assert.deepEqual(progress.retry.map((e) => e.id), ['b0012']);
});

test('① 存储形状坏了 → 从头扫(保守),不抛', () => {
  assert.equal(parseWatermark('{'), null);
  assert.equal(parseWatermark(JSON.stringify({ at: 'nope', id: 'x' })), null);
  assert.equal(parseWatermark(JSON.stringify({ at: mark(1).at, id: '' })), null);
  assert.deepEqual(parseWatermark(JSON.stringify(mark(1))), mark(1));
  assert.deepEqual(parseRetryList('null'), []);
  assert.deepEqual(parseRetryList(JSON.stringify([mark(1), mark(1), { id: 3 }])), [mark(1)], '去重 + 丢坏条目');
});

// ── ② 模型级:250 笔「对方已知」+ 1 笔真孤儿,每轮 200 → 两轮内轮到它 ─────────────
//
// 用纯簿记函数原样演一遍调度器的取数规则(水位之后、按时间升序、每轮 200)。
// 证伪:把「水位之后」换成「每轮从窗口起点取」,真孤儿永远在第 251 位 → 这条红。

function simulate(rounds: number, known: number, useWatermark: boolean): { refundedAt: number | null } {
  const bets = [...Array.from({ length: known }, (_, i) => ({ m: mark(i), orphan: false })), { m: mark(known), orphan: true }];
  const { progress: p } = startProgress(null, [], new Date(0));
  for (let r = 1; r <= rounds; r++) {
    const wm = useWatermark ? p.watermark : null;
    const fresh = bets.filter((b) => !wm || b.m.at > wm.at || (b.m.at === wm.at && b.m.id > wm.id)).slice(0, 200);
    for (const b of fresh) {
      if (b.orphan) return { refundedAt: r };
      const o: OrphanOutcome = outcomeOf(C0, C0);
      recordOutcome(p, b.m, o, false);
    }
  }
  return { refundedAt: null };
}
test('② 250+1:第二轮就轮到真孤儿', () => {
  assert.equal(simulate(2, 250, true).refundedAt, 2);
});
test('② 250+1 · 反面:没有水位时真孤儿永远排不进来(原来那个缺陷的形状)', () => {
  assert.equal(simulate(10, 250, false).refundedAt, null);
});

// ── ③ 接线:排序 · 水位落库 · 失败计数 ─────────────────────────────────────────

const sweep = () => code(regionFrom(read('src/lib/cryptogameRecon.ts'),
  'export async function sweepOrphanBets(', null, 'T02 sweepOrphanBets'));

test('③ 新候选按 (createdAt, id) 升序、从水位之后取(去掉排序 → 水位推过的是物理最后一行)', () => {
  const body = sweep();
  const fresh = regionFrom(body, 'const freshBets = await prisma.providerTransaction.findMany({', 'const bets = [', 'T02 新候选查询');
  assert.match(fresh, /orderBy: \[\{ createdAt: 'asc' \}, \{ id: 'asc' \}\],\s*take: 200,/, '新候选没按时间升序排 —— 水位没有意义');
  assert.match(fresh, /createdAt: \{ gt: new Date\(wm\.at\) \}/, '没从水位之后取 —— 已判「对方已知」的注每轮都被重新选中');
  assert.match(fresh, /id: \{ notIn: \[\.\.\.retryIds\] \}/, '名单里的注又进了新候选,一轮评估两次');
});
test('③ 每笔都记账、进度落库;先重查名单再取新的', () => {
  const body = sweep();
  assert.match(body, /const bets = \[\.\.\.retryBets, \.\.\.freshBets\];/, '名单里的注没有先重查');
  assert.match(body, /recordOutcome\(progress,/, '结论没记进进度 —— 水位永远不动');
  assert.match(body, /settlePending\(\);\s*result\.retryPending = progress\.retry\.length;/, '循环结束后最后一笔没记账');
  assert.match(body, /await writeOrphanProgress\(progress\);\s*return result;/, '进度没落库 —— 下一轮又从头扫');
});
test('③ 查终态失败要计数(原来 catch { continue } 一声不吭)', () => {
  const body = sweep();
  const c = regionFrom(body, "await cgReconPost('/provider/order/final-state'", 'if (!epoch) {', 'T02 终态查询 catch');
  assert.match(c, /result\.finalStateFailed\+\+;/, '查终态失败没计数 —— 对方接口挂了孤儿一笔都退不出去,页面恒绿');
});

// ── ④ 降级判据:该黄的黄 · 正常的不黄 ───────────────────────────────────────

const pred = DEGRADED_OF['cryptogame-orphan-sweep'];
const CLEAN = {
  scanned: 200, refunded: [], confirmedTheirs: 200, skippedFlagOff: false, blockedNoEpoch: 0, epochAlert: null,
  failed: 0, firstError: null, finalStateFailed: 0, finalStateFirstError: null, retryPending: 0, retryListFull: 0,
  retryExpired: 0, watermarkAt: '2026-09-14T00:00:00.000Z',
};

test('④ 查终态失败 → 黄,带首例', () => {
  const m = pred({ ...CLEAN, finalStateFailed: 2, finalStateFirstError: 'CGB-9:provider_http_500', retryPending: 2 });
  assert.match(m ?? '', /2 笔疑似孤儿注查对方终态失败/);
  assert.match(m ?? '', /CGB-9/);
});
test('④ 名单满了 → 黄', () => {
  assert.match(pred({ ...CLEAN, retryListFull: 3 }) ?? '', /重试名单已满/);
});
test('④ 过期出名单 → 黄', () => {
  assert.match(pred({ ...CLEAN, retryExpired: 1 }) ?? '', /1 笔注 48 小时内一直查不到结论/);
});
test('④ **正常的不许黄**:水位推进、名单里挂着几笔待重查(常态)都不黄', () => {
  assert.equal(pred(CLEAN), null);
  assert.equal(pred({ ...CLEAN, retryPending: 4 }), null, '名单里挂着待重查的注就标黄 —— 偶发网络抖动会变成常亮黄灯');
});
