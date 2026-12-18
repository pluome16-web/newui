// L2 dispatch 服务 E2E(P4/#165)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-dispatch.ts
//
// 断言 ADR-23 的机制在代码里真的成立:fan-out 与 emit 同事务 · 至少一次(投递先于标记)·
// 超时=放弃不取消(handler 后台仍完成 → 锚的必要性现场演示)· 失败隔离 · 重试上限 → failed ·
// immediate 只投 immediate 档 · 注册闸(telemetry 不许挂)。
// 假订阅者经 _registerUnsafeForTest 注入 —— 生产注册闸(assertSubscribable)不为测试开洞,
// 但 fan-out/投递分支必须在 tier 升档(P6b)之前被真实执行过。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { AnalyticsEvents } from '../src/lib/analyticsEvents';
import {
  registerSubscriber, dispatchPendingBatch, dispatchImmediate,
  _registerUnsafeForTest, _clearRegistryForTest, type Subscriber, type DispatchEvent,
} from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 注册表隔离:先跑一次真注册(把幂等标志置上),再清空 —— 之后 emit 路径里的
  // ensurePromoSubscribers() 会短路,不会把四个真订阅者塞回来污染本脚本的 fan-out 计数。
  ensurePromoSubscribers();
  _clearRegistryForTest();
  const t = await prisma.tenant.create({ data: { slug: `dsp-${Date.now()}`, name: 'DispatchE2E' } });
  const u = await prisma.user.create({ data: { tenantId: t.id, username: `dsp-${Date.now()}`, passwordHash: 'x'.repeat(60) } });
  // **批投递按设计是全局扫描**(系统级 job,不按租户切),而 betting_test 是多个会话同时在用的共享库。
  // 本脚本的批投递一律**圈在自建租户里**:summary 里的计数只数本脚本造的行,也不会把别人的
  // pending 行拿去投给本进程的假订阅者。此前的做法是开头 `eventDispatch.deleteMany({})` 清全表 ——
  // 2026-09-18 就是那一行把并行压测的投递行清掉了(战役「六合彩结算吞吐」L-141),
  // `test/e2eSharedDbScope.test.ts` 现在不许它回来。
  const drain = () => dispatchPendingBatch(200, undefined, t.id);
  try {
    // ── ① 注册闸:telemetry 不许挂(生产闸,不走后门)────────────────────
    assert.throws(() => registerSubscriber({
      name: 'x', events: ['reward.granted'], mode: 'batch', anchor: '有锚', timeoutMs: 1000, handler: async () => {},
    }), /埋点档/, 'telemetry 档(reward.granted)必须被闸拒 —— 只有升到 trigger 的触发底座能挂订阅者');
    ok('注册闸:telemetry 不许挂订阅者(生产闸生效)');

    // ── ② fan-out 与 emit 同事务 ─────────────────────────────────────────
    const calls: Array<{ sub: string; ev: DispatchEvent }> = [];
    const mk = (name: string, over: Partial<Subscriber> = {}): Subscriber => ({
      name, events: ['bet.settled'], mode: 'batch', anchor: `test:${name}`, timeoutMs: 1_000,
      handler: async (ev) => { calls.push({ sub: name, ev }); }, ...over,
    });
    _registerUnsafeForTest(mk('sub-a'));
    _registerUnsafeForTest(mk('sub-b'));

    const emit = () => AnalyticsEvents.betSettled(prisma, {
      tenantId: t.id, userId: u.id, game: 'dice', kind: 'inhouse', currency: 'USD',
      betCents: 1000n, payoutCents: 0n, win: false, multiplier: 0, result: null,
    });
    const ev1 = await emit();
    const rows1 = await prisma.eventDispatch.findMany({ where: { eventId: ev1.id } });
    assert.equal(rows1.length, 2, '两个订阅者各一行 pending');
    assert.ok(rows1.every((r) => r.status === 'pending' && r.tenantId === t.id));

    // 事务回滚 → 事件与 fan-out 行都消失(同事务的意义)
    await prisma.$transaction(async (tx) => {
      await AnalyticsEvents.betSettled(tx, {
        tenantId: t.id, userId: u.id, game: 'dice', kind: 'inhouse', currency: 'USD',
        betCents: 1n, payoutCents: 0n, win: false, multiplier: 0, result: null,
      });
      throw new Error('rollback');
    }).catch(() => {});
    assert.equal(await prisma.eventDispatch.count({ where: { tenantId: t.id } }), 2, '回滚事务的 fan-out 行不得残留');
    ok('fan-out 与 emit 同事务(回滚同消失),每订阅者一行 pending');

    // ── ③ 批投递:done + handler 收到权威 payload/occurredAt ─────────────
    const s1 = await drain();
    assert.equal(s1.done, 2, '两行投递成功');
    assert.equal(calls.length, 2);
    assert.equal((calls[0].ev.payload as Record<string, unknown>).betCents, '1000', 'handler 收到原 payload');
    assert.ok(calls[0].ev.occurredAt instanceof Date, 'occurredAt 是权威业务时间(P7 的 asOf 底座)');
    assert.equal(await prisma.eventDispatch.count({ where: { tenantId: t.id, status: 'pending' } }), 0);
    ok('批投递:pending → done,handler 收到完整事件');

    // ── ④ 失败隔离 + 重试 + 上限 → failed ────────────────────────────────
    _clearRegistryForTest();
    let goodCalls = 0;
    _registerUnsafeForTest(mk('sub-good', { handler: async () => { goodCalls++; } }));
    _registerUnsafeForTest(mk('sub-bad', { handler: async () => { throw new Error('炸'); } }));
    const ev2 = await emit();
    const s2 = await drain();
    assert.equal(s2.done, 1, '好订阅者照常投递(失败不传染)');
    assert.equal(s2.retry, 1, '坏订阅者进重试');
    assert.equal(goodCalls, 1);
    const badRow = () => prisma.eventDispatch.findFirstOrThrow({ where: { eventId: ev2.id, subscriber: 'sub-bad' } });
    assert.equal((await badRow()).attempts, 1);
    assert.match((await badRow()).lastError ?? '', /炸/);
    // 重试到上限(MAX_ATTEMPTS=5):再扫 4 轮
    for (let i = 0; i < 4; i++) await drain();
    assert.equal((await badRow()).status, 'failed', '连续失败 5 次 → failed(终态,人工可见)');
    const s3 = await drain();
    assert.equal(s3.scanned, 0, 'failed 行不再被扫描');
    assert.ok(s3.failedTotal >= 1, 'failedTotal 进 summary(→SystemState→服务状况页)');
    ok('失败隔离 · 重试计数 · 5 次后 failed 终态 · failedTotal 可见');

    // ── ⑤ 超时 = 放弃不取消(锚的必要性现场演示)──────────────────────────
    _clearRegistryForTest();
    let slowDone = 0;
    _registerUnsafeForTest(mk('sub-slow', {
      timeoutMs: 50,
      handler: async () => { await sleep(150); slowDone++; }, // 比超时慢,但**仍会完成**
    }));
    const ev3 = await emit();
    const s4 = await drain();
    assert.equal(s4.retry, 1, '超时按可重试失败计');
    await sleep(200);
    assert.equal(slowDone, 1, '**被放弃的 handler 在后台仍完成了** —— 行仍 pending,下轮会重投:');
    await drain();
    await sleep(200);
    assert.equal(slowDone, 2, '重投后副作用发生第二次 —— 这就是订阅者必须自带幂等锚的理由(ADR-21 约束 2)');
    const slowRow = await prisma.eventDispatch.findFirstOrThrow({ where: { eventId: ev3.id } });
    assert.equal(slowRow.status, 'pending', '恒慢的 handler 每轮都超时 → 行留 pending 继续重试(直到上限 failed)');
    assert.equal(slowRow.attempts, 2);
    ok('超时=放弃不取消:副作用双发被现场演示,锚是唯一防线');

    // ── ⑥ immediate 只投 immediate 档,batch 档留给扫描 ──────────────────
    _clearRegistryForTest();
    const modes: string[] = [];
    _registerUnsafeForTest(mk('sub-imm', { mode: 'immediate', handler: async () => { modes.push('imm'); } }));
    _registerUnsafeForTest(mk('sub-bat', { mode: 'batch', handler: async () => { modes.push('bat'); } }));
    const ev4 = await emit();
    await dispatchImmediate(ev4.id);
    assert.deepEqual(modes, ['imm'], 'immediate 直调只投 immediate 档');
    assert.equal(await prisma.eventDispatch.count({ where: { eventId: ev4.id, status: 'pending' } }), 1, 'batch 档仍 pending');
    await drain();
    assert.deepEqual(modes, ['imm', 'bat'], 'batch 档由扫描兜底');
    ok('双模式:immediate 只是快路径,batch 扫描是保证');

    // ── ⑦ immediate 投递失败**不得吞掉行**(#170 接线后这条才有生产意义)────
    // 接线之前 immediate 没有生产调用点,失败路径怎么走无人关心;接上之后它成了
    // 充值奖金的第一条路径,失败必须交还 batch,否则玩家的奖金随一次抖动永久消失。
    _clearRegistryForTest();
    _registerUnsafeForTest(mk('sub-boom', { mode: 'immediate', handler: async () => { throw new Error('boom'); } }));
    const ev5 = await emit();
    await dispatchImmediate(ev5.id); // 自身不抛(全程吞异常)
    const boomRow = await prisma.eventDispatch.findFirstOrThrow({ where: { eventId: ev5.id } });
    assert.equal(boomRow.status, 'pending', 'immediate 失败 → 行留 pending 交还 batch(不是 done,也不是立刻 failed)');
    assert.equal(boomRow.attempts, 1, '失败计入 attempts(与 batch 共用同一条 5 次上限)');
    assert.match(boomRow.lastError ?? '', /boom/, '失败原因落库,不静默');
    ok('immediate 失败交还 batch:快路径抖动不会吃掉一笔发放');

    // ── ⑧ **行认领:同一行不被并发跑两次 handler**(审查 P1-14)──────────────────
    // immediate 与 batch(或深回填与批扫)会赛跑同一行。此前 handler 在认领之前跑,
    // 两个 worker 都会执行,bookkeeping 打架。认领后:一个抢到 processing 跑 handler,
    // 另一个撞不到 pending → skipped,handler 只跑一次。这里用一个**慢** handler 制造
    // 时间窗:immediate 认领后正在跑,batch 同时来扫,必须 skip 而不是再跑一遍。
    _clearRegistryForTest();
    let claimRuns = 0;
    _registerUnsafeForTest(mk('sub-claim', {
      mode: 'immediate',
      handler: async () => { claimRuns++; await sleep(120); }, // 认领后占着 processing 一会儿
    }));
    // 先清掉前面子测试遗留的 pending 行,让这一段只关心 ev6(否则 batch 会扫到旧行,干扰观察)
    await prisma.eventDispatch.deleteMany({ where: { tenantId: t.id } });
    const ev6 = await emit();
    const immP = dispatchImmediate(ev6.id);       // 认领 → processing → 跑 handler(慢)
    await sleep(30);                               // 让 immediate 先认领
    const mid = await prisma.eventDispatch.findFirstOrThrow({ where: { eventId: ev6.id } });
    assert.equal(mid.status, 'processing', '认领后该行是 processing —— 不在 pending 集里,batch 抢不到');
    const s7 = await drain();       // 此刻该行是 processing,batch 不该碰它
    assert.equal(s7.scanned, 0, 'batch 扫不到已被 immediate 认领的行');
    await immP;
    assert.equal(claimRuns, 1, '**handler 只跑一次** —— 行认领挡住了并发双投');
    const claimRow = await prisma.eventDispatch.findFirstOrThrow({ where: { eventId: ev6.id } });
    assert.equal(claimRow.status, 'done', '认领者跑完标 done');
    ok('**行认领**:同一行只被一个 worker 跑 handler,并发另一方 skip(不重复发钱)');

    console.log(`\n✅ dispatch 服务 E2E 通过(${passed} 组断言)\n`);
  } finally {
    _clearRegistryForTest();
    await prisma.eventDispatch.deleteMany({ where: { tenantId: t.id } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: t.id } });
    await prisma.user.deleteMany({ where: { tenantId: t.id } });
    await prisma.tenant.delete({ where: { id: t.id } });
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
