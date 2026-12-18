import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  selfHealVerdict, selfHealGateOpen, SELF_HEALABLE_KINDS, SELF_HEAL_RESOLVER_KINDS, NEVER_SELF_HEAL_DIMENSIONS, SELF_HEAL_PREFIX_ALLOWLIST, parseAwaitingCreditLines,
  type AwaitingCreditFacts, type OursMissingFacts, type TheirsMissingFacts, type FiatRecheckHealFacts, type PlayerClaimHealFacts,
} from '../src/lib/reconExceptionSelfHealSpec';
import { supportClaimDedupeKey } from '../src/lib/reconExceptionSupportClaimSpec';
import { sgpayOursMissingDedupeKey, sgpayAmountDiffDedupeKey } from '../src/lib/reconStockBackfillSpec';
import { d05RecheckDedupeKey } from '../src/lib/fiatReconSpec';

// 对账差错台 · 系统自愈判定纯层(T37)的单测。任务卡第 4 节「先证明测量工具是对的」明文
// 要求逐格断言、不合成「至少一项」,且「可自愈但没判据的细类」清单要**写死期望集合**——
// 不能从 KIND_REGISTRY 反过来派生再拿去比对 SELF_HEALABLE_KINDS(那样「登记表写错」与
// 「测试断言」会错在一起,谁都测不出谁,与 `reconExceptionSpec.test.ts` 头部注释同一条理由)。

// ── SELF_HEALABLE_KINDS:写死期望,登记表一改这里就红,逼下一个人表态 ──────────────
const EXPECTED_SELF_HEALABLE_KINDS = [
  'ours_missing', 'theirs_missing', 'status_diff', 'recon_unbalanced', 'awaiting_credit', 'player_claim_unverified',
];

test('SELF_HEALABLE_KINDS 与当前可自愈细类集合一致(写死期望,不是从登记表反抄一份)', () => {
  assert.deepEqual([...SELF_HEALABLE_KINDS].sort(), [...EXPECTED_SELF_HEALABLE_KINDS].sort());
});

// ── ours_missing/theirs_missing 在 D01 以外的维度:暂无判据,逐个一格 → no_resolver ──
// (T8a 第③段:D01 已经有判据了,见下面专门的 D01 分组;这里断言的是"没传维度"与
// "维度不是 D01" 两种情况仍然安全地落 no_resolver,不会误闯进 D01 的判据逻辑)
test('ours_missing(不传 dimension)→ no_resolver(fail-closed,不假设是 D01)', () => {
  assert.deepEqual(selfHealVerdict('ours_missing'), { verdict: 'no_resolver' });
});
test('theirs_missing(不传 dimension)→ no_resolver(fail-closed,不假设是 D01)', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing'), { verdict: 'no_resolver' });
});
test('ours_missing 在 D05(SGPay 存量补建)→ no_resolver(黑名单挡住,不套用 D01 的链上判据)', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', undefined, 'D05'), { verdict: 'no_resolver' });
});

// ── SELF_HEAL_RESOLVER_KINDS:写死期望,T8a 第③段加了两个 ─────────────────────────
test('SELF_HEAL_RESOLVER_KINDS 与当前有真实判据的细类集合一致(T10a 加 status_diff,只有 D05 复核单有判据;T15 加 recon_unbalanced;T19b 加 player_claim_unverified,只有客服代建单有判据)', () => {
  assert.deepEqual([...SELF_HEAL_RESOLVER_KINDS].sort(), ['awaiting_credit', 'ours_missing', 'theirs_missing', 'status_diff', 'recon_unbalanced', 'player_claim_unverified'].sort());
});

// ── NEVER_SELF_HEAL_DIMENSIONS:D01 之外全部维度都要显式列出(T8a 第③段扩表;
//    T8b 把 D02 从 theirs_missing 那一档摘掉——见下面专门的 D02 分组)──────────────
// D03(归集验真 MISMATCH,T35)的 theirs_missing 永不自愈:验真判定是终态,与 awaiting_credit
// 「等一等会自然变对」不是同一件事——这一档在 T35 就已经钉死,T8a 第③段真的给 theirs_missing
// 加了 D01 判据之后,D03 必须继续待在这张黑名单里,不能被"顺手放开"(证伪:E2E 会去掉这一条,
// 断言 D03 的单子不再被正确挡住,见 falsify-h)。D05(theirs_missing)与 D05(ours_missing)
// 是同一条纪律的另外两档:目前没有判据,同样必须显式列出,不留缺口。
test('T8b:NEVER_SELF_HEAL_DIMENSIONS 精确登记(不多不少,改了这里就红;D02 已从 theirs_missing 摘掉)', () => {
  assert.deepEqual(NEVER_SELF_HEAL_DIMENSIONS, {
    ours_missing: ['D05'],
    theirs_missing: ['D03', 'D05'],
    status_diff: ['D05'],
    player_claim_unverified: ['D01', 'D05'],
  });
});
test('T35:selfHealVerdict 传 dimension="D03" 时 theirs_missing → no_resolver', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', undefined, 'D03'), { verdict: 'no_resolver' });
});
test('T8b:theirs_missing 在 D02 不传 facts → no_resolver(不是黑名单挡住,是判据函数自己对空 facts 的防御)', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', undefined, 'D02'), { verdict: 'no_resolver' });
});
test('不传 dimension → 仍是「暂无判据」的 no_resolver(fail-closed,不受这道闸误伤)', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing'), { verdict: 'no_resolver' });
});
test('T8a③:传 dimension="D01" 但不传 facts → no_resolver(防御性,不崩溃)', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', undefined, 'D01'), { verdict: 'no_resolver' });
  assert.deepEqual(selfHealVerdict('ours_missing', undefined, 'D01'), { verdict: 'no_resolver' });
});

// ── D01 ours_missing:逐格断言(T8a 第③段)──────────────────────────────────────
// 原型场景:扫链迟到,订单晚于窗口 +2 小时缓冲才建出来,第②段建单时判定"链上有我方无";
// 后来订单其实出现了、也闭合了(D20),该自愈。
const omNotFound: OursMissingFacts = { orderFound: false };
const omCreated: OursMissingFacts = { orderFound: true, orderStatus: 'CREATED' };
const omConfirming: OursMissingFacts = { orderFound: true, orderStatus: 'CONFIRMING' };
const omExpired: OursMissingFacts = { orderFound: true, orderStatus: 'EXPIRED' };
const omFailed: OursMissingFacts = { orderFound: true, orderStatus: 'FAILED' };
const omReversed: OursMissingFacts = { orderFound: true, orderStatus: 'REVERSED' };
const omCreditedLinked: OursMissingFacts = { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: true };
const omCreditedUnlinked: OursMissingFacts = { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: false };

test('D01 ours_missing:订单还没出现 → not_yet', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', omNotFound, 'D01'), { verdict: 'not_yet' });
});
test('D01 ours_missing:订单出现但未入账(CREATED)→ not_yet', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', omCreated, 'D01'), { verdict: 'not_yet' });
});
test('D01 ours_missing:订单出现但未入账(CONFIRMING)→ not_yet', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', omConfirming, 'D01'), { verdict: 'not_yet' });
});
test('D01 ours_missing:订单已入账且 D20 账本闭合 → heal', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', omCreditedLinked, 'D01'), { verdict: 'heal' });
});
test('D01 ours_missing:订单已入账但 D20 未闭合 → blocked', () => {
  const v = selfHealVerdict('ours_missing', omCreditedUnlinked, 'D01');
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /账本闭合.*还没对上/);
});
test('D01 ours_missing:订单落到终态(EXPIRED/FAILED/REVERSED)→ blocked,原因写状态', () => {
  for (const [facts, word] of [[omExpired, '已过期'], [omFailed, '已失败'], [omReversed, '已冲正']] as const) {
    const v = selfHealVerdict('ours_missing', facts, 'D01');
    assert.equal(v.verdict, 'blocked');
    if (v.verdict !== 'blocked') return;
    assert.match(v.reason, new RegExp(word));
  }
});

// ── D01 theirs_missing:逐格断言(T8a 第③段)─────────────────────────────────────
const tmNotFound: TheirsMissingFacts = { orderFound: false };
const tmConfirming: TheirsMissingFacts = { orderFound: true, orderStatus: 'CONFIRMING' };
const tmExpired: TheirsMissingFacts = { orderFound: true, orderStatus: 'EXPIRED' };
const tmFoundEqual: TheirsMissingFacts = { orderFound: true, orderStatus: 'CREATED', pointQuery: { found: true, equalAmount: true } };
const tmFoundUnequal: TheirsMissingFacts = { orderFound: true, orderStatus: 'CREDITED', pointQuery: { found: true, equalAmount: false } };
const tmNotFoundOnChain: TheirsMissingFacts = { orderFound: true, orderStatus: 'CREDITED', pointQuery: { found: false } };
const tmLookupFailed: TheirsMissingFacts = { orderFound: true, orderStatus: 'CREATED', pointQuery: { lookupFailed: true } };

test('D01 theirs_missing:关联订单查不到 → blocked', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', tmNotFound, 'D01'), { verdict: 'blocked', reason: '关联订单不存在或不属于本租户' });
});
test('D01 theirs_missing:订单在 CONFIRMING → not_yet', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', tmConfirming, 'D01'), { verdict: 'not_yet' });
});
test('D01 theirs_missing:订单终态(EXPIRED)→ blocked,原因写状态', () => {
  const v = selfHealVerdict('theirs_missing', tmExpired, 'D01');
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /已过期/);
});
test('D01 theirs_missing:点查到且金额相等 → heal', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', tmFoundEqual, 'D01'), { verdict: 'heal' });
});
// ⚠️ 这条与上面那条用**完全相同的"会愈"事实**,唯一变量是 dimension:D01 → heal,D03 → no_resolver。
// 前一条「T35:传 dimension="D03" 时 → no_resolver」用的是 `facts=undefined`——`theirsMissingVerdict`
// 自己看到 `!facts` 也会直接 no_resolver,黑名单摘掉那条登记后这条测试**照样会绿**(两道闸重叠,
// 摘掉一道看不出来)。这条换成"会愈"的事实,黑名单是唯一还能挡住它的东西——摘掉
// `NEVER_SELF_HEAL_DIMENSIONS.theirs_missing` 里的 'D03' 之后,这里会从 no_resolver 错判成 heal,
// 这才是任务卡要求的那份证伪(`docs/campaigns/2026-09-02-对账优化/verify/t8a/falsify-f2-d03-exclusion.log`)。
test('D03 theirs_missing:即使事实本该"愈"(点查到且金额相等),维度黑名单仍然挡住 → no_resolver(证伪 F2 的靶子)', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', tmFoundEqual, 'D03'), { verdict: 'no_resolver' });
});
test('D01 theirs_missing:点查到但金额不等 → blocked', () => {
  const v = selfHealVerdict('theirs_missing', tmFoundUnequal, 'D01');
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /金额与订单不一致/);
});
test('D01 theirs_missing:链上确实点查不到 → blocked', () => {
  const v = selfHealVerdict('theirs_missing', tmNotFoundOnChain, 'D01');
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /仍点查不到/);
});
test('D01 theirs_missing:点查失败(核不了)→ not_yet,不误判成没找到', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', tmLookupFailed, 'D01'), { verdict: 'not_yet' });
});

test('status_diff(可自愈但暂无判据)→ no_resolver', () => {
  assert.deepEqual(selfHealVerdict('status_diff'), { verdict: 'no_resolver' });
});
// T15 第②段(D-503):recon_unbalanced 有了判据(调节表当前结论),但只认 D22 / D23;不传 / 传别的维度 → fail-closed。
test('recon_unbalanced:不传维度 / 维度不是 D22·D23 → no_resolver(fail-closed)', () => {
  assert.deepEqual(selfHealVerdict('recon_unbalanced'), { verdict: 'no_resolver' });
  assert.deepEqual(selfHealVerdict('recon_unbalanced', { keyParsed: true, sheetFound: true, outcome: 'BALANCED', sheetId: 's' }, 'D01'), { verdict: 'no_resolver' });
});
test('recon_unbalanced:当前结论平 → heal;不平 / 核不了 → not_yet;没有表 / 键认不出 → blocked', () => {
  for (const dim of ['D22', 'D23']) {
    assert.deepEqual(selfHealVerdict('recon_unbalanced', { keyParsed: true, sheetFound: true, outcome: 'BALANCED', sheetId: 's' }, dim), { verdict: 'heal' });
    assert.deepEqual(selfHealVerdict('recon_unbalanced', { keyParsed: true, sheetFound: true, outcome: 'UNBALANCED', sheetId: 's' }, dim), { verdict: 'not_yet' });
    assert.deepEqual(selfHealVerdict('recon_unbalanced', { keyParsed: true, sheetFound: true, outcome: 'UNRESOLVABLE', sheetId: 's' }, dim), { verdict: 'not_yet' },
      '核不了不是平 —— 不许自愈');
    assert.equal(selfHealVerdict('recon_unbalanced', { keyParsed: true, sheetFound: false }, dim).verdict, 'blocked');
    assert.equal(selfHealVerdict('recon_unbalanced', { keyParsed: false }, dim).verdict, 'blocked');
    assert.deepEqual(selfHealVerdict('recon_unbalanced', undefined, dim), { verdict: 'no_resolver' });
  }
});
test('player_claim_unverified(不传维度)→ no_resolver(fail-closed)', () => {
  assert.deepEqual(selfHealVerdict('player_claim_unverified'), { verdict: 'no_resolver' });
});

// ── T19b:player_claim_unverified 只认客服代建单(去重键前缀 `SUPPORT:claim:`)────────────────
const claimKeyCrypto = supportClaimDedupeKey({ method: 'crypto', network: 'ETHEREUM', txHash: '0xabc' });
const claimKeyFiat = supportClaimDedupeKey({ method: 'fiat', orderId: 'o1', orderRef: 'o1' });
const creditedRetryable: PlayerClaimHealFacts = { snapshotOk: true, retryable: true, creditedNow: true, convertedTo: null, notAccepted: false };
test('T19b:没有本卡前缀的 player_claim_unverified(D01 / D05)→ no_resolver —— 前缀挡住,不是事实挡住', () => {
  for (const dim of ['D01', 'D05']) {
    assert.deepEqual(selfHealVerdict('player_claim_unverified', creditedRetryable, dim, 'OTHER:claim:x'), { verdict: 'no_resolver' });
    assert.deepEqual(selfHealVerdict('player_claim_unverified', creditedRetryable, dim), { verdict: 'no_resolver' });
    assert.equal(selfHealGateOpen('player_claim_unverified', dim, 'OTHER:claim:x'), false);
  }
});
test('T19b:有本卡前缀、同样的事实 → heal(正控:上一条挡住的确实是前缀);闸对两个维度都开', () => {
  assert.deepEqual(selfHealVerdict('player_claim_unverified', creditedRetryable, 'D01', claimKeyCrypto), { verdict: 'heal' });
  assert.deepEqual(selfHealVerdict('player_claim_unverified', creditedRetryable, 'D05', claimKeyFiat), { verdict: 'heal' });
  assert.equal(selfHealGateOpen('player_claim_unverified', 'D01', claimKeyCrypto), true);
  assert.equal(selfHealGateOpen('player_claim_unverified', 'D05', claimKeyFiat), true);
});
test('T19b:player_claim_unverified 逐格(已转为系统单 → heal;核不了且后来入账 → heal;不重试的结论即使入账也不自动关)', () => {
  const k = claimKeyCrypto;
  assert.deepEqual(selfHealVerdict('player_claim_unverified', { snapshotOk: true, retryable: true, creditedNow: false, convertedTo: 'exc1', notAccepted: false }, 'D01', k), { verdict: 'heal' });
  assert.deepEqual(selfHealVerdict('player_claim_unverified', { snapshotOk: true, retryable: true, creditedNow: false, convertedTo: null, notAccepted: false }, 'D01', k), { verdict: 'not_yet' });
  assert.deepEqual(selfHealVerdict('player_claim_unverified', { snapshotOk: true, retryable: false, creditedNow: true, convertedTo: null, notAccepted: false }, 'D01', k), { verdict: 'not_yet' },
    '「查不到」「地址不对」「金额不符」不自动关(卡第 1 节第 6 条),留给运营人工关');
  assert.equal(selfHealVerdict('player_claim_unverified', { snapshotOk: false }, 'D01', k).verdict, 'blocked');
  assert.deepEqual(selfHealVerdict('player_claim_unverified', undefined, 'D01', k), { verdict: 'no_resolver' });
});
test('T8h-2 (c):后台重查落到「不建单」一类(币种不收)→ heal(与转成系统单、后来入账同一出口:现有 autoClearException)', () => {
  const k = claimKeyCrypto;
  const na: PlayerClaimHealFacts = { snapshotOk: true, retryable: false, creditedNow: false, convertedTo: null, notAccepted: true };
  assert.deepEqual(selfHealVerdict('player_claim_unverified', na, 'D01', k), { verdict: 'heal' });
  assert.deepEqual(selfHealVerdict('player_claim_unverified', { ...na, retryable: true }, 'D01', k), { verdict: 'heal' });
  // 负控:同样的事实,标记不在 → 不关(上一行 heal 承重的是 notAccepted,不是别的字段)
  assert.deepEqual(selfHealVerdict('player_claim_unverified', { ...na, notAccepted: false }, 'D01', k), { verdict: 'not_yet' });
  // 前缀闸照旧先挡:没有本卡前缀的单,带着 notAccepted 也不关
  assert.deepEqual(selfHealVerdict('player_claim_unverified', na, 'D01', 'OTHER:claim:x'), { verdict: 'no_resolver' });
});
test('T19b:selfHealGateOpen 与 selfHealVerdict 第一步同一道闸(D05 存量补建单闸关、复核单闸开;不在黑名单里的细类闸开)', () => {
  assert.equal(selfHealGateOpen('ours_missing', 'D05', sgpayOursMissingDedupeKey('o1')), false);
  assert.equal(selfHealGateOpen('ours_missing', 'D05', d05RecheckDedupeKey('ours_missing', 'o1')), true);
  assert.equal(selfHealGateOpen('awaiting_credit', 'D08', undefined), true);
  assert.equal(selfHealGateOpen('theirs_missing', undefined, undefined), false);
});

// ── selfHealable: false 的细类,逐个一格 → no_resolver(抽 suspense · amount_diff)──
test('suspense(登记表 selfHealable: false)→ no_resolver', () => {
  assert.deepEqual(selfHealVerdict('suspense'), { verdict: 'no_resolver' });
});
test('amount_diff(登记表 selfHealable: false)→ no_resolver', () => {
  assert.deepEqual(selfHealVerdict('amount_diff'), { verdict: 'no_resolver' });
});
test('未登记的细类字符串 → no_resolver(不是抛错)', () => {
  assert.deepEqual(selfHealVerdict('not_a_real_kind'), { verdict: 'no_resolver' });
});

// ── awaiting_credit:逐格断言 ─────────────────────────────────────────────────
const notFound: AwaitingCreditFacts = { orderFound: false, reason: '关联订单不存在或不属于本租户' };
const created: AwaitingCreditFacts = { orderFound: true, orderStatus: 'CREATED' };
const confirming: AwaitingCreditFacts = { orderFound: true, orderStatus: 'CONFIRMING' };
const expired: AwaitingCreditFacts = { orderFound: true, orderStatus: 'EXPIRED' };
const failed: AwaitingCreditFacts = { orderFound: true, orderStatus: 'FAILED' };
const reversed: AwaitingCreditFacts = { orderFound: true, orderStatus: 'REVERSED' };
const creditedEqual: AwaitingCreditFacts = {
  orderFound: true, orderStatus: 'CREDITED', creditedUsdCents: 1000n, theirs: { ok: true, usdCents: 1000n },
};
const creditedOffByOne: AwaitingCreditFacts = {
  orderFound: true, orderStatus: 'CREDITED', creditedUsdCents: 1000n, theirs: { ok: true, usdCents: 1001n },
};
const creditedLinesMissing: AwaitingCreditFacts = {
  orderFound: true, orderStatus: 'CREDITED', creditedUsdCents: 1000n,
  theirs: { ok: false, reason: '外部项在差错单快照里取不到(流水行缺失)' },
};

test('awaiting_credit:订单未入账(CREATED)→ not_yet', () => {
  assert.deepEqual(selfHealVerdict('awaiting_credit', created), { verdict: 'not_yet' });
});
test('awaiting_credit:订单未入账(CONFIRMING)→ not_yet', () => {
  assert.deepEqual(selfHealVerdict('awaiting_credit', confirming), { verdict: 'not_yet' });
});
test('awaiting_credit:入账且金额相等(我方 = 对方)→ heal', () => {
  assert.deepEqual(selfHealVerdict('awaiting_credit', creditedEqual), { verdict: 'heal' });
});
test('awaiting_credit:入账金额差 1 分 → blocked,原因写明两边数', () => {
  const v = selfHealVerdict('awaiting_credit', creditedOffByOne);
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /订单已入账,但入账金额\(我方\)与流水\(对方\)不等/);
  assert.match(v.reason, /1000/);
  assert.match(v.reason, /1001/);
});
test('awaiting_credit:订单终态非入账(EXPIRED)→ blocked,原因写状态', () => {
  const v = selfHealVerdict('awaiting_credit', expired);
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /已过期/);
});
test('awaiting_credit:订单终态非入账(FAILED)→ blocked,原因写状态', () => {
  const v = selfHealVerdict('awaiting_credit', failed);
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /已失败/);
});
test('awaiting_credit:订单终态非入账(REVERSED)→ blocked,原因写状态', () => {
  const v = selfHealVerdict('awaiting_credit', reversed);
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /已冲正/);
});
test('awaiting_credit:流水行缺失 → blocked,原因可读', () => {
  const v = selfHealVerdict('awaiting_credit', creditedLinesMissing);
  assert.equal(v.verdict, 'blocked');
  if (v.verdict !== 'blocked') return;
  assert.match(v.reason, /流水行缺失/);
});
test('awaiting_credit:订单不存在或不属于本租户 → blocked,原因可读', () => {
  const v = selfHealVerdict('awaiting_credit', notFound);
  assert.deepEqual(v, { verdict: 'blocked', reason: '关联订单不存在或不属于本租户' });
});
test('awaiting_credit:单上没有关联订单(orderId 为空)→ blocked,原因可读', () => {
  const v = selfHealVerdict('awaiting_credit', { orderFound: false, reason: '这张单没有关联订单,无法核实是否已入账' });
  assert.deepEqual(v, { verdict: 'blocked', reason: '这张单没有关联订单,无法核实是否已入账' });
});

// ── parseAwaitingCreditLines:纯解析 ──────────────────────────────────────────
test('parseAwaitingCreditLines:正常形状(T5 落库格式)解析出 reference + lineId', () => {
  const out = parseAwaitingCreditLines({ lines: [{ reference: 'ref1', lineId: 'sl_1' }, { reference: '', lineId: 'sl_2' }] });
  assert.deepEqual(out, [{ reference: 'ref1', lineId: 'sl_1' }, { reference: '', lineId: 'sl_2' }]);
});
test('parseAwaitingCreditLines:不是对象 → null', () => {
  assert.equal(parseAwaitingCreditLines(null), null);
  assert.equal(parseAwaitingCreditLines('lines'), null);
  assert.equal(parseAwaitingCreditLines([1, 2]), null);
});
test('parseAwaitingCreditLines:lines 不是数组 / 空数组 → null', () => {
  assert.equal(parseAwaitingCreditLines({ lines: 'x' }), null);
  assert.equal(parseAwaitingCreditLines({ lines: [] }), null);
});
test('parseAwaitingCreditLines:某一行缺 lineId → 整体 null', () => {
  assert.equal(parseAwaitingCreditLines({ lines: [{ reference: 'ref1' }] }), null);
});

// ── T10a:D05 按 dedupeKey 前缀区分来源(存量补建单不自愈,复核单走 D05 专属判据)──────────
// 任务卡 §1 第8条:**不许整个 D05 一起放开**。存量补建(T36)建的 D05 `ours_missing` 是「已入账单的
// 二次到账」,订单本身已入账、账本闭合 —— 拿复核判据判它会当场错愈。
const d05Healable: FiatRecheckHealFacts = { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: true, rejudge: { outcome: 'consistent' } };

test('T10a / T19b:前缀放行表精确登记(D05 复核前缀三类各一条;客服代建单前缀 D01 / D05 各一条)', () => {
  assert.deepEqual(SELF_HEAL_PREFIX_ALLOWLIST, {
    ours_missing: { D05: ['D05:recheck:'] },
    theirs_missing: { D05: ['D05:recheck:'] },
    status_diff: { D05: ['D05:recheck:'] },
    player_claim_unverified: { D01: ['SUPPORT:claim:'], D05: ['SUPPORT:claim:'] },
  });
});
test('T10a:存量补建的 D05 单(同样的事实喂进去也)→ no_resolver —— 前缀挡住,不是事实挡住', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', d05Healable, 'D05', sgpayOursMissingDedupeKey('o1')), { verdict: 'no_resolver' });
  assert.deepEqual(selfHealVerdict('amount_diff', d05Healable, 'D05', sgpayAmountDiffDedupeKey('o1')), { verdict: 'no_resolver' });
});
test('T10a:复核单(D05:recheck: 前缀)同样的事实 → heal(正控:上一条挡住的确实是前缀)', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', d05Healable, 'D05', d05RecheckDedupeKey('ours_missing', 'o1')), { verdict: 'heal' });
  assert.deepEqual(selfHealVerdict('theirs_missing', d05Healable, 'D05', d05RecheckDedupeKey('theirs_missing', 'o1')), { verdict: 'heal' });
  assert.deepEqual(selfHealVerdict('status_diff', d05Healable, 'D05', d05RecheckDedupeKey('status_diff', 'o1')), { verdict: 'heal' });
});
test('T10a:D05 不传 dedupeKey → no_resolver(fail-closed)', () => {
  assert.deepEqual(selfHealVerdict('ours_missing', d05Healable, 'D05'), { verdict: 'no_resolver' });
  assert.deepEqual(selfHealVerdict('status_diff', d05Healable, 'D05'), { verdict: 'no_resolver' });
});
test('T10a:复核前缀不会把 D03 放出来(前缀放行只登记在 D05 名下)', () => {
  assert.deepEqual(selfHealVerdict('theirs_missing', d05Healable, 'D03', d05RecheckDedupeKey('theirs_missing', 'o1')), { verdict: 'no_resolver' });
});
test('T10a:D05 ours_missing 逐格', () => {
  const key = d05RecheckDedupeKey('ours_missing', 'o1');
  assert.deepEqual(selfHealVerdict('ours_missing', { orderFound: false }, 'D05', key), { verdict: 'blocked', reason: '关联订单不存在或不属于本租户' });
  assert.deepEqual(selfHealVerdict('ours_missing', { orderFound: true, orderStatus: 'EXPIRED', ledgerLinked: null, rejudge: { outcome: 'mismatch', detail: 'x' } }, 'D05', key), { verdict: 'not_yet' });
  assert.deepEqual(selfHealVerdict('ours_missing', { orderFound: true, orderStatus: 'FAILED', ledgerLinked: null, rejudge: { outcome: 'mismatch', detail: 'x' } }, 'D05', key), { verdict: 'not_yet' });
  assert.equal(selfHealVerdict('ours_missing', { orderFound: true, orderStatus: 'REVERSED', ledgerLinked: null, rejudge: { outcome: 'consistent' } }, 'D05', key).verdict, 'blocked');
  assert.equal(selfHealVerdict('ours_missing', { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: false, rejudge: { outcome: 'consistent' } }, 'D05', key).verdict, 'blocked');
  assert.deepEqual(selfHealVerdict('ours_missing', { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: true, rejudge: { outcome: 'unresolvable', reason: 'r' } }, 'D05', key), { verdict: 'not_yet' });
  assert.equal(selfHealVerdict('ours_missing', { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: true, rejudge: { outcome: 'mismatch', detail: '实付不符' } }, 'D05', key).verdict, 'blocked');
  assert.deepEqual(selfHealVerdict('ours_missing', d05Healable, 'D05', key), { verdict: 'heal' });
});
test('T10a:D05 theirs_missing / status_diff 逐格', () => {
  const key = d05RecheckDedupeKey('theirs_missing', 'o1');
  assert.deepEqual(selfHealVerdict('theirs_missing', { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: true, rejudge: { outcome: 'mismatch', detail: '对方失败' } }, 'D05', key),
    { verdict: 'blocked', reason: '最近一次对方查单仍与我方不一致:对方失败' });
  assert.equal(selfHealVerdict('theirs_missing', { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: false, rejudge: { outcome: 'consistent' } }, 'D05', key).verdict, 'blocked');
  assert.deepEqual(selfHealVerdict('theirs_missing', { orderFound: true, orderStatus: 'CREDITED', ledgerLinked: true, rejudge: { outcome: 'pending' } }, 'D05', key), { verdict: 'not_yet' });
  const sk = d05RecheckDedupeKey('status_diff', 'o1');
  assert.deepEqual(selfHealVerdict('status_diff', { orderFound: true, orderStatus: 'EXPIRED', ledgerLinked: null, rejudge: { outcome: 'consistent' } }, 'D05', sk), { verdict: 'heal' });
  assert.deepEqual(selfHealVerdict('status_diff', { orderFound: false }, 'D05', sk), { verdict: 'blocked', reason: '关联订单不存在或不属于本租户' });
});
test('T10a:status_diff 在 D01 → no_resolver(没有判据)', () => {
  assert.deepEqual(selfHealVerdict('status_diff', d05Healable, 'D01'), { verdict: 'no_resolver' });
});
