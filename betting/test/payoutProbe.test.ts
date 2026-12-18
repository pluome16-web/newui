import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 出款探针的误认领防线(2026-09-03 Nile 真机实撞后装)。
//
// 实撞形态:探针原判据只有 (收款地址, 合约, 金额≥净额) —— faucet 51 分钟前给玩家钱包
// 的 1000 USDT 被认领成一笔 $88 提现的付款,单据一路 CONFIRMED,平台一分没付。
// 真实世界同形态:提现到交易所热钱包(别人一直在给它转账)→ 永不真付 → 玩家收不到钱。
// 修:from 必须 ∈ 我方金库集合(根治)+ 时间下限(纵深;2026-09-04 验收 D1 后**两家族都有**,
// 且锚在**首次领取时刻** —— 上一版 EVM 没有时间维、Tron 拿被 release 写成 1970 的 payoutClaimedAt 当下限)。
//
// 2026-09-11(PRD payout-disputed §3.6)再改两处,守卫跟着换形状(守的性质没变,只是载体变了):
//  · 探针返回**三态**:原来的 `return null` 同时表示「没找到」与「查不了」,退款路径据此把
//    「查不了」当「没付过」直接退钱。现在查不了一律 `unknown`,本文件钉「每个 fail-closed 出口
//    都返回 unknown、不许再有 return null」;
//  · 挑哪笔、认不认改由纯函数 `decideProbe` 判(行为断言在 test/payoutDispute.test.ts),
//    这里钉**接线**:两个调用点都先剔除已占用的哈希,再按各自的用途调它,结论直接决定动作。
// 行为断言在 `scripts/e2e-payout-probe.ts`(本地 JSON-RPC 桩)与 `scripts/e2e-payout-disputed.ts`。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const PROBE = strip(readFileSync('src/lib/payoutProbe.ts', 'utf8'));
const TRON = strip(readFileSync('src/lib/tronRead.ts', 'utf8'));
const WD = strip(readFileSync('src/lib/withdrawals.ts', 'utf8'));

test('探针只认我方金库发出的转账;金库集合为空 = 查不了(fail-closed,不是「没找到」)', () => {
  assert.match(PROBE, /treasuryAddressSet\(args\.tenant\)/, '探针没取金库集合 —— 谁的转账都认');
  assert.match(PROBE, /if \(fromAddresses\.length === 0\) return unknown\(/,
    '金库集合为空没有 fail-closed —— 会退回「认领任何人的转账」,或者被当成「没付过」');
  // EVM:from 维必须真的进 getLogs 的 topics(topic1 = from)
  assert.match(PROBE, /topics: \[TRANSFER_TOPIC, fromTopics, padded\]/, 'EVM 查询没带 from 过滤');
  // Tron:from 集合与时间下限都要传给取数层
  assert.match(PROBE, /fromAddresses,\s*\n/, 'Tron 没传金库集合');
  assert.match(PROBE, /sinceMs: floorMs,/, 'Tron 没传时间下限');
  // EVM:块高下限必须真的进扫描范围;取不到下限 = 查不了(fail-closed)
  assert.match(PROBE, /const floor = Math\.max\(0, head - MAX_LOOKBACK, timeFloor\);/, 'EVM 扫描范围没吃块高下限 —— 领取之前的旧付款会被认成新单(验收 D1 §5.4)');
  assert.match(PROBE, /if \(timeFloor === null\) return unknown\(/, '取不到块高下限没有 fail-closed');
  assert.match(PROBE, /if \(!Number\.isFinite\(args\.sinceMs\) \|\| args\.sinceMs <= 0\) return unknown\(/, '没有时间下限(或 1970 哨兵)时不许认领');
  // 三态的承重点:探针主体里不许再有 `return null` —— 那正是「查不了 = 没找到」的形状。
  // 2026-09-27 T7e(D-494①):`firstBlockAtOrAfter` 已搬到中立文件 `evmBlockTime.ts`,
  // `findExistingPayoutTx` 现在是本文件最后一个函数,切到文件末尾。
  const main = regionFrom(PROBE, 'export async function findExistingPayoutTx', null, '探针主体');
  assert.doesNotMatch(main, /return null;/, '探针主体又出现了 return null —— 调用方分不清「没找到」与「查不了」');
  // 节点报错也要落到 unknown,而不是抛给调用方一个会被 `.catch(() => null)` 吞掉的异常
  assert.match(main, /catch \(e\) \{\s*return unknown\(/, 'EVM 分支的 RPC 异常没有落到 unknown');
});

test('Tron 取数层:from 不在集合里的转账直接跳过;时间下限进查询参数;查不了单独成一态', () => {
  const fn = regionFrom(TRON, 'export async function findTronTransferTo', '\n}\n', 'findTronTransferTo');
  assert.match(fn, /if \(args\.fromAddresses\.length === 0\) return \{ kind: 'unknown'/, '取数层没有空集合 fail-closed');
  assert.match(fn, /if \(!t\.from \|\| !fromSet\.has\(t\.from\)\) continue;/, 'from 筛选没了 —— 别人的转账又能被认领');
  assert.match(fn, /min_timestamp=/, '时间下限没进 TronGrid 查询');
  assert.match(fn, /if \(!res\.ok\) return \{ kind: 'unknown'/, 'TronGrid 非 2xx 又被当成「没找到」');
  assert.doesNotMatch(fn, /return null;/, 'Tron 取数层又出现了 return null');
});

test('两个调用点的时间下限都锚在首次领取时刻(历史行退到 createdAt),不锚在会被 release 改写的 payoutClaimedAt', () => {
  // 两处各钉(纪律 ②⁷):stale 重领与 failPayout 前置探测。
  const claim = regionFrom(WD, 'export async function claimQueuedPayouts', 'export async function releasePayoutClaim', '探针·派单调用点');
  assert.match(claim, /sinceMs: \(c\.payoutFirstClaimedAt \?\? c\.createdAt\)\.getTime\(\)/, '派单探针的下限不锚首次领取了');
  const fail = regionFrom(WD, 'export async function failPayout', 'const done = await prisma.$transaction', '探针·退款调用点');
  assert.match(fail, /sinceMs: \(pre\.payoutFirstClaimedAt \?\? pre\.createdAt\)\.getTime\(\)/, '退款探针的下限不锚首次领取了');
  assert.doesNotMatch(WD, /sinceMs: (pre|c|row)\.payoutClaimedAt/, '又拿 payoutClaimedAt 当下限 —— release 把它写成 1970,等于没有下限');
});

test('首次领取时刻只写一次;release 与重新打款都不碰它', () => {
  const claim = regionFrom(WD, 'export async function claimQueuedPayouts', 'export async function releasePayoutClaim', '首次领取·派单');
  assert.match(claim, /where: \{ id: c\.id, payoutFirstClaimedAt: null \}, data: \{ payoutFirstClaimedAt: now \}/, '首次领取时刻不是「为空才写」—— 每次领取都会改写,时间下限随之后移');
  const rel = regionFrom(WD, 'export async function releasePayoutClaim', 'export async function retryStalledPayout', '首次领取·release');
  assert.doesNotMatch(rel, /payoutFirstClaimedAt/, 'release 动了首次领取时刻');
  const retry = regionFrom(WD, 'export async function retryStalledPayout', '\n}\n', '首次领取·重新打款');
  assert.doesNotMatch(retry, /payoutFirstClaimedAt/, '重新打款动了首次领取时刻');
});

test('探到的候选先剔除已占用的哈希,再按用途判;人工回填同样拦(一笔转账只能付一单)', () => {
  // 钉「判定直接构成条件」,不钉「函数被调用过」—— `if (false && taken(...))` 照样含调用
  // (证伪时当场撞到;与 betLimits 那条「不能只断言 overBetLimit( 出现过」同一坑)。
  const claim = regionFrom(WD, 'export async function claimQueuedPayouts', 'export async function releasePayoutClaim', '占用·派单');
  assert.match(claim, /const taken = await takenHashSet\(tenantId, candidateHashes\(outcome\), c\.id\);\s*const d = decideProbe\(outcome, netBaseUnits, \(h\) => taken\.has\(txKey\(h\)\), 'claim'\);/,
    '派单探针不再先剔除已占用的哈希,或不再按「只认等额」的 claim 口径判');
  assert.match(claim, /if \(d\.action === 'recover'\) \{[\s\S]*?markPayoutSent\(/, '派单探针的结论不再直接决定「恢复成已广播」');
  // 查不了 → 这一轮不派(不许落到下面的原子领取、交给签名器)
  assert.match(claim, /if \(d\.action === 'refuseUnknown'\) \{\s*await noteProbeHold\(c\.id, tenantId, d\.why\);\s*continue;\s*\}/,
    '超时重领在链上查不了时又交给了签名器 —— 它若其实广播过就是双付');

  const fail = regionFrom(WD, 'export async function failPayout', 'const done = await prisma.$transaction', '占用·退款');
  assert.match(fail, /const taken = await takenHashSet\(pre\.tenantId, candidateHashes\(outcome\), args\.transactionId\);\s*const d = decideProbe\(outcome, netBaseUnits, \(h\) => taken\.has\(txKey\(h\)\), 'refund'\);/,
    '退款探针不再先剔除已占用的哈希,或不再按 refund 口径判');
  assert.match(fail, /if \(d\.action === 'refuseCandidate'\) \{\s*throw new PayoutCandidateError\(/, '只满足「不少于」的候选没有拦住退款');
  assert.match(fail, /if \(d\.action === 'refuseUnknown'\) \{\s*throw new WithdrawalError\(/, '链上查不了时又放行了退款(PRD S3 的双付口子)');
  assert.match(fail, /\} else \{\s*throw new WithdrawalError\('单据上没有出款代币/, '被领取过却核对不了的单子(没钉币)又能直接退款了');

  const sent = regionFrom(WD, 'export async function markPayoutSent', 'export async function confirmPayout', '占用·回填');
  assert.match(sent, /if \(await payoutTxHashTakenByOther\(row\.tenantId, txHash, row\.id, tx\)\) throw new WithdrawalError/, 'markPayoutSent 不拦复用的 txHash(或判定不再直接构成 if 条件)—— 人工回填能把一笔转账记给两单');
});
