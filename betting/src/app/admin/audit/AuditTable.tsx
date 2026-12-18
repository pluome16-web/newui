'use client';
import { AdminQueryFilter, AdminTable, AdminEmpty, AdminPageHeader, useAdminTime } from '@/components/admin';
import { COL, COL_IP, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { auditActionLabel, auditActionOptions, auditTargetTypeLabel, auditTargetTypeOptions } from '@/lib/auditActionLabels';
import { renderAuditDetail } from '@/lib/auditDetailSpec';
import { auditTargetFilterProblem } from '@/lib/adminAuditFilterSpec';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { App, Button, Card, Popover, Space, Tag, Tooltip, Typography } from 'antd';
import { ProFormDateRangePicker, ProFormSelect, ProFormText } from '@ant-design/pro-components';
import { queryDateRange, queryPick, queryText } from '@/lib/adminQuerySpec';
import { DownloadOutlined } from '@ant-design/icons';
import dayjs, { type Dayjs } from 'dayjs';

import type { ColumnsType } from 'antd/es/table';

const { Text } = Typography;

interface AuditLog {
  id: string;
  action: string;
  actor: string;
  // ⚠️ **两者都可以是 null**(库里就是可空的):`admin.login`、`admin.logout` 这类操作
  // 本来就没有作用对象。类型此前写成 `string`,是个谎言 —— 经 JSON 那条路它一直可能是
  // null,只是渲染出来是**一个空格子**,看起来像数据缺了。2026-08-27 服务端直出首屏时
  // 被 typecheck 当场撞出来。
  targetType: string | null;
  targetId: string | null;
  metadata: unknown;
  /** 来源 IP。系统任务 / 无请求上下文写的审计没有(null),显示「—」占位。 */
  ip: string | null;
  createdAt: string;
}

/**
 * 各列宽度:全部取自档位常量,`scroll.x` = 各列宽之和(admin-design:每列写 width、scroll.x 恰好等于列宽和)。
 * 「操作」两行(中文名 + 原始英文键)、「详情」一行(超出截断,悬停看全)—— **每格的元素数量恒定**,行高才不会逐行参差。
 */
const W = {
  time: COL.datetime,
  actor: COL_NAME,
  action: COL_TEXT,
  target: COL_NAME + 180,
  detail: COL_TEXT + 120,
  ip: COL_IP,
} as const;
const SCROLL_X = W.time + W.actor + W.action + W.target + W.detail + W.ip;

const ONE_LINE: CSSProperties = { display: 'block', maxWidth: '100%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };

/** 详情格:一行摘要(截断),悬停弹出逐行的「名称:值」与可展开的原文。渲染口径全在纯层 `auditDetailSpec`,这里不另算。 */
function DetailCell({ action, metadata, tzOffsetMin }: { action: string; metadata: unknown; tzOffsetMin: number }) {
  // 时刻类详情(导出的时间范围 · 锁定截止)按租户时区渲染,偏移与「时间」列同一份(`useAdminTime().tzOffsetMin`)。
  const d = renderAuditDetail(action, metadata, tzOffsetMin);
  const one = <Text type="secondary" style={{ ...ONE_LINE, fontSize: 12 }}>{d.summary}</Text>;
  // 没有内容(`—`)就不弹:弹一个空的浮层只会让人以为页面坏了
  if (d.lines.length === 0 && !d.raw) return one;
  return (
    <Popover
      placement="topLeft"
      mouseLeaveDelay={0.2}
      // 详情列在表格右半边(表格横向滚动、整张比视口宽):浮层贴着视口右缘时要**平移**回可视区,而不是被切掉一截
      // (实机 1350 宽:不设时浮层右缘超出视口 11px)。
      align={{ overflow: { adjustX: true, shiftX: 8 } }}
      overlayStyle={{ maxWidth: 'min(560px, calc(100vw - 32px))' }}
      content={(
        <div style={{ width: 'min(480px, calc(100vw - 64px))', fontSize: 12 }}>
          {d.lines.map(([label, value], i) => (
            <div key={`${label}-${i}`} style={{ display: 'flex', gap: 8, lineHeight: 1.7 }}>
              <span style={{ flex: '0 0 auto', color: 'rgba(0,0,0,0.45)' }}>{label}:</span>
              <span style={{ minWidth: 0, wordBreak: 'break-all' }}>{value}</span>
            </div>
          ))}
          {d.raw ? (
            <details style={{ marginTop: 8 }}>
              <summary style={{ cursor: 'pointer', color: 'rgba(0,0,0,0.45)' }}>展开原文</summary>
              <pre style={{ margin: '6px 0 0', maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontFamily: 'monospace' }}>{d.raw}</pre>
            </details>
          ) : null}
        </div>
      )}
    >
      {one}
    </Popover>
  );
}

export function AuditTable({ initialRows, initialHasMore, actions, targetTypes, defaultDays }: {
  // **首屏审计日志,服务端直出**(2026-08-27)。两侧页面各自取数,组件只有一份。
  initialRows?: AuditLog[];
  initialHasMore?: boolean;
  /** 动作下拉的选项,服务端按当前窗口 distinct 出来(不硬编码,新动作会自动出现)。 */
  actions?: string[];
  /** 对象类型下拉的选项,同样是服务端按当前窗口 distinct 出来的。 */
  targetTypes?: string[];
  defaultDays?: number;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rows, setRows] = useState<AuditLog[]>(initialRows ?? []);
  const [hasMore, setHasMore] = useState(!!initialHasMore);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [action, setAction] = useState<string | undefined>();
  const [actor, setActor] = useState('');
  // 对象类型 + 对象 ID **成对**生效(只填一个在提交前就拦下,接口也会 400)
  const [targetType, setTargetType] = useState<string | undefined>();
  const [targetId, setTargetId] = useState('');
  const [opts, setOpts] = useState<string[]>(actions ?? []);
  const [typeOpts, setTypeOpts] = useState<string[]>(targetTypes ?? []);
  const [exporting, setExporting] = useState(false);
  const days = defaultDays ?? 7;

  const params = useCallback((cursor?: AuditLog) => {
    const p = new URLSearchParams();
    if (range?.[0]) p.set('from', range[0].startOf('day').toISOString());
    if (range?.[1]) p.set('to', range[1].endOf('day').toISOString());
    if (action) p.set('action', action);
    if (actor.trim()) p.set('actor', actor.trim());
    if (targetType && targetId.trim()) { p.set('targetType', targetType); p.set('targetId', targetId.trim()); }
    // **游标两段一起给** —— 少给 id 的话同一毫秒的多行会在翻页边界重复或漏掉
    if (cursor) { p.set('cursorAt', cursor.createdAt); p.set('cursorId', cursor.id); }
    return p;
  }, [range, action, actor, targetType, targetId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/audit?${params().toString()}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setRows(json.data.logs);
      setHasMore(!!json.data.hasMore);
      // 动作下拉跟着窗口走:换了时间段,选项就是那段时间真的发生过的动作
      const f = await fetch(`/api/admin/audit?facet=actions&${params().toString()}`);
      const fj = await f.json();
      if (fj.ok) setOpts(fj.data.actions ?? []);
      const t = await fetch(`/api/admin/audit?facet=targetTypes&${params().toString()}`);
      const tj = await t.json();
      if (tj.ok) setTypeOpts(tj.data.targetTypes ?? []);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, params]);

  /**
   * 「加载更多」是**真按钮**,不只靠滚动自动加载 ——
   * `IntersectionObserver` 在某些环境里一次都不回调,只做自动的话列表永远停在第一页且零提示。
   */
  const loadMore = useCallback(async () => {
    const last = rows[rows.length - 1];
    if (!last) return;
    setMore(true);
    try {
      const res = await fetch(`/api/admin/audit?${params(last).toString()}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setRows((prev) => [...prev, ...json.data.logs]);
      setHasMore(!!json.data.hasMore);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setMore(false);
    }
  }, [rows, params, message]);

  /**
   * 导出 CSV(**当前已生效的筛选命中的全集**,不是当前页)。走 fetch + blob 而不是整页跳转:
   * 命中过多时接口拒绝并给一句人话(`命中 N 条,超过单次导出上限…`),整页跳转过去运营看到的是一页原始报错;
   * 这里读出来用 toast 说。筛选参数与列表同一个 `params()`(不带游标),服务端也是同一份解析 ——
   * 页面上看到的与导出来的是同一批行。导出本身会写一条审计(`audit.export`),不需要在这里做。
   */
  const exportCsv = useCallback(async () => {
    setExporting(true);
    try {
      const res = await fetch(`/api/admin/audit/export?${params().toString()}`);
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/csv')) {
        let reason = '导出失败';
        try { const j = await res.json(); if (j?.error) reason = j.error; } catch { /* 不是 JSON:用默认句 */ }
        throw new Error(reason);
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'audit.csv';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      message.success('已导出当前筛选下的全部记录(这次导出已记入审计日志)');
    } catch (e) {
      message.error(e instanceof Error ? e.message : '导出失败');
    } finally {
      setExporting(false);
    }
  }, [params, message]);

  // 首屏已由服务端直出,挂载时**不再重复拉一次**;点刷新/改筛选照常走接口。
  const seeded = useRef(!!initialRows);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    load();
  }, [load]);

  const columns: ColumnsType<AuditLog> = [
    {
      // **「时间」放第一列**(走查 #2):审计页最先要回答的是「什么时候」,放在最右边时 1350 / 1440 宽的屏要横滚才看得到。
      title: '时间',
      width: W.time,
      dataIndex: 'createdAt',
      render: (v: string) => T.cell(v),
    },
    {
      // 中文名在上、原始英文键在下(运营反查代码要用)。**两行恒定**,没登记的动作也是两行(第一行是「未登记的动作」)。
      title: '操作',
      dataIndex: 'action',
      width: W.action,
      render: (v: string) => {
        const name = auditActionLabel(v);
        return (
          <div style={{ lineHeight: 1.5 }}>
            <Tooltip title={name}>
              <Tag color="blue" style={{ ...ONE_LINE, margin: 0, width: 'fit-content' }}>{name}</Tag>
            </Tooltip>
            <Tooltip title={v}>
              <Text type="secondary" style={{ ...ONE_LINE, fontFamily: 'monospace', fontSize: 12 }}>{v}</Text>
            </Tooltip>
          </div>
        );
      },
    },
    { title: '操作者', dataIndex: 'actor', width: W.actor, ellipsis: true, render: (v: string) => <Text>{v}</Text> },
    {
      title: '对象',
      width: W.target,
      key: 'target',
      render: (_, l) => (
        // 对象 ID 2026-08-24 一度限宽以压表格总宽,**当日恢复完整显示**
        //(用户定「不刻意隐藏列,可以给横向滑动条」)。
        // **「可复制」保留下来** —— 那不是为压宽度加的,是这一列本来就缺的:
        // 运营查一条审计记录,下一步几乎总是拿这个 ID 去别处搜,原来只能手工选中长串 ID。
        // 没有作用对象时显示「—」而不是留白:留白读起来像「这条记录缺数据」,
        // 而事实是这类操作(登录/登出)本来就不作用在任何对象上。
        // **一行**(2026-09-21 T31 实机量出来的):此前 `Space` 允许换行,类型 + 25 位 ID 在这一列里放不下就折成两行,
        // 同页行高 67 / 88 参差 —— admin-design「一格里元素的数量不许随数据变」。现在类型不缩、ID 放不下才截断(悬停看全、可复制)。
        l.targetType || l.targetId ? (
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 4, minWidth: 0 }}>
            <Text type="secondary" style={{ flex: '0 0 auto' }}>{l.targetType ? auditTargetTypeLabel(l.targetType) : null}</Text>
            {l.targetId && (
              <Text type="secondary" copyable={{ text: l.targetId }} ellipsis={{ tooltip: l.targetId }} style={{ fontFamily: 'monospace', fontSize: 12, minWidth: 0 }}>
                {l.targetId}
              </Text>
            )}
          </div>
        ) : (
          <Text type="secondary">—</Text>
        )
      ),
    },
    {
      title: '详情',
      width: W.detail,
      key: 'detail',
      render: (_: unknown, l) => <DetailCell action={l.action} metadata={l.metadata} tzOffsetMin={T.tzOffsetMin} />,
    },
    {
      // 来源 IP(`writeAudit` 自己从请求头取)。系统任务 / 无请求上下文写的行没有 → 显示「—」占位,不整格消失。
      title: '来源 IP',
      width: W.ip,
      dataIndex: 'ip',
      render: (v: string | null) => (v
        ? <Tooltip title={v}><Text style={{ ...ONE_LINE, fontFamily: 'monospace', fontSize: 12 }}>{v}</Text></Tooltip>
        : <Text type="secondary">—</Text>),
    },
  ];

  // 空态文案:必须说清是**这个时间窗内**没有,不是没有记录 ——
  // 说成「没有记录」的话,平台运营(动作频率远低于租户)会得出"审计没在记东西"的结论。
  const emptyHint = range?.[0] || action || actor || targetType
    ? '这些筛选条件下没有记录 —— 放宽时间范围或清掉条件再看'
    : `最近 ${days} 天内没有操作记录 —— 更早的记录仍在,选一个时间范围即可看到`;

  return (
    <div>
      <AdminPageHeader
        title="审计日志"
        desc="后台操作的完整流水:谁在什么时候做了什么。只读,不可删改;记录永久保存,系统不会自动清理。"
        extra={(
          /* 导出放**页头**:判据是「这个按钮产出的东西会不会出现在下面那张表里」(admin-design 列表页标准形态表)——
             导出产出的是一个下载文件,不会出现在表里,所以留页头(游戏注单导出同一位置)。 */
          <Button icon={<DownloadOutlined />} loading={exporting} onClick={exportCsv}>导出 CSV</Button>
        )}
      />

      <Card>
        {/* 筛选:卡片内第一行,搜索框 320 + 下拉 130(admin-design.md 的列表页标准形态) */}
        {/* 筛选表单(2026-09-06「二档」)。这一页本来就是「填完点查询」的形态,
            只是查询按钮是手写的;换成规范表单后多了重置与响应式栅格。
            ⚠️ 这一页的日期口径与资金列表**不同**:它给后端的是起止**时刻**
            (`startOf/endOf day` 的 ISO),不是 `YYYY-MM-DD` —— 见下方 `params()`。
            所以这里把表单值还原成 dayjs 交回 `range`,换算仍由 `params()` 一处做。 */}
        <AdminQueryFilter
          onRefresh={load} refreshing={loading}
          onQuery={(v) => {
            const [from, to] = queryDateRange(v.range);
            // 对象类型与对象 ID 成对生效:只填一个就在这里拦下(接口也会 400),不静默忽略
            const problem = auditTargetFilterProblem(queryPick<string>(v.targetType), queryText(v.targetId));
            if (problem) { message.warning(problem); return; }
            setRange([from ? dayjs(from) : null, to ? dayjs(to) : null]);
            setAction(queryPick<string>(v.action));
            setActor(queryText(v.actor));
            setTargetType(queryPick<string>(v.targetType));
            setTargetId(queryText(v.targetId));
          }}
          onReset={() => { setRange(null); setAction(undefined); setActor(''); setTargetType(undefined); setTargetId(''); }}
        >
          <ProFormDateRangePicker name="range" label="时间范围" fieldProps={{ allowEmpty: [true, true] }} />
          <ProFormSelect name="action" label="动作类型" allowClear showSearch
            options={auditActionOptions(opts)} fieldProps={{ optionFilterProp: 'label' }} />
          <ProFormText name="actor" label="操作者" placeholder="邮箱 / 名称" />
          {/* 按对象筛:「某个玩家 / 某笔提现 / 某个活动」的全部操作。两项成对填才生效 */}
          {/* 对象类型下拉显示中文名、按大小写归一去重(2026-09-21 #1)——服务端按不区分大小写匹配同一个归一化值。 */}
          <ProFormSelect name="targetType" label="对象类型" allowClear showSearch
            options={auditTargetTypeOptions(typeOpts)} fieldProps={{ optionFilterProp: 'label' }} />
          <ProFormText name="targetId" label="对象 ID" placeholder="与对象类型成对填写" />
        </AdminQueryFilter>

        <AdminTable<AuditLog> ghost
          rowKey="id"
          loading={loading}
          dataSource={rows}
          columns={columns}
          locale={{ emptyText: <AdminEmpty text={emptyHint} /> }}
          // **不要前端 pagination** —— 它会让"翻到底"读起来像"这就是全部",
          // 而那正是本页此前的缺陷(服务端只给 100 条,界面对这 100 条分页)。
          pagination={false}
          scroll={{ x: SCROLL_X }}
        />

        {/* 到底与"还有更多"都要说清楚:静默停住会被读成"就这么多" */}
        <div style={{ textAlign: 'center', marginTop: 16 }}>
          {hasMore ? (
            <Button onClick={loadMore} loading={more}>加载更多</Button>
          ) : rows.length > 0 ? (
            <Space direction="vertical" size={4}>
              <Text type="secondary">没有更多了</Text>
              {!range?.[0] && (
                <Button type="link" size="small" onClick={() => setRange([null, null])}>
                  以上是最近 {days} 天;要看更早请选一个时间范围
                </Button>
              )}
            </Space>
          ) : null}
        </div>
      </Card>
    </div>
  );
}
