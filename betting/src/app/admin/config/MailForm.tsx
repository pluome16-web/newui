'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import { Alert, App, Button, Card, Form, Input, InputNumber, Space, Switch, Typography } from 'antd';

// 邮件服务(SMTP)配置。租户自己配,平台不提供默认。
//
// ── 为什么把「发信失败数」摆在这张卡上 ────────────────────────────────────
// 发信失败是**静默**的:玩家点了「发送重置邮件」、界面说已发出、而信一封都没出去。
// 配置面是唯一有人会回来看的地方,所以信号必须长在这里。

interface View {
  configured: boolean;
  host: string; port: number; secure: boolean;
  userSet: boolean; passSet: boolean;
  from: string; fromName: string;
  failures24h: number;
}

export function MailForm() {
  // 提示走本页 `App.useApp()` 的 message:静态 `message` 读不到主题上下文,每次弹提示控制台都留一条
  // antd「Static function can not consume context」(X8 实机读到;与 T09d 在 SettingsForm 的同一处理)。
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testTo, setTestTo] = useState('');

  // ── 「换了一份 view」≠「要把表单整份回填」(2026-12-21 X8,与 T09d 的 SettingsForm 同一写法)──
  // 下面那个回填 effect 依赖 `view`,所以**任何** `setView` 都会让它重跑 `setFieldsValue`。
  // 修前「发送自检邮件」成功后调的是 `load()`:翻 `loading`(整张卡换成骨架屏)→ 换 `view` → 回填,
  // 把服务器地址 / 发件人邮箱 / 显示名里运营正在改、还没点「保存」的值换回服务端旧值,一句提示都没有。
  // 自检之后真正要刷新的只是卡片上的状态(最近 24h 发信失败数、是否已开通),不是表单。
  // 于是回填改成**显式要求**:
  //   · `hydrate(v)`     = 换数据 + 要求回填 —— 只给首次加载、「保存」成功后的回读用(都经 `load`);
  //   · `refreshView()`  = 静默换数据、不回填、不出骨架屏 —— 给自检成功后刷新卡片状态用。
  // 实测(X8,修前):改三个字段不保存 → 自检成功 → 三个字段全被换回旧值;自检失败那条路径
  // 在 `!j.ok` 处提前 return、不重读,本来就不冲掉(修后保持不变)。
  const refillWanted = useRef(false);
  const hydrate = useCallback((v: View) => {
    refillWanted.current = true;
    setView(v);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/mail').then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      hydrate(r.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [hydrate, message]);
  useEffect(() => { load(); }, [load]);

  // 自检之后的卡片状态刷新:不翻 `loading`(否则 `<Card loading>` 换成骨架屏、整张表单卸掉一次),
  // 也不要求回填 —— 见上面 `hydrate` 那段。
  async function refreshView() {
    try {
      const r = await fetch('/api/admin/mail').then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setView(r.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    }
  }

  // 回填等 `<Form>` 真的挂上之后再做,理由与写法见 `useIsomorphicLayoutEffect` 的文件头:
  // 上面那张 `<Card loading>` 在加载期渲染骨架屏,在那时候 `setFieldsValue` 会在控制台
  // 留一条「useForm 未连接到任何 Form」(一场与 `setTimeout` 的竞速,时有时无)。
  // **这一页的报错平时看不到** —— 它在「邮件服务」这个非默认页签里,而未访问过的页签
  // 根本不挂载(rc-motion 对没渲染过的内容返回 null),所以只有运营点开那个页签才会出现。
  // 同页的「站点基础」是同一个病,那一处是每次打开 `/admin/config` 都会报。
  useIsomorphicLayoutEffect(() => {
    if (!view || loading) return;
    if (!refillWanted.current) return; // 只有 `hydrate` 要过回填才写;自检后的 `refreshView` 换 `view` 不触发
    refillWanted.current = false;
    form.setFieldsValue({
      host: view.host, port: view.port || 587, secure: view.secure,
      from: view.from, fromName: view.fromName,
    });
  }, [view, loading, form]);

  async function save() {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const res = await fetch('/api/admin/mail', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', ...v }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error ?? '保存失败'); return; }
      message.success('已保存');
      // 密码框保存后清空:页面上不留明文,也避免下次误以为它是「当前值」。
      form.setFieldsValue({ user: '', pass: '' });
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function sendTest() {
    if (!testTo.trim()) { message.warning('先填一个收件邮箱'); return; }
    setTesting(true);
    try {
      const res = await fetch('/api/admin/mail', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test', to: testTo.trim() }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error ?? '发送失败'); return; }
      message.success(j.data.message);
      await refreshView();
    } finally {
      setTesting(false);
    }
  }

  return (
    <Card loading={loading} title="找回密码 · 邮件服务">
      <Typography.Paragraph type="secondary">
        玩家忘记密码时,邮箱是主要的自助找回方式。
        <b>不配的话,你的玩家永久没有邮箱找回能力,而系统不会报任何错</b> ——
        他们仍可用两步验证 / 支付密码 / 联系客服找回,但那三条的覆盖面取决于玩家自己设过什么。
      </Typography.Paragraph>

      {view && !view.configured && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          message="尚未开通"
          description="玩家端的「忘记密码」页里不会出现邮箱这一项,安全中心会提示联系客服。其余三条找回方式不受影响。" />
      )}
      {view && view.failures24h > 0 && (
        <Alert type="error" showIcon style={{ marginBottom: 16 }}
          message={`最近 24 小时有 ${view.failures24h} 封邮件发送失败`}
          description="玩家那一侧的表现是「点了发送,但信一直不来」。先用下面的自检发一封给自己,看具体报错。" />
      )}

      <Form form={form} layout="vertical" style={{ maxWidth: 520 }}>
        <Form.Item label="服务器地址" name="host" rules={[{ required: true, message: '请填写 SMTP 服务器地址' }]}
          extra="只填主机名,如 smtp.example.com。不要粘整条 URL,也不要把账号密码写进来 —— 那会让密码进日志。">
          <Input placeholder="smtp.example.com" maxLength={200} />
        </Form.Item>

        <Space size="large" align="start">
          <Form.Item label="端口" name="port" rules={[{ required: true, message: '请填写端口' }]}>
            <InputNumber min={1} max={65535} style={{ width: 140 }} />
          </Form.Item>
          <Form.Item label="使用 SSL(465)" name="secure" valuePropName="checked"
            extra="587 用 STARTTLS(关);465 用隐式 SSL(开)">
            <Switch />
          </Form.Item>
        </Space>

        <Form.Item label="账号" name="user"
          extra={view?.userSet ? '已配置。留空 = 保持不变。' : '未配置'}>
          <Input placeholder={view?.userSet ? '(已配置,留空则不变)' : 'SMTP 账号'} maxLength={200} autoComplete="off" />
        </Form.Item>

        <Form.Item label="密码 / 授权码" name="pass"
          extra={view?.passSet ? '已配置。留空 = 保持不变。页面永不回显。' : '未配置'}>
          <Input.Password placeholder={view?.passSet ? '(已配置,留空则不变)' : 'SMTP 密码或授权码'} maxLength={400} autoComplete="new-password" />
        </Form.Item>

        <Form.Item label="发件人邮箱" name="from" rules={[{ required: true, message: '请填写发件人邮箱' }]}
          extra="建议给这个域名做 SPF / DKIM,否则邮件大量进垃圾箱 —— 那是域名侧的动作,不在本系统里配。">
          <Input placeholder="noreply@example.com" maxLength={254} />
        </Form.Item>

        <Form.Item label="发件人显示名" name="fromName">
          <Input placeholder="留空则只显示邮箱地址" maxLength={80} />
        </Form.Item>

        <Button type="primary" onClick={save} loading={saving}>保存</Button>
      </Form>

      <Typography.Title level={5} style={{ marginTop: 24 }}>自检</Typography.Title>
      <Typography.Paragraph type="secondary">
        真的发一封给自己。<b>没有这一步,「配好了」只是一种感觉</b> ——
        而验证它的真正时刻是某个玩家忘记密码那一刻,那时才发现配错就太晚了。
      </Typography.Paragraph>
      <Space.Compact style={{ width: 360 }}>
        <Input placeholder="收件邮箱" value={testTo} onChange={(e) => setTestTo(e.target.value)} maxLength={254} />
        <Button onClick={sendTest} loading={testing} disabled={!view?.configured}>发送自检邮件</Button>
      </Space.Compact>
    </Card>
  );
}
