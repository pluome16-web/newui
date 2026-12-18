'use client';
import { useCallback, useEffect, useState } from 'react';
import { App, Button, Popconfirm, Radio, Space, Tag, Typography } from 'antd';
import { SafetyOutlined } from '@ant-design/icons';

const { Text, Title } = Typography;

type Mode = 'follow' | 'on' | 'off';
interface View { mode: 'on' | 'off' | null; platformEnabled: boolean; effective: boolean }

const OPTIONS: { value: Mode; label: string }[] = [
  { value: 'follow', label: '跟随平台' },
  { value: 'on', label: '强制开启' },
  { value: 'off', label: '关闭' },
];

function effectiveOf(mode: Mode, platformEnabled: boolean): boolean {
  return mode === 'follow' ? platformEnabled : mode === 'on';
}

/**
 * 某个租户的**后台两步验证覆盖**(PRD `docs/prd/2026-09-24-operator-2fa-switch.md` §3.4)。
 * 独立接口、独立保存按钮 —— 不并进上面「租户基础配置」的保存:那个保存只写名称,
 * 并进去的话一次「改名」会顺手把两步验证的设置也提交一遍。
 * 接口只放行平台超管;其他人看到的是一句「为什么改不了」,不是一个点了必拒的按钮。
 */
export function TenantTwoFactorSection({ tenantId }: { tenantId: string }) {
  const { message } = App.useApp();
  const [view, setView] = useState<View | null>(null);
  const [denied, setDenied] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('follow');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/tenants/${tenantId}/operator-2fa`);
    const json = await res.json();
    if (!json.ok) {
      if (res.status === 403) { setDenied(json.error || '只有平台超级管理员能修改这一项'); return; }
      message.error(json.error || '加载失败');
      return;
    }
    const v = json.data as View;
    setView(v);
    setMode(v.mode ?? 'follow');
  }, [tenantId, message]);

  useEffect(() => { void load(); }, [load]);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/operator-2fa`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      message.success(json.data.changed ? '已保存后台两步验证设置' : '设置没有变化');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }

  const header = (
    <Title level={5} style={{ marginTop: 0 }}>
      <SafetyOutlined /> 后台两步验证
    </Title>
  );

  if (denied) {
    return (
      <div>
        {header}
        <Text type="secondary">{denied}</Text>
      </div>
    );
  }

  const current = view ? (view.mode ?? 'follow') : 'follow';
  const nextEffective = view ? effectiveOf(mode, view.platformEnabled) : true;

  return (
    <div>
      {header}
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        开启时,这个租户后台的超级管理员必须绑定两步验证,已绑定的账号登录要输动态码;关闭时登录不问动态码,已绑定的设置保留。
        不单独设置就跟随平台总开关(在平台「账号安全」页)。只有平台超级管理员能改,改动会通知该租户的超级管理员。
      </Text>
      <Space direction="vertical" size="small">
        <Space wrap>
          <Text>当前生效:</Text>
          {view ? <Tag color={view.effective ? 'green' : 'orange'}>{view.effective ? '开启' : '关闭'}</Tag> : <Tag>加载中</Tag>}
          {view && <Text type="secondary">平台总开关:{view.platformEnabled ? '开启' : '关闭'}</Text>}
        </Space>
        <Radio.Group
          optionType="button" buttonStyle="solid" disabled={!view || saving}
          options={OPTIONS} value={mode} onChange={(e) => setMode(e.target.value as Mode)}
        />
        <Popconfirm
          title="保存后台两步验证设置?"
          description={nextEffective ? '保存后这个租户后台登录需要动态码。' : '保存后这个租户后台登录不再校验动态码。'}
          okText="保存" cancelText="取消" okButtonProps={nextEffective ? undefined : { danger: true }}
          onConfirm={save} disabled={!view || mode === current}
        >
          <Button loading={saving} disabled={!view || mode === current}>保存这一项</Button>
        </Popconfirm>
      </Space>
    </div>
  );
}
