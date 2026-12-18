import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { checkBetResult } from './betResultSchemas';
import { emitForBackfill } from './analyticsEvents';
import { subscribersFor, type Subscriber } from './promoDispatch';
import { EVENT_TYPES, type EventType } from './eventTypes';
import { fanOutExclusionSql } from './dispatchFanOutSpec';
import { emitProviderRoundSettled } from './providerRoundSettled';
import { sqlSignedAmount, stakeForCommissionCents } from './providerTxnNet';
// 批 1:「当天第几笔」的日界按**租户时区**切,复用同一个 `tzDayStartUtc`(ADR-42)。
import { tenantById, tenantTzOffsetMin } from './tenant';
import { tzDayStartUtc, DEFAULT_TZ_OFFSET_MIN } from './reportWindow';

// L2 补漏 ×2(阶段 1 P5 / #166)。**两个 job 谓词不同,不可合并**(PRD 第六轮 P0:
// 单一 job 补不了 dispatch 丢失,反会重触已成功的旧内联副作用):
//   emit-backfill    源表 → 缺事件行(anti-join:源行 id ↔ payload 关联键)
//   dispatch-backfill 事件行 → 缺投递行(anti-join:eventId×subscriber ↔ EventDispatch)
//
// **水位线语义**:首次运行把游标钉在当下 —— 之前的历史(老事件没有关联键,anti-join
// 会把它们全判成"缺失"而双发)永不扫描。历史深回填是 2a 的显式一次性动作,不是本 job。
// 每轮扫 [游标−重叠, now−宽限],成功后推进游标;重叠 1h 吸收时钟偏移与在途事务,
// anti-join 保证重叠区重扫幂等。
//
// **emit-backfill 同时就是 critical 档的差异告警**:#163 之后 emit 与业务同事务,
// 缺口理论为 0 —— summary.total > 0 即 bug 信号(进 SystemState → 服务状况页)。

// ⚠️ 原生 SQL 时间比较:列是无时区 timestamp(3)(存 UTC),Prisma 把 Date 参数按
// timestamptz 传,直接比较会被会话时区(+8)歪 8 小时(实测)。参数侧一律
// `::timestamptz AT TIME ZONE 'UTC'` 转成裸 UTC,列保持裸比较以吃索引。
const EMIT_CURSOR = 'promo-backfill:emit-cursor';
const DISPATCH_CURSOR = 'promo-backfill:dispatch-cursor';
const OVERLAP_MS = 3_600_000; // 1h
const DEFAULT_GRACE_MS = 300_000; // 5min:避开在途事务(emit 在事务内,提交前对扫描不可见)
const LIMIT_PER_TYPE = 500;

const s = (v: bigint) => v.toString();

async function readCursor(key: string): Promise<Date | null> {
  const row = await prisma.systemState.findUnique({ where: { key } });
  const t = row?.value ? Date.parse(row.value) : NaN;
  return Number.isFinite(t) ? new Date(t) : null;
}
async function writeCursor(key: string, at: Date): Promise<void> {
  await prisma.systemState.upsert({ where: { key }, create: { key, value: at.toISOString() }, update: { value: at.toISOString() } });
}

/** 首次运行:钉游标、不扫描(历史不进补漏域)。返回 null 表示本轮跳过。 */
async function windowFor(key: string, now: Date, graceMs: number): Promise<{ from: Date; to: Date } | null> {
  const to = new Date(now.getTime() - graceMs);
  const cursor = await readCursor(key);
  if (!cursor) { await writeCursor(key, to); return null; }
  if (to <= cursor) return null; // 窗口未前进(宽限期内重跑)
  return { from: new Date(cursor.getTime() - OVERLAP_MS), to };
}

// ── emit-backfill 扫描器(每型一个;谓词 = 源行在窗口内 ∧ 无对应事件)────────

type GapCounts = Partial<Record<EventType, number>>;

async function sweepDepositCredited(w: { from: Date; to: Date }): Promise<number> {
  // depositIndex(v2 必填):**重建**入账时刻的名次 = 这笔之前已入账的笔数 + 1。
  // 不能用「该玩家 CREDITED 总数」—— 补漏跑在事后,那样会算成今天的名次(P0-3 的形态)。
  // 相关子查询 + (creditedAt, id) 排序:creditedAt 相同时用 id 做确定性 tiebreak。
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; userId: string; creditedUsdCents: bigint; method: string; network: string | null; requestedCurrency: string; creditedAt: Date; depositIndex: number }>>`
    SELECT o.id, o."tenantId", o."userId", o."creditedUsdCents", o.method::text AS method, o.network, o."requestedCurrency", o."creditedAt",
      (SELECT COUNT(*) FROM "DepositOrder" p
        WHERE p."tenantId" = o."tenantId" AND p."userId" = o."userId" AND p.status = 'CREDITED'
          AND (p."creditedAt", p.id) < (o."creditedAt", o.id))::int + 1 AS "depositIndex"
    FROM "DepositOrder" o
    WHERE o.status = 'CREDITED' AND o."creditedAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND o."creditedAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = o."tenantId" AND e.type = 'deposit.credited' AND e.payload->>'orderId' = o.id)
    ORDER BY o."creditedAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  // **`depositIndexToday` 在 JS 里重建,不在上面那条 SQL 里**(批 1)。
  // 理由是日界:它按**租户时区**切,而上面那条查询一次跨多个租户 —— 在 SQL 里做就得
  // join 出每个租户的 `config` jsonb、再在 SQL 里做一次日界算术,于是全站第三份日界实现
  // (ADR-42 那条债正是「三套日界并存、互不一致、没有任何东西会报错」)。
  // 这里改成复用**同一个** `tzDayStartUtc`,每行一次带租户作用域的 count。
  // 代价是每行多一次往返,而补漏一轮上限 `LIMIT_PER_TYPE` 行、且本来就不在热路径上。
  const tzCache = new Map<string, number>();
  const offsetFor = async (tenantId: string): Promise<number> => {
    const hit = tzCache.get(tenantId);
    if (hit !== undefined) return hit;
    const t = await tenantById(tenantId);
    const off = t ? tenantTzOffsetMin(t) : DEFAULT_TZ_OFFSET_MIN;
    tzCache.set(tenantId, off);
    return off;
  };
  for (const o of rows) {
    // 「那一天」按**这笔的入账时刻**算,不是按今天 —— 按今天算就是 #171 的原样复发
    // (补漏一笔三天前的充值,算出来的是今天的名次)。
    const dayStart = tzDayStartUtc(o.creditedAt, await offsetFor(o.tenantId));
    const priorToday = await prisma.depositOrder.count({
      where: {
        tenantId: o.tenantId, userId: o.userId, status: 'CREDITED',
        // 与终身名次那一半同一个 tiebreak 口径:`(creditedAt, id) <` 严格在本笔之前。
        // 只写 `lt: o.creditedAt` 会在同一毫秒的两笔上双双算出同一个名次。
        creditedAt: { gte: dayStart, lte: o.creditedAt },
        NOT: { id: o.id },
      },
    });
    await emitForBackfill(prisma, {
      tenantId: o.tenantId, userId: o.userId, type: 'deposit.credited', occurredAt: o.creditedAt,
      // `currency`(批 3)**补漏也要带上**:不带的话,补漏回来的那批充值对
      // 「限 USDT 充值」这类活动天然判不满足 —— 而它们与实时入账的充值是同一批钱,
      // 表现是「同样两笔充值,晚到的那笔拿不到活动」,零报错。源就在同一张表上。
      // `depositIndexToday`(批 1)**补漏也要带上**:不带的话,补漏回来的那批充值对
      // 「每日首存加赠」天然判不满足 —— 而它们与实时入账的充值是同一批钱,
      // 表现是「同样两笔充值,晚到的那笔拿不到加赠」,零报错(与 `currency` 同一条)。
      payload: { usdCents: s(o.creditedUsdCents), method: o.method === 'FIAT' ? 'fiat' : 'crypto', network: o.network, orderId: o.id, depositIndex: o.depositIndex, depositIndexToday: priorToday + 1, currency: o.requestedCurrency, backfill: true },
    });
  }
  return rows.length;
}

/** 补漏读的是**存量** GameRound。这里既不抛也不跳,而是**计数** —— 三条 emit 路径里
 *  只有这一条面对的是「数据年龄」而非「代码错」(口径表见 `betResultSchemas.ts` 文件头):
 *  抛 = 补漏作业被一条老行永久卡死;跳 = 那一局不进事件流,投注类活动**静默少发**
 *  (PRD 第二轮审查踩过的同一个坑)。所以照发,把不合规条数抬到汇总里让人看见。 */
async function sweepBetSettledInhouse(w: { from: Date; to: Date }): Promise<{ n: number; legacy: number }> {
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; userId: string; game: string; currency: string; betAmount: bigint; payoutAmount: bigint; result: unknown; createdAt: Date }>>`
    SELECT g.id, g."tenantId", g."userId", g.game, g.currency, g."betAmount", g."payoutAmount", g.result, g."createdAt"
    FROM "GameRound" g
    WHERE g."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND g."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = g."tenantId" AND e.type = 'bet.settled' AND e.payload->>'roundId' = g.id)
    ORDER BY g."createdAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  let legacy = 0;
  for (const g of rows) {
    const r = (g.result ?? {}) as Record<string, unknown>;
    // win/multiplier 优先取局结果快照;缺失时按派彩推导(近似,补漏行仅埋点口径)
    const win = typeof r.win === 'boolean' ? r.win : g.payoutAmount > 0n;
    const multiplier = typeof r.multiplier === 'number' ? r.multiplier
      : (g.betAmount > 0n ? Number(g.payoutAmount) / Number(g.betAmount) : 0);
    if (!checkBetResult(g.game, g.result ?? null).ok) legacy++;
    await emitForBackfill(prisma, {
      tenantId: g.tenantId, userId: g.userId, type: 'bet.settled', occurredAt: g.createdAt,
      payload: {
        game: g.game, kind: 'inhouse', currency: g.currency, betCents: s(g.betAmount), payoutCents: s(g.payoutAmount),
        win, multiplier, result: (g.result ?? null) as Prisma.InputJsonValue, roundId: g.id, backfill: true,
      },
    });
  }
  return { n: rows.length, legacy };
}

async function sweepBetPlaced(w: { from: Date; to: Date }): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; userId: string; gameCode: string | null; txRef: string; roundRef: string | null; amount: bigint; currency: string; createdAt: Date }>>`
    SELECT t.id, t."tenantId", t."userId", t."gameCode", t."txRef", t."roundRef", t.amount, t.currency, t."createdAt"
    FROM "ProviderTransaction" t
    WHERE t.type = 'BET' AND t."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND t."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = t."tenantId" AND e.type = 'bet.placed' AND e.payload->>'txRef' = t."txRef")
    ORDER BY t."createdAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  for (const t of rows) {
    await emitForBackfill(prisma, {
      tenantId: t.tenantId, userId: t.userId, type: 'bet.placed', occurredAt: t.createdAt,
      payload: { kind: 'provider', game: t.gameCode ?? '', txRef: t.txRef, roundRef: t.roundRef, betCents: s(t.amount), currency: t.currency, backfill: true },
    });
  }
  return rows.length;
}

async function sweepRoundSettled(w: { from: Date; to: Date }): Promise<number> {
  // 每个带 roundRef 的 WIN 行对应一条 round.settled(#164 契约);扫描仍用裸 SQL 找出
  // 「有 WIN 行、没有对应事件」的候选(anti-join 天然贵,SQL 层做过滤划算)。
  // **2026-09-15,T06:聚合与发射改调统一出口**——此前这里自己拼 payload、自己聚合,
  // 与实时路径的锚构造分叉是盘点 #1 的根(补漏发的返佣与实时发的按不同锚各算一次)。
  // 现在只用裸 SQL 找到「provider/tenantId/userId/gameCode/roundRef」这组候选键,
  // 聚合与锚交给 `emitProviderRoundSettled` 统一算。
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; userId: string; provider: string | null; txRef: string; roundRef: string; createdAt: Date; game: string | null }>>`
    SELECT t.id, t."tenantId", t."userId", t.provider, t."txRef", t."roundRef", t."createdAt",
      (SELECT b."gameCode" FROM "ProviderTransaction" b
        WHERE b."tenantId" = t."tenantId" AND b."userId" = t."userId" AND b.provider = t.provider AND b."roundRef" = t."roundRef" AND b.type = 'BET' AND b."gameCode" IS NOT NULL LIMIT 1) AS game
    FROM "ProviderTransaction" t
    WHERE t.type = 'WIN' AND t."roundRef" IS NOT NULL AND t."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND t."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = t."tenantId" AND e.type = 'round.settled' AND e.payload->>'txRef' = t."txRef")
    ORDER BY t."createdAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  for (const t of rows) {
    // `provider` 与 `game` 理论上不该缺(WIN 行必带 `provider`;`game` 取不到时同局一定
    // 也没有可用的 BET 行,聚合会算出 0——不是新问题,补漏此前的行为一样)。缺 `provider`
    // 的存量行(已退役 PP)交给上面 emit-backfill 的通用逻辑,这里不特殊处理、原样跳过。
    if (!t.provider || !t.game) continue;
    await emitProviderRoundSettled(prisma, {
      provider: t.provider, tenantId: t.tenantId, userId: t.userId,
      gameCode: t.game, rawRoundRef: t.roundRef, txRef: t.txRef,
      source: 'backfill', occurredAt: t.createdAt,
    });
  }
  return rows.length;
}

async function sweepLotterySettled(w: { from: Date; to: Date }): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; lotteryCode: string; betCount: number; betCents: bigint; payoutCents: bigint; settledAt: Date }>>`
    SELECT d.id, d."tenantId", d."lotteryCode", d."betCount", d."betCents", d."payoutCents", d."settledAt"
    FROM "LotteryDraw" d
    WHERE d.status = 'SETTLED' AND d."settledAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND d."settledAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = d."tenantId" AND e.type = 'lottery.settled' AND e.payload->>'drawId' = d.id)
    ORDER BY d."settledAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  for (const d of rows) {
    await emitForBackfill(prisma, {
      tenantId: d.tenantId, userId: null, type: 'lottery.settled', occurredAt: d.settledAt,
      payload: { lotteryCode: d.lotteryCode, drawId: d.id, betCount: d.betCount, betCents: s(d.betCents), payoutCents: s(d.payoutCents), backfill: true },
    });
  }
  return rows.length;
}

// ── 触发面升档的三个补漏扫描器(2026-09-19,积木台批 4 · PRD §3.3A)──────────
//
// **这三型的 emit 都在 post-commit 且 `.catch` 吞** —— 那是有意的,且不许改:
// 埋点绝不能挡住注册 / 登录 / 绑定地址。代价是发射可丢,而「可丢」在 telemetry 档
// 无所谓、在 trigger 档不行(挂在上面的是发钱逻辑)。补漏就是把这一半补回来:
// **先有补漏,才允许翻 tier**(顺序反过来就是在可丢的地基上盖发钱逻辑)。
//
// 三型的 anti-join **精度不一样**,别照抄:
//   · `user.registered` / `wallet.bound` —— **逐行精确**,源行与事件之间有关联键
//     (注册用 `AnalyticsEvent.userId`,绑定用 `payload->>'addressId'`);
//   · `user.login`      —— **按天**。`LoginEvent` 行与事件之间**没有**关联键
//     (实时 emit 拿不到那一行的 id,而把两者绑起来就意味着 emit 要等 recordLogin,
//     那会让一个 best-effort 的提醒机制挡住登录埋点)。所以补的是
//     「他这一天登录过而一条事件都没有」,不是「每一次登录都补一条」。
//     唯一挂在这一型上的发钱语义是**当日首次登录**,按天足够;而幂等键里带日期,
//     所以就算同一天补了两条也只会发一笔(`keys.promo(ruleId, login:{userId}:{dateKey})`)。

async function sweepUserRegistered(w: { from: Date; to: Date }): Promise<number> {
  // **只补玩家**(`role = 'PLAYER'`)。后台操作员在同一张表里,给他们补一条注册事件
  // 会让「注册送体验金」对着一个运营账号发钱 —— 而那条路径上没有任何别的闸看角色。
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; referred: boolean; createdAt: Date }>>`
    SELECT u.id, u."tenantId", (u."referredById" IS NOT NULL) AS referred, u."createdAt"
    FROM "User" u
    WHERE u.role::text = 'PLAYER'
      AND u."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND u."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = u."tenantId" AND e.type = 'user.registered' AND e."userId" = u.id)
    ORDER BY u."createdAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  for (const u of rows) {
    // ⚠️ **`referredVia` 补不出来**(它回答的是「归属来自推广码还是来源回落」,
    // 只有那一次请求知道)。它是 optional,缺了消费方按「code」理解 —— 而补漏出来的
    // 这条事件**不该**被当成「回落在跑」的证据,所以宁可缺席也不猜一个值填进去。
    await emitForBackfill(prisma, {
      tenantId: u.tenantId, userId: u.id, type: 'user.registered', occurredAt: u.createdAt,
      payload: { referred: u.referred, backfill: true },
    });
  }
  return rows.length;
}

async function sweepWalletBound(w: { from: Date; to: Date }): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; userId: string; family: string; createdAt: Date }>>`
    SELECT a.id, a."tenantId", a."userId", a.family, a."createdAt"
    FROM "WithdrawalAddress" a
    WHERE a."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND a."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = a."tenantId" AND e.type = 'wallet.bound' AND e.payload->>'addressId' = a.id)
    ORDER BY a."createdAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  let n = 0;
  for (const a of rows) {
    // `family` 在库里是 String 列;认不出的值**跳过而不是猜**(payload 的 zod 是
    // `.strict()` 的枚举,猜错会让整轮补漏抛在一行坏数据上)。今天只有 EVM / TRON。
    if (a.family !== 'EVM' && a.family !== 'TRON') continue;
    await emitForBackfill(prisma, {
      tenantId: a.tenantId, userId: a.userId, type: 'wallet.bound', occurredAt: a.createdAt,
      payload: { addressId: a.id, family: a.family, backfill: true },
    });
    n += 1;
  }
  return n;
}

/** 与源行「几乎同时」的那条事件算作它自己的 —— SQL 预筛用的宽限。
 *  实时路径上 `LoginEvent` 行与 `user.login` 事件写在同一个请求里,相差毫秒级。 */
const LOGIN_NEAR_MS = 120_000; // 2 分钟

async function sweepUserLogin(w: { from: Date; to: Date }): Promise<number> {
  // **两段式**:SQL 先按「这一行附近有没有事件」粗筛(稳态下这一条就排掉几乎所有行),
  // 再在 JS 里按**租户本地日**做精确判定 —— 日界只有 `tzDayStartUtc` 这一份实现
  // (ADR-42 那条债正是「三套日界并存、互不一致、没有任何东西会报错」)。
  //
  // ⚠️ 粗筛**会漏一种**:两次登录相差 2 分钟以内、恰好跨过租户的零点、而后一次的
  // emit 失败 —— 那一行会被前一次的事件挡掉,当天的「首次登录送」补不上。
  // 明写接受:换来的是稳态下每轮零次逐行查询。
  const rows = await prisma.$queryRaw<Array<{ id: string; tenantId: string; userId: string; createdAt: Date }>>`
    SELECT l.id, l."tenantId", l."userId", l."createdAt"
    FROM "LoginEvent" l
    WHERE l.baseline = false
      AND l."createdAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND l."createdAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
      AND NOT EXISTS (
        SELECT 1 FROM "AnalyticsEvent" e
        WHERE e."tenantId" = l."tenantId" AND e.type = 'user.login' AND e."userId" = l."userId"
          AND e."occurredAt" >= l."createdAt" - ${`${LOGIN_NEAR_MS} milliseconds`}::interval
          AND e."occurredAt" <= l."createdAt" + ${`${LOGIN_NEAR_MS} milliseconds`}::interval)
    ORDER BY l."createdAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
  if (rows.length === 0) return 0;

  const tzCache = new Map<string, number>();
  const offsetFor = async (tenantId: string): Promise<number> => {
    const hit = tzCache.get(tenantId);
    if (hit !== undefined) return hit;
    const t = await tenantById(tenantId);
    const off = t ? tenantTzOffsetMin(t) : DEFAULT_TZ_OFFSET_MIN;
    tzCache.set(tenantId, off);
    return off;
  };

  // 同一 (租户, 玩家, 本地日) 只补**最早那一行**。行是按时间升序取的,所以第一次见到
  // 就是最早的那一条 —— 补多条会让同一天出现两条登录事件,而「当日首次登录」这件事
  // 只有一条是真的(幂等键会把第二笔发放吃掉,但事件表里那条假的会一直在)。
  const done = new Set<string>();
  let n = 0;
  for (const l of rows) {
    const off = await offsetFor(l.tenantId);
    const dayStart = tzDayStartUtc(l.createdAt, off);
    const key = `${l.tenantId}|${l.userId}|${dayStart.getTime()}`;
    if (done.has(key)) continue;
    done.add(key);
    const existing = await prisma.analyticsEvent.count({
      where: {
        tenantId: l.tenantId, userId: l.userId, type: 'user.login',
        occurredAt: { gte: dayStart, lt: new Date(dayStart.getTime() + 86_400_000) },
      },
    });
    if (existing > 0) continue;
    await emitForBackfill(prisma, {
      tenantId: l.tenantId, userId: l.userId, type: 'user.login', occurredAt: l.createdAt,
      // **`twoFactor` 补不出来**(那一行不记登录走没走两步验证),按 false 落。
      // 它是必填字段,所以不能缺;落 false 的方向是收紧 ——
      // 配了「两步验证登录才送」的活动对补漏回来的这条不发。
      payload: { twoFactor: false, backfill: true },
    });
    n += 1;
  }
  return n;
}

export interface EmitBackfillSummary {
  skipped: boolean; gaps: GapCounts; total: number;
  /** 补漏时遇到的**结果字段不符字典**的存量局数。>0 不是故障,是「有多少老局的结果形状
   *  与今天的字典对不上」的可见计数 —— 没有它,这类漂移在补漏路径上完全无声。 */
  legacyResultRows: number;
}

/** emit-backfill:五个触发底座 type 的源表↔事件差异修复。total>0 = 差异告警。 */
export async function emitBackfillSweep(now = new Date(), graceMs = DEFAULT_GRACE_MS): Promise<EmitBackfillSummary> {
  const w = await windowFor(EMIT_CURSOR, now, graceMs);
  if (!w) return { skipped: true, gaps: {}, total: 0, legacyResultRows: 0 };
  const gaps: GapCounts = {};
  gaps['deposit.credited'] = await sweepDepositCredited(w);
  const bs = await sweepBetSettledInhouse(w);
  gaps['bet.settled'] = bs.n;
  gaps['bet.placed'] = await sweepBetPlaced(w);
  gaps['round.settled'] = await sweepRoundSettled(w);
  gaps['lottery.settled'] = await sweepLotterySettled(w);
  // 触发面升档的三型(批 4)。`user.registered` 排在 `user.login` 前面**不是随意的**:
  // 注册基线行由 `LoginEvent.baseline` 标着、根本不进登录那一支,两者互不影响;
  // 但按「先有人、再有他的行为」的顺序扫,排查时读日志更顺。
  gaps['user.registered'] = await sweepUserRegistered(w);
  gaps['user.login'] = await sweepUserLogin(w);
  gaps['wallet.bound'] = await sweepWalletBound(w);
  await writeCursor(EMIT_CURSOR, w.to);
  const total = Object.values(gaps).reduce((a, b) => a + (b ?? 0), 0);
  return { skipped: false, gaps, total, legacyResultRows: bs.legacy };
}

export interface DispatchBackfillSummary { skipped: boolean; restored: number }

/** dispatch-backfill:窗口内已注册订阅者的缺投递行修复(createMany skipDuplicates)。
 *
 *  **「该不该有投递行」与写入端同一个判定**(PRD 2026-09-17 §3.2):声明不收彩票逐注事件的订阅者,
 *  那些事件本来就不写投递行 —— 补漏不许把它们当成「漏投」补回来。排除必须**在 SQL 里**做
 *  (`fanOutExclusionSql`):这里每个(类型 × 订阅者)每轮只取 `LIMIT_PER_TYPE` 行、游标照样前进,
 *  查出来再在内存里过滤的话,大期次的彩票逐注事件会永久占满名额,真正漏投的事件被挤掉、补不回来。 */
export async function dispatchBackfillSweep(
  now = new Date(), graceMs = DEFAULT_GRACE_MS,
  subsOf: (t: EventType) => Subscriber[] = subscribersFor,
): Promise<DispatchBackfillSummary> {
  const w = await windowFor(DISPATCH_CURSOR, now, graceMs);
  if (!w) return { skipped: true, restored: 0 };
  let restored = 0;
  for (const type of Object.keys(EVENT_TYPES) as EventType[]) {
    for (const sub of subsOf(type)) {
      const missing = await prisma.$queryRaw<Array<{ id: string; tenantId: string }>>`
        SELECT e.id, e."tenantId" FROM "AnalyticsEvent" e
        WHERE e.type = ${type} AND e."occurredAt" >= ${w.from}::timestamptz AT TIME ZONE 'UTC' AND e."occurredAt" < ${w.to}::timestamptz AT TIME ZONE 'UTC'
          AND NOT EXISTS (SELECT 1 FROM "EventDispatch" d WHERE d."eventId" = e.id AND d.subscriber = ${sub.name})${fanOutExclusionSql(sub)}
        ORDER BY e."occurredAt" ASC LIMIT ${LIMIT_PER_TYPE}`;
      if (missing.length) {
        const r = await prisma.eventDispatch.createMany({
          data: missing.map((e) => ({ tenantId: e.tenantId, eventId: e.id, subscriber: sub.name })),
          skipDuplicates: true,
        });
        restored += r.count;
      }
    }
  }
  await writeCursor(DISPATCH_CURSOR, w.to);
  return { skipped: false, restored };
}

/** P6b 新订阅者显式深回填:从 from 起为该订阅者补 pending 行(不受游标窗口限制)。
 *  接线切换用:先 register → backfillSubscriberFrom(切换起点)→ 停旧直调。
 *
 *  ── **`promo-executor` 的 `from` 必须 ≥ 该租户的切换时刻**(审查 P1-10)──────────
 *  它订阅 `deposit.credited`。若 `from` 早于切换点,会把**切换前每一条已被旧路径付过的
 *  充值**都补成 pending → 逐条喂进执行器 = 一次确定性的批量重放。
 *  两道纵深挡住它,但**别依赖它们来抵消一个错误的 `from`**:
 *    ① 执行器 per-tenant 开关闸:未切换租户的事件 → `usePromoRulesV2` false → 一分不发;
 *    ② **组级幂等**(P0-1 修复):切换租户里已付过的单,执行器查到本单已有奖金 → 跳过。
 *  正确操作仍是:promo-executor 的回填起点取切换时刻,不取更早 —— 见 operations.md runbook。
 *
 *  深回填同样按订阅者声明**在 SQL 里**排除彩票逐注事件(`fanOutExclusionSql`,与补漏同一个片段):
 *  这里不限行数,漏掉的形态是「照 runbook 给返水重做一次深回填,几十万行彩票逐注投递行原样回来」。 */
export async function backfillSubscriberFrom(sub: Subscriber, from: Date, to = new Date()): Promise<number> {
  let total = 0;
  for (const type of sub.events) {
    const missing = await prisma.$queryRaw<Array<{ id: string; tenantId: string }>>`
      SELECT e.id, e."tenantId" FROM "AnalyticsEvent" e
      WHERE e.type = ${type} AND e."occurredAt" >= ${from}::timestamptz AT TIME ZONE 'UTC' AND e."occurredAt" < ${to}::timestamptz AT TIME ZONE 'UTC'
        AND NOT EXISTS (SELECT 1 FROM "EventDispatch" d WHERE d."eventId" = e.id AND d.subscriber = ${sub.name})${fanOutExclusionSql(sub)}
      ORDER BY e."occurredAt" ASC`;
    if (!missing.length) continue;
    const r = await prisma.eventDispatch.createMany({
      data: missing.map((e) => ({ tenantId: e.tenantId, eventId: e.id, subscriber: sub.name })),
      skipDuplicates: true,
    });
    total += r.count;
  }
  return total;
}
