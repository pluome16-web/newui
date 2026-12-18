// Pure calendar helpers for VIP 周/月礼金 period boundaries (tenant-tz date keys
// "YYYY-MM-DD"). No IO — unit-tested in test/vip.test.ts. Consumed by vipRewards.ts.

// ISO weekday of a date key: 1=Mon .. 7=Sun.
export function isoWeekday(dateKey: string): number {
  const d = new Date(dateKey + 'T00:00:00Z').getUTCDay(); // 0=Sun..6=Sat
  return ((d + 6) % 7) + 1;
}

// Shift a date key by n days (n may be negative).
export function addDaysKey(dateKey: string, n: number): string {
  return new Date(Date.parse(dateKey + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
}

// Day-of-month (1–31) of a date key.
export function dayOfMonth(dateKey: string): number {
  return Number(dateKey.slice(8, 10));
}

// The `day`-th of the previous month relative to dateKey. `day` is 1–28 (settle-day
// cap), so the target is always a valid calendar date.
export function prevMonthSameDayKey(dateKey: string, day: number): string {
  const y = Number(dateKey.slice(0, 4));
  const m = Number(dateKey.slice(5, 7)); // 1..12
  const pm = m === 1 ? 12 : m - 1;
  const py = m === 1 ? y - 1 : y;
  return `${String(py).padStart(4, '0')}-${String(pm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
