import 'server-only';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { makeVersionedCache } from './versionedCache';
import { loadCategoryMaps, resolveCategory, BUILTIN_CATEGORIES } from './gameCategories';
import { GAME_META } from '@/games/registry';
import { LOTTERY_CODES, LOTTERIES } from './lotteryCodes';
import { backfillCategoryKeys } from './categoryKeys';
import { updateTenantConfig } from './tenant';
import { venueKeyedEntries, removeVenueKeys } from './venueKeyedConfig';
import {
  venueOf, venueOverlap, vendorKeyOf, venueGameKey, gamesRowCategories, isVenueRule, INHOUSE_VENDOR,
  type VenueRow, type GameVenueFacts, type VenueRule, type VenueDraft,
} from './venueSpec';
import {
  planAutoVenues, autoVenueKey, autoVenueName, autoVenueNameHistory,
  planAutoGameVenues, autoGameVenueKey, type AutoGameFact,
  type AutoVenueFact,
} from './autoVenueSpec';

// 场馆表的**读写与查库**(PRD `2026-09-07-rebate-venue-split` §3.2;战役 T01)。
//
// 分工:**判定口径全在纯层 `venueSpec.ts`**(无 IO,有行为断言),本文件只做两件事 ——
// ① 把「这款游戏的一级 / 厂商 / 自建二级」查出来喂给它;② 场馆表的增删改查。
// 判定不许在这里重写一遍(两份判定必漂,而漂了之后「玩家在返水页看到的行」
// 与「计提真正落的桶」会对不上,两处代码单看都对)。
//
// ⚠️ **本单(T01)只建地基:没有任何计费代码读它。** ——**这句话只描述 T01 那一刻**。
// 现状(2026-09-08 T13 收口):返水 T04 / 打码 T09 / 成长值 T12 都已改按场馆或系数定价,
// 五层继承链在**发放侧零消费方**,按层解析三个旋钮的导出已删。`gamePlaneKeys` **仍然活着**,
// 但读它的换了人 —— **勘误(2026-09-09 战役「打码实时读配置」T02)**:本行原写「场馆归属,
// 以及存量 v1 打码快照的解析」,后半句已不成立(v1 解析器随 T01 删,下注路径上那四次调用随
// T02 删)。现存三个消费方:`api/admin/game-plane/effective`(生效值总览的归属原因)·
// `scripts/materialize-venues.ts`(存量物化)· 若干 E2E。**下注路径上零调用。**
//
// ── 隔离(铁律)────────────────────────────────────────────────────────────
// 场馆表**没有平台级**,`tenantId` 非空。本文件每一条查询都带 `tenantId`,
// 且 `tenantId` 只来自调用方的会话作用域(`adminScope(..., { tenantOnly: true })`),
// 不从请求体取。缓存 key 就是 tenantId(versionedCache 要求 key 自带租户标识)。

/** 场馆表的业务拒绝。裸 `Error` 会被接口层当未预期异常 → 500 +「服务器错误」,
 *  而真实原因(「PP 在电子下已经有一行了」)被吞掉,运营无从下手。 */
export class VenueError extends DomainError {}

export interface VenueRecord extends VenueRow {
  id: string;
  name: string;
  sortOrder: number;
  autoManaged: boolean;
  gameCodes: string[];
  /** `game` 行专用:那一款游戏的目录码(六合彩存归并后的彩种码)。见 `load()` 里那条注释。 */
  gameCode?: string | null;
  /** 场馆费率(游戏商收取),万分比;null = 未填。**只给游戏报表用**,不进任何发放判定。 */
  feeRateBps: number | null;
}

// ── 按租户整表缓存,写时失效(PRD §7 风险表)────────────────────────────────
// 自己的版本键:缓存的是场馆行本身,与游戏目录/分类映射是两件事
// (那两面自有 `cache:catalog:version`,分类改名不需要重载场馆行,反之亦然)。
// **本文件是唯一写入口**,所以每个写函数结束时显式 bump。
// T02 的自动建行(`ensureAutoVenues`)也长在本文件里,并在真的建出行时 bump ——
// 漏了的形态是「后台改完看着生效了,别的实例还端着旧行」,不报错、只在多实例下偶发。
const venueCache = makeVersionedCache<VenueRecord[]>({
  name: 'venues',
  versionKey: 'cache:venues:version',
  async load(tenantId: string) {
    const rows = await prisma.rebateVenue.findMany({
      where: { tenantId },
      orderBy: [{ sortOrder: 'asc' }, { key: 'asc' }],
      include: { games: { select: { gameCode: true }, orderBy: { gameCode: 'asc' } } },
    });
    return rows.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      categoryKey: r.categoryKey,
      // 库里那一列是 String(值集归纯层)。认不出来的值**不当成任何规则** ——
      // 它于是匹配不上任何游戏 → 未归属 → 不返水,方向是收紧的那一边。
      rule: (isVenueRule(r.rule) ? r.rule : 'vendor') as VenueRule,
      vendorKey: r.vendorKey,
      subCategoryId: r.subCategoryId,
      // ⚠️ **这一格漏了完全静默**(2026-09-08 PRD D-16):纯层会永远收到 undefined →
      // 单游戏行匹配不上任何游戏 → 平台那几款全部未归属(不返水、打码 0%),
      // 而后台那几行看起来建得好好的。`VenueRecord` 的字段与这里必须同批加。
      gameCode: r.gameCode,
      sortOrder: r.sortOrder,
      enabled: r.enabled,
      autoManaged: r.autoManaged,
      feeRateBps: r.feeRateBps,
      gameCodes: r.games.map((g) => g.gameCode),
    }));
  },
});

/**
 * 伪厂商 `inhouse` 在场馆名里的显示名 —— **2026-09-08 用户拍板从「自研」改叫「平台」**
 * (来源维度的取值名统一,见 `app/games/providers.ts` 那一档)。
 *
 * `ALIASES` 是**曾用名**,只喂给存量改名的判据(`autoVenueNameHistory`):
 * 库里那一行此刻还叫「⚡ 原创 × 自研」,认不出曾用名的话它会永远停在旧名字,
 * 而且零报错 —— 改名段只是默默跳过它。以后再改这个名字,把旧值往数组里加一项。
 */
const INHOUSE_LABEL = '平台';
const INHOUSE_LABEL_ALIASES = ['自研'] as const;

/** 该租户的全部场馆行(含禁用的 —— 后台要列出来,归属判定自己会跳过)。 */
export async function listVenues(tenantId: string): Promise<VenueRecord[]> {
  return venueCache.get(tenantId);
}

/**
 * 场馆缓存的失效出口,**只给事务型写者用**(删分类 / 删二级,`categoryDelete.ts`)。
 * 本文件自己的写函数照旧各自 bump;事务型写者要等**提交之后**才能 bump —— 事务里 bump 的话,
 * 别的实例会立刻重载到提交前的旧行,之后要等 TTL 才对。
 */
export async function bumpVenueCache(): Promise<void> {
  await venueCache.bump();
}

// ── 一款游戏的归属事实 ─────────────────────────────────────────────────────

/**
 * 查出这款游戏的一级 / 厂商 / 自建二级,**原样**交给纯层判定。
 *
 * 查法照抄 `gameCategories.gamePlaneKeys`(那一份本单一个字不许改,它有 11 个调用点、
 * 打码与经验要用到 C 阶段),但**返回的形状不同**:那边把「二级只在挂着的一级下生效」
 * 这条判定在服务层做掉了,这边要把**原始成员关系 + 二级此刻的父一级**都交出去,
 * 让判定长在纯层、能被行为断言钉住(PRD §4「二级被挪到别的一级 → 不再命中该行」)。
 * 分类解析本身复用 `resolveCategory`,**不复制** —— 那才是难的那一半。
 */
export async function gameVenueFacts(
  tenantId: string,
  gameCode: string,
  kind: 'inhouse' | 'provider',
  providerCategory?: string,
): Promise<GameVenueFacts> {
  const maps = await loadCategoryMaps(tenantId);
  const override = await prisma.tenantGame.findFirst({
    where: { tenantId, gameCode }, select: { categoryId: true },
  });

  // 自建二级的归属:**租户自己的赢,没有才看平台的**(与一级分类同规则)。
  // 一次查两侧、取租户那条 —— 分两次查的形态是「有人只加了平台那半」。
  const memberRows = await prisma.gameSubCategoryMember.findMany({
    where: { gameCode, OR: [{ tenantId }, { tenantId: null }] },
    select: { subCategoryId: true, tenantId: true, subCategory: { select: { parentCategoryId: true } } },
  });
  const member = memberRows.find((m) => m.tenantId === tenantId) ?? memberRows.find((m) => m.tenantId === null);

  let effCategory = providerCategory;
  let vendor: string | undefined;
  if (kind === 'provider') {
    // 一次查询同时取分类与厂商 —— 分成两次查的形态是「有人只加了分类那半」。
    const row = await prisma.providerGame.findUnique({
      where: { code: gameCode }, select: { category: true, provider: true, vendorCode: true },
    });
    effCategory = effCategory ?? row?.category ?? undefined;
    vendor = row ? (row.vendorCode ?? row.provider) ?? undefined : undefined;
  }
  const cat = resolveCategory(maps, {
    gameCode, kind, providerCategory: effCategory, tenantOverrideId: override?.categoryId,
  });
  return {
    gameCode,
    // 自建一级分类建时即生成 `t_<id>` 标识(2026-09-07 T02 起),所以这里正常都取得到 key。
    // 万一存量没回填上:解析不出 categoryKey → 落不到任何场馆行 → 未归属,方向收紧。
    categoryKey: maps.byId.get(cat.id)?.key ?? undefined,
    vendorKey: vendorKeyOf(kind, vendor),
    subCategoryId: member?.subCategoryId,
    subCategoryParentKey: member
      ? maps.byId.get(member.subCategory.parentCategoryId)?.key ?? undefined
      : undefined,
  };
}

/**
 * 这款游戏的**分类 + 场馆**,一次查完(营销活动的 `event.category` / `event.venue`,批 3)。
 *
 * 与下面的 `venueOfGame` 只差一个返回值:那个只给场馆行,而分类 key 在解析途中
 * 本来就算出来了(`gameVenueFacts.categoryKey`),再查一次是白查。
 *
 * **两个都可能是 null**:分类没有稳定 key(自建分类建时即生成 `t_<id>`,只有万一存量没回填上才会 null),
 * 没有任何场馆行收这款游戏(场馆 null)。调用方按「取不到值 = 判不满足」处理。
 */
/**
 * 场馆 key → 运营给它起的名字(批 3:玩家条款要显示名字,不是 key)。
 * 走的是同一份按租户缓存的读,所以在玩家活动页上多调一次不产生新的查询。
 */
export async function venueNameMap(tenantId: string): Promise<Record<string, string>> {
  const rows = await listVenues(tenantId);
  return Object.fromEntries(rows.map((r) => [r.key, r.name]));
}

export async function gameScopeOf(
  tenantId: string,
  gameCode: string,
  kind: 'inhouse' | 'provider',
  providerCategory?: string,
): Promise<{ categoryKey: string | null; venueKey: string | null }> {
  const [rows, facts] = await Promise.all([
    listVenues(tenantId),
    gameVenueFacts(tenantId, gameCode, kind, providerCategory),
  ]);
  return {
    categoryKey: facts.categoryKey ?? null,
    venueKey: venueOf(rows, facts)?.key ?? null,
  };
}

/** 这款游戏落哪一行场馆 —— 恰好一行或 null(未归属)。 */
export async function venueOfGame(
  tenantId: string,
  gameCode: string,
  kind: 'inhouse' | 'provider',
  providerCategory?: string,
): Promise<VenueRecord | null> {
  const [rows, facts] = await Promise.all([
    listVenues(tenantId),
    gameVenueFacts(tenantId, gameCode, kind, providerCategory),
  ]);
  return venueOf(rows, facts) as VenueRecord | null;
}

// ── 增删改 ────────────────────────────────────────────────────────────────

export interface VenueInput {
  key: string;
  name: string;
  rule: VenueRule;
  /** `vendor` 规则必填;`subcat` / `games` 由服务端推出来,传了也不采信。 */
  categoryKey?: string;
  vendorKey?: string;
  subCategoryId?: string;
  gameCodes?: string[];
  sortOrder?: number;
  enabled?: boolean;
}

const RULE_LABEL: Record<VenueRule, string> = { vendor: '厂商', subcat: '自建分类', games: '指定游戏', game: '单游戏' };

/** 把重叠冲突翻成运营看得懂的一句话。**说得出被谁占了**,否则运营只知道"保存失败"。 */
function overlapMessage(c: NonNullable<ReturnType<typeof venueOverlap>>): string {
  switch (c.reason) {
    case 'key_taken': return `标识「${c.conflictKey}」已被占用,换一个`;
    case 'vendor_taken': return `这个厂商在该一级类别下已经有一行场馆(${c.conflictKey}),不能再建`;
    case 'subcat_taken': return `这个自建分类已经有一行场馆(${c.conflictKey}),不能再建`;
    case 'game_taken': return `游戏「${c.gameCode}」已经在场馆「${c.conflictKey}」里,一款游戏只能进一行`;
    // 单游戏自动行撞车。**运营建不出这种行**(接口只放行 MANUAL_VENUE_RULES),
    // 所以这句话是给同步任务与修数据脚本看的 —— 但它必须在:少一个 case,
    // 这个函数会返回 undefined 而不是报错,拒绝理由变成一句空话。
    case 'gamerow_taken': return `游戏「${c.gameCode}」已经有一行单游戏场馆(${c.conflictKey})`;
  }
}

/**
 * 推出这一行的 `categoryKey`,并校验 PRD §4「一行一个一级」。
 * `subcat` 取父一级,`games` 取所列游戏的一级(必须同属一个),`vendor` 由运营指定。
 */
async function resolveRowCategory(tenantId: string, input: VenueInput): Promise<{
  categoryKey: string; gameCodes: string[];
}> {
  if (input.rule === 'vendor') {
    if (!input.vendorKey) throw new VenueError('厂商行必须指定厂商');
    if (!input.categoryKey) throw new VenueError('厂商行必须指定一级类别');
    return { categoryKey: input.categoryKey, gameCodes: [] };
  }

  if (input.rule === 'subcat') {
    if (!input.subCategoryId) throw new VenueError('自建分类行必须指定一个自建分类');
    // 隔离:自建二级可以是平台级(tenantId null)或本租户的,**绝不能是别家租户的**。
    const sub = await prisma.gameSubCategory.findFirst({
      where: { id: input.subCategoryId, OR: [{ tenantId }, { tenantId: null }] },
      select: { parentCategoryId: true },
    });
    if (!sub) throw new VenueError('自建分类不存在,或不在你的可见范围内', 404);
    const maps = await loadCategoryMaps(tenantId);
    const key = maps.byId.get(sub.parentCategoryId)?.key;
    // 一级没有稳定 key(自建分类建时即生成 `t_<id>`,只有万一存量没回填上才会发生)—— 挂在它下面的二级建不出场馆行。
    // **这里必须显式拒绝**:静默建一行 categoryKey 为空的行,表现是那一行永远收不到游戏
    // 而后台看着建成功了(假配置面的标准形态)。
    if (!key) throw new VenueError('这个自建分类挂在一个没有稳定标识的自定义一级类别下,暂时不能建场馆行');
    return { categoryKey: key, gameCodes: [] };
  }

  // games:所列游戏必须同属一个一级
  const codes = [...new Set((input.gameCodes ?? []).map(venueGameKey))];
  if (codes.length === 0) throw new VenueError('指定游戏行至少要选一款游戏');
  const kinds = await gameKinds(tenantId, codes);
  const facts = await Promise.all(codes.map((c) => gameVenueFacts(tenantId, c, kinds.get(c) ?? 'inhouse')));
  const cats = gamesRowCategories(facts.map((f) => f.categoryKey));
  if (cats.length > 1) {
    throw new VenueError(`所选游戏跨了多个一级类别(${cats.map((c) => c ?? '未知').join('、')}),一行场馆只能属于一个一级类别`);
  }
  const only = cats[0];
  if (!only) throw new VenueError('所选游戏解析不出一级类别,不能成行');
  return { categoryKey: only, gameCodes: codes };
}

/** 这几款游戏是自研还是三方 —— 一次查询定完,别在循环里逐个查。 */
async function gameKinds(tenantId: string, codes: string[]): Promise<Map<string, 'inhouse' | 'provider'>> {
  const rows = await prisma.providerGame.findMany({ where: { code: { in: codes } }, select: { code: true } });
  const provider = new Set(rows.map((r) => r.code));
  return new Map(codes.map((c) => [c, provider.has(c) ? 'provider' : 'inhouse'] as const));
}

async function assertNoOverlap(tenantId: string, draft: VenueDraft, selfKey?: string): Promise<void> {
  const rows = await listVenues(tenantId);
  const c = venueOverlap(rows, draft, selfKey);
  if (c) throw new VenueError(overlapMessage(c), 409);
}

export async function createVenue(tenantId: string, input: VenueInput): Promise<VenueRecord> {
  const { categoryKey, gameCodes } = await resolveRowCategory(tenantId, input);
  const draft: VenueDraft = {
    key: input.key, categoryKey, rule: input.rule,
    vendorKey: input.rule === 'vendor' ? input.vendorKey : null,
    subCategoryId: input.rule === 'subcat' ? input.subCategoryId : null,
    gameCodes,
  };
  await assertNoOverlap(tenantId, draft);

  await prisma.$transaction(async (tx) => {
    const row = await tx.rebateVenue.create({
      data: {
        tenantId, key: input.key, name: input.name, categoryKey, rule: input.rule,
        vendorKey: draft.vendorKey ?? null, subCategoryId: draft.subCategoryId ?? null,
        sortOrder: input.sortOrder ?? 0, enabled: input.enabled ?? true,
        // 自动行只由目录同步建(T02);后台入口建的一律是手工行。
        autoManaged: false,
      },
    });
    if (gameCodes.length) {
      await tx.rebateVenueGame.createMany({
        data: gameCodes.map((gameCode) => ({ tenantId, venueId: row.id, gameCode })),
      });
    }
  });
  await venueCache.bump();
  const created = (await listVenues(tenantId)).find((v) => v.key === input.key);
  if (!created) throw new VenueError('场馆创建后读不回来', 500);
  return created;
}

export interface VenuePatch {
  name?: string;
  sortOrder?: number;
  enabled?: boolean;
  /** 只有 `games` 行可以改成员;传了就是**整份替换**,不是追加。 */
  gameCodes?: string[];
  /** 场馆费率(游戏商收取),万分比 0–10000;null = 清空(未填)。任何一行都能改,自动行也能。 */
  feeRateBps?: number | null;
}

export async function updateVenue(tenantId: string, key: string, patch: VenuePatch): Promise<VenueRecord> {
  const rows = await listVenues(tenantId);
  const row = rows.find((v) => v.key === key);
  if (!row) throw new VenueError('场馆不存在', 404);

  if (patch.gameCodes && row.rule !== 'games') throw new VenueError('只有「指定游戏」的场馆才有成员名单');

  let codes: string[] | undefined;
  if (patch.gameCodes) {
    const resolved = await resolveRowCategory(tenantId, {
      key, name: row.name, rule: 'games', gameCodes: patch.gameCodes,
    });
    if (resolved.categoryKey !== row.categoryKey) {
      throw new VenueError(`换成员会把这一行的一级类别从「${row.categoryKey}」改成「${resolved.categoryKey}」;一行只属于一个一级类别,请另建一行`);
    }
    codes = resolved.gameCodes;
    await assertNoOverlap(tenantId, { ...row, gameCodes: codes }, key);
  }

  await prisma.$transaction(async (tx) => {
    await tx.rebateVenue.update({
      where: { tenantId_key: { tenantId, key } },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.feeRateBps !== undefined ? { feeRateBps: patch.feeRateBps } : {}),
      },
    });
    if (codes) {
      await tx.rebateVenueGame.deleteMany({ where: { tenantId, venueId: row.id } });
      await tx.rebateVenueGame.createMany({
        data: codes.map((gameCode) => ({ tenantId, venueId: row.id, gameCode })),
      });
    }
  });
  await venueCache.bump();
  const next = (await listVenues(tenantId)).find((v) => v.key === key);
  if (!next) throw new VenueError('场馆更新后读不回来', 500);
  return next;
}

/**
 * 删一行。**自动行不许删**(PRD §3.2 D-11 c):删了下次目录同步又会建回来,
 * 于是「删除」这个动作实际什么也没做完,只会让人以为做完了 —— 要停用它请禁用。
 * 手工行允许删:历史计提靠 `RebateSettlement.groupName` 快照照常显示(审查 #7)。
 */
export async function deleteVenue(tenantId: string, key: string): Promise<void> {
  const row = (await listVenues(tenantId)).find((v) => v.key === key);
  if (!row) throw new VenueError('场馆不存在', 404);
  if (row.autoManaged) throw new VenueError('这是系统自动维护的厂商场馆,不能删除;不需要它请「禁用」', 409);
  // 成员随之删除(schema 里是 Cascade)。
  await prisma.rebateVenue.delete({ where: { tenantId_key: { tenantId, key } } });
  await venueCache.bump();
}

// ── 自动建 `vendor` 行(战役 T02 · PRD §3.2 D-11 c)────────────────────────
//
// 目录里每出现一个新的 (厂商, 一级) 组合就自动建一行。运营对自动行只做两件事:
// 改行上的数、禁用它 —— 建行这个动作不用人做,删除被 `deleteVenue` 拒绝。
//
// **这里一行计费代码都没有**:场馆行只是「游戏怎么分堆」,建行/同步不改任何人的钱。
// ⚠️ 后半句原写「费率/打码/成长仍然全部走旧的五层继承链」——**已过期**:三者分别在
// T04 / T09 / T12 改按场馆与有效投注系数定价了(2026-09-08 T13 勘误)。
//
// ⚠️ **判定全在纯层 `autoVenueSpec.planAutoVenues`**,这里只负责查数据与写库。
// 尤其是「禁用的行照样占位」那条 —— 它决定了「禁用一行 → 再同步一次」之后
// 那一行还是不是禁用的,而写错了不会报错,只会让禁用这个动作静默失效。

export interface AutoVenueResult {
  /** 这一轮真的建出来的行数。**0 是常态**(没有新厂商),不许据此标黄。 */
  created: number;
  /** 该建但建不出来的行数。非 0 = 那一批游戏在新模型里未归属,必须有人看。 */
  failed: number;
  /** 解析不出 (厂商, 一级) 的游戏款数(fail-closed:不返水、打码 0%)。 */
  unassigned: number;
  /**
   * 这一轮把名字从旧格式换成新格式的行数(见 `ensureAutoVenues` 里的改名段)。
   * **收敛量:换过一次就不再匹配旧格式,稳态恒为 0** —— 所以它长期非 0 反而是信号
   * (说明有东西在把名字改回旧格式),不是进度条。
   */
  renamed: number;
  /** 这一轮建出来的**单游戏行**数(2026-09-08)。稳态 0;新增一款平台游戏时 +1。 */
  gameVenuesCreated: number;
  /**
   * 这一轮**把一级类别对回去**的单游戏行数(2026-09-08 实撞补的)。
   * 稳态 0;运营改一款平台游戏的分类之后 +1。不对回去的后果是那一行永久收不到它,
   * 静默不返水 —— 见 `ensureAutoVenues` 里那一段的注释。
   */
  gameVenuesRecategorized: number;
  /** 这一轮删掉的旧 `v:inhouse:*` 行数。**收敛量,稳态恒为 0**。 */
  legacyRemoved: number;
  /**
   * 这一轮清掉的孤儿费率键数(指向已删场馆的那些)。**收敛量,稳态恒为 0**。
   * 长期非 0 = 有东西在不断写指向不存在场馆的配置,那是要查的。
   */
  orphanKeysCleared: number;
  firstError?: string;
}

/** 一款游戏在**这个租户**眼里的一级 key(与 `gameVenueFacts` 同一条解析,复用同一份口径)。 */
function categoryKeyOf(
  maps: Awaited<ReturnType<typeof loadCategoryMaps>>,
  args: { gameCode: string; kind: 'inhouse' | 'provider'; providerCategory?: string; tenantOverrideId?: string | null },
): string | undefined {
  return maps.byId.get(resolveCategory(maps, args).id)?.key ?? undefined;
}

/**
 * 清掉指向**已删场馆**的费率键(2026-09-08 PRD D-6)。
 *
 * ⚠️ **只清那四块按场馆 key 做键的 `Record`,绝不碰两份 `excluded`**(PRD D-15)。
 * 两份排除名单(`config.rebate.excluded` / `config.wager.excluded`)存的是**游戏码**、
 * 形状是数组 —— 按"清掉指向不存在场馆的键"去扫它们,会把运营配的排除名单整份误删,
 * 而那是零报错的:名单没了只表现为"本该不返水的游戏开始返水",没有任何提示。
 *
 * ⚠️ **判据是「这个键指向的行不存在」,不是「键长得像老行」**,也不是
 * 「这一轮我自己删掉的那几个」。
 *
 * **勘误(2026-09-08 当天,PO 实机撞到)**:第一版收的是 `removedKeys`(本轮删掉的那几个)——
 * 那比 PRD 写的判据窄。别人删的行(手工行、修数据脚本、并发)留下的孤儿键没人清,
 * 于是**攒着**。实撞的形态:`m:game:plinko` 那一行早被删了,配置里三个键还在,
 * 运营点「按打码阶梯」时弹窗列出这个页面上根本不存在的编号,那个模式从此切不过去。
 * 现在按判据的字面意思做:**扫全部四块,凡是指向不存在的行的键一律清掉**。
 *
 * 写必须经 `updateTenantConfig`(锁内读改写),`Tenant.config` 只有那一个写入口。
 */
async function clearOrphanVenueRates(tenantId: string): Promise<number> {
  // **直查库拿现有行,不用 `listVenues` 的缓存** —— 这一趟刚建过/删过行,
  // 缓存可能是旧快照,拿它当"现有行"会把刚建出来那几行的配置当孤儿删掉。
  const live = new Set(
    (await prisma.rebateVenue.findMany({ where: { tenantId }, select: { key: true } })).map((r) => r.key),
  );
  // **先只读地算一遍,有孤儿才进写事务** —— `updateTenantConfig` 要拿租户行的锁,
  // 而稳态下每轮都没有孤儿。无条件写会让每个租户每轮都排一次队。
  const row = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } });
  // 哪几块按场馆 key 记价:**只读 `venueKeyedConfig.VENUE_KEYED_BLOCKS` 那一份清单**。
  // 原来这里手写四块,漏了 `turnoverCoef.byVenue`(2026-09-14 PRD category-delete-venue-cleanup §3.3);
  // 删分类 / 删二级那条路读的是同一份,各写一份必漂。**不要写成「遍历 rebate 下所有对象」**:
  // 那会把不以场馆 key 做键的块(`dailyCapByLevel` 是数组、两份 `excluded` 存游戏码)一起扫进去。
  if (!venueKeyedEntries(row?.config).some((e) => !live.has(e.venueKey))) return 0;

  let cleared = 0;
  await updateTenantConfig(tenantId, (cfg) => {
    cleared = removeVenueKeys(cfg, (k) => !live.has(k));
  });
  return cleared;
}

// ── 单游戏行的一级对齐 —— **全仓唯一一份**(战役 T06,2026-09-09)─────────────

/**
 * 有单游戏行(`rule='game'`)的那批码:平台自研 + 彩种目录码。
 *
 * **建行与对齐必须同源**。各写一份的形态是:同步按 A 建出来的行,改分类那条路按 B
 * 去找它——找不到就不对齐,而两处代码单看都对(纪律 ②⁷ 的同胞:同一个集合在两处
 * 各写一遍,少一个照样绿)。
 *
 * **彩票要单独列**:它的目录码不在 `GameDef` 注册表里(`games.ts` 顶部注释:
 * 那会被即时结算页当成游戏处理),漏了它这一款就永远建不出行。
 */
function venueGameRowCodes(): string[] {
  return [...GAME_META.map((g) => g.code), ...LOTTERY_CODES];
}

/** `realignGameVenueRows` 的结果。失败**不抛**——见函数注释里那条口径。 */
export interface RealignResult {
  /** 真的改了几行。 */
  realigned: number;
  /** 改不动几行(这一行的原因进 `firstError`)。 */
  failed: number;
  firstError?: string;
}

/**
 * 把**过期的单游戏行**的一级类别对回去 —— **这是全仓唯一一份对齐逻辑**。
 * 两个触发点调的都是它:目录同步(`ensureAutoVenues`)与运营改分类
 * (`realignVenuesAfterCategoryChange`)。**不许在别处另写一份判定**:
 * 两份必漂,而漂了之后「同步会自愈、后台改完不会」这种半好半坏的形态,
 * 两处代码单看都对。
 *
 * ── 为什么需要它(2026-09-08 实撞,PRD 里没有这一条)────────────────────────
 * 本机库里 `plinko` 被改到了「彩票」分类,而 `g:plinko` 行上记的还是建行那天的
 * 「原创」—— 一级对不上,那一行收不到这款游戏 → **永久未归属**(不返水、打码 0%,
 * **2026-09-09 起经验也不涨**),而且完全静默:后台那一行看起来好好地建着、启用着。
 *
 * 为什么会卡死:占位判据只看**游戏码**(`(tenantId, gameCode)` 是唯一键),
 * 所以下一轮同步看到"这款已经有行了"就跳过 —— 既不建新行,也不更新老行。
 * **厂商行没有这个毛病**:它的唯一键带着一级类别,改分类会建出一个新行,会自愈。
 * 单游戏行建不出新行,于是死在那里。
 *
 * 为什么更新 `categoryKey` 不违反「名字是快照」那条(D-11):**运营改不了它**。
 * 一级类别由游戏的分类决定,不是行上的可编辑字段;而名字是运营可改的,所以名字不覆盖、
 * 一级类别必须覆盖。两者的判据不同,别顺手把它们写成一条。
 *
 * 解析不出一级时**不动**:那是「这款游戏归不出一级」的固有 fail-closed(未归属,
 * 且 `attributeGame` 会说出是这个原因),把行改成空的一级只会让它变成另一种坏。
 *
 * ⚠️ **缓存 bump 长在这里,不在调用方**(2026-09-09 T06):改完行不 bump 的形态是
 * 「库里对上了,页面还端着旧归属」—— 而那正是运营点完「改分类」立刻会去看的那一页。
 * 放在调用方的话,新加一个触发点就要有人记得再写一次,漏了完全静默。
 *
 * ⚠️ **失败不抛**:调用方的正事是别的(建行 / 改分类),对齐失败不该让那件事整个失败。
 * 但也**绝不静默** —— 计进 `failed` + `firstError`,由调用方回执给运营 / 上黄灯。
 *
 * @param rows      这个租户此刻的场馆行(只挑 `rule='game'` 的看)。
 * @param wantOf    `venueGameKey(码)` → 这款游戏此刻的一级 key(解析不出传 undefined)。
 */
export async function realignGameVenueRows(
  rows: readonly { id: string; key: string; rule: VenueRule; gameCode?: string | null; categoryKey: string }[],
  wantOf: ReadonlyMap<string, string | undefined>,
): Promise<RealignResult> {
  const out: RealignResult = { realigned: 0, failed: 0 };
  for (const r of rows) {
    if (r.rule !== 'game' || !r.gameCode) continue;
    const want = wantOf.get(venueGameKey(r.gameCode));
    if (!want || want === r.categoryKey) continue;
    try {
      await prisma.rebateVenue.update({ where: { id: r.id }, data: { categoryKey: want } });
      out.realigned++;
    } catch (e) {
      out.failed++;
      out.firstError = out.firstError ?? `recat ${r.key}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (out.realigned > 0) await venueCache.bump();
  return out;
}

/** `realignVenuesAfterCategoryChange` 的回执。**要能说出跑了几个租户** —— 平台侧那一改
 *  影响的是所有租户,只回一个「改了 0 行」会让人以为什么都没发生。 */
export interface CategoryRealign extends RealignResult {
  /** 跑了几个租户(租户侧恒 1;平台侧 = 全部租户)。 */
  tenants: number;
}

/**
 * **运营改完分类立刻对齐**(战役 T06,2026-09-09 PO 拍板②)。
 *
 * `realignGameVenueRows` 那段修复本身是好的,坏的是**触发时机**:它此前只在聚合商
 * 目录同步(24 小时一次,未配 EliteHubz 的实例直接 skipped)里跑,而运营在后台点
 * 「改分类」不会触发它。于是从改分类到下一次同步之间,那一款**永久未归属**——
 * 不返水、打码 0%、**经验也不涨**,全程静默。
 *
 * ── 为什么平台侧要跑**所有**租户 ────────────────────────────────────────────
 * 一级分类的解析是「租户覆盖 > 平台指派 > 内置默认」(`resolveCategory`)。
 * 平台侧改的是 `GameCatalogCategory`(平台指派)——**没有自己覆盖的租户全都跟着变**,
 * 所以过期的是那些租户的行。只对"当前操作员的租户"跑的话,平台操作员根本没有租户
 * (`adminScope` 的 `tenantId` 是 null),等于这条路一行都不对齐 —— 而它恰恰是
 * 影响面最大的那一条。
 *
 * 成本可控:每个租户只多两条查询(覆盖行 + 分类映射,后者本来就有缓存),
 * 而单游戏行只有平台自研那几款 + 彩种,交集通常是 0~1 行、零写入。
 *
 * ⚠️ 失败不抛(见 `realignGameVenueRows`)。调用方必须把回执带给运营。
 */
export async function realignVenuesAfterCategoryChange(
  scope: { tenantId: string } | { platform: true },
  gameCodes: readonly string[],
): Promise<CategoryRealign> {
  // 只有这批码有单游戏行 —— 三方游戏走厂商行,它的唯一键带着一级类别,改分类会
  // 建出新行、自己会好。把三方也带进来不会出错,只是白跑一圈查询。
  const rowCodes = new Set(venueGameRowCodes().map(venueGameKey));
  const codes = [...new Set(gameCodes.map(venueGameKey))].filter((c) => rowCodes.has(c));
  const out: CategoryRealign = { realigned: 0, failed: 0, tenants: 0 };
  if (codes.length === 0) return out;

  const tenantIds = 'tenantId' in scope
    ? [scope.tenantId]
    : (await prisma.tenant.findMany({ select: { id: true } })).map((t) => t.id);

  for (const tenantId of tenantIds) {
    out.tenants++;
    try {
      const [maps, overrideRows, rows] = await Promise.all([
        loadCategoryMaps(tenantId),
        prisma.tenantGame.findMany({
          where: { tenantId, gameCode: { in: codes } }, select: { gameCode: true, categoryId: true },
        }),
        listVenues(tenantId),
      ]);
      const overrideOf = new Map(overrideRows.map((r) => [r.gameCode, r.categoryId]));
      // 一级的解析走 `categoryKeyOf`(内部就是 `resolveCategory`)——
      // **与建行、与玩家端同一份口径**,不在这里照谓词再拼一遍。
      // 这批码全是平台自研 + 彩种,所以 `kind` 恒为 `'inhouse'`(三方在上面就被滤掉了)。
      const wantOf = new Map(codes.map((c) => [
        c, categoryKeyOf(maps, { gameCode: c, kind: 'inhouse', tenantOverrideId: overrideOf.get(c) }),
      ]));
      const r = await realignGameVenueRows(rows, wantOf);
      out.realigned += r.realigned;
      out.failed += r.failed;
      out.firstError = out.firstError ?? r.firstError;
    } catch (e) {
      // 一家租户塌掉不打断其余租户(与 `ensureAutoVenuesAllTenants` 同一条),
      // 但**要算进 failed** —— 静默是最坏形态。
      out.failed++;
      out.firstError = out.firstError ?? `tenant ${tenantId}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return out;
}

/**
 * 给一个租户补齐自动行。**幂等** —— 已有的 (厂商, 一级) 跳过,重复跑不重复建。
 *
 * 逐行 `create` 而不是 `createMany({ skipDuplicates })`:一行建不出来时要能说出
 * 是哪一行、为什么,而 `skipDuplicates` 只会把它变成一个数字差(纪律:静默失败是最坏形态)。
 * 撞唯一约束时**先查归属再决定** —— 同一格子被并发建出来算幂等竞态落败(不计失败),
 * 格子还空着却建不进去才是真失败(本仓库对 P2002 的规矩,money-and-ledger 那一节)。
 */
export async function ensureAutoVenues(tenantId: string): Promise<AutoVenueResult> {
  const [maps, overrideRows, providerGames, existing] = await Promise.all([
    loadCategoryMaps(tenantId),
    prisma.tenantGame.findMany({ where: { tenantId, categoryId: { not: null } }, select: { gameCode: true, categoryId: true } }),
    // ProviderGame 是**平台级目录**(没有 tenantId 列),全量取;分类由上面那份租户 maps 解析。
    prisma.providerGame.findMany({ select: { code: true, category: true, provider: true, vendorCode: true, vendorName: true } }),
    listVenues(tenantId),
  ]);
  const overrideOf = new Map(overrideRows.map((r) => [r.gameCode, r.categoryId]));

  const facts: AutoVenueFact[] = [];
  for (const g of providerGames) {
    facts.push({
      gameCode: g.code,
      categoryKey: categoryKeyOf(maps, {
        gameCode: g.code, kind: 'provider', providerCategory: g.category, tenantOverrideId: overrideOf.get(g.code),
      }),
      vendorKey: vendorKeyOf('provider', g.vendorCode ?? g.provider),
    });
  }
  // ⚠️ **平台自研的那几款不再进这里**(2026-09-08 PRD D-3)。它们改走下面的
  // 「单游戏行」——每款一行,而不是按一级类别聚成 `v:inhouse:<类别>`。
  // 把它们留在这个数组里的后果不是报错,是**两种行同时存在**:
  // 老的 `v:inhouse:*` 每轮又被建回来,而删老行那一段每轮又把它删掉,
  // 两段互相拆台、每天各干一次,计数常年非零而没人看得懂在干嘛。
  //
  // 该建哪几款的行,由 `venueGameRowCodes()` 一处说了算(彩票为什么要单独列写在那里)。
  // **码的来源只有那一处** —— 改分类那条路要按同一个集合找该对齐哪几行,
  // 各写一遍的形态是同步建出来的行,那条路认不出、于是不去对齐它。
  const lotteryName = new Map(LOTTERIES.map((l) => [l.code, l.name]));
  const gameFacts: AutoGameFact[] = venueGameRowCodes().map((code) => ({
    gameCode: code,
    categoryKey: categoryKeyOf(maps, { gameCode: code, kind: 'inhouse', tenantOverrideId: overrideOf.get(code) }),
    // 展示名 = 游戏名/彩种名。**建行那一刻的快照,后续同步不覆盖**(PRD D-11)——
    // 覆盖的话运营给这一行改的名字每天被抹掉一次,而且不报错。
    name: GAME_META.find((g) => g.code === code)?.name ?? lotteryName.get(code) ?? code,
  }));

  const plan = planAutoVenues(facts, existing);
  const gamePlan = planAutoGameVenues(gameFacts, existing);

  // 厂商的可读名:取目录里对方自己报的牌子(`ProviderGame.vendorName`)。
  // **不得从 `app/games/providers` 取显示名** —— 那是厂商的**展示维度**,而本文件是
  // 资金口径(`test/gameHall.test.ts` 的红线:分厅只许影响怎么逛,不许影响怎么算钱;
  // 第一版就是从那里取的,守卫当场红)。定价锚的是 `vendorKey`,这个名字只是
  // **建行那一刻的快照**,后续同步不覆盖 —— 覆盖会把运营改的名字每天抹掉一次,且不报错。
  const vendorLabel = new Map<string, string>();
  for (const g of providerGames) {
    const k = g.vendorCode ?? g.provider;
    if (g.vendorName && !vendorLabel.has(k)) vendorLabel.set(k, g.vendorName);
  }
  const labelsOf = (vendorKey: string, categoryKey: string) => ({
    // 伪厂商 `inhouse` 在目录里没有牌子(它不属于任何厂商),给一个字面名。
    // **不从 `app/games/providers` 取** —— 那是厂商的展示维度,本文件是资金口径
    // (`test/gameHall.test.ts` 的红线),所以这里刻意各写各的、名字碰巧一样。
    vendorLabel: vendorLabel.get(vendorKey) ?? (vendorKey === INHOUSE_VENDOR ? INHOUSE_LABEL : vendorKey),
    categoryLabel: maps.byKey.get(categoryKey)?.label ?? categoryKey,
    vendorAliases: vendorKey === INHOUSE_VENDOR ? INHOUSE_LABEL_ALIASES : [],
    // 一级类别的曾用名(2026-09-08 去 emoji)。**从内置分类表取,不在这里手抄一份** ——
    // 手抄的清单必然漂,漂了之后那些行的名字就永远停在旧写法上,而且零报错。
    categoryAliases: BUILTIN_CATEGORIES.find((b) => b.key === categoryKey)?.labelAliases ?? [],
  });

  const res: AutoVenueResult = {
    created: 0, failed: 0,
    // 未归属 = 厂商行建不出的 + 单游戏行建不出的。两边都是 fail-closed(不返水、打码 0%),
    // 分开数没有意义 —— 运营要的是"有几款游戏现在收不到钱"这一个数。
    unassigned: plan.unassigned.length + gamePlan.unassigned.length,
    renamed: 0, gameVenuesCreated: 0, gameVenuesRecategorized: 0, legacyRemoved: 0, orphanKeysCleared: 0,
  };

  // ── 存量改名:旧格式 → 当前格式(2026-09-08 `厂商 · 一级` → `一级 × 厂商`;2026-09-11 起只写厂商名)───────
  //
  // 名字是**建行那一刻的快照**,所以改了生成器,库里已经建出来的行一个都不会变 ——
  // 而在有存量的租户上,那等于这次改格式**什么也没发生**(新格式只出现在将来新增的厂商上)。
  //
  // **判据只有一条:当前名字 === 它当年自动生成的那个名字。** 对不上就是有人改过,
  // 那一行一个字节都不动 —— 「后续同步不覆盖」这条保护的是运营改的名字,不是格式本身。
  // 所以这不是「同步开始覆盖名字了」,是一次**收敛**的存量换算:换过一次就不再匹配旧格式,
  // 稳态零写入。放在同步里而不是一次性脚本,是因为要人记得跑的那一步漏掉时完全静默。
  //
  // ⚠️ **触发点是三方目录同步**(`elitehubz-catalog-sync`,24 小时一次;未配 EliteHubz 的
  // 实例直接 skipped)。看着像个缺口,其实不是:**自动行本来就只在这条链上产生** ——
  // 没跑过它的实例一行自动场馆都没有,也就没有要改的名字。有行的地方一定跑得到。
  // ⚠️ **有一档改不动,这是已知取舍**:判据要拿「当年那个名字」去比,而厂商的可读名来自
  // 目录里此刻的 `vendorName` —— 厂商从目录里消失(或改了牌子)之后,重建出来的旧名字
  // 对不上,那一行就保持旧格式。方向是收紧的那一边(宁可不改,也不改错别人的名字),
  // 代价是这类行会长期显示旧格式。实测:本机生产库 152/153 全部换过,`betting_test` 里
  // 剩 8 行都是 E2E 夹具造的假厂商(跑完把游戏删了,目录里已经没有那个牌子)。
  for (const r of existing) {
    if (!r.autoManaged || r.rule !== 'vendor' || !r.vendorKey) continue;
    const labels = labelsOf(r.vendorKey, r.categoryKey);
    const next = autoVenueName(labels);
    if (next === r.name) continue;                                   // 已经是这一版的名字
    if (!autoVenueNameHistory(labels).includes(r.name)) continue;    // 运营改过名 → 一个字节都不碰
    try {
      await prisma.rebateVenue.update({ where: { id: r.id }, data: { name: next } });
      res.renamed++;
    } catch (e) {
      // 改名失败不该挡住建行(那才是这个任务的正事),但也不许静默 —— 计进 failed 让它上黄灯。
      res.failed++;
      res.firstError = res.firstError ?? `rename ${r.key}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (res.renamed > 0) await venueCache.bump();

  // 排序基数:接在已有行后面,免得自动行插到运营手工排好的顺序中间。
  let sortOrder = existing.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 10;

  // ── 单游戏行:平台自研游戏每款一行(2026-09-08 PRD)─────────────────────────
  //
  // ⚠️ **这一段必须排在删老行之前**,顺序承重(PRD §7)。反过来的那一瞬间,
  // 那几款游戏落不到任何行 = 未归属 = 不返水、打码 0%,而且完全静默。
  // 下面删老行那一段还会**再确认一次**「这一款真的已经有行了」才动手。
  const builtGameCodes = new Set(
    existing.filter((r) => r.rule === 'game' && r.gameCode).map((r) => venueGameKey(r.gameCode!)),
  );
  for (const g of gamePlan.missing) {
    try {
      await prisma.rebateVenue.create({
        data: {
          tenantId, key: autoGameVenueKey(g.gameCode), name: g.name,
          categoryKey: g.categoryKey, rule: 'game', gameCode: g.gameCode,
          sortOrder: (sortOrder += 10), enabled: true, autoManaged: true,
        },
      });
      res.gameVenuesCreated++;
      builtGameCodes.add(g.gameCode);
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code === 'P2002') {
        // 撞唯一约束先查归属(与厂商行同一条规矩):这一款已经有行了 = 并发同步竞态落败,
        // 不算失败,但**要算进"已经有行"**,否则下面删老行那一步会以为它没落脚点而跳过,
        // 于是老行永远删不掉、每轮都白跑一次。
        const dup = await prisma.rebateVenue.findFirst({
          where: { tenantId, rule: 'game', gameCode: g.gameCode }, select: { key: true },
        });
        if (dup) { builtGameCodes.add(g.gameCode); continue; }
      }
      res.failed++;
      res.firstError = res.firstError ?? `game venue ${g.gameCode}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (res.gameVenuesCreated > 0) await venueCache.bump();

  // ── 已有单游戏行的一级类别要跟着游戏走 ──────────────────────────────────────
  // 逻辑**只有一份**,在 `realignGameVenueRows` 里(改分类那两条路调的是同一个函数)。
  // 这里只是「目录同步」这个触发点;为什么需要它、为什么只覆盖一级不覆盖名字,
  // 全写在那个函数的注释里。
  const recat = await realignGameVenueRows(
    existing,
    new Map(gameFacts.map((f) => [venueGameKey(f.gameCode), f.categoryKey])),
  );
  res.gameVenuesRecategorized += recat.realigned;
  res.failed += recat.failed;
  res.firstError = res.firstError ?? recat.firstError;

  // ── 删掉旧的 `v:inhouse:*` 行 + 清孤儿费率键(2026-09-08 PRD D-3/D-6)──────────
  //
  // PO 拍板「老数据删掉重建」。删而不是禁用,是为了让「禁用 = 停发」这条语义成立:
  // 禁用的老行会在运营关掉某款单游戏行时把它接住(按另一档费率继续发钱)。
  const legacy = existing.filter((r) => r.rule === 'vendor' && r.vendorKey === INHOUSE_VENDOR);
  const removedKeys: string[] = [];
  for (const r of legacy) {
    // **逐款确认落脚点**:这一行原本收着的平台游戏,现在是不是每一款都有自己的行了。
    // 少了这一道,建行失败的那一款会在老行被删的同一秒变成未归属 —— 静默不返水。
    const covered = gameFacts
      .filter((f) => f.categoryKey === r.categoryKey)
      .every((f) => builtGameCodes.has(venueGameKey(f.gameCode)));
    if (!covered) continue;   // 这一轮先不删,下一轮再来(幂等,不留半截状态)
    try {
      await prisma.rebateVenue.delete({ where: { id: r.id } });
      res.legacyRemoved++;
      removedKeys.push(r.key);
    } catch (e) {
      // P2025 = 行已经不在了(多实例并发跑,另一个删掉了)。这是幂等竞态落败,不是失败 ——
      // 计成失败会让服务状况页常年黄着,而一页里只要有一行永远黄的,整页就没人看了。
      const code = (e as { code?: string } | null)?.code;
      if (code === 'P2025') { removedKeys.push(r.key); continue; }
      res.failed++;
      res.firstError = res.firstError ?? `remove legacy ${r.key}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (res.legacyRemoved > 0) await venueCache.bump();
  // **每轮都跑**(不再只在"本轮删了行"时跑):别人删的行留下的孤儿键也要清。
  // 它自己先只读地探一次,没有孤儿就不进写事务 —— 稳态零写入。
  res.orphanKeysCleared += await clearOrphanVenueRates(tenantId);

  if (plan.missing.length === 0) return res;

  for (const p of plan.missing) {
    const key = autoVenueKey(p.vendorKey, p.categoryKey);
    try {
      await prisma.rebateVenue.create({
        data: {
          tenantId, key,
          name: autoVenueName(labelsOf(p.vendorKey, p.categoryKey)),
          categoryKey: p.categoryKey, rule: 'vendor', vendorKey: p.vendorKey,
          sortOrder: (sortOrder += 10),
          enabled: true, autoManaged: true,
        },
      });
      res.created++;
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      if (code === 'P2002') {
        // 先查归属:这个格子已经被占了(并发同步建出来的同一行)= 幂等竞态落败,不算失败。
        // 格子还空着却撞了约束(比如 key 被别的行占着)才是真失败 —— 那一行必须报出来。
        const dup = await prisma.rebateVenue.findFirst({
          where: { tenantId, rule: 'vendor', vendorKey: p.vendorKey, categoryKey: p.categoryKey },
          select: { key: true },
        });
        if (dup) continue;
      }
      res.failed++;
      res.firstError = res.firstError ?? `${key}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (res.created > 0) await venueCache.bump();
  return res;
}

export interface AutoVenueSweep extends AutoVenueResult {
  tenants: number;
  /** 整个租户塌掉的个数(与逐行 `failed` 分开 —— 排查方向不同:查租户 vs 查那一行)。 */
  tenantErrors: number;
  /** 顺带补上的一级分类稳定标识数(根因修,见 `categoryKeys.ts`)。 */
  categoryKeysFilled: number;
  /** 补完仍然没有标识的分类数。**必须是 0**。 */
  categoryKeysEmpty: number;
}

/**
 * 全平台跑一轮自动建行(挂在目录同步任务后面)。
 *
 * 隔离:这是**跨租户全局任务**,登记在 `crossTenantSweeps.ts`。逐租户跑,每个租户的
 * 建行只读它自己的场馆表与覆盖表,写的也只是它自己的行;结果只进任务摘要。
 *
 * 单个租户失败**不打断其余租户** —— 一家租户的分类表出问题不该让另外五家今天没有场馆行。
 * 代价是失败降级成返回值里的一个数,所以 `cronDegraded` 必须读它(那是本仓库
 * 「跑完了但没干成」那一整层存在的理由)。
 */
export async function ensureAutoVenuesAllTenants(): Promise<AutoVenueSweep> {
  // 先补标识再建行:自建一级分类没有标识时,它下面的游戏解析不出 categoryKey,
  // 建不出行(表现是那批游戏未归属 = 不返水 + 打码 0%,静默)。顺序反了这一轮就白跑。
  const keys = await backfillCategoryKeys();
  // `Tenant` 表没有 `tenantId` 列 —— 它就是租户本身,所以 tenantScopeGuard 不扫它,
  // 也就没有可登记的条目(第一版往 crossTenantSweeps 加了一条,守卫按「死条目」红了:
  // 登记一条不存在的跨租户查询 = 白名单在无声扩大)。真正需要登记的是
  // `categoryKeys.backfillCategoryKeys` 那条(GameCategory 带 tenantId)。
  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true } });
  const out: AutoVenueSweep = {
    created: 0, failed: 0, unassigned: 0, renamed: 0,
    gameVenuesCreated: 0, gameVenuesRecategorized: 0, legacyRemoved: 0, orphanKeysCleared: 0,
    tenants: tenants.length, tenantErrors: 0,
    categoryKeysFilled: keys.filled, categoryKeysEmpty: keys.stillEmpty,
  };
  for (const t of tenants) {
    try {
      const r = await ensureAutoVenues(t.id);
      out.created += r.created;
      out.failed += r.failed;
      out.unassigned += r.unassigned;
      out.renamed += r.renamed;
      out.gameVenuesCreated += r.gameVenuesCreated;
      out.gameVenuesRecategorized += r.gameVenuesRecategorized;
      out.legacyRemoved += r.legacyRemoved;
      out.orphanKeysCleared += r.orphanKeysCleared;
      out.firstError = out.firstError ?? r.firstError;
    } catch (e) {
      out.tenantErrors++;
      out.firstError = out.firstError ?? `${t.slug}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  return out;
}

/** 测试后门(与其它缓存面同形)。 */
export function _clearVenueCacheForTest(): void {
  venueCache._clearForTest();
}
