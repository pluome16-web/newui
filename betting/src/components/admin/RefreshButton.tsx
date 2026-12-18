'use client';
import { Button, Tooltip } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';

/**
 * **列表的刷新钮 = 这一个**(2026-09-30 PO 实机指出「刷新单独占一行,筛选与列表之间隔得很开」)。
 *
 * 它不再长在表格工具栏里单独成行,而是**挂到表格上方已有的那一行控件的最右端**:
 * 查询表单 → `AdminQueryFilter onRefresh`;筛选条 → `FilterBar onRefresh`;
 * 只有卡片标题 → 卡片的 `extra`。表格工具栏本来就有内容(新建按钮等)时仍由 `AdminTable reload` 出,
 * 与那一行同排,不另起一行。外观照 ProTable 原来那颗:图标钮 + 悬停「刷新」+ 取数中转圈。
 */
export function RefreshButton({ onClick, loading }: { onClick: () => unknown; loading?: boolean }) {
  return (
    <Tooltip title="刷新">
      <Button type="text" aria-label="刷新" icon={<ReloadOutlined spin={!!loading} />} onClick={() => { void onClick(); }} />
    </Tooltip>
  );
}
