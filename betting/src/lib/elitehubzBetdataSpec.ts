// EliteHubz Bet Data 的**请求时间窗**与**返回日期解析**(纯函数、无 IO)。
// 战役「三方游戏修复」T02 · 裁决 D-259 · 契约对照 `docs/inventory/audit-2026-09-15-EliteHubz契约对照.md` K-06 / K-07。
//
// ── K-06 请求时间窗 ─────────────────────────────────────────────────────────────
// 对方文档要求 `StartDate` / `EndDate` 是**带时区的时刻** `yyyy-MM-ddTHH:mm:ss.fffzzz`
// (v1.20.2 第 2664-2665 行),请求示例起止跨两天(第 2726 行)。我方原来起止都传同一个纯日期 ——
// 对方若把纯日期当零点,时段长度就是 0,返回 0 条、不报错,这一天被当成「拉到过」。
// 归日口径不变(GMT+0 自然日,P-11):一天 = 当天 00:00:00.000+00:00 到次日 00:00:00.000+00:00。
// **时间窗只在这里拼**,拉取客户端与游标补拉都经它。
//
// ── K-07 返回日期 ───────────────────────────────────────────────────────────────
// 对方返回示例是 `"22/8/2025 4:24:55 PM +00:00"`(第 2747 行,`SettleDate` 同形),
// 而我方原来直接 `new Date(...)`:日 > 12 得到 Invalid Date(整局被当成认不出丢掉),
// `5/8/2025` 被读成 5 月 8 日(月日对调、静默归错日)。
// 现在两种都认:ISO,以及「日/月/年 + 12 小时制 + 时区」。**两种都认不出的返回 null**,
// 由调用方计数进黄灯 —— 不许静默丢弃。**不许回退到 `new Date(任意串)`**:它按美式「月/日」猜。

/** 一个 GMT+0 自然日 → 对方要的起止时刻。`day` 是 `yyyy-MM-dd`。 */
export function ehBetdataWindow(startDay: string, endDay: string): { StartDate: string; EndDate: string } {
  return { StartDate: `${startDay}T00:00:00.000+00:00`, EndDate: `${nextDay(endDay)}T00:00:00.000+00:00` };
}

function nextDay(day: string): string {
  const [y, m, d] = day.split('-').map((s) => Number.parseInt(s, 10));
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/** 这三个数拼得出一个真实存在的日期吗(`31/2/2025` 这种不算)。 */
function realDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** 毫秒段:`.fff` 取前三位,不足补零(`.5` = 500ms)。 */
const msOf = (frac: string | undefined) => (frac ? Number.parseInt(`${frac}000`.slice(0, 3), 10) : 0);

/** 时区 `+08:00` / `-0530` / `Z` → 相对 UTC 的分钟数;认不出返回 null。 */
function offsetMinutes(tz: string | undefined): number | null {
  if (tz === undefined) return null;
  if (tz === 'Z' || tz === 'z') return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz);
  if (!m) return null;
  const h = Number.parseInt(m[2], 10);
  const mi = Number.parseInt(m[3], 10);
  if (h > 14 || mi > 59) return null;
  return (m[1] === '-' ? -1 : 1) * (h * 60 + mi);
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|z|[+-]\d{2}:?\d{2})?)?$/;
const DMY = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?\s*(AM|PM)\s*(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * 对方日期串 → `Date`。认得两种:
 *  · **ISO**:`2025-08-22T16:24:55Z` / `…+00:00` / `…​.675+00:00`,纯日期 `2025-08-22` 按 GMT+0 零点;
 *    **没写时区的 ISO 时刻按 GMT+0**(对方口径就是 GMT+0,不能让服务器所在时区参与);
 *  · **日/月/年 + 12 小时制 + 时区**:`22/8/2025 4:24:55 PM +00:00`。12 AM = 0 点,12 PM = 12 点。
 * 空值 / 认不出 / 不存在的日期 → `null`(调用方计数,不猜)。
 */
export function parseEhDate(raw: unknown): Date | null {
  if (raw === undefined || raw === null) return null;
  const s = String(raw).trim();
  if (s === '') return null;

  const iso = ISO.exec(s);
  if (iso) {
    const [, y, mo, d, hh = '00', mi = '00', ss = '00', frac, tz] = iso;
    const Y = Number.parseInt(y, 10), M = Number.parseInt(mo, 10), D = Number.parseInt(d, 10);
    const H = Number.parseInt(hh, 10), MI = Number.parseInt(mi, 10), S = Number.parseInt(ss, 10);
    if (!realDate(Y, M, D) || H > 23 || MI > 59 || S > 59) return null;
    const off = tz === undefined ? 0 : offsetMinutes(tz);
    if (off === null) return null;
    return new Date(Date.UTC(Y, M - 1, D, H, MI, S, msOf(frac)) - off * 60_000);
  }

  const dmy = DMY.exec(s);
  if (dmy) {
    const [, d, mo, y, hh, mi, ss, frac, ampm, tz] = dmy;
    const Y = Number.parseInt(y, 10), M = Number.parseInt(mo, 10), D = Number.parseInt(d, 10);
    const h12 = Number.parseInt(hh, 10), MI = Number.parseInt(mi, 10), S = Number.parseInt(ss, 10);
    if (!realDate(Y, M, D) || h12 < 1 || h12 > 12 || MI > 59 || S > 59) return null;
    const pm = ampm.toUpperCase() === 'PM';
    const H = (h12 % 12) + (pm ? 12 : 0);
    const off = offsetMinutes(tz);
    if (off === null) return null;
    return new Date(Date.UTC(Y, M - 1, D, H, MI, S, msOf(frac)) - off * 60_000);
  }

  return null;
}
