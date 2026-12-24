import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Prisma, Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { decryptSecret } from './secretBox';
import { ACCOUNT_CURRENCY } from './money';
import { getUserBalance } from './ledger';
import {
  clampLimit, isoUtc, usdAmount, buildBalance,
  depositStatusLabel, withdrawalStatusLabel,
  parseFilters, encodeCursor, decodeCursor, buildCapabilities,
  depositStatusWhere, withdrawalStatusWhere,
  bonusStatusLabel, bonusStatusWhere, rebateStatusLabel, campaignStatusLabel, checkinTodayClaimed, REFERRAL_PERIOD,
  SUPPORT_LIST_TYPES, unsupportedFilterDim,
  type SupportFilters,
  type SupportBalance, type SupportDepositRow, type SupportWithdrawalRow,
  type SupportBonusRow, type SupportRebateRow, type SupportReferralRow,
  type SupportVip, type SupportCheckin, type SupportCampaignRow,
  type SupportListType, type SupportObjectType, type SupportQueryType,
} from './supportDataShape';
import { tenantTzOffsetMin } from './tenant';
import { rebateDateKey } from './rebate';
import { referralRateConfig, hadLegacyReferralRates } from './referralConfig';
import { vipCenterView } from './vipView';
import { getCheckinStatus } from './checkin';
import { listPlayerPromotions } from './promoPlayer';
import { cursorOf, queryOrders, sliceWithMore, timeAndCursorWhere, type SupportListBody } from './betRecords';

/**
 * AI 客服业务数据接口 —— **我方是被调用方**(PRD `docs/prd/2026-08-10-support-data-api.md`)。
 *
 * ai-support 带签名来查玩家的余额/充值/提现/投注,查到的真实数据进它的模型上下文,
 * AI 据此回答「我那笔提现到哪了」这类问题。协议由对方定义并已冻结。
 *
 * ── 这个文件永远只读 ────────────────────────────────────────────────────────
 * 每个分支都只有 findMany / findFirst / aggregate / groupBy。**不许出现任何写操作** ——
 * `test/supportDataApi.test.ts` 有源码守卫钉住(出现 create/update/delete/postJournal 即红)。
 * 理由不是洁癖:这是我方开给外部的、能读任意玩家资金数据的入口,
 * 一旦它同时能写,一把泄露的密钥就从"看到数据"升级成"改动资金"。
 */

/** 协议版本。目前恒 1;不等于 1 直接 400,不做兼容猜测。 */
export const PROTOCOL_VERSION = 1;

/** 签名时间窗 ±5 分钟。只读端点不做 nonce 去重 —— 重放一次只是多读一次自己的数据。 */
export const SIGNATURE_WINDOW_MS = 5 * 60_000;

/**
 * 限流阈值 —— **由对方声明的容量推导,改之前先回去看他们的接入清单 §3.5**。
 *
 * **峰值 = 对方的每分钟消息数上限 × 单条消息最多触发的查询次数。** 两个因子任一变化,
 * 这里就要跟着变 —— 对方 2026-08-12 回执里也把这条写成了双方的约定。
 *
 * | 维度 | 对方消息上限 | × 单条最多查询 | 峰值 | 我方阈值(×1.5) |
 * |---|---|---|---|---|
 * | 租户 | 60/分钟 (`messageTenant`) | 6 | 360 | **540** |
 * | 玩家 | 30/分钟 (`messageUser`)   | 6 | 180 | **270** |
 *
 * 勘误(2026-08-12):原文写「单条消息最多 4 次查询 → 租户峰值 240、玩家峰值 40」。
 * 前者是对方**支持按条件查之前**的口径 —— 参数化之后同一类可以被不同条件查多次,
 * 上限提到了 6;后者更是从头就错,对方按玩家的消息上限一直是 30 不是 10。
 * 两个数都偏小,而偏小的后果是**高峰期我方返 429 → AI 对账户类问题一律说「查不到」**,
 * 且只在高峰出现 —— 表现为「AI 时好时坏」,是最难排查的一类。
 *
 * 按玩家那层是纵深防御:密钥若泄露,针对单个玩家的高频扒取会先撞到它,
 * 而不是等撞到租户级那道。
 */
export const TENANT_RATE_PER_MIN = 540;
export const USER_RATE_PER_MIN = 270;

/**
 * 对方的真实峰值,守卫用它反推我方阈值是否够(见 test/supportDataApi.test.ts)。
 *
 * **这两个数不是我方拍的,是从对方代码里数出来的**:
 * `src/lib/config/rateLimits.ts` 的 `messageTenant` / `messageUser`,
 * 乘以 `src/lib/ai/engine.ts` 的 `MAX_DATA_CALLS`。对方改了要通知我方,反之亦然。
 */
export const UPSTREAM_PEAK_PER_MIN = { tenant: 360, user: 180 } as const;

/**
 * 支持的查询类型。**类型清单的事实源在纯层**(`SUPPORT_LIST_TYPES` + 单对象三类),
 * 不在这里手抄第二份 —— 手抄的形态是「纯层声明了 `rebates`,这里没加,
 * 于是能力声明说支持、真请求过来直接 400」,两边后台都看着正常。
 */
export type SupportDataType = 'ping' | SupportQueryType;

const OBJECT_TYPES: readonly SupportObjectType[] = ['balance', 'vip', 'checkin'];
const TYPES: readonly SupportDataType[] = ['ping', ...OBJECT_TYPES, ...SUPPORT_LIST_TYPES];

/** 列表类响应体(定义在 `./betRecords.ts`,这里照旧对外给)。 */
export type { SupportListBody };

export interface SupportDataRequest {
  v: number;
  type: SupportDataType;
  userId?: string;
  limit?: number;
  /** 档三:筛选与翻页。旧请求不带它,行为与改动前逐字节一致。 */
  filters?: SupportFilters;
}

/** 失败分类 —— 路由据此选 HTTP 码,`reason` 只进审计不进响应体。 */
export type DataApiDenial =
  | 'bad_request'      // 400:请求体不合法
  | 'not_configured'   // 403:租户没配密钥(**不是 404** —— 见下方注释)
  | 'bad_signature'    // 403:验签失败
  | 'tenant_inactive'  // 403:租户被暂停
  | 'user_not_found';  // 404:协议里 404 专指"查无此人"

// ── 配置 ────────────────────────────────────────────────────────────────────

/**
 * 数据接口的密钥挂在档一的配置块下(`Tenant.config.supportIntegration.dataApi`)。
 * **密钥即总开关**:有密钥 = 开,删密钥 = 整块关。
 *
 * 刻意**不做我方的分类开关**:ai-support 侧的租户配置里已经有四类查询各自的开关
 * (关掉就不给 AI 注册那个工具)。我方再做一份 = 同一件事两处控制,
 * 漂移形态是「我方关余额、对方开着 → 工具照常注册 → 我方 403 → AI 每次答查不到
 * 且错误计数狂涨,而两边后台都显示已配置正常」。分类粒度归注册工具的那一侧。
 */
export function dataApiSecret(tenant: Tenant | null): string | null {
  const cfg = tenant?.config as Record<string, unknown> | null;
  const si = cfg?.supportIntegration as Record<string, unknown> | undefined;
  const da = si?.dataApi as Record<string, unknown> | undefined;
  const enc = typeof da?.secretEncrypted === 'string' ? da.secretEncrypted.trim() : '';
  if (!enc) return null;
  const plain = decryptSecret(enc);
  return plain || null;
}

export function isDataApiConfigured(tenant: Tenant | null): boolean {
  return dataApiSecret(tenant) !== null;
}

/** 配置面用的视图 —— **不含密钥**,只报配没配。 */
export function dataApiConfigView(tenant: Tenant | null): { secretConfigured: boolean } {
  const cfg = tenant?.config as Record<string, unknown> | null;
  const si = cfg?.supportIntegration as Record<string, unknown> | undefined;
  const da = si?.dataApi as Record<string, unknown> | undefined;
  const enc = typeof da?.secretEncrypted === 'string' ? da.secretEncrypted.trim() : '';
  return { secretConfigured: enc.length > 0 };
}

/**
 * 写入数据接口配置。与 `applySupportConfigPatch` 同一形态与同一纪律:
 * 空串 = 保持原值(表单每次都会带一个空密码框),清空要显式 `clearSecret`。
 */
export function applyDataApiPatch(
  cfg: Record<string, unknown>,
  patch: { secret?: string; clearSecret?: boolean },
  encrypt: (plain: string) => string,
): void {
  const si = { ...((cfg.supportIntegration as Record<string, unknown> | undefined) ?? {}) };
  const cur = { ...((si.dataApi as Record<string, unknown> | undefined) ?? {}) };
  if (patch.clearSecret) {
    cur.secretEncrypted = '';
  } else if (patch.secret !== undefined && patch.secret.trim()) {
    cur.secretEncrypted = encrypt(patch.secret.trim());
  }
  si.dataApi = cur;
  cfg.supportIntegration = si;
}

// ── 验签 ────────────────────────────────────────────────────────────────────

/**
 * 解析对方的签名头:`X-AiSupport-Signature: t=<ms>,v1=<hex>`。
 *
 * **必须容忍未知段**:换钥灰度期对方会同时带 `v1prev=`,将来还可能加别的段。
 * 因为多一段就 400 的话,对方一换钥我方整条链路直接断,而两边日志都只显示"400"。
 */
export function parseSignatureHeader(raw: string | null): { t: number; sigs: string[] } | null {
  if (!raw) return null;
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  let t = NaN;
  const sigs: string[] = [];
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq <= 0) continue;
    const k = p.slice(0, eq).trim();
    const v = p.slice(eq + 1).trim();
    if (k === 't') t = Number(v);
    else if (k === 'v1' || k === 'v1prev') sigs.push(v);
    // 其余段一律忽略(不是错误)
  }
  if (!Number.isFinite(t) || sigs.length === 0) return null;
  return { t, sigs };
}

function hexEq(a: string, b: string): boolean {
  // 长度不等时 timingSafeEqual 会抛,先挡掉;长度本身不是秘密。
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

/**
 * 验签。签的是 `${t}.${rawBody}` —— **rawBody 必须是原文字节**,
 * 路由层要先 `req.text()` 再自行 JSON.parse,绝不能 parse 后 re-stringify
 * (键序或空白一变签名就废,cryptogame 那条纪律原样适用)。
 *
 * 灰度期对方双签,**任一段验通即放行**:这样运营在 24h 窗口内任何时刻把新密钥
 * 填进来都不会中断服务。
 */
export function verifySignature(args: {
  header: string | null;
  rawBody: string;
  secret: string;
  now: number;
}): boolean {
  const parsed = parseSignatureHeader(args.header);
  if (!parsed) return false;
  if (Math.abs(args.now - parsed.t) > SIGNATURE_WINDOW_MS) return false;
  const expected = createHmac('sha256', args.secret).update(`${parsed.t}.${args.rawBody}`).digest('hex');
  return parsed.sigs.some((s) => hexEq(s, expected));
}

/**
 * 请求体解析。**宽松模式**(不 strict):body 已被签名鉴权,对方将来在 v1 里加可选字段
 * 时我方不该炸 —— 协议白名单管的是我方响应,不是对方请求。
 */
export function parseRequest(raw: unknown): SupportDataRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  if (o.v !== PROTOCOL_VERSION) return null;
  const type = o.type;
  if (typeof type !== 'string' || !TYPES.includes(type as SupportDataType)) return null;
  const t = type as SupportDataType;
  // ping 不带 userId(连通性探测无用户语义);其余四类必带。
  if (t !== 'ping') {
    const uid = typeof o.userId === 'string' ? o.userId.trim() : '';
    if (!uid) return null;
    return { v: PROTOCOL_VERSION, type: t, userId: uid, limit: clampLimit(o.limit), filters: parseFilters(o.filters) };
  }
  return { v: PROTOCOL_VERSION, type: t };
}

// ── 查询(全部只读,全部带 tenantId + userId 双作用域)──────────────────────

/**
 * 玩家必须属于**本租户** —— `tenantId` 来自 Host 解析出的租户,不从请求体取。
 * 查不到一律 `user_not_found`(不区分"不存在"与"是别家的"),避免把
 *「这个编号在别的租户存在」这一位信息漏出去。
 */
async function findScopedUser(tenantId: string, userId: string) {
  return prisma.user.findFirst({ where: { id: userId, tenantId }, select: { id: true } });
}

// 筛选与翻页的公共零件(时间窗 / 键集游标)、投注记录的合并查询在 `./betRecords.ts`(2026-12-24 搬走,与玩家页 /v2/bets 共用)。

/**
 * 纯层产出的状态谓词是**字符串**(它不能 import prisma —— 那会把 `server-only`
 * 拖进纯层,整个测试文件在 tsx 下会中止,纪律 ②ᶜ)。Prisma 的 where 要的是枚举类型,
 * 所以在**服务层边界**收窄一次。
 *
 * 这个收窄是安全的,但**安全性由测试保证而不是由类型保证** ——
 * `supportDataShape.test.ts` 逐值断言这些字符串确实是 Prisma 枚举的成员;
 * 枚举改名而纯层没跟上时,那条测试会红。收窄点只有这一个,别在别处再 cast。
 */
function asWhere<T>(w: Record<string, unknown> | null): T {
  return (w ?? {}) as T;
}

async function queryBalance(tenantId: string, userId: string): Promise<SupportBalance> {
  const available = await getUserBalance(userId, tenantId, ACCOUNT_CURRENCY);
  // 在途提现 = 已冻结的钱。我们是「申请即冻结」(ADR-13),所以它已经不在 available 里,
  // 必须单独给出来 —— 否则玩家提现后问余额,看到的是个"莫名变少"的数字。
  const inflight = await prisma.transaction.aggregate({
    where: { tenantId, userId, type: 'WITHDRAWAL', status: { in: ['PENDING', 'PROCESSING'] } },
    _sum: { amount: true },
  });
  return buildBalance(available, inflight._sum.amount ?? 0n, ACCOUNT_CURRENCY);
}

async function queryDeposits(
  tenantId: string, userId: string, limit: number, f: SupportFilters,
): Promise<SupportListBody<SupportDepositRow>> {
  // 源是 DepositOrder 而**不是** Transaction:Transaction 行只在入账那一刻创建,
  // 而玩家最常问的「我充的钱怎么还没到」正处于 CONFIRMING —— 用 Transaction 做源
  // 这种单查不到,AI 会说"你没有充值记录"。
  const statusWhere = f.status ? depositStatusWhere(f.status) : null;
  // 声明过的状态一定反解得出;反解不出 = 玩家自己打的字 → 空列表,不是"退回全部"。
  if (f.status && !statusWhere) return { rows: [], hasMore: false };

  const rows = await prisma.depositOrder.findMany({
    where: {
      // **红线一**:单号精确查仍在 (tenantId, userId) 名下 —— 玩家完全可能报出别人的单号。
      tenantId, userId,
      ...(f.id ? { id: f.id } : {}),
      ...asWhere<Prisma.DepositOrderWhereInput>(statusWhere),
      ...timeAndCursorWhere('createdAt', f, decodeCursor(f.cursor)),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: {
      id: true, status: true, requestedAmount: true, requestedCurrency: true,
      network: true, channel: true, createdAt: true,
    },
  });
  const { page, hasMore } = sliceWithMore(rows, limit);
  const mapped: SupportDepositRow[] = page.map((r) => ({
    id: r.id,
    // 请求侧金额:玩家记得的是"我转了 500 USDT",不是入账折算值。
    amount: r.requestedAmount,
    currency: r.requestedCurrency,
    status: depositStatusLabel(r.status),
    channel: r.network ?? r.channel,
    createdAt: isoUtc(r.createdAt),
  }));
  return { rows: mapped, hasMore, ...(cursorOf(mapped, hasMore) ? { nextCursor: cursorOf(mapped, hasMore)! } : {}) };
}

async function queryWithdrawals(
  tenantId: string, userId: string, limit: number, f: SupportFilters,
): Promise<SupportListBody<SupportWithdrawalRow>> {
  const statusWhere = f.status ? withdrawalStatusWhere(f.status) : null;
  if (f.status && !statusWhere) return { rows: [], hasMore: false };

  const rows = await prisma.transaction.findMany({
    where: {
      // **红线一**:单号精确查仍在 (tenantId, userId) 名下。
      tenantId, userId, type: 'WITHDRAWAL',
      ...(f.id ? { id: f.id } : {}),
      ...asWhere<Prisma.TransactionWhereInput>(statusWhere),
      ...timeAndCursorWhere('createdAt', f, decodeCursor(f.cursor)),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: {
      id: true, amount: true, currency: true, status: true,
      payoutStatus: true, metadata: true, createdAt: true,
    },
  });
  const { page, hasMore } = sliceWithMore(rows, limit);
  const mapped: SupportWithdrawalRow[] = page.map((r) => {
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    const reason = typeof meta.rejectReason === 'string' ? meta.rejectReason.trim() : '';
    return {
      id: r.id,
      amount: usdAmount(r.amount),
      currency: r.currency,
      status: withdrawalStatusLabel(r.status, r.payoutStatus),
      ...(reason ? { reason } : {}),
      createdAt: isoUtc(r.createdAt),
    };
  });
  return { rows: mapped, hasMore, ...(cursorOf(mapped, hasMore) ? { nextCursor: cursorOf(mapped, hasMore)! } : {}) };
}

// ═══════════════════════════════════════════════════════════════════════════
// 扩六类:奖金 / 返水 / 返佣 / VIP / 签到 / 活动(2026-08-13)
//
// **一条纪律贯穿这六个函数:口径不许在这里重新发明。**
// 玩家自己在奖金中心 / 返水中心 / VIP 页 / 签到页 / 推广页 / 活动页看到的数,
// 是由各功能自己的读侧函数算出来的。这里**复用那些函数**,而不是照着表再写一遍 SQL ——
// 各写一遍的失败形态很具体:AI 说「你有 $12.30 可领」,玩家点进去看到 $9.80,
// 而两处代码单看都对。这与「角标不许重算口径」是同一条(玩家端规范里已写)。
// ═══════════════════════════════════════════════════════════════════════════

async function queryBonuses(
  tenantId: string, userId: string, limit: number, f: SupportFilters,
): Promise<SupportListBody<SupportBonusRow>> {
  const statusWhere = f.status ? bonusStatusWhere(f.status) : null;
  if (f.status && !statusWhere) return { rows: [], hasMore: false };

  const rows = await prisma.bonusGrant.findMany({
    where: {
      // **红线一**:单号精确查仍在 (tenantId, userId) 名下。
      tenantId, userId,
      ...(f.id ? { id: f.id } : {}),
      ...asWhere<Prisma.BonusGrantWhereInput>(statusWhere),
      ...timeAndCursorWhere('createdAt', f, decodeCursor(f.cursor)),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    select: {
      id: true, currency: true, amountCents: true, status: true,
      wageringRequiredCents: true, wageringProgressCents: true,
      expiresAt: true, createdAt: true,
    },
  });
  const { page, hasMore } = sliceWithMore(rows, limit);
  const mapped: SupportBonusRow[] = page.map((r) => ({
    id: r.id,
    amount: usdAmount(r.amountCents),
    currency: r.currency,
    status: bonusStatusLabel(r.status),
    // 玩家问的从来是「还差多少」—— 两个数都给,AI 才能相减;只给一个它会去猜。
    wagerRequired: usdAmount(r.wageringRequiredCents),
    wagerDone: usdAmount(r.wageringProgressCents),
    expireAt: isoUtc(r.expiresAt),
    createdAt: isoUtc(r.createdAt),
  }));
  return { rows: mapped, hasMore, ...(cursorOf(mapped, hasMore) ? { nextCursor: cursorOf(mapped, hasMore)! } : {}) };
}

/**
 * 返水:**按天聚合**(用户 2026-08-13 拍板)。一天在库里是「每分组一行」,
 * 而玩家问的是「昨天返了多少」—— 逐分组给他 8 行,他要自己加。
 *
 * ── 两处与别的类型不同,都不是随手写的 ────────────────────────────────────
 * ① **时间范围按 `dateKey` 比字符串,不是按 `createdAt` 比时刻**。`dateKey` 是
 *    **租户时区**的自然日,而 `createdAt` 是那一行第一次写入的 UTC 时刻 ——
 *    按后者筛,UTC+8 的租户在每天早 8 点前会把「昨天」的行算进今天(时区批六同一个坑)。
 *    `YYYY-MM-DD` 字典序 = 日期序,所以直接 `gte` / `lte` 即可。
 * ② **游标用 `dateKey` 本身**,不用 (时刻, id):聚合之后"行"是一天,天本身就唯一,
 *    不需要次级序。
 */
async function queryRebates(
  tenant: Tenant, userId: string, limit: number, f: SupportFilters,
): Promise<SupportListBody<SupportRebateRow>> {
  const tz = tenantTzOffsetMin(tenant);
  const cur = decodeCursor(f.cursor);
  const keyRange: Record<string, string> = {};
  if (f.dateFrom) keyRange.gte = rebateDateKey(new Date(f.dateFrom), tz);
  if (f.dateTo) keyRange.lte = rebateDateKey(new Date(f.dateTo), tz);
  // 游标与 `lte` 取更严的那个:两者都是"不晚于",同时存在时不能互相覆盖。
  if (cur) keyRange.lt = cur.id;

  const groups = await prisma.rebateSettlement.groupBy({
    by: ['dateKey'],
    where: {
      tenantId: tenant.id, userId,
      ...(Object.keys(keyRange).length > 0 ? { dateKey: keyRange } : {}),
    },
    _sum: { rebateCents: true, claimedCents: true },
    orderBy: { dateKey: 'desc' },
    take: limit + 1,
  });
  const { page, hasMore } = sliceWithMore(groups, limit);
  const rows: SupportRebateRow[] = page.map((g) => ({
    period: g.dateKey,
    amount: usdAmount(g._sum.rebateCents ?? 0n),
    currency: ACCOUNT_CURRENCY,
    status: rebateStatusLabel(g._sum.rebateCents ?? 0n, g._sum.claimedCents ?? 0n),
  }));
  const last = page[page.length - 1];
  return {
    rows,
    hasMore,
    ...(hasMore && last ? { nextCursor: encodeCursor({ at: 0, id: last.dateKey }) } : {}),
  };
}

/**
 * 返佣:**一层一行,`period` 恒为 `all`(终身累计)**(口径 2026-08-13 用户拍板)。
 *
 * `all` 是**机器口径**,展示文案由 ai-support 按会话语言渲染(中文「累计」· 英文「All time」)。
 * 勘误(2026-08-15):这里原来直接填中文「累计」,英文会话的玩家会原样看到它。
 * 取值与理由见 `REFERRAL_PERIOD`。
 *
 * ── `inviteeCount` 为什么按推广树数,不按「产生过佣金的人数」──────────────
 * 后者一条 `groupBy` 就够了,便宜得多 —— 但**一级那个数会与玩家推广页对不上**
 *(页面数的是 `User.count({ referredById })`,含还没投注的)。同一个词两个数字,
 * 比没有这个数更糟:玩家会拿去质问客服,而两边都"对"。见 `REFERRAL_INVITEE_NOTE`。
 *
 * 逐层走树的代价是每层一条查询,层数 = 租户配的返佣层数(现实里 2–3 层),
 * 且某一层为空时提前结束。**没有静默上限** —— 真有几千个下线时它就是慢一点,
 * 而悄悄截断会让 AI 说出一个偏小的人数。
 */
async function queryReferrals(
  tenant: Tenant, userId: string, limit: number,
): Promise<SupportListBody<SupportReferralRow>> {
  // 层数取**新规则**配的级数;还没配新比例的老租户按 3 层走(旧规则可能配过更多层,但旧明细只读,3 层足够回答)。
  const configured = referralRateConfig(tenant).levels;
  const levelCount = configured > 0 ? configured : hadLegacyReferralRates(tenant) ? 3 : 0;
  if (levelCount === 0) return { rows: [], hasMore: false }; // 租户没开返佣

  const inviteeCount = new Map<number, number>();
  let frontier = [userId];
  for (let lv = 1; lv <= levelCount && frontier.length > 0; lv++) {
    const next = await prisma.user.findMany({
      where: { tenantId: tenant.id, referredById: { in: frontier } },
      select: { id: true },
    });
    inviteeCount.set(lv, next.length);
    frontier = next.map((u) => u.id);
  }

  // 佣金按层 = 旧逐局 + 新按天(与玩家页「累计返佣」同一个口径:新旧相加,PO 2026-09-17 选 8A)。
  const [earned, earnedDaily] = await Promise.all([
    prisma.referralEarning.groupBy({
      by: ['level', 'currency'],
      where: { tenantId: tenant.id, referrerId: userId },
      _sum: { amount: true },
    }),
    prisma.referralDailyEarning.groupBy({
      by: ['level', 'currency'],
      where: { tenantId: tenant.id, referrerId: userId },
      _sum: { amountCents: true },
    }),
  ]);
  const byLevel = new Map<number, Map<string, bigint>>();
  const addLevel = (level: number, currency: string, v: bigint) => {
    const m = byLevel.get(level) ?? new Map<string, bigint>();
    m.set(currency, (m.get(currency) ?? 0n) + v);
    byLevel.set(level, m);
  };
  for (const e of earned) addLevel(e.level, e.currency, e._sum.amount ?? 0n);
  for (const e of earnedDaily) addLevel(e.level, e.currency, e._sum.amountCents ?? 0n);

  const all: SupportReferralRow[] = [];
  for (let lv = 1; lv <= levelCount; lv++) {
    // 没有佣金的层**照样出一行**(佣金 0):「二级有 3 个人但还没产生佣金」是有用的回答,
    // 整行不给的话 AI 只能说"没有二级",而那是错的。
    const m = byLevel.get(lv) ?? new Map<string, bigint>([[ACCOUNT_CURRENCY, 0n]]);
    for (const [currency, amount] of m) {
      all.push({
        level: lv,
        inviteeCount: inviteeCount.get(lv) ?? 0,
        commission: usdAmount(amount),
        currency,
        period: REFERRAL_PERIOD,
      });
    }
  }
  // 层数超过 limit 时**如实说还有**(不给游标 —— 返佣不翻页),不静默截断。
  const { page, hasMore } = sliceWithMore(all, limit);
  return { rows: page, hasMore };
}

/** 经验值单位:与玩家 VIP 页同源 —— **加权打码美元**(分 ÷ 100 向下取整),不是分。 */
function xpUnits(cents: bigint): number {
  return Number(cents / 100n);
}

async function queryVip(tenant: Tenant, userId: string): Promise<SupportVip | Record<string, never>> {
  const u = await prisma.user.findFirst({
    where: { id: userId, tenantId: tenant.id },
    select: { id: true, vipLevel: true, vipXp: true },
  });
  if (!u) return {};
  const view = await vipCenterView(tenant, u);
  // 租户没开 VIP → **空对象**,不是 `level: 0`。给 0 等于告诉玩家"你是 VIP0",
  // 而这个租户压根没有 VIP 体系 —— 那是凭空造出一条规则。
  if (!view.enabled) return {};
  return {
    level: view.level,
    xp: xpUnits(view.xpCents),
    // 满级时**整个字段省略**(不是 0):0 会被读成「马上就能升」。
    ...(view.toNextXpCents !== null ? { xpToNext: xpUnits(view.toNextXpCents) } : {}),
  };
}

async function queryCheckin(tenant: Tenant, userId: string): Promise<SupportCheckin | Record<string, never>> {
  const st = await getCheckinStatus(userId, tenant.config);
  // 租户关掉签到 → **空对象**,与隔壁 `queryVip` 同一处理。给 `todayClaimed: "false"`
  // 等于告诉玩家"你今天还能签",而这个站点根本没有签到 —— 那是凭空造出一条规则,
  // 而且这条错**只从客服漏出去**:页面上入口已经藏了,肉眼看不见(T13)。
  if (!st.enabled) return {};
  return {
    todayClaimed: checkinTodayClaimed(st.canClaim),
    streakDays: st.streak,
    // 下一次签到能领多少 —— 玩家问签到几乎都是问这个。`nextDay` 是 1..7。
    nextReward: st.schedule[st.nextDay - 1]?.amount ?? '0.00',
  };
}

/**
 * 活动:直接复用玩家活动页的读侧解析器 `listPlayerPromotions` ——
 * **AI 说的与玩家在 `/promotions` 上看到的必须是同一批活动**。
 * 自己按 `PromoRule` 再查一遍的话,可见性 / 时间窗 / 每人上限这三道过滤会漂,
 * 表现是 AI 讲了一个玩家页上根本没有的活动。
 *
 * 排序与游标用 `id`:这个列表是按当前时刻算出来的,没有"时间列"可锚。
 */
async function queryCampaigns(
  tenant: Tenant, userId: string, limit: number, f: SupportFilters,
): Promise<SupportListBody<SupportCampaignRow>> {
  const list = await listPlayerPromotions(tenant.id, userId);
  const cur = decodeCursor(f.cursor);
  const sorted = [...list].sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const after = cur ? sorted.filter((p) => p.id < cur.id) : sorted;

  const { page, hasMore } = sliceWithMore(after, limit);
  const rows: SupportCampaignRow[] = page.map((p) => {
    // `periodLabel === 'count'` 时两个数是**次数**,否则是**分**(与玩家活动页同一判据)。
    const fmt = (v: string, label: string) => (label === 'count' ? v : usdAmount(BigInt(v)));
    const prog = p.progress;
    let progress: string | undefined;
    let target: string | undefined;
    if (prog) {
      if (p.kind === 'challenge') {
        // 挑战:已完成 / 达成线 —— 这两个数是一对,含义无歧义。
        progress = fmt(prog.basisCents, prog.periodLabel);
        target = fmt(prog.estimatedCents, prog.periodLabel);
      } else {
        // 返现:给**预计可返**(玩家问返现就是问这个),不给 target ——
        // 返现没有"达成线",硬塞一个会被读成「返到这个数就封顶」。
        progress = fmt(prog.estimatedCents, prog.periodLabel);
      }
    }
    return {
      name: p.name,
      ...(progress !== undefined ? { progress } : {}),
      ...(target !== undefined ? { target } : {}),
      rewardStatus: campaignStatusLabel(p.state),
    };
  });
  // 游标取**这一页最后一条规则的 id**。别拿 `rows` 反查 —— `rows` 只剩白名单字段,
  // 按 `name` 找回去在"两个活动同名"时会指错行,而那正是翻页会漏记录的形态。
  const lastRule = page[page.length - 1];
  return {
    rows,
    hasMore,
    ...(hasMore && lastRule ? { nextCursor: encodeCursor({ at: 0, id: lastRule.id }) } : {}),
  };
}

// ── 编排 ────────────────────────────────────────────────────────────────────

export type SupportDataResult =
  | { ok: true; body: unknown }
  | { ok: false; denial: DataApiDenial };

/**
 * 执行一次已验签的请求。**调用方负责验签与租户解析** —— 这里只管取数与裁剪。
 *
 * 租户暂停时不出数据:`resolveTenant()` 本来就只认 ACTIVE 租户,但这里**再断言一次**,
 * 不依赖别人的内部行为(软控原则之外多送出去的一块资金数据,是这个功能最不该有的敞口)。
 */
export async function runSupportDataQuery(
  tenant: Tenant, req: SupportDataRequest, origin: string,
): Promise<SupportDataResult> {
  if (tenant.status !== 'ACTIVE') return { ok: false, denial: 'tenant_inactive' };

  // ping 回**能力声明**:告诉 AI 我方支持哪些筛选维度、我方的状态原文是什么、
  // 以及回答下方可以放哪些入口按钮。对方**不轮询** —— 这份声明是在租户点
  // 「测试连接」那一刻读取并落库的(红线三),所以上线后必须有人回去点一次。
  if (req.type === 'ping') return { ok: true, body: { ok: true, capabilities: buildCapabilities(origin) } };

  const userId = req.userId ?? '';
  const user = await findScopedUser(tenant.id, userId);
  if (!user) return { ok: false, denial: 'user_not_found' };

  const limit = clampLimit(req.limit);
  // 旧请求不带 filters → 空对象 → 每一处筛选条件都不加,行为与改动前一致。
  const f = req.filters ?? {};

  /**
   * **fail-closed 闸**(2026-08-13):对方发来了这个类型不支持的筛选维度 → 回空列表。
   *
   * 正常走不到这里 —— `ping` 的 `types[].filters` 已经逐类声明过。它挡的是**红线三
   * 那个窗口**:我方上线了新类型、没人回 ai-support 后台点「测试连接」,对方读的
   * 还是旧声明(或预置的、比我方宽的那份),于是把 `status` 发到返水上。
   *
   * 回空而不是"忽略这一维照常返回",理由见纯层 `unsupportedFilterDim` 的注释:
   * 后者正是红线二原文那个最坏形态 —— 把没筛过的最近 10 条**当成筛选结果**。
   */
  if ((SUPPORT_LIST_TYPES as readonly string[]).includes(req.type)) {
    if (unsupportedFilterDim(req.type as SupportListType, f)) {
      return { ok: true, body: { rows: [], hasMore: false } };
    }
  }

  switch (req.type) {
    case 'balance':
      // 余额是单对象,没有列表语义 —— 筛选/翻页对它不适用(协议同此口径)。
      return { ok: true, body: await queryBalance(tenant.id, user.id) };
    case 'deposits':
      return { ok: true, body: await queryDeposits(tenant.id, user.id, limit, f) };
    case 'withdrawals':
      return { ok: true, body: await queryWithdrawals(tenant.id, user.id, limit, f) };
    case 'orders':
      return { ok: true, body: (await queryOrders(tenant.id, user.id, limit, f)).body };
    case 'bonuses':
      return { ok: true, body: await queryBonuses(tenant.id, user.id, limit, f) };
    case 'rebates':
      return { ok: true, body: await queryRebates(tenant, user.id, limit, f) };
    case 'referrals':
      return { ok: true, body: await queryReferrals(tenant, user.id, limit) };
    case 'campaigns':
      return { ok: true, body: await queryCampaigns(tenant, user.id, limit, f) };
    case 'vip':
      return { ok: true, body: await queryVip(tenant, user.id) };
    case 'checkin':
      return { ok: true, body: await queryCheckin(tenant, user.id) };
    default:
      return { ok: false, denial: 'bad_request' };
  }
}
