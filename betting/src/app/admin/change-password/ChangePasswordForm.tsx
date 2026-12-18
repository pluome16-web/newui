'use client';
import { useState } from 'react';
import { App, Alert, Button, Card, Form, Input, Typography } from 'antd';

interface Values { currentPassword: string; newPassword: string; confirm: string }

/**
 * 后台自助改密。**两侧共用这一份**(`/admin/change-password` 与 `/platform/change-password`
 * 各有一个 page,都渲染它)—— 抄成两份的失败形态是某一侧的校验先漂,而两边单看都对。
 *
 * `homePath` = **本侧**首页(`/admin` 或 `/platform`)。改完要整页重载才会重新装上外壳,
 * 而重载去 `/` 会落到**玩家站** —— 后台的根不是站点的根。
 *
 * `forced` = 首次登录强制改密。强制态下:
 *   · 外壳不渲染(在 `AdminRootLayout` 里判的),这一页是唯一去处;
 *   · 文案要说清**为什么**被拦在这里 —— 不解释的话人会以为系统坏了。
 */
export function ChangePasswordForm({ forced, homePath }: { forced: boolean; homePath: string }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<Values>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function onFinish(v: Values) {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/auth/change-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ currentPassword: v.currentPassword, newPassword: v.newPassword }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '修改失败');
      setDone(true);
      message.success('密码已修改,其他设备上的登录已全部失效');
      form.resetFields();
      // 强制态下改完要重新装配外壳(侧边栏这时才该出现),所以整页重载而不是路由跳转。
      if (forced) setTimeout(() => { window.location.href = homePath; }, 800);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '修改失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={forced ? {
      minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center',
      // 裸页必须自己给底色:不给的话透出来的是**玩家站**的深色极光背景
      // (`globals.css` 的 body 背景),后台表单浮在黑底上像出错了。
      // 与登录页同一个值 —— 它也是裸页,同一处境。
      background: '#f0f2f5', padding: 16,
    } : undefined}>
      <div style={forced ? { width: '100%', maxWidth: 460 } : undefined}>
      <Card title="修改密码">
        {forced && (
          <Alert
            type="warning"
            showIcon
            style={{ marginBottom: 16 }}
            message="请先修改初始密码"
            description={
              <span>
                这个账号的密码是<strong>别人替你设的</strong>(开通租户时由平台设定,或由管理员重置)。
                改掉之前进不了后台其他页面 —— 改完之后,设它的人就不再知道你的口令了。
              </span>
            }
          />
        )}
        {done && !forced && <Alert type="success" showIcon style={{ marginBottom: 16 }} message="密码已修改" />}
        <Form<Values> form={form} layout="vertical" onFinish={onFinish} requiredMark>
          <Form.Item
            label="当前密码" name="currentPassword"
            rules={[{ required: true, message: '请输入当前密码' }]}
          >
            <Input.Password autoComplete="current-password" placeholder={forced ? '刚才登录用的那个' : ''} />
          </Form.Item>
          <Form.Item
            label="新密码" name="newPassword"
            rules={[{ required: true, message: '请输入新密码' }, { min: 8, message: '至少 8 位' }]}
            extra="至少 8 位"
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Form.Item
            label="确认新密码" name="confirm" dependencies={['newPassword']}
            rules={[
              { required: true, message: '请再输入一次新密码' },
              // 两次不一致是最常见的输入错误,**前端就要拦** —— 到服务端才发现的话,
              // 用户不知道是哪一栏错了。
              ({ getFieldValue }) => ({
                validator: (_, value) =>
                  !value || getFieldValue('newPassword') === value
                    ? Promise.resolve()
                    : Promise.reject(new Error('两次输入的新密码不一致')),
              }),
            ]}
          >
            <Input.Password autoComplete="new-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={busy}>保存新密码</Button>
        </Form>
        <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12, fontSize: 12 }}>
          改完之后,你在<strong>其他设备</strong>上的后台登录会全部失效,当前这个浏览器不受影响。
        </Typography.Text>
      </Card>
      </div>
    </div>
  );
}
