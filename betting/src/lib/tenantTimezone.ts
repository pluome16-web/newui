// 租户时区的**治理判定**。纯函数、无 IO、无 `server-only` —— 单测在 `test/tenantTimezone.test.ts`。
//
// ── 这一层管什么 ──────────────────────────────────────────────────────────
// 时区值本身怎么用,在 `reportWindow` / `cashbackPeriods` 那一层(ADR-42)。
// 这里只管一件**治理**的事:**运营能选什么值**(不是"填一个分钟数")。
//   ~~② 什么时候允许改 · ③ 改之前要让人看到什么~~ —— 2026-08-14 用户拍板后这两问不存在了:
//   **建租户时选定,此后任何人(含平台)都不能改**,所以没有"改"这个动作要治理。
//
// ── 为什么只能选、不能填(2026-08-12 复审的实据)────────────────────────────
// 原来的输入框是个裸分钟数字框(`min=-720 max=840 step=30`)。运营填 `8` 完全合法 ——
// 那是 **UTC+0:08**,全站日界偏 8 分钟,返水、签到、报表、限领全跟着偏,**零报错**。
// 合法值只有 33 个,所以做成选择题,不做填空题。
//
// ── 为什么不可改(取代 ADR-42 规则 5 的「首充后冻结」)──────────────────────
// 时区是**结算口径**,不是显示偏好。改了它,历史报表整体重新归日,而已结算的
// 返水/签到/返现不会跟着动 —— 两边从此对不上,且没有任何东西会报错。
// 旧规则允许"首笔真实充值前随便改",代价是**开站初期那段最容易改错、也最没人复核**;
// 新规则把这个量变成建租户表单上的一次决定,写入点只剩 `/api/admin/tenants` POST。

/** 一个可选时区。`minutes` 是 UTC 偏移分钟,与 `config.timezone` 同一单位。 */
export interface TzOption {
  minutes: number;
  /** `UTC+8` */
  label: string;
  /** 给人认的城市样例 —— 光看 `UTC+7` 运营不一定知道是不是自己要的那个。 */
  hint: string;
}

/**
 * 可选时区清单。**运营只能从这里选,不能自由填**。
 *
 * 收录的是真实存在的固定偏移(含 :30 / :45 那几个)。不含夏令时 ——
 * ADR-42 规则 2 已拍板不支持:夏令时会让一年里有两天不是 24 小时,
 * 而周期键、日限额、返水窗口全都按「退 N 个整天」算。
 */
export const TZ_OPTIONS: readonly TzOption[] = [
  { minutes: -660, label: 'UTC-11', hint: '中途岛' },
  { minutes: -600, label: 'UTC-10', hint: '夏威夷' },
  { minutes: -540, label: 'UTC-9', hint: '阿拉斯加' },
  { minutes: -480, label: 'UTC-8', hint: '洛杉矶(冬令)' },
  { minutes: -420, label: 'UTC-7', hint: '丹佛(冬令)' },
  { minutes: -360, label: 'UTC-6', hint: '墨西哥城' },
  { minutes: -300, label: 'UTC-5', hint: '纽约(冬令)· 利马' },
  { minutes: -240, label: 'UTC-4', hint: '圣地亚哥 · 加拉加斯' },
  { minutes: -210, label: 'UTC-3:30', hint: '纽芬兰' },
  { minutes: -180, label: 'UTC-3', hint: '圣保罗 · 布宜诺斯艾利斯' },
  { minutes: -120, label: 'UTC-2', hint: '南乔治亚' },
  { minutes: -60, label: 'UTC-1', hint: '亚速尔群岛' },
  { minutes: 0, label: 'UTC+0', hint: '伦敦(冬令)· 雷克雅未克' },
  { minutes: 60, label: 'UTC+1', hint: '柏林(冬令)· 拉各斯' },
  { minutes: 120, label: 'UTC+2', hint: '开罗 · 约翰内斯堡' },
  { minutes: 180, label: 'UTC+3', hint: '莫斯科 · 利雅得' },
  { minutes: 210, label: 'UTC+3:30', hint: '德黑兰' },
  { minutes: 240, label: 'UTC+4', hint: '迪拜' },
  { minutes: 270, label: 'UTC+4:30', hint: '喀布尔' },
  { minutes: 300, label: 'UTC+5', hint: '卡拉奇' },
  { minutes: 330, label: 'UTC+5:30', hint: '新德里 · 孟买' },
  { minutes: 345, label: 'UTC+5:45', hint: '加德满都' },
  { minutes: 360, label: 'UTC+6', hint: '达卡' },
  { minutes: 390, label: 'UTC+6:30', hint: '仰光' },
  { minutes: 420, label: 'UTC+7', hint: '曼谷 · 河内 · 雅加达' },
  { minutes: 480, label: 'UTC+8', hint: '北京 · 新加坡 · 马尼拉(默认)' },
  { minutes: 540, label: 'UTC+9', hint: '东京 · 首尔' },
  { minutes: 570, label: 'UTC+9:30', hint: '阿德莱德' },
  { minutes: 600, label: 'UTC+10', hint: '悉尼(冬令)' },
  { minutes: 660, label: 'UTC+11', hint: '所罗门群岛' },
  { minutes: 720, label: 'UTC+12', hint: '奥克兰(冬令)' },
  { minutes: 780, label: 'UTC+13', hint: '萨摩亚' },
  { minutes: 840, label: 'UTC+14', hint: '基里巴斯' },
];

const VALID = new Set(TZ_OPTIONS.map((o) => o.minutes));

/**
 * 这个偏移分钟数是不是**真实存在的时区**。
 *
 * 接口层的 zod 只挡住了 `[-720, 840]` 的区间 —— 而区间里 1561 个整数只有 33 个是真时区。
 * `8`(想写 UTC+8 却写成了小时)恰好在区间内,而它会让全站日界偏 8 分钟。
 */
export function isValidTzOffsetMin(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && Number.isInteger(minutes) && VALID.has(minutes);
}

/** 找一个偏移对应的选项(找不到返回 null —— 存量脏值要能被识别出来,而不是假装它合法)。 */
export function tzOptionOf(minutes: number): TzOption | null {
  return TZ_OPTIONS.find((o) => o.minutes === minutes) ?? null;
}

/**
 * 城市样例,**去掉「(默认)」那半句**。
 *
 * 清单里 UTC+8 的样例写着「北京 · 新加坡 · 马尼拉(默认)」—— 那三个字是给**建租户下拉框**
 * 的提示(UTC+8 是平台默认值)。搬到「当前时区是什么」这类回显里就变成了另一句话:
 * 看起来像在说这个租户没选、在吃默认,而它可能明明选了 480。
 * 两个回显点(平台租户档案 / 租户设置页)都要这么处理,所以口径放这里一份 ——
 * 各写一个 `replace` 的话,下一处必然忘。
 */
export function tzCities(minutes: number): string {
  const o = tzOptionOf(minutes);
  return o ? o.hint.replace(/[（(]默认[）)]\s*$/, '').trim() : '';
}

/** 「按这个时区,现在是几点」—— 给选择器做实时预览。`YYYY-MM-DD HH:mm`。 */
export function tzPreviewAt(now: Date, minutes: number): string {
  const w = new Date(now.getTime() + minutes * 60_000);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${w.getUTCFullYear()}-${p2(w.getUTCMonth() + 1)}-${p2(w.getUTCDate())} ${p2(w.getUTCHours())}:${p2(w.getUTCMinutes())}`;
}

// 【已退役 2026-08-14】`tzChangeVerdict` / `TzChangeInput` / `TzChangeVerdict` 已删除。
// 它们回答的是「什么时候允许改时区」,而**现在的答案是「永远不允许」** ——
// 用户拍板:建租户时选定,此后任何人(含平台)都不能改。于是那套「首充后冻结 +
// 平台可强改 + 二次确认警告」的判定整体失去意义。判定没了,规则没有变松而是**变紧**:
// 唯一的写入点是 `/api/admin/tenants` POST(建租户),别处一律不接受这个字段。
