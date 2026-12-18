// 新收款地址冷静期的**纯判定层**(2026-09-20,T53;PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.1)。
// **无 IO、无 `server-only`**,所以提现闸、地址簿列表接口、单测都引得动同一份口径。
//
// ── 为什么口径要抽出来 ────────────────────────────────────────────────────
// 「这个地址现在能不能提」这个判断会在**三处**被问到:提现闸(拒不拒)、
// 地址簿列表(那一行画不画「冷静期中」)、拒绝话术(说哪个时刻开放)。
// 各写一遍的形态是静默的:地址簿说「已可用」而提现被拒,两处代码单看都对
// (与密码重置冷静期 `passwordResetSpec` 同一个理由,做法也照它)。
//
// ── 这一版与旧版(白名单里那段)有三处不同,别按旧的读 ──────────────────
// ① **与白名单脱钩**:白名单关着时同样生效,所以这里**不收** `whitelistOnly`;
// ② **起点不是「绑定时刻」,是「第一次提到它那一刻」**:没在地址簿里的新地址
//    由提现闸先写一行再拒(`action: 'record'`),那一行的 `createdAt` 就是起点;
// ③ **已认可的地址直接放行** —— 判据是「在未失败 / 未取消 / 未驳回的提现里用过」,
//    不是「绑定得够久」。删了再加回来仍然算认可(取数在 `withdrawalAddresses.ts`)。

import { formatTenantMoment } from './tenantTime';

/** 自动记入地址簿那一行的备注。玩家在地址簿里看到的就是它 —— 改文案要同改知识库。 */
export const AUTO_RECORDED_ADDRESS_LABEL = '首次提现自动记入';

/**
 * 这一行的 `label` 是不是那句自动记入产生的**固定文案**,而不是玩家自己起的名字
 * (T2 走查 #28②)。**组件只调这一个函数判断要不要把 `label` 当"名字"显示** ——
 * 地址簿列表与提现页选择按钮各判一次的形态是「地址簿藏起来了,选择按钮又显示了一遍」。
 */
export function isAutoRecordedLabel(label: string | null | undefined): boolean {
  return label === AUTO_RECORDED_ADDRESS_LABEL;
}

/**
 * 写地址簿那一步失败时的拒绝话术。**fail-closed**:承接「第一次提到它的时刻」的那一行
 * 写不进去,就不能放行 —— 放行等于让冷静期在这条路径上凭空消失,而且零信号。
 * 不指方位(FP-04),不写 markdown 记号。
 */
export const ADDRESS_RECORD_FAILED_MESSAGE = '暂时无法处理这个收款地址,请稍后重试,或联系在线客服。';

/** `allow` = 放行;`record` = 地址簿里没有这一行,先写一行再拒;`block` = 有行但没到开放时刻。 */
export type AddressCooldownAction = 'allow' | 'record' | 'block';

export interface AddressCooldownVerdict {
  action: AddressCooldownAction;
  /**
   * 开放时刻。`allow` 时为 null。
   * `record` 时是按「现在就写这一行」算出来的**预估值** —— 服务层写完必须拿那一行
   * 真实的 `createdAt` 重算一次(并发时行可能是别人刚写的,时刻会差几毫秒)。
   */
  openAt: Date | null;
}

/** 冷静期开放时刻 = 地址簿那一行的 `createdAt` + N 小时。**全站只有这一条算法。** */
export function addressOpenAt(createdAt: Date, cooldownHours: number): Date {
  return new Date(createdAt.getTime() + cooldownHours * 3_600_000);
}

/**
 * 地址在「已认可 / 未认可」两种键里的统一写法。
 *
 * EVM 比较**不分大小写**:库里存的是 checksum 形态,而同一个地址的两种写法是同一个地址。
 * TRON base58 大小写有意义,精确比。
 */
export function addressKey(family: string, address: string): string {
  const a = (address ?? '').trim();
  return `${family}|${family === 'EVM' ? a.toLowerCase() : a}`;
}

/**
 * 这一笔提现的收款地址,现在能不能提。
 *
 * **`now` 由调用方传** —— 判据不许锚在「此刻」上,否则单测喂不了边界
 * (纪律:同一份输入在明天跑,结果会变吗)。
 */
export function addressCooldownVerdict(args: {
  /** 租户配的小时数。`<= 0` / 非有限数 = 关闭。 */
  cooldownHours: number;
  /** 该 (family, address) 是否已在未失败 / 未取消 / 未驳回的提现里用过。 */
  acknowledged: boolean;
  /** 地址簿里该行的 `createdAt`;没有这一行传 null。 */
  bookCreatedAt: Date | null;
  now: Date;
}): AddressCooldownVerdict {
  const allow: AddressCooldownVerdict = { action: 'allow', openAt: null };
  // 0 或负数 = 关闭。**负数也当关闭**:配置面拦得住,但一个负数走到这里会让 openAt
  // 落在过去、永远放行 —— 与关闭同义,不如显式写出来(与 `cooldownVerdict` 同一写法)。
  if (!Number.isFinite(args.cooldownHours) || args.cooldownHours <= 0) return allow;
  if (args.acknowledged) return allow;
  if (!args.bookCreatedAt) {
    return { action: 'record', openAt: addressOpenAt(args.now, args.cooldownHours) };
  }
  const openAt = addressOpenAt(args.bookCreatedAt, args.cooldownHours);
  // 到点即放行(`>=`),与密码重置冷静期的 `remainingMs <= 0` 同一档。
  if (args.now.getTime() >= openAt.getTime()) return allow;
  return { action: 'block', openAt };
}

export interface AddressCoolingState {
  /** 这一行仍在冷静期内(未认可且没到开放时刻)。 */
  cooling: boolean;
  /** 开放时刻;不在冷静期为 null。 */
  openAt: Date | null;
}

/**
 * 地址簿某一行的冷静期状态。**与提现闸同一个判定** —— 这里只是把它翻译成「画不画标记」。
 *
 * 覆盖**所有**仍在冷静期内的行:自动记入的,以及玩家手动绑定的新地址
 * (冷静期已与白名单脱钩,手动绑的同样要等)。
 */
export function addressCoolingState(args: {
  cooldownHours: number;
  acknowledged: boolean;
  createdAt: Date;
  now: Date;
}): AddressCoolingState {
  const v = addressCooldownVerdict({
    cooldownHours: args.cooldownHours,
    acknowledged: args.acknowledged,
    bookCreatedAt: args.createdAt,
    now: args.now,
  });
  return v.action === 'block' ? { cooling: true, openAt: v.openAt } : { cooling: false, openAt: null };
}

/**
 * 拒绝提现时给玩家的话。**必须带具体开放时刻** —— 「N 小时后」这种相对说法要玩家自己
 * 做加法,而他真正想知道的只有「什么时候可以」(与密码重置冷静期同一判据)。
 *
 * `tzOffsetMin` 取自 `tenantTzOffsetMin(tenant)`:显示的是**玩家那边的时间**。
 * 时刻的写法走 `tenantTime` 的唯一实现,不在这里另拼。
 */
export function addressCooldownMessage(openAt: Date, tzOffsetMin: number, hours: number): string {
  // 补一句「已记入地址簿」(T2 走查 #25,2026-09-21):地址在两种走到这里的路径下
  // (刚写一行 / 早有一行还没到点)都**已经**在地址簿里 —— 这句话不依赖 action 是
  // `record` 还是 `block`,所以不加判断,统一说。
  return `为保护账户安全,首次使用的新收款地址需等待 ${hours} 小时后才能提现到它,预计 ${formatTenantMoment(openAt, tzOffsetMin)} 起可以。这个地址已记入你的地址簿,到时间后在提现页选它即可。`;
}

/** 地址簿那一行上的标记。与拒绝话术共用 `formatTenantMoment`,两处时刻不许各算各的。 */
export function addressCoolingLabel(openAt: Date, tzOffsetMin: number): string {
  return `冷静期中,将于 ${formatTenantMoment(openAt, tzOffsetMin)} 可用`;
}
