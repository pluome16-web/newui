import { PrismaClient } from '@prisma/client';
import { noteDbQuery } from './dbLoadStats';

// Reuse a single PrismaClient across hot reloads in dev.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// Distributed self-host capture (PRD 2026-07-05) is done by Postgres triggers, NOT here —
// installed via installCaptureTriggers() at instance startup (DEPLOYMENT_MODE=instance).
// The client stays plain so the default/central deployment is completely unaffected.
/**
 * 连接池与事务超时(批六,2026-08-25 架构复评)。
 *
 * ── 为什么显式设,而不是"让运维在连接串里加参数" ──────────────────────────
 * 不设时 Prisma 按 `CPU 数 × 2 + 1` 算池子 —— 生产是**单核共享 CPU**,也就是
 * **约 3 条连接**。而交互式事务在等锁期间**全程占着连接**,3 条一满,后续请求
 * 直接 `P2024`(连接池超时)→ 裸 500。这不是"慢",是"打不开"。
 * 靠连接串传参的问题是**漏了不会报错**:换个部署、换个人写 env,池子悄悄退回 3 条,
 * 而故障形态是高峰期偶发 500 —— 最难归因的那一种。写在代码里,它跟着仓库走。
 *
 * `DB_POOL_SIZE` 留出口是给"数据库侧连接数有上限"的部署(如 Neon 免费档)——
 * **池子不是越大越好**:上游总连接数 = 实例数 × 池大小,超过数据库的
 * `max_connections` 就是把"应用等连接"换成"数据库拒绝连接",更糟。
 *
 * `pool_timeout` 从默认 10s 收到 8s:等连接等满 10 秒的请求,用户早就走了;
 * 早点失败早点释放,比堆积更有利于恢复。
 */
function urlWithPool(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined; // 交给 Prisma 自己报"没配"
  try {
    const u = new URL(raw);
    if (!u.searchParams.has('connection_limit')) {
      u.searchParams.set('connection_limit', process.env.DB_POOL_SIZE || '15');
    }
    if (!u.searchParams.has('pool_timeout')) u.searchParams.set('pool_timeout', '8');
    return u.toString();
  } catch {
    return raw; // 连接串形状怪异时原样透传,不因为这层优化把服务弄挂
  }
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    ...(urlWithPool() ? { datasources: { db: { url: urlWithPool()! } } } : {}),
    // 交互式事务的默认闸:等锁最多 5 秒、整体最多 15 秒。**不设的话默认是
    // maxWait 2s / timeout 5s** —— 而本项目有资金事务在等 advisory 锁,
    // 5 秒对高峰期偏紧;放宽到 15 秒同时把"卡死"限定在可预期的范围内。
    transactionOptions: { maxWait: 5_000, timeout: 15_000 },
  });

// 查询计数(§3.3 水位):每个模型操作 +1,进服务状况页的「数据库压力」卡。
// 装在这里是因为 client 只在这儿创建一次;计数器模块零依赖(不会循环引用)。
// **必须在写回 globalForPrisma 之前判断复用** —— dev 热重载复用旧 client 时
// 中间件已装过,重复装会让每条查询被数两次。
const reusedClient = !!globalForPrisma.prisma;
if (!reusedClient) {
  prisma.$use(async (params, next) => {
    noteDbQuery();
    return next(params);
  });
}

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;
