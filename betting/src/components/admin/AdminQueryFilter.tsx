'use client';
import type { ReactNode } from 'react';
import { QueryFilter } from '@ant-design/pro-components';
import { RefreshButton } from './RefreshButton';

/**
 * **后台列表页的筛选表单**(2026-09-06「二档」,用户拍板由我逐页换)。
 *
 * 就是 ProComponents 的 `QueryFilter`,只把全后台要统一的那几样定死:
 * 标签宽度自适应、响应式栅格(窄屏一行一个、宽屏一行四个)、按钮文案、内边距归零
 * (页面已经套了 `<Card>`,不归零就是双层留白)。
 *
 * 三条口径,改它之前先读:
 * ① **不折叠**(`defaultCollapsed={false}`)。QueryFilter 默认把放不下的条件收起来,
 *    而「收起来的条件仍然生效」是本项目最怕的形态 —— 运营看不到自己正筛着什么,
 *    只会觉得「列表怎么少了一半」。规范本来就写着常用条件平铺 ≤4,多的那一两行摊开就是了。
 * ② **进页即加载第一页**:本组件**不会**在挂载时提交。首屏数据仍由页面自己的
 *    服务端直出或 `useEffect` 取 —— 「打开是空的要点搜索」是蓝图点名的反模式。
 * ③ **取值一律经 `lib/adminQuerySpec`**(`queryText` / `queryPick` / `queryDateRange`),
 *    页面不许自己解表单值。日期尤其:必须是 `YYYY-MM-DD` 交给后端按租户时区换算(ADR-42)。
 *
 * **主筛选(状态档那种一眼可见、一次点击的 Segmented)不进这里**,留在表单外即时生效 ——
 * 折进来会把「看待审的」从一次点击变成两次(试点页 2026-08-09 已定,这里沿用)。
 */
export function AdminQueryFilter<T extends Record<string, unknown>>({ onQuery, onReset, onRefresh, refreshing, children }: {
  /** 点「查询」时拿到整份表单值。页面用 adminQuerySpec 的三个取值函数解它。 */
  onQuery: (values: T) => void;
  /** 点「重置」时调,页面按「全部清空」重新取数;不给就只清表单不刷新。 */
  onReset?: () => void;
  /**
   * 给了就在「重置 / 查询」后面放刷新钮(按**已生效**的条件与当前页重取,不读表单里还没点查询的改动)。
   * 下面那张表于是不再单独占一行放刷新(2026-09-30 PO 实机指出,见 `RefreshButton`)。
   */
  onRefresh?: () => unknown;
  refreshing?: boolean;
  children: ReactNode;
}) {
  return (
    <QueryFilter
      layout="horizontal"
      labelWidth="auto"
      searchText="查询"
      resetText="重置"
      // 文案写死而不靠 antd 的 locale:ProComponents 有自己的一套 intl,
      // 漏了会静默渲染成英文的 Search / Reset,而 typecheck 与单测都看不见。
      span={{ xs: 24, sm: 12, md: 8, lg: 8, xl: 6, xxl: 6 }}
      defaultCollapsed={false}
      // 页面已经套了 <Card>,这里再留 24px 就是双层留白。
      style={{ padding: 0, marginBottom: 8 }}
      onFinish={async (values) => { onQuery(values as T); }}
      onReset={() => onReset?.()}
      optionRender={onRefresh
        ? (_config, _props, dom) => [...dom, <RefreshButton key="refresh" onClick={onRefresh} loading={refreshing} />]
        : undefined}
    >
      {children}
    </QueryFilter>
  );
}
