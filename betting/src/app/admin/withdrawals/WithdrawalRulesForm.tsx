'use client';
import { useEffect, useState, useRef } from 'react';
import { Alert, App, Button, Card, Col, Divider, InputNumber, Row, Space, Switch, Typography } from 'antd';
// 运营看到的这句话必须与玩家看到的**是同一个字符串** —— 各写一遍的话,
// 改了玩家端文案而后台还在教运营找旧的那句,运营会以为自己看错了页面。
import { WITHDRAW_CLOSED_MSG } from '@/lib/withdrawNotice';
import { WITHDRAWAL_DEFAULTS, ADDRESS_COOLDOWN_HOURS_DEFAULT, type WithdrawalConfig } from '@/lib/withdrawalConfigSpec';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';

const { Title, Text } = Typography;

// 类型与默认值**只从服务端那一份来**(`withdrawalConfigSpec` 是无 IO 的纯层,客户端引得动)。
// 这里曾经抄过一份 14 个键的 `DEFAULTS`,而 2026-08-30 把 `requirePaymentPassword` 的默认值
// 从 false 改成 true 时**只改了服务端那份**。后果不是显示得难看:新建租户的 config 里没有
// `withdrawal` 这一块,于是这个开关显示**关着**而系统实际在要求;更糟的是下面 `save()` 会把
// 整块原样 PUT 上去 —— 运营为了改手续费按一次保存,就把这道防盗提币的闸**真的关掉了**。
// 所以判据不是「记得两边一起改」,是「只能有一份」(2026-08-31 盘点 #1)。
type Cfg = WithdrawalConfig;
const DEFAULTS = WITHDRAWAL_DEFAULTS;


function merge(raw: unknown): Cfg {
  const r = (raw as Partial<Cfg>) ?? {};
  return { ...DEFAULTS, ...r };
}

export function WithdrawalRulesForm({ initialConfig }: {
  /**
   * **首屏配置,服务端直出**(2026-08-27)。七个配置表单页拉的是同一个接口
   * (`/api/admin/tenant`),现在由各自的页面在服务端取一次直接传进来 ——
   * 省掉「挂载 → useEffect → 打接口」那一整个往返,也不再有「先显示默认值、
   * 一瞬后跳成真实值」的闪动(那一下会让人以为自己的配置丢了)。
   */
  initialConfig?: Record<string, unknown> | null;
}) {
  const { message } = App.useApp();
  const [cfg, setCfg] = useState<Cfg>(
    initialConfig ? merge((initialConfig as { withdrawal?: unknown }).withdrawal) : DEFAULTS,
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
        setCfg(merge(json.data?.config?.withdrawal));
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function set<K extends keyof Cfg>(k: K, v: number) {
    setCfg((prev) => ({ ...prev, [k]: v }));
  }

  /** 剔掉归「资金托管 · 提现」管的键 —— 见 save() 里的说明。 */
  function withoutCustodyKeys(c: Cfg): Omit<Cfg, 'payoutNetworks' | 'payoutMode'> {
    const { payoutNetworks: _n, payoutMode: _m, ...rest } = c;
    return rest;
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        // **只提交本页管的键。** `payoutNetworks` / `payoutMode` 归资金托管 · 提现,
        // 整份 `cfg` 提上去的话,本页一保存就把那边刚配的值按本页加载时的旧值写回去 ——
        // 而两个页面都显示"保存成功"。同一个设置只能有一个写入方。
        body: JSON.stringify({ withdrawal: withoutCustodyKeys(cfg) }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // **按服务端回的那一份回填**:放松了管控的项会被还原成旧值并转成审批单(T13b),
      // 继续显示运营刚输入的新值会让他以为已经改了。
      const applied = merge(json.data?.config?.withdrawal);
      setCfg(applied);
      notifyTenantSave(json.data, '已保存', () => setCfg(applied));
    } catch (e) {
      notifyTenantSaveError(e);
    } finally {
      setSaving(false);
    }
  }

  const field = (label: string, hint: string, k: keyof Cfg, prefix: string, suffix: string, isInt = false) => (
    <Col xs={24} sm={12} lg={8}>
      <div style={{ marginBottom: 4 }}>{label}</div>
      <InputNumber
        min={0}
        step={isInt ? 1 : undefined}
        precision={isInt ? 0 : undefined}
        value={cfg[k] as number}
        onChange={(v) => set(k, Number(v ?? 0))}
        prefix={prefix || undefined}
        addonAfter={suffix || undefined}
        style={{ width: '100%' }}
      />
      <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>{hint}</div>
    </Col>
  );

  return (
    <Card loading={loading}>
      {/* 标题由外层页头承担(withdrawal-rules/page.tsx);2026-07-31 守卫抓出本页
          与页头并存的第二个标题 —— 与 VIP/签到同类。 */}
      <Typography.Paragraph type="secondary">
        金额单位 USD;填 <strong>0</strong> 表示不限。手续费从提现金额中扣除,玩家到账 = 金额 − 手续费;超出限额的申请会被拒绝。
      </Typography.Paragraph>

      <Space align="start">
        <Switch checked={cfg.autoApprove} onChange={(v) => setCfg((p) => ({ ...p, autoApprove: v }))} />
        <div>
          <Text strong>未命中风控自动放行</Text>
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            开启后:未触发风控(未达大额阈值、非异常提现等)的提现在申请时自动放行;命中风控的仍进人工审核。关闭则所有提现都需人工审核。
          </div>
        </div>
      </Space>
      <Divider style={{ margin: '16px 0' }} />

      <Space align="start">
        <Switch checked={cfg.requirePaymentPassword} onChange={(v) => setCfg((p) => ({ ...p, requirePaymentPassword: v }))} />
        <div>
          <Text strong>提现要求支付密码</Text>
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            开启后:玩家必须已设置并输入支付密码才能提现(未设置会被要求先设置)。建议在「自动放行」开启时一并开启,防止盗号秒提。
          </div>
        </div>
      </Space>
      <Divider style={{ margin: '16px 0' }} />

      <Row gutter={[16, 16]}>
        {field('单笔最低', '低于此金额不允许提现', 'minUsd', '$', 'USD')}
        {field('单笔最高', '0 = 不限', 'maxUsd', '$', 'USD')}
        {field('手续费(百分比)', '按提现金额百分比收取', 'feePercent', '', '%')}
        {field('固定手续费', '每笔额外固定费用', 'feeFixedUsd', '$', 'USD')}
        {field('每日累计额度', '同一玩家当日提现总额上限,0 = 不限', 'dailyMaxUsd', '$', 'USD')}
        {field('每日笔数上限', '同一玩家当日提现笔数上限,0 = 不限', 'dailyMaxCount', '', '笔', true)}
      </Row>
      <Divider style={{ margin: '20px 0' }} />
      {/* 「开放提现的网络」与「打款方式」2026-09-02 都搬到**资金托管 · 提现**:
          在哪几条链上出款、用哪个币、谁来打款(签名器还是人),是同一件事的四个面,
          原先散在两页,配的人要来回跳。**同一个设置不做两个配置面** ——
          两处不一致时没人说得清哪一处算数。这里只留指路,不留控件。 */}
      <Title level={5} style={{ marginTop: 0 }}>加密提现的自动放行</Title>
      <Alert
        type="info" showIcon style={{ marginBottom: 16 }}
        message="出款网络与打款方式在「资金托管 · 提现」"
        description={
          <>在那一页勾开放提现的链(能一并看到每条链<b>用哪个币出款</b>,平台定的)、
          选自动打款(签名器)还是人工打款。<b>本页管的是限额、费率与审批。</b></>}
      />
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={8}>
          <div style={{ marginBottom: 4 }}>加密自动放行上限</div>
          <InputNumber min={0} step={1} value={cfg.cryptoAutoApproveMaxUsd} onChange={(v) => set('cryptoAutoApproveMaxUsd', Number(v ?? 0))} prefix="$" addonAfter="USD" style={{ width: '100%' }} />
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>
            加密提现 ≤ 此额度且未命中风控则自动打款;超过转人工审核。<b>0 = 每笔都审</b>。链上不可逆,建议设较低值(默认 $50)。
          </div>
        </Col>
      </Row>

      <Divider style={{ margin: '20px 0' }} />
      <Title level={5} style={{ marginTop: 0 }}>提现地址白名单</Title>
      <Space align="start">
        <Switch checked={cfg.whitelistOnly} onChange={(v) => setCfg((p) => ({ ...p, whitelistOnly: v }))} />
        <div>
          <Text strong>仅允许提现到白名单地址</Text>
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12 }}>
            开启后:玩家只能提现到自己在「地址簿」预先绑定的地址;未绑定的地址会被拒绝。防止盗号后把钱提到陌生地址。绑定地址需验证支付密码。
          </div>
        </div>
      </Space>
      <Divider style={{ margin: '20px 0' }} />
      {/* 冷静期**独立成节**(2026-09-20 T53)。原来这两格挤在「提现地址白名单」下面,
          而它们与白名单是两件事 —— 新地址冷静期已与白名单脱钩(白名单关着也生效),
          重置密码冷静期从来就与白名单无关。挂在白名单那一节下面会让运营以为
          「白名单不开就不用管」。 */}
      <Title level={5} style={{ marginTop: 0 }}>提现冷静期</Title>
      <Alert
        type="info" showIcon style={{ marginBottom: 16 }}
        message="这两项与上面的白名单无关,白名单关着也照样生效"
        description="它们防的是两件事:一个防「换个收款地址就把钱转走」,一个防「刚拿到账号就把钱转走」。"
      />
      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={8}>
          <div style={{ marginBottom: 4 }}>新收款地址冷静期</div>
          <InputNumber min={0} step={1} precision={0} value={cfg.addressCooldownHours} onChange={(v) => set('addressCooldownHours', Number(v ?? 0))} addonAfter="小时" style={{ width: '100%' }} />
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>
            玩家第一次提现到一个<b>没提成功过的收款地址</b>时会被拒绝,要等满此时长才能提到它(拒绝时会告诉玩家具体什么时候可以)。
            <b>默认 {ADDRESS_COOLDOWN_HOURS_DEFAULT} 小时,不填也按默认生效</b>;
            与白名单无关。<b>填 0 = 关闭</b>,而关闭属于放松管控,会留一条审批 / 审计痕迹。
          </div>
        </Col>
        <Col xs={24} sm={12} lg={8}>
          <div style={{ marginBottom: 4 }}>重置密码后冷静期</div>
          <InputNumber min={0} step={1} precision={0} value={cfg.resetCooldownHours} onChange={(v) => set('resetCooldownHours', Number(v ?? 0))} addonAfter="小时" style={{ width: '100%' }} />
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>
            玩家用「忘记密码」重置后,此时长内不可提现。<b>0 = 关闭</b>,默认 24 小时。
          </div>
        </Col>
      </Row>

      <div style={{ marginTop: 24 }}>
        <Button type="primary" loading={saving} onClick={save}>保存提现规则</Button>
      </div>
    </Card>
  );
}
