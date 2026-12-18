import 'server-only';
import { prisma } from './prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from './money';
import { sumPendingFiatUsdCents } from './sgpaySpec';
import { sgpayRateStatus } from './fiatPay';
import type { Tenant } from '@prisma/client';
import { networkConfig } from './networks';
import { parseFundsPage, dateRangeToUtc } from './fundsListSpec';
import { reconMatched } from './reconMatchSpec';
import type { Prisma } from '@prisma/client';

/** 链上最小单位 → 可读小数(去掉尾随 0)。这段读侧私有,跟着读侧一起搬。 */
function fmtBase(v: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const int = v / base;
  const frac = (v % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : `${int}`;
}

/**
 * 充值订单列表的**读侧**。2026-08-27 从 `api/admin/deposits/route.ts` 的 GET 里原样搬出来
 * (页面要服务端直出首屏,而服务端组件不能 HTTP 调自己的接口)。**只有一份实现**。
 *
 * 日期与 BigInt **不在这里转** —— 由调用方页面统一过一遍 `toJsonSafe`
 * (与接口的 `jsonOk` 是同一个序列化器,由构造保证两条路同形)。
 */
export async function listAdminDeposits(args: {
  tenantFilter: { tenantId?: string };
  method?: string | null;
  status?: string | null;
  recon?: string | null;
  user?: string | null;
  q?: string | null;
  /** 分页与日期区间(2026-08-30,口径见 `fundsListSpec`)。 */
  page?: string | null;
  pageSize?: string | null;
  from?: string | null;
  to?: string | null;
  tzOffsetMin?: number;
  /**
   * 当前租户行(可选)—— 只用来算「牌价旧了没有」(FP-07)。
   * **两个调用方都要传**:不传的话那条提醒静默消失,而页面看起来完全正常。
   */
  tenant?: Tenant | null;
}) {
  const { tenantFilter } = args;
  const { skip, take, page, pageSize } = parseFundsPage(args.page, args.pageSize);
  const created = dateRangeToUtc(args.from, args.to, args.tzOffsetMin ?? 480);

    const method = args.method ?? null; // CRYPTO | FIAT
    const status = args.status ?? null;
    const recon = args.recon ?? null;
    const userQuery = (args.user || '').trim();
    const q = (args.q || '').trim(); // 单号 / txHash / 地址

    let userIds: string[] | null = null;
    if (userQuery) {
      const us = await prisma.user.findMany({
        where: { ...tenantFilter, username: { contains: userQuery, mode: 'insensitive' } },
        select: { id: true },
      });
      userIds = us.map((u) => u.id);
      // **两个出口的形状必须一样**:少一个键不会报错,只会让页面上那一行
      // 「另有 N 笔未计入」在筛用户时静默消失(FP-05 新增两个键时当场补的)。
      if (userIds.length === 0) {
        return {
          orders: [], pendingArrival: '0.00', pendingArrivalPriced: 0, pendingArrivalUnpriced: 0,
          fiatRate: sgpayRateStatus(args.tenant ?? null), total: 0, page, pageSize,
        };
      }
    }

    // **筛选面只写一次**,列表与总数共用 —— 各写一遍会出现「页脚说 328 笔,翻到底只有 300」。
    //
    // **用 `AND` 数组拼接,不用对象展开叠 `OR`**(T31 修的一个潜在坑):`recon === 'MATCHED'`
    // 与按单号/哈希/地址搜索(`q`)都要各自的 `OR` 条件,而一个 JS 对象只能有一个 `OR` 键 ——
    // 原来的写法是逐个展开进同一个对象,两个 `OR` 同时出现时后写的会把先写的**静默覆盖掉**。
    // 今天两者从未同时触发所以没暴露,但「一致」筛选现在要用 `OR`(见 `reconMatched('where')`),
    // 与 `q` 的 `OR` 迟早会撞在一起 —— 改成 `AND` 数组让每个条件各占一个元素,互不覆盖。
    const conditions: Prisma.DepositOrderWhereInput[] = [
      tenantFilter,
      ...(method ? [{ method: method as 'CRYPTO' | 'FIAT' }] : []),
      ...(status ? [{ status: status as never }] : []),
      // 「一致」按 `reconMatched('where')` 给的口径筛(SGPay 一致的单虽存 `NOT_REQUIRED`
      // 也筛得出来,加密单不会混进来);其余对账状态仍按存的值原样筛。
      ...(recon === 'MATCHED' ? [reconMatched('where')] : recon ? [{ reconStatus: recon as never }] : []),
      ...(userIds ? [{ userId: { in: userIds } }] : []),
      ...(q ? [{ OR: [{ id: { startsWith: q } }, { txHash: { contains: q } }, { address: { contains: q } }] }] : []),
      ...(created.gte || created.lt ? [{ createdAt: created }] : []),
    ];
    const where: Prisma.DepositOrderWhereInput = { AND: conditions };
    const [rows, total] = await Promise.all([
      prisma.depositOrder.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
      prisma.depositOrder.count({ where }),
    ]);

    const uids = [...new Set(rows.map((r) => r.userId))];
    const users = uids.length
      ? await prisma.user.findMany({ where: { id: { in: uids }, ...tenantFilter }, select: { id: true, username: true } })
      : [];
    const nameById = new Map(users.map((u) => [u.id, u.username]));

    // Pending arrival = fiat orders created but not yet credited (awaiting the
    // funds-arrival confirmation). These are NOT on the books yet.
    //
    // **按每张单自己锁的牌价折算**(FP-05,2026-09-05)。原来这里走 `rates.ts` 的
    // 静态表(CNY 0.14 ≈ 7.14),而入账那条路明令禁止回退它 —— 于是同一批单
    // 入账按 7.20、监控面按 7.14,两个数对不上而两处代码单看都对。
    // 口径在纯层 `sumPendingFiatUsdCents`(有单测);这里只负责取数与接线。
    const waiting = await prisma.depositOrder.findMany({
      where: { ...tenantFilter, method: 'FIAT', status: { in: ['CREATED', 'CONFIRMING'] } },
      select: { requestedAmount: true, requestedCurrency: true, metadata: true },
    });
    const pending = sumPendingFiatUsdCents(waiting.map((r) => ({
      requestedAmount: r.requestedAmount,
      requestedCurrency: r.requestedCurrency,
      lockedRate: (() => {
        const v = (r.metadata as Record<string, unknown> | null)?.lockedRate;
        return typeof v === 'string' && v.trim() ? v : null;
      })(),
    })));

    return {
      pendingArrival: fromMinorUnits(pending.usdCents, ACCOUNT_CURRENCY),
      // **算不出来的单数必须下发**(FP-05):缺锁价的单没有"真实成交价"这个东西,
      // 给它按静态表估一个塞进合计里,得到的是一个看起来精确、来源不明的金额。
      // 单列出来运营才知道"还有 N 笔没算进去" —— 误差可见 > 误差被抹平。
      pendingArrivalPriced: pending.priced,
      pendingArrivalUnpriced: pending.unpriced,
      // 牌价新鲜度(FP-07)。放在这条读侧里,是为了让**首屏直出**与**翻页刷新**
      // 拿到同一份;各在两个调用方算一遍必然漂。
      fiatRate: sgpayRateStatus(args.tenant ?? null),
      // 总数按全集算(不是本页条数)—— 前端靠它才知道还有多少页可翻。
      total, page, pageSize,
      orders: rows.map((o) => {
        const cfg = o.network ? networkConfig(o.network) : null;
        return {
          id: o.id,
          username: nameById.get(o.userId) ?? o.userId,
          method: o.method,
          channel: o.channel,
          status: o.status,
          reconStatus: o.reconStatus,
          requestedCurrency: o.requestedCurrency,
          requestedAmount: o.requestedAmount,
          // **分,不是十进制美元串**(2026-09-22 修正):这一格与冲正弹窗的二次确认共用同一个值,
          // 而后台金额句子只有一份口径 —— `fmtUsd` 收分,不收 `fromMinorUnits` 吐出来的 "20.00" 这种
          // 小数串(喂错会 `BigInt("20.00")` 直接抛错,#19 那条守卫钉的正是这一点)。
          usdCredited: o.creditedUsdCents > 0n ? o.creditedUsdCents : null,
          address: o.address,
          txHash: o.txHash,
          payerRef: o.payerRef,
          createdAt: o.createdAt,
          creditedAt: o.creditedAt,
          settledAt: o.settledAt,
          // Crypto on-chain detail
          network: o.network,
          networkLabel: cfg?.label ?? null,
          confirmations: o.confirmations,
          tokenContract: o.tokenContract,
          logIndex: o.logIndex,
          // **按订单自己存的合约反查代币**(2026-09-01 多代币):同一条链上 DAI 是 18 位、
          // USDT 是 6 位,按「这条链的」取会把历史订单的金额显示错一万亿倍。
          receivedAmount: o.receivedBaseUnits != null && cfg
            ? fmtBase(o.receivedBaseUnits,
              (cfg.tokens.find((t) => t.contract.toLowerCase() === (o.tokenContract ?? '').toLowerCase())
                ?? cfg.payoutToken)?.decimals ?? 6)
            : null,
          externalId: o.externalId,
          // sgpay 单的运营列/详情(PRD §3.6):通道名、锁定牌价、实付、SGPay 单号、手续费。
          // 快照(sgpayCredit.snapshot)一并下发进详情抽屉 —— 后台是排查面,给全。
          ...(o.channel === 'sgpay' ? (() => {
            const m = (o.metadata as Record<string, unknown> | null) ?? {};
            const credit = (m.sgpayCredit ?? null) as Record<string, unknown> | null;
            // 二次到账(T31,PRD §5.4):`fiatAlerts.noteDuplicateSgpayArrival` 写的痕迹,
            // 与「金额不符」并列显示的独立标记 —— 同样标 `MISMATCH` 的单,运营要分得出
            // 是「实付跟下单额对不上」还是「同一张单又到账了一次」。
            const duplicates = Array.isArray(m.sgpayDuplicates) ? (m.sgpayDuplicates as unknown[]) : [];
            return {
              sgpay: {
                gateway: typeof m.gateway === 'string' ? m.gateway : null,
                lockedRate: typeof m.lockedRate === 'string' ? m.lockedRate : null,
                actualAmount: credit?.snapshot && typeof (credit.snapshot as Record<string, unknown>).actual_amount !== 'undefined'
                  ? String((credit.snapshot as Record<string, unknown>).actual_amount) : null,
                fee: typeof credit?.fee === 'string' ? credit.fee : null,
                providerNo: typeof credit?.providerNo === 'string' ? credit.providerNo : null,
                payerName: typeof credit?.payerName === 'string' ? credit.payerName : null,
                failReason: typeof m.failReason === 'string' ? m.failReason : null,
                snapshot: credit?.snapshot ?? null,
                duplicateArrival: duplicates.length > 0,
                duplicateArrivalCount: duplicates.length,
              },
            };
          })() : {}),
          txUrl: cfg?.explorerTx && o.txHash ? cfg.explorerTx + o.txHash : null,
          addressUrl: cfg?.explorerAddress && o.address ? cfg.explorerAddress + o.address : null,
        };
      }),
    };
}
