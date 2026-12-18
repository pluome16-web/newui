/**
 * 后台列表表格(`AdminTable` = ProTable)的**纯判定层**,无 IO、无 server-only,行为断言在
 * `test/adminTableSpec.test.ts`(纪律 ②ˣ:判定口径要能真跑,不能只靠 grep 源码)。
 *
 * 为什么需要它:ProTable 的 `render` 第一个参数**不是原始值**,是它自己先渲染过一遍的 `dom`
 * (空值会被换成「-」、开了 `ellipsis` 的格会被包成带 tooltip 的元素)。而全后台几十个列定义
 * 是按 antd 写的 —— `render: (v) => v ? … : '—'` 这种写法在 ProTable 下会拿到字符串「-」
 * (truthy)走错分支,`usdCell(v)` 会拿到一个元素。**每一处单看都对,错在换了底座。**
 * 这一层把每列的 `render` 包一层:按 antd 的口径取原始值(`dataIndex` 取路径,没有就给整行),
 * 再喂给页面原来的 `render` —— 底座换了,列定义一个字不用改。
 */

/** 列定义里本层要看的两个字段。`render` 收任意签名:antd 与 ProTable 的 render 形状不同,这里只转调。 */
export interface AdminColumnLike {
  dataIndex?: unknown;
  render?: (...args: never[]) => unknown;
}
type RawRender = (value: unknown, record: unknown, index: number) => unknown;

/** antd 取格值的口径:`dataIndex` 是路径(数组按层取,标量单层取);没有 `dataIndex` 时整行就是值。 */
export function cellValue(record: unknown, dataIndex: unknown): unknown {
  if (dataIndex === undefined || dataIndex === null) return record;
  const path = Array.isArray(dataIndex) ? (dataIndex as unknown[]) : [dataIndex];
  let cur: unknown = record;
  for (const k of path) {
    if (cur === null || cur === undefined) return undefined;
    cur = (cur as Record<string, unknown>)[String(k)];
  }
  return cur;
}

/** 把按 antd 写的列定义翻成 ProTable 能用的:`render` 的第一个参数恢复成原始值。没有 `render` 的列原样返回。 */
export function adaptColumns<C extends AdminColumnLike>(columns: readonly C[]): C[] {
  return columns.map((c) => {
    if (typeof c.render !== 'function') return c;
    const original = c.render as unknown as RawRender;
    const render: RawRender = (_dom, record, index) => original(cellValue(record, c.dataIndex), record, index);
    return { ...c, render: render as unknown as C['render'] };
  });
}

/**
 * 列表页分页的规范值(admin-design「列表区的具体形态」表)。每页照抄这一份,不要各写各的。
 *
 * ⚠️ **`showSizeChanger` 必须是 `false`**(2026-09-08 用户实机报「右下角切每页条数没有生效」)。
 * 这不是审美取舍,是那个控件在这里**结构上不可能生效**:antd 的 `usePagination` 把
 * `pagination` 这个 prop **盖在**自己的内部状态上面(`extendsObject(innerPagination, paginationObj)`),
 * 所以只要传了 `pageSize`、又没接 `onChange` 把新值存起来,运营选 50 之后内部状态确实变成了 50、
 * 下一帧又被 prop 覆盖回 20 —— **点了没反应,且零报错**。
 *
 * 两条出路,这里选了第一条(用户拍板「固定成 20 条/页」):
 *  ① 关掉切换器,固定 20 —— 一个按了没反应的控件比没有这个控件更糟;
 *  ② 改成 `defaultPageSize`(不受控)让它真能用 —— 与「固定 20」方向相反,没有采纳。
 *
 * **服务端分页的页面不受这条约束**:它们传 `current/pageSize/total` + `onChange`
 * (`serverPagination`),新页长自己会被存下来,切换器是真能用的 —— 那几页保留切换器。
 */
export const LIST_PAGINATION = { pageSize: 20, showSizeChanger: false, hideOnSinglePage: true } as const;
