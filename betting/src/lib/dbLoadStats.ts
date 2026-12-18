// 数据库压力计数器(§3.3 水位)。**本模块不许 import 任何东西** ——
// 它被 prisma.ts 引用(在 client 创建处装计数中间件),import prisma 就是循环引用。
//
// 口径说明:PRD 原文写「每次请求的数据库查询数」。请求级计数需要一个跨 RSC/路由/中间件
// 的请求上下文(edge middleware 与 node 运行时不共享内存),本批先装**查询速率 + 缓存命中率**:
// 它们已足够回答水位要回答的那个问题 ——「进程内缓存够不够,要不要引 Redis」。
// (勘误式偏离,记录在 CHANGELOG;将来真要请求级口径,用 AsyncLocalStorage 包路由层。)

const counters = {
  queries: 0,
  since: Date.now(),
};

/** prisma.ts 的计数中间件调用;别处不要调。 */
export function noteDbQuery(): void {
  counters.queries += 1;
}

export interface DbLoadSnapshot {
  /** 自进程启动(或上次读数)以来的总查询数与时长。 */
  queries: number;
  sinceMs: number;
  perMinute: number;
}

export function dbLoadSnapshot(): DbLoadSnapshot {
  const elapsed = Date.now() - counters.since;
  return {
    queries: counters.queries,
    sinceMs: elapsed,
    perMinute: elapsed > 0 ? Math.round((counters.queries / elapsed) * 60_000) : 0,
  };
}
