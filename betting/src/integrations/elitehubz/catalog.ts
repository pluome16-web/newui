import 'server-only';
import { prisma } from '@/lib/prisma';
import { ELITEHUBZ_PROVIDER } from '@/lib/providerGames';
import { providerGameCode } from '@/lib/providerCapabilities';
import { syncGameCover } from '@/lib/upstreamCover';
import { SUSPECTED_DELIST_DAYS } from '@/lib/gameStateSpec';
import { ehCategoryOf, EH_TYPE_SKIP, ehVendorOf, ehDuplicateStat } from './spec';
import { ehConfigured, ehCurrency, ehFetchAllGames, ehFetchAllProviders } from './client';
import { ensureProviderIntegration } from '@/lib/providerIntegration';
import { saveProviderVendors } from '@/lib/providerVendors';
import { ehVendorRows } from './vendors';
import { ensureAutoVenuesAllTenants } from '@/lib/venues';

// EliteHubz 目录同步(定时任务 elitehubz-catalog-sync 每日一次)。
//
// 与 DEFAULT_CRYPTOGAME_GAMES 那种种子表不同:这家是真拉接口,不是硬编码数组。
// 登记在 `integrations/providerRegistry.ts`(与另两家的同步函数同一张表)。
// 单独成文件(不并进 providerGames.ts)是为了避开循环依赖:
// client.ts 要 import providerGames 的 mintLaunchToken,providerGames 再 import client 就成环。

export interface EhSyncResult {
  total: number;            // 对方返回的全量条数
  upserted: number;         // 落库(新增或更新)条数
  skippedSports: number;    // Type 3 体育 —— 我方无体育档,PRD §2 明确不做
  skippedOtherKnown: number; // 其余已知跳过档(7/8/9/10/99)
  /** **未知 Type**(不在映射也不在跳过清单)。>0 说明对方加了新类型 ——
   *  绝不静默兜底成 slots(分类决定返水分组,错分类 = 资金口径错);
   *  cronDegraded 按这个数标黄,逼人来补映射表。 */
  skippedUnknownType: number;
  delisted: number;         // 本轮清单里消失的存量行 → upstreamEnabled=false(对方下架自动隐藏)
  /** 封面镜像(自托管,2026-08-17 用户拍板方案 A)。updated=新拉入库 ·
   *  unchanged=URL 未变短路(第二轮起绝大多数走这里,不发请求)· skipped=拉不到(逐张原因不冒泡)。
   *  skipped 大面积出现(阈值见 cronDegraded)通常 = 对方 CDN 挡了我方或换了域,要黄灯。 */
  coversUpdated: number;
  coversUnchanged: number;
  coversSkipped: number;
  /**
   * 本轮跑完之后**全目录**处在「疑似退市」的款数(2026-08-29 加)。
   *
   * 为什么挂在这条任务上:`cronDegraded` 是纯函数、只吃 summary,不查库 ——
   * 而「疑似退市」是 DB 的当前水位,不是本轮的增量。目录同步是唯一每天必跑、
   * 又天然拥有这份数据语义的任务,挂这里比新造一条巡检任务轻。
   *
   * ⚠️ **算的是全目录,不只 EliteHubz**:cryptogame 那 12 款也走同一套五态,
   * 只按本供应商算的话它们的堆积永远没人报。
   */
  suspectedDelist: number;
  /** 同上,处在「维护中」的款数。单款维护是常态,**大面积**才是信号(阈值见 cronDegraded)。 */
  maintenance: number;
  /**
   * 对方这一轮返回里**重复的游戏码**个数(2026-09-05 task-19,实测常态 27 个)。
   * **只记数、不标黄** —— 对方常态,报了那一行永远黄着。运营在同步结果里看得到它。
   */
  duplicateCodes: number;
  /**
   * 上一格里**两条记录算出的分类不一致**的个数。upsert 后写覆盖先写,顺序由对方决定 ——
   * 非 0 = 同一款游戏落哪个分类是随机的,而分类决定返水分组。**这一格才标黄**(今天恒 0)。
   */
  duplicateConflicts: number;
  /**
   * 本轮从对方厂牌清单(`allproviders`)拉到并落库的**厂牌**数(2026-09-05,T15)。
   * 0 且 `vendorsFetchFailed=0` = 对方真的返回了空清单 —— 那和「拉不到」是两回事,
   * 所以两个数分开记。
   */
  vendors: number;
  /**
   * 其中 `SupportedCurrencies` **不含本站结算币种**的厂牌数。
   * **不标黄** —— 这是对方的事实(staging 实测 14 家里 13 家不含 USD),常态,
   * 报了这一行就永远黄着。运营在同步结果里看得到它,上架页上逐款看得到。
   *
   * ⚠️ 它同时是**解析对不对**的哨兵:它恒为 0 而 `vendors` 不为 0 时,
   * 先怀疑 `SupportedCurrencies` 的键取错了(见 `./vendors.ts` 文件头)。
   */
  vendorsUnsupported: number;
  /**
   * 厂牌清单这一轮**拉不到**(0/1)。**这一格才标黄**:拉不到意味着币种闸退到
   * 「判不出来就放行」那一档,而那一档是有代价的(见 `lib/providerVendorSpec.ts` 文件头)——
   * fail-open 必须有人看得见,否则它就退化成「没有闸」。
   *
   * 拉不到**不打断目录同步**:目录是主任务,厂牌币种是顺带的。
   * 反过来写的形态是对方一个次要接口挂了,整个大厅停在旧目录。
   */
  vendorsFetchFailed: number;

  // ── 自动建场馆行(2026-09-07,战役 T02 · PRD §3.2 D-11 c)────────────────
  // 目录里每出现一个新的 (厂商, 一级) 组合就自动建一行 `vendor` 场馆。
  // 挂在这条任务上是因为它是**唯一每天必跑、又天然在动目录**的任务;
  // 扫的是**全目录**(含 cryptogame 那 12 款与自研),不只 EliteHubz —— 只按本供应商扫的话
  // 别家新增的厂商永远建不出行,而那批游戏在新模型里是静默的不返水。
  /** 本轮真的建出来的场馆行数。**0 是常态**(没有新厂商),`cronDegraded` 不许据此标黄。 */
  venuesCreated: number;
  /** 该建却建不出来的行数。非 0 = 那一批游戏未归属(不返水 + 打码 0%),**这一格才标黄**。 */
  venuesFailed: number;
  /** 整个租户塌掉的个数(与逐行失败分开:排查方向不同)。**这一格也标黄**。 */
  venuesTenantErrors: number;
  /** 解析不出 (厂商, 一级) 的游戏款数(按租户累加)。只记数,信号面在 T05 的生效值总览。 */
  venuesUnassigned: number;
  /** 这一轮建出来的单游戏场馆行数(2026-09-08)。**收敛量,稳态 0** —— 不进黄灯判据。 */
  gameVenuesCreated: number;
  /** 这一轮删掉的旧 `v:inhouse:*` 行数。**收敛量,稳态 0**。 */
  legacyVenuesRemoved: number;
  /** 这一轮清掉的孤儿费率键数(指向已删场馆的)。**收敛量,稳态 0**。 */
  orphanRateKeysCleared: number;
  /** 顺带补上的一级分类稳定标识数(根因修 D-21,见 `lib/categoryKeys.ts`)。 */
  categoryKeysFilled: number;
  /** 补完仍然没有标识的分类数。**应恒为 0**,非 0 说明回填里有写入被吞了 —— 标黄。 */
  categoryKeysEmpty: number;
  /** 建行这一整段没跑成(0/1)。自己占一格,理由同 `vendorsFetchFailed`:
   *  并进 `venuesTenantErrors` 的话「整轮没跑」会恒记 0,与一切正常同形。 */
  venuesSweepFailed: number;
  /** 首例错误的尾巴 —— 没有它,「3 行建不出来」这句话无法开始排查。 */
  venuesFirstError?: string;
}

export async function syncEliteHubzCatalog(): Promise<EhSyncResult> {
  await ensureProviderIntegration(ELITEHUBZ_PROVIDER); // 快照就位,ehConfigured() 的同步判定才可信(D-07)
  if (!ehConfigured()) throw new Error('EliteHubz 未配置(平台后台「游戏供应商」的必填项未配齐)');
  const raw = await ehFetchAllGames();
  const res: EhSyncResult = {
    total: raw.length, upserted: 0,
    skippedSports: 0, skippedOtherKnown: 0, skippedUnknownType: 0, delisted: 0,
    coversUpdated: 0, coversUnchanged: 0, coversSkipped: 0,
    suspectedDelist: 0, maintenance: 0,
    duplicateCodes: 0, duplicateConflicts: 0,
    vendors: 0, vendorsUnsupported: 0, vendorsFetchFailed: 0,
    venuesCreated: 0, venuesFailed: 0, venuesTenantErrors: 0, venuesUnassigned: 0,
    gameVenuesCreated: 0, legacyVenuesRemoved: 0, orphanRateKeysCleared: 0,
    categoryKeysFilled: 0, categoryKeysEmpty: 0, venuesSweepFailed: 0,
  };

  // ── 厂牌币种清单(2026-09-05,T15)────────────────────────────────────────
  // 顺带拉一次:它与目录来自同一次同步窗口,单独起一条定时任务只为一个 14 行的表不值。
  // **整段包 try** —— 这是顺带动作,失败只降级成 summary 里的一个数 + 服务状况页标黄,
  // 绝不冒泡打断目录同步(纪律:为了不中断整轮而 catch 局部失败是对的,
  // 但必须同时回答「这一轮到底干成了没有」,而 `vendorsFetchFailed` 就是那个答案)。
  try {
    const vendorRows = ehVendorRows(await ehFetchAllProviders());
    const saved = await saveProviderVendors(ELITEHUBZ_PROVIDER, vendorRows, ehCurrency());
    res.vendors = saved.upserted;
    res.vendorsUnsupported = saved.unsupported;
  } catch {
    // 原因不冒泡到这里的返回值:cronDegraded 只需要知道「拉没拉到」,
    // 而具体错误在 opsAlert / 日志里已经有落点。这里多存一份反而会有两个口径。
    res.vendorsFetchFailed = 1;
  }
  // 重复码的信号(判定在纯层 `spec.ehDuplicateStat`,单测直接喂假响应跑 —— 纪律 ②ˣ)。
  // 在 upsert 之前算:循环里 upsert 完就看不出「同一个码来过两次」了。
  const dup = ehDuplicateStat(raw);
  res.duplicateCodes = dup.codes;
  res.duplicateConflicts = dup.conflicts;
  const seen: string[] = [];
  const covers: Array<{ code: string; url: string }> = [];
  for (const g of raw) {
    // 传游戏码是为了让**逐款例外**生效(目前只有 SBOBET_101 虚拟体育 → 体育)。
    const category = ehCategoryOf(g.Type, g.Category, g.Code);
    if (!category) {
      if (g.Type === 3) res.skippedSports++;
      else if (EH_TYPE_SKIP.has(g.Type)) res.skippedOtherKnown++;
      else res.skippedUnknownType++;
      continue;
    }
    const thumb = g.Thumbnails?.find((t) => t.Language === 'en')?.ImagePath
      ?? g.Thumbnails?.[0]?.ImagePath ?? null;
    await prisma.providerGame.upsert({
      where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode: g.Code } },
      update: {
        name: g.Name, category, thumbnailUrl: thumb,
        vendorCode: ehVendorOf(g.Code) ?? g.ProviderCode, vendorName: g.ProviderName,
        upstreamType: g.Type, upstreamCategory: g.Category, // 原始码存档(细分/争议用,展示不读)
        upstreamEnabled: true, // 对方清单里回来了 = 对方侧重新上架;我方 enabled 不动(两开关语义不同)
        // 回来了就把时间锚清掉 —— 不清的话下次再消失时会接着上次的天数算,
        // 一款只维护了一天的游戏会被直接判成疑似退市。
        missingSince: null,
      },
      create: {
        provider: ELITEHUBZ_PROVIDER, externalCode: g.Code, code: providerGameCode(ELITEHUBZ_PROVIDER, g.Code),
        name: g.Name, category, thumbnailUrl: thumb,
        vendorCode: ehVendorOf(g.Code) ?? g.ProviderCode, vendorName: g.ProviderName,
        upstreamType: g.Type, upstreamCategory: g.Category,
      },
    });
    seen.push(g.Code);
    res.upserted++;
    if (thumb) covers.push({ code: providerGameCode(ELITEHUBZ_PROVIDER, g.Code), url: thumb.trim() });
  }
  // 封面镜像:自托管而不是外链(对方 CDN 停服/换路径不该让我方全站裂图,upstreamCover 头注)。
  // syncGameCover 自带 SSRF 闸、手动图不覆盖、URL 未变短路 —— 所以第二轮起这里几乎零请求。
  // 并发 8:首轮 2000+ 张,串行要二十分钟;更高的并发是在压对方 CDN,没必要。
  const POOL = 8;
  for (let i = 0; i < covers.length; i += POOL) {
    const out = await Promise.all(covers.slice(i, i + POOL).map((c) =>
      syncGameCover(c.code, c.url).catch((e) => ({
        gameCode: c.code, result: 'skipped' as const, reason: e instanceof Error ? e.message : String(e),
      })),
    ));
    for (const o of out) {
      if (o.result === 'updated') res.coversUpdated++;
      else if (o.result === 'skipped') res.coversSkipped++;
      else res.coversUnchanged++; // unchanged 与 manual 都算「无需动作」
    }
  }
  // 对方下架 = 从清单消失。只压 upstreamEnabled(对方的现实),不碰 enabled(我方的决定)。
  if (seen.length > 0) {
    const gone = await prisma.providerGame.updateMany({
      // **只打在首次消失那一轮**(`upstreamEnabled: true` 已经把范围限死在「刚翻过去的」)。
      // 每轮重打的话 `missingSince` 永远是今天,消失时长恒为 0,「疑似退市」永远判不出来。
      where: { provider: ELITEHUBZ_PROVIDER, externalCode: { notIn: seen }, upstreamEnabled: true },
      data: { upstreamEnabled: false, missingSince: new Date() },
    });
    res.delisted = gone.count;
  }

  // ── 跑完之后的异常水位(2026-08-29)────────────────────────────────────────
  // 在这里数而不是在 cronDegraded 里数:那一层是**纯函数、不查库**(它的价值就在于
  // 能直接喂数据跑单测)。**全目录**统计,不按 provider 过滤 —— cryptogame 那 12 款
  // 也走同一套五态,只算 EliteHubz 的话它们的堆积永远没人报。
  //
  // 判据与 `gameStateSpec` 的五态**必须同口径**,所以这里复用它的阈值常量:
  //   疑似退市 = 我方开 · 对方关 · 未人工确认退市 · 消失 ≥ 阈值天
  //   维护中   = 同上但 < 阈值天(含 missingSince 为空的历史行)
  const cutoff = new Date(Date.now() - SUSPECTED_DELIST_DAYS * 86_400_000);
  const abnormal = { enabled: true, upstreamEnabled: false, delistedAt: null } as const;
  const [susp, mnt] = await Promise.all([
    prisma.providerGame.count({ where: { ...abnormal, missingSince: { lte: cutoff } } }),
    prisma.providerGame.count({
      // `missingSince: null` 的历史行(打锚之前就已下架的)算维护中 —— 与 `gameStateOf`
      // 一致(它对 days === null 走 maintenance 分支)。少这一半的话两处口径会漂。
      where: { ...abnormal, OR: [{ missingSince: null }, { missingSince: { gt: cutoff } }] },
    }),
  ]);
  res.suspectedDelist = susp;
  res.maintenance = mnt;

  // ── 自动建场馆行(2026-09-07,T02)────────────────────────────────────────
  // 放在**目录写完之后**:它按刚落库的目录算 (厂商, 一级) 组合,放前面会漏掉本轮新增的厂商。
  // 整段包 try —— 建行是顺带动作,失败不该让整轮目录同步回滚成「拉取失败」
  // (那会让大厅停在旧目录,代价比少一天场馆行大得多)。
  // 失败降级成下面这几个数,而 `cronDegraded` 的 `elitehubz-catalog-sync` 判据在读它们。
  try {
    const v = await ensureAutoVenuesAllTenants();
    res.venuesCreated = v.created;
    res.venuesFailed = v.failed;
    res.venuesTenantErrors = v.tenantErrors;
    res.venuesUnassigned = v.unassigned;
    // ── 三个**收敛量**(2026-09-08 单游戏场馆行)。透出来是给排查用的,
    //    **不进 `cronDegraded` 的判据**:它们稳态恒为 0,而按"非 0 就黄"会让切换那一轮
    //    黄一次然后再也不黄 —— 那种一次性的黄灯除了教人忽略这一页没有别的作用。
    //    真正该报的失败已经在 `venuesFailed` 里(建行/删行失败都计进 `res.failed`)。
    res.gameVenuesCreated = v.gameVenuesCreated;
    res.legacyVenuesRemoved = v.legacyRemoved;
    res.orphanRateKeysCleared = v.orphanKeysCleared;
    res.categoryKeysFilled = v.categoryKeysFilled;
    res.categoryKeysEmpty = v.categoryKeysEmpty;
  } catch (e) {
    // 整段塌了要有**自己的一格**(照 `vendorsFetchFailed` 的先例)。
    // 塞进 `venuesTenantErrors` 的话「整轮没跑」与「一切正常」在页面上同形 —— 恒为 0。
    res.venuesSweepFailed = 1;
    res.venuesFirstError = e instanceof Error ? e.message : String(e);
  }
  return res;
}
