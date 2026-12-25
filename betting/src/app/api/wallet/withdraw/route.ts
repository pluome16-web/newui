import { z } from 'zod';
// **出款一律只认一个币。这一页是全仓唯一决定「是哪个币」的地方** —— 决定完就钉进单据
// (2026-09-01 F7 + 2026-09-02 第二轮 #1)。
// 用户当天的口径是「充值多币种,提现只 USDT」——所以出款侧仍然只认一个币。
// ⚠️ 不许改成遍历 `tokens`:那会让「玩家提 USDT」被系统用别的币的合约发出去。
import { requireUserEvenIfSiteSuspended, verifyPassword, isLocked, recordPaymentFailure, clearPaymentFailures } from '@/lib/auth';
import { persistentRateLimit } from '@/lib/rateLimit';
import { tenantById } from '@/lib/tenant';
import { ethers } from 'ethers';
import { requestWithdrawal, assertWithdrawalLimits, withdrawalConfig, maybeAutoApproveWithdrawal, availablePayoutNetworks, WithdrawalError } from '@/lib/withdrawals';
import { computeWithdrawalFee } from '@/lib/fundsMath';
import { evaluateWithdrawalRisk, evaluateMultiAccount, markWithdrawalForReview, collectReviewWrite, markPromoReview, riskRules } from '@/lib/risk';
import { noteRiskEvalFailure } from '@/lib/riskEvalSignal';
import {
  composeWithdrawalVerdict, hitsOutcome, multiAccountOutcome, highRiskOutcome, errorOutcome, needsFallbackMark, fallbackMarkDetail,
  type WithdrawalCheckOutcome, type ReviewWriteFailure,
} from '@/lib/withdrawalRiskVerdict';
import { evaluateHolds } from '@/lib/promoWithdrawalHolds';
import { tenantTzOffsetMin } from '@/lib/tenant';
import { riskBandOf } from '@/lib/riskProfile';
import { toMinorUnits, fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { WITHDRAW_CLOSED_MSG } from '@/lib/withdrawNotice';
import { networkConfig } from '@/lib/networks';
import { payoutBaseUnits, formatBaseUnits } from '@/lib/fundsMath';
import { isValidTronAddress, normalizeTronAddress } from '@/lib/tronRead';
import { assertWithdrawableTo, internalDepositAddressReason } from '@/lib/withdrawalAddresses';
import { usdRate } from '@/lib/rates';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { lockedRetryMessage, LOCK_HEAD } from '@/lib/lockNotice';
import { prisma } from '@/lib/prisma';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { currentVisitId } from '@/lib/visit';
import type { DepositNetwork } from '@prisma/client';
import { assertNotDemoAccount } from '@/lib/demoAccountGuard';
import { DEMO_ACCOUNT_WITHDRAW_MESSAGE } from '@/lib/demoModeConfig';

// GET: crypto payout networks this tenant has live (for the withdraw modal).
export async function GET() {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);
    const networks = availablePayoutNetworks(tenant).map((n) => {
      const c = networkConfig(n);
      // 提现只出这条链的**出款代币**,不列全部可收币种 —— 与充值页刻意不同。
      return { network: n, label: c.label, token: c.payoutToken?.symbol ?? '', confirmations: c.confirmations, isTestnet: c.isTestnet, family: c.family };
    });
    const wc = withdrawalConfig(tenant);
    return jsonOk({
      networks,
      whitelistOnly: wc.whitelistOnly,
      addressCooldownHours: wc.addressCooldownHours,
      // **规则要在玩家按下按钮之前就下发**(2026-08-30)。
      // 改之前只下发白名单与冷静期两项 —— 手续费、最小/最大、每日限额四条全是
      // 「提交(而提交即冻结余额)之后才知道」。而**同一个产品的充值页做对了**:
      // 它明明白白写着「单笔最低充值 1 USD,低于此金额的转账不会到账」。
      // 所以这不是设计选择,是遗漏 —— 下发通道本来就已经在这儿了。
      //
      // ⚠️ 这些是**租户级公开规则**,不含任何账号信息,下发不泄漏什么。
      rules: {
        feePercent: wc.feePercent, feeFixedUsd: wc.feeFixedUsd,
        minUsd: wc.minUsd, maxUsd: wc.maxUsd,
        dailyMaxUsd: wc.dailyMaxUsd, dailyMaxCount: wc.dailyMaxCount,
        requirePaymentPassword: wc.requirePaymentPassword,
      },
      // 玩家自己设没设支付密码 —— 决定表单要不要显示那个输入框、以及要不要先引导去设置。
      hasPaymentPassword: !!user.paymentPasswordHash,
    });
  } catch (e) {
    return handleError(e);
  }
}

// Withdraw in USD. **只有链上出款这一条路**:必须带 network + 收款地址。
//
// 原来还有一条「只填到账币种、不填地址」的旧分支(留给法币线下打款)。它在
// 2026-08-10 删掉了 —— 因为它**永远走不到头**:提现只放行 USDT/USDC
// (下面 `payoutCurrency` 由链决定),而 `approveWithdrawal` 里那道
// 2026-08-03 装的闸会拒绝「加密币提现但没有出款网络」的单子。
// 结果是玩家提交成功、钱被冻住、运营既批不了也只能拒 —— 而玩家那一侧
// 全程没有任何提示。**入口没装闸,只在出口装了闸**,是「数同类」漏的一半。
const schema = z.object({
  amount: z.string().min(1), // USD amount
  network: z.string().optional(),   // on-chain crypto payout (EVM / TRON)
  toAddress: z.string().optional(),
  paymentPassword: z.string().optional(),
  idempotencyKey: z.string().min(8).max(100).optional(), // dedupes double-submits
});

export async function POST(req: Request) {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    // 演示账号是共享的:开着演示模式的站点上任何访客都能一键登录进来(PRD 2026-09-23-mobile-demo-panel §3.3)。
    await assertNotDemoAccount(user, DEMO_ACCOUNT_WITHDRAW_MESSAGE);
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { amount, paymentPassword, idempotencyKey } = parsed.data;
    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);
    const wcfg = withdrawalConfig(tenant);

    // ── 入口闸:没开放出款网络就不许建单 ──────────────────────────────────
    // 租户没配出款网络时,以前这里会放行一张 network=null 的单子:玩家看到
    // 「提现申请已提交」、余额被冻,而这张单**批不了**(approveWithdrawal 会拒),
    // 只能由运营手工拒绝退回。现在在入口就说清楚,钱一分不冻。
    const nets = availablePayoutNetworks(tenant);
    if (nets.length === 0) return jsonError(WITHDRAW_CLOSED_MSG);
    if (!parsed.data.network) return jsonError('请选择提现网络与收款地址');

    // Resolve payout target: on-chain only (network + address of that chain's family).
    const net = parsed.data.network as DepositNetwork;
    if (!nets.includes(net)) return jsonError('该链暂未开放提现');
    if (!parsed.data.toAddress) return jsonError('请填写提现地址');
    // Validate the address by the network's family: EVM → checksummed 0x; TRON →
    // base58check. A mismatched-family address (0x on Tron, T… on EVM) is rejected.
    const raw = parsed.data.toAddress.trim();
    const fam = networkConfig(net).family;
    let toAddress: string;
    if (fam === 'TRON') {
      if (!isValidTronAddress(raw)) return jsonError('提现地址格式不正确(需 Tron 地址)');
      toAddress = normalizeTronAddress(raw);
    } else {
      try { toAddress = ethers.getAddress(raw); } catch { return jsonError('提现地址格式不正确'); }
    }
    // 充值地址不许当提现收款地址(2026-09-03 G3):打回充值地址会被扫链当成新充值
    // 再入账并触发充值奖励 —— 提现↔充值的资损环。绑定与提交两道门都拦。
    const internalReason = await internalDepositAddressReason(tenant.id, fam, toAddress);
    if (internalReason) return jsonError(internalReason);
    // Whitelist enforcement (no-op unless tenant enabled whitelistOnly): the payout
    // target must be a bound address past its cooldown.
    const wlReason = await assertWithdrawableTo(tenant, user.id, fam, toAddress);
    if (wlReason) return jsonError(wlReason);
    const network: DepositNetwork = net;
    // **这一刻的出款代币,整笔单子就用它** —— 符号、合约、小数位一起取,一起钉进单据。
    // 这是全仓**唯一**允许读 `networkConfig().payoutToken` 来决定出款币的地方;
    // 下游(派单 / 链上确认 / 防重复探测 / 金额换算)一律读单据上钉住的值。
    // 理由见 schema 上 `Transaction.payoutTokenContract` 的说明(第二轮盘点 #1)。
    const payoutToken = networkConfig(net).payoutToken;
    if (!payoutToken) return jsonError('这条链此刻没有出款代币,提现暂不可用');
    const payoutCurrency = payoutToken.symbol;

    // Payment password: required by tenant policy, or verified when the user set one.
    if (wcfg.requirePaymentPassword && !user.paymentPasswordHash) {
      return jsonError('请先在账户安全设置里设置支付密码后再提现', 428);
    }
    if (user.paymentPasswordHash) {
      // Per-user PIN lockout + userId-keyed throttle: the payment PIN is a static
      // 6-digit secret, so without this a session holder could brute-force all 1e6
      // combinations against the withdraw endpoint. (H2)
      if (isLocked(user.paymentLockedUntil)) return jsonError(lockedRetryMessage(LOCK_HEAD.payment, user.paymentLockedUntil, new Date()), 429);
      const wr = await persistentRateLimit(`withdraw:${user.id}`, 20, 5 * 60 * 1000);
      if (!wr.ok) return jsonError('操作过于频繁,请稍后再试', 429);
      if (!paymentPassword) return jsonError('请输入支付密码', 428);
      if (!(await verifyPassword(paymentPassword, user.paymentPasswordHash))) {
        await recordPaymentFailure(user);
        return jsonError('支付密码错误', 401);
      }
      await clearPaymentFailures(user);
    }

    let usdCents: bigint;
    try {
      usdCents = toMinorUnits(amount, ACCOUNT_CURRENCY);
    } catch {
      return jsonError('金额格式不正确');
    }
    if (usdCents <= 0n) return jsonError('金额必须大于 0');

    // Enforce tenant-configured min/max/daily limits, then apply the fee.
    // **这一次不传 client** —— 新收款地址冷静期的「自动记入地址簿」只在这一次发生
    // (用 base `prisma`,熬过后面建单事务的任何回滚)。闸序上它排在**支付密码校验之后**
    // (上面那段),所以没过支付密码的请求不会把地址记进去 —— 调整顺序时别丢这一点。
    await assertWithdrawalLimits({ tenant, userId: user.id, amountCents: usdCents, family: fam, address: toAddress });
    const { feeCents, netCents } = computeWithdrawalFee(usdCents, wcfg);
    // **玩家看到的到账金额与链上实际打出去的,必须是同一个数算出来的**(2026-08-30)。
    // 改之前这里走 `usdCentsToCrypto`(`Number(cents)/100 / rate` 再 `toFixed`),
    // 而真正广播上链的是 `payoutBaseUnits(netCents, decimals)` —— 纯 BigInt。
    // 两套算法今天恰好一致(稳定币锚 $1),但「恰好」不是保证:
    // 换一个 decimals 不是 6 的代币、或者哪天允许非 1:1 的资产,两个数就会分叉,
    // 而分叉的表现是「页面说到账 95.00,链上收到 94.999999」—— 玩家来问,而两边代码单看都对。
    const payoutAmount = formatBaseUnits(payoutBaseUnits(netCents, payoutToken.decimals), payoutToken.decimals);

    const txRow = await requestWithdrawal({
      tenantId: user.tenantId,
      userId: user.id,
      usdAmount: usdCents,
      feeCents,
      netCents,
      payoutCurrency,
      payoutAmount,
      rate: usdRate(payoutCurrency),
      idempotencyKey,
      network,
      toAddress,
      payoutTokenContract: payoutToken.contract,
      payoutTokenDecimals: payoutToken.decimals,
      tenant, // authoritative in-tx daily-limit enforcement (TOCTOU-safe)
    });

    // ── 转人工的判定只在这一段收集(WD-3 → 2026-09-18 T06)─────────────────────
    // 四道**必须到场**的判定(`withdrawalRiskVerdict.REQUIRED_WITHDRAWAL_CHECKS`)各自报到一次,
    // 合成「本笔判定结果」交给自动放行 —— 放行只认它,不认库里有没有待审标记。
    // 任一道出错 = 转人工(fail-closed);任一道缺席(调用被删了)= 转人工;规则被租户关掉 = 报到并报通过。
    // 标记 / 告警写失败**不改变判定结果**,只收进 `writeFailures`:有就补写一次 `risk_eval_error`,
    // 条数留给服务状况页(T07)。原来三处写标记各自 `.catch(() => {})`,写失败的单子看起来和没命中一样、被自动打款。
    const outcomes: WithdrawalCheckOutcome[] = [];
    const writeFailures: ReviewWriteFailure[] = [];

    // ① 提现风控:大额 / 无充值即提现 / 过账套现(先判后写,返回命中清单与写入失败清单)
    try {
      const r = await evaluateWithdrawalRisk({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, amount: usdCents, withdrawalId: txRow.id });
      outcomes.push(hitsOutcome('withdrawal_rules', r.hits.map((h) => h.type)));
      writeFailures.push(...r.writeFailures);
    } catch (e) {
      outcomes.push(errorOutcome('withdrawal_rules', e));
    }
    // ② 多账号检测:命中只落标记、算通过;**抛错算转人工**(不许退回「判不了也放行」)
    try {
      const r = await evaluateMultiAccount({ tenant, userId: user.id });
      outcomes.push(multiAccountOutcome(r.hit));
    } catch (e) {
      outcomes.push(errorOutcome('multi_account', e));
    }
    // ③ 活动带来的人工稽核(2026-09-11,积木台批 2)。**放在这一段里**,与别的风控判定同址:
    // 这一段是「行已建好、还没自动放行」的那扇窗口。另写一处的形态是「某条创建提现的路径没走到它」。
    try {
      const holds = await evaluateHolds({
        tenantId: tenant.id, userId: user.id, tzOffsetMin: tenantTzOffsetMin(tenant),
      });
      outcomes.push(hitsOutcome('promo_review', holds.review.map((h) => h.ruleId)));
      if (holds.review.length > 0) {
        const r = await markPromoReview({
          tenantId: tenant.id, userId: user.id, withdrawalId: txRow.id, reasons: holds.review,
        });
        writeFailures.push(...r.writeFailures);
      }
    } catch (e) {
      outcomes.push(errorOutcome('promo_review', e));
    }
    // ④ 高风险档强制人工。租户关着 = 报到并报通过(写成「关着就不报」会被当成缺席,自动放行永久关死)
    try {
      const enforced = riskRules(tenant).scoring.forceReviewHighRisk;
      const band = enforced ? await riskBandOf(tenant, user.id) : null;
      outcomes.push(highRiskOutcome({ enforced, band }));
      if (enforced && band === 'high') {
        const f = await collectReviewWrite('high_risk_user', markWithdrawalForReview(txRow.id, tenant.id, 'high_risk_user', 'HIGH'));
        if (f) writeFailures.push(f);
      }
    } catch (e) {
      outcomes.push(errorOutcome('high_risk_band', e));
    }

    const verdict = composeWithdrawalVerdict(outcomes);
    // 写入失败的条数(交服务状况页计数的就是它;T07 接)。
    const writeFailureCount = writeFailures.length;
    // 写入失败计入「风控判定」信号(T07):服务状况页据此亮黄。每笔提现记一次,不按条数记。
    if (writeFailureCount > 0) {
      await noteRiskEvalFailure('withdrawal_write', tenant.id, new Error(`${writeFailureCount} 条风控标记 / 告警没写进去(${writeFailures.map((f) => f.type).join('、')})`));
    }
    if (needsFallbackMark(verdict, writeFailureCount)) {
      // 兜底原因:判不了 / 写失败。它自己写失败(含改到 0 行)不进清单、不再补写 —— 放行已经不依赖它,
      // 让它抛会让玩家收到报错,而提现单其实已建好、钱已冻结(PRD §10)。
      await markWithdrawalForReview(txRow.id, tenant.id, 'risk_eval_error', 'MEDIUM', fallbackMarkDetail(verdict, writeFailureCount)).catch(() => {});
    }

    // 本笔判定结果为通过(且租户允许、额度内…)→ 自动放行;否则留在待审核。
    let status: 'PENDING' | 'COMPLETED' | 'PROCESSING' = txRow.status as 'PENDING';
    try {
      status = await maybeAutoApproveWithdrawal({ tenant, transactionId: txRow.id, verdict });
    } catch {
      /* auto-approve failure leaves it PENDING for manual review */
    }

    // 行为埋点(地基批 3):提现的**资金事实**权威源是 Transaction 表,这里只为行为序列
    // 留一个时点(「申请了但后来撤了/被拒了」在事实表里看不到形状,在行为流里看得到)。
    AnalyticsEvents.withdrawRequested(prisma, { tenantId: tenant.id, userId: user.id, usdCents, network: network ?? null, visitId: currentVisitId() }).catch(() => {});

    return jsonOk({
      transactionId: txRow.id,
      status,
      autoApproved: status === 'COMPLETED' || status === 'PROCESSING',
      queued: status === 'PROCESSING', // crypto payout auto-approved → 打款中
      network,
      toAddress,
      usd: fromMinorUnits(usdCents, ACCOUNT_CURRENCY),
      fee: fromMinorUnits(feeCents, ACCOUNT_CURRENCY),
      net: fromMinorUnits(netCents, ACCOUNT_CURRENCY),
      payoutCurrency,
      payoutAmount,
    });
  } catch (e) {
    if (e instanceof WithdrawalError) return jsonError(e.message, 400);
    return handleError(e);
  }
}
