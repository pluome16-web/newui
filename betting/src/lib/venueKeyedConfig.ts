// 「按场馆 key 记价」的配置块清单 —— **全仓唯一一份**(纯层:无 IO、无 `server-only`)。
// PRD `docs/prd/2026-09-14-category-delete-venue-cleanup.md` §3.3。
//
// ── 为什么要抽成一份 ──────────────────────────────────────────────────────
// 场馆行被删之后,配置里按它的 key 记的价就成了孤儿。原来只有目录同步那一处在清
// (`venues.clearOrphanVenueRates`),清单手写在函数体里,写的是四块 ——
// **漏了 `turnoverCoef.byVenue`**(有效投注系数的行价,也按场馆 key 做键)。
// 删分类 / 删二级这条新路径也要清同一批键;两处各写一份的形态是「同步清了、删除没清」
// 或反过来,而两边代码单看都对。
//
// ── 刻意不收的 ────────────────────────────────────────────────────────────
// `rebate.excluded` / `wager.excluded`(数组,存的是**游戏码**)、`turnoverCoef.byGame`
// (键是游戏码)。按「键不是现存场馆就删」去扫它们,会把运营的排除名单与逐游戏例外整份清掉,
// 且零报错 —— 表现只是「本该不返水的游戏开始返水」。
// `turnoverCoef` 的**旧平表**(值全是数字、没有 `byVenue` 子键)也不收:那一层的键是游戏码,
// 读侧有兼容读(`turnoverCoef.normalizeCoefMap`),这里取不到 `byVenue` 就跳过。

/** 按场馆 key 做键的配置块:`[顶层键, 子键]`。加一块就加一行,别在调用方另写。 */
export const VENUE_KEYED_BLOCKS: ReadonlyArray<readonly [string, string]> = [
  ['rebate', 'matrix'],
  ['rebate', 'tiers'],
  ['rebate', 'settleMode'],
  // 场馆利润空间(PRD 2026-09-17-venue-margin):删场馆 / 删分类时随其它按行记的价一起清。
  ['rebate', 'venueMarginBps'],
  // 推广比例的场馆单独行(PRD 2026-09-17-referral-turnover-commission §3.1):场馆删了,这一行的比例一起清。
  ['loyalty', 'referralRateByVenue'],
  ['wager', 'byVenue'],
  ['turnoverCoef', 'byVenue'],
];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function blockOf(cfg: unknown, [top, sub]: readonly [string, string]): Obj | undefined {
  if (!isObj(cfg)) return undefined;
  const t = cfg[top];
  const b = isObj(t) ? t[sub] : undefined;
  return isObj(b) ? b : undefined;
}

/** 配置里每一条按场馆 key 记的价:`path` 形如 `rebate.matrix.<venueKey>`。只读。 */
export function venueKeyedEntries(cfg: unknown): Array<{ path: string; venueKey: string }> {
  const out: Array<{ path: string; venueKey: string }> = [];
  for (const b of VENUE_KEYED_BLOCKS) {
    const block = blockOf(cfg, b);
    if (!block) continue;
    for (const venueKey of Object.keys(block)) out.push({ path: `${b[0]}.${b[1]}.${venueKey}`, venueKey });
  }
  return out;
}

/**
 * 从配置里删掉 `shouldRemove(venueKey)` 为真的那些键。**原地改**,返回删了几条。
 *
 * 调用方必须经 `tenant.updateTenantConfig` / `updateTenantConfigInTx` 的回调传进来的
 * 那份(锁内刚读出的)配置 —— 在锁外读出来改完再整包写回,会覆盖别人的改动。
 */
export function removeVenueKeys(cfg: Obj, shouldRemove: (venueKey: string) => boolean): number {
  let removed = 0;
  for (const b of VENUE_KEYED_BLOCKS) {
    const block = blockOf(cfg, b);
    if (!block) continue;
    for (const k of Object.keys(block)) {
      if (!shouldRemove(k)) continue;
      delete block[k];
      removed++;
    }
  }
  return removed;
}
