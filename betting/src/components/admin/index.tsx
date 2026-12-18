'use client';
import type { ReactNode } from 'react';
import { Button, Empty, Space, Tag, Typography } from 'antd';
import { ADMIN_PRIMARY } from '@/app/admin/AdminProviders';
import { providerLabel, PROMOTED_VENDORS } from '@/app/games/providers';
import { LOTTERY_BET_STATUS_LABEL } from '@/lib/lotteryBetStatus';
import { RefreshButton } from './RefreshButton';
import { ROUND_TAG_TEXT } from '@/lib/adminRoundSpec';
import { PROMO_APPLICATION_STATUS_TEXT } from '@/lib/promoApplicationStates';

// ══════════════════════════════════════════════════════════════════════════
// 后台通用基元(蓝图批 0)。**全部 client 组件** —— antd 在 RSC 里经 barrel import
// 会运行时炸且 typecheck/build 都不报(PageTitle 2026-07-25 的教训,教训原文见该文件)。
//
// 规范约束(admin-design 规则 + 守卫):
//  · 每个后台页面必须以 <AdminPageHeader> 开头(取代各页手写 Title / 旧 PageTitle);
//  · 状态标签只许用 <StatusTag>,颜色文案出自本文件注册表 —— 同一状态全后台同色同文案;
//  · 金额单元格用 usdCell(右对齐 mono),时间用 timeCell;
//  · 空态用 <AdminEmpty>(一句"这里是什么" + 主操作),不许裸用 antd 默认「暂无数据」。
// ══════════════════════════════════════════════════════════════════════════

const { Title, Paragraph, Text } = Typography;

/** 页头:标题 + 一句人话说明 + 右侧主操作(≤1 个,更多动作下沉到页内)。 */
// `title` 收 ReactNode 而不只是 string:概览页要在标题旁挂一个「在线 N 人」的活徽标
// (2026-08-11)。**它仍然只能是标题那一行的东西** —— 页头结构不变,别拿它塞第二块内容。
export function AdminPageHeader({ title, desc, extra }: { title: ReactNode; desc?: string; extra?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 16 }}>
      <div style={{ minWidth: 0 }}>
        <Title level={3} style={{ marginTop: 0, marginBottom: desc ? 4 : 0 }}>{title}</Title>
        {desc ? <Paragraph type="secondary" style={{ marginBottom: 0 }}>{desc}</Paragraph> : null}
      </div>
      {extra ? <Space wrap>{extra}</Space> : null}
    </div>
  );
}

/**
 * 筛选条:常用筛选平铺(≤4)+ 搜索。**进页即加载第一页**是调用方的义务(规范硬条)。
 * 给了 `onRefresh` 就在这一行最右端放刷新钮 —— 下面那张表就不再单独占一行放它(2026-09-30,见 `RefreshButton`)。
 */
export function FilterBar({ children, onRefresh, refreshing }: { children: ReactNode; onRefresh?: () => unknown; refreshing?: boolean }) {
  if (!onRefresh) {
    return (
      <Space wrap size={8} style={{ marginBottom: 12, width: '100%' }}>
        {children}
      </Space>
    );
  }
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 12 }}>
      <Space wrap size={8}>{children}</Space>
      <RefreshButton onClick={onRefresh} loading={refreshing} />
    </div>
  );
}

/** 空态:一句"这里是什么/为什么是空的" + 可选主操作。禁止裸「暂无数据」。 */
export function AdminEmpty({ text, action, actionLabel }: { text: string; action?: () => void; actionLabel?: string }) {
  return (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={<Text type="secondary">{text}</Text>}
      style={{ padding: '32px 0' }}
    >
      {action && actionLabel ? <Button type="primary" onClick={action}>{actionLabel}</Button> : null}
    </Empty>
  );
}

// ── 状态标签注册表 ────────────────────────────────────────────────────────
// 同一业务状态在全后台**必须**同色同文案。新状态在此登记,页面里不许自配色 ——
// 「提现 PENDING 在 A 页黄色叫待审核、在 B 页蓝色叫处理中」正是原型感的来源之一。
export const STATUS_TAGS = {
  // 通用生命周期
  ACTIVE: { color: 'green', text: '启用' },
  DISABLED: { color: 'default', text: '停用' },
  BANNED: { color: 'red', text: '已封禁' },
  FROZEN: { color: 'orange', text: '已冻结' },
  // 单据流
  PENDING: { color: 'gold', text: '待处理' },
  REVIEWING: { color: 'gold', text: '待审核' },
  APPROVED: { color: 'blue', text: '已通过' },
  PROCESSING: { color: 'blue', text: '处理中' },
  SENT: { color: 'blue', text: '已发出' },
  COMPLETED: { color: 'green', text: '已完成' },
  CONFIRMED: { color: 'green', text: '已确认' },
  PAID: { color: 'green', text: '已打款' },
  REJECTED: { color: 'red', text: '已拒绝' },
  FAILED: { color: 'red', text: '失败' },
  CANCELLED: { color: 'default', text: '已取消' },
  EXPIRED: { color: 'default', text: '已过期' },
  DRAFT: { color: 'default', text: '草稿' },
  // 活动发放申请(批 3,2026-09-18)。**必须带前缀**:`APPROVED` 这个字面值在这里是
  // 「已发放」(钱到玩家账上了),而通用那档是「已通过」—— 同字面不同义,
  // 合用一档的话运营会把「审批流程通过了」读成「钱发出去了」,而那两件事之间还隔着执行。
  // **文案取零依赖叶子那一份**,不在这里手抄:抄一份的话加状态时这里不会红。
  PROMOAPP_PENDING: { color: 'gold', text: PROMO_APPLICATION_STATUS_TEXT.PENDING },
  PROMOAPP_SUBMITTED: { color: 'blue', text: PROMO_APPLICATION_STATUS_TEXT.SUBMITTED },
  PROMOAPP_APPROVED: { color: 'green', text: PROMO_APPLICATION_STATUS_TEXT.APPROVED },
  PROMOAPP_REJECTED: { color: 'red', text: PROMO_APPLICATION_STATUS_TEXT.REJECTED },
  PROMOAPP_CANCELLED: { color: 'default', text: PROMO_APPLICATION_STATUS_TEXT.CANCELLED },
  // 超时作废用**红色**,不是灰色:钱没发出去、也不会自动补,这是要有人看的一档。
  // 灰掉的形态正是这一节自己要防的「静默挂到过期」。
  PROMOAPP_EXPIRED: { color: 'red', text: PROMO_APPLICATION_STATUS_TEXT.EXPIRED },
  PROMOAPP_FAILED: { color: 'red', text: PROMO_APPLICATION_STATUS_TEXT.FAILED },
  // 充值订单生命周期(2026-08-31 盘点 #7 登记)。**此前一个都没登记**,于是:
  // 充值订单页自己写了一张色表,而交易记录页走 `StatusBadge` —— 它的表里也没有这几档,
  // 于是同一笔充值在订单页是绿色「已加值」、在交易记录页是**灰色的英文 `CREDITED`**。
  // 「已加值」而不是「已完成」:运营说的就是这个词,而且要与提现的 COMPLETED 区分开。
  DEPOSIT_CREATED: { color: 'default', text: '待支付' },
  DEPOSIT_CONFIRMING: { color: 'processing', text: '确认中' },
  DEPOSIT_CREDITED: { color: 'green', text: '已加值' },
  DEPOSIT_EXPIRED: { color: 'default', text: '已过期' },
  DEPOSIT_FAILED: { color: 'red', text: '失败' },
  DEPOSIT_REVERSED: { color: 'red', text: '已冲正' },
  // 充值对账。**必须带前缀**:`PENDING` 这个字面值在这里是「待对账」,
  // 而通用那档是「待处理」—— 与 `SUSPENDED` 当年那个坑同一形状(同字面、不同义),
  // 合用一档必然有一处显示的是别人的词。
  // 词表统一(T31,PRD §5.4):无需对账 / 待对账 / 一致 / 不一致 —— 全后台只用这四个词,
  // 充值订单页的筛选项与列表标签都从这里取,不再各写一份字面量。
  // 「一致」不是逐字对应 `reconStatus === 'MATCHED'`:SGPay 通道已入账、没被标记不一致的单
  // 仍存着 `NOT_REQUIRED`,但显示与筛选都按「一致」算 —— 判定只在 `reconMatchSpec.reconMatched`
  // 这一个函数里,查询(`adminDepositList.ts`)与显示(`DepositsClient.tsx`)都调它,不在这里重复判断。
  RECON_NOT_REQUIRED: { color: 'default', text: '无需对账' },
  RECON_PENDING: { color: 'gold', text: '待对账' },
  RECON_MATCHED: { color: 'green', text: '一致' },
  RECON_MISMATCH: { color: 'red', text: '不一致' },
  // 提现出款态(T31,对账页「提现(按出款态)」一栏此前直查裸键,登记表里没有这几档就显示英文枚举)。
  // **必须带 PAYOUT_ 前缀**:`SENT`/`CONFIRMED` 这两个字面值在通用挡分别是「已发出」「已确认」,
  // 而出款场景说的是「已广播链上、等确认」「链上已确认且核验完成」—— 与 `SUSPENDED` 那个坑同一形状,
  // 合用一档会显示成别人的词。文案取自提现页既有的 `PAYOUT_LABEL`(`WithdrawalsManager.tsx`),不新造词。
  PAYOUT_NONE: { color: 'default', text: '尚未出款' },
  PAYOUT_QUEUED: { color: 'gold', text: '待打款' },
  PAYOUT_SENT: { color: 'processing', text: '确认中' },
  PAYOUT_CONFIRMED: { color: 'green', text: '已到账' },
  PAYOUT_FAILED: { color: 'red', text: '已退回' },
  PAYOUT_STALLED: { color: 'red', text: '打款失败·待处理' },
  PAYOUT_DISPUTED: { color: 'volcano', text: '打款存疑·待核实' },
  // 玩家账号状态。同样带前缀:`ACTIVE` 通用档是「启用」(读起来像开关),
  // 而玩家那档运营说的是「正常」;`SUSPENDED` 在玩家身上是「已封禁」,
  // 在租户身上是「已停用」—— 注册表顶部已经为这件事踩过一次。
  // 游戏供应商连接的四态(2026-09-04,供应商接入面 task-06)。判定在 `providerIntegrationSpec.integrationState`,
  // 状态 → 这四个键的映射在 `providerConsoleSpec.INTEGRATION_STATE_TEXT`,页面不自配色。
  // 「已关闭」用 orange 而不是 default:它是**运营主动关的、会停收入的**状态,不该和「草稿」一个灰。
  PROVIDER_ENABLED: { color: 'green', text: '已启用' },
  PROVIDER_DISABLED: { color: 'orange', text: '已关闭' },
  PROVIDER_UNCONFIGURED: { color: 'red', text: '未配置' },
  PROVIDER_FORCED_OFF: { color: 'red', text: '被服务器总闸强制关闭' },
  USER_ACTIVE: { color: 'green', text: '正常' },
  USER_SUSPENDED: { color: 'red', text: '已封禁' },
  USER_CLOSED: { color: 'default', text: '已关闭' },
  // 资金保护态(2026-09-06,PRD `2026-09-05-elitehubz-production-readiness` §3.3)。
  // **两个原因各一档,不合并成一个「资金保护中」** —— 它们的解除方式相反:
  // 欠款那档玩家充值抵平就自动解开,待核那档**永不自动解除、只能人工放行**。
  // 合成一档的话运营看到同一个词却要做两件不同的事,而颜色也说不出哪个更急。
  // 待核用 red(有人凭空发了钱、必须有人去看),欠款用 orange(会自愈)。
  FUNDS_HOLD_NEGATIVE_BALANCE: { color: 'orange', text: '资金保护·欠款' },
  FUNDS_HOLD_UNANCHORED_CREDIT: { color: 'red', text: '资金保护·待核' },
  // 对账
  CLEAN: { color: 'green', text: '相符' },
  DIFF: { color: 'red', text: '有差异' },
  UNCHECKED: { color: 'default', text: '未核对' },
  UNRESOLVABLE: { color: 'orange', text: '对方单被改' },
  // 游戏注单的一局(2026-09-07,PRD `2026-09-07-rounds-columns-drawer`)。
  // **带 `ROUND_` 前缀**:`COMPLETED`/`CANCELLED` 这些通用档说的是单据流,而这里说的是
  // "这一局玩家赢没赢" —— 合用一档必然有一处显示的是别人的词(注册表顶部为这件事踩过一次)。
  //
  // ⚠️ **赢/平/输三档的文案与 `supportDataShape.settledOutcomeLabel` 逐字相同**,
  // 那是 AI 客服对玩家说的那一份。玩家一边看客服说「已结算 · 输」、一边看运营说另一个词,
  // 客服要多解释一轮。两处各写一份文案必漂,所以 `test/adminRoundSpec.test.ts` 逐档钉住。
  // **文案本体在纯层 `adminRoundSpec.ROUND_TAG_TEXT`**(2026-09-15 T04):导出 CSV 是服务端读的,
  // 读不到这个客户端模块;两边各写一份的话页面与 CSV 会说两句话。这里只管颜色。
  ROUND_WIN: { color: 'green', text: ROUND_TAG_TEXT.ROUND_WIN },
  ROUND_DRAW: { color: 'default', text: ROUND_TAG_TEXT.ROUND_DRAW },
  ROUND_LOSE: { color: 'default', text: ROUND_TAG_TEXT.ROUND_LOSE },
  // 作废用 red、退款用 orange:前者是这一局不算数了(要人去看为什么),
  // 后者是本金退回玩家(正常业务事件)。
  ROUND_VOID: { color: 'red', text: ROUND_TAG_TEXT.ROUND_VOID },
  ROUND_REFUNDED: { color: 'orange', text: ROUND_TAG_TEXT.ROUND_REFUNDED },
  // 「待结算」= 对方还没给下文(2026-09-08,裁决 G/D-110)。加它之前这些局显示成
  // 「已结算 · 输」—— 客服照着它跟玩家说「你输了」,而实际只是派彩还没到。
  // 用 blue(在途)而不是 orange:orange 是「已退款」那一档的颜色,同色会被读成同一类事。
  // ⚠️ **「久到该有人查」不在这里** —— 那是在这个标签之外**额外标黄**(`pendingOverdue`)。
  // 合成一档的话正常在途的和真出事的长得一样,而一页里有一行永远黄着整页就没人看了。
  // ⚠️ 这个词与 AI 客服给玩家看的那句**逐字相同**(`supportDataShape`),改一处必须改两处。
  ROUND_PENDING: { color: 'blue', text: ROUND_TAG_TEXT.ROUND_PENDING },
  // **同一个状态档的第二种画法**,不是第六个状态(它不在 `STATUS_FILTER_VALUES` 里,
  // 运营筛的仍然是「待结算」)。分两个键而不是让页面按数据换颜色 ——
  // 页面自配色正是「同一状态各页各配色」那个原型病,`adminDesign` 守卫扫这件事。
  // 一格里仍然只有一个元素,行高不随数据跳(后台规范:元素数量不许随数据变)。
  ROUND_PENDING_OVERDUE: { color: 'gold', text: ROUND_TAG_TEXT.ROUND_PENDING_OVERDUE },
  // 租户(租户)生命周期。**必须单独登记,不能复用通用的 ACTIVE/SUSPENDED**:
  // `SUSPENDED` 这个字面值被三个 enum 共用,而三处语义不同 ——
  // `UserStatus.SUSPENDED` 是「已封禁」(玩家),`OperatorStatus.SUSPENDED` 是「停用」(账号),
  // `TenantStatus.SUSPENDED` 是「停用租户」(只关下注/充值,**保留提现**)。
  // 登记成一条通用文案的话,必然有两处显示的是别人的词。
  // 2026-08-27 实测:此前 `SUSPENDED` 压根没登记,租户列表与详情页把它原样显示成
  // 英文枚举 `SUSPENDED`,而「停用」正是这个模块唯一的状态动作,做完就露出来。
  // 「运营中」而不是通用的「启用」:后者是动词,和同一行「停用」按钮并排时读起来像两个按钮。
  TENANT_ACTIVE: { color: 'green', text: '运营中' },
  TENANT_SUSPENDED: { color: 'orange', text: '已停用' },
  // 营销活动生命周期(运营词汇与「启用/停用」不同,单独登记 —— 页面里不许再自写色表)
  RULE_DRAFT: { color: 'default', text: '草稿' },
  RULE_ACTIVE: { color: 'green', text: '生效中' },
  RULE_PAUSED: { color: 'orange', text: '已暂停' },
  RULE_ENDED: { color: 'default', text: '已结束' },
  // 自托管实例凭据
  LICENSE_VALID: { color: 'green', text: '有效' },
  LICENSE_EXPIRED: { color: 'orange', text: '已过期' },
  LICENSE_REVOKED: { color: 'red', text: '已吊销' },
  LICENSE_INVALID: { color: 'red', text: '无效' },
  // 自托管实例告警类型(是"哪种告警",与状态同属注册表:全后台同色同文案)
  ALERT_CHAIN_BREAK: { color: 'red', text: '链断裂/篡改' },
  ALERT_HEARTBEAT: { color: 'orange', text: '心跳滞后' },
  ALERT_RECON: { color: 'red', text: '对账不符' },
  ALERT_LICENSE: { color: 'red', text: '凭据异常' },
  // 归集回报的链上验真三态(PRD sweep-ops-page S7)。**必须带 SWEEP_ 前缀**:
  // 裸 `PENDING` 在上面是「待处理」,而这里的语义是「等每日轮验,不用人管」—— 两回事。
  SWEEP_PENDING: { color: 'gold', text: '待验真' },
  SWEEP_VERIFIED: { color: 'green', text: '已验真' },
  SWEEP_MISMATCH: { color: 'red', text: '验真失败' },
  // 六合彩注单(2026-09-13 T10)。**带 `LOTTERY_` 前缀,文案不在这里写**:取自 `lotteryBetStatus`,
  // 与玩家「我的投注」、AI 客服是同一份。此前这页借通用键,作废显示成「已过期」、撤单显示成「已取消」、
  // 待开奖显示成「待处理」—— 与注册表顶部 `SUSPENDED` 那个坑同一形状(同字面、不同义)。
  // 颜色:作废 orange(本金退回,正常业务事件,与 ROUND_REFUNDED 同色)· 冲正 red(这一期不算数了,要人去看)。
  LOTTERY_PENDING: { color: 'gold', text: LOTTERY_BET_STATUS_LABEL.PENDING },
  LOTTERY_WON: { color: 'green', text: LOTTERY_BET_STATUS_LABEL.WON },
  LOTTERY_LOST: { color: 'default', text: LOTTERY_BET_STATUS_LABEL.LOST },
  LOTTERY_DRAWN: { color: 'blue', text: LOTTERY_BET_STATUS_LABEL.DRAWN },
  LOTTERY_CANCELED: { color: 'default', text: LOTTERY_BET_STATUS_LABEL.CANCELED },
  LOTTERY_VOIDED: { color: 'orange', text: LOTTERY_BET_STATUS_LABEL.VOIDED },
  LOTTERY_REVERSED: { color: 'red', text: LOTTERY_BET_STATUS_LABEL.REVERSED },
  // 期次数据报表的两个判定(2026-09-17,PRD lottery-draw-report §3.3)。**两个判定分开,别合成一个**:
  // 赔率判定是确定性的(理论派彩 ≥ 注额),偏离判定是统计性的(坎泰利界 1%)。
  // 「正常波动内」刻意用 default 不上色 —— 正常的不许亮色,一页里常亮的颜色没人看。
  LOTTERY_REPORT_ODDS_LOSING: { color: 'red', text: '理论不赚钱' },
  LOTTERY_REPORT_DEV_NORMAL: { color: 'default', text: '正常波动内' },
  LOTTERY_REPORT_DEV_HIGH: { color: 'red', text: '偏高 · 超出运气' },
  LOTTERY_REPORT_DEV_LOW: { color: 'orange', text: '偏低 · 超出运气' },
  LOTTERY_REPORT_NA: { color: 'default', text: '不计算' },
  // 奖金打码生命周期
  WAGERING: { color: 'blue', text: '打码中' },
  CONVERTED: { color: 'green', text: '已转入' },
  // 审批申请(统一审批闸,2026-08-02)。**EXECUTING 单独一档**:它不是"处理中"的同义词,
  // 而是「批准数已达标、正在执行」的认领态 —— 卡在这一档超过 10 分钟会被判为执行中断。
  EXECUTING: { color: 'blue', text: '执行中' },
  // 业务行上的「这条正在等审批」标记(提现队列、活动列表用)。与单据自身的 PENDING
  // 区分开:那是"待处理",这是"已经有人在办、你别再点了"。
  IN_APPROVAL: { color: 'purple', text: '审批中' },
  // 风控策略总览(2026-09-21,T41):一道关卡此刻开着还是关着。**必须带前缀**:`ACTIVE` / `DISABLED` 通用档是
  // 「启用 / 停用」(说的是某个对象能不能用),而这里说的是「这道关卡在不在拦」——「关着」= 已放松到极端(标红),
  // 与「停用」同色不同义。「参考」= 只显示当前值、不判开关(没有大小之分,或取不到有效值)。
  POLICY_OPEN: { color: 'green', text: '开着' },
  POLICY_CLOSED: { color: 'red', text: '关着' },
  // 放行类开关打开:与「关着」同为红色(都是已放松到极端),但值那一格写的是「开」,标签写「关着」会自相矛盾。
  POLICY_RELEASED: { color: 'red', text: '已放行' },
  POLICY_INFO: { color: 'default', text: '参考' },
  // 风险档
  LOW: { color: 'green', text: '低风险' },
  MEDIUM: { color: 'gold', text: '中风险' },
  HIGH: { color: 'red', text: '高风险' },
  // 差错单五态(T4,PRD §5.4)。**必须带 `RECON_EXC_` 前缀**:`RECON_` 已被充值对账占用
  // (待对账/一致/不一致,见上方「充值对账」那节),`OPEN`/`CLOSED` 这两个字面值在通用档也
  // 另有含义(单据流的 PENDING/CANCELLED 一族)——同字面不同义,合用一档会显示别人的词。
  RECON_EXC_OPEN: { color: 'gold', text: '待处理' },
  RECON_EXC_CLAIMED: { color: 'blue', text: '处理中' },
  RECON_EXC_PENDING_REVIEW: { color: 'purple', text: '待复核' },
  RECON_EXC_CLOSED: { color: 'default', text: '已关闭' },
  RECON_EXC_AUTO_CLEARED: { color: 'green', text: '已自愈' },
  // 「挂账」(§4.6.1):叠加在待处理/处理中之上的标记,不是独立状态,列表/详情里与状态标签并排显示。
  RECON_EXC_PARKED: { color: 'orange', text: '挂账' },
  // 严重度两档(§4.3)。
  RECON_EXC_SEVERITY_CRITICAL: { color: 'red', text: '严重' },
  RECON_EXC_SEVERITY_NORMAL: { color: 'default', text: '一般' },
  // 结算导入(流水文件核对)只读核对结果五态(T5,战役「对账优化」,PRD §3.8)。
  // **必须带 `STMT_` 前缀**:结算导入改只读之后,这五档与上面「充值对账」的 `RECON_` 系列
  // 是两件事(一个是逐笔勾对上传流水,一个是订单自身的到账一致性),同字面会撞。
  // 绝不出现「已入账」——只读核对不入账,那句话对这条路径永远是假的(D-414 ④)。
  STMT_MATCHED: { color: 'green', text: '已匹配' },
  STMT_AMOUNT_MISMATCH: { color: 'red', text: '金额不符' },
  STMT_AWAITING_CREDIT: { color: 'gold', text: '待到账' },
  STMT_SUSPENSE: { color: 'orange', text: '挂账' },
  STMT_DOUBLE_CLAIM: { color: 'red', text: '重复认领' },
  // 「资金监控」页 · 燃料水位四态(T29,战役「对账优化」,`payoutRetrySpec.fuelLevel` 的判定结果)。
  // **必须带 `FUEL_` 前缀**:`RED`/`GREEN` 不是通用档已有的字面量,但独立登记以防将来撞名。
  // 「核不了」不上色(default)——它不是"没问题",是"这一档现在没法回答";
  // 上红/黄/绿都会被当成明确结论,那正是 T17「对象数为 0 不许绿」同一条纪律的镜像:
  // 查不到不许伪装成任何一个确定结论。
  FUEL_RED: { color: 'red', text: '紧急' },
  FUEL_YELLOW: { color: 'gold', text: '偏低' },
  FUEL_GREEN: { color: 'green', text: '充足' },
  FUEL_UNKNOWN: { color: 'default', text: '核不了' },
  // 法币渠道对账页三个页签(逐笔复核 / 余额粗核 / 费率核对)每一轮结论的标签(T11b,战役「对账优化」)。
  // 一致 / 不一致 / 核不了**不在这里重登**,页面取上面的 `RECON_MATCHED` / `RECON_MISMATCH` / `FUEL_UNKNOWN`;
  // 这里只补登记表里还没有的四档。`RECON_RUN_` 前缀:「待判」在这里是「这一轮还有单要等下一轮才判得了」,
  // 与充值对账的 `RECON_PENDING`「待对账」不是一回事,同色不同词。
  // 余额粗核的两档是同一个结论在那张表里的说法(admin-design「标签文案跟着这一档在这张表里是什么意思走」):
  // 不一致 → 「超容差」(对方余额变化与我方应得差超过容差)· 待判 → 「合并待重判」(边界漂移推迟一天)。
  RECON_RUN_PENDING: { color: 'gold', text: '待判' },
  RECON_RUN_CIRCUIT_OPEN: { color: 'red', text: '已熔断' },
  RECON_RUN_BALANCE_OVER: { color: 'red', text: '超容差' },
  RECON_RUN_BALANCE_MERGE_PENDING: { color: 'gold', text: '合并待重判' },
  // 加密渠道对账页「地址余额与冻结」页签(D04,T9a)同一个结论在那张表里的说法:不一致 = 有地址 × 代币被发行方冻结,
  // 待判 = 有余额对不上、归为覆盖存疑(D04 四个数的含义见 `cryptoReconRunsViewSpec.D04_COUNT_HINTS`)。
  RECON_RUN_FROZEN: { color: 'red', text: '有冻结' },
  RECON_RUN_COVERAGE_DOUBT: { color: 'gold', text: '覆盖存疑' },
  // 余额调节表三态(T15 第③段,战役「对账优化」,`ReconBalanceSheet.outcome`)。**必须带 `RECON_SHEET_` 前缀**:
  // 「平 / 不平」是调节表自己的词(调节后我方 ⇔ 对方),与逐笔核对的「一致 / 不一致」不是一回事。
  // 核不了用金色:它进调度降级黄灯、要有人去补数,与那盏灯同色;不用绿、不用红 —— 查不到不许伪装成任何一个确定结论。
  RECON_SHEET_BALANCED: { color: 'green', text: '平' },
  RECON_SHEET_UNBALANCED: { color: 'red', text: '不平' },
  RECON_SHEET_UNRESOLVABLE: { color: 'gold', text: '核不了' },
  // 对账历史回补任务五态(T9c 第③段,战役「对账优化」)。**必须带 `RECON_BACKFILL_` 前缀**:通用档的「已完成 / 失败 / 已取消」
  // 恰好同词,但「排队中 / 进行中」是回补自己的词(执行器每小时推进一天),合用通用档会让「PENDING 待处理」混进来。
  // 文案与纯层 `reconBackfillSpec.BACKFILL_STATUS_LABEL` 同一份(接口回的 `statusLabel`),`test/reconBackfillPage.test.ts` 钉两边逐字一致。
  // 失败用红:任务停在那天、不会自动续跑,要有人看原因并重新发起。
  RECON_BACKFILL_QUEUED: { color: 'default', text: '排队中' },
  RECON_BACKFILL_RUNNING: { color: 'processing', text: '进行中' },
  RECON_BACKFILL_DONE: { color: 'green', text: '已完成' },
  RECON_BACKFILL_FAILED: { color: 'red', text: '失败' },
  RECON_BACKFILL_CANCELLED: { color: 'default', text: '已取消' },
  // 对账总览(T18,战役「对账优化」)维度卡片与日历格子里、各对账页没有的几档(判据在 `reconOverviewSpec.ts`)。
  // **必须带 `RECON_OVERVIEW_` 前缀**。一致 / 不一致 / 核不了 / 待判 / 熔断 / 平 / 不平照各页原词,不在这里重登。
  // 降级用金色(与调度降级黄灯同色);其余几档都**不是结论**(没跑 / 没接入 / 只有信号 / 按批次),一律灰,不许绿。
  RECON_OVERVIEW_DEGRADED: { color: 'gold', text: '降级' },
  RECON_OVERVIEW_NO_RUN: { color: 'default', text: '区间内没跑过' },
  RECON_OVERVIEW_NOT_CONNECTED: { color: 'default', text: '未接入对账' },
  RECON_OVERVIEW_PARTIAL: { color: 'default', text: '部分没跑' },
  RECON_OVERVIEW_NO_SIGNAL: { color: 'default', text: '无金额不符' },
  RECON_OVERVIEW_AMOUNT_MISMATCH: { color: 'red', text: '有金额不符' },
  RECON_OVERVIEW_BATCH: { color: 'default', text: '按批次核对' },
  RECON_OVERVIEW_NO_OBJECT: { color: 'default', text: '还没有对象' },
  // 对账数据源健康三态(T18 第②段,判据 `reconEvidenceSpec.sourceHealthVerdict`:成功率 < 90% 或 24 小时没成功 → 降级)。
  // **必须带 `RECON_SOURCE_` 前缀**。从没尝试过 = 未启用,灰,不给绿(判据原文「从没尝试过 → 未启用,不给绿」)。
  RECON_SOURCE_HEALTHY: { color: 'green', text: '健康' },
  RECON_SOURCE_DEGRADED: { color: 'gold', text: '降级' },
  RECON_SOURCE_NOT_ENABLED: { color: 'default', text: '未启用' },
  // 商户出金登记的展示状态(T10e,战役「对账优化」;`merchantWithdrawalSpec.displayStatusOf` 推导)。
  // **必须带 `MWR_` 前缀**:`PENDING` / `CONFIRMED` / `REJECTED` 通用档是「待处理 / 已确认 / 已拒绝」,
  // 这里说的是「这笔登记在等审批 / 已被批准并从余额粗核差额里扣掉 / 审批被驳回」,同字面不同义。
  // 「已驳回 / 已过期 / 已撤回 / 执行失败」不落库,由审批单状态推导;「已作废」= 同单号重新登记后旧行让位。
  MWR_PENDING: { color: 'gold', text: '待批' },
  MWR_CONFIRMED: { color: 'green', text: '已生效' },
  MWR_REJECTED: { color: 'red', text: '已驳回' },
  MWR_EXPIRED: { color: 'default', text: '已过期' },
  MWR_CANCELLED: { color: 'default', text: '已撤回' },
  MWR_FAILED: { color: 'red', text: '执行失败' },
  MWR_VOID: { color: 'default', text: '已作废' },
} as const;

export type StatusKey = keyof typeof STATUS_TAGS;

/**
 * 租户状态 → 标签键。**列表与详情页共用这一份** —— 两处各写一个三元表达式的话,
 * 改文案时必然只改一处,而两处显示不同状态词比显示英文枚举更糟。
 */
export function tenantStatusKey(status: string): string {
  return status === 'ACTIVE' ? 'TENANT_ACTIVE' : status === 'SUSPENDED' ? 'TENANT_SUSPENDED' : status;
}

/**
 * 充值订单 / 对账 / 玩家账号的状态 → 标签键。
 *
 * **每个域一个映射器,和 `tenantStatusKey` 并列** —— 调用点各写一个
 * `'DEPOSIT_' + s` 的话,拼错了不会红(`StatusTag` 认不出就原样显示英文),
 * 而那正是这次要消灭的形态。
 */
export function depositStatusKey(status: string): string {
  return `DEPOSIT_${status}`;
}
export function reconStatusKey(status: string): string {
  return `RECON_${status}`;
}
/** 商户出金登记的展示状态(`merchantWithdrawalSpec.RegistrationDisplayStatus`)→ 标签键(T10e)。 */
export function merchantWithdrawalStatusKey(status: string): string {
  return `MWR_${status}`;
}
/** 对账历史回补任务状态(`ReconBackfillJob.status`)→ 标签键。 */
export function reconBackfillStatusKey(status: string): string {
  return `RECON_BACKFILL_${status}`;
}
/** 差错单状态(`ReconException.status`)→ 标签键;不与上面充值对账那份的 `RECON_` 撞。 */
export function reconExceptionStatusKey(status: string): string {
  return `RECON_EXC_${status}`;
}
/** 差错单严重度(`ReconException.severity`)→ 标签键。 */
export function reconExceptionSeverityKey(severity: string): string {
  return `RECON_EXC_SEVERITY_${severity}`;
}
/** 余额调节表结论 → 标签键(T15 第③段)。 */
export function reconSheetOutcomeKey(outcome: string): string {
  return `RECON_SHEET_${outcome}`;
}
/** 提现出款态(`PayoutStatus`)→ 标签键。对账页「提现(按出款态)」与详情各处都走它,不裸拼字面量。 */
export function payoutStatusKey(status: string): string {
  return `PAYOUT_${status}`;
}
export function userStatusKey(status: string): string {
  return `USER_${status}`;
}
/** 六合彩注单「给人看的档」(`lotteryBetViewKey` 的产出,含冲正)→ 标签键。 */
export function lotteryBetStatusKey(viewKey: string): string {
  return `LOTTERY_${viewKey}`;
}
/** 结算导入(流水文件核对)逐行结果(`SettlementLine.outcome`)→ 标签键。 */
export function statementOutcomeKey(outcome: string): string {
  return `STMT_${outcome}`;
}
/** 燃料水位(`payoutRetrySpec.FuelLevel`,小写 'red'/'yellow'/'green'/'unknown')→ 标签键。 */
export function fuelLevelKey(level: string): string {
  return `FUEL_${level.toUpperCase()}`;
}

/**
 * 资金保护态原因 → 标签键。`null` = 没挂保护态,调用方渲染「—」占位。
 *
 * 与 `userStatusKey` 并列,理由同它:调用点各拼一次 `'FUNDS_HOLD_' + r` 的话,
 * 拼错了不会红(`StatusTag` 认不出就原样显示英文原因),而那正是要消灭的形态。
 */
export function fundsHoldStatusKey(reason: string): string {
  return `FUNDS_HOLD_${reason.toUpperCase()}`;
}

/**
 * `text`(2026-09-15,D-272):**窄口径的例外**,只在「同一个键在不同数据来源下要说不同的话,
 * 但颜色相同」时用 —— 目前唯一的调用方是注单状态的 `ROUND_DRAW`(三方局说「已结算」、自研局
 * 说「已结算 · 平局」,见 `adminRoundSpec.roundTagText`)。**不是**让页面随手改文案的口子:
 * 颜色仍然只读 `STATUS_TAGS[status].color`,没有 `def` 时 `text` 不生效(走 `fallback`)——
 * 「颜色文案出自本文件注册表」这条没有被破坏,变的只是同一个键允许有第二句登记在别处的文案。
 */
export function StatusTag({ status, fallback, text }: { status: string; fallback?: string; text?: string }) {
  const def = (STATUS_TAGS as Record<string, { color: string; text: string }>)[status];
  if (!def) return <Tag>{fallback ?? status}</Tag>;
  return <Tag color={def.color}>{text ?? def.text}</Tag>;
}

// ── 共享单元格格式化 ──────────────────────────────────────────────────────
// 各页各写一份 usd() 是口径漂移的种子;金额一律右对齐 + 等宽字。

// 金额格式同样**只有一份来源**,三个字符串外壳(表单值 / 句子 / 大字号看板)定义在 `usdFormat.ts`,
// 这里原样再导出,页面照旧从 `@/components/admin` 取。拆出去是为了让只要格式函数的地方
// (如六合彩热力格)不必连带加载本文件拽着的 ProComponents(2026-09-14)。**别搬回来**。
import { fmtUsd } from './usdFormat';
export { centsToAmount, fmtUsd, fmtUsdWhole } from './usdFormat';
export { MoneyAmountInput } from './MoneyAmountInput';

export function usdCell(cents: string | number | bigint | null | undefined): ReactNode {
  if (cents === null || cents === undefined) return <Text type="secondary">—</Text>;
  return (
    <span style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontVariantNumeric: 'tabular-nums', display: 'block', textAlign: 'right' }}>
      {fmtUsd(cents)}
    </span>
  );
}

// 时间格式**只有这一份来源**。`timeCell` 是它的单元格外壳,`fmt*` 是它的字符串外壳 ——
// 需要把时间拼进句子(Tooltip 文案、Descriptions、区间说明)时用后者,不要再写
// `toLocaleString('zh-CN')`:那会得到「2026/7/31 17:05:03」这种和表格里对不上的另一种写法
// (2026-07-31 守卫一次抓出 7 处,连样板间自己都在自写)。
const pad2 = (x: number) => String(x).padStart(2, '0');

function parse(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = typeof v === 'string' ? new Date(v) : v;
  return Number.isNaN(d.getTime()) ? null : d;
}

// ── 时区(2026-08-12,ADR-42 批四)────────────────────────────────────────────
// 这一族原来读的是 **Node 进程本地时区**,于是**全后台 43 个页面**显示的都是服务器时间,
// 而概览页页头写着「按租户时区 UTC+X 归日」—— 同一页上两个时刻不是一个钟。
// 今天服务器 = 租户 = UTC+8 所以看不出来;换机器或接非 UTC+8 租户后运营会直接看到矛盾。
//
// **注入方式**:`AdminProviders` 从服务端拿到租户偏移放进 context,页面用 `useAdminTime()`
// 取一组已经绑好时区的格式化函数。为什么不是给每个函数加参数:那样「忘了传」会静默
// 回落到某个默认值,而默认值恰好与今天的真值相同 —— 看不出来。
/**
 * 底部批量操作栏(2026-08-28)。
 *
 * ── 这块形态改过三版,按时间读 ────────────────────────────────────────────
 *  ① 常驻 + 置灰,**平铺在筛选行右侧** —— 9 个控件全灰占掉一整行黄金位置;
 *  ② 选中才出现的浮出条 —— 干净了,但没选中时页面上没有任何「可以批量操作」的提示,
 *     而且第一次勾选时条会凭空出现;
 *  ③ **现在这版:常驻浮出条,没选中时整条变灰**(用户拍板)。
 *     它同时拿到两边的好处:sticky 不挤压表格,所以常驻的代价只是内容列底部一条;
 *     而常驻意味着入口一直在,勾选时只换配色、不改布局,没有任何跳动。
 *
 * ⚠️ 灰态下**每个控件都要真 `disabled`**,不许只靠 `opacity` / `pointer-events` 做视觉禁用 ——
 * 那两样只挡鼠标,键盘 Tab 仍能聚焦并触发(遮罩卡那次已经吃过同一个坑)。
 *
 * 2026-08-29 从 `admin/games/GamesClient.tsx` 提到这里:平台的「游戏授权」页也要一条,
 * 而这块的形态已经改过三版 —— 各写一份的话下一次改版只会改到其中一处,
 * 两页的批量条从此长得不一样(而两处代码单看都对)。
 *
 * ⚠️ **2026-09-24(T4)勘误**:文案「勾选游戏后可批量操作」「已选 N 款」当初是从游戏授权页
 * 原样搬来的,`subject`/`noun` 从未参数化 —— 差错台接这个组件时才在实机截图里看见「勾选游戏」
 * 四个字。加 `subject`/`noun` 两个可选 prop,默认值原样保留(游戏两页零改动、零行为差异),
 * 新消费方按自己的名词传值。
 */
export function BulkBar({ count, offPage, onClear, children, subject = '游戏', noun = '款' }: {
  count: number;
  /** 选中项里有多少不在当前页 —— 跨页勾选时这个数比一句静态提示有用得多。 */
  offPage: number;
  onClear: () => void;
  children: React.ReactNode;
  /** 提示语里「勾选 X 后可批量操作」的 X,默认「游戏」(向后兼容既有两个消费方)。 */
  subject?: string;
  /** 计数单位「已选 N _」「其中 N _在其他页」,默认「款」(向后兼容既有两个消费方)。 */
  noun?: string;
}) {
  const active = count > 0;
  return (
    <div style={{ position: 'sticky', bottom: 0, zIndex: 20, marginTop: 12 }}>
      <div style={{
        display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12,
        padding: '12px 16px', borderRadius: 10,
        // 深色 = 「你正处在选择态」。底色与左侧菜单栏**同一个值**(antd 深色 Sider 的 #001529)、
        // 左边一道后台主色竖条 —— 两者都取自外壳自己的调子,不是随便找的黑。
        // 灰态用与页面底色同族的浅灰,读起来是「待命」而不是「出故障」。
        background: active ? '#001529' : '#f2f1f6',
        borderLeft: `4px solid ${active ? ADMIN_PRIMARY : '#dcdae4'}`,
        boxShadow: active ? '0 -6px 24px rgba(0,0,0,.22)' : '0 -2px 10px rgba(0,0,0,.05)',
        transition: 'background .18s, border-color .18s, box-shadow .18s',
      }}>
        {/* 深底上**必须显式给颜色**:antd 的 Text 默认取浅色主题的深灰,
            放在深底上几乎看不见,而 typecheck 与单测都不会红。 */}
        <Text strong style={{ color: active ? '#fff' : '#8b87a0', fontSize: 15 }}>
          {active ? `已选 ${count} ${noun}` : `勾选${subject}后可批量操作`}
        </Text>
        {active && offPage > 0 && (
          <Text style={{ color: 'rgba(255,255,255,.65)', fontSize: 12 }}>其中 {offPage} {noun}在其他页</Text>
        )}
        {children}
        <Button
          type="link" size="small" disabled={!active}
          style={{ marginLeft: 'auto', color: active ? 'rgba(255,255,255,.75)' : undefined }}
          onClick={onClear}
        >
          清空选择
        </Button>
      </div>
    </div>
  );
}

/**
 * 「二级分类」列的一格(2026-08-28,第二版)。
 *
 * ── 显示这款游戏**实际的二级归属**,两种来源合成一列(用户拍板)────────────
 *   有手工指派 → 显示自建二级;
 *   没有       → 回落到它所属的厂商。
 *
 * 第一版只画自建那一种,于是这一列对 2341 款 EliteHubz 游戏永远是「—」——
 * 而厂商就在左边两列外(「来源 / 厂商」),读起来是「二级分类没有值」而不是
 * 「这一列不管厂商」。用户连着两次在这上面卡住,是设计在跟心智模型打架。
 *
 * ⚠️ 优先级与资金那五层**完全一致**(自建二级 > 厂商):手工指派是有人明确做过的决定,
 * 自动推导不是。两处顺序若不一致,同一款游戏会在列里显示 A、按 B 计费。
 *
 * ⚠️ **已提升为一级的供应商不回落**(cryptogame → 加密指数):它的一级和厂商是同一个词,
 * 显示出来就是「加密指数 / 加密指数」,看着像重复渲染。
 *
 * ⚠️ **只列名字,不加任何标识**(2026-08-29 用户拍板):不写「手工 / 自动」,
 * 也不写「平台」。这一列回答的是「它归在哪个二级下」,不是「这个值是谁定的、改不改得动」——
 * 三个小标签挤在名字旁边,一眼扫过去像三个并列的值。
 *
 * 2026-08-29 从 `admin/games/GamesClient.tsx` 提到这里:平台的「游戏授权」页也要这一列。
 * **三处必须共用同一个** —— 上面这些取舍(自建优先、已提升的不回落、已删除的不吞成「—」、
 * 不加标识)每一条都是撞出来的,各写一份的话下一次只会改到其中一处。
 */
export function SubCatCell({ subId, subCats, kind, provider }: {
  subId?: string;
  subCats: Array<{ id: string; label: string; tenantId: string | null }>;
  kind?: 'inhouse' | 'provider';
  /** 厂商 key(`CatalogGame.provider` = vendorCode ?? provider)。 */
  provider?: string;
}) {
  const hit = subId ? subCats.find((x) => x.id === subId) : undefined;
  // 指到一个已被删除的二级:**不许吞成「—」** —— 那会和「没指派」长得一模一样,
  // 而前者是要人去处理的。
  if (subId && !hit) return <Text type="secondary" style={{ fontSize: 11 }}>已删除的二级</Text>;
  if (hit) return <Tag style={{ marginInlineEnd: 0 }}>{hit.label}</Tag>;
  if (kind !== 'provider' || !provider || PROMOTED_VENDORS.has(provider)) {
    return <Text type="secondary">—</Text>;
  }
  return <Tag style={{ marginInlineEnd: 0 }}>{providerLabel(provider)}</Tag>;
}

export { AdminTimeProvider, useAdminTime } from './adminTime';
// 资金列表的服务端分页 + 日期区间(2026-08-30)。三个列表共用一份。
export { AdminTable, type AdminTableProps } from './AdminTable';
export { AdminQueryFilter } from './AdminQueryFilter';
export { RefreshButton } from './RefreshButton';
export { useServerPage, serverPagination, applyPageParams, pageBeyondEnd, SERVER_PAGE_INIT, type ServerPageState } from './serverPage';
// 配置保存的结果提示(T13b):放松了管控的那几项会被转审批,页面得说清楚并回读服务端的值。
export { notifyTenantSave, notifyTenantSaveError } from './tenantSaveNotice';


// 动钱 / 不可逆动作的二次确认(关键数字回显 + 原因必填 + 置灰说得出为什么),三处共用(T19)。
export { ReasonConfirmModal } from './ReasonConfirmModal';
export { AdminBlockErrorBoundary } from './ErrorBoundary';

// 对账共用展示原语(T17):快照读数(完整日期+相对时间+过期标黄)、三态标签(对象数为 0 不许绿)。
export { SnapshotAt } from './SnapshotAt';
export { AuditTag } from './AuditTag';
