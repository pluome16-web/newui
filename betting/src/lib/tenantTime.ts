// 按租户时区把一个时刻写成人话。**全站唯一一份。**
//
// 存在的理由很具体:2026-08-05 的密码重置批把这段算术写在 `cooldownMessage` 里,
// 2026-08-06 的登录提醒又需要同一件事(「你的账号在 8 月 6 日 21:34 有一次登录」)。
// 各写一遍的结果是**同一个时刻在两处差几小时**,而且谁也不会发现 ——
// 两处都"看起来对",只有把两条消息摆在一起看才知道有一处错了。
//
// 用 UTC 读数 + 偏移量,不用 `toLocaleString(timeZone)`:租户存的是**分钟偏移**
// (`config.timezone`,默认 480 = UTC+8),不是 IANA 时区名,拿不到夏令时规则。
// 这是既有口径,不在这里改。

/**
 * `8 月 6 日 21:34` —— 不带年份。
 *
 * 不带年份是有意的:这两处消息说的都是**刚刚或即将**发生的事,
 * 补一个年份只会让句子变长而不增加信息。要显示历史列表时另算(那里有完整时间戳)。
 */
export function formatTenantMoment(at: Date, tzOffsetMin: number): string {
  const local = new Date(at.getTime() + tzOffsetMin * 60_000);
  const mm = local.getUTCMonth() + 1;
  const dd = local.getUTCDate();
  const hh = String(local.getUTCHours()).padStart(2, '0');
  const mi = String(local.getUTCMinutes()).padStart(2, '0');
  return `${mm} 月 ${dd} 日 ${hh}:${mi}`;
}
