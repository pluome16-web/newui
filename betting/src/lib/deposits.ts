import 'server-only';
import { DomainError } from './domainError';
import { Prisma, type DepositOrder, type DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { getOrCreateAccount, postJournal } from './ledger';
import { assertTenantOperationalFresh } from './tenant';
import { mockFiatEnabled, MOCK_FIAT_DISABLED_MESSAGE } from './mockFiat';
import { voidGrantsForReversedDeposit } from './bonus';
import { applyReferralMilestones } from './referrals';
import { dispatchImmediate } from './promoDispatch';
import { ensurePromoSubscribers } from './promoSubscribers';
import {
  evaluateDepositRisk, evaluateChargebackRisk, raiseBonusLeakFlag,
  raiseNegativeBalanceFlag, clearNegativeBalanceAlert,
} from './risk';
import { noteRiskEvalFailure } from './riskEvalSignal';
import { AnalyticsEvents } from './analyticsEvents';
import { toUsdCents, usdRate } from './rates';
import { FIAT_DEPOSIT_CURRENCIES, toMinorUnits, ACCOUNT_CURRENCY } from './money';
import { familyOf, isNetworkAllowed, networkConfig, type AddressFamily, type TokenConfig } from './networks';
import { usdCentsFromBaseUnits, formatBaseUnits } from './fundsMath';
import { tenantXpub, isNetworkLive, tenantMinDepositUsd } from './custody';
import { deriveAddress } from './hdWallet';
import { tenantById, tenantTzOffsetMin } from './tenant';
// 批 1:「当天第几笔」的日界按**租户时区**切(ADR-42)。
import { tzDayStartUtc, DEFAULT_TZ_OFFSET_MIN } from './reportWindow';
import { sendToTenantUsers } from './notifications';
import {
  SGPAY_CHANNEL, SGPAY_ORDER_TTL_MS, SGPAY_MAX_INFLIGHT_PER_USER, SGPAY_DAILY_ORDER_CAP,
  cnyToCents, centsToCny, fiatCentsToUsdCents, rateToFxSnapshot, amountWithinChannel,
  payFormOf, payFormJson, recordedArrival, arrivalDiff, type SgpayPayForm,
  type DepositArrivalVia,
} from './sgpaySpec';
import { patchDepositMetadata } from './depositMetadata';
import { noteDuplicateSgpayArrival } from './fiatAlerts';
import { mismatchColumns, raiseFiatMismatch } from './fiatMismatch';
import { sgpayRuntime, contractFeeSnapshotField, type SgpayRuntime } from './fiatPay';
import { sgpayCreateDeposit, sgpayQueryDeposit, SgpayHttpError } from './sgpay';
import { absoluteUrl } from './mailer';
import { playerUiV2Enabled } from './playerUiV2Config';
import { clearFundsHoldOnCredit, enterNegativeBalanceHold } from './fundsHold';
import { fireAlert } from './opsAlert';
import { normalizeTxHash, txHashVariants } from './manualDepositSpec';
import { tronToHex20, type TronReceiptTransfer } from './tronRead';
import {
  allocateTronTx, tronDepositExternalId, tronTransferVerdict, BLOCK_REASON,
  type TronTxOrderFact, type TronTxBlock,
} from './tronDepositSpec';
import type { FundsHoldReason } from './fundsHoldSpec';
import { negativeBalanceThresholdFor } from './providerLimits';
import { writeAudit, type AuditInput } from './audit';
import { fiatCreditUsd, cryptoOrderUsd } from './manualDepositSpec';

// Deposit lifecycle service (P17). Two settlement models:
//   CRYPTO — confirm-then-credit: credit the player only after on-chain
//            confirmation; EXTERNAL inflow is real, so it reconciles at once.
//   FIAT   — credit-then-reconcile: credit on gateway "paid", parked against a
//            RECEIVABLE (in-transit) account, then settled (RECEIVABLE→EXTERNAL)
//            when the bank settlement lands (T+1). On chargeback we reverse.
// Everything credits the player in USD cents (the single accounting currency).

const ORDER_TTL_MS = 60 * 60 * 1000; // 1h to pay
const CRYPTO_CONFIRMATIONS = 2; // required confirmations before crediting (mock)
// Address "hot" window: the watcher only scans addresses with deposit intent
// within this TTL (viewing the deposit address refreshes it). Keeps RPC usage
// proportional to active depositors, not to all users ever.
const WATCH_TTL_MS = Number(process.env.DEPOSIT_WATCH_TTL_HOURS ?? '48') * 60 * 60 * 1000;

/**
 * **入过一次账的地址永久监听**(2026-08-31 用户拍板)。
 *
 * ── 它修的是什么 ──────────────────────────────────────────────────────────
 * 扫链只看「热」地址(`watchUntil > now`),而热是靠**玩家打开充值页**刷新的、只有 48 小时。
 * 于是有一个很日常的场景整条掉进缝里:**老玩家记着自己的充值地址,直接从交易所转过来** ——
 * 地址是冷的,扫链根本不看它。**扫链一切正常、日志干净、玩家的钱不到账**,
 * 而且没有任何信号。2026-08-31 生产演示环境实撞一笔 20 USDC。
 *
 * ── 为什么是「入过账才永久」,不是「全部永久」──────────────────────────────
 * 全部永久 = 扫描面随注册用户数无上限增长,10 万日活下 RPC 配额会爆。
 * 而**转过一次钱的人最可能再转**,从没充值过的地址本来也不会有转入 ——
 * 所以按「有没有真实入过账」来分,扫描面只随真实充值者增长,配额可控。
 *
 * ── 为什么用一个极远的日期,而不是加一个布尔字段 ────────────────────────────
 * 它**字面上就是这个意思**(「监听到永远」),不是一个含义另作他解的哨兵值;
 * 而且现有的查询与索引(`@@index([family, watchUntil])`)一个字都不用改 ——
 * 加字段要动 schema、两个库、四处查询,换来的语义并不更准。
 */
const PERMANENT_WATCH = new Date('9999-12-31T00:00:00.000Z');

export class DepositError extends DomainError {}

/**
 * **人工入账的「入账前复检」**(T11,2026-09-19)。在入账事务内、**订单行锁之后、任何记账之前**执行;
 * 抛错 = 整笔不入账(钱不动)。自动路径(链上监听 / 回调 / 轮询)不传,行为不变。
 *
 * 为什么要在事务**里**而不是入账前先查一遍:走审批的人工入账,提交与批准之间隔着几天,
 * 「状态还允许吗 / 这个链上哈希是不是已被别的单用掉了」只有在锁内读才算数 ——
 * 锁外查完再入账,中间仍有窗口。传了 guard 的调用,**已入账的单子也不再当成幂等成功静默返回**,
 * 而是交给 guard 去拒(人工入账从来不是「重复点一下也无妨」)。
 */
export type DepositCreditGuard = (tx: Prisma.TransactionClient) => Promise<void>;

// 这笔充值是该玩家的**第几笔已入账充值**(1-based,含本笔)——#171 / plan §10 P0-3。
//
// 为什么必须在**入账事务内**算、并随事件走:资格判定的另一半(首充 / FIRST_N 档位)
// 过去在订阅者里用 `count(CREDITED)` 现算。补漏一条 3 天前的充值时算出的是**今天**的
// 名次 —— 那时明明是首充,现在判成不是 → **首充活动静默不发**。asOf(#168)只管住了
// 活动 startsAt/endsAt 那一半。
//
// 为什么排除自己再 +1,而不是直接 count:三个入账出口里,emit 相对于「order 行翻成
// CREDITED」的先后**不一致**(法币/mock crypto 是 emit 在前,链上转账是 order 行在前)。
// 排除自己 +1 让取值与该顺序无关 —— 少一个必须靠阅读顺序才成立的隐含前提。
//
// 为什么要 advisory lock(A2 审查实测):这是个 read-then-write —— 同一玩家两笔并发入账
// 若都在对方提交前读,会**双双算出同一个笔序**,FIRST_N 于是双双拿同一档(偏高的那档)= 多发。
// 实测确认过:把本函数挪到 `postJournal` 之前,笔序立刻变成 `[1, 2, 2]`(5/5 稳定复现)。
// 换言之,不加锁时不变量是靠「`postJournal` 会行锁住该玩家的账户余额行、而本函数恰好排在
// 它后面」撑着的 —— 一个**看不见的顺序依赖**:把这行"只是查个数"的调用往上挪就静默破了。
// 锁按 (租户, 玩家) 粒度,同一玩家的并发入账本来就要串行(账户余额行也在串),不增加真实争用。
// 批 1(2026-09-18)起**一次算两个名次**:终身第几笔 + **当天**第几笔(「每日首存加赠」)。
//
// 为什么当天那个也必须在这里、在同一把锁内(而不是求值时现算):
//   · **补漏**会重放一笔三天前的充值 —— 现算得到的是「今天第几笔」,而正确答案是
//     那一天的名次(#171 逐字同型,终身名次当年就是为这件事搬进来的);
//   · **并发**:同一玩家两笔入账若都在锁外各数一遍,会**双双算出「今天第 1 笔」**,
//     于是每日首存加赠发两笔。锁在这里,两个名次天然共用它。
// 日界按**租户时区**(ADR-42):按服务器时区算的形态是「每日首存」在租户那边的
// 下午四点就重置了一次。租户行走缓存读(`tenantById`),取不到按平台默认兜底 ——
// 结算不能有「不知道」这个状态(reportWindow 的 DEFAULT_TZ_OFFSET_MIN 注释)。
async function depositIndexInTx(
  tx: Prisma.TransactionClient, tenantId: string, userId: string, orderId: string,
): Promise<{ index: number; indexToday: number }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`deposit-index:${tenantId}:${userId}`}, 0))`;
  const tenant = await tenantById(tenantId);
  const dayStart = tzDayStartUtc(new Date(), tenant ? tenantTzOffsetMin(tenant) : DEFAULT_TZ_OFFSET_MIN);
  const [prior, priorToday] = await Promise.all([
    tx.depositOrder.count({
      where: { tenantId, userId, status: 'CREDITED', id: { not: orderId } },
    }),
    // 「今天」按 `creditedAt` 数(入账时刻),不按 `createdAt`(下单时刻)——
    // 玩家昨晚下单、今早到账的那一笔,对「每日首存」而言属于**今天**,
    // 而终身名次那一半用的也是 `creditedAt` 排序(见 promoBackfill 的重建 SQL)。
    tx.depositOrder.count({
      where: { tenantId, userId, status: 'CREDITED', id: { not: orderId }, creditedAt: { gte: dayStart } },
    }),
  ]);
  return { index: prior + 1, indexToday: priorToday + 1 };
}

// deposit.credited 的 **immediate 投递**(#170)。三个入账出口共用。
//
// 为什么必须有:`deposit-bonus`/`referral-milestone` 声明 `mode:'immediate'`,但在
// 本任务之前 `dispatchImmediate` 在生产零调用点 —— 两个订阅者实际全靠 `promo-dispatch`
// (15s)兜底。(2026-07-25 起没有开关可翻:L2 双轨已退役。)**阶段 2a 把 DEPOSIT 迁进 L3 后直调
// 路径消失**,15s 就是全部租户充值奖金的到账延迟(玩家盯着余额十几秒 = 客诉)。
//
// 为什么 **await 而不是 fire-and-forget**:它替代的是同位置的 `await applyDepositBonus(...)`,
// 直调路径本来就是同步等的 —— await 是延迟中性的,却让「奖金已到账」在返回时可断言。
// 不 await 只会换来一个无法验证的时序。
//
// 为什么传一个可能过期的 eventId 是安全的:`dispatchImmediate` 自己按 eventId 查
// `EventDispatch(pending)`;若事务回滚,事件行与投递行都不存在 → 查到 0 行 → 空转。
// 安全性由被调方的构造保证,不依赖调用点「一定在提交后才读」的论证。
async function dispatchDepositCreditedNow(eventId: string | null): Promise<void> {
  if (!eventId) return;
  ensurePromoSubscribers(); // 注册表是进程内状态;投递前必须已注册
  await dispatchImmediate(eventId); // 内部全程吞异常,batch 仍是唯一可靠性保证
}

/**
 * 「充值到账」站内信 —— **三条入账路径共用这一个**(2026-08-31 盘点 #17)。
 *
 * 改之前只有链上扫描那条路会发:后台手工「确认到账」、手工补记、法币入账都不发。
 * 同一件事(钱进账了)对玩家有时有通知、有时没有,而他判断不出区别在哪 ——
 * 只会觉得"这次怎么没提醒我"。三条路都是**确认后到账**,理由上没有任何差别。
 *
 * best-effort:通知发不出去绝不影响已经落库的入账(与其余副作用同一取舍)。
 */
async function notifyDepositCredited(tenantId: string, userId: string, amountLabel: string): Promise<void> {
  await sendToTenantUsers({
    tenantId, senderLabel: '充值', title: '充值到账',
    body: `您的 ${amountLabel} 充值已到账。`, targetUserId: userId,
  }).catch(() => {});
}

function isFiat(currency: string): boolean {
  return FIAT_DEPOSIT_CURRENCIES.includes(currency);
}

// ---- fixed per-user crypto deposit address (self-custody, scheme T) ------
// One permanent address per user per address FAMILY, derived from the TENANT's
// xpub (public key only — no private key on the platform). The EVM address serves
// Ethereum + Arbitrum + Arb Sepolia; TRON has its own.

// Atomically hand out the next derivation index for a (tenant, family) so two
// users never collide on the same address.
async function allocateAddressIndex(tenantId: string, family: AddressFamily): Promise<number> {
  try {
    const row = await prisma.addressIndexCounter.upsert({
      where: { tenantId_family: { tenantId, family } },
      create: { tenantId, family, next: 1 },
      update: { next: { increment: 1 } },
    });
    return row.next - 1;
  } catch (e) {
    // Lost the create race — the counter now exists; increment it instead.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const row = await prisma.addressIndexCounter.update({
        where: { tenantId_family: { tenantId, family } },
        data: { next: { increment: 1 } },
      });
      return row.next - 1;
    }
    throw e;
  }
}

export async function getOrCreateDepositAddress(args: {
  tenantId: string; userId: string; network: DepositNetwork;
}): Promise<{
  address: string; network: DepositNetwork; family: AddressFamily;
  /** 这次请求把一个**冷地址**(没设 / 已过期)改热了。调用方据此对它自动回溯补查一次(PRD 2026-09-13 §3.1b)。 */
  warmedFromCold: boolean;
}> {
  // 租户停用闸(批五方案 B):不再发新充值地址。**确认/入账侧(confirmCryptoDeposit
  // 等)刻意不设闸** —— 链上已经打出来的钱拒收 = 玩家的钱消失。
  await assertTenantOperationalFresh(args.tenantId);
  const family = familyOf(args.network);
  const watchUntil = new Date(Date.now() + WATCH_TTL_MS);
  // ── 这条链现在还开放吗:**已有地址也要问**(2026-08-31 盘点 #16)────────────
  //
  // 改之前这道闸只在**新建**地址时判(见下面 `isNetworkLive`),已有地址直接原样返回。
  // 于是租户把某条链下架之后,老玩家仍然拿得到地址 —— 而扫链是按 `liveNetworks` 走的,
  // 那条链已经不扫了。玩家照着页面上的地址转账,钱到了链上而系统**既不入账也不建单**,
  // 双方都看不见。「入口没装闸、只在出口装」是本仓库反复吃过的那一半。
  const tenant = await tenantById(args.tenantId);
  if (!tenant) throw new DepositError('租户不存在');
  if (!isNetworkLive(tenant, args.network)) throw new DepositError('该链暂未开放充值');

  const where = { tenantId_userId_family: { tenantId: args.tenantId, userId: args.userId, family } };
  const existing = await prisma.depositAddress.findUnique({ where });
  if (existing) {
    // Viewing the address = intent to deposit → refresh the hot window.
    //
    // ── 两件事,都用条件更新(2026-09-13,PRD deposit-scan-idle-cursor-and-lag §3.1b)──────
    // ① **认领「冷→热」这一跳**:只有这次请求把冷地址(没设 / 已过期)改热,才算 warmedFromCold。
    //    冷着的那段时间里转进来的钱,扫链游标早已越过,调用方据此对它回溯补查一次。
    //    条件更新让并发两次打开充值页只有一个认领成功,补查不会跑两遍。
    // ② **续期绝不缩短**:此前这里是无条件 update —— 入过账、已设成永久监听的地址,
    //    玩家一打开充值页就被打回 48 小时;过期后他直接从交易所转账,又掉进 08-31 修过的那条缝。
    const now = new Date();
    const claimed = await prisma.depositAddress.updateMany({
      where: { id: existing.id, OR: [{ watchUntil: null }, { watchUntil: { lte: now } }] },
      data: { watchUntil },
    });
    const warmedFromCold = claimed.count === 1;
    if (!warmedFromCold) {
      await prisma.depositAddress.updateMany({ where: { id: existing.id, watchUntil: { lt: watchUntil } }, data: { watchUntil } });
    }
    return { address: existing.address, network: args.network, family, warmedFromCold };
  }

  const xpub = tenantXpub(tenant, family);
  if (!xpub) throw new DepositError('租户尚未配置托管地址');

  // Derive + persist, retrying on the global (family,address) unique. That fires
  // when the index counter has drifted behind the tenant's actual addresses
  // (self-healed by resync), or when the tenant's xpub overlaps another tenant's
  // (shared wallet — surfaced as a clear error after retries).
  for (let attempt = 0; attempt < 5; attempt++) {
    const index = await allocateAddressIndex(args.tenantId, family);
    const address = deriveAddress(family, xpub, index);
    try {
      const row = await prisma.depositAddress.create({
        data: { tenantId: args.tenantId, userId: args.userId, family, address, derivationIndex: index, watchUntil },
      });
      return { address: row.address, network: args.network, family, warmedFromCold: false };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        // Concurrent create for the same (tenant,user,family) → use theirs.
        const again = await prisma.depositAddress.findUnique({ where });
        if (again) {
          await prisma.depositAddress.update({ where: { id: again.id }, data: { watchUntil } }).catch(() => {});
          return { address: again.address, network: args.network, family, warmedFromCold: false };
        }
        // (family,address) collision → resync counter past existing addresses, retry.
        await resyncAddressIndex(args.tenantId, family);
        continue;
      }
      throw e;
    }
  }
  throw new DepositError('充值地址派生冲突,请联系管理员检查托管 xpub(疑与其它租户重复)');
}

// Reseed the per-(tenant,family) index counter to just past the tenant's highest
// existing derivation index — heals a counter that drifted behind actual rows.
async function resyncAddressIndex(tenantId: string, family: AddressFamily): Promise<void> {
  const agg = await prisma.depositAddress.aggregate({ where: { tenantId, family }, _max: { derivationIndex: true } });
  const next = (agg._max.derivationIndex ?? -1) + 1;
  await prisma.addressIndexCounter.upsert({
    where: { tenantId_family: { tenantId, family } },
    create: { tenantId, family, next },
    update: { next },
  });
}

// ---- create an order ----------------------------------------------------
export async function createDepositOrder(args: {
  tenantId: string; userId: string; currency: string; amount: string; channel?: string;
}): Promise<{ order: DepositOrder; address: string | null }> {
  // Crypto is now address-driven (see getOrCreateDepositAddress); this path is fiat.
  if (!isFiat(args.currency)) throw new DepositError('加密充值请通过获取充值地址完成');
  // 模拟法币通道的生产闸(T18):这条路径建出来的只有 `mock-fiat-bank` 单,只能被模拟回调 / 人工确认入账,
  // 默认关。放在任何库读写之前;下面那句 `|| 'mock-fiat-bank'` 只对开着的情形成立,没有「没配就落到 mock」的静默默认。
  if (!mockFiatEnabled()) throw new DepositError(MOCK_FIAT_DISABLED_MESSAGE);
  await assertTenantOperationalFresh(args.tenantId); // 停用不开新单(批五)

  let usd: bigint;
  try {
    usd = toUsdCents(args.amount, args.currency);
  } catch {
    throw new DepositError('金额格式不正确');
  }
  if (usd <= 0n) throw new DepositError('金额过小');

  const channel = args.channel || 'mock-fiat-bank';
  const order = await prisma.depositOrder.create({
    data: {
      tenantId: args.tenantId,
      userId: args.userId,
      method: 'FIAT',
      channel,
      status: 'CREATED',
      reconStatus: 'NOT_REQUIRED',
      requestedCurrency: args.currency,
      requestedAmount: args.amount,
      address: null,
      expiresAt: new Date(Date.now() + ORDER_TTL_MS),
    },
  });
  return { order, address: null };
}

// ---- SGPay: create / retry (PRD §3.2) -----------------------------------
// 与 mock 法币建单(上面 createDepositOrder)是两个入口:mock 那条一行不动。

/**
 * 付完款跳回哪一页:**只有这两档**(v2-features T07,同 `passwordReset.ts` 的 `resetPagePath`)。`from` 来自请求体,
 * 谁都能填 —— 只用来在两档之间选,**绝不拼进地址**。恰为 `'v2'` **且**本租户开着新版才回新版,其余一律旧站。
 */
export function depositReturnPath(from: unknown, tenantConfig: unknown): '/v2/deposit' | '/wallet/deposit' {
  return from === 'v2' && playerUiV2Enabled(tenantConfig) ? '/v2/deposit' : '/wallet/deposit';
}

// ⚠️ metadata 的四处回写一律走 `patchDepositMetadata`(锁内读改写,FP-06)——
// **不许**在 HTTP 之前读一次、返回后整包盖回去:往返期间(下单 10s / 查询 5s)回调
// 若先到账,它写进去的 `sgpayCredit` 会被整包抹掉,而状态/余额/账本全对、零报错。
/** 把一张 CREATED 的 sgpay 单提交到 SGPay(建单与玩家重试共用;order_no = 订单 id,重试不换号)。 */
async function submitSgpayOrder(order: DepositOrder, rt: SgpayRuntime, args: { ip: string; host: string; tenantConfig: unknown }): Promise<{ order: DepositOrder; payForm: SgpayPayForm | null }> {
  const meta = (order.metadata as Record<string, unknown> | null) ?? {};
  const gateway = String(meta.gateway ?? '');
  // 建单行已提交,这里的 HTTP 调用**不在任何数据库事务内**(PRD §3.2·5 红线:
  // 否则每笔充值持一个连接 1–10 秒,高峰吃干连接池)。
  let res;
  try {
    res = await sgpayCreateDeposit(rt, {
      orderNo: order.id, amountCny: order.requestedAmount, gateway, ip: args.ip,
      notifyUrl: absoluteUrl(args.host, '/api/integrations/payments/sgpay'),
      returnUrl: absoluteUrl(args.host, depositReturnPath(meta.returnFrom, args.tenantConfig)), // Q6:支付完跳回订单视图
    });
  } catch (e) {
    if (e instanceof SgpayHttpError) {
      // 超时/网络错:留 CREATED,玩家端进「支付信息获取失败(可重试)」态(§3.7)。
      // ⚠️ 记的是 `reason`(`'timeout' | 'network' | <HTTP 状态码>`),**不是 `status`** ——
      // `SgpayHttpError` 自己没有 `status` 字段,写 `e.status` 拿到的是基类 `DomainError`
      // 的 HTTP 状态码,**恒为 400**(2026-09-05 补 E2E 时实撞:stub 回 500,这里记下 '400')。
      // 玩家侧看不出区别(retryable 只判它是不是 null),坏的是排查:**timeout 那一档最该被认出来**
      // —— 超时意味着单子很可能已经在 SGPay 侧建好了,重下会撞 10105 而不是真的重新下单。
      // `scripts/e2e-fiat-sgpay.ts` ⑯(a) 两个档位(HTTP 500 / 连接断)各钉一条。
      const updated = await patchDepositMetadata(order.id, (m) => {
        m.lastSubmitError = String(e.reason);
      }).catch(() => order);
      return { order: updated, payForm: null };
    }
    throw e;
  }

  if (res.code === 200 && res.data) {
    const form = payFormOf(res.data);
    const updated = await patchDepositMetadata(
      order.id,
      (m) => { m.payForm = payFormJson(form); m.lastSubmitError = null; },
      // externalId 带 mid 命名空间:`(channel, externalId)` 唯一约束是**全局**的,
      // 不同租户接不同 SGPay 部署时裸 `no` 可能撞号(PRD §0)。
      form.no ? { externalId: `${rt.mid}:${form.no}` } : undefined,
    );
    return { order: updated, payForm: form };
  }

  if (res.code === 10105) {
    // 订单已在 SGPay(上次下单已达、响应丢了)。查询接口**不返回支付表单字段**
    //(README §4;待确认 #13)—— metadata 里有表单就继续用,真丢了进「占位」态,
    // **不再重下**(同号重提只会再撞 10105,给重试按钮就是死循环,PRD §3.2·7)。
    const q = await sgpayQueryDeposit(rt, order.id).catch(() => null);
    const no = q?.code === 200 && q.data ? String(q.data.no ?? '') : '';
    // 「表单是否已有」只能用**锁内最新的** metadata 判(HTTP 往返期间别的路径可能刚写进来),
    // 所以判定在回调里做、结论从回写后的行上读回来,不用 HTTP 之前那份快照。
    const updated = await patchDepositMetadata(
      order.id,
      (m) => { m.pendingForm = !m.payForm; m.lastSubmitError = null; },
      no && !order.externalId ? { externalId: `${rt.mid}:${no}` } : undefined,
    ).catch(() => order);
    const existingForm = (((updated.metadata as Record<string, unknown> | null) ?? {}).payForm ?? null) as SgpayPayForm | null;
    return { order: updated, payForm: existingForm };
  }

  // 其他业务错误码:标 FAILED(条件更新 —— 并发下不许覆盖 CREDITED)+ 可读原因。
  await prisma.depositOrder.updateMany({
    where: { id: order.id, status: 'CREATED' },
    data: { status: 'FAILED' },
  });
  // failData:SGPay 的细分错误码不在顶层 code/message 里(联调 P1 实撞:-9999 之外
  // 什么都拿不到)—— 应答 data 整包留痕,拒单原因不用问客服。
  await patchDepositMetadata(order.id, (m) => {
    m.failReason = `${res.code} ${res.message}`;
    m.failData = (res.data ?? null) as Prisma.InputJsonValue;
  }).catch(() => {});
  throw new DepositError(`支付通道拒绝了这笔订单(${res.code} ${res.message || '未知原因'})`);
}

export async function createSgpayOrder(args: {
  tenantId: string; userId: string; gateway: string; amountCny: string; ip: string | null; host: string;
  /** 在哪一版页面下的单(请求体原样,不可信;只经 `depositReturnPath` 判)。 */
  from?: unknown;
}): Promise<{ order: DepositOrder; payForm: SgpayPayForm | null }> {
  await assertTenantOperationalFresh(args.tenantId);
  const tenant = await tenantById(args.tenantId);
  if (!tenant) throw new DepositError('租户不存在');
  const rt = sgpayRuntime(tenant);
  if (!rt) throw new DepositError('法币充值未开通');
  const channel = rt.channels.find((c) => c.enabled && c.code === args.gateway);
  if (!channel) throw new DepositError('该支付通道未开放');
  // 玩家真实 IP 是 SGPay 必填(文档警告无真实 IP 有刷单风险)—— 取不到拒绝建单,
  // fail-closed;TRUSTED_PROXY 在联调 checklist 里(PRD §3.2·3 / §11)。
  if (!args.ip) throw new DepositError('无法获取访问 IP,暂不能充值,请联系客服');

  let cents: bigint;
  try {
    cents = cnyToCents(args.amountCny);
  } catch {
    throw new DepositError('金额格式不正确(最多两位小数)');
  }
  if (!amountWithinChannel(cents, channel)) {
    throw new DepositError(`该通道单笔限额 ¥${channel.minCny} – ¥${channel.maxCny}`);
  }
  let lockedUsdCents: bigint;
  try {
    lockedUsdCents = fiatCentsToUsdCents(cents, rt.rateCny ?? '');
  } catch {
    throw new DepositError('本站尚未配置 CNY 牌价,暂不能充值'); // Q7 fail-closed,绝不回退静态汇率
  }

  // 滥用闸(§3.2·2):建单 = 免费让平台打 SGPay 下单接口,刷单会把我方商户号
  // 刷进对方风控黑名单(10114/10116),伤全租户 —— IP 限流按 IP 圈、换 IP 即绕,
  // 这两道按**用户**圈。日上限用滚动 24h(不引入时区口径)。
  const inflight = await prisma.depositOrder.count({
    where: { tenantId: args.tenantId, userId: args.userId, channel: SGPAY_CHANNEL, status: 'CREATED' },
  });
  if (inflight >= SGPAY_MAX_INFLIGHT_PER_USER) {
    throw new DepositError(`您有 ${inflight} 笔未支付的充值订单,请先完成支付或等其过期`);
  }
  const dayCount = await prisma.depositOrder.count({
    where: { tenantId: args.tenantId, userId: args.userId, channel: SGPAY_CHANNEL, createdAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
  });
  if (dayCount >= SGPAY_DAILY_ORDER_CAP) throw new DepositError('今日充值下单次数已达上限');

  const order = await prisma.depositOrder.create({
    data: {
      tenantId: args.tenantId,
      userId: args.userId,
      method: 'FIAT',
      channel: SGPAY_CHANNEL,
      status: 'CREATED',
      reconStatus: 'NOT_REQUIRED',
      requestedCurrency: 'CNY',
      requestedAmount: centsToCny(cents), // 归一成两位小数,发 SGPay 的就是它
      fxRate: rateToFxSnapshot(rt.rateCny ?? ''), // 锁定牌价的倒数快照(仅展示;入账不覆写)
      address: null,
      // TTL = 轮询放弃线 = 2h(Q5)。EXPIRED 由既有 deposit-expire cron 按此字段统一标。
      expiresAt: new Date(Date.now() + SGPAY_ORDER_TTL_MS),
      // `contractFee`(T10d,D21):下单那一刻这条子通道的合同费率快照(与 `lockedRate` 同一思路)——
      // 复核只读它,不读当前配置,改费率后复核老单不会按新价误报。没配 = 不写(复核判「核不了」)。
      // `returnFrom`:新版下的单才写,重试沿用它(不看重试时的请求)。
      metadata: {
        gateway: args.gateway, lockedRate: rt.rateCny, lockedUsdCents: lockedUsdCents.toString(), ...contractFeeSnapshotField(rt, args.gateway),
        ...(depositReturnPath(args.from, tenant.config) === '/v2/deposit' ? { returnFrom: 'v2' } : {}),
      },
    },
  });
  return submitSgpayOrder(order, rt, { ip: args.ip, host: args.host, tenantConfig: tenant.config });
}

/** 玩家对「支付信息获取失败」态的重试:同 order_no 重新下单,绝不换号(10105 是 SGPay 侧幂等锚)。 */
export async function retrySgpayOrder(args: {
  tenantId: string; userId: string; orderId: string; ip: string | null; host: string;
}): Promise<{ order: DepositOrder; payForm: SgpayPayForm | null }> {
  const order = await prisma.depositOrder.findFirst({
    where: { id: args.orderId, tenantId: args.tenantId, userId: args.userId, channel: SGPAY_CHANNEL },
  });
  if (!order) throw new DepositError('充值订单不存在');
  if (order.status !== 'CREATED') throw new DepositError('订单已不在待支付状态');
  if (!args.ip) throw new DepositError('无法获取访问 IP,暂不能充值,请联系客服');
  const tenant = await tenantById(args.tenantId);
  if (!tenant) throw new DepositError('租户不存在');
  const rt = sgpayRuntime(tenant);
  if (!rt) throw new DepositError('法币充值未开通');
  return submitSgpayOrder(order, rt, { ip: args.ip, host: args.host, tenantConfig: tenant.config });
}

async function loadOrder(orderId: string, tenantId?: string): Promise<DepositOrder> {
  const order = await prisma.depositOrder.findUnique({ where: { id: orderId } });
  if (!order) throw new DepositError('充值订单不存在');
  if (tenantId && order.tenantId !== tenantId) throw new DepositError('充值订单不存在'); // tenant isolation
  return order;
}

// ---- CRYPTO: confirm-then-credit ---------------------------------------
export async function confirmCryptoDeposit(args: {
  orderId: string; txHash: string; amount?: string; confirmations?: number;
  /**
   * **人工入账 / 冲正的审计,与入账同一个事务**(T17,2026-09-19)。自动路径(链上监听 / 回调 / 轮询)不传,行为不变。
   * 只在「状态真的被改了」之后写 —— 幂等短路(已入账 / 已冲正)不写;写不进去 → 入账整体回滚,钱不动。
   */
  audit?: AuditInput;
  /** 人工入账的入账前复检(T11):在入账事务内、订单行锁之后执行,抛错即整笔不入账。自动路径不传。 */
  guard?: DepositCreditGuard;
}): Promise<DepositOrder> {
  const order = await loadOrder(args.orderId);
  if (order.method !== 'CRYPTO') throw new DepositError('订单不是加密充值');
  if (order.status === 'CREDITED' && !args.guard) return order; // idempotent(人工入账带 guard:交给 guard 拒)

  const confirmations = args.confirmations ?? CRYPTO_CONFIRMATIONS;
  // Credit the ACTUAL received amount (handles under/overpay). 换算口径抽进纯层 `cryptoOrderUsd`(T11:上限判定共用)。
  const calc = cryptoOrderUsd(order, args.amount);
  if (!calc.ok) throw new DepositError(calc.message);
  const { usdCents, human } = calc;

  if (confirmations < CRYPTO_CONFIRMATIONS) {
    return prisma.depositOrder.update({
      where: { id: order.id },
      data: { status: 'CONFIRMING', txHash: args.txHash, confirmations },
    });
  }

  let eventId: string | null = null; // deposit.credited 的事件 id,post-commit immediate 投递用(#170)
  // 该玩家第几笔已入账充值(#171)+ **当天**第几笔(批 1),都在入账事务内算定。
  let depositIndex: { index: number; indexToday: number } | undefined;
  // 抵平解除的产出(T22):事务内赋值、事务外读它报恢复告警 —— 与上面两个同一形状。
  let holdCleared: FundsHoldReason | null = null;
  const credited = await prisma.$transaction(async (tx) => {
    // Lock the order row + re-check status INSIDE the tx: the outer `order.status`
    // is a pre-tx snapshot, so a concurrent/replayed confirm (webhook at-least-once,
    // or admin credit racing the callback) would otherwise both pass the guard and
    // double-credit. FOR UPDATE serializes them; the loser sees CREDITED and returns.
    await tx.$queryRaw`SELECT id FROM "DepositOrder" WHERE id = ${order.id} FOR UPDATE`;
    if (args.guard) await args.guard(tx); // 人工入账的入账前复检:锁内、先于「已入账」的幂等短路(T11)
    const fresh = await tx.depositOrder.findUnique({ where: { id: order.id }, select: { status: true } });
    if (fresh?.status === 'CREDITED') return null; // already credited under the lock
    // DEP-7: per-order idempotency (order.status) doesn't catch a (buggy/compromised)
    // gateway reporting the SAME txHash against two different order ids — that would
    // double-credit the same on-chain funds. Reject if this txHash already credited
    // another order for this tenant.
    const otherCredited = await tx.depositOrder.findFirst({
      where: { tenantId: order.tenantId, txHash: args.txHash, status: 'CREDITED', id: { not: order.id } },
      select: { id: true },
    });
    if (otherCredited) throw new DepositError('该交易号已用于其他充值订单');
    const userAcc = await getOrCreateAccount(tx, { tenantId: order.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: order.userId });
    const extAcc = await getOrCreateAccount(tx, { tenantId: order.tenantId, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
    const entry = await postJournal(tx, {
      tenantId: order.tenantId,
      type: 'DEPOSIT',
      reference: order.id,
      // 锚 = 订单号:一张充值单只许入账一次。与法币入账用同一个键格式 ——
      // 两条路都是「把这张单入账」,同一件事,不该因为走了哪条路就变成两笔。
      idempotencyKey: `deposit:credit:${order.id}`,
      metadata: { method: 'CRYPTO', channel: order.channel, sourceCurrency: order.requestedCurrency, sourceAmount: human, txHash: args.txHash },
      postings: [
        { account: extAcc, amount: -usdCents },
        { account: userAcc, amount: usdCents },
      ],
    });
    // **抵平自动解除**(T08,PRD §3.3):入账落账之后判一次 —— 负余额被充平了就把
    // 资金保护态那三列清空,**同事务**(分开写的话存在"钱到了、还提不出去"的窗口)。
    // 判定单源 `fundsHoldSpec`;`unanchored_credit` 那一档**不会**被它解除,只能人工。
    // 余额从账户行现读:`postJournal` 刚更新过它,而玩家账户是有主账户、恒为实时值。
    // 解除的**返回值要接住**(T22):`negative_balance` 那一档解开时,还要把当初为它
    // 发出去的那条运维告警报恢复 —— 只写报警那一半的形态是「他早就还清了,而告警一直
    // 挂着,下一次真出事被当成那条还没消」。**三条入账路径各接一次**(纪律 ②⁷)。
    holdCleared = await clearFundsHoldOnCredit(tx, {
      tenantId: order.tenantId, userId: order.userId,
      balanceCents: (await tx.account.findUnique({ where: { id: userAcc.id }, select: { balance: true } }))?.balance ?? 0n,
    });
    // deposit.credited **与入账同事务**(#163):它是充值奖励/里程碑的触发底座,
    // 失去它=静默停发。没有事件就没有这笔入账。
    depositIndex = await depositIndexInTx(tx, order.tenantId, order.userId, order.id);
    eventId = (await AnalyticsEvents.depositCredited(tx, { tenantId: order.tenantId, userId: order.userId, usdCents, method: 'crypto', network: order.network, orderId: order.id, depositIndex: depositIndex.index, depositIndexToday: depositIndex.indexToday, currency: order.requestedCurrency })).id;
    const updated = await tx.depositOrder.update({
      where: { id: order.id },
      data: {
        status: 'CREDITED', reconStatus: 'NOT_REQUIRED',
        txHash: args.txHash, confirmations,
        creditedUsdCents: usdCents, fxRate: usdRate(order.requestedCurrency),
        creditJournalId: entry.id, paidAt: new Date(), creditedAt: new Date(),
      },
    });
    if (args.audit) await writeAudit({ ...args.audit, tx }); // 人工入账的审计与入账同事务(T17)
    return updated;
  });
  if (!credited) return loadOrder(args.orderId); // idempotent: another caller credited it
  // 充值奖励:**唯一路径 = L3 规则引擎**(promo-executor 订阅者,immediate 投递,见下一行)。
  // 旧 applyDepositBonus 直调已于退役批次2删除 —— 双轨是重构期的脚手架,等价性验证完就拆。
  // 推广里程碑由 `referral-milestone` 订阅者接 `deposit.credited`(2026-07-25 L2 双轨退役)。
  await dispatchDepositCreditedNow(eventId); // 已切 dispatch 的租户走这条,免 15s 批扫描延迟(#170)
  // 欠款抵平 → 把当初那条欠款告警报恢复(T22)。**只在真的解除了 `negative_balance`
  // 时调**:充了没充够时 `clearFundsHoldOnCredit` 返回 null,提前报「好了」比不报更糟。
  if (holdCleared === 'negative_balance') {
    await clearNegativeBalanceAlert(credited.tenantId, credited.userId).catch(() => {});
  }
  await evaluateDepositRisk({ tenantId: credited.tenantId, userId: credited.userId, amountCents: credited.creditedUsdCents, currency: ACCOUNT_CURRENCY }).catch((e) => noteRiskEvalFailure('deposit', credited.tenantId, e));
  // deposit.credited 已挪进入账事务(#163),不再 post-commit 补发
  await notifyDepositCredited(credited.tenantId, credited.userId, `${human} ${order.requestedCurrency}`);
  return credited;
}

// ---- REAL crypto: address-driven confirm-then-credit (self-custody) -----
// The watcher calls this for every USDT/USDC Transfer to one of our derived
// addresses. Idempotent on (channel, externalId=txHash:logIndex). Credits USD
// cents once required confirmations are reached; below that it records CONFIRMING.

const DEPOSIT_MIN_USD_CENTS = toMinorUnits(String(process.env.DEPOSIT_MIN_USD ?? '1'), ACCOUNT_CURRENCY); // string-exact USD→cents (no float *100)

export interface CreditCryptoResult {
  status: 'credited' | 'confirming' | 'skipped';
  reason?: string;
  orderId?: string;
}

/**
 * 同一交易号下**全平台**的充值单(TRON 按回执逐笔入账的判定输入,T8i)。
 *
 * 刻意跨租户:同一笔链上交易可以同时打到两个租户的地址,旧键时代的串单正是「订单挂 A 租户、分录记 B 租户」;
 * 只看本租户就看不见要拦的那张。结果只喂给 `allocateTronTx` 做入账 / 跳过 / 拦下的判定,不给任何租户展示。
 * 顺带核每张已入账单「单上的玩家 = 入账分录里玩家那一腿的玩家」(被串过的旧单拦截,口径 4)。
 */
async function tronTxOrderFacts(db: Prisma.TransactionClient, channel: string, txHash: string): Promise<TronTxOrderFact[]> {
  const rows = await db.depositOrder.findMany({
    where: { channel, txHash: { in: txHashVariants(txHash) } },
    select: {
      id: true, tenantId: true, userId: true, externalId: true, status: true, address: true, tokenContract: true,
      receivedBaseUnits: true, metadata: true, creditJournalId: true,
    },
  });
  const journalIds = rows.map((r) => r.creditJournalId).filter((v): v is string => !!v);
  const legs = journalIds.length
    ? await db.posting.findMany({
      where: { journalEntryId: { in: journalIds } },
      select: { journalEntryId: true, account: { select: { tenantId: true, userId: true, type: true } } },
    })
    : [];
  return rows.map((r) => {
    const userLegs = legs.filter((l) => l.journalEntryId === r.creditJournalId && l.account.type === 'USER');
    const journalMismatch = r.creditJournalId !== null
      && (userLegs.length === 0 || userLegs.some((l) => l.account.userId !== r.userId || l.account.tenantId !== r.tenantId));
    return {
      id: r.id, externalId: r.externalId, status: r.status, address: r.address, tokenContract: r.tokenContract,
      receivedBaseUnits: r.receivedBaseUnits,
      skippedBelowMin: (r.metadata as Record<string, unknown> | null)?.skipped === 'below_min',
      journalMismatch,
    };
  });
}

/**
 * 链上入账被拦下(整笔交人工)→ 运维告警(全站唯一出口 `opsAlert.fireAlert`,按交易号节流),外加一行服务端日志。
 * 告警不抛错、不影响扫链;调用方的返回值另带 `tron_tx_blocked` / `failed_order_mismatch`,重扫结果里记进「其它跳过」。
 */
async function noteChainCreditBlocked(a: { network: DepositNetwork; txHash: string; why: string; orderId: string; kind: string }): Promise<void> {
  console.error(`[deposits] 链上入账被拦下 network=${a.network} tx=${a.txHash} kind=${a.kind} order=${a.orderId}`);
  await fireAlert({
    key: `deposit-chain-blocked:${a.network}:${a.txHash}`,
    severity: 'critical',
    title: `充值入账被拦下:${a.network} 同一交易里有对不上的旧单,整笔暂停自动入账`,
    detail: `交易 ${a.txHash} · 原因:${a.why} · 相关订单 ${a.orderId}。这笔交易里的转账一律不自动入账,需人工核对订单与分录后处置。`,
  }).catch(() => {});
}

export async function creditCryptoTransfer(args: {
  network: DepositNetwork;
  /**
   * **这笔转账是哪个代币**(2026-09-01 盘点 F7:一链一币 → 一链多币)。
   *
   * 必填,而且**必须由调用方从链上那条日志推出来**,不能按「这条链的代币」取 ——
   * 一条链上现在有多个币,小数位还可能不同(USDT/USDC 是 6 位,DAI 是 18 位)。
   * 按链取的话,一笔 DAI 会被当成 6 位小数算,**金额直接放大一万亿倍**。
   */
  token: TokenConfig;
  txHash: string; logIndex: number;
  toAddress: string; baseUnits: bigint; confirmations: number;
  /**
   * **人工入账 / 冲正的审计,与入账同一个事务**(T17,2026-09-19)。自动路径(链上监听 / 回调 / 轮询)不传,行为不变。
   * 只在「状态真的被改了」之后写 —— 幂等短路(已入账 / 已冲正)不写;写不进去 → 入账整体回滚,钱不动。
   */
  audit?: AuditInput;
  /** 人工补记的入账前复检(T11):在入账事务的最前面执行(链上哈希全平台只入一次,锁内再查一次),抛错即整笔不入账。自动路径不传。 */
  guard?: DepositCreditGuard;
  /**
   * **TRON 按回执逐笔入账**(T8i):TRON 扫链 / 重扫传这笔交易回执里解析出的全部转账(`tronRead.tronTransfersOfLogs`),
   * `logIndex` 即回执下标。传了就:键用 `交易号#下标`(`tronDepositExternalId`,与旧的 `交易号:数字` 不同)、
   * 入账事务里先取「按交易号」的 advisory 锁(与人工补记同一把)、原防重组闸换成按件数抵扣(`allocateTronTx`)、
   * 同一交易有被串过的旧单 → 整笔不入账并告警。不传(EVM 路径、人工补记)行为不变。
   */
  tronReceipt?: { transfers: readonly TronReceiptTransfer[] };
}): Promise<CreditCryptoResult> {
  // 🔴 Testnet value isolation: never credit testnet tokens in production.
  if (!isNetworkAllowed(args.network)) return { status: 'skipped', reason: 'network_not_allowed' };
  const cfg = networkConfig(args.network);
  const family = cfg.family;

  const addr = await prisma.depositAddress.findUnique({ where: { family_address: { family, address: args.toAddress } } });
  if (!addr) return { status: 'skipped', reason: 'address_not_owned' };

  const channel = args.network.toLowerCase();
  const receipt = args.tronReceipt ?? null;
  if (receipt) {
    // 回执里下标 i 那一笔必须就是本笔(收款地址 + 合约 + 金额)—— 调用方从回执里取的,对不上说明拼错了,不入。
    const t = receipt.transfers.find((x) => x.logIndex === args.logIndex);
    if (!t || t.to !== tronToHex20(args.toAddress) || t.token !== tronToHex20(args.token.contract) || t.baseUnits !== args.baseUnits) {
      return { status: 'skipped', reason: 'receipt_mismatch' };
    }
  }
  const externalId = receipt ? tronDepositExternalId(args.txHash, args.logIndex) : `${args.txHash}:${args.logIndex}`;
  // **按这笔转账自己的代币算小数位**,不是按链算 —— DAI 18 位 vs USDT 6 位,
  // 取错的后果是金额差一万亿倍。
  const usdCents = usdCentsFromBaseUnits(args.baseUnits, args.token.decimals);
  // Per-tenant minimum deposit (falls back to env default).
  const tenantForMin = await tenantById(addr.tenantId);
  const minCents = tenantForMin ? toMinorUnits(String(tenantMinDepositUsd(tenantForMin)), ACCOUNT_CURRENCY) : DEPOSIT_MIN_USD_CENTS;
  if (usdCents < minCents) {
    // **留一条痕**(2026-08-11 盘点补)。此前这里直接 return —— 钱到了地址,却
    // **既不入账、也不建单、也不告警**:玩家在充值页看不到、运营在订单页也看不到,
    // 双方都以为「没转过来」。这正是「静默失败是最坏形态」那条判据的标本。
    //
    // 只对**至少值一分钱**的转账留痕:低于一分的是灰尘(公链上常见的骚扰转账,
    // 逐笔建单会把订单页刷满,真信号反而被埋掉)。这条线用的是既有的「向下取整到分」
    // 口径,不是新发明的阈值。**接受的风险**:极端情况下有人用「刚好一分」的转账刷单,
    // 上限是他自己的 gas —— 比起真实玩家的钱静默消失,这个代价更小。
    if (usdCents >= 1n) {
      if (receipt) {
        // 旧键下已有这笔的失败留痕(或已入账)→ 不再按新键多留一张;整笔被拦 → 不留痕、告警(交人工)。
        const alloc = allocateTronTx(args.txHash, receipt.transfers, await tronTxOrderFacts(prisma, channel, args.txHash), { failedOffsets: true });
        const v = tronTransferVerdict(alloc, args.logIndex);
        if (v === 'blocked') {
          await noteChainCreditBlocked({ network: args.network, txHash: args.txHash, why: BLOCK_REASON[alloc.blocked!.kind], orderId: alloc.blocked!.orderId, kind: alloc.blocked!.kind });
          return { status: 'skipped', reason: 'tron_tx_blocked' };
        }
        if (v === 'offset') return { status: 'skipped', reason: 'below_min' };
      }
      await prisma.depositOrder.create({
        data: {
          tenantId: addr.tenantId, userId: addr.userId, method: 'CRYPTO', channel, externalId,
          status: 'FAILED', address: args.toAddress, network: args.network, tokenContract: args.token.contract,
          txHash: args.txHash, logIndex: args.logIndex, receivedBaseUnits: args.baseUnits,
          requestedCurrency: args.token.symbol, requestedAmount: formatBaseUnits(args.baseUnits, args.token.decimals),
          confirmations: args.confirmations,
          // 金额用「分」直接给,展示层再换算 —— 这里不引 money 的展示函数,避免为一条留痕多一条依赖。
          metadata: { skipped: 'below_min', minUsdCents: minCents.toString(), receivedUsdCents: usdCents.toString() },
        },
      }).catch(() => {}); // 同一笔重复扫到时唯一约束会挡,留痕失败不该影响扫链
    }
    return { status: 'skipped', reason: 'below_min' };
  }
  const human = formatBaseUnits(args.baseUnits, args.token.decimals);

  // 真的有一笔转入落在这个地址上 → **从此永久监听**,不再靠「玩家最近打开过充值页」续期。
  // 这一行是上面 `PERMANENT_WATCH` 那段注释说的那个修复点:
  // 老玩家直接从交易所转账时地址是冷的,而这一笔本身就证明了它是活的。
  await prisma.depositAddress.update({ where: { id: addr.id }, data: { watchUntil: PERMANENT_WATCH } }).catch(() => {});

  // Not enough confirmations yet — record/refresh a CONFIRMING order, don't credit.
  if (args.confirmations < cfg.confirmations) {
    const existing = await prisma.depositOrder.findUnique({ where: { channel_externalId: { channel, externalId } } });
    if (existing) {
      // **内容没变就不写库**(D-487,T27b;与 payoutWatcher.noteCheckIssue 同一做法)—— 每轮扫链
      // 都会到这里,原来无条件 update 会把 `updatedAt` 刷新,导致「充值长时间确认中」卡单线
      // 永远看不到真卡住的单(对账页恒零)。CREATED→CONFIRMING 是状态变化,必须照写;
      // 已在 CONFIRMING 且确认数没推进才是「内容没变」的那一格。
      const unchanged = existing.status === 'CONFIRMING' && existing.confirmations === args.confirmations;
      if (!unchanged && (existing.status === 'CREATED' || existing.status === 'CONFIRMING')) {
        await prisma.depositOrder.update({ where: { id: existing.id }, data: { status: 'CONFIRMING', confirmations: args.confirmations } });
      }
    } else {
      await prisma.depositOrder.create({
        data: {
          tenantId: addr.tenantId, userId: addr.userId, method: 'CRYPTO', channel, externalId,
          status: 'CONFIRMING', address: args.toAddress, network: args.network, tokenContract: args.token.contract,
          txHash: args.txHash, logIndex: args.logIndex, receivedBaseUnits: args.baseUnits,
          requestedCurrency: args.token.symbol, requestedAmount: human, confirmations: args.confirmations,
        },
      }).catch(() => {}); // race: another pass created it
    }
    return { status: 'confirming', reason: `${args.confirmations}/${cfg.confirmations}` };
  }

  // Confirmed → idempotent credit.
  let eventId: string | null = null; // deposit.credited 的事件 id,post-commit immediate 投递用(#170)
  // 该玩家第几笔已入账充值(#171)+ **当天**第几笔(批 1),都在入账事务内算定。
  let depositIndex: { index: number; indexToday: number } | undefined;
  // 抵平解除的产出(T22):事务内赋值、事务外读它报恢复告警 —— 与上面两个同一形状。
  let holdCleared: FundsHoldReason | null = null;
  // 入账事务里判出「整笔拦下」/「失败留痕单对不上」时带出来,事务外告警(告警不许回滚、也不许卡住事务)。
  let blocked = null as TronTxBlock | null;
  let failedMismatch = null as string | null;
  const credited = await prisma.$transaction(async (tx) => {
    if (args.guard) await args.guard(tx); // 人工补记的入账前复检:事务最前面(哈希锁在它里面取)
    if (receipt) {
      // **与人工补记同一把「按交易号」的锁**(`manualDepositRun.txHashGuard`):新键 `交易号#下标` 与人工补记的旧键
      // `交易号:N` 永远不相撞,唯一约束挡不住二者并发;锁住之后,后到的一方读得到先到的一方已提交的单(按件数抵扣 / 哈希判重)。
      // 同一交易的两路自动入账(扫链 + 重扫)也在这里串行,抵扣结论稳定。
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`manual-deposit-txhash:${normalizeTxHash(args.txHash)}`}, 0))`;
      const alloc = allocateTronTx(args.txHash, receipt.transfers, await tronTxOrderFacts(tx, channel, args.txHash), { failedOffsets: false });
      const v = tronTransferVerdict(alloc, args.logIndex);
      if (v === 'blocked') { blocked = alloc.blocked; return null; }
      if (v === 'offset') return null; // 旧键下已入过账的同形转账(按件数抵扣)—— 与「已入账」同一结局
    }
    let existing = await tx.depositOrder.findUnique({ where: { channel_externalId: { channel, externalId } } });
    if (existing) {
      // Lock the order row + re-read under the lock: without this, two concurrent
      // credits (scan tick + admin manual-credit, or overlapping scan passes) both
      // read status=CONFIRMING, both pass the CREDITED guard, and both credit via
      // update (same-row update never trips the (channel,externalId) unique). FOR
      // UPDATE serializes them; the loser re-reads CREDITED and returns null.
      await tx.$queryRaw`SELECT id FROM "DepositOrder" WHERE id = ${existing.id} FOR UPDATE`;
      existing = await tx.depositOrder.findUnique({ where: { id: existing.id } });
    }
    if (existing?.status === 'CREDITED') return null; // already credited — idempotent
    // **失败留痕单不许被别的钱改成已入账**(T8i 口径 8):命中的失败单若与本笔不是同一笔钱(地址 / 金额 / 合约
    // 任一不同)就不动它。旧键 `交易号:0` 时代正是这里把 A 的低于最低额留痕单改成「已入账」,钱却记给了 B。
    if (existing?.status === 'FAILED' && (existing.address !== args.toAddress || existing.receivedBaseUnits !== args.baseUnits
      || (existing.tokenContract !== null && existing.tokenContract.toLowerCase() !== args.token.contract.toLowerCase()))) {
      failedMismatch = existing.id;
      return null;
    }
    // Reorg guard (DEP-6): a chain reorg can re-mine the same transfer at a different
    // logIndex → a new externalId → the (channel,externalId) idempotency misses and the
    // SAME funds credit twice. Before crediting a brand-new externalId, skip if these
    // exact funds (same tx + address + amount) were already credited under any externalId.
    // TRON 按回执入账时这道闸由上面的按件数抵扣接管(它会把「同交易同地址同金额」的第二笔也吞掉,T8i ④)。
    if (!existing && !receipt) {
      const priorCredit = await tx.depositOrder.findFirst({
        where: { channel, txHash: args.txHash, address: args.toAddress, receivedBaseUnits: args.baseUnits, status: 'CREDITED' },
        select: { id: true },
      });
      if (priorCredit) return null;
    }
    const userAcc = await getOrCreateAccount(tx, { tenantId: addr.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: addr.userId });
    const extAcc = await getOrCreateAccount(tx, { tenantId: addr.tenantId, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
    const entry = await postJournal(tx, {
      tenantId: addr.tenantId, type: 'DEPOSIT', reference: existing?.id ?? externalId,
      // 锚 = **链上事件本身**(`交易号:日志位`),不是订单号 —— 扫链这条路
      // 可能在订单还不存在时就跑到(玩家没打开过充值页),那时没有订单可锚。
      idempotencyKey: `deposit:chain:${channel}:${externalId}`,
      metadata: { method: 'CRYPTO', network: args.network, token: args.token.symbol, contract: args.token.contract, txHash: args.txHash, logIndex: args.logIndex, sourceAmount: human },
      postings: [
        { account: extAcc, amount: -usdCents },
        { account: userAcc, amount: usdCents },
      ],
    });
    // **抵平自动解除**(T08,PRD §3.3):入账落账之后判一次 —— 负余额被充平了就把
    // 资金保护态那三列清空,**同事务**(分开写的话存在"钱到了、还提不出去"的窗口)。
    // 判定单源 `fundsHoldSpec`;`unanchored_credit` 那一档**不会**被它解除,只能人工。
    // 余额从账户行现读:`postJournal` 刚更新过它,而玩家账户是有主账户、恒为实时值。
    // 解除的**返回值要接住**(T22):`negative_balance` 那一档解开时,还要把当初为它
    // 发出去的那条运维告警报恢复 —— 只写报警那一半的形态是「他早就还清了,而告警一直
    // 挂着,下一次真出事被当成那条还没消」。**三条入账路径各接一次**(纪律 ②⁷)。
    holdCleared = await clearFundsHoldOnCredit(tx, {
      tenantId: addr.tenantId, userId: addr.userId,
      balanceCents: (await tx.account.findUnique({ where: { id: userAcc.id }, select: { balance: true } }))?.balance ?? 0n,
    });
    const data = {
      status: 'CREDITED' as const, reconStatus: 'NOT_REQUIRED' as const,
      confirmations: args.confirmations, txHash: args.txHash, logIndex: args.logIndex,
      network: args.network, tokenContract: args.token.contract, receivedBaseUnits: args.baseUnits,
      creditedUsdCents: usdCents, fxRate: 1, creditJournalId: entry.id,
      paidAt: new Date(), creditedAt: new Date(),
    };
    const orderRow = existing
      ? await tx.depositOrder.update({ where: { id: existing.id }, data })
      : await tx.depositOrder.create({
          data: {
            tenantId: addr.tenantId, userId: addr.userId, method: 'CRYPTO', channel, externalId,
            address: args.toAddress, requestedCurrency: args.token.symbol, requestedAmount: human, ...data,
          },
        });
    // deposit.credited 与入账同事务(#163)。挪到 order 行之后:payload 要带 orderId
    // (#166 补漏谓词),同事务内先后无碍原子性。
    depositIndex = await depositIndexInTx(tx, addr.tenantId, addr.userId, orderRow.id);
    eventId = (await AnalyticsEvents.depositCredited(tx, { tenantId: addr.tenantId, userId: addr.userId, usdCents, method: 'crypto', network: args.network, orderId: orderRow.id, depositIndex: depositIndex.index, depositIndexToday: depositIndex.indexToday, currency: orderRow.requestedCurrency })).id;
    if (args.audit) await writeAudit({ ...args.audit, tx }); // 人工补记的审计与入账同事务(T17)
    return orderRow;
  }).catch((e) => {
    // Unique (channel, externalId) race — another writer credited it first.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
    throw e;
  });

  if (blocked) {
    await noteChainCreditBlocked({ network: args.network, txHash: args.txHash, why: BLOCK_REASON[blocked.kind], orderId: blocked.orderId, kind: blocked.kind });
    return { status: 'skipped', reason: 'tron_tx_blocked' };
  }
  if (failedMismatch) {
    await noteChainCreditBlocked({
      network: args.network, txHash: args.txHash, orderId: failedMismatch, kind: 'failed_order_mismatch',
      why: '入账键命中了一张失败留痕单,而它与这笔转账不是同一笔钱(地址 / 金额 / 合约不同)—— 不改写它',
    });
    return { status: 'skipped', reason: 'failed_order_mismatch' };
  }
  if (!credited) return { status: 'skipped', reason: 'already_credited' };

  // Best-effort side effects (never block the credit).
  // 充值奖励唯一路径 = promo-executor(immediate 投递,退役批次2)。
  // 推广里程碑由 `referral-milestone` 订阅者接 `deposit.credited`(2026-07-25 L2 双轨退役)。
  await dispatchDepositCreditedNow(eventId); // 已切 dispatch 的租户走这条,免 15s 批扫描延迟(#170)
  // 欠款抵平 → 把当初那条欠款告警报恢复(T22)。**只在真的解除了 `negative_balance`
  // 时调**:充了没充够时 `clearFundsHoldOnCredit` 返回 null,提前报「好了」比不报更糟。
  if (holdCleared === 'negative_balance') {
    await clearNegativeBalanceAlert(credited.tenantId, credited.userId).catch(() => {});
  }
  await evaluateDepositRisk({ tenantId: credited.tenantId, userId: credited.userId, amountCents: credited.creditedUsdCents, currency: ACCOUNT_CURRENCY }).catch((e) => noteRiskEvalFailure('deposit', credited.tenantId, e));
  // deposit.credited 已挪进入账事务(#163),不再 post-commit 补发
  await notifyDepositCredited(credited.tenantId, credited.userId, `${human} ${args.token.symbol}(${cfg.label})`);
  return { status: 'credited', orderId: credited.id };
}

// ---- FIAT: confirm-then-credit (identical model to crypto) -------------
// Credit ONLY after the funds-arrival confirmation — either a real-time gateway
// webhook (fiat_received) or a matched bank settlement line. No pre-credit, so
// no in-transit RECEIVABLE and no withdrawal freeze: every credited balance is
// real money already received. `via` records how arrival was confirmed.
/**
 * 已入账的 sgpay 单又收到一次到账 —— 判它是不是**同一笔**(FP-03,2026-09-04)。
 *
 * 「只入账一次」是幂等要求,对的;错的是一笔**单号或金额明显不同**的重复到账
 * 连一行记录都不留,而我方还向 SGPay 回了 `ok`。PO 2026-09-04 裁定:
 * 同一订单号不能二次付款 —— 所以这是异常事件,静默吞掉等于唯一一次发现机会也没了。
 *
 * 判定口径在纯层(`sgpaySpec.arrivalDiff`,有单测);这里只负责喂数据和接线。
 * **不改任何入账行为** —— 无论同不同,都不会再记一笔账。
 */
async function noteIfDuplicateArrival(order: DepositOrder, args: {
  payerRef?: string; receivedAmount?: string; via?: DepositArrivalVia;
  gatewayMeta?: { providerNo?: string };
}): Promise<void> {
  if (order.channel !== SGPAY_CHANNEL) return; // mock / 结算导入路径一行不改
  const incoming = {
    providerNo: args.gatewayMeta?.providerNo ?? args.payerRef,
    receivedAmount: args.receivedAmount,
  };
  const diff = arrivalDiff(recordedArrival(order.metadata as Record<string, unknown> | null), incoming);
  if (!diff) return; // 同一笔的重发(SGPay 正常重试),或缺证据判不了 —— 都不叫人
  await noteDuplicateSgpayArrival({
    tenantId: order.tenantId, orderId: order.id, diff, via: args.via ?? 'webhook',
  }).catch(() => {});
}

export async function creditFiatDeposit(args: {
  orderId: string; tenantId?: string; payerRef?: string; via?: DepositArrivalVia; settlementLineId?: string;
  receivedAmount?: string; receivedCurrency?: string; // the CONFIRMED funds-arrival amount
  /** sgpay 单的通道侧信息(手续费/付款人/剔除 sign 的回调快照),入账事务内并进 metadata。 */
  gatewayMeta?: { fee?: string; payerName?: string; providerNo?: string; queryHasSign?: boolean; snapshot?: Record<string, unknown> };
  /**
   * **人工入账 / 冲正的审计,与入账同一个事务**(T17,2026-09-19)。自动路径(链上监听 / 回调 / 轮询)不传,行为不变。
   * 只在「状态真的被改了」之后写 —— 幂等短路(已入账 / 已冲正)不写;写不进去 → 入账整体回滚,钱不动。
   */
  audit?: AuditInput;
  /** 人工入账的入账前复检(T11):在入账事务内、订单行锁之后执行,抛错即整笔不入账。自动路径不传。 */
  guard?: DepositCreditGuard;
}): Promise<DepositOrder> {
  const order = await loadOrder(args.orderId, args.tenantId);
  if (order.method !== 'FIAT') throw new DepositError('订单不是法币充值');
  if (order.status === 'CREDITED' && !args.guard) {
    await noteIfDuplicateArrival(order, args); // 幂等照旧;但**不同的**那一笔要留痕 + 叫人(FP-03)
    return order; // idempotent
  }

  // Credit the amount that ACTUALLY arrived (from the gateway webhook or the matched
  // bank settlement line), NOT the amount the user typed at order creation. Without
  // this binding a user could request a huge order and pay a tiny amount, yet be
  // credited the full requested figure (DEP-1). Falls back to requested only when no
  // confirmed amount is supplied (legacy/mock); real integrations always supply it.
  // 换算口径抽进纯层 `fiatCreditUsd`(T11):人工入账入口的上限判定与这里**共用同一个函数**,
  // 各算一遍的形态是「上限按 A 口径判、入账按 B 口径入」。sgpay 分支的规则(锁定牌价 / 必带实付 / MISMATCH)原样在那里。
  const isSgpay = order.channel === SGPAY_CHANNEL;
  const calc = fiatCreditUsd(order, { amount: args.receivedAmount, currency: args.receivedCurrency });
  if (!calc.ok) throw new DepositError(calc.message);
  const { usdCents, sgpayMismatch, creditAmount, creditCurrency } = calc;

  let eventId: string | null = null; // deposit.credited 的事件 id,post-commit immediate 投递用(#170)
  // 该玩家第几笔已入账充值(#171)+ **当天**第几笔(批 1),都在入账事务内算定。
  let depositIndex: { index: number; indexToday: number } | undefined;
  // 抵平解除的产出(T22):事务内赋值、事务外读它报恢复告警 —— 与上面两个同一形状。
  let holdCleared: FundsHoldReason | null = null;
  const credited = await prisma.$transaction(async (tx) => {
    // Lock the order row + re-check status INSIDE the tx: the outer `order.status` is a
    // pre-tx snapshot, so a concurrent/replayed credit (gateway webhook at-least-once, or
    // a webhook racing a settlement match) would otherwise both pass the guard and
    // double-credit. FOR UPDATE serializes them; the loser sees CREDITED and returns.
    await tx.$queryRaw`SELECT id FROM "DepositOrder" WHERE id = ${order.id} FOR UPDATE`;
    if (args.guard) await args.guard(tx); // 人工入账的入账前复检:锁内、先于「已入账」的幂等短路(T11)
    const fresh = await tx.depositOrder.findUnique({ where: { id: order.id }, select: { status: true, metadata: true } });
    if (fresh?.status === 'CREDITED') {
      // Another caller already credited (e.g. a webhook won the race). If THIS call is a
      // settlement match, still reconcile its line (idempotent; updateMany won't abort
      // the tx on a missing id) so it isn't left dangling as an unmatched settlement.
      if (args.settlementLineId) {
        await tx.settlementLine.updateMany({ where: { id: args.settlementLineId, matched: false }, data: { matched: true, matchedOrderId: order.id } });
      }
      return null; // already credited under the lock
    }
    const userAcc = await getOrCreateAccount(tx, { tenantId: order.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: order.userId });
    const extAcc = await getOrCreateAccount(tx, { tenantId: order.tenantId, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
    const entry = await postJournal(tx, {
      tenantId: order.tenantId,
      type: 'DEPOSIT',
      reference: order.id,
      idempotencyKey: `deposit:credit:${order.id}`, // 与加密入账同一格式,见那一处的说明
      metadata: { method: 'FIAT', channel: order.channel, via: args.via ?? 'webhook', sourceCurrency: creditCurrency, sourceAmount: creditAmount, requestedAmount: order.requestedAmount, requestedCurrency: order.requestedCurrency, payerRef: args.payerRef ?? null },
      postings: [
        { account: extAcc, amount: -usdCents },
        { account: userAcc, amount: usdCents },
      ],
    });
    if (args.settlementLineId) {
      await tx.settlementLine.update({ where: { id: args.settlementLineId }, data: { matched: true, matchedOrderId: order.id } });
    }
    // **抵平自动解除**(T08,PRD §3.3):入账落账之后判一次 —— 负余额被充平了就把
    // 资金保护态那三列清空,**同事务**(分开写的话存在"钱到了、还提不出去"的窗口)。
    // 判定单源 `fundsHoldSpec`;`unanchored_credit` 那一档**不会**被它解除,只能人工。
    // 余额从账户行现读:`postJournal` 刚更新过它,而玩家账户是有主账户、恒为实时值。
    // 解除的**返回值要接住**(T22):`negative_balance` 那一档解开时,还要把当初为它
    // 发出去的那条运维告警报恢复 —— 只写报警那一半的形态是「他早就还清了,而告警一直
    // 挂着,下一次真出事被当成那条还没消」。**三条入账路径各接一次**(纪律 ②⁷)。
    holdCleared = await clearFundsHoldOnCredit(tx, {
      tenantId: order.tenantId, userId: order.userId,
      balanceCents: (await tx.account.findUnique({ where: { id: userAcc.id }, select: { balance: true } }))?.balance ?? 0n,
    });
    depositIndex = await depositIndexInTx(tx, order.tenantId, order.userId, order.id);
    eventId = (await AnalyticsEvents.depositCredited(tx, { tenantId: order.tenantId, userId: order.userId, usdCents, method: 'fiat', network: null, orderId: order.id, depositIndex: depositIndex.index, depositIndexToday: depositIndex.indexToday, currency: order.requestedCurrency })).id;
    const updated = await tx.depositOrder.update({
      where: { id: order.id },
      data: {
        status: 'CREDITED',
        // sgpay:实付≠下单额 → 金额不符(Q1,差额单后台可筛);一致 → NOT_REQUIRED。
        // 金额不符的列值只从唯一出口 `fiatMismatch.mismatchColumns` 取(T10b);事务里只写列,建单在提交之后。
        reconStatus: isSgpay
          ? (sgpayMismatch ? mismatchColumns().reconStatus : 'NOT_REQUIRED')
          : (args.via === 'settlement' ? 'MATCHED' : 'NOT_REQUIRED'),
        payerRef: args.payerRef ?? order.payerRef,
        // sgpay 单的 fxRate 是建单锁定的快照,入账**不覆写**(覆写成静态 0.14 会让
        // 后台「锁定牌价」列静默说谎,账目全对零报错 —— PRD v2 审查抓到的 580 行覆写点)。
        creditedUsdCents: usdCents, fxRate: isSgpay ? order.fxRate : usdRate(creditCurrency),
        // ⚠️ 底稿取**锁内刚读出来的** `fresh.metadata`,不是事务外那份 `order.metadata`
        //(FP-06 的镜像:用旧快照会把并发写进来的 payForm/退避时间整包盖掉)。
        // `receivedAmount` 显式落库 —— 二次到账要拿它比金额,而快照里的 `actual_amount`
        // 是不可信输入的整包,不该当结构化证据用(FP-01/FP-03 共用这一格)。
        ...(isSgpay && args.gatewayMeta
          ? { metadata: {
              ...((fresh?.metadata as Record<string, unknown> | null) ?? {}),
              sgpayCredit: { ...args.gatewayMeta, receivedAmount: args.receivedAmount ?? null, receivedCurrency: creditCurrency },
            } as Prisma.InputJsonValue }
          : {}),
        creditJournalId: entry.id, paidAt: new Date(), creditedAt: new Date(),
        settledAt: new Date(), settlementLineId: args.settlementLineId ?? order.settlementLineId,
      },
    });
    if (args.audit) await writeAudit({ ...args.audit, tx }); // 人工入账(确认到账 / 反查 / 结算导入)的审计与入账同事务(T17)
    return updated;
  });
  if (!credited) {
    // 锁内看到已 CREDITED 而退出:可能是同一笔的并发重放(同号同额,静默),
    // 也可能是真的第二笔 —— 同一个判定,两个入口都要过(纪律 ②⁷:别只钉一处)。
    const now = await loadOrder(args.orderId, args.tenantId);
    await noteIfDuplicateArrival(now, args);
    return now; // idempotent: another caller credited it
  }
  // 金额不符**当场建差错单**(T10b):资金事务已提交、且**本次调用**确实完成了入账才走到这里 ——
  // 已入账的重投 / 并发落败那一次在上面两个出口就返回了,不会建第二遍。出口自己绝不抛:
  // 钱已经入了,建单失败只留信号(审计 `sgpay.mismatch.raiseFailed`),下一轮巡检补建兜底。
  if (isSgpay && sgpayMismatch) {
    await raiseFiatMismatch({ tenantId: credited.tenantId, orderId: credited.id, reason: 'amount', via: args.via ?? 'webhook' });
  }
  // 充值奖励:**唯一路径 = L3 规则引擎**(promo-executor 订阅者,immediate 投递,见下一行)。
  // 旧 applyDepositBonus 直调已于退役批次2删除 —— 双轨是重构期的脚手架,等价性验证完就拆。
  // 推广里程碑由 `referral-milestone` 订阅者接 `deposit.credited`(2026-07-25 L2 双轨退役)。
  await dispatchDepositCreditedNow(eventId); // 已切 dispatch 的租户走这条,免 15s 批扫描延迟(#170)
  // 欠款抵平 → 把当初那条欠款告警报恢复(T22)。**只在真的解除了 `negative_balance`
  // 时调**:充了没充够时 `clearFundsHoldOnCredit` 返回 null,提前报「好了」比不报更糟。
  if (holdCleared === 'negative_balance') {
    await clearNegativeBalanceAlert(credited.tenantId, credited.userId).catch(() => {});
  }
  await evaluateDepositRisk({ tenantId: credited.tenantId, userId: credited.userId, amountCents: credited.creditedUsdCents, currency: ACCOUNT_CURRENCY }).catch((e) => noteRiskEvalFailure('deposit', credited.tenantId, e));
  // deposit.credited 已挪进入账事务(#163),不再 post-commit 补发
  await notifyDepositCredited(credited.tenantId, credited.userId, `${creditAmount} ${creditCurrency}`);
  return credited;
}

// ---- reverse a credited deposit (refund / chargeback) ------------------
// The credit came from EXTERNAL, so reversing sends it back out: USER- / EXTERNAL+.
// May push the player negative if the funds were already spent (= the debt owed).
export async function reverseDeposit(args: {
  orderId: string; tenantId?: string; reason?: string;
  /**
   * **人工入账 / 冲正的审计,与入账同一个事务**(T17,2026-09-19)。自动路径(链上监听 / 回调 / 轮询)不传,行为不变。
   * 只在「状态真的被改了」之后写 —— 幂等短路(已入账 / 已冲正)不写;写不进去 → 入账整体回滚,钱不动。
   */
  audit?: AuditInput;
}): Promise<DepositOrder> {
  const order = await loadOrder(args.orderId, args.tenantId);
  if (order.status === 'REVERSED') return order; // idempotent
  if (order.status !== 'CREDITED') throw new DepositError('只能冲正已加值的订单');

  // 与驳回提现同一条:纯空白也算没填。路由层已经用 zod refine 拦过一次,
  // 这里是服务层的那一道 —— 只在前端/路由拦等于没拦(下一个调用点会忘)。
  const reverseNote = (args.reason ?? '').trim();

  // 冲正把钱从玩家账上扣走,**钱花掉了就成了欠款**(见函数头那行注释)—— T22 起
  // 这条路径也要出欠款信号。阈值**事务外取**(要读平台卡与租户配置),取值单源
  // `negativeBalanceThresholdFor`:三条写方各读一遍配置的形态是「后台改了一个数,
  // 三方退款按新值挂、充值冲正还按老值」,而运营只见到一个输入框。
  const negThresholdCents = await negativeBalanceThresholdFor(
    await prisma.tenant.findUnique({ where: { id: order.tenantId }, select: { config: true } }),
  );

  const reversed = await prisma.$transaction(async (tx) => {
    // Lock the order row + re-check status INSIDE the tx: the outer `order.status` is a
    // pre-tx snapshot, so two concurrent reversals would both pass the guard and post the
    // clawback twice (user pushed doubly negative, EXTERNAL doubly credited). FOR UPDATE
    // serializes them; the loser sees REVERSED and returns.
    await tx.$queryRaw`SELECT id FROM "DepositOrder" WHERE id = ${order.id} FOR UPDATE`;
    const fresh = await tx.depositOrder.findUnique({ where: { id: order.id }, select: { status: true, creditedUsdCents: true } });
    if (fresh?.status === 'REVERSED') return null; // already reversed under the lock
    if (fresh?.status !== 'CREDITED') throw new DepositError('只能冲正已加值的订单');
    const userAcc = await getOrCreateAccount(tx, { tenantId: order.tenantId, type: 'USER', currency: ACCOUNT_CURRENCY, userId: order.userId });
    const extAcc = await getOrCreateAccount(tx, { tenantId: order.tenantId, type: 'EXTERNAL', currency: ACCOUNT_CURRENCY });
    const entry = await postJournal(tx, {
      tenantId: order.tenantId,
      type: 'ADJUSTMENT',
      reference: order.id,
      // 冲正与入账指向同一张单,但**是两件事** —— 所以键里必须编进用途,
      // 否则冲正会撞上入账那一笔的锚而被当成重复。
      idempotencyKey: `deposit:reverse:${order.id}`,
      // ── 类型标识与运营手填的话**分成两个键**(2026-08-31 盘点 #10)────────────
      //
      // 改之前是 `reason: args.reason ?? 'chargeback'` —— 把**运营手填的自由文本**
      // 塞进了 `metadata.reason`,而那是这条分录的**类型标识**:
      // `ledgerKindLabel` 按它分支给玩家显示标签,玩家端的实时返水聚合也按它分组。
      // 运营写的字正好撞上 `rebate` / `cashback` 这类值时,一笔扣款会在玩家的
      // 余额记录里显示成「VIP 返水」,并被算进返水聚合 —— 而两处代码单看都对。
      //
      // 同一个文件里已有正解:驳回提现用 `reason: 'withdrawal_rejected'`(类型)
      // + `rejectNote`(自由文本),那段注释把理由写得清清楚楚 —— 只是没数到冲正这一处。
      //
      // 顺带解决另一半:钱从玩家账上扣走,而他在余额记录里只看到「调整」两个字。
      // 现在类型是 `deposit_reversed`(`ledgerKindLabel` 给「充值冲正」),
      // 原因走 `reverseNote` 展示给他 —— 与驳回提现同一形状。
      metadata: {
        method: order.method, kind: 'reversal', reason: 'deposit_reversed',
        ...(reverseNote ? { reverseNote } : {}),
      },
      allowNegative: true,
      postings: [
        { account: userAcc, amount: -fresh.creditedUsdCents },
        { account: extAcc, amount: fresh.creditedUsdCents },
      ],
    });
    // 这笔充值发出的奖金一并作废(BON-M1 批 3)。**与冲正同事务** —— 分开做会留下
    // 「钱退了、奖金还活着」的中间态,而那正是「充值→拿奖金→刷完提现→拒付」的套利窗口。
    const voided = await voidGrantsForReversedDeposit(tx, {
      tenantId: order.tenantId, userId: order.userId, orderId: order.id,
    });
    const row = await tx.depositOrder.update({
      where: { id: order.id },
      data: { status: 'REVERSED', reversalJournalId: entry.id },
    });
    if (args.audit) await writeAudit({ ...args.audit, tx }); // 冲正的审计与冲正同事务(T17)
    // 钱已经被花掉时这一笔把玩家压成负数 = 他欠着平台的钱。**与冲正同一事务**挂保护态
    // (分开写的话存在「钱扣走了、没冻住」的窗口)。这里只出信号不出闸:
    // 「禁下注 / 禁提现」账本的防穿透早就挡死了,再造一道就是第二套判定。
    const negBalance = (await tx.account.findUnique({ where: { id: userAcc.id }, select: { balance: true } }))?.balance ?? 0n;
    const negHeldNow = await enterNegativeBalanceHold(tx, {
      tenantId: order.tenantId, userId: order.userId, balanceCents: negBalance,
      negativeBalanceThresholdCents: negThresholdCents,
      source: 'deposit_reversal', refKey: order.id,
    });
    return { row, leaked: voided.leakedCents, negHeldNow, negBalance };
  });
  if (!reversed) return loadOrder(args.orderId, args.tenantId); // idempotent: another caller reversed it
  // 奖金已经转成真金的:按规则不追讨,但要让运营在风控页看见(与退款路径同一口径)。
  if (reversed.leaked > 0n) {
    await raiseBonusLeakFlag({
      tenantId: order.tenantId, userId: order.userId, cents: reversed.leaked,
      source: 'deposit_reversal', refKey: `deposit:${order.id}`,
    }).catch(() => {});
  }
  // 欠款信号(风控标记 + 告警),事务外 best-effort —— 告警发不出去不该回滚已落定的冲正。
  if (reversed.negHeldNow) {
    await raiseNegativeBalanceFlag({
      tenantId: order.tenantId, userId: order.userId, balanceCents: reversed.negBalance,
      thresholdCents: negThresholdCents, source: 'deposit_reversal', refKey: order.id,
    }).catch(() => {});
  }
  // Chargeback risk (best-effort; never blocks the reversal).
  await evaluateChargebackRisk({ tenantId: order.tenantId, userId: order.userId }).catch((e) => noteRiskEvalFailure('chargeback', order.tenantId, e));
  return reversed.row;
}
