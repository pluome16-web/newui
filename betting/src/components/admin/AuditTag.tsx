'use client';
import { Tag } from 'antd';
import { auditTriState, type AuditTagStyle } from '@/lib/auditTriStateSpec';

/**
 * 三态标签原语(T17 共用展示原语 #10):一致 / 不一致 / 无对象(对象数为 0 时,
 * 不管 level 是什么都不许绿)/ 待判 / 还没核对过。判据在 `@/lib/auditTriStateSpec`。
 *
 * `mapping` 由调用方给(各页各自的色板与文案,遵守 admin-design「同一枚举值在两张表里
 * 含义不同时标签要各写各的」)——这个组件只负责在 `accountsChecked === 0` 时统一 override。
 */
export function AuditTag({ level, accountsChecked, mapping, emptyText = '还没核对过' }: {
  level: string | null | undefined;
  accountsChecked?: number | null;
  mapping: Record<string, AuditTagStyle>;
  emptyText?: string;
}) {
  const t = auditTriState(level, accountsChecked, mapping);
  if (!t) return <Tag>{emptyText}</Tag>;
  return <Tag color={t.color}>{t.text}</Tag>;
}
