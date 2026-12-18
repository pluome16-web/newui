import 'server-only';
import { prisma } from './prisma';
import { fromMinorUnits } from './money';
import { netCents, roundStatusKey, parseRoundKey, roundDisplayCurrency, type RoundStatusKey } from './adminRoundSpec';
import { readStoredRoundInfo, effectiveStakeCents, type RoundInfoLeg } from './roundInfoSpec';
import { awaitingSettlement, roundHasClosing } from './pendingRoundsSpec';
import { ehVendorSegment } from './elitehubzReconcileSpec';
import { bucketSignOf } from './providerTxnNet';
import { providerRoundKey } from './providerCapabilities';
import { roundNosByAnchor } from './roundNoLookup';

/**
 * 单局详情(后台「游戏注单」的抽屉)。**只读**。
 *
 * ── 为什么是独立接口而不是塞进列表 ────────────────────────────────────────
 * 种子与逐笔流水只在排查那一局时才看。塞进列表意味着每翻一页都把上百局的种子和
 * 上千行流水发给浏览器,而 99% 的行不会被点开。
 *
 * ── 覆盖面不对称必须写在脸上 ──────────────────────────────────────────────
 * 三方局**没有种子**(不是自研可证明公平游戏),自研局**没有逐笔流水**(一次成局)。
 * 不说清楚的话,运营看到空白会以为数据坏了 —— 与 360 画像「三方注单明细」写明「只有 cryptogame、
 * EliteHubz 两家,自研与六合彩不在其中」那条同一个判断。
 */

export interface RoundDetailTxn {
  type: string;
  typeLabel: string;
  amount: string;
  /** 该笔在净额口径里进哪个桶(`stake` 押注侧 / `payout` 派彩侧 / `none` 不计入)。 */
  bucket: string;
  txRef: string;
  createdAt: Date;
}

export interface RoundDetail {
  key: string;
  source: 'inhouse' | 'provider';
  /** 三方 = 对方局号(缺则为交易号);自研 = 本地局 id。抽屉里单独一行、写明口径,核对供应商用。 */
  id: string;
  /** 注单号(16 位,未格式化;T06)。没有号 = `null`。 */
  roundNo: string | null;
  provider: string | null;
  username: string;
  playerNo: string | null;
  gameCode: string;
  currency: string;
  bet: string;
  payout: string;
  net: string;
  statusKey: RoundStatusKey;
  /** 局内明细:玩法 / 选项 / 赔率+制式 / 每线注额 × 线数 / 对局画面(PRD 2026-09-13)。
   *  `null` = 供应商没给这一局的明细(页面据此显示「供应商未提供本局明细」,**不是空白**)。 */
  roundInfo: RoundInfoLeg[] | null;
  /** 有效投注额 = |净输赢|(PO 2026-09-13 选的 A)。待结算返 `null`,页面画「—」。 */
  effectiveStake: string | null;
  /** 启动本局时的来源 IP / 端类型。**不是逐注的** —— 页面文案要照这个口径写。 */
  betIp: string | null;
  betDevice: string | null;
  createdAt: Date;
  /** 自研专属:可证明公平。三方恒 null。 */
  fair: { serverSeedHash: string; serverSeed: string; clientSeed: string; nonce: number } | null;
  /** 自研专属:玩法参数与原始结果。 */
  params: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  /** 三方专属:该局的逐笔流水(时间正序 —— 读的是"这一局发生了什么",不是"最近发生了什么")。 */
  txns: RoundDetailTxn[] | null;
  /** 三方专属:cryptogame 的归结算日。**商业结算按它归日,不按落库时间**。 */
  settleTime: Date | null;
}

/** 流水类型的人话。取值集合的唯一定义在 `providerTxnNet.PROVIDER_TXN_TYPES`。 */
const TXN_LABEL: Readonly<Record<string, string>> = {
  BET: '下注', WIN: '派彩', REFUND: '退还本金', WINBACK: '收回派彩',
  ADJUST: '对方扣款', CREDIT: '对方入账',
};

export async function getAdminRoundDetail(
  args: { tenantFilter: { tenantId?: string }; key: string },
): Promise<RoundDetail | null> {
  const tenantId = args.tenantFilter.tenantId;
  // 这一页是 `tenantOnly`。缺作用域直接拒 —— 不许退化成跨租户查询。
  if (!tenantId) throw new Error('getAdminRoundDetail 缺租户作用域');
  const parsed = parseRoundKey(args.key);
  if (!parsed) return null;

  if (parsed.source === 'inhouse') {
    // 租户条件写在查询上 —— 拿别的租户的局 id 过来会查不到(返回 null → 接口 404)。
    const r = await prisma.gameRound.findFirst({
      where: { id: parsed.id, tenantId },
      include: { user: { select: { username: true, playerNo: true } } },
    });
    if (!r) return null;
    // 锚 = `GameRound.id`(与列表、发号处同一个)。
    const nos = await roundNosByAnchor(prisma, tenantId, 'INHOUSE', [r.id]);
    // 同下:展示币种经 `roundDisplayCurrency`,不直接用行上记的那个
    const inhouseCur = roundDisplayCurrency(r.currency);
    return {
      key: args.key,
      source: 'inhouse',
      id: r.id,
      roundNo: nos.get(r.id) ?? null,
      provider: null,
      username: r.user.username,
      playerNo: r.user.playerNo,
      gameCode: r.game,
      currency: inhouseCur,
      bet: fromMinorUnits(r.betAmount, inhouseCur),
      payout: fromMinorUnits(r.payoutAmount, inhouseCur),
      net: fromMinorUnits(netCents(r.betAmount, r.payoutAmount), inhouseCur),
      // 自研游戏没有「供应商局内明细」这回事(可证明公平那一段在 `fair` 里),显式给 null。
      roundInfo: null, betIp: null, betDevice: null,
      // 自研局在同一事务里下注 + 结算,永远是已结算 → 有效投注额恒有值。
      effectiveStake: (() => {
        const v = effectiveStakeCents(r.betAmount, r.payoutAmount, true);
        return v === null ? null : fromMinorUnits(v, inhouseCur);
      })(),
      statusKey: roundStatusKey({ source: 'inhouse', status: r.status, betCents: r.betAmount, payoutCents: r.payoutAmount }),
      createdAt: r.createdAt,
      fair: {
        serverSeedHash: r.serverSeedHash, serverSeed: r.serverSeed, clientSeed: r.clientSeed, nonce: r.nonce,
      },
      params: r.params as Record<string, unknown>,
      result: r.result as Record<string, unknown>,
      txns: null,
      settleTime: null,
    };
  }

  // 三方:按折叠键的四段定位这一局的**全部**流水。`gameCode` 为空串时对应库里的 NULL。
  const txns = await prisma.providerTransaction.findMany({
    where: {
      tenantId,
      provider: parsed.provider,
      userId: parsed.userId,
      gameCode: parsed.gameCode === '' ? null : parsed.gameCode,
      OR: [{ roundRef: parsed.roundId }, { roundRef: null, txRef: parsed.roundId }],
    },
    orderBy: { createdAt: 'asc' },
  });
  if (txns.length === 0) return null;

  // 折叠口径与列表**必须一致**:BET 进押注侧;payout 桶按符号累加;
  // 其余 stake 桶(退还本金 / 回滚)记成退款并从派彩侧反向计入。
  let bet = 0n;
  let payout = 0n;
  let refunded = false;
  for (const t of txns) {
    const { bucket, sign } = bucketSignOf(t.type);
    if (t.type === 'BET') bet += t.amount;
    else if (bucket === 'payout') payout += sign * t.amount;
    else if (bucket === 'stake') { refunded = true; payout -= sign * t.amount; }
  }
  // 展示币种经 `roundDisplayCurrency` —— 行上记的是供应商侧币种,认不出会抛、抽屉打不开(见该函数注释)
  const currency = roundDisplayCurrency(txns[0].currency);
  const user = await prisma.user.findFirst({
    where: { id: parsed.userId, tenantId }, select: { username: true, playerNo: true },
  });
  // 锚经 `providerRoundKey` 算(与列表行键、下注发号同一个函数)。行键的最后一段就是
  // `roundRef ?? txRef` 的结果,所以两个参数都传它 —— 与列表那一处同一个写法。
  const anchorKey = providerRoundKey({
    provider: parsed.provider, userId: parsed.userId, gameCode: parsed.gameCode,
    roundRef: parsed.roundId, txRef: parsed.roundId,
  });
  const nos = await roundNosByAnchor(prisma, tenantId, 'PROVIDER', [anchorKey]);
  // ⚠️ **`awaiting` 这一维不许漏**(2026-09-14 实撞,PO 截图):抽屉此前只传了
  // `refunded / betCents / payoutCents`,**没传 `awaiting`** —— 于是同一局在列表上是
  // 「待结算」、点开抽屉却是「已结算 · 输」(待到的派彩是 0,按赢输判必然落进「输」,
  // 而那正是 `ROUND_PENDING` 这一档要消灭的那句错话)。
  // 判定**调纯层 `awaitingSettlement`,不在这里自己数类型** —— 列表那边是 SQL 版的
  // 同一条判据(`providerRoundsSql` 的 `hasClosing`),各写一份必然漂。
  // 「算不算下文」只问纯层 `roundHasClosing`(2026-09-18,T08 · D-286)。原来这里自己拿
  // 「不算下文」那份名单(`nonClosingTxnTypes`)数类型 —— 那是全仓第二份判据,认不出 BetNSettle 的输局
  // (一回调即完结、只有一行下注),于是抽屉说「待结算」而那一局早已结清。
  // 登记表那一层(未登记字面值如完结锚 `COMPLETE` 一律算下文)仍在 `closesRound` 里。
  const awaiting = awaitingSettlement({
    provider: parsed.provider,
    // 厂牌码(聚合商下逐家行为不同,2026-09-14)。切法只有一处:`ehVendorSegment`。
    vendorCode: ehVendorSegment(parsed.gameCode.replace(/^[^:]*:/, '')),
    hasClosing: roundHasClosing(txns),
    roundSettleTime: txns.reduce<Date | null>(
      (a, t) => (t.roundSettleTime && (!a || t.roundSettleTime > a) ? t.roundSettleTime : a), null),
    now: new Date(),
  });
  const providerStatus = roundStatusKey({ source: 'provider', refunded, awaiting, betCents: bet, payoutCents: payout });

  return {
    key: args.key,
    source: 'provider',
    id: parsed.roundId,
    roundNo: nos.get(anchorKey) ?? null,
    provider: parsed.provider,
    username: user?.username ?? '(查不到该玩家)',
    playerNo: user?.playerNo ?? null,
    gameCode: parsed.gameCode,
    currency,
    bet: fromMinorUnits(bet, currency),
    payout: fromMinorUnits(payout, currency),
    net: fromMinorUnits(netCents(bet, payout), currency),
    statusKey: providerStatus,
    // 局内明细 / IP / 设备:**只认这一局的 BET 行**(与列表 SQL 同一条口径)——
    // 派彩行上也可能带明细,但那是结算后的画面,而这里问的是「这一注押了什么」。
    // 读库走 `readStoredRoundInfo`:库里存的是写侧已归一化的形状,**不许再调 `parseRoundInfo`**
    // (那个函数认对方的原始大写字段,对存下来的值调一遍恒为 null,T08 · 走查实测)。
    roundInfo: readStoredRoundInfo(txns.find((t) => t.type === 'BET')?.roundInfo),
    betIp: txns.find((t) => t.type === 'BET')?.betIp ?? null,
    betDevice: txns.find((t) => t.type === 'BET')?.betDevice ?? null,
    // 有效投注额 = |净输赢|(PO 选 A)。「结算了没有」直接读上面算好的状态,
    // **不在这里另判一次** —— 状态口径的唯一来源是 `roundStatusKey`。
    effectiveStake: (() => {
      const v = effectiveStakeCents(bet, payout, providerStatus !== 'ROUND_PENDING');
      return v === null ? null : fromMinorUnits(v, currency);
    })(),
    createdAt: txns.reduce((a, t) => (t.createdAt > a ? t.createdAt : a), txns[0].createdAt),
    fair: null,
    params: null,
    result: null,
    txns: txns.map((t) => ({
      type: t.type,
      typeLabel: TXN_LABEL[t.type] ?? t.type,
      amount: fromMinorUnits(t.amount, roundDisplayCurrency(t.currency)),
      bucket: bucketSignOf(t.type).bucket,
      txRef: t.txRef,
      createdAt: t.createdAt,
    })),
    // 只有 cryptogame 下发;别家恒 null,抽屉里那一行按"这家不提供"处理。
    settleTime: txns.find((t) => t.roundSettleTime)?.roundSettleTime ?? null,
  };
}
