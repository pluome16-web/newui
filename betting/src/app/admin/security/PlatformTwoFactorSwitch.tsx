'use client';
import { useState } from 'react';
import { App, Card, Popconfirm, Space, Switch, Typography } from 'antd';

const { Paragraph, Text } = Typography;

/**
 * 后台两步验证的**平台总开关**(PRD `docs/prd/2026-09-24-operator-2fa-switch.md` §3.4)。只有平台超管看得到。
 * 放在「账号安全」页是有意的:强制绑定态下这是超管唯一进得去的页面,没带验证器也能在这里把强制关掉。
 * 关闭要二次确认(降低安全强度);打开不用确认(方向是收紧)。
 */
export function PlatformTwoFactorSwitch({ initialEnabled }: { initialEnabled: boolean }) {
  const { message } = App.useApp();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [busy, setBusy] = useState(false);

  async function save(next: boolean) {
    setBusy(true);
    try {
      const res = await fetch('/api/platform/security/operator-2fa', {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: next }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      setEnabled(next);
      message.success(next ? '已开启后台两步验证' : '已关闭后台两步验证');
      // 本页的强制态与提示由服务端按开关算,整页重载才能换成新状态。
      setTimeout(() => { window.location.reload(); }, 600);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  const toggle = <Switch checked={enabled} loading={busy} checkedChildren="开启" unCheckedChildren="关闭" />;

  return (
    <Card title="后台两步验证 · 平台总开关" style={{ marginTop: 16 }}>
      <Space direction="vertical" size="middle" style={{ width: '100%', maxWidth: 640 }}>
        <Paragraph style={{ margin: 0 }}>
          开启时:登录租户后台与平台后台,已绑定两步验证的账号要输动态码,超级管理员必须先绑定才能使用后台。
          关闭时:登录一律不问动态码,也不强制绑定;已绑定的设置保留,重新开启后恢复。
        </Paragraph>
        <Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>
          单个租户可以在「租户管理」的租户详情里另设「强制开启 / 关闭」,不设就跟随这里。平台后台自己的账号只看这个开关。
          关闭期间已登录的会话不受重新开启影响,会在有效期(7 天)内自然过期。
        </Paragraph>
        <Space>
          <Text>当前:</Text>
          {enabled ? (
            <Popconfirm
              title="确定关闭后台两步验证?"
              description="关闭后所有跟随平台的租户与平台后台,登录都不再校验动态码。"
              okText="确定关闭" okButtonProps={{ danger: true }} cancelText="取消"
              onConfirm={() => save(false)}
            >
              <span>{toggle}</span>
            </Popconfirm>
          ) : (
            <span onClick={() => { if (!busy) void save(true); }}>{toggle}</span>
          )}
        </Space>
      </Space>
    </Card>
  );
}
