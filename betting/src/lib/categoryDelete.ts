import 'server-only';
import { createHash } from 'node:crypto';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { buildCategoryMaps, resolveCategory } from './gameCategories';
import { GAME_META } from '@/games/registry';
import { LOTTERY_CODES, LOTTERIES } from './lotteryCodes';
import { vendorKeyOf, isVenueRule, type GameVenueFacts, type VenueRule } from './venueSpec';
import { getVipTiers } from './vipConfig';
import { lockTenantConfigInTx, updateTenantConfigInTx } from './tenant';
import { bumpTenantCache } from './tenantCache';
import { bumpVenueCache } from './venues';
import { bumpCatalogCache } from './catalogCache';
import { removeVenueKeys } from './venueKeyedConfig';
import {
  planVenueCleanup, planDigestSource, REFERRAL_CATEGORY_RATE_PATH,
  type TenantPlan, type DeleteTarget, type PlanGame, type PlanVenueRow, type PlanRefusal,
} from './categoryDeletePlanSpec';

// 删一级分类 / 删自建二级:**查库、锁、执行**(PRD `docs/prd/2026-09-14-category-delete-venue-cleanup.md`)。
//
// 判定全在纯层 `categoryDeletePlanSpec.planVenueCleanup`,本文件不重写任何一条。
//
// ── 预演与执行是同一条链 ──────────────────────────────────────────────────
// `previewDelete` 与 `executeDelete` 都走 `computePlans`:查同样的数、调同一个纯函数、算同一个指纹。
// 执行在**锁住受影响租户的配置行之后**重算,指纹与运营确认时带回来的不一致就拒绝(§3.4)——
// 运营确认的是一份具体的换价清单,中间有人改了价、挂了游戏、改了活动,不能按他没看过的清单执行。
//
// ── 同一事务(PRD 六问 5-A)──────────────────────────────────────────────
// 删行、对齐、建回落行、清配置键、删分类 / 二级,全在一个事务里。任何一步失败整体回滚。
// ⚠️ 事务里撞唯一约束会让整个事务中止(`docs/decisions.md` ADR-21 约束 1),所以建回落行用
// `createMany({ skipDuplicates })`(= `ON CONFLICT DO NOTHING`)再读回确认,**不许**「撞 P2002 再查」;
// 对齐单游戏行也**不许**照 `venues.realignGameVenueRows` 那样吞异常 —— 吞掉之后后面的语句
// 一样全失败,错误原因却丢了。
//
// ── 接受的竞态 ────────────────────────────────────────────────────────────
// 锁的是**租户配置行**(与所有配置写者同一把锁),不是场馆表:运营手工建场馆行不拿这把锁。
// 于是「锁内重算之后、提交之前」恰好有人在被删分类下手工建了一行,这一行会留下。
// 窗口是毫秒级,且那一行运营自己刚建、看得见、删得掉(手工行允许删),接受。

/** 删除被拒绝(有拒绝项 / 情况变了 / 数据不完整)。`DomainError` → 原因原样透给运营。 */
export class CategoryDeleteError extends DomainError {}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** 被删的对象。**归属校验由接口层做完再传进来**(本侧能不能删它)。 */
export type DeleteSubject =
  | { kind: 'category'; id: string; key: string | null; label: string; tenantId: string | null }
  | { kind: 'subcategory'; id: string; label: string; tenantId: string | null };

export interface DeletePreview {
  /** 计划指纹。确认删除时原样带回。 */
  digest: string;
  /** 只含**确有影响**的租户(平台删时,没有任何行 / 游戏 / 配置受影响的租户不列)。 */
  tenants: TenantPlan[];
  /** 有任何拒绝项 → 不许删。 */
  blocked: boolean;
}

export interface DeleteResult {
  tenants: number;
  deletedRows: number;
  realignedRows: number;
  createdRows: number;
  clearedConfigKeys: number;
  movedGames: number;
}

const TX_OPTS = { timeout: 60_000, maxWait: 10_000 } as const;

const isEmptyPlan = (p: TenantPlan) =>
  !p.deleteRows.length && !p.realignRows.length && !p.createRows.length
  && !p.configKeys.length && !p.moves.length && !p.refusals.length;

const digestOf = (plans: readonly TenantPlan[]) =>
  createHash('sha256').update(planDigestSource(plans)).digest('hex');

/** 平台侧的对象(tenantId null)影响全部租户;租户侧只影响自己。 */
async function affectedTenants(tx: Tx, subject: DeleteSubject): Promise<Tenant[]> {
  const rows = subject.tenantId
    ? await tx.tenant.findMany({ where: { id: subject.tenantId } })
    : await tx.tenant.findMany();
  return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

type ProviderGameRow = { code: string; name: string; category: string; provider: string; vendorCode: string | null; vendorName: string | null };

async function planForTenant(tx: Tx, tenant: Tenant, subject: DeleteSubject, providerGames: readonly ProviderGameRow[]): Promise<TenantPlan> {
  const tenantId = tenant.id;
  const [rawCategories, assignments, overrides, overrideRows, members, venueRows, promoRules, cascadedSubs] = await Promise.all([
    tx.gameCategory.findMany({
      where: { OR: [{ tenantId: null }, { tenantId }] },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    tx.gameCatalogCategory.findMany({ select: { gameCode: true, categoryId: true } }),
    tx.tenantCategoryOverride.findMany({
      where: { tenantId }, select: { categoryId: true, label: true, sortOrder: true, hidden: true },
    }),
    tx.tenantGame.findMany({ where: { tenantId, categoryId: { not: null } }, select: { gameCode: true, categoryId: true } }),
    tx.gameSubCategoryMember.findMany({
      where: { OR: [{ tenantId }, { tenantId: null }] },
      select: { gameCode: true, subCategoryId: true, tenantId: true, subCategory: { select: { parentCategoryId: true } } },
    }),
    tx.rebateVenue.findMany({ where: { tenantId }, include: { games: { select: { gameCode: true } } } }),
    tx.promoRule.findMany({ where: { tenantId }, select: { id: true, displayName: true, status: true, spec: true } }),
    subject.kind === 'category'
      ? tx.gameSubCategory.findMany({
          where: { parentCategoryId: subject.id, OR: [{ tenantId }, { tenantId: null }] }, select: { id: true },
        })
      : Promise.resolve([] as Array<{ id: string }>),
  ]);

  let target: DeleteTarget;
  if (subject.kind === 'category') {
    // 自建分类建时就生成 `t_` 标识(`categoryKeySpec`),存量由 `category-key-backfill` 补过。
    // 真撞上没有标识的:算不出它名下有哪些场馆行,**拒绝**而不是当成「名下没有行」放行。
    if (!subject.key) throw new CategoryDeleteError('这个分类缺少稳定标识,暂时无法计算它名下的场馆行;请联系平台处理后再删', 409);
    target = { kind: 'category', categoryKey: subject.key, subCategoryIds: cascadedSubs.map((s) => s.id) };
  } else {
    target = { kind: 'subcategory', subCategoryIds: [subject.id] };
  }

  // 删前 / 删后两份映射:删一级时「删后」= 去掉那个分类(它的租户覆盖随之回落,解析自然走下一层)。
  const beforeMaps = buildCategoryMaps({ rawCategories, assignments, overrides });
  const afterMaps = subject.kind === 'category'
    ? buildCategoryMaps({
        rawCategories: rawCategories.filter((c) => c.id !== subject.id),
        assignments: assignments.filter((a) => a.categoryId !== subject.id),
        overrides: overrides.filter((o) => o.categoryId !== subject.id),
      })
    : beforeMaps;
  const goneSubs = new Set(target.subCategoryIds);

  const overrideOf = new Map(overrideRows.map((r) => [r.gameCode, r.categoryId]));
  const membersOf = new Map<string, typeof members>();
  for (const m of members) {
    const list = membersOf.get(m.gameCode) ?? [];
    list.push(m);
    membersOf.set(m.gameCode, list);
  }
  type Maps = ReturnType<typeof buildCategoryMaps>;
  // 与 `venues.gameVenueFacts` 同一条解析:分类走 `resolveCategory`,二级「租户自己的赢,没有才看平台的」。
  const factsOf = (
    maps: Maps, code: string, kind: 'inhouse' | 'provider', providerCategory: string | undefined,
    vendor: string | undefined, excludeSubs: ReadonlySet<string>,
  ): GameVenueFacts => {
    const cat = resolveCategory(maps, { gameCode: code, kind, providerCategory, tenantOverrideId: overrideOf.get(code) });
    const ms = (membersOf.get(code) ?? []).filter((m) => !excludeSubs.has(m.subCategoryId));
    const m = ms.find((x) => x.tenantId === tenantId) ?? ms.find((x) => x.tenantId === null);
    return {
      gameCode: code,
      categoryKey: maps.byId.get(cat.id)?.key ?? undefined,
      vendorKey: vendorKeyOf(kind, vendor),
      subCategoryId: m?.subCategoryId,
      subCategoryParentKey: m ? maps.byId.get(m.subCategory.parentCategoryId)?.key ?? undefined : undefined,
    };
  };
  const noSubs = new Set<string>();
  const games: PlanGame[] = [
    ...providerGames.map((g) => {
      const vendor = g.vendorCode ?? g.provider;
      return {
        code: g.code, name: g.name, kind: 'provider' as const,
        before: factsOf(beforeMaps, g.code, 'provider', g.category, vendor, noSubs),
        after: factsOf(afterMaps, g.code, 'provider', g.category, vendor, goneSubs),
      };
    }),
    // 平台自研 + 彩种:与 `venues.venueGameRowCodes` 同一批码(它们才有单游戏行)。
    ...[...GAME_META.map((g) => ({ code: g.code, name: g.name })), ...[...LOTTERY_CODES].map((c) => ({
      code: c, name: LOTTERIES.find((l) => l.code === c)?.name ?? c,
    }))].map((g) => ({
      code: g.code, name: g.name, kind: 'inhouse' as const,
      before: factsOf(beforeMaps, g.code, 'inhouse', undefined, undefined, noSubs),
      after: factsOf(afterMaps, g.code, 'inhouse', undefined, undefined, goneSubs),
    })),
  ];

  const venues: PlanVenueRow[] = venueRows.map((r) => ({
    id: r.id, key: r.key, name: r.name, categoryKey: r.categoryKey,
    // 认不出来的规则值不当成任何规则(与 `venues.ts` 的读侧同一口径)。
    rule: (isVenueRule(r.rule) ? r.rule : 'vendor') as VenueRule,
    vendorKey: r.vendorKey, subCategoryId: r.subCategoryId, gameCode: r.gameCode,
    gameCodes: r.games.map((g) => g.gameCode),
    enabled: r.enabled, autoManaged: r.autoManaged, sortOrder: r.sortOrder,
  }));

  const vendorLabels = new Map<string, string>();
  for (const g of providerGames) {
    const k = g.vendorCode ?? g.provider;
    if (g.vendorName && !vendorLabels.has(k)) vendorLabels.set(k, g.vendorName);
  }
  // 取**删前**的映射:清单要说出被删那个分类的名字(删后映射里已经没有它)。
  const categoryLabels = new Map(beforeMaps.categories.filter((c) => c.key).map((c) => [c.key as string, c.label]));

  return planVenueCleanup({
    tenantId,
    tenantLabel: tenant.name || tenant.slug,
    target,
    venues,
    games,
    config: tenant.config,
    levels: getVipTiers(tenant).map((t) => t.level),
    promoRules: promoRules.map((r) => ({
      id: r.id, name: r.displayName, status: r.status,
      conditions: (r.spec as { conditions?: unknown } | null)?.conditions,
    })),
    vendorLabels,
    categoryLabels,
  });
}

async function computePlans(tx: Tx, subject: DeleteSubject, tenants: readonly Tenant[]): Promise<TenantPlan[]> {
  const providerGames = await tx.providerGame.findMany({
    select: { code: true, name: true, category: true, provider: true, vendorCode: true, vendorName: true },
  });
  const plans: TenantPlan[] = [];
  for (const t of tenants) {
    const p = await planForTenant(tx, t, subject, providerGames);
    if (!isEmptyPlan(p)) plans.push(p);
  }
  return plans;
}

/** 预演:只读。弹窗打开时调。 */
export async function previewDelete(subject: DeleteSubject): Promise<DeletePreview> {
  return prisma.$transaction(async (tx) => {
    const plans = await computePlans(tx, subject, await affectedTenants(tx, subject));
    return { digest: digestOf(plans), tenants: plans, blocked: plans.some((p) => p.refusals.length > 0) };
  }, TX_OPTS);
}

const RULE_WORD: Record<VenueRule, string> = { vendor: '厂商', subcat: '自建分类', games: '指定游戏', game: '单游戏' };
const PROMO_STATUS_WORD: Record<string, string> = { DRAFT: '草稿', ACTIVE: '生效中', PAUSED: '已暂停', ENDED: '已结束' };

/** 活动条件引用的是什么 —— 说人话,不露内部编号(2026-09-14 实机:原来提示里是一串 `t_cmu0…`)。 */
function promoTargetText(p: TenantPlan, r: Extract<PlanRefusal, { kind: 'promo_rule' }>): string {
  if (r.field === 'event.category') return '这个分类';
  const row = p.deleteRows.find((d) => d.key === r.matched);
  return row ? `场馆「${row.name} · ${row.categoryLabel}」` : `场馆「${r.matched}」`;
}

/** 拒绝项 → 一句运营看得懂的话。平台删时带上租户名(PRD §3.4 平台侧拒绝项)。 */
export function refusalLines(plans: readonly TenantPlan[], withTenant: boolean): string[] {
  const line = (p: TenantPlan, r: PlanRefusal) => {
    const who = withTenant ? `租户「${p.tenantLabel}」· ` : '';
    return r.kind === 'manual_row'
      ? `${who}手工建的${RULE_WORD[r.rule]}场馆「${r.venueName}」(${r.venueKey})挂在这个分类下,请先到场馆页处理`
      : `${who}活动「${r.ruleName}」(${PROMO_STATUS_WORD[r.status] ?? r.status})的条件用到了${promoTargetText(p, r)},请先改活动`;
  };
  return plans.flatMap((p) => p.refusals.map((r) => line(p, r)));
}

/**
 * 执行:锁 → 重算 → 比指纹 → 写。任何一步失败整体回滚。
 * 调用方在成功后写审计(`writeAudit` 不收事务,见 `audit.ts`)。
 */
export async function executeDelete(subject: DeleteSubject, digest: string): Promise<DeleteResult> {
  const result = await prisma.$transaction(async (tx) => {
    const tenants = await affectedTenants(tx, subject);
    // 先锁后算:与所有配置写者同一把锁,按租户 id 升序拿(`affectedTenants` 已排好),防死锁。
    for (const t of tenants) await lockTenantConfigInTx(tx, t.id);
    // 锁到了再重读租户行 —— 上面那份是锁前读的,配置可能已被别人改过。
    const locked = await affectedTenants(tx, subject);
    const plans = await computePlans(tx, subject, locked);

    if (plans.some((p) => p.refusals.length > 0)) {
      throw new CategoryDeleteError(
        `不能删除:\n${refusalLines(plans, subject.tenantId === null).join('\n')}`, 409,
      );
    }
    if (digestOf(plans) !== digest) {
      throw new CategoryDeleteError('打开确认之后,相关的场馆、价格或活动有了变化 —— 请重新打开删除确认,看过新的清单再删', 409);
    }

    const out: DeleteResult = { tenants: plans.length, deletedRows: 0, realignedRows: 0, createdRows: 0, clearedConfigKeys: 0, movedGames: 0 };
    for (const p of plans) {
      const tenantId = p.tenantId;
      if (p.deleteRows.length) {
        const del = await tx.rebateVenue.deleteMany({ where: { tenantId, id: { in: p.deleteRows.map((r) => r.id) } } });
        out.deletedRows += del.count;
      }
      for (const r of p.realignRows) {
        const upd = await tx.rebateVenue.updateMany({ where: { tenantId, id: r.id }, data: { categoryKey: r.to } });
        if (upd.count !== 1) throw new CategoryDeleteError(`单游戏场馆行「${r.key}」对齐时命中 ${upd.count} 行(应为 1),已整体回滚,请刷新后重试`, 409);
        out.realignedRows++;
      }
      if (p.createRows.length) {
        await tx.rebateVenue.createMany({
          data: p.createRows.map((c) => ({
            tenantId, key: c.key, name: c.name, categoryKey: c.categoryKey, rule: 'vendor',
            vendorKey: c.vendorKey, sortOrder: c.sortOrder, enabled: true, autoManaged: true,
          })),
          skipDuplicates: true,
        });
        // 读回确认:被并发的目录同步抢先建出也算数(那一格有行就行),一格都不许空着。
        const have = await tx.rebateVenue.findMany({
          where: { tenantId, rule: 'vendor', OR: p.createRows.map((c) => ({ vendorKey: c.vendorKey, categoryKey: c.categoryKey })) },
          select: { vendorKey: true, categoryKey: true },
        });
        const got = new Set(have.map((h) => `${h.vendorKey}\x00${h.categoryKey}`));
        const miss = p.createRows.filter((c) => !got.has(`${c.vendorKey}\x00${c.categoryKey}`));
        if (miss.length) throw new CategoryDeleteError(`回落场馆行没建出来:${miss.map((m) => m.key).join('、')}(编号被另一行占着),已整体回滚,请到场馆页检查这个编号`, 409);
        out.createdRows += p.createRows.length;
      }
      if (p.configKeys.length) {
        const gone = new Set(p.deleteRows.map((r) => r.key));
        const catRateKeys = p.configKeys.filter((k) => k.path.startsWith(`${REFERRAL_CATEGORY_RATE_PATH}.`)).map((k) => k.venueKey);
        await updateTenantConfigInTx(tx, tenantId, (cfg) => {
          out.clearedConfigKeys += removeVenueKeys(cfg, (k) => gone.has(k));
          const loyalty = cfg.loyalty as { referralRateByCategory?: Record<string, unknown> } | undefined;
          for (const k of catRateKeys) {
            if (loyalty?.referralRateByCategory && k in loyalty.referralRateByCategory) {
              delete loyalty.referralRateByCategory[k];
              out.clearedConfigKeys++;
            }
          }
        });
      }
      out.movedGames += p.moves.length;
    }

    if (subject.kind === 'category') await tx.gameCategory.delete({ where: { id: subject.id } });
    else await tx.gameSubCategory.delete({ where: { id: subject.id } });
    return out;
  }, TX_OPTS);

  // 提交之后才刷缓存(事务里刷的话,别的实例会立刻重载到旧值)。刷失败有 10s TTL 兜底,不让删除报错。
  await Promise.all([
    bumpVenueCache().catch(() => {}),
    bumpTenantCache().catch(() => {}),
    bumpCatalogCache().catch(() => {}),
  ]);
  return result;
}
