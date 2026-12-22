'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Divider, Space, Spin, Tag, Typography } from 'antd';
import { AdminEmpty, fmtUsd, useAdminTime } from '@/components/admin';
import { DryRunCard, type DryRunData } from './DryRunCard';
import { SpecReadback } from './SpecReadback';
import type { ReadbackSpec } from '@/lib/specReadback';
import { PlayerPreviewCard, type PlayerPreview } from './PlayerPreviewCard';
import { graphIssues, graphSummary, type GraphIssue, type RuleGraph } from '@/lib/promoBlocks';

const { Text, Title } = Typography;

// 积木台的右栏。**四样东西常驻,不折叠**:
//   ① 这条活动会怎么发钱(人话回读)
//   ② 还缺什么(预检,每条点得动、能跳到那块积木)
//   ③ 预演(真实数据)
//   ④ 玩家会看到什么
//
// 上一版这四样的位置是:①在抽屉里、②只在保存失败时冒出来、③藏在第四步最底下、
// ④**只有 AI 那条路有**。而 2026-08-01 那次事故(后台三面全绿、玩家看到的三句话全错)
// 缺的正是④。所以这一版它们一起常驻在配置旁边,改一个参数就当场重算。

export interface BuilderRailProps {
  graph: RuleGraph;
  /** 编译出来的配置(父级算好传进来,免得右栏再编译一遍)。 */
  spec: unknown;
  displayName: string;
  /** 预演与预览要花后端资源,所以只有配置成形了才让点。 */
  ready: boolean;
  onLocate: (issue: GraphIssue) => void;
  /** 点回读的某一行 → 回到画布上那块积木。不传 = 纯只读(只读态就是这样)。 */
  onPick?: (path: string) => void;
  /** 活动预算:它不在 spec 里,但它是「会不会发钱」的一半,所以摆在这里一起看。 */
  budgetText: string;
  budgetMissing: boolean;
}

export function BuilderRail(props: BuilderRailProps) {
  const { graph, spec, displayName, ready, onLocate, onPick, budgetText, budgetMissing } = props;
  const issues = graphIssues(graph);
  const { tzOffsetMin } = useAdminTime();
  const summary = graphSummary(graph, tzOffsetMin);

  return (
    <Space direction="vertical" size={12} style={{ width: '100%' }}>
      <Card size="small" title="这条活动会怎么发钱">
        <Space direction="vertical" size={4} style={{ width: '100%' }}>
          {summary.map((l) => (
            <div key={l.key} style={{ display: 'grid', gridTemplateColumns: '52px 1fr', gap: 8, fontSize: 13 }}>
              <Text type="secondary">{l.label}</Text>
              <Text type={l.empty ? 'secondary' : undefined}>{l.text}</Text>
            </div>
          ))}
          <div style={{ display: 'grid', gridTemplateColumns: '52px 1fr', gap: 8, fontSize: 13 }}>
            <Text type="secondary">预算</Text>
            <Text type={budgetMissing ? 'danger' : undefined}>{budgetText}</Text>
          </div>
        </Space>
      </Card>

      <Card size="small" title={<Space>还缺什么<Tag color={issues.length ? 'red' : 'green'}>{issues.length}</Tag></Space>}>
        {issues.length === 0 ? (
          <Text type="success">都齐了。可以预演,也可以直接保存草稿。</Text>
        ) : (
          <Space direction="vertical" size={6} style={{ width: '100%' }}>
            {issues.map((it, i) => (
              <Button
                key={i} type="text" block size="small"
                style={{ textAlign: 'left', height: 'auto', whiteSpace: 'normal', padding: '6px 8px' }}
                onClick={() => onLocate(it)}
              >
                <Text type={it.level === 'error' ? 'danger' : 'warning'} style={{ fontSize: 12.5 }}>{it.message}</Text>
              </Button>
            ))}
          </Space>
        )}
      </Card>

      {/* 逐项核对。**与 AI 那条路用的是同一份 `specReadback`** —— 抄一份的形态是
          「确认页说的与这里说的不一样」,而运营两处都看过、以为自己核对过了。
          与上面那六行摘要的分工:摘要回答「这条活动在干嘛」,这里回答「每一项到底填的是什么」。 */}
      {ready ? (
        <Card size="small" title="逐项核对" extra={<Text type="secondary" style={{ fontSize: 11 }}>人话回读</Text>}>
          <SpecReadback spec={spec as ReadbackSpec} onPick={onPick} />
        </Card>
      ) : null}

      <DryRunPanel spec={spec} ready={ready} />
      <PreviewPanel spec={spec} displayName={displayName} ready={ready} />
    </Space>
  );
}

/**
 * 预演。**配置一变,上一次的数字就不再对应这份配置** —— 所以 spec 一换就清空,
 * 而不是留着一个看起来还在的旧结果(与旧向导 `regen` 里清空预演同一条口径)。
 */
function DryRunPanel({ spec, ready }: { spec: unknown; ready: boolean }) {
  const [data, setData] = useState<DryRunData | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = JSON.stringify(spec);
  useEffect(() => { setData(null); setErr(null); }, [key]);

  const run = useCallback(async (days: number) => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch('/api/admin/promo-rules/dry-run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec, days }),
      }).then((x) => x.json());
      if (!r.ok) { setErr(r.error ?? '试算失败'); return; }
      setData(r.data as DryRunData);
    } catch (e) {
      setErr(e instanceof Error ? e.message : '试算失败');
    } finally { setBusy(false); }
  }, [spec]);

  return (
    <Card
      size="small" title="预演"
      extra={ready ? (
        <Space size={4}>
          <Button size="small" disabled={busy} onClick={() => void run(1)}>用昨天</Button>
          <Button size="small" disabled={busy} onClick={() => void run(7)}>用近 7 天</Button>
        </Space>
      ) : null}
    >
      {!ready ? <Text type="secondary">配置齐了才能预演。</Text>
        : busy ? <Spin size="small" />
          : err ? <Alert type="warning" showIcon message={err} />
            : data ? <DryRunCard data={data} />
              : <Text type="secondary">拿真实数据算一遍「这条活动昨天会发出多少钱」。</Text>}
    </Card>
  );
}

/** 玩家会看到什么。**这一侧没人看过,就是 2026-08-01 那次事故的根因。** */
function PreviewPanel({ spec, displayName, ready }: { spec: unknown; displayName: string; ready: boolean }) {
  const [data, setData] = useState<PlayerPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = `${JSON.stringify(spec)}|${displayName}`;

  useEffect(() => {
    if (!ready || !displayName.trim()) { setData(null); return; }
    let alive = true;
    setBusy(true); setErr(null);
    // 自动跑:这一屏的价值在于**不用点就能看见**。点一下才出现的预览,
    // 与旧向导「藏在第四步最底下」没有本质区别 —— 运营不会去点他不知道存在的东西。
    const t = setTimeout(() => {
      void fetch('/api/admin/promo-rules/player-preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ spec, displayName: displayName.trim() }),
      }).then((x) => x.json()).then((r) => {
        if (!alive) return;
        if (!r.ok) setErr(r.error ?? '预览失败'); else setData(r.data as PlayerPreview);
      }).catch((e) => { if (alive) setErr(e instanceof Error ? e.message : '预览失败'); })
        .finally(() => { if (alive) setBusy(false); });
    }, 400);
    return () => { alive = false; clearTimeout(t); setBusy(false); };
  }, [key, ready, spec, displayName]);

  return (
    <Card size="small" title="玩家会看到什么" extra={<Text type="secondary" style={{ fontSize: 11 }}>/promotions</Text>}>
      {!ready || !displayName.trim() ? <Text type="secondary">填好名字与配置后,这里会摆出玩家看到的那张卡。</Text>
        : busy ? <Spin size="small" />
          : err ? <Alert type="warning" showIcon message={err} />
            : data ? <PlayerPreviewCard data={data} />
              : <AdminEmpty text="没有可预览的内容" />}
    </Card>
  );
}

/** 操作日志(D-20)。活动已经存在时才有 —— 新建时还没有任何动作可记。 */
export function AuditTrail({ ruleId }: { ruleId: string | null }) {
  const [rows, setRows] = useState<Array<{ id: string; at: string; actor: string; text: string }> | null>(null);
  useEffect(() => {
    if (!ruleId) { setRows(null); return; }
    let alive = true;
    // 走活动自己的读口(`marketing.manage`),不是审计中心那条(`audit.view`)——
    // 后者能建活动的人不一定有,列一个点进去被弹回来的页签比不列更糟。
    void fetch(`/api/admin/promo-rules/${encodeURIComponent(ruleId)}/audit?limit=30`)
      .then((x) => x.json())
      .then((r) => { if (alive) setRows(r.ok ? auditRows(r.data) : []); })
      .catch(() => { if (alive) setRows([]); });
    return () => { alive = false; };
  }, [ruleId]);

  if (!ruleId) return null;
  return (
    <Card size="small" title="操作日志" extra={<Text type="secondary" style={{ fontSize: 11 }}>每一步都记</Text>}>
      {rows === null ? <Spin size="small" />
        : rows.length === 0 ? <Text type="secondary">还没有记录。</Text>
          : (
            <Space direction="vertical" size={6} style={{ width: '100%' }}>
              {rows.map((r) => (
                <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '104px 1fr', gap: 8, fontSize: 12 }}>
                  <Text type="secondary">{r.at}</Text>
                  <Text>{r.actor} · {r.text}</Text>
                </div>
              ))}
            </Space>
          )}
    </Card>
  );
}

const ACTION_TEXT: Record<string, string> = {
  'promo_rule.create': '新建了这条活动',
  'promo_rule.save': '改了发放配置',
  'promo_rule.display': '改了展示设置',
  'promo_rule.transition': '改了状态',
  'promo_rule.invoke_grant': '手动发放了一笔',
  'promo_rule.ai_draft': '让 AI 生成了一版配置',
  'promo_rule.submit_confirm': '确认并提交',
};

interface AuditApiRow {
  id: string; createdAt: string; actor: string; action: string;
  metadata?: Record<string, unknown> | null;
}

function auditRows(data: unknown): Array<{ id: string; at: string; actor: string; text: string }> {
  const items = (data as { logs?: AuditApiRow[] } | null)?.logs ?? [];
  return items.map((r) => {
    const meta = r.metadata ?? {};
    const changes = Array.isArray(meta.changes) ? (meta.changes as string[]) : [];
    const base = ACTION_TEXT[r.action] ?? r.action;
    // **改配置那一行要看得见改了哪块** —— 只写「改了发放配置」等于没写(D-20)。
    const detail = changes.length > 0 ? `:${changes.slice(0, 3).join(';')}${changes.length > 3 ? ` 等 ${changes.length} 项` : ''}` : '';
    return {
      id: r.id,
      at: r.createdAt.replace('T', ' ').slice(0, 16),
      actor: r.actor,
      text: `${base}${detail}`,
    };
  });
}

/** 底栏预算胶囊的文案(与右栏那行同一个口径,不各写一份)。 */
export function budgetSummaryText(cents: string | null, configured: boolean): string {
  if (!configured) return '未设置:启用了也一分不发';
  if (cents === null) return '不限额(已留痕)';
  return `累计发满 ${fmtUsd(cents)} 即停`;
}

export { Divider as RailDivider, Title as RailTitle };
