'use client';
import { AdminEmpty, fmtUsd } from '@/components/admin';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Input, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { useAdminTime } from '@/components/admin';
import type { ColumnsType } from 'antd/es/table';
import { COL_NOTE, sumColumnWidths } from '@/lib/adminColumnWidths';

const { Title, Text } = Typography;

// 机制预算配置面(T5)。护栏在 T3 就建好了,但没有这个页面之前它是**死代码** ——
// 没人能设额度,checkBudget 永远走「无行 = 无限额」那条分支。
//
// 两条刻意的取舍:
//  · scopeKey 由后端固定给出,页面**不提供新增/自由输入** —— 自由文本会写出一条永远
//    不被任何发放路径命中的"幽灵预算",后台看着配了、实际毫无作用。
//  · 只显示已发额度,**不提供清零** —— 已发是累计毛额的权威计数点,清零会让敞口
//    静默翻倍。想重新起算只能开新机制,不能抹计数。

interface BudgetRow {
  scopeKey: string;
  label: string;
  hint: string;
  mode: string;
  budgetCents: string | null;
  grantedCents: string;
  remainingCents: string | null;
  exhausted: boolean;
  blocked24h: number;
  lastBlockedAt: string | null;
}

// 活动预算(rule 档)在本页只用来数一个数、指个路,配置入口已挪到「营销活动」页
// (见下方那段说明)。所以这里只声明还用得到的字段。
interface RuleBudgetRow { ruleId: string }

// 金额一律走共用件(2026-09-01 后台金额普查):此前这里是私有的 `Number(cents)/100`,
// **浮点参与金额换算**,而资金规范第一条就禁止它;大额还会掉精度。`fmtUsd` 走 BigInt。
const usd = (cents: string | null) => fmtUsd(cents);

/** 服务端额度 → 输入框草稿(与修前同一写法:`null` = 留空 = 无限额)。 */
const draftOf = (r: BudgetRow) => (r.budgetCents === null ? '' : (Number(r.budgetCents) / 100).toFixed(2));

export function RewardBudgetForm() {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rows, setRows] = useState<BudgetRow[]>([]);
  const [ruleRows, setRuleRows] = useState<RuleBudgetRow[]>([]);
  const [semantics, setSemantics] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);

  // ── 草稿按行回填(X10,2026-12-21)──────────────────────────────────────────────
  // 修前某一行点「保存」成功后 `await load()`:翻骨架屏 + 用服务端值重建**所有行**的草稿,
  // 运营改了 A、B 两行只存 A,B 行的输入被悄悄换回旧值(X10 修前实机复现)。
  // 现在:首次加载回填全部行;保存某一行成功后静默重读(不翻骨架屏),表格数据(已发 / 剩余 / 状态)全刷新,
  // **草稿只回填被保存的那一行**。
  //
  // 与 T09d `SettingsForm` / X8 `MailForm` 的关系(合入清单第 6 条):
  //  · **相同的一半**:保存后只静默换展示数据,不整页回填;该回填的只有首次加载与被保存的那一块自己。
  //  · **刻意不同的一半**:那两页是 antd `Form` + `refillWanted` 闸住整表 `setFieldsValue`;这里的草稿是
  //    一张按 `scopeKey` 索引的本地表,「整表写」与「只写一行」本来就能分开写,用不着开关 ——
  //    闸住整表等于连被保存那一行也不回显(服务端会把 `5` 规范成 `5.00`)。
  //  · 收敛条件:这张表若改成 antd `Form`(EditableTable),改用那两页的 `refillWanted` 写法。
  const fetchBudgets = useCallback(async (): Promise<BudgetRow[]> => {
    const res = await fetch('/api/admin/reward-budgets');
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || '加载失败');
    const list: BudgetRow[] = json.data.budgets;
    setRows(list);
    setRuleRows(json.data.ruleBudgets ?? []);
    setSemantics(json.data.semantics ?? '');
    return list;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await fetchBudgets();
      setDrafts(Object.fromEntries(list.map((r) => [r.scopeKey, draftOf(r)])));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, fetchBudgets]);

  useEffect(() => { void load(); }, [load]);

  async function save(scopeKey: string) {
    const raw = (drafts[scopeKey] ?? '').trim();
    if (raw !== '' && !/^\d+(\.\d{1,2})?$/.test(raw)) { message.error('金额格式错误(最多两位小数)'); return; }
    setSaving(scopeKey);
    try {
      const res = await fetch('/api/admin/reward-budgets', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ target: 'scope', scopeKey, budget: raw === '' ? null : raw }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      message.success(raw === '' ? '已设为无限额' : '已保存');
      const list = await fetchBudgets();
      const saved = list.find((r) => r.scopeKey === scopeKey);
      if (saved) setDrafts((p) => ({ ...p, [scopeKey]: draftOf(saved) }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(null);
    }
  }

  const budgetCols: ColumnsType<BudgetRow> = [
    {
      // 机制名 + 硬顶/宽松标签 + 一句说明;说明是运营判断这条额度是什么的依据,走 `COL_NOTE` 换行读全。
      title: '机制',
      dataIndex: 'label',
      width: COL_NOTE,
      render: (label: string, r) => (
        <Space direction="vertical" size={0}>
          <Space size={6}>
            <Text strong>{label}</Text>
            {/* 强度是机制属性、不可配 —— 标出来是为了让运营知道这条额度是硬顶还是观测值 */}
            <Tooltip title={r.mode === 'strict' ? '严格模式:行锁内复检,实测零超发' : '宽松模式:读快照判。突发并发下同一批在途请求会一起放行,额度是观测目标而非硬顶'}>
              <Tag color={r.mode === 'strict' ? 'green' : 'orange'}>{r.mode === 'strict' ? '硬顶' : '宽松'}</Tag>
            </Tooltip>
          </Space>
          <Text type="secondary" style={{ fontSize: 12 }}>{r.hint}</Text>
        </Space>
      ),
    },
    {
      title: '已发放(累计)',
      dataIndex: 'grantedCents',
      width: 130,
      render: (v: string) => <Text style={{ fontVariantNumeric: 'tabular-nums' }}>{usd(v)}</Text>,
    },
    {
      title: '剩余',
      dataIndex: 'remainingCents',
      width: 130,
      render: (v: string | null, r) =>
        r.budgetCents === null
          ? <Tag>无限额</Tag>
          : <Text type={r.exhausted ? 'danger' : undefined} style={{ fontVariantNumeric: 'tabular-nums' }}>{usd(v)}</Text>,
    },
    {
      title: '状态',
      width: 150,
      render: (_, r) => (
        <Space direction="vertical" size={2}>
          {r.exhausted ? <Tag color="red">额度已耗尽</Tag> : <Tag color="green">正常</Tag>}
          {/* 拦截计数是"护栏在生效还是在误伤"的唯一线上信号 */}
          {r.blocked24h > 0 && (
            <Tooltip title={r.lastBlockedAt ? `最近一次:${T.dateTime(r.lastBlockedAt)}` : undefined}>
              <Tag color="orange">24h 拦截 {r.blocked24h} 笔</Tag>
            </Tooltip>
          )}
        </Space>
      ),
    },
    {
      title: '额度上限(USD)',
      width: 260,
      render: (_, r) => (
        <Space.Compact style={{ width: '100%' }}>
          <Input
            value={drafts[r.scopeKey] ?? ''}
            placeholder="留空 = 无限额"
            onChange={(e) => setDrafts((p) => ({ ...p, [r.scopeKey]: e.target.value }))}
            onPressEnter={() => void save(r.scopeKey)}
          />
          <Button type="primary" loading={saving === r.scopeKey} onClick={() => void save(r.scopeKey)}>保存</Button>
        </Space.Compact>
      ),
    },
  ];

  return (
    <Card loading={loading}>
      <Title level={5} style={{ marginTop: 0 }}>营销机制预算</Title>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message="额度语义"
        description={
          <Space direction="vertical" size={2}>
            <Text>{semantics}</Text>
            <Text type="secondary">留空 = 不设上限。以上是机制级预算;单个活动的预算在「营销活动」页按活动设置,不在此处。</Text>
          </Space>
        }
      />
      <Table<BudgetRow>
        rowKey="scopeKey"
        dataSource={rows}
        pagination={false}
        locale={{ emptyText: <AdminEmpty text="还没有配置预算档。未配置的档位一律停发(fail-closed),不是不限额。" /> }}
        size="middle"
        scroll={{ x: sumColumnWidths(budgetCols) }}
        columns={budgetCols}
      />

      {/* ── 活动预算已迁至「营销活动」页(2026-07-25)────────────────────────
          原来它在这里,与"建活动"隔了两个页面 —— 结果是没人配。而 rule 档 fail-closed:
          没配 = 那条活动一分不发。生产实测过一次:两条充值规则激活后零发放,玩家充值
          什么都没拿到。**预算是活动的一部分,配置入口就该在活动里**,所以现在它是新建
          向导的第四步 + 编辑抽屉里的一个字段,规则列表还有一列「未设置 · 停发中」。
          这里只留指路,不留第二个入口 —— 两个入口各配一半才是更糟的形态。 */}
      {ruleRows.length > 0 && (
        <>
          <Title level={5} style={{ marginTop: 24 }}>活动预算</Title>
          <Alert
            type="info"
            showIcon
            message="活动预算在「营销活动」页里配"
            description={`当前有 ${ruleRows.length} 个活动使用自己的预算。额度在新建活动的第四步设置,建好后可在活动的「查看/编辑」里随时调整(生效中也能加额度,不用暂停)。活动列表的「活动预算」列会直接标出未设置或已用完的活动。`}
          />
        </>
      )}
    </Card>
  );
}
