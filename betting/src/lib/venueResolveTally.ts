/**
 * 场馆归属解析的「查库失败」计数(纯层:无 IO、无 `server-only`,可直接喂一个会抛错的解析函数跑)。
 *
 * ── 为什么要有这一层(2026-09-13 战役「六合彩修复」T04)──
 * 六合彩结算 / 整期冲正 / 周期经验重放三处原来各写一遍
 * `try { venueKey = (await venueOfGame(…))?.key ?? null; } catch { venueKey = undefined; }`。
 * 失败时落 `undefined`(→ 按 100% 系数计入打码与经验)**方向是对的,不改** ——
 * 一次查库抖动不该带塌整批结算,也不该让一周期的经验按 0 算。
 * 缺的是**失败了多少次没有任何地方数**:场馆配的系数不是 100% 时,那几笔被多算或少算,
 * 而页面上与「一切正常」完全同形。
 *
 * 三态收在这一个函数里,三处调用点共用:命中 → `key` · 已解析归不到 → `null` · 查库失败 → `undefined` 且计一次。
 * 「几次算异常」不在这里判(那属于运维口径,在 `cronDegraded.ts` / 冲正提示里)。
 *
 * ── 计数口径随调用方的缓存范围走(2026-09-18 战役「六合彩结算吞吐」T05)──
 * 调用方按码缓存解析结果,**失败也缓存**,所以同一个缓存范围里同一个码最多记一次失败。
 * 六合彩结算的缓存范围 T05 起从「一次 `settleDraw` 调用」扩成「一整轮 `lottery-tick`」
 * (按租户分开存:(租户, 玩法计量码) 一格):**一次查库失败会被缓存一整轮**,本轮该租户该码的所有批
 * 都按 100% 计;`venueResolveErrors` 对同一 (租户, 游戏码) **每轮只记一次**,不再是每期一次。
 * 读这个数的人要按「本轮有几个 (租户, 码) 解析失败」理解,不是「失败了几次查询 / 影响了几期」。
 */

export interface VenueResolveTally {
  /** 解析抛错的次数(每个被缓存的码最多记一次 —— 调用方按码缓存,失败也缓存)。 */
  errors: number;
  /** 首例错误摘要,不含堆栈 —— 没有它「3 次失败」这句话无法开始排查。 */
  firstError: string | null;
  note(e: unknown): void;
}

export function venueResolveTally(): VenueResolveTally {
  const t: VenueResolveTally = {
    errors: 0,
    firstError: null,
    note(e: unknown) {
      t.errors++;
      if (t.firstError === null) t.firstError = e instanceof Error ? e.message : String(e);
    },
  };
  return t;
}

/**
 * 解析一次场馆归属。**抛错不外泄**:落 `undefined` 并计进 `tally`。
 * `resolve` 通常是 `() => venueOfGame(tenantId, code, kind)`。
 */
export async function resolveVenueKey(
  resolve: () => Promise<{ key: string } | null>,
  tally: VenueResolveTally,
): Promise<string | null | undefined> {
  try {
    return (await resolve())?.key ?? null;
  } catch (e) {
    tally.note(e);
    return undefined;
  }
}

/** 摊进定时任务 summary 的两个字段(降级判据按这两个名字读)。 */
export function venueTallySummary(t: VenueResolveTally): { venueResolveErrors: number; venueFirstError: string | null } {
  return { venueResolveErrors: t.errors, venueFirstError: t.firstError };
}
