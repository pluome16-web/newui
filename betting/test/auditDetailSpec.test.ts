import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderAuditDetail, DEDICATED_AUDIT_ACTIONS, EMPTY_DETAIL } from '../src/lib/auditDetailSpec';
import { isRegisteredAuditAction } from '../src/lib/auditActionLabels';

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');
const line = (d: ReturnType<typeof renderAuditDetail>, label: string) => d.lines.find(([l]) => l === label)?.[1];

// ═════════════════════════════════════════════════════════════════════════════
// 审计详情渲染(T31,2026-09-21 · 盘点 #20):金额单位与人话
// ═════════════════════════════════════════════════════════════════════════════
//
// 这里每条用例喂的都是**库里真实会有的形状**(取自各写审计的调用点,见每条注释里的出处),
// 不是编出来的:渲染口径写错在「字段名」或「单位」上,喂假形状是发现不了的。
// 纯函数测试**不替界面下结论**(纪律 ②⁗)—— 页面上长什么样在实机那一步看。

// ── 专用渲染器:每个动作一条 ─────────────────────────────────────────────────

test('user.adjust:金额是「分」,渲染成美元并带正负号(库里 amount 是最小单位整数串)', () => {
  // 出处:`adminAdjust.ts` `metadata: { currency, amount: minor.toString(), reason, opRef }`
  const add = renderAuditDetail('user.adjust', { currency: 'USD', amount: '5000', reason: '补发活动奖励', opRef: 'adj-20260921-01' });
  assert.equal(line(add, '金额'), '+$50.00', '5000 是分,不是 5000 元');
  assert.equal(line(add, '原因'), '补发活动奖励');
  assert.equal(line(add, '操作编号'), 'adj-20260921-01');
  assert.ok(!add.summary.includes('5000'), '详情里还留着原始的 5000');
  assert.ok(add.dedicated);

  const sub = renderAuditDetail('user.adjust', { currency: 'USD', amount: '-12345', reason: '冲回多发', opRef: 'x' });
  assert.equal(line(sub, '金额'), '-$123.45');
  // 大额:千分位在字符串上插,不走 Number
  assert.equal(line(renderAuditDetail('user.adjust', { currency: 'USD', amount: '99999999999', reason: 'r', opRef: 'o' }), '金额'), '+$999,999,999.99');
});

test('user.adjust:非美元币种按它自己的小数位换算,不当成分', () => {
  // USDT 内部刻度是 8 位:150000000 = 1.5 USDT;当成分会显示成 $1,500,000.00
  const d = renderAuditDetail('user.adjust', { currency: 'USDT', amount: '150000000', reason: 'r', opRef: 'o' });
  assert.equal(line(d, '金额'), '+1.50 USDT');
  // 币种不认识:原样带「最小单位」,不猜
  const unknown = renderAuditDetail('user.adjust', { currency: 'XYZ', amount: '150', reason: 'r', opRef: 'o' });
  assert.match(line(unknown, '金额') ?? '', /150 XYZ\(最小单位\)/);
});

test('user.adjust.rejected:被拒的那条 —— 原因放在最前,金额是运营输入的小数原文(不是分)', () => {
  // 出处:`adminAdjust.ts` 被拒 `metadata: { currency, amountInput, reason, opRef }` + `writeRejectionAudit` 加的 `rejectReason`
  const d = renderAuditDetail('user.adjust.rejected', {
    currency: 'USD', amountInput: '50.00', reason: '客诉补偿', opRef: 'o1', rejectReason: '超过单笔调整上限',
  });
  assert.deepEqual(d.lines[0], ['被拒原因', '超过单笔调整上限']);
  assert.equal(line(d, '输入金额'), '$50.00');
  assert.equal(line(d, '金额'), undefined, '被拒的行没有「金额(分)」这个字段,不该凭空显示');
  assert.ok(d.dedicated, '被拒形态应当走基础动作的渲染器');
});

test('user.adjust.pending_approval:转审批的那条 —— 开头说明要几个人批', () => {
  // 出处:`writePendingApprovalAudit` 加的 `approvalId` / `requiredCount`
  const d = renderAuditDetail('user.adjust.pending_approval', {
    currency: 'USD', amount: '250000', reason: '大额补偿', opRef: 'o2', approvalId: 'apv_1', requiredCount: 2,
  });
  assert.deepEqual(d.lines[0], ['待审批', '需 2 人批准']);
  assert.equal(line(d, '金额'), '+$2,500.00');
  assert.ok(!d.summary.includes('apv_1'), '审批单内部编号不该出现在详情格里(原文里有)');
});

test('deposit.credit:人工确认到账 —— 订单金额是币种小数串,折合美元是分', () => {
  // 出处:`manualDepositRun.ts` creditConfirm 的 metadata(法币)
  const d = renderAuditDetail('deposit.credit', {
    method: 'fiat', amount: '700.00', currency: 'CNY', reason: '对账确认已收款', receivedAmount: '698.50', usdCents: '9650',
  });
  assert.equal(line(d, '充值方式'), '法币');
  assert.equal(line(d, '订单金额'), '700.00 CNY');
  assert.equal(line(d, '实到金额'), '698.50 CNY');
  assert.equal(line(d, '折合美元'), '$96.50');
  // 美元订单的金额也走 formatUsd,不自己拼 `$`
  assert.equal(line(renderAuditDetail('deposit.credit', { method: 'crypto', amount: '1500.5', currency: 'USD', reason: 'r' }), '订单金额'), '$1,500.50');
  // 转审批:载荷里的 source 变成来源
  assert.equal(line(renderAuditDetail('deposit.credit.pending_approval', { source: 'crypto_confirm', amount: '10', currency: 'USD', reason: 'r', approvalId: 'a', requiredCount: 1 }), '来源'), '加密确认到账');
});

test('deposit.manualCredit:手工补记 —— 链上哈希 / 网络 / 结果,不显示不认识的字段', () => {
  // 出处:`manualDepositRun.ts` creditManual 的 metadata
  const d = renderAuditDetail('deposit.manualCredit', {
    network: 'arbitrum', txHash: '0xabc', amount: '25', reason: '节点漏扫', result: 'credited', someFutureField: 'zzz',
  });
  assert.equal(line(d, '网络'), 'arbitrum');
  assert.equal(line(d, '链上哈希'), '0xabc');
  assert.equal(line(d, '结果'), '已入账');
  assert.ok(!d.summary.includes('zzz'), '专用渲染器把不认识的字段也显示出来了 —— 它们只该出现在原文里');
  assert.ok(d.raw.includes('someFutureField'), '原文里要留着所有字段');
});

// ⚠️ 原「lottery.reverse」(六合彩整期冲正)半条用例已随该功能整体下线(2026-09-22)一并删除。
test('deposit.reverse:冲正', () => {
  // 出处:`deposits/[id]/route.ts` reverse 的 metadata
  const dep = renderAuditDetail('deposit.reverse', { method: 'crypto', amount: '88', currency: 'USD', reason: '重复入账' });
  assert.equal(line(dep, '冲正金额'), '$88.00');
  assert.equal(line(dep, '原因'), '重复入账');
});

test('withdrawal.approve / reject:金额是分', () => {
  // 出处:`withdrawals.ts` approve `{ amount, currency, riskReviewed, payout }` / reject `{ amount, reason }`
  const ok = renderAuditDetail('withdrawal.approve', { amount: '150000', currency: 'USD', riskReviewed: true, payout: false });
  assert.equal(line(ok, '提现金额'), '$1,500.00');
  assert.equal(line(ok, '经风控复核'), '是');
  assert.equal(line(ok, '链上自动出款'), '否');
  const no = renderAuditDetail('withdrawal.reject', { amount: '1', reason: '收款地址存疑' });
  assert.equal(line(no, '提现金额'), '$0.01');
  assert.equal(line(no, '驳回原因'), '收款地址存疑');
});

test('payout.sent / payout.fail:打款', () => {
  assert.equal(line(renderAuditDetail('payout.sent', { txHash: '0xdeadbeef' }), '交易哈希'), '0xdeadbeef');
  assert.equal(line(renderAuditDetail('payout.fail', { reason: '广播失败,已退回' }), '失败原因'), '广播失败,已退回');
});

test('approval.*:审批 —— 申请事项显示中文名,已批人数 / 是否达标', () => {
  // 出处:`approvals.ts` submit `{ actionKey, targetId, requiredCount, payloadHash }` / approve `{ approvals, required, satisfied }` / reject `{ reason }`
  const sub = renderAuditDetail('approval.submit', { actionKey: 'user.adjust', targetId: 'u1', requiredCount: 2, payloadHash: 'h' });
  // 申请事项取**审批动作自己的中文名**(零依赖叶子 `approvalLabels`,T42;原来借审计动作名表,
  // 于是 `user.adjust` 显示成审计那边的「人工调整余额」,而不是审批页上的「调整用户余额」,不是审计动作键的更是原样显示英文键)
  assert.equal(line(sub, '申请事项'), '调整用户余额', '申请事项还是英文键 / 没取审批自己的中文名');
  assert.equal(line(renderAuditDetail('approval.submit', { actionKey: 'promo.activate', requiredCount: 1 }), '申请事项'), '启用营销活动');
  // 叶子里不认识的键(已下线的动作留在历史单里)才原样显示键 —— 不假装翻译
  assert.equal(line(renderAuditDetail('approval.submit', { actionKey: 'retired.action', requiredCount: 1 }), '申请事项'), 'retired.action');
  assert.equal(line(sub, '需批准人数'), '2');
  const ap = renderAuditDetail('approval.approve', { approvals: 1, required: 2, satisfied: false });
  assert.equal(line(ap, '已批准'), '1 / 2 人');
  assert.equal(line(ap, '已达标并进入执行'), '否');
  assert.equal(line(renderAuditDetail('approval.reject', { reason: '金额不符' }), '驳回原因'), '金额不符');
});

test('放松管控保存(改前改后):tenant.limits.update —— 每项「改前 → 改后」,放松项标出来', () => {
  // 出处:`tenant/route.ts` `metadata: { summary, changes, weakened, weakenedPaths }`,changes 是 `ConfigChange`
  const d = renderAuditDetail('tenant.limits.update', {
    summary: '单笔最高投注 $5,000.00 → $200.00;单笔调整余额上限 $1,000.00 → $500,000.00',
    changes: [
      { path: 'gameLimits.maxBetCents', label: '单笔最高投注', from: '$5,000.00', to: '$200.00', gate: true, weakened: false },
      { path: 'adjustLimits.maxPerTxCents', label: '单笔调整余额上限', from: '$1,000.00', to: '$500,000.00', gate: true, weakened: true },
    ],
    weakened: true, weakenedPaths: ['adjustLimits.maxPerTxCents'],
  });
  assert.equal(line(d, '单笔最高投注'), '$5,000.00 → $200.00');
  assert.equal(line(d, '单笔调整余额上限(放松)'), '$1,000.00 → $500,000.00');
  assert.ok(line(d, '放松管控'), '含放松项时开头要有一行说明');
  // 详情格那一行:有 summary 就显示它(带放松标记),逐项在悬停里
  assert.equal(d.summary, '放松管控:单笔最高投注 $5,000.00 → $200.00;单笔调整余额上限 $1,000.00 → $500,000.00');
});

test('放松管控保存:转审批那条没有 changes,只有 summary —— 不显示成空', () => {
  const d = renderAuditDetail('tenant.limits.update.pending_approval', {
    weakened: true, weakenedPaths: ['gameLimits.maxBetCents'], summary: '单笔最高投注 $200.00 → $5,000.00', approvalId: 'a1', requiredCount: 2,
  });
  assert.deepEqual(d.lines[0], ['待审批', '需 2 人批准']);
  assert.equal(line(d, '摘要'), '单笔最高投注 $200.00 → $5,000.00');
});

test('六合彩赔率:lottery.setDrawOdds / lottery.saveConfig 与租户设置同一个渲染(带期号)', () => {
  const d = renderAuditDetail('lottery.setDrawOdds', {
    issue: '2026091', summary: 'x',
    changes: [{ path: 'lottery.draw.d1.tema.odds.01', label: '六合彩 第 2026091 期 · 特码 · 赔率 01', from: '1:48', to: '1:98', gate: false, weakened: true }],
    weakened: true,
  });
  assert.equal(line(d, '期号'), '2026091');
  assert.equal(line(d, '六合彩 第 2026091 期 · 特码 · 赔率 01(放松)'), '1:48 → 1:98');
  assert.ok(renderAuditDetail('lottery.saveConfig', { enabled: true, changes: [] }).dedicated);
});

test('平台改租户基础配置:tenant.config —— 改前改后 + 脱敏项单列', () => {
  const d = renderAuditDetail('tenant.config', {
    summary: '租户名称 旧名 → 新名',
    changes: [{ path: 'tenant.name', label: '租户名称', from: '旧名', to: '新名', gate: false, weakened: false }],
    redactedPaths: ['custody.payoutSecret'],
  });
  assert.equal(line(d, '租户名称'), '旧名 → 新名');
  assert.equal(line(d, '已修改(内容不记录)'), 'custody.payoutSecret');
});

test('user.ban / user.unban:批量与来自风控页的说清楚;什么都没有就是占位', () => {
  // 出处:`adminUserBulk.ts` `{ bulk: true, batchSize }` / `risk/route.ts` `{ via: 'risk', flagId }` / 用户管理单个封禁没有 metadata
  assert.equal(line(renderAuditDetail('user.ban', { bulk: true, batchSize: 37 }), '方式'), '批量操作(本批 37 人)');
  const viaRisk = renderAuditDetail('user.unban', { via: 'risk', flagId: 'f1' });
  assert.equal(line(viaRisk, '来源'), '风控告警页');
  assert.equal(line(viaRisk, '告警编号'), 'f1');
  assert.equal(renderAuditDetail('user.ban', {}).summary, EMPTY_DETAIL);
});

test('operator.2fa_reset:被重置的账号 / 是不是超管 / 原因', () => {
  // 出处:`operators/[id]/reset-2fa/route.ts` `{ reason, email, wasSuper }`
  const d = renderAuditDetail('operator.2fa_reset', { reason: '换手机丢了', email: 'ops@x.com', wasSuper: false });
  assert.equal(line(d, '被重置的账号'), 'ops@x.com');
  assert.equal(line(d, '是超级管理员'), '否');
  assert.equal(line(d, '原因'), '换手机丢了');
});

test('收款地址黑名单:增删各一条,拦截提现的尝试也认', () => {
  // 出处:`blockedWithdrawalAddresses.ts` add / remove `{ family, address, reason, operatorId, operator }` · 拦截 `{ userId, family, address, blockId }`
  const add = renderAuditDetail('withdrawal.address_block.add', { family: 'EVM', address: '0xAbC', reason: '涉诈', operatorId: 'op1', operator: 'a@x.com' });
  assert.equal(line(add, '地址'), '0xAbC');
  assert.equal(line(add, '原因'), '涉诈');
  assert.equal(line(add, '操作人'), 'a@x.com');
  assert.equal(line(renderAuditDetail('withdrawal.address_block.remove', { family: 'TRON', address: 'T123', reason: '误拉黑', operatorId: 'o', operator: 'b@x.com' }), '地址类型'), 'TRON');
  const hit = renderAuditDetail('withdrawal.address_block.rejected', { userId: 'u9', family: 'EVM', address: '0xAbC', blockId: 'b1', rejectReason: '收款地址在本租户黑名单中' });
  assert.deepEqual(hit.lines[0], ['被拒原因', '收款地址在本租户黑名单中']);
  assert.equal(line(hit, '玩家'), 'u9');
});

// ── 专用渲染器的通用性质 ────────────────────────────────────────────────────

test('专用渲染器:缺字段不崩、不显示空行;字段值是奇怪类型也不崩', () => {
  for (const action of DEDICATED_AUDIT_ACTIONS) {
    const empty = renderAuditDetail(action, { unrelated: 1 });
    assert.ok(empty.dedicated, `${action} 应走专用渲染器`);
    assert.equal(empty.summary, EMPTY_DETAIL, `${action}:一个认识的字段都没有时应显示占位,而不是空串 / 一堆空标签`);
    // 值是对象 / 数组 / null / 布尔 —— 不许抛
    const weird = renderAuditDetail(action, { amount: { a: 1 }, reason: ['x'], txHash: null, changes: 'not-an-array', currency: 5, method: true });
    assert.ok(Array.isArray(weird.lines));
    for (const [label, value] of weird.lines) {
      assert.ok(label.length > 0 && value.length > 0, `${action} 渲染出了空标签或空值`);
    }
  }
});

test('专用渲染器登记:每个键都是登记过的审计动作(拼错了它永远走不到)', () => {
  assert.ok(DEDICATED_AUDIT_ACTIONS.length >= 20, `专用渲染器只有 ${DEDICATED_AUDIT_ACTIONS.length} 个`);
  const bad = DEDICATED_AUDIT_ACTIONS.filter((a) => !isRegisteredAuditAction(a));
  assert.deepEqual(bad, [], `这些专用渲染器挂在没登记的动作上:${bad.join(' / ')}`);
});

// ── 回落:键: 值 的紧凑列表 ─────────────────────────────────────────────────

test('回落:没有专用渲染器的动作 —— 不再是 JSON 花括号原文,嵌套压成一行 a.b: x', () => {
  const d = renderAuditDetail('banner.update', { id: 'b1', fields: { title: '新标题', sort: 3 }, tags: ['a', 'b'], on: true, note: null });
  assert.equal(d.dedicated, false);
  assert.equal(line(d, 'id'), 'b1');
  assert.equal(line(d, 'fields.title'), '新标题');
  assert.equal(line(d, 'fields.sort'), '3');
  assert.equal(line(d, 'tags'), 'a、b');
  assert.equal(line(d, 'on'), '是');
  assert.equal(line(d, 'note'), EMPTY_DETAIL);
  assert.ok(!/[{}"]/.test(d.summary), `回落的摘要里还有 JSON 花括号 / 引号:${d.summary}`);
  assert.ok(d.raw.startsWith('{'), '原文要保留(缩进 JSON),页面上可展开');
});

test('回落:有 summary 字段的(租户配置类)详情格只显示那一句人话,其余进悬停', () => {
  const d = renderAuditDetail('tenant.referral_turnover.started', { summary: '推广佣金新规则起算:从 2026-09-01 起', since: '2026-09-01' });
  assert.equal(d.summary, '推广佣金新规则起算:从 2026-09-01 起');
  assert.equal(line(d, 'since'), '2026-09-01');
});

test('回落:被拒 / 待审批的未登记专用渲染的动作,也把 rejectReason / approvalId 摘出来放开头', () => {
  const rej = renderAuditDetail('game.publish.rejected', { code: 'g1', rejectReason: '游戏已下线' });
  assert.deepEqual(rej.lines[0], ['被拒原因', '游戏已下线']);
  assert.equal(line(rej, 'rejectReason'), undefined, 'rejectReason 被重复显示成了普通字段');
  assert.equal(line(rej, 'code'), 'g1');
  const pend = renderAuditDetail('game.publish.pending_approval', { code: 'g1', approvalId: 'a', requiredCount: 3 });
  assert.deepEqual(pend.lines[0], ['待审批', '需 3 人批准']);
  assert.equal(line(pend, 'approvalId'), undefined);
});

test('回落:长值截断、条目过多截断并说清还有多少,原文不受影响', () => {
  const long = renderAuditDetail('promo_rule.save', { name: 'x'.repeat(500) });
  assert.ok((line(long, 'name') ?? '').length <= 125, '长值没截断');
  assert.ok(long.raw.includes('x'.repeat(500)), '原文被截断了');
  const many: Record<string, number> = {};
  for (let i = 0; i < 80; i++) many[`k${i}`] = i;
  const d = renderAuditDetail('promo_rule.save', many);
  assert.ok(d.lines.length <= 42, `条目没截断:${d.lines.length} 行`);
  assert.match(d.lines[d.lines.length - 1][1], /另有 \d+ 项/);
});

test('空 / 非对象的 metadata:显示占位,不崩', () => {
  for (const m of [null, undefined, {}, [], '']) {
    const d = renderAuditDetail('anything.here', m);
    assert.equal(d.summary, EMPTY_DETAIL);
    assert.deepEqual(d.lines, []);
    assert.equal(d.raw, '');
  }
  const str = renderAuditDetail('anything.here', '一段历史文本');
  assert.equal(str.summary, '一段历史文本');
  assert.equal(renderAuditDetail('anything.here', 42).summary, '42');
});

test('原型链上的动作名不会走到「专用渲染器」', () => {
  for (const a of ['constructor', 'toString', '__proto__']) {
    assert.equal(renderAuditDetail(a, { x: 1 }).dedicated, false);
  }
});

// ── 接线 ────────────────────────────────────────────────────────────────────

test('接线:审计页的详情格真的走 renderAuditDetail(不是自己再算一遍),且带「展开原文」', () => {
  const page = read('src/app/admin/audit/AuditTable.tsx');
  // TW1:渲染入口多了租户时区偏移(时刻类详情要按租户时区显示);意图不变 —— 详情格调纯层,不自己算。
  assert.match(page, /renderAuditDetail\(action, metadata, tzOffsetMin\)/, '详情格没走纯层渲染');
  assert.match(page, /展开原文/, '页面上没有「展开原文」—— 原文看不到了');
  assert.ok(!/JSON\.stringify\(meta/.test(page), '页面又自己 JSON.stringify 详情了');
  // 两侧页面共用同一个组件(只搬不抄)
  assert.match(read('src/app/platform/audit/page.tsx'), /from '@\/app\/admin\/audit\/AuditTable'/, '平台侧不再引共用的 AuditTable');
});
