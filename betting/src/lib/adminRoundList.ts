import 'server-only';
import { prisma } from './prisma';
import { fromMinorUnits } from './money';
import { getGameDef } from '@/games/registry';
import { parseFundsPage, dateRangeToUtc, mergeFetchSize } from './fundsListSpec';
import {
  netCents, pendingOverdue, roundStatusKey, statusAppliesTo, roundSearchOf, roundDisplayCurrency, PLAYER_UNKNOWN,

  type RoundStatusFilter, type RoundStatusKey,
} from './adminRoundSpec';
import { readStoredRoundInfo, betTypeLine, effectiveStakeCents, type RoundInfoLeg } from './roundInfoSpec';
import { exportRefusal, RoundsExportTooLargeError } from './adminRoundExport';
import { looksLikeRoundNo } from './roundNoSpec';
import { anchorOfRoundNo, roundNosByAnchor } from './roundNoLookup';
import { pageProviderRounds } from './providerRoundsSql';
import { PENDING_LIMITS_PROVIDER } from './pendingRounds';
import { providerLimitsFor } from './providerLimits';
import { providerRoundKey } from './providerCapabilities';
import { loadRoundCatalogFacet, type RoundCatalogFacet } from './roundFilterCodes';

/**
 * 游戏局记录的**读侧**。2026-08-27 从 `api/admin/rounds/route.ts` 搬出来(页面要服务端
 * 直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * 2026-09-07(PRD `2026-09-07-rounds-columns-drawer`)改成:服务端分页 + 日期区间 +
 * 目录类筛选 + 状态筛选;行上补分类、玩家编号、局号、状态键。
 *
 * ── 两源合并的分页口径 ────────────────────────────────────────────────────
 * 与交易记录页(充值单 + 提现单)完全同形,直接复用 `fundsListSpec`:
 * 每源从头取 `skip + take` 条,合并后按时间倒序切 `[skip, skip+take)`。
 * **不能各取 `take` 条** —— 某一源在这一页里占了 18 条时另一源只取 20 条会漏行。
 *
 * 日期与 BigInt 不在这里转 —— 调用方页面统一过 `toJsonSafe`。
 */

export interface AdminRoundRow {
  /** 行键。三方用 `providerRoundKey`(玩家 + 游戏 + 局号),**不是局号** —— 两个玩家同号会撞。 */
  key: string;
  /** 局号:三方 = 对方局号(缺则为交易号);自研 = 本地局 id。**列表不显示它**,只在详情抽屉里给核对供应商用。 */
  id: string;
  /**
   * 注单号(16 位,未格式化;T06)。列表首列显示它。**没有号 = `null`** —— 页面显示「编号未分配」,
   * 不许拿 `id` 顶上(那是另一种号,抄给客服查不到)。
   */
  roundNo: string | null;
  source: 'inhouse' | 'provider';
  /** 供应商(抽屉显示;列表按 PO 2026-09-07 的决定不给这一列)。自研为 null。 */
  provider: string | null;
  userId: string;
  username: string;
  playerNo: string | null;
  gameCode: string;
  game: string;
  categoryLabel: string;
  /** 自建二级 id(没有则由 `SubCatCell` 按 kind/vendorKey 回落到厂商)。 */
  subId?: string;
  /** `SubCatCell` 要的厂商键(= 目录里的 `provider`,聚合商下是子厂牌)。 */
  vendorKey?: string;
  currency: string;
  bet: string;
  payout: string;
  /** 玩法一行(供应商局内明细算出来的)。`null` = 自研,或对方没给这一局的明细 → 页面画「—」。 */
  betTypeLabel: string | null;
  /**
   * 局内明细(已解析,只取 BET 行上的)。`null` = 自研,或对方没给。
   * 导出的「选项 / 赔率 / 每线注额×线数 / 对局」四列读它 —— 原来行上没有这个字段,
   * 导出用强转去取,四列恒空而编译器看不见(盘点 #9)。
   */
  roundInfo: RoundInfoLeg[] | null;
  /** 启动本局时的来源 IP / 端类型(**不是逐注的**,口径见抽屉)。自研 = null。导出那两列读它。 */
  betIp: string | null;
  betDevice: string | null;
  /** 输赢额 = |净输赢|(PO 2026-09-13 选 A;D-247 由「有效投注额」改名)。`null` = **还没结算**,不是 0。 */
  effectiveStake: string | null;
  /**
   * 这一局**等得已经该有人去查了吗**(2026-09-08,裁决 G)。
   * 只有 `statusKey === 'ROUND_PENDING'` 时才有意义;**它是在「待结算」之外额外标黄**,
   * 不是第六个状态档 —— 合成一档的话正常在途的和真出事的长得一样。
   */
  pendingOverdue: boolean;
  /** 净盈亏(派彩 − 投注),已按币种换算成可读串;负数带 `-`。 */
  net: string;
  statusKey: RoundStatusKey;
  result: Record<string, unknown>;
  nonce: number | null;
  createdAt: Date;
}

/**
 * 取数的两种入参,**互斥**(2026-09-15 T04 · 盘点 #4):
 * - 翻页:`page` / `pageSize`,经共用的 `parseFundsPage`(每页最多 100,认不出回落 20);
 * - 导出全集:`exportMax`,**不经**分页解析 —— 原来导出传 2 万条的页大小进分页解析,
 *   超过 100 就回落成 20,运营导出 54 局拿到 20 行。命中数超过 `exportMax` 直接拒(不截断)。
 * 两者写在同一个调用里编译不过。
 */
export type ListAdminRoundsArgs = ListAdminRoundsFilter & (
  | { page?: string | null; pageSize?: string | null; exportMax?: undefined }
  | { exportMax: number; page?: undefined; pageSize?: undefined }
);

interface ListAdminRoundsFilter {
  tenantFilter: { tenantId?: string };
  /** 目录类筛选:一级分类 id / 合并轴取值 / 游戏名或代码。 */
  category?: string;
  vendorAxis?: string;
  game?: string;
  /** 用户名(模糊)或玩家编号(精确)。 */
  user?: string;
  /** 注单号(带不带分隔符都行)或对方局号 / 本地局 id,精确。口径见 `adminRoundSpec.roundSearchOf`。 */
  roundId?: string;
  status?: RoundStatusFilter;
  from?: string | null;
  to?: string | null;
  tzOffsetMin?: number;
  /** 判「待结算」用的当前时刻。**测试传固定值**;不传 = 此刻。 */
  now?: Date;
}

export interface ListAdminRoundsResult {
  rounds: AdminRoundRow[];
  total: number;
  page: number;
  pageSize: number;
  /** 两个下拉的选项 + 二级清单(与列显示同一次目录解析产出)。 */
  facet: Omit<RoundCatalogFacet, 'codes' | 'meta'>;
}

export async function listAdminRounds(args: ListAdminRoundsArgs): Promise<ListAdminRoundsResult> {
  const tenantId = args.tenantFilter.tenantId;
  // 这一页是 `tenantOnly`,没有平台视角 —— 缺租户作用域时直接拒,不许退化成跨租户查询。
  if (!tenantId) throw new Error('listAdminRounds 缺租户作用域');

  // 导出全集那一支**不经**分页解析(见 `ListAdminRoundsArgs`);翻页照旧走共用件。
  const { skip, take, page, pageSize } = args.exportMax !== undefined
    ? { skip: 0, take: args.exportMax, page: 1, pageSize: args.exportMax }
    : parseFundsPage(args.page, args.pageSize);
  const created = dateRangeToUtc(args.from, args.to, args.tzOffsetMin ?? 480);
  const fetchSize = mergeFetchSize(skip, take);
  const status = (args.status ?? '') as RoundStatusFilter;
  const roundInput = (args.roundId || '').trim();
  const userQuery = (args.user || '').trim();

  // 目录面:筛选码集合与列上的分类**同一次解析**(理由见 roundFilterCodes 头注释)。
  const facet = await loadRoundCatalogFacet(tenantId, {
    category: args.category, vendorAxis: args.vendorAxis, game: args.game,
  });
  const emptyResult = (): ListAdminRoundsResult => ({
    rounds: [], total: 0, page, pageSize,
    facet: { categoryOptions: facet.categoryOptions, vendorOptions: facet.vendorOptions, subCats: facet.subCats },
  });
  // 筛了目录但一款都没命中 → 结果必须是空,**不许回落成"不筛"**
  // (那样运营会看到全部注单,而他以为自己在看某个分类)。
  if (facet.codes && facet.codes.length === 0) return emptyResult();

  // 「注单号 / 局号」那个框(T06 · D-133):像注单号就经查号层反查到那一局、只查那一局;
  // 不像、或这个租户里没有这个号,照旧按对方局号 / 本地局 id 精确查 —— 运营核对供应商要用对方局号,
  // 删掉就是能力消失。别的租户的号在查号层就查不到(它按租户查)。
  const search = roundSearchOf(
    roundInput,
    looksLikeRoundNo(roundInput) ? await anchorOfRoundNo(prisma, tenantId, roundInput) : null,
  );
  // 号是真的但属于六合彩 → 这一页没有它。**不许回落成"不筛"**(理由同上面的目录筛选)。
  if (search.kind === 'elsewhere') return emptyResult();

  // 用户名(模糊)或玩家编号(精确)→ userId 集合。
  let userIds: string[] | null = null;
  if (userQuery) {
    const matched = await prisma.user.findMany({
      where: {
        ...args.tenantFilter,
        OR: [{ username: { contains: userQuery, mode: 'insensitive' } }, { playerNo: userQuery }],
      },
      select: { id: true },
    });
    userIds = matched.map((u) => u.id);
    // 查无此人 ≠ 不筛。少了这一条会退化成「列出全部」,而运营以为在看某个人的注单。
    if (userIds.length === 0) return emptyResult();
  }

  // 号反查到了某一条线的一局:另一条线整源跳过(那一局不可能在另一源里)。
  const wantInhouse = statusAppliesTo(status, 'inhouse') && search.kind !== 'provider';
  const wantProvider = statusAppliesTo(status, 'provider') && search.kind !== 'inhouse';
  const now = args.now ?? new Date();
  // 「久到该有人查」的阈值 = 平台级那一个(PO 2026-09-05 拍板不给租户覆盖),
  // 与平台悬单表读同一个值。**不新开配置项** —— 两个阈值各配一半比一个更糟。
  const { pendingRoundHours } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);

  /** `anchorKey` = 这一局在注单号登记表里的锚(自研 `GameRound.id` · 三方 `providerRoundKey`),只在这里用来查号。 */
  type Raw = Omit<AdminRoundRow, 'game' | 'categoryLabel' | 'subId' | 'vendorKey' | 'roundNo'> & { anchorKey: string };
  const out: Raw[] = [];
  let total = 0;

  // ── 自研 ────────────────────────────────────────────────────────────────
  if (wantInhouse) {
    // 赢/平/输用**字段引用**比较(先例 `supportDataApi.outcomeWhere`)。
    // `status: { not: 'VOID' }` 与 `roundStatusKey` 的顺序一致 —— 作废局排在赢输判定之前,
    // 少了它一笔作废局会按金额被算成「平局」筛出来。
    const outcome =
      status === 'ROUND_VOID' ? { status: 'VOID' as const }
      : status === 'ROUND_WIN' ? { status: { not: 'VOID' as const }, payoutAmount: { gt: prisma.gameRound.fields.betAmount } }
      : status === 'ROUND_DRAW' ? { status: { not: 'VOID' as const }, payoutAmount: { equals: prisma.gameRound.fields.betAmount } }
      : status === 'ROUND_LOSE' ? { status: { not: 'VOID' as const }, payoutAmount: { lt: prisma.gameRound.fields.betAmount } }
      : {};

    const where = {
      ...args.tenantFilter,
      ...(facet.codes ? { game: { in: facet.codes } } : {}),
      ...(userIds ? { userId: { in: userIds } } : {}),
      ...(search.kind === 'ref' ? { id: search.ref } : search.kind === 'inhouse' ? { id: search.id } : {}),
      ...(created.gte || created.lt ? { createdAt: created } : {}),
      ...outcome,
    };

    const [rows, count] = await Promise.all([
      prisma.gameRound.findMany({
        where, orderBy: { createdAt: 'desc' }, take: fetchSize,
        include: { user: { select: { username: true, playerNo: true } } },
      }),
      prisma.gameRound.count({ where }),
    ]);
    total += count;
    out.push(...rows.map((r) => {
      // 展示币种经 `roundDisplayCurrency`:行上记的是供应商侧币种,认不出会抛、整页白屏(见该函数注释)
      const cur = roundDisplayCurrency(r.currency);
      return {
      key: `inhouse:${r.id}`,
      id: r.id,
      // 自研一局的锚就是 `GameRound.id`(发号处 `playGame` 同一个)。
      anchorKey: r.id,
      source: 'inhouse' as const,
      provider: null,
      userId: r.userId,
      username: r.user.username,
      playerNo: r.user.playerNo,
      gameCode: r.game,
      currency: cur,
      bet: fromMinorUnits(r.betAmount, cur),
      payout: fromMinorUnits(r.payoutAmount, cur),
      net: fromMinorUnits(netCents(r.betAmount, r.payoutAmount), cur),
      // 自研游戏没有「供应商局内明细」这回事(可证明公平那一段在抽屉的 `fair` 里),也没有启动来源。
      betTypeLabel: null,
      roundInfo: null,
      betIp: null,
      betDevice: null,
      // 自研局在同一事务里下注 + 结算,永远是已结算 → 输赢额恒有值。
      effectiveStake: (() => {
        const v = effectiveStakeCents(r.betAmount, r.payoutAmount, true);
        return v === null ? null : fromMinorUnits(v, cur);
      })(),
      statusKey: roundStatusKey({
        source: 'inhouse', status: r.status, betCents: r.betAmount, payoutCents: r.payoutAmount,
      }),
      // 自研局在同一个事务里下注 + 结算,没有「还没有下文」这回事。
      pendingOverdue: false,
      result: r.result as Record<string, unknown>,
      nonce: r.nonce,
      createdAt: r.createdAt,
      };
    }));
  }

  // ── 三方 ────────────────────────────────────────────────────────────────
  if (wantProvider) {
    const { rows, total: provTotal } = await pageProviderRounds({
      tenantId,
      now,
      // 与下面给行标黄用的是**同一个值** —— 筛「待结算 · 超时」与状态列的黄标签按同一个阈值(D-116)。
      pendingRoundHours,
      userIds,
      gameCodes: facet.codes,
      roundId: search.kind === 'ref' ? search.ref : undefined,
      round: search.kind === 'provider' ? search.round : undefined,
      status,
      from: created.gte,
      to: created.lt,
      take: fetchSize,
    });
    total += provTotal;

    // 玩家名与编号一次查回。
    const uids = [...new Set(rows.map((r) => r.userId))];
    const users = uids.length
      ? await prisma.user.findMany({
          where: { id: { in: uids }, ...args.tenantFilter },
          select: { id: true, username: true, playerNo: true },
        })
      : [];
    const userById = new Map(users.map((u) => [u.id, u]));

    // `gameCode` 为空的老行:回查 BET 凭证的 metadata.game(与改版前同一条回落链,
    // 不回查的话那些行会从"显示游戏名"退化成"显示供应商名")。
    const needJournal = rows.filter((r) => !r.gameCode && r.betJournalId).map((r) => r.betJournalId!);
    const codeByJournal = new Map<string, string>();
    if (needJournal.length) {
      const journals = await prisma.journalEntry.findMany({
        where: { id: { in: needJournal }, ...args.tenantFilter }, select: { id: true, metadata: true },
      });
      for (const j of journals) {
        const m = j.metadata as Record<string, unknown> | null;
        if (m && typeof m.game === 'string') codeByJournal.set(j.id, m.game);
      }
    }

    out.push(...rows.map((r) => {
      const u = userById.get(r.userId);
      // 行键**必须由 `providerRoundKey` 造**(它是这条知识的唯一构造点:
      // 「局号在什么范围内唯一」只许有一处,写侧读侧都从那里拿)。
      // `r.roundId` 已经是 `roundRef ?? txRef` 的结果,所以两个参数都传它 ——
      // 在这里手拼一遍 `a|b|c|d` 的话就是第三处实现,而漂了不会有任何东西红。
      const foldKey = providerRoundKey({
        provider: r.provider, userId: r.userId, gameCode: r.gameCode, roundRef: r.roundId, txRef: r.roundId,
      });
      const code = r.gameCode ?? (r.betJournalId ? codeByJournal.get(r.betJournalId) : undefined) ?? '';
      // 同上。三方这一段正是 2026-09-13 撞到的那一处(EliteHubz staging 配 MYR)
      const cur = roundDisplayCurrency(r.currency);
      const betN = Number(r.betCents);
      const multiplier = betN > 0 ? Math.round((Number(r.payoutCents) / betN) * 100) / 100 : 0;
      // 局内明细解析一次:列表那一格(玩法)与导出四列(选项 / 赔率 / 线数 / 对局)读同一份。
      // 读库走 `readStoredRoundInfo`(库里是写侧已归一化的形状);对它调 `parseRoundInfo` 恒为 null(T08)。
      const legs = readStoredRoundInfo(r.roundInfo);
      return {
        // **不用局号当行键** —— 两个玩家同号的局会撞成一行(T04 / 盘点 #6)。
        key: `provider:${foldKey}`,
        id: r.roundId,
        // 注单号的锚就是这个折叠键 —— 下注发号处也是 `providerRoundKey(BET 行)`,同一个函数。
        anchorKey: foldKey,
        source: 'provider' as const,
        provider: r.provider,
        userId: r.userId,
        username: u?.username ?? PLAYER_UNKNOWN,
        playerNo: u?.playerNo ?? null,
        gameCode: code,
        currency: cur,
        bet: fromMinorUnits(r.betCents, cur),
        payout: fromMinorUnits(r.payoutCents, cur),
        net: fromMinorUnits(netCents(r.betCents, r.payoutCents), cur),
        // 局内明细 / 输赢额(PRD `2026-09-13-rounds-richer-fields.md`)。
        // 口径三处共用同一个纯层(列表 / 抽屉 / 导出),不许各算一遍。
        betTypeLabel: betTypeLine(legs),
        roundInfo: legs,
        betIp: r.betIp,
        betDevice: r.betDevice,
        effectiveStake: (() => {
          const v = effectiveStakeCents(r.betCents, r.payoutCents, !r.awaiting);
          return v === null ? null : fromMinorUnits(v, cur);
        })(),
        pendingOverdue: r.awaiting && pendingOverdue(r.firstBetAt, now, pendingRoundHours),
        statusKey: roundStatusKey({
          source: 'provider', refunded: r.refunded, awaiting: r.awaiting,
          betCents: r.betCents, payoutCents: r.payoutCents,
        }),
        // 「已退款」归状态列,**结果列只说玩法结果**(改版前混在一起)。
        result: { multiplier } as Record<string, unknown>,
        nonce: null,
        createdAt: r.createdAt,
      };
    }));
  }

  // 导出全集:命中数超过上限就**一行都不出**(不截断、不出残缺文件),把原因原样交给运营。
  if (args.exportMax !== undefined) {
    const refusal = exportRefusal(total, args.exportMax);
    if (refusal) throw new RoundsExportTooLargeError(refusal);
  }

  // ⚠️ 排序必须在转字符串之前做(与交易记录页同一条:先转 ISO 串会让 `getTime()` 当场坏掉,
  // 而字典序"碰巧"也对 —— 那种改坏了结果还对的写法最危险)。
  out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const pageRows = out.slice(skip, skip + take);

  // 注单号:**只给这一页的行查,每条线一次**(查号层 D-131)—— 次数固定,不随行数增长
  // (`scripts/e2e-roundno-admin.ts` ⓖ 数着)。某条线这一页一行都没有时那一次也不发。
  const inhouseNos = await roundNosByAnchor(prisma, tenantId, 'INHOUSE', pageRows.filter((r) => r.source === 'inhouse').map((r) => r.anchorKey));
  const providerNos = await roundNosByAnchor(prisma, tenantId, 'PROVIDER', pageRows.filter((r) => r.source === 'provider').map((r) => r.anchorKey));

  const rounds: AdminRoundRow[] = pageRows.map(({ anchorKey, ...r }) => {
    const m = facet.meta.get(r.gameCode);
    return {
      ...r,
      roundNo: (r.source === 'inhouse' ? inhouseNos : providerNos).get(anchorKey) ?? null,
      // 取不到名字回落原始码(目录里已被删掉的游戏 —— 后台已实测容忍,不许 500)。
      game: m?.name ?? (r.source === 'inhouse' ? getGameDef(r.gameCode)?.name ?? r.gameCode : r.gameCode || r.provider || '—'),
      categoryLabel: m?.categoryLabel ?? '—',
      subId: m?.subId,
      vendorKey: m?.provider,
    };
  });

  return {
    rounds,
    total,
    page,
    pageSize,
    facet: { categoryOptions: facet.categoryOptions, vendorOptions: facet.vendorOptions, subCats: facet.subCats },
  };
}
