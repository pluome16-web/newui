import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EH_REFUND_TYPE, planEhRefund, planEhResettle, planEhReopenRound,
  type EhRoundRow, type EhRefundOutcome, type EhRefundPlan,
} from '../src/lib/ehRefundSpec';

// EliteHubz 退款族判定层。**权威是对方文档 v1.19.4 §2.6 / §2.7 / §2.12**
// (本机 `~/Documents/project/baowang/游戏对接/`,不入库)。
//
// 下面前四条是把对方文档里那**四个 Explainer 的回调序列原样喂进去复算**,
// 断言每一步的方向与金额,并且**最终数字必须与文档写的一致**
// (正常重结算 → 总赢 100;Unsettle-before-settle → 总赢 100;
//  Reopen RestorePrevWin=true → 余额 50;false → 余额 0)。
//
// 为什么要复算而不是逐条对着表写断言:退款族每一条都会把余额压成负数,
// 而「取消整局 = 退本金**并收回已派彩**」这件事只在示例的 `(+10−50)` 里写着 ——
// 照子类型表逐条实现很容易只退本金,那样玩家白拿一笔派彩,账目还全对。

function ok(o: EhRefundOutcome, why: string): EhRefundPlan {
  assert.equal(o.ok, true, `${why} —— 被拒了:${o.ok ? '' : `${o.code} ${o.message}`}`);
  return o as EhRefundPlan;
}

/**
 * 把一份判定结果**应用**到局面上,像 T06 的钱包那样:更新各行的已冲抵额、
 * 需要时追加新行,并返回余额变动。这样才能把一整条回调序列跑完 ——
 * 单步断言证明不了「四步之后余额是多少」,而文档给的正是最后那个数。
 */
function apply(rows: EhRoundRow[], p: EhRefundPlan, newTxRef?: string): bigint {
  for (const leg of p.legs) {
    if (leg.refTxRef === null) {
      if (leg.kind === 'payWin') rows.push({ txRef: newTxRef ?? `w${rows.length}`, type: 'WIN', amountCents: leg.amountCents, refundedCents: 0n });
      continue;
    }
    const row = rows.find((r) => r.txRef === leg.refTxRef)!;
    if (leg.kind === 'refundBet' || leg.kind === 'clawbackWin') row.refundedCents += leg.amountCents;
    if (leg.kind === 'redeductBet' || leg.kind === 'restoreWin') row.refundedCents -= leg.amountCents;
  }
  return p.deltaCents;
}

test('对方 §2.7 Explainer ①「正常重结算流」复算 → 总赢 100', () => {
  // 1. /deduct bet 10 (-10)  2. /win 50 (+50)  3. /win resettle 100, refundPreviousWin=true (-50+100)
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 0n },
  ];
  let paidWin = 5_000n; // 第 2 步已派

  const p = ok(planEhResettle({ amountCents: 10_000n, refundPreviousWin: true, rows }), 'Resettle 应受理');
  // 先收回上一笔 50,再派新的 100 —— 两条腿,顺序承重(分两笔发的话中间那一刻余额虚高)
  assert.deepEqual(p.legs.map((l) => [l.kind, l.amountCents]), [['clawbackWin', 5_000n], ['payWin', 10_000n]]);
  assert.equal(p.deltaCents, 5_000n, '净变动 = -50 + 100');
  paidWin += apply(rows, p, 'w2');

  assert.equal(paidWin, 10_000n, '对方文档:Total win = 100');
});

test('对方 §2.7 Explainer ②「Unsettle before settle 流」复算 → 总赢 100', () => {
  // 1. bet 10  2. win 30 (+30)  3. /refund unsettle -30 (-30)  4. resettle 100, refundPreviousWin=false (+100)
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'w1', type: 'WIN', amountCents: 3_000n, refundedCents: 0n },
  ];
  let paidWin = 3_000n;

  const un = ok(planEhRefund({
    type: EH_REFUND_TYPE.UNSETTLE, amountCents: -3_000n, originalTxRef: 'w1', rows,
  }), 'Unsettle 应受理');
  assert.equal(un.deltaCents, -3_000n, 'Unsettle 按回调 Amount 收回 30');
  assert.equal(un.allowNegative, true, '收回派彩要允许负余额(对方 §2.7 明写 negative balance supported)');
  paidWin += apply(rows, un);

  const re = ok(planEhResettle({ amountCents: 10_000n, refundPreviousWin: false, rows }), 'Resettle 应受理');
  assert.deepEqual(re.legs.map((l) => l.kind), ['payWin'], 'refundPreviousWin=false → 不收回,只派新彩');
  assert.equal(re.deltaCents, 10_000n);
  paidWin += apply(rows, re, 'w2');

  assert.equal(paidWin, 10_000n, '对方文档:Total win = 100');
});

test('对方 §2.12 Explainer ③ Reopen RestorePrevWin=true → 余额 50', () => {
  // 0. 余额 10  1. bet 10 (-10)  2. win 50 (+50)  3. cancelRound (+10-50)  4. reopen true (-10+50)
  let balance = 1_000n;
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 0n },
  ];
  balance += -1_000n + 5_000n; // 前两步

  const cancel = ok(planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND, amountCents: 0n, originalTxRef: null, rows }), '取消整局应受理');
  assert.deepEqual(cancel.legs.map((l) => [l.kind, l.amountCents]), [['refundBet', 1_000n], ['clawbackWin', 5_000n]],
    '取消整局 = 退本金**并收回已派彩**,不是只退本金');
  assert.equal(cancel.deltaCents, -4_000n, '对方文档写的就是 (+10-50)');
  assert.equal(cancel.scope, 'round', '整局冲正 —— T06 据此调 reverseRoundEffects');
  balance += apply(rows, cancel);
  assert.equal(balance, 1_000n, '取消后余额回到 $10(文档第 3 步)');

  const reopen = ok(planEhReopenRound({ restorePrevWin: true, rows }), '重开应受理');
  assert.deepEqual(reopen.legs.map((l) => [l.kind, l.amountCents]), [['redeductBet', 1_000n], ['restoreWin', 5_000n]]);
  assert.equal(reopen.deltaCents, 4_000n, '对方文档:(-10+50)');
  balance += apply(rows, reopen);

  assert.equal(balance, 5_000n, '对方文档:current balance $50');
});

test('对方 §2.12 Explainer ④ Reopen RestorePrevWin=false → 余额 0', () => {
  let balance = 1_000n;
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 0n },
  ];
  balance += -1_000n + 5_000n;
  balance += apply(rows, ok(planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND, amountCents: 0n, originalTxRef: null, rows }), '取消整局'));

  const reopen = ok(planEhReopenRound({ restorePrevWin: false, rows }), '重开应受理');
  assert.deepEqual(reopen.legs.map((l) => [l.kind, l.amountCents]), [['redeductBet', 1_000n]], 'false → 只重扣本金,不恢复派彩');
  assert.equal(reopen.deltaCents, -1_000n, '对方文档:(-10)');
  assert.equal(reopen.allowNegative, true, '重扣本金可能把余额压成负 —— 对方 §2.12 明写 negative balance supported');
  balance += apply(rows, reopen);

  assert.equal(balance, 0n, '对方文档:current balance $0');
});

// ── 多笔退款:合计不超未退回部分 ───────────────────────────────────────────────
// 这三条**分开断言**:合并成「两笔放行且第三笔被拒」一条的话,把上限判定整条拆掉
// 仍可能因为别的分支先命中而绿(纪律 ②‴)。

test('多笔退款 ①:第一笔 60 放行(未退回 100)', () => {
  const rows: EhRoundRow[] = [{ txRef: 'w1', type: 'WIN', amountCents: 10_000n, refundedCents: 0n }];
  const p = ok(planEhRefund({ type: EH_REFUND_TYPE.UNSETTLE, amountCents: -6_000n, originalTxRef: 'w1', rows }), '第一笔应放行');
  assert.equal(p.deltaCents, -6_000n);
});

test('多笔退款 ②:第二笔 40 放行,两笔合计正好等于原额', () => {
  const rows: EhRoundRow[] = [{ txRef: 'w1', type: 'WIN', amountCents: 10_000n, refundedCents: 6_000n }];
  const p = ok(planEhRefund({ type: EH_REFUND_TYPE.UNSETTLE, amountCents: -4_000n, originalTxRef: 'w1', rows }), '第二笔应放行(合计正好等于原额)');
  assert.equal(p.deltaCents, -4_000n);
});

test('多笔退款 ③:第三笔任意金额被拒 —— 已经冲干净了', () => {
  const rows: EhRoundRow[] = [{ txRef: 'w1', type: 'WIN', amountCents: 10_000n, refundedCents: 10_000n }];
  const o = planEhRefund({ type: EH_REFUND_TYPE.UNSETTLE, amountCents: -1n, originalTxRef: 'w1', rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'ALREADY_REVERSED');
});

test('多笔退款 ④:单笔就超过未退回部分 → 拒,不按对方数发', () => {
  const rows: EhRoundRow[] = [{ txRef: 'w1', type: 'WIN', amountCents: 10_000n, refundedCents: 6_000n }];
  const o = planEhRefund({ type: EH_REFUND_TYPE.UNSETTLE, amountCents: -5_000n, originalTxRef: 'w1', rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'EXCEEDS_REMAINING');
  assert.match(o.ok === false ? o.message : '', /4000/, '拒绝原因要写清还剩多少 —— 运营看不懂的拒绝等于静默失败');
});

// ── Amount 与我方算出的不符 → 拒 BAD_PARAMETER,各一条 ────────────────────────

test('Amount 不符 ①:Cancel round 带了非 0 的 Amount → 拒', () => {
  const rows: EhRoundRow[] = [{ txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n }];
  const o = planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND, amountCents: 500n, originalTxRef: null, rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'BAD_PARAMETER', '对方 §2.7:Cancel round 的 Amount 恒为 0,金额由我方算');
});

test('Amount 不符 ②:Unsettle 带了正数 Amount → 拒', () => {
  const rows: EhRoundRow[] = [{ txRef: 'w1', type: 'WIN', amountCents: 10_000n, refundedCents: 0n }];
  const o = planEhRefund({ type: EH_REFUND_TYPE.UNSETTLE, amountCents: 3_000n, originalTxRef: 'w1', rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'BAD_PARAMETER', '对方 §2.7:Unsettle 的 Amount 恒为负');
});

test('Amount 不符 ③:Cancel round transaction 带了非 0 的 Amount → 拒', () => {
  const rows: EhRoundRow[] = [{ txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n }];
  const o = planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND_TXN, amountCents: -1n, originalTxRef: 'b1', rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'BAD_PARAMETER');
});

test('Release reserve → 拒,且原因人话可读', () => {
  const o = planEhRefund({ type: EH_REFUND_TYPE.RELEASE_RESERVE, amountCents: 0n, originalTxRef: null, rows: [] });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'UNSUPPORTED');
  assert.match(o.ok === false ? o.message : '', /Reserve/, '拒绝原因要说得出为什么 —— 906 计数旁边那句话是运营唯一能看到的解释');
});

// ── 其余子类型 ────────────────────────────────────────────────────────────────

test('Cancel round transaction:原交易是 BET → 退本金,玩家 +,不需要负余额', () => {
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'b2', type: 'BET', amountCents: 7_000n, refundedCents: 0n },
  ];
  const p = ok(planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND_TXN, amountCents: 0n, originalTxRef: 'b2', rows }), '应受理');
  assert.equal(p.deltaCents, 7_000n, '只退指定的那一笔,不碰同局其它注');
  assert.equal(p.allowNegative, false, '退钱给玩家不该开负余额 —— allowNegative 多开一处就多一处被照抄的先例');
  assert.equal(p.scope, 'transaction');
});

test('Cancel round transaction:原交易是 WIN → 收回派彩,允许负余额', () => {
  const rows: EhRoundRow[] = [{ txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 0n }];
  const p = ok(planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND_TXN, amountCents: 0n, originalTxRef: 'w1', rows }), '应受理');
  assert.equal(p.deltaCents, -5_000n);
  assert.equal(p.allowNegative, true);
});

test('Cancel round transaction:原交易不在该局 → TXN_NOT_FOUND(不静默当成功)', () => {
  const o = planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND_TXN, amountCents: 0n, originalTxRef: '不存在', rows: [{ txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n }] });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'TXN_NOT_FOUND');
});

test('Unsettle:原交易是 BET 而不是 Win/Resettle → 拒', () => {
  const rows: EhRoundRow[] = [{ txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n }];
  const o = planEhRefund({ type: EH_REFUND_TYPE.UNSETTLE, amountCents: -500n, originalTxRef: 'b1', rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'BAD_PARAMETER', '对方 §2.7:Unsettle 的原交易必须是 Win 或 Resettle');
});

test('Adjust 正数:按回调金额加钱,并标记要过无锚入账阈值闸', () => {
  const p = ok(planEhRefund({ type: EH_REFUND_TYPE.ADJUST, amountCents: 12_345n, originalTxRef: null, rows: [] }), '应受理');
  assert.equal(p.deltaCents, 12_345n);
  assert.equal(p.needsUnanchoredGate, true, 'Adjust 正数没有前置下注 —— 与 /wallet Credit 同一类风险,必须过 §3.2 的闸');
  assert.equal(p.allowNegative, false);
});

test('Adjust 负数:扣款,允许负余额,不过无锚闸', () => {
  const p = ok(planEhRefund({ type: EH_REFUND_TYPE.ADJUST, amountCents: -12_345n, originalTxRef: null, rows: [] }), '应受理');
  assert.equal(p.deltaCents, -12_345n);
  assert.equal(p.needsUnanchoredGate, false, '扣款侧不过入账闸(PRD §3.2:闸只管入账侧)');
  assert.equal(p.allowNegative, true);
});

test('Adjust 金额 0 → 拒(对方 §2.7:< 0 或 > 0)', () => {
  const o = planEhRefund({ type: EH_REFUND_TYPE.ADJUST, amountCents: 0n, originalTxRef: null, rows: [] });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'BAD_PARAMETER');
});

test('Cancel round:该局在我方库内一行都没有 → TXN_NOT_FOUND', () => {
  const o = planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND, amountCents: 0n, originalTxRef: null, rows: [] });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'TXN_NOT_FOUND');
});

test('Cancel round:已全部冲抵过 → ALREADY_REVERSED(不再发第二次)', () => {
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 1_000n },
    { txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 5_000n },
  ];
  const o = planEhRefund({ type: EH_REFUND_TYPE.CANCEL_ROUND, amountCents: 0n, originalTxRef: null, rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'ALREADY_REVERSED');
});

test('Reopen:该局没被取消过 → NOT_CANCELLED(否则等于凭空扣一笔本金)', () => {
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 0n },
  ];
  const o = planEhReopenRound({ restorePrevWin: true, rows });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'NOT_CANCELLED');
});

test('Resettle:该局上一笔 WIN 已被 Unsettle 收干净 → 不重复收回,只派新彩', () => {
  // 这正是 Explainer ② 的形态。重复收回的话玩家凭空少一笔,而账目仍然自洽。
  // 2026-09-15(T01):夹具补上 BET 行 —— 重新结算从这天起要求局内有下注,原夹具只摆了派彩行,
  // 那是一个现实里不会出现的「只有派彩没有注」的局(新规则下它恰恰该被拒,见下方「零下注」那条)。
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'w1', type: 'WIN', amountCents: 3_000n, refundedCents: 3_000n },
  ];
  const p = ok(planEhResettle({ amountCents: 10_000n, refundPreviousWin: true, rows }), '应受理');
  assert.deepEqual(p.legs.map((l) => l.kind), ['payWin']);
  assert.equal(p.deltaCents, 10_000n);
});

test('Resettle:一局结算多次时,收回的是**当前生效的那一笔**派彩', () => {
  const rows: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n }, // 2026-09-15 T01:局内要有注
    { txRef: 'w1', type: 'WIN', amountCents: 3_000n, refundedCents: 3_000n }, // 早已收回
    { txRef: 'w2', type: 'WIN', amountCents: 8_000n, refundedCents: 0n }, // 当前生效
  ];
  const p = ok(planEhResettle({ amountCents: 10_000n, refundPreviousWin: true, rows }), '应受理');
  assert.deepEqual(p.legs.map((l) => [l.kind, l.refTxRef, l.amountCents]),
    [['clawbackWin', 'w2', 8_000n], ['payWin', null, 10_000n]]);
});

test('未知 refund Type → 拒且归「未实现」那一档(906 + 计数),不静默放行', () => {
  // 勘误(2026-09-15,T01 · 盘点 #14):原断言 `BAD_PARAMETER`(905)。未知子类型是「对方在用我方没实现的能力」,
  // 905 会让它躲开「未实现动词」计数(路由只把 906 记进去)—— 那条旧断言锁住的正是这个漏项。
  const o = planEhRefund({ type: 99, amountCents: 0n, originalTxRef: null, rows: [] });
  assert.equal(o.ok, false);
  assert.equal(o.ok === false && o.code, 'UNSUPPORTED');
});

test('Resettle:局内零下注 → NO_BET(不设上限的入账通道,盘点 #2)', () => {
  // 两种「零下注」各一条:库里什么都没有 · 只有派彩行没有注。合成一条的话只挡住其中一种也照样绿。
  for (const [label, rows] of [
    ['库里一行都没有', [] as EhRoundRow[]],
    ['只有派彩行', [{ txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 0n }] as EhRoundRow[]],
  ] as const) {
    const o = planEhResettle({ amountCents: 10_000n, refundPreviousWin: true, rows });
    assert.equal(o.ok, false, `${label}:零下注的重新结算被受理了 —— 对方发一条就是凭空入账`);
    assert.equal(o.ok === false && o.code, 'NO_BET', `${label}:拒绝码不是 NO_BET`);
  }
  // 反向:取消整局 → 重开之后原 BET 行仍在(refundedCents 已回到 0),照常受理。
  const reopened: EhRoundRow[] = [
    { txRef: 'b1', type: 'BET', amountCents: 1_000n, refundedCents: 0n },
    { txRef: 'w1', type: 'WIN', amountCents: 5_000n, refundedCents: 5_000n },
  ];
  ok(planEhResettle({ amountCents: 3_000n, refundPreviousWin: true, rows: reopened }), '取消 → 重开之后的重新结算应受理');
});

test('本层必须无 IO、无 server-only —— 带它的文件在测试里 import 会让整个文件中止,覆盖归零', () => {
  const src = readFileSync(new URL('../src/lib/ehRefundSpec.ts', import.meta.url), 'utf8');
  // **只判 import 语句,不判散文** —— 文件顶部的注释里就写着 `server-only` 这个词
  // (在解释为什么不引它),扫全文的话断言恒红,而红的理由与要守的事实无关(纪律 ②ʸ)。
  const imports = [...src.matchAll(/^\s*import\s.*$/gm)].map((m) => m[0]).join('\n');
  assert.ok(src.length > 2000, '源文件没读到 —— 守卫在空转');
  assert.doesNotMatch(imports, /['"]server-only['"]/,
    'ehRefundSpec 引了 server-only —— 这份测试会一条都跑不到(2026-08-05 十四个文件实撞)');
  assert.doesNotMatch(imports, /(prisma|node:crypto)/, '判定层不许有 IO / node 内置依赖');
});
