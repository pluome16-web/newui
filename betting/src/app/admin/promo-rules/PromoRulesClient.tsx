'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Drawer, Input, Modal, Select, Space, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminEmpty, AdminPageHeader, AdminTable, FilterBar, StatusTag, fmtUsd, useAdminTime } from '@/components/admin';
import { windowDays } from '@/lib/promoWindowDays';
import { RuleStatsDrawer } from './RuleStatsDrawer';
import { PromoBuilder, type BuilderRule } from './PromoBuilder';

const { Text } = Typography;

// 营销活动列表(PRD `2026-09-11-promo-block-builder` 批 1 之后:这一页只剩「列表 + 状态动作」)。
//
// 新建 / 编辑 / AI 建活动三条路**统一进积木台**(`PromoBuilder`)。
// 随批 1 删除的东西:四步向导、模板选择树、编辑抽屉里的只读回读与原始配置文本框、
// AI 对话面板。删的理由见 PRD §1 —— 运营用不起来的不是功能而是表达方式。
//
// 注意:下面所有说明文案都是**纯文本**,不要写 markdown 星号 —— 它们经 antd <Text>
// 原样渲染,写了会在页面上显示成字面星号(守卫扫着)。

interface Rule {
  id: string; displayName: string; description: string | null; status: string;
  triggerKind: string; source: string; priority: number; version: number; contentHash: string;
  minEventVersion: number;
  sourceCampaignId: string | null; sourceCampaignName: string | null;
  spec: unknown; updatedAt: string; visible: boolean;
  /** 已有人提交了「启用」申请、正在等审批(去重的界面一半)。 */
  inApproval?: boolean;
}

/** 活动预算(rule 档)。**随规则一起下发** —— 它 fail-closed:没配 = 这条活动一分不发。 */
interface RuleBudget {
  ruleId: string;
  configured: boolean;
  budgetCents: string | null;
  grantedCents: string;
  exhausted: boolean;
  blocked24h: number;
}

/** 总量闸此刻满没满(批 3)。**随规则一起下发**,与预算同一条理由:
 *  分在两个页面的后果是没人看 —— 活动写着「生效中」而一分不发。 */
interface CapStatus {
  ruleId: string;
  full: boolean;
  dailyFull: boolean;
  text: string | null;
}

const STATUS_LABEL: Record<string, string> = {
  DRAFT: '草稿', ACTIVE: '生效中', PAUSED: '已暂停', ENDED: '已结束',
};
const SOURCE_LABEL: Record<string, string> = {
  OPERATOR: '人工创建', TEMPLATE: '模板', MIGRATION: '活动迁移', AI: 'AI 生成',
};

/** 状态动作表。**必须与 `promoLifecycle.ALLOWED` 保持一致** —— 后端放开一档而这张表没跟,
 *  就是「能力存在但运营点不到」;反过来这里多一档,就是「点了必报错」。 */
const ACTIONS: Record<string, Array<{ to: string; label: string; danger?: boolean }>> = {
  DRAFT: [{ to: 'ACTIVE', label: '启用' }, { to: 'ENDED', label: '结束' }],
  ACTIVE: [{ to: 'PAUSED', label: '暂停', danger: true }, { to: 'ENDED', label: '结束', danger: true }],
  // 「退回草稿」是暂停后的**逃生口**(#228):暂停的规则不可直接编辑,要改就退回草稿。
  PAUSED: [{ to: 'ACTIVE', label: '恢复' }, { to: 'DRAFT', label: '退回草稿' }, { to: 'ENDED', label: '结束', danger: true }],
};

/**
 * 「已到期」是**派生显示态,不是库里的状态**(PRD D-10)。
 *
 * 结束时间过了的活动不再发钱(执行器按 `window.endsAt` 判),但状态仍写着「生效中」——
 * 运营看列表时以为它还在跑。**不自动把它转成 ENDED**:那是终态,自动转会让「延期」
 * 这件事变成不可能(只能重建一条,而重建会换掉幂等锚)。所以只在界面上说清楚。
 */
function expiredAt(spec: unknown): string | null {
  const w = (spec as { window?: { endsAt?: unknown } } | null)?.window;
  const e = typeof w?.endsAt === 'string' ? w.endsAt : null;
  return e && new Date(e).getTime() < Date.now() ? e : null;
}

export function PromoRulesClient() {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rules, setRules] = useState<Rule[]>([]);
  const [budgets, setBudgets] = useState<Record<string, RuleBudget>>({});
  const [caps, setCaps] = useState<Record<string, CapStatus>>({});
  /** 报名人数(2026-09-13 报名制)。**只有要求报名的活动在这个表里** ——
   *  不在表里 ≠ 0 人,是「这条活动压根不要求报名」,两者不能混。 */
  const [enrolled, setEnrolled] = useState<Record<string, number>>({});
  // 要人工审核的活动:挂着没人处理的笔数 / **已经超时作废**的笔数(2026-09-18 批 3)。
  const [reviews, setReviews] = useState<Record<string, { pending: number; expired: number }>>({});
  const [llmReady, setLlmReady] = useState(false);
  /** AI 与本地暂存的隔离键(租户 + 操作员),由列表接口下发。 */
  const [draftScope, setDraftScope] = useState('-');
  const [cantDo, setCantDo] = useState<{ rows: Array<{ id: string; description: string; cantDo: string; createdAt: string }>; total: number } | null>(null);
  const [cantDoOpen, setCantDoOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [fltStatus, setFltStatus] = useState<string | undefined>();
  const [statsFor, setStatsFor] = useState<Rule | null>(null);
  const [granting, setGranting] = useState<Rule | null>(null);
  const [grantUser, setGrantUser] = useState('');
  const [grantBusy, setGrantBusy] = useState(false);
  /** 积木台:开着没有 + 在编哪条(null = 新建)。 */
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderRule, setBuilderRule] = useState<Rule | null>(null);

  const loadCantDo = useCallback(async () => {
    try {
      const r = await fetch('/api/admin/promo-cant-do').then((x) => x.json());
      if (r.ok) setCantDo(r.data);
    } catch { /* 台账拉不到不该影响主列表 */ }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/promo-rules');
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? '加载失败');
      setRules(j.data.rules);
      setBudgets(Object.fromEntries(((j.data.ruleBudgets ?? []) as RuleBudget[]).map((b) => [b.ruleId, b])));
      setCaps(Object.fromEntries(((j.data.capStatus ?? []) as CapStatus[]).map((c) => [c.ruleId, c])));
      setEnrolled(Object.fromEntries(((j.data.enrollments ?? []) as Array<{ ruleId: string; count: number }>)
        .map((e) => [e.ruleId, e.count])));
      setReviews(Object.fromEntries(((j.data.reviews ?? []) as Array<{ ruleId: string; pending: number; expired: number }>)
        .map((r) => [r.ruleId, { pending: r.pending, expired: r.expired }])));
      setLlmReady(Boolean(j.data.llmReady));
      setDraftScope(String(j.data.draftScope ?? '-'));
      void loadCantDo();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, loadCantDo]);

  useEffect(() => { void load(); }, [load]);

  const transition = async (r: Rule, to: string) => {
    try {
      const res = await fetch(`/api/admin/promo-rules/${r.id}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'transition', to }),
      });
      const j = await res.json();
      if (!res.ok) { message.error(j.error ?? '操作失败'); return; }
      if (j.data?.pending) {
        message.info(`已提交启用申请,需要另外 ${j.data.requiredCount} 个人批准`);
      } else {
        // 清零人数必须回到操作者眼前:暂停再恢复会蒸发玩家的在途进度,而他不知情。
        const cleared = Number(j.data?.progressCleared ?? 0);
        message.success(cleared > 0
          ? `已切到「${STATUS_LABEL[to] ?? to}」。有 ${cleared} 名玩家的在途进度被清零了。`
          : `已切到「${STATUS_LABEL[to] ?? to}」`);
      }
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    }
  };

  const doInvokeGrant = async () => {
    if (!granting || !grantUser.trim()) return;
    setGrantBusy(true);
    try {
      const r = await fetch(`/api/admin/promo-rules/${granting.id}/grant`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: grantUser.trim() }),
      });
      const j = await r.json();
      if (!r.ok) { message.error(j.error ?? '发放失败'); return; }
      message.success(j.data?.granted ? `已发放 ${fmtUsd(j.data.amountCents)}` : (j.data?.reason ?? '没有发出'));
      setGranting(null);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '发放失败');
    } finally {
      setGrantBusy(false);
    }
  };

  // 前端筛选:规则接口一次返回全量(活动数量是几十量级),再发一趟请求只为过滤没有意义。
  const shownRules = rules.filter((r) =>
    (!fltStatus || r.status === fltStatus)
    && (!q || r.displayName.toLowerCase().includes(q.toLowerCase())));

  const blockedTotal = Object.values(budgets).reduce((n, b) => n + (b.blocked24h ?? 0), 0);
  // **只数「生效中」的**:草稿 / 已结束的活动满没满,运营不需要被提醒。
  // 「今日已发满」也**不进这个横幅** —— 它明天自己回来,天天挂一条横幅的结果是没人再看它。
  const capFullCount = rules.filter((r) => r.status === 'ACTIVE' && caps[r.id]?.full).length;
  const stoppedCount = rules.filter((r) => r.status === 'ACTIVE'
    && (budgets[r.id] && (!budgets[r.id].configured || budgets[r.id].exhausted))).length;
  const expiredCount = rules.filter((r) => r.status === 'ACTIVE' && expiredAt(r.spec)).length;
  // 「要报名但一个人都没报」的活动(2026-09-13)。**只数生效中的**,与上面三项同口径。
  // 它回答的是运营唯一分得清那两件事的问题:没人报名 → 去推广;有人报名却没发出钱 →
  // 去改条件。两者的处置动作完全相反,而在后台其余地方它们长得一模一样。
  const noEnrollRules = rules.filter((r) => r.status === 'ACTIVE'
    && enrolled[r.id] !== undefined && enrolled[r.id] === 0);
  // 人工审核的两个数(2026-09-18 批 3)。**作废那一个不限于生效中的活动** ——
  // 活动后来被暂停不代表那几笔钱就该无声无息地没了,运营仍然要知道有 N 笔没发出去。
  const reviewPending = Object.values(reviews).reduce((n, v) => n + v.pending, 0);
  const reviewExpired = Object.values(reviews).reduce((n, v) => n + v.expired, 0);

  const columns: ColumnsType<Rule> = [
    { title: '活动名称', dataIndex: 'displayName', width: 220, render: (v: string, r) => (
      <Space direction="vertical" size={0}>
        <Text strong style={{ wordBreak: 'break-word' }}>{v}</Text>
        {r.sourceCampaignName ? <Text type="secondary" style={{ fontSize: 12 }}>迁自旧活动:{r.sourceCampaignName}</Text> : null}
      </Space>
    ) },
    // 状态色出自共享注册表(`STATUS_TAGS` 的 RULE_* 档),页面不再自备色表。
    { title: '状态', dataIndex: 'status', width: 120, render: (v: string, r) => {
      const exp = v === 'ACTIVE' ? expiredAt(r.spec) : null;
      return (
        <Space direction="vertical" size={0}>
          <StatusTag status={`RULE_${v}`} fallback={STATUS_LABEL[v] ?? v} />
          {/* 到期但状态还写着「生效中」—— 这一行就是那个缺失的信号(D-10)。 */}
          {/* 显示的日子 = 运营选的结束日(`windowDays`:租户时区、结束时刻减 1ms,X21 §3.4);是否到期仍按绝对时刻(`expiredAt`)。 */}
          {exp ? <Tooltip title={`结束时间 ${windowDays({ startsAt: null, endsAt: exp }, T.tzOffsetMin).endDay ?? T.date(exp)} 已过,不再发放。要继续发就改结束时间,或结束它。`}><Tag color="orange">已到期</Tag></Tooltip> : null}
        </Space>
      );
    } },
    { title: '玩家可见', dataIndex: 'visible', width: 100, render: (v: boolean, r) => (
      r.triggerKind === 'INVOCATION'
        ? <Tooltip title="手动发放的活动不在玩家活动页展示(玩家没有参与动作)"><Text type="secondary">不适用</Text></Tooltip>
        : v ? <Tag color="green">展示</Tag> : <Tag>不展示</Tag>
    ) },
    // 预算列:**未配 / 已耗尽都是「停发中」**,而这在别处完全看不出来 ——
    // 活动显示「生效中」、玩家活动页看得见、系统却一笔不发。
    { title: '活动预算', width: 150, render: (_: unknown, r) => {
      const b = budgets[r.id];
      if (!b) return <Text type="secondary">沿用旧活动预算</Text>;
      if (!b.configured) return <Tag color="red">未设置 · 停发中</Tag>;
      if (b.exhausted) return <Tag color="red">已用完 · 停发中</Tag>;
      return (
        <Space direction="vertical" size={0}>
          <Text style={{ fontSize: 12 }}>{b.budgetCents === null ? '不限额' : fmtUsd(b.budgetCents)}</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>已发 {fmtUsd(b.grantedCents)}</Text>
        </Space>
      );
    } },
    // 总量闸列(批 3)。**「已满」与「今日已发满」要分开说** —— 一个不会恢复、
    // 一个明天零点自己回来,而运营对着一条不发钱的活动最先要判的就是这件事。
    // 没配闸的活动这一格是「—」,不是空的:整列元素数恒为一个,行高才不会逐行跳。
    { title: '总量上限', width: 130, render: (_: unknown, r) => {
      const c = caps[r.id];
      if (!c) return <Text type="secondary">—</Text>;
      if (c.full) return <Tooltip title={c.text}><Tag color="red">已满 · 停发中</Tag></Tooltip>;
      if (c.dailyFull) return <Tooltip title={c.text}><Tag color="orange">今日已发满</Tag></Tooltip>;
      return <Tag color="green">未满</Tag>;
    } },
    { title: '来源', dataIndex: 'source', width: 100, render: (v: string) => SOURCE_LABEL[v] ?? v },
    { title: '优先级', dataIndex: 'priority', width: 90, align: 'right' },
    // 版本是运营唯一能验证「我刚才那次编辑到底动没动到发钱逻辑」的回执。
    { title: '版本', dataIndex: 'version', width: 70, align: 'right', render: (v: number) => `v${v}` },
    { title: '操作', width: 260, fixed: 'right', render: (_: unknown, r) => (
      <Space size={4} wrap>
        <Button size="small" onClick={() => { setBuilderRule(r); setBuilderOpen(true); }}>
          {r.status === 'DRAFT' ? '编辑' : '查看'}
        </Button>
        {/* 数据下钻:这条活动到底花了多少钱、发给了多少人、预算还剩多少。
            **草稿也给入口** —— 从草稿改回来的活动有历史,按状态藏起来会让人以为没数据。 */}
        <Button size="small" onClick={() => setStatsFor(r)}>数据</Button>
        {r.inApproval && <StatusTag status="IN_APPROVAL" />}
        {(ACTIONS[r.status] ?? []).map((a) => (
          <Button key={a.to} size="small" type="link" danger={a.danger}
            disabled={a.to === 'ACTIVE' && r.inApproval === true}
            onClick={() => transition(r, a.to)}>{a.label}</Button>
        ))}
        {r.triggerKind === 'INVOCATION' && r.status === 'ACTIVE' ? (
          <Button size="small" type="link" onClick={() => { setGranting(r); setGrantUser(''); }}>给指定用户发放</Button>
        ) : null}
      </Space>
    ) },
  ];

  return (
    <div>
      <AdminPageHeader
        title="营销活动"
        desc="把积木拖进轨道就配好一条活动:什么时候触发、给谁、要做什么、发什么。每条活动需先配预算才能启用,停发时列表会标出来。"
      />

      <Alert
        type="info" showIcon style={{ marginBottom: 16 }}
        message="状态是「生效中」的活动,正在给玩家真实发钱"
        description={
          <Space direction="vertical" size={2}>
            <Text>充值奖励、亏损返现、限时投注加奖、游戏挑战、手动发放,都在这一页配置和管理。</Text>
            <Text type="secondary">出问题先在活动行点「暂停」止血(约 10 秒内全站停发),再排查修改。</Text>
            <Text type="secondary">风控判定为高风险的玩家一律不发奖金 —— 这是系统内置的硬限制,活动条件里没有「风险等级」这一项,也不允许配。</Text>
          </Space>
        }
      />

      {/* ── 健康行 ────────────────────────────────────────────────────────────
          「看起来在跑、其实一分不发」是这一页最贵的失败形态。三个数字都指向它:
          停发中的活动 / 到期没关的活动 / 因额度不足被拦下的发放。
          **只在非零时出现** —— 常年挂着一个 0 的横幅,下次真的非零时没人会注意到。 */}
      {stoppedCount + expiredCount + blockedTotal + capFullCount + noEnrollRules.length + reviewPending + reviewExpired > 0 ? (
        <Alert
          type="warning" showIcon style={{ marginBottom: 16 }}
          message="有活动看起来在跑,但实际发不出钱"
          description={
            <Space direction="vertical" size={2}>
              {stoppedCount > 0 ? <Text>{stoppedCount} 条生效中的活动因为额度未设置或已用完,正在停发。</Text> : null}
              {expiredCount > 0 ? <Text>{expiredCount} 条生效中的活动已过结束时间,不再发放。</Text> : null}
              {capFullCount > 0 ? <Text>{capFullCount} 条生效中的活动已达总人数 / 总笔数上限,不再发放(不会自动恢复)。</Text> : null}
              {noEnrollRules.length > 0 ? (
                <Text>{noEnrollRules.length} 条生效中的活动需要玩家自己点「参与」,而目前一个人都没报名 —— 没人报名就一分也发不出去。</Text>
              ) : null}
              {reviewPending > 0 ? (
                <Text>{reviewPending} 笔活动奖励挂在「活动审核」等人处理 —— 处理完才会发给玩家。</Text>
              ) : null}
              {/* **超时作废必须单独说**:与「等人处理」是两件事 —— 前者还来得及,
                  后者那笔钱已经不会发了,也不会顺延到下一期。合成一句的形态,
                  正是这套机制自己要防的「静默挂到过期」。 */}
              {reviewExpired > 0 ? (
                <Text>{reviewExpired} 笔活动奖励因为超过 7 天没人审核已经作废 —— 这些钱没有发出去,也不会自动补。</Text>
              ) : null}
              {blockedTotal > 0 ? <Text type="secondary">近 24 小时有 {blockedTotal} 次发放因额度不足被拦下。</Text> : null}
            </Space>
          }
        />
      ) : null}

      <Card>
        <FilterBar>
          <Input.Search placeholder="搜索活动名称…" allowClear enterButton="搜索" style={{ width: 300 }}
            value={q} onChange={(e) => setQ(e.target.value)} onSearch={setQ} />
          <Select placeholder="状态" allowClear style={{ width: 130 }} value={fltStatus}
            options={Object.entries(STATUS_LABEL).map(([value, label]) => ({ value, label }))}
            onChange={setFltStatus} />
        </FilterBar>
        <AdminTable ghost reload={load}
          rowKey="id" loading={loading} dataSource={shownRules} columns={columns}
          pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          // **写列宽之和,不写 `'max-content'`**(admin-design 2026-08-24)——
          // `max-content` 让表格宽度恒等于列宽和、不跟容器走,大屏上左边一片空白,
          // 而同屏别的页是拉满的。9 列:220+120+100+150+130+100+90+70+260。
          // 这是本批加「总量上限」列时顺手修的:那一列 130 让原来的和也变了,
          // 两个数不一致的形态是 fixed 的操作列盖住它左边一列(实机上看起来像少做了一列)。
          scroll={{ x: 1240 }}
          headerTitle={(
            <Space>
              <Button type="primary" onClick={() => { setBuilderRule(null); setBuilderOpen(true); }}>新建活动</Button>
              {/* 「做不到」台账。**只读、不去重、无状态** —— 重复提正是需求强度。 */}
              <Button onClick={() => { setCantDoOpen(true); void loadCantDo(); }}>
                AI 说做不到的{cantDo ? `(${cantDo.total})` : ''}
              </Button>
              {!llmReady ? (
                <Tooltip title="配好大模型之后,建活动时可以直接说一句话让它把积木摆好">
                  <a href="/admin/llm">去配置大模型</a>
                </Tooltip>
              ) : null}
            </Space>
          )}
          locale={{ emptyText: <AdminEmpty text={q || fltStatus
            ? '没有匹配当前筛选的活动,试试放宽条件'
            : '还没有活动 —— 点「新建活动」创建第一个'} /> }}
        />
      </Card>

      <PromoBuilder
        open={builderOpen}
        rule={builderRule as BuilderRule | null}
        budget={builderRule ? (budgets[builderRule.id] ?? null) : null}
        llmReady={llmReady} draftScope={draftScope}
        onClose={() => { setBuilderOpen(false); setBuilderRule(null); }}
        onSaved={() => { void load(); }}
      />

      <RuleStatsDrawer ruleId={statsFor?.id ?? null} name={statsFor?.displayName ?? ''} onClose={() => setStatsFor(null)} />

      <Modal
        title={granting ? `给指定用户发放:${granting.displayName}` : ''}
        open={!!granting} onCancel={() => setGranting(null)}
        okText="发放" confirmLoading={grantBusy} okButtonProps={{ disabled: !grantUser.trim() }}
        onOk={doInvokeGrant}
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: '100%' }} size={8}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            按这个活动的配置给指定用户发一笔(金额、打码、预算、风控限制都按活动走)。注意:重复点会重复发,系统不去重。
          </Text>
          <Input placeholder="用户名" value={grantUser} onChange={(e) => setGrantUser(e.target.value)}
            onPressEnter={() => { if (grantUser.trim() && !grantBusy) void doInvokeGrant(); }} />
        </Space>
      </Modal>

      {/* 「AI 说做不到」台账。运营能回看自己提过什么 —— 这些是**我们还没做的功能**,
          不是错误日志。明细只租户自见:平台那边只拿得到一个条数。 */}
      <Drawer
        title={`AI 说做不到的(${cantDo?.total ?? 0})`}
        width={620} open={cantDoOpen} onClose={() => setCantDoOpen(false)}
      >
        <Alert
          type="info" showIcon style={{ marginBottom: 12 }}
          message="这些是你提过、而系统现在做不到的活动"
          description="同一件事被提过几次都会各记一条 —— 提得越多说明越该做。这份记录只有你们自己看得到。"
        />
        {!cantDo || cantDo.rows.length === 0 ? (
          <AdminEmpty text="还没有记录。AI 遇到系统做不了的玩法时会记在这里。" />
        ) : (
          <Space direction="vertical" style={{ width: '100%' }} size={10}>
            {cantDo.rows.map((r) => (
              <Card key={r.id} size="small">
                <Text type="secondary" style={{ fontSize: 12 }}>{T.date(r.createdAt)}</Text>
                <div style={{ marginTop: 4 }}><Text strong>你说:</Text> <Text>{r.description}</Text></div>
                <div style={{ marginTop: 4 }}><Text type="secondary">缺的机制:{r.cantDo}</Text></div>
              </Card>
            ))}
            {cantDo.total > cantDo.rows.length ? (
              <Text type="secondary" style={{ fontSize: 12 }}>
                共 {cantDo.total} 条,这里显示最近 {cantDo.rows.length} 条。
              </Text>
            ) : null}
          </Space>
        )}
      </Drawer>
    </div>
  );
}
