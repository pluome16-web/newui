import test from 'node:test';
import assert from 'node:assert/strict';
import type { DepositNetwork } from '@prisma/client';
import {
  buildChainEntry, mergeChainEntry, markChainFailed, rescanVerdict,
  snapshotTotalCents, parseChainSnapshot, chainsWithSkeletons, RESCAN_COOLDOWN_MS,
  type ChainScanDetail,
} from '../src/lib/sweepByChainSpec';

// 按链待归集快照的判定层(PRD sweep-ops-page)。纯函数看不见界面 —— 不对页面下结论。

const NET = 'ETHEREUM' as DepositNetwork;
const addr = (i: number, cents: bigint) => ({
  address: `0x${String(i).padStart(40, '0')}`, cents,
  tokens: [{ symbol: 'USDT', cents }],
});
const detail = (addresses: ChainScanDetail['addresses']): ChainScanDetail =>
  ({ network: NET, failed: false, disabled: false, addresses });

test('buildChainEntry:按金额倒序,top N 截断,尾部聚合成 dust', () => {
  const e = buildChainEntry(detail([addr(1, 100n), addr(2, 300n), addr(3, 200n)]), '2026-09-02T00:00:00Z', 2);
  assert.equal(e.unsweptCents, '600');
  assert.equal(e.addressCount, 3);
  assert.deepEqual(e.top.map((a) => a.cents), ['300', '200']);
  assert.equal(e.dustCount, 1);
  assert.equal(e.dustCents, '100');
});

test('buildChainEntry:零余额地址不计入(有过订单但已归干净)', () => {
  const e = buildChainEntry(detail([addr(1, 0n), addr(2, 50n)]), 't', 50);
  assert.equal(e.addressCount, 1);
  assert.equal(e.unsweptCents, '50');
});

test('buildChainEntry:failed 输入直接抛 —— 没查到不许被造成 0', () => {
  // 「没查到」和「没钱了」是两回事;把失败当空数组构建,页面就会显示 $0。
  assert.throws(() => buildChainEntry({ ...detail([]), failed: true }, 't'));
});

test('mergeChainEntry:同链替换、新链追加,其余链的数不动(重查只刷单链)', () => {
  const a = buildChainEntry(detail([addr(1, 100n)]), 't1');
  const snap1 = mergeChainEntry(null, a);
  const b = buildChainEntry(detail([addr(1, 700n)]), 't2');
  const snap2 = mergeChainEntry(snap1, b);
  assert.equal(snap2.chains.length, 1);
  assert.equal(snap2.chains[0].unsweptCents, '700');
  const c = { ...b, network: 'ARBITRUM' as DepositNetwork };
  const snap3 = mergeChainEntry(snap2, c);
  assert.equal(snap3.chains.length, 2);
  assert.equal(snap3.chains[0].unsweptCents, '700');
});

test('markChainFailed:有旧条目 → 保留旧数只翻标记;没有 → 造「查过但没查到」条目', () => {
  const snap = mergeChainEntry(null, buildChainEntry(detail([addr(1, 500n)]), 't1'));
  const after = markChainFailed(snap, NET, 'RPC 超时', 't2');
  assert.equal(after.chains[0].unsweptCents, '500', '失败把旧数弄丢了 —— 没查到 ≠ 0');
  assert.equal(after.chains[0].failed, true);
  assert.equal(after.chains[0].failReason, 'RPC 超时');
  const fresh = markChainFailed(null, NET, 'RPC 超时', 't2');
  assert.equal(fresh.chains[0].failed, true);
});

test('rescanVerdict:从没查过放行;冷却期内拒并给剩余秒;过期放行;坏时间当没查过', () => {
  const now = 1_700_000_000_000;
  assert.equal(rescanVerdict(null, now).allowed, true);
  const recent = new Date(now - 60_000).toISOString();
  const v = rescanVerdict(recent, now);
  assert.equal(v.allowed, false);
  assert.equal(v.remainSec, Math.ceil((RESCAN_COOLDOWN_MS - 60_000) / 1000));
  const old = new Date(now - RESCAN_COOLDOWN_MS - 1).toISOString();
  assert.equal(rescanVerdict(old, now).allowed, true);
  assert.equal(rescanVerdict('garbage', now).allowed, true);
});

test('snapshotTotalCents:跨链求和;failed 链的旧数照算(它是上次查到的下界);坏数跳过', () => {
  let snap = mergeChainEntry(null, buildChainEntry(detail([addr(1, 100n)]), 't'));
  snap = mergeChainEntry(snap, { ...buildChainEntry(detail([addr(2, 200n)]), 't'), network: 'ARBITRUM' as DepositNetwork, failed: true });
  assert.equal(snapshotTotalCents(snap), 300n);
  snap.chains[0].unsweptCents = 'not-a-number';
  assert.equal(snapshotTotalCents(snap), 200n);
  assert.equal(snapshotTotalCents(null), 0n);
});

test('chainsWithSkeletons:快照缺的候选链补骨架行(还没查过 ≠ 0,首日重查按钮有处可点)', () => {
  const snap = mergeChainEntry(null, buildChainEntry(detail([addr(1, 100n)]), 't'));
  const out = chainsWithSkeletons(snap, [
    { network: NET, disabled: false },                            // 快照已有 —— 不重复
    { network: 'ARBITRUM' as DepositNetwork, disabled: true },    // 缺 —— 补骨架
  ]);
  assert.equal(out.length, 2);
  const skel = out.find((c) => c.network === 'ARBITRUM');
  assert.equal(skel?.at, null, '骨架行的标记是 at:null —— 前端据此显示「还没查过」而不是 0');
  assert.equal((skel as { disabled: boolean }).disabled, true);
  // 无快照 + 有候选 → 全骨架(部署首日的形态)
  const fresh = chainsWithSkeletons(null, [{ network: NET, disabled: false }]);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].at, null);
});

test('parseChainSnapshot:坏 JSON / 形状不对 → null(记录坏了当没查过,空态比编出来的数有用)', () => {
  assert.equal(parseChainSnapshot('{broken'), null);
  assert.equal(parseChainSnapshot(JSON.stringify({ nope: 1 })), null);
  assert.equal(parseChainSnapshot(null), null);
  const ok = parseChainSnapshot(JSON.stringify(mergeChainEntry(null, buildChainEntry(detail([addr(1, 1n)]), 't'))));
  assert.equal(ok?.chains.length, 1);
});
