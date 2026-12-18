import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  decideProbe, transferOwnership, proofProblems, matchPayoutTransfers, explainPayoutMismatch, mismatchWhat, DISPUTE_MSG, NO_TREASURY_WHY, unknownNextStep,
  type ProbeOutcome, type PayoutMismatch,
} from '../src/lib/payoutDisputeSpec';

// 出款存疑单(PRD 2026-09-11 payout-disputed)。
//
// 起因:本机一笔 $33 提现被探针挂上了另一笔已到账提现($44)的交易哈希,出款监听此后每 15 秒
// 撞一次唯一约束、建一条高危告警 —— 九天 23,604 条,单子永远收不了尾,后台没有任何按钮能处理。
//
// 上半部分喂真实形状跑判定口径(纪律 ②ˣ:判定不能靠 grep 证明);
// 下半部分钉接线(判定写对、接错地方,故障形态一模一样 —— 纪律 ②⁗)。

const scanned = (...c: [string, bigint][]): ProbeOutcome => ({ kind: 'scanned', candidates: c.map(([txHash, baseUnits]) => ({ txHash, baseUnits })) });
const none = new Set<string>();
const takenBy = (s: Set<string>) => (h: string) => s.has(h.toLowerCase());
const NEED = 33_000_000n; // A 的应付:33 USDT(6 位)

test('探针结论:查不了在三个场合都不许放行', () => {
  const u: ProbeOutcome = { kind: 'unknown', why: '节点报错' };
  for (const p of ['claim', 'refund', 'disputeRefund'] as const) {
    assert.deepEqual(decideProbe(u, NEED, takenBy(none), p), { action: 'refuseUnknown', why: '节点报错' }, p);
  }
});

test('探针结论 · 超时重领只认等额(9 月 3 日两次误认领按等额都认不上)', () => {
  // $44 的转账被当成 $33 那单的付款 —— A 的实际来路
  assert.deepEqual(decideProbe(scanned(['0xB', 44_000_000n]), NEED, takenBy(none), 'claim'), { action: 'proceed' });
  // 1000 USDT 水龙头被当成 $88 那单的付款
  assert.deepEqual(decideProbe(scanned(['0xF', 1_000_000_000n]), 88_000_000n, takenBy(none), 'claim'), { action: 'proceed' });
  // 真正丢了回报的那笔(等额)才认
  assert.deepEqual(decideProbe(scanned(['0xB', 44_000_000n], ['0xA', NEED]), NEED, takenBy(none), 'claim'), { action: 'recover', txHash: '0xA' });
  // 等额但已被别的单占用 → 不认
  assert.deepEqual(decideProbe(scanned(['0xA', NEED]), NEED, takenBy(new Set(['0xa'])), 'claim'), { action: 'proceed' });
});

test('探针结论 · 退款:等额未占用恢复;只满足「不少于」拒绝并回显;明确没有才退', () => {
  assert.deepEqual(decideProbe(scanned(['0xA', NEED]), NEED, takenBy(none), 'refund'), { action: 'recover', txHash: '0xA' });
  assert.deepEqual(decideProbe(scanned(['0xB', 44_000_000n]), NEED, takenBy(none), 'refund'), { action: 'refuseCandidate', txHash: '0xB' });
  assert.deepEqual(decideProbe(scanned(), NEED, takenBy(none), 'refund'), { action: 'proceed' });
  // 最新那笔被占用时,更早那笔未占用的候选**不许被跳过**(原来只返回最新一笔,这正是那个洞)
  assert.deepEqual(decideProbe(scanned(['0xNEW', NEED], ['0xOLD', NEED]), NEED, takenBy(new Set(['0xnew'])), 'refund'), { action: 'recover', txHash: '0xOLD' });
  // 金额不足的不是候选
  assert.deepEqual(decideProbe(scanned(['0xS', NEED - 1n]), NEED, takenBy(none), 'refund'), { action: 'proceed' });
});

test('探针结论 · 核实并退回:任何候选都拒绝(优先回显等额的);A 的真实情形放行', () => {
  assert.deepEqual(decideProbe(scanned(['0xB', 44_000_000n], ['0xA', NEED]), NEED, takenBy(none), 'disputeRefund'), { action: 'refuseCandidate', txHash: '0xA' });
  assert.deepEqual(decideProbe(scanned(['0xB', 44_000_000n]), NEED, takenBy(none), 'disputeRefund'), { action: 'refuseCandidate', txHash: '0xB' });
  // A:链上唯一那笔 44 USDT 已被 B 占用 → 明确没有
  assert.deepEqual(decideProbe(scanned(['0x2F556EDF', 44_000_000n]), NEED, takenBy(new Set(['0x2f556edf'])), 'disputeRefund'), { action: 'proceed' });
});

test('第 ② 道 · 转账归属(用 A / B 的真实数)', () => {
  const base = { transferBaseUnits: 44_000_000n, selfNeed: NEED, occupierNeed: 44_000_000n, sameToken: true, sameUser: true, sameAddress: true };
  assert.equal(transferOwnership(base), 'occupier', 'A 的情形:44 = B 的应付 ≠ A 的 33');
  assert.equal(transferOwnership({ ...base, transferBaseUnits: NEED, occupierNeed: 44_000_000n }), 'self', '金额等于本单 —— 占用方可能挂错了');
  assert.equal(transferOwnership({ ...base, occupierNeed: NEED }), 'fungible', '同玩家同地址同金额 —— 钱上等价');
  assert.equal(transferOwnership({ ...base, occupierNeed: NEED, sameUser: false }), 'unclear', '同金额但不同玩家 —— 说不清钱到了谁那');
  assert.equal(transferOwnership({ ...base, occupierNeed: NEED, sameAddress: false }), 'unclear');
  assert.equal(transferOwnership({ ...base, transferBaseUnits: 50_000_000n }), 'unclear', '两边都对不上');
  assert.equal(transferOwnership({ ...base, transferBaseUnits: null }), 'unclear', '缺链上金额');
  assert.equal(transferOwnership({ ...base, sameToken: false }), 'unclear', '两单不是同一个币');
});

test('标记已付 · 付款证明:纯空白算没填;链下三项 + 说明都要', () => {
  const now = Date.parse('2026-09-11T10:00:00Z');
  assert.deepEqual(proofProblems({ method: 'onchain', txHash: 'abc', note: '已核' }, now), []);
  assert.deepEqual(proofProblems({ method: 'onchain', txHash: '  ', note: ' ' }, now), ['交易哈希', '说明']);
  assert.deepEqual(proofProblems({ method: 'offchain', ref: 'R1', paidAt: '2026-09-11T09:00:00Z', payer: '财务 A', note: '银行转账' }, now), []);
  assert.deepEqual(proofProblems({ method: 'offchain', ref: '', paidAt: 'x', payer: ' ', note: '' }, now), ['凭证号', '付款方', '付款时间', '说明']);
  assert.deepEqual(proofProblems({ method: 'offchain', ref: 'R', paidAt: '2026-09-12T10:00:00Z', payer: 'P', note: 'n' }, now), ['付款时间(不能晚于现在)']);
});

test('链上转账匹配:收款方 / 币 / 金额 / 发出方逐项生效', () => {
  const T = [
    { logIndex: 0, from: 'treasury', to: 'payee', token: 'usdt', baseUnits: 44n },
    { logIndex: 1, from: 'faucet', to: 'payee', token: 'usdt', baseUnits: 50n },
    { logIndex: 2, from: 'treasury', to: 'other', token: 'usdt', baseUnits: 50n },
    { logIndex: 3, from: 'treasury', to: 'payee', token: 'usdc', baseUnits: 50n },
  ];
  assert.deepEqual(matchPayoutTransfers(T, { token: 'usdt', to: 'payee', minBaseUnits: 40n }).map((t) => t.logIndex), [0, 1]);
  assert.deepEqual(matchPayoutTransfers(T, { token: 'usdt', to: 'payee', minBaseUnits: 45n }).map((t) => t.logIndex), [1]);
  assert.deepEqual(matchPayoutTransfers(T, { token: 'usdt', to: 'payee', minBaseUnits: 40n, fromSet: new Set(['treasury']) }).map((t) => t.logIndex), [0]);
});

test('内容不符 · 逐项收窄:报出第一道把候选收窄到零的那一项(关卡验收 R-2)', () => {
  const want = { token: 'usdt', to: 'payee', minBaseUnits: 40n };
  const x = (to: string, token: string, baseUnits: bigint, logIndex = 0) => ({ logIndex, from: 'treasury', to, token, baseUnits });
  assert.deepEqual(explainPayoutMismatch([], want), { item: 'noTransfer' });
  assert.deepEqual(explainPayoutMismatch([x('other', 'usdt', 50n)], want), { item: 'recipient' });
  assert.deepEqual(explainPayoutMismatch([x('payee', 'usdc', 50n)], want), { item: 'token' });
  assert.deepEqual(explainPayoutMismatch([x('payee', 'usdt', 39n)], want), { item: 'amount', bestBaseUnits: 39n });
  // 收款方先于币:打给别人的那条币对、金额够,也不许让结论变成「币不对 / 金额不够」以外的东西 ——
  // 打给本人的那条是 USDC,所以说「币不对」
  assert.deepEqual(explainPayoutMismatch([x('other', 'usdt', 99n), x('payee', 'usdc', 99n, 1)], want), { item: 'token' });
  // 币先于金额:别的币的数(18 位小数)再大也不许拿来比金额
  assert.deepEqual(explainPayoutMismatch([x('payee', 'dai', 10n ** 20n), x('payee', 'usdt', 10n, 1)], want), { item: 'amount', bestBaseUnits: 10n });
  // 金额报的是同币里最大那一笔
  assert.deepEqual(explainPayoutMismatch([x('payee', 'usdt', 10n), x('payee', 'usdt', 30n, 1)], want), { item: 'amount', bestBaseUnits: 30n });
  assert.equal(explainPayoutMismatch([x('payee', 'usdt', 40n)], want), null, '恰好等于应付 = 对得上');
});

test('内容不符 · 与 matchPayoutTransfers 同义:null ⇔ 有对得上的转账(调用方拿它当闸,漂开就会错放或错拒)', () => {
  const pool = ['payee', 'other'].flatMap((to) => ['usdt', 'usdc'].flatMap((token) => [39n, 40n, 41n].map((baseUnits) => ({ to, token, baseUnits }))));
  // 0 ~ 2 条转账的全部组合
  const sets: typeof pool[] = [[], ...pool.map((a) => [a]), ...pool.flatMap((a, i) => pool.slice(i + 1).map((b) => [a, b]))];
  const want = { token: 'usdt', to: 'payee', minBaseUnits: 40n };
  for (const s of sets) {
    const T = s.map((t, i) => ({ logIndex: i, from: 'treasury', ...t }));
    assert.equal(explainPayoutMismatch(T, want) === null, matchPayoutTransfers(T, want).length > 0, JSON.stringify(s, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
  }
  assert.ok(sets.length > 60, `组合数 ${sets.length} —— 枚举塌了`);
});

test('每一条拒绝文案都写出运营的下一步(PRD S15:v1 两处「转人工」没给任何出口)', () => {
  const next = /请|改用|先在|找技术/;
  for (const [k, v] of Object.entries(DISPUTE_MSG)) {
    const text = typeof v === 'function' ? (v as (...a: never[]) => string)(...(['x', 1, 2] as never[])) : v;
    assert.match(text, next, `${k} 这条拒绝没有告诉运营下一步做什么:${text}`);
    assert.doesNotMatch(text, /\*\*/, `${k} 带了 markdown —— antd 不解析,会显示成星号`);
  }
  // 内容不符的四种说法:各自写出下一步、彼此不同、各点名自己那一项(逐项钉,不合并 —— 纪律 ②⁷)
  const fmt = (b: bigint) => `${b} USDT`;
  const kinds: Array<[PayoutMismatch, RegExp]> = [
    [{ item: 'noTransfer' }, /没有任何代币转账/],
    [{ item: 'recipient' }, /收款方不对/],
    [{ item: 'token' }, /出款代币不对/],
    [{ item: 'amount', bestBaseUnits: 39n }, /金额不足[\s\S]*39 USDT[\s\S]*40 USDT/],
  ];
  const texts = kinds.map(([m, re]) => {
    const text = DISPUTE_MSG.mismatch(mismatchWhat(m, fmt, 40n));
    assert.match(text, re, `${m.item} 没有点名自己那一项:${text}`);
    assert.match(text, next, `${m.item} 没有写下一步:${text}`);
    return text;
  });
  assert.equal(new Set(texts).size, kinds.length, '内容不符的几种说法有重复 —— 运营又分不出是哪一项了');
});

// ── 接线 ───────────────────────────────────────────────────────────────────
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const WD = code('src/lib/withdrawals.ts');

test('confirmPayout:写库前先查凭证占用(预期内的「已被占用」不再靠撞约束判,日志不再刷屏)', () => {
  const fn = regionFrom(WD, 'export async function confirmPayout', 'export async function failPayout', 'confirmPayout');
  const pre = fn.indexOf("findUnique({ where: { payoutLogRef: logRef }");
  const upd = fn.indexOf('updateMany(');
  assert.ok(pre > 0 && upd > pre, '预查不在写库之前(或没了)');
  assert.match(fn, /if \(holder && holder\.id !== transactionId\) return 'taken';/, '预查结论没有直接决定返回');
  // 唯一约束那道仍然要在 —— 真正并发时它是唯一的兜底
  assert.match(fn, /e\.code === 'P2002'\) return 'taken'/, 'P2002 兜底被删了');
  // 经「核实已打款」回到监听的存疑单,到账要关告警
  assert.match(fn, /disputedAt[\s\S]*?closeContestedFlags\(/, '存疑单到账后没有关闭同类告警');
});

test('核实并退回:三道闸按顺序,全过才退;退款与 failPayout 共用同一份账本效果与幂等键', () => {
  const fn = regionFrom(WD, 'export async function refundDisputedPayout', 'async function verifyManualTransfer', '核实并退回');
  const order = [
    'attestNoOffTreasury !== true',
    "payoutStatus: 'CONFIRMED'",               // ① 占用方仍在
    'transferOwnership(',                      // ②
    "'disputeRefund'",                         // ③
    'prisma.$transaction(',
    'postPayoutRefund(tx, row)',
    'closeContestedFlags(tx,',
  ].map((n) => [n, fn.indexOf(n)] as const);
  for (let i = 0; i < order.length; i++) {
    assert.ok(order[i][1] > 0, `缺:${order[i][0]}`);
    if (i > 0) assert.ok(order[i][1] > order[i - 1][1], `顺序错:${order[i][0]} 应在 ${order[i - 1][0]} 之后`);
  }
  assert.match(fn, /if \(ownership === 'self'\) throw/, 'T4 没拦');
  assert.match(fn, /if \(ownership === 'unclear'\) throw/, 'T5 没拦');
  assert.match(fn, /where: \{ id: row\.id, payoutStatus: 'DISPUTED' \}/, '退款的状态转移不是按 DISPUTED 条件原子抢占');
  // 幂等键只在共用函数里写一次 —— 两条退款路才真的共享它
  assert.equal((WD.match(/withdraw:payout-failed:/g) ?? []).length, 1, '退款幂等键出现了不止一处 —— 两条路可能各退一次');
  const fail = regionFrom(WD, 'export async function failPayout', 'export async function claimQueuedPayouts', 'failPayout 全文');
  assert.match(fail, /await postPayoutRefund\(tx, row\);/, 'failPayout 不再走共用的退款函数 —— 两条退款路的账本口径会漂');
});

test('核实已打款必须金库发出;标记已付发出方不限但确认数要够', () => {
  const rep = regionFrom(WD, 'export async function repointDisputedPayout', 'export async function markDisputedPaid', '核实已打款');
  assert.match(rep, /verifyManualTransfer\(d, tenant, txHash, \{ requireTreasury: true, requireConfirmations: false \}\)/, '核实已打款不再要求金库发出');
  assert.match(rep, /payoutStatus: 'SENT', txHash/, '核实已打款没有回到「已广播」交给监听');
  const mp = regionFrom(WD, 'export async function markDisputedPaid', null, '标记已付');
  assert.match(mp, /proofProblems\(args\.proof, Date\.now\(\)\)/, '付款证明没有服务端校验');
  assert.match(mp, /verifyManualTransfer\(d, tenant, txHash, \{ requireTreasury: false, requireConfirmations: true \}\)/, '链上证明没有当场核对');
  assert.match(mp, /payoutLogRef: bind\?\.logRef \?\? null/, '链上证明没有绑定转账凭证 —— 同一条转账可以证明两单');
  assert.doesNotMatch(mp, /postJournal\(/, '标记已付动了账本 —— 钱在申请提现时已经扣了');
  assert.doesNotMatch(mp, /链上打款并确认/, '标记已付的玩家通知说了「链上确认」—— 链下付款没有链上确认可言');
});

test('核实已打款 / 标记已付:内容不符时说出是哪一项,不再三项共用一句(关卡验收 R-2)', () => {
  const fn = regionFrom(WD, 'async function verifyManualTransfer', 'export async function repointDisputedPayout', '内容核对');
  assert.match(fn, /const off = explainPayoutMismatch\(read\.transfers, want\);\s*if \(off\) \{[\s\S]*?throw new WithdrawalError\(DISPUTE_MSG\.mismatch\(mismatchWhat\(off,/,
    '内容核对的拒绝没有接到逐项判定');
  assert.doesNotMatch(WD, /三者至少一项/, '又回到了三项共用一句「三者至少一项对不上」');
});

test('出款监听的诊断话也说出是哪一项(关卡验收 R-2 同类,PO 2026-09-11 定一起改)', () => {
  const w = code('src/integrations/payoutWatcher.ts');
  const fn = regionFrom(w, 'export async function checkOnePayout', 'async function reportStalledPayouts', '监听·内容核对');
  assert.match(fn, /const off = explainPayoutMismatch\(read\.transfers, want\);\s*if \(off\) \{[\s\S]*?mismatchWhat\(off,[\s\S]*?noteCheckIssue\(r, note\)/,
    '监听写在单子上的诊断话没有接到逐项判定');
  assert.doesNotMatch(w, /三者之一对不上/, '监听的诊断话又回到了「三者之一对不上」一句话');
  // 确认轮要把单据钉住的小数位传进去,否则诊断话里的金额是最小单位(运营看到一串 32999999)
  assert.match(w, /tokenContract: pinnedContract, tokenDecimals: pinnedDecimals \}/, '确认轮没把单据的小数位传给逐笔核对');
});

test('详情抽屉「打款交易」:链下标记已付的单子不许写「还没打款」(关卡验收 R-3)', () => {
  const src = code('src/app/admin/withdrawals/WithdrawalsManager.tsx');
  const item = regionFrom(src, '<Descriptions.Item label="打款交易">', '<Descriptions.Item label="打款状态">', '抽屉·打款交易');
  const offchain = item.indexOf("manualOf(detailRow)?.method === 'offchain'");
  const notYet = item.indexOf('还没打款');
  assert.ok(offchain > 0, '「打款交易」一行没有先判链下已付 —— 同一抽屉会同时写「人工标记已付」与「还没打款」');
  assert.ok(notYet > offchain, '「还没打款」排在链下已付的判定之前(或没了)');
});

test('接口:三个动作都接到对应函数;zod 逐键声明了新字段', () => {
  const r = code('src/app/api/admin/withdrawals/route.ts');
  assert.match(r, /attestNoOffTreasury: z\.boolean\(\)\.optional\(\)/, 'zod 没声明 attestNoOffTreasury —— 会被静默剥掉,退回永远被拒');
  assert.match(r, /proof: z\.discriminatedUnion\('method'/, 'zod 没声明 proof');
  assert.match(r, /action === 'payout-dispute-refund'\) \{\s*await refundDisputedPayout\(/, '核实并退回没接线');
  assert.match(r, /action === 'payout-dispute-confirm'\) \{[\s\S]*?await repointDisputedPayout\(/, '核实已打款没接线');
  assert.match(r, /action === 'payout-dispute-mark-paid'\) \{[\s\S]*?await markDisputedPaid\(/, '标记已付没接线');
  assert.match(r, /e instanceof PayoutCandidateError[\s\S]*?candidateTxHash: e\.candidateTxHash/, '候选哈希没有回给页面 —— 页面没法预填「核实已打款」');
});

test('对账页:「已广播未确认」线把存疑单算进来(不看时长),两条线都下发真实状态', () => {
  // 2026-09-27(T29「资金监控页」,战役「对账优化」):卡单三线的接口落点已从租户对账页
  // 搬到新页 `/admin/reconciliation/monitor`,判定口径原样搬过去(仍是 `payoutStuck.ts`
  // 这一份,没有重写)。
  const stuck = code('src/lib/payoutStuck.ts');
  const w = regionFrom(stuck, 'export function stuckSentWhere', 'export async function findStuckSent', '卡单·已广播');
  assert.match(w, /\{ payoutStatus: 'DISPUTED' \}/, '存疑单不在卡单线上 —— 它不会自己好');
  const route = code('src/app/api/admin/reconciliation/monitor/route.ts');
  assert.match(route, /findStuckSent\(tenantFilter, stuckSentOlderThan\)/, '对账页没用共用判定');
  assert.match(route, /countStuckSent\(tenantFilter, stuckSentOlderThan\)/, '计数没用共用判定');
  // T27b(2026-09-26)把这个 map 从表达式体改成块体(要先算 anchor 起算时刻),
  // 断言跟着改成跨行匹配「map 开头…return 里带 payoutStatus」,判定内容没变。
  assert.match(route, /stuckQueued: stuckQueued\.map\(\(t\) => \{[\s\S]*?return \{[\s\S]*?id: t\.id, payoutStatus: t\.payoutStatus/, '待打款线没下发状态 —— 判死单会被写成「待打款」');
  assert.match(route, /return \{ id: t\.id, payoutStatus: t\.payoutStatus/, '已广播线没下发状态');
});

test('超时重领查不了时的留痕:内容没变不写库(否则对账页「卡在待打款」永远算不满时长)', () => {
  const fn = regionFrom(WD, 'async function noteProbeHold', 'async function closeContestedFlags', '重领留痕');
  assert.match(fn, /if \(meta\.payoutFailNote === note\) return;/);
});

test('「核实处理」弹窗的回填:打开时三份表单一起清空、候选哈希只在 layout effect 里预填 —— 都不写在点击处', () => {
  // 与 test/adminFormRefill.test.ts ⑤⑥ 同一口径(那张表要求依赖正好是 [状态, 一个表单],
  // 而这个弹窗一次管三份表单,所以在这里单独钉;逐条钉,不合并 —— 纪律 ②⁷)。
  const src = code('src/app/admin/withdrawals/WithdrawalsManager.tsx');
  const open = /useIsomorphicLayoutEffect\(\(\) => \{([\s\S]*?)\}, \[disputeRow, refundForm, confirmForm, markPaidForm\]\);/.exec(src);
  assert.ok(open, '没有一条按 disputeRow 触发、同时清空三份表单的 layout effect');
  assert.match(open[1], /if \(!disputeRow\) return;/);
  for (const f of ['refundForm', 'confirmForm', 'markPaidForm']) assert.match(open[1], new RegExp(`${f}\\.setFieldsValue\\(`), `打开时没清空 ${f}`);
  const pre = /useIsomorphicLayoutEffect\(\(\) => \{([\s\S]*?)\}, \[disputeRow, candidate, confirmForm\]\);/.exec(src);
  assert.ok(pre, '候选哈希的预填不在 layout effect 里');
  assert.match(pre[1], /confirmForm\.setFieldsValue\(\{ txHash: candidate\.txHash \}\)/);
  // 点击处与提交函数只许 setState,不许直接写表单(那一刻 Form 可能还没挂)
  for (const line of src.split('\n')) {
    if (/setDisputeRow\(|setCandidate\(/.test(line)) assert.ok(!/setFieldsValue|resetFields/.test(line), `回填又写回点击处了:${line.trim()}`);
  }
  // 打开时要复位候选与处置档,否则上一单的候选哈希会被预填进下一单
  assert.match(src, /setDisputeMode\('refund'\); setCandidate\(null\); setDisputeRow\(w\);/, '打开「核实处理」时没复位候选哈希 / 处置档');
});

test('查不了时的下一步要写对:没登记出款钱包 → 去资金托管登记,别叫人重试(E2E 实测文案给错过)', () => {
  assert.match(unknownNextStep(NO_TREASURY_WHY), /资金托管/);
  assert.doesNotMatch(unknownNextStep(NO_TREASURY_WHY), /稍后/, '没登记出款钱包时叫人「稍后再试」—— 重试永远不会成功');
  assert.match(unknownNextStep('RPC 请求失败:timeout'), /稍后/);
  assert.match(DISPUTE_MSG.unknown(NO_TREASURY_WHY), /资金托管/);
  // 两个探针必须用同一句原因,否则上面那条判不中
  for (const f of ['src/lib/payoutProbe.ts', 'src/lib/tronRead.ts']) assert.match(code(f), /NO_TREASURY_WHY/, `${f} 没用共用的「未登记出款钱包」原因`);
  assert.match(regionFrom(WD, 'export async function failPayout', 'const done = await prisma.$transaction', '退款·查不了文案'), /\$\{unknownNextStep\(d\.why\)\}/, 'failPayout 的查不了文案又写死成「稍后重试」');
});
