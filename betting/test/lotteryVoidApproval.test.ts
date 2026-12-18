import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import {
  ALWAYS_ON_ACTION_KEYS, actionLabel, approvePermissionOf, isAlwaysOnAction,
  needsApproval, parseApprovalConfig, requiredFor,
} from '../src/lib/approvalSpec';
import { getAction } from '../src/lib/approvalActions';

/**
 * **六合彩封盘后作废并入通用审批引擎**的接线守卫(2026-09-20,T15,
 * PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5)。
 *
 * 口径层(固定开启怎么算人数 · 不许调成 0 · 减人门槛)在 `test/approvalSpec.test.ts`,那里喂真数据跑;
 * **这一份证明它接在了该接的地方** —— 两者缺一不可(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)。
 *
 * 逐处各钉一条,不合并(纪律 ②⁷):少一处的表现各不相同 ——
 *  · 配置路由漏了那道「不许 0」→ 运营把它设成 0,封盘后作废当场退回成一个人就能整期退款;
 *  · 配置路由把固定开启算进「开闸门槛」→ 没有 `approvals.review` 的租户连这一类的人数都调不动;
 *  · 审批设置页没给下限 / 总开关关着还把输入框禁掉 → 后端放开了而运营点不到(假配置面的另一半);
 *  · 执行器自己抄一份复检 → 走审批的那条路与直接那条判得不一样;
 *  · 期次列表逐行查审批单 → 一页 100 行 100 次往返,而这一页 5 秒轮询一次。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 只看代码行:注释里写着的名字不算数(纪律 ②′ 第三条)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const CONFIG_ROUTE = code(read('src/app/api/admin/approvals/config/route.ts'));
// 2026-09-22 拆页:审批设置那张表(固定开启标签 / 人数输入框 / 批得了这一类的人)
// 搬去了独立页面 `/admin/approval-settings`,这几条本节的断言跟着它走。
const APPROVALS_PAGE = code(read('src/app/admin/approval-settings/ApprovalSettingsClient.tsx'));
const ACTIONS = code(read('src/lib/approvalActions.ts'));
const LIST_ROUTE = code(read('src/app/api/admin/lottery/route.ts'));
const DRAW_ROUTE = code(read('src/app/api/admin/lottery/draws/[id]/route.ts'));
const VOID_APPROVAL = code(read('src/lib/lotteryVoidApproval.ts'));
const VOID_READ = code(read('src/lib/lotteryVoidRequests.ts'));

// 前置断言:固定开启这个概念真的有人用了(扫描面塌了 / 清单空了时不许空转成绿)。
test('前置:固定开启清单非空,且六合彩封盘后作废在里面', () => {
  assert.ok(ALWAYS_ON_ACTION_KEYS.length > 0, '固定开启清单是空的 —— 本文件整份在空转');
  assert.ok(ALWAYS_ON_ACTION_KEYS.includes('lottery.void'));
});

// ── ① 配置路由:不许调成 0 · 不参与开闸门槛 · 把「固定开启」与「可批人数」下发给页面 ──
test('① 保存审批人数时调了 `alwaysOnFloorOk`,**判不过真的拒**,且排在可行性校验之前', () => {
  // ⚠️ 这一条第一版只断言「`alwaysOnFloorOk(next)` 这行字在」—— 证伪时把它的返回值改成
  // `void floor;`(算了但不拒)**照样全绿**。那正是纪律 ②′ 说的「看起来在守、其实拆了也绿」:
  // grep 证明得了某个符号出现过,证明不了它此刻起不起作用。现在钉「算完 → 不过就 400」这一整句。
  assert.match(CONFIG_ROUTE, /const floor = alwaysOnFloorOk\(next\);\s*\n\s*if \(!floor\.ok\) return jsonError\(floor\.reason!, 400\);/,
    '保存时没有「固定开启的那一类判不过就拒」这一整句 —— 只算不拒的话运营照样能把它设成 0');
  const floorAt = CONFIG_ROUTE.indexOf('alwaysOnFloorOk(next)');
  const feasibleAt = CONFIG_ROUTE.indexOf('requirementsFeasible(prev, next, countsNow)');
  assert.ok(floorAt > 0 && feasibleAt > floorAt,
    '「至少 1 个人」要排在可行性校验之前 —— 两条都不过时,先说那条运营改得动的');
});

test('① 开闸门槛(`canEnableApprovals`)排除固定开启的那几类', () => {
  const raising = regionFrom(CONFIG_ROUTE, 'const raising =', 'if (raising) {', '① raising');
  assert.match(raising, /!isAlwaysOnAction\(k\)/,
    '固定开启的那几类被算进了「开闸门槛」—— 把它们的人数从 1 调到 2 会去要求 2 名 `approvals.review`,'
    + '而这一类要的是另一把权限,运营照着拒绝文案去加人也解不开');
});

test('① GET 把 `alwaysOn` 与「批得了这一类的人数」下发给页面(人数与 T14 的可行性校验同源)', () => {
  const body = regionFrom(CONFIG_ROUTE, 'actions: APPROVAL_ACTIONS.map', 'approvers,', '① GET actions');
  assert.match(body, /alwaysOn: isAlwaysOnAction\(a\.key\)/, '页面拿不到这一位就画不出「固定开启」,也不知道下限该是 1');
  assert.match(body, /approverCount: approverCountOf\(countsForView, a\.key\)/,
    '「批得了这一类的人数」要用 T14 那个按动作算的函数,不在这里照谓词再拼一遍');
  assert.match(CONFIG_ROUTE, /const countsForView = await countApproversByAction\(tenantId\)/);
});

// ── ② 审批设置页:下限 1 · 总开关关着也能改 · 画得出「固定开启」──────────────
test('② 审批设置页:固定开启那一行下限 1、总开关关着照样可编辑、画出「固定开启」标签', () => {
  // 锚随形状改、意图不变(TW6):列标题从「需要几人批准」改成「需要几人批准(提交人之外)」,起点锚去掉收尾引号。
  const cell = regionFrom(APPROVALS_PAGE, "title: '需要几人批准", '/>', '② 人数输入框');
  assert.match(cell, /min=\{a\.alwaysOn \? 1 : 0\}/,
    '输入框下限没按这一位分 —— 运营能在页面上把它拨到 0,然后被后端拒掉,一个能填却存不进去的框比没有更糟');
  assert.match(cell, /disabled=\{!cfg\.canEdit \|\| \(!enabled && !a\.alwaysOn\)\}/,
    '总开关关着时把固定开启那一行也禁掉了 —— 那一类本来就不受总开关管,禁掉等于运营永远调不了它的人数');
  assert.match(APPROVALS_PAGE, /固定开启 · 不受总开关影响/, '页面上要说得出这一类为什么与别人不一样');
  // 「可批人数」**单独一列**(T15 实机量出来的:与输入框挤在一格时,固定开启那一行会换四行、
  // 行高 188 而其余 86 —— 一格里的内容随数据变长把行高拉开,admin-design 点名的头号根因)。
  // 锚随形状改、意图不变(T42):宽度从写死的 180 改成取自列宽表 `SETTINGS_W.approvers`(= COL_NAME,值仍是 180)。
  assert.match(APPROVALS_PAGE, /title: '批得了这一类的人', width: SETTINGS_W\.approvers,/,
    '「批得了这一类的人数」要单独成一列 —— 页面顶部那个数说的是 `approvals.review`,与六合彩作废无关');
  assert.match(APPROVALS_PAGE, /\{a\.approverCount\} 名在职操作员/, '那一列没有真的渲染人数');
});

// ── ③ 执行器:只调既有业务函数,判定一行不抄 ────────────────────────────────
test('③ 执行器只调 `executeApprovedVoid`,自己不写任何状态判定 / 不碰账本', () => {
  const body = regionFrom(ACTIONS, 'const lotteryVoid: ApprovalActionDef', 'const REGISTRY: Record<ApprovalActionKey', '③ 执行器');
  assert.match(body, /executeApprovedVoid\(ctx\.tenantId, p\.drawId/, '执行器没调既有业务函数');
  for (const forbidden of ['FOR UPDATE', 'lotteryDraw.updateMany', 'postJournal(', 'explainDrawAction(']) {
    assert.ok(!body.includes(forbidden),
      `执行器里出现了 ${forbidden} —— 复制一份判定必然漂移,而漂移的形态是「走审批的和不走审批的,账本长得不一样」`);
  }
  // 原因是**提交那一刻写的**,原样转交 —— 现场编造等于替发起人写了给玩家的说明。
  assert.match(body, /reason: p\.reason/, '作废原因没有从 payload 原样转交');
});

test('③ 执行器注册在引擎里,摘要说得出「作废哪一期 · 为什么 · 后果」', () => {
  const def = getAction('lottery.void');
  assert.equal(def.targetType, 'LotteryDraw');
  assert.equal(def.submitPermission, 'lottery.manage');
  const view = def.summary({ drawId: 'd1', issue: '2026-090', reason: '官方公告本期延期开奖' });
  assert.match(view.text, /2026-090/, '摘要里要有期号 —— 批准人要知道批的是哪一期');
  assert.match(view.text, /官方公告本期延期开奖/, '摘要里要有原因原文');
  assert.match(view.text, /全额退回.*本金.*通知玩家/, '摘要里要说清后果(整期退款 + 惊动每个下过注的玩家)');
  assert.equal(view.href, '/admin/lottery', '摘要要能跳回开奖管理页');
  // payload 的准入闸:原因空 / 超长都不许进审批单(进去了就是批准之后才发现发不出去)
  assert.equal(def.payloadSchema.safeParse({ drawId: 'd1', issue: 'x', reason: '   ' }).success, false);
  assert.equal(def.payloadSchema.safeParse({ drawId: 'd1', issue: 'x', reason: 'x'.repeat(201) }).success, false);
  assert.equal(def.payloadSchema.safeParse({ drawId: 'd1', issue: 'x', reason: '官方延期' }).success, true);
});

test('③ 六合彩这一层不许自己动审批单(状态只许引擎改)', () => {
  // 自己 `update` 审批单的形态是:期次这边看着「申请没了」,而引擎那边没写审计、没发通知、
  // 没释放去重键 —— 那一期从此再也提交不了作废申请,且零提示。
  assert.ok(!/approvalRequest\.(update|updateMany|create|delete|deleteMany)\(/.test(VOID_APPROVAL),
    '六合彩这一层直接改了审批单 —— 建 / 撤回 / 驳回 / 批准的落库只许走引擎那一份');
});

// ── ④ 口径直接跑一遍(不是 grep):固定开启 · 批准权限 ─────────────────────────
test('④ 六合彩封盘后作废:总开关**关着**也要 1 个人批,批准权限是 `lottery.review`', () => {
  const off = parseApprovalConfig({ enabled: false, required: {} });
  assert.equal(needsApproval(off, 'lottery.void'), true, '总开关关着就不需要人批的话,这一类当场退回成一个人整期退款');
  assert.ok(requiredFor(off, 'lottery.void') >= 1);
  assert.equal(approvePermissionOf('lottery.void'), 'lottery.review');
  assert.equal(isAlwaysOnAction('lottery.void'), true);
  assert.equal(actionLabel('lottery.void'), '六合彩封盘后作废');
});

// ── ⑤ 期次列表读侧:一次批量查,不逐行 ──────────────────────────────────────
test('⑤ 期次列表一次批量查在途作废单(逐行查 = 一页 100 次往返,而这一页 5 秒轮询一次)', () => {
  assert.match(LIST_ROUTE, /pendingVoidRequestsByDraw\(tid, draws\.map\(\(d\) => d\.id\)\)/,
    '期次列表没有一次把这一页的在途作废单批量查出来');
  assert.ok(!/draws\.map\([\s\S]{0,200}?pendingVoidRequest\(/.test(LIST_ROUTE),
    '期次列表在逐行查在途作废单 —— 一页最多 100 行,这是 100 次往返');
  // 批量读侧自己也要是一次查询(`findMany` + `in`),不是在里面再循环。
  const batch = regionFrom(VOID_READ, 'export async function pendingVoidRequestsByDraw', 'export async function hasPendingVoidRequest', '⑤ 批量读侧');
  assert.match(batch, /findMany\(/, '批量读侧不是一次 findMany');
  assert.ok(!/for \([\s\S]{0,120}?await /.test(batch), '批量读侧里出现了「循环里 await」—— 那还是逐行查');
});

test('⑤ 在途 = PENDING **或 EXECUTING**(正在退款的那几秒里更不该被审核通过)', () => {
  assert.match(VOID_READ, /const IN_FLIGHT = \['PENDING', 'EXECUTING'\] as const;/,
    '「在途」漏掉 EXECUTING 的形态是:批准之后退款正在跑的那几秒,另一个人把这一期审核过了');
  // 三个读侧函数都用同一个集合 —— 各写一遍的形态是「列表说没有申请,而服务层说有」。
  for (const fn of ['pendingVoidRequest', 'pendingVoidRequestsByDraw', 'hasPendingVoidRequest']) {
    const body = regionFrom(VOID_READ, `export async function ${fn}`, '\n}\n', `⑤ ${fn}`);
    assert.match(body, /status: \{ in: \[\.\.\.IN_FLIGHT\] \}/, `${fn} 没有用那份共用的「在途」集合`);
  }
});

// ── ⑥ 路由:四步都经引擎,作废那条业务审计不许再写在路由里 ────────────────────
test('⑥ 开奖管理页那条路由不再写 `lottery.void` 业务审计(它已经搬进退款抢占事务)', () => {
  assert.ok(!/action: 'lottery\.void',/.test(DRAW_ROUTE),
    '路由里又出现了事务之外的 `lottery.void` 成功审计 —— 业务已提交而审计可能落不下(T12 登记表原来的那条 gap 就是它)');
  // 反向:另外三步的六合彩侧留痕仍在路由里(「谁发起的、被谁驳回过」按期次查得到)。
  for (const a of ['lottery.void.request', 'lottery.void.withdraw', 'lottery.void.reject']) {
    assert.match(DRAW_ROUTE, new RegExp(`action: '${a.replace(/\./g, '\\.')}'`), `${a} 的留痕没了`);
  }
});

// ⚠️ 勘误(2026-09-21,战役「风控与审计整改」TW11,PO D-394 ① 定):本条原写「期次管理页把
// approverHint 显示出来」,并钉着页面必须引用它。PO 改了口径 —— 这类提交提示统一不点名批准人,
// 页面固定说「需另一名有审核权的同事批准」,不再读接口给的 approverHint。响应体字段本身仍然返回
// (page 用不用是另一件事,字段留给别处消费,比如审批待办页的详情列),这条改成断言页面不再读它、
// 且固定文案还在。
test('⑥ 发起之后提示统一不点名(响应里仍带 approverHint 字段,页面不再读它、改用固定文案)', () => {
  const body = regionFrom(DRAW_ROUTE, "if (action === 'voidRequest') {", "if (action === 'voidWithdraw')", '⑥ 发起响应');
  assert.match(body, /approverHint: r\.approval\.approverHint/, '响应里没有「等谁批」的字段(仍应保留返回)');
  assert.match(body, /pending: true/, '响应里没说这一下是转审批了(页面据此换提示语)');
  const page = code(read('src/app/admin/lottery-draws/LotteryDrawsClient.tsx'));
  assert.doesNotMatch(page, /approverHint/, '期次管理页又读 approverHint 点名了(TW11:PO 定不点名)');
  assert.match(page, /需另一名有审核权的同事批准/, '期次管理页没有固定的不点名文案');
});

test('⑥ 审批待办那条路由**按动作**取批准权限(写死一把的话,这一类会被不该批的人批了)', () => {
  // 证伪时把 `const need = approvePermissionOf(key)` 改成写死 `'approvals.review'` —— 本文件
  // 原来一条都不红(口径层只证明「这一类的权限是 lottery.review」,证明不了接口真的按它判)。
  // 这就是纪律 ②⁗:函数写对、接错地方,故障形态一模一样。
  const route = code(read('src/app/api/admin/approvals/route.ts'));
  assert.match(route, /const need = approvePermissionOf\(key\);/,
    '批准 / 驳回接口没有按这张单的动作取批准权限 —— 六合彩作废会被只有 `approvals.review` 的人批掉,'
    + '而真正该批的六合彩复核员反倒被 403');
  assert.ok(!/hasPermission\(operator, 'approvals\.review'\)/.test(route),
    '批准 / 驳回接口里又写死了 `approvals.review`');
  // 列表 / 角标那一侧同理:允许清单也按动作算,不许写死一把。
  const approvals = code(read('src/lib/approvals.ts'));
  assert.match(approvals, /APPROVAL_ACTION_KEYS\.filter\(\(k\) => holds\(me, approvePermissionOf\(k\)\)\)/,
    '「这个人批得了哪几类」没有按动作算 —— 六合彩复核员会在列表里看不到自己该批的那一类');
});

test('⑥ 批准的三态都要原样告诉运营(还差几人 / 已执行 / 执行失败)', () => {
  const page = code(read('src/app/admin/lottery/LotteryClient.tsx'));
  const body = regionFrom(page, "const voidAct = async (", "return (", '⑥ 批准三态');
  assert.match(body, /d\.status === 'PENDING'/, '缺「还差几人批准」那一态 —— 人数配得比 1 高时,这一下只是记一票');
  assert.match(body, /d\.status === 'FAILED'/, '缺「执行失败」那一态 —— 复检不过时会显示成「已作废」,那是说假话');
  assert.match(body, /failReason/, '执行失败要把原因说出来');
});
