'use client';

import { useCallback, useState } from 'react';
import { Card, Button, InputNumber, Table, Space, Alert, Tag, message, Modal } from 'antd';
import { AdminPageHeader } from '@/components/admin';
import { useAdminTime } from '@/components/admin/adminTime';
import {
  SCORE_KEYS, SCORE_LABEL,
  type ScoreKey, type Tier, type ScoringWeights, type TierCuts,
} from '@/lib/scoringSpec';

// 高级权重打分项(PRD 2026-09-14-advanced-scoring §3.6)。
// 骨架照设计稿 docs/prototypes/2026-09-14-advanced-scoring.html(PO 2026-09-14 通过);
// 自写类收在 globals.css 的 `.sc-*` 段,那里有原型类名 → 实现类名的映射表。
//
// ⚠️ **分数一律 ×100 整数**(4000 = 40 分)。输入框给运营看的是「分」,
// 所以进出都要除/乘 100 —— 这一处写错的表现是档位线整体偏 100 倍,
// 而页面上只会显示成「4000 分」,看着就是个大数字,不报错。

const TIER_CLASS: Record<Tier, string> = {
  OBSERVING: 'sc-t0', L1: 'sc-t1', L2: 'sc-t2', L3: 'sc-t3', L4: 'sc-t4',
};

/** 每项的一句人话说明。运营不该被要求去读 PRD 才知道这一项在算什么。 */
const SCORE_DESC: Record<ScoreKey, string> = {
  e: '平台从该玩家净赚(投注 − 派彩)减去已确认奖励成本,近 30 天',
  d7: '最近完整七天的成功入账真钱,已减关联退款;不减提现',
  d30: '滚动 30 天,口径同上',
  b: '期末真钱余额 ÷(期初 + 月充值 + 期间正向入账),封顶 1',
  a: '主动领取的活动数 ÷ 推给他且他有资格的活动数',
  r: '按最近三个七天的活跃模式查表:111 得 100、110 得 67、101/011 得 50',
  t: '首次真钱下注至今,满 90 天拿满分',
};

const SCORE_WINDOW: Record<ScoreKey, string> = {
  e: '近 30 天', d7: '最近七天', d30: '滚动 30 天', b: '滚动 30 天',
  a: '滚动 30 天', r: '最近三个七天', t: '终身 · 90 天封顶',
};

interface TierRow {
  tier: Tier; label: string; service: string;
  count: number; shareBps: number; delta: number | null;
}
interface Overview {
  tiers: TierRow[];
  total: number;
  influence: Record<ScoreKey, number>;
  refDist: { version: number; sampleSize: number; builtAt: string } | null;
  shadow: boolean;
  l4Pending: number;
  computedAt: string | null;
  configInvalid: boolean;
}
interface L4Row {
  userId: string; username: string; totalScore: number | null;
  pattern: string; relationshipDays: number | null;
}
interface Payload {
  config: { weights: ScoringWeights; cuts: TierCuts };
  invalid: boolean;
  overview: Overview;
  l4Queue: L4Row[];
}

const fmtScore = (v: number | null) => (v === null ? '—' : (v / 100).toFixed(2));
const fmtDelta = (d: number | null) => {
  if (d === null) return { text: '—', cls: 'sc-flat' };
  if (d > 0) return { text: `+${d}`, cls: 'sc-up' };
  if (d < 0) return { text: `−${Math.abs(d)}`, cls: 'sc-down' };
  return { text: '±0', cls: 'sc-flat' };
};

export function UserScoringClient({ initial }: { initial: Payload }) {
  const t = useAdminTime();
  const [data, setData] = useState<Payload>(initial);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [weights, setWeights] = useState<ScoringWeights>({ ...initial.config.weights });
  const [cuts, setCuts] = useState<TierCuts>({ ...initial.config.cuts });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/user-scoring');
      const j = await res.json();
      if (!res.ok) throw new Error(j?.error ?? '读取失败');
      setData(j.data as Payload);
      setWeights({ ...(j.data as Payload).config.weights });
      setCuts({ ...(j.data as Payload).config.cuts });
    } catch (e) {
      message.error(e instanceof Error ? e.message : '读取失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const post = async (body: Record<string, unknown>, label: string) => {
    setBusy(label);
    try {
      const res = await fetch('/api/admin/user-scoring', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await res.json();
      // 失败必须透出原因 —— 只说「操作失败」的话运营唯一能做的就是反复试
      if (!res.ok) throw new Error(j?.error ?? '操作失败');
      return j.data as Record<string, unknown>;
    } finally {
      setBusy(null);
    }
  };

  const ov = data.overview;
  const weightSum = SCORE_KEYS.reduce((s, k) => s + (weights[k] ?? 0), 0);
  const weightsOk = weightSum === 100;
  const cutsOk = cuts.l2 < cuts.l3 && cuts.l3 < cuts.l4 && cuts.l2 > 0 && cuts.l4 <= 10000;
  const canSave = weightsOk && cutsOk;

  const doPreview = async () => {
    if (!canSave) return;
    const r = await post({ action: 'preview', config: { weights, cuts } }, 'preview')
      .catch((e: Error) => { message.error(e.message); return null; });
    if (!r) return;
    const rows = r.tiers as Array<{ label: string; count: number; delta: number }>;
    Modal.info({
      title: '预演:按这份配置,人群会变成这样',
      width: 520,
      content: (
        <div style={{ marginTop: 12 }}>
          {rows.map((t) => {
            const d = fmtDelta(t.delta);
            return (
              <div key={t.label} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #f5f5f5' }}>
                <span>{t.label}</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {t.count.toLocaleString()} 人{' '}
                  <span className={d.cls === 'sc-up' ? 'sc-up' : d.cls === 'sc-down' ? 'sc-down' : 'sc-flat'}>({d.text})</span>
                </span>
              </div>
            );
          })}
          <div style={{ marginTop: 12, color: '#8c8c8c', fontSize: 12 }}>
            「待观察」不随权重变 —— 那一档由关系时长与参考分布样本量决定,与怎么加权无关。
          </div>
        </div>
      ),
    });
  };

  const doSave = async () => {
    if (!canSave) return;
    try {
      await post({ action: 'save', config: { weights, cuts } }, 'save');
      message.success('已保存,正在按新配置重算');
      await post({ action: 'recalc' }, 'save');
      message.success('重算完成');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    }
  };

  const doRebuild = async () => {
    Modal.confirm({
      title: '重建参考分布?',
      content: '分数是按人群排名算的,重建之后所有人的分数都会变动。候选等级当天就跟着动,生效等级要到月度评审才变,所以客服看到的等级不会跳。',
      okText: '确认重建',
      onOk: async () => {
        try {
          const r = await post({ action: 'rebuild-dist' }, 'dist');
          message.success(`已重建为 v${r.version}(样本 ${r.sampleSize} 人)`);
          await load();
        } catch (e) {
          message.error(e instanceof Error ? e.message : '重建失败');
        }
      },
    });
  };

  const doApprove = async (row: L4Row) => {
    try {
      await post({ action: 'approve-l4', userId: row.userId }, `l4-${row.userId}`);
      message.success(`已通过 ${row.username} 的 L4 审核`);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '审核失败');
    }
  };

  return (
    <div>
      <AdminPageHeader
        title="高级权重打分项"
        desc="七项加权算出客户分,分成五档服务等级。候选等级每日刷新,生效等级月度评审才变 —— 客服看的是后者,不会今天 L3 明天 L2。"
        extra={
          <Space>
            <Button onClick={doPreview} loading={busy === 'preview'} disabled={!canSave}>预演</Button>
            <Button type="primary" onClick={doSave} loading={busy === 'save'} disabled={!canSave}>保存并重算</Button>
          </Space>
        }
      />

      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        {data.invalid && (
          <Alert
            type="error" showIcon
            message="这个租户存的评级配置解析失败,当前正按默认配置在跑"
            description="你在下面看到的是默认值,不是库里存的那份。保存一次即可修好。"
          />
        )}
        {ov.shadow && (
          <Alert
            type="warning" showIcon
            message="参考分布还没建立,全部玩家停在「待观察」(影子运行)"
            description="分数按人群排名算,需要先有一份参考分布。合格样本(关系时长满 30 天)够 30 人后,点右侧「重建」即可生效。"
          />
        )}

        {/* 人群结构:开页第一眼 */}
        <Card
          className="sc-panel"
          title="人群结构"
          extra={
            <span style={{ color: '#8c8c8c', fontSize: 12 }}>
              共 {ov.total.toLocaleString()} 人
              {ov.computedAt ? ` · 算至 ${t.dateTime(ov.computedAt)}` : ' · 还没算过'}
            </span>
          }
        >
          {/* ⚠️ **0 人时不画那条彩带**(2026-09-14 实机发现)。
              每段的宽度是按占比给的,而全 0 时五段都退化成等宽 ——
              看起来像「每档各占 20%」,而真相是一个人都没有。
              空态画一条中性占位条,比画一条会被读错的彩带诚实。 */}
          {ov.total > 0 ? (
            <>
              <div className="sc-band" role="img" aria-label={ov.tiers.map((t) => `${t.label} ${t.count} 人`).join(',')}>
                {ov.tiers.map((t) => (
                  <div
                    key={t.tier}
                    className={`sc-seg ${TIER_CLASS[t.tier]}`}
                    style={{ flex: Math.max(t.shareBps, 1) }}
                    title={`${t.label} ${t.count} 人`}
                  >
                    {t.shareBps >= 800 ? `${t.label.replace(/^L\d\s/, '')} ${(t.shareBps / 100).toFixed(1)}%` : ''}
                  </div>
                ))}
              </div>
              <div className="sc-band-foot"><span>低分</span><span>高分</span></div>
            </>
          ) : (
            <div className="sc-band-empty">
              还没有人被算过分 —— 参考分布建好、批算跑过之后,这里会显示各档人数的分布
            </div>
          )}

          <div className="sc-tiers">
            {ov.tiers.map((t) => {
              const d = fmtDelta(t.delta);
              return (
                <article key={t.tier} className={`sc-tier ${TIER_CLASS[t.tier]}${t.tier === 'L4' ? ' sc-tier-hi' : ''}`}>
                  <div className="sc-tier-bar" />
                  <div className="sc-tier-body">
                    <div className="sc-tier-name">{t.label}</div>
                    <div className="sc-tier-cnt">{t.count.toLocaleString()}</div>
                    <div className="sc-tier-meta">
                      <span>{(t.shareBps / 100).toFixed(1)}%</span>
                      <span className={d.cls}>{d.text}</span>
                      <span>较上月</span>
                    </div>
                    <div className="sc-tier-svc">{t.service}</div>
                    {t.tier === 'L4' && ov.l4Pending > 0 && (
                      <div className="sc-tier-queue"><span className="sc-dot" />{ov.l4Pending} 人待审核</div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </Card>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', gap: 20, alignItems: 'start' }}>
          {/* 权重与档位线 */}
          <Card
            title={<>评分权重 <span style={{ fontWeight: 400, color: '#8c8c8c', fontSize: 12 }}>七项合计须为 100</span></>}
            extra={
              <Tag color={weightsOk ? 'default' : 'error'}>
                当前合计 {weightSum}
              </Tag>
            }
          >
            <div style={{ color: '#8c8c8c', fontSize: 11.5, marginBottom: 4, textAlign: 'right' }}>
              影响力 = 这一项在当前人群里实际拉开的差距
            </div>
            {SCORE_KEYS.map((k) => {
              const inf = ov.influence[k] ?? 0;
              return (
                <div key={k} className={`sc-w${inf === 0 ? ' sc-w-dead' : ''}`}>
                  <div>
                    <div className="sc-w-lbl">{SCORE_LABEL[k]} <em>{k.toUpperCase()} · {SCORE_WINDOW[k]}</em></div>
                    <div className="sc-w-desc">{SCORE_DESC[k]}</div>
                  </div>
                  <InputNumber
                    min={0} max={100} precision={0} value={weights[k]}
                    aria-label={`${SCORE_LABEL[k]}权重`}
                    onChange={(v) => setWeights({ ...weights, [k]: typeof v === 'number' ? v : 0 })}
                    style={{ width: '100%' }}
                  />
                  <div className="sc-infl">
                    <div className="sc-track">
                      <div className={`sc-fill${inf === 0 ? ' sc-fill-zero' : ''}`} style={{ width: `${Math.max(inf, inf === 0 ? 0.6 : 2)}%` }} />
                    </div>
                    <span className="sc-infl-v">{inf}</span>
                  </div>
                </div>
              );
            })}

            {ov.influence.a === 0 && (
              <div className="sc-flag">
                <b>「活动参与」这一项当前不起作用。</b>算它需要「推给玩家几个活动」的曝光数据,平台还没有埋这个点,所以全体按中性分计 —— <b>每个人都一样,对排名毫无影响</b>。调它的权重不会有任何效果。补上曝光埋点后它会自动生效,公式不用改。
              </div>
            )}

            <div style={{ borderTop: '1px solid #f0f0f0', marginTop: 18, paddingTop: 16 }}>
              <div style={{ fontWeight: 600, marginBottom: 10 }}>档位分数线</div>
              <div className="sc-cutbar">
                <div className="sc-t1" style={{ flex: Math.max(cuts.l2, 1) }}>L1</div>
                <div className="sc-t2" style={{ flex: Math.max(cuts.l3 - cuts.l2, 1) }}>L2</div>
                <div className="sc-t3" style={{ flex: Math.max(cuts.l4 - cuts.l3, 1) }}>L3</div>
                <div className="sc-t4" style={{ flex: Math.max(10000 - cuts.l4, 1) }}>L4</div>
              </div>
              <Space wrap>
                {(['l2', 'l3', 'l4'] as const).map((key) => (
                  <span key={key} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    {key.toUpperCase()} 起
                    {/* 存的是 ×100 整数,给运营看的是「分」 */}
                    <InputNumber
                      min={0} max={100} precision={2} step={1} style={{ width: 92 }}
                      aria-label={`${key.toUpperCase()} 起始分`}
                      value={cuts[key] / 100}
                      onChange={(v) => setCuts({ ...cuts, [key]: Math.round((typeof v === 'number' ? v : 0) * 100) })}
                    />
                  </span>
                ))}
                <span style={{ color: '#bfbfbf', fontSize: 12 }}>左闭右开 · 39.99 分算 L1</span>
              </Space>
              {!cutsOk && (
                <div style={{ color: '#b8453c', fontSize: 12, marginTop: 8 }}>
                  档位线必须递增:L2 &lt; L3 &lt; L4,且都在 0–100 之间。
                </div>
              )}
            </div>
          </Card>

          <Space direction="vertical" size="large" style={{ width: '100%' }}>
            <Card
              className="sc-panel"
              title="L4 待审核"
              extra={<span style={{ fontSize: 11.5 }}>审过才落生效等级</span>}
            >
              <Table<L4Row>
                size="small" rowKey="userId" pagination={false}
                dataSource={data.l4Queue}
                scroll={{ x: 360 }}
                locale={{ emptyText: '暂时没有待审的 L4 候选 —— 有玩家的候选档升到 L4 时会出现在这里' }}
                columns={[
                  {
                    title: '玩家', dataIndex: 'username', width: 170,
                    render: (v: string, r) => (
                      <div>
                        <div style={{ fontWeight: 500 }}>{v}</div>
                        <div className="sc-sub">
                          {r.pattern} · 关系 {r.relationshipDays ?? '—'} 天
                        </div>
                      </div>
                    ),
                  },
                  {
                    title: '客户分', dataIndex: 'totalScore', width: 90, align: 'right',
                    render: (v: number | null) => (
                      <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>{fmtScore(v)}</span>
                    ),
                  },
                  {
                    title: '操作', width: 100, align: 'right',
                    render: (_, r) => (
                      <Button size="small" loading={busy === `l4-${r.userId}`} onClick={() => void doApprove(r)}>
                        通过审核
                      </Button>
                    ),
                  },
                ]}
              />
            </Card>

            <Card
              className="sc-panel"
              title="参考分布"
              extra={<span style={{ fontSize: 11.5 }}>分数按人群排名算</span>}
            >
              <Space size="large" wrap style={{ marginBottom: 10 }}>
                <Stat label="版本" value={ov.refDist ? `v${ov.refDist.version}` : '未建立'} />
                <Stat label="样本" value={ov.refDist ? `${ov.refDist.sampleSize.toLocaleString()} 人` : '—'} />
                <Stat label="上次重建" value={ov.refDist ? t.date(ov.refDist.builtAt) : '—'} />
                <Button size="small" onClick={doRebuild} loading={busy === 'dist'}>重建</Button>
              </Space>
              <div className="sc-panel-note">
                重建之后<b>所有人的分数都会变</b> —— 排名是相对的,别人变了你的名次就变。
                候选等级当天跟着动,<b>生效等级要到月度评审才变</b>,所以客服看到的等级不会跳。
              </div>
            </Card>
          </Space>
        </div>
      </Space>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', gap: 1 }}>
      <span style={{ fontSize: 11, color: '#bfbfbf' }}>{label}</span>
      <span style={{ fontSize: 12.5, fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>{value}</span>
    </span>
  );
}
