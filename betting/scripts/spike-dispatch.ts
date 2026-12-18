// dispatch 宿主 spike(#157 / 审计 A1)。betting_test 专用,可反复跑。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/spike-dispatch.ts
//
// 要回答的四个问题(结论固化进 ADR-23):
//   ① fan-out 写入给业务事务加多少延迟(对照 dispatch 5ms 预算)—— K=0/1/3 订阅者 A/B
//   ② 零游标扫描是否成立:崩溃中断的行留在 pending,下一轮完整捡起(至少一次)
//   ③ 新增订阅者的 backfill:INSERT…SELECT + skipDuplicates,可反复跑
//   ④ 并发双 sweep 的行为:允许双投递(由订阅者幂等锚兜住),状态收敛到 done ——
//      这正是「immediate 模式只是优化、batch 模式才是保证」可以成立的前提

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const ok = (n: string) => console.log(`  ✓ ${n}`);

async function main() {
  const t = await prisma.tenant.create({ data: { slug: `spk-${Date.now()}`, name: 'DispatchSpike' } });
  try {
    // ── ① fan-out 写入成本(同环境 A/B,n=300)────────────────────────────
    const N = 300, WARM = 20;
    async function bench(k: number): Promise<{ p50: number; p99: number }> {
      const xs: number[] = [];
      for (let i = 0; i < N + WARM; i++) {
        const t0 = performance.now();
        await prisma.$transaction(async (tx) => {
          const ev = await tx.analyticsEvent.create({
            data: { tenantId: t.id, userId: null, type: 'bet.settled', version: 1, payload: { k, i } },
          });
          if (k > 0) {
            await tx.eventDispatch.createMany({
              data: Array.from({ length: k }, (_, s) => ({ tenantId: t.id, eventId: ev.id, subscriber: `sub-${s}` })),
              skipDuplicates: true,
            });
          }
        });
        if (i >= WARM) xs.push(performance.now() - t0);
      }
      xs.sort((a, b) => a - b);
      const p = (q: number) => xs[Math.min(xs.length - 1, Math.ceil(q * xs.length) - 1)];
      return { p50: p(0.5), p99: p(0.99) };
    }
    const k0 = await bench(0), k1 = await bench(1), k3 = await bench(3);
    console.log('  fan-out 写入成本(事件 insert + K 行 pending):');
    console.log(`    K=0  p50 ${k0.p50.toFixed(2)}  p99 ${k0.p99.toFixed(2)} ms(基线:仅事件)`);
    console.log(`    K=1  p50 ${k1.p50.toFixed(2)}  p99 ${k1.p99.toFixed(2)}  → 增量 p50 ${(k1.p50 - k0.p50).toFixed(2)}`);
    console.log(`    K=3  p50 ${k3.p50.toFixed(2)}  p99 ${k3.p99.toFixed(2)}  → 增量 p50 ${(k3.p50 - k0.p50).toFixed(2)}`);
    assert.ok(k3.p50 - k0.p50 < 5, 'K=3 fan-out p50 增量须低于 5ms 预算');
    ok(`fan-out 成本在预算内(K=3 p50 增量 ${(k3.p50 - k0.p50).toFixed(2)}ms < 5ms)`);
    await prisma.eventDispatch.deleteMany({ where: { tenantId: t.id } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: t.id } });

    // ── 夹具:M 个事件 × 2 订阅者 ────────────────────────────────────────
    const M = 20;
    const evIds: string[] = [];
    for (let i = 0; i < M; i++) {
      const ev = await prisma.$transaction(async (tx) => {
        const e = await tx.analyticsEvent.create({ data: { tenantId: t.id, userId: null, type: 'deposit.credited', version: 1, payload: { i } } });
        await tx.eventDispatch.createMany({
          data: ['bonus', 'milestone'].map((s) => ({ tenantId: t.id, eventId: e.id, subscriber: s })),
          skipDuplicates: true,
        });
        return e;
      });
      evIds.push(ev.id);
    }

    // 最小 sweep:零游标,纯 status 扫描。真实实现挂 scheduler JOBS(claim() 单赢家/tick)。
    const delivered: string[] = []; // `${eventId}:${subscriber}` 的投递流水(可重复=至少一次)
    async function sweep(opts: { crashAfter?: number } = {}): Promise<number> {
      const pending = await prisma.eventDispatch.findMany({
        where: { tenantId: t.id, status: 'pending' },
        orderBy: { createdAt: 'asc' }, take: 500,
      });
      let n = 0;
      for (const row of pending) {
        delivered.push(`${row.eventId}:${row.subscriber}`); // 「调订阅者」发生在标记 done 之前
        n++;
        if (opts.crashAfter && n >= opts.crashAfter) return n; // 模拟进程崩溃:已投递未标记
        await prisma.eventDispatch.update({ where: { id: row.id }, data: { status: 'done', attempts: { increment: 1 } } });
      }
      return n;
    }

    // ── ② 崩溃恢复:至少一次,零丢失 ─────────────────────────────────────
    const firstRun = await sweep({ crashAfter: 15 }); // 投递 15 条后"崩",只有 14 条标了 done
    assert.equal(firstRun, 15);
    const secondRun = await sweep(); // 下一轮:捡起剩余 pending(含那条已投未标的 → 重复投递)
    assert.equal(await prisma.eventDispatch.count({ where: { tenantId: t.id, status: 'pending' } }), 0, '两轮后 pending 清零');
    const uniq = new Set(delivered);
    assert.equal(uniq.size, M * 2, `全部 ${M * 2} 个投递目标都被覆盖(零丢失)`);
    assert.equal(delivered.length, M * 2 + 1, '恰有 1 次重复投递(崩溃点那条)—— 至少一次语义,由订阅者幂等锚兜住');
    ok(`崩溃恢复:${firstRun}+${secondRun} 投递,零丢失,重复 1 次(设计内)`);

    // ── ③ 新增订阅者 backfill:INSERT…SELECT 等价 + 可反复跑 ─────────────
    const hist = await prisma.analyticsEvent.findMany({ where: { tenantId: t.id, type: 'deposit.credited' }, select: { id: true } });
    const bf1 = await prisma.eventDispatch.createMany({
      data: hist.map((e) => ({ tenantId: t.id, eventId: e.id, subscriber: 'late-subscriber' })),
      skipDuplicates: true,
    });
    assert.equal(bf1.count, M, '新订阅者:历史事件全量补 pending');
    const bf2 = await prisma.eventDispatch.createMany({
      data: hist.map((e) => ({ tenantId: t.id, eventId: e.id, subscriber: 'late-subscriber' })),
      skipDuplicates: true,
    });
    assert.equal(bf2.count, 0, 'backfill 重跑零新增(skipDuplicates)');
    ok('新增订阅者 backfill:全量补齐、可反复跑');

    // ── ④ 并发双 sweep(无 claim 保护的最坏情形)────────────────────────
    // 真实批模式由 scheduler claim() 保证单赢家;这里故意去掉保护跑两个并发 sweep,
    // 验证**最坏情形也只是双投递而非丢失/死锁** —— immediate 模式与 batch 模式赛跑
    // 同理,这就是「immediate 只是优化」成立的前提。
    delivered.length = 0;
    const [a, b] = await Promise.all([sweep(), sweep()]);
    assert.equal(await prisma.eventDispatch.count({ where: { tenantId: t.id, status: 'pending' } }), 0, '并发后 pending 清零');
    const uniq2 = new Set(delivered);
    assert.equal(uniq2.size, M, '全部目标覆盖');
    console.log(`    并发双 sweep:共投递 ${a}+${b}=${delivered.length},唯一 ${uniq2.size},重复 ${delivered.length - uniq2.size}(允许,锚兜住)`);
    ok('并发双 sweep:零丢失、状态收敛,重复投递在设计内');

    console.log('\n✅ dispatch spike 四问全部落定 —— 结论见 ADR-23\n');
  } finally {
    await prisma.eventDispatch.deleteMany({ where: { tenantId: t.id } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: t.id } });
    await prisma.tenant.delete({ where: { id: t.id } });
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
