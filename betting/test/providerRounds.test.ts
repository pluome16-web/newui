import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { groupProviderRounds, type ProviderTxnLike } from '../src/lib/providerRoundsSpec';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/**
 * T04(战役 `2026-09-05-游戏接入生产就绪`,盘点 #6):后台「游戏记录」把三方流水折成局时,
 * **只按局号分组**会把两个玩家 / 两款游戏同号的局并成一行、归到先出现的玩家名下。
 * cryptogame 的局号只是场次号,写侧早已按复合键处理;读侧到 2026-09-05 才跟上。
 *
 * 三条行为用例**分开钉**(纪律 ②⁷):把键退回 `roundRef` 时,前两条各自会红,
 * 第三条仍绿 —— 第三条守的是「没有把本该并的一局拆散」,方向相反。
 */

const T0 = new Date(Date.UTC(2026, 8, 5, 12, 0, 0));
const at = (s: number) => new Date(T0.getTime() + s * 1000);

function txn(o: Partial<ProviderTxnLike> & { userId: string; txRef: string; type: string; amount: bigint }): ProviderTxnLike {
  return {
    provider: 'elitehubz', gameCode: 'eh:E2EEH_MAIN', roundRef: 'R-SHARED', currency: 'USD',
    journalEntryId: null, createdAt: T0, ...o,
  };
}

test('T04 ① 两个玩家同一个局号 → 两行,各自的投注/派彩只含自己的', () => {
  const rows = groupProviderRounds([
    txn({ userId: 'alice', txRef: 'A-B', type: 'BET', amount: 2000n, createdAt: at(0) }),
    txn({ userId: 'bob', txRef: 'B-B', type: 'BET', amount: 500n, createdAt: at(1) }),
    txn({ userId: 'alice', txRef: 'A-W', type: 'WIN', amount: 5000n, createdAt: at(2) }),
    txn({ userId: 'bob', txRef: 'B-W', type: 'WIN', amount: 0n, createdAt: at(3) }),
  ], 100);
  assert.equal(rows.length, 2, '同号不同玩家必须是两行');
  const alice = rows.find((r) => r.userId === 'alice');
  const bob = rows.find((r) => r.userId === 'bob');
  assert.ok(alice && bob, '两个玩家各自一行');
  assert.deepEqual([alice.bet, alice.payout], [2000n, 5000n], 'alice 的金额只含 alice 的');
  assert.deepEqual([bob.bet, bob.payout], [500n, 0n], 'bob 的金额只含 bob 的,没被 alice 的叠进来');
  assert.equal(alice.id, 'R-SHARED');
  assert.equal(bob.id, 'R-SHARED', '两行展示的局号相同 —— 局号是展示,不是行键');
  assert.notEqual(alice.key, bob.key, '行键必须不同');
});

test('T04 ② 同一玩家、两款游戏、同一个局号 → 两行', () => {
  const rows = groupProviderRounds([
    txn({ userId: 'alice', gameCode: 'cg:sanguo', txRef: 'S-B', type: 'BET', amount: 100n, createdAt: at(0) }),
    txn({ userId: 'alice', gameCode: 'cg:dice', txRef: 'D-B', type: 'BET', amount: 300n, createdAt: at(1) }),
  ], 100);
  assert.equal(rows.length, 2, '同玩家不同游戏同号必须是两行(cryptogame 局号是场次号,跨游戏撞号)');
  assert.deepEqual(rows.map((r) => r.bet).sort((a, b) => Number(a - b)), [100n, 300n]);
});

test('T04 ③ 同一玩家、同一游戏、同一个局号 → 仍是一行(BET + WIN + REFUND 折成一局)', () => {
  const rows = groupProviderRounds([
    txn({ userId: 'alice', txRef: 'A-B', type: 'BET', amount: 2000n, journalEntryId: 'J1', createdAt: at(0) }),
    txn({ userId: 'alice', txRef: 'A-W', type: 'WIN', amount: 5000n, createdAt: at(1) }),
    txn({ userId: 'alice', txRef: 'A-R', type: 'REFUND', amount: 100n, createdAt: at(2) }),
  ], 100);
  assert.equal(rows.length, 1, '同一局的三笔必须折成一行 —— 改键时别把该并的拆散');
  assert.deepEqual(
    { bet: rows[0].bet, payout: rows[0].payout, refunded: rows[0].refunded, betJournalId: rows[0].betJournalId, createdAt: rows[0].createdAt },
    { bet: 2000n, payout: 5100n, refunded: true, betJournalId: 'J1', createdAt: at(2) },
  );
});

test('T04 ④ 键的口径:provider + userId + gameCode + (roundRef ?? txRef),没局号时退到交易号', () => {
  const base = { provider: 'elitehubz', userId: 'u1', gameCode: 'eh:X', roundRef: 'R1', txRef: 'T1' };
  assert.equal(providerRoundKey(base), 'elitehubz|u1|eh:X|R1');
  assert.equal(providerRoundKey({ ...base, roundRef: null }), 'elitehubz|u1|eh:X|T1', '没局号退到 txRef');
  assert.equal(providerRoundKey({ ...base, gameCode: null }), 'elitehubz|u1||R1', '没游戏码占空段,不与有游戏码的撞');
  assert.notEqual(providerRoundKey(base), providerRoundKey({ ...base, provider: 'cryptogame' }), '换供应商换键');
  // limit 生效且按最后一笔时间倒序
  const rows = groupProviderRounds([
    txn({ userId: 'a', roundRef: 'R1', txRef: 'a1', type: 'BET', amount: 1n, createdAt: at(0) }),
    txn({ userId: 'b', roundRef: 'R2', txRef: 'b1', type: 'BET', amount: 1n, createdAt: at(5) }),
    txn({ userId: 'c', roundRef: 'R3', txRef: 'c1', type: 'BET', amount: 1n, createdAt: at(3) }),
  ], 2);
  assert.deepEqual(rows.map((r) => r.userId), ['b', 'c']);
});

// ── 接线守卫(纯函数写对、接错地方,故障形态一模一样 —— 纪律 ②⁗)────────────────────

// T04 ⑤(listProviderRounds 的折叠接线)已退休(2026-09-18,守卫退休条款 ①:它断的函数已不存在)。
// 那个函数自「游戏注单页重做」(bb574701)起零调用方,随 PRD 2026-09-18-tenant-guard-id-in 删除;
// 折叠口径仍由上面几条行为断言与 `supportDataShape.ts` 那一处消费方守着。

test('T04 ⑥ 接线:providerRoundKey 与写侧复合键口径同住 providerCapabilities.ts', () => {
  const src = read('src/lib/providerCapabilities.ts');
  assert.match(src, /export function providerRoundKey\(/);
  assert.match(src, /export function eventRoundRef\(/, '写侧的复合键函数也在同一个文件');
  assert.match(src, /roundRef \?\? t\.txRef/, '没局号退到交易号');
  assert.match(src, /gameCode \?\? ''/, '游戏码参与分组');
  const specSrc = read('src/lib/providerRoundsSpec.ts');
  // 只看 import 行:注释里解释「为什么不带 server-only」本身会写出这个词(纪律 ②ʸ)
  const imports = specSrc.split('\n').filter((l) => /^import /.test(l));
  assert.ok(imports.length >= 1, '前置:折叠模块至少有一行 import');
  assert.ok(imports.every((l) => !/server-only|prisma/.test(l)), '折叠模块必须保持纯(不许引 server-only / prisma)');
  assert.match(specSrc, /providerRoundKey\(t\)/, '折叠模块的键必须来自 providerRoundKey');
});

test('T04 ⑦ 接线:后台游戏记录的行键取 r.key,不取局号 r.id', () => {
  const src = read('src/lib/adminRoundList.ts');
  // 2026-09-07 换成 SQL 折叠分页(`pageProviderRounds`),锚点跟着改。
  const body = regionFrom(src, 'const { rows, total: provTotal } = await pageProviderRounds(', 'out.sort(', 'T04 adminRoundList provider rows');
  // 行键**必须由 `providerRoundKey` 造** —— 手拼 `a|b|c|d` 就是这条知识的第三处实现。
  assert.match(body, /providerRoundKey\(\{/, '三方行的行键没走 providerRoundKey');
  assert.match(body, /key: `provider:\$\{foldKey\}`/, '三方行的 React key 必须是分组键');
  assert.doesNotMatch(body, /key: `provider:\$\{r\.(id|roundId)\}`/, '不许退回用局号当行键');
  assert.match(body, /\bid: r\.roundId,/, '局号仍作为 id 展示/对单');
  // 页面用 rowKey="key",没有别的地方再从 id 派生行键
  const table = read('src/app/admin/rounds/RoundsTable.tsx');
  assert.match(table, /rowKey="key"/);
});
