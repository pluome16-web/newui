'use client';
import { ProTable, type ProTableProps, type ProColumns } from '@ant-design/pro-components';
import type { ReactNode } from 'react';
import type { TableProps } from 'antd';
import { adaptColumns, LIST_PAGINATION } from '@/lib/adminTableSpec';

/**
 * **后台列表页的表格 = 这一个组件**(2026-09-06,「一档」换表格,用户拍板由我逐页换)。
 *
 * 它就是 ProTable,只是把全后台要统一的那几样定死,页面不必也不许各写各的:
 *  · 工具栏:刷新 / 密度 / 列设置(不给全屏 —— 后台没有需要全屏看的表);
 *  · 不用 ProTable 的查询表单(`search={false}`)—— 筛选仍是页面自己的那一行(「二档」再说);
 *  · `size="middle"`、分页规范值 `LIST_PAGINATION`(页面传了就用页面的,含 `false`);
 *  · **`columnEmptyText={false}` + 列定义经 `adaptColumns`**:ProTable 会把空值换成「-」、
 *    把 `render` 的第一个参数换成它渲染过的 dom —— 全后台的列都是按 antd 写的,不包这一层,
 *    `render: (v) => v ? … : '—'` 会拿到字符串「-」走错分支,而 typecheck 与单测全绿。
 *
 * 换底座**只换这一层**:`columns` / `dataSource` / `rowKey` / `pagination` / `scroll` / `locale`
 * 照抄页面原来给 antd `<Table>` 的那些。`reload` 接页面自己的 load 函数,没有就不显示刷新按钮
 * (与其显示一个按了没反应的按钮,不如不显示)。
 *
 * **`reload` 只在工具栏左侧本来就有东西(`headerTitle`,如新建按钮)时才许给**(2026-09-30 PO 实机:
 * 工具栏只剩一颗刷新时它单独占一行,把筛选区与列表隔开 64px)。类型上钉死:给 `reload` 必须同时给
 * 非空的 `headerTitle`。工具栏没有别的东西的表,刷新挂到表格上方那一行控件的最右端 ——
 * `AdminQueryFilter onRefresh` / `FilterBar onRefresh` / 卡片 `extra` 里的 `<RefreshButton>`。
 *
 * **在页面卡片里面用时传 `ghost`**:ProTable 自带一层卡片,套在页面 `<Card>` 里就是卡中卡。
 */
// `Record<string, any>` 是 ProTable 自己的泛型约束(interface 类型的行不满足 `Record<string, unknown>`),
// 这里只是原样转述,不是新引入 any。
/* eslint-disable @typescript-eslint/no-explicit-any */
export type AdminTableProps<T extends Record<string, any>> =
  Omit<ProTableProps<T, Record<string, any>>, 'columns' | 'search' | 'options' | 'columnEmptyText'> & {
    columns: TableProps<T>['columns'];
  } & (
    | { reload?: undefined }
    /** 页面自己的取数函数 —— 只能与非空的 `headerTitle` 同给,否则刷新会单独占一行(见上)。 */
    | { reload: () => unknown; headerTitle: NonNullable<ReactNode> }
  );

export function AdminTable<T extends Record<string, any>>({ columns, reload, pagination, ...rest }: AdminTableProps<T>) {
  const cols = adaptColumns((columns ?? []) as unknown as ProColumns<T>[]);
  return (
    <ProTable<T>
      size="middle"
      search={false}
      columnEmptyText={false}
      // **不给密度与列设置**(2026-09-06 PO 实机指出「所有列表都不需要」):
      // 列宽已经按档位逐列定死、密度由 `size="middle"` 全后台统一 —— 再给两个按钮
      // 等于让每个运营各自调出一套不一样的表格,而列该多宽是设计决定、不是偏好。
      // 没有 `reload` 的表整条工具栏都不渲染(`options={false}`),否则会空出一行。
      options={reload ? { reload: () => { void reload(); }, density: false, setting: false, fullScreen: false } : false}
      pagination={pagination === undefined ? LIST_PAGINATION : pagination}
      cardBordered={!rest.ghost}
      {...rest}
      columns={cols}
    />
  );
}
