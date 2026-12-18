/**
 * **「删一个租户要删哪些表」的唯一一份定义**(纯计算,不连库)。
 *
 * 两个调用方共用它:E2E 夹具收尾(`scripts/e2eCleanup.ts` 的 `purgeTenants`)与
 * 运维清库 CLI(`scripts/purge-tenants.ts`,它也是调同一个 `purgeTenants`)。
 *
 * ── 它补的是哪个洞(2026-09-27)────────────────────────────────────────────
 * `purge-tenants.ts` 原来是**手写表清单**逐张删:schema 里 91 个带 `tenantId` 的模型它只列了
 * 48 个,漏掉的 50 个里有 36 个**没有任何外键链**(整组对账表 `Recon*`、促销进度、画像、
 * LLM 用量、审批单……)—— 它们不会拦住最后那句 `tenant.delete()`,于是租户删掉了、
 * 这些行变成永久孤儿,**脚本报绿**。而 E2E 那一份早就按 DMMF 自动枚举、一张不漏。
 * 同一件事两套实现,手写那套必然先漂;所以收成这一份,守卫 `test/tenantPurgeScope.test.ts`
 * 拿 `schema.prisma` 原文独立数一遍,少覆盖一个模型就红。
 *
 * 这个文件**只 import `@prisma/client` 的 DMMF**,不建连接 —— 守卫要能在没有测试库的
 * 单测进程里 import 它(`e2eCleanup.ts` 顶层有 `assertTestDb()` 闸,单测 import 不了)。
 */
import { Prisma } from '@prisma/client';

type Where = Record<string, unknown>;
export type PurgeStep = { model: string; where: Where };

/** 带 `tenantId` 标量列的全部模型(不含 `Tenant` 自己)—— 由 schema 自动推出,不手抄。 */
export const TENANT_SCOPED_MODELS: readonly string[] = Prisma.dmmf.datamodel.models
  .filter((m) => m.name !== 'Tenant' && m.fields.some((f) => f.name === 'tenantId' && f.kind === 'scalar'))
  .map((m) => m.name);

/**
 * 没有 `tenantId` 列、但挂在租户数据下面的表 —— DMMF 那条枚举不到它们。
 * 五张都有真外键(不删就会把 `tenant.deleteMany` 拦住,或跟着级联走;显式删让顺序不依赖级联细节)。
 */
export const BY_RELATION: readonly { model: string; where: (ids: string[]) => Where }[] = [
  { model: 'Posting', where: (ids) => ({ journalEntry: { tenantId: { in: ids } } }) },
  { model: 'Session', where: (ids) => ({ user: { tenantId: { in: ids } } }) },
  { model: 'OperatorSession', where: (ids) => ({ operator: { tenantId: { in: ids } } }) },
  { model: 'TwoFactorRecoveryCode', where: (ids) => ({ user: { tenantId: { in: ids } } }) },
  // GameCatalogCategory → GameCategory 是 onDelete:Restrict,必须先断链
  { model: 'GameCatalogCategory', where: (ids) => ({ category: { tenantId: { in: ids } } }) },
];

/**
 * **松引用孤儿**:没有 `tenantId`、也没有外键,按父行的 id 删(`purgeTenants` 里先查父 id 再删)。
 * 它们不会拦住删租户,所以没有任何机制会替我们发现漏删 —— 新加这种表时回来这里加一行。
 */
export const LOOSE_ORPHANS = ['NotificationRead', 'SeedState'] as const;

/** 这组租户的删除计划(关系表在前;真正的先后由 `purgeTenants` 的多轮重试按外键自己排)。 */
export function purgePlan(tenantIds: readonly string[]): PurgeStep[] {
  const ids = [...tenantIds];
  const scope: Where = { tenantId: { in: ids } };
  return [
    ...BY_RELATION.map((r) => ({ model: r.model, where: r.where(ids) })),
    ...TENANT_SCOPED_MODELS.map((m) => ({ model: m, where: scope })),
  ];
}

/** `purgeTenants` 会删到的全部模型名(删除计划 + 松引用孤儿)。守卫拿它对照 schema 原文。 */
export function purgeCoveredModels(): Set<string> {
  return new Set([...purgePlan(['_']).map((s) => s.model), ...LOOSE_ORPHANS]);
}
