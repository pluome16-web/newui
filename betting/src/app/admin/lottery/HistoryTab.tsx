'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Form, Input, InputNumber, Modal, Popconfirm, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { TableProps } from 'antd';
import {
  AdminEmpty, AdminTable, applyPageParams, pageBeyondEnd, serverPagination, useAdminTime, useServerPage, type ServerPageState,
} from '@/components/admin';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { ZODIAC_LABEL, type Zodiac } from '@/lib/lotteryRules';
import type { AdminHistoryRow, HistoryPreview, HistoryPreviewRow } from '@/lib/lotteryHistorySpec';

// 开奖管理页 ·「历史开奖」页签(2026-09-13 战役「六合彩修复」T15,PRD 2026-09-11-lottery-history-and-rules §3.1.1)。
//
// 新站没有任何已结算期次时,玩家页的近期开奖 / 路单全空 —— 运营在这里粘贴官方历史号码补上。
// 导入的数据**不进任何报表、结算、冲正、返水、风控**(另一张表,读者白名单守卫钉着)。
// 列表 = 已结算正式期次 + 导入历史(2026-09-26 PO 选「合并列表」):运营在这里看到的就是玩家端能看到的全部历史。
// 正式期次行**只读**(改号 / 冲正在录入审核与期次管理),导入行照旧可改可删;合并口径在 `mergeAdminHistory`。
//
// 三条口径:
//  ① **预览与确认导入走同一套判定,但确认时服务端重新判一次**(不信预览)—— 提交被拒时把新的预览画回来;
//  ② **改了原文就要重新预览**:预览对应的是「那一刻的原文」,拿旧预览放行新原文等于没预览;
//  ③ 只读账号(只有审核权)看得到列表,**看不到导入 / 编辑 / 删除**(Q-F2 = A)。页面不给按钮不算数,
//     接口同样拒 —— 口径单源 `lotteryHistoryAccess`。

const { Text, Paragraph } = Typography;
const NUM = { fontVariantNumeric: 'tabular-nums' as const };
const zl = (z: string | null) => (z ? `${ZODIAC_LABEL[z as Zodiac] ?? z}年` : '—');

type Row = Omit<AdminHistoryRow, 'updatedAt'> & { updatedAt: string | null };
/** 导入行才能编辑:特码与修改人一定有值。 */
type ImportRow = Row & { source: 'import'; special: number; updatedBy: string };
const isImport = (r: Row): r is ImportRow => r.source === 'import';

type Columns<T> = NonNullable<TableProps<T>['columns']>;
const sumWidth = <T,>(cols: Columns<T>) => cols.reduce((s, c) => s + Number((c as { width?: number }).width ?? 0), 0);

export function HistoryTab({ canWrite }: { canWrite: boolean }) {
  const { message } = App.useApp();
  const T = useAdminTime();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const { state: pg, setState: setPg } = useServerPage();
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState<ImportRow | null>(null);

  const load = useCallback(async (page: ServerPageState) => {
    setLoading(true);
    try {
      const fetchPage = async (p: ServerPageState) => {
        const j = await fetch(`/api/admin/lottery/history?${applyPageParams(new URLSearchParams(), p)}`).then((r) => r.json());
        if (!j.ok) throw new Error(j.error);
        return j.data as { rows: Row[]; total: number };
      };
      let data = await fetchPage(page);
      let shown = page;
      // 删掉末页最后一行后停在原页刷新,那一页就不存在了 —— 退回末页,不然表是空的、页脚却写着「共 N 条」。
      const back = pageBeyondEnd(page, data.total);
      if (back !== null) { shown = { ...page, page: back }; data = await fetchPage({ ...page, page: back }); }
      setRows(data.rows);
      setPg((s) => ({ ...s, page: shown.page, pageSize: shown.pageSize, total: data.total }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, setPg]);
  // 进页签即加载第一页(admin-design「打开是空的要点搜索」是反模式)。
  useEffect(() => { void load(pg); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const reload = () => load(pg);

  const remove = async (r: ImportRow) => {
    const j = await fetch(`/api/admin/lottery/history/${r.id}`, { method: 'DELETE' }).then((x) => x.json());
    if (!j.ok) return message.error(j.error, 8);
    message.success(`已删除 ${r.issue} 期(${r.drawDate})—— 玩家端近期开奖里这一期已经不显示`);
    void reload();
  };

  const columns: Columns<Row> = [
    { title: '期号', dataIndex: 'issue', width: COL.tag, ellipsis: true, render: (v: string) => <span style={NUM}>{v}</span> },
    {
      title: '来源', dataIndex: 'source', width: COL.num,
      render: (v: Row['source']) => (v === 'draw' ? <Tag color="blue">正式期次</Tag> : <Tag>导入</Tag>),
    },
    { title: '开奖日期', dataIndex: 'drawDate', width: COL.tag, render: (v: string) => <span style={NUM}>{v}</span> },
    { title: '开奖号码', key: 'nums', width: COL.chain, render: (_: unknown, r: Row) => <span style={NUM}>{r.normals.join(' ')} + {r.special}</span> },
    { title: '生肖年', dataIndex: 'zodiacYear', width: COL.num, render: (z: string) => zl(z) },
    {
      // 这一格**恒定渲染一个元素**(admin-design:一格里元素数随数据变是「整页看着乱」的头号根因)。
      title: '玩家端', key: 'shown', width: COL.datetime,
      render: (_: unknown, r: Row) => (r.coveredByReal
        ? (
          <Tooltip title="这一天已有已开奖的正式期次,玩家端显示正式那一期、不显示这一条。留着不影响任何数;正式期次若被整期冲正,这一条会重新显示。">
            <Text type="secondary">已被真实期次覆盖</Text>
          </Tooltip>
        )
        : <Text>展示中</Text>),
    },
    { title: '最后修改人', dataIndex: 'updatedBy', width: COL_NAME, ellipsis: true, render: (v: string | null) => v ?? '—' },
    // 导入行 = 最后修改时间;正式期次 = 结算时间(它不在这里改)。
    { title: '修改 / 结算时间', dataIndex: 'updatedAt', width: COL.datetime, render: (v: string | null) => (v ? T.cell(v) : '—') },
    ...(canWrite ? [{
      title: '操作', key: 'ops', width: COL.ops(2), fixed: 'right' as const,
      render: (_: unknown, r: Row) => (!isImport(r)
        ? (
          <Tooltip title="正式期次的号码在「开奖录入 / 审核」录入,冲正在「期次管理」,这里只展示">
            <Text type="secondary">只读</Text>
          </Tooltip>
        )
        : (
        <Space>
          <Button size="small" onClick={() => setEditing(r)}>编辑</Button>
          <Popconfirm
            title={`删除 ${r.issue} 期(${r.drawDate})?`}
            description={<div style={{ maxWidth: 300 }}>删除后玩家端近期开奖与路单里这一期立刻消失。只是展示数据,不涉及任何资金。</div>}
            okText="删除" okButtonProps={{ danger: true }} cancelText="取消"
            onConfirm={() => remove(r)}
          >
            <Button size="small" danger>删除</Button>
          </Popconfirm>
        </Space>
        )),
    }] : []),
  ];

  return (
    <>
      <AdminTable<Row>
        // 正式期次与导入行来自两张表,id 可能撞
        rowKey={(r) => `${r.source}:${r.id}`}
        loading={loading}
        dataSource={rows}
        columns={columns}
        reload={reload}
        // 新建类主操作放**列表左上角**(admin-design 勘误 2026-09-08):导入出来的东西就出现在这张表里。
        headerTitle={canWrite ? <Button type="primary" onClick={() => setImportOpen(true)}>导入历史开奖</Button> : <Text type="secondary">导入、修改与删除需要「开奖录入」或「期次管理」权限</Text>}
        pagination={serverPagination(pg, (page, pageSize) => {
          const next = { ...pg, page, pageSize };
          setPg(next);
          void load(next);
        })}
        scroll={{ x: sumWidth(columns) }}
        locale={{ emptyText: <AdminEmpty
          text="还没有任何开奖记录(已开奖的正式期次与导入的历史都会列在这里)—— 新站开张时,导入一批官方历史号码,玩家页的上期号码、近期开奖与路单立刻有数据"
          action={canWrite ? () => setImportOpen(true) : undefined}
          actionLabel="导入历史开奖"
        /> }}
      />
      {canWrite && importOpen && (
        <ImportModal onClose={() => setImportOpen(false)} onDone={() => { setImportOpen(false); const first = { ...pg, page: 1 }; setPg(first); void load(first); }} />
      )}
      {canWrite && editing && (
        <EditModal row={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void reload(); }} />
      )}
    </>
  );
}

// ── 粘贴导入 ─────────────────────────────────────────────────────────────
function ImportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<HistoryPreview | null>(null);
  const [previewOf, setPreviewOf] = useState<string | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const stale = !!preview && previewOf !== text;

  const post = (action: 'preview' | 'import') => fetch('/api/admin/lottery/history', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, text }),
  }).then((r) => r.json());

  const doPreview = async () => {
    setBusy('preview');
    try {
      const j = await post('preview');
      if (!j.ok) return message.error(j.error, 8);
      setPreview(j.data); setPreviewOf(text);
    } finally { setBusy(null); }
  };
  const doImport = async () => {
    setBusy('import');
    try {
      const j = await post('import');
      if (!j.ok) return message.error(j.error, 8);
      if (!j.data.imported) {
        setPreview(j.data.preview); setPreviewOf(text);
        return message.error('提交时重新校验发现有错行,整批没有导入 —— 原因见下方预览', 8);
      }
      const range = j.data.range ? `(${j.data.range.from} ~ ${j.data.range.to})` : '';
      message.success(`已导入 ${j.data.count} 期${range},玩家端近期开奖已可见`);
      onDone();
    } finally { setBusy(null); }
  };

  const cols: Columns<HistoryPreviewRow> = [
    { title: '行', dataIndex: 'line', width: 60, render: (v: number) => <span style={NUM}>{v}</span> },
    { title: '期号', dataIndex: 'issue', width: COL.tag, ellipsis: true, render: (v: string | null) => v ?? '—' },
    { title: '开奖日期', dataIndex: 'drawDate', width: COL.tag, render: (v: string | null) => v ?? '—' },
    { title: '号码', key: 'nums', width: COL.chain, render: (_: unknown, r: HistoryPreviewRow) => (r.normals ? <span style={NUM}>{r.normals.join(' ')} + {r.special}</span> : '—') },
    { title: '生肖年', dataIndex: 'zodiacYear', width: COL.num, render: (z: string | null) => zl(z) },
    {
      title: '校验', key: 'check', width: COL_TEXT + 120,
      render: (_: unknown, r: HistoryPreviewRow) => (
        <div>
          {r.errors.length > 0
            ? r.errors.map((e) => <div key={e}><Text type="danger">{e}</Text></div>)
            : <Text type="success">可导入</Text>}
        </div>
      ),
    },
  ];

  return (
    <Modal
      open title="导入历史开奖" width={1000} onCancel={onClose} destroyOnHidden maskClosable={false}
      footer={[
        <Button key="cancel" onClick={onClose}>取消</Button>,
        <Button key="preview" loading={busy === 'preview'} disabled={!text.trim()} onClick={doPreview}>预览</Button>,
        <Button key="import" type="primary" loading={busy === 'import'} disabled={!preview?.ok || stale} onClick={doImport}>确认导入</Button>,
      ]}
    >
      <Paragraph type="secondary" style={{ marginBottom: 8 }}>
        每行一期:<b>期号 · 开奖日期(YYYY-MM-DD,香港日期)· 6 个正码 · 特码</b>,用空格、逗号或制表符分开(可直接从表格复制)。
        一批最多 500 行;<b>有任何一行错,整批不导入</b>。生肖年按「六合彩配置」里配的年份映射算,<b>那一年没配就不能导</b>,先去配置页补年界。
        已有已开奖正式期次的那一天不用导入(玩家端以正式期次为准)。
      </Paragraph>
      <Input.TextArea
        rows={8} value={text} onChange={(e) => setText(e.target.value)}
        placeholder={'26/020 2026-02-19 3 11 18 25 32 40 47\n26/019 2026-02-14 1 9 16 22 30 38 45'}
        style={{ fontVariantNumeric: 'tabular-nums' }}
      />
      {preview && (
        <div style={{ marginTop: 16 }}>
          {stale && <Alert type="info" showIcon style={{ marginBottom: 8 }} message="原文改过了,下面是改之前的预览 —— 请重新预览后再导入" />}
          {preview.batchError
            ? <Alert type="error" showIcon style={{ marginBottom: 8 }} message={preview.batchError} />
            : preview.errorCount > 0
              ? <Alert type="error" showIcon style={{ marginBottom: 8 }} message={`${preview.rows.length} 行里有 ${preview.errorCount} 行有错,整批不能导入 —— 改好原文后重新预览`} />
              : <Alert type="success" showIcon style={{ marginBottom: 8 }} message={`${preview.rows.length} 行全部可以导入`} />}
          <Table<HistoryPreviewRow>
            size="small" rowKey="line" pagination={false} dataSource={preview.rows} columns={cols}
            scroll={{ x: sumWidth(cols), y: 360 }}
            locale={{ emptyText: <AdminEmpty text="没有解析出任何一行 —— 每行写:期号 · 开奖日期 · 6 个正码 · 特码" /> }}
          />
        </div>
      )}
    </Modal>
  );
}

// ── 编辑 ─────────────────────────────────────────────────────────────────
function EditModal({ row, onClose, onDone }: { row: ImportRow; onClose: () => void; onDone: () => void }) {
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);

  // 回填长在弹窗组件自己的体里、用 layout effect(admin-design「配置页表单的回填时机 · 弹窗子形状」):
  // 普通 effect 会闪一帧空框,写在点击处又会在 `<Form>` 挂上之前调表单方法。
  useIsomorphicLayoutEffect(() => {
    const [n1, n2, n3, n4, n5, n6] = row.normals;
    form.setFieldsValue({ issue: row.issue, drawDate: row.drawDate, n1, n2, n3, n4, n5, n6, special: row.special });
  }, [row, form]);

  const submit = async () => {
    const v = await form.validateFields().catch(() => null);
    if (!v) return;
    setSaving(true);
    try {
      const body = { issue: String(v.issue).trim(), drawDate: String(v.drawDate).trim(), normals: [v.n1, v.n2, v.n3, v.n4, v.n5, v.n6].map(Number), special: Number(v.special) };
      const j = await fetch(`/api/admin/lottery/history/${row.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
      if (!j.ok) return message.error(j.error, 8);
      message.success(`已保存 ${body.issue} 期 · 生肖年 ${zl(j.data.zodiacYear)}`);
      onDone();
    } finally { setSaving(false); }
  };

  return (
    <Modal open title={`编辑历史开奖 · ${row.issue}`} onCancel={onClose} onOk={submit} okText="保存" confirmLoading={saving} destroyOnHidden width={560}>
      <Text type="secondary">改开奖日期会按「六合彩配置」当前的年份映射重算生肖年(新日期那一年没配会被拒),并重新检查期号与日期有没有重复。</Text>
      <Form form={form} layout="vertical" style={{ marginTop: 16 }}>
        <Space size="middle" wrap>
          <Form.Item name="issue" label="期号" rules={[{ required: true, whitespace: true, message: '期号不能为空' }]}>
            <Input style={{ width: 180 }} />
          </Form.Item>
          <Form.Item name="drawDate" label="开奖日期(香港日期)" rules={[{ required: true, pattern: /^\d{4}-\d{2}-\d{2}$/, message: '写成 YYYY-MM-DD' }]}>
            <Input style={{ width: 180 }} placeholder="YYYY-MM-DD" />
          </Form.Item>
        </Space>
        <Space size="small" wrap>
          {(['n1', 'n2', 'n3', 'n4', 'n5', 'n6'] as const).map((n, i) => (
            <Form.Item key={n} name={n} label={`正${'一二三四五六'[i]}`} rules={[{ required: true, message: '必填' }]}>
              <InputNumber min={1} max={49} precision={0} style={{ width: 70 }} />
            </Form.Item>
          ))}
          <Form.Item name="special" label="特码" rules={[{ required: true, message: '必填' }]}>
            <InputNumber min={1} max={49} precision={0} style={{ width: 70 }} />
          </Form.Item>
        </Space>
      </Form>
    </Modal>
  );
}
