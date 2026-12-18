import 'server-only';
import type { BudgetMode } from './rewardBudget';

// 机制级预算档位的**单一事实源**(T5)。
//
// 为什么要这张表:scopeKey 此前是 4 个调用点上的裸字符串字面量
// (checkin.ts / referrals.ts ×2 / vipRewards.ts)。拼错一个字母的后果不是报错,而是
// **静默创建一条全新的、无限额的预算行** —— 运营在后台配的额度挂在 'mech:checkin' 上,
// 发放却记在 'mech:chekin' 上,护栏形同虚设且没有任何信号。与已退役的 rewardsV2 开关对未知子系统名
// 那个坑同一形状,那边已经用白名单 + console.warn 堵住,这边用类型堵。
//
// 同时它也是后台配置面的数据源:scopeKey 由代码定义,运营**不能自创**,
// 所以配置面渲染的是这张固定表,而不是一个自由文本框(误配维度)。

export interface RewardScope {
  key: string;
  /** 后台展示名 */
  label: string;
  /** 该机制的默认检查强度。**不是可配项** —— 见下方每条的理由。 */
  mode: BudgetMode;
  /** 给运营看的一句话:这笔预算管的是什么、耗尽会发生什么。 */
  hint: string;
}

export const REWARD_SCOPES = [
  {
    key: 'mech:checkin',
    label: '签到奖励',
    // 每日高频、单笔 $1–8。strict 会让全租户压在同一预算行上串行。
    mode: 'soft',
    hint: '每日签到发放的累计上限。耗尽后当日起停发签到奖励,玩家侧提示"今日已签到"以外的错误。',
  },
  {
    key: 'mech:referral',
    label: '推广返佣计提',
    // 每局结算都跑,同上。
    mode: 'soft',
    hint: '多级返佣计提的累计上限。耗尽后当轮整条链回滚(不入账、不留记录),下注本身不受影响。',
  },
  {
    key: 'mech:referral_milestone',
    label: '推广里程碑奖励',
    // 低频(被推荐人首充才触发)、单笔较大 → strict 值得。
    mode: 'strict',
    hint: '推广里程碑奖励的累计上限。低频大额,采用严格模式:实测零超发。',
  },
  {
    key: 'mech:vip',
    label: 'VIP 礼金(四件套)',
    // 周/月礼金是逐用户顺序批处理,本就串行;金额由运营配置 × 全站用户,硬顶最该生效。
    mode: 'strict',
    hint: '升级礼金 / 周礼金 / 月礼金 / 生日礼金的累计上限。严格模式:实测零超发。',
  },
  {
    key: 'mech:admin_adjust',
    label: '后台调整余额',
    // 低频、由人发起,strict 的锁开销无所谓;但**它不是本机制的主护栏** —— 见 hint。
    mode: 'strict',
    hint: '后台「调整用户余额」加钱的累计额度。注意:不配额度时本档不拦截(scope 预算的既有语义),真正防手滑的是「单笔调额上限」(「资金限额」页,不配用平台默认)。本档主要用于观测本租户后台调出去多少钱。',
  },
] as const satisfies readonly RewardScope[];

export type RewardScopeKey = (typeof REWARD_SCOPES)[number]['key'];

const BY_KEY = new Map(REWARD_SCOPES.map((s) => [s.key, s]));

/** 构造一个受类型约束的 scope 预算引用。**调用点一律走它,不要手写字面量。**
 *  mode 由本表决定而非调用点传入 —— 护栏强度是机制属性,不该散落在调用处
 *  (soft/strict 的差别是正确性,不是性能偏好;实测 soft 在突发并发下近乎不设防)。 */
export function scopeBudget(key: RewardScopeKey): { kind: 'scope'; scopeKey: RewardScopeKey; mode: BudgetMode } {
  return { kind: 'scope', scopeKey: key, mode: BY_KEY.get(key)!.mode };
}

/** 预算是"累计毛发放额"(只增不减,没收/过期不回冲)—— 后台文案必须写明,
 *  免得运营按"当前净敞口"理解。语义定义见 rewardBudget.ts 文件头。
 *  **纯文本,不要写 markdown**:它经 API 原样进 antd `<Text>` 渲染,`**` 会以字面量显示
 *  (浏览器验收实测到过)。要强调就改用标点或拆句,别指望有 markdown 渲染器。 */
export const BUDGET_SEMANTICS = '预算按「累计毛发放额」计,只增不减;奖金被没收或过期不会退回额度。';
