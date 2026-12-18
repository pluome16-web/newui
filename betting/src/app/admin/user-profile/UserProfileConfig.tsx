'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { countryName } from '@/lib/geoTiers';
import {
  Alert, Anchor, App, Button, Card, Checkbox, Divider, Drawer, Dropdown, InputNumber, Modal,
  Popconfirm, Select, Space, Switch, Tag, Typography,
} from 'antd';
import { PlusOutlined, DeleteOutlined, InfoCircleOutlined, MoreOutlined, ExclamationCircleFilled } from '@ant-design/icons';
import { DIMENSION_DICT, LIFECYCLE_DICT, LIFECYCLE_KEYS, VALUE_BAND_DICT } from '@/lib/profileEngine';
import { METRIC_META, METRIC_KEYS, type MetricKey, type MetricWindow } from '@/lib/profileMetricDefs';
import { DEFAULT_PROFILE_CONFIG, type Curve, type DimensionKey, type FactorConfig, type ProfileConfig } from '@/lib/profileConfig';
import { useAdminTime , fmtUsd} from '@/components/admin';

const { Text, Title } = Typography;

// 画像维度配置页(2026-07-29 UI 迭代,C 方案):顶部吸顶保存条 + 分布横幅 + 左锚点目录 +
// 单列宽表单(曲线参数行内摊开,无弹层)。文案仍全部来自维度字典/指标元数据,不写第二份。

const DIM_KEYS: DimensionKey[] = ['value', 'activity', 'bonusHealth', 'stickiness'];
const WINDOW_LABEL: Record<MetricWindow, string> = { lifetime: '终身', d30: '近 30 天', d90: '近 90 天' };
const VB_KEYS = ['S', 'A', 'B', 'C', 'none'] as const;
const VB_COLOR: Record<string, string> = { S: '#faad14', A: '#2f54eb', B: '#13c2c2', C: '#bfbfbf', none: '#f0f0f0' };
const LC_COLOR: Record<string, string> = { new: '#52c41a', growing: '#13c2c2', mature: '#2f54eb', declining: '#fa8c16', churned: '#ff4d4f', inactive: '#d9d9d9' };

interface Distribution { valueBands: Record<string, number>; lifecycles: Record<string, number> }

const isCents = (m: MetricKey) => METRIC_META[m].valueKind === 'cents';
const isBps = (m: MetricKey) => METRIC_META[m].valueKind === 'bps';
const canTenure = (m: MetricKey) => ['count', 'days'].includes(METRIC_META[m].valueKind);
/** 类别型指标(目前只有市场分层):只能配分组表,不能配任何数值曲线 —— zod 也这么拦。 */
const isCategory = (m: MetricKey) => METRIC_META[m].valueKind === 'category';
const unitOf = (m: MetricKey) => (METRIC_META[m].valueKind === 'days' ? '天' : METRIC_META[m].valueKind === 'count' ? (m === 'activeDays' ? '天' : '笔') : '');

function defaultCurve(m: MetricKey): Curve {
  // 类别型:给一份能直接用的起手式 —— 空分组表保存不进去(zod 要求 ≥1 组),
  // 而"加了因子却报错保存不了"会让运营以为功能坏了。
  if (isCategory(m)) return { kind: 'categories', groups: [{ countries: ['CN'], pct: 100 }], defaultPct: 50 };
  if (isCents(m)) return { kind: 'linearCap', cap: '100000' };
  if (isBps(m)) return { kind: 'linearCap', cap: 10000 };
  return { kind: 'linearCap', cap: 10 };
}

/** 分组表编辑器:每组一行「国家多选 + 达成率」,底部一行「其余国家」。
 *  国家用两位码自由输入(`tags` 模式)—— 不内置 250 个选项:那张表会过期,
 *  而运营真正会用的就那么几个市场。输入时统一大写,重复由 zod 拦。 */
function CategoriesEditor({ curve, onChange }: {
  curve: Extract<Curve, { kind: 'categories' }>;
  onChange: (c: Extract<Curve, { kind: 'categories' }>) => void;
}) {
  const setGroup = (i: number, patch: Partial<{ countries: string[]; pct: number }>) =>
    onChange({ ...curve, groups: curve.groups.map((g, j) => (j === i ? { ...g, ...patch } : g)) });
  return (
    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
      {curve.groups.map((g, i) => (
        <Space key={i} wrap size="small" style={{ width: '100%' }}>
          <Select
            mode="tags" size="small" style={{ minWidth: 260 }} value={g.countries}
            placeholder="国家码,如 CN TH VN"
            onChange={(v: string[]) => setGroup(i, { countries: v.map((x) => x.trim().toUpperCase()).filter(Boolean) })}
            tokenSeparators={[',', ' ']}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>达成</Text>
          <InputNumber size="small" min={0} max={100} suffix="%" style={{ width: 92 }} value={g.pct}
            onChange={(v) => v != null && setGroup(i, { pct: Math.round(v) })} />
          <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除分组"
            disabled={curve.groups.length <= 1}
            onClick={() => onChange({ ...curve, groups: curve.groups.filter((_, j) => j !== i) })} />
          {g.countries.length > 0 && (
            <Text type="secondary" style={{ fontSize: 12 }}>{g.countries.map((c) => countryName(c)).join('、')}</Text>
          )}
        </Space>
      ))}
      <Space size="small" wrap>
        <Button size="small" type="dashed" icon={<PlusOutlined />}
          onClick={() => onChange({ ...curve, groups: [...curve.groups, { countries: [], pct: 50 }] })}>添加分组</Button>
        <Text type="secondary" style={{ fontSize: 12 }}>其余国家达成</Text>
        <InputNumber size="small" min={0} max={100} suffix="%" style={{ width: 92 }} value={curve.defaultPct}
          onChange={(v) => v != null && onChange({ ...curve, defaultPct: Math.round(v) })} />
      </Space>
    </div>
  );
}

/** 行内人话:当前参数意味着什么(维度字典之外唯一允许的动态文案 —— 由参数实时推导,非手写第二份)。 */
function hintOf(f: FactorConfig): string {
  const meta = METRIC_META[f.metric];
  const unit = unitOf(f.metric);
  if (f.curve.kind === 'categories') {
    const n = f.curve.groups.reduce((a, g) => a + g.countries.length, 0);
    return `已分组 ${f.curve.groups.length} 组共 ${n} 个国家,其余国家按 ${f.curve.defaultPct}% 计;识别不出国家的玩家记「无数据」,不参与本轴权重`;
  }
  if (f.curve.kind === 'linearCap') {
    const capText = isCents(f.metric)
      ? fmtUsd(f.curve.cap)
      : isBps(f.metric) ? `${(f.curve.cap as number) / 100}%` : `${f.curve.cap}${unit}`;
    return `${meta.label}达到 ${capText} 拿满该因子权重${f.tenureAdjusted ? ';注册不满此线按注册天数折算' : ''}`;
  }
  if (f.curve.kind === 'linearDown') {
    const fmt = (v: number) => (isBps(f.metric) ? `${v / 100}%` : `${v}${unit}`);
    return `${meta.label} ≤${fmt(f.curve.full)} 满分,≥${fmt(f.curve.zero)} 零分,中间线性递减(越小越好)`;
  }
  return `${meta.label}命中最近一档取其比例,超出全部档位为 0 分`;
}

export function UserProfileConfig() {
  const T = useAdminTime();
  const { message, modal } = App.useApp();
  const [config, setConfig] = useState<ProfileConfig | null>(null);
  const [savedJson, setSavedJson] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [dist, setDist] = useState<Distribution | null>(null);
  const [geoLoaded, setGeoLoaded] = useState(true); // 乐观默认:没拿到状态时不要吓唬人
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [recalcing, setRecalcing] = useState(false);
  const [preview, setPreview] = useState<Distribution | null>(null);
  const [dictOpen, setDictOpen] = useState(false);

  const dirty = useMemo(() => !!config && JSON.stringify(config) !== savedJson, [config, savedJson]);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  // 未保存离开拦截:改了没保存直接关页,原来是静默丢失 —— 浏览器原生确认兜一道。
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirtyRef.current) e.preventDefault(); };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const json = await fetch('/api/admin/user-profile').then((r) => r.json());
      if (!json.ok) throw new Error(json.error || '加载失败');
      setConfig(json.data.config);
      setSavedJson(JSON.stringify(json.data.config));
      setInvalid(json.data.invalid);
      setDist(json.data.distribution);
      setGeoLoaded(json.data.geo?.loaded !== false);
      setRefreshedAt(json.data.refreshedAt ?? null);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => { load(); }, [load]);

  const patchFactor = (dim: DimensionKey, i: number, patch: Partial<FactorConfig>) => {
    setConfig((c) => {
      if (!c) return c;
      const factors = c.dimensions[dim].factors.map((f, j) => (j === i ? { ...f, ...patch } : f));
      return { ...c, dimensions: { ...c.dimensions, [dim]: { ...c.dimensions[dim], factors } } };
    });
  };
  const removeFactor = (dim: DimensionKey, i: number) => {
    setConfig((c) => c && ({ ...c, dimensions: { ...c.dimensions, [dim]: { ...c.dimensions[dim], factors: c.dimensions[dim].factors.filter((_, j) => j !== i) } } }));
  };
  const addFactor = (dim: DimensionKey) => {
    const used = new Set(config?.dimensions[dim].factors.map((f) => f.metric));
    const metric = METRIC_KEYS.find((k) => !used.has(k)) ?? 'depositCount';
    const f: FactorConfig = { metric, window: METRIC_META[metric].windows[0], weight: 10, curve: defaultCurve(metric) };
    setConfig((c) => c && ({ ...c, dimensions: { ...c.dimensions, [dim]: { ...c.dimensions[dim], factors: [...c.dimensions[dim].factors, f] } } }));
  };

  async function requestPreview() {
    if (!config) return;
    setSaving(true);
    try {
      const json = await fetch('/api/admin/user-profile', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'preview', config }),
      }).then((r) => r.json());
      if (!json.ok) throw new Error(json.error || '预演失败');
      setPreview(json.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '预演失败');
    } finally {
      setSaving(false);
    }
  }

  async function confirmSave() {
    if (!config) return;
    setSaving(true);
    try {
      const json = await fetch('/api/admin/user-profile', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'save', config }),
      }).then((r) => r.json());
      if (!json.ok) throw new Error(json.error || '保存失败');
      setPreview(null);
      message.success('已保存。物化档最迟 6 小时自动生效;要立刻生效点「立即重算」。');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  async function recalc() {
    setRecalcing(true);
    try {
      const json = await fetch('/api/admin/user-profile', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'recalc' }),
      }).then((r) => r.json());
      if (!json.ok) throw new Error(json.error || '重算失败');
      message.success(`重算完成:扫描 ${json.data.scanned} 人,更新 ${json.data.changed} 人`);
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '重算失败');
    } finally {
      setRecalcing(false);
    }
  }

  function restoreDefaults() {
    modal.confirm({
      title: '恢复平台默认配置?',
      icon: <ExclamationCircleFilled />,
      content: '会把因子、权重、档位线、生命周期阈值全部改回平台默认值。改动仅进入草稿,仍要经「保存(先看预演)」确认后才生效。',
      okText: '恢复为默认草稿',
      cancelText: '取消',
      onOk: () => setConfig(structuredClone(DEFAULT_PROFILE_CONFIG)),
    });
  }

  if (loading || !config) return <Card loading />;

  const total = Object.values(dist?.valueBands ?? {}).reduce((s, n) => s + n, 0);

  return (
    <div>
      {/* ── 吸顶操作条:滚到哪,保存与未保存提示都在 ─────────────────────────── */}
      <div style={{ position: 'sticky', top: 0, zIndex: 20, background: '#f5f5f5', margin: '0 -8px', padding: '4px 8px 8px' }}>
        <Card size="small" styles={{ body: { padding: '8px 16px' } }}>
          <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
            <Space size="middle">
              <Text strong>画像维度配置</Text>
              {dirty && <Tag color="warning">有未保存修改</Tag>}
              {!dirty && <Text type="secondary" style={{ fontSize: 12 }}>与已保存配置一致</Text>}
            </Space>
            <Space>
              <Button size="small" loading={recalcing} onClick={recalc}>立即重算</Button>
              <Button size="small" type="primary" loading={saving} disabled={!dirty} onClick={requestPreview}>保存(先看预演)</Button>
              <Dropdown
                menu={{
                  items: [
                    { key: 'dict', label: '口径说明' },
                    { key: 'reset', label: '恢复平台默认' },
                  ],
                  onClick: ({ key }) => (key === 'dict' ? setDictOpen(true) : restoreDefaults()),
                }}
              >
                <Button size="small" icon={<MoreOutlined />} aria-label="更多操作" />
              </Dropdown>
            </Space>
          </Space>
        </Card>
      </div>

      {invalid && (
        <Alert
          type="error" showIcon style={{ marginBottom: 12 }}
          message="已保存的画像配置解析失败,系统正按平台默认配置打分"
          description="下方展示的是平台默认值,请检查并重新保存;此状态也会计入服务状况。"
        />
      )}

      {/* ── 分布横幅(校准仪表,人数统计的正式归宿在报表)─────────────────────── */}
      <Card size="small" style={{ marginBottom: 12 }} styles={{ body: { padding: '10px 16px' } }}>
        <Space direction="vertical" size={6} style={{ width: '100%' }}>
          <DistBar
            label="价值档" total={total}
            parts={VB_KEYS.map((k) => ({ key: k, label: VALUE_BAND_DICT[k].label, count: dist?.valueBands[k] ?? 0, color: VB_COLOR[k] }))}
          />
          <DistBar
            label="生命周期" total={total}
            parts={LIFECYCLE_KEYS.map((k) => ({ key: k, label: LIFECYCLE_DICT[k].label, count: dist?.lifecycles[k] ?? 0, color: LC_COLOR[k] }))}
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {refreshedAt ? `档位刷新于 ${T.dateTime(refreshedAt)} · ` : ''}每 6 小时自动刷新。满分线随业务增长会"通胀"(老用户全饱和),建议每季度对照分布校准一次。
          </Text>
        </Space>
      </Card>

      {/* ── 左锚点目录 + 右单列宽表单 ─────────────────────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: '128px minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <Anchor
          offsetTop={64}
          targetOffset={72}
          items={[
            ...DIM_KEYS.map((d) => ({ key: d, href: `#pd-${d}`, title: DIMENSION_DICT[d].label })),
            { key: 'bands', href: '#pd-bands', title: '档位分数线' },
            { key: 'lifecycle', href: '#pd-lifecycle', title: '生命周期' },
          ]}
        />

        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          {DIM_KEYS.map((dim) => {
            const d = config.dimensions[dim];
            const weightSum = d.factors.reduce((s, f) => s + f.weight, 0) || 1;
            return (
              <Card
                key={dim} id={`pd-${dim}`} size="small"
                title={
                  <Space size="small">
                    <span>{DIMENSION_DICT[dim].label}</span>
                    <Text type="secondary" style={{ fontSize: 12, fontWeight: 'normal' }}>{DIMENSION_DICT[dim].question}</Text>
                  </Space>
                }
                extra={
                  dim === 'value' ? (
                    <Tag color="blue">常开 · 不可停用</Tag>
                  ) : (
                    <Space>
                      <Text type="secondary" style={{ fontSize: 12 }}>启用</Text>
                      <Switch
                        size="small" checked={d.enabled}
                        onChange={(v) => setConfig((c) => c && ({ ...c, dimensions: { ...c.dimensions, [dim]: { ...c.dimensions[dim], enabled: v } } }))}
                      />
                    </Space>
                  )
                }
              >
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {d.factors.map((f, i) => (
                    <FactorRow
                      key={`${dim}-${i}`} factor={f} weightSum={weightSum}
                      onChange={(patch) => patchFactor(dim, i, patch)}
                      onRemove={() => removeFactor(dim, i)}
                      removable={d.factors.length > 1}
                      geoLoaded={geoLoaded}
                    />
                  ))}
                  <Space>
                    <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => addFactor(dim)}>添加因子</Button>
                    <Text type="secondary" style={{ fontSize: 12 }}>权重为相对值,按启用因子之和归一到 100 分</Text>
                  </Space>
                </Space>
              </Card>
            );
          })}

          <Card id="pd-bands" size="small" title="档位分数线">
            <Space wrap size="middle">
              {(['S', 'A', 'B'] as const).map((b) => (
                <span key={b}>
                  <Text type="secondary" style={{ marginRight: 4 }}>{b} ≥</Text>
                  <InputNumber
                    size="small" min={1} max={100} value={config.valueBands[b]}
                    onChange={(v) => v != null && setConfig((c) => c && ({ ...c, valueBands: { ...c.valueBands, [b]: v } }))}
                  />
                </span>
              ))}
              <Text type="secondary">低于 B 线 = C;从未充值且从未下注 = 「—」(不参与圈人)。分数线须严格递减。</Text>
            </Space>
          </Card>

          <Card id="pd-lifecycle" size="small" title="生命周期阈值">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
              <Card size="small" type="inner" title="阶段边界">
                <Space direction="vertical" size={10} style={{ width: '100%' }}>
                  <ThresholdField label="新手期" suffix="天" value={config.lifecycle.newDays} desc="注册不满此天数 = 新手"
                    onChange={(v) => setConfig((c) => c && ({ ...c, lifecycle: { ...c.lifecycle, newDays: v } }))} />
                  <ThresholdField label="流失线" suffix="天" value={config.lifecycle.churnDays} desc="最近下注超过此天数 = 流失"
                    onChange={(v) => setConfig((c) => c && ({ ...c, lifecycle: { ...c.lifecycle, churnDays: v } }))} />
                  <ThresholdField label="成熟资历" suffix="天" value={config.lifecycle.matureMinDays} desc="注册超过此天数才可能进入成熟"
                    onChange={(v) => setConfig((c) => c && ({ ...c, lifecycle: { ...c.lifecycle, matureMinDays: v } }))} />
                </Space>
              </Card>
              <Card size="small" type="inner" title="活跃判定">
                <Space direction="vertical" size={10} style={{ width: '100%' }}>
                  <ThresholdField label="衰退窗" suffix="天" value={config.lifecycle.declineWindow} desc="近一窗与前一窗对比的窗口长度"
                    onChange={(v) => setConfig((c) => c && ({ ...c, lifecycle: { ...c.lifecycle, declineWindow: v } }))} />
                  <ThresholdField label="衰退比例" suffix="%" max={99} value={config.lifecycle.declineRatioPct} desc="近窗活跃低于前窗的此比例 = 衰退"
                    onChange={(v) => setConfig((c) => c && ({ ...c, lifecycle: { ...c.lifecycle, declineRatioPct: v } }))} />
                  <ThresholdField label="成熟活跃" suffix="天/30天" value={config.lifecycle.matureActiveDays} desc="近 30 天活跃达此天数才算成熟"
                    onChange={(v) => setConfig((c) => c && ({ ...c, lifecycle: { ...c.lifecycle, matureActiveDays: v } }))} />
                </Space>
              </Card>
            </div>
          </Card>
        </Space>
      </div>

      {/* ── 口径说明抽屉(维度字典渲染)──────────────────────────────────────── */}
      <Drawer title="口径说明(每个数字是什么)" open={dictOpen} onClose={() => setDictOpen(false)} width={480}>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <div>
            {(['value', 'activity', 'safety', 'bonusHealth', 'stickiness'] as const).map((k) => (
              <div key={k} style={{ marginBottom: 8 }}>
                <Text strong>{DIMENSION_DICT[k].label}</Text>
                <Text type="secondary"> —— {DIMENSION_DICT[k].question}。{DIMENSION_DICT[k].scoreMeaning}</Text>
              </div>
            ))}
          </div>
          <Divider style={{ margin: '4px 0' }} />
          <div>
            <Text strong>指标口径:</Text>
            <ul style={{ margin: '8px 0 0', paddingLeft: 20 }}>
              {METRIC_KEYS.map((k) => (
                <li key={k}><Text type="secondary"><Text>{METRIC_META[k].label}</Text> —— {METRIC_META[k].desc}</Text></li>
              ))}
            </ul>
          </div>
          <Divider style={{ margin: '4px 0' }} />
          <Space size={[16, 8]} wrap>
            {LIFECYCLE_KEYS.map((k) => (
              <Text key={k} type="secondary"><Tag>{LIFECYCLE_DICT[k].label}</Tag>{LIFECYCLE_DICT[k].desc}</Text>
            ))}
          </Space>
          <Space size={[16, 8]} wrap>
            {VB_KEYS.map((k) => (
              <Text key={k} type="secondary"><Tag>{VALUE_BAND_DICT[k].label}</Tag>{VALUE_BAND_DICT[k].desc}</Text>
            ))}
          </Space>
        </Space>
      </Drawer>

      {/* ── 保存预演确认框(变化高亮)───────────────────────────────────────── */}
      <Modal
        title="保存预演 · 各档人数对照(现在 → 保存后)"
        open={!!preview}
        onOk={confirmSave}
        onCancel={() => setPreview(null)}
        okText="确认保存"
        cancelText="再改改"
        confirmLoading={saving}
      >
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <PreviewDiff label="价值档" keys={VB_KEYS.map((k) => ({ key: k, label: VALUE_BAND_DICT[k].label }))} cur={dist?.valueBands ?? {}} next={preview?.valueBands ?? {}} />
          <PreviewDiff label="生命周期" keys={LIFECYCLE_KEYS.map((k) => ({ key: k, label: LIFECYCLE_DICT[k].label }))} cur={dist?.lifecycles ?? {}} next={preview?.lifecycles ?? {}} />
          <Alert
            type="warning" showIcon
            message="档位变化会即时改变营销规则与群发的命中人群"
            description="确认保存后,物化档最迟 6 小时自动生效;要立刻生效,保存后点「立即重算」。"
          />
        </Space>
      </Modal>
    </div>
  );
}

// ── 因子行卡:上行选指标/窗口/权重,下行曲线参数摊开 ─────────────────────────────
function FactorRow({ factor: f, weightSum, onChange, onRemove, removable, geoLoaded }: {
  factor: FactorConfig; weightSum: number;
  onChange: (patch: Partial<FactorConfig>) => void; onRemove: () => void; removable: boolean;
  /** 地理数据集导没导 —— 没导的话市场分层因子对所有玩家都不生效,必须就地说,不能只在别处说。 */
  geoLoaded: boolean;
}) {
  const bps = isBps(f.metric);
  const cents = isCents(f.metric);
  const category = isCategory(f.metric);
  const kindOptions = category
    // 类别型只有一种曲线 —— 给个只读的单选,而不是让运营选一个保存不进去的组合。
    ? [{ value: 'categories', label: '分组表(按国家分组给分)' }]
    : [
      { value: 'linearCap', label: '线性封顶(越大越好)' },
      ...(cents ? [] : [{ value: 'linearDown', label: '反向线性(越小越好)' }]),
      { value: 'buckets', label: '分段表(阶梯)' },
    ];
  const switchKind = (kind: string) => {
    if (kind === f.curve.kind) return;
    if (kind === 'linearCap') onChange({ curve: defaultCurve(f.metric) });
    else if (kind === 'linearDown') onChange({ curve: { kind: 'linearDown', full: bps ? 2000 : 1, zero: bps ? 9000 : 6 }, tenureAdjusted: undefined });
    else onChange({ curve: { kind: 'buckets', buckets: [{ lte: 3, pct: 100 }, { lte: 7, pct: 60 }, { lte: 14, pct: 30 }] }, tenureAdjusted: undefined });
  };
  const bpsIn = (v: number) => Math.round(v * 100);
  const bpsOut = (v: number) => v / 100;

  return (
    <div style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: '10px 12px' }}>
      <Space style={{ width: '100%', justifyContent: 'space-between' }} wrap>
        <Space wrap>
          <Select
            size="small" style={{ width: 150 }} value={f.metric}
            options={METRIC_KEYS.map((k) => ({ value: k, label: METRIC_META[k].label }))}
            onChange={(m: MetricKey) => onChange({ metric: m, window: METRIC_META[m].windows[0], curve: defaultCurve(m), tenureAdjusted: undefined })}
          />
          <Select
            size="small" style={{ width: 110 }} value={f.window}
            options={METRIC_META[f.metric].windows.map((w) => ({ value: w, label: WINDOW_LABEL[w] }))}
            onChange={(w: MetricWindow) => onChange({ window: w })}
          />
        </Space>
        <Space>
          <Text type="secondary" style={{ fontSize: 12 }}>权重</Text>
          <InputNumber size="small" min={1} style={{ width: 64 }} value={f.weight} onChange={(v) => v != null && onChange({ weight: v })} />
          <Text type="secondary" style={{ fontFamily: 'monospace', fontSize: 12 }}>≈{Math.round((f.weight / weightSum) * 100)}%</Text>
          <Popconfirm title="删除这个因子?" okText="删除" cancelText="取消" onConfirm={onRemove} disabled={!removable}>
            <Button size="small" type="text" danger icon={<DeleteOutlined />} disabled={!removable} aria-label="删除因子" />
          </Popconfirm>
        </Space>
      </Space>

      <div style={{ background: '#fafafa', borderRadius: 6, padding: '6px 10px', marginTop: 8 }}>
        <Space wrap size="small" style={{ width: '100%' }}>
          <Select size="small" style={{ width: 220 }} value={f.curve.kind} options={kindOptions} onChange={switchKind} disabled={category} />
          {f.curve.kind === 'categories' && (
            <>
              {!geoLoaded && (
                <Alert
                  type="warning" showIcon style={{ width: '100%', marginBottom: 6 }}
                  message="地理数据集未导入,该因子当前对所有玩家都不生效"
                  description="所有玩家的归属地都是空,这个因子会被记成「无数据」而不参与打分 —— 配置看着生效,实际不动分。请让运维执行 npm run geoip:import。"
                />
              )}
              <CategoriesEditor curve={f.curve} onChange={(c) => onChange({ curve: c })} />
            </>
          )}
          {f.curve.kind === 'linearCap' && (
            <>
              <Text type="secondary" style={{ fontSize: 12 }}>满分线</Text>
              {cents ? (
                <InputNumber
                  size="small" min={0.01} precision={2} prefix="$" style={{ width: 120 }}
                  value={Number(f.curve.cap) / 100}
                  onChange={(v) => v != null && onChange({ curve: { ...f.curve, kind: 'linearCap', cap: String(Math.round(v * 100)) } })}
                />
              ) : (
                <InputNumber
                  size="small" min={bps ? 0.01 : 1} style={{ width: 110 }}
                  precision={bps ? 2 : 0} suffix={bps ? '%' : unitOf(f.metric)}
                  value={bps ? bpsOut(f.curve.cap as number) : (f.curve.cap as number)}
                  onChange={(v) => v != null && onChange({ curve: { ...f.curve, kind: 'linearCap', cap: bps ? bpsIn(v) : Math.round(v) } })}
                />
              )}
              {canTenure(f.metric) && (
                <Checkbox
                  checked={!!f.tenureAdjusted}
                  onChange={(e) => onChange({ tenureAdjusted: e.target.checked || undefined })}
                >
                  <Text style={{ fontSize: 12 }}>新客折算</Text>
                </Checkbox>
              )}
            </>
          )}
          {f.curve.kind === 'linearDown' && (
            <>
              <Text type="secondary" style={{ fontSize: 12 }}>≤此满分</Text>
              <InputNumber
                size="small" min={0} style={{ width: 100 }} precision={bps ? 2 : 0} suffix={bps ? '%' : unitOf(f.metric)}
                value={bps ? bpsOut(f.curve.full) : f.curve.full}
                onChange={(v) => v != null && f.curve.kind === 'linearDown' && onChange({ curve: { ...f.curve, full: bps ? bpsIn(v) : Math.round(v) } })}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>≥此零分</Text>
              <InputNumber
                size="small" min={1} style={{ width: 100 }} precision={bps ? 2 : 0} suffix={bps ? '%' : unitOf(f.metric)}
                value={bps ? bpsOut(f.curve.zero) : f.curve.zero}
                onChange={(v) => v != null && f.curve.kind === 'linearDown' && onChange({ curve: { ...f.curve, zero: bps ? bpsIn(v) : Math.round(v) } })}
              />
            </>
          )}
          {f.curve.kind === 'buckets' && (
            <>
              {f.curve.buckets.map((b, i) => (
                <span key={i} style={{ whiteSpace: 'nowrap' }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>≤</Text>
                  <InputNumber
                    size="small" min={0} style={{ width: 60 }} value={b.lte}
                    onChange={(v) => v != null && f.curve.kind === 'buckets' && onChange({ curve: { ...f.curve, buckets: f.curve.buckets.map((x, j) => (j === i ? { ...x, lte: Math.round(v) } : x)) } })}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}> → </Text>
                  <InputNumber
                    size="small" min={0} max={100} style={{ width: 66 }} suffix="%" value={b.pct}
                    onChange={(v) => v != null && f.curve.kind === 'buckets' && onChange({ curve: { ...f.curve, buckets: f.curve.buckets.map((x, j) => (j === i ? { ...x, pct: Math.round(v) } : x)) } })}
                  />
                  <Button
                    size="small" type="text" danger icon={<DeleteOutlined />} aria-label="删除档位"
                    disabled={f.curve.kind === 'buckets' && f.curve.buckets.length <= 1}
                    onClick={() => f.curve.kind === 'buckets' && onChange({ curve: { ...f.curve, buckets: f.curve.buckets.filter((_, j) => j !== i) } })}
                  />
                </span>
              ))}
              <Button
                size="small" type="dashed" icon={<PlusOutlined />}
                onClick={() => f.curve.kind === 'buckets' && onChange({ curve: { ...f.curve, buckets: [...f.curve.buckets, { lte: (f.curve.buckets[f.curve.buckets.length - 1]?.lte ?? 0) + 7, pct: 0 }] } })}
              >档</Button>
            </>
          )}
          <Text type="secondary" style={{ fontSize: 12, marginLeft: 'auto' }}>{hintOf(f)}</Text>
        </Space>
      </div>
    </div>
  );
}

// ── 分布条形(堆叠占比 + 图例数字)────────────────────────────────────────────
function DistBar({ label, total, parts }: {
  label: string; total: number;
  parts: { key: string; label: string; count: number; color: string }[];
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <Text type="secondary" style={{ width: 56, flexShrink: 0, fontSize: 12 }}>{label}</Text>
      <div style={{ flex: 1, display: 'flex', height: 12, borderRadius: 4, overflow: 'hidden', background: '#f5f5f5' }}>
        {total > 0 && parts.filter((p) => p.count > 0).map((p) => (
          <span key={p.key} title={`${p.label} ${p.count}`} style={{ flex: `0 0 ${(p.count / total) * 100}%`, background: p.color }} />
        ))}
      </div>
      <Space size={8} wrap style={{ flexShrink: 0 }}>
        {parts.map((p) => (
          <Text key={p.key} type="secondary" style={{ fontSize: 11 }}>
            <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 2, background: p.color, marginRight: 3 }} />
            {p.label} {p.count}
          </Text>
        ))}
      </Space>
    </div>
  );
}

// ── 预演对照(变化高亮,未变置灰)────────────────────────────────────────────
function PreviewDiff({ label, keys, cur, next }: {
  label: string; keys: { key: string; label: string }[];
  cur: Record<string, number>; next: Record<string, number>;
}) {
  return (
    <div>
      <Text type="secondary" style={{ marginRight: 8, fontSize: 12 }}>{label}</Text>
      <Space size={[6, 6]} wrap>
        {keys.map(({ key, label: l }) => {
          const a = cur[key] ?? 0;
          const b = next[key] ?? 0;
          const delta = b - a;
          return (
            <Tag key={key} color={delta > 0 ? 'green' : delta < 0 ? 'orange' : undefined} style={delta === 0 ? { color: '#999' } : undefined}>
              {l} {a} → {b}{delta !== 0 ? (delta > 0 ? ` ↑${delta}` : ` ↓${-delta}`) : ''}
            </Tag>
          );
        })}
      </Space>
    </div>
  );
}

// ── 生命周期阈值字段(带一行人话说明)─────────────────────────────────────────
function ThresholdField({ label, suffix, value, desc, onChange, max = 365 }: {
  label: string; suffix: string; value: number; desc: string; onChange: (v: number) => void; max?: number;
}) {
  return (
    <div>
      <Space>
        <Text style={{ width: 64, display: 'inline-block' }}>{label}</Text>
        <InputNumber size="small" min={1} max={max} value={value} onChange={(v) => v != null && onChange(v)} />
        <Text type="secondary" style={{ fontSize: 12 }}>{suffix}</Text>
      </Space>
      <div><Text type="secondary" style={{ fontSize: 12, marginLeft: 64 }}>{desc}</Text></div>
    </div>
  );
}
