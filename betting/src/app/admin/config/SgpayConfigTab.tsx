'use client';
// 资金托管页「法币支付 · SGPay」区块(PRD §3.1)。配置入口长在它所属的对象上 ——
// 充值通道属资金域,与收款 xpub/出款签名器同页。密钥只显示「已配置 + 尾 4 位」,不回显。
import { useCallback, useEffect, useState } from 'react';
import { App, Alert, Button, Card, Input, Popconfirm, Space, Switch, Table, Tag, Typography } from 'antd';
import { useAdminTime } from '@/components/admin';
import type { ColumnsType } from 'antd/es/table';
import { COL, sumColumnWidths } from '@/lib/adminColumnWidths';
import { rateAgeDays, RATE_STALE_DAYS } from '@/lib/sgpaySpec';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';

const { Text, Paragraph } = Typography;

// 合同费率两格(T10d,D21)只活在页面行里;服务端存到以 code 为键的 `contractFees`,不进 channels。
interface ChannelRow { code: string; name: string; enabled: boolean; minCny: string; maxCny: string; feeRatePct: string; feeFixedCny: string }
type StoredChannel = Omit<ChannelRow, 'feeRatePct' | 'feeFixedCny'>;
interface KeyState { configured: boolean; tail: string | null }
interface View {
  enabled: boolean; apiBase: string; mid: string;
  apiKey: KeyState; signKey: KeyState;
  rateCny: string; ratesUpdatedAt: string | null; channels: StoredChannel[]; callbackIps: string[];
  /** 服务端换算好的展示值(费率 % / 每笔元),页面不自己算万分点。 */
  contractFees: Record<string, { ratePct: string; fixedCny: string }>;
}

export function SgpayConfigTab() {
  const { message } = App.useApp();
  const T = useAdminTime();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [balance, setBalance] = useState<{ balance: string; availableBalance: string; checkedAt: string } | null>(null);
  const [keyState, setKeyState] = useState<{ apiKey: KeyState; signKey: KeyState }>({ apiKey: { configured: false, tail: null }, signKey: { configured: false, tail: null } });

  const [enabled, setEnabled] = useState(false);
  const [apiBase, setApiBase] = useState('');
  const [mid, setMid] = useState('');
  const [apiKey, setApiKey] = useState(''); // 空 = 不改
  const [signKey, setSignKey] = useState('');
  const [rateCny, setRateCny] = useState('');
  // 牌价上次**变过**的时刻(FP-07)。只读,不进表单 —— 它由保存时是否真的改了值决定。
  const [ratesUpdatedAt, setRatesUpdatedAt] = useState<string | null>(null);
  const [channels, setChannels] = useState<ChannelRow[]>([]);
  const [callbackIps, setCallbackIps] = useState('');

  const applyView = useCallback((v: View) => {
    setEnabled(v.enabled); setApiBase(v.apiBase); setMid(v.mid); setRateCny(v.rateCny);
    setRatesUpdatedAt(v.ratesUpdatedAt ?? null);
    setChannels(v.channels.map((c) => ({
      ...c, feeRatePct: v.contractFees?.[c.code]?.ratePct ?? '', feeFixedCny: v.contractFees?.[c.code]?.fixedCny ?? '',
    })));
    setCallbackIps(v.callbackIps.join('\n'));
    setKeyState({ apiKey: v.apiKey, signKey: v.signKey });
    setApiKey(''); setSignKey('');
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/fiatpay');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      applyView(json.data as View);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [applyView, message]);

  useEffect(() => { void load(); }, [load]);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/fiatpay', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'save', enabled, apiBase: apiBase.trim(), mid: mid.trim(),
          apiKey: apiKey.trim() || undefined, signKey: signKey.trim() || undefined,
          rateCny: rateCny.trim(), channels,
          callbackIps: callbackIps.split('\n').map((s) => s.trim()).filter(Boolean),
        }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      applyView(json.data as View);
      // 合同费率的改动走「放松管控」审批:转审批时说清「已提交审批、批准前仍是旧值」并回读
      // (共用 `notifyTenantSave`,与托管页同一份,别在这一页另写解读)。
      notifyTenantSave(json.data, '已保存', () => { void load(); }, message);
    } catch (e) {
      notifyTenantSaveError(e, '保存失败', message); // 校验失败会逐项点名,原样透出;撞在途审批单说成可以等的事
    } finally {
      setSaving(false);
    }
  }

  async function testConnection() {
    setTesting(true);
    setBalance(null);
    try {
      const res = await fetch('/api/admin/fiatpay', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'testConnection' }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '测试失败');
      setBalance(json.data);
      message.success('连接正常');
    } catch (e) {
      message.error(e instanceof Error ? e.message : '测试失败');
    } finally {
      setTesting(false);
    }
  }

  const keyPlaceholder = (k: KeyState) => (k.configured ? `已配置(尾号 ${k.tail ?? '****'}),输入新值可替换` : '未配置,粘贴密钥');

  const channelCols: ColumnsType<ChannelRow> = [
    { title: '编码', dataIndex: 'code', width: 140, render: (_, r, i) => <Input value={r.code} placeholder="如 alipay" onChange={(e) => patchCh(i, { code: e.target.value.trim() })} /> },
    { title: '展示名', dataIndex: 'name', width: 140, render: (_, r, i) => <Input value={r.name} placeholder="玩家看到的名字" onChange={(e) => patchCh(i, { name: e.target.value })} /> },
    { title: '开关', dataIndex: 'enabled', width: 70, render: (_, r, i) => <Switch checked={r.enabled} onChange={(v) => patchCh(i, { enabled: v })} /> },
    { title: '单笔最小(元)', dataIndex: 'minCny', width: 120, render: (_, r, i) => <Input value={r.minCny} placeholder="10.00" onChange={(e) => patchCh(i, { minCny: e.target.value.trim() })} /> },
    { title: '单笔最大(元)', dataIndex: 'maxCny', width: 120, render: (_, r, i) => <Input value={r.maxCny} placeholder="5000.00" onChange={(e) => patchCh(i, { maxCny: e.target.value.trim() })} /> },
    // 合同费率(T10d,D21):两格都空 = 不配,对账核不了这条通道的手续费;改动要走放松管控审批。
    { title: '费率 %', dataIndex: 'feeRatePct', width: COL.num, render: (_, r, i) => <Input value={r.feeRatePct} placeholder="未配" onChange={(e) => patchCh(i, { feeRatePct: e.target.value.trim() })} /> },
    { title: '每笔固定费(元)', dataIndex: 'feeFixedCny', width: COL.money, render: (_, r, i) => <Input value={r.feeFixedCny} placeholder="0.00" onChange={(e) => patchCh(i, { feeFixedCny: e.target.value.trim() })} /> },
    { title: '', key: 'del', width: 60, render: (_, __, i) => (
      <Popconfirm title="删除这条通道?" onConfirm={() => setChannels((cs) => cs.filter((_, j) => j !== i))}>
        <Button size="small" type="link" danger>删除</Button>
      </Popconfirm>
    ) },
  ];
  function patchCh(i: number, patch: Partial<ChannelRow>) {
    setChannels((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  }

  return (
    <Card loading={loading}>
      <Alert type="info" showIcon style={{ marginBottom: 16 }}
        message="SGPay 法币代收"
        description="玩家用人民币经 SGPay 通道充值,确认到账后按下方牌价折成 USD 入账。牌价在玩家下单那一刻锁定,之后改牌价不影响在途订单。启用开关打开时会校验凭据、牌价与通道齐全 —— 缺任何一样都开不了。" />

      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap>
          <Text>启用 SGPay:</Text>
          <Switch checked={enabled} onChange={setEnabled} />
          {enabled ? <Tag color="green">玩家端法币充值可见</Tag> : <Tag>关闭中 · 玩家端不显示法币充值</Tag>}
        </Space>

        <Space wrap>
          <div>
            <Text type="secondary">api 域名(https)</Text>
            <Input style={{ width: 320, display: 'block' }} value={apiBase} placeholder="https://api.xxx.com" onChange={(e) => setApiBase(e.target.value)} />
          </div>
          <div>
            <Text type="secondary">商户 ID(mid)</Text>
            <Input style={{ width: 160, display: 'block' }} value={mid} onChange={(e) => setMid(e.target.value)} />
          </div>
          <div>
            <Text type="secondary">CNY/USD 牌价(1 美元兑多少元)</Text>
            <Input style={{ width: 160, display: 'block' }} value={rateCny} placeholder="7.20" onChange={(e) => setRateCny(e.target.value)} />
            {/* 牌价的新鲜度(FP-07)。**手填的静态数字漂了不会报错** —— 表现是每笔按错价
                成交、系统一切正常,只有对账才发现。这一行是那件事唯一的信号。
                措辞是「未变更」而不是「未复核」:我们知道的只是"这个值没动过",
                不知道有没有人核对过 —— 说得比知道的多,信号就开始骗人。 */}
            <RateFreshness at={ratesUpdatedAt} T={T} />
          </div>
        </Space>

        <Space wrap>
          <div>
            <Text type="secondary">API 密钥(请求头认证用)</Text>
            <Input.Password style={{ width: 320, display: 'block' }} value={apiKey} placeholder={keyPlaceholder(keyState.apiKey)} onChange={(e) => setApiKey(e.target.value)} />
          </div>
          <div>
            <Text type="secondary">签名密钥(算 sign 用,与 API 密钥是两把钥匙)</Text>
            <Input.Password style={{ width: 320, display: 'block' }} value={signKey} placeholder={keyPlaceholder(keyState.signKey)} onChange={(e) => setSignKey(e.target.value)} />
          </div>
        </Space>

        <div>
          <Space style={{ marginBottom: 8 }}>
            <Text>支付通道</Text>
            <Button size="small" onClick={() => setChannels((cs) => [...cs, { code: '', name: '', enabled: false, minCny: '', maxCny: '', feeRatePct: '', feeFixedCny: '' }])}>添加通道</Button>
            <Text type="secondary" style={{ fontSize: 12 }}>通道编码从 SGPay 商户后台获取;新通道默认关,配好限额再开。费率 % 与每笔固定费按与 SGPay 签的合同填,对账会逐笔核通道有没有多扣;改动要走放松管控审批</Text>
          </Space>
          <Table<ChannelRow> rowKey={(_, i) => String(i)} size="small" pagination={false}
            dataSource={channels} columns={channelCols} scroll={{ x: sumColumnWidths(channelCols) }}
            locale={{ emptyText: '还没有通道 —— 点「添加通道」录入 SGPay 给的通道编码' }} />
        </div>

        <div>
          <Text type="secondary">回调来源 IP 白名单(一行一个;留空 = 不校验来源,只靠验签)</Text>
          <Input.TextArea rows={2} style={{ maxWidth: 480 }} value={callbackIps} onChange={(e) => setCallbackIps(e.target.value)} />
        </div>

        <Space>
          <Button type="primary" loading={saving} onClick={save}>保存</Button>
          <Button loading={testing} onClick={testConnection}>测试连接(查商户余额)</Button>
          {balance && (
            <Text type="secondary" style={{ fontFamily: 'monospace' }}>
              余额 {balance.balance} · 可用 {balance.availableBalance}(截至 {T.dateTime(balance.checkedAt)})
            </Text>
          )}
        </Space>

        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
          域名与密钥的变更会写审计并站内告警管理员 —— 域名被改指向恶意服务器时,系统的兜底轮询会按对方应答入账,这两项与出款密钥同级敏感。
        </Paragraph>
      </Space>
    </Card>
  );
}

/**
 * 「牌价已 N 天未变更」(FP-07)。判定口径在纯层(`rateAgeDays` / `RATE_STALE_DAYS`),
 * 这里只负责把结论说成人话。
 *
 * **没有时间戳的那一档不能不说话**:那是这个字段上线之前就配好牌价的存量租户,
 * 真实年龄未知、下界就是"比这次上线还早"。显示成空白等于把最该被提醒的那批
 * 静默漏掉(fail-open 的经典形态)。
 */
function RateFreshness({ at, T }: { at: string | null; T: { dateTime: (v: string | null) => string } }) {
  const days = rateAgeDays(at);
  if (days === null) {
    return (
      <Text type="warning" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
        牌价从未记录过更新时间 —— 保存一次即可开始计时。
      </Text>
    );
  }
  const stale = days >= RATE_STALE_DAYS;
  return (
    <Text type={stale ? 'warning' : 'secondary'} style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
      牌价已 {days} 天未变更(上次 {T.dateTime(at)}){stale ? ` —— 超过 ${RATE_STALE_DAYS} 天,请核对市场价` : ''}
    </Text>
  );
}
