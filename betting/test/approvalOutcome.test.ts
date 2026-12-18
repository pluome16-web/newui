import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  APPROVAL_ACTIONS, APPROVAL_ACTION_KEYS, approvePermissionOf, submitPermissionOf, waitingForText,
} from '../src/lib/approvalSpec';
import { regionFrom } from './sliceAt';

// T14「审批语义」的守卫(战役「风控与审计整改」批 1,PRD §3.4)。
//
// 这一份钉四件事,**每件按落点逐条钉、不合并**(纪律 ②⁷:一条断言盖多个落点时,
// 少一个照样绿,而那正是「有一处漏了」的形态):
//   ① 按动作的批准权限,以及它**接在了**列表 / 批准 / 驳回三处;
//   ② 执行前重核排在业务动作之前;
//   ③ 过期 / 中断 / 失败三种结局都留痕、都通知提交人,而且不重复写;
//   ④ 走审批的执行器写业务审计 · 每个提交点都点名等谁批。
//
// ⚠️ 群发 / 公告审批闸(公告修改进闸 + 内容指纹那一段)已于 2026-09-22 随「审批闸瘦身」退役 ——
// `notification.broadcast` / `announcement.edit` 不再需要人批,`announcementEditSpec.ts` 已删除,
// 相关的纯函数与接线守卫一并从本文件移除。
//
// 纯函数那一半(`waitingForText`)**喂真实数据形状跑一遍**,
// 不 grep 源码 —— grep 证明得了某个符号出现过,证明不了它此刻指的是什么(纪律 ②ˣ)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转(本项目踩过三次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

// ══ ① 按动作的批准权限 ═══════════════════════════════════════════════════════
test('① 注册表:每个动作都声明了批准权限(漏一个 = 那一类的批准权限靠默认值兜,而默认值看不见)', () => {
  // 门槛 2026-09-22 由 8 降到 7:「审批闸瘦身」砍掉 notification.broadcast / announcement.edit /
  // user.passwordReset / user.emailUnbind 四个动作(前两个功能本身没删,只是不再需要人批;后两个连同功能本体整体下线)。
  assert.ok(APPROVAL_ACTIONS.length >= 7, `动作清单只剩 ${APPROVAL_ACTIONS.length} 条,守卫可能在空转`);
  for (const a of APPROVAL_ACTIONS) {
    assert.equal(typeof a.approvePermission, 'string', `${a.key} 没有 approvePermission`);
    assert.ok(a.approvePermission.length > 0, `${a.key} 的 approvePermission 是空串`);
  }
});

test('① 取批准 / 提交权限的两个函数各取各的(取反了的形态是「能提的人都能批」)', () => {
  assert.equal(approvePermissionOf('withdrawal.approve'), 'approvals.review');
  assert.equal(submitPermissionOf('withdrawal.approve'), 'withdrawals.review');
  // 认不出来的 key 回落到 `approvals.review`(fail-closed:宁可要求审批权)
  assert.equal(approvePermissionOf('不存在的动作'), 'approvals.review');
});

test('① 接线:审批接口不许再写死 `approvals.review` 判定,要按这张单的动作取', () => {
  const src = code(read('src/app/api/admin/approvals/route.ts'));
  assert.doesNotMatch(src, /hasPermission\(operator,\s*'approvals\.review'\)/,
    '审批接口又写死了 approvals.review —— 新动作配了别的批准权限时,不该批的人照样批得动');
  assert.match(src, /approvePermissionOf\(/, '批准 / 驳回没有按动作取批准权限');
  assert.match(src, /actionKeyOfRequest\(/, '没有先查出这张单是哪一类动作,权限就无从按动作判');
});

test('① 接线:列表按「我批得了哪几类」收敛(列一个点进去会被弹回来的待办比不列更糟)', () => {
  const src = code(read('src/app/api/admin/approvals/route.ts'));
  assert.match(src, /approvableActionKeys\(/, 'GET 没有按动作收敛可见范围');
  const engine = code(read('src/lib/approvals.ts'));
  // 列表与角标共用同一份口径 —— 各算一遍的形态是「角标说 3 条,点进去只有 1 条」
  const list = regionFrom(engine, 'export async function listApprovals(', 'export async function sweepStale(', '列表读侧');
  assert.match(list, /approvableActionKeys\(/, '列表没用共用的允许清单');
  const badge = regionFrom(engine, 'export async function pendingCountFor(', 'export async function pendingTargets(', '侧栏角标');
  assert.match(badge, /approvableActionKeys\(/, '角标没用共用的允许清单');
});

// ══ ② 减审批人的四个入口 ════════════════════════════════════════════════════
// 逐个入口各一条(纪律 ②⁷):合成「至少有一处挂了」的话,拆掉其中一个入口照样绿,
// 而那个入口能把租户永久锁死。
test('② 入口 · 审批配置 PUT:保存人数时判可行性(设一个凑不齐的数 = 那一类从此静默过期)', () => {
  const src = code(read('src/app/api/admin/approvals/config/route.ts'));
  assert.match(src, /requirementsFeasible\(/, '审批配置 PUT 没判「这个人数凑不凑得齐」');
  assert.match(src, /countApproversByAction\(/, '没有按动作数审批人 —— 总数够不代表挡路的那一类有人批');
});

test('② 入口 · 操作员停用 / 改角色:门槛按动作逐类判', () => {
  const src = code(read('src/app/api/admin/operators/[id]/route.ts'));
  const patch = regionFrom(src, 'export async function PATCH', 'export async function DELETE', '操作员 PATCH');
  assert.match(patch, /assertApproverFloor\(/, '停用 / 改角色没挡');
  assert.match(src, /approverCountsAfter\(/, '还在用按总数的旧算法 —— 要 3 人批的那一类会被静默放行');
});

test('② 入口 · 删除操作员:门槛同样要挡', () => {
  const src = code(read('src/app/api/admin/operators/[id]/route.ts'));
  const del = regionFrom(src, 'export async function DELETE', null, '操作员 DELETE');
  assert.match(del, /assertApproverFloor\(/, '删除操作员没挡');
});

test('② 入口 · 角色改权限:传的是新权限数组,不是「还给不给审批权」的结论', () => {
  const src = code(read('src/app/api/admin/roles/[id]/route.ts'));
  assert.match(src, /approverCountsAfter\(/, '角色改权限没挂按动作的门槛');
  assert.match(src, /rolePermissions: data\.permissions/,
    '把「还给不给 approvals.review」先算成一个布尔再传 —— 别的动作换了批准权限就算漏');
});

// ══ ③ 执行前重核 ════════════════════════════════════════════════════════════
test('③ 重核排在业务动作之前(排在后面 = 判定对了,钱也已经发出去了)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const fn = regionFrom(src, 'async function executeClaimed(', 'export async function rejectRequest(', '执行段');
  const iRecheck = fn.indexOf('recheckActors(');
  const iExec = fn.indexOf('action.execute(');
  assert.ok(iRecheck >= 0, '执行前没有重核');
  assert.ok(iExec > iRecheck, '重核排在了 action.execute 之后 —— 业务动作已经发生了才判');
});

test('③ 重核**两边都查**:投票人按批准权限、提交人按提交权限(只查一边等于没查另一边)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const fn = regionFrom(src, 'async function recheckActors(', 'export async function submitApproval', '重核');
  assert.match(fn, /for \(const id of row\.approvedBy\)/, '没有逐个核已投票的人');
  assert.match(fn, /approvePermissionOf\(row\.actionKey\)/, '投票人没有按这一类的批准权限核');
  assert.match(fn, /check\(row\.requestedBy,/, '没有核提交人');
  // `control.relax` 的提交权限按路径前缀算 —— 照注册表判会把六合彩来源的单全判成「没权限」
  assert.match(fn, /submitPermissionOfRelax\(/, '放松管控的提交权限没按来源算');
});

// ══ ④ 三种结局:留痕 + 通知 ═════════════════════════════════════════════════
test('④ 三处清扫都走同一个落终态实现(各写一遍的形态是「有一处不写审计」)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const hold = regionFrom(src, 'async function releaseStaleHolder(', 'function isUniqueViolation(', '提交撞占位');
  assert.match(hold, /finalizeStale\(/, '提交撞占位那一处没走共用实现');
  const approve = regionFrom(src, 'export async function approveRequest(', 'async function executeClaimed(', '批准前');
  assert.match(approve, /finalizeStale\(/, '批准前的惰性判定没走共用实现');
  const sweep = regionFrom(src, 'export async function sweepStale(', 'export async function pendingCountFor(', '列表清扫');
  assert.match(sweep, /finalizeStale\(/, '列表清扫没走共用实现');
});

test('④ 只在这次更新真的改了行状态时才写(三处会先后碰到同一行,写两条审计运营会数成两次)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const fn = regionFrom(src, 'async function finalizeStale(', 'async function notifySubmitter(', '落终态');
  assert.match(fn, /if \(n\.count === 0\) return false;/, '没有按命中行数短路 —— 同一行会被写两条审计');
  const iGuard = fn.indexOf('n.count === 0');
  const iAudit = fn.indexOf('writeAudit(');
  assert.ok(iAudit > iGuard, '审计写在了命中判断之前');
});

test('④ 过期与中断写**两个**审计动作名(合成一个的话「执行崩过几次」查不出来)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const fn = regionFrom(src, 'async function finalizeStale(', 'async function notifySubmitter(', '落终态');
  assert.match(fn, /'approval\.expired'/, '过期没有审计动作名');
  assert.match(fn, /'approval\.interrupted'/, '执行中断没有审计动作名');
});

test('④ 过期 / 中断 / 失败**各自**通知提交人(漏一种 = 那一种结局运营永远不知道)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const stale = regionFrom(src, 'async function finalizeStale(', 'async function notifySubmitter(', '落终态');
  assert.match(stale, /notifySubmitter\(/, '过期 / 中断没有通知提交人');
  assert.match(stale, /'已过期'/, '过期那一档没有自己的结局文案');
  assert.match(stale, /'执行中断'/, '中断那一档没有自己的结局文案');
  const fail = regionFrom(src, 'const fail = async (reason: string)', 'const blocked = await recheckActors(', '执行失败');
  assert.match(fail, /notifySubmitter\(/, '执行失败没有通知提交人');
  assert.match(fail, /'执行失败'/, '执行失败那一档没有自己的结局文案');
});

test('④ 通知失败不许打断终态落库,但要在服务端日志留一行(静默失败是最坏形态)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const fn = regionFrom(src, 'async function notifySubmitter(', 'async function releaseStaleHolder(', '通知');
  assert.match(fn, /try \{/, '通知没有兜住异常 —— 站内信挂了会连带让终态写不进去');
  assert.match(fn, /console\.error\(/, '通知失败什么都不说 —— 通道坏了没有任何信号');
});

// ══ ⑤ 通知隔离:两个方向 ════════════════════════════════════════════════════
// 两条分开钉:只钉一边的话,另一边的串号会静默发生(`OPERATOR` 与 `USER` 共用 `targetUserId` 这一列)。
test('⑤ 隔离 · 后台收件箱:定向信必须同时限定 audience 与本人 id', () => {
  const src = code(read('src/lib/notifications.ts'));
  // 锚点随形状改、意图不变(TW3):受众条件抽成列表与未读数共用的 `operatorInboxAudience`,判定的字面量
  // 因此搬到了 `listForOperator` 上面 —— 区间起点改成那一个函数,仍然覆盖「后台收件箱读到什么」的全部代码。
  const fn = regionFrom(src, 'export function operatorInboxAudience(', 'export async function markRead(', '后台收件箱');
  assert.match(fn, /audience: 'OPERATOR', targetUserId: operatorId/,
    '只按 targetUserId 取的话,别人的定向信会漏给全体运营');
  assert.match(fn, /audience: 'OPERATORS'/, '平台发给全体运营的那一类不能丢');
  assert.match(fn, /\.\.\.operatorInboxAudience\(operatorId\)/, '列表 / 未读数没有用受众条件');
});

test('⑤ 隔离 · 玩家收件箱:只读玩家那两类,一个 OPERATOR 字样都不许出现', () => {
  const src = code(read('src/lib/notifications.ts'));
  const fn = regionFrom(src, 'export async function listForUser(', 'export function operatorInboxAudience(', '玩家收件箱');
  assert.match(fn, /audience: 'USERS'/);
  assert.match(fn, /audience: 'USER', targetUserId: userId/);
  assert.doesNotMatch(fn, /OPERATOR/, '玩家收件箱读到了操作员那两类 —— 审批失败的内部原因会被玩家看到');
});

test('⑤ 发送侧:发给一个操作员的那条通道存在,且受众值与读侧对得上', () => {
  const src = code(read('src/lib/notifications.ts'));
  const fn = regionFrom(src, 'export async function sendToOperator(', 'export async function sendToTenantUsers(', '定向发送');
  assert.match(fn, /audience: 'OPERATOR'/);
  assert.match(fn, /targetUserId: args\.operatorId/, '操作员 id 没写进 targetUserId,读侧按本人取不到');
});

// ══ ⑥ 走审批的执行器写业务审计(与直接路径同名同形)═══════════════════════════
// 逐个动作各一条:合成一条的话,删掉其中一个执行器的审计照样绿,
// 而审计页按动作筛「谁发过群发」时会漏掉走了审批的那几条。
test('⑥ 业务审计 · 启用活动(走审批)写 promo_rule.transition', () => {
  const src = code(read('src/lib/approvalActions.ts'));
  const fn = regionFrom(src, 'const promoActivate:', 'const relaxItemSchema =', '活动执行器');
  assert.match(fn, /action: 'promo_rule\.transition'/, '走审批启用的活动没有业务审计');
});

// ══ ⑨ 「等谁批」的点名 ══════════════════════════════════════════════════════
test('⑨ 点名:1~3 人全列,超过 3 人给前三 + 总数(人多时不铺满一屏)', () => {
  assert.equal(waitingForText(['a']), '等 a 批准');
  assert.equal(waitingForText(['a', 'b', 'c']), '等 a、b、c 批准');
  assert.equal(waitingForText(['a', 'b', 'c', 'd', 'e']), '等 a、b、c 等 5 人批准');
});

test('⑨ 没有可批准的人时如实说,并给下一步(一句没有下文的「已提交审批」最糟)', () => {
  const t = waitingForText([]);
  assert.match(t, /没有可批准的人/);
  assert.match(t, /操作员管理/, '没告诉人去哪补');
});

test('⑨ 提交结果里带「等谁批」,且口径只有 waitingForText 一份', () => {
  const src = code(read('src/lib/approvals.ts'));
  const fn = regionFrom(src, 'export async function submitApproval(', 'const STALE_SELECT', '提交');
  assert.match(fn, /approversFor\(input\.tenantId, input\.actionKey, input\.operatorId\)/,
    '没有按「这一类谁批得了、且不是提交人」取名单');
  assert.match(fn, /approverHint: waitingForText\(approvers\)/, '各提交点会自己拼文案 —— 同一件事八个页面八种说法');
});

// ⚠️ 勘误(2026-09-21,战役「风控与审计整改」TW11,PO D-394 ① 定):本条原写「每个提交点都点名等谁批」,
// 并钉着它必须引用 `approverHint`。PO 改了口径 —— 这类「已提交审批」提示统一**不点名**、只说人数
// (名单里可能混着已被强制两步验证挡在后台外、实际批不了的账号,句子也常长得读不完),
// 与放松管控那一类(⑨ 下面那条)、提现规则页保存提示同一个口径。现在钉的是**不再拼名单**。
// 每个提交点**各一条**(纪律 ②⁷):合成「至少有一处不点名了」的话,
// 删掉其中一处照样绿,而那一页的运营会突然又看到一串点名。
// ⚠️ 「群发 / 公告」与「协助重置密码」两个提交点已随各自的审批闸退役(2026-09-22):
// 前者见文件头注释,后者随「客服协助重置密码」功能整体删除(`reset-password/route.ts` 已不存在)——
// 两者都不再有「已提交审批」这句话,所以这里不用再断言它「不点名」。
const SUBMIT_POINTS: [string, string][] = [
  ['src/app/admin/withdrawals/WithdrawalsManager.tsx', '提现放行'],
  ['src/app/admin/users/UsersManager.tsx', '调整用户余额'],
  ['src/app/admin/deposits/DepositsClient.tsx', '确认到账'],
  ['src/app/admin/deposits/ManualCreditModal.tsx', '手工补记'],
  ['src/app/admin/reconciliation/fiat/StatementFileTab.tsx', '结算导入'], // T11a 从 ReconciliationClient.tsx 原样搬来
  ['src/app/admin/promo-rules/PromoRulesClient.tsx', '启用活动'],
];
for (const [file, label] of SUBMIT_POINTS) {
  test(`⑨ 提交点「${label}」的「已提交审批」提示不再点名,只说人数`, () => {
    assert.doesNotMatch(code(read(file)), /approverHint/, `${label}(${file})又点名了`);
  });
}

// ⚠️ 勘误(2026-09-21,战役 TW5,PO D-391 定):本条原写「放松管控那一类由共用的解读函数点名」,并钉着它必须引用 approverHint。
// PO 改了口径 —— 保存提示**不点名、只说人数**(名单里会有被强制两步验证挡在后台外、实际批不了的账号,句子也长得读不完)。
// 判定的意图变了(不是为了让守卫变绿去改措辞):现在钉的是**共用解读函数说人数、且不拼名单**;
// 「不点名」的行为断言在 `test/approvalPageSpec.test.ts` ③,别处提交点的点名(上面 SUBMIT_POINTS 八条)不受影响。
test('⑨ 放松管控那一类由共用的解读函数说「需要 N 人批准」(六条保存路径共用它,不逐页拼),且不拼名单', () => {
  const src = code(read('src/lib/tenantSaveResult.ts'));
  const fn = regionFrom(src, 'export function describeTenantSave(', 'export function isRelaxInFlightError(', '保存结果解读');
  assert.match(fn, /需要 \$\{p\.requiredCount\} 人批准/, '配置保存的回话里没有说需要几人批准');
  assert.doesNotMatch(fn, /approverHint/, '配置保存的提示又点名了(TW5:PO 定不点名)');
});

// ══ ⑩ 死代码与写死的数字 ═══════════════════════════════════════════════════
test('⑩ `approvalStatusFor` 已删(零调用方的读侧函数留着,下一个人会以为它在用)', () => {
  assert.doesNotMatch(read('src/lib/approvals.ts'), /approvalStatusFor/);
});

test('⑩ 部署清单不再把审批闸写成「这四类操作」(动作清单早就不止四类,手抄必漂)', () => {
  const src = read('src/lib/deploymentConfig.ts');
  const row = regionFrom(src, "key: 'approvals.enabled'", "key: 'approvals.reviewers'", '部署清单审批闸那一行');
  assert.doesNotMatch(row, /这四类操作/, '还在说「四类」,而注册表里现在有 ' + APPROVAL_ACTION_KEYS.length + ' 类');
});
