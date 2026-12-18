'use client';
import { useCallback, useEffect, useState } from 'react';
import { App, Alert, Button, Card, Input, Space, Tag, Typography } from 'antd';
import { QRCodeSVG } from 'qrcode.react';
import { AdminPageHeader } from '@/components/admin';
import { FORCE_BIND_NOTICE, OPERATOR_2FA_OFF_NOTICE } from '@/lib/operatorSecuritySpec';

const { Paragraph, Text } = Typography;

/**
 * 后台操作员自助开通/关闭两步验证。
 *
 * 2026-08-07 补。登录处的校验分支一直是完整的,但**没有任何地方能写入密钥** ——
 * 也就是这道闸从来没被走到过,平台超管实际是纯密码。这一页就是那个缺失的开通入口。
 *
 * ── 超管强制绑定(2026-09-20,T36,PRD §3.3)──────────────────────────────────
 * `forced` = 这个超管还没开两步验证,`AdminRootLayout` 把所有别的后台页都弹回了这里、且**不套外壳**
 * (侧边栏一挂上去人就能点去别处,强制就成了建议)。所以强制态下这一页自己要做三件事:
 *   · 页头醒目写明**为什么**被拦在这里(不解释的话人会以为系统坏了);
 *   · 给一个**退出登录**按钮(没有外壳就没有别处能退出);
 *   · 绑完要**整页重载**去本侧首页 —— 外壳这时才该装上(与强制改密页同一个做法)。
 * `isSuper` = 超管不许自己关两步验证(接口拒绝),所以界面上**不放**那个必然被拒的按钮,
 * 改成说清出口在哪(另一位管理员替他重置)—— 一个点了必拒的按钮比没有按钮更糟。
 *
 * ── 走查修补(2026-09-21,TW4)──────────────────────────────────────────────
 * · 强制态是**每个超管必经的一步**,不是出错:提示用 warning 而不是 error,标题说下一步做什么;
 * · 绑定步骤**画二维码**(`QRCodeSVG` 在浏览器本地渲染,内容就是 otpauth 那条地址 —— **不许**改成
 *   `<img src>` 指向任何接口 / 第三方二维码服务:那条地址里带着密钥,发出去就等于把密钥交给别人,
 *   `test/operatorTwoFactorPage.test.ts` 钉着);手输密钥仍默认可见;
 * · 「重新生成」按钮与「开始设置」调**同一个函数** `begin`(接口一个,不另写第二份调用),换新密钥、旧的作废、码框清空。
 */
export function AdminTwoFactor({ forced = false, isSuper = false, twoFactorOn, homePath, loginPath }: {
  forced?: boolean; isSuper?: boolean; homePath: string; loginPath: string;
  /** 后台两步验证开关此刻是否开启(平台总开关 / 租户覆盖,PRD 2026-09-24)。必填:漏传就会对关闭的租户说「下次登录要码」。 */
  twoFactorOn: boolean;
}) {
  const { message } = App.useApp();
  const [email, setEmail] = useState('');
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [otpauth, setOtpauth] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const json = await (await fetch('/api/admin/2fa')).json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setEmail(json.data.email);
      setEnabled(json.data.enabled);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    }
  }, [message]);

  useEffect(() => { void load(); }, [load]);

  async function post(path: string, body?: unknown) {
    setBusy(true);
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      return json.data as Record<string, unknown>;
    } finally {
      setBusy(false);
    }
  }

  // 「开始设置」与「重新生成」共用这一个函数:服务端每次都换一个新密钥、旧的作废,所以旧码框里填的码作废、要清空。
  async function begin() {
    const again = secret !== null;
    try {
      const d = await post('/api/admin/2fa/setup');
      setSecret(String(d.secret));
      setOtpauth(String(d.otpauthUrl));
      setCode('');
      if (again) message.success('已换成新的密钥,旧的密钥已作废,请重新添加到验证器');
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
  }

  async function confirm() {
    try {
      await post('/api/admin/2fa/enable', { token: code.trim() });
      message.success('两步验证已开启');
      setSecret(null); setOtpauth(null); setCode('');
      await load();
      // 强制态下绑完要重新装配外壳(侧边栏这时才该出现),所以整页重载而不是路由跳转。
      if (forced) setTimeout(() => { window.location.href = homePath; }, 800);
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
  }

  async function turnOff() {
    try {
      await post('/api/admin/2fa/disable', { token: code.trim() });
      message.success('两步验证已关闭');
      setCode('');
      await load();
    } catch (e) { message.error(e instanceof Error ? e.message : '操作失败'); }
  }

  async function logout() {
    try { await fetch('/api/admin/auth/logout', { method: 'POST' }); } finally { window.location.href = loginPath; }
  }

  const nextLogin = twoFactorOn ? '下次登录会多问你一次动态码。' : '平台关闭期间登录不会问动态码,重新开启后恢复。';

  const body = (
    <>
      {!twoFactorOn && (
        <Alert type="info" showIcon style={{ marginBottom: 16 }} message={OPERATOR_2FA_OFF_NOTICE} />
      )}
      {forced && (
        <Alert
          type="warning" showIcon style={{ marginBottom: 16 }}
          message={FORCE_BIND_NOTICE}
          description={
            <div>
              <div>你的账号是超级管理员,能改配置、批审批、动余额,只靠密码保护不够。绑定完成之前,后台其他页面都进不去。</div>
              <div style={{ marginTop: 4 }}>
                如果丢了验证器:有其他管理员的话,请他在「操作员管理」里替你重置;只有你一位超管时,请联系平台方处理。
              </div>
            </div>
          }
          action={<Button size="small" onClick={logout}>退出登录</Button>}
        />
      )}
      <AdminPageHeader title="两步验证" desc="开启后,登录后台除了密码还要输入验证器 App 上的 6 位动态码。" />
      <Card loading={enabled === null}>
        <Space direction="vertical" size="middle" style={{ width: '100%', maxWidth: 560 }}>
          <div>
            <Text type="secondary" style={{ fontSize: 13 }}>当前账号 </Text>
            <Text strong>{email}</Text>
            <Tag color={enabled ? 'green' : 'orange'} style={{ marginLeft: 10 }}>
              {enabled ? '已开启' : '未开启'}
            </Tag>
          </div>

          {!enabled && !forced && (
            <Alert
              type="warning" showIcon
              message="这个账号目前只靠密码保护"
              description="后台能改配置、能放行提现、能调整玩家余额。密码一旦泄露,对方拿到的就是这些权限 —— 两步验证是把「知道密码」变成「还要拿着你的手机」。"
            />
          )}

          {!enabled && !secret && (
            <Button type="primary" loading={busy} onClick={begin}>开始设置</Button>
          )}

          {!enabled && secret && (
            <>
              <Paragraph style={{ marginBottom: 6 }}>
                在验证器 App(Google Authenticator / 1Password / Authy 等)里选「扫描二维码」来扫这张图;扫不了的话,就手动输入密钥。
              </Paragraph>
              {otpauth && (
                <div style={{ display: 'inline-block', alignSelf: 'flex-start', lineHeight: 0 }}>
                  <QRCodeSVG value={otpauth} size={176} marginSize={2} />
                </div>
              )}
              <Input.TextArea value={secret} readOnly autoSize style={{ fontFamily: 'monospace' }} />
              <Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>
                也可以直接把这条地址粘进支持 otpauth 的 App:<br />
                <Text code style={{ wordBreak: 'break-all' }}>{otpauth}</Text>
              </Paragraph>
              <Alert
                type="info" showIcon
                message="密钥只显示这一次"
                description="离开本页就看不到了。没记下来也不要紧 —— 点「重新生成」会换一个新的,旧的作废。"
              />
              <Space wrap>
                <Input
                  value={code} onChange={(e) => setCode(e.target.value)}
                  placeholder="6 位动态码" maxLength={6} style={{ width: 160, fontFamily: 'monospace' }}
                />
                <Button type="primary" loading={busy} disabled={code.trim().length !== 6} onClick={confirm}>
                  确认开启
                </Button>
                <Button loading={busy} onClick={begin}>重新生成</Button>
              </Space>
            </>
          )}

          {enabled && isSuper && (
            <Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>
              {nextLogin}超级管理员的两步验证不能自己关闭,需要另一位管理员在「操作员管理」里替你重置。
            </Paragraph>
          )}

          {enabled && !isSuper && (
            <>
              <Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>
                {nextLogin}<b>关闭同样要输动态码</b> —— 否则拿到你会话的人可以直接把这道闸关掉,那就等于没有。
              </Paragraph>
              <Space>
                <Input
                  value={code} onChange={(e) => setCode(e.target.value)}
                  placeholder="6 位动态码" maxLength={6} style={{ width: 160, fontFamily: 'monospace' }}
                />
                <Button danger loading={busy} disabled={code.trim().length !== 6} onClick={turnOff}>
                  关闭两步验证
                </Button>
              </Space>
            </>
          )}
        </Space>
      </Card>
    </>
  );

  if (!forced) return body;
  // 强制态没有外壳:裸页必须自己给底色(不给的话透出来的是玩家站的深色极光背景),与改密页 / 登录页同一个值。
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#f0f2f5', padding: 16 }}>
      <div style={{ width: '100%', maxWidth: 640 }}>{body}</div>
    </div>
  );
}
