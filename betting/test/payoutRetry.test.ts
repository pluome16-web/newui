import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  releaseOutcome, sanitizeReleaseReason, payoutFundsShortfall, fuelLevel,
  MAX_PAYOUT_ATTEMPTS, PAYOUT_RETRY_BASE_MS, PAYOUT_FEE_CAP,
} from '../src/lib/payoutRetrySpec';

// PRD 2026-09-03 payout-reliability:广播前失败的计次/退避/判死 + 双币预警。
// 行为断言在纯层;接线守卫逐处各钉(纪律 ②⁷:一条断言盖多个落点,删掉其中一处照样绿)。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

// ── 纯层行为 ────────────────────────────────────────────────────────────────

test('退避:第 n 次失败等 base×n;第 MAX 次转 STALLED 且不再排时间(值由常量驱动)', () => {
  const now = 1_000_000;
  // 前 MAX-1 次:计次 + 退避时刻 base×n,不判死。
  for (let prev = 0; prev < MAX_PAYOUT_ATTEMPTS - 1; prev++) {
    const r = releaseOutcome(prev, now);
    assert.equal(r.attempts, prev + 1);
    assert.equal(r.stalled, false, `第 ${prev + 1} 次不该判死`);
    assert.equal(r.retryAt!.getTime(), now + PAYOUT_RETRY_BASE_MS * (prev + 1));
  }
  // 第 MAX 次:判死,retryAt 清空(不靠时间自愈,靠人)。
  const last = releaseOutcome(MAX_PAYOUT_ATTEMPTS - 1, now);
  assert.equal(last.attempts, MAX_PAYOUT_ATTEMPTS);
  assert.equal(last.stalled, true);
  assert.equal(last.retryAt, null, 'STALLED 不靠时间自愈,靠人 —— retryAt 必须清空');
});

test('原因净化:空/缺省给兼容文案,超长截断(S6:自报文本是数据不是指令)', () => {
  assert.equal(sanitizeReleaseReason(undefined), '签名器释放(未说明原因)');
  assert.equal(sanitizeReleaseReason('   '), '签名器释放(未说明原因)');
  assert.equal(sanitizeReleaseReason('x'.repeat(400)).length, 300);
  assert.equal(sanitizeReleaseReason('金库 TRX 不足'), '金库 TRX 不足');
});

test('资金预警:原生币不足/出款币不足各自会叫,够则安静', () => {
  const base = { family: 'TRON' as const, queuedCount: 2, queuedNetBaseUnits: 50_000_000n };
  assert.match(payoutFundsShortfall({ ...base, nativeBalance: 100_000_000n, tokenBalance: 50_000_000n })!, /TRX 不足/,
    '2 笔需 200 TRX fee_limit,只有 100 TRX 要叫');
  assert.match(payoutFundsShortfall({ ...base, nativeBalance: 200_000_000n, tokenBalance: 49_999_999n })!, /出款币不足/);
  assert.equal(payoutFundsShortfall({ ...base, nativeBalance: 200_000_000n, tokenBalance: 50_000_000n }), null);
});

test('资金预警:没查到(null)不下结论 —— 拿「没查到」当 0 会天天误报', () => {
  const base = { family: 'EVM' as const, queuedCount: 5, queuedNetBaseUnits: 1n };
  assert.equal(payoutFundsShortfall({ ...base, nativeBalance: null, tokenBalance: null }), null);
});

// ── 燃料水位(T29,战役「对账优化」,D-516 方案 A)── 红/黄/绿/核不了四格,边界两侧 ──────

test('燃料水位:余额没取到(null)→ 核不了,不当 0(边界:queuedCount=0 也一样)', () => {
  assert.equal(fuelLevel({ family: 'EVM', queuedCount: 0, predictedTxCount24h: 0, nativeBalance: null }), 'unknown');
  assert.equal(fuelLevel({ family: 'TRON', queuedCount: 5, predictedTxCount24h: 10, nativeBalance: null }), 'unknown');
});

test('燃料水位:红档 —— 余额低于「当前排队所需」(即 payoutFundsShortfall 那条腿),边界两侧', () => {
  const need = PAYOUT_FEE_CAP.EVM * 3n; // 3 笔排队
  assert.equal(fuelLevel({ family: 'EVM', queuedCount: 3, predictedTxCount24h: 0, nativeBalance: need - 1n }), 'red', '差 1 最小单位不够 → 红');
  assert.equal(fuelLevel({ family: 'EVM', queuedCount: 3, predictedTxCount24h: 0, nativeBalance: need }), 'green', '恰好够排队所需,且预计笔数为 0(需求 0)→ 绿');
});

test('燃料水位:黄档 —— 够当前排队但不够「未来 24 小时预计需求」,边界两侧', () => {
  const needNow = PAYOUT_FEE_CAP.TRON * 1n; // 1 笔排队
  const needFuture = PAYOUT_FEE_CAP.TRON * 5n; // 近 7 日日均预计 4.2 笔 → ceil 5
  assert.equal(fuelLevel({ family: 'TRON', queuedCount: 1, predictedTxCount24h: 4.2, nativeBalance: needFuture - 1n }), 'yellow', '够排队但不够未来 24 小时预计 → 黄');
  assert.equal(fuelLevel({ family: 'TRON', queuedCount: 1, predictedTxCount24h: 4.2, nativeBalance: needNow }), 'yellow', '恰好等于当前所需(不是未来所需)仍应是黄,不是绿');
});

test('燃料水位:绿档 —— 两道门槛都过', () => {
  const needFuture = PAYOUT_FEE_CAP.EVM * 3n;
  assert.equal(fuelLevel({ family: 'EVM', queuedCount: 1, predictedTxCount24h: 2.9, nativeBalance: needFuture }), 'green', '恰好等于未来所需(ceil(2.9)=3)→ 绿(边界含)');
  assert.equal(fuelLevel({ family: 'EVM', queuedCount: 1, predictedTxCount24h: 2.9, nativeBalance: needFuture - 1n }), 'yellow', '差 1 最小单位不够未来所需 → 黄(边界另一侧)');
});

// ── 接线守卫(逐处各钉)──────────────────────────────────────────────────────

test('签名器:每一处 release 都带 reason(S10 数同类:四处一处不许漏)', () => {
  const signer = strip(readFileSync('scripts/payout-signer.mjs', 'utf8'));
  const releases = signer.match(/report\([^)]*release:\s*true[^)]*\)/g) ?? [];
  assert.ok(releases.length >= 4, `签名器该有 ≥4 处 release(无 RPC/无私钥/预检不足/广播失败),只找到 ${releases.length}`);
  for (const call of releases) {
    assert.match(call, /reason/, `这处 release 没带原因 —— 平台侧会落成「未说明原因」,运营没有下手线索:${call}`);
  }
});

test('签名器:预检在广播之前(Phase 0 在 Phase 1 之前)', () => {
  const signer = readFileSync('scripts/payout-signer.mjs', 'utf8');
  const body = regionFrom(signer, 'async function processOne(p)', null, '出款预检·processOne');
  const precheck = body.indexOf('precheckTron');
  const broadcast = body.indexOf('sendTron(p)');
  assert.ok(precheck >= 0, 'processOne 里没有预检调用 —— 缺币会回到无限静默循环');
  assert.ok(broadcast > precheck, '预检必须在广播之前 —— 广播后才检查等于没检查');
});

test('派单:退避到点前不派(claimQueuedPayouts 过滤 payoutRetryAt)', () => {
  const w = strip(readFileSync('src/lib/withdrawals.ts', 'utf8'));
  const fn = regionFrom(w, 'export async function claimQueuedPayouts', 'export async function releasePayoutClaim', '出款重试·派单过滤');
  assert.match(fn, /payoutRetryAt:\s*\{\s*lte:\s*now\s*\}/, '派单不看退避时刻了 ——「间隔重试」的间隔没了,失败单会被立刻再领');
});

test('release:计次原子(以 claimedAt 旧值为条件,并发双 release 不双计 S1)+ 耗尽转 STALLED', () => {
  const w = strip(readFileSync('src/lib/withdrawals.ts', 'utf8'));
  const fn = regionFrom(w, 'export async function releasePayoutClaim', 'export async function retryStalledPayout', '出款重试·release');
  assert.match(fn, /payoutClaimedAt:\s*row\.payoutClaimedAt/, '计次不再以 claimedAt 旧值为条件 —— 两轮同时 release 会双计,提前 STALLED');
  assert.match(fn, /releaseOutcome\(/, '判死口径必须走纯层 releaseOutcome,不许在 IO 层重算');
  assert.match(fn, /STALLED/, 'release 耗尽不转 STALLED 了 —— 回到无限循环');
});

test('退款:STALLED 单可退(S11,两个分支都要收)', () => {
  const w = strip(readFileSync('src/lib/withdrawals.ts', 'utf8'));
  const fn = regionFrom(w, 'export async function failPayout', 'const done = await prisma.$transaction', '出款重试·failPayout 探针');
  assert.match(fn, /'STALLED'/, 'failPayout 的防双付探针不再覆盖 STALLED —— 判死单退款会绕过链上核对');
  const fromLine = regionFrom(strip(readFileSync('src/lib/withdrawals.ts', 'utf8')), "const from: ('QUEUED' | 'SENT' | 'STALLED')[]", ';', '出款重试·failPayout from 集');
  assert.match(fromLine, /\['QUEUED', 'STALLED'\]/, 'STALLED 不可退了 —— 运营不想重试时没有出路(状态机死角)');
});

test('恢复:markPayoutSent 收 STALLED(探针在判死单上找到链上转账要能恢复)', () => {
  const w = strip(readFileSync('src/lib/withdrawals.ts', 'utf8'));
  const fn = regionFrom(w, 'export async function markPayoutSent', 'export async function confirmPayout', '出款重试·markPayoutSent');
  assert.match(fn, /in:\s*\['QUEUED',\s*'STALLED'\]/, 'STALLED 单链上探到钱后无法恢复成 SENT —— 钱在链上而单据判死');
});

test('协议:release 可带 reason(旧签名器不带照常工作)', () => {
  const r = strip(readFileSync('src/app/api/internal/payouts/route.ts', 'utf8'));
  assert.match(r, /reason:\s*z\.string\(\)\.max\(500\)\.optional\(\)/, 'postSchema 掉了 reason —— zod 会静默剥掉这个键(2026-08-06 同型)');
  assert.match(r, /releasePayoutClaim\(id, tenant\.id, reason\)/, 'reason 没传给 releasePayoutClaim —— 收了不用等于假配置面');
});

test('告警:payout-stalled 挂持续条件(S3)且 detail 带最近失败原因(S13)', () => {
  const w = strip(readFileSync('src/integrations/payoutWatcher.ts', 'utf8'));
  const fn = regionFrom(w, 'async function reportStalledPayouts', null, '出款重试·stalled 告警');
  assert.match(fn, /payout-stalled:/, '告警键没了');
  assert.match(fn, /n > 0/, '判定不再是「存在 STALLED 单」的持续条件');
  assert.match(fn, /payoutFailNote/, 'detail 不带最近失败原因了 —— 「配置缺失」与「余额不足」运营分不出(S13)');
  const main = regionFrom(w, 'export async function confirmPayoutsOnce', 'async function reportStalledPayouts', '出款重试·watcher 接线');
  assert.match(main, /reportStalledPayouts\(\)/, '告警函数没接进确认轮 —— 写了没人调');
});

test('偿付轮:出款资金前瞻核对已接线(payout-funds)', () => {
  const s = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  const run = regionFrom(s, 'export async function runSolvencyCheck', null, '出款重试·偿付轮接线');
  assert.match(run, /checkPayoutFunds\(t, fetchBalance, fetchNative\)/, '前瞻核对没接进每日轮');
  assert.match(run, /payout-funds:/, '告警键没了');
  const check = regionFrom(s, 'export async function checkPayoutFunds', 'export async function runSolvencyCheck', '出款重试·资金核对');
  assert.match(check, /payoutStatus: 'QUEUED'/, '需求口径必须只算 QUEUED(S5:SENT 已广播不再占余额)');
  assert.match(check, /payoutFundsShortfall\(/, '判定必须走纯层');
});

// ⚠️ T29(战役「对账优化」,2026-09-27):卡单三线的判定与展示从
// `api/admin/reconciliation/funds/route.ts` / `ReconciliationClient.tsx` 整块搬到
// `api/admin/reconciliation/monitor/route.ts` / `monitor/MonitorClient.tsx`(不复制,
// 旧接口/旧页对应字段已删除)。下面三条守卫跟着搬,断言的代码原样未动,只是换了文件路径 ——
// 这正是「判定口径只有一份」:搬家不改判定,搬家后旧路径读不到这些片段才是对的。

test('资金监控页:卡单异常线走 payoutStuck.findStuckQueued(行为断言在 e2e-payout-probe ⑤,不 grep 判定)', () => {
  // 验收 D6:上一版守卫 grep 源码里的 `NOT { gt }`,对 SQL 三值逻辑盲 —— retryAt 为 NULL 的
  // STALLED 单被整条排除而守卫全绿。判定抽进 payoutStuck.ts,喂真实数据的断言在 E2E;这里只钉接线。
  const r = strip(readFileSync('src/app/api/admin/reconciliation/monitor/route.ts', 'utf8'));
  assert.match(r, /findStuckQueued\(tenantFilter, stuckQueuedOlderThan, nowDate\)/, '资金监控接口不再走 findStuckQueued —— 判定又散回接口里,E2E 喂的数据就测不到它');
  // 列表与计数**必须收到同一个 now**:各自默认 `new Date()` 的话,`payoutRetryAt <= now`
  // 这道闸在两次调用之间有极窄的窗口差,表现是「说 N 笔、列出 N±1 行」,而两边代码单看都对。
  assert.match(r, /countStuckQueued\(tenantFilter, stuckQueuedOlderThan, nowDate\)/, '卡单计数没跟列表共用同一个 now/olderThan');
  // 同一路径的对账总览不许留一份第二套(合入清单第 6 条:两处各算一次;总览的卡单只给链接)。
  // 旧接口 `funds/route.ts` T18 已删,钉总览的接口与读层。
  for (const f of ['src/app/api/admin/reconciliation/overview/route.ts', 'src/lib/reconOverview.ts']) {
    const old = strip(readFileSync(f, 'utf8'));
    assert.doesNotMatch(old, /findStuckQueued\(|countStuckQueued\(/, `${f} 不该算卡单三线 —— 那是两处各算一次`);
  }
});

test('资金监控页:「卡了多久」显示的起算时间与判定用同一个时刻(T27b 第 4 条,不是两套并存)', () => {
  // 判定用 `payoutFirstClaimedAt ?? updatedAt`(payoutStuck.stuckQueuedWhere),页面如果只显示
  // `updatedAt` 就是两套口径 —— 判定说「首次领取 20 分钟前」,页面却写着「5 分钟前」。
  const r = strip(readFileSync('src/app/api/admin/reconciliation/monitor/route.ts', 'utf8'));
  assert.match(r, /const anchor = t\.payoutFirstClaimedAt \?\? t\.updatedAt;/, '「卡在待打款」的起算时间没有跟 payoutFirstClaimedAt 对齐,退回了只看 updatedAt 的旧口径');
  assert.match(r, /minutes: Math\.round\(\(now - anchor\.getTime\(\)\) \/ 60_000\)/, '「卡了多久」没有用上面那个统一起算时刻算');
  assert.match(r, /anchorSource: t\.payoutFirstClaimedAt \? \('firstClaimed' as const\) : \('updatedAt' as const\)/, '响应体没有下发这一笔用的是哪种起算来源 —— 页面分不出「自首次领取」还是「自最后变化」');
});

test('资金监控页:三条异常线的「N 笔」是真计数,不是列表长度(T09 · A1-02/03/05)', () => {
  // 缺陷形态:列表写死 take 30,而页面上那句「N 笔出款卡在待打款」取的是数组长度 ——
  // 真卡住 500 笔时页面白纸黑字写「30 笔」,而那是已从玩家账上扣掉、还没打到链上的钱。
  // **逐条钉,不合并**(纪律 ②⁷):写成「至少有一处 count」的话,退掉其中一条照样绿。
  const r = strip(readFileSync('src/app/api/admin/reconciliation/monitor/route.ts', 'utf8'));
  assert.match(r, /countStuckQueued\(/, '「待打款」笔数不是 count —— 又退回数组长度,数字上限就是 30');
  // 「已广播未确认」线 2026-09-11 起抽进 payoutStuck(存疑单并进来,PRD payout-disputed §3.7),同样是真计数。
  assert.match(r, /countStuckSent\(tenantFilter, stuckSentOlderThan\)/, '「已广播未确认」笔数不是 count');
  assert.match(r, /prisma\.depositOrder\.count\(\{ where: longConfirmingWhere \}\)/, '「确认中的充值」笔数不是 count');
  // 列表与计数共用同一个 where —— 各写一遍的形态是「说 500 笔,而列表按另一套条件取」。
  assert.match(r, /findStuckSent\(tenantFilter, stuckSentOlderThan\)/, '「已广播未确认」列表没跟计数用同一个时间下限');
  const stuck = strip(readFileSync('src/lib/payoutStuck.ts', 'utf8'));
  assert.match(regionFrom(stuck, 'export async function findStuckSent', 'export async function countStuckSent', '已广播·列表'), /where: stuckSentWhere\(tenantFilter, olderThan\)/, '「已广播未确认」列表没跟计数共用同一个 where');
  assert.match(regionFrom(stuck, 'export async function countStuckSent', null, '已广播·计数'), /where: stuckSentWhere\(tenantFilter, olderThan\)/, '「已广播未确认」计数没跟列表共用同一个 where');
  assert.match(r, /findMany\(\{ where: longConfirmingWhere,/, '「确认中的充值」列表没跟计数共用同一个 where');
  // **必须真的进响应体**:只断言「文件里出现过这个名字」的话,删掉下发那一行照样绿
  // (声明处仍留着同名标识符)。
  const body = regionFrom(r, 'anomalies: {', 'health: {', 'T09·异常线响应体');
  assert.match(body, /stuckQueuedTotal/, '响应体没下发「待打款」真计数');
  assert.match(body, /stuckSentTotal/, '响应体没下发「已广播未确认」真计数');
  assert.match(body, /longConfirmingTotal/, '响应体没下发「确认中的充值」真计数');

  const ui = strip(readFileSync('src/app/admin/reconciliation/monitor/MonitorClient.tsx', 'utf8'));
  // 三句提醒各钉一条正向 + 一条负向:只有正向的话,把某一处改回 `.length` 仍然绿。
  assert.match(ui, /\{a\.stuckQueuedTotal\} 笔出款卡在/, '「待打款」那句没读真计数');
  assert.match(ui, /\{a\.stuckSentTotal\} 笔出款已广播/, '「已广播未确认」那句没读真计数');
  assert.match(ui, /\{a\.longConfirmingTotal\} 笔充值长时间确认中/, '「确认中的充值」那句没读真计数');
  assert.doesNotMatch(ui, /\{a\.stuckQueued\.length\} 笔/, '「待打款」笔数又变回数组长度(上限 30)');
  assert.doesNotMatch(ui, /\{a\.stuckSent\.length\} 笔/, '「已广播未确认」笔数又变回数组长度(上限 30)');
  assert.doesNotMatch(ui, /\{a\.longConfirming\.length\} 笔/, '「确认中的充值」笔数又变回数组长度(上限 30)');
  // 截断说明:不给的话页面变成「写 500 笔却只列 30 行」,运营会以为列表坏了。
  assert.match(ui, /共 \{total\} 笔/, '列表截断说明没了 —— 页面会说 N 笔却只列出 30 行');
  assert.match(ui, /moreNote\(a\.stuckQueuedTotal, a\.stuckQueued\.length/, '「待打款」列表没挂截断说明');
  assert.match(ui, /moreNote\(a\.stuckSentTotal, a\.stuckSent\.length/, '「已广播未确认」列表没挂截断说明');
  assert.match(ui, /moreNote\(a\.longConfirmingTotal, a\.longConfirming\.length/, '「确认中的充值」列表没挂截断说明');
});

test('后台页:STALLED 档注册 + 重新打款按钮 + 退避期显示下次重试(S2)', () => {
  const ui = readFileSync('src/app/admin/withdrawals/WithdrawalsManager.tsx', 'utf8');
  assert.match(ui, /STALLED: \{ label: '打款失败·待处理', color: 'red' \}/, 'STALLED 没注册标签 —— 页面会显示裸枚举名');
  assert.match(ui, /action: 'payout-retry'/, '重新打款按钮没了 —— 判死单只能退回,恢复能力消失');
  assert.match(ui, /自动重试/, '退避期不显示下次重试时刻 —— 页面上看起来就是卡死(本次实撞的观感根源)');
});

test('后台接口:payout-retry 动作走 retryStalledPayout(计次清零回队列,不是强制发)', () => {
  const r = strip(readFileSync('src/app/api/admin/withdrawals/route.ts', 'utf8'));
  assert.match(r, /'payout-retry'/, 'action 枚举掉了 payout-retry');
  assert.match(r, /retryStalledPayout\(\{/, '接口不再调 retryStalledPayout');
  const lib = strip(readFileSync('src/lib/withdrawals.ts', 'utf8'));
  const fn = regionFrom(lib, 'export async function retryStalledPayout', null, '出款重试·手动恢复');
  assert.match(fn, /payoutStatus: 'STALLED'/, '恢复必须以 STALLED 为条件 —— 否则能把任意单送回队列');
  assert.match(fn, /payoutAttempts: 0/, '恢复要清计次 —— 不清的话下一次失败立刻又 STALLED');
  assert.match(fn, /action: 'payout.retry'/, '手动恢复必须留审计痕');
});
