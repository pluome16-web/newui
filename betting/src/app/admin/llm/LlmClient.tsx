'use client';
import { useEffect, useState, useRef } from 'react';
import { Card, Collapse, Form, Select, Input, InputNumber, Button, Space, Tag, Alert, Descriptions, Typography, message } from 'antd';
import { AdminPageHeader } from '@/components/admin';
import { useAdminTime } from '@/components/admin';

// AI 供应商配置(LLM 管道批,2026-08-02)。
//
// ── 这一页存在的理由 ──────────────────────────────────────────────────────
// 密钥由**租户自带**、钱由租户自付。所以这一页要同时回答两个问题:
//   ① 我配好了没有?② 这个月花了多少?
// 第二个问题原本在 PRD 里没有落点(流水只写不读)—— 那就是「有账没人能看」,
// 第二轮自审补的。这里的「本月已用」与超限拦截**读的是同一个查询**。

const { Text, Paragraph } = Typography;

interface Catalog { key: string; label: string; defaultModel: string; suggestedModels: string[] }
interface Usage { monthKey: string; calls: number; failures: number; inputTokens: number; outputTokens: number; totalTokens: number }
interface Trace {
  id: string; feature: string; promptVersion: number;
  input: unknown; output: string | null; provider: string; model: string;
  ms: number; ok: boolean; error: string | null; createdAt: string;
}
interface View {
  provider: string | null; model: string | null; configured: boolean; keyUpdatedAt: string | null;
  maxCallsPerMonth: number | null; maxTokensPerMonth: number | null;
  usage: Usage; effectiveCaps: { maxCalls: number; maxTokens: number };
  catalog: Catalog[]; features: Record<string, string>;
  traces: Trace[];
}
interface TestResult { ok: boolean; text?: string; ms?: number; tokens?: number; kind?: string; message?: string }

export function LlmClient({ initialData }: {
  // **首屏大模型配置,服务端直出**(2026-08-27)。
  // ⚠️ 这一页有**四处**由同一份数据播种的 state(见下面的 `apply`)——
  // 只播种其中一部分的话,首屏会出现「表格有数据但下拉框是空的」这种半截状态。
  initialData?: View | null;
}) {
  const T = useAdminTime();
  const [data, setData] = useState<View | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [provider, setProvider] = useState<string>(initialData?.provider ?? '');
  const [model, setModel] = useState<string>(initialData?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [caps, setCaps] = useState<{ calls: number | null; tokens: number | null }>(
    { calls: initialData?.maxCallsPerMonth ?? null, tokens: initialData?.maxTokensPerMonth ?? null },
  );

  async function load() {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/llm').then((x) => x.json());
      if (!r.ok) throw new Error(r.error || '读取失败');
      setLoadError(null);
      apply(r.data);
    } catch (e) {
      // **失败要留在页面上,不能只弹一个会消失的 toast**(实机验收查出):
      // 读取失败时几张卡片只是空着,运营看到的是"这页什么都没有",
      // 而不是"这页出错了" —— 那正是「静默失败」的界面版本。
      setLoadError((e as Error).message);
      message.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  function apply(d: View) {
    setData(d);
    setProvider(d.provider ?? '');
    setModel(d.model ?? '');
    setCaps({ calls: d.maxCallsPerMonth, tokens: d.maxTokensPerMonth });
  }
  // 首屏已由服务端直出,挂载时**不再重复拉一次**;保存后照常重新拉。
  const seeded = useRef(!!initialData);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function put(body: unknown, okMsg: string) {
    setBusy(true);
    try {
      const r = await fetch('/api/admin/llm', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error || '保存失败');
      if (r.data.test) setTest(r.data.test); else setTest(null);
      apply(r.data);
      message.success(okMsg);
      return r.data as View & { test?: TestResult };
    } catch (e) {
      message.error((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  const cur = data?.catalog.find((c) => c.key === provider);

  return (
    <div>
      <AdminPageHeader
        title="AI 供应商"
        desc="AI 功能用你自己的大模型密钥调用,费用直接结算给供应商,平台不代付也不加价。没有配置时,后台的 AI 功能会显示「未配置」并指回这一页。"
      />
      <Space direction="vertical" size="large" style={{ display: 'flex' }}>
        {loadError && (
          <Alert
            type="error" showIcon
            message="配置读取失败"
            description={<Space direction="vertical"><Text>{loadError}</Text><Button size="small" onClick={() => void load()}>重试</Button></Space>}
          />
        )}
        <Card title="供应商与密钥" loading={loading}>
          <Form layout="vertical" style={{ maxWidth: 560 }}>
            <Form.Item label="供应商">
              <Select
                value={provider || undefined} placeholder="选择供应商" style={{ width: 320 }}
                onChange={(v) => { setProvider(v); setModel(data?.catalog.find((c) => c.key === v)?.defaultModel ?? ''); }}
                options={data?.catalog.map((c) => ({ value: c.key, label: c.label }))}
              />
            </Form.Item>
            <Form.Item
              label="模型"
              extra={cur ? `建议:${cur.suggestedModels.join('、')}。OpenRouter 是转发层,模型名按它的目录填写。` : undefined}
            >
              <Input
                value={model} onChange={(e) => setModel(e.target.value)} style={{ width: 320 }}
                placeholder={cur?.defaultModel || '先选供应商'}
              />
            </Form.Item>
            <Form.Item>
              <Button type="primary" loading={busy} disabled={!provider}
                onClick={() => put({ action: 'setProvider', provider, model }, '已保存供应商与模型')}>
                保存供应商
              </Button>
            </Form.Item>

            <Form.Item
              label="API Key"
              extra={
                data?.configured
                  ? `已配置${data.keyUpdatedAt ? `,最后更新 ${T.dateTime(data.keyUpdatedAt)}` : ''}。出于安全,密钥保存后任何页面都不再显示 —— 需要更换时直接填入新的。`
                  : '密钥加密存储,保存后不再回显。平台方也无法读取它的内容。'
              }
            >
              <Space>
                <Input.Password
                  value={apiKey} onChange={(e) => setApiKey(e.target.value)} style={{ width: 320 }}
                  placeholder={data?.configured ? '已配置(填入新值即可更换)' : '粘贴供应商后台的 API Key'}
                />
                <Button loading={busy} disabled={!apiKey.trim()}
                  onClick={async () => { const r = await put({ action: 'setKey', apiKey }, '已保存密钥'); if (r) setApiKey(''); }}>
                  保存
                </Button>
                {data?.configured && (
                  <Button danger loading={busy}
                    onClick={() => put({ action: 'setKey', apiKey: '' }, '已清除密钥')}>
                    清除
                  </Button>
                )}
              </Space>
            </Form.Item>

            <Form.Item>
              <Space>
                <Button loading={busy} disabled={!data?.configured}
                  onClick={() => put({ action: 'test' }, '测试完成')}>
                  测试连接
                </Button>
                <Text type="secondary">会真实发一次最小请求,产生一次(很小的)费用并计入本月用量。</Text>
              </Space>
            </Form.Item>
          </Form>

          {test && (
            <Alert
              style={{ marginTop: 8 }}
              type={test.ok ? 'success' : 'error'}
              message={test.ok ? '连接正常' : '连接失败'}
              description={
                test.ok
                  ? <Text>模型回复:{test.text} · 耗时 {test.ms}ms · 消耗 {test.tokens} tokens</Text>
                  // **原样透出供应商的错误**:「密钥无效」和「余额不足」是两件事,
                  // 合并成"连接失败"运营就无从下手。
                  : <Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>{test.message}</Paragraph>
              }
            />
          )}
        </Card>

        <Card title="本月用量" loading={loading}>
          {data && (
            <>
              <Descriptions column={4} size="small" bordered>
                <Descriptions.Item label="统计周期">{data.usage.monthKey}</Descriptions.Item>
                <Descriptions.Item label="调用次数">
                  {data.usage.calls.toLocaleString()}
                  <Text type="secondary"> / {data.effectiveCaps.maxCalls === 0 ? '不限' : data.effectiveCaps.maxCalls.toLocaleString()}</Text>
                </Descriptions.Item>
                <Descriptions.Item label="token 用量">
                  {data.usage.totalTokens.toLocaleString()}
                  <Text type="secondary"> / {data.effectiveCaps.maxTokens === 0 ? '不限' : data.effectiveCaps.maxTokens.toLocaleString()}</Text>
                </Descriptions.Item>
                <Descriptions.Item label="失败次数">
                  {data.usage.failures > 0 ? <Tag color="warning">{data.usage.failures}</Tag> : 0}
                </Descriptions.Item>
              </Descriptions>
              <Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
                统计周期按你的结算时区跨自然月切换,不是「最近 30 天」。失败的调用同样计入 ——
                供应商对失败请求也可能计费。
              </Paragraph>
            </>
          )}
        </Card>

        <Card title="月度上限" loading={loading}>
          <Alert
            type="info" showIcon style={{ marginBottom: 16 }}
            message="这道上限防的是程序异常导致的重复调用,不是替你做预算管理"
            description="token 数在不同模型之间的价格差可以到几十倍,所以这里的上限无法换算成金额。真正的花费上限请在供应商后台设置 —— 三家都支持。"
          />
          <Form layout="vertical" style={{ maxWidth: 560 }}>
            <Form.Item label="每月最多调用次数" extra="留空 = 使用平台默认值;填 0 = 不限">
              <InputNumber
                style={{ width: 240 }} min={0} max={10_000_000} value={caps.calls}
                onChange={(v) => setCaps((s) => ({ ...s, calls: v ?? null }))}
                placeholder={`默认 ${data?.effectiveCaps.maxCalls ?? ''}`}
              />
            </Form.Item>
            <Form.Item label="每月最多 token" extra="留空 = 使用平台默认值;填 0 = 不限">
              <InputNumber
                style={{ width: 240 }} min={0} max={10_000_000_000} value={caps.tokens}
                onChange={(v) => setCaps((s) => ({ ...s, tokens: v ?? null }))}
                placeholder={`默认 ${data?.effectiveCaps.maxTokens ?? ''}`}
              />
            </Form.Item>
            <Button type="primary" loading={busy}
              onClick={() => put({ action: 'setCaps', maxCallsPerMonth: caps.calls, maxTokensPerMonth: caps.tokens }, '已保存上限')}>
              保存上限
            </Button>
          </Form>
        </Card>

        <Card title="调用记录" loading={loading}>
          {/* AI 说错了话,要能查出**当时喂了什么、它答了什么**。
              等到第三个 AI 功能才补的话,前两个功能的历史已经丢了 ——
              而恰恰是早期的错例最值得复盘。保留 30 天。 */}
          {!data?.traces?.length ? (
            <Paragraph type="secondary" style={{ marginBottom: 0 }}>
              还没有调用记录。AI 功能每被使用一次,这里就多一条,可以展开看当时喂进去的数据和模型的原始回答。记录保留 30 天。
            </Paragraph>
          ) : (
            <Collapse
              size="small"
              items={data.traces.map((t) => ({
                key: t.id,
                label: (
                  <Space size={8} wrap>
                    <Tag color={t.ok ? 'green' : 'red'}>{t.ok ? '成功' : '失败'}</Tag>
                    <Text>{data.features[t.feature] ?? t.feature}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {T.dateTime(t.createdAt)} · {t.model} · {t.ms}ms · 模板 v{t.promptVersion}
                    </Text>
                  </Space>
                ),
                children: (
                  <Space direction="vertical" size={8} style={{ width: '100%' }}>
                    <div>
                      <Text strong>喂给模型的数据</Text>
                      <pre style={{ fontSize: 12, whiteSpace: 'pre-wrap', margin: '4px 0 0', overflowX: 'auto' }}>
                        {JSON.stringify(t.input, null, 2)}
                      </pre>
                    </div>
                    <div>
                      <Text strong>模型的原始回答</Text>
                      <pre style={{ fontSize: 12, whiteSpace: 'pre-wrap', margin: '4px 0 0', overflowX: 'auto' }}>
                        {t.output ?? '(无)'}
                      </pre>
                    </div>
                    {t.error && (
                      <div>
                        <Text strong type="danger">失败原因</Text>
                        <Paragraph type="danger" style={{ fontSize: 12, marginBottom: 0, whiteSpace: 'pre-wrap' }}>{t.error}</Paragraph>
                      </div>
                    )}
                  </Space>
                ),
              }))}
            />
          )}
        </Card>

        <Card title="哪些数据会发给大模型">
          {/* **不要在这里写 markdown**:antd 的 Paragraph 不解析 `**…**`,会原样显示成星号。
              这是本项目实机验收抓到过的缺陷类(常量里的 markdown 进 antd Text),
              typecheck / 单测 / E2E 全绿也看不见 —— 要强调就用 <Text strong>。 */}
          <Paragraph>
            平台对发送给模型的内容有一道<Text strong>强制</Text>限制,配置无法放开它:
          </Paragraph>
          <Paragraph style={{ marginBottom: 8 }}>
            <Tag color="green">会发送</Tag> 玩家的统计特征(价值档位、活跃天数、流失分等)、
            充提的金额与日期。玩家一律用临时代号表示。
          </Paragraph>
          <Paragraph style={{ marginBottom: 8 }}>
            <Tag color="red">不会发送</Tag> 姓名、证件、生日、邮箱、手机号、Telegram、
            充值提现地址、链上交易号、IP 与设备信息、以及系统内部的用户/订单编号。
          </Paragraph>
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            一次请求的内容只会来自你自己的品牌,不会与其他品牌的数据混在一起。
          </Paragraph>
        </Card>
      </Space>
    </div>
  );
}
