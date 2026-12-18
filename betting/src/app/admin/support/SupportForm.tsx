'use client';
import { useCallback, useEffect, useState } from 'react';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import { Alert, Button, Card, Form, Input, Space, Switch, Typography, message } from 'antd';

// AI 客服接入(PRD 2026-08-10 §3.1)。租户自己配,平台不提供默认。
//
// ── 为什么这张卡上警示这么多 ──────────────────────────────────────────────
// 这块配置有三个坑,每一个的表现都是「后台看着正常,玩家那边什么都没有」:
//   ① 四项缺一 → 玩家端零注入,悬浮球压根不出现;
//   ② 租户标识与接入标识**是两个不同的值**,填反了 widget 弹得出但认不了人;
//   ③ 还要去 ai-support 后台把本站域名登进白名单,否则 widget 被拒。
// 三条都不会报错,所以只能写在运营眼前。

interface View {
  enabled: boolean;
  origin: string;
  slug: string;
  supportTenantId: string;
  secretConfigured: boolean;
  ready: boolean;
  /** 档二:业务数据接口的密钥配没配。密钥即总开关。 */
  dataApiConfigured: boolean;
}

export function SupportForm() {
  const [form] = Form.useForm();
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // 我方端点地址:按**当前访问的域名**拼。不给的话运营根本不知道该往客服后台填什么,
  // 而写死在文档里的话,多域名租户会填错(客服系统认的就是这条地址)。
  const [endpointUrl, setEndpointUrl] = useState('');
  useEffect(() => {
    setEndpointUrl(`${window.location.origin}/api/integrations/support/data`);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/admin/support').then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      setView(r.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // 回填等 `<Form>` 真的挂上之后再做,理由与写法见 `useIsomorphicLayoutEffect` 的文件头:
  // 上面那张 `<Card loading>` 在加载期渲染骨架屏,在那时候 `setFieldsValue` 会在控制台
  // 留一条「useForm 未连接到任何 Form」(与一个 `setTimeout` 的竞速,本页实测改前 5/5)。
  // 两个密钥字段**故意回填成空串**:页面永不回显密钥,留空 = 保持不变(见下方 extra 文案)。
  useIsomorphicLayoutEffect(() => {
    if (!view || loading) return;
    form.setFieldsValue({
      enabled: view.enabled,
      origin: view.origin,
      slug: view.slug,
      supportTenantId: view.supportTenantId,
      secret: '',
      dataApiSecret: '',
    });
  }, [view, loading, form]);

  async function save() {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const res = await fetch('/api/admin/support', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: !!v.enabled,
          origin: (v.origin ?? '').trim(),
          slug: (v.slug ?? '').trim(),
          supportTenantId: (v.supportTenantId ?? '').trim(),
          secret: (v.secret ?? '').trim(),
          dataApiSecret: (v.dataApiSecret ?? '').trim(),
        }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error ?? '保存失败'); return; }
      message.success('已保存');
      // 密钥框保存后清空:页面上不留明文,也避免下次误以为它是「当前值」。
      form.setFieldsValue({ secret: '', dataApiSecret: '' });
      await load();
    } finally {
      setSaving(false);
    }
  }

  // **不写 Card title、不写这一段说明** —— 页头(`SupportClient` 的 AdminPageHeader)
  // 已经给了标题与同一句话。两处都写的实机形态是:页面上两个标题、同一段话说两遍
  // (只差「三个」和「这三个」两个字)。与 `SettingsForm` 里记着的
  // 「自己再写一个 h3 就是页面上的第二个标题」是同一个坑,2026-08-10 实机又拍到一次。
  return (
    <Card loading={loading}>
      {view && !view.ready && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="客服入口当前没有出现在玩家端"
          description={
            view.enabled
              ? '总开关是打开的,但下面四项没填齐。缺任何一项都会让玩家端一个客服按钮都不显示 —— 半开着比没有更糟,所以系统直接不注入。'
              : '总开关是关的。打开并填齐四项后,玩家端才会出现客服入口。'
          }
        />
      )}
      {view?.ready && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="还要在客服系统那边登记本站域名"
          description="AI 客服有域名白名单:没把本站域名登进去的话,玩家端悬浮球会加载失败,而这边不会有任何报错。换了域名也要同步登记。"
        />
      )}

      <Form form={form} layout="vertical" disabled={saving}>
        <Form.Item label="启用 AI 客服" name="enabled" valuePropName="checked"
          extra="关掉之后玩家端一个字都不输出(不是隐藏按钮)。">
          <Switch />
        </Form.Item>

        <Form.Item label="客服系统地址" name="origin"
          extra="只填到域名和端口,不要带后面的路径,如 https://support.example.com。必须是 https(本机联调可以用 http://localhost)。">
          <Input placeholder="https://support.example.com" />
        </Form.Item>

        {/* 这两项长得都像随机串,是本页最容易填反的地方 —— 各写各的来源。 */}
        <Form.Item label="接入标识(slug)" name="slug"
          extra="客服系统里这个租户的短标识,用于加载客服窗口。在客服后台的「接入指引」页可以看到。">
          <Input placeholder="my-brand" />
        </Form.Item>

        <Form.Item label="租户编号(tenant id)" name="supportTenantId"
          extra="与上面那项不是一回事。它用于给玩家签身份凭条;填反的表现是「客服窗口能打开,但客服看不出玩家是谁」,同样在客服后台「接入指引」页可以看到。">
          <Input placeholder="tnt_xxxxxxxx" />
        </Form.Item>

        <Form.Item label="接入密钥" name="secret"
          extra={view?.secretConfigured
            ? '已配置。留空表示不改;要更换就直接填新的。'
            : '尚未配置。在客服后台「接入指引」页生成或更换密钥时会一次性显示,离开那个页面就看不到了。'}>
          <Input.Password placeholder={view?.secretConfigured ? '(已配置,留空不改)' : '粘贴接入密钥'} autoComplete="new-password" />
        </Form.Item>

        <Typography.Paragraph type="secondary">
          玩家的编号、昵称、VIP 等级、注册天数、余额档位、最近充值状态与待处理提现会随身份凭条发给客服系统,
          让客服接待时认得出人。<b>余额只给档位不给精确数</b>;邮箱、手机、充值地址一律不发。
          客服系统的 AI 用的是你在它那边配置的模型服务商,这些字段会随对话发往那家服务商。
        </Typography.Paragraph>

        {/* ── 业务数据接口(档二)────────────────────────────────────────────
            与上面同属「AI 客服」一件事,所以放同一页、同一个保存按钮。
            **不做四类分类开关**:ai-support 侧已经有了,两处控制必然漂移
            (我方关、对方开 → AI 每次答查不到而两边后台都显示正常)。 */}
        <Typography.Title level={5} style={{ marginTop: 8 }}>业务数据接口(选配)</Typography.Title>
        <Typography.Paragraph type="secondary">
          配了它,AI 才能回答<b>「我那笔提现到哪了」「昨天充的钱怎么还没到」</b>这类问题 ——
          它会实时来查这个玩家的余额、充值、提现、投注记录。不配的话这类问题一律转人工。
          <br />
          <b>这些是精确数字,不是档位</b>:余额、每笔金额、提现单号与拒绝原因都会出站,
          并随对话发往你配置的模型服务商。邮箱、手机、收款地址、链上哈希仍然一律不发。
        </Typography.Paragraph>

        <Form.Item label="本站数据接口地址(填到客服后台)"
          extra="在客服后台的「数据接口」配置里填这个地址。换了域名要同步改 —— 客服系统认的是这条地址。">
          <Input readOnly value={endpointUrl} onFocus={(e) => e.currentTarget.select()} />
        </Form.Item>

        <Form.Item label="数据接口密钥" name="dataApiSecret"
          extra={view?.dataApiConfigured
            ? '已配置,数据接口已开通。留空表示不改;要更换就直接填新的。清空密钥就等于关闭这条接口,AI 会立刻回到「账户问题一律转人工」。'
            : '尚未配置 = 这条接口关闭中。密钥在客服后台的「数据接口」页生成时一次性显示。'}>
          <Input.Password
            placeholder={view?.dataApiConfigured ? '(已配置,留空不改)' : '粘贴数据接口密钥'}
            autoComplete="new-password"
          />
        </Form.Item>

        <Space>
          <Button type="primary" loading={saving} onClick={save}>保存</Button>
        </Space>
      </Form>
    </Card>
  );
}
