import 'server-only';
import { DomainError } from './domainError';
import type { PromoRule, PromoRuleStatus, PromoTriggerKind } from '@prisma/client';
import { prisma } from './prisma';
import { parseRuleSpec, contentHashOf, nextVersion } from './promoRules';
import { countApprovers } from './approverCount';
import { requiresReview, canRequireReview } from './promoApplicationSpec';
import { EVENT_TYPES } from './eventTypes';
import { assertTransition, isLiveStatus } from './promoLifecycle';
import { ruleBudgetScopeKey } from './rewardBudget';
import { bumpPromoRulesVersion, bumpPromoRulesVersionInTx, invalidateLocalVersionCache } from './promoRuleCache';
import { ACCOUNT_CURRENCY } from './money';

// PromoRule 的后台服务层(阶段 2a A6)。所有查询强制带 tenantId(平台不代租户运营营销)。
//
// ── 这一层刻意做得薄 ──────────────────────────────────────────────────────
// 只有「看/改/切状态」三件事,状态迁移的合法性由 promoLifecycle 单独把关(2026-07-24
// 起四态:DRAFT/ACTIVE/PAUSED/ENDED,审批与影子已删)。它要解决的核心问题是:
// **迁出来的规则,人得能看见、能核对、能改错**。

export class PromoRuleAdminError extends DomainError {}

/** spec 的 trigger.kind → `PromoRule.triggerKind` 列。**列是 spec 的投影**,见 savePromoRuleSpec
 *  里的说明。穷举写法,加档时 typecheck 会红。
 *  ⚠️ **这道闸要留,但它的理由 2026-09-19 换了**:原来写的是「两者分叉会让『creditCash 禁绑事件』
 *  的红线被绕过」—— 那条红线已撤销(红线①′),这句话现在是假的。
 *  它现在守的是**装载正确性**:规则按列装载、判定按 spec,列错了规则就会挂在错误的事件上,
 *  或者压根不被任何执行器捡起来(表现是活动看起来在跑、一分不发)。见 savePromoRuleSpec。 */
const TRIGGER_KIND_OF: Record<'event' | 'sweep' | 'invocation', PromoTriggerKind> = {
  event: 'EVENT', sweep: 'SWEEP', invocation: 'INVOCATION',
};

export interface RuleView {
  id: string;
  displayName: string;
  description: string | null;
  status: PromoRuleStatus;
  triggerKind: string;
  source: string;
  priority: number;
  version: number;
  contentHash: string;
  minEventVersion: number;
  sourceCampaignId: string | null;
  /** 来源活动名。迁移产物核对时最要紧的一列 —— 「这条规则是从哪条活动来的」。 */
  sourceCampaignName: string | null;
  spec: unknown;
  updatedAt: string;
  /**
   * 玩家侧是否展示(审查 #227)。**必须出现在这里** —— 它此前是一个后端有列、
   * 五个写入点全不写、RuleView 也不含的字段,于是运营既看不到也改不了,而
   * `promoPlayer` 的 v2 分支查的正是 `visible:true` → 切换后玩家活动页永久为空,
   * 且后端全绿、E2E 全绿(夹具直写了 true)、无任何信号。
   */
  visible: boolean;
}

function toView(r: PromoRule, campaignName: string | null): RuleView {
  return {
    id: r.id, displayName: r.displayName, description: r.description, status: r.status,
    triggerKind: r.triggerKind, source: r.source, priority: r.priority, version: r.version,
    contentHash: r.contentHash, minEventVersion: r.minEventVersion,
    sourceCampaignId: r.sourceCampaignId, sourceCampaignName: campaignName,
    spec: r.spec, updatedAt: r.updatedAt.toISOString(),
    visible: r.visible,
  };
}

export async function listPromoRules(tenantId: string): Promise<RuleView[]> {
  const rules = await prisma.promoRule.findMany({ where: { tenantId }, orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }] });
  const ids = rules.map((r) => r.sourceCampaignId).filter((x): x is string => x != null);
  const camps = ids.length
    ? await prisma.campaign.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, name: true } })
    : [];
  const nameOf = new Map(camps.map((c) => [c.id, c.name]));
  return rules.map((r) => toView(r, r.sourceCampaignId ? nameOf.get(r.sourceCampaignId) ?? null : null));
}

/**
 * 只改**展示面 / 匹配面**字段,不碰 spec(2026-07-25)。
 *
 * ── 为什么必须与 `savePromoRuleSpec` 分开 ────────────────────────────────────
 * #228 给编辑装的闸是「ACTIVE / PAUSED 的规则不可直接编辑」,防的是**发放语义**被
 * 悄悄换掉(金额公式、条件、打码…)。但 `visible` / `priority` / 展示文案**不是发放
 * 语义** —— 它们不进 `contentHash`、不 bump version(E2E 已钉住 `bumped === false`)。
 * 把它们绑在同一道闸上,产生的是一个很难自查的产品死结:
 *   运营建了活动 → 启用 → 发现玩家活动页看不到 → 想打开「玩家可见」
 *   → 开关是灰的 → 只能 暂停(停发)→ 退回草稿 → 打开 → 重新启用
 * 而「玩家看不到」这件事本身零信号:规则在发钱,页面就是空的。
 * (实测:生产 7 条规则 `visible` 全 false,玩家活动页恒空。)
 *
 * ── 闸只剩一道:ENDED 是终态 ────────────────────────────────────────────────
 * 已结束的规则不该再改展示 —— 它只用于回溯历史 grant 的归属。
 * 仍走事务内 `FOR UPDATE`:与 transition 并发时,判据必须锁内重取(#232 同款)。
 * **不 bump `promoRulesVersion`**:执行器只按 status/spec 装载,展示面变化不影响发放,
 * 没必要把全实例的规则缓存刷一遍。
 */
export async function updateRuleDisplay(
  tenantId: string, id: string,
  patch: { visible?: boolean; priority?: number; displayName?: string; description?: string | null },
): Promise<RuleView> {
  const row = await prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<Array<{ status: string; triggerKind: string }>>`
      SELECT "status","triggerKind" FROM "PromoRule"
      WHERE "id"=${id} AND "tenantId"=${tenantId} FOR UPDATE`;
    if (!locked) throw new PromoRuleAdminError('规则不存在');
    if (locked.status === 'ENDED') throw new PromoRuleAdminError('已结束的规则不可再修改');
    // 手动发放没有玩家参与动作,标可见只会让玩家看到一张永远命中不了的卡片
    // (`promoPlayer` 另有 triggerKind 过滤兜底,这里是让它在**写入时**就说清楚)。
    if (patch.visible === true && locked.triggerKind === 'INVOCATION') {
      throw new PromoRuleAdminError('手动发放的规则不在玩家活动页展示 —— 玩家没有参与动作');
    }
    const name = patch.displayName?.trim();
    if (patch.displayName !== undefined && !name) throw new PromoRuleAdminError('规则名不能为空');
    return tx.promoRule.update({
      where: { id },
      data: {
        ...(patch.visible !== undefined ? { visible: patch.visible } : {}),
        ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
        ...(name ? { displayName: name } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
      },
    });
  });
  const camp = row.sourceCampaignId
    ? await prisma.campaign.findFirst({ where: { id: row.sourceCampaignId, tenantId }, select: { name: true } })
    : null;
  return toView(row, camp?.name ?? null);
}

/**
 * 保存 spec。**version 由 contentHash 变化自动递增,调用方不得传 version**(评审 P1-4)。
 *
 * 手填 version 的后果很具体:改了规则却忘了 bump → 幂等键不变 → 重放同一事件被**旧键**
 * 判「已发」→ 改版后第一批用户静默拿不到新奖金。所以这个函数的签名里根本没有 version。
 */

/**
 * **防锁死:配置那一刻就拒**(批 3,PRD §3.3C)。
 *
 * 活动勾了「发放前人工审核」而本租户凑不出两个审批人时,那些钱**永远批不出去** ——
 * 审批闸的闸①禁自批(不可配、不可绕),只有 1 个人的租户连自己提交的都批不动。
 *
 * ⚠️ **阈值是 2 不是 0**,判据单源纯层 `canRequireReview`(照抄审批闸的 `MIN_APPROVERS_TO_ENABLE`)。
 *
 * 为什么在保存 / 启用那一刻拒,而不是等发放时跳过:2026-07-25 营销预算那次就是没在激活时
 * 校验,结果「启用」成了一个**保证零发放**的动作,生产上跑了几天、玩家一分没拿到,
 * 唯一痕迹是一条没人看的异常事件。**fail-closed 的前置配置要在「运营按下那个让它生效的按钮」时校验。**
 *
 * ⚠️ 这里**不 import `promoApplications`**:那条链会绕回 `approvals → approvalActions →
 * promoRuleAdmin`,成环之后环上模块初始化时拿到 undefined,而表现是运行时才炸。
 * 判定本身是纯函数,人数算法是 `approverCount` 那一份 —— 两样都只有一份实现。
 */
async function assertReviewConfigurable(tenantId: string, spec: { review?: { selfApply?: boolean } }): Promise<void> {
  if (!requiresReview(spec)) return;
  const verdict = canRequireReview(await countApprovers(tenantId));
  if (!verdict.ok) throw new PromoRuleAdminError(verdict.reason!);
}

export async function savePromoRuleSpec(
  tenantId: string, id: string, rawSpec: unknown,
  meta: { displayName?: string; description?: string | null; visible?: boolean; priority?: number },
): Promise<{ rule: RuleView; bumped: boolean }> {
  const cur = await prisma.promoRule.findFirst({ where: { id, tenantId } });
  if (!cur) throw new PromoRuleAdminError('规则不存在');
  // ACTIVE 不可编辑(§3.4e:只能"新版本+切换")。2a 里 ACTIVE 不可达,这条是给 2c 留的闸,
  // 但现在就装上 —— 等到有 ACTIVE 规则时才想起来加,中间那段窗口没人守。
  if (cur.status === 'ACTIVE') throw new PromoRuleAdminError('生效中的规则不可直接编辑 —— 请先「暂停」再改');
  // **PAUSED 同样不可编辑**(审查 #228)。要改就先退回草稿(`PAUSED → DRAFT`),
  // 改完重新激活 —— 让"暂停中的规则内容被换掉"这个状态不可达,而不是靠恢复时再判一次。
  if (cur.status === 'PAUSED') {
    throw new PromoRuleAdminError('已暂停的规则不可直接编辑 —— 请先「退回草稿」,改完再激活');
  }

  const parsed = parseRuleSpec(rawSpec);
  if (!parsed.ok) throw new PromoRuleAdminError(`规则校验失败:${parsed.issues.join(';')}`);
  await assertReviewConfigurable(tenantId, parsed.spec);

  const hash = contentHashOf(parsed.spec);
  // **`triggerKind` 列必须随 spec 派生回写**(审查 P0-2)。不写的后果不是"列过期"这么轻:
  // 规则装载按**列**筛(`promoRuleCache.rulesByStatus` 的 `triggerKind:'EVENT'`),
  // 而一切判定看的是 **spec 内容**。
  //
  // ⚠️ **2026-09-19 勘误**:本段原来用「creditCash 禁绑事件触发」这条红线举例
  // ——「把一条列为 EVENT 的规则的 spec 改成 sweep + creditCash → zod 放行」。
  // **那条红线已撤销**(红线①′,PO 拍板),所以那个例子不再成立。
  // **但这道闸一点没松**:列与 spec 分叉仍然会让规则挂在错误的事件上、
  // 或者压根不被任何执行器捡起来 —— 表现是「活动看起来在跑、一分不发」,零报错。
  // 原例子保留在下面作为历史,别据它以为红线还在:
  // → 列仍是 EVENT → **每笔充值直发无打码现金**,cap 只挡单笔挡不住频次。已实测复现。
  // 派生是唯一正确的写法:列是 spec 的投影,不是可以独立编辑的第二事实源。
  const triggerKind = TRIGGER_KIND_OF[parsed.spec.trigger.kind];
  // 内容写与 bump 同一事务(审查 P1-6):与 transition 同理 —— bump 独立失败会让
  // 其它实例继续按旧 spec 发钱,而这里没有"再点一次"的重发入口。
  const row = await prisma.$transaction(async (tx) => {
    // ── **判据必须在锁内重取**(审查 #232)──────────────────────────────────
    // 上面那些闸(ACTIVE/PAUSED 不可编辑)判的是**事务外**读到的快照。两个管理员并发时:
    //   T1 B 读 cur:PAUSED → 过闸 → 开始算 hash
    //   T2 A 把它转成 ACTIVE 并提交
    //   T3 B 的 update 落地(where 只有 id,无 CAS)→ 规则变成 **ACTIVE + 被换掉的 spec**
    // 此后没有任何再校验点(`activeRulesFor` 只按 status 筛)—— 「ACTIVE 不可编辑」这道闸
    // 被绕过,而生效中的规则内容被悄悄换掉是资损级。
    const [locked] = await tx.$queryRaw<Array<{ status: string; contentHash: string; version: number }>>`
      SELECT "status","contentHash","version" FROM "PromoRule"
      WHERE "id"=${cur.id} AND "tenantId"=${tenantId} FOR UPDATE`;
    if (!locked) throw new PromoRuleAdminError('规则不存在');
    if (locked.status === 'ACTIVE') throw new PromoRuleAdminError('生效中的规则不可直接编辑 —— 请先「暂停」再改');
    if (locked.status === 'PAUSED') {
      throw new PromoRuleAdminError('已暂停的规则不可直接编辑 —— 请先「退回草稿」,改完再激活');
    }
    // version 按**锁内**那份内容算,而不是事务外的快照 —— 否则两次并发保存
    // 会算出同一个 version(改了内容却没 bump = 幂等键不变 = 新版第一批用户静默拿不到)。
    const version = nextVersion({ version: locked.version, contentHash: locked.contentHash }, hash);
    const r = await tx.promoRule.update({
      where: { id: cur.id },
      data: {
        spec: parsed.spec as object, contentHash: hash, version, triggerKind,
        ...(meta.displayName !== undefined ? { displayName: meta.displayName } : {}),
        ...(meta.description !== undefined ? { description: meta.description } : {}),
        // `visible` 是**展示面**(玩家活动页是否列出),必须可写 —— 见 RuleView.visible(#227)。
        ...(meta.visible !== undefined ? { visible: meta.visible } : {}),
        // `priority` 决定同一笔充值先试哪条规则(执行器发出一笔即停)。**必须可改** ——
        // 不可改就等于「建错了只能删了重建」,而 ENDED 是终态、规则不可物理删除。
        ...(meta.priority !== undefined ? { priority: meta.priority } : {}),
      },
    });
    await bumpPromoRulesVersionInTx(tx);
    // bumped 也由**锁内**判定带出来 —— 用事务外的 cur.version 比会在并发下报错。
    return { r, bumped: version !== locked.version };
  });
  invalidateLocalVersionCache();
  const camp = row.r.sourceCampaignId
    ? await prisma.campaign.findFirst({ where: { id: row.r.sourceCampaignId, tenantId }, select: { name: true } })
    : null;
  return { rule: toView(row.r, camp?.name ?? null), bumped: row.bumped };
}

/**
 * 新建规则(审查 #229)。**切换后运营上新活动的唯一入口。**
 *
 * 此前后台完全没有创建入口(`/api/admin/promo-rules` 只有 GET),而切换后旧「营销活动」页
 * 的「新建活动」虽然还能点、还提示"已创建"、列表还显示绿色「进行中」,但三条发放路径都已
 * 让位给 L3 —— 建出来的是一个**看起来上线、实则永久静默**的活动,全链路零错误提示。
 *
 * 一律落在 `DRAFT`:草稿不参与任何匹配、一分不发,必须由人显式转 `ACTIVE` 才发钱。
 * `sourceCampaignId=null`(纯新建,无旧路径,不存在跨路径锚冲突)。
 */
export async function createPromoRule(
  tenantId: string,
  input: {
    displayName: string; description?: string | null; spec: unknown;
    priority?: number; visible?: boolean;
    /**
     * 活动预算。**存在即建行**,`cents: null` = 显式无限额(留痕的决定)。
     * 不传 = 不建行 —— 只有程序化调用(夹具/迁移)才该走这条,因为 rule 档预算是
     * fail-closed:没有行 = 一分不发。运营路径由向导第四步强制给值,
     * 兜底则是 transitionPromoRule 的激活闸(见那里)。
     */
    budget?: { cents: bigint | null };
    /**
     * 谁产的这份配置。**枚举早就有,此前从没被写过**(一律写死 OPERATOR)——
     * 于是 AI 建的活动在库里与人建的一模一样,`PromoRuleSource.AI` 的存在理由被架空:
     * 出事时答不出「这条是不是 AI 摆的」,也没法回头看 AI 那条路的产物质量。
     * 2026-09-11 积木台批 1 接上。缺省仍是 OPERATOR。
     */
    source?: 'OPERATOR' | 'AI';
  },
): Promise<RuleView> {
  const name = input.displayName.trim();
  if (!name) throw new PromoRuleAdminError('规则名不能为空');

  const parsed = parseRuleSpec(input.spec);
  if (!parsed.ok) throw new PromoRuleAdminError(`规则校验失败:${parsed.issues.join(';')}`);
  await assertReviewConfigurable(tenantId, parsed.spec);

  const triggerKind = TRIGGER_KIND_OF[parsed.spec.trigger.kind];
  // **minEventVersion = 该事件当前的版本号**(不是写死的 2)。
  //
  // 原口径是 `EVENT ? 2 : 1`,那个 2 其实是 **deposit.credited 的版本**(v2 起
  // `depositIndex` 才必填;v1 事件求值得 undefined → 静默不发,勘误 B.8)。
  // 写死之后它对**别的**触发事件是错的:`bet.settled` 是 v1,规则却被打上 minEventVersion=2
  // → `selectPromoRules` 的第一道门 `eventVersion < minEventVersion` 直接跳过 →
  // **后台建出来的投注类活动永远不发、且 skip 原因只是 below-min-event-version,不进异常计数**。
  // (2026-08-01 实机验收当场抓到:单测/E2E 全绿,因为它们自己写 minEventVersion,绕过了这里。)
  //
  // 改成从事件注册表取,是让它**结构性正确**:加触发事件自动拿到对的下限;
  // 某个事件将来 bump 版本,新建规则的下限也跟着抬,不需要有人记得改这里。
  const minEventVersion = parsed.spec.trigger.kind === 'event'
    ? EVENT_TYPES[parsed.spec.trigger.event].version
    : 1;
  const row = await prisma.$transaction(async (tx) => {
    const r = await tx.promoRule.create({
      data: {
        tenantId, displayName: name, description: input.description ?? null,
        spec: parsed.spec as object, contentHash: contentHashOf(parsed.spec), version: 1,
        triggerKind, source: input.source ?? 'OPERATOR', status: 'DRAFT',
        priority: input.priority ?? 100,
        minEventVersion, sourceCampaignId: null,
        visible: input.visible ?? false,
      },
    });
    // **预算行与规则同事务落库**(2026-07-25)。分两次写的后果不是"少一行",
    // 而是「规则建出来了、预算没建成」—— 而 rule 档 fail-closed,那条规则一激活
    // 就保证零发放,且执行器只在 summary 里数一个数字,运营侧毫无提示。
    if (input.budget && parsed.spec.budgetRef.kind === 'rule') {
      if (input.budget.cents !== null && input.budget.cents < 0n) {
        throw new PromoRuleAdminError('活动预算不能为负');
      }
      await tx.rewardBudget.create({
        data: {
          tenantId, scopeKey: ruleBudgetScopeKey(r.id), currency: ACCOUNT_CURRENCY,
          budgetCents: input.budget.cents, grantedCents: 0n,
        },
      });
    }
    await bumpPromoRulesVersionInTx(tx);
    return r;
  });
  invalidateLocalVersionCache();
  return toView(row, null);
}

/** 状态转移。**2a 只有 DRAFT↔SHADOW / DRAFT→ENDED**,其余由 promoLifecycle 抛错拦下。 */
/** 状态转移的结果。`progressCleared` = 本次清零了多少名玩家的在途进度(发现⑳)——
 *  运营手滑暂停再恢复时,玩家的连中会蒸发,而他不知情;客诉打过来时没人答得上来。
 *  所以这个数字必须回到操作者眼前,不能只在库里发生。 */
export interface TransitionResult { rule: RuleView; progressCleared: number }

export async function transitionPromoRule(tenantId: string, id: string, to: PromoRuleStatus): Promise<TransitionResult> {
  const cur = await prisma.promoRule.findFirst({ where: { id, tenantId } });
  if (!cur) throw new PromoRuleAdminError('规则不存在');
  assertTransition(cur.status, to); // 非法转移在这里抛,错误信息说清是哪一档
  // **启用也是「配置那一刻」**:草稿是审核人还够的时候存的,而人会被停用 ——
  // 只在保存时校验的话,停用一个操作员之后启用同一条活动仍然会通过,那些钱永远批不出去。
  if (to === 'ACTIVE') {
    const ps0 = parseRuleSpec(cur.spec);
    if (ps0.ok) await assertReviewConfigurable(tenantId, ps0.spec);
  }
  // **状态写与 bump 同一事务**(审查 P1-6):转移是 PAUSE 的载体,若 bump 是转移之后
  // 的独立一次写、而它失败了,DB 里 PAUSED 了但版本没变 → 其它实例还按 ACTIVE 发钱,
  // 而运营再点一次暂停会被 `PAUSED→PAUSED` 拒掉,没有重发 bump 的入口。同事务后二者原子。
  let progressCleared = 0;
  const row = await prisma.$transaction(async (tx) => {
    // **转移判据同样要在锁内重取**(审查 #232)。事务外那次 `assertTransition` 判的是快照:
    // 并发的 savePromoRuleSpec 可能刚把 spec 换掉,而这里的 update 只按 id 写 ——
    // 结果会是一条"被换过内容的活规则",且此后没有任何再校验点。
    const [locked] = await tx.$queryRaw<Array<{ status: string; spec: unknown }>>`
      SELECT "status","spec" FROM "PromoRule" WHERE "id"=${cur.id} AND "tenantId"=${tenantId} FOR UPDATE`;
    if (!locked) throw new PromoRuleAdminError('规则不存在');
    assertTransition(locked.status as PromoRuleStatus, to);

    // ── 激活闸:rule 档预算必须已配 ────────────────────────────────────────
    // rule 档预算是 **fail-closed**(没有行 = 一分不发,与机制档的「没配 = 无限额」相反)。
    // 少了这道闸,「激活」就是一个**保证零发放**的动作:规则 ACTIVE、玩家活动页看得见、
    // 玩家充了钱,执行器在 promoExecutor 里一行 return,只把 budgetUnconfigured 加一。
    // 2026-07-25 生产实测:两条充值规则激活 6 天,零发放,唯一痕迹是一条没人看的
    // `promo.exec.anomaly` 事件。**判据:凡是 fail-closed 的前置配置,都要在"运营按下
    // 那个让它生效的按钮"时校验,而不是等到发放时静默跳过** —— 后者没有任何信号回到人。
    // 锁内查:与状态写同事务,免得"查到有行 → 并发删了行 → 仍然激活"。
    if (to === 'ACTIVE') {
      const ps = parseRuleSpec(locked.spec);
      if (ps.ok && ps.spec.budgetRef.kind === 'rule') {
        const b = await tx.rewardBudget.findUnique({
          where: { tenantId_scopeKey_currency: { tenantId, scopeKey: ruleBudgetScopeKey(cur.id), currency: ACCOUNT_CURRENCY } },
          select: { id: true },
        });
        if (!b) {
          throw new PromoRuleAdminError('尚未设置活动预算 —— 现在启用会一分不发。请先在编辑里填「活动预算」(不限额也要显式选)。');
        }
      }

      // ── **进入 ACTIVE 就清空在途进度**(游戏挑战活动,PRD §3.3-5 发现⑨)────────
      // 暂停期间事件不评估 → 该发生的**清零**被漏掉。恢复之后玩家拿着暂停前攒的连胜
      // 继续算,等于用一段没被判过的时间白赚 —— 是超发,且账目全对、零信号。
      // 挂在「进入 ACTIVE」这条迁移上而不是「离开 PAUSED」:改配置走 PAUSED→DRAFT→ACTIVE,
      // 两条路径都要清,而它们的共同点只有终点。
      // 条目**不删**:它是审计面(「他当时为什么是连中 3 次」),删了就查不出来了;
      // 状态清零之后,同一注单的锚仍然挡得住重投重算。
      // 清零之前先数一下**真的有进度的人**(count>0 的行)。全表 updateMany 的返回值
      // 包含那些本来就是 0 的行,拿它当影响面会报出一个虚高的数字。
      progressCleared = await tx.promoProgress.count({
        where: { tenantId, ruleId: cur.id, count: { gt: 0 } },
      });
      await tx.promoProgress.updateMany({
        where: { tenantId, ruleId: cur.id },
        data: { count: 0, amountCents: 0n, lastDayKey: null },
      });
    }

    const r = await tx.promoRule.update({
      where: { id: cur.id },
      data: { status: to },
    });
    await bumpPromoRulesVersionInTx(tx);
    return r;
  });
  invalidateLocalVersionCache(); // 事务已提交:本进程立即失效(事务内 bump 无法顺带清进程缓存)
  const camp = row.sourceCampaignId
    ? await prisma.campaign.findFirst({ where: { id: row.sourceCampaignId, tenantId }, select: { name: true } })
    : null;
  return { rule: toView(row, camp?.name ?? null), progressCleared };
}
