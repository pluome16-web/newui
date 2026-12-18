import { stableHash } from './stableJson';
import type { WeakenedItem } from './controlWeakening';
import { APPROVAL_ACTION_LABELS, approvalActionLabel } from './approvalLabels';

// 统一审批闸的**口径层**(PRD 2026-08-02)。纯函数、无 IO —— 判定要能喂真实数据形状
// 跑一遍,而不是靠 grep 源码证明(change-discipline ②ˣ:字符串还在,但它指的东西变了)。
//
// 这里放:动作清单 / 开关解析 / 人数取值 / 四道闸 / 过期与执行超时 / 去重键 / 开启门槛 /
// 关闸撤销范围。**执行器不在这里**(那要碰 prisma),在 `approvalActions.ts`。

// ── 动作清单 ────────────────────────────────────────────────────────────────
// key 是配置里的键、审计里的动作名、注册表的主键 —— 三处同一个字符串。
// **六合彩开奖不在此列**:用户 2026-08-02 决定它继续走自己那套
// (`LotteryDraw.reviewedBy` / `reviewersRequired`),两套并存是已登记的债,不是遗漏。
// ⚠️ **勘误(2026-09-20,T15)**:上面这句原本连**封盘后作废**一起排除在外。**作废那一半已经并进来了**
// (`lottery.void`,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5 推翻 2026-08-02 的那一半决定);
// **开奖审核(录号 / 复核)不变**,仍是六合彩自己那套。
//
// **每个动作两把权限**(T14,2026-09-20):
//  · `submitPermission` —— 谁提得出来。执行前重核会再查一次(提交人当时有、今天被降权了就不执行);
//  · `approvePermission` —— 谁批得了。勘误(T15):原写「**今天全是 `approvals.review`**」——
//    `lottery.void` 起不再是,它要的是 `lottery.review`。列表 / 批准 / 驳回三处都按动作取它,不再写死
//    —— 写死的形态是「新动作配了别的权限,而审批接口照旧放行 `approvals.review` 的人」,
//    两边代码单看都对,表现是那一类被不该批的人批了。
export const APPROVAL_ACTIONS = [
  {
    key: 'withdrawal.approve',
    label: APPROVAL_ACTION_LABELS['withdrawal.approve'],
    submitPermission: 'withdrawals.review',
    approvePermission: 'approvals.review',
    targetType: 'Transaction',
  },
  {
    key: 'user.adjust',
    label: APPROVAL_ACTION_LABELS['user.adjust'],
    submitPermission: 'users.adjust',
    approvePermission: 'approvals.review',
    targetType: 'User',
  },
  {
    // 手工补记(2026-08-30 挂上)。它与「调整用户余额」**功能等价** ——
    // 都是凭操作员输入把余额造出来,没有任何外部凭证在验;
    // 而它此前三条护栏一条都没有(无原因、无上限、不进闸),是全系统护栏最少的造钱路径。
    // ⚠️ **挂上不等于打开**:闸的总开关默认关着,租户显式打开才生效(用户已定先不开)。
    // 2026-09-19(T11):升为「人工入账」统一入口 —— 确认到账(法币 / 加密)· 结算导入 · 手工补记都走这一个动作,
    // payload 带 `source`;**key 不改名**(在途单子保持可执行,旧 payload 视为手工补记)。
    key: 'deposit.manualCredit',
    label: APPROVAL_ACTION_LABELS['deposit.manualCredit'],
    submitPermission: 'deposits.review',
    approvePermission: 'approvals.review',
    targetType: 'Deposit',
  },
  {
    key: 'promo.activate',
    label: APPROVAL_ACTION_LABELS['promo.activate'],
    submitPermission: 'marketing.manage',
    approvePermission: 'approvals.review',
    targetType: 'PromoRule',
  },
  {
    // 「放松管控」(2026-09-19,T13b,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)。
    // 与别的动作形状**不一样**:它不是「一次业务动作要不要放行」,而是「一次配置保存里**放松的那几个叶子路径**要不要放行」。
    // 一次保存按路径拆开 —— 收紧与无关改动立即生效,放松的那几项还原成改前值、进这一张单。
    //
    // · `targetId = tenantId`(去重键因此是 `id:<租户>`)→ **同一租户同时只有一张在途单**,第二次提交含放松项的保存被整次拒绝;
    // · `submitPermission` 与两个配置保存路由的权限一致(`settings.manage`)—— 能保存就能提交,批的人另算;
    // · 批准执行时在配置行锁内**逐路径**比对改前值,任一项被别人改过 → 整单作废并点名(「批的是内容」,粒度改为逐路径)。
    key: 'control.relax',
    label: APPROVAL_ACTION_LABELS['control.relax'],
    submitPermission: 'settings.manage',
    approvePermission: 'approvals.review',
    targetType: 'Tenant',
  },
  {
    // 「六合彩封盘后作废」(2026-09-20,T15,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5)。
    // 并入之前它走六合彩自己那套两步确认(发起 + 另一名 `lottery.review` 确认),于是不受审批总开关管、
    // 没有 7 天过期、没有「我提交的」、过期与中断没有留痕与通知。
    //
    // **两处与别的动作不同,都是有意的**:
    // ① `alwaysOn` —— 不读租户审批总开关(见下方 `requiredFor`)。并入之后若跟着总开关走,
    //    关着总开关的租户会从「两个人」退回「一个人就能整期退款」,那是往后退;
    // ② `approvePermission: 'lottery.review'` —— 批它的是六合彩复核员,而他们通常没有 `approvals.review`
    //    (进不了审批待办页),所以开奖管理页上那组「确认作废 / 驳回作废」按钮保留,改为调引擎。
    key: 'lottery.void',
    label: APPROVAL_ACTION_LABELS['lottery.void'],
    submitPermission: 'lottery.manage',
    approvePermission: 'lottery.review',
    targetType: 'LotteryDraw',
    alwaysOn: true,
  },
  {
    // 批准一笔活动发放(批 3,PRD 2026-09-18 §3.3C)。目标是一张 `PromoApplication` ——
    // 玩家点「申请」或系统按周期算出名单落下的那张单。
    //
    // ⚠️ **玩家不进这套闸**(`requestedBy` 是 `Operator.id`)。两层各管各的:
    // 申请落 `PromoApplication`,**运营那个「批准发放」的动作才进闸**,再由另一个人批。
    key: 'promo.applicationApprove',
    label: APPROVAL_ACTION_LABELS['promo.applicationApprove'],
    submitPermission: 'marketing.manage',
    approvePermission: 'approvals.review',
    targetType: 'PromoApplication',
    // 固定开启(不读租户总开关,下限 1):活动自己配了「发放前须人工审核」的那笔钱,不能因为租户没开总开关就直接发出去
    // (批 3 的语义,与 `lottery.void` 同一档 —— 合并时两条线各造了一套名单,收成注册表这一列)。
    alwaysOn: true,
  },
  {
    // 差错单复核关闭(T30,战役「对账优化」,PRD `docs/prd/2026-09-22-reconciliation-system.md`
    // §4.2 · §4.6 · §4.7,D-447)。判断型关闭(确认不追回 / 确认无需处理 / 转技术)命中严重单
    // 或差额 ≥ 差错复核门槛、登记为商户出金、人工配对累计 ≥ 门槛 —— 需不需要复核由
    // `reconExceptionSpec.needsReview` 判,这里只是审批闸那一半的登记。
    //
    // `alwaysOn`(不读租户总开关,下限 1):这两件事是「认下损失」或「把钱转出去」
    // (PRD §4.2:双人规则不看审批闸总开关),与 `lottery.void` / `promo.applicationApprove`
    // 同一档 —— 关着总开关的租户不能因此从"两个人"退回"一个人就能认下损失"。
    key: 'recon.exceptionClose',
    label: APPROVAL_ACTION_LABELS['recon.exceptionClose'],
    submitPermission: 'recon.manage',
    approvePermission: 'approvals.review',
    targetType: 'ReconException',
    alwaysOn: true,
  },
  {
    // 商户出金登记(T10e,战役「对账优化」,台账 D-556 / D-562)。运营登记一笔从通道商户余额提走的钱,
    // 第二个人批准后才生效 —— 生效的登记会在余额粗核(D06)判定时从差额里扣掉,等于「认下余额少掉的这笔」。
    // 提交入口 `merchantWithdrawalRegister.registerMerchantWithdrawal`,execute 只翻登记行的状态(不动钱)。
    //
    // `alwaysOn`(不读租户总开关,下限 1):与 `recon.exceptionClose` 同一档、同一条理由 —— 登记为商户出金
    // 在差错台那一侧本来就不论金额一律双人,换到登记这一侧不能因为租户没开总开关就退回「一个人就能认下」。
    key: 'recon.merchantWithdrawalRegister',
    label: APPROVAL_ACTION_LABELS['recon.merchantWithdrawalRegister'],
    submitPermission: 'recon.manage',
    approvePermission: 'approvals.review',
    targetType: 'MerchantWithdrawalRegistration',
    alwaysOn: true,
  },
  {
    // 不明来款认领给玩家(T12a,战役「对账优化」,D-586)。会给玩家加钱:金额 / 代币 / 哈希取自差错单链上快照,运营只选玩家。
    // **不是固定开启**:单笔 ≤ 人工入账单笔上限 → 跟租户审批总开关走(关 = 一人当场入账,与人工补入账已接受的风险同档);
    // 超过上限 → 提交侧以 `force` 强制审批(不读总开关,人数取 `forcedRequiredFor`,提交人不能自批 —— 闸①不可配)。
    // 提交权限 = 对账管理(差错台的人在点它);缺配置时人数跟「人工入账」那一格(同一类风险,见 `defaultRequiredLikeOf`)。
    // 目标 id = 规整后的链上哈希:同一笔转账同时只能有一张在途认领(与手工补记同一去重口径)。
    key: 'recon.inflowClaim',
    label: APPROVAL_ACTION_LABELS['recon.inflowClaim'],
    submitPermission: 'recon.manage',
    approvePermission: 'approvals.review',
    targetType: 'ReconException',
    defaultRequiredLike: 'deposit.manualCredit',
  },
] as const;

export type ApprovalActionKey = (typeof APPROVAL_ACTIONS)[number]['key'];
export const APPROVAL_ACTION_KEYS: readonly ApprovalActionKey[] = APPROVAL_ACTIONS.map((a) => a.key);

// 中文名只有一份,在零依赖叶子 `approvalLabels.ts`(审计页在浏览器里跑,引不了本文件的 `node:crypto`)。
export function actionLabel(key: string): string {
  return approvalActionLabel(key);
}

/** 批准这一类动作要什么权限。认不出来的 key 回落 `approvals.review`(fail-closed 的方向:
 *  宁可要求审批权,也不要因为拼错一个 key 就把某一类变成谁都批得了)。 */
export function approvePermissionOf(key: string): string {
  return APPROVAL_ACTIONS.find((a) => a.key === key)?.approvePermission ?? 'approvals.review';
}

/** 提交这一类动作要什么权限。执行前重核用它(`control.relax` 另按路径前缀算,见 `submitPermissionOfRelax`)。 */
export function submitPermissionOf(key: string): string {
  return APPROVAL_ACTIONS.find((a) => a.key === key)?.submitPermission ?? 'approvals.review';
}

/**
 * 这一类动作**缺配置时**跟谁取默认人数(T16)。返回 null = 跟全局默认。
 *
 * 只许一级,不许接力(A 跟 B、B 又跟 C)—— 链条上任何一环改了,末端的值会跟着动而没人看得见。
 * 守卫钉着「被跟的那个自己不许再有这一项」。
 */
export function defaultRequiredLikeOf(key: string): string | null {
  // 注意类型要带上 `key`:只写可选字段的话 TS 的「弱类型」检查会拒(没有共同属性)。
  const a: { readonly key: string; readonly defaultRequiredLike?: string } | undefined =
    APPROVAL_ACTIONS.find((x) => x.key === key);
  return a?.defaultRequiredLike ?? null;
}

/**
 * 这一类动作是不是**固定开启**(T15,PRD §3.5)。
 *
 * 固定开启 = **不读租户审批总开关**:总开关关着时它照样要另一个人批准,人数可以调高、**不能调成 0**。
 * 引进这个概念的理由只有一条:六合彩封盘后作废在并入引擎之前本来就是双人的,跟着总开关走等于往后退
 * (关着总开关的租户会变成「一个人就能整期退款」)。
 *
 * ⚠️ 判据读注册表那一列,**不另开一张名单** —— 两张表的形态是「加了动作忘了加进名单」,
 * 而那一半漏掉时它会静默退回成跟着总开关走。认不出来的 key 一律**不是**固定开启(fail-safe 方向:
 * 拼错一个字母不该让某一类凭空多出一道闸,那一道会挡住完全正常的操作)。
 */
export function isAlwaysOnAction(key: string): boolean {
  const a = APPROVAL_ACTIONS.find((x) => x.key === key);
  return !!a && 'alwaysOn' in a && a.alwaysOn === true;
}

/** 固定开启的动作清单(配置页展示、守卫前置断言用)。 */
export const ALWAYS_ON_ACTION_KEYS: readonly ApprovalActionKey[] =
  APPROVAL_ACTIONS.filter((a) => 'alwaysOn' in a && a.alwaysOn === true).map((a) => a.key);

/** 批准权限的**去重清单**。按权限查一次操作员就够了 —— 今天七个动作一把权限,查七遍是七次全表。 */
export const APPROVE_PERMISSIONS: readonly string[] =
  [...new Set(APPROVAL_ACTIONS.map((a) => a.approvePermission))];

/**
 * 「每一类动作各有几个人批得了」。
 *
 * **不是一个数** —— 批准权限按动作配(`approvePermission`),所以「还剩几个审批人」这件事
 * 本身就是按动作分的。写成一个总数的形态是:给某一类换了权限之后,停用那一类唯一的审批人
 * 仍然过得了门槛(总数还够),而那一类从此没人批得了。
 */
export type ApproverCounts = Record<string, number>;

export function approverCountOf(counts: ApproverCounts, key: string): number {
  return counts[key] ?? 0;
}

// ── 常量 ────────────────────────────────────────────────────────────────────
/** 缺省需要几人批准。显式 0 = 该类不需要审批;缺字段 = 用这个值。 */
export const DEFAULT_REQUIRED_APPROVERS = 1;

/** 待审多久自动过期。**惰性判定,不加 cron** —— 定时任务是「人必须记得部署的一步」,
 *  漏了的形态一律静默;惰性判定天然漏不掉。 */
export const APPROVAL_EXPIRY_MS = 7 * 24 * 3_600_000;

/** EXECUTING 多久算「执行中断」。存在的唯一理由:执行途中进程崩溃时,这行不会永远
 *  卡在「执行中」—— 不能批、不能重提、界面上看不出死活。「故障 = 无」在别处接受过,
 *  在动钱的执行点不接受。 */
export const APPROVAL_EXECUTING_TIMEOUT_MS = 10 * 60_000;

/** 开启审批闸所需的最少审批人数。2 = 提交人 + 至少一个能批他的人。
 *  平台代批已被产品否决(2026-08-02),这是**唯一**的防锁死出口。 */
export const MIN_APPROVERS_TO_ENABLE = 2;

// ── 开关与人数 ──────────────────────────────────────────────────────────────
export interface ApprovalConfig {
  enabled: boolean;
  required: Record<string, number>;
}

/** 解析 `tenant.config.approvals`。口径与 `gameLimits`/`adjustLimits` 一致:
 *  **显式 0 = 不要,缺失/非法 = 平台默认**(别发明第二种心智)。 */
export function parseApprovalConfig(raw: unknown): ApprovalConfig {
  const o = (raw ?? {}) as { enabled?: unknown; required?: unknown };
  const rawReq = (o.required ?? {}) as Record<string, unknown>;
  const required: Record<string, number> = {};
  for (const key of APPROVAL_ACTION_KEYS) {
    // **只在这个 key 整个缺席时**才去跟别人(T16)。租户在审批设置页保存过一次之后,
    // 配置里每个 key 都有值,走的就是自己那一格 —— 回落只兜「新动作上线前就存在的那批配置」。
    // 值在、但写坏了(null / '' / 'x')不算「缺席」:那一档按 pickCount 回落全局默认,
    // 与别的动作同一条心智(别发明第二种)。
    const like = defaultRequiredLikeOf(key);
    const raw = rawReq[key] === undefined && like !== null ? rawReq[like] : rawReq[key];
    required[key] = pickCount(raw);
  }
  return { enabled: o.enabled === true, required };
}

/**
 * 取「需要几人批」。**不能直接 `Number(v)`** —— `Number(null)` 与 `Number('')` 都是 0,
 * 而 0 在本口径里的含义是「这类动作不需要审批」。也就是说配置里一个 null / 空串
 * 会**静默关掉那一类的闸**,后台显示正常、审计无声、钱照样一个人就发出去。
 * 单测 8-02 当场抓到过这一条。
 */
function pickCount(v: unknown): number {
  if (typeof v === 'number') {
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : DEFAULT_REQUIRED_APPROVERS;
  }
  // 字符串只接受「看起来就是个非负整数」的写法,其余(''/'x'/'1.5abc')一律回落默认
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return Number(v.trim());
  return DEFAULT_REQUIRED_APPROVERS;
}

/**
 * 这类动作需要几个人批。总开关关着 = 0(直接执行)。
 *
 * **固定开启的那几类是例外**(T15):它们不读总开关,下限 1 —— 总开关关着、或配置里被写成 0 / 负数,
 * 都回落到 1。少这一句的形态是「关掉总开关,六合彩封盘后作废当场退回成一个人就能整期退款」。
 */
export function requiredFor(cfg: ApprovalConfig, key: string): number {
  const configured = cfg.required[key] ?? DEFAULT_REQUIRED_APPROVERS;
  if (isAlwaysOnAction(key)) return Math.max(1, configured);
  if (!cfg.enabled) return 0;
  return configured;
}

/**
 * 取「配置里存着的那个数」,不受总开关状态影响(与 `requiredFor` 的区别只在少了
 * 「总开关关着⇒非固定类回 0」那一句)。T16(D-394):总开关关闸时 `requiredFor` 把非固定类
 * 显示成 0,如果运营这时候只把总开关重新打开、不逐类改数就保存,前端 `defaultsOnGateToggle`
 * 会把"看起来是 0"的类别垫成默认 1 人——而这个 0 可能是"从没配过"也可能是"配过 2、只是被
 * 总开关挡住了显示"。这个函数给页面回显用,让运营看到的是**真实存着的数字**,不是被总开关
 * 收窄过的有效值。
 *
 * 固定开启类与 `requiredFor` 行为一致(下限 1);其余类别直接给 `parseApprovalConfig`
 * 已经解析好的值——它保证不是 `undefined`(缺失时已回落成 `DEFAULT_REQUIRED_APPROVERS`,
 * 与 `requiredFor` 同一份「别发明第二种心智」)。
 */
export function storedRequiredFor(cfg: ApprovalConfig, key: string): number {
  const configured = cfg.required[key] ?? DEFAULT_REQUIRED_APPROVERS;
  if (isAlwaysOnAction(key)) return Math.max(1, configured);
  return configured;
}

/**
 * **不受租户总开关影响的动作**(批 3,PRD 2026-09-18 §3.3C;推翻清单第 4 条)。
 *
 * 既有语义是「总开关关着 ⇒ required=0 ⇒ 直接执行」。而**活动自己配了「发放前须人工审核」**
 * 的那笔钱,如果因为租户没开总开关就直接发出去,那就是一个典型的假配置面:
 * 运营在积木台勾了审核、界面显示得好好的、钱照发,**零报错**。
 *
 * 所以这一类的要求**长在活动配置上,不长在租户总开关上**:总开关只决定**别的动作**要不要审。
 * 实现上给它一个下限 1 —— 不是「忽略配置」:运营仍可把人数调高,只是调不到 0。
 * 调得到 0 的话,那就是一条静默关掉活动审核的路,与直接绕过闸等价。
 *
 * ⚠️ **连带:关闸时它的在途请求不取消**(见 `cancelScopeOnConfigChange`)——
 * 那条撤销规则的判据是「这类动作从『要审』变成了『不要审』」,而这一类永远不会变成不要审,
 * 所以它天然落不进撤销范围。这是 PRD 明确定的:它由活动配置要求,不由总开关要求。
 *
 * 【合并说明】批 3 曾另开 `ALWAYS_REQUIRED_ACTIONS` / `isAlwaysRequired` 一张名单,与 T15 的「固定开启」(`alwaysOn` 列)是同一件事;
 * 合并时收成**只认注册表那一列**(两张表的形态是「加了动作忘了加进名单」),这两个名字保留为别名,给批 3 的调用方与测试用。
 */
export const ALWAYS_REQUIRED_ACTIONS: readonly ApprovalActionKey[] = ALWAYS_ON_ACTION_KEYS;

export const isAlwaysRequired = isAlwaysOnAction;

/**
 * **这一次强制审批**(不读总开关)要几人批(T12a)。给「按业务判定这一次必须审」的提交用 —— 目前只有
 * 超过人工入账单笔上限的不明来款认领(PO 定,D-586)。口径与固定开启那几类同一条:配置里存着的人数,**下限 1**
 * (总开关关着、或被写成 0 都回落到 1;否则「强制审批」会变成一张 0 人要批、谁都能执行的单)。
 */
export function forcedRequiredFor(cfg: ApprovalConfig, key: string): number {
  return Math.max(1, storedRequiredFor(cfg, key));
}

/** 这类动作要不要走审批。**每一个提交点都必须问这一句**,少问一个 = 那条路径永远绕过闸。 */
export function needsApproval(cfg: ApprovalConfig, key: string): boolean {
  return requiredFor(cfg, key) > 0;
}

// ── 指纹与去重键 ────────────────────────────────────────────────────────────
/** payload 指纹。键序无关 —— 前端字段顺序变了不该产生「另一条请求」。 */
export function payloadHashOf(payload: unknown): string {
  return stableHash(payload);
}

/**
 * 去重键:**有目标对象的用目标 id,没有的用 payloadHash**。
 *
 * 群发是后者 —— 它的幂等锚 `opRef` 挂在批次行上,而挂起期间批次还没建,
 * 运营重开弹窗会拿到新 `opRef`,同一份内容能提两次。
 */
export function dedupeKeyOf(targetId: string | null | undefined, payloadHash: string): string {
  return targetId ? `id:${targetId}` : `hash:${payloadHash}`;
}

// ── 过期与执行超时(惰性判定) ──────────────────────────────────────────────
export function isExpired(createdAt: Date, now: Date): boolean {
  return now.getTime() - createdAt.getTime() > APPROVAL_EXPIRY_MS;
}

export function isExecutingStale(executingAt: Date | null | undefined, now: Date): boolean {
  if (!executingAt) return false;
  return now.getTime() - executingAt.getTime() > APPROVAL_EXECUTING_TIMEOUT_MS;
}

/**
 * 一条 PENDING/EXECUTING 行**在读取这一刻**是否已经不算在途了。
 * 返回 null = 仍在途;否则给出该落成的终态与原因。
 *
 * 调用点有两处且都必须调:列表读取、提交撞唯一约束时。少一处的表现是
 * 「这笔提现永远提交不了审批,且没有任何提示」。
 */
export function staleVerdict(
  row: { status: string; createdAt: Date; executingAt: Date | null },
  now: Date,
): { status: 'EXPIRED' | 'FAILED'; failReason: string } | null {
  if (row.status === 'PENDING' && isExpired(row.createdAt, now)) {
    return { status: 'EXPIRED', failReason: '超过 7 天无人处理,已自动过期' };
  }
  if (row.status === 'EXECUTING' && isExecutingStale(row.executingAt, now)) {
    return { status: 'FAILED', failReason: '执行中断,请核对业务对象当前状态后重新提交' };
  }
  return null;
}

// ── 四道闸 ──────────────────────────────────────────────────────────────────
export interface GateInput {
  status: string;
  requestedBy: string;
  approvedBy: string[];
  requiredCount: number;
  approverId: string;
}

export type GateResult =
  | { ok: false; reason: string }
  | { ok: true; nextApprovedBy: string[]; satisfied: boolean };

/**
 * 批准判定。**调用点必须在行锁内**(`SELECT … FOR UPDATE`)——
 * Prisma 事务默认不锁行,两个批准人并发点下去会各读到同一份 `approvedBy` 再各自写回,
 * **互相覆盖对方的计数**:要 2 人批的请求永远凑不齐。同类写法在结算模块真翻过车。
 */
export function approvalGate(input: GateInput): GateResult {
  const { status, requestedBy, approvedBy, requiredCount, approverId } = input;
  if (status !== 'PENDING') return { ok: false, reason: '该申请已处理,请刷新后查看' };
  // 闸①:不可配、不可绕。人数配 1 的含义是「需要 1 个**别人**批」。
  if (approverId === requestedBy) return { ok: false, reason: '不能批准自己提交的申请' };
  // 闸②
  if (approvedBy.includes(approverId)) return { ok: false, reason: '您已批准过该申请' };
  const nextApprovedBy = [...approvedBy, approverId];
  return { ok: true, nextApprovedBy, satisfied: nextApprovedBy.length >= requiredCount };
}

// ── 防锁死:开启门槛 ────────────────────────────────────────────────────────
/**
 * 能不能把闸打开(或把某类人数从 0 调高)。
 *
 * fail-closed 的前置配置**要在「按下那个让它生效的按钮」时校验**,而不是等到用的时候
 * 静默跳过 —— 2026-07-25 营销预算那次就是没在激活时校验,结果「启用」成了一个
 * 保证零发放的动作。这里同理:凑不齐两个审批人就开闸,租户会把自己彻底锁死,
 * 而平台代批已被产品否决,没有任何外部出口。
 */
export function canEnableApprovals(approverCount: number): { ok: boolean; reason?: string } {
  if (approverCount >= MIN_APPROVERS_TO_ENABLE) return { ok: true };
  return {
    ok: false,
    reason: `审批闸需要至少 ${MIN_APPROVERS_TO_ENABLE} 名持「审批待办」权限的在职操作员(当前 ${approverCount} 名),请先在 操作员管理 里添加或授权`,
  };
}

/**
 * 能不能减少审批人(停用操作员 / 改角色 / 改角色权限 / 删操作员)。
 * 闸关着时随便减;闸开着时不许减到**任何一类凑不齐**的地步 —— 否则闸开着而没人能批,
 * 提现与调额一起卡死,且再也解不开。
 *
 * ⚠️ **判据 2026-09-20(T14,PRD §3.4 第 1 条)从「总数 ≥ 2」换成「逐类凑得齐」** ——
 * 与「设人数」共用同一个 `isRequirementUnreachable`。原来那条只看总数:一类要 3 个人批而
 * 只剩 2 名审批人时,停用其中一个照样放行(总数 2 ≥ 2),而那一类从此永远凑不齐、
 * 7 天后静默过期。**两处各判一套的形态就是「设置时对、停用后错」。**
 * 对 `required = 1` 的类,新判据与旧的等价(凑得齐 ⟺ 人数 ≥ 2),所以这不是放松。
 */
export function canReduceApprovers(
  cfg: ApprovalConfig,
  approverCountsAfter: ApproverCounts,
  /**
   * 改**之前**每一类各有几个人批得了。
   *
   * **固定开启的那几类要用它**(T15):那一类每个租户都有,而绝大多数租户一个 `lottery.review`
   * 持有人都没有(根本不玩六合彩)。不看改前值的话,这道闸会把**所有**这样的租户从此
   * 停用 / 删除 / 改角色一个都做不了 —— 而那与六合彩毫无关系,拒绝文案也解释不清。
   * 判据因此收窄成「**这一次把它弄坏的**」:改前就凑不齐 → 与这次改动无关,放行。
   * 与 T14 给 `requirementsFeasible` 收窄成「这一次调高的那几类」是同一条教训(存量超配不许堵住自救)。
   *
   * 必填,不给默认值:忘了传的形态是「静默退回严格版、把一批无关租户锁死」,而它不报错。
   */
  approverCountsBefore: ApproverCounts,
): { ok: boolean; reason?: string } {
  for (const key of APPROVAL_ACTION_KEYS) {
    // 闸关着时随便减 —— **固定开启的那几类除外**(T15):它们不受总开关管,
    // 停用最后一位 `lottery.review` 持有人之后,封盘后作废从此谁也批不了,
    // 而它不在总开关里,没有任何页面会提示这件事。
    const alwaysOn = isAlwaysOnAction(key);
    if (!cfg.enabled && !alwaysOn) continue;
    const need = requiredFor(cfg, key);
    if (need <= 0) continue; // 这一类不需要审批,减人与它无关
    const left = approverCountOf(approverCountsAfter, key);
    if (!isRequirementUnreachable(need, left)) continue;
    // 固定开启的那一类:改前就凑不齐的,不是这次改动造成的(见上面 `approverCountsBefore` 的注释)。
    if (alwaysOn && isRequirementUnreachable(need, approverCountOf(approverCountsBefore, key))) continue;
    // 开头那半句与**为什么这一类要判**对齐:固定开启的那几类在总开关关着时也会走到这里,
    // 照旧说「审批闸已开启」就是一句假话 —— 运营会跑去关一个本来就关着的开关,而那也解不开
    //(关总开关对这一类没有用)。所以两档各说各的,连带自救路径也不一样。
    const onOff = cfg.enabled || !isAlwaysOnAction(key);
    return {
      ok: false,
      reason: (onOff ? '审批闸已开启,' : '「')
        + (onOff ? `「${actionLabel(key)}」` : `${actionLabel(key)}」是固定开启的一类(不受审批闸总开关影响),它`)
        + `要求 ${need} 人批准,而此操作后批得了这一类的在职操作员只剩 ${left} 名(提交人不能批自己的,至少要 ${need + 1} 名)。`
        + (onOff
          ? '请先在 审批待办 页调低这一类的人数或关闭审批闸,或先补一名审批人'
          : '请先补一名有该权限的操作员 —— 关掉审批闸总开关对这一类没有用'),
    };
  }
  return { ok: true };
}

/**
 * 保存审批人数时:**任一类要求的人数不许超过「批得了这一类的在职操作员 − 1」**(PRD §3.4 第 1 条)。
 *
 * 不判的形态是:设了一个永远凑不齐的数,提交上来的单子在那里挂 7 天然后静默过期 ——
 * 运营以为在等人批,其实这一类从按下保存那一刻起就注定发不出去。
 *
 * **只判这次「调高」的那几类**(含开闸:有效人数从 0 变成 N 也算调高)。
 * 调低 / 调成 0 是放松,归 T13b 的放松审批或单人锁死出口管。
 *
 * ⚠️ **维持原值的那几类也不许判**(2026-09-20,被 `e2e-control-weakening-http` 当场抓到)。
 * 第一版写的是「`now >= was` 就判」,于是一个**存量已经超配**的租户
 *(比如 0 名审批人而各类都要求 1 人)连自救都做不成:他想用单人锁死出口把某一类调到 0,
 * 而这次保存里**没动过**的其余各类仍然凑不齐 → 整次保存被这一条拒掉 → 永远解不开。
 * 那正是 Q8 那个出口存在的理由(PRD §3.3:这个出口主要兜上线前已经超配的存量配置),
 * 被这一条堵死的话两处设计互相打架。所以判据收窄成「**这一次把它调高了**」。
 * 接受的代价:存量超配的那几类不会在保存时被当场拒 —— 它们本来就该走出口逐类解开,
 * 而审批页上常驻显示着在职审批人数。
 */
/**
 * 保存审批人数时:**固定开启的那几类不许被调成 0**(T15,PRD §3.5)。
 *
 * 判的是**配置里写的那个数**(`cfg.required[key]`),不是 `requiredFor` 算出来的有效值 ——
 * 后者已经被下限 1 兜住了,拿它判永远为真,这道闸等于没有(纪律 ②′:守卫要能红)。
 * 允许调高;调高还要过 `requirementsFeasible`(T14 的可行性),两道各判各的。
 */
export function alwaysOnFloorOk(next: ApprovalConfig): { ok: boolean; reason?: string } {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    const configured = next.required[key] ?? DEFAULT_REQUIRED_APPROVERS;
    if (configured >= 1) continue;
    return {
      ok: false,
      reason: `「${actionLabel(key)}」是固定开启的一类:它不受审批闸总开关管,至少要 1 个人批准,不能设成 0。`
        + '这一类在并入审批之前本来就是「一个人发起、另一个人确认」,设成 0 等于让一个人就能整期退款',
    };
  }
  return { ok: true };
}

export function requirementsFeasible(
  prev: ApprovalConfig,
  next: ApprovalConfig,
  counts: ApproverCounts,
): { ok: boolean; reason?: string } {
  for (const key of APPROVAL_ACTION_KEYS) {
    const was = requiredFor(prev, key);
    const now = requiredFor(next, key);
    if (now <= 0 || now <= was) continue; // 关掉 / 调低 / 没动 = 不是「这次设了一个凑不齐的数」
    if (!isRequirementUnreachable(now, approverCountOf(counts, key))) continue;
    const have = approverCountOf(counts, key);
    return {
      ok: false,
      reason: `「${actionLabel(key)}」要求 ${now} 人批准,而当前批得了这一类的在职操作员只有 ${have} 名 —— 提交人不能批自己的,最多只能要求 ${maxFeasibleRequired(have)} 人。请先在 操作员管理 里补审批人,或把这一类调到 ${maxFeasibleRequired(have)} 及以下`,
    };
  }
  return { ok: true };
}

// ── 关闸:在途请求的撤销范围 ────────────────────────────────────────────────
/**
 * 配置从 prev 改成 next 之后,**哪些动作类型的在途 PENDING 请求必须一并撤销**。
 *
 * 不撤的话是一个**反向死锁**:闸开着时提交了 5 条待审 → 管理员关掉总开关 →
 * 那 5 条还停在 PENDING,而提现队列里那几行是禁用的。**关闸本来是解锁手段,
 * 结果它自己把那几笔锁死了** —— 而在没有平台代批的方案里,这条自救路径不能断。
 *
 * 判据是「这类动作从『要审』变成了『不要审』」,总开关与单类人数归零是同一件事。
 */
export function cancelScopeOnConfigChange(prev: ApprovalConfig, next: ApprovalConfig): ApprovalActionKey[] {
  return APPROVAL_ACTION_KEYS.filter(
    (key) => requiredFor(prev, key) > 0 && requiredFor(next, key) === 0,
  );
}

/**
 * 审批配置这一段的**放松判定**(T13a,PRD §3.3 第 3 类):总开关从开变关,或总开关开着时某一类所需人数调低。
 * 输入是 `tenant.config.approvals` 的改前 / 改后原值(任何形状,经 `parseApprovalConfig` 取有效值:
 * 显式 0 = 不要,缺失 / 非法 = 平台默认;null / 空串不当 0)。
 *
 * **这是「放松管控」统一判定(`controlWeakening.weakenedControls`)里审批配置的那一段 —— 统一判定直接调它,
 * `isControlWeakened` 也只是它的布尔外衣,三处不各判一套。** 写在本文件而不是 `controlWeakening.ts`,
 * 是因为它要用本文件的解析与人数取值,而反过来 `controlWeakening.ts` 要引它 —— 放在那边会成环。
 *
 * 逐项口径:总开关关了之后各类的有效人数都掉到 0,只报总开关那一条(各类那几条在总开关关着时没有意义,
 * 而且它们在配置里的原始值没变);总开关开着时,某一类有效人数下降就报那一类。
 *
 * ⚠️ **固定开启的那几类是例外**(2026-09-20,T20;关卡验收 G1 的 N-2)。原来逐类判定整段包在
 * `if (next.enabled)` 里,而**它们不读总开关**(`requiredFor` 对它们下限 1)——
 * 于是总开关关着时把「六合彩封盘后作废」从 2 人改成 1 人,**有效管控真的松了而这里判不出来**:
 * 审计 `weakened:false`、审批页那条「近 7 天放松」告警条也看不到,
 * 「某人把两人确认改成一人确认」在审计里与一次普通配置保存长得一模一样(PRD §4 第 10 条明写
 * 「闸关时直接生效且**审计标放松**」,丢的正是后半句)。例外写成逐类的 `continue`,
 * 与 `canReduceApprovers` 里 `!cfg.enabled && !alwaysOn` 同一个写法 —— 同一条例外别各写一套。
 */
export function approvalWeakenings(before: unknown, after: unknown): WeakenedItem[] {
  const prev = parseApprovalConfig(before);
  const next = parseApprovalConfig(after);
  const items: WeakenedItem[] = [];
  if (prev.enabled && !next.enabled) {
    items.push({
      path: 'approvals.enabled', label: '审批闸总开关', dir: 'off', before: true, after: false, from: '开', to: '关',
      why: '审批闸总开关被关掉:各类操作不再需要别人批准',
    });
  }
  for (const key of APPROVAL_ACTION_KEYS) {
    // 总开关关着时普通动作的有效人数本来就是 0(降不下去,报它没有意义,而且总开关那一条已经说了);
    // **固定开启的那几类不读总开关**,关着照样能被调低 —— 那一档要判(见上面的例外说明)。
    if (!next.enabled && !isAlwaysOnAction(key)) continue;
    const was = requiredFor(prev, key);
    const now = requiredFor(next, key);
    if (now < was) {
      items.push({
        path: `approvals.required.${key}`, label: `${actionLabel(key)}所需审批人数`, dir: 'down',
        before: was, after: now, from: `${was} 人`, to: `${now} 人`,
        why: `所需审批人数调低:${was} 人 → ${now} 人`,
      });
    }
  }
  return items;
}

/** 这次配置变更是否**降低了管控**(关总开关 / 调低人数)。降低要在审批页挂醒目告警条 ——
 *  闸在防的那个人手里就有关闸的开关,自举问题无解,只能让绕过变成一件被记录且显眼的事。
 *  口径在 `approvalWeakenings`(统一放松判定里审批配置那一段),这里只是拿已解析的两份配置问它一句。 */
export function isControlWeakened(prev: ApprovalConfig, next: ApprovalConfig): boolean {
  return approvalWeakenings(prev, next).length > 0;
}

// ── 防锁死:「再也凑不齐」时的单人出口(T13b,PRD §3.3「审批配置本身的放松与锁死」,Q8 = A / D-329)──
/**
 * 某一类**最多**能要求几个人批,才还凑得齐。
 *
 * = 在职审批人数 − 1(提交人不能批自己的),下限 0。
 * **T14 会让「设人数」与「停用 / 改角色减审批人」共用这一个函数** —— 两处各判一套的话,
 * 设置时对、停用后错。所以现在就写成可复用的纯函数,不内联在路由里。
 */
export function maxFeasibleRequired(approverCount: number): number {
  return Math.max(0, Math.floor(approverCount) - 1);
}

/** 这一类现在「再也凑不齐」了吗(所需人数已经大于还凑得齐的上限)。`required = 0`(该类不需要审批)永远凑得齐。 */
export function isRequirementUnreachable(required: number, approverCount: number): boolean {
  return required > maxFeasibleRequired(approverCount);
}

/**
 * 一条审批配置的放松项,能不能**单人**直接生效(而不是进审批)。
 *
 * 只有「锁死」才给出口 —— 闸开着而没人能批时,提现与调额一起卡死,且**再也解不开**
 * (平台代批已被产品否决)。其余一律走审批,否则一个人先关闸、再调松别的,整套放松管控当场失效。
 *
 * 两档(PRD §3.3 原文):
 *  · `approvals.required.<动作>`:这一类**当前**凑不齐,且**改后的值凑得齐** → 放行
 *    (凑得齐的上限是 0 时,把这一类调到 0 就是「关掉该类」,PRD 明写允许);
 *  · `approvals.enabled` 关总开关:**「放松管控」这一类本身凑不齐**时放行。
 *
 * ⚠️ **总开关那一档 2026-09-20 由 A 改成 B**(台账 D-341,PO 拍板)。原来写的是字面的
 * 「**所有**类都凑不齐才放行」,而真正把人锁死的是 `control.relax` 那一类 —— 关总开关这件事
 * 自己就要经它批。于是原口径下会出现:`control.relax` 要 3 个人批而只有 1 名审批人(这一类
 * 永远凑不齐),但「提现放行」那一类配成 0(凑得齐),于是关总开关**仍然要审批**,
 * 而批它的那张单永远凑不齐 —— 自救出口被一个与它无关的类堵死了。
 * B 只看挡路的那一类,其余类配成什么与「关不关得掉总开关」无关。
 *
 * ⚠️ 判的是「这一次改动解不解得开锁」,不是「改动小不小」:改后仍然凑不齐(例如 10 → 5 而只有 3 名审批人)
 * 的话锁没解开,不给出口。
 * ⚠️ 别的路径(资金闸、风控规则)**一律没有单人出口**:它们不会把租户锁死,没有需要自救的场面。
 */
export function soloRelaxExit(
  path: string,
  prev: ApprovalConfig,
  next: ApprovalConfig,
  counts: ApproverCounts,
): boolean {
  if (path === 'approvals.enabled') {
    // Q8 = B:只看「放松管控」这一类 —— 关总开关本身就是经它批的,它凑不齐 = 这条路堵死了。
    return isRequirementUnreachable(
      prev.required['control.relax'] ?? DEFAULT_REQUIRED_APPROVERS,
      approverCountOf(counts, 'control.relax'),
    );
  }
  const REQ = 'approvals.required.';
  if (!path.startsWith(REQ)) return false;
  const key = path.slice(REQ.length);
  if (!(APPROVAL_ACTION_KEYS as readonly string[]).includes(key)) return false;
  const was = prev.required[key] ?? DEFAULT_REQUIRED_APPROVERS;
  const now = next.required[key] ?? DEFAULT_REQUIRED_APPROVERS;
  const have = approverCountOf(counts, key);
  return isRequirementUnreachable(was, have) && now <= maxFeasibleRequired(have);
}

// ── 「等谁批」的点名文案(T11 遗留,T14 落地)────────────────────────────────
/**
 * 告诉提交人**等谁批**。
 *
 * 只说「已提交审批、需 2 人批准」的话,运营下一步只能去问同事「谁有审批权」——
 * 而这恰恰是他在等的那件事。人多时不铺满一屏:前 3 个 + 总数。
 *
 * **没有可批准的人时如实说**。理论上门槛(`requirementsFeasible` / `canReduceApprovers`)
 * 已经挡住了,但存量超配的租户仍可能走到这里 —— 那时候最不该说的就是一句没有下文的「已提交审批」。
 */
export function waitingForText(labels: readonly string[]): string {
  if (labels.length === 0) return '当前没有可批准的人,请先在 操作员管理 里给人授权,否则这张申请 7 天后会自动过期';
  const head = labels.slice(0, 3).join('、');
  return labels.length <= 3 ? `等 ${head} 批准` : `等 ${head} 等 ${labels.length} 人批准`;
}
