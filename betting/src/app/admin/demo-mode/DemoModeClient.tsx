'use client';
import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Space, Switch } from 'antd';
import { AdminPageHeader, notifyTenantSave, notifyTenantSaveError } from '@/components/admin';

interface Values { enabled: boolean; slot1: string }

export function DemoModeClient({ initial }: { initial: Values }) {
  const [form] = Form.useForm<Values>();
  const [saving, setSaving] = useState(false);

  async function save(v: Values) {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/demo-mode', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: v.enabled, slot1: v.slot1 || null }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // 开关位置按服务端回的那一份回读:审批闸开着时「打开」会转成审批单,这一刻并没有真的开。
      const back = () => form.setFieldsValue({ enabled: json.data?.enabled === true });
      back();
      notifyTenantSave(json.data, '演示模式设置已保存', back);
    } catch (e) {
      notifyTenantSaveError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <AdminPageHeader title="演示模式" desc="给客户做演示用:手机版右侧出现「演示」按钮,可一键换外观、一键登录下面的演示账号,并切换两种首页版式。" />
      <Space direction="vertical" size="large" style={{ width: '100%' }}>
        <Alert
          type="warning"
          showIcon
          message="只在演示用的站点打开"
          description={
            <>
              打开之后,任何打开这个站点手机版的人都能<b>免密一键登录</b>下面这个账号。
              演示账号<b>不能提现、不能充值、不能改任何账户设置</b>,但下注、领返水、参加活动照常,而且都计入真实报表。
              请用<b>专门新建的账号</b>,不要填有真实记录的玩家;余额用「调整余额」加。关掉开关后这个账号立刻回到普通玩家。
            </>
          }
        />
        <Card>
          <Form<Values> form={form} layout="vertical" initialValues={initial} onFinish={save} style={{ maxWidth: 480 }}>
            <Form.Item label="演示模式" name="enabled" valuePropName="checked" extra="默认关。关着时手机上没有「演示」按钮,一键登录接口也不存在。">
              <Switch />
            </Form.Item>
            <Form.Item label="演示账号" name="slot1" extra="填玩家用户名。面板里「演示 1」「演示 2」登的都是它:演示 1 = 平常的首页,演示 2 = 首页换成六合彩开奖版式。留空则不出现「演示」按钮。">
              <Input placeholder="例:demo1" maxLength={64} allowClear />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={saving}>保存</Button>
          </Form>
        </Card>
      </Space>
    </div>
  );
}
