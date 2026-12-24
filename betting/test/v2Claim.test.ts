import test from 'node:test';
import assert from 'node:assert/strict';
import { V2_NETWORK_ERROR, type V2Result } from '../src/lib/v2/api';
import { createV2Claim, v2ClaimNeedsLook, v2ClaimNote, type V2ClaimOutcome } from '../src/lib/v2/claimFlow';

// /v2 领取流程(v2-features T05)。真库上的并发与「响应丢了」由实机验(verify/T05);这里钉流程本身。

type S = { claimed: bigint };
const lost = (status = 0): V2Result<never> => ({ ok: false, status, message: V2_NETWORK_ERROR });
const no = (message: string, status = 400): V2Result<never> => ({ ok: false, status, message });

/** `posts` / `reads` 按顺序给;读完最后一份就一直给最后一份。 */
function rig(posts: V2Result<bigint>[], reads: (V2Result<S>)[]) {
  const log = { posts: 0, reads: 0, paid: 0, shown: null as S | null };
  const flow = createV2Claim<S>({
    post: async () => posts[Math.min(log.posts++, posts.length - 1)],
    read: async () => reads[Math.min(log.reads++, reads.length - 1)],
    landed: (a, b) => b.claimed - a.claimed,
    onData: (s) => { log.shown = s; },
    onPaid: () => { log.paid += 1; },
    wait: async () => {},
    timeoutMs: 40,
  });
  return { flow, log };
}
const at = (claimed: bigint): V2Result<S> => ({ ok: true, data: { claimed } });
const before: S = { claimed: 100n };

test('领到了:报到账金额,重取一次,到账只通知一次', async () => {
  const { flow, log } = rig([{ ok: true, data: 25n }], [at(125n)]);
  assert.deepEqual(await flow.claim(before), { kind: 'paid', cents: 25n, stale: false });
  assert.deepEqual([log.posts, log.reads, log.paid], [1, 1, 1]);
});

test('连点:上一次没了结之前(包括重取数据那一段)再点不发请求', async () => {
  let release = () => {};
  let posts = 0;
  let reading = false;
  const flow = createV2Claim<S>({
    post: async () => { posts += 1; return { ok: true, data: 25n }; },
    read: () => { reading = true; return new Promise((done) => { release = () => done(at(125n)); }); },
    landed: () => 0n, onData() {}, onPaid() {},
  });
  const first = flow.claim(before);
  assert.equal(await flow.claim(before), null);
  while (!reading) await new Promise((r) => { setImmediate(r); });
  assert.equal(await flow.claim(before), null, '重取数据还没回来就解锁了 —— 页面上还是旧的可领数,会再发一次');
  assert.equal(await flow.check(), null);
  release();
  assert.equal((await first)?.kind, 'paid');
  assert.equal(posts, 1);
});

test('响应丢了但服务端已经发了钱:不说失败,重取后报到账;领取请求只发过一次', async () => {
  for (const r of [lost(0), lost(200), lost(502), no('服务器开小差了', 500)]) {
    const { flow, log } = rig([r], [at(125n)]);
    const x = await flow.claim(before);
    assert.deepEqual(x, { kind: 'landed', cents: 25n }, `状态 ${r.ok ? 200 : r.status}`);
    assert.deepEqual([log.posts, log.paid], [1, 1]);
    assert.doesNotMatch(v2ClaimNote(x!, () => '已领取 $0.25').text, /失败|异常|错误/);
  }
});

test('服务端晚一点才发完:多看几眼就看到;一直没看到就照实说,仍不重发、不说失败', async () => {
  const late = rig([lost()], [at(100n), at(100n), at(125n)]);
  assert.equal((await late.flow.claim(before))?.kind, 'landed');
  assert.deepEqual([late.log.posts, late.log.reads], [1, 3]);
  const none = rig([lost()], [at(100n)]);
  const x = await none.flow.claim(before);
  assert.deepEqual(x, { kind: 'unknown' });
  assert.deepEqual([none.log.posts, none.log.paid], [1, 0]);
  assert.ok(v2ClaimNeedsLook(x!));
  assert.doesNotMatch(v2ClaimNote(x!, String).text, /失败/);
});

test('连重取也没成:说没取到;之后「重新查看」不发领取请求,看到到账再通知一次', async () => {
  const { flow, log } = rig([lost()], [lost(), lost(), lost(), at(125n)]);
  assert.deepEqual(await flow.claim(before), { kind: 'unread' });
  assert.equal(log.paid, 0);
  assert.deepEqual(await flow.check(), { kind: 'landed', cents: 25n });
  assert.deepEqual([log.posts, log.paid], [1, 1]);
});

test('结果不明时再点一次、服务端回「没有可领」:其实是上一次到账了,报到账而不是报拒绝', async () => {
  const { flow, log } = rig([lost(), no('当前无可领取返水')], [at(100n), at(100n), at(100n), at(125n)]);
  assert.equal((await flow.claim(before))?.kind, 'unknown');
  assert.deepEqual(await flow.claim(before), { kind: 'landed', cents: 25n });
  assert.equal(log.paid, 1);
});

test('请求一直不回来:到时限按没收到答复处理,不会永远转圈', async () => {
  const flow = createV2Claim<S>({
    post: () => new Promise(() => {}), read: async () => at(125n), landed: (a, b) => b.claimed - a.claimed, onData() {}, onPaid() {}, timeoutMs: 10,
  });
  assert.equal((await flow.claim(before))?.kind, 'landed');
});

test('服务端明确拒绝:原话显示,重取数据,不通知到账', async () => {
  const { flow, log } = rig([no('可领取返水不足,满 $10 可领取')], [at(100n)]);
  const x = await flow.claim(before);
  assert.deepEqual(x, { kind: 'refused', status: 400, message: '可领取返水不足,满 $10 可领取', stale: false });
  assert.equal(v2ClaimNote(x!, String).text, '可领取返水不足,满 $10 可领取');
  assert.deepEqual([log.reads, log.paid], [1, 0]);
});

test('接口说成功但这次领到 0(另一台设备先领走):不编一个金额', async () => {
  const gone = rig([{ ok: true, data: 0n }], [at(100n)]);
  assert.deepEqual(await gone.flow.claim(before), { kind: 'empty' });
  assert.equal(gone.log.paid, 0);
  const other = rig([{ ok: true, data: 0n }], [at(125n)]);
  assert.deepEqual(await other.flow.claim(before), { kind: 'landed', cents: 25n }, '打开页面之后被领走的,余额确实多了,要告诉玩家');
});

test('到账了但重取没成:说清页面还是旧数;补看一眼不会再通知第二次', async () => {
  const { flow, log } = rig([{ ok: true, data: 25n }], [lost(), at(125n)]);
  const x = (await flow.claim(before)) as V2ClaimOutcome;
  assert.deepEqual(x, { kind: 'paid', cents: 25n, stale: true });
  assert.ok(v2ClaimNeedsLook(x));
  assert.deepEqual(await flow.check(), { kind: 'paid', cents: 25n, stale: false });
  assert.equal(log.paid, 1);
});
