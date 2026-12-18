// 一次性:删掉 test1 场馆页那一行「分类已被删除」的自动场馆 `v:cryptogame:t_cmsvrgazj00514tdpopkfow57`。
//
// 用法(**默认 dry-run,不写库**):
//   DATABASE_URL='…' npx tsx scripts/purge-orphan-venue-2026-09-14.ts
//   DATABASE_URL='…' npx tsx scripts/purge-orphan-venue-2026-09-14.ts --apply
//   # 非 betting_test 库上写入:必须再显式加 --confirm-prod(与 merge-legacy-categories 同一道闸)
//   # 验证用:--tenant <slug> --key <场馆 key> --sibling <替身场馆 key> 覆盖下面三个默认值
//
// ── 为什么有这个脚本 ──────────────────────────────────────────────────────
// test1 管理员 08-16 自建了一个一级分类,把 12 款加密指数游戏手工归进去;09-10 自动场馆同步
// 按它建出这一行,09-13 物化给它写了费率;同日 08:44(UTC)管理员删了分类,游戏回落到平台
// 「加密指数」,这一行却没人收(删分类不管场馆行 · 同步只建不删 · 自动行后台删不掉)。
// 场馆页于是挂着一个显示成内部编号的组。线上只读核实(2026-09-14,PO 选「删」):
//   0 款游戏 · 返水历史 0 笔 · 配置里只有 rebate.matrix / rebate.settleMode 两条,
//   与替身行 `v:cryptogame:cryptoindex` 逐位相同 · 09-08 起 0 笔下注。
// 根上的修法另走 PRD(删分类时一并处理),本脚本只收这一行存量。
//
// ── 做什么 ────────────────────────────────────────────────────────────────
//  ① 删这一行场馆(成员表 Cascade,但闸要求本来就是 0 个成员)
//  ② 从租户配置里删掉按它记的键 —— 只认四块按场馆 key 做键的配置
//     (`rebate.matrix` / `rebate.tiers` / `rebate.settleMode` / `wager.byVenue`,与
//     `venues.clearOrphanVenueRates` 同一份清单),经 `updateTenantConfig` 锁内读改写
//
// ── 遇到下面任何一种就整体拒绝,一行都不写 ─────────────────────────────────
//   这个分类其实还在 · 不是自动维护的厂商行 · 还有成员游戏 · 返水历史里按它记过账 ·
//   配置在四块之外还提到它 · 它有配置而替身行没有、或两边值不同(删了就等于改价,那是运营决定)
//
// ── 顺序与不原子的取舍 ────────────────────────────────────────────────────
// 先删行、再清配置。两步不在同一个事务里(配置只有 `updateTenantConfig` 一个写入口,
// 它自己开事务)。第二步失败时,留下的是「指向不存在场馆的键」—— 自动场馆同步每轮的
// `clearOrphanVenueRates` 会把它清掉,且那两条键没有任何读侧会命中(行已不在)。
// 反过来先清配置、再删行失败,留下的是一行没价的空场馆 —— 同样零资金影响,但页面上还挂着。
// 所以先删行。重跑幂等:行不在了就只看配置残留。
//
// 缓存:本进程不挂场馆缓存的写侧失效钩子,线上各实例靠快照的 10s 绝对 TTL 自愈(`versionedCache.ts`)。

import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';

const DEFAULTS = {
  tenant: 'test1',
  key: 'v:cryptogame:t_cmsvrgazj00514tdpopkfow57',
  sibling: 'v:cryptogame:cryptoindex',
};

/** 按场馆 key 做键的四块配置(与 `venues.clearOrphanVenueRates` 同一份清单)。 */
const VENUE_KEYED_BLOCKS: ReadonlyArray<readonly [string, string]> = [
  ['rebate', 'matrix'],
  ['rebate', 'tiers'],
  ['rebate', 'settleMode'],
  ['wager', 'byVenue'],
];

type Json = unknown;
type Obj = Record<string, Json>;
const isObj = (v: Json): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

/** 配置里所有「键名是它」或「字符串值含它」的路径。 */
function pathsMentioning(node: Json, key: string, path: string[] = []): string[] {
  const out: string[] = [];
  if (typeof node === 'string') { if (node.includes(key)) out.push(path.join('.')); return out; }
  if (Array.isArray(node)) { node.forEach((v, i) => out.push(...pathsMentioning(v, key, [...path, String(i)]))); return out; }
  if (!isObj(node)) return out;
  for (const [k, v] of Object.entries(node)) {
    const p = [...path, k];
    if (k.includes(key)) out.push(p.join('.'));
    else out.push(...pathsMentioning(v, key, p));
  }
  return out;
}

const block = (cfg: Obj, [a, b]: readonly [string, string]): Obj | undefined => {
  const top = cfg[a];
  const inner = isObj(top) ? top[b] : undefined;
  return isObj(inner) ? inner : undefined;
};

/** 键序无关的深比较(jsonb 取回来的键序不保证与写入时一致)。 */
function sameJson(x: Json, y: Json): boolean {
  if (isObj(x) && isObj(y)) {
    const kx = Object.keys(x).sort(); const ky = Object.keys(y).sort();
    return kx.length === ky.length && kx.every((k, i) => k === ky[i] && sameJson(x[k], y[k]));
  }
  if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((v, i) => sameJson(v, y[i]));
  return JSON.stringify(x) === JSON.stringify(y);
}

export interface PurgePlan {
  refusals: string[];
  deleteVenue: { id: string; key: string; name: string } | null;
  configKeys: string[];
}

async function buildPlan(tenantSlug: string, key: string, sibling: string): Promise<{ plan: PurgePlan; tenantId: string }> {
  const plan: PurgePlan = { refusals: [], deleteVenue: null, configKeys: [] };
  const refuse = (s: string) => plan.refusals.push(s);

  const tenant = await prisma.tenant.findUnique({ where: { slug: tenantSlug }, select: { id: true, config: true } });
  if (!tenant) throw new Error(`租户 ${tenantSlug} 不存在`);
  const cfg = (isObj(tenant.config) ? tenant.config : {}) as Obj;

  const venue = await prisma.rebateVenue.findUnique({
    where: { tenantId_key: { tenantId: tenant.id, key } },
    include: { _count: { select: { games: true } } },
  });
  if (venue) {
    const cat = await prisma.gameCategory.findFirst({ where: { key: venue.categoryKey }, select: { id: true, label: true } });
    if (cat) refuse(`分类 ${venue.categoryKey}(${cat.label})还在 —— 这一行不是孤儿`);
    if (!venue.autoManaged || venue.rule !== 'vendor') refuse(`${key} 不是自动维护的厂商行(rule=${venue.rule} autoManaged=${venue.autoManaged}),不替运营删`);
    if (venue._count.games > 0) refuse(`${key} 还有 ${venue._count.games} 个成员游戏`);
    const [settlements, accruals] = await Promise.all([
      prisma.rebateSettlement.count({ where: { tenantId: tenant.id, groupKey: { contains: key } } }),
      prisma.rebateAccrualLog.count({ where: { tenantId: tenant.id, groupKey: { contains: key } } }),
    ]);
    if (settlements || accruals) refuse(`返水历史里按 ${key} 记过账(结算 ${settlements} 行 · 计提 ${accruals} 行)`);
    plan.deleteVenue = { id: venue.id, key: venue.key, name: venue.name };
  }

  // 配置引用:只许出现在四块按场馆 key 做键的配置里,且值必须与替身行逐位相同
  const allowed = new Set(VENUE_KEYED_BLOCKS.map(([a, b]) => `${a}.${b}.${key}`));
  for (const p of pathsMentioning(cfg, key)) {
    if (!allowed.has(p)) refuse(`配置里 ${p} 也提到了 ${key}(不在四块按场馆记的配置里,不替运营删)`);
  }
  const siblingExists = await prisma.rebateVenue.count({ where: { tenantId: tenant.id, key: sibling } });
  for (const b of VENUE_KEYED_BLOCKS) {
    const bl = block(cfg, b);
    if (!bl || !(key in bl)) continue;
    const path = `${b[0]}.${b[1]}`;
    if (!siblingExists) refuse(`替身场馆 ${sibling} 不存在,删了 ${path} 就没有同价的行接住`);
    else if (!(sibling in bl)) refuse(`${path} 里 ${key} 有值而替身 ${sibling} 没有 —— 删了等于改价`);
    else if (!sameJson(bl[key], bl[sibling])) refuse(`${path} 里 ${key} 与替身 ${sibling} 的值不同 —— 删了等于改价`);
    plan.configKeys.push(`${path}.${key}`);
  }
  return { plan, tenantId: tenant.id };
}

function printPlan(tenantSlug: string, p: PurgePlan): void {
  console.log('\n── 计划 ──────────────────────────────────────────────');
  console.log(`租户 ${tenantSlug}`);
  console.log(`删除场馆行 ${p.deleteVenue ? 1 : 0} 行${p.deleteVenue ? `:${p.deleteVenue.key}(${p.deleteVenue.name})` : ''}`);
  console.log(`删除配置键 ${p.configKeys.length} 条`);
  for (const k of p.configKeys) console.log(`    · ${k}`);
}

interface GuardCount { journalEntries: number; postings: number; rebateSettlements: number; rebateAccrualLogs: number }
async function countGuarded(): Promise<GuardCount> {
  const [journalEntries, postings, rebateSettlements, rebateAccrualLogs] = await Promise.all([
    prisma.journalEntry.count(), prisma.posting.count(), prisma.rebateSettlement.count(), prisma.rebateAccrualLog.count(),
  ]);
  return { journalEntries, postings, rebateSettlements, rebateAccrualLogs };
}

export async function purgeOrphanVenue(apply: boolean, tenantSlug: string, key: string, sibling: string): Promise<PurgePlan> {
  const { plan, tenantId } = await buildPlan(tenantSlug, key, sibling);
  if (plan.refusals.length) {
    throw new Error(`拒绝执行(一行都没写),原因 ${plan.refusals.length} 条:\n` + plan.refusals.map((r) => `  · ${r}`).join('\n'));
  }
  printPlan(tenantSlug, plan);
  if (!apply) return plan;

  const before = await countGuarded();
  if (plan.deleteVenue) {
    const venueId = plan.deleteVenue.id;
    await prisma.$transaction(async (tx) => {
      // 锁内复核:从出计划到这一刻,不许有游戏被挂进来
      await tx.$executeRaw`SELECT 1 FROM "RebateVenue" WHERE "id" = ${venueId} FOR UPDATE`;
      const members = await tx.rebateVenueGame.count({ where: { venueId } });
      if (members > 0) throw new Error(`锁内复核没过:出计划后又挂进了 ${members} 个成员游戏,已回滚`);
      await tx.rebateVenue.delete({ where: { id: venueId } });
    });
    console.log(`已删场馆行 ${plan.deleteVenue.key}`);
  }
  if (plan.configKeys.length) {
    let removed = 0;
    await updateTenantConfig(tenantId, (cfg) => {
      for (const b of VENUE_KEYED_BLOCKS) {
        const bl = block(cfg as Obj, b);
        if (bl && key in bl) { delete bl[key]; removed++; }
      }
    });
    console.log(`已删配置键 ${removed} 条`);
  }

  const after = await countGuarded();
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    // 这两步都不碰账本与返水历史;变了说明有并发写入(线上在跑),只报不回滚 —— 已写的两步本身可以复核
    console.log(`\n⚠️ 账本 / 返水历史行数前后不同(可能是线上并发写入,不是本脚本):\n  前 ${JSON.stringify(before)}\n  后 ${JSON.stringify(after)}`);
  }

  // 收尾复核:按计划重算一遍,必须全 0
  const { plan: again } = await buildPlan(tenantSlug, key, sibling);
  if (again.deleteVenue || again.configKeys.length) {
    throw new Error(`收尾复核没过:还剩场馆行 ${again.deleteVenue ? 1 : 0} · 配置键 ${again.configKeys.length}`);
  }
  console.log('\n收尾复核:场馆行 0 · 配置键 0');
  return plan;
}

function assertDatabase(apply: boolean, confirmProd: boolean): void {
  const url = process.env.DATABASE_URL ?? '';
  if (/betting_test/.test(url)) return;
  if (!apply) return; // dry-run 只读,任何库上都允许(先在线上看清计划)
  if (confirmProd) { console.log('⚠️  非 betting_test 库 + --confirm-prod:按你的显式确认执行。'); return; }
  throw new Error(
    '拒绝执行:DATABASE_URL 不指向 betting_test。\n'
    + '  · 只想看计划:去掉 --apply(dry-run 只读)\n'
    + '  · 真要在线上库执行:必须显式写 --apply --confirm-prod',
  );
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  assertDatabase(apply, process.argv.includes('--confirm-prod'));
  await purgeOrphanVenue(apply, arg('tenant', DEFAULTS.tenant), arg('key', DEFAULTS.key), arg('sibling', DEFAULTS.sibling));
  console.log(apply ? '\n已执行。可反复跑:第二遍计划全部为 0。\n' : '\n加 --apply 才会真正写入。\n');
}

if (process.argv[1]?.endsWith('purge-orphan-venue-2026-09-14.ts')) {
  main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
