import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  drawActions, canDrawAction, explainDrawAction, isVoidPending, refundExits, staleClosedRemedy,
  normalizeVoidReason, voidPlayerNotice, reversePlayerNotice, AWAITING_HUMAN, VOID_REASON_MAX,
  STATUS_LABEL, type DrawStatus,
} from '../src/lib/lotteryDrawActions';
import { settlingHint } from '../src/lib/tenantCronSpec';
import { approvalGate, approvePermissionOf, needsApproval, parseApprovalConfig, requiredFor } from '../src/lib/approvalSpec';
import { regionFrom } from './sliceAt';

/**
 * 封盘后可作废:发起 → 另一名审核人确认(2026-09-11 战役「六合彩修复」T02,
 * PRD `docs/prd/2026-09-11-lottery-fixes.md` §3.2 / §3.3 / §3.4)。
 *
 * ── 这一批守卫在守什么 ──────────────────────────────────────────────────
 * 本单之前,已封盘(待录入)与已录号(待审核)的期次**没有任何出口**:官方延期 / 取消时
 * 后台一个按钮都没有,玩家的投注款无限期冻着(本机生产库有一期封盘 28 天、$40 冻着),
 * 而服务状况页还在教运营「去后台录号**或作废**」—— 那个按钮根本不存在。
 *
 * ①「每个等人动手的未结算状态都有一条通往退款的路」是本批最承重的一条:
 *   ⚠️ 判据**只认退款,不认派彩**。派彩那条路要外部开奖结果 —— 官方延期 / 取消时它根本走不通,
 *   而那正是这一单的起因。把派彩也算成出口的话,CLOSED / ENTERED 今天就"有出口"了,这条守卫
 *   在缺陷面前会全绿。装上这条时它当场红在 CLOSED 与 ENTERED 两态上(证伪见 verify/task-02)。
 * ② 按钮、服务层、降级文案**三处读同一张表**,逐处各钉一条(合并成「至少有一处读了」的话,
 *   删掉其中一处照样绿 —— 纪律 ②⁷)。
 * ③ 双人确认的全部意义在「确认人 ≠ 发起人」那一句上,单独钉。
 * ④ 通知文案按金额分档,净额为 0 那一档**不许**说「本金已退回」(那一次并没有钱动)。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 只看代码行:注释里写着的名字不算数(纪律 ②′ 第三条)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const LOTTERY = read('src/lib/lottery.ts');
const LOTTERY_CODE = code(LOTTERY);
const ROUTE = read('src/app/api/admin/lottery/draws/[id]/route.ts');
const DRAWS_PAGE = read('src/app/admin/lottery-draws/LotteryDrawsClient.tsx');
const REVIEW_PAGE = read('src/app/admin/lottery/LotteryClient.tsx');
const CRON = read('src/lib/cronDegraded.ts');
const SCHEMA = read('prisma/schema.prisma');
// T15:四步搬进了审批引擎的接线层(发起 / 撤回 / 驳回 / 批准),批准后那一段留在 `lottery.ts`。
const VOID_APPROVAL = code(read('src/lib/lotteryVoidApproval.ts'));

// ── ① 出口:每个「等人动手」的未结算状态都要有一条通往退款的动作 ───────────────
// 逐状态各一条断言,**不合并** —— 合并成「所有状态都满足」的一条时,报错只会说
// 「有某个状态没出口」,而不说是哪个。
for (const st of AWAITING_HUMAN) {
  test(`①「${st}」有一条通往退款的出口(官方延期 / 取消时玩家的钱放得出来)`, () => {
    const pending = st === 'CLOSED' || st === 'ENTERED' ? { voidPending: false } : { voidPending: false };
    const exits = refundExits(st, pending);
    assert.ok(
      exits.length > 0,
      `状态「${st}」此刻一个能退款的动作都没有 —— 官方延期 / 取消时玩家的投注款会被无限期冻着。` +
      '(派彩不算出口:它要外部开奖结果,那条路走不通的时候正是需要这条出口的时候)',
    );
  });
}

test('① SETTLING 不在「等人动手」的清单里(它由 lottery-tick 续跑自动完成)', () => {
  assert.ok(!AWAITING_HUMAN.includes('SETTLING'), 'SETTLING 要人动手的话,那是另一个缺陷,不是本条守卫的豁免');
  assert.deepEqual(drawActions('SETTLING', { voidPending: false }), [], '结算中不该给任何人工动作 —— 抢过来就是双付');
});

// ── ② 逐状态 × 有无申请:表的全组合(按钮与服务层同结论的地基)──────────────────
test('② 状态 × 有无申请的全组合,动作集合逐个钉住', () => {
  const names = (st: DrawStatus, voidPending: boolean) => drawActions(st, { voidPending }).map((a) => a.action).sort();
  // 「修改期次」(2026-09-24,官方延期):开卖前、投注中、已封盘(没挂作废申请)都能改;挂着申请时不给。
  assert.deepEqual(names('DRAFT', false), ['publish', 'reschedule', 'setOdds', 'void']);
  assert.deepEqual(names('SCHEDULED', false), ['publish', 'reschedule', 'setOdds', 'void']);
  assert.deepEqual(names('OPEN', false), ['close', 'reschedule', 'setOdds', 'void']);
  assert.deepEqual(names('CLOSED', false), ['enter', 'reschedule', 'voidRequest']);
  assert.deepEqual(names('CLOSED', true), ['enter', 'voidConfirm', 'voidReject', 'voidWithdraw']);
  assert.deepEqual(names('ENTERED', false), ['reject', 'review', 'voidRequest']);
  // 挂起期间:`review` 不在里面(禁审核),`reject`(驳回号码)照常。
  assert.deepEqual(names('ENTERED', true), ['reject', 'voidConfirm', 'voidReject', 'voidWithdraw']);
  // 「整期冲正」入口已随该功能整体下线(2026-09-22)一并删除 —— 已结算期次不再有人工动作。
  assert.deepEqual(names('SETTLED', false), []);
  assert.deepEqual(names('VOIDED', false), []);
  assert.deepEqual(names('REVERSED', false), []);
});

test('② 已封盘 / 已录号才谈得上「申请作废」;投注中及之前仍是一个人直接作废', () => {
  assert.ok(canDrawAction('CLOSED', 'voidRequest', { voidPending: false }));
  assert.ok(canDrawAction('ENTERED', 'voidRequest', { voidPending: false }));
  assert.ok(!canDrawAction('OPEN', 'voidRequest', { voidPending: false }));
  assert.ok(canDrawAction('OPEN', 'void', { voidPending: false }));
  assert.ok(!canDrawAction('CLOSED', 'void', { voidPending: false }), '封盘后不许一个人直接作废 —— 那样双人确认就是个摆设');
  assert.ok(!canDrawAction('SETTLING', 'void', { voidPending: false }));
  assert.ok(!canDrawAction('SETTLED', 'void', { voidPending: false }));
});

test('② 权限与「要不要第二个人」逐个动作钉住', () => {
  const spec = (st: DrawStatus, action: string, voidPending = false) =>
    drawActions(st, { voidPending }).find((a) => a.action === action)!;
  assert.equal(spec('CLOSED', 'voidRequest').permission, 'lottery.manage');
  assert.equal(spec('CLOSED', 'voidConfirm', true).permission, 'lottery.review');
  assert.equal(spec('CLOSED', 'voidConfirm', true).secondPerson, 'notRequester');
  assert.equal(spec('CLOSED', 'voidReject', true).permission, 'lottery.review');
  assert.equal(spec('OPEN', 'void').permission, 'lottery.manage');
  assert.equal(spec('OPEN', 'void').secondPerson, 'none');
});

test('② 待确认申请的判定要连状态一起看(作废执行后三列留着,不许还标「待确认」)', () => {
  assert.ok(isVoidPending('CLOSED', 'op-1'));
  assert.ok(isVoidPending('ENTERED', 'op-1'));
  assert.ok(!isVoidPending('VOIDED', 'op-1'), '已作废的行只看字段的话会一直标着「作废待确认」');
  assert.ok(!isVoidPending('CLOSED', null));
});

// ── ③ 挂起期间禁审核 ────────────────────────────────────────────────────
test('③ 挂起期间「审核通过」被拒,且理由说得出是因为有作废申请', () => {
  const why = explainDrawAction('ENTERED', 'review', { voidPending: true });
  assert.ok(why, '有待确认作废申请时,审核必须被拒');
  assert.match(why!, /作废申请/, '拒绝理由要说清是因为什么 —— 「不能审核」四个字运营看不懂');
  assert.equal(explainDrawAction('ENTERED', 'review', { voidPending: false }), null, '没有申请时审核照常');
});

test('③ 服务层 reviewDraw 那道闸读的是这张表,不是自己写的 if(接线,纪律 ②⁗)', () => {
  const body = regionFrom(LOTTERY_CODE, 'export async function reviewDraw', 'export async function rejectDraw', '守卫③ reviewDraw');
  // 改锚(2026-09-20,T15):来源从 `LotteryDraw.voidRequestedBy` 那一列换成了**未结的审批单**,
  // 判据没变(「挂没挂着申请」只许有一份来源,而且要在锁行的那个事务里读)。
  assert.match(body, /hasPendingVoidRequest\(tenantId, drawId, tx\)/,
    'reviewDraw 要在**锁着期次行的那个事务里**问「这一期挂着作废申请吗」—— 另开一条连接读的是另一份快照,那正是锁行要消灭的缝');
  assert.match(body, /explainDrawAction\([^)]*'review'/, 'reviewDraw 必须用动作表判「此刻能不能审核」');
});

// ── ④ 双人确认:确认人 ≠ 发起人 ──────────────────────────────────────────
test('④ 批准后那一段仍然锁行复检期次状态(改锚:T15 起它叫 executeApprovedVoid,只有审批执行器调得到)', () => {
  const body = regionFrom(LOTTERY_CODE, 'export async function executeApprovedVoid', 'export async function voidDraw', '守卫④ executeApprovedVoid');
  assert.match(body, /FOR UPDATE/, '批准后执行必须锁期次行 —— 与审核天然串行靠的就是这把锁');
  assert.match(body, /explainDrawAction\([^)]*'voidConfirm'/, '复检「此刻还能不能作废」要问动作表,不在这里另写一份 if');
  assert.match(body, /throw new LotteryError\(chk\.msg\)/, '复检不过要抛 —— 引擎把这张单落成「失败」并把这句话原样发给提交人');
  assert.match(body, /previewSettlement/, '作废前要算「如果照常结算,庄家本期盈亏」并进审计');
});

test('④ 「不许自批」「撤回只有本人」「驳回不含提交人」**一份都不许抄进六合彩这一层**(纪律 ②⁷)', () => {
  // 改锚(2026-09-20,T15):原来这三件事由 `confirmVoid` / `withdrawVoidRequest` 里的
  // `voidRequestedBy === adminId` / `!== adminId` 判。并入之后判定只在引擎里
  // (`approvalGate` 的闸① · `cancelRequest` 的 `requestedBy: operatorId` · `rejectRequest` 的 `NOT: { requestedBy }`)。
  // **抄一份的形态是「开奖管理页那条路与审批待办页那条路判得不一样」,而两边代码单看都对。**
  for (const [fn, engine] of [
    ['requestDrawVoid', 'requireApproval('],
    ['withdrawDrawVoid', 'cancelRequest('],
    ['rejectDrawVoid', 'rejectRequest('],
    ['approveDrawVoid', 'approveRequest('],
  ] as const) {
    assert.match(VOID_APPROVAL, new RegExp(`${fn}[\\s\\S]{0,900}?${engine.replace('(', '\\(')}`),
      `${fn} 没有走引擎的 ${engine} —— 又在六合彩这一层自己判了一遍`);
  }
  // 反向:这一层不许出现「谁是提交人」的比较(那就是抄了一份)。
  assert.ok(!/requestedBy\s*[!=]==\s*/.test(VOID_APPROVAL),
    '六合彩这一层出现了「提交人 == / != 当前人」的比较 —— 不许自批 / 只有本人能撤回的判定只许有引擎那一份');
});

// ── ⑤ 抢占状态集合:单人档绝不能碰 CLOSED / ENTERED,任何档都不许碰 SETTLING ──────
test('⑤ 单人作废的原子抢占不含 CLOSED / ENTERED(否则双人确认绕得过去)', () => {
  const body = regionFrom(LOTTERY_CODE, 'const seizable: DrawStatus[]', 'const seizeCount = await prisma.$transaction', '守卫⑤ 抢占集合');
  const [afterClose, singlePerson] = body.split(':').slice(1);
  assert.match(afterClose, /'CLOSED'/, '双人确认那一档要能抢占已封盘的期次');
  assert.match(afterClose, /'ENTERED'/, '双人确认那一档要能抢占已录号的期次');
  assert.ok(!/'CLOSED'/.test(singlePerson), '单人档抢占集合里出现 CLOSED = 一个人就能作废已封盘的期次');
  assert.ok(!/'ENTERED'/.test(singlePerson), '单人档抢占集合里出现 ENTERED = 一个人就能作废已录号的期次');
});

test('⑤ 任何一档的抢占集合里都不许有 SETTLING(那一档正在派彩,抢过来就是双付)', () => {
  const body = regionFrom(LOTTERY_CODE, 'const seizable: DrawStatus[]', 'const seizeCount = await prisma.$transaction', '守卫⑤ SETTLING');
  assert.ok(!/'SETTLING'/.test(body), 'PRD §7 点名的最大风险:把「结算中」放进作废抢占 = 双付');
});

// ── ⑥ 原因必填,且原样发给玩家 ────────────────────────────────────────────
test('⑥ 作废原因:空白 / 全空格 / 超长都不算填了', () => {
  assert.equal(normalizeVoidReason(''), null);
  assert.equal(normalizeVoidReason('   '), null);
  assert.equal(normalizeVoidReason(undefined), null);
  assert.equal(normalizeVoidReason('x'.repeat(VOID_REASON_MAX + 1)), null);
  assert.equal(normalizeVoidReason('  官方延期  '), '官方延期');
});

test('⑥ 所有档位的作废都要填原因(单人档与双人档各一条)', () => {
  const single = regionFrom(LOTTERY_CODE, 'export async function voidDraw', 'const seizable', '守卫⑥ 单人档');
  assert.match(single, /normalizeVoidReason\(opts\.reason\)/, '单人作废也必须填原因(D-171)');
  // 改锚(T15):发起那一步搬进了审批引擎的接线层。判据一个字没动 —— 两档都要填原因(D-171)。
  const req = regionFrom(VOID_APPROVAL, 'export async function requestDrawVoid', 'export async function withdrawDrawVoid', '守卫⑥ 发起');
  assert.match(req, /normalizeVoidReason\(args\.reason\)/, '发起作废申请必须填原因');
});

test('⑥ 作废站内信带期号 · 原因原文 · 退回金额', () => {
  const m = voidPlayerNotice({ issue: '2026-090', reason: '官方公告本期延期开奖', refundCents: 4000n, currency: 'USD' });
  assert.match(m.title, /2026-090/);
  assert.match(m.body, /官方公告本期延期开奖/, '原因**原样**发给玩家(PO 定 Q-A1 = B)');
  assert.match(m.body, /\$40\.00/, '退回多少钱要写在信里');
});

// ── ⑦ 冲正站内信:按金额分档,净额为 0 那一档不许说「本金已退回」──────────────
test('⑦ 净额为 0(只押了和局)→「余额不受影响」,不许写「本金已退回」', () => {
  const m = reversePlayerNotice({ issue: 'T-1', betCents: 2000n, payoutCents: 2000n, netCents: 0n, currency: 'USD' });
  assert.match(m.body, /余额不受影响/, '这一次并没有钱动,不能让玩家以为有一笔钱进账');
  assert.ok(!/本金已退回|已全额退回/.test(m.body), '净额为 0 时说「本金已退回」是假话');
});

test('⑦ 方向不许写反:赢家被收回 → 余额减少 + 抵扣提醒;输家退本金 → 余额增加', () => {
  // `netCents` = **本金 − 派彩**,与账本那条分录同一个方向。这条断言写的是**业务事实**
  // (冲正撤销这一期:赢的人吐回来、输的人拿回本金),不是抄实现 —— 第一版实现与单测按同一个
  // 错误理解写成了「派彩 − 本金」,两边一起反,40 条守卫全绿,靠 E2E 对账本数字才照出来。
  const winner = reversePlayerNotice({ issue: 'T-1', betCents: 1000n, payoutCents: 48995n, netCents: 1000n - 48995n, currency: 'USD' });
  assert.match(winner.body, /余额减少 \$479\.95/, '原来赢了 $479.95 的人,冲正后要吐回来');
  assert.match(winner.body, /充值会先抵扣/, '余额可能变负,这句话必须有 —— 否则玩家下次充值会以为钱少了');
  const loser = reversePlayerNotice({ issue: 'T-1', betCents: 1000n, payoutCents: 0n, netCents: 1000n - 0n, currency: 'USD' });
  assert.match(loser.body, /余额增加 \$10\.00/, '原来输掉的本金退回来 = 余额增加');
  assert.ok(!/充值会先抵扣/.test(loser.body), '余额增加的人不该收到抵扣提醒');
});

test('⑦ 三个金额都在信里,且和局退回的本金算在派彩里(说明白)', () => {
  const m = reversePlayerNotice({ issue: 'T-1', betCents: 3000n, payoutCents: 1000n, netCents: -2000n, currency: 'USD' });
  assert.match(m.body, /投注 \$30\.00/);
  assert.match(m.body, /派彩 \$10\.00/);
  assert.match(m.body, /含和局退回的本金/);
});

/**
 * ⑦′ **三档措辞逐档各一条**(2026-09-12 包 A 验收 F-4)。
 *
 * 起因:净额为 0 那一档拼出来的正文把「已整期冲正」说了两遍 ——
 * 「第 X 期已整期冲正(开奖结果有误)。…均已撤销,**本期已整期冲正**,您的余额不受影响。」
 * 上面 ⑦ 的三条钉的是**判据**(不许说「本金已退回」· 方向不许写反 · 三个金额都在信里),
 * 它们都用 `match`,一句多余的重复句照样穿得过去。这里改钉**整条正文逐字**:
 * 三档各一条(纪律 ②⁷ —— 合成一条的话,改坏其中一档仍可能被另外两档掩盖),
 * 任何一个字变了都会红,改文案的人必须回到这里确认新说法是有意的。
 *
 * ⚠️ 上面那条「净额为 0 不许写『本金已退回』」是 T02 用一次真缺陷换来的判据,**不许删** ——
 * 这三条是加法,不替代它。
 */
const reverseBody = (bet: bigint, payout: bigint, net: bigint) =>
  reversePlayerNotice({ issue: 'T-1', betCents: bet, payoutCents: payout, netCents: net, currency: 'USD' }).body;

test('⑦′a 净额为 0(只押了和局):正文逐字 —— 而且「已整期冲正」只许出现一次', () => {
  const body = reverseBody(2000n, 2000n, 0n);
  assert.equal(body,
    '第 T-1 期已整期冲正(开奖结果有误)。本期您的投注 $20.00、派彩 $20.00(含和局退回的本金)均已撤销,您的余额不受影响。详情见六合彩页的「我的投注」。');
  assert.equal((body.match(/已整期冲正/g) ?? []).length, 1,
    '「已整期冲正」在同一条信里说了不止一次 —— 开头那句已经说过了(F-4 就是这么来的)');
});

test('⑦′b 净额 > 0(原来输掉的本金退回来):正文逐字', () => {
  assert.equal(reverseBody(1000n, 0n, 1000n),
    '第 T-1 期已整期冲正(开奖结果有误)。本期您的投注 $10.00、派彩 $0.00(含和局退回的本金)均已撤销,余额增加 $10.00。详情见六合彩页的「我的投注」。');
});

test('⑦′c 净额 < 0(原来赢的派彩被收回):正文逐字 —— 含那句抵扣提醒', () => {
  assert.equal(reverseBody(1000n, 48995n, 1000n - 48995n),
    '第 T-1 期已整期冲正(开奖结果有误)。本期您的投注 $10.00、派彩 $489.95(含和局退回的本金)均已撤销,余额减少 $479.95。如余额变为负数,之后的充值会先抵扣。详情见六合彩页的「我的投注」。');
});

// ⚠️ 原「⑦ 冲正真的给每个参与的玩家发了信(接线)」一条已随 `reverseSettledDraw` 一并删除
// (2026-09-22,「六合彩冲正」功能下线)。`reversePlayerNotice` 本身(上面 ⑦ / ⑦′ 的纯函数用例)
// 仍保留,理由见 `src/lib/lotteryDrawActions.ts` 该函数头部的说明。

// ── ⑧ 三个消费方读同一张表:逐处各一条 ───────────────────────────────────

/**
 * 「按期次状态决定某个动作可不可用」**只许有动作表一份来源** —— 这一条现在是**枚举式**的。
 *
 * ⚠️ 2026-09-12 包 A 关卡验收 F-1:⑧a / ⑧b 原来写的是 `assert.match(页面, /canDrawAction\(/)`。
 * 它保证「还在调那张表」,**不保证没有别的来源**:验收会话保留全部原调用、只**另加**一份自己写的
 * 状态判定(还故意含明令禁止的 SETTLING 档),4786 条全绿。**删一处会红,加一处照样绿** ——
 * 加法正是 `match` 这类断言的盲区。这是同一形态第二次(第一次是 T05 的 ⑬「两项都从同一个读口取数」,
 * 修法也是枚举式),按本仓库「同一形态第二次出现就升级成机器判据」的规矩,这次装上。
 *
 * 判据:两页里**每一处**出现期次状态字面量的代码行,都必须在下面的登记表里,逐条写清它是什么。
 * 新增一份判定 = 多出一行 = 红,报错把那一行原文打出来(纪律 ②ᵉ:红得对不对要看得出来)。
 * 状态名单**不从页面里取**,取自动作表模块的 `STATUS_LABEL`(守卫与被验对象不共用一套取数)。
 *
 * ⚠️ 维护成本是**有意的**:改这两页里任何一行带状态字面量的代码,都要回来说明它属于哪一类。
 * 三不许(纪律 ②ᵈ):不许改判定让它绿、不许加豁免让它绿、不许改被扫内容的措辞让它绿。
 */
const STATE_LIT = new RegExp(`'(${Object.keys(STATUS_LABEL).join('|')})'`);
const stateLines = (src: string) => code(src).split('\n')
  .map((l) => l.trim().replace(/\s+/g, ' '))
  .filter((l) => STATE_LIT.test(l));

/** 登记表:[这一行的原文, 它是什么 / 为什么不是第二份动作判定]。 */
type Census = [line: string, why: string][];

const censusTest = (label: string, src: string, registry: Census) => {
  const actual = stateLines(src);
  // 前置断言:扫描面塌了(读错文件 / 注释过滤吃掉全部)时不许空转成绿。
  assert.ok(actual.length >= 5, `${label}只扫到 ${actual.length} 行状态字面量 —— 扫描面塌了,这条守卫已失去目标`);
  for (const [line, why] of registry) {
    assert.ok(why.length >= 8, `${label}的登记表里「${line}」没写清理由 —— 空理由等于没登记`);
  }
  const want = registry.map((r) => r[0]);
  const extra = actual.filter((l) => !want.includes(l));
  const missing = want.filter((l) => !actual.includes(l));
  assert.deepEqual(actual, want,
    `${label}里「按状态判定」的来源与登记表对不上。`
    + (extra.length ? ` 多出 ${extra.length} 处**未登记的来源**:${extra.join(' ⏎ ')}。` : '')
    + (missing.length ? ` 登记表里这 ${missing.length} 处已不在页面上(改了就回来更新登记):${missing.join(' ⏎ ')}。` : '')
    + ' 每一处都要回答:它是不是「按状态决定某个动作可不可用」?是的话必须问 `drawActions` 那张表,'
    + '不许在页面里再写一份状态判定(哪怕今天两边结果一致)。');
};

test('⑧a 期次管理页:动作可用性只有动作表一份来源(枚举式 —— 加一处第二来源也要红)', () => {
  assert.match(code(DRAWS_PAGE), /canDrawAction\(/, '期次管理页的按钮显隐必须问那张表,不许自己写状态 if');
  assert.match(code(DRAWS_PAGE), /isVoidPending\(/, '「作废待确认」的判定也走同一份');
  censusTest('期次管理页', DRAWS_PAGE, [
    ["if (st === 'SETTLING') {",
      '操作列的占位文案分档(结算中),不决定任何动作能不能做 —— 按钮显隐在上面由 canDrawAction 决定'],
    // 2026-09-24:补一句「开盘前作废的已让出期号、可重建」(PRD lottery-draw-reschedule §3.4)——仍只是占位文案。
    ["if (st === 'VOIDED') return '本期已作废,投注本金已全额退回玩家 —— 终态,没有后续操作。开盘前作废的期次已让出期号,可用同一期号重建。';",
      '同上:终态的占位文案'],
    ["if (st === 'REVERSED') return '本期已整期冲正,投注与派彩都已撤销 —— 终态,没有后续操作。';",
      '同上:终态的占位文案(REVERSED 枚举值仍保留,存量已冲正的历史期次还是这个状态)'],
    // 「整期冲正」入口下线后(2026-09-22)SETTLED 也不再有任何人工动作,补一句终态占位文案。
    ["if (st === 'SETTLED') return '本期已开奖 —— 终态,没有后续操作。';",
      '同上:终态的占位文案'],
    // T13c 起这句 toast 交给共用的保存结果提示(放松的赔率可能被转成审批单,那时要说「等谁批」);
    // 登记的原文跟着改,**判据一个字没动**:它说的仍然是结果,不决定任何动作能不能做。
    ["notifyTenantSave(j.data, j.data.status === 'OPEN' ? '已开盘,玩家可投注' : '赔率已确认;当前有在售期次,本期排队等候自动开盘', reload, message);",
      '开盘之后的 toast 说的是**结果**(立刻开卖 还是 排队),动作已经做完了'],
    // T09 给这一列补了 width(列宽规范),判定本身一个字没动。
    ["{ title: '开盘时间', dataIndex: 'openAt', width: DRAW_COL.openAt, render: (v, d) => d.status === 'SCHEDULED' || d.status === 'DRAFT' ? (v ? T.cell(v) : '上期封盘后') : '—' },",
      '「开盘时间」这一格显示什么 —— 列渲染,不是动作可用性'],
    ["{d.status === 'DRAFT' ? '确认赔率并开盘' : '改赔率 / 重新开盘'}",
      '按钮上的**字**(草稿期说「确认赔率并开盘」);按钮给不给由 can(\'publish\') 决定,就在这一行上面'],
  ]);
});

test('⑧b 点不动的按钮必须说得出为什么(disabled 元素不触发 hover,裸 Tooltip 弹不出来)', () => {
  // 2026-09-12 实机撞到:`<Tooltip><Button disabled/></Tooltip>` 的提示**根本不弹**,
  // 页面看起来一模一样,只是运营不知道为什么点不动。修法是外层 span 承接 hover +
  // 按钮 pointerEvents:'none'。这条钉住两处置灰按钮都走那个组件,别改回裸 Tooltip。
  const c = code(REVIEW_PAGE);
  assert.match(c, /function DisabledWithReason/, '置灰 + 原因收成一个组件,两处共用');
  assert.match(c, /pointerEvents: 'none'/, '少了它,hover 落在按钮上就被吞掉,提示不弹');
  const blocked = c.split('DisabledWithReason').length - 1;
  assert.ok(blocked >= 5, `两处置灰(审核 / 确认作废)都要走它,实测出现 ${blocked} 次`);
  assert.ok(!/<Tooltip[^>]*>\s*<Button[^>]*disabled/.test(c), '裸 Tooltip 包 disabled Button 的提示弹不出来');
});

test('⑫ 表单弹窗的 validateFields 必须 catch(校验不过是 reject,不接就是一条 console 报错)', () => {
  // 2026-09-12 实机数出来的:原因没填就点提交,每按一次控制台多一条 `Uncaught (in promise)`。
  // 红字提示本来就显示了,静默返回即可。「零 console 报错」是收尾判据,常驻噪音会把真报错埋掉。
  for (const [label, src] of [['期次管理页', DRAWS_PAGE], ['开奖管理页', REVIEW_PAGE]] as const) {
    const c = code(src);
    const bare = c.match(/await \w+\.validateFields\(\)(?!\s*\.catch)/g) ?? [];
    assert.equal(bare.length, 0, `${label}还有 ${bare.length} 处 validateFields 没接 catch`);
    assert.match(c, /validateFields\(\)\.catch/, `${label}至少有一处按这个写法`);
  }
});

test('⑧b 开奖管理页:动作可用性只有动作表一份来源(枚举式 + 一处**有意**的例外)', () => {
  assert.match(code(REVIEW_PAGE), /canDrawAction\(/, '开奖管理页的按钮显隐必须问那张表');
  assert.match(code(REVIEW_PAGE), /explainDrawAction\([^)]*'review'/, '「审核」置灰时要从表里取那句为什么');
  censusTest('开奖管理页', REVIEW_PAGE, [
    ["const settling = draws.some((d) => d.status === 'SETTLING');",
      '要不要开 5 秒轮询 —— 判的是「页面上有没有正在结算的行」,不是某个动作能不能做'],
    ["const now = draws.filter((d) => d.status === 'SETTLING').map((d) => d.id);",
      '「刚才那一行结算完了」的 toast 靠它比对前后两次,同样不是动作判定'],
    ["const pending = draws.filter((d) => d.status === 'CLOSED' || d.status === 'ENTERED' || d.status === 'SETTLING');",
      '这张待办表**装哪些行**(T03 把 SETTLING 也留在表里,免得那一行凭空消失)—— 是列表筛选'],
    // T09 给这一列补了 width(列宽规范),判定本身一个字没动。
    ["{ title: '审核', width: REVIEW_COL.reviewers, render: (_, d) => d.status === 'ENTERED' ? `${d.reviewers.length}/${d.reviewersRequired}` : '—' },",
      '「审核」那一列显示 N/M 还是「—」—— 列渲染'],
    ["if (st === 'SETTLING') {",
      '操作列的占位(结算中这一行一个按钮都没有,但不留空格子)—— 动作表对 SETTLING 返回空集,这里只负责说为什么'],
    // ⚠️ **有意的例外,别把它当缺陷改掉**(2026-09-12 包 A 验收核过,并喂数据确认两者今天一致)。
    // 「审核」按钮的**显隐**用 `st === 'ENTERED' && canReview`,**置灰**才走 `explainDrawAction`:
    // 直接用动作表判显隐的话,挂着作废申请时按钮会**整个消失**,而 admin-design 要求
    // 「点不动的按钮要说得出为什么」—— 消失的按钮什么也说不出来,运营只会以为页面坏了。
    // 所以这一处是「显隐用状态、置灰用表」,两者今天一致(ENTERED 且有挂起申请 → 显示但置灰)。
    ["{st === 'ENTERED' && canReview && (",
      '**有意的例外**:审核按钮的显隐用状态(让它留在原位被置灰),置灰的原因仍从动作表取 —— '
      + '用动作表判显隐会让按钮在挂起作废申请时整个消失,那就说不出为什么了'],
  ]);
});

/**
 * ⑧′ **「结算中」那一行不许是空格子** —— 两页**各钉一条**(2026-09-12 包 A 验收 F-2)。
 *
 * 起因:同一条规矩做了一处、漏了一处。开奖管理页对 SETTLING 渲染了「—」+ tooltip,
 * 期次管理页那一行实测**一个元素都没有**(其余状态 3 / 2 / 1 个按钮)——
 * 一格里元素的数量随数据变是「整页看着乱」的头号根因(admin-design),而空着的操作格
 * 看起来像「按钮没加载出来」,运营会去刷新。
 *
 * ⚠️ **不合并成「至少有一页有占位」**(纪律 ②⁷):合并之后删掉其中一页的占位照样绿,
 * 而那正是这次的缺陷形态 —— 缺的那一页的运营永远看着一个空格子。
 */
test("⑧′a 开奖管理页:「结算中」那一行渲染占位「—」+ 说得出为什么", () => {
  // 2026-09-18(T10):提示文案按部署形态分两种,搬进纯层 `tenantCronSpec.settlingHint`(⑧″ 两种形态各自真跑)。
  // 这里原来钉的是「tooltip 的字面量以『结算中:』开头」—— 字面量搬走了,守的事没变:占位有 tooltip、说得出为什么。
  const seg = regionFrom(code(REVIEW_PAGE), "if (st === 'SETTLING') {", '</Tooltip>', '⑧′a 开奖管理页 SETTLING 占位');
  assert.match(seg, /<Tooltip title=\{settlingHint\(selfHosted\)\}>/, '占位没有 tooltip —— 空着的格子要说得出为什么没有按钮');
  for (const selfHosted of [true, false]) {
    assert.match(settlingHint(selfHosted), /^结算中:.*没有人工操作/, `提示(selfHosted=${selfHosted})没说清为什么没有按钮`);
  }
  assert.match(seg, /<Text type="secondary">—<\/Text>/, '「结算中」那一行又变回空格子了');
});

test("⑧′b 期次管理页:一个按钮都没有的行同样渲染占位「—」,不返回 null", () => {
  const c = code(DRAWS_PAGE);
  assert.match(c, /: <Tooltip title=\{noActionHint\(st\)\}><Text type="secondary">—<\/Text><\/Tooltip>;/,
    '操作列在没有按钮时又返回 null 了 —— 那是一个空格子(开奖管理页对同一状态是有占位的)');
  assert.doesNotMatch(c, /items\.length \? <Space wrap>\{items\}<\/Space> : null/, '收尾又改回 `: null` 了');
  const hint = regionFrom(c, 'function noActionHint', '\n}', '⑧′b 期次管理页的占位文案');
  assert.match(hint, /st === 'SETTLING'/, '占位文案没给「结算中」单独一档 —— 那是这一页最常见的一行');
  for (const st of ['VOIDED', 'REVERSED'] as const) {
    assert.match(hint, new RegExp(`st === '${st}'`), `终态「${st}」也会走到这里(它同样一个按钮都没有),要说得出为什么`);
  }
});

/**
 * ⑧″ 「结算中」那格的提示按部署形态说对(2026-09-18 按 D-307 / D-308 **重写前提**,纪律 ②ᵈ)。
 *
 * 原判定(2026-09-12 包 A 验收 F-3):「那句话不许指向『服务状况』页 —— 六合彩结算滞留那盏灯在平台侧,
 * 租户运营进不去、也看不到它」,并要求必须写「平台侧会收到告警」+「联系平台运维」。
 * **两个前提都不成立了**:
 * · D-307(推翻 D-220 ①):租户服务状况页现在看得到六合彩那一行 —— 实例里是全量表,中心托管下是本租户那一行;
 * · D-308(PO 定平台不看这几档):中心托管下「积压」平台一个信号都没有 —— 再说「平台侧会收到告警」是假话。
 * 另外实例里**没有平台**(`scripts/instance-setup.mjs` 只建租户超管),「联系平台运维」在那里指向一个不存在的人。
 *
 * 新判定钉三件事,两种形态**各自**真跑一遍(纪律 ②⁷:合成一条的话改坏其中一种照样绿):
 * ① 实例:不出现「平台」,指向服务状况页那一行,给一个他做得到的动作(排查本实例的 worker);
 * ② 中心托管:不再说「平台侧会收到告警」,指向**本租户**服务状况页的六合彩那一行,仍给「联系平台运维」这个动作;
 * ③ 接线:页面的 tooltip 真的调这个函数,且 `selfHosted` 由服务端页面按部署形态判好传进来。
 * 「不指方位」那条判据(方位随屏宽变)不变,两种形态都查。
 */
const SETTLING_ROW = '「六合彩封盘与开奖」';
test('⑧″ 实例形态:「结算中」提示不出现「平台」,指向服务状况页那一行,并给一个他做得到的动作', () => {
  const t = settlingHint(true);
  assert.doesNotMatch(t, /平台/, `实例里说了「平台」—— 实例里没有平台,这句话指向一个不存在的人:${t}`);
  assert.match(t, /服务状况/, '没指向服务状况页 —— D-307 起实例租户在那里看得到全部定时任务');
  assert.ok(t.includes(SETTLING_ROW), `没点名是哪一行(${SETTLING_ROW})`);
  assert.match(t, /worker/, '没给一个他做得到的动作 —— 实例里结算进程就是他自己的 worker');
  assert.doesNotMatch(t, /左上角|右上角|左边|右边|下方|上方/, '说入口的名字,别指方位');
});

test('⑧″ 中心托管:「结算中」提示不再说「平台侧会收到告警」,指向本租户服务状况页的六合彩那一行', () => {
  const t = settlingHint(false);
  assert.doesNotMatch(t, /平台侧会收到告警/, `还在说「平台侧会收到告警」—— D-308 起积压那一档平台收不到,这句是假话:${t}`);
  assert.match(t, /本租户「服务状况」页/, '没指向本租户的服务状况页 —— D-307 起那一行租户看得到了');
  assert.ok(t.includes(SETTLING_ROW), `没点名是哪一行(${SETTLING_ROW})`);
  assert.match(t, /联系平台运维/, '要给租户一个他做得到的动作 —— 中心托管下结算进程由平台运行');
  assert.doesNotMatch(t, /左上角|右上角|左边|右边|下方|上方/, '说入口的名字,别指方位');
});

test('⑧″ 接线:开奖管理页的 tooltip 调 settlingHint(selfHosted),selfHosted 由服务端页面按部署形态传入', () => {
  const seg = regionFrom(code(REVIEW_PAGE), "if (st === 'SETTLING') {", '</Tooltip>', '⑧″ 开奖管理页 SETTLING 占位');
  assert.match(seg, /<Tooltip title=\{settlingHint\(selfHosted\)\}>/, '「结算中」那格没走 settlingHint —— 又把一句话写死在组件里了,两种形态只有一种说得对');
  const page = code(read('src/app/admin/lottery/page.tsx'));
  assert.match(page, /selfHosted=\{isInstanceMode\(\)\}/, '服务端页面没把部署形态传下去 —— 浏览器读不到 DEPLOYMENT_MODE,判出来的一定是错的');
});

test('⑧c 服务层每个作废入口都问动作表(四步 + 两档作废,逐处各一条)', () => {
  const req = regionFrom(VOID_APPROVAL, 'export async function requestDrawVoid', 'export async function withdrawDrawVoid', '守卫⑧c 发起');
  assert.match(req, /explainDrawAction\([^)]*'voidRequest'/);
  // 撤回 / 驳回 / 批准三步共用 `needPending`,它按动作名问同一张表(各自传自己那个动作)。
  const need = regionFrom(VOID_APPROVAL, 'async function needPending', 'export async function requestDrawVoid', '守卫⑧c 三步共用');
  assert.match(need, /explainDrawAction\(draw\.status as DrawStatus, action/, '撤回 / 驳回 / 批准的前置判断也要问那张表');
  for (const a of ['voidWithdraw', 'voidReject', 'voidConfirm'] as const) {
    assert.match(VOID_APPROVAL, new RegExp(`'${a}'`), `${a} 没有被任何一步传给动作表 —— 那一步的前置判断落空了`);
  }
  const vd = regionFrom(LOTTERY_CODE, 'export async function voidDraw', 'const seizable', '守卫⑧c 作废');
  assert.match(vd, /explainDrawAction\(/, '两档作废都要走同一份前置判断');
});

test('⑧d 降级文案从动作表生成(把文案写死回去 → 红)', () => {
  assert.match(code(CRON), /staleClosedRemedy\(\)/, 'lottery-tick 的补救文案必须从表生成');
  const tick = regionFrom(code(CRON), "'lottery-tick':", '},', '守卫⑧d lottery-tick');
  assert.ok(
    !/录号或作废|后台录号/.test(tick),
    '把「需要人去后台录号或作废」写死回去了 —— 这句话正是因为写死才在作废按钮被删后指了很久不存在的出口',
  );
});

test('⑧d 生成出来的补救文案说得出两个入口的名字(不指方位)', () => {
  const r = staleClosedRemedy();
  assert.match(r, /开奖管理/, '录号在哪一页要说出来');
  assert.match(r, /期次管理/, '发起作废在哪一页要说出来');
  assert.match(r, /申请作废/);
  assert.match(r, /另一名审核人确认/, '说清它要第二个人,免得运营点了以为没生效');
});

// ── ⑨ 接口:四个动作各一条(合并的话删掉任一个照样绿)──────────────────────
// 改锚(2026-09-20,T15):四个动作还在,但**审计的落点分两类** ——
// 发起 / 撤回 / 驳回三步的六合彩侧留痕仍在路由里;**作废本身那条 `lottery.void` 由服务层写在退款抢占事务里**
// (路由再写一条就是「业务已提交、审计可能落不下」的老形态,`auditSameTx` 反向钉着它不许回来)。
for (const [action, audit, perm, fn] of [
  ['voidRequest', 'lottery.void.request', 'lottery.manage', 'requestDrawVoid'],
  ['voidWithdraw', 'lottery.void.withdraw', 'lottery.manage', 'withdrawDrawVoid'],
  ['voidReject', 'lottery.void.reject', 'lottery.review', 'rejectDrawVoid'],
  ['voidConfirm', null, 'lottery.review', 'approveDrawVoid'],
] as const) {
  test(`⑨ 接口有「${action}」这个动作,调 ${fn},要 ${perm}`, () => {
    const c = code(ROUTE);
    assert.match(c, new RegExp(`'${action}'`), `action 枚举里缺 ${action}`);
    assert.match(c, new RegExp(`action === '${action}'`), `${action} 没有落到任何处理分支上`);
    assert.match(c, new RegExp(`\\b${fn}\\(`), `${action} 没有走审批引擎的 ${fn} —— 又在路由里自己判了一遍`);
    if (audit) {
      assert.match(c, new RegExp(`action: '${audit}'`), `${action} 没写审计 —— 「谁发起的、被谁驳回过」这段历史只在审计里`);
    }
    if (perm === 'lottery.review') {
      const need = regionFrom(c, 'const need =', 'if (!hasPermission', '守卫⑨ 权限映射');
      assert.match(need, new RegExp(`action === '${action}'`), `${action} 要 lottery.review,权限映射里没写就会落到 lottery.manage 上`);
    }
  });
}

test('⑨ 作废那条审计带「如果照常结算,庄家本期盈亏」与 afterClose 标记(改锚:由执行器经服务层写)', () => {
  // 盈亏是在**作废之前**算的(作废把注单置 VOIDED 之后就算不出来了),由 `executeApprovedVoid`
  // 算好交给 `voidDraw` 一起写进那条审计。双人确认挡不住租户自己,能做的是留痕、可见。
  const exec = regionFrom(LOTTERY_CODE, 'export async function executeApprovedVoid', 'export async function voidDraw', '守卫⑨ 作废审计的来源');
  assert.match(exec, /profitIfSettledCents/, '作废那一刻的盈亏必须记下来');
  assert.match(exec, /requestedBy: opts\.requestedBy/, '审计要说得出是谁发起的');
  const vd = regionFrom(LOTTERY_CODE, 'export async function voidDraw', 'export async function runLotteryTick', '守卫⑨ 作废审计');
  assert.match(vd, /afterClose: opts\.afterClose === true/, '平台报表要按这个标记数「封盘后作废频次」(T20)');
  assert.match(vd, /notified, notifyFailed/, '发信失败人数不留痕的话,静默失败就没有任何信号(走事务外那条 .note)');
});

test('⑨ 封盘后那一档的账本分录带 afterClose 标记(平台按它计数)', () => {
  const body = regionFrom(LOTTERY_CODE, 'export async function voidDraw', 'let notified = 0', '守卫⑨ 分录标记');
  assert.match(body, /afterClose: true/);
  assert.match(body, /opts\.afterClose \?/, '投注中及之前的作废是正常运营动作,不该被计进风险指标');
});

// ── ⑩ 中奖信指向玩家看得到的入口 ──────────────────────────────────────────
// 目标文件改过一次(2026-09-18 战役「六合彩结算吞吐」T06b):中奖信从 `lottery.ts` 的收尾直调搬进了
// 结算后效果的纯层 `lotteryPostSettleSpec.ts`(`winNotice`),`lottery.ts` 里已经没有中奖信了。
// 原来这条断言钉的是「lottery.ts 里用了 PLAYER_BETS_ENTRY」—— 那是中奖信**当时所在的文件**,不是要守的事;
// 要守的是「中奖信用的是那一处入口名」,所以跟着中奖信搬到它现在住的文件。
test('⑩ 中奖信写「我的投注」,不再写后台菜单名「六合彩注单」', () => {
  const WIN_SPEC = read('src/lib/lotteryPostSettleSpec.ts');
  assert.ok(!/六合彩注单/.test(LOTTERY), '「六合彩注单」是后台菜单名,玩家端根本没有这个东西');
  assert.ok(!/六合彩注单/.test(WIN_SPEC), '「六合彩注单」是后台菜单名,玩家端根本没有这个东西');
  const winBody = code(regionFrom(WIN_SPEC, 'export function winNotice(', '\n}\n', '守卫⑩ 中奖信'));
  assert.match(winBody, /PLAYER_BETS_ENTRY/, '入口名收在一处,作废 / 冲正 / 中奖三封信共用');
});

// ── ⑪ 三列已停止读写(T15;列本身留着,删列进 roadmap)─────────────────────────
/**
 * **退休一条(2026-09-20,T15,退休条款 ①:它断的那个东西已不存在)**:
 * 这里原来是「⑪ schema 里有那三列(过渡断言在 = 三列必须已经写进 schema)」,钉的是
 * `readDrawVoidCols` 这个**过渡 helper**(2026-09-11 T02 留下的,注释写着「落库并 generate 之后整体删掉」)。
 * T15 把作废并入审批引擎,三列停止读写,那三个 helper 已整体删除 —— 它守的那个东西没有了。
 *
 * 换上来的是**方向相反**的一条:三列**不许再被读写**。
 * 列本身还在 schema 里(删列进 `docs/roadmap.md` 任务池),所以这条只能钉代码侧。
 *
 * 判据分两半,因为这三个名字在仓库里的处境不一样:
 *  · `voidRequestedBy` / `voidRequestedAt` —— `src/` 的代码行里**一次都不许出现**;
 *  · `voidReason` —— 它还是**账本 metadata 的一个键**(`postJournal` 那一条,记账形状不许动),
 *    所以按**枚举式**钉:那一处的原文写在下面,多一处、少一处、改一个字都会红。
 *    写成「允许出现在 lottery.ts 里」的话,下一个人再拿它去读那一列不会有任何东西响。
 */
const SRC_FILES = (() => {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(join(ROOT, dir))) {
      const rel = `${dir}/${f}`;
      if (statSync(join(ROOT, rel)).isDirectory()) walk(rel);
      else if (/\.tsx?$/.test(rel)) out.push(rel);
    }
  };
  walk('src');
  return out;
})();

test('⑪ 前置:源码扫描面没塌(扫到的 src 文件数不该是个位数)', () => {
  assert.ok(SRC_FILES.length >= 200, `只扫到 ${SRC_FILES.length} 个 src 文件 —— 扫描面塌了,下面两条在空转`);
  assert.ok(SRC_FILES.includes('src/lib/lottery.ts'), '扫描面里没有 lottery.ts —— 按错了文件集合');
});

for (const col of ['voidRequestedBy', 'voidRequestedAt'] as const) {
  test(`⑪ \`${col}\` 在 src 的代码行里零引用(T15 起三列停止读写)`, () => {
    const hits: string[] = [];
    for (const f of SRC_FILES) {
      for (const line of code(read(f)).split('\n')) {
        if (line.includes(col)) hits.push(`${f}: ${line.trim().slice(0, 120)}`);
      }
    }
    assert.deepEqual(hits, [],
      `${col} 又被读 / 写了 —— 作废申请的唯一来源是未结的 \`lottery.void\` 审批单;`
      + `这三列已停止读写(删列进 roadmap),再读它会读到一堆永远为 null 的行:\n${hits.join('\n')}`);
  });
}

test('⑪ `voidReason` 在 src 的代码行里只剩账本 metadata 那一处(枚举式,记账形状顺带钉住)', () => {
  const hits: string[] = [];
  for (const f of SRC_FILES) {
    for (const line of code(read(f)).split('\n')) {
      if (line.includes('voidReason')) hits.push(`${f}|${line.trim().replace(/\s+/g, ' ')}`);
    }
  }
  assert.deepEqual(hits, [
    "src/lib/lottery.ts|metadata: { reason: 'lottery_void', drawId, issue: draw.issue, voidReason: reason, ...(opts.afterClose ? { afterClose: true } : {}) },",
  ], '`voidReason` 只许作为**账本分录 metadata 的键**出现在作废那条 postJournal 上(记账形状不许动);'
    + '多出来的那一处要么是又去读那一列了,要么是改了记账形状');
});

test('⑪ 三列仍然留在 schema 里(本单只停止读写,**不删列** —— 删列进 roadmap)', () => {
  for (const col of ['voidRequestedBy', 'voidRequestedAt', 'voidReason']) {
    const model = regionFrom(SCHEMA, 'model LotteryDraw {', '\nmodel ', `守卫⑪ ${col}`);
    assert.match(model, new RegExp(`${col}\\s`), `LotteryDraw 少了 ${col} 这一列 —— 本单明确不删列`);
  }
});

// ── ⑫ 两页的动作提示用 App.useApp(D-179)───────────────────────────────
for (const [label, src] of [['期次管理页', DRAWS_PAGE], ['开奖管理页', REVIEW_PAGE], ['两页共用的取数 hook', read('src/app/admin/lottery/LotteryShared.tsx')]] as const) {
  test(`⑫ ${label}的提示走 App.useApp(),不用静态 message(D-179)`, () => {
    const c = code(src);
    assert.match(c, /App\.useApp\(\)/, '静态 message 在开发构建下每次动作打一条 antd 告警,把别人的真报错埋掉');
    assert.ok(!/from 'antd'[\s\S]{0,400}?\bmessage\b,/.test(c.split('\n').slice(0, 12).join('\n')), 'antd 的静态 message 不该再被 import');
  });
}


// ── ⑬ 并入通用审批引擎之后的三条新事实(T15,PRD §3.5 点名要补的三条)────────────
// 都**喂真实数据跑一遍**,不 grep 源码(纪律 ②ˣ:字符串还在,不代表它此刻指的是那件事)。
// 写在这份文件里,是因为「六合彩封盘后作废」的人会先打开它;更一般的固定开启口径在
// `test/approvalSpec.test.ts`,接线在 `test/lotteryVoidApproval.test.ts`。

test('⑬a 固定开启:**不读租户审批总开关** —— 关着也要另一个人批', () => {
  for (const enabled of [false, true]) {
    const cfg = parseApprovalConfig({ enabled, required: {} });
    assert.equal(needsApproval(cfg, 'lottery.void'), true,
      `审批总开关 ${enabled ? '开' : '关'} 时,封盘后作废不需要人批了 —— 一个人就能整期退款`);
    assert.ok(requiredFor(cfg, 'lottery.void') >= 1);
  }
  // 对照:别的动作在总开关关着时就是 0(固定开启是**例外**,不是把闸整个焊死)
  assert.equal(needsApproval(parseApprovalConfig({ enabled: false, required: {} }), 'user.adjust'), false);
});

test('⑬b 批准权限是 `lottery.review` —— 六合彩复核员进不了审批待办页,这一把是他唯一的钥匙', () => {
  assert.equal(approvePermissionOf('lottery.void'), 'lottery.review');
  assert.notEqual(approvePermissionOf('lottery.void'), 'approvals.review',
    '写成 `approvals.review` 的形态是:复核员在开奖管理页点「确认作废」被 403,而他正是唯一该批的人');
});

test('⑬c 发起人不能批自己的申请(引擎闸①,与并入之前那条「确认人 ≠ 发起人」同一件事)', () => {
  const base = { status: 'PENDING', requestedBy: 'op-A', approvedBy: [] as string[], requiredCount: 1 };
  const self = approvalGate({ ...base, approverId: 'op-A' });
  assert.equal(self.ok, false, '发起人批准了自己的作废申请 —— 双人确认的全部意义就在这一句上');
  assert.match((self as { ok: false; reason: string }).reason, /不能批准自己/);
  const other = approvalGate({ ...base, approverId: 'op-B' });
  assert.equal(other.ok, true, '别人批不了的话这一类就谁也批不了了');
  assert.equal((other as { ok: true; satisfied: boolean }).satisfied, true, '1 人批准即达标');
});
