import test from 'node:test';
import assert from 'node:assert/strict';
import { adaptColumns, cellValue, LIST_PAGINATION } from '../src/lib/adminTableSpec';

/**
 * ProTable 的 `render(dom, row)` 与 antd 的 `render(value, row)` 第一个参数不是同一个东西 ——
 * 这一层保证页面按 antd 写的列定义,在 ProTable 底座上拿到的仍是原始值。
 */

test('cellValue:按 antd 口径取格值 —— 标量 dataIndex 单层、数组 dataIndex 按层、没有 dataIndex 给整行', () => {
  const row = { id: 'r1', user: { email: 'a@b.c' }, amount: 0, flag: false, nothing: null };
  assert.equal(cellValue(row, 'id'), 'r1');
  assert.equal(cellValue(row, ['user', 'email']), 'a@b.c');
  assert.equal(cellValue(row, undefined), row);
  // 假值必须原样透出:0 / false / null 都不是「空」,antd 就是这么给的
  assert.equal(cellValue(row, 'amount'), 0);
  assert.equal(cellValue(row, 'flag'), false);
  assert.equal(cellValue(row, 'nothing'), null);
  assert.equal(cellValue(row, ['user', 'missing', 'deeper']), undefined, '路径中断给 undefined,不许抛');
});

test('adaptColumns:render 拿到的是原始值,不是 ProTable 渲染过的 dom', () => {
  const seen: unknown[] = [];
  const cols = adaptColumns([
    { title: '金额', dataIndex: 'amount', render: (v: unknown) => { seen.push(v); return String(v); } },
    { title: '整行', render: (v: unknown) => { seen.push(v); return 'x'; } },
    { title: '无 render', dataIndex: 'id' },
  ]);
  const row = { id: 'r1', amount: null };
  // 模拟 ProTable 的调用方式:第一个参数是它自己渲染出来的 dom(空值时是「-」)
  const call = (c: { render?: (...a: never[]) => unknown }) => (c.render as unknown as (...a: unknown[]) => unknown)('-', row, 0);
  call(cols[0]); call(cols[1]);
  assert.equal(seen[0], null, '空值列的 render 必须拿到 null,而不是 ProTable 的「-」——否则 `v ? … : —` 走错分支');
  assert.equal(seen[1], row, '没有 dataIndex 的列,render 拿到整行');
  assert.equal(cols[2].render, undefined, '没有 render 的列不许被加上一个');
  assert.equal(cols[2].dataIndex, 'id', '其余字段原样保留');
});

test('LIST_PAGINATION 就是规范表里那三个值(切换器 2026-09-08 起是 false)', () => {
  // ⚠️ **勘误(2026-09-08 用户实机)**:这一条原来钉的是 `showSizeChanger: true`。
  // 那个控件在这种写法下**结构上不可能生效** —— antd 的 `usePagination` 把 `pagination`
  // 这个 prop 盖在自己的内部状态上面,传了固定 `pageSize` 又不接 `onChange` 的话,
  // 运营选 50 会被下一帧覆盖回 20,点了没反应且零报错。用户拍板固定 20 条/页。
  // 服务端分页那几页(自己接 onChange)不受这条约束,它们的切换器是真能用的。
  assert.deepEqual(LIST_PAGINATION, { pageSize: 20, showSizeChanger: false, hideOnSinglePage: true });
});
