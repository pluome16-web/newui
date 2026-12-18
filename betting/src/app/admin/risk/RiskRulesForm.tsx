'use client';
import { useEffect, useState, useRef } from 'react';
import { App, Alert, Button, Card, Divider, InputNumber, Space, Switch, Tag, Typography } from 'antd';
import Link from 'next/link';
import { RISK_RULE_DEFAULTS } from '@/lib/riskRulesSpec';
import { SPLIT_MIN_COUNT_FLOOR, SPLIT_MIN_COUNT_CEIL, SPLIT_WINDOW_HOURS_FLOOR, SPLIT_WINDOW_HOURS_CEIL } from '@/lib/splitWithdrawalSpec';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';

const { Text } = Typography;

interface Rules {
  largeBet: { enabled: boolean; thresholdUsd: number };
  betVelocity: { enabled: boolean; perMin: number };
  largeWithdrawal: { enabled: boolean; thresholdUsd: number };
  rapidWithdrawal: { enabled: boolean };
  multiAccount: { enabled: boolean; minAccounts: number; windowDays: number; matchUa: boolean };
  largeDeposit: { enabled: boolean; thresholdUsd: number };
  depositVelocity: { enabled: boolean; perDay: number };
  chargeback: { enabled: boolean; maxCount: number };
  passThrough: { enabled: boolean; minWagerRatioPct: number; windowHours: number };
  splitWithdrawal: { enabled: boolean; minCount: number; windowHours: number };
  bigWin: { enabled: boolean; thresholdUsd: number };
  scoring: { highThreshold: number; forceReviewHighRisk: boolean };
}

// 默认值**只从服务端那一份来**(`riskRulesSpec` 是无 IO 的纯层,客户端引得动)。
// 这里曾经抄过一份 11 组的 `DEFAULTS` —— 两份碰巧一致,而 #1 那个 🔴
// 正是"碰巧一致"直到某天不一致(改了服务端没改表单,运营一保存就把闸关了)。
const DEFAULTS: Rules = RISK_RULE_DEFAULTS;

function merge(raw: unknown): Rules {
  const r = (raw as Partial<Rules>) ?? {};
  return {
    largeBet: { ...DEFAULTS.largeBet, ...(r.largeBet ?? {}) },
    betVelocity: { ...DEFAULTS.betVelocity, ...(r.betVelocity ?? {}) },
    largeWithdrawal: { ...DEFAULTS.largeWithdrawal, ...(r.largeWithdrawal ?? {}) },
    rapidWithdrawal: { ...DEFAULTS.rapidWithdrawal, ...(r.rapidWithdrawal ?? {}) },
    multiAccount: { ...DEFAULTS.multiAccount, ...(r.multiAccount ?? {}) },
    largeDeposit: { ...DEFAULTS.largeDeposit, ...(r.largeDeposit ?? {}) },
    depositVelocity: { ...DEFAULTS.depositVelocity, ...(r.depositVelocity ?? {}) },
    chargeback: { ...DEFAULTS.chargeback, ...(r.chargeback ?? {}) },
    passThrough: { ...DEFAULTS.passThrough, ...(r.passThrough ?? {}) },
    splitWithdrawal: { ...DEFAULTS.splitWithdrawal, ...(r.splitWithdrawal ?? {}) },
    bigWin: { ...DEFAULTS.bigWin, ...(r.bigWin ?? {}) },
    scoring: { ...DEFAULTS.scoring, ...(r.scoring ?? {}) },
  };
}

// Fixed handling per scenario (not configurable): betting → notify, withdrawal → review.
function Handling({ kind }: { kind: 'notify' | 'review' }) {
  return kind === 'notify' ? (
    <Tag color="blue">触发后:通知运营处理</Tag>
  ) : (
    <Tag color="orange">触发后:转人工审核(标记提现,需运营放行)</Tag>
  );
}

export function RiskRulesForm({ initialConfig }: {
  /**
   * **首屏配置,服务端直出**(2026-08-27)。七个配置表单页拉的是同一个接口
   * (`/api/admin/tenant`),现在由各自的页面在服务端取一次直接传进来 ——
   * 省掉「挂载 → useEffect → 打接口」那一整个往返,也不再有「先显示默认值、
   * 一瞬后跳成真实值」的闪动(那一下会让人以为自己的配置丢了)。
   */
  initialConfig?: Record<string, unknown> | null;
}) {
  const { message } = App.useApp();
  const [rules, setRules] = useState<Rules>(
    initialConfig ? merge((initialConfig as { risk?: unknown }).risk) : DEFAULTS,
  );
  const [loading, setLoading] = useState(!initialConfig);
  const [saving, setSaving] = useState(false);
  const seeded = useRef(!!initialConfig);

  useEffect(() => {
    // 首屏已由服务端直出,挂载时**不再重复拉一次**;保存后照常重新拉。
    if (seeded.current) { seeded.current = false; return; }
    (async () => {
      setLoading(true);
      try {
        const res = await fetch('/api/admin/tenant');
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        setRules(merge(json.data?.config?.risk));
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function patch<K extends keyof Rules>(key: K, p: Partial<Rules[K]>) {
    setRules((prev) => ({ ...prev, [key]: { ...prev[key], ...p } }));
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ risk: rules }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // 按服务端回的那一份回填 —— 放松了管控的规则会被还原成旧值并转成审批单(T13b)。
      const applied = merge(json.data?.config?.risk);
      setRules(applied);
      notifyTenantSave(json.data, '已保存', () => setRules(applied));
    } catch (e) {
      notifyTenantSaveError(e);
    } finally {
      setSaving(false);
    }
  }

  const row = (
    label: string,
    desc: string,
    enabled: boolean,
    onEnabled: (v: boolean) => void,
    handling: 'notify' | 'review',
    threshold?: { value: number; onChange: (v: number) => void; prefix: string; suffix: string; label: string },
  ) => (
    <div style={{ marginBottom: 8 }}>
      <Space align="center" style={{ marginBottom: 8 }} wrap>
        <Switch checked={enabled} onChange={onEnabled} />
        <Text strong>{label}</Text>
        <Handling kind={handling} />
        <Text type="secondary" style={{ fontSize: 12 }}>{desc}</Text>
      </Space>
      {threshold && (
        <div style={{ paddingLeft: 44, opacity: enabled ? 1 : 0.5, pointerEvents: enabled ? 'auto' : 'none' }}>
          <Text type="secondary" style={{ marginRight: 8 }}>{threshold.label}</Text>
          <InputNumber
            min={threshold.suffix === '笔' ? 1 : 0}
            value={threshold.value}
            onChange={(v) => threshold.onChange(Number(v ?? 0))}
            prefix={threshold.prefix}
            addonAfter={threshold.suffix}
            style={{ width: 180 }}
          />
        </div>
      )}
    </div>
  );

  return (
    <Card loading={loading}>
      {/* 标题由外层页头承担(risk-rules/page.tsx);2026-07-31 批 3 守卫抓出本页
          与页头并存的第二个标题 —— 与 VIP/签到/提现规则/系统配置同类,第 5 处。 */}
      <Typography.Paragraph type="secondary">
        每个场景可独立开关、设阈值。阈值金额均按 USD(其他币种自动折算)。
        <strong>处置办法由场景固定</strong>:投注类命中「通知运营」,提现类命中「转人工审核」——
        标记该笔提现为需审核,运营在「提现审核」页核实后再放行。
      </Typography.Paragraph>

      {/* ⚠️ 这段指路是**承重的,不是客套**(2026-08-31 用户提出归属问题时查出来的)。
          本页配的全是**报警线**:越线只是通知运营 / 转人工,动作本身照样成立。
          而真正拒绝动作的**拒绝闸**在「资金限额」页,是同一批维度的另一个数
          (单笔投注:这里报警 $100 / 那里拒绝 $5000)。
          两页此前还分在两个菜单组里,于是运营想"拦住大额下注"时会来这一页改阈值,
          改完之后注照下、只是他多收了一堆告警 —— 不报错、后台看着一切正常。
          页面已挪到同一组相邻,这句话是第二道:**别删,也别改成泛泛的"另见"**,
          它要说清「这里报警、那里拒绝」这个区别本身。 */}
      <Alert
        type="info" showIcon style={{ marginBottom: 16 }}
        message="这一页设的是「报警线」,不是「拒绝线」"
        description={
          <>命中本页的阈值只会<b>通知运营或转人工审核,动作本身照常成立</b>。要让越线的下注 / 派彩 / 后台调额<b>直接被拒</b>,请配 <Link href="/admin/limits">资金限额</Link> 页。</>
        }
      />

      {row('大额投注', '单笔投注超过阈值(达 5 倍判高危)', rules.largeBet.enabled,
        (v) => patch('largeBet', { enabled: v }), 'notify',
        { value: rules.largeBet.thresholdUsd, onChange: (v) => patch('largeBet', { thresholdUsd: v }), prefix: '$', suffix: 'USD', label: '阈值' })}
      <Divider style={{ margin: '12px 0' }} />

      {row('高频投注', '近 1 分钟投注笔数超过阈值(自研 + 三方合计)', rules.betVelocity.enabled,
        (v) => patch('betVelocity', { enabled: v }), 'notify',
        { value: rules.betVelocity.perMin, onChange: (v) => patch('betVelocity', { perMin: v }), prefix: '', suffix: '笔', label: '每分钟' })}
      <Divider style={{ margin: '12px 0' }} />

      {row('大额提现', '单笔提现超过阈值(达 4 倍判高危)', rules.largeWithdrawal.enabled,
        (v) => patch('largeWithdrawal', { enabled: v }), 'review',
        { value: rules.largeWithdrawal.thresholdUsd, onChange: (v) => patch('largeWithdrawal', { thresholdUsd: v }), prefix: '$', suffix: 'USD', label: '阈值' })}
      <Divider style={{ margin: '12px 0' }} />

      {row('异常提现', '无任何成功充值记录即发起提现(高危)', rules.rapidWithdrawal.enabled,
        (v) => patch('rapidWithdrawal', { enabled: v }), 'review')}
      <Divider style={{ margin: '12px 0' }} />

      {row('大额充值', '单笔充值超过阈值(达 5 倍判高危)', rules.largeDeposit.enabled,
        (v) => patch('largeDeposit', { enabled: v }), 'notify',
        { value: rules.largeDeposit.thresholdUsd, onChange: (v) => patch('largeDeposit', { thresholdUsd: v }), prefix: '$', suffix: 'USD', label: '阈值' })}
      <Divider style={{ margin: '12px 0' }} />

      {row('充值高频(疑拆分)', '同一玩家当日充值笔数超过阈值', rules.depositVelocity.enabled,
        (v) => patch('depositVelocity', { enabled: v }), 'notify',
        { value: rules.depositVelocity.perDay, onChange: (v) => patch('depositVelocity', { perDay: v }), prefix: '', suffix: '笔', label: '每日' })}
      <Divider style={{ margin: '12px 0' }} />

      {row('充值退单', '累计充值退单/冲正达到阈值(高危,疑欺诈)', rules.chargeback.enabled,
        (v) => patch('chargeback', { enabled: v }), 'notify',
        { value: rules.chargeback.maxCount, onChange: (v) => patch('chargeback', { maxCount: v }), prefix: '', suffix: '笔', label: '累计达' })}
      <Divider style={{ margin: '12px 0' }} />

      {row('大额中奖', '单笔中奖超过阈值(达 5 倍判高危)——庄家敞口预警,自研+三方', rules.bigWin.enabled,
        (v) => patch('bigWin', { enabled: v }), 'notify',
        { value: rules.bigWin.thresholdUsd, onChange: (v) => patch('bigWin', { thresholdUsd: v }), prefix: '$', suffix: 'USD', label: '阈值' })}
      <Divider style={{ margin: '12px 0' }} />

      <div>
        <Space align="center" style={{ marginBottom: 8 }} wrap>
          <Switch checked={rules.multiAccount.enabled} onChange={(v) => patch('multiAccount', { enabled: v })} />
          <Text strong>多账户 / 同设备关联</Text>
          <Tag color="blue">触发后:通知运营处理</Tag>
          <Text type="secondary" style={{ fontSize: 12 }}>基于会话 IP{rules.multiAccount.matchUa ? '+设备(UA)' : ''} 关联同租户账户(注册/提现时检测 + 后台可手动扫描)</Text>
        </Space>
        <div style={{ paddingLeft: 44, opacity: rules.multiAccount.enabled ? 1 : 0.5, pointerEvents: rules.multiAccount.enabled ? 'auto' : 'none' }}>
          <Space wrap size="large">
            <span>
              <Text type="secondary" style={{ marginRight: 8 }}>关联账户数 ≥</Text>
              <InputNumber min={2} value={rules.multiAccount.minAccounts} onChange={(v) => patch('multiAccount', { minAccounts: Number(v ?? 2) })} addonAfter="个" style={{ width: 130 }} />
            </span>
            <span>
              <Text type="secondary" style={{ marginRight: 8 }}>时间窗</Text>
              <InputNumber min={1} value={rules.multiAccount.windowDays} onChange={(v) => patch('multiAccount', { windowDays: Number(v ?? 1) })} addonAfter="天" style={{ width: 130 }} />
            </span>
            <span>
              <Switch size="small" checked={rules.multiAccount.matchUa} onChange={(v) => patch('multiAccount', { matchUa: v })} />
              <Text type="secondary" style={{ marginLeft: 8 }}>需同设备(UA)——更严、误报更少;关则仅同 IP</Text>
            </span>
          </Space>
        </div>
      </div>

      <Divider style={{ margin: '12px 0' }} />

      <div>
        <Space align="center" style={{ marginBottom: 8 }} wrap>
          <Switch checked={rules.passThrough.enabled} onChange={(v) => patch('passThrough', { enabled: v })} />
          <Text strong>过账套现</Text>
          <Handling kind="review" />
          <Text type="secondary" style={{ fontSize: 12 }}>窗口内充值后几乎不投注即提现(疑洗钱/奖金套现,自研+三方投注合计)</Text>
        </Space>
        <div style={{ paddingLeft: 44, opacity: rules.passThrough.enabled ? 1 : 0.5, pointerEvents: rules.passThrough.enabled ? 'auto' : 'none' }}>
          <Space wrap size="large">
            <span>
              <Text type="secondary" style={{ marginRight: 8 }}>投注需达充值的 ≥</Text>
              <InputNumber min={0} max={100} value={rules.passThrough.minWagerRatioPct} onChange={(v) => patch('passThrough', { minWagerRatioPct: Number(v ?? 0) })} addonAfter="%" style={{ width: 130 }} />
            </span>
            <span>
              <Text type="secondary" style={{ marginRight: 8 }}>时间窗</Text>
              <InputNumber min={1} value={rules.passThrough.windowHours} onChange={(v) => patch('passThrough', { windowHours: Number(v ?? 1) })} addonAfter="小时" style={{ width: 130 }} />
            </span>
          </Space>
        </div>
      </div>

      <Divider style={{ margin: '12px 0' }} />

      <div>
        <Space align="center" style={{ marginBottom: 8 }} wrap>
          <Switch checked={rules.splitWithdrawal.enabled} onChange={(v) => patch('splitWithdrawal', { enabled: v })} />
          <Text strong>拆单提现</Text>
          <Handling kind="review" />
          <Text type="secondary" style={{ fontSize: 12 }}>同一玩家在窗口内提现笔数达到阈值时转人工审核(疑拆成小额绕过额度;只数笔数,失败 / 取消 / 驳回的不计)</Text>
        </Space>
        <div style={{ paddingLeft: 44, opacity: rules.splitWithdrawal.enabled ? 1 : 0.5, pointerEvents: rules.splitWithdrawal.enabled ? 'auto' : 'none' }}>
          <Space wrap size="large">
            <span>
              <Text type="secondary" style={{ marginRight: 8 }}>一个时间窗内提现笔数(含本笔)达到 ≥</Text>
              <InputNumber min={SPLIT_MIN_COUNT_FLOOR} max={SPLIT_MIN_COUNT_CEIL} precision={0} value={rules.splitWithdrawal.minCount} onChange={(v) => patch('splitWithdrawal', { minCount: Number(v ?? SPLIT_MIN_COUNT_FLOOR) })} addonAfter="笔" style={{ width: 130 }} />
            </span>
            <span>
              <Text type="secondary" style={{ marginRight: 8 }}>时间窗</Text>
              <InputNumber min={SPLIT_WINDOW_HOURS_FLOOR} max={SPLIT_WINDOW_HOURS_CEIL} precision={0} value={rules.splitWithdrawal.windowHours} onChange={(v) => patch('splitWithdrawal', { windowHours: Number(v ?? SPLIT_WINDOW_HOURS_FLOOR) })} addonAfter="小时" style={{ width: 130 }} />
            </span>
          </Space>
        </div>
      </div>

      <Divider style={{ margin: '12px 0' }} />

      <div>
        <Space align="center" style={{ marginBottom: 8 }} wrap>
          <Text strong>风险评分</Text>
          <Text type="secondary" style={{ fontSize: 12 }}>按告警/退单/充提比/新号大额综合评分(0-100),用户列表显示、可驱动提现审核</Text>
        </Space>
        <div style={{ paddingLeft: 12 }}>
          <Space wrap size="large">
            <span>
              <Text type="secondary" style={{ marginRight: 8 }}>高风险阈值 ≥</Text>
              <InputNumber min={1} max={100} value={rules.scoring.highThreshold} onChange={(v) => patch('scoring', { highThreshold: Number(v ?? 60) })} addonAfter="分" style={{ width: 130 }} />
            </span>
            <span>
              <Switch size="small" checked={rules.scoring.forceReviewHighRisk} onChange={(v) => patch('scoring', { forceReviewHighRisk: v })} />
              <Text type="secondary" style={{ marginLeft: 8 }}>高风险用户提现强制人工审核(不自动放行)</Text>
            </span>
          </Space>
        </div>
      </div>

      <div style={{ marginTop: 24 }}>
        <Button type="primary" loading={saving} onClick={save}>保存风控规则</Button>
      </div>
    </Card>
  );
}
