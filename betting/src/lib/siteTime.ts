// 玩家端与后台的**时间显示**。纯函数、无 IO、无 `server-only` ——
// 单测在 `test/siteTime.test.ts`。
//
// ── 一句话口径(ADR-42 规则 1)────────────────────────────────────────────
// **所有时间按「站点时间」显示,也就是租户配的那个时区,不是看的人的设备时区。**
//
// ── 为什么不用设备本地时间 ────────────────────────────────────────────────
// 之前全站用 `toLocaleString('zh-CN')` —— 那读的是**玩家浏览器的时区**。
// 后果不是「难看」,是**没有单一事实**:
//   · 同一笔充值,玩家看到 08:30、客服看到 00:30,双方都以为对方记错了;
//   · 活动截止时间对每个玩家显示成不同时刻 —— 而截止是决定钱的;
//   · 玩家改一下手机时区,签到日、每日限额的"今天"就换了(判定层已按站点时间切,
//     所以改时区并不能多领,但**显示与判定对不上**会直接变成客诉)。
// 后台侧同理:原来读的是 Node 进程时区,而概览页页头写着「按租户时区 UTC+X」——
// 同一页上两个时刻不是一个钟。
//
// ── 三层分离里的位置 ──────────────────────────────────────────────────────
// 这一层**只做翻译,永远不参与计算**。显示错了只是难看,口径错了是资损。
// 所以这里不提供任何"从显示串反解回时刻"的函数 —— 那种需求一律回去用真实时刻。

/** 时区标签 `UTC+8` / `UTC-5:30`。**显示时间的地方必须能看到它** ——
 *  看不见按哪个钟切,运营和玩家在有疑问时只能猜。 */
export function siteTzLabel(tzOffsetMin: number): string {
  const sign = tzOffsetMin < 0 ? '-' : '+';
  const abs = Math.abs(tzOffsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

/** 把 UTC 时刻搬到站点墙钟。之后一律用 `getUTC*` 读 —— 读一次,不叠加第二次偏移。 */
function wall(at: Date | string | number, tzOffsetMin: number): Date {
  const d = at instanceof Date ? at : new Date(at);
  return new Date(d.getTime() + tzOffsetMin * 60_000);
}

const p2 = (n: number) => String(n).padStart(2, '0');

/** 传进来的东西不是有效时刻时显示什么。**不返回空串** ——
 *  空白会被读成「没有这个时间」,而实际是数据坏了,两件事不该长得一样。 */
const BAD = '—';
function valid(at: Date | string | number): boolean {
  const d = at instanceof Date ? at : new Date(at);
  return !Number.isNaN(d.getTime());
}

/** 站点日期 `2026-08-12`。 */
export function siteDate(at: Date | string | number, tzOffsetMin: number): string {
  if (!valid(at)) return BAD;
  const w = wall(at, tzOffsetMin);
  return `${w.getUTCFullYear()}-${p2(w.getUTCMonth() + 1)}-${p2(w.getUTCDate())}`;
}

/** 站点时刻 `2026-08-12 14:32`。**默认不显示秒** —— 玩家看的是"什么时候",不是"第几秒"。 */
export function siteDateTime(at: Date | string | number, tzOffsetMin: number): string {
  if (!valid(at)) return BAD;
  const w = wall(at, tzOffsetMin);
  return `${siteDate(at, tzOffsetMin)} ${p2(w.getUTCHours())}:${p2(w.getUTCMinutes())}`;
}

/** 站点时刻带秒 `2026-08-12 14:32:05`。只给需要精确到秒的地方(可证明公平的局号时间)。 */
export function siteDateTimeSec(at: Date | string | number, tzOffsetMin: number): string {
  if (!valid(at)) return BAD;
  const w = wall(at, tzOffsetMin);
  return `${siteDateTime(at, tzOffsetMin)}:${p2(w.getUTCSeconds())}`;
}

/** 站点的 `月-日 时:分`(紧凑,给列表里放不下整串的地方)。 */
export function siteShort(at: Date | string | number, tzOffsetMin: number): string {
  if (!valid(at)) return BAD;
  const w = wall(at, tzOffsetMin);
  return `${p2(w.getUTCMonth() + 1)}-${p2(w.getUTCDate())} ${p2(w.getUTCHours())}:${p2(w.getUTCMinutes())}`;
}

/**
 * **设备本地时间**。全站只有一个合法用途:安全中心的登录记录。
 *
 * 判断「这次登录是不是我」时,本地时间才有辨识度(「我昨晚 11 点确实在用」);
 * 而站点时间对一个不在站点时区的玩家来说是一串要换算的数字。
 * 所以那一处**两个都显示**,站点时间在前(它是判定用的那个)、本地时间在后作参考。
 *
 * ⚠️ **除那一处之外不许用**:任何决定钱的显示(活动截止、签到日、限额窗口)
 * 都只认站点时间 —— 玩家改一下手机时区就看到另一个截止时刻,是纠纷的源头。
 */
export function deviceLocalHint(at: Date | string | number): string {
  if (!valid(at)) return BAD;
  const d = at instanceof Date ? at : new Date(at);
  return d.toLocaleString();
}
