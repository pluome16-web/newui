import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REWARD_COLUMNS, REBATE_COLUMN_REASONS, BONUS_COLUMN_REASONS, REWARD_COLUMN_REASONS, REWARD_QUERY_REASONS,
  rewardColumnOf, rewardOuterWindow, rewardTotalsFromReasonSums, zeroRewardTotals,
} from '../src/lib/playerRewardColumnsSpec';
import { REBATE_CREDIT_REASONS } from '../src/lib/ledgerCategorySpec';
import { v2MePeriodWindow, V2_ME_PERIODS } from '../src/components/v2/pages/me/meView';

// /v2「我的 · 数据概览」两列口径(PRD `docs/prd/2026-12-21-v2-me-two-columns.md` §3.1 / §3.2 / §3.3 / §4;X16)。
// 纯模块整表断言 + 读函数源码钉(租户三处 / 时间边界 / 只读 USER / 一条聚合)+ 窗口日界(+480 / 0 / −300)。
// 读函数的行为(真写入函数造数、跨租户、非 UTC 会话边界)在 `scripts/e2e-v2-me-columns.ts`。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

// ── 归列整表(PRD §3.1)────────────────────────────────────────────────────────

/** PRD §3.1 归列表逐行抄下来的期望(R 编号沿用 P4b)。**整表 deepEqual**,不用「至少包含」。 */
const PRD_TABLE: Record<string, 'rebates' | 'promos'> = {
  rebate_claim: 'rebates', // R1
  referral_claim: 'rebates', // R2
  referral_milestone: 'rebates', // R8
  rebate: 'rebates', rakeback: 'rebates', rakeback_claim: 'rebates', // R13a
  promo_cash: 'promos', // R3 R4
  bonus_grant: 'promos', // R5(仅 USER 账户上的;锁定发放在 BONUS,不在查询面)
  checkin: 'promos', // R6
  vip_reward: 'promos', // R7
  cashback: 'promos', // R9
  bonus_convert: 'promos', // R10
  daily_bonus: 'promos', // R13b(指挥官已定 2)
};

test('归列整表:两列 reason 集合 = PRD §3.1 归列表(逐个 reason 断言归属,整表相等)', () => {
  const actual = Object.fromEntries(REWARD_QUERY_REASONS.map((r) => [r, rewardColumnOf(r)]));
  assert.deepEqual(actual, PRD_TABLE, '两列归属与 PRD §3.1 归列表不一致(多了 / 少了 / 归错列)');
  assert.deepEqual([...REBATE_COLUMN_REASONS].sort(), Object.keys(PRD_TABLE).filter((r) => PRD_TABLE[r] === 'rebates').sort(), '「返水返佣」的 reason 集合不等于 PRD');
  assert.deepEqual([...BONUS_COLUMN_REASONS].sort(), Object.keys(PRD_TABLE).filter((r) => PRD_TABLE[r] === 'promos').sort(), '「彩金优惠」的 reason 集合不等于 PRD');
  assert.deepEqual(REWARD_COLUMNS, ['rebates', 'promos']);
  assert.deepEqual(REWARD_COLUMN_REASONS, { rebates: REBATE_COLUMN_REASONS, promos: BONUS_COLUMN_REASONS });
});

test('不数两次:两列 reason 集合不相交;查询面 = 两列之并,没有重复项', () => {
  const both = REBATE_COLUMN_REASONS.filter((r) => BONUS_COLUMN_REASONS.includes(r));
  assert.deepEqual(both, [], `这些 reason 同时在两列里,同一笔钱会出现两次:${both.join(', ')}`);
  assert.equal(new Set(REWARD_QUERY_REASONS).size, REWARD_QUERY_REASONS.length, '查询的 reason 清单有重复项');
  assert.deepEqual([...REWARD_QUERY_REASONS].sort(), [...REBATE_COLUMN_REASONS, ...BONUS_COLUMN_REASONS].sort());
});

test('两列都不算:管理员调整 / 计提 / 奖金没收 / 充提派彩 / 三方促销(无 reason)', () => {
  for (const r of [
    'admin_adjust', // R11
    'referral_commission', // R17 佣金计提(落 REFERRAL)
    'bonus_expire', 'bonus_cancel', 'deposit_reversal', // 锁定奖金结局(BONUS → EXTERNAL)
    'referral_reverse', 'withdrawal_rejected', 'withdrawal_fee', 'payout_failed', // 推广冲回 / 提现退回
    'lottery_bet', 'lottery_win', 'lottery_cancel', 'lottery_void',
  ]) assert.equal(rewardColumnOf(r), null, `${r} 不该归任何一列`);
  assert.equal(rewardColumnOf(null), null, 'R12 三方促销派奖分录没有 reason,不该归任何一列');
  assert.equal(rewardColumnOf(undefined), null);
  assert.equal(rewardColumnOf(''), null);
});

test('返水家族取自 REBATE_CREDIT_REASONS(只此一份,不手抄)—— 改那份常量,本表跟着变', () => {
  for (const r of REBATE_CREDIT_REASONS) assert.equal(rewardColumnOf(r), 'rebates', `REBATE_CREDIT_REASONS 里的 ${r} 没进「返水返佣」`);
  assert.deepEqual(REBATE_COLUMN_REASONS.filter((r) => r !== 'referral_claim' && r !== 'referral_milestone'), [...REBATE_CREDIT_REASONS],
    '「返水返佣」除推广两项之外的部分不等于 REBATE_CREDIT_REASONS');
  const spec = code(read('src/lib/playerRewardColumnsSpec.ts'));
  assert.match(spec, /import \{ REBATE_CREDIT_REASONS \} from '\.\/ledgerCategorySpec';/, '纯模块没有 import REBATE_CREDIT_REASONS');
  assert.match(spec, /REBATE_COLUMN_REASONS: readonly string\[\] = \[\.\.\.REBATE_CREDIT_REASONS, 'referral_claim', 'referral_milestone'\];/, '返水列不是由 REBATE_CREDIT_REASONS 展开而来');
  for (const r of REBATE_CREDIT_REASONS) {
    assert.ok(!spec.includes(`'${r}'`), `纯模块里手抄了返水家族的 '${r}'(该从 REBATE_CREDIT_REASONS 取)`);
  }
});

// ── 归桶(查询结果 → 两列 × 各期)───────────────────────────────────────────────

test('归桶:每个 reason 的各期合计按列相加;认不出的 reason 丢掉;带符号合计(冲正会抵掉原额)', () => {
  const keys = ['今日', '近3天', '近7天'] as const;
  const out = rewardTotalsFromReasonSums(keys, [
    { reason: 'rebate_claim', sums: [100n, 300n, 700n] },
    { reason: 'referral_claim', sums: [0n, 20n, 20n] },
    { reason: 'checkin', sums: [5n, 5n, 15n] },
    { reason: 'bonus_convert', sums: [0n, 40n, 40n] },
    { reason: 'vip_reward', sums: [-5n, -5n, -5n] }, // 假想的冲正:带符号相加
    { reason: 'admin_adjust', sums: [9_999n, 9_999n, 9_999n] }, // 不该被查询带回来;就算带回来也不归任何列
    { reason: null, sums: [7_777n, 7_777n, 7_777n] },
  ]);
  assert.deepEqual(out, {
    rebates: { 今日: 100n, 近3天: 320n, 近7天: 720n },
    promos: { 今日: 0n, 近3天: 40n, 近7天: 50n },
  });
});

test('没有 USER 账户 / 没有分录 → 两列各期全 0', () => {
  assert.deepEqual(zeroRewardTotals(['a', 'b']), { rebates: { a: 0n, b: 0n }, promos: { a: 0n, b: 0n } });
  assert.deepEqual(rewardTotalsFromReasonSums(['a'], []), { rebates: { a: 0n }, promos: { a: 0n } });
});

test('外包络:最早左界 → 最晚右界;没有窗口 → null(读函数据此直接给全 0)', () => {
  const w = (a: string, b: string) => ({ gte: new Date(a), lt: new Date(b) });
  const o = rewardOuterWindow([w('2026-12-20T16:00:00Z', '2026-12-21T05:00:00Z'), w('2026-12-14T16:00:00Z', '2026-12-21T05:00:00Z'), w('2026-12-18T16:00:00Z', '2026-12-21T06:00:00Z')]);
  assert.ok(o, '三个窗口的外包络不该是 null');
  assert.equal(o.gte.toISOString(), '2026-12-14T16:00:00.000Z');
  assert.equal(o.lt.toISOString(), '2026-12-21T06:00:00.000Z');
  assert.equal(rewardOuterWindow([]), null);
});

// ── 时区日界(两列与实际盈亏共用 v2MePeriodWindow;SQL 侧的同一组边界在 E2E 里按非 UTC 会话再跑一遍)──────────

/** 租户本地钟面 `YYYY-MM-DDTHH:mm:ss` 在偏移 `off` 分钟下对应的 UTC 时刻。 */
const localAt = (s: string, off: number) => new Date(Date.parse(`${s}Z`) - off * 60_000);
const inWin = (at: Date, w: { gte: Date; lt: Date }) => at >= w.gte && at < w.lt;

for (const off of [480, 0, -300]) {
  test(`日界(偏移 ${off}):本地昨天 23:59:59 不进「今日」、进「近3天」;本地今天 00:00:00 进「今日」`, () => {
    const now = localAt('2026-12-21T10:00:00', off);
    const lastSecondYesterday = localAt('2026-12-20T23:59:59', off);
    const midnight = localAt('2026-12-21T00:00:00', off);
    const today = v2MePeriodWindow('今日', now, off);
    const d3 = v2MePeriodWindow('近3天', now, off);
    assert.equal(today.gte.getTime(), midnight.getTime(), '「今日」左界不是租户本地今天 0 点');
    assert.equal(inWin(lastSecondYesterday, today), false, '本地昨天 23:59:59 进了「今日」');
    assert.equal(inWin(lastSecondYesterday, d3), true, '本地昨天 23:59:59 没进「近3天」');
    assert.equal(inWin(midnight, today), true, '本地今天 00:00:00 没进「今日」');
    // 近 3 天左界 = 本地前天 0 点:前一秒(大前天 23:59:59)不进
    assert.equal(inWin(localAt('2026-12-18T23:59:59', off), d3), false, '本地大前天 23:59:59 进了「近3天」');
    assert.equal(inWin(localAt('2026-12-19T00:00:00', off), d3), true, '本地前天 00:00:00 没进「近3天」');
  });
}

test('日界跟着租户走:同一个 UTC 时刻,+480 的租户算「今日」,−300 的租户算「昨天」(三种偏移分得开)', () => {
  const now = new Date('2026-12-21T03:00:00Z'); // +480 本地 11:00 · 0 本地 03:00 · −300 本地 12-20 22:00
  const at = new Date('2026-12-20T17:00:00Z'); // +480 本地 12-21 01:00 · 0 本地 12-20 17:00 · −300 本地 12-20 12:00
  assert.equal(inWin(at, v2MePeriodWindow('今日', now, 480)), true, '+480:本地 12-21 01:00 该进「今日」');
  assert.equal(inWin(at, v2MePeriodWindow('今日', now, 0)), false, '0:本地 12-20 17:00 不该进「今日」(今日 = 12-21)');
  assert.equal(inWin(at, v2MePeriodWindow('今日', now, -300)), true, '−300:此刻本地还是 12-20,12:00 该进「今日」');
  assert.deepEqual(V2_ME_PERIODS, ['今日', '近3天', '近7天']);
});

// ── 读函数源码钉(行为在 E2E;这里钉「会各自出错的单位」,②⁷)──────────────────────

const READER = 'src/lib/playerRewardCredits.ts';

test('读函数:带 server-only;口径只从纯模块来(不在 SQL 里另写一份 reason 清单)', () => {
  const src = read(READER);
  assert.match(src, /^import 'server-only';/m);
  assert.match(code(src), /j\.metadata->>'reason' = ANY\(\$\{\[\.\.\.REWARD_QUERY_REASONS\]\}\)/, 'SQL 的 reason 清单不是 REWARD_QUERY_REASONS');
  assert.match(code(src), /return rewardTotalsFromReasonSums\(keys, rows\);/, '归列不是交纯模块做的');
  for (const r of Object.keys(PRD_TABLE)) assert.ok(!code(src).includes(`'${r}'`), `读函数里手写了 reason '${r}'`);
});

test('读函数租户三处 ①:定位账户带 tenantId + userId + USER + USD', () => {
  assert.match(code(read(READER)), /prisma\.account\.findFirst\(\{\s*where: \{ tenantId: tenant\.id, userId, type: 'USER', currency: ACCOUNT_CURRENCY \},/, '定位 USER 账户没带租户');
});
test('读函数租户三处 ②:SQL 里 Account 带 tenantId + userId + USER + USD', () => {
  assert.match(code(read(READER)), /AND a\."tenantId" = \$\{tenant\.id\} AND a\."userId" = \$\{userId\} AND a\.type = 'USER' AND a\.currency = \$\{ACCOUNT_CURRENCY\}/, 'SQL 里 Account 没带租户 / 本人 / USER');
});
test('读函数租户三处 ③:SQL 里 JournalEntry 带 tenantId', () => {
  assert.match(code(read(READER)), /AND j\."tenantId" = \$\{tenant\.id\}/, 'SQL 里 JournalEntry 没带租户');
});

test('读函数时间边界:每一处都是 ::timestamptz AT TIME ZONE \'UTC\'(外包络两处 + 每期左右两处)', () => {
  const src = code(read(READER));
  const bounds = [...src.matchAll(/p\."createdAt" (?:>=|<) \$\{[^}]+\}(::timestamptz AT TIME ZONE 'UTC')?/g)];
  assert.equal(bounds.length, 4, `前置:应扫到 4 处 createdAt 边界(外包络 2 + 每期模板 2),实际 ${bounds.length}`);
  for (const b of bounds) assert.ok(b[1], `这一处边界裸绑了 Date(会话时区非 UTC 时偏 8 小时):${b[0]}`);
});

test('读函数:一条聚合查询取齐全部窗口 —— 只有一处 $queryRaw,不按期循环查,不把分录行拉进内存', () => {
  const src = code(read(READER));
  assert.equal((src.match(/\$queryRaw/g) ?? []).length, 1, '不是恰好一条裸 SQL');
  assert.match(src, /SUM\(p\.amount\) FILTER \(WHERE/, '不是按窗口条件求和');
  assert.match(src, /GROUP BY 1/, '没有按 reason 聚合');
  assert.doesNotMatch(src, /posting\.findMany|posting\.aggregate|posting\.groupBy|take:/, '读函数把分录行拉进了内存 / 另开了类型化查询');
  assert.doesNotMatch(src, /for \([^)]*\) \{?[^}]*\$queryRaw|\.map\(async/, '按期各查一次');
  assert.doesNotMatch(src, /bonusGrant|rewardGrant|vipReward|rebateSettlement|referralDailyEarning/i, '读了域表(同一笔钱会数两次,PRD §3.2)');
});

test('读函数:没有 USER 账户 → 全 0(不查分录)', () => {
  assert.match(code(read(READER)), /if \(!account\) return zeroRewardTotals\(keys\);/);
});
