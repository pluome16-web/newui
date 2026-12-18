// 内部入口 HTTP E2E:/api/internal/watch 与 /api/internal/jobs(批六第二段 §3.2)。
//
// ── 为什么必须走 HTTP ─────────────────────────────────────────────────────
// 拆分后 worker 打的是**两个**入口;jobs 那个是本批新建的路由文件 ——
// 路由文件存在、typecheck 绿,都证明不了 Next 真的把它挂上了(目录放错一层、
// 忘了 export POST,都要打开真实例才看得见)。两条各验:鉴权(错密钥 401)+
// 正常 tick(200 + 各自的心跳行真的落库)。心跳行是服务状况页那两张卡的数据源,
// 不落库的形态 = 页面恒报「已停止」。
//
// 运行(聚合器自动跑):DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 \
//   npx tsx scripts/e2e-internal-endpoints.ts

import { readFileSync } from 'node:fs';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

// 实例(next start)自己会读 .env 里的 WATCH_TICK_SECRET;本脚本作为「worker 侧」
// 也从 .env 拿同一份 —— 聚合器的子进程 env 里没有它(npm 不加载 .env)。
function watchSecret(): string {
  if (process.env.WATCH_TICK_SECRET) return process.env.WATCH_TICK_SECRET;
  const line = readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split('\n').find((l) => l.startsWith('WATCH_TICK_SECRET='));
  return (line ?? '').replace(/^WATCH_TICK_SECRET=/, '').replace(/^"|"$/g, '');
}

async function heartbeatValue(key: string): Promise<{ value: string; updatedAt: Date } | null> {
  return prisma.systemState.findUnique({ where: { key }, select: { value: true, updatedAt: true } });
}

async function main() {
  const secret = watchSecret();
  if (!secret) throw new Error('.env 里没有 WATCH_TICK_SECRET —— 实例侧同样没配,先配再跑');

  const req = (path: string, method: 'GET' | 'POST', sec: string) => fetch(`${BASE}${path}`, {
    method,
    headers: { 'x-watch-secret': sec, 'x-supervisor': 'e2e-internal' },
    signal: AbortSignal.timeout(180_000),
  });

  // ── /jobs:本批新建的路由,走完整 POST(鉴权 + 真跑一轮 + 心跳落库)──────────
  {
    const bad = await req('/api/internal/jobs', 'POST', 'wrong-secret');
    check('/api/internal/jobs:错密钥 401(内部入口不许裸奔)', bad.status === 401, `HTTP ${bad.status}`);
    const before = Date.now();
    const ok = await req('/api/internal/jobs', 'POST', secret);
    check('/api/internal/jobs:正确密钥 200', ok.status === 200, `HTTP ${ok.status}`);
    const hb = await heartbeatValue('jobs:lastTick');
    check('/api/internal/jobs:心跳 jobs:lastTick 已落库且是新写的',
      !!hb && hb.value === 'e2e-internal' && hb.updatedAt.getTime() >= before - 5_000,
      hb ? `${hb.value} @ ${hb.updatedAt.toISOString()}` : '无此行');
  }

  // ── /watch:只烟测鉴权与路由存在(GET 健康快照,不真扫链)────────────────────
  // 不用 POST:真扫链要打各链 RPC,测试库租户配的端点在无网/限流时一趟能超过 2 分钟
  //(2026-08-25 实撞:聚合器里这一步 120s 超时)。扫链路径不是本批改的 ——
  // 本批只从这个路由里**拿走**了 runDueJobs,那一半由 schedulerSplit 源码守卫钉着;
  // watch:lastTick 心跳的落库属于既有行为,由服务状况页与生产 worker 天天在验。
  {
    const bad = await req('/api/internal/watch', 'POST', 'wrong-secret');
    check('/api/internal/watch:错密钥 401(内部入口不许裸奔)', bad.status === 401, `HTTP ${bad.status}`);
    const ok = await req('/api/internal/watch', 'GET', secret);
    check('/api/internal/watch:正确密钥 GET 200(路由仍在、鉴权仍通)', ok.status === 200, `HTTP ${ok.status}`);
  }

  // ── 收尾卫生:清掉本次 jobs tick 在测试库里造出的孤儿投递行 ────────────────
  // jobs tick 会跑 promo-emit-backfill,给测试库里的**历史事件**补建投递行;而那些
  // 事件的主人(历次 E2E 的租户)清理时会删事件、留下投递行 —— 孤儿会占住
  // dispatchPendingBatch 的队头(take 200,老的先跑)空转 5 轮,把后续 E2E 自己的
  // 投递行饿在队尾(2026-08-25 实撞:615 行积压把 cryptogame E2E 的返水断言饿红)。
  // 生产没有这个问题 —— 没人删事件行;这是纯测试库卫生。
  await prisma.$executeRaw`
    DELETE FROM "EventDispatch" d WHERE d.status IN ('pending','failed')
      AND NOT EXISTS (SELECT 1 FROM "AnalyticsEvent" e WHERE e.id = d."eventId")`;

  console.log(failedCount ? `\n内部入口 HTTP E2E:${failedCount} 条失败\n` : '\n内部入口 HTTP E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
