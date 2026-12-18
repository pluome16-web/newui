'use client';
import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Divider, Form, Input, Popconfirm, Space, Tag, Typography } from 'antd';
import { DeleteOutlined, GlobalOutlined } from '@ant-design/icons';
import { TenantTwoFactorSection } from './TenantTwoFactorSection';

const { Text, Title } = Typography;


interface TenantConfigResponse {
  name: string;
}

interface FormValues {
  name: string;
  defaultCurrency: string;
}

// Platform-side channel config. Operational economics (庄家优势 / 推广返佣 / VIP)
// are the tenant's own decisions and live in 租户设置, not here.
export function TenantConfigPanel({
  tenantId,
  onSaved,
}: {
  tenantId: string;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [domains, setDomains] = useState<string[]>([]);
  const [newHost, setNewHost] = useState('');
  const [domainBusy, setDomainBusy] = useState(false);

  const loadDomains = useCallback(async () => {
    const res = await fetch(`/api/admin/tenants/${tenantId}/domains`);
    const json = await res.json();
    if (json.ok) setDomains(json.data.domains.map((d: { host: string }) => d.host));
  }, [tenantId]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/config`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      const data = json.data as TenantConfigResponse;
      form.setFieldsValue({ name: data.name });
      await loadDomains();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [tenantId, form, message, loadDomains]);

  useEffect(() => { void load(); }, [load]);

  async function addDomain() {
    const host = newHost.trim().toLowerCase();
    if (!host) return;
    setDomainBusy(true);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/domains`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ host }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '绑定失败');
      message.success(`已绑定 ${host}`);
      setNewHost('');
      await loadDomains();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '绑定失败');
    } finally {
      setDomainBusy(false);
    }
  }

  async function removeDomain(host: string) {
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/domains?host=${encodeURIComponent(host)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '解绑失败');
      message.success(`已解绑 ${host}`);
      await loadDomains();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '解绑失败');
    }
  }

  async function onSave() {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: values.name,
        // 币种不可改(固定 USD)—— 不再提交,免得把假值写回库。
        // **品牌名不在这里提交**(2026-08-27 定归属:它归租户)。
        // 控件撤了却还提交,等于平台每次「保存」都静默写一次租户的品牌名 —— 与主题色同一个坑。
        // **主题色不在这里提交**(2026-08-27 用户拍板撤掉这个控件)。
        // 控件撤了却还提交,等于平台每次「保存」都静默写一次它已经不显示的字段 ——
        // 租户在自己后台调过的颜色会被平台的一次无关保存覆盖掉,而两边界面都看不出来。
        // 主题色归租户自己配(`admin/settings` 里有这个控件),平台不代管。
      };
      const res = await fetch(`/api/admin/tenants/${tenantId}/config`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      message.success('已保存配置');
      onSaved();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      title="租户基础配置"
      extra={<Button type="primary" loading={saving} onClick={onSave}>保存</Button>}
    >
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <Text type="secondary">
          平台只配租户的名称、对外域名与后台两步验证。品牌外观、庄家优势、推广返佣、VIP 等级都由租户在自己后台配置 —— 平台不代管,也不在这里展示。
        </Text>

        <Form<FormValues> form={form} layout="vertical" disabled={loading}>
          {/* ── 「名称」是**平台的内部标签**,不是玩家看到的名字(2026-08-27 定归属)──
              两个字段服务的是两拨人,而此前界面上一个字都没说,占位符还写着
              「品牌 A」/「Brand A」——毫无区分度。
                · `name`      → 后台页头、平台租户列表、审批通知、游戏方结算分摊表(**玩家看不到**)
                · `brandName` → 玩家端顶栏、页脚、浏览器标题、邮件署名(**归租户自己配**)
              品牌名已从这里撤掉:租户在自己后台就能改,平台这份是重复入口,
              而重复入口的失败形态是「后写的覆盖先写的,两边都不知道对方改过」。 */}
          <Form.Item
            label="租户名称"
            name="name"
            rules={[{ required: true, message: '请输入租户名称' }]}
            extra="平台内部标识:只出现在后台页头、租户列表、审批通知与结算分摊表里,玩家看不到。玩家看到的名字由租户自己在其后台的「品牌名」里配。"
          >
            <Input placeholder="品牌 A" />
          </Form.Item>
        </Form>

        <Divider style={{ margin: 0 }} />

        <div>
          <Title level={5} style={{ marginTop: 0 }}>
            <GlobalOutlined /> 域名绑定
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
            绑定后,玩家访问该域名即进入本租户。本地可用 <code>xxx.localhost</code> 测试。
          </Text>
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            {domains.length === 0 && <Text type="secondary">还没有绑定域名 —— 绑定后玩家访问该域名即进入本租户</Text>}
            {domains.map((host) => (
              <div key={host} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Tag color="blue" style={{ fontFamily: 'monospace' }}>{host}</Tag>
                <Popconfirm title={`解绑 ${host}?`} okText="解绑" cancelText="取消" onConfirm={() => removeDomain(host)}>
                  <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                </Popconfirm>
              </div>
            ))}
          </Space>
          <Space.Compact style={{ width: '100%', marginTop: 12 }}>
            <Input
              placeholder="brand-a.com 或 brandx.localhost"
              value={newHost}
              onChange={(e) => setNewHost(e.target.value)}
              onPressEnter={addDomain}
            />
            <Button type="primary" loading={domainBusy} onClick={addDomain}>
              绑定
            </Button>
          </Space.Compact>
        </div>

        <Divider style={{ margin: 0 }} />

        <TenantTwoFactorSection tenantId={tenantId} />
      </Space>
    </Card>
  );
}
