// 「生效值总览」的**归属判定口径**(纯层:无 IO、无 `server-only`,所以能真跑单测)。
// PRD `2026-09-07-rebate-venue-split` §3.2 / §3.7;战役 T05。
//
// ── 这个文件回答两件事 ──────────────────────────────────────────────────────
// ① 一款游戏落哪一行场馆、**为什么**(归属原因);
// ② 归不上时,**是哪一步没做**(未归属原因)。
//
// ⚠️ **匹配判定不在这里** —— 它在 T01 的 `venueSpec.venueOf`,本文件只调用它。
//    再写一遍的形态是「总览页显示的归属」与「计提真正落的桶」对不上,而两处代码单看都对。
//    本文件里也**不许出现任何兜底行**:归不上就是归不上,那是要被标红的状态。
//
// ⚠️ **为什么要有 `factsFromPlaneKeys` 这个转接**(接受的取舍,写明理由):
//    总览接口对每款游戏已经调了一次 `gamePlaneKeys`(打码/经验还走五层,A 阶段不动),
//    而 `gameVenueFacts` 会把**完全相同的三条查询**再发一遍 —— 上千款游戏的页面
//    等于把查询翻倍。所以这里把已经查好的 `PlaneKeys` 转成 `GameVenueFacts` 的形状,
//    **零额外查询**。转接是无损的,逐项对应关系写在函数里;厂商键用的是
//    `venueSpec.vendorKeyOf` **本尊**,不是照抄一份。
//    B/C 阶段五层退役后,调用方直接改喂 `gameVenueFacts`,本函数随之删除。
import { venueOf, vendorKeyOf, venueGameKey, type GameVenueFacts, type VenueRow, type VenueRule } from './venueSpec';
// 返水/打码的**生效值**要喂计提侧同一批函数(见文件尾「两个真正在被计提侧读的生效值」那一节)。
import { rebateRateBps } from './rebate';
import {
  isRebateExcluded, venueRateConfig, type RebateBlock, type RebatePricing,
} from './rebateVenueSpec';
import {
  isWagerExcluded, resolveWagerBpsV2, venueWagerBps, WAGER_FULL_BPS, type WagerScopeV2,
} from './wagerVenueSpec';

/** `gameCategories.gamePlaneKeys` 的返回形状(只取本文件用得上的三个键)。 */
export interface PlaneKeysLike {
  /** 一级类别的稳定 key(= `GameVenueFacts.categoryKey`)。 */
  group?: string;
  /** 三方厂商键 `vendorCode ?? provider`;自研不填。 */
  vendor?: string;
  /** 自建二级 id —— **已经过「只在挂着的那个一级下生效」的过滤**(见下)。 */
  subcat?: string;
}

/**
 * `PlaneKeys` → `GameVenueFacts`。逐项对应:
 *
 * | GameVenueFacts        | 来自                    | 为什么等价 |
 * |---|---|---|
 * | `categoryKey`         | `keys.group`            | 两边都是 `maps.byId.get(cat.id)?.key`,同一句 |
 * | `vendorKey`           | `vendorKeyOf(kind, keys.vendor)` | 用的就是纯层那一个函数;自研在两边都落 `inhouse` |
 * | `subCategoryId`       | `keys.subcat`           | 同一条成员查询 |
 * | `subCategoryParentKey`| `keys.subcat ? keys.group : undefined` | **承重的一条**:`gamePlaneKeys` 已经把「二级挂在别的一级下」的情况过滤成 `undefined`,所以 `subcat` 有值 ⇔ 父一级就是 `group`。`venueSpec.subcatUsable` 判的正是 `parentKey === categoryKey`,于是这样填出来的事实在它眼里与直接查库**同真同假**。 |
 */
export function factsFromPlaneKeys(
  gameCode: string,
  kind: 'inhouse' | 'provider',
  keys: PlaneKeysLike | undefined,
): GameVenueFacts {
  return {
    gameCode,
    categoryKey: keys?.group,
    vendorKey: vendorKeyOf(kind, keys?.vendor),
    subCategoryId: keys?.subcat,
    subCategoryParentKey: keys?.subcat ? keys?.group : undefined,
  };
}

/**
 * 未归属的三种来源。**顺序即判定顺序**,不许对调:
 * 先问「有没有一级标识」,再问「是不是被禁用了」,最后才说「还没建行」——
 * 反过来判会把「行建好了但被禁用」说成「还没建行」,运营跑去翻错的开关
 * (admin-design「0 的那一档必须说清是哪一步没做,并且判定顺序要对」)。
 */
export type UnassignedReason = 'no_category_key' | 'venue_disabled' | 'no_venue_row';

export const UNASSIGNED_TEXT: Record<UnassignedReason, string> = {
  // D-21:租户自建的一级分类没有稳定标识 —— 这一档由 T02「建分类时生成标识」根因修。
  no_category_key: '所属一级类别没有稳定标识,暂时建不了场馆行',
  venue_disabled: '本该归属的场馆行被禁用了',
  no_venue_row: '这个一级类别下还没有能收下它的场馆行',
};

/** 成员规则的运营用词。**与 `venues.ts` 的拒绝文案同词** —— 同一页上运营要能把报错和行对上。 */
export const RULE_TEXT: Record<VenueRule, string> = {
  games: '指定游戏',
  subcat: '自建分类',
  // 2026-09-08 用户拍板改成**一级类别在前**,与场馆名当时的格式(`类别 × 厂商`)同序(场馆名 2026-09-11 起只写厂商名,这里的规则名不变)——
  // 一页上同一件事说两遍却反着说,运营要在脑子里翻一次。
  vendor: '类别 × 厂商',
  // 单游戏自动行(2026-09-08 PRD):平台自研游戏每款一行。运营看到这一档时
  // 场馆名本身就是游戏名,所以「成员规则」那一列的细节格给 `—`(D-12)。
  game: '单游戏',
};

export interface Attribution<T extends VenueRow> {
  /** 命中的那一行(**就是入参数组里的那个对象**,不是复制品);未归属为 null。 */
  venue: T | null;
  /** 命中时:是哪条规则把它收进去的。 */
  rule: VenueRule | null;
  unassignedReason: UnassignedReason | null;
  /** `venue_disabled` 时,那一行被禁用的场馆 key —— 运营要能直接找到去开哪一个。 */
  disabledVenueKey?: string;
}

/**
 * 这款游戏落哪一行 + 为什么。
 *
 * 「被禁用挡住」这一档的算法:把**同一批行**当成全部启用再跑一次 `venueOf`,
 * 命中了就说明差的只是那个开关。**注意不能只找「有没有禁用的行」** ——
 * 禁用的行未必匹配这款游戏,那样会把「压根没建行」误报成「被禁用了」。
 */
export function attributeGame<T extends VenueRow>(
  rows: readonly T[],
  facts: GameVenueFacts,
): Attribution<T> {
  const hit = venueOf(rows, facts) as T | null;
  if (hit) return { venue: hit, rule: hit.rule, unassignedReason: null };

  if (!facts.categoryKey) return { venue: null, rule: null, unassignedReason: 'no_category_key' };

  const asIfEnabled = rows.map((r) => (r.enabled ? r : { ...r, enabled: true }));
  const wouldHit = venueOf(asIfEnabled, facts);
  if (wouldHit) {
    return { venue: null, rule: null, unassignedReason: 'venue_disabled', disabledVenueKey: wouldHit.key };
  }
  return { venue: null, rule: null, unassignedReason: 'no_venue_row' };
}

/**
 * 每一行场馆**实际收着几款游戏**。
 *
 * ⚠️ **不能用 `gameCodes.length` 顶替**(admin-design「后台显示玩家看不看得到时,
 * 数必须与玩家端同源」):那是「名单里写了几个」,而运营问的是「这一行现在真的收着几款」。
 * 两者会不一样 —— 名单里的游戏可能已经不在目录里、或者一级被改过而不再匹配。
 * 显示前者的形态是「这一行写着 12 款,而生效值总览里只数得出 9 款」。
 * 所以计数与归属**走同一次 `attributeGame`**,一处算完两处用。
 */
export function countByVenue(attributions: readonly { venue: { key: string } | null }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of attributions) {
    if (!a.venue) continue;
    out.set(a.venue.key, (out.get(a.venue.key) ?? 0) + 1);
  }
  return out;
}

// ── 手工行(`games`)掉出去的成员(战役 T06,2026-09-09 PO 拍板①)───────────────

/**
 * 一款游戏**掉出手工名单**的原因。
 *
 * 判据是**一级类别**,不是「此刻归到哪一行」—— 两者在启用的行上等价
 * (`games` 是最高优先级,一级对上就一定是它收),但**行被禁用时不等价**:
 * 那时成员确实落到别处去了,而那是运营自己按下的开关、状态列里写着,
 * 不该在这里再报一次「掉出去了」。判一级,这一档天然不会误报。
 */
export type LostMemberReason = 'category_moved' | 'no_category_key';

export const LOST_MEMBER_TEXT: Record<LostMemberReason, string> = {
  category_moved: '这一款的一级类别被改到别处了',
  // 与 `UNASSIGNED_TEXT.no_category_key` 同因不同位置:那边说的是"这款游戏归不上任何行",
  // 这边说的是"它因此从这一行的名单里掉出去了"。
  no_category_key: '这一款现在归在一个没有稳定标识的自定义一级类别下',
};

export interface LostMember {
  /** 名单里那个码(**归并后**,与行上存的一致 —— 运营要拿它回名单里找)。 */
  code: string;
  reason: LostMemberReason;
  /** 它此刻的一级 key(null = 解析不出)。 */
  categoryKey: string | null;
  /**
   * 它此刻**真正落在哪一行**(null = 未归属)。
   *
   * ⚠️ **这一格是整件事最咬人的地方**:优先级是 `games > subcat > game > vendor`,
   * 所以掉出手工行的那一款多半被下一档接住了(厂商行会自愈建出来)——
   * 于是它**按另一个价继续发钱**,而未归属至少还会在总览里标红。
   * 只说"掉出去了"不说"现在按哪一行算",运营看不出这是错价还是停发。
   */
  nowVenueKey: string | null;
}

/** 一款游戏**此刻**的样子(调用方已经算好的,本层不查库、不重算)。 */
export interface GameNow {
  /** 一级 key;解析不出传 null。 */
  categoryKey: string | null;
  /** 归属到哪一行(`attributeGame` 的结果);未归属传 null。 */
  venueKey: string | null;
}

/**
 * 每个手工行(`rule='games'`)的名单里,有哪几款**已经不在这一行的一级下**了。
 *
 * 缘起(PO 2026-09-09 拍板①):`rowMatches` 要求一级匹配,所以某一款被改了一级之后
 * 就**悄悄掉出**这一行。PO 选 B —— **不自动改手工行的一级**(那一行是运营明确指定的
 * 一批游戏,悄悄换它的一级等于替运营改了他的分组;而且一行可能装着多款,改后分到不同
 * 一级就没法「一行一个一级」),改成**把掉出去的那款标出来**让运营自己决定。
 *
 * ⚠️ **名单里本层"看不见"的码一律不下结论**(`now` 里没有的那些)。
 * 那批是彩种目录码、以及已被平台停用/退市的三方游戏 —— 调用方那份游戏清单里没有它们。
 * 对看不见的东西下结论,得到的是一个**永远为真的假警报**,而一页里只要有一个永远红的
 * 标记,整个标记就没人看了(与 `cronDegraded`「正常的不许黄」同一条)。
 *
 * ⚠️ **不许在这里放松 `rowMatches` 的一级判定来"让它不掉出去"** —— 那条是 PRD 冻结的
 * 「一行一个一级」。本函数只**观察**,一个字节都不改。
 *
 * @param rows  这个租户的场馆行(只看 `rule='games'` 的)。
 * @param now   `venueGameKey(码)` → 这款游戏此刻的一级与归属。
 * @returns     场馆 key → 掉出去的成员(按码字典序,**空数组的行不进 Map**)。
 */
export function lostGamesRowMembers(
  rows: readonly VenueRow[],
  now: ReadonlyMap<string, GameNow>,
): Map<string, LostMember[]> {
  const out = new Map<string, LostMember[]>();
  for (const row of rows) {
    if (row.rule !== 'games') continue;
    const lost: LostMember[] = [];
    for (const raw of row.gameCodes ?? []) {
      const code = venueGameKey(raw);
      const g = now.get(code);
      if (!g) continue;                              // 本层看不见 → 不下结论(见上)
      if (g.categoryKey === row.categoryKey) continue;
      lost.push({
        code,
        reason: g.categoryKey ? 'category_moved' : 'no_category_key',
        categoryKey: g.categoryKey,
        nowVenueKey: g.venueKey,
      });
    }
    if (lost.length) out.set(row.key, lost.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0)));
  }
  return out;
}

/**
 * 把 `lostGamesRowMembers` 的结果翻成「**这一款**从哪一行掉出来的」。
 *
 * 场馆页要的是"这一行掉了几款"(按行),生效值总览要的是"这一款掉出来了"(按游戏)——
 * **同一份事实的两个视角,不许各算一遍**:各算的形态是场馆页说掉了 2 款、
 * 总览里只标得出 1 款,而两处代码单看都对。
 */
export function lostMemberIndex(
  byVenue: ReadonlyMap<string, readonly LostMember[]>,
): Map<string, LostMember & { venueKey: string }> {
  const out = new Map<string, LostMember & { venueKey: string }>();
  for (const [venueKey, members] of byVenue) {
    for (const m of members) out.set(m.code, { ...m, venueKey });
  }
  return out;
}

// ── 两个真正在被计提侧读的生效值(战役 T102,2026-09-09 PO 实机提)────────────────
//
// 🔴 **这不是「把当年摘掉的三列加回来」。** 当年摘的(打码 T09 · 经验 T12 · 返水档 T13)
// 是**五层继承链**算出来的值 —— 那条链早已没有任何消费方,回一个没人读的数出去,
// 页面上就是一列「看起来对的错值」,而运营会照着它调返水、调风控。
// 下面这两个值**此刻真的在被读**:返水在 `rebate.byVenue` 那条链上计提,
// 打码在 `wager.byVenue` 那条链上推进。所以显示它们是正当的 —— **前提是从那条链取**。
//
// 铁律(与 `coefBps` 那一列同一条,route.ts 文件头写着):**喂计提侧同一个函数,
// 不许照谓词在展示层重拼一份**。拼错的形态是后台说「不计成长/不返水」而实际照发,
// 或反过来 —— 两处代码单看都对,typecheck 不看语义,单测不渲染。

/**
 * 这一款游戏此刻的**返水生效值**。
 *
 * 四档**互斥且有序**,顺序即判定顺序:
 *  · `unassigned` —— 归不到任何场馆:整条经济规则都摘出去了(与打码、经验同向);
 *  · `excluded`   —— 在**返水**排除名单里:算流水,但整个不计提(PRD D-7);
 *  · `unpriced`   —— 🔴 这一行**没进过价目表**:`venueRateConfig` 回 `null`,语义是
 *                    **不计提**,**不是按 0 算**。显示成 `0%` 就把「一分不发」说成
 *                    「费率是零」——两者在运营看来一模一样,而排查路径完全不同
 *                    (前者去价目表补行,后者去核对费率是不是被谁改成了 0)。
 *                    这一页存在的理由就是让这种 fail-closed 看得见。
 *  · `priced`     —— 有价目:给一个**区间**(PO 2026-09-09 定的 A 方案)。
 *
 * 为什么是区间而不是一个数:返水费率**本来就不是一个数** —— 矩阵模式按
 * (场馆 × VIP 等级)存,阶梯模式按当日在该场馆的流水档存。挑任何一格显示都是
 * 「看起来对的错值」,而区间是这一行**真实的取值范围**。
 */
export type RebateEffective =
  | { status: 'unassigned' }
  | { status: 'excluded' }
  | { status: 'unpriced' }
  | {
      status: 'priced';
      pricing: RebatePricing;
      minBps: number;
      maxBps: number;
      /**
       * 阶梯模式下:**当日流水没到最低档时是 0**(最低档门槛 > 0 的那些行)。
       * 区间本身按 PO 定的「跨各档取 min/max」算,不把这个 0 混进去(混进去的话
       * 几乎每一行都变成「0% – X%」,区间就不再有信息量);但它必须说得出来,
       * 否则运营会以为这一行的玩家至少能拿到 `minBps`。矩阵模式恒为 false。
       */
      zeroBelowFloor: boolean;
    };

/**
 * 返水生效值。**费率一格都不自己算** —— 每一格都由计提侧那个 `rebateRateBps` 出,
 * 配置由计提侧那个 `venueRateConfig` 取。这里只负责「遍历哪些格、取 min/max」。
 *
 * `levels` 必须与返水规则页那张表的等级轴同源(`vipConfig.getVipTiers`),
 * 在这里自己数一遍 `config.vip.tiers` 的话,运营在 VIP 页插一档之后两处会错开一位。
 */
export function rebateEffectiveFor(a: {
  block: RebateBlock;
  gameCode: string;
  venueKey: string | null;
  levels: readonly number[];
}): RebateEffective {
  if (!a.venueKey) return { status: 'unassigned' };
  // 排除名单排在未定价之前:它是运营**显式**放进去的意图,而「这一行没定价」是
  // 场馆级的状态 —— 同一行里的别的游戏会照样把 `unpriced` 显示出来,信号不会丢。
  if (isRebateExcluded(a.block, a.gameCode)) return { status: 'excluded' };
  const cfg = venueRateConfig(a.block, a.venueKey);
  if (!cfg) return { status: 'unpriced' };
  const rates = cfg.pricing === 'tiered'
    // 阶梯:在**每一档的门槛**上各问一次计提侧那个函数(不直接读 `t.bps` ——
    // 读它就是绕开了「达到档全额计」那条算术,而那条算术将来若改,这一页要跟着走)。
    ? (cfg.tiers ?? []).map((t) => rebateRateBps(cfg, 0, BigInt(Math.max(0, Math.floor(t.minCents)))))
    // 矩阵:逐等级问一次(矩阵模式下当日流水不参与,传 0n)。
    : a.levels.map((l) => rebateRateBps(cfg, l, 0n));
  // 构造上不可达(`venueRateConfig` 保证阶梯至少一档;`getVipTiers` 至少一级)。
  // 真走到这里说明没有任何一格算得出来 —— 倒向返水的安全方向:不发钱。
  if (rates.length === 0) return { status: 'unpriced' };
  return {
    status: 'priced',
    pricing: cfg.pricing,
    minBps: Math.min(...rates),
    maxBps: Math.max(...rates),
    zeroBelowFloor: cfg.pricing === 'tiered' && rebateRateBps(cfg, 0, 0n) <= 0,
  };
}

/**
 * 这一款游戏此刻的**打码生效值**。
 *
 * 🔴 **默认方向与返水相反**(`wagerVenueSpec` 文件头那张表):
 * 场馆行没定过价 = **100%**(照常推进),而不是 0。把它显示成「未定价 · 不推打码」
 * 是把一个正常状态说成故障;反过来把返水的未定价显示成 `0%` 是把停发说成零费率。
 * **两列各判各的,永远不许合并成一条「未定价」的通用处理。**
 */
export type WagerEffective =
  | { status: 'unassigned' }
  | { status: 'excluded' }
  | {
      status: 'priced';
      /** 这一行场馆的打码贡献(万分比)。 */
      venueBps: number;
      /** 这一行**显式定过价**吗。口径与 `wagerVenueSpec.pricedVenueCount` 同一条(≠100%)。 */
      priced: boolean;
      /**
       * 🔴 **玩家实际推进的比例** = 有效投注系数 × 打码贡献。
       *
       * 这一页已经有「有效投注系数」一列,两个数并排会被读成两个独立的值 ——
       * 而它们是**相乘**的。所以这里直接给出乘积,而且乘积**必须由推进侧那个
       * `resolveWagerBpsV2` 出**(它就是 `bonus.recordWagering` 调的那个),
       * 不许在展示层自己乘一遍:自己乘的形态是取整方向、排除名单、未归属这三档
       * 里任何一档与推进侧分叉,而两处代码单看都对。
       */
      actualBps: number;
    };

/**
 * 打码生效值。取数**全部走推进侧那份快照的同一批函数**:
 * `isWagerExcluded` / `venueWagerBps` / `resolveWagerBpsV2`,喂的是
 * `wagerScopeV2Of(租户当前配置)` —— 与推进侧读的是同一份东西(PRD「停读不停写」之后
 * 推进侧读的就是租户当前配置)。
 *
 * ⚠️ 一处**说不出来的差异**,写在这里免得下一个人以为是缺陷:一笔奖金若发放时
 * 快照是 `null`(活动里选了「全部游戏」),它恒按 100% 推进,**不看这一页任何一格**。
 * 那是逐笔奖金的属性,不是逐款游戏的属性,所以这一列表达不了它。
 */
export function wagerEffectiveFor(a: {
  scope: WagerScopeV2;
  gameCode: string;
  venueKey: string | null;
}): WagerEffective {
  if (!a.venueKey) return { status: 'unassigned' };
  if (isWagerExcluded({ excluded: a.scope.excluded }, a.gameCode)) return { status: 'excluded' };
  const venueBps = venueWagerBps({ byVenue: a.scope.venues }, a.venueKey);
  return {
    status: 'priced',
    venueBps,
    priced: venueBps !== WAGER_FULL_BPS,
    actualBps: resolveWagerBpsV2(a.scope, a.gameCode, a.venueKey),
  };
}

/**
 * 生效值总览的**搜索**(战役 T102):按游戏名 + 游戏码过滤,不区分大小写。
 *
 * 数据本来就是一次性全量取回来的,所以这是**纯前端过滤**,不新增接口、不分页。
 *
 * ⚠️ **六合彩要搜得到**:计提/推进拿到的是玩法计量码(`hk6:tema`),而目录里、
 * 排除名单里是彩种码(`hk6`)。运营手里那串多半是从别处复制来的计量码,
 * 搜不到的话他的结论是「这一页没有这款游戏」。归并判定单源
 * `venueSpec.venueGameKey`,**不许在这里另写一个 `indexOf(':')`** —— 两份判定必漂。
 *
 * 空查询返回 true(不过滤),让调用方可以无条件套上这一层。
 */
export function matchesGameSearch(row: { code: string; name: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (row.name.toLowerCase().includes(q)) return true;
  const code = row.code.toLowerCase();
  if (code.includes(q)) return true;
  return venueGameKey(code).includes(venueGameKey(q));
}
