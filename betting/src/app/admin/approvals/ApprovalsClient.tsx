'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Alert, App, Button, Card, Input, Popconfirm, Select, Space, Tabs, Typography,
} from 'antd';
import { SettingOutlined } from '@ant-design/icons';
import {
  AdminTable, AdminPageHeader, AdminEmpty, FilterBar, StatusTag, useAdminTime, ReasonConfirmModal,
  useServerPage, serverPagination, applyPageParams, pageBeyondEnd, type ServerPageState,
} from '@/components/admin';
import { COL, COL_BRIEF, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { APPROVAL_ACTION_LABELS } from '@/lib/approvalLabels';
import { callJson, gateOffNote, type ApprovalConfigView, type SingleOperatorView } from './approvalsShared';

const { Text } = Typography;

// 审批待办(PRD 2026-08-02-approval-gate)。
//
// 三件事在这一页上必须成立,少一件就退回到「看起来正常但实际不可用」:
//   ① **自己提交的那条不进「待我审」,只在「我提交的」与「历史」里**(TW5,2026-09-21 PO 定):
//      在「我提交的」里它是灰态(说明为什么自己批不了)+ 可撤回,不是藏起来 —— 隐藏会让人以为申请丢了;
//   ② **失败原因必须看得见**(执行被业务拦住是正常结局,不是异常);
//   ③ **降低管控的设置变更要挂醒目告警条** —— 闸在防的那个人手里就有关闸的开关,
//      自举无解,只能让绕过变成一件被记录且显眼的事。

interface Row {
  id: string; actionKey: string; actionLabel: string; summary: string; detailHref: string | null;
  requestedByLabel: string; approvals: number; required: number; status: string;
  failReason: string | null; executedMeta: unknown; outcomeText: string | null; createdAt: string; resolvedAt: string | null;
  canApprove: boolean; blockedReason: string | null;
}

/** 等了多久 —— 待审列表按它排序置顶,积压要一眼看得出来。 */
function waited(from: string): string {
  const ms = Date.now() - new Date(from).getTime();
  const h = Math.floor(ms / 3_600_000);
  if (h < 1) return `${Math.max(1, Math.floor(ms / 60_000))} 分钟`;
  if (h < 24) return `${h} 小时`;
  return `${Math.floor(h / 24)} 天`;
}

// ── 表格列宽(2026-09-21 T42)────────────────────────────────────────────────
// 原来「内容」列没写 `width`(1350 屏上吞掉 883px)、`scroll.x` 写成 `'max-content'`(表格宽度不跟容器走),
// 而 admin-design 要求:**每一列都写 width、取自档位常量、`scroll.x` = 各列宽之和(数字)**。
// 三个页签共用同一套列,宽度只在下面这张表里写一遍,`scroll.x` 由它加出来 —— 不手写第二遍。
// 新增 / 删除一列时只改这一张表(`test/approvalsPageCompliance.test.ts` 钉着:每列的 `width` 都是 `W.<名>`、
// 每个名字恰好被一列用到)。
const W = {
  type: COL_NAME,     // 「群发站内信 / 公告」「客服协助重置密码」这类 8~9 个字的名字,原来的 140 放不下、会折成两行
  summary: COL_BRIEF, // 一句话摘要:给到常见长度就停,长的截断 + 悬停看全
  result: COL_TEXT,   // 失败原因 / 执行回写:同样一行 + 悬停
  by: COL_NAME,
  count: COL.tag,
  time: COL.datetime,
  status: COL.tag,
  ops: COL.ops(3),    // 「批准 / 驳回本次申请」或「灰态原因 + 撤回」,一律一行
} as const;
const LIST_X = Object.values(W).reduce((a, b) => a + b, 0);

/** 「审批设置」页的地址(2026-09-22 从本页拆出)。两处引用它:单人操作条的跳转链接、页头的入口按钮。 */
const SETTINGS_PATH = '/admin/approval-settings';

/**
 * 一格只放**一行**:放不下就截断,悬停看全文。
 * 行高逐行不齐是「整页看着乱」的头号根因(admin-design):原来的内容格按数据有无渲染第二、第三个元素,
 * 「我提交的」「历史」里同一页行高 48.6 / 67.8 / 90.3 混排。
 */
function OneLine({ text, type }: { text: string; type?: 'secondary' | 'danger' }) {
  return <Text type={type} ellipsis={{ tooltip: text }} style={{ display: 'block' }}>{text}</Text>;
}
const NONE = <Text type="secondary">—</Text>;

const OPS_ROW = { display: 'flex', alignItems: 'center', gap: 8, height: 24, minWidth: 0, flexWrap: 'nowrap' } as const;

/**
 * @param actionLabels 纳入审批闸的动作名,**由服务端页从注册表 `approvalSpec.APPROVAL_ACTIONS` 取来**
 *   (2026-09-18 T03)。页头说明原来手写「放行提现、调整余额、启用营销活动、群发消息」四类,
 *   而注册表早已是六类(手工补记充值、客服协助重置密码两类后加,说明没人跟着改)——
 *   从注册表渲染,加第七类时这句话自己就对。注册表那个文件带 `node:crypto`,客户端引不进来,所以由服务端递。
 * @param alwaysOnLabels 固定开启(不读审批总开关、始终要第二人批准)的那几类的名字,同样由服务端从注册表
 *   `approvalSpec.ALWAYS_ON_ACTION_KEYS` 取来(T41 走查前修复第 6 条:总开关关着时空态原写「操作都直接执行」,
 *   而差错单复核关闭等几类照样要第二人批)。
 */
export function ApprovalsClient({ actionLabels, alwaysOnLabels }: { actionLabels: string[]; alwaysOnLabels: string[] }) {
  const router = useRouter();
  const [cfg, setCfg] = useState<ApprovalConfigView | null>(null);
  const [cfgErr, setCfgErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'inbox' | 'mine' | 'history'>('inbox');

  const loadCfg = useCallback(async () => {
    setCfgErr(null);
    try { setCfg(await callJson('/api/admin/approvals/config')); }
    catch (e) { setCfgErr(e instanceof Error ? e.message : '加载失败'); }
  }, []);
  useEffect(() => { void loadCfg(); }, [loadCfg]);

  return (
    <>
      <AdminPageHeader
        title="审批待办"
        desc={`需要别人批准后才生效的操作都在这里,共 ${actionLabels.length} 类:${actionLabels.join('、')}。`}
        // 「审批设置」页 2026-09-22 拆出去了(总开关 / 各类需要几人批准)。
        // 这个按钮**不产出会出现在下面列表里的东西**(它是跳转,不是新建),所以留在页头
        // 而不是列表工具栏左侧(admin-design「新建类主操作」那条判据的反面)。
        extra={<Button icon={<SettingOutlined />} onClick={() => router.push(SETTINGS_PATH)}>审批设置</Button>}
      />
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        {cfgErr && (
          <Alert type="error" showIcon message="审批设置没加载出来" description={cfgErr}
            action={<Button size="small" onClick={() => void loadCfg()}>重试</Button>} />
        )}
        {cfg && <SingleOperatorBar s={cfg.singleOperator} />}
        <Card>
          {/* 切走即卸载(destroyOnHidden):切回来的页签从第 1 页重新取数,
              而不是停在上次翻到的页码、显示上次取的旧数据(2026-09-18 T03 服务端分页)。 */}
          <Tabs
            destroyOnHidden
            activeKey={tab}
            onChange={(k) => setTab(k as typeof tab)}
            items={[
              { key: 'inbox', label: '待我审', children: <ListTab tab="inbox" enabled={cfg?.enabled ?? false} alwaysOnLabels={alwaysOnLabels} /> },
              { key: 'mine', label: '我提交的', children: <ListTab tab="mine" enabled={cfg?.enabled ?? false} alwaysOnLabels={alwaysOnLabels} /> },
              { key: 'history', label: '历史', children: <ListTab tab="history" enabled={cfg?.enabled ?? false} alwaysOnLabels={alwaysOnLabels} /> },
            ]}
          />
        </Card>
      </Space>
    </>
  );
}

// ── 当前单人操作条(T44 · 决定 9)────────────────────────────────────────────
// 审批闸总开关默认关着,关着时很多动作是「一个人点了就直接执行」,而这一页原来完全没说 ——
// 运营以为有第二个人在把关。这条常驻,回答「现在哪几类没有第二个人确认」。
// 内容(哪几类、几类、文案)全由接口按**已保存的**配置、用运行时同一个 `requiredFor` 算好,这里只渲染。
function SingleOperatorBar({ s }: { s: SingleOperatorView }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  if (s.tone === 'calm') return <Alert type="success" showIcon message={s.headline} />;
  return (
    <Alert
      type="warning" showIcon
      message={s.headline}
      description={open ? s.detail : undefined}
      action={
        <Space size={12}>
          <Button size="small" type="link" onClick={() => setOpen((o) => !o)}>{open ? '收起' : '点开看全部'}</Button>
          {/* 2026-09-22 拆页:这里原来是滚到同一页下方设置卡的锚点链接,现在设置卡在独立页面,
              直接跳转过去(不再是同页锚点)。 */}
          <a href={SETTINGS_PATH} onClick={(e) => { e.preventDefault(); router.push(SETTINGS_PATH); }}>
            调整审批设置
          </a>
        </Space>
      }
    />
  );
}

// ── 列表 ────────────────────────────────────────────────────────────────────
const EMPTY: Record<string, string> = {
  inbox: '没有等你审批的申请。别人提交需要批准的操作时,会出现在这里。',
  mine: '你还没有提交过需要审批的操作。审批闸开着时,放行提现、调余额这类动作会先到这里排队。',
  history: '还没有已处理的申请。批准、驳回、撤回、过期的记录都会留在这里(近 90 天)。',
};

/** 「操作类型」下拉的选项 —— 直接取零依赖叶子 `approvalLabels` 的键值对,不许自己另造一份文案。 */
const ACTION_TYPE_OPTIONS = Object.entries(APPROVAL_ACTION_LABELS).map(([value, label]) => ({ value, label }));

function ListTab({ tab, enabled, alwaysOnLabels }: { tab: 'inbox' | 'mine' | 'history'; enabled: boolean; alwaysOnLabels: string[] }) {
  const T = useAdminTime();
  // T41 第 10 条①:用 `App.useApp()` 的 message(吃得到后台主题上下文),不用 antd 的静态方法 —— 静态方法在控制台报
  // 「Static function can not consume context like dynamic theme」(与限额页 T39 同一做法)。
  const { message } = App.useApp();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // 服务端分页(2026-09-18 T03):原来一次取全表再在前端翻,「我提交的」「历史」只增不减。
  const { state: page, setState: setPage } = useServerPage();
  // 筛选(2026-09-22):操作类型三个页签都要;提交人只在「待我审」「历史」显示 ——
  // 「我提交的」这个页签本来就是「当前操作员自己提交的」,提交人筛选对它没有意义。
  const [f, setF] = useState<{ actionKey?: string; requestedBy?: string }>({});

  // 页码**显式传入**,不给默认值(默认值会被 useCallback 记成首次渲染那一份)。
  const load = useCallback(async (pg: ServerPageState) => {
    setErr(null);
    try {
      const qs = new URLSearchParams({ tab });
      if (f.actionKey) qs.set('actionKey', f.actionKey);
      if (f.requestedBy) qs.set('requestedBy', f.requestedBy);
      const fetchPage = async (p: ServerPageState) =>
        (await callJson(`/api/admin/approvals?${applyPageParams(qs, p).toString()}`)) as { rows: Row[]; total?: number };
      let d = await fetchPage(pg);
      // 在末页批完 / 驳回 / 撤回最后一条之后那一页就不存在了 —— 退到新的末页,
      // 否则显示空态「没有等你审批的申请」,而其实前面几页还有。
      const back = pageBeyondEnd(pg, d.total ?? 0);
      if (back !== null) d = await fetchPage({ ...pg, page: back });
      setRows(d.rows);
      setPage((s) => ({ ...s, ...(back !== null ? { page: back } : {}), total: d.total ?? 0 }));
    } catch (e) { setErr(e instanceof Error ? e.message : '加载失败'); setRows([]); }
  }, [tab, f, setPage]);
  // 挂载即取第 1 页;筛选条件一变(`f` 变 → `load` 变)同样回到第 1 页 ——
  // 停在原页码上,新条件下那一页可能不存在(页签切走即卸载,所以换页签也是回第 1 页)。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load({ ...page, page: 1 }); }, [load]);

  const act = async (id: string, action: 'approve' | 'reject' | 'cancel', reason?: string) => {
    setBusy(id);
    try {
      const d = await callJson('/api/admin/approvals', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, id, ...(reason ? { reason } : {}) }),
      });
      if (action === 'approve') {
        if (d.status === 'APPROVED') message.success('已批准并执行');
        else if (d.status === 'FAILED') message.warning(`已批准,但执行没成功:${d.failReason ?? '原因见列表'}`);
        else message.success(`已记录你的批准(${d.approvals}/${d.required}),还差 ${d.required - d.approvals} 人`);
      } else {
        message.success(action === 'reject' ? '已驳回本次申请' : '已撤回');
      }
      await load(page);
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
    finally { setBusy(null); }
  };

  // 差错关单(`recon.exceptionClose`)驳回必须填原因(T4,PRD §4.2)——其余动作仍是 Popconfirm 直接驳回。
  const [rejectReasonRow, setRejectReasonRow] = useState<Row | null>(null);

  // 条件 ≤3(操作类型 + 提交人),按 admin-design 用 FilterBar 平铺,不上 AdminQueryFilter。
  const filterBar = (
    <FilterBar onRefresh={() => load(page)} refreshing={rows === null}>
      <Select allowClear showSearch placeholder="操作类型" style={{ width: 220 }}
        value={f.actionKey}
        optionFilterProp="label"
        options={ACTION_TYPE_OPTIONS}
        onChange={(v: string | undefined) => setF((s) => ({ ...s, actionKey: v }))}
      />
      {tab !== 'mine' && (
        <Input.Search allowClear placeholder="按提交人搜索" style={{ width: 240 }}
          defaultValue={f.requestedBy}
          onSearch={(v) => setF((s) => ({ ...s, requestedBy: v.trim() || undefined }))}
        />
      )}
    </FilterBar>
  );

  if (err) {
    return (
      <>
        {filterBar}
        <Alert type="error" showIcon message="没加载出来" description={err}
          action={<Button size="small" onClick={() => void load(page)}>重试</Button>} />
      </>
    );
  }
  if (rows && rows.length === 0) {
    const hasFilter = !!(f.actionKey || f.requestedBy);
    return (
      <>
        {filterBar}
        <AdminEmpty text={hasFilter
          ? '没有符合当前筛选条件的申请,换个条件试试。'
          : (enabled ? EMPTY[tab] : `${EMPTY[tab]}${gateOffNote(alwaysOnLabels)}`)} />
      </>
    );
  }

  return (
    <>
      {filterBar}
    <AdminTable ghost rowKey="id" loading={rows === null} dataSource={rows ?? []}
      scroll={{ x: LIST_X }}
      pagination={serverPagination(page, (p, ps) => {
        const next = { ...page, page: p, pageSize: ps };
        setPage(next);
        void load(next);
      })}
      columns={[
        { title: '操作类型', dataIndex: 'actionLabel', width: W.type, render: (l: string) => <OneLine text={l} /> },
        {
          // 一格恒定两行:摘要(单行截断 + 悬停)与「查看详情」(没有链接时占位「—」)。
          // 执行失败的原因**必须看得见** —— 静默失败是这套系统最坏的形态 —— 所以它单独成下一列,不挤在这一格里。
          title: '内容', dataIndex: 'summary', width: W.summary,
          render: (s: string, r: Row) => (
            <Space direction="vertical" size={2} style={{ display: 'flex' }}>
              <OneLine text={s} />
              {r.detailHref ? <a href={r.detailHref} target="_blank" rel="noreferrer">查看详情 →</a> : NONE}
            </Space>
          ),
        },
        {
          title: '结果说明', width: W.result,
          render: (_: unknown, r: Row) => {
            if (r.failReason) return <OneLine text={r.failReason} type="danger" />;
            // 一句人话由服务端按 `approvalOutcomeText` 算好(那条链上有 node:crypto,浏览器引不进来);**绝不把执行回写原样摆出来**。
            if (r.outcomeText) return <OneLine text={r.outcomeText} type="secondary" />;
            return NONE;
          },
        },
        { title: '提交人', dataIndex: 'requestedByLabel', width: W.by, render: (l: string) => <OneLine text={l} /> },
        {
          title: '已批 / 需要', width: W.count,
          render: (_: unknown, r: Row) => `${r.approvals} / ${r.required}`,
        },
        {
          title: tab === 'history' ? '处理时间' : '等待时长', width: W.time,
          render: (_: unknown, r: Row) =>
            tab === 'history' ? T.cell(r.resolvedAt) : <Text>{waited(r.createdAt)}</Text>,
        },
        { title: '状态', width: W.status, render: (_: unknown, r: Row) => <StatusTag status={r.status} /> },
        {
          title: '操作', width: W.ops, fixed: 'right',
          // 每一行的操作格都是同一个 24px 高的单行容器:有按钮(24)、有灰态说明(22)、只有「—」(22)的行,
          // 行高才不会各差几像素。
          render: (_: unknown, r: Row) => {
            if (r.status !== 'PENDING') return <div style={OPS_ROW}>{NONE}</div>;
            return (
              <div style={OPS_ROW}>
                {r.canApprove ? (
                  <>
                    <Popconfirm title="确认批准?" description="达到所需人数后会立即执行。" onConfirm={() => act(r.id, 'approve')}>
                      <Button type="primary" size="small" style={{ flex: 'none' }} loading={busy === r.id}>批准</Button>
                    </Popconfirm>
                    {/* 差错关单驳回必须写原因(T4,PRD §4.2)——单子退回「处理中」,时间线要能看出为什么没批。
                        其余动作驳回仍是 Popconfirm,原因选填(是否全局必填是另一件产品事,不在本单)。 */}
                    {r.actionKey === 'recon.exceptionClose' ? (
                      <Button size="small" danger style={{ flex: 'none' }} loading={busy === r.id} onClick={() => setRejectReasonRow(r)}>
                        驳回本次申请
                      </Button>
                    ) : (
                      <Popconfirm
                        title="驳回本次申请?"
                        description="只是这次操作不通过,原业务不受影响。"
                        onConfirm={() => act(r.id, 'reject')}
                      >
                        <Button size="small" danger style={{ flex: 'none' }} loading={busy === r.id}>驳回本次申请</Button>
                      </Popconfirm>
                    )}
                  </>
                ) : (
                  // **灰态而不是隐藏** —— 藏起来会让提交人以为申请丢了
                  <Text type="secondary" ellipsis={{ tooltip: r.blockedReason ?? '—' }} style={{ flex: '1 1 0', minWidth: 0, fontSize: 12 }}>
                    {r.blockedReason ?? '—'}
                  </Text>
                )}
                {tab === 'mine' && (
                  <Popconfirm title="撤回这条申请?" onConfirm={() => act(r.id, 'cancel')}>
                    <Button size="small" style={{ flex: 'none' }} loading={busy === r.id}>撤回</Button>
                  </Popconfirm>
                )}
              </div>
            );
          },
        },
      ]}
    />
    <ReasonConfirmModal
      open={!!rejectReasonRow}
      title="驳回差错关单申请"
      okText="驳回"
      reasonLabel="驳回原因"
      placeholder="写清楚为什么不批准,单子会带着这条原因退回「处理中」"
      onCancel={() => setRejectReasonRow(null)}
      onOk={async (reason) => {
        const id = rejectReasonRow!.id;
        setRejectReasonRow(null);
        await act(id, 'reject', reason);
      }}
    >
      {rejectReasonRow ? <OneLine text={rejectReasonRow.summary} /> : null}
    </ReasonConfirmModal>
    </>
  );
}
