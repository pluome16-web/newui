// 六合彩「修改期次」(官方延期)与告警起算点(PRD docs/prd/2026-09-24-lottery-draw-reschedule.md)。
// 口径在纯层 `lotteryRescheduleSpec` / `lotteryTickSpec`,这里喂数据跑;末尾几条钉接线(函数写对、接错地方,故障形态一样)。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  rescheduleFields, checkDrawSchedule, planReschedule, sameMapping, closeAtReopens,
  type RescheduleDraw, type ReschedulePatch,
} from '../src/lib/lotteryRescheduleSpec';
import { closedStaleAnchor, isStaleClosed, STALE_CLOSED_MS } from '../src/lib/lotteryTickSpec';
import type { YearMappingCheck } from '../src/lib/lotteryConfig';
import { fnBody, regionFrom } from './sliceAt';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// 假的年份映射:2027-02-06 起是羊年,之前是马年;2028 年没配。
const WX_HORSE = { metal: [1, 2], wood: [3] };
const WX_GOAT = { metal: [4], wood: [5, 6] };
const resolve = (day: string): YearMappingCheck => {
  if (day >= '2028-01-01') return { ok: false, reason: 'yearAhead', message: '2028 年的生肖 / 五行映射还没配' };
  if (day >= '2027-02-06') return { ok: true, zodiacYear: 'GOAT', wuxing: WX_GOAT, wuxingFallback: true };
  return { ok: true, zodiacYear: 'HORSE', wuxing: WX_HORSE, wuxingFallback: false };
};

// 周二 21:15(香港)封盘、当天开奖的一期。
const CLOSE = new Date('2026-09-22T13:15:00Z');
const NOW = new Date('2026-09-22T10:00:00Z');
const base = (over: Partial<RescheduleDraw> = {}): RescheduleDraw => ({
  status: 'OPEN', issue: '2026-100', openAt: null, closeAt: CLOSE, drawDate: '2026-09-22',
  mappings: { zodiacYear: 'HORSE', wuxing: { wood: [3], metal: [2, 1] } }, ...over,
});
const plan = (draw: RescheduleDraw, patch: ReschedulePatch, opts: { now?: Date; voidPending?: boolean } = {}) =>
  planReschedule({ draw, patch, now: opts.now ?? NOW, voidPending: opts.voidPending ?? false, resolveMapping: resolve });

test('① 每个状态能改哪几项(PRD §3.1 那张表)', () => {
  assert.deepEqual(rescheduleFields('DRAFT'), ['issue', 'openAt', 'closeAt', 'drawDate']);
  assert.deepEqual(rescheduleFields('SCHEDULED'), ['openAt', 'closeAt', 'drawDate']);
  assert.deepEqual(rescheduleFields('OPEN'), ['closeAt', 'drawDate']);
  assert.deepEqual(rescheduleFields('CLOSED'), ['closeAt', 'drawDate']);
  for (const st of ['ENTERED', 'SETTLING', 'SETTLED', 'VOIDED', 'REVERSED'] as const) {
    assert.deepEqual(rescheduleFields(st), [], `${st} 不许改排期`);
  }
  assert.ok(closeAtReopens('CLOSED') && !closeAtReopens('OPEN'));
});

test('② 建期与改期共用的排期校验', () => {
  assert.equal(checkDrawSchedule({ drawDate: '2026-09-22', closeAt: CLOSE, openAt: null }), null);
  assert.match(checkDrawSchedule({ drawDate: '2026-9-22', closeAt: CLOSE, openAt: null })!, /格式不对/);
  assert.match(checkDrawSchedule({ drawDate: '2026-09-21', closeAt: CLOSE, openAt: null })!, /早于截止投注时间那一天\(2026-09-22/);
  assert.match(checkDrawSchedule({ drawDate: '2026-09-22', closeAt: CLOSE, openAt: CLOSE })!, /开盘时间必须早于截止时间/);
  // 截止那天按香港时间算:UTC 09-21 16:30 = 香港 09-22 00:30,开奖日 09-21 就早了。
  assert.match(checkDrawSchedule({ drawDate: '2026-09-21', closeAt: new Date('2026-09-21T16:30:00Z'), openAt: null })!, /2026-09-22/);
});

test('③ 投注中:延后截止、改开奖日期(同一生肖年)照改,状态不变', () => {
  const later = new Date('2026-09-24T13:15:00Z');
  const v = plan(base(), { closeAt: later, drawDate: '2026-09-24' });
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.deepEqual(v.changed.sort(), ['closeAt', 'drawDate']);
  assert.equal(v.status, 'OPEN');
  assert.equal(v.reopen, false);
  assert.equal(v.remap, null, '五行只是写入顺序不同,算同一套映射');
});

test('③ 投注中 / 已封盘:跨生肖年改开奖日期一律拒绝(PO 定 A1)', () => {
  for (const status of ['OPEN', 'CLOSED'] as const) {
    const v = plan(base({ status }), { drawDate: '2027-02-10' });
    assert.ok(!v.ok);
    if (v.ok) return;
    assert.match(v.message, /另一个生肖年\(马 → 羊\)/);
    assert.match(v.message, /作废后按新日期重建/);
  }
});

test('④ 已封盘只改开奖日期:仍是待录号;给了截止时间 = 重开投注', () => {
  const closed = base({ status: 'CLOSED', closeAt: new Date('2026-09-22T09:00:00Z') });
  const only = plan(closed, { drawDate: '2026-09-24' });
  assert.ok(only.ok && only.status === 'CLOSED' && !only.reopen);

  const reopen = plan(closed, { drawDate: '2026-09-24', closeAt: new Date('2026-09-24T13:15:00Z') });
  assert.ok(reopen.ok);
  if (!reopen.ok) return;
  assert.equal(reopen.status, 'OPEN');
  assert.equal(reopen.reopen, true);

  const past = plan(closed, { closeAt: new Date('2026-09-22T09:30:00Z') });
  assert.ok(!past.ok && /必须晚于现在/.test(past.message), '重开到已经过去的时刻 = 立刻又封盘,没有意义');
});

test('④ 已封盘挂着作废申请:不许改期(两个意图互相矛盾)', () => {
  const v = plan(base({ status: 'CLOSED' }), { drawDate: '2026-09-24' }, { voidPending: true });
  assert.ok(!v.ok && /待确认的作废申请/.test(v.message));
});

test('⑤ 草稿:期号 / 开盘 / 截止 / 开奖日都能改;跨生肖年重拍映射但不退状态', () => {
  const draft = base({ status: 'DRAFT', openAt: new Date('2026-09-20T00:00:00Z') });
  const v = plan(draft, {
    issue: ' 2027-015 ', drawDate: '2027-02-10', closeAt: new Date('2027-02-10T13:15:00Z'), openAt: null,
  });
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.equal(v.next.issue, '2027-015', '期号去首尾空白');
  assert.equal(v.next.openAt, null, 'openAt: null = 清空开盘时间');
  assert.equal(v.status, 'DRAFT');
  assert.deepEqual(v.remap, { fromYear: 'HORSE', zodiacYear: 'GOAT', wuxing: WX_GOAT });
  assert.equal(v.backToDraft, false);
  assert.ok(v.warnings.some((w) => /没有填五行号码/.test(w)), '新年份五行缺配要给看得见的提示');
});

test('⑤ 待开盘:跨生肖年 → 退回草稿(赔率要重新确认);同一年内改 → 状态不变', () => {
  const sched = base({ status: 'SCHEDULED' });
  const cross = plan(sched, { drawDate: '2027-02-10', closeAt: new Date('2027-02-10T13:15:00Z') });
  assert.ok(cross.ok);
  if (!cross.ok) return;
  assert.equal(cross.status, 'DRAFT');
  assert.equal(cross.backToDraft, true);
  assert.ok(cross.warnings.some((w) => /退回草稿/.test(w)));

  const same = plan(sched, { openAt: new Date('2026-09-21T00:00:00Z') });
  assert.ok(same.ok && same.status === 'SCHEDULED' && !same.backToDraft);
});

test('⑥ 拒绝:没改动 / 不许改的字段 / 截止改到过去 / 年份没配 / 已录号', () => {
  const none = plan(base(), { closeAt: new Date(CLOSE), drawDate: '2026-09-22' });
  assert.ok(!none.ok && /没有要修改的内容/.test(none.message), '与当前值相同的字段不算改动');

  const issue = plan(base({ status: 'SCHEDULED' }), { issue: '2026-999' });
  assert.ok(!issue.ok && /不能改期号/.test(issue.message), '只有草稿能改期号(PO 定 E1)');

  const past = plan(base(), { closeAt: new Date('2026-09-22T09:00:00Z') });
  assert.ok(!past.ok && /必须晚于现在/.test(past.message));

  const ahead = plan(base({ status: 'DRAFT' }), { drawDate: '2028-03-01', closeAt: new Date('2028-03-01T13:00:00Z') });
  assert.ok(!ahead.ok && /2028 年/.test(ahead.message), '年份映射漏配:话术与建期同一句');

  const entered = plan(base({ status: 'ENTERED' }), { drawDate: '2026-09-24' });
  assert.ok(!entered.ok);

  const blank = plan(base({ status: 'DRAFT' }), { issue: '   ' });
  assert.ok(!blank.ok && /期号不能为空/.test(blank.message));
});

test('⑥ 存量期次开奖日期为空:按截止那天兜底比较,不会被当成「改了」', () => {
  const legacy = base({ drawDate: null });
  const v = plan(legacy, { drawDate: '2026-09-22' });
  assert.ok(!v.ok && /没有要修改的内容/.test(v.message));
});

test('⑦ 映射比较不看写入顺序;快照缺字段算不同', () => {
  assert.ok(sameMapping({ zodiacYear: 'HORSE', wuxing: { wood: [3], metal: [2, 1] } }, { zodiacYear: 'HORSE', wuxing: WX_HORSE }));
  assert.ok(!sameMapping({ zodiacYear: 'HORSE', wuxing: { metal: [1, 2], wood: [4] } }, { zodiacYear: 'HORSE', wuxing: WX_HORSE }));
  assert.ok(!sameMapping({}, { zodiacYear: 'HORSE', wuxing: WX_HORSE }));
});

test('⑧ 封盘等录号的起算点:常规 = 截止时间;延期 = 平移到开奖日同一时刻', () => {
  assert.equal(closedStaleAnchor(CLOSE, '2026-09-22').toISOString(), CLOSE.toISOString());
  assert.equal(closedStaleAnchor(CLOSE, null).toISOString(), CLOSE.toISOString(), '存量无开奖日期 = 截止时间');
  // 周二 21:15 封盘、改到周四开奖 → 周四 21:15 起算。
  assert.equal(closedStaleAnchor(CLOSE, '2026-09-24').toISOString(), '2026-09-24T13:15:00.000Z');
  // 跨月。
  assert.equal(closedStaleAnchor(new Date('2026-09-30T13:15:00Z'), '2026-10-02').toISOString(), '2026-10-02T13:15:00.000Z');

  const d = { closeAt: CLOSE, drawDate: '2026-09-24' };
  const afterOld = new Date(CLOSE.getTime() + STALE_CLOSED_MS + 60_000);
  assert.equal(isStaleClosed(d, afterOld), false, '延期期次在原截止 +2h 不报');
  assert.equal(isStaleClosed({ closeAt: CLOSE, drawDate: '2026-09-22' }, afterOld), true, '常规期次照旧报');
  assert.equal(isStaleClosed(d, new Date('2026-09-24T15:14:00Z')), false);
  assert.equal(isStaleClosed(d, new Date('2026-09-24T15:15:00Z')), true, '新开奖日同一时刻 +2h 起报');
});

// ── 接线:函数写对、接错地方,故障形态一模一样(纪律 ②⁗)──────────────────────
test('⑨ 服务层:改期走纯层判定 + 动作表前置;建期走同一份排期校验', () => {
  const lottery = read('src/lib/lottery.ts');
  const body = fnBody(lottery, 'rescheduleDraw', 'rescheduleDraw');
  assert.match(body, /planReschedule\(/, 'rescheduleDraw 必须用纯层判定,不在服务层另写一份');
  assert.match(body, /explainDrawAction\(status, 'reschedule'/, '此刻能不能改,问动作表');
  assert.match(body, /pg_advisory_xact_lock\(hashtextextended\(\$\{`lottery:\$\{tenantId\}:\$\{head\.lotteryCode\}`\}/, '重开投注与开盘同一把彩种锁');
  assert.match(body, /status: draw\.status \}, data \}/, '落库带状态条件:判完到写入之间被到点封盘就不写');
  assert.match(body, /action: 'lottery\.reschedule'[\s\S]*tx,/, '审计与改动同事务');
  assert.match(fnBody(lottery, 'createDraw', 'createDraw'), /checkDrawSchedule\(/, '建期与改期共用一份排期校验');
});

test('⑨ 两处「封盘等录号」计数都按开奖日期平移后的起算点判', () => {
  assert.match(fnBody(read('src/lib/lottery.ts'), 'runLotteryTick', 'runLotteryTick'), /isStaleClosed\(d, now\)/);
  assert.match(regionFrom(read('src/lib/serviceHealth.ts'), 'async function tenantLotteryStaleCounts', '\n}\n', '租户服务状况计数'), /isStaleClosed\(d, now\)/);
});

test('⑨ 开盘前作废让出期号:由带状态条件的写入决定,开盘后作废不让出', () => {
  const body = fnBody(read('src/lib/lottery.ts'), 'voidDraw', 'voidDraw');
  assert.match(body, /status: \{ in: \['DRAFT', 'SCHEDULED'\] \} \},\s*data: \{ status: 'VOIDED', settledAt: now, issueSlot:/,
    '让出期号必须挂在「只有草稿 / 待开盘才命中」的那次写入上');
  const normal = body.slice(body.indexOf('status: { in: seizable }'));
  assert.ok(!/issueSlot/.test(normal.slice(0, normal.indexOf('});'))), '普通抢占(含投注中)不许让出期号');
});

test('⑨ 接口与页面接上了', () => {
  const route = read('src/app/api/admin/lottery/draws/[id]/route.ts');
  assert.match(route, /action === 'reschedule'[\s\S]*rescheduleDraw\(tid, params\.id/);
  const page = read('src/app/admin/lottery-draws/LotteryDrawsClient.tsx');
  assert.match(page, /can\('reschedule'\)/, '按钮显隐问动作表');
  assert.match(page, /rescheduleFields\(resFor\.status/, '弹窗显示哪几格问纯层,不写状态 if');
  assert.match(read('src/app/api/admin/lottery/route.ts'), /listDrawsPage\(tid, query\.page, undefined, \{ hideVoided: query\.hideVoided \}\)/,
    '「隐藏已作废」开关要真的传到取数');
});
