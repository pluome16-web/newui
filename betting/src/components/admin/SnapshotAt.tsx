'use client';
import { Typography } from 'antd';
import { useAdminTime } from './adminTime';
import { siteShort } from '@/lib/siteTime';
import { snapshotAgoText, isSnapshotStale } from '@/lib/snapshotAgeSpec';

const { Text } = Typography;

/**
 * 快照读数原语(T17 共用展示原语 #4):「完整日期 + 时刻 + 相对时间」
 * (如 `09-22 20:26 · 2 天前`),超过 2 个运行周期未刷新标黄「已过期」。
 * 周期常量见 `@/lib/reconciliationPeriods`,判据在 `@/lib/snapshotAgeSpec`。
 *
 * **取不到周期的读数不要用这个组件** —— 改用 `useAdminTime().dateTime` 只显示
 * 日期时刻、不判新鲜度(如扫链心跳:它是常驻进程心跳,不在 `scheduler.ts` 的
 * 定时任务表里,没有周期可取)。
 */
export function SnapshotAt({ label, at, periodMs, emptyText = '—' }: {
  /** 前缀词,如「截至」「核对于」。省略则不带前缀(列头已经说明时用)。 */
  label?: string;
  at: string | Date | null | undefined;
  /** 运行周期(毫秒)—— 取自 `reconciliationPeriods.ts`。 */
  periodMs: number;
  /** `at` 为空时显示的占位文案。 */
  emptyText?: string;
}) {
  const T = useAdminTime();
  const d = at ? (typeof at === 'string' ? new Date(at) : at) : null;
  if (!d || Number.isNaN(d.getTime())) {
    return <Text type="secondary" style={{ fontSize: 12 }}>{emptyText}</Text>;
  }
  const elapsedMs = Date.now() - d.getTime();
  const stale = isSnapshotStale(elapsedMs, periodMs);
  return (
    <Text type={stale ? 'warning' : 'secondary'} style={{ fontSize: 12 }}>
      {label ? `${label} ` : ''}{siteShort(d, T.tzOffsetMin)} · {snapshotAgoText(elapsedMs)}{stale ? ' · 已过期' : ''}
    </Text>
  );
}
