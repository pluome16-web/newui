// 一次性:逐条实测定时任务单轮耗时(§3.2 慢任务阈值的依据)。betting_test 专用。
import { JOBS } from '../src/lib/scheduler';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();
async function main() {
  const rows: Array<[string, number, string]> = [];
  for (const j of JOBS) {
    const t0 = Date.now();
    let note = 'ok';
    try {
      await Promise.race([
        j.run(new Date()),
        new Promise((_, rej) => setTimeout(() => rej(new Error('measure-timeout-30s')), 30_000)),
      ]);
    } catch (e) { note = 'err:' + String(e instanceof Error ? e.message : e).replace(/\n/g, ' ').slice(0, 70); }
    rows.push([j.key, Date.now() - t0, note]);
  }
  rows.sort((a, b) => b[1] - a[1]);
  for (const [k, ms, n] of rows) console.log(String(ms).padStart(7) + 'ms', k, n === 'ok' ? '' : n);
  // 收尾卫生:上面真跑了 emit-backfill 等任务,会给测试库历史事件补建投递行 ——
  // 孤儿行会占住 dispatchPendingBatch 队头,饿死后续 E2E(见 e2e-internal-endpoints 尾注)。
  const { prisma } = await import('../src/lib/prisma');
  await prisma.$executeRaw`
    DELETE FROM "EventDispatch" d WHERE d.status IN ('pending','failed')
      AND NOT EXISTS (SELECT 1 FROM "AnalyticsEvent" e WHERE e.id = d."eventId")`;
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
