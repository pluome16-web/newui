import { formatUsdCents } from './money';

// 后台「奖励」分块的**判定与展示口径**(纯层:无 IO、无 server-only,所以能真跑单测)。
//
// 这一块回答的是客服每天被问的那三句话:「我的返水为什么是这个数」「月礼金怎么没到」
// 「我连签几天了」。它的数**全部来自玩家自己看的那三个读函数**(见 adminPlayerRewards.ts),
// 后台一个都不重算 —— 后台照谓词再拼一遍的形态是「后台写着 4 款、玩家页空着」,
// 而两边代码单看都对(2026-08-16 实撞,规范在 admin-design.md)。
//
// 本文件里只有两类东西:
//   ① **空态说的是哪一步没做** —— 裸「暂无数据」是被点名的反模式:运营看到它不知道
//      该去翻开关还是去看有效投注,而这两件事去的是完全不同的页面;
//   ② **展示格式** —— 与玩家端同一份实现(`(promo)/vip/shared.tsx` 从这里再导出),
//      各写一遍的形态就是「同一个数在两个页面上长得不一样」(2026-08-30 美元五种写法)。

/** 空态说明:`step` 给运营看的下一步落点,`text` 是完整那句话。 */
export interface EmptyReason {
  /** 该去哪儿:`switch` = 翻开关 · `config` = 配参数 · `player` = 看这个玩家自己的行为。 */
  step: 'switch' | 'config' | 'player';
  text: string;
}

/**
 * 返水为什么是空的。**判定顺序承重**:开关排在「配没配费率」之前,
 * 否则会把「开关关着」说成「没配费率」,运营跑去翻错的页面(admin-design 那条口径 ③)。
 *
 * ⚠️ 只在**累计计提为 0** 时才叫空态。开关关闭 ≠ 没有返水:它只停新计提,
 * 已挣到的照常显示、玩家也照领(2026-09-04 审计 #4,见 /api/vip/rebate/claim 文件头)。
 *
 * ⚠️ **看的是返水自己的开关,不是 VIP 总开关**(勘误 2026-09-07,战役 T07)。
 * 原来这一档写的是「这个租户的 VIP 是关着的,返水从来不会计提」——PRD D-1 把两个开关
 * 拆开之后那句话就成了假的:VIP 关着的租户返水照常计提。客服照它去翻 VIP 开关,
 * 会发现开关本来就该关着,而返水为什么没有仍然没人答得上来。
 */
export function rebateEmptyReason(a: { totalCents: bigint; accrualStopped: boolean; rateRowCount: number }): EmptyReason | null {
  if (a.totalCents !== 0n) return null;
  if (a.accrualStopped) {
    return { step: 'switch', text: '这个租户的返水开关是关着的,不会产生新的计提 —— 要发返水,先去「游戏管理 · 返水规则」把返水打开。' };
  }
  if (a.rateRowCount === 0) {
    return { step: 'config', text: '返水开着,但一行场馆都没有(或全被禁用了)—— 去「游戏管理 · 场馆」建行、再到「返水规则」给每一行填费率,之后的有效投注才会计提。' };
  }
  return { step: 'player', text: '费率配好了,是这个玩家还没产生过计提 —— 去看他的下注与有效投注记录,没有有效投注就没有返水。' };
}

/** 签到为什么是空的。签到**没有租户开关**(只有奖励档位可配),所以空态只有一种原因。 */
export function checkinEmptyReason(a: { streak: number }): EmptyReason | null {
  if (a.streak > 0) return null;
  return { step: 'player', text: '这个玩家一次都没签到过 —— 签到不需要运营开开关,是他自己没点。奖励档位在「VIP 配置 · 签到」。' };
}

/**
 * VIP 整块关掉时说清连带停了什么 —— 只说「未开启」运营看不出它牵连着等级与周/月礼金。
 *
 * ⚠️ **勘误(2026-09-07,战役 T07)**:原文写「等级、周/月礼金、**返水计提**全都停着」。
 * PRD D-1 之后返水有了自己的开关,VIP 关着时返水照常计提 —— 那句话会让客服对玩家说
 * 「本站没开 VIP 所以没有返水」,而他的返水正在往上涨。返水的空态说明在
 * `rebateEmptyReason`,那里读的是返水自己的开关。
 */
export function vipDisabledReason(): EmptyReason {
  return { step: 'switch', text: '这个租户没开 VIP —— 等级、经验、升级礼金与周/月礼金全都停着(返水不受影响,它有自己的开关)。去「VIP 配置」打开开关。' };
}

/** bps → 百分比(`30` → `0.3%`)。玩家端返水比例表用的就是这一份。 */
export const rateBpsPct = (bps: number): string => (bps / 100).toFixed(2).replace(/\.00$/, '') + '%';

/** 经验值展示:单位是**加权有效投注美元**,喂的是分。玩家端 VIP 中心用的就是这一份。 */
export const xpDisplay = (cents: bigint | string): string =>
  Math.floor(Number(BigInt(cents)) / 100).toLocaleString();

/** 星期中文名(下标 = `weeklyStipendDay - 1`,配置里是 1–7)。玩家端与后台共用一份。 */
export const WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日'];

// ── 礼金发放流水的展示口径(2026-09-05,T14)────────────────────────────────
// 数据本身由 `vipRewardHistory` 出(只有一份);下面是**说法**,同样只有一份 ——
// 玩家 VIP 中心「礼金记录」与后台 360 抽屉「已发放礼金」念的必须是同一句话。

/**
 * 一次取多少条流水。**放在纯层**是因为后台抽屉(客户端组件)要把这个数说出来
 *(「最近 90 条」),而取数那个模块带 `server-only`,引它会把 server-only 拖进客户端包
 * —— `clientBundleSafety` 会红,而那道守卫是一次生产停机换来的。
 */
export const VIP_REWARD_HISTORY_MAX = 90;

/**
 * 礼金类型 → 中文名。**全站唯一的一份**:玩家端 `(promo)/vip/shared.tsx` 再导出,
 * 站内信标题(`vipRewards.ts`)与租户报表(`tenantReports.ts`)也从这里取 ——
 * 2026-09-05 改名「俸禄 → 礼金」时那两处各自维护着一份,改名必漂一边,所以收成一处。
 * 内部标识符(WEEKLY / MONTHLY)不改:幂等键与已发放记录挂着它们。
 */
export const REWARD_LABEL: Record<string, string> = { LEVEL_UP: '升级礼金', WEEKLY: '周礼金', MONTHLY: '月礼金', BIRTHDAY: '生日礼金' };

// ── 周/月礼金的门槛说法(2026-09-05 双门槛)──────────────────────────────────
// 判定在 `vipStipendSpec.stipendGate`;这里只是**怎么说**,玩家 VIP 页与后台 360 抽屉念同一句。
// 两端喂的都是 JSON 过来的字符串分。

/**
 * 「经验满 200 或 充值满 $100.00」这一句(周期由上下文说明:玩家页规则行 / 360 抽屉那句都写着「上周期」)。
 * 门槛 0 = 那条不启用,不写进句子;两条都 0 → 「不发放」(与 `stipendGate` 恒不发同义)。
 * 经验用 `xpDisplay`(加权有效投注美元、去分),充值用 `formatUsdCents` —— 与两端其余数字同一写法。
 */
export function stipendGateText(g: { xpThresholdCents: bigint | string; depositCents: bigint | string }): string {
  const parts = stipendGateParts(g);
  return parts.length === 0 ? '不发放' : parts.join(GATE_JOIN);
}

/** 两个条件之间的连接词。**只有一处** —— 句子形态与表格里逐块换行的那个形态共用它。 */
export const GATE_JOIN = ' 或 ';

/**
 * 门槛的**逐条**说法(启用了几条就返回几条,都没启用返回空数组)。
 *
 * 表格那一侧要按条件整块折行 —— 「经验满 200」不许在中间断开,断点只许落在「或」上 ——
 * 所以它拿的是这份数组、逐条包一个不换行的行内块;句子那一侧(360 抽屉)拿 `stipendGateText`。
 * **两个形态由同一份数组派生**,各拼一遍的形态是同一个门槛在两个页面上说法不一样。
 */
export function stipendGateParts(g: { xpThresholdCents: bigint | string; depositCents: bigint | string }): string[] {
  const xp = BigInt(g.xpThresholdCents);
  const dep = BigInt(g.depositCents);
  const parts: string[] = [];
  if (xp > 0n) parts.push(`经验满 ${xpDisplay(xp)}`);
  if (dep > 0n) parts.push(`充值满 ${formatUsdCents(dep)}`);
  return parts;
}

// ── 玩家 VIP 中心「福利总览」的行清单(2026-09-05,租户开关落地)──────────────
//
// **为什么是清单而不是在页面里写死八行**:同一份清单有**两个落点** ——
// 「福利总览」那张表,和等级卡下面那四个小卡片(它们是这份清单的一个子集)。
// 各写一遍的形态是「表里把周礼金藏了、小卡片还挂着一个 $0.00 的周礼金」,
// 而两处代码单看都对(2026-09-05 用户实机指出「关掉之后玩家端不该再看到」)。
// 收进一份之后,关一个开关两处同时消失,第三个落点也不可能再忘。

/** 一档的可展示字段(两端都是 JSON 过来的字符串分;单测直接喂 bigint 也认)。 */
export interface VipBenefitTier {
  xpThresholdCents: string | bigint;
  levelUpCents: string | bigint;
  weeklyCents: string | bigint;
  monthlyCents: string | bigint;
  birthdayCents: string | bigint;
  weeklyXpThresholdCents: string | bigint;
  weeklyDepositCents: string | bigint;
  monthlyXpThresholdCents: string | bigint;
  monthlyDepositCents: string | bigint;
  dailyRebateCapCents: string | bigint;
}

export interface VipBenefitRow {
  /** 稳定标识(= 字段名或 `weeklyGate`/`monthlyGate`),小卡片按它挑子集、React 按它做 key。 */
  key: string;
  label: string;
  value: (t: VipBenefitTier) => string;
  /**
   * 长文案行**逐条**给一份,表格据此**允许换行、但只在条件之间折**(2026-09-06 PO 指出:
   * 门槛那一行不换行时把整张表撑得很宽)。其余行不给 `parts`,保持一行不换。
   * 不变式:`parts` 非空时 `parts.join(GATE_JOIN) === value`,空时 `value` 是「不发放」——
   * 两个形态由同一份数组派生,`test/vipStipendGate.test.ts` 钉住它们不许漂。
   */
  parts?: (t: VipBenefitTier) => string[];
}

/**
 * 按租户开关算出「玩家该看到哪几行」。
 *
 * **关掉周礼金 = 那一档在玩家端整个消失**(金额行 + 门槛行 + 小卡片),不是显示成
 * $0.00 或者标一句「已暂停」——玩家看不懂一个挂在那里却永远不发的档位。
 * ⚠️ **已经发出去的那几笔照样在「礼金记录」里**:开关只停新发放,不没收已发的
 * (与 VIP 总开关那条同源,见 `vipGrantsEmptyReason`)。
 * ⚠️ **后台 360 抽屉不适用本函数**:客服要回答「我的周礼金怎么没了」,
 * 藏起来他就答不出;那一侧照旧两档都显示,并写明「本站已暂停」。
 */
export function vipBenefitRows(sw: { weeklyEnabled: boolean; monthlyEnabled: boolean }): VipBenefitRow[] {
  const rows: VipBenefitRow[] = [
    { key: 'xpThresholdCents', label: '所需经验', value: (t) => xpDisplay(t.xpThresholdCents) },
    { key: 'levelUpCents', label: '升级礼金', value: (t) => formatUsdCents(t.levelUpCents) },
  ];
  if (sw.weeklyEnabled) {
    rows.push({ key: 'weeklyCents', label: '周礼金', value: (t) => formatUsdCents(t.weeklyCents) });
    rows.push({
      key: 'weeklyGate', label: '周礼金门槛',
      value: (t) => stipendGateText({ xpThresholdCents: t.weeklyXpThresholdCents, depositCents: t.weeklyDepositCents }),
      parts: (t) => stipendGateParts({ xpThresholdCents: t.weeklyXpThresholdCents, depositCents: t.weeklyDepositCents }),
    });
  }
  if (sw.monthlyEnabled) {
    rows.push({ key: 'monthlyCents', label: '月礼金', value: (t) => formatUsdCents(t.monthlyCents) });
    rows.push({
      key: 'monthlyGate', label: '月礼金门槛',
      value: (t) => stipendGateText({ xpThresholdCents: t.monthlyXpThresholdCents, depositCents: t.monthlyDepositCents }),
      parts: (t) => stipendGateParts({ xpThresholdCents: t.monthlyXpThresholdCents, depositCents: t.monthlyDepositCents }),
    });
  }
  rows.push({ key: 'birthdayCents', label: '生日礼金', value: (t) => formatUsdCents(t.birthdayCents) });
  rows.push({ key: 'dailyRebateCapCents', label: '日返水上限', value: (t) => formatUsdCents(t.dailyRebateCapCents) });
  return rows;
}

/** 等级卡下面那排小卡片 = 上面那份清单的子集。**按 key 挑,不另列一份**。 */
export const VIP_HEADLINE_KEYS = ['levelUpCents', 'weeklyCents', 'birthdayCents', 'dailyRebateCapCents'];

/**
 * 规则说明里「周/月礼金」那一条。两档都关 → **返回 null,整条不渲染**
 * (关掉的东西不许还在规则里被提起,否则玩家照着去找一个页面上没有的档位)。
 */
export function stipendRuleLine(a: {
  weeklyEnabled: boolean; monthlyEnabled: boolean; weeklyStipendDay: number; monthlyStipendDay: number;
}): { label: string; text: string } | null {
  const gate = '上周期经验或到账充值满足任一门槛即发(门槛见上表,未达标不发放)。';
  const wk = `每周${WEEKDAY_CN[a.weeklyStipendDay - 1] ?? '一'}结算上周期`;
  const mo = `每月 ${a.monthlyStipendDay} 日结算上周期`;
  if (a.weeklyEnabled && a.monthlyEnabled) {
    return { label: '周/月礼金', text: `周礼金${wk},月礼金${mo};${gate}` };
  }
  if (a.weeklyEnabled) return { label: '周礼金', text: `${wk};${gate}` };
  if (a.monthlyEnabled) return { label: '月礼金', text: `${mo};${gate}` };
  return null;
}

/**
 * 礼金状态 → 展示文案。**颜色各端自理**(玩家端 `--au-*` 令牌 / 后台 antd Tag),
 * 但文案只有这一份 —— 客服照着后台念的那句话必须和玩家页上的一字不差。
 *
 * ⚠️ 进度那两个数收的是**字符串**(两端都是 JSON 过来的),所以 `"0"` 是真值、进度会显示成
 * `$0.00/$136.00`;换成 bigint 的话 `0n` 是假值,同一笔记录会突然不显示进度。
 * 想改成收 bigint 之前先想清楚这一条。
 */
export function rewardStatusText(r: { status: string; progressCents: string | null; requiredCents: string | null }): string {
  switch (r.status) {
    case 'DIRECT': return '已入余额';
    case 'COMPLETED': return '已转可提现';
    case 'EXPIRED': return '已过期作废';
    case 'CANCELLED': return '已取消';
    default: { // ACTIVE
      const prog = r.progressCents && r.requiredCents ? ` ${formatUsdCents(r.progressCents)}/${formatUsdCents(r.requiredCents)}` : '';
      return `打码中${prog}`;
    }
  }
}

/**
 * 礼金流水为什么是空的 —— 客服看到空白时最想知道的就是「是没发,还是压根发不出来」。
 *
 * **判定顺序承重**(与返水那条同一个道理):开关排在「这一档有没有礼金」之前,
 * 否则会把「租户没开 VIP」说成「没到档」,客服跑去让玩家再充点钱升级,而其实开关是关的。
 *
 * ⚠️ **有流水就不是空态,哪怕 VIP 此刻是关着的** —— 关开关只停新发放,不没收已发的
 *(与审计 #4 返水那条同源)。所以 `rowCount > 0` 排在最前面。
 */
export function vipGrantsEmptyReason(a: { rowCount: number; vipEnabled: boolean; tierGiftTotalCents: bigint }): EmptyReason | null {
  if (a.rowCount > 0) return null;
  if (!a.vipEnabled) {
    return { step: 'switch', text: '这个租户的 VIP 是关着的,礼金从来不会发放 —— 要发周/月礼金、升级礼金,先去「VIP 配置」打开 VIP。' };
  }
  if (a.tierGiftTotalCents === 0n) {
    return { step: 'config', text: '他当前这一档的四种礼金金额都是 $0 —— 要么他还没升到有礼金的档,要么这一档在「VIP 配置 · 等级」里就没配礼金。' };
  }
  return { step: 'player', text: '这一档配了礼金,但他一笔都没拿到过 —— 最常见的原因是上周期的经验与充值两个门槛都没达到(见上面那一行,满足任一即发;租户也可能把周/月礼金关了);生日礼金还要提前设置生日。' };
}
