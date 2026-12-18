import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { approvalOutcomeText, OUTCOME_FALLBACK } from '../src/lib/approvalOutcomeText';
import { APPROVAL_ACTION_KEYS } from '../src/lib/approvalSpec';
import { weakenedPathLabel } from '../src/lib/controlRelaxSpec';
import { regionFrom } from './sliceAt';

// TW1(战役「风控与审计整改」,走查 #45):审批页「历史」页签的「结果说明」原来把 `executedMeta` 原样 JSON.stringify:
// 已批准的放松管控单显示 `{"paths":["withdrawal.addressCooldownHours"],"cancelledApprovals":0}`。
// 现在服务端按动作键 + 形状把它译成一句话;**认不出的形状回落成「已执行」,任何情况下都不含 JSON 原文**。
//
// 本文件喂的全是各动作 `execute` **真实会返回的形状**(出处:`approvalActions.ts` 各动作的 return / `manualDepositRun.executedMetaOf`)。
// 两个方向都钉:① 不出现 JSON 记号 ② **已知形状确实说出了关键信息**(否则「恒回落成已执行」也全绿,而那是另一种没用)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const JSON_MARKS = /[{}"\[\]]/;

/** 每个动作键一条真实形状 + 期望文本里必须出现的片段。**键集合必须等于注册表**(新增审批动作而没写结果说明 → 下面那条点名)。 */
const REAL: Record<string, { meta: unknown; payload?: unknown; expect: string[] }[]> = {
  'withdrawal.approve': [{ meta: { status: 'APPROVED' }, expect: ['已放行'] }],
  'user.adjust': [
    { meta: { adjusted: '50.00', currency: 'USD', duplicated: false }, expect: ['已调整余额', '50.00', 'USD'] },
    { meta: { adjusted: '50.00', currency: 'USD', duplicated: true }, expect: ['没有重复'] },
  ],
  'deposit.manualCredit': [
    { meta: { batchId: 'b1', total: 5, matched: 3, unmatched: 1, rejected: 1, rejectedLines: [{ reference: 'r1', reason: '超限' }] }, expect: ['结算导入', '共 5 行', '入账 3 行', '未匹配到订单 1 行', '被拒绝 1 行'] },
    { meta: { status: 'credited', orderId: 'o1' }, expect: ['已入账'] },
    { meta: { status: 'CREDITED', orderId: 'o1' }, expect: ['已入账'] },
    { meta: { status: 'confirming', orderId: 'o1' }, expect: ['等待链上确认'] },
  ],
  'promo.activate': [{ meta: { status: 'ACTIVE', version: 3, progressCleared: 12 }, expect: ['已启用', '规则版本 3', '12 位玩家'] }],
  'control.relax': [
    // 走查 #45 那一条原样
    { meta: { paths: ['withdrawal.addressCooldownHours'], cancelledApprovals: 0 }, expect: ['已生效', '新收款地址冷静期(小时)'] },
    { meta: { paths: ['withdrawal.addressCooldownHours', 'withdrawal.maxUsd'], cancelledApprovals: 2 }, expect: ['新收款地址冷静期(小时)', '单笔最高提现', '撤销了 2 张在途申请'] },
    { meta: { paths: [], voided: [{ drawId: 'd1', reason: '第 2026091 期已封盘' }] }, expect: ['没有改动生效', '1 项因期次已封盘作废'] },
    // 六合彩:名字带期号,取申请内容里存的那一项名字
    {
      meta: { paths: ['lottery.draw.d1.tema.odds.01'], voided: [] },
      payload: { items: [{ path: 'lottery.draw.d1.tema.odds.01', label: '六合彩 第 2026091 期 · 特码 · 赔率 01', from: '1:48', to: '1:98' }] },
      expect: ['已生效', '六合彩 第 2026091 期 · 特码 · 赔率 01'],
    },
  ],
  'lottery.void': [
    { meta: { issue: '2026091', refunded: 40, notified: 12, notifyFailed: 1, profitIfSettledCents: '1000', profitNote: 'x' }, expect: ['已作废第 2026091 期', '退回 40 张注单', '通知 12 位', '1 位玩家通知失败'] },
  ],
  'promo.applicationApprove': [
    { meta: { granted: true, deduped: false }, expect: ['已发放'] },
    { meta: { granted: false, deduped: true }, expect: ['没有重复发放'] },
  ],
  // T30:`applyReviewedClose` 的返回值(`approvalActions.ts` 的 `recon.exceptionClose.execute`)。
  'recon.exceptionClose': [
    { meta: { status: 'CLOSED', closeReason: 'REGISTERED_MERCHANT_WITHDRAWAL' }, expect: ['已按', '登记为商户出金', '关闭差错单'] },
  ],
  // T10e:`merchantWithdrawals.confirmRegistration` 的结果(`approvalActions.ts` 的 `recon.merchantWithdrawalRegister.execute`)。
  'recon.merchantWithdrawalRegister': [
    { meta: { status: 'CONFIRMED', externalRef: 'WD20260702001', amountMinor: '50000', currency: 'CNY' }, expect: ['登记已生效', 'WD20260702001', '扣除'] },
  ],
  // T12a:`inflowClaimRun.executeInflowClaim` 的结果(`approvalActions.ts` 的 `recon.inflowClaim.execute`)。
  'recon.inflowClaim': [
    { meta: { status: 'credited', orderId: 'o1', closed: true, recovered: false }, expect: ['已入账给玩家', 'o1', '已补入账'] },
    { meta: { status: 'credited', orderId: 'o2', closed: false, recovered: false, closeError: '冲突' }, expect: ['已入账给玩家', 'o2', '关单失败'] },
    { meta: { status: 'credited', orderId: 'o3', closed: true, recovered: true }, expect: ['此前已入账', '补关'] },
  ],
};

test('① 注册表里每个审批动作都有一条真实形状的用例(新增动作而没写结果说明 → 点名)', () => {
  // 门槛 2026-09-22 由 8 降到 7:「审批闸瘦身」砍掉 notification.broadcast / announcement.edit /
  // user.passwordReset / user.emailUnbind 四个动作(前两个功能本身没删,只是不再需要人批;后两个连同功能本体整体下线)。
  assert.ok(APPROVAL_ACTION_KEYS.length >= 7, `动作清单只剩 ${APPROVAL_ACTION_KEYS.length} 条,守卫可能在空转`);
  for (const k of APPROVAL_ACTION_KEYS) assert.ok(REAL[k], `审批动作 ${k} 没有结果说明的用例 —— 页面上它会显示「已执行」,读不出做了什么`);
  for (const k of Object.keys(REAL)) assert.ok((APPROVAL_ACTION_KEYS as readonly string[]).includes(k), `用例里有注册表没有的动作 ${k}(死键)`);
});

test('② 已知形状:文本里确实出现关键信息(防「恒回落成已执行」也绿)', () => {
  for (const [key, cases] of Object.entries(REAL)) {
    for (const c of cases) {
      const t = approvalOutcomeText(key, c.meta, c.payload);
      assert.ok(t !== null, `${key} ${JSON.stringify(c.meta)} 返回了 null`);
      assert.notEqual(t, OUTCOME_FALLBACK, `${key} ${JSON.stringify(c.meta)} 是真实形状却回落成了「已执行」`);
      for (const part of c.expect) assert.ok(t.includes(part), `${key} 的结果说明「${t}」里没有「${part}」`);
    }
  }
});

test('③ 任何情况下都不含 JSON 原文:真实形状 · 认不出的形状 · 空对象 · 非对象', () => {
  const junk: unknown[] = [{ x: 1 }, {}, { paths: 'not-an-array' }, { paths: [1, 2, { a: 1 }] }, [], ['a'], 'str', 42, true, { nested: { deep: [1, { z: 'q' }] } }];
  for (const [key, cases] of Object.entries(REAL)) {
    for (const c of cases) {
      const t = approvalOutcomeText(key, c.meta, c.payload) as string;
      assert.ok(!JSON_MARKS.test(t), `${key} 的结果说明含 JSON 记号:${t}`);
    }
    for (const j of junk) {
      const t = approvalOutcomeText(key, j);
      assert.ok(t !== null, `${key} 遇到 ${JSON.stringify(j)} 返回了 null(有回写却占位「—」会读成没执行)`);
      assert.ok(!JSON_MARKS.test(t), `${key} 遇到 ${JSON.stringify(j)} 时出现 JSON 记号:${t}`);
    }
  }
  // 已下线的动作键(历史单里还在)同样不出 JSON
  const t = approvalOutcomeText('retired.action', { paths: ['a'], x: { y: 1 } });
  assert.equal(t, OUTCOME_FALLBACK);
});

test('④ 认不出的形状一律回落成「已执行」;没有回写才是 null', () => {
  assert.equal(approvalOutcomeText('control.relax', { x: 1 }), OUTCOME_FALLBACK);
  assert.equal(approvalOutcomeText('control.relax', {}), OUTCOME_FALLBACK);
  assert.equal(approvalOutcomeText('user.adjust', {}), OUTCOME_FALLBACK);
  assert.equal(approvalOutcomeText('promo.activate', { x: 1 }), OUTCOME_FALLBACK);
  assert.equal(approvalOutcomeText('withdrawal.approve', { status: 5 }), OUTCOME_FALLBACK, '字段类型不对不能硬说「已放行」');
  assert.equal(approvalOutcomeText('control.relax', null), null);
  assert.equal(approvalOutcomeText('control.relax', undefined), null);
});

test('⑤ 放松管控的路径名与放松管控登记表同一份(只有 weakenedPathLabel 一份,不另抄)', () => {
  const path = 'withdrawal.addressCooldownHours';
  const t = approvalOutcomeText('control.relax', { paths: [path] });
  assert.ok(t !== null && t.includes(weakenedPathLabel(path)), `结果说明「${t}」里没有登记表里的名字「${weakenedPathLabel(path)}」`);
  // 申请内容里存了这一项的名字时,优先用它(六合彩的名字带期号)
  const t2 = approvalOutcomeText('control.relax', { paths: [path] }, { items: [{ path, label: '申请里存的名字', from: '24', to: '0' }] });
  assert.ok(t2 !== null && t2.includes('申请里存的名字') && !t2.includes(weakenedPathLabel(path)));
});

test('⑥ 接线:审批列表行由服务端调纯函数算出 outcomeText;页面只渲染它、不引纯函数(那条链带 node:crypto)', () => {
  const engine = read('src/lib/approvals.ts');
  const listFn = regionFrom(engine, 'export async function listApprovals(', 'export async function sweepStale(', 'listApprovals');
  assert.match(listFn, /outcomeText: approvalOutcomeText\(r\.actionKey, r\.executedMeta, r\.payload\)/, '列表行没有按动作键 + 回写 + 申请内容算 outcomeText');
  const client = read('src/app/admin/approvals/ApprovalsClient.tsx');
  const clientCode = client.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.doesNotMatch(clientCode, /approvalOutcomeText/, '客户端组件引了纯函数 —— 它的引用链带 node:crypto,next build 会红');
  assert.doesNotMatch(client, /JSON\.stringify\(r\.executedMeta\)/, '页面又把执行回写当 JSON 原文摆出来了');
});

test('⑦ 纯层不引 server-only / prisma(测试与服务端都能直接 import)', () => {
  const src = read('src/lib/approvalOutcomeText.ts').split('\n').filter((l) => /^\s*import\b/.test(l)).join('\n');
  assert.doesNotMatch(src, /server-only|prisma/, '结果说明纯层引了 server-only / prisma');
});
