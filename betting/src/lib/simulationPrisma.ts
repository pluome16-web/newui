import 'server-only';
import { DomainError } from './domainError';
import { PrismaClient } from '@prisma/client';
import { prisma } from './prisma';

// 活动试算专用的**只读**数据库连接(PRD `2026-08-09-promo-dryrun-real-data.md`)。
//
// ── 为什么要第二个连接 ────────────────────────────────────────────────────
// 试算要回答「这条活动如果上个月开着,会发多少钱」,那必须读**真实历史**。
// 开发期主库里全是联调造的测试数据,拿它算出来的数字对运营没有任何参考价值
// —— 而一个不可信的数字比没有更糟,运营看两次就再也不看了。
//
// 目标形态(用户 2026-08-09 定):常驻**试算库**,每天从生产备份恢复(数据 T-1)。
// 开发阶段(用户同日定):`SIMULATION_DATABASE_URL` 直接指向生产库,**只读**。
//
// ── 只读靠结构保证,不靠小心 ──────────────────────────────────────────────
// 开发阶段这个连接指向的是**生产库**。「我们只写查询」是一句承诺,不是一道闸;
// 一次手滑、一次复制粘贴、一次重构就能把它变成写操作,而那是不可逆的。
// 所以这里用 Prisma 扩展把所有写操作拦成**抛错**:走到写就炸,不是"大概不会写"。
//
// ── 没配就回落主库,但界面必须说出来 ──────────────────────────────────────
// 未配置时用主库(= 升级前的现状,不是退化)。但**数据来源要如实显示** ——
// 藏起来的形态是运营拿着一个 T-1 的数字当实时用,或者拿着测试数据当生产用。

/** 所有会改数据的 Prisma 动作。列全 —— 漏一个就等于开了一道后门。 */
const WRITE_ACTIONS = new Set([
  'create', 'createMany', 'createManyAndReturn',
  'update', 'updateMany', 'updateManyAndReturn',
  'upsert', 'delete', 'deleteMany',
  'executeRaw', 'executeRawUnsafe', '$executeRaw', '$executeRawUnsafe',
]);

export class SimulationWriteBlocked extends DomainError {
  constructor(action: string, model: string) {
    super(
      `试算连接是只读的,拒绝执行 ${model}.${action}。`
      + '它在开发阶段直连生产库 —— 任何写操作都不可逆,所以这里是硬拦不是提醒。',
    );
    this.name = 'SimulationWriteBlocked';
  }
}

function readOnly(client: PrismaClient) {
  return client.$extends({
    query: {
      $allOperations({ operation, model, args, query }) {
        if (WRITE_ACTIONS.has(operation)) throw new SimulationWriteBlocked(operation, model ?? '(raw)');
        return query(args);
      },
    },
  });
}

const globalForSim = globalThis as unknown as { simPrisma?: PrismaClient };

/** 配了独立试算库就用它,没配就回落主库。**两条路都套只读扩展**。 */
const rawClient: PrismaClient = process.env.SIMULATION_DATABASE_URL
  ? (globalForSim.simPrisma ??= new PrismaClient({
      datasources: { db: { url: process.env.SIMULATION_DATABASE_URL } },
      log: ['error'],
    }))
  : prisma;

export const simulationPrisma = readOnly(rawClient);

/** 试算读的是哪个库、数据截止到什么时候 —— 界面必须常驻显示,不许折叠。 */
export interface SimulationSource {
  /** `replica` = 独立试算库(T-1 快照);`primary` = 主库(实时)。 */
  kind: 'replica' | 'primary';
  label: string;
}

export function simulationSource(): SimulationSource {
  return process.env.SIMULATION_DATABASE_URL
    ? { kind: 'replica', label: '试算库 · 每日从生产备份恢复' }
    : { kind: 'primary', label: '主库 · 实时数据' };
}
