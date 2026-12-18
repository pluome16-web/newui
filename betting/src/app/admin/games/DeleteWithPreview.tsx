'use client';
import { useCallback, useState, type ReactNode } from 'react';
import { App, Alert, Button, Descriptions, Modal, Space, Table, Tag, Typography } from 'antd';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import type { PlanMove, PlanPrice, TenantPlan } from '@/lib/categoryDeletePlanSpec';

// 删一级分类 / 删自建二级的**预演确认弹窗**(PRD `2026-09-14-category-delete-venue-cleanup` §3.4)。
//
// 原来是一句 Popconfirm「删除该分类?使用中的游戏将回退默认分类」—— 那句话还说错了
// (游戏回落的是平台指派,不是「默认分类」),更要紧的是它什么都没让运营看见:
// 删一级会让它下面的游戏**换到另一行场馆、按那一行的价**算返水 / 打码 / 系数。
// 这个弹窗把那份清单摆出来,运营确认的是**这一份**清单 —— 确认时带回指纹,
// 服务端锁内重算、对不上就拒绝(`lib/categoryDelete.ts`)。
//
// 数据全部来自预演接口,**这里不算任何一格**(价格由服务端喂的是生效值总览同一批函数)。
//
// ⚠️ **场馆名后面必须带一级类别名**(2026-09-14 实机撞到):自动行 2026-09-11 起只写厂商名,
// 同一厂商在两个一级下的行同名 —— 不带的话清单写着「JILI → JILI」,运营看不出换到了哪一行。

const { Text } = Typography;

interface PreviewData {
  digest: string;
  tenants: TenantPlan[];
  blocked: boolean;
  refusalLines: string[];
}

const pct = (bps: number) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`;

function rebateText(p: PlanPrice['rebate']): string {
  switch (p.status) {
    case 'unassigned': return '未归属 · 不返水';
    case 'excluded': return '排除 · 不返水';
    case 'unpriced': return '未定价 · 不返水';
    case 'priced': return p.minBps === p.maxBps ? pct(p.minBps) : `${pct(p.minBps)}–${pct(p.maxBps)}`;
  }
}

function wagerText(p: PlanPrice['wager']): string {
  switch (p.status) {
    case 'unassigned': return '未归属 · 0%';
    case 'excluded': return '排除 · 0%';
    case 'priced': return pct(p.actualBps);
  }
}

const arrow = (a: string, b: string) => (a === b ? <Text>{a}</Text> : <Text>{a} → <Text strong>{b}</Text></Text>);

/** 「场馆名 · 一级类别」—— 同名自动行靠后半截区分。 */
const venueLabel = (v: { name: string; categoryLabel: string } | null) => (v ? `${v.name} · ${v.categoryLabel}` : '未归属');

export function DeleteWithPreview({ title, previewUrl, deleteUrl, withTenant, onDone, renderTrigger }: {
  title: string;
  /** 预演接口(GET)。 */
  previewUrl: string;
  /** 删除接口(DELETE),带上预演给的指纹。 */
  deleteUrl: (digest: string) => string;
  /** 平台侧删除:影响多个租户,清单按租户分组显示。 */
  withTenant: boolean;
  onDone: () => void;
  renderTrigger: (open: () => void) => ReactNode;
}) {
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<PreviewData | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(previewUrl);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '预演失败');
      setData(json.data as PreviewData);
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : '预演失败');
    } finally {
      setLoading(false);
    }
  }, [previewUrl]);

  const show = () => { setOpen(true); void load(); };

  const confirm = async () => {
    if (!data) return;
    setDeleting(true);
    try {
      const res = await fetch(deleteUrl(data.digest), { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) {
        message.error(json.error || '删除失败');
        // 「情况变了」或新出现拒绝项:把最新的清单摆出来,让运营重新看过再决定。
        if (res.status === 409) void load();
        return;
      }
      const r = json.data as { deletedRows: number; createdRows: number; movedGames: number };
      message.success(`已删除:收掉 ${r.deletedRows} 行场馆,新建 ${r.createdRows} 行,${r.movedGames} 款游戏换了场馆`);
      setOpen(false);
      onDone();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '删除失败');
    } finally {
      setDeleting(false);
    }
  };

  const plans = data?.tenants ?? [];
  const sum = (f: (p: TenantPlan) => number) => plans.reduce((n, p) => n + f(p), 0);
  const moves = plans.flatMap((p) => p.moves.map((m) => ({ ...m, tenantLabel: p.tenantLabel, tenantId: p.tenantId })));
  const changedPrice = moves.filter((m) => m.priceChanged).length;
  const counts = {
    deleted: sum((p) => p.deleteRows.length),
    created: sum((p) => p.createRows.length),
    realigned: sum((p) => p.realignRows.length),
    keys: sum((p) => p.configKeys.length),
  };

  const moveColumns = [
    ...(withTenant ? [{ title: '租户', dataIndex: 'tenantLabel', width: COL_NAME }] : []),
    { title: '游戏', dataIndex: 'gameName', width: COL_NAME, ellipsis: true },
    {
      title: '场馆', key: 'venue', width: COL_TEXT + COL.tag,
      render: (_: unknown, m: PlanMove) => (
        <Space size={4} wrap>
          <Text>{venueLabel(m.from)} →</Text>
          <Text strong>{venueLabel(m.to)}</Text>
          {m.to?.created && <Tag color="orange" style={{ marginInlineEnd: 0 }}>新建 · 返水 0</Tag>}
        </Space>
      ),
    },
    { title: '返水', key: 'rebate', width: COL_TEXT, render: (_: unknown, m: PlanMove) => arrow(rebateText(m.before.rebate), rebateText(m.after.rebate)) },
    { title: '打码贡献', key: 'wager', width: COL.tag, render: (_: unknown, m: PlanMove) => arrow(wagerText(m.before.wager), wagerText(m.after.wager)) },
    { title: '有效投注系数', key: 'coef', width: COL.tag, render: (_: unknown, m: PlanMove) => arrow(pct(m.before.coefBps), pct(m.after.coefBps)) },
  ];
  const moveScrollX = moveColumns.reduce((n, c) => n + c.width, 0);

  const tenantPrefix = (p: TenantPlan) => (withTenant ? `${p.tenantLabel} · ` : '');

  // 明细只列**有内容**的那几项 —— 空着的一行看着像没加载出来(2026-09-14 实机)。
  const detailItems: Array<{ key: string; label: string; children: ReactNode }> = [];
  if (counts.deleted > 0) {
    detailItems.push({
      key: 'deleted', label: '收掉的场馆行',
      children: plans.flatMap((p) => p.deleteRows.map((r) => <Tag key={`${p.tenantId}:${r.key}`}>{tenantPrefix(p)}{r.name} · {r.categoryLabel}</Tag>)),
    });
  }
  if (counts.created > 0) {
    detailItems.push({
      key: 'created', label: '新建的回落行',
      children: plans.flatMap((p) => p.createRows.map((r) => <Tag key={`${p.tenantId}:${r.key}`} color="orange">{tenantPrefix(p)}{r.name} · {r.categoryLabel}</Tag>)),
    });
  }
  if (counts.realigned > 0) {
    detailItems.push({
      key: 'realigned', label: '对齐的单游戏行',
      children: plans.flatMap((p) => p.realignRows.map((r) => <Tag key={`${p.tenantId}:${r.key}`}>{tenantPrefix(p)}{r.name}:{r.from} → {r.to}</Tag>)),
    });
  }
  if (counts.keys > 0) {
    detailItems.push({
      key: 'keys', label: '清掉的价格配置',
      children: plans.flatMap((p) => p.configKeys.map((k) => <Tag key={`${p.tenantId}:${k.path}`}>{tenantPrefix(p)}{k.path}</Tag>)),
    });
  }

  return (
    <>
      {renderTrigger(show)}
      <Modal
        open={open}
        title={title}
        // 换价表不撤列(后台规范:放不下就加宽,不拿信息换宽度)—— 弹窗跟着表宽走,免得常驻一根横滚条。
        width={Math.max(1080, moveScrollX + 80)}
        destroyOnHidden
        onCancel={() => setOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setOpen(false)}>取消</Button>,
          <Button key="ok" danger type="primary" loading={deleting}
            disabled={loading || !data || data.blocked} onClick={() => void confirm()}>
            确认删除
          </Button>,
        ]}
      >
        {loading && <Text type="secondary">正在计算这次删除会影响哪些场馆、游戏与价格……</Text>}
        {!loading && error && <Alert type="error" showIcon message="算不出删除的影响,暂时不能删" description={error} />}
        {!loading && data && (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            {data.blocked && (
              <Alert type="error" showIcon message="有下面这些情况,不能删除"
                description={<ul style={{ margin: 0, paddingInlineStart: 18 }}>{data.refusalLines.map((l) => <li key={l}>{l}</li>)}</ul>} />
            )}
            {!data.blocked && plans.length === 0 && (
              <Alert type="info" showIcon message="这次删除不影响任何场馆、游戏或价格配置" />
            )}
            {plans.length > 0 && (
              <Descriptions size="small" column={3} bordered>
                {withTenant && <Descriptions.Item label="受影响租户">{plans.length} 个</Descriptions.Item>}
                <Descriptions.Item label="换场馆的游戏">{moves.length} 款(其中换价 {changedPrice} 款)</Descriptions.Item>
                <Descriptions.Item label="收掉的场馆行">{counts.deleted} 行</Descriptions.Item>
                <Descriptions.Item label="清掉的价格配置">{counts.keys} 条</Descriptions.Item>
                {counts.created > 0 && <Descriptions.Item label="新建的回落行">{counts.created} 行</Descriptions.Item>}
                {counts.realigned > 0 && <Descriptions.Item label="对齐的单游戏行">{counts.realigned} 行</Descriptions.Item>}
              </Descriptions>
            )}
            {moves.length > 0 && (
              <div>
                <Text strong>这些游戏会换到另一行场馆,按那一行的价算</Text>
                {counts.created > 0 && (
                  <div><Text type="secondary">标「新建」的是本次当场建出的场馆行,还没有任何费率配置 —— 返水不发,打码与系数按 100%。需要返水请删完到返水规则页给它定价。</Text></div>
                )}
                <Table
                  rowKey={(m) => `${m.tenantId}:${m.gameCode}`}
                  size="small"
                  style={{ marginTop: 8 }}
                  dataSource={[...moves].sort((a, b) => Number(b.priceChanged) - Number(a.priceChanged))}
                  columns={moveColumns}
                  scroll={{ x: moveScrollX, y: 320 }}
                  pagination={false}
                />
              </div>
            )}
            {detailItems.length > 0 && <Descriptions size="small" column={1} bordered items={detailItems} />}
          </Space>
        )}
      </Modal>
    </>
  );
}
