import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 2026-07-29 收盘盘点抓出的两条**接线级**缺口的守卫。
// 两条的共同形态都是「代码写好了、页面也在,但生产上根本没跑/显示成了假绿灯」——
// 单测与 E2E 全绿也发现不了,只有去数生产库的行数才暴露。

const strip = (f: string) =>
  readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

test('月单拉取必须挂在定时任务上(此前零生产调用点 → 结算表恒 0 行)', () => {
  const s = strip('src/lib/cryptogameSettlement.ts');
  // 判据钉「sweepDailyStatements 函数体内调了月单」,不是「文件里出现过」——
  // 后者会被「定义了但没人调」骗过,而那正是修复前的原样。
  const body = s.slice(s.indexOf('export async function sweepDailyStatements'));
  assert.match(body, /sweepSettlementPeriods\(now\)/,
    'sweepDailyStatements 没调月单 —— ProviderSettlement 表会永远是空的,后台月度卡/应付额/状态标记全部点不到');
  assert.match(s, /export async function sweepSettlementPeriods/, '月单拉取函数没了');
  // 带上月:月初几天上月单仍在定型(对方 D+2 才冻结)
  assert.match(s, /prevPeriodOf\(today\)/, '只拉本月 —— 上月会永远停在最后一次拉取的中间态');
});

test('拉不到对方日单时不许标 CLEAN(绿灯骗人)', () => {
  const s = strip('src/lib/cryptogameSettlement.ts');
  const branch = s.slice(s.indexOf('if (!their)'), s.indexOf('if (!their)') + 900);
  assert.ok(!/'CLEAN'/.test(branch),
    '「拉不到对方单」分支里出现了 CLEAN —— 从未核对过的日子会在后台显示绿色「相符」');
  assert.match(branch, /UNCHECKED/, '缺 UNCHECKED 态');
  // 已经真核对过的结论要保住:只有 pulledAt 存在才沿用旧结论
  assert.match(branch, /existing\?\.pulledAt \? existing\.diffFlag : 'UNCHECKED'/,
    '沿用旧结论的判据不是「曾经真拉到过」—— 会把没拉到过的旧行也当成有效结论');
  assert.match(strip('prisma/schema.prisma'), /UNCHECKED/, 'schema 枚举缺 UNCHECKED');
  // 后台必须认得出新状态,否则枚举加了、页面渲染时取不到标签。
  // **钉落点不钉实现**(2026-07-31 批 5 修):原来钉的是结算页文件里那张本地色表的字面量,
  // 而色表已按规范并进共享注册表 `STATUS_TAGS` —— 一次完全正确的重构把守卫打红了。
  // 现在钉两件真正承重的事:① 注册表里有 UNCHECKED 且文案是「未核对」;
  // ② 它不是绿色(绿=相符,而"从未核对过"绝不能长得像核对通过);
  // ③ 结算页确实用共享标签渲染状态(不再自备色表)。
  const reg = strip('src/components/admin/index.tsx');
  assert.match(reg, /UNCHECKED:\s*\{[^}]*未核对/, '共享状态注册表里没有 UNCHECKED —— 运营看到的是空白或原始英文');
  assert.ok(!/UNCHECKED:\s*\{\s*color:\s*'green'/.test(reg), 'UNCHECKED 被画成绿色 —— 等于没修');
  const ui = strip('src/app/platform/provider-settlement/ProviderSettlementClient.tsx');
  assert.match(ui, /<StatusTag\s/, '结算页没用共享状态标签渲染 —— 状态色随时可能与别处漂移');
});

test('结算层 E2E 必须在回归聚合器里', () => {
  assert.match(strip('scripts/test-rewards.mjs'), /e2e-cryptogame-settlement\.ts/,
    '结算层 E2E 不在聚合器 —— 整层(日汇总/冻结恒定性/我方重算/月结/状态机)零自动回归');
});

// ── 2026-07-30:对账口径成为**双方书面标准**后补的守卫 ────────────────────────
// 游戏方 2026-07-30 书面确认:资金真相粒度是**钱包交易**,不是球单。
// 一次下注(balls∈{1,5})= **1 笔 BET 回调**(共用一个 `PKB-*`,金额 = betSize × balls)
// + N 条内部球单(仅用于落点/开奖,**不是扣款笔数**)。
// 自动对账主键 = `transactionId`,比对 = amount + type;
// **绝不拿「球单数」与「回调笔数」互相对冲** —— 二者本就因 1 BET : N 球单而不等。
// 实测过一次:同一批数据对方数 112 球单、我方数 32 笔回调,金额分文不差。
//
// 这条守卫防的是「哪天有人图省事加一句『笔数不等就报差异』」——
// 那会把每一天都标成差异,而真相是完全对平(**误报比漏报更贵**:运营会开始无视告警)。
test('对账判定必须按「交易号 + 金额 + 类型」,绝不按笔数', () => {
  const s = strip('src/lib/cryptogameRecon.ts');
  const fn = s.slice(s.indexOf('export async function reconcileTransactions'));
  assert.ok(fn.length > 200, '没扫到 reconcileTransactions —— 守卫会空转,先修守卫');

  // ① 主键必须是对方的 transactionId(不是时间/金额/顺序凑对)
  assert.match(fn, /oursBy\.get\(t\.transactionId\)/,
    '对账不再按 transactionId 取我方行 —— 主键换了,与游戏方 2026-07-30 确认的标准不符');

  // ② 差异判定必须真的比金额与类型
  assert.match(fn, /o\.amount !== theirCents/,
    '差异判定不再比金额 —— 金额错报会静默漏过');
  assert.match(fn, /typeOf\(o\.type\) !== t\.type/,
    '差异判定不再比类型 —— BET 与 WIN 记反了也会判相符');

  // ③ **负向**:两侧计数只许出现在报表字段里,不许参与判定。
  //    `theirsCount`/`oursCount` 是给人看的;一旦它们出现在比较里就是笔数对冲。
  const judging = fn.slice(0, fn.indexOf('const verifyLimit'));
  assert.doesNotMatch(judging, /(theirsCount|oursCount)\s*[!=<>]/,
    '出现了拿两侧笔数互相比较的判定 —— 游戏方明确要求不许用笔数对冲(1 BET : N 球单,笔数本就不等)');
  assert.doesNotMatch(judging, /\.length\s*!==\s*\w*\.length/,
    '出现了两个数组长度直接比较 —— 同上,笔数不是对账依据');
});

// ── 2026-07-30:「该定版却没定版」的判定 ──────────────────────────────────────
// 游戏方 2026-07-30 起改为**定时任务**在 `D+2 00:05`(UTC+8)为 D 日统一定版。
// 定版时刻从「谁查谁触发」变成「他们的定时任务」—— 那任务一旦坏掉,我方拉到的永远是
// **未定版的中间态**,而报表上它和「已定版且相符」长得一模一样(都是绿色)。
// 靠每小时重拉能自愈,但**运营此刻看到的绿灯是假的**;若一直坏着,该日会带着假绿灯
// 滑出 7 天回看窗口,从此零信号。
test('overdueUnfrozen:到了 D+2 仍未冻结才算逾期,边界当天算', async () => {
  const { overdueUnfrozen } = await import('../src/lib/cryptogameSettlement');
  const at = (s: string) => new Date(`${s}T04:00:00Z`); // UTC+8 的中午,避开日切歧义
  const row = (d: string, frozen: boolean, pulled = true) =>
    ({ settleDate: d, frozen, pulledAt: pulled ? new Date() : null });

  // 今天 07-30:07-28 及更早都该冻结了
  const rows = [row('2026-07-29', false), row('2026-07-28', false), row('2026-07-27', true), row('2026-07-26', false)];
  assert.deepEqual(overdueUnfrozen(rows, at('2026-07-30')), ['2026-07-26', '2026-07-28'],
    '逾期集不对 —— 07-29 仍在宽限窗口内不算逾期,07-27 已冻结不算');

  // **边界**:D+2 当天就该冻结(不是 D+3)。写成 `< cutoff` 会漏掉最该报的那天。
  assert.deepEqual(overdueUnfrozen([row('2026-07-28', false)], at('2026-07-30')), ['2026-07-28'],
    'D+2 当天未冻结没被判逾期 —— 边界写成开区间了');
  assert.deepEqual(overdueUnfrozen([row('2026-07-29', false)], at('2026-07-30')), [],
    'D+1 仍在宽限窗口内却被判逾期 —— 会天天误报');

  // 从没拉到过的日子**不算逾期**:它归 UNCHECKED 管,两条信号别互相盖住
  assert.deepEqual(overdueUnfrozen([row('2026-07-20', false, false)], at('2026-07-30')), [],
    '从未拉到的日子被算进逾期 —— 那是「未核对」,不是「对方没定版」');
});

test('结算报表:未定版的日子不许和「已定版且相符」同样显示', () => {
  const s = readFileSync('src/app/platform/provider-settlement/ProviderSettlementClient.tsx', 'utf8');
  assert.match(s, /暂定 · 对方未定版/, '未定版的行没有单独标记 —— 又变回绿灯骗人');
  assert.match(s, /if \(!r\.pulledAt \|\| r\.frozen\) return tag;/,
    '核对列不再按「拉到了但未冻结」分支渲染 —— 判据被改掉了');
  // 「该定版却没定版」必须仍有独立的顶部告警。
  // ⚠️ 2026-08-24 改写:原来钉的是**旧写法的形状**(`overdueUnfrozen?.length &&`
  // 出现在 `{hasDiff && (` 之前)。那一版把告警区改成「条件数组 + 统一渲染」之后,
  // 守卫红了 —— 而它要守的事实(两条各自独立判断、不许互相吞掉)**并没有被破坏**。
  // **钉写法就会这样:换个等价实现就红,而真出问题时未必红。** 所以改成钉事实:
  // 两个条件各自独立出现,且中间没有把一个套进另一个的嵌套。
  assert.match(s, /overdueUnfrozen\?\.length/, '「该定版却没定版」的判定没了');
  assert.match(s, /hasDiff/, '「有差异」的判定没了');
  // 独立性:**逾期那一条的判定里不许掺进 `hasDiff`**,反之亦然 ——
  // 掺了就会「没有差异时逾期告警也不显示」。
  // ⚠️ 第一版写成「两者之间 80 字符内不许相邻出现」,证伪时没红:
  // 真去写 `hasDiff && d?.overdueUnfrozen?.length` 它照样绿(切片方向和距离都不对)。
  // 现在直接取**逾期判定所在的那一行**来判,不靠距离。
  const 逾期行 = s.split('\n').find((l) => l.includes('overdueUnfrozen?.length') && !l.trim().startsWith('//'));
  assert.ok(逾期行, '没扫到逾期判定那一行 —— 守卫会空转');
  assert.doesNotMatch(逾期行!, /hasDiff/,
    '未定版告警的判定里掺进了 hasDiff —— 没有差异时它就不显示了');
  const 差异行 = s.split('\n').find((l) => /\bhasDiff\b/.test(l) && l.includes('条目.push') && !l.trim().startsWith('//'));
  assert.ok(差异行, '没扫到「有差异」判定那一行');
  assert.doesNotMatch(差异行!, /overdueUnfrozen/,
    '「有差异」的判定里掺进了逾期条件 —— 两条会互相吞掉');
});

// ── 2026-07-30:账本纪元闸(对方 v1.4 §8.7)──────────────────────────────────
// 对方任何环境清库后,**所有历史注都返回 refundable=true** —— 与"这笔确实是孤儿"
// 在接口上无法区分。没有这道闸,一次清库就把窗口内所有下注自动退给玩家
// (实测量化:2026-07-30 有 25 笔 $405 在窗口内)。
test('孤儿退款:账本纪元闸必须在 refundable 判断之前', () => {
  const s = strip('src/lib/cryptogameRecon.ts');
  const fn = s.slice(s.indexOf('export async function sweepOrphanBets'));
  assert.ok(fn.length > 500, '没扫到 sweepOrphanBets —— 守卫会空转');

  const gateAt = fn.indexOf('knownEpoch !== epoch');
  const refundableAt = fn.indexOf('if (!refundable)');
  assert.ok(gateAt > 0, '纪元闸没了 —— 对方清一次库就会自动退款');
  assert.ok(refundableAt > 0, '没扫到 refundable 判断');
  // **这条是承重的**:实测踩过 —— 闸放在 refundable 之后,而生产里所有候选都是
  // refundable=false(输掉的注),永远走不到闸 → 纪元从未记下 → 真清库时基线为空,
  // 记下新纪元并把钱全退出去。闸等于没装,而且读代码看不出来。
  assert.ok(gateAt < refundableAt,
    '纪元闸被放到了 refundable 判断之后 —— 生产里所有候选都不可退,闸永远走不到,等于没装');

  // fail-closed 两条:拿不到纪元不退;纪元变了整轮中止(不是跳过这一笔)
  assert.match(fn, /if \(!epoch\) \{[\s\S]{0,200}?continue;/,
    '拿不到纪元时没有拒退 —— "不知道对方账本是不是那本"就自动打钱');
  assert.match(fn, /result\.epochChanged = [\s\S]{0,200}?break;/,
    '纪元变更时没有整轮中止 —— 整个账本换了,后面每一笔的判断同样不可信');
});

test('纪元变更后不许自动跟进新纪元(否则闸只挡第一轮)', () => {
  const s = strip('src/lib/cryptogameRecon.ts');
  const notify = s.slice(s.indexOf('async function notifyEpochChanged'), s.indexOf('async function notifyEpochChanged') + 600);
  assert.ok(notify.length > 100, '没扫到 notifyEpochChanged');
  assert.ok(!/writeKnownEpoch\(/.test(notify),
    '告警函数里自动写了新纪元 —— 那样第二轮就把清库后的状态当成常态、继续自动退款,与没装一样');
});

// ── 2026-07-30:未定版的月单不许签核(对方 v1.4 §8.6)────────────────────────
// 对方月单在定版前(`DRAFT`)**每次请求都实时重算、不落库**;而我方一旦标记非 DRAFT
// 就不再拉取该月 —— 签一个还会变的数,并且**把中间态永久定格成签核结论**。
// 对方定版时点:次月 2 日 00:05(UTC+8)。
test('月单签核:对方未定版时必须拒绝', () => {
  const s = strip('src/lib/cryptogameSettlement.ts');
  const fn = s.slice(s.indexOf('export async function markSettlementStatus'));
  assert.ok(fn.length > 300, '没扫到 markSettlementStatus —— 守卫会空转');
  assert.match(fn, /if \(!row\.theirFrozen\)[\s\S]{0,300}?throw new Error/,
    '未定版的月单可以被签核 —— 会把对方还在实时重算的中间态定格成结论');
  // 闸必须在「状态只能前进」之前,否则先被状态机拦下、这道闸永远走不到
  const gate = fn.indexOf('!row.theirFrozen');
  const forward = fn.indexOf('状态只能前进');
  assert.ok(gate > 0 && forward > gate, '定版闸被放到「状态只能前进」之后 —— 顺序错了会遮住它');
});

test('对方的定版状态必须存下来(否则闸没有判据)', () => {
  const s = strip('src/lib/cryptogameSettlement.ts');
  // **要守的是「update 与 create 不许漂移」,不是「这行字出现两次」。**
  // 2026-07-30:月单改成共享字段对象后,这条守卫按出现次数判红了 —— 而实际上共享对象
  // 比写两遍更强(两个分支结构上不可能不一致)。钉实现机制的守卫会在正确重构时误报,
  // 也会在「两边都写了但写得不一样」时漏报。改钉落点:两个分支都真的拿到了这个字段。
  const up = s.slice(s.indexOf('providerSettlement.upsert'));
  const body = up.slice(0, up.indexOf('});') + 3);
  const shared = /update:\s*cols\b/.test(body) && /create:\s*\{[^}]*\.\.\.cols/.test(body);
  const both = (body.split('theirFrozen:').length - 1) >= 2;
  assert.ok(shared || both,
    'update/create 没有共用同一份字段,也没有各自写全 —— 已存在的行会永远拿不到新字段');
  assert.match(s, /theirFrozen: their\.frozen === true/, '定版标记的取值口径没了');
  assert.match(s, /theirStatus: typeof their\.status === 'string'/,
    '没存对方 status 原值 —— 拒绝签核时说不出「当前是什么状态」');
});

// ══════════════════════════════════════════════════════════════════════════
// 跨日回滚归属窗口(v1.4 §8.5 判据落地,2026-07-30)
// ══════════════════════════════════════════════════════════════════════════

/** UTC+8 的某日某时 → UTC 时刻。夹具自己不许再写一遍时区换算,否则测的是两份口径。 */
const cst = (s: string) => new Date(Date.parse(`${s}Z`) - 480 * 60000);

test('回滚归属:上下界都判,且左闭右开', async () => {
  const { rollbackBelongsToDay } = await import('../src/lib/cryptogameSettlement');
  // 原局结算于 D = 2026-07-15(UTC+8)
  const round = cst('2026-07-15T12:00:00');

  assert.equal(rollbackBelongsToDay(round, cst('2026-07-15T12:00:01')), true, '当天到达 → 入 D');
  assert.equal(rollbackBelongsToDay(round, cst('2026-07-16T23:59:59')), true, 'D+1 全天都在窗口内');

  // ── 上界:D+2 00:00 是对方冻结时刻,**左闭右开** ──
  assert.equal(rollbackBelongsToDay(round, cst('2026-07-16T23:59:59.999')), true, '差 1 毫秒仍入 D');
  assert.equal(rollbackBelongsToDay(round, cst('2026-07-17T00:00:00.000')), false,
    '恰在 D+2 00:00:00.000 到达的**不入 D** —— 这一刻对方已冻结,算回去就永久对不平');
  assert.equal(rollbackBelongsToDay(round, cst('2026-07-17T00:00:00.001')), false, '过了就是过了');

  // ── 下界:也必须判。只判上界的话,乱序早到的回滚会被无条件收进来 ──
  assert.equal(rollbackBelongsToDay(round, cst('2026-07-14T00:00:00.000')), true, 'D−1 天 00:00 正好入');
  assert.equal(rollbackBelongsToDay(round, cst('2026-07-13T23:59:59.999')), false,
    '早于 D−1 天 00:00 的**不入 D** —— 下界漏判的话这一笔会被算进本日');
});

test('回滚归属:跨月与跨年的窗口不许断', async () => {
  const { rollbackBelongsToDay, lateRollbackPeriod } = await import('../src/lib/cryptogameSettlement');

  // 月末:D = 7/31,窗口一直延到 8/2 00:00
  const eom = cst('2026-07-31T20:00:00');
  assert.equal(rollbackBelongsToDay(eom, cst('2026-08-01T23:59:59')), true, '月末的窗口要跨进下个月');
  assert.equal(rollbackBelongsToDay(eom, cst('2026-08-02T00:00:00')), false, '跨月不改左闭右开');

  // 年末:D = 12/31,窗口延到次年 1/2 00:00
  const eoy = cst('2026-12-31T20:00:00');
  assert.equal(rollbackBelongsToDay(eoy, cst('2027-01-01T12:00:00')), true, '跨年窗口不许断');
  assert.equal(rollbackBelongsToDay(eoy, cst('2027-01-02T00:00:00')), false, '跨年也是左闭右开');

  // 归集期 = **落库当月**,与原局是哪个月无关(v1.4 借此闭合「双月都不算」的缝)
  assert.equal(lateRollbackPeriod(cst('2027-01-05T09:00:00')), '2027-01',
    '超窗回滚按落库当月归集 —— 按原局当月的话,那个月对方早已定版,两边都收不下这一笔');
  assert.equal(lateRollbackPeriod(cst('2026-08-01T07:59:59')), '2026-08', '按 UTC+8 日界,不是 UTC');
  assert.equal(lateRollbackPeriod(new Date(Date.parse('2026-08-01T00:00:00Z'))),
    '2026-08', 'UTC 8/1 00:00 = UTC+8 的 8/1 08:00,仍是 8 月');
});

test('应付影响:符号为负、HALF_UP、费率取存档值', async () => {
  const { payableImpactOf } = await import('../src/lib/cryptogameSettlement');
  const C = (d: number) => BigInt(Math.round(d * 100));

  // v1.4 §8.6 的示例:420.00 × 0.15 = 63.00,adjustments 记 −63.00
  assert.equal(payableImpactOf(C(420), 1500), -C(63), '420 × 15% = 63,**存负数**');
  assert.equal(payableImpactOf(C(100), 1200), -C(12), '换个费率也要跟着变 —— 不许写死 15%');

  // 符号:反了不会报错,只会让比对差额翻倍 —— 所以直接钉
  assert.ok(payableImpactOf(C(1), 1500) < 0n, '应付影响必须是负数(少付)');

  // HALF_UP:.5 向上,不是银行家舍入、也不是截断
  assert.equal(payableImpactOf(1n, 5000), -1n, '0.5 分 → 进位到 1 分(HALF_UP)');
  assert.equal(payableImpactOf(1n, 4999), 0n, '0.4999 分 → 舍去');
  assert.equal(payableImpactOf(0n, 1500), 0n, '零金额零影响');

  assert.throws(() => payableImpactOf(C(10), -1), /分成率非法/, '负费率必须报错,不许静默算成负数');
});

test('逐笔勾对:金额对但应付影响不对,必须报不匹配', async () => {
  const { matchAdjustments } = await import('../src/lib/cryptogameSettlement');
  const ours = [{
    transactionId: 'SGR-1', originalSettleDate: '2026-06-29', gameCode: 'sanguo',
    amountCents: 42000n, revShareBp: 1500, payableImpactCents: -6300n,
    // 2026-08-06 成本分摊批加:月度调整额也要拆到租户(逐笔勾对本身不看它)
    tenantId: 't1',
  }];
  const item = (over: Record<string, unknown>) => [{
    type: 'LATE_ROLLBACK', transactionId: 'SGR-1', originalSettleDate: '2026-06-29',
    amount: '420.00', payableImpact: '-63.00', ...over,
  }];

  assert.equal(matchAdjustments(ours, item({})).matched, 1, '三项全等才算匹配');

  // **这一条是承重的**:初稿把 adjustments 理解成了回滚金额本身。
  // 只比金额的话,这种口径混淆会一路绿灯流到打款。
  const bad = matchAdjustments(ours, item({ payableImpact: '-420.00' }));
  assert.equal(bad.matched, 0, '应付影响不符不许算匹配');
  assert.match(bad.mismatched[0].reason, /应付影响/, '要指出是哪一项对不上');

  assert.match(matchAdjustments(ours, item({ originalSettleDate: '2026-06-30' })).mismatched[0].reason,
    /原结算日/, '原结算日不符也要报');

  // 缺费率时**不许当成匹配** —— 那等于用「我算不出来」冒充「我算出来了且一致」
  const noRate = [{ ...ours[0], revShareBp: null, payableImpactCents: null }];
  assert.equal(matchAdjustments(noRate, item({})).matched, 0, '我方算不出应付影响时不许算匹配');

  // 两侧各有各的
  assert.deepEqual(matchAdjustments(ours, []).onlyOurs, ['SGR-1'], '对方没有 → 我方独有');
  assert.deepEqual(matchAdjustments([], item({})).onlyTheirs, ['SGR-1'], '我方没有 → 对方独有');

  // 人工纠错项不参与自动比对(v1.4 §8.7:以我方签核为前置),但要单独计数不许吞掉
  const mixed = matchAdjustments([], [...item({}), { type: 'MANUAL_CORRECTION', transactionId: 'M-1' }]);
  assert.equal(mixed.manualCorrections, 1, '人工纠错项要单独计数');
  assert.deepEqual(mixed.onlyTheirs, ['SGR-1'], '人工纠错不许混进「对方独有」');
  assert.equal(matchAdjustments([], [{ type: '未来新类型' }]).unknownTypes, 1,
    '不认识的拆项类型要计数 —— 当成「没有」等于对方加了新调整我方看不见');
});

test('月度复算:总额相符但逐笔对不上时,不许显示绿灯', () => {
  const s = strip('src/app/platform/provider-settlement/ProviderSettlementClient.tsx');
  const col = s.slice(s.indexOf("dataIndex: 'ourPayableCents'"));
  const body = col.slice(0, col.indexOf('逐笔勾对'));
  // 2026-07-30 实机验收看出来的:同一行左边绿勾、右边红字「1 笔内容不符」——
  // 多笔差异互相抵消才凑成零差,比总额不等**更**可疑,而绿勾是「可以签字」的信号。
  // **钉「它真的构成分支条件」,不是「源码里出现过这个名字」。**
  // 2026-07-30 实测:第一版写成 `assert.match(body, /itemsBad/)`,而把
  // `return itemsBad ? … : …` 改成 `return false ? … : …` 之后,变量声明还在 → 守卫照样绿。
  assert.match(body, /itemsBad\s*\n?\s*\?/,
    '逐笔勾对结果没有构成绿灯的分支条件 —— 总额碰巧相等时仍会给出「可以签字」的假信号');
  assert.match(body, /const itemsBad = m \? m\.mismatched\.length \+ m\.onlyOurs\.length \+ m\.onlyTheirs\.length/,
    '「逐笔有问题」的判据不完整 —— 三类差异(内容不符/我方独有/对方独有)都要算');
  const okIdx = body.indexOf('type="success"');
  const badIdx = body.search(/itemsBad\s*\n?\s*\?/);
  assert.ok(badIdx >= 0 && badIdx < okIdx, '逐笔判定必须在给绿灯之前');
  // 「不足以复算」也绝不许走成绿色
  assert.ok(!/v === null[\s\S]{0,200}type="success"/.test(body), '「不足以复算」被画成了绿色');
});
