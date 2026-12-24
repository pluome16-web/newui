'use client';

import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import {
  SECURITY_TEXT, REVOKE_ALL_KEY, createDevicesFlow, createOverviewFlow, mailRow, otherSessions, securityNudge,
  type DevicesState, type RevokeTarget, type SecurityError,
} from '@/lib/accountSecurityFlow';
import { V2_NETWORK_ERROR } from '@/lib/v2/api';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Failed, V2Loading, V2Tip, useV2Confirm } from '../../common/V2Kit';
import { EmailForm, PasswordForm, PinForm, RecoveryCodes, TwoFactorForm } from './SecurityForms';
import { v2SecuritySend } from './securitySend';

const loadError = (e: SecurityError) => ({ status: e.status ?? 0, message: e.error || V2_NETWORK_ERROR });

/**
 * 安全中心(T04)。流程、校验、提示语与旧站同一份(`lib/accountSecurityFlow`),这里只管外观。
 * 密码、动态码、密钥、恢复码只在内存:表单在弹层里,关掉即清空;恢复码在本组件里,点「完成」或离开页面即清空。
 */
export function SecurityPage() {
  const router = useRouter();
  const here = usePathname();
  const { openPanel, closePanel, notice } = useV2Surfaces();
  const [send] = useState(() => v2SecuritySend(() => router.replace(v2LoginHref(here))));
  const [{ profile, mail, failed }, overview] = useSecurityFlow((on) => createOverviewFlow(send, false, on));
  const [devices, devicesFlow] = useSecurityFlow((on) => createDevicesFlow(send, on));
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => { void overview.load(); void devicesFlow.load(); }, [overview, devicesFlow]);
  // 弹层画在外壳上,换页不会自己关 —— 离开这一页时关掉,里面填的一起清空。
  useEffect(() => () => closePanel(), [closePanel]);

  const saved = (text: string) => () => { notice(text); void overview.load(); };
  // 拿到恢复码时开关已经变了,趁玩家抄码先把总览刷新好,回来看到的就是「已开启」。
  const gotCodes = (list: string[]) => { setCodes(list); void overview.load(); };
  const revoke = async (target: RevokeTarget) => {
    const r = await devicesFlow.revoke(target);
    if (r) notice(r.ok ? '已退出登录' : r.error || V2_NETWORK_ERROR);
  };

  if (codes) {
    return <V2Subpage title="安全中心"><RecoveryCodes codes={codes} onDone={() => { setCodes(null); void overview.load(); }} /></V2Subpage>;
  }
  if (!profile) {
    return (
      <V2Subpage title="安全中心">
        <V2Card>{failed ? <V2Failed error={loadError(failed)} onRetry={() => void overview.load()} /> : <V2Loading />}</V2Card>
      </V2Subpage>
    );
  }

  const { text: nudge } = securityNudge(profile, mail);
  const mr = mailRow(mail);
  const hasPin = profile.hasPaymentPassword;
  const tfa = profile.twoFactorEnabled;
  return (
    <V2Subpage title="安全中心">
      {nudge ? <p className="v2s-sec-msg v2s-sec-nudge" data-tone="wait"><b>{nudge.lead}</b>{nudge.rest}</p> : null}
      <V2Card>
        <ul className="v2s-sec">
          <Item id="password" name="登录密码" desc="用于登录账号" status="已设置" tone="ok" action="修改"
            onOpen={() => openPanel({ title: '修改登录密码', body: <PasswordForm send={send} onSaved={saved('登录密码已修改')} /> })} />
          <Item id="pin" name="支付密码" desc="提现时授权,保护资金安全" status={hasPin ? '已设置' : '未设置'} tone={hasPin ? 'ok' : 'mut'} action={hasPin ? '修改' : '设置'}
            onOpen={() => openPanel({ title: hasPin ? '修改支付密码' : '设置支付密码', body: <PinForm send={send} onSaved={saved('支付密码已保存')} /> })} />
          <Item id="2fa" name="两步验证" desc="登录时额外校验动态码" status={tfa ? '已开启' : '未开启'} tone={tfa ? 'ok' : 'mut'} action={tfa ? '管理' : '开启'}
            onOpen={() => openPanel({ title: '两步验证', body: <TwoFactorForm send={send} enabled={tfa} onCodes={gotCodes} onSaved={saved('两步验证已关闭')} /> })} />
          <Item id="email" name="邮箱" desc={`${mr.desc}${mail?.email ? ` · 当前: ${mail.email}` : ''}`} status={mr.status} tone={mr.tone} action={mr.action} disabled={!mail}
            onOpen={() => mail && openPanel({ title: !mail.mailReady ? '邮箱' : mail.verified ? '更换邮箱' : '绑定邮箱', body: <EmailForm send={send} info={mail} onSaved={saved('邮箱已验证')} /> })} />
        </ul>
      </V2Card>
      <Devices d={devices} onRetry={() => void devicesFlow.load()} onRevoke={(t) => void revoke(t)} />
    </V2Subpage>
  );
}

function Item({ id, name, desc, status, tone, action, disabled, onOpen }: {
  id: string; name: string; desc: string; status: string; tone: string; action: string; disabled?: boolean; onOpen: () => void;
}) {
  return (
    <li data-sec={id}>
      <div><b>{name}</b><em data-tone={tone}>{status}</em><p>{desc}</p></div>
      <V2Button tone="secondary" disabled={disabled} aria-label={`${name}:${action}`} onClick={onOpen}>{action}</V2Button>
    </li>
  );
}

function Devices({ d, onRetry, onRevoke }: { d: DevicesState; onRetry: () => void; onRevoke: (t: RevokeTarget) => void }) {
  const t = useSiteTime();
  const confirm = useV2Confirm();
  const { sessions, events, busyId } = d;
  const allBusy = busyId === REVOKE_ALL_KEY;
  const kickOthers = () => confirm({
    title: '退出其他所有设备', body: '除这台设备外,其他设备都要重新登录。', confirmText: '退出其他设备', onConfirm: () => onRevoke({ all: true }),
  });
  return (
    <>
      <V2Card>
        <div data-sec="devices">
          <div className="v2s-sec-title">
            <h2>登录与设备</h2>
            {otherSessions(sessions) > 0 ? <V2Button tone="secondary" busy={allBusy} onClick={kickOthers}>{allBusy ? '注销中…' : '退出其他所有设备'}</V2Button> : null}
          </div>
          {!sessions ? (d.sessionsError ? <V2Failed error={loadError(d.sessionsError)} onRetry={onRetry} /> : <V2Loading />)
            : sessions.length === 0 ? <V2Tip>暂无活跃会话。</V2Tip>
              : (
                <ul className="v2s-sec">
                  {sessions.map((s) => (
                    <li key={s.id} className="v2s-sess">
                      <div><b>{s.deviceLabel}</b>{s.current ? <em data-tone="ok">本机</em> : null}<p>{s.ipMasked ?? '—'} · {t.dateTime(s.createdAt)}</p></div>
                      {s.current ? null : <V2Button tone="secondary" busy={busyId === s.id} onClick={() => onRevoke({ id: s.id })}>{busyId === s.id ? '注销中…' : '注销'}</V2Button>}
                    </li>
                  ))}
                </ul>
              )}
        </div>
      </V2Card>
      <V2Card>
        <div data-sec="events">
          <div className="v2s-sec-title"><h2>登录记录</h2></div>
          <V2Tip>{SECURITY_TEXT.eventsHint}</V2Tip>
          {d.eventsError ? <V2Failed error={loadError(d.eventsError)} onRetry={onRetry} />
            : !events ? <V2Loading />
              : events.length === 0 ? <V2Tip>{SECURITY_TEXT.eventsEmpty}</V2Tip>
                : (
                  <ul className="v2s-sec">
                    {events.map((e) => (
                      <li key={e.id}>
                        <div>
                          <b>{e.deviceLabel} · {e.countryName ?? '未知地点'}</b>
                          {e.newDevice ? <em data-tone="wait">新设备</em> : null}
                          {e.newCountry ? <em data-tone="wait">新地点</em> : null}
                          {e.notified ? <em data-tone="ok">已提醒</em> : null}
                          <p>{t.dateTime(e.at)}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
        </div>
      </V2Card>
    </>
  );
}
