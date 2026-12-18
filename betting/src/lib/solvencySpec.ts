/**
 * 偿付能力核对的**判据层**(纯函数,无 IO,可直接喂数据跑)。批五(2026-08-25)。
 *
 * ── 它回答的问题 ──────────────────────────────────────────────────────────
 * 「玩家来提钱的时候,链上真的有那么多钱吗?」—— 账本自洽(批二)证明的是
 * **账记对了**;这条证明的是**钱真的在**。两者合起来才是"零系统性资损"里
 * 「可发现」的完整含义:账对钱不在,是挤兑;钱在账不对,是记错 —— 都要抓。
 *
 * ── 资产从哪来(三层,批五落地前两层)──────────────────────────────────────
 * ① 签名器自报(热钱包,零配置 —— 私钥→地址在租户机器上算好只传地址);
 * ② 租户选填登记(冷钱包/储备 —— 签名器够不到的那部分,资金大头常在这);
 * ③ 历史出款交易反查(旧钱包兜底)—— 本批未做:旧钱包换下时通常已清空,
 *    余额趋近于 0,对结论影响小;登记在 PRD 作为后续。
 *
 * ── 最重要的一条口径:取数失败绝不当 0 ────────────────────────────────────
 * 「查不到余额」与「余额为 0」是两回事:把 RPC 失败算成 0 会拉响假的
 * 「资不抵债」警报,而假警报响过几次,真警报就没人信了。
 *
 * ── 2026-09-02 第二轮盘点 #4:失败**按链隔离**,而且已经够了就敢下结论 ────────
 * 原来是「任何一个地址取数失败 → 整租户不下结论」。规模上来之后这条会让核对
 * **长期停在 unverified** —— 它有告警,所以不是静默,而是**天天报同一条**,
 * 最后被人关掉。两处改动,都不违背上面那条口径:
 *
 *  ① **失败按链隔离**:一条链查不到,只让那条链不计入,并把链名说出来。
 *  ② **已查到的资产是一个下界** —— 下界就已经盖过负债时,`ok` 是**成立的**:
 *     没查到的那些只会让资产更多。反过来「下界低于负债」**不能**证明资不抵债,
 *     所以有失败时永远不判 `insolvent`。这就是「失败绝不当 0」在有部分数据时的形态。
 *
 * ── 2026-09-28 新口径(PRD reconciliation-system §3.15 + 战役台账 D-570,PO 定)──────
 *  · 负债 = 玩家可用余额 + 未决提现 + **待领返佣 + 待领返水**(门槛以下的也算);
 *    锁定奖金单列「或有负债」、不参与判定;未结算注单的潜在派彩不计。
 *  · 资产 = 链上稳定币(国库 + 入过账的充值地址)**减去被发行方冻结的那部分**;
 *    冻结部分单列「冻结资产」。
 *  · 结论收成三级 `ok` / `insolvent` / `unverified`,「核不了」带原因
 *    (`partial_chains` 部分链没查到 · `fiat_deposits` 有法币入账 · `no_known_addresses` 没有已知地址)。
 *    原来的 `skipped` 并进 `unverified + no_known_addresses`,不留两套;读旧快照走 `readSolvencySnapshotLevel`。
 *  · 有过法币入账的租户资产不足判「核不了」而不是「资不抵债」:法币的钱在通道商户余额里,
 *    链上看不到 —— 拿链上资产去比含法币入金的负债,缺口里有多少是法币那一半说不清。
 */

import { formatUsdCents } from './money';

/** 结论级别。「核不了」一律是 `unverified`,原因看 `SolvencyUnverifiedReason`。 */
export type SolvencyLevel = 'ok' | 'insolvent' | 'unverified';

/**
 * 「核不了」的三种原因(PRD §3.15 最后一条 + D-570 ②)。
 *  · `partial_chains`:有链的余额没查到,已查到的下界又不够盖住负债(节点故障,要修);
 *  · `fiat_deposits`:资产不足,但这个租户历史上有过法币入账 —— 钱可能在通道商户余额里(常态口径,不报警);
 *  · `no_known_addresses`:一个已知地址都没有,资产侧无从核对(原 `skipped`,不报警)。
 */
export type SolvencyUnverifiedReason = 'partial_chains' | 'fiat_deposits' | 'no_known_addresses';

/** 冻结资产的一行明细:哪条链、哪个地址、哪个币,本轮当场读到多少(USD 分)。 */
export interface FrozenAssetLine {
  network: string;
  address: string;
  tokenContract: string;
  symbol: string;
  cents: bigint;
}

export interface TenantSolvencyFacts {
  tenantId: string;
  slug: string;
  /**
   * **可用资产**(USD 分)= 链上可见的稳定币(**国库地址 ∪ 真入过账的充值地址**)
   * **减去被冻结的那部分**(冻结的在 `frozenCents`,PRD §2.2.6:冻结的钱转不出去,不能拿来付玩家)。
   * 没有已知地址时为 null。有链没查到时是**下界**(见 `failedNetworks`)。
   *
   * ⚠️ 2026-09-01 之前这行注释写的就是「国库+充值地址」,而代码**只算国库** ——
   * 一条写在承重字段上的错注释(盘点 F5)。现在代码补上了充值地址那一半,
   * 这句话才第一次是真的。
   */
  assetsCents: bigint | null;
  /**
   * **冻结资产**(USD 分,不计入可用资产)。被冻结的(地址, 代币)由本租户**未关闭**的
   * `token_frozen` 差错单确定,金额取**本轮当场读到的链上余额**(D-570 ③),同一(地址, 代币)只算一次。
   * 没有已知地址时为 null。
   */
  frozenCents: bigint | null;
  /** 冻结资产逐地址逐币明细(只含本轮查到了的链)。 */
  frozenLines: FrozenAssetLine[];
  /**
   * 负债合计(USD 分)= 玩家可用余额 + 未决提现 + 待领返佣 + 待领返水(`totalLiabilityCents`)。
   *
   * 为什么必须含未决提现(2026-08-31 盘点 #8):钱在**申请那一刻**就从玩家账上扣走了,
   * 而链上那笔还没出去 —— 资产侧照数、负债侧不算,两头都偏乐观。
   * 用的就是 `withdrawNotice.FROZEN_WITHDRAWAL_STATUSES` 那份口径,不再造第二份。
   *
   * **待领返佣 / 返水**(PRD §3.15,PO 2026-09-22 定;D-570 ① 追补):玩家一点就变成可提现余额,
   * 是确定负债;**门槛以下的也算**(门槛只推迟领取,钱迟早要付)。原先「不算进来(用户拍板 b)」
   * 那条取舍已被 PRD §3.15 取代。
   */
  liabilitiesCents: bigint;
  /** 拆开给运营看:玩家可用余额。 */
  playerBalanceCents: bigint;
  /** 拆开给运营看:未决提现(已扣未付)。 */
  pendingWithdrawalCents: bigint;
  /** 待领返佣:各推广人 `REFERRAL` 科目余额**只取正数**之和(个人负值 = 欠平台,不抵别人)。 */
  pendingReferralCents: bigint;
  /** 待领返水:`RebateSettlement` 按玩家合计(计提 − 已领)**再夹到 0** 之后的和。 */
  pendingRebateCents: bigint;
  /** **或有负债**:锁定奖金(`BONUS` 科目余额合计)。有条件才兑付 —— 单列,**不参与判定**。 */
  lockedBonusCents: bigint;
  /** 历史上有没有任一笔法币充值单入过账(含后来被冲正的)—— 决定资产不足时判「核不了」还是「资不抵债」。 */
  hasFiatDeposits: boolean;
  /** 法币累计净入金(参考数,不参与判定)= 已入账 `creditedUsdCents` 合计 − 其中已冲正合计。 */
  fiatNetDepositCents: bigint;
  /** 参与求和的地址数(防空转:0 地址不该得出"资产为 0"的结论)。 */
  addressesChecked: number;
  /**
   * **还没归集的钱**(USD 分)—— 充值地址上的余额合计(含其中被冻结的币:它确实还在充值地址上)。
   * 单独带出来是因为运营要回答的是另一个问题:「有多少钱还散在充值地址里、该归集了」
   * (盘点 F6 的上半)。取数失败时为 null。
   */
  unsweptCents: bigint | null;
  /** 取数失败的地址数(跨链累计,给运营看规模)。 */
  fetchFailures: number;
  /**
   * **哪几条链没查全**(2026-09-02 #4)。空 = 资产是完整值;非空 = `assetsCents`
   * 只是一个**下界**,判定要按下界的语义来(见 `solvencyVerdict`)。
   * 存链名而不是只存个数:运维要能直接去看是哪条链的节点出了问题。
   */
  failedNetworks: string[];
  /** 没有任何已知地址(签名器没连过、也没登记)→ 核不了 · 没有已知地址,不报警。 */
  noKnownAddresses: boolean;
}

export interface SolvencyVerdict {
  level: SolvencyLevel;
  /** 只有 `unverified` 时非空。 */
  unverifiedReason: SolvencyUnverifiedReason | null;
  detail: string;
}

/** 负债的四块(计入判定的那几块)。 */
export interface LiabilityParts {
  playerBalanceCents: bigint;
  pendingWithdrawalCents: bigint;
  pendingReferralCents: bigint;
  pendingRebateCents: bigint;
}

/**
 * 负债合计 = 玩家可用余额 + 未决提现 + 待领返佣 + 待领返水(PRD §3.15)。锁定奖金**不在这里**(或有负债)。
 *
 * **抽成纯函数是有原因的**(2026-08-31 证伪时当场撞到):这行算术原来长在
 * `tenantLiabilityParts` 里,而那是个 Prisma 查询函数,单测够不着 ——
 * 把 `+ pendingWithdrawalCents` 删掉,全部测试照样绿。
 * 而它决定的正是「这个租户到底欠多少」,错了就是漏报资不抵债。
 * 判定口径必须放在喂得进数据、跑得起来的地方(纪律 ②ˣ)。
 */
export function totalLiabilityCents(p: LiabilityParts): bigint {
  return p.playerBalanceCents + p.pendingWithdrawalCents + p.pendingReferralCents + p.pendingRebateCents;
}

/**
 * 法币入账事实(D-570 ②):按状态分组的已入账单合计 → 「有没有法币入账」+「累计净入金」。
 * 入参是 `DepositOrder` 里 `method = FIAT`、`status ∈ {CREDITED, REVERSED}` 按状态 groupBy 的结果
 * (冲正单保留 `creditedUsdCents`,所以「已入账合计」= 两种状态之和,「其中已冲正」= REVERSED 那一组)。
 * 不扣商户出金登记(人民币换美元属 D24,未做)。
 */
export function fiatDepositFacts(rows: ReadonlyArray<{ status: string; count: number; creditedUsdCents: bigint }>): {
  hasFiatDeposits: boolean; fiatNetDepositCents: bigint;
} {
  let count = 0;
  let credited = 0n;
  let reversed = 0n;
  for (const r of rows) {
    if (r.status !== 'CREDITED' && r.status !== 'REVERSED') continue;
    count += r.count;
    credited += r.creditedUsdCents;
    if (r.status === 'REVERSED') reversed += r.creditedUsdCents;
  }
  return { hasFiatDeposits: count > 0, fiatNetDepositCents: credited - reversed };
}

/**
 * 冻结目标的比对键。地址与合约一律转小写:EVM 同一地址在库里有小写 / 校验和两种写法
 * (签名器回报与扫链各写各的),不统一就会「单子开着、偿付却一分没扣」。
 * TRON 的 base58 区分大小写,转小写后两个不同地址撞键的概率可忽略(接受)。
 */
export function frozenKey(network: string, address: string, tokenContract: string): string {
  return `${network}|${address.trim().toLowerCase()}|${tokenContract.trim().toLowerCase()}`;
}

/**
 * 从未关闭的 `token_frozen` 差错单快照里取出「哪条链、哪个地址、哪个代币被冻结」(D-570 ③)。
 * 读 `theirsSnapshot` 的 `network / address / tokenContract`(`cryptoBalanceScreen.openFrozenException` 写的形状);
 * 缺字段的单子跳过(不猜)。**多张单指同一(地址, 代币)在这里就合成一个键** —— 扣减按读数逐个判,
 * 所以同一个读数不管有几张单都只扣一次。**不读单上快照的金额**:金额取本轮当场的链上读数。
 */
export function frozenTargetsFrom(snapshots: ReadonlyArray<unknown>): Set<string> {
  const out = new Set<string>();
  for (const s of snapshots) {
    if (!s || typeof s !== 'object') continue;
    const o = s as Record<string, unknown>;
    if (typeof o.network !== 'string' || typeof o.address !== 'string' || typeof o.tokenContract !== 'string') continue;
    if (!o.network || !o.address || !o.tokenContract) continue;
    out.add(frozenKey(o.network, o.address, o.tokenContract));
  }
  return out;
}

const usd = formatUsdCents;

/** 负债构成的一句人话(判定文案里共用)。 */
function liabilityText(f: TenantSolvencyFacts): string {
  return `${usd(f.liabilitiesCents)} = 玩家余额 ${usd(f.playerBalanceCents)} + 未决提现 ${usd(f.pendingWithdrawalCents)}`
    + ` + 待领返佣 ${usd(f.pendingReferralCents)} + 待领返水 ${usd(f.pendingRebateCents)}`;
}

/** 冻结 / 或有负债的补充说明(有才说)。 */
function sideNotes(f: TenantSolvencyFacts): string {
  const parts: string[] = [];
  if (f.frozenCents !== null && f.frozenCents > 0n) parts.push(`另有冻结资产 ${usd(f.frozenCents)} 已从可用资产中扣除`);
  if (f.lockedBonusCents > 0n) parts.push(`锁定奖金 ${usd(f.lockedBonusCents)} 属或有负债、不计入`);
  return parts.length ? `(${parts.join(';')})` : '';
}

export function solvencyVerdict(f: TenantSolvencyFacts): SolvencyVerdict {
  if (f.noKnownAddresses) {
    return {
      level: 'unverified', unverifiedReason: 'no_known_addresses',
      detail: '核不了 · 没有已知地址:国库地址一个都没有(签名器未连接、也未登记)—— 资产侧无法核对。'
        + '登记方法见后台「资金托管」;自动出款的签名器连上来会自报热钱包地址',
    };
  }
  const assets = f.assetsCents ?? 0n;
  const partial = f.failedNetworks.length > 0;
  // **下界已经盖过负债 → ok 成立**,哪怕有链没查到:没查到的只会让资产更多。
  // 这一条是 2026-09-02 #4 的核心 —— 它让"有一条链的节点抖了一下"不再等于
  // "这个租户本轮无法核对",而后者在规模上会变成长期恒亮的警报。
  if (partial && assets >= f.liabilitiesCents) {
    return {
      level: 'ok', unverifiedReason: null,
      detail: `已查到的可用链上资产就已覆盖玩家负债(≥ ${usd(assets)} ≥ ${liabilityText(f)})${sideNotes(f)}。`
        + `${f.failedNetworks.join('、')} 这 ${f.failedNetworks.length} 条链本轮没查到,`
        + '不影响结论 —— 它们只会让资产更多',
    };
  }
  if (partial) {
    // 下界低于负债**不能**证明资不抵债 —— 差额可能全在没查到的那几条链上。
    return {
      level: 'unverified', unverifiedReason: 'partial_chains',
      detail: `核不了 · 部分链没查到:${f.failedNetworks.join('、')} 这 ${f.failedNetworks.length} 条链的链上余额没查到`
        + `(${f.fetchFailures} 个地址失败,共核对 ${f.addressesChecked} 个)`
        + ` —— 已查到的可用资产 ${usd(assets)} 还不够覆盖负债 ${liabilityText(f)},但不下结论:`
        + '查不到不等于没有钱,把失败当 0 会拉响假警报。先看这几条链的节点',
    };
  }
  if (assets < f.liabilitiesCents) {
    const gap = f.liabilitiesCents - assets;
    if (f.hasFiatDeposits) {
      // PO 2026-09-22 / D-570 ②:法币的钱在通道商户余额里,链上看不到 —— 不能判资不抵债。
      return {
        level: 'unverified', unverifiedReason: 'fiat_deposits',
        detail: `核不了 · 有法币入账:可用链上资产 ${usd(assets)} 低于负债 ${liabilityText(f)},差 ${usd(gap)}${sideNotes(f)};`
          + `但这个租户有过法币入账(累计净入金 ${usd(f.fiatNetDepositCents)},仅供参考),`
          + '那部分钱在通道商户余额里、链上看不到,所以不判资不抵债。请对照通道商户后台的余额自行判断',
      };
    }
    return {
      level: 'insolvent', unverifiedReason: null,
      detail: `资不抵债:可用链上资产 ${usd(assets)} 低于欠玩家的钱 ${liabilityText(f)},缺口 ${usd(gap)}${sideNotes(f)}`
        + ' —— 玩家集中提现时可能付不出来。先核对是否有未登记的冷钱包,再考虑补充热钱包',
    };
  }
  return {
    level: 'ok', unverifiedReason: null,
    detail: `可用链上资产覆盖玩家负债(${usd(assets)} ≥ ${liabilityText(f)},核对 ${f.addressesChecked} 个地址)${sideNotes(f)}`,
  };
}

/**
 * 读快照里的级别(**唯一的读侧兼容口径**,平台偿付页与租户对账页都走它)。
 * 旧快照:`skipped` → 核不了 · 没有已知地址;`unverified` 没带原因 → 核不了 · 部分链没查到
 * (改口径前 `unverified` 只有这一种来源)。认不出的级别返回 null —— 调用方按「还没核对过」显示,
 * 不编一个结论(更不许显示成正常)。
 */
export function readSolvencySnapshotLevel(v: { level?: unknown; unverifiedReason?: unknown } | null | undefined): {
  level: SolvencyLevel; unverifiedReason: SolvencyUnverifiedReason | null;
} | null {
  if (!v) return null;
  const lv = v.level;
  if (lv === 'ok' || lv === 'insolvent') return { level: lv, unverifiedReason: null };
  if (lv === 'skipped') return { level: 'unverified', unverifiedReason: 'no_known_addresses' };
  if (lv === 'unverified') {
    const r = v.unverifiedReason;
    const reason: SolvencyUnverifiedReason = r === 'fiat_deposits' || r === 'no_known_addresses' || r === 'partial_chains' ? r : 'partial_chains';
    return { level: 'unverified', unverifiedReason: reason };
  }
  return null;
}

/** 级别的业务词(页面标签共用;颜色由页面按「核不了不许绿」自己定)。 */
export function solvencyLevelLabel(level: SolvencyLevel, reason: SolvencyUnverifiedReason | null): string {
  if (level === 'ok') return '资产覆盖负债';
  if (level === 'insolvent') return '资不抵债';
  if (reason === 'fiat_deposits') return '核不了 · 有法币入账';
  if (reason === 'no_known_addresses') return '核不了 · 没有已知地址';
  return '核不了 · 部分链没查到';
}

/**
 * 多租户一轮的汇总,给调度器 summary 与降级判据用。「核不了」三种原因**分开计数**:
 * 只有「部分链没查到」要黄(节点故障);「有法币入账」是常态口径、「没有已知地址」原来就不黄。
 */
export function summarizeSolvency(rows: ReadonlyArray<Pick<SolvencyVerdict, 'level' | 'unverifiedReason'>>): {
  ok: number; insolvent: number;
  unverifiedPartialChains: number; unverifiedFiatDeposits: number; unverifiedNoKnownAddresses: number;
} {
  const out = { ok: 0, insolvent: 0, unverifiedPartialChains: 0, unverifiedFiatDeposits: 0, unverifiedNoKnownAddresses: 0 };
  for (const r of rows) {
    if (r.level === 'ok') out.ok += 1;
    else if (r.level === 'insolvent') out.insolvent += 1;
    else if (r.unverifiedReason === 'fiat_deposits') out.unverifiedFiatDeposits += 1;
    else if (r.unverifiedReason === 'no_known_addresses') out.unverifiedNoKnownAddresses += 1;
    else out.unverifiedPartialChains += 1;
  }
  return out;
}

// ══════════════════════════════════════════════════════════════════════════
// 偿付结论变化 → 给租户对账运营发站内信(2026-09-28,战役「对账优化」T13b,台账 D-577 / D-579)
// ══════════════════════════════════════════════════════════════════════════
//
// **判定与正文都在这里(纯层)**,IO 层(`solvency.runSolvencyCheck`)只负责取上一轮快照、取收件人、发信。
// 口径(PO 2026-09-28 过目照准):
//  · 结论 = 级别 + 核不了原因。上一轮与本轮**结论相同就不发**(每天跑,不能天天发);
//  · 变成资不抵债 / 任一种核不了 → 发「变为 X」;从非覆盖恢复为覆盖 → 发「已恢复」;核不了原因互换也算变化;
//  · 没有上一轮快照(新租户 / 首次)且本轮不是覆盖 → 发一条;是覆盖 → 不发;
//  · **同一结论下缺口扩大不另发**(只比结论,不比金额);
//  · 上一轮快照一律经 `readSolvencySnapshotLevel` 读成新口径再比(旧 `skipped` = 核不了 · 没有已知地址),
//    这里不另写一份兼容 —— 认不出的旧快照当「没有上一轮」。

/** 一条结论:级别 + 核不了的原因(非 `unverified` 时原因一律为 null)。 */
export interface SolvencyConclusion {
  level: SolvencyLevel;
  unverifiedReason: SolvencyUnverifiedReason | null;
}

/** 发哪种信:`changed` = 结论变为资不抵债 / 核不了(含原因互换);`recovered` = 恢复为覆盖。 */
export type SolvencyNoticeKind = 'changed' | 'recovered';

/**
 * 上一轮快照 × 本轮结论 → 发不发、发哪种。返回 null = 不发。
 * `prevSnapshot` 是上一轮 `solvency:<租户>` 快照解析出来的对象(没有 / 解析不了传 null)。
 */
export function solvencyNoticeDecision(
  prevSnapshot: { level?: unknown; unverifiedReason?: unknown } | null | undefined,
  cur: SolvencyConclusion,
): { kind: SolvencyNoticeKind; prev: SolvencyConclusion | null } | null {
  const now: SolvencyConclusion = { level: cur.level, unverifiedReason: cur.level === 'unverified' ? cur.unverifiedReason : null };
  const prev = readSolvencySnapshotLevel(prevSnapshot);
  if (!prev) return now.level === 'ok' ? null : { kind: 'changed', prev: null };
  if (prev.level === now.level && prev.unverifiedReason === now.unverifiedReason) return null;
  return { kind: now.level === 'ok' ? 'recovered' : 'changed', prev };
}

/** 站内信的发件人(运营收件箱里显示的来源)。 */
export const SOLVENCY_NOTICE_SENDER = '偿付核对';
/**
 * 信里指向的页面:租户后台「资金安全」页(T28 起;偿付与账本从旧「对账管理」页搬到那里)。
 * 与 `reconSafetyViewSpec.SAFETY_PAGE_PATH` 必须相同 —— `test/reconSafetyViewSpec.test.ts` 钉着(这里不 import 它,
 * 免得判据层反向依赖展示层)。
 */
export const SOLVENCY_NOTICE_PAGE = '/admin/reconciliation/safety';

/**
 * 每种结论「先做什么」的那一句。**与 `solvencyVerdict` 判定文案里的建议是同一句** ——
 * 两处各写一份会漂,所以单测逐条断言「这句话是判定文案的子串」(`test/solvency.test.ts`),改了一边另一边就红。
 */
export const SOLVENCY_NOTICE_ADVICE: Record<'ok' | 'insolvent' | SolvencyUnverifiedReason, string> = {
  ok: '无需处理',
  insolvent: '先核对是否有未登记的冷钱包,再考虑补充热钱包',
  partial_chains: '先看这几条链的节点',
  fiat_deposits: '请对照通道商户后台的余额自行判断',
  no_known_addresses: '登记方法见后台「资金托管」;自动出款的签名器连上来会自报热钱包地址',
};

/** 正文要用到的事实:本轮快照里的分项(与判定同一份 facts)。 */
export type SolvencyNoticeFacts = Pick<TenantSolvencyFacts,
  'assetsCents' | 'frozenCents' | 'liabilitiesCents' | 'playerBalanceCents' | 'pendingWithdrawalCents'
  | 'pendingReferralCents' | 'pendingRebateCents' | 'hasFiatDeposits' | 'fiatNetDepositCents' | 'failedNetworks'>
  & SolvencyConclusion;

/**
 * 站内信标题与正文(业务语言、美元、不写代码词)。内容:结论 · 缺口或覆盖余量 · 负债四项 · 可用资产 ·
 * 冻结资产 · 法币累计净入金(有法币入账时,仅供参考)· 先做什么 · 去哪看。
 * 收件箱按纯文本显示(保留换行),所以页面地址写成文字路径。
 */
export function solvencyNoticeMessage(kind: SolvencyNoticeKind, prev: SolvencyConclusion | null, f: SolvencyNoticeFacts): { title: string; body: string } {
  const label = solvencyLevelLabel(f.level, f.unverifiedReason);
  const prevLabel = prev ? solvencyLevelLabel(prev.level, prev.unverifiedReason) : '无记录(首次核对)';
  const title = kind === 'recovered' ? `偿付已恢复:${label}` : `偿付结论变为「${label}」`;
  const lines: string[] = [];
  lines.push(`结论:${label}(上一轮:${prevLabel})`);
  // 缺口 / 覆盖余量。有链没查到时资产是下界 —— 说清楚,不把下界当完整值。
  if (f.assetsCents === null) {
    lines.push('可用链上资产:无法核对(一个已知地址都没有)');
  } else {
    const partial = f.failedNetworks.length > 0;
    const assetsText = `${partial ? '≥ ' : ''}${usd(f.assetsCents)}`;
    const diff = f.liabilitiesCents - f.assetsCents;
    const gapText = diff > 0n
      ? `${partial ? '按已查到的算差' : '缺口'} ${usd(diff)}`
      : `覆盖余量 ${partial ? '≥ ' : ''}${usd(-diff)}`;
    lines.push(`可用链上资产(已扣冻结):${assetsText};${gapText}`);
    if (partial) lines.push(`本轮没查到的链:${f.failedNetworks.join('、')}(未计入资产)`);
  }
  lines.push(`欠玩家(负债):${usd(f.liabilitiesCents)} = 玩家余额 ${usd(f.playerBalanceCents)} + 未决提现 ${usd(f.pendingWithdrawalCents)}`
    + ` + 待领返佣 ${usd(f.pendingReferralCents)} + 待领返水 ${usd(f.pendingRebateCents)}`);
  if (f.frozenCents !== null) lines.push(`冻结资产(被发行方冻结,不计入可用):${usd(f.frozenCents)}`);
  if (f.hasFiatDeposits) lines.push(`法币累计净入金:${usd(f.fiatNetDepositCents)}(仅供参考,不参与判定)`);
  const adviceKey = f.level === 'unverified' ? (f.unverifiedReason ?? 'partial_chains') : f.level;
  lines.push(`先做什么:${SOLVENCY_NOTICE_ADVICE[adviceKey]}`);
  lines.push(`去哪看:后台「资金安全」页(${SOLVENCY_NOTICE_PAGE})`);
  return { title, body: lines.join('\n') };
}
