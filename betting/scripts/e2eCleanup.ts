/**
 * **E2E 夹具的收尾出口**(betting_test 专用,2026-09-12 战役「E2E 夹具清理出口」T01)。
 *
 * ── 它补的是哪个洞 ────────────────────────────────────────────────────────
 * `scripts/e2e-lottery.ts` 的清理写在 `main()` 的**成功路径末尾**,而异常出口
 * (`main().catch(...)`)只 `$disconnect()` 就退出 —— 于是它**中断一次就永久留下
 * 一个 `lot-e2e-*` 租户**,连带注单、期次、账本分录、账户、用户。2026-09-12 关卡
 * 验收会话在 `betting_test` 里撞到两个这样的残留。
 *
 * 这条教训仓库里早就有(`.claude/rules/change-discipline.md`「共享夹具 = 只有我在用」):
 *
 * > 收尾要挂在「**跑完**」上而不是「**跑绿**」上:挂在绿上的话,一次失败就把整批
 * > 夹具永久留下,而**下一轮的红出现在别人身上**。
 *
 * 残留不是「脏一点」:`e2e-profile` 那次四条断言连红、排错方向完全指向别处,
 * 根因就是别的脚本留在共享租户里的数据顶进了本用例的人群 —— **肇事脚本自己全绿**。
 *
 * ── 用法(替换 `main().catch(...)` 那一行)──────────────────────────────────
 *   import { runE2E, trackTenant } from './e2eCleanup';
 *   const tenant = await prisma.tenant.create({ ... });
 *   trackTenant(tenant.id);            // ← 建完立刻登记,别等到用完
 *   ...
 *   runE2E(main, '六合彩 E2E');         // ← 成功与异常两条出口都会清
 *
 * 不是「建一个临时租户」的形态(往共享夹具租户里塞玩家、改一行配置再放回)用
 * `onCleanup(label, fn)` 登记任意收尾动作,语义一样:**两条出口都跑**。
 *
 * ── 三条口径 ──────────────────────────────────────────────────────────────
 * ① **清理自己不许抛**:异常出口里清理失败要吞掉并打印 —— 否则原始错误被清理
 *    错误盖掉,排错时看到的是错的那个(纪律 ②ᵉ 的同一个病:红得不对)。
 * ② **清理要幂等**:异常出口清过、外层又清一次是常态。做法是把队列**取出来**跑
 *    (`splice`),而不是拿一个 `已经跑过` 的布尔标志挡 —— 后者会让「跑完之后又
 *    登记的清理」永远不执行。
 * ③ **删除面由 DMMF 枚举,不手写表清单**:schema 加一张带 `tenantId` 的表时,
 *    手写清单会漏,而漏的表现是「租户删不掉 → 残留」,只在那张表真有行时才发作。
 *    没有 `tenantId` 列却挂在租户数据下面的那几张(`Posting` / `Session` …)
 *    枚举不到,只能显式写在 `BY_RELATION` 里。删除面整份定义在 `./tenantPurgeScope.ts`
 *    (运维清库 CLI `purge-tenants.ts` 与这里共用),守卫 `test/tenantPurgeScope.test.ts`
 *    拿 schema 原文逐个对照。
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';
import { purgePlan, type PurgeStep } from './tenantPurgeScope';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

// 删除面(带 `tenantId` 的全部模型 + 关系表 + 松引用孤儿)定义在 `./tenantPurgeScope` ——
// 运维清库 CLI `purge-tenants.ts` 调的也是下面这个 `purgeTenants`,两边只有这一份。
export { TENANT_SCOPED_MODELS } from './tenantPurgeScope';

/** 模型名 → 库里的表名(写了 `@@map` 时两者不同)。 */
const TABLE_OF = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m.dbName ?? m.name]));

/**
 * 只留下**库里真有这张表**的模型。
 *
 * 为什么要这一步:测试库常常落后于 schema(别的线加了表、只推了生产库)。直接对不存在的表
 * `deleteMany`,异常虽然被接住,Prisma Client 自己的 `log: ['error']` 仍会在**跑绿之后**刷出
 * 几段 `prisma:error` —— 看起来和失败一模一样(2026-09-12 实撞:`PromoEnrollment` 缺表,
 * 六合彩 52 条断言全过,末尾却是满屏红字)。噪音伪装成失败,与静默失败同样糟。
 * 所以先问一次库,缺的表只打**一行**说清楚。
 */
async function presentModels(models: readonly string[]): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()`;
  const have = new Set(rows.map((r) => r.table_name));
  const missing = models.filter((m) => !have.has(TABLE_OF.get(m) ?? m));
  if (missing.length > 0 && !warnedMissing) {
    warnedMissing = true;
    console.warn(`ℹ️ 测试库落后于 schema,清理时跳过这些不存在的表:${missing.join('、')}(需要对 betting_test 跑 db push)`);
  }
  return models.filter((m) => have.has(TABLE_OF.get(m) ?? m));
}
let warnedMissing = false;

type Delegate = {
  deleteMany: (a: unknown) => Promise<{ count: number }>;
  count: (a: unknown) => Promise<number>;
};
const delegate = (model: string) =>
  (prisma as unknown as Record<string, Delegate>)[model.charAt(0).toLowerCase() + model.slice(1)];

/** 松引用孤儿的父行 id(没有外键,只能先查父 id 再按它删)。 */
async function looseOrphanSteps(ids: string[]): Promise<PurgeStep[]> {
  const scope = { tenantId: { in: ids } };
  const userIds = (await prisma.user.findMany({ where: scope, select: { id: true } })).map((u) => u.id);
  const notifIds = (await prisma.notification.findMany({ where: scope, select: { id: true } })).map((n) => n.id);
  return [
    ...(notifIds.length ? [{ model: 'NotificationRead', where: { notificationId: { in: notifIds } } }] : []),
    ...(userIds.length ? [{ model: 'SeedState', where: { userId: { in: userIds } } }] : []),
  ];
}

/** 删除计划里库中真有表的那些步(测试库落后于 schema 时跳过缺的表,只提示一行)。 */
async function presentPlan(ids: string[]): Promise<PurgeStep[]> {
  const plan = purgePlan(ids);
  const have = new Set(await presentModels(plan.map((s) => s.model)));
  return plan.filter((s) => have.has(s.model));
}

/**
 * 把这些租户名下的数据连同租户行一起删掉。**幂等**(已经删过再删一次是 0 行,不抛)。
 *
 * 删除面由 `./tenantPurgeScope` 的 `purgePlan` 给出(按 DMMF 枚举,不手写表清单);
 * 顺序也不手工维护:对每张表试着删,被外键拦住的留到下一轮,直到某一轮零进展。
 *
 * 两道完整性判据,各管一半:
 * · 最后那句 `tenant.deleteMany` —— 漏删任何一张**有外键**的子表,它都会失败;
 * · **转完还删不掉的表一律抛错点名** —— 没有外键的表(整组 `Recon*` 等)删失败时,
 *   上一条够不着它,吞掉就是「租户没了、孤儿行留着、脚本报绿」。租户行照样先试着删
 *   (E2E 收尾宁可少留一个租户),然后再抛。
 *
 * @param onDeleted 每删掉一批行回调一次(运维 CLI 用它打印逐表计数;E2E 自清不传)。
 */
export async function purgeTenants(
  tenantIds: readonly string[],
  onDeleted?: (model: string, count: number) => void,
): Promise<void> {
  const ids = [...tenantIds];
  if (ids.length === 0) return;

  // ① 松引用孤儿先删 —— 它们不会拦住删租户,所以没人会替我们发现漏了
  for (const t of await looseOrphanSteps(ids)) {
    const r = await delegate(t.model).deleteMany({ where: t.where });
    onDeleted?.(t.model, r.count);
  }

  // ② 关系表 + 全部带 tenantId 的表:多轮删到无进展(顺序由外键自己决定,不手写)
  let left = await presentPlan(ids);
  const lastError = new Map<string, string>();
  for (let round = 0; round < 8 && left.length > 0; round++) {
    const stuck: typeof left = [];
    for (const t of left) {
      try {
        const r = await delegate(t.model).deleteMany({ where: t.where });
        if (r.count > 0) onDeleted?.(t.model, r.count);
      } catch (e) {
        lastError.set(t.model, e instanceof Error ? e.message.split('\n').filter(Boolean).pop() ?? '' : String(e));
        stuck.push(t); // 多半是外键还没断,下一轮再来
      }
    }
    if (stuck.length === left.length) break; // 一轮零进展 → 再转也不会有进展
    left = stuck;
  }

  // ③ 完整性证明:漏删任何一张有外键的子表,这一步都会被拦住
  const r = await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
  onDeleted?.('Tenant', r.count);

  if (left.length > 0) {
    throw new Error(`这些表删不干净(租户 ${ids.join('、')} 名下的行会残留):`
      + left.map((t) => `${t.model}(${lastError.get(t.model) ?? '?'})`).join(';'));
  }
}

/**
 * 这些租户名下**每张表还剩多少行**(与 `purgeTenants` 同一份删除计划 + 松引用孤儿)。
 * 运维 CLI 的 dry-run 用它报「会删什么」,apply 之后再调一次就是「删干净了没有」。
 */
export async function countTenantRows(tenantIds: readonly string[]): Promise<{ model: string; count: number }[]> {
  const ids = [...tenantIds];
  if (ids.length === 0) return [];
  const steps = [...(await looseOrphanSteps(ids)), ...(await presentPlan(ids))];
  const out: { model: string; count: number }[] = [];
  for (const t of steps) out.push({ model: t.model, count: await delegate(t.model).count({ where: t.where }) });
  return out;
}

/** 带 `userId` 标量列的全部模型(不含 `User` 自己)—— 同样由 schema 自动推出。 */
export const USER_SCOPED_MODELS: readonly string[] = Prisma.dmmf.datamodel.models
  .filter((m) => m.name !== 'User' && m.fields.some((f) => f.name === 'userId' && f.kind === 'scalar'))
  .map((m) => m.name);

/**
 * 删掉这些玩家及其名下的行。**幂等**。
 *
 * 用在**往共享夹具租户里塞玩家**的脚本上(`e2e-login-alert` / `e2e-acquisition`)——
 * 那种形态没有「自己的租户」可以整个删掉,残留会直接顶进别人的人群断言:
 * `e2e-profile` 那次四条连红就是这么来的,而肇事脚本自己全绿。
 */
export async function purgeUsers(userIds: readonly string[]): Promise<void> {
  const ids = [...userIds];
  if (ids.length === 0) return;
  const where = { userId: { in: ids } };
  let left = (await presentModels(USER_SCOPED_MODELS)).map((m) => ({ model: m, where: where as Record<string, unknown> }));
  for (let round = 0; round < 8 && left.length > 0; round++) {
    const stuck: typeof left = [];
    for (const t of left) {
      try { await delegate(t.model).deleteMany({ where: t.where }); } catch { stuck.push(t); }
    }
    if (stuck.length === left.length) break;
    left = stuck;
  }
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

type Cleanup = { label: string; run: () => Promise<void> };
const pending: Cleanup[] = [];

/** 登记一个收尾动作。成功与异常**两条出口**都会跑它。 */
export function onCleanup(label: string, run: () => Promise<void>): void {
  pending.push({ label, run });
}

/** 登记一个临时租户:跑完把它名下的数据连租户行一起删掉。**建完立刻调**,别等用完。 */
export function trackTenant(tenantId: string): void {
  onCleanup(`临时租户 ${tenantId}`, () => purgeTenants([tenantId]));
}

/**
 * 跑掉全部登记的收尾动作(后登记的先跑)。
 *
 * **自己绝不抛**:清理失败只打印。异常出口里抛出去的话,原始错误会被清理错误盖掉。
 */
export async function runCleanups(): Promise<void> {
  const batch = pending.splice(0).reverse();
  for (const c of batch) {
    try {
      await c.run();
    } catch (e) {
      console.error(`⚠️ 夹具清理失败(已忽略,不盖掉原始错误):${c.label} —— ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/**
 * E2E 的统一出口 —— 替换 `main().catch(...)` 那一行。
 *
 * 成功与失败**都**先跑登记的清理再退出;失败时原始错误**先打印**,这样清理的日志
 * 不会把它顶到很远的地方去。
 */
export function runE2E(main: () => Promise<unknown>, label = 'E2E'): void {
  void main().then(
    async () => {
      await runCleanups();
      await prisma.$disconnect();
      process.exit(process.exitCode ?? 0);
    },
    async (e) => {
      console.error(`❌ ${label} 失败:`, e);
      await runCleanups();
      await prisma.$disconnect();
      process.exit(1);
    },
  );
}
