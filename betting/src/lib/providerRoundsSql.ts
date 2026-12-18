import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { PROVIDER_TXN_TYPES } from './providerTxnNet';
import { closingTxRefSqlPattern, nonClosingTxnTypes, stakeTxnTypes } from './pendingRoundsSpec';
import { PROVIDER_CAPS, payoutOnlyVendors, payoutOnlyProviders } from './providerCapabilities';
import { pendingOverdueCutoff, type RoundStatusFilter } from './adminRoundSpec';

/**
 * 三方注单的**数据库侧折叠**(一局一行),给后台「游戏注单」页做分页 / 总数 / 状态筛选。
 *
 * ── 为什么不能继续用内存折叠 ────────────────────────────────────────────────
 * `groupProviderRounds` 是把最近 N 行流水拉进内存再折。做服务端分页要三样东西它给不了:
 * 精确总数、按赢输筛选、翻到第 K 页。三样都必须在折叠**之后**才知道,而折叠在内存里。
 *
 * ── 这是折叠键的第二处实现,所以有一条行为断言钉着 ──────────────────────────
 * 键的唯一定义在 `providerCapabilities.providerRoundKey`:
 * `provider|userId|gameCode??''|roundRef??txRef`。这里用
 * `GROUP BY provider, userId, gameCode, COALESCE(roundRef, txRef)` 复现它。
 * **两处必须给出同样的局**,`scripts/e2e-rounds-fold.ts` 喂同一批夹具逐局比对
 * (金额 / 退款标记 / 时间 / 局数)—— 没有这条断言,漂了不会有任何东西红。
 * 已知等价边缘:`gameCode` 为 NULL 与为空串在 GROUP BY 里是两组、在键里并成一组;
 * 实际取值只有 NULL 或真实码,不会同时出现。
 *
 * ── 跨窗口:必须两步,一步是错的 ────────────────────────────────────────────
 * 把日期条件直接写进行级 `WHERE`,聚合就只算到窗口内那几笔 —— 一局的下注在窗口外、
 * 派彩在窗口内时,金额少一截**而没有任何提示**。所以:
 *   ① 候选局:窗口内出现过任一笔流水的局(下界预筛。一局的最后一笔 ≥ from
 *      当且仅当它至少有一笔 ≥ from,所以下界可以下推;**上界不行**);
 *   ② 聚合:对候选局的**全部**流水做,再用 `MAX(createdAt)` 定归属。
 * 一局归哪个窗口,按它**最后一笔**的时间 —— 也就是列表上显示的那个时间。
 *
 * 其余行级条件(provider / userId / gameCode / 局号)对一局的所有流水**取值相同**,
 * 所以可以安全地下推到候选那一步,不会截断金额。
 *
 * ⚠️ **每个时间边界都写 `${d}::timestamptz AT TIME ZONE 'UTC'`**:`createdAt` 是
 * `timestamp`(无时区)列,裸绑 JS Date 会让 Postgres 按**会话时区**(生产 UTC+8)
 * 渲染再比较,边界整整偏 8 小时且零报错。`test/reportTz.test.ts` 扫全部 lib 钉住 ——
 * 本文件的 `t."createdAt"` 那一处就是被它当场抓到的。
 */

/** 金额表达式**从 `PROVIDER_TXN_TYPES` 生成,不手写** —— 那张表的注释原文就是
 *  「SQL 与内存两侧都由它派生」。手抄一份的形态是加了新的流水类型之后 SQL 少算一块,
 *  而页面照常显示、没有任何报错。 */
function foldExprs() {
  // 内存侧(`groupProviderRounds`)的口径:
  //   BET                       → bet += amount
  //   bucket = 'payout'         → payout += sign * amount
  //   bucket = 'stake' 且非 BET → refunded = true, payout -= sign * amount
  const nonClosing = nonClosingTxnTypes();
  const stake = stakeTxnTypes();
  const payoutWhens = PROVIDER_TXN_TYPES
    .filter((k) => k.bucket === 'payout' || (k.bucket === 'stake' && k.type !== 'BET'))
    .map((k) => {
      const sign = k.bucket === 'payout' ? k.sign : -k.sign;
      return Prisma.sql`WHEN t.type = ${k.type} THEN ${Prisma.raw(sign === 1n ? 't.amount' : '-t.amount')}`;
    });
  const stakeNonBet = PROVIDER_TXN_TYPES.filter((k) => k.bucket === 'stake' && k.type !== 'BET').map((k) => k.type);
  return {
    bet: Prisma.sql`SUM(CASE WHEN t.type = ${'BET'} THEN t.amount ELSE 0 END)`,
    payout: payoutWhens.length
      ? Prisma.sql`SUM(CASE ${Prisma.join(payoutWhens, ' ')} ELSE 0 END)`
      : Prisma.sql`0::bigint`,
    // 退还本金 / 回滚发生过就算「已退款」。空清单时恒 false(而不是让 `IN ()` 把整条 SQL 炸掉)。
    refunded: stakeNonBet.length
      ? Prisma.sql`bool_or(t.type IN (${Prisma.join(stakeNonBet.map((x) => Prisma.sql`${x}`))}))`
      : Prisma.sql`false`,
    /**
     * 这一局**有没有下文**(派彩 / 退款 / 收回 / 完结锚 / 任何未登记字面值)。
     *
     * 写成 `NOT IN (不算下文的那些)` 而**不是** `IN (算下文的那些)` —— 这是与
     * `pendingRoleOf` 等价的唯一写法:那一层的规则是「**未登记的字面值一律算下文**」,
     * 而 EliteHubz 的完结锚 `COMPLETE` 今天就不在 `PROVIDER_TXN_TYPES` 里。
     * 写成 `IN` 的话它不算下文,那批**已经完结**的局会永远显示「待结算」。
     *
     * `OR t."txRef" ~ …` 是纯层 `closesRound` 的另一半(2026-09-18,T08 · D-286):BetNSettle 的下注行
     * 自己就结清了这一局(钱包强制 `CompleteRound=true`),输局只有这一行、没有任何收尾行 ——
     * 少了这一半,那种局在注单页恒为「待结算」、满阈值变「待结算 · 超时」,而平台悬单表已经不列它。
     * 正则串由 `closingTxRefSqlPattern()` 给,不在这里手写;两侧逐局同值由 `e2e-eh-betnsettle` ⑬ 钉着。
     */
    hasClosing: nonClosing.length
      ? Prisma.sql`bool_or(t.type NOT IN (${Prisma.join(nonClosing.map((x) => Prisma.sql`${x}`))}) OR t."txRef" ~ ${closingTxRefSqlPattern()})`
      : Prisma.sql`bool_or(true)`,
    /**
     * 这一局**有没有下注**(2026-09-15 T04 · 盘点 #15)。与纯层 `foldPendingRounds` 的
     * `betCount > 0` 同一条判据,名单从 `stakeTxnTypes()` 派生(不在 SQL 里写第二份)。
     * 没有它的话,EliteHubz `/wallet`、`/promowin` 这类带局号的纯钱包动作一行下注都没有,
     * 也永远没有下文 → 在注单页**永久「待结算」**、计入总数而永不变黄。
     */
    hasStake: stake.length
      ? Prisma.sql`bool_or(t.type IN (${Prisma.join(stake.map((x) => Prisma.sql`${x}`))}))`
      : Prisma.sql`false`,
    /** 对方下发的预定结算时刻,同一局取最晚 —— 与 `foldPendingRounds` 同一条口径。 */
    settleAt: Prisma.sql`MAX(t."roundSettleTime")`,
    /** 最早那笔下注的时刻:「悬了多久」按它算(先押的那笔卡得最久)。 */
    firstBetAt: Prisma.sql`MIN(CASE WHEN t.type = ${'BET'} THEN t."createdAt" END)`,
  };
}

/**
 * 「这一局还在等下文吗」的 **SQL 版**,与 `pendingRoundsSpec.awaitingSettlement` 是同一条判据。
 *
 * 两侧各写一遍是没办法的事(裸 SQL 聚合算不动 JS 谓词),所以**两个名单都从登记表派生**、
 * 且 `test/adminRoundSpec.test.ts` 拿同一批行形状喂两侧对账。
 *
 * ⚠️ `roundSettleTime` 是 `timestamp`(无时区)列,**必须** `${d}::timestamptz AT TIME ZONE 'UTC'`
 * 再比 —— 裸绑 JS Date 会让 Postgres 按会话时区(生产 UTC+8)渲染再比较,
 * 边界整整偏 8 小时且零报错(与本文件 `createdAt` 那几处同一个坑)。
 */
function pendingExpr(now: Date): Prisma.Sql {
  const silent = payoutOnlyProviders();
  const notWaitingByTime = Prisma.sql`(a.settle_at IS NOT NULL AND a.settle_at > ${now}::timestamptz AT TIME ZONE 'UTC')`;
  // `NOT IN` 而不是 `IN`:未登记的第三家自动落进 explicit,与 `capsOf` 的回落档一致。
  const providerSilent = silent.length
    ? Prisma.sql`(a.provider NOT IN (${Prisma.join(silent.map((x) => Prisma.sql`${x}`))}) OR ${notWaitingByTime})`
    : Prisma.sql`true`;

  // ── 厂牌级覆盖(2026-09-14,PRD `2026-09-14-settlement-signal-per-vendor.md`)──────
  // 聚合商一家网关下十几个厂牌,「输局发不发完结消息」逐家不同:EliteHubz 实测
  // Pragmatic Play 发、JILI / JDB 从不发。按整家判的话,后两家每一笔输局都显示「待结算」。
  //
  // **名单从登记表派生**(`payoutOnlyVendors`),SQL 里不写第二份 —— 与上面 `payoutOnlyProviders`
  // 同一个形状。**厂牌码的切法也不在这里手写**:用与纯层 `ehVendorSegment` 逐字等价的表达式
  // (取第一个下划线之前那段),而那一层已被 `test/providerReconcile.test.ts` 钉着两处同值;
  // 这里再加一条行为守卫把 SQL 与纯层钉在一起(`e2e-rounds-fold` ⑥)。
  //
  // ⚠️ `gameCode` 形如 `eh:JILI_591` —— 先去掉 `供应商前缀:`,再取下划线之前那段。
  // 取不到(老行、没有下划线)时 `split_part` 返回整串,与登记表对不上 → 回落整家档位,
  // 正是纯层 `settlementSignalOf` 在 `vendorCode` 取不到时的同一行为。
  //
  // ⚠️ **`game_code` 可能是 NULL,必须 `COALESCE` 成空串再切**(2026-09-14 探针实测)。
  // 不兜的话 `split_part(NULL,…) IN (…)` 得到的是 **NULL 而不是 false**,
  // `NOT NULL` 还是 NULL,整个 WHERE 条件变成 NULL → 那一行被**静默滤掉**。
  // 后果正是本次最怕的方向:**真悬着的局从待结算里消失,而且没有任何报错**。
  // (库里确实有 `gameCode` 为 NULL 的老行 —— schema 注释写着靠 `betJournalId` 回查。)
  const vendorClauses = Object.keys(PROVIDER_CAPS)
    .map((prov) => ({ prov, vendors: payoutOnlyVendors(prov) }))
    .filter((x) => x.vendors.length > 0)
    .map((x) => Prisma.sql`(a.provider = ${x.prov} AND split_part(split_part(COALESCE(a.game_code, ''), ':', 2), '_', 1) IN (${
      Prisma.join(x.vendors.map((v) => Prisma.sql`${v}`))}))`);

  // 这一局命中了某个「不发完结」的厂牌吗
  const vendorSilent = vendorClauses.length
    ? Prisma.sql`(NOT (${Prisma.join(vendorClauses, ' OR ')}) OR ${notWaitingByTime})`
    : Prisma.sql`true`;

  // `a.has_stake` 排最前:局内一笔下注都没有的「局」不是在等下文,是根本没押过钱(盘点 #15)。
  return Prisma.sql`(a.has_stake AND NOT a.has_closing AND ${providerSilent} AND ${vendorSilent})`;
}

export interface ProviderRoundSqlRow {
  provider: string;
  userId: string;
  gameCode: string | null;
  /** 局号(`roundRef ?? txRef`)。给展示与对单用,**不是**行键。 */
  roundId: string;
  currency: string;
  betCents: bigint;
  payoutCents: bigint;
  refunded: boolean;
  /** 还在等下文吗(见 `pendingExpr`,与 `awaitingSettlement` 同一条判据)。 */
  awaiting: boolean;
  /** 最早那笔下注的时刻;「待结算」超时标黄按它算。只有 BET 行时才有值。 */
  firstBetAt: Date | null;
  createdAt: Date;
  /** 该局 BET 行上的局内明细(供应商传的 `GameRoundInfo`,已归一化存库)。解析走 `roundInfoSpec`。 */
  roundInfo: unknown;
  /** 启动本局时的来源 IP / 端类型。**不是逐注的**,见 `elitehubz/wallet.ts` 里的归属口径。 */
  betIp: string | null;
  betDevice: string | null;
  /** BET 那一笔的凭证 id;`gameCode` 为空的老行靠它回查游戏码。 */
  betJournalId: string | null;
}

export interface ProviderRoundsSqlArgs {
  tenantId: string;
  /** 已解析成 userId 集合的用户筛选;`null` = 不筛。空数组由调用方短路,不要传进来。 */
  userIds?: string[] | null;
  /** 目录类筛选解析出的游戏码集合;`null` = 不筛。 */
  gameCodes?: string[] | null;
  /** 局号精确匹配。 */
  roundId?: string;
  /**
   * **按一局精确定位**(注单号反查出来的锚,拆成 `providerRoundKey` 的四段,T06)。
   * 与 `roundId` 不同:局号跨玩家 / 跨游戏会撞,这里四段一起锁死,只会命中那一局。
   * `gameCode` 为空串时同时匹配库里的 NULL 与空串 —— 键里两者并成同一段 `''`
   * (`providerRoundKey` 的 `gameCode ?? ''`),`scripts/e2e-roundno-admin.ts` ⓓ 两种都喂着。
   */
  round?: { provider: string; userId: string; gameCode: string; roundId: string };
  status?: RoundStatusFilter;
  from?: Date;
  /** 上界(不含)。 */
  to?: Date;
  /**
   * 取前 N 局(**没有 offset**)。两源合并时每源都要从头取 `skip + take` 条
   * (口径见 `fundsListSpec.mergeFetchSize`),所以这里永远从第一条开始。
   */
  take: number;
  /**
   * 判「还在等下文吗」的当前时刻(`pendingExpr` 拿它比对方给的预定结算时刻)。
   * **由调用方传**,不在这里 `new Date()` —— 那样这条 SQL 的产出就不可复现,
   * 也没法喂固定时刻做对账断言。
   */
  now: Date;
  /**
   * 「待结算」久到算超时的阈值(平台级 `pendingRoundHours`)。**由调用方传**,理由同 `now`;
   * 必填 —— 给默认值的话,新调用方忘了传会静默按另一个阈值筛,而列表上的黄标签按真阈值画。
   */
  pendingRoundHours: number;
}

/**
 * 「待结算」久到该有人查了吗 —— 显示层 `adminRoundSpec.pendingOverdue` 的 **SQL 版**。
 * 边界用 `<=` 比 `pendingOverdueCutoff`,与 `pendingOverdue` 的 `>=` 等价(刚好到点算超时)。
 * 没有下注时刻的局不算超时(与 `pendingOverdue(null, …) === false` 同),写成
 * `IS NOT NULL AND …` 是为了让结果恒为布尔 —— 让 NULL 漏进 `NOT (…)` 的话那一局两档都筛不出来。
 */
function overdueExpr(now: Date, pendingRoundHours: number): Prisma.Sql {
  const cutoff = pendingOverdueCutoff(now, pendingRoundHours);
  return Prisma.sql`(a.first_bet_at IS NOT NULL AND a.first_bet_at <= ${cutoff}::timestamptz AT TIME ZONE 'UTC')`;
}

/** 状态筛选 → 聚合后的条件。`ROUND_VOID` 不在这里(三方没有作废态,调用方整源跳过)。 */
function statusCond(status: RoundStatusFilter, now: Date, pendingRoundHours: number): Prisma.Sql {
  const pending = pendingExpr(now);
  const overdue = overdueExpr(now, pendingRoundHours);
  if (status === 'ROUND_REFUNDED') return Prisma.sql`AND a.refunded`;
  // 「待结算」与「待结算 · 超时」**两档互斥**(D-116):筛选项与状态列标签一一对应,
  // 选蓝的只出蓝的、选黄的只出黄的。「待结算」这一档不排除超时的话,选它会连黄的一起出来。
  if (status === 'ROUND_PENDING') return Prisma.sql`AND NOT a.refunded AND ${pending} AND NOT ${overdue}`;
  if (status === 'ROUND_PENDING_OVERDUE') return Prisma.sql`AND NOT a.refunded AND ${pending} AND ${overdue}`;
  if (status === 'ROUND_WIN') return Prisma.sql`AND NOT a.refunded AND a.payout > a.bet`;
  if (status === 'ROUND_DRAW') return Prisma.sql`AND NOT a.refunded AND a.payout = a.bet`;
  // ⚠️ **「输」必须显式排掉「待结算」**:还没到的派彩是 0,`payout < bet` 对两者同时成立。
  // 不排的话筛「已结算 · 输」会照旧捞出一批还没有下文的局 —— 那正是这一档要消灭的那句错话,
  // 只是从状态列挪到了筛选器里,而两处代码单看都对。
  if (status === 'ROUND_LOSE') return Prisma.sql`AND NOT a.refunded AND a.payout < a.bet AND NOT ${pending}`;
  return Prisma.empty;
}

/**
 * 取一页三方局 + 命中总数。
 *
 * 隔离:`tenantId` **必填**并直接写进两段 SQL 的 `WHERE`。裸 SQL 绕得过
 * `tenantScopeGuard`(它扫的是 Prisma 的集合型查询),所以这里靠参数必填 + 守卫单钉。
 */
export async function pageProviderRounds(
  args: ProviderRoundsSqlArgs,
): Promise<{ rows: ProviderRoundSqlRow[]; total: number }> {
  if (!args.tenantId) throw new Error('pageProviderRounds 缺租户作用域');
  const f = foldExprs();
  const tenantId = args.tenantId;

  // 候选局的行级条件。**日期只下推下界**(理由见文件头)。
  const candWhere: Prisma.Sql[] = [Prisma.sql`t."tenantId" = ${tenantId}`];
  if (args.from) candWhere.push(Prisma.sql`t."createdAt" >= ${args.from}::timestamptz AT TIME ZONE 'UTC'`);
  if (args.userIds) candWhere.push(Prisma.sql`t."userId" IN (${Prisma.join(args.userIds)})`);
  if (args.gameCodes) candWhere.push(Prisma.sql`t."gameCode" IN (${Prisma.join(args.gameCodes)})`);
  if (args.roundId) candWhere.push(Prisma.sql`COALESCE(t."roundRef", t."txRef") = ${args.roundId}`);
  if (args.round) {
    candWhere.push(Prisma.sql`t.provider = ${args.round.provider}`);
    candWhere.push(Prisma.sql`t."userId" = ${args.round.userId}`);
    candWhere.push(Prisma.sql`COALESCE(t."gameCode", '') = ${args.round.gameCode}`);
    candWhere.push(Prisma.sql`COALESCE(t."roundRef", t."txRef") = ${args.round.roundId}`);
  }

  const outer: Prisma.Sql[] = [];
  if (args.from) outer.push(Prisma.sql`AND a.last_at >= ${args.from}::timestamptz AT TIME ZONE 'UTC'`);
  if (args.to) outer.push(Prisma.sql`AND a.last_at < ${args.to}::timestamptz AT TIME ZONE 'UTC'`);
  outer.push(statusCond(args.status ?? '', args.now, args.pendingRoundHours));

  // 折叠这一段两处共用(取页 / 补算总数)—— 各写一遍的形态是「页脚说 328 局,翻到底只有 300」。
  const folded = Prisma.sql`
    WITH cand AS (
      SELECT DISTINCT t.provider, t."userId" AS user_id, t."gameCode" AS game_code,
             COALESCE(t."roundRef", t."txRef") AS round_id
      FROM "ProviderTransaction" t
      WHERE ${Prisma.join(candWhere, ' AND ')}
    ),
    a AS (
      SELECT t.provider,
             t."userId" AS user_id,
             t."gameCode" AS game_code,
             COALESCE(t."roundRef", t."txRef") AS round_id,
             MIN(t.currency) AS currency,
             ${f.bet} AS bet,
             ${f.payout} AS payout,
             ${f.refunded} AS refunded,
             MAX(t."createdAt") AS last_at,
             ${f.hasClosing} AS has_closing,
             ${f.hasStake} AS has_stake,
             ${f.settleAt} AS settle_at,
             ${f.firstBetAt} AS first_bet_at,
             MIN(CASE WHEN t.type = ${'BET'} THEN t."journalEntryId" END) AS bet_journal_id,
             -- 局内明细与下注 IP/设备只取 BET 行(PRD 2026-09-13-rounds-richer-fields):
             -- 派彩 / 完结行上也可能有明细,但那是结算后的画面,而这一列问的是「这一注押了什么」。
             -- 同一局多笔下注时取最早那一笔;一局多注的完整清单在抽屉里,列表这一格只放一行。
             -- ⚠️ 本段是 SQL 模板字符串,注释里不许出现反引号 —— 会把模板提前闭合(2026-09-13 撞过)。
             (ARRAY_REMOVE(ARRAY_AGG(CASE WHEN t.type = ${'BET'} THEN t."roundInfo" END ORDER BY t."createdAt"), NULL))[1] AS round_info,
             MIN(CASE WHEN t.type = ${'BET'} THEN t."betIp" END) AS bet_ip,
             MIN(CASE WHEN t.type = ${'BET'} THEN t."betDevice" END) AS bet_device
      FROM "ProviderTransaction" t
      JOIN cand c
        ON c.provider = t.provider
       AND c.user_id = t."userId"
       AND c.game_code IS NOT DISTINCT FROM t."gameCode"
       AND c.round_id = COALESCE(t."roundRef", t."txRef")
      WHERE t."tenantId" = ${tenantId}
      GROUP BY 1, 2, 3, 4
    )`;

  const rows = await prisma.$queryRaw<Array<{
    provider: string; user_id: string; game_code: string | null; round_id: string; currency: string;
    bet: string; payout: string; refunded: boolean; last_at: Date; bet_journal_id: string | null; total: string;
    awaiting: boolean; first_bet_at: Date | null;
    round_info: unknown; bet_ip: string | null; bet_device: string | null;
  }>>(Prisma.sql`
    ${folded}
    SELECT a.provider, a.user_id, a.game_code, a.round_id, a.currency,
           a.bet::text AS bet, a.payout::text AS payout, a.refunded,
           a.last_at, a.bet_journal_id, a.round_info, a.bet_ip, a.bet_device,
           ${pendingExpr(args.now)} AS awaiting,
           a.first_bet_at,
           COUNT(*) OVER()::text AS total
    FROM a
    WHERE true ${Prisma.join(outer, ' ')}
    ORDER BY a.last_at DESC, a.round_id DESC
    LIMIT ${args.take}
  `);

  // `COUNT(*) OVER()` 只在**有行**时才有值 —— 而这里永远从第一条取,
  // 所以"没有行"就是"一局都没有",总数确实是 0(没有 offset 就没有"翻过头"这回事)。
  const total = rows.length ? Number(rows[0].total) : 0;

  return {
    rows: rows.map((r) => ({
      provider: r.provider,
      userId: r.user_id,
      gameCode: r.game_code,
      roundId: r.round_id,
      currency: r.currency,
      betCents: BigInt(r.bet ?? '0'),
      payoutCents: BigInt(r.payout ?? '0'),
      refunded: r.refunded,
      awaiting: r.awaiting,
      firstBetAt: r.first_bet_at,
      createdAt: r.last_at,
      betJournalId: r.bet_journal_id,
      roundInfo: r.round_info,
      betIp: r.bet_ip,
      betDevice: r.bet_device,
    })),
    total,
  };
}
