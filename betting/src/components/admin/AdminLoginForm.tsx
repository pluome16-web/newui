'use client';
import { useState } from 'react';
import { Card, Form, Input, Button, Typography, App } from 'antd';
import { LockOutlined, MailOutlined, SafetyOutlined } from '@ant-design/icons';
import { homePathOf, type AdminSide } from '@/lib/adminSides';

const { Title, Text } = Typography;

/**
 * **两个登录入口共用的表单**(平台 `/platform/login` · 租户 `/admin/login`)。
 *
 * 两侧只有标题与 `side` 不同,所以表单只有一份 —— 复制成两份的话,下次改两步验证
 * 或改错误提示只会想起改一处,而另一侧的失败形态是「某一侧登不进去」或
 * 「某一侧的话术泄露了另一侧的存在」。
 *
 * **身份不符时不提示"你该去另一个入口"**(PRD §3.2):租户运营在这里输平台账号,
 * 我方若回「请去平台后台登录」,就等于向租户**确认了平台后台的存在与地址**,
 * 而"租户根本不知道平台后台存在"正是分两个入口的目的。服务端按「账号或密码错误」
 * 同一口径回话,这里照原样透出。自己人走错门的代价是多试一次;入口泄露是不可逆的。
 */
export function AdminLoginForm({ side, title, subtitle }: { side: AdminSide; title: string; subtitle: string }) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [needsToken, setNeedsToken] = useState(false);

  async function onFinish(values: { email: string; password: string; token?: string }) {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...values, side }),
      });
      const json = await res.json();
      if (res.status === 428) {
        setNeedsToken(true);
        message.info('该账户已开启两步验证,请输入动态码');
        return;
      }
      if (!json.ok) {
        message.error(json.error || '登录失败');
        return;
      }
      message.success('登录成功');
      // **整页跳转,不用 next/navigation 的 router**(2026-09-22 修复首次登录黑屏,D-421)。
      //
      // 原写法是 `router.push(homePathOf(side)); router.refresh();`。查证过程(实机复现,
      // 见验收记录):`push` 单独发出的那次 RSC 请求,**没有**重新跑 `AdminRootLayout` 里的
      // 准入判定 —— 登录页与登录后首页共用同一个 `layout.tsx` 边界,Next 的客户端路由缓存
      // 认为这段布局「没变」,于是把 `/admin/login` 那次(未登录、走的是裸 `<AdminProviders>`
      // 分支)渲染出的布局原样复用,只换里面的页面内容;`AdminRootLayout` 里 `mustChangePassword`
      // /两步验证/走错门 三道闸的代码**整段没有再执行过**(加日志实测:没有任何一行判定的
      // console.log 落地)。表现是新登录的操作员直接看到了目标页的内容,一道闸都没经过 ——
      // 比黑屏更糟的静默放行。`router.refresh()` 原本是用来戳破这份缓存、逼一次真正的服务端
      // 重渲染的,但它与 `push` 同时甩出两个并发请求,恰好都指向会在服务端 `redirect()` 的
      // 目标(强制改密那条路径),Next 内部处理跳转的 `HandleRedirect`(它在 effect 里调
      // `router.replace`)与这两个并发请求互相触发对方重渲染,复现时控制台是刷屏的
      // `Maximum update depth exceeded`,页面停在一片空白(`document.body.innerText.length
      // === 0`,但 DOM 其实有内容,只是从未提交成可见帧)。
      //
      // 两个候选方案都不选:「只 push 不 refresh」会重新踩上面那条静默放行;
      // 「push 之后等一拍再 refresh」治标不治本 —— 时序凑巧就好,凑不巧还是那两个坑。
      // 改成**整页跳转**(`window.location.href`,不经 Next 的客户端路由 / RSC 缓存),
      // 让浏览器发一次真正的整页请求:中间件、`AdminRootLayout` 的三道闸、页面渲染
      // 全部按普通首次访问的路径走一遍,不存在「布局段被当成没变而复用」这件事。
      // 代价是登录这一下比 SPA 跳转多一次整页刷新,但登录本来就是低频操作,
      // 用它换回「每次登录都真的过一遍准入判定」不亏。
      window.location.href = homePathOf(side);
    } catch {
      message.error('网络错误');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f0f2f5', padding: 16 }}>
      <Card style={{ width: 380, boxShadow: '0 6px 24px rgba(0,0,0,0.08)' }}>
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <Title level={3} style={{ marginBottom: 4 }}>{title}</Title>
          <Text type="secondary">{subtitle}</Text>
        </div>
        <Form layout="vertical" onFinish={onFinish} requiredMark={false}>
          <Form.Item name="email" rules={[{ required: true, type: 'email', message: '请输入有效邮箱' }]}>
            <Input size="large" prefix={<MailOutlined />} placeholder="管理员邮箱" autoComplete="username" />
          </Form.Item>
          <Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
            <Input.Password size="large" prefix={<LockOutlined />} placeholder="密码" autoComplete="current-password" />
          </Form.Item>
          {needsToken && (
            <Form.Item name="token" rules={[{ required: true, len: 6, message: '请输入 6 位动态码' }]}>
              <Input size="large" prefix={<SafetyOutlined />} placeholder="两步验证动态码" maxLength={6} />
            </Form.Item>
          )}
          <Button type="primary" htmlType="submit" size="large" block loading={loading}>
            登录
          </Button>
        </Form>
      </Card>
    </div>
  );
}
