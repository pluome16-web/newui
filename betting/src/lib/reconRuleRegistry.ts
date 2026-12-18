/**
 * 对账规则登记表(T6ab 第②段,战役「对账优化」)。无 IO、不带 `server-only` ——
 * 纯数据 + 类型,PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.0.1(第 403–405 行)。
 *
 * 每个对账维度一条:匹配键优先级 / 比较字段 / 容差 / 允许的匹配形态 / 等待窗口 / 可自愈细类。
 *
 * 本卡只登记 **D08 一条**,并让它有真实读者 —— 把流水核对里写死的"候选时间窗 ±30 分钟"
 * (原 `reconStatementSpec.ts:98` 与 `reconStatementImport.ts:106-107` 两处各写一份)
 * 改成读这张表(`candidateWindowMs('D08')`)。T5 的行为逐字不变,现有 E2E
 * (`e2e-recon-statement.ts` / `e2e-recon-match.ts`)全绿为证。
 *
 * **可自愈细类不另写一份**:从 `KIND_REGISTRY`(`reconExceptionSpec.ts`)引用,不复制——
 * 单一事实源在那边。守卫(`test/reconRuleRegistry.test.ts`)钉住:登记表里每条规则的
 * `selfHealableKinds` 都必须在 `KIND_REGISTRY` 里被登记为 `selfHealable: true`,
 * 免得这张表说"可自愈"而差错台那张表其实没打开这个开关。
 */
import { KIND_REGISTRY, isRegisteredKind, type ReconExceptionKind } from './reconExceptionSpec';
import { DomainError } from './domainError';

/** 「维度没登记」是配置/接线错误(不该发生的内部不变量),不是业务拒绝——继承
 *  `DomainError` 只为了不撞裸抛错基线锁(`test/bareThrowBaseline.test.ts`)。 */
export class ReconRuleRegistryError extends DomainError {}

export type ReconMatchShapeAllowed = 'ONE_TO_ONE' | 'ONE_TO_MANY' | 'MANY_TO_ONE';

export interface ReconRuleEntry {
  /** 中文名,给以后的页面用。 */
  label: string;
  /** 匹配键优先级——先按第一个键试,没有唯一命中再按下一个(纯文档字段,由各维度适配器解释)。 */
  matchKeyPriority: readonly string[];
  /** 参与比对的字段。 */
  compareFields: readonly string[];
  /** 金额容差,最小单位整数;`0n` = 精确相等。 */
  toleranceMinor: bigint;
  /** 允许的匹配形态。 */
  allowedShapes: readonly ReconMatchShapeAllowed[];
  /** 候选/等待窗口,毫秒。 */
  candidateWindowMs: number;
  /**
   * 可自愈的细类——必须都在 `KIND_REGISTRY` 里 `selfHealable: true`(守卫钉住,
   * 见文件头说明)。
   */
  selfHealableKinds: readonly ReconExceptionKind[];
  /**
   * 多次复核时点(T10a 起,PRD §2.0.3)。窗口 D 在 D + `days` 天的日界之后各复核一次
   * (到期时刻 = 那天日界 + `candidateWindowMs`);`monthEndTailDays` = 次月 1 日起,对上月最后
   * N 天里还没过 T+7 的窗口补跑一次(`MONTH_END`)。不填 = 这个维度没有多次复核。
   */
  recheck?: {
    readonly after: readonly { readonly trigger: 'RECHECK_T1' | 'RECHECK_T7'; readonly days: number }[];
    readonly monthEndTailDays: number;
    /** 过期多久不再补扫(天):调度停了几天,恢复后补扫这个范围内已到期未复核的窗口。 */
    readonly lookbackDays: number;
  };
  /** 窗口按谁的日切:`'adapter'` = 通道适配器声明的日切(D05,PRD §2.0.1);不填 = 租户时区。 */
  dayCutSource?: 'adapter';
  /**
   * 容差怎么用(T10c 起):不填 = `toleranceMinor` 就是整笔容差;`'per_item'` = 容差 =
   * 窗口内笔数 × `toleranceMinor`(D06 余额粗核:手续费逐笔取整误差上界,PRD §3.0.4)。
   */
  toleranceScale?: 'per_item';
  /**
   * 批量熔断:不填 = 按各维度自己的熔断接线;`false` = **刻意不接熔断**(写明,免得下一个人
   * 以为漏了顺手接上)。
   */
  circuitBreaker?: false;
  /**
   * 计算出来的对方金额怎么取整到最小单位(T10d 起):`'half_up'` = 四舍五入(半分进位)。
   * 不填 = 这个维度不做乘除、没有取整这一步。读者:`fiatFeeSpec.contractFeeMinor`(D21)。
   */
  rounding?: 'half_up';
}

export const RECON_RULE_REGISTRY = {
  // D01(T8a 第②段,战役「对账优化」):加密充值链上勾对。窗口日界缓冲 2 小时
  // (`cryptoRecon.ts` 只从这里读 `candidateWindowMs('D01')`,纯层不另写常量)——
  // 我方集合 = 本网络 CRYPTO 充值单中 `createdAt ∈ [窗口起点, 窗口终点 + 2 小时)`。
  D01: {
    label: '加密充值链上勾对',
    // 先按主键(链上事件本身)唯一命中;没有才退化到人工入账单的 (txHash, 地址, 金额) 键,
    // 同样只认唯一命中(与 `cryptoReconSpec.ts#matchObservationAgainstOrders` 实际顺序一致)。
    // T8h-1:观测**没有事件序号**(TRON 真实响应)时不走前两个,按 (txHash, 收款地址, 代币合约) 唯一匹配
    // (`cryptoReconSpec.matchByTxAddressContract`,与 D02 / 自愈回查共用),配上再比金额。
    matchKeyPriority: ['txHash:logIndex', 'txHash:address:receivedBaseUnits', 'txHash:address:tokenContract(观测无序号时)'],
    compareFields: ['address', 'receivedBaseUnits'],
    toleranceMinor: 0n,
    allowedShapes: ['ONE_TO_ONE'],
    candidateWindowMs: 2 * 60 * 60 * 1000,
    // 本卡只建 `ours_missing`/`theirs_missing`/`amount_diff`/`field_diff`/`ledger_link_missing`/
    // `unidentified_inflow` 六个细类;`status_diff` 本卡没有建这一类(没有对应的判定路径),
    // 不列进来——列了会让守卫去 `KIND_REGISTRY` 核对一个本卡从未写入的细类,没有意义。
    selfHealableKinds: ['ours_missing', 'theirs_missing'],
  },
  // D02(T8b,战役「对账优化」):加密出款正反向核对。窗口日界缓冲 2 小时,与 D01 同一个数
  // (`cryptoRecon.ts` 只从这里读 `candidateWindowMs('D02')`)——我方集合 = 本网络
  // `payoutStatus ∈ {SENT, CONFIRMED}` 的提现,`updatedAt ∈ [窗口起点, 窗口终点 + 2 小时)`。
  D02: {
    label: '加密出款正反向核对',
    // 有 `payoutLogRef` 的按主键(链上事件本身)唯一命中;没有的(仍 SENT,未 confirm)退化到
    // (txHash, 收款地址) 键,同样只认唯一命中(`cryptoReconSpec.ts#pairOutflowFactsWithWithdrawals`
    // 实际顺序一致)。T8h-1:观测**没有事件序号**(TRON)时不走前两个,按 (txHash, 收款地址, 代币合约) 唯一匹配
    // (与 D01 / 自愈回查共用 `cryptoReconSpec.matchByTxAddressContract`),一张提现只配一条观测。
    matchKeyPriority: ['txHash:logIndex', 'txHash:toAddress', 'txHash:toAddress:tokenContract(观测无序号时)'],
    compareFields: ['toAddress', 'tokenContract', 'netBaseUnits'],
    toleranceMinor: 0n,
    allowedShapes: ['ONE_TO_ONE'],
    candidateWindowMs: 2 * 60 * 60 * 1000,
    // 本卡建 `theirs_missing`/`amount_diff`/`field_diff`/`unregistered_outflow`/`ledger_link_missing`
    // 五个细类;`theirs_missing` 才可自愈(D-521 指挥官补:自愈黑名单只摘 D02 一档,回查函数是
    // D02 专属的,不与 D01 共用,见 `reconExceptionSelfHealSpec.ts`)。`unregistered_outflow` 不可
    // 自愈(`KIND_REGISTRY` 已如此)。
    selfHealableKinds: ['theirs_missing'],
  },
  // D03(T8b)反向段:归集反向核对(充值地址转出)。正向验真 + 补录仍是 `sweepVerify.ts` 的职责
  // (T35),本卡不碰;两半共用的口径是「本租户已登记地址 = `payoutChainCheck.treasuryKeys`」,
  // 刻意不同的是触发频率(每日偿付轮 vs 挂在本文件同一个加密对账定时任务里)。
  D03: {
    label: '归集反向核对(充值地址转出)',
    matchKeyPriority: ['txHash:toAddress'],
    compareFields: ['toAddress', 'tokenContract'],
    toleranceMinor: 0n,
    allowedShapes: ['ONE_TO_ONE'],
    candidateWindowMs: 2 * 60 * 60 * 1000,
    // 本卡反向段只建 `unregistered_outflow`(严重、不可自愈)。`theirs_missing`(T35 归集验真
    // MISMATCH)继续被 `NEVER_SELF_HEAL_DIMENSIONS` 排除,本卡不建它、也不放开它的自愈
    // (D-513 第8条明文,D03 原样留在黑名单)。
    selfHealableKinds: [],
  },
  // D04(T8d,战役「对账优化」D-517):加密地址余额筛查 + 代币冻结检查。每天读一遍「真收到过钱的
  // 充值地址」与国库地址的实际余额,和「按我方记录应该有多少」比。这里的 `candidateWindowMs` 的读者是
  // 「应有余额的截止时刻 = 读余额的块时间(EVM)/ 读取时刻(TRON)− 10 分钟」(`cryptoBalanceScreen.ts`
  // 只从这里读,纯层不另写常量):缓冲内落地的转账会造成一次假的「覆盖存疑」,不建单,下一轮自然消失。
  // 余额不等**不建单**(只计「覆盖存疑」+ 写一条 `D04:<网络>` 观测,由逐笔层 D01 / D03 去追);
  // 只有 `token_frozen`(发行方冻结)建单,严重、**不可自愈**。接批量熔断(门槛同 D01)。
  D04: {
    label: '加密地址余额筛查与冻结检查',
    matchKeyPriority: ['address:tokenContract'],
    compareFields: ['balanceBaseUnits'],
    toleranceMinor: 0n,
    allowedShapes: ['MANY_TO_ONE'],
    candidateWindowMs: 10 * 60 * 1000,
    selfHealableKinds: [],
  },
  // D05(T10a,战役「对账优化」):法币逐笔复核。对象 = 窗口内进入终态的法币单(已入账 / 失败 /
  // 过期未付),键 = 对方单号(由通道适配器翻译,判定层不认识具体通道)。窗口按**适配器声明的日切**
  // 切(PRD §2.0.1,不是租户时区);T+1 / T+7 各一次,月末对上月最后 7 天补跑 T+7。
  // `candidateWindowMs` 在这里的读者是「复核到期时刻 = 那天日界 + 1 小时」(`fiatReconSpec.ts`
  // 的到期计算只从这里读,不另写常量)——给当天日界附近的入账 / 过期落定留一小时。
  D05: {
    label: '法币逐笔复核',
    matchKeyPriority: ['providerNo', 'queryKey'],
    compareFields: ['status', 'paidMinor', 'feeMinor', 'providerNo'],
    toleranceMinor: 0n,
    allowedShapes: ['ONE_TO_ONE'],
    candidateWindowMs: 60 * 60 * 1000,
    // 可自愈的三类都只对**本维度复核建的单**生效(按 dedupeKey 前缀区分来源,见
    // `reconExceptionSelfHealSpec.ts` 的前缀放行表);存量补建的 D05 单(T36)继续不自愈。
    selfHealableKinds: ['ours_missing', 'theirs_missing', 'status_diff'],
    recheck: {
      after: [{ trigger: 'RECHECK_T1', days: 1 }, { trigger: 'RECHECK_T7', days: 7 }],
      monthEndTailDays: 7,
      lookbackDays: 8,
    },
    dayCutSource: 'adapter',
  },
  // D06(T10c,战役「对账优化」):法币通道商户余额粗核。每天在**通道日界(适配器声明,SGPay UTC+8)
  // 之后 `candidateWindowMs`** 起拍一张余额快照(这里 `candidateWindowMs` 的读者是「快照时点 =
  // 日界 + 30 分钟」,`fiatBalanceSpec.ts` 只从这里读);相邻两天两张快照之间:对方余额变化 vs 我方
  // 按 `creditedAt` 落在 (前一张 takenAt, 后一张 takenAt] 的入账单 Σ(实付 − 手续费)。
  // 容差 = 窗口内笔数 × 1 分(`toleranceScale: 'per_item'`);`balance_up` / `balance_down` 严重、
  // **不可自愈**;每个窗口最多一张单,**不接熔断**(`circuitBreaker: false`,理由见 flows-recon)。
  D06: {
    label: '法币商户余额粗核',
    matchKeyPriority: ['snapshotWindow'],
    compareFields: ['balanceDeltaMinor', 'netCreditedMinor'],
    toleranceMinor: 1n,
    toleranceScale: 'per_item',
    allowedShapes: ['MANY_TO_ONE'],
    candidateWindowMs: 30 * 60 * 1000,
    selfHealableKinds: [],
    dayCutSource: 'adapter',
    circuitBreaker: false,
  },
  // D21(T10d,战役「对账优化」D-538):法币通道费率核对。挂在 D05 **同一轮**(不另查单、不另开定时任务,
  // 复核时点与 D05 相同 —— 所以这里的 `candidateWindowMs` 与 D05 同值、同读者口径,窗口日切同样来自适配器)。
  // 我方 = 通道实扣手续费(优先本轮对方查单,拿不到用我方入账时记下的);对方 = 下单时的合同价快照 ×
  // 实付(`rateBps` ÷ 10000 + 每笔固定费)。**每笔容差 1 分**(`toleranceMinor`,取整误差,PRD §3.0.4),
  // **四舍五入**到分(`rounding`);`fee_diff` 一般、**不自愈**;接批量熔断(配错合同价会整批不符,门槛同 D01)。
  // 判定纯层 `fiatFeeSpec.ts` 只从这里读容差与取整,不另写常量。
  D21: {
    label: '法币通道费率核对',
    matchKeyPriority: ['orderId'],
    compareFields: ['feeMinor', 'contractFeeMinor'],
    toleranceMinor: 1n,
    rounding: 'half_up',
    allowedShapes: ['ONE_TO_ONE'],
    candidateWindowMs: 60 * 60 * 1000,
    selfHealableKinds: [],
    dayCutSource: 'adapter',
  },
  // D22 / D23(T15 第②段,战役「对账优化」,PRD §4.8 · D-599 / D-600):准调节表。每租户 × 链 × 代币(D22,资产端账实相符)
  // / 每租户 × 法币通道(D23,通道余额调节表)每天一张,算到对方余额取数那一刻(PRD §1.4 截止时刻,不按日界切):
  //   我方应有余额(唯一来源 `reconBalanceSheet.channelExpectedBalance`)± 调节项(方向表 `reconBalanceSheetSpec.DIRECTION_TABLE`)
  //   [+ 期初未解释差额,PO 定口径 C] ⇔ 对方余额。
  // **容差 0**(PRD 容差表「D23 调节表 0(调节后)」)—— 这里的 `toleranceMinor` 的读者是纯层 `judgeSheet`,不另写常量。
  // `candidateWindowMs` 恒 0 且**无读者**:余额类按截止时刻比,没有等待窗口(接口要求这一格,写 0 以免被读成「等 N 分钟」)。
  // 不平建严重 `recon_unbalanced`(每通道每日一张,去重键带通道与日期),**可自愈**(当日差错处置后重算平了,D-503);
  // 每通道每天至多一张单,**不接熔断**。金额取不到 → 核不了、不建单,但进调度降级黄灯与数据源健康(不静默)。
  D22: {
    label: '资产端账实相符(准调节表 · 加密)',
    matchKeyPriority: ['channelKey:windowDate'],
    compareFields: ['adjustedOursMinor', 'theirsMinor'],
    toleranceMinor: 0n,
    allowedShapes: ['MANY_TO_ONE'],
    candidateWindowMs: 0,
    selfHealableKinds: ['recon_unbalanced'],
    circuitBreaker: false,
  },
  D23: {
    label: '通道余额调节表(准调节表 · 法币链式)',
    matchKeyPriority: ['channelKey:windowDate'],
    compareFields: ['adjustedOursMinor', 'theirsMinor'],
    toleranceMinor: 0n,
    allowedShapes: ['MANY_TO_ONE'],
    candidateWindowMs: 0,
    selfHealableKinds: ['recon_unbalanced'],
    dayCutSource: 'adapter',
    circuitBreaker: false,
  },
  D08: {
    label: '流水文件核对(结算导入)',
    // 与 `reconStatementSpec.ts#resolveOrder` 的实际匹配顺序一致:先按订单 id,
    // 再按付款参考(payerRef);候选(挂账时的建议)按金额 + 时间窗 + 同通道。
    matchKeyPriority: ['orderId', 'payerRef'],
    compareFields: ['amount', 'currency'],
    toleranceMinor: 0n,
    allowedShapes: ['ONE_TO_ONE', 'MANY_TO_ONE'],
    candidateWindowMs: 30 * 60 * 1000,
    // D08 下 `selfHealable: true` 的只有 `awaiting_credit`(待到账,T37 已接系统自愈);
    // `suspense`/`double_claim`/`amount_diff` 都是 `false`,`unidentified_inflow` 按金额
    // 升严重但同样不自愈——一个都不许漏抄、也不许多抄(守卫逐条核对 KIND_REGISTRY)。
    selfHealableKinds: ['awaiting_credit'],
  },
} as const satisfies Record<string, ReconRuleEntry>;

export type RegisteredReconDimension = keyof typeof RECON_RULE_REGISTRY;

export function isRegisteredReconDimension(dimension: string): dimension is RegisteredReconDimension {
  return Object.prototype.hasOwnProperty.call(RECON_RULE_REGISTRY, dimension);
}

/** 按维度取规则条目;未登记的维度显式抛错(不返回 `undefined` 静默放过)。 */
export function reconRuleOf(dimension: string): ReconRuleEntry {
  if (!isRegisteredReconDimension(dimension)) {
    throw new ReconRuleRegistryError(`对账规则登记表里没有维度「${dimension}」`);
  }
  return RECON_RULE_REGISTRY[dimension];
}

/** 这个维度的候选/等待时间窗(毫秒)。流水核对读这个,不许再写死数字。 */
export function candidateWindowMs(dimension: string): number {
  return reconRuleOf(dimension).candidateWindowMs;
}

/** 守卫用:登记表里全部规则条目(不暴露内部 `as const` 结构给消费方直接改)。 */
export function allReconRules(): readonly (ReconRuleEntry & { dimension: string })[] {
  return Object.entries(RECON_RULE_REGISTRY).map(([dimension, entry]) => ({ dimension, ...entry }));
}

/** 守卫用:某个细类码是否在 `KIND_REGISTRY` 里被登记为可自愈。 */
export function isSelfHealableInKindRegistry(kind: string): boolean {
  return isRegisteredKind(kind) && KIND_REGISTRY[kind].selfHealable === true;
}
