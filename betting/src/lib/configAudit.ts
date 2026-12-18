/**
 * 租户配置改动 → 审计条目。**纯函数,无 IO**。
 *
 * ── 为什么有这个文件(2026-08-31)──────────────────────────────────────────
 * `/api/admin/tenant` PUT 结尾只写一行 `action: 'tenant.update'`,**metadata 是空的**。
 * 于是改任何东西留下的痕迹都长得一模一样:「有人改了租户设置」。
 * 对普通参数只是不方便,对**资金闸**是追责断链 —— 有人把单笔调额上限从 $1,000 调到
 * $500,000、走一笔、再调回来,审计表里是两行无法区分的 `tenant.update`,
 * 而中间那笔调额自己的审计只会说"这笔在上限之内"(它当时确实在)。
 *
 * 对照:资金托管那边一直是记值的(`custody.setMinDeposit` + `metadata: { usd }`)——
 * 同一类东西两种待遇,而缺的那一半正好是拒绝闸。
 *
 * ── 为什么是「全量 diff + 脱敏」,不是「资金闸白名单」 ──────────────────────
 * 只记白名单里那几个键的话,**每加一个新配置项都要有人记得回来补一行**,
 * 而漏掉时的表现是"那个键改了但审计里没有" —— 没有任何东西会响。
 * 本仓库对这种形状已有明确判据(「一个字段如果要靠每个调用点记得传,那它迟早是空的」)。
 * 所以这里反过来:**默认记录所有变化的叶子路径**,白名单只用来
 * ① 给资金闸配中文名与金额格式(让详情列是人话)· ② 决定 action 名(让运营能筛)
 * · ③ **登记放松方向与有效值**(2026-09-19 T13a,「放松判定」`controlWeakening.ts` 的唯一口径)。
 * 新加的配置项即使没人登记,也会以原始路径的形式被记下来,而不是消失。
 */

import {
  TENANT_OVERRIDE_KEYS, TENANT_OVERRIDE_LABELS, acceptTenantCap, acceptTenantThreshold, type TenantOverrideKey,
} from './providerLimitsSpec';
import {
  gameLimitsFromConfig, adjustLimitsFromConfig, manualCreditMaxCentsFromConfig, minDepositUsdRawFromConfig,
  reconReviewThresholdCentsFromConfig,
} from './fundsGateValues';
import { parseWithdrawalConfig } from './withdrawalConfigSpec';
import { RISK_RULE_DEFAULTS, resolveRiskRules, type RiskRules } from './riskRulesSpec';
import {
  referralEnabledFromConfig, referralLifetimeCapCents, referralDailyCapCents, referralMinClaimCents, type ConfigCarrier,
} from './referralConfig';
import { checkinEnabled } from './checkinConfig';
import { minigameEnabled } from './minigameConfig';
import type { WeakenedItem } from './controlWeakening';
import { demoModeEnabled } from './demoModeConfig';
import { contractFeesCanonical, contractFeesText } from './sgpaySpec';

/**
 * 一条变更。`from`/`to` 已脱敏并截断,可以直接进 jsonb。
 *
 * 用 `type` + 索引签名而不是 `interface`:Prisma 的 `InputJsonValue` 要求可索引,
 * 而 interface 不带隐式索引签名 —— 直接塞进 `metadata` 会类型报错。
 */
export type ConfigChange = {
  path: string;
  label: string;
  from: string;
  to: string;
  /** 是否为资金闸(决定 action 名,并在截断时优先保留)。 */
  gate: boolean;
  /**
   * 这条改动是不是**放松了管控**(T13a,2026-09-19)。口径只有 `controlWeakening.weakenedControls` 一份 ——
   * 由调用方在**截断之前**、拿完整的改前 / 改后配置算好传进 `diffTenantConfig`,这里只负责标记与排序。
   */
  weakened: boolean;
};

export type Fmt = 'usdCents' | 'usd' | 'bool' | 'raw';

/**
 * 一个资金闸的**放松方向**(T13a):
 *  · `up`   调高算松(上限 / 额度;「不限」也算调高);
 *  · `down` 调低算松(下限 / 冷静期 / 费用 / 时间窗);
 *  · `off`  关掉算松(保护开关);
 *  · `on`   打开算松(放行 / 发钱开关);
 *  · `any`  没有大小之分,任何变化都算。
 * **类型上必填**:登记表里新加一项而没想清方向,编译不过。
 */
export type Direction = 'up' | 'down' | 'off' | 'on' | 'any';

/** 有效值:数字(`Infinity` = 不限)/ 布尔 / 字符串枚举。判定只比有效值,不比原始 JSON。 */
export type Eff = number | boolean | string;

/** 有效值里**不在租户配置里**的那一点点平台上下文(现在只有最小充值金额的平台默认,取自 env)。调用方传,判定不读 env。 */
export interface EffectiveContext {
  /** 平台默认最小充值金额(USD)。`deposit.minUsd` 没配时的回退值,取自 `custody.platformDefaultMinDepositUsd()`。 */
  platformMinDepositUsd: number;
}

export interface GateSpec {
  label: string;
  /** 配置里**存的原值**的展示格式(审计与放松判定的「改前 → 改后」拿原值展示,用它)。 */
  fmt: Fmt;
  /**
   * **有效值(`eff` 的返回值)的展示格式,缺省 = `fmt`。** 只有「取值层给的有效值单位与配置里存的原值不同」时才写 ——
   * 今天只有人工入账单笔上限:配置存**美元**(`fmt: 'usd'`),取值层给的有效值是**分**(`effFmt: 'usdCents'`)。
   * 审计与放松判定只拿有效值做**比较**(单位不影响大小),所以不写它没人发现;但只要有人拿有效值去**显示**
   * (「风控策略」总览),单位错了就差 100 倍。`test/configAuditFmt.test.ts` 对每个美元 / 分类闸做不变量核对:
   * 同一个数按 `fmt` 展示原值 = 按 `effFmt ?? fmt` 展示有效值,新登记的闸单位对不上会被点名。
   */
  effFmt?: Fmt;
  dir: Direction;
  /** 租户配置 → 此刻**真正生效的值**。**必须复用各自的取值层**(见各行注释),不许在这里另抄一份默认值。 */
  eff: (cfg: Record<string, unknown>, ctx: EffectiveContext) => Eff;
  /**
   * **给人看的「从多少改到多少」**(默认两边各走 `fmtValue`)。只影响放松判定产出的那一项
   * (审批页摘要 / 保存提示),**不影响审计里的 `changes`** —— 两个消费方要的东西不一样:
   * 审批人要一眼能判断该不该批(「3 个地址 → 1 个地址」),而审计要留得下值本身(地址是公开信息)。
   * 今天只有托管那三项用它。
   */
  display?: (rawBefore: unknown, rawAfter: unknown) => { from: string; to: string };
}

/** 国库地址组给人看的写法:**只说几个**,不把一串地址塞进一句话(审批人要的是「变没变、变成几个」)。 */
function treasuryCountLabel(v: unknown): string {
  if (v === undefined || v === null) return '未设';
  if (!Array.isArray(v)) return fmtValue(v, 'raw', 'custody.treasury');
  return v.length === 0 ? '未登记' : `${v.length} 个地址`;
}

/** 上限类:`0` = 不限,比较时当无穷大;其余原样。 */
const cap = (n: bigint | number): number => (Number(n) === 0 ? Infinity : Number(n));

/**
 * 国库地址组的有效值(T13c)。**整组当一个叶子**(地址簿语义,`setTreasuryAddresses` 就是整组替换),
 * 序列化成字符串比 —— 增一个、删一个、清空、换顺序都算「变了」。
 */
function custodyTreasuryEff(cfg: Record<string, unknown>, family: 'evm' | 'tron'): string {
  const t = ((cfg.custody as { treasury?: Record<string, unknown> } | undefined)?.treasury ?? {})[family];
  return JSON.stringify(Array.isArray(t) ? t : []);
}

/** 出款密钥的有效值:**密文本身**(或没配时的空串)。绝不解密 —— 判定只需要知道「有没有 / 是不是同一串」。 */
function custodyPayoutSecretEff(cfg: Record<string, unknown>): string {
  const s = (cfg.custody as { payoutSecret?: unknown } | undefined)?.payoutSecret;
  return typeof s === 'string' ? s : '';
}
/**
 * SGPay 合同费率的有效值(T10d,D21):**整组当一个叶子**,按 code 排序后的规范串比 —— 改费率 / 改固定费 /
 * 新设 / 删掉一条子通道的合同费率都算「变了」。取值层 `sgpaySpec.readContractFees`(建单快照与页面回显读同一份)。
 */
function contractFeesEff(cfg: Record<string, unknown>): string {
  const sgpay = ((cfg.fiatPay as Record<string, unknown> | undefined)?.sgpay ?? {}) as Record<string, unknown>;
  return contractFeesCanonical(sgpay.contractFees);
}
/** 只读 `config` 的取值函数收 `Pick<Tenant,'config'>`;这里手里是 config 快照。 */
const carrier = (cfg: Record<string, unknown>): ConfigCarrier => ({ config: cfg as ConfigCarrier['config'] });

/**
 * 风控规则各组 + 评分(`RiskRules` 的每个叶子)的中文名、展示方式与放松方向。
 * **类型是 `RiskRules` 映射出来的** —— 规则里新加一个叶子而这里没登记,编译不过;
 * 反方向(这里多登记了一个规则里没有的键)由 `test/controlWeakening.test.ts` 拿 `RISK_RULE_DEFAULTS` 的叶子集合反向比对。
 * 方向的依据(逐项读过 `risk.ts` 里它怎么用):金额阈值 / 频次上限 / 关联账户数 = 调高算松;比例 / 窗口 = 调低(缩短)算松;
 * `multiAccount.matchUa` 是「同 IP 还要求同 UA 才算关联」—— 打开 = 匹配变窄 = 少报,所以**打开算松**。
 */
const RISK_LEAVES: { [G in keyof RiskRules]: { [K in keyof RiskRules[G]]: { label: string; fmt: Fmt; dir: Direction } } } = {
  largeBet: {
    enabled: { label: '大额投注告警开关', fmt: 'bool', dir: 'off' },
    thresholdUsd: { label: '大额投注告警线', fmt: 'usd', dir: 'up' },
  },
  betVelocity: {
    enabled: { label: '投注高频告警开关', fmt: 'bool', dir: 'off' },
    perMin: { label: '每分钟投注笔数告警线', fmt: 'raw', dir: 'up' },
  },
  largeWithdrawal: {
    enabled: { label: '大额提现转人工开关', fmt: 'bool', dir: 'off' },
    thresholdUsd: { label: '大额提现转人工线', fmt: 'usd', dir: 'up' },
  },
  rapidWithdrawal: {
    enabled: { label: '快进快出提现转人工开关', fmt: 'bool', dir: 'off' },
  },
  multiAccount: {
    enabled: { label: '多账户关联告警开关', fmt: 'bool', dir: 'off' },
    minAccounts: { label: '多账户关联最少账户数', fmt: 'raw', dir: 'up' },
    windowDays: { label: '多账户关联回看天数', fmt: 'raw', dir: 'down' },
    matchUa: { label: '多账户关联要求同设备(UA)', fmt: 'bool', dir: 'on' },
  },
  largeDeposit: {
    enabled: { label: '大额充值告警开关', fmt: 'bool', dir: 'off' },
    thresholdUsd: { label: '大额充值告警线', fmt: 'usd', dir: 'up' },
  },
  depositVelocity: {
    enabled: { label: '充值高频告警开关', fmt: 'bool', dir: 'off' },
    perDay: { label: '每日充值笔数告警线', fmt: 'raw', dir: 'up' },
  },
  chargeback: {
    enabled: { label: '拒付告警开关', fmt: 'bool', dir: 'off' },
    maxCount: { label: '拒付告警笔数', fmt: 'raw', dir: 'up' },
  },
  passThrough: {
    enabled: { label: '过账套现转人工开关', fmt: 'bool', dir: 'off' },
    minWagerRatioPct: { label: '过账套现最低打码比例(%)', fmt: 'raw', dir: 'down' },
    windowHours: { label: '过账套现回看小时数', fmt: 'raw', dir: 'down' },
  },
  splitWithdrawal: {
    enabled: { label: '拆单提现转人工开关', fmt: 'bool', dir: 'off' },
    minCount: { label: '拆单提现转人工笔数', fmt: 'raw', dir: 'up' },
    windowHours: { label: '拆单提现回看小时数', fmt: 'raw', dir: 'down' },
  },
  bigWin: {
    enabled: { label: '大额中奖告警开关', fmt: 'bool', dir: 'off' },
    thresholdUsd: { label: '大额中奖告警线', fmt: 'usd', dir: 'up' },
  },
  scoring: {
    highThreshold: { label: '高风险评分线', fmt: 'raw', dir: 'up' },
    forceReviewHighRisk: { label: '高风险强制人工审核', fmt: 'bool', dir: 'off' },
  },
};

/** 把 `RISK_LEAVES` 展开成 `risk.<组>.<键>` 的登记项。取值层:`riskRulesSpec.resolveRiskRules`(风控闸 `risk.riskRules` 也只是调它)。 */
function riskGates(): Record<string, GateSpec> {
  const out: Record<string, GateSpec> = {};
  const groups = Object.entries(RISK_LEAVES) as [keyof RiskRules, Record<string, { label: string; fmt: Fmt; dir: Direction }>][];
  for (const [group, leaves] of groups) {
    for (const [key, leaf] of Object.entries(leaves)) {
      out[`risk.${group}.${key}`] = {
        ...leaf,
        // `RiskRules` 是接口、没有索引签名;叶子只有 number / boolean,这一处断言只为按名字取值。
        eff: (c) => (resolveRiskRules(c)[group] as unknown as Record<string, Eff>)[key],
      };
    }
  }
  return out;
}

/**
 * 资金闸登记表:路径 → 中文名 + 值的展示方式 + **放松方向** + **有效值取法**。
 *
 * **登记与否只影响可读性,不影响记不记** —— 没登记的路径照样进 diff(见文件头)。
 * 判据「这条改动会直接改变某个动作被放行还是被拒绝、或改变钱的数额」。
 * 方向 / 有效值是 T13a 加的:**登记一项就要想清「往哪边改算放松」与「此刻真正生效的值怎么读」**,
 * 两样都是类型必填。取值层不许在这里另抄(各行注释指到它的出处)。
 */
const GATES: Record<string, GateSpec> = {
  // 取值层:自研敞口护栏 / 调额上限 / 人工入账上限 / 最小充值 —— `fundsGateValues.ts`
  // (原 `gameLimits.ts` / `adjustLimits.ts` / `manualCredit.ts` 里的取值,搬进纯层,闸与判定读同一段)。
  'gameLimits.maxBetCents': { label: '单笔最高投注', fmt: 'usdCents', dir: 'up', eff: (c) => cap(gameLimitsFromConfig(c).maxBetCents) },
  'gameLimits.maxPayoutCents': { label: '单笔最高派彩', fmt: 'usdCents', dir: 'up', eff: (c) => cap(gameLimitsFromConfig(c).maxPayoutCents) },
  'adjustLimits.maxPerTxCents': { label: '单笔调整余额上限', fmt: 'usdCents', dir: 'up', eff: (c) => cap(adjustLimitsFromConfig(c).maxPerTxCents) },
  'deposit.minUsd': { label: '最小充值金额', fmt: 'usd', dir: 'down', eff: (c, x) => minDepositUsdRawFromConfig(c) ?? x.platformMinDepositUsd },
  // 配置存美元(`fmt: 'usd'`),取值层给的有效值是分(`effFmt: 'usdCents'`)—— 见 `GateSpec.effFmt`。
  'deposit.manualCreditMaxUsd': { label: '人工入账单笔上限', fmt: 'usd', effFmt: 'usdCents', dir: 'up', eff: (c) => cap(manualCreditMaxCentsFromConfig(c)) },
  // 差错复核门槛(T30,D-417/D-447):调高 = 放松管控(判断型关单更少走复核);调低立即生效。
  // 取值层与判定读同一份(`fundsGateValues.reconReviewThresholdCentsFromConfig` ——
  // `reconExceptionSpec.needsReview` 只认这一份)。**不用 `cap()`**——这道闸没有「0 = 不限」这一档
  // (未配/非数字/≤0 一律回落 $100,取值层永远不会真的返回 0),直接取数值就是有效值。
  'recon.reviewThresholdUsd': { label: '差错复核门槛', fmt: 'usd', effFmt: 'usdCents', dir: 'up', eff: (c) => Number(reconReviewThresholdCentsFromConfig(c)) },
  // 取值层:提现规则 —— `withdrawalConfigSpec.parseWithdrawalConfig`(`withdrawals.withdrawalConfig` 也只是调它)。
  'withdrawal.autoApprove': { label: '提现自动放行', fmt: 'bool', dir: 'on', eff: (c) => parseWithdrawalConfig(c).autoApprove },
  'withdrawal.requirePaymentPassword': { label: '提现要求支付密码', fmt: 'bool', dir: 'off', eff: (c) => parseWithdrawalConfig(c).requirePaymentPassword },
  'withdrawal.whitelistOnly': { label: '提现仅限白名单地址', fmt: 'bool', dir: 'off', eff: (c) => parseWithdrawalConfig(c).whitelistOnly },
  'withdrawal.minUsd': { label: '单笔最低提现', fmt: 'usd', dir: 'down', eff: (c) => parseWithdrawalConfig(c).minUsd },
  'withdrawal.maxUsd': { label: '单笔最高提现', fmt: 'usd', dir: 'up', eff: (c) => cap(parseWithdrawalConfig(c).maxUsd) },
  'withdrawal.dailyMaxUsd': { label: '每日提现上限', fmt: 'usd', dir: 'up', eff: (c) => cap(parseWithdrawalConfig(c).dailyMaxUsd) },
  'withdrawal.dailyMaxCount': { label: '每日提现笔数上限', fmt: 'raw', dir: 'up', eff: (c) => cap(parseWithdrawalConfig(c).dailyMaxCount) },
  // 这一项的 0 = 「一律人工审核」,是最严的一档 —— 所以**不**按「0 = 不限」映射成无穷大,直接比数值。
  'withdrawal.cryptoAutoApproveMaxUsd': { label: '加密自动放行上限', fmt: 'usd', dir: 'up', eff: (c) => parseWithdrawalConfig(c).cryptoAutoApproveMaxUsd },
  'withdrawal.feePercent': { label: '提现费率(%)', fmt: 'raw', dir: 'down', eff: (c) => parseWithdrawalConfig(c).feePercent },
  'withdrawal.feeFixedUsd': { label: '提现固定手续费', fmt: 'usd', dir: 'down', eff: (c) => parseWithdrawalConfig(c).feeFixedUsd },
  'withdrawal.addressCooldownHours': { label: '新收款地址冷静期(小时)', fmt: 'raw', dir: 'down', eff: (c) => parseWithdrawalConfig(c).addressCooldownHours },
  'withdrawal.resetCooldownHours': { label: '改密后提现冷静期(小时)', fmt: 'raw', dir: 'down', eff: (c) => parseWithdrawalConfig(c).resetCooldownHours },
  'withdrawal.payoutMode': { label: '出款模式', fmt: 'raw', dir: 'any', eff: (c) => parseWithdrawalConfig(c).payoutMode },
  // 取值层:推广与签到 —— `referralConfig.ts` / `checkinConfig.ts`(本来就是纯函数)。封顶的 0 / 未配 = 不限。
  'loyalty.referralLifetimeCapCents': { label: '返佣终身封顶', fmt: 'usdCents', dir: 'up', eff: (c) => cap(referralLifetimeCapCents(carrier(c))) },
  'loyalty.referralDailyCapCents': { label: '返佣每日封顶', fmt: 'usdCents', dir: 'up', eff: (c) => cap(referralDailyCapCents(carrier(c))) },
  'loyalty.referralMinClaimCents': { label: '返佣最低领取额', fmt: 'usdCents', dir: 'down', eff: (c) => Number(referralMinClaimCents(carrier(c))) },
  'loyalty.referralEnabled': { label: '推广返佣开关', fmt: 'bool', dir: 'on', eff: (c) => referralEnabledFromConfig(c) },
  'checkinEnabled': { label: '每日签到开关', fmt: 'bool', dir: 'on', eff: (c) => checkinEnabled(c) },
  // 营销小游戏(2026-09-19,ADR-53):开 = 放开一条收钱路径,与签到同向;取值层 `minigameConfig.minigameEnabled`(未配 = 关)。
  'minigames.luckywheel': { label: '幸运转盘开关', fmt: 'bool', dir: 'on', eff: (c) => minigameEnabled(c, 'luckywheel') },
  'minigames.chohan': { label: '猜单双开关', fmt: 'bool', dir: 'on', eff: (c) => minigameEnabled(c, 'chohan') },
  // 演示模式(2026-09-23,PRD `2026-09-23-mobile-demo-panel`):开 = 这个站点上任何访客都能免密进两个演示账号,
  // 与开一条收钱路径同向(放松);取值层 `demoModeConfig.demoModeEnabled`(未配 = 关)。写入口是 `PUT /api/admin/demo-mode`。
  'demoMode.enabled': { label: '演示模式开关', fmt: 'bool', dir: 'on', eff: (c) => demoModeEnabled(c) },
  // ── 托管:国库地址与出款密钥(2026-09-19 T13c,PRD §3.3 第 5 条)──────────────────────
  // 「改国库地址 = 下一次归集进别人口袋」「换出款密钥 = 换一台机器来领单」——
  // 没有大小之分,**任何变化**(新设 / 更换 / 清空 / 增删一个地址)都按放松处理。
  // 取值层:`custodyTreasuryEff` / `custodyPayoutSecretEff`(就在下面,读的是同一段 `custody` 子树)。
  // ⚠️ 只登记**人改的那两格**:签名器自报的 `treasury.observedEvm / observedTron / observedAt`
  // (`custody.noteObservedTreasury`,10 秒一次的轮询)不是人改的,登记它等于每次轮询都在「放松管控」。
  // `fmt: 'raw'` 让**审计**留下地址本身(公开信息,事后要查「换成了哪一组」);
  // `display` 让**审批摘要**只说「几个地址」—— 一串 42 位地址塞进一句话,审批人一眼什么也判断不出来。
  'custody.treasury.evm': {
    label: '国库地址(EVM)', fmt: 'raw', dir: 'any', eff: (c) => custodyTreasuryEff(c, 'evm'),
    display: (b, a) => ({ from: treasuryCountLabel(b), to: treasuryCountLabel(a) }),
  },
  'custody.treasury.tron': {
    label: '国库地址(Tron)', fmt: 'raw', dir: 'any', eff: (c) => custodyTreasuryEff(c, 'tron'),
    display: (b, a) => ({ from: treasuryCountLabel(b), to: treasuryCountLabel(a) }),
  },
  // 值是 `secretBox` 密文;`fmtValue` 按词形把它脱敏成 `***`(路径末段含 `secret`),比较只比「密文等不等」,不解密。
  // **审批页只显示「出款密钥将被更换」**(PRD §3.3):连密文都不给看 —— `from` 是空串,
  // 给 `relaxItemText` 的哨兵,它会把这一项渲染成一句完整的话而不是「A → B」。
  'custody.payoutSecret': {
    label: '出款密钥', fmt: 'raw', dir: 'any', eff: (c) => custodyPayoutSecretEff(c),
    display: () => ({ from: '', to: '将被更换' }),
  },
  // ── SGPay 合同费率(2026-09-28 T10d,D21 / D-538)────────────────────────────────────────
  // 合同费率决定「通道多扣了没有」的判据:配低了,每一笔多扣都判一致 —— 与托管那两格一样没有大小之分,
  // **任何变化**(改费率 / 改固定费 / 新设 / 删掉一条子通道的)都按放松处理(PRD 第 349 行「修改走放松管控审批」)。
  // 只登记这一格(以 code 为键的对象,整组当叶子):通道限额 / 开关在 `channels` 数组里,不在这里,改它们不进审批。
  // `display` 给审批摘要一句人话(「alipay 1.85% + 每笔 ¥0.50」),不把万分点与分的原始 JSON 摆给审批人。
  'fiatPay.sgpay.contractFees': {
    label: 'SGPay 合同费率', fmt: 'raw', dir: 'any', eff: (c) => contractFeesEff(c),
    display: (b, a) => ({ from: contractFeesText(b), to: contractFeesText(a) }),
  },
  // 风控规则各组 + 评分(评分那两项原来就在这张表里,现在与其余各组同源展开)。
  ...riskGates(),
};

/** 四类礼金的名字(与 VIP 配置页「礼金打码」四块同名)。 */
/** 一个非闸配置键的名字;要换算 / 转「开关」显示的再带 `fmt`(不写 = `raw`,与没登记时一样)。 */
type PlainLabel = string | { label: string; fmt: Fmt };

const REWARD_KIND_LABELS: Record<string, string> = { levelUp: '升级礼金', weekly: '周礼金', monthly: '月礼金', birthday: '生日礼金' };

/**
 * 不是资金闸、但原始路径运营看不懂的键:只配中文名,不改 action 名(不影响「记不记」与动作分档,只影响可读性)。
 *
 * **范围 = 租户设置保存路径(`PUT /api/admin/tenant`)zod 声明的全部会落进配置的键**(战役「风控与审计整改」TW1 · 走查 #4:
 * 审计详情里 `bigWinMultiplier 未设 → 60;brandName 甲站 → 甲站` 英文键夹在中文句子里)。资金闸另在 `GATES`,风控各组在 `RISK_LEAVES`,
 * 那两处的路径不在这里重复登记;`test/configAuditLabels.test.ts` 拿「保存路径 zod 的每个键」逐个对着 `GATES ∪ 这里 ∪ 动态前缀` 核 ——
 * 新加一个键而没有名字,守卫会点名。
 *
 * **名字取运营在页面上看到的那个词**(大奖倍率阈值 = 设置页那个输入框的标题),不另起新叫法:审计里叫 A、页面上叫 B,运营就对不上是不是同一项。
 * **金额类的键存的是「分」**:标量的按 `usdCents` 显示成美元(与资金闸同一个展示函数,`$10.00` 而不是 `1000`);
 * 数组整包当叶子的(每级封顶 / 里程碑档)没法逐个换算,值原样显示,名字里写明单位「(分)」。开关类显示「开 / 关」而不是 `true / false`。
 * **格式只影响这一批新登记的键**;没登记的路径回落格式不变(`raw` + 原始路径)。
 * `switchOffLog` 是配置写入口在开关翻面时自动写的关闭记录(PRD `2026-09-17-switch-off-no-backfill`),
 * 数组整包当叶子比较,所以路径就是 `switchOffLog.referral` / `switchOffLog.rebate` 两条。
 */
const PLAIN_LABELS: Record<string, PlainLabel> = {
  'demoMode.slot1UserId': '演示 1 账号',
  'demoMode.slot2UserId': '演示 2 账号',
  'switchOffLog.referral': '推广返佣开关关闭记录',
  'switchOffLog.rebate': '返水开关关闭记录',
  // 站点基础(设置页)
  brandName: '品牌名',
  primaryColor: '主题色(已退役)',
  bigWinMultiplier: '大奖倍率阈值(×)',
  // 签到(签到页;开关 `checkinEnabled` 在 GATES)
  checkinSchedule: '签到 7 天金额(美元)',
  // 新版玩家前端(站点基础页的开关;不进 GATES:不碰钱,开 / 关都不是放松管控,PRD `2026-12-19-new-ui-v2-integration` §-1 第 5 问)
  playerUiV2: { label: '启用新版玩家前端(/v2)', fmt: 'bool' },
  // 异地 / 新设备登录提醒(配置页「异地 / 新设备登录提醒」卡)
  'loginAlert.enabled': { label: '登录提醒开关', fmt: 'bool' },
  'loginAlert.maxPerDay': '每人每日提醒上限',
  'loginAlert.knownWindowDays': '已知设备回看天数',
  'loginAlert.retentionDays': '登录记录保留天数',
  // 推广返佣(推广设置页;封顶 / 最低领取 / 开关 在 GATES)
  'loyalty.referralRateLevels': '推广返佣级数',
  'loyalty.referralMinDepositCents': { label: '推广有效下线最低充值', fmt: 'usdCents' },
  'loyalty.referralMinTurnoverCents': { label: '推广有效下线最低投注', fmt: 'usdCents' },
  'loyalty.referralMilestoneExpiryDays': '推广里程碑奖金有效天数',
  'loyalty.referralMilestoneWagering': '推广里程碑奖金打码倍数',
  'loyalty.referralMilestones': '推广里程碑奖励档(分)',
  'loyalty.referralTurnoverSince': '推广按投注计佣起算时刻',
  'loyalty.vipTiers': 'VIP 等级表(旧版)',
  // VIP(VIP 配置页)
  'vip.enabled': { label: 'VIP 体系开关', fmt: 'bool' },
  'vip.tiers': 'VIP 等级表',
  'vip.weeklyStipendDay': '周礼金结算日',
  'vip.monthlyStipendDay': '月礼金结算日',
  'vip.weeklyEnabled': { label: '周礼金开关', fmt: 'bool' },
  'vip.monthlyEnabled': { label: '月礼金开关', fmt: 'bool' },
  'vip.birthdayMinSetDays': '生日资格天数',
  'vip.rebateClaimMinCents': { label: '返水最低领取门槛', fmt: 'usdCents' },
  ...Object.fromEntries(Object.entries(REWARD_KIND_LABELS).flatMap(([kind, name]) => [
    [`vip.rewards.${kind}.wagerX`, `${name}打码倍数`],
    [`vip.rewards.${kind}.expiryDays`, `${name}过期天数`],
  ])),
  // 返水规则(返水规则页;表格类的行键是场馆 / 等级,走下面的前缀表)
  'rebate.enabled': { label: '返水开关', fmt: 'bool' },
  'rebate.mode': '返水模式',
  'rebate.dailyCapByLevel': '各 VIP 等级返水每日封顶(分)',
  'rebate.excluded': '返水排除项',
};

/**
 * 路径中间夹着「场馆 / 分类 / 等级」键的叶子(运营新建一个场馆就多一行,不能逐条登记)按**前缀 + 后缀键**认。
 * 名字后面带上那把键,运营才能看出改的是哪一行。键里不会有点(场馆 / 分类 / 供应商键都是 `[a-z0-9_-]` 一类,`providerLimits` 同一假设)。
 */
const PLAIN_PREFIX_LABELS: readonly { prefix: string; label: (rest: string) => string }[] = [
  { prefix: 'rebate.matrix.', label: (r) => { const i = r.lastIndexOf('.'); return i < 0 ? `返水费率(${r})` : `返水费率(场馆 ${r.slice(0, i)} · 等级 ${r.slice(i + 1)})`; } },
  { prefix: 'rebate.tiers.', label: (r) => `返水阶梯(场馆 ${r})` },
  { prefix: 'rebate.settleMode.', label: (r) => `返水结算方式(场馆 ${r})` },
  { prefix: 'rebate.venueMarginBps.', label: (r) => `场馆利润空间(场馆 ${r})` },
  { prefix: 'loyalty.referralRateByCategory.', label: (r) => `推广返佣比例(大类 ${r})` },
  { prefix: 'loyalty.referralRateByVenue.', label: (r) => `推广返佣比例(场馆 ${r})` },
];

/** 非资金闸路径的中文名;没登记(也不在前缀表里)返回 `undefined`,由调用方回落成原始路径。 */
export function plainLabelOf(path: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(PLAIN_LABELS, path)) {
    const e = PLAIN_LABELS[path];
    return typeof e === 'string' ? e : e.label;
  }
  for (const p of PLAIN_PREFIX_LABELS) {
    if (path.startsWith(p.prefix) && path.length > p.prefix.length) return p.label(path.slice(p.prefix.length));
  }
  return undefined;
}

/** 非资金闸路径的值展示格式(没登记 / 没写 = `raw`)。 */
function plainFmtOf(path: string): Fmt {
  if (!Object.prototype.hasOwnProperty.call(PLAIN_LABELS, path)) return 'raw';
  const e = PLAIN_LABELS[path];
  return typeof e === 'string' ? 'raw' : e.fmt;
}

/** 资金闸路径集合(给守卫与调用方用)。 */
export const MONEY_GATE_PATHS = Object.keys(GATES);

/** 风控规则的叶子路径(`risk.<组>.<键>`),从 `RISK_RULE_DEFAULTS` 推出来 —— 给守卫与 `GATES` 里的风控项反向比对。 */
export const RISK_LEAF_PATHS: readonly string[] = Object.entries(RISK_RULE_DEFAULTS)
  .flatMap(([g, leaves]) => Object.keys(leaves).map((k) => `risk.${g}.${k}`));

/**
 * **三方资金闸的租户覆盖**(`providerLimits.<供应商>.<键>`,T02 · D-262)。
 *
 * 它们按上面那条判据毫无疑问是资金闸 —— 改的是「对方发来的钱入账时挂不挂保护态」「欠多少进保护态」——
 * 而原来没登记,于是租户在「资金限额」页改了它,审计记成普通 `tenant.update`、`gate: false`,
 * 按动作筛「谁动过限额」时查不到。路径中间有一段供应商键,不能进上面那张按全路径登记的表,
 * 所以按形状认:第一段 `providerLimits`、最后一段是租户可覆盖的三个键之一(键清单与名字取自取值层,不抄)。
 *
 * **方向与有效值(T13a)**:各键的放松方向是类型 `Record<TenantOverrideKey, …>` —— `TENANT_OVERRIDE_KEYS` 里加一个键而没登记方向,编译不过。
 * 取值层是 `providerLimitsSpec` 的 `acceptTenantCap` / `acceptTenantThreshold`(租户值被采纳的口径)。实际生效值是
 * 「平台有效值与租户覆盖取更严」,而平台值不在租户配置里 —— 所以这里只比**租户这一份**:
 *  · 上限:没有被采纳的租户值 = 回到平台值 = 不比任何一个被采纳的租户值更紧,当无穷大(清空覆盖算调高);
 *  · 负余额阈值:越负越松,没有被采纳的租户值当负无穷。
 * 这会把「清空一个本来就比平台宽、早已不生效的覆盖」也标成放松 —— 偏保守,宁可多标一条。
 */
const PROVIDER_LIMIT_DIRECTIONS: Record<TenantOverrideKey, { dir: Direction; eff: (raw: unknown) => number }> = {
  unanchoredMaxPerTxCents: { dir: 'up', eff: (raw) => { const v = acceptTenantCap(raw); return v === null ? Infinity : Number(v); } },
  unanchoredMaxPerDayCents: { dir: 'up', eff: (raw) => { const v = acceptTenantCap(raw); return v === null ? Infinity : Number(v); } },
  negativeBalanceThresholdCents: { dir: 'down', eff: (raw) => { const v = acceptTenantThreshold(raw); return v === null ? -Infinity : Number(v); } },
};

/** 三方资金闸的路径形状(只用来在两份配置里枚举出所有 `providerLimits.<供应商>.<键>` 路径)。 */
export function providerLimitPaths(...configs: (Record<string, unknown> | null | undefined)[]): string[] {
  const providers = new Set<string>();
  for (const c of configs) {
    const pl = c?.providerLimits;
    if (pl && typeof pl === 'object' && !Array.isArray(pl)) for (const p of Object.keys(pl)) providers.add(p);
  }
  return [...providers].flatMap((p) => TENANT_OVERRIDE_KEYS.map((k) => `providerLimits.${p}.${k}`));
}

function providerGateOf(path: string): GateSpec | undefined {
  const m = /^providerLimits\.([^.]+)\.([^.]+)$/.exec(path);
  if (!m) return undefined;
  const key = TENANT_OVERRIDE_KEYS.find((k) => k === m[2]);
  if (!key) return undefined;
  const provider = m[1];
  const d = PROVIDER_LIMIT_DIRECTIONS[key];
  return {
    label: `${TENANT_OVERRIDE_LABELS[key]}(${provider})`,
    fmt: 'usdCents',
    dir: d.dir,
    eff: (c) => {
      const pl = c.providerLimits;
      const one = pl && typeof pl === 'object' ? (pl as Record<string, unknown>)[provider] : undefined;
      return d.eff(one && typeof one === 'object' ? (one as Record<string, unknown>)[key] : undefined);
    },
  };
}

/** 这条路径是不是资金闸:全路径登记表 ∪ 三方资金闸的形状。`diffTenantConfig` 只经这一个入口判。 */
export function moneyGateOf(path: string): GateSpec | undefined {
  return GATES[path] ?? providerGateOf(path);
}

/**
 * 值必须脱敏的路径判据。**按最后一段的词形判,不按登记表** ——
 * 登记表要靠人记得加,而这条要防的正是"某天有人往 PUT 里加了个密钥字段"。
 * 命中就只记 `***`(仍然记"它变了",这本身是要留痕的事)。
 */
/** 导出给 `platformConfigAudit` 的敏感键登记用(它在这份词表之上再加宽,词表只有这一份)。 */
export const SENSITIVE = /(secret|password|passwd|apikey|api_key|token|xpub|mnemonic|privatekey|private_key|credential)/i;

/** 单个值最长记多少字符 —— vipTiers 这类数组整包塞进去会把审计行撑爆。 */
const MAX_VALUE_LEN = 120;
/** 一次最多记多少条 —— 放松项与资金闸优先保留(见 `diffTenantConfig` 结尾)。 */
const MAX_CHANGES = 40;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 数字转美元串。**整数分用字符串切,不做浮点除法**(与全站金额口径一致)。 */
function usdFromCents(cents: number): string {
  const neg = cents < 0;
  const s = String(Math.abs(Math.trunc(cents))).padStart(3, '0');
  const int = s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}$${int}.${s.slice(-2)}`;
}

/**
 * 一个值展示成什么。**脱敏只对「可能是密钥的值」生效(T45)**:布尔(只有两个取值)与「未设」(`undefined` / `null`,根本没有值)
 * 不可能是密钥,不脱敏 —— 「提现要求支付密码」(`withdrawal.requirePaymentPassword`)这类**开关**的路径末段恰好含 `password`,
 * 一律脱敏的话审计与放松判定摘要里它是 `*** → ***`(租户从没存过这条规则时是 `*** → 关`),有人把这道保护关掉,事后看不出改前改后各是什么。
 * 字符串 / 对象 / 数组 / 数字仍按路径末段的词形一律 `***`(数字有意保守:登记表里没有数字类的敏感词路径,
 * `test/configAuditFmt.test.ts` 钉着这一点 —— 哪天有了,要先想清它显示 `***` 是不是想要的)。
 */
export function fmtValue(v: unknown, fmt: Fmt, path: string): string {
  const carriesNoSecret = typeof v === 'boolean' || v === undefined || v === null;
  if (!carriesNoSecret && SENSITIVE.test(path.split('.').pop() ?? '')) return '***';
  // **未设置与 0 必须长得不一样**:全站三态口径是「留空 = 回退平台默认 · 0 = 不限」,
  // 把 undefined 显示成 0 会让审计把"取消了上限"和"恢复默认"记成同一件事。
  if (v === undefined || v === null) return '未设';
  if (fmt === 'bool') return v === true ? '开' : v === false ? '关' : String(v);
  if (typeof v === 'number') {
    if (fmt === 'usdCents') return usdFromCents(v);
    if (fmt === 'usd') return usdFromCents(Math.round(v * 100));
    return String(v);
  }
  // **空串要看得见**(2026-08-31 实机拍到):`品牌名 "" → "审计验收"` 原样渲染成
  // 「brandName  → 审计验收」,箭头左边什么都没有 —— 读起来像"这一列坏了",
  // 而它其实是一条正确的记录。空串与「未设」是两回事(键在但值为空 vs 键不存在),
  // 所以给两个不同的词。
  if (typeof v === 'string') {
    if (v === '') return '(空)';
    return v.length > MAX_VALUE_LEN ? `${v.slice(0, MAX_VALUE_LEN)}…` : v;
  }
  let s: string;
  try {
    s = JSON.stringify(v) ?? String(v);
  } catch {
    s = String(v);
  }
  return s.length > MAX_VALUE_LEN ? `${s.slice(0, MAX_VALUE_LEN)}…` : s;
}

/** 把嵌套对象摊平成 `a.b.c` → 值。数组当叶子(整包比较),不逐元素展开。 */
function flatten(obj: unknown, prefix = '', out: Map<string, unknown> = new Map()): Map<string, unknown> {
  if (!isPlainObject(obj)) return out;
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v)) flatten(v, path, out);
    else out.set(path, v);
  }
  return out;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * 改前 / 改后两份 config 的叶子级差异。
 *
 * **两份快照必须取自同一个行锁内**(见 `updateTenantConfig`):在锁外各读一次的话,
 * 中间夹进来的别人的写入会被算成"本次改的",而那正是审计最不能撒谎的地方。
 */
export function diffTenantConfig(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  /**
   * 放松判定的结果(`controlWeakening.weakenedControls`,**由调用方拿完整的改前 / 改后配置在这次 diff 之前算好**)。
   * 判定不在这里跑、也不读本函数产出的(会被截断的)变更清单 —— 放在截断之后跑的话,放松项可能已经被丢掉、漏判;
   * 放在外面、按完整配置判,截断只影响「记几条」,不影响「判了什么」。缺省 = 没有放松项。
   */
  weakened: readonly Pick<WeakenedItem, 'path'>[] = [],
): ConfigChange[] {
  const weakenedPaths = new Set(weakened.map((w) => w.path));
  const a = flatten(before ?? {});
  const b = flatten(after ?? {});
  const paths = new Set([...a.keys(), ...b.keys()]);
  const changes: ConfigChange[] = [];
  for (const path of paths) {
    const from = a.get(path);
    const to = b.get(path);
    if (sameValue(from, to)) continue;
    const gate = moneyGateOf(path);
    changes.push({
      path,
      label: gate?.label ?? plainLabelOf(path) ?? path,
      from: fmtValue(from, gate?.fmt ?? plainFmtOf(path), path),
      to: fmtValue(to, gate?.fmt ?? plainFmtOf(path), path),
      gate: !!gate,
      weakened: weakenedPaths.has(path),
    });
  }
  return sortAndCapChanges(changes);
}

/**
 * 排序 + 截断:**放松项排最前,资金闸次之** —— 截断时先丢的是无关紧要的那些。
 *
 * 单独导出是因为 T13c 的六合彩赔率 / 限额差异(`lotteryRelaxSpec.diffLotteryPlays`)也要落进同一个
 * `metadata.changes` 字段、被审计页同一列渲染。各抄一个 `slice(0, 40)` 的形态是
 * 「同一列里两种截断口径」,而漂的那一边只在条目多的时候才看得出来。
 */
export function sortAndCapChanges(changes: ConfigChange[]): ConfigChange[] {
  changes.sort((x, y) => {
    if (x.weakened !== y.weakened) return x.weakened ? -1 : 1;
    if (x.gate !== y.gate) return x.gate ? -1 : 1;
    return x.path.localeCompare(y.path);
  });
  return changes.slice(0, MAX_CHANGES);
}

/** 详情列显示的一句话。审计页那一列只有 280px + 悬停看全,所以这里要人话优先。 */
export function summarizeChanges(changes: ConfigChange[]): string {
  if (changes.length === 0) return '无实际改动';
  return changes.map((c) => `${c.label} ${c.from} → ${c.to}`).join(';');
}

/**
 * 审计动作名。**动了资金闸就换一个名字** —— 审计页按动作筛的时候,
 * 「谁动过限额」必须能从几百行 `tenant.update` 里挑出来,否则记了也查不到。
 */
export function auditActionFor(changes: ConfigChange[]): string {
  return changes.some((c) => c.gate) ? 'tenant.limits.update' : 'tenant.update';
}
