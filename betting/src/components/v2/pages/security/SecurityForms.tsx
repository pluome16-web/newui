'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { PinInput } from '@/components/ui/PinInput';
import { copyText } from '@/components/ui/clipboard';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import {
  SECURITY_TEXT, copiedMsg, createEmailFlow, createPasswordFlow, createPinFlow, createTwoFactorFlow, enableReady, passwordReady,
  pinReady, proofKinds, remainingText, type EmailInfo, type FlowMsg, type SecuritySend,
} from '@/lib/accountSecurityFlow';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { V2Button, V2Card, V2Field, V2Filters, V2Tip } from '../../common/V2Kit';

// 四张弹层里的表单(T04)。流程全在 `lib/accountSecurityFlow.ts`,这里只有外观;弹层关掉 = 组件卸载 = 填的东西清空。

type Props = { send: SecuritySend; onSaved: () => void };

/** 弹层内容的外框:尺寸与样式沿用二级页那一套(`v2s`),手机按外壳的比例缩放。 */
function Sheet({ children }: { children: ReactNode }) {
  const { wide } = useV2Surfaces();
  return <div className={`v2s v2s-sheet${wide ? '' : ' v2s-sheet-phone'}`}>{children}</div>;
}

export function SecurityMsg({ msg }: { msg: FlowMsg | null }) {
  return msg ? <p className="v2s-sec-msg" data-tone={msg.tone} role={msg.tone === 'bad' ? 'alert' : 'status'}>{msg.text}</p> : null;
}

/** 办成之后关弹层。玩家已经自己关掉的话不再关 —— 那会关掉他后来打开的另一个。 */
function useCloseThen() {
  const { closePanel } = useV2Surfaces();
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  return (then: () => void) => {
    if (here.current) closePanel();
    then();
  };
}

export function PasswordForm({ send, onSaved }: Props) {
  const [s, flow] = useSecurityFlow((on) => createPasswordFlow(send, on));
  const closeThen = useCloseThen();
  return (
    <Sheet>
      <V2Field label="当前密码" type="password" autoComplete="current-password" value={s.current} onChange={(e) => flow.set({ current: e.target.value })} />
      <V2Field label="新密码(至少 8 位)" type="password" autoComplete="new-password" value={s.next} onChange={(e) => flow.set({ next: e.target.value })} />
      <V2Field label="确认新密码" type="password" autoComplete="new-password" value={s.confirm} onChange={(e) => flow.set({ confirm: e.target.value })} />
      <SecurityMsg msg={s.msg} />
      <V2Button busy={s.busy} disabled={!passwordReady(s)} onClick={() => flow.save(() => closeThen(onSaved))}>{s.busy ? '处理中…' : '保存'}</V2Button>
      <V2Tip>{SECURITY_TEXT.passwordAfter}</V2Tip>
    </Sheet>
  );
}

export function PinForm({ send, onSaved }: Props) {
  const [s, flow] = useSecurityFlow((on) => createPinFlow(send, on));
  const closeThen = useCloseThen();
  return (
    <Sheet>
      <p>{SECURITY_TEXT.pinIntro}</p>
      <V2Field label="登录密码" type="password" autoComplete="current-password" value={s.loginPassword} onChange={(e) => flow.set({ loginPassword: e.target.value })} />
      <div className="v2s-field">
        <label htmlFor="v2s-pin-new">6 位支付密码</label>
        <PinInput id="v2s-pin-new" className="v2s-pin" value={s.newPin} onChange={(newPin) => flow.set({ newPin })} />
      </div>
      <SecurityMsg msg={s.msg} />
      <V2Button busy={s.busy} disabled={!pinReady(s)} onClick={() => flow.save(() => closeThen(onSaved))}>{s.busy ? '保存中…' : '保存'}</V2Button>
      <V2Tip>{SECURITY_TEXT.pinAfter}</V2Tip>
    </Sheet>
  );
}

/**
 * 两步验证。新发的恢复码经 `onCodes` 交给**页面**展示,不放在弹层里:外壳的弹层点遮罩 / 按 Esc 就关,
 * 而这批码只给一次 —— 放在弹层里手一滑就没了。请求途中关掉弹层也一样拿得到。
 */
export function TwoFactorForm({ send, onSaved, enabled, onCodes }: Props & { enabled: boolean; onCodes: (codes: string[]) => void }) {
  const [s, flow] = useSecurityFlow((on) => createTwoFactorFlow(send, on));
  const closeThen = useCloseThen();
  useEffect(() => { if (enabled) flow.loadRemaining(); }, [enabled, flow]);
  const gotCodes = (codes: string[]) => closeThen(() => onCodes(codes));

  const token = (label: string) => <V2Field label={label} inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 位验证码" value={s.token} onChange={(e) => flow.setToken(e.target.value)} />;
  const password = <V2Field label="登录密码" type="password" autoComplete="current-password" placeholder="确认是你本人在操作" value={s.pw} onChange={(e) => flow.set({ pw: e.target.value })} />;

  if (enabled) {
    return (
      <Sheet>
        <p>{SECURITY_TEXT.tfaOn}</p>
        {s.remaining ? <p className="v2s-sec-msg" data-tone={s.remaining.low ? 'bad' : 'plain'}>{remainingText(s.remaining)}</p> : null}
        {password}
        {s.useRecovery
          ? <V2Field label="备用恢复码" maxLength={16} autoComplete="off" placeholder="开启时保存的那 10 位" value={s.recovery} onChange={(e) => flow.setRecovery(e.target.value)} />
          : token('验证器动态码')}
        <button type="button" className="v2s-link v2s-sec-switch" onClick={flow.switchSecond}>{s.useRecovery ? '改用验证器动态码' : '验证器不在手边?改用备用恢复码'}</button>
        <SecurityMsg msg={s.msg} />
        <div className="v2s-sec-pair">
          <V2Button tone="secondary" busy={s.busy} disabled={!s.pw} onClick={() => flow.disable(() => closeThen(onSaved))}>{s.busy ? '处理中…' : '关闭两步验证'}</V2Button>
          <V2Button busy={s.busy} disabled={!s.pw} onClick={() => flow.regenerate(gotCodes)}>重新生成恢复码</V2Button>
        </div>
      </Sheet>
    );
  }
  const { setup } = s;
  if (!setup) {
    return (
      <Sheet>
        <p>{SECURITY_TEXT.tfaOff}</p>
        <SecurityMsg msg={s.msg} />
        <V2Button busy={s.busy} onClick={flow.startSetup}>{s.busy ? '处理中…' : '开启两步验证'}</V2Button>
      </Sheet>
    );
  }
  return (
    <Sheet>
      <p>{SECURITY_TEXT.tfaScan}</p>
      {/* 二维码在本机画出来,密钥不发给任何外部服务 */}
      <div className="v2s-qr"><QRCodeSVG value={setup.otpauthUrl} size={156} bgColor="#ffffff" fgColor="#111111" /></div>
      <p>或手动输入密钥</p>
      <div className="v2s-secret">
        <code>{setup.secret}</code>
        <V2Button tone="secondary" onClick={async () => flow.set({ msg: copiedMsg(await copyText(setup.secret)) })}>复制</V2Button>
      </div>
      {token('输入验证码')}
      {password}
      <SecurityMsg msg={s.msg} />
      <V2Button busy={s.busy} disabled={!enableReady(s)} onClick={() => flow.enable(gotCodes)}>{s.busy ? '验证中…' : '确认开启'}</V2Button>
    </Sheet>
  );
}

/** 新发的恢复码,铺在页面上。没勾「保存好了」不能完成。 */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  const [msg, setMsg] = useState<FlowMsg | null>(null);
  return (
    <V2Card>
      <div className="v2s-codes">
        <h2>备用恢复码</h2>
        <p className="v2s-sec-msg" data-tone="plain">{SECURITY_TEXT.codesOnce}</p>
        <ul>{codes.map((c) => <li key={c}><code>{c}</code></li>)}</ul>
        <V2Button tone="secondary" onClick={async () => setMsg(copiedMsg(await copyText(codes.join('\n'))))}>全部复制</V2Button>
        <SecurityMsg msg={msg} />
        <label><input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />{SECURITY_TEXT.codesSaved}</label>
        <V2Button disabled={!saved} onClick={onDone}>完成</V2Button>
      </div>
    </V2Card>
  );
}

export function EmailForm({ send, onSaved, info }: Props & { info: EmailInfo }) {
  const [s, flow] = useSecurityFlow((on) => createEmailFlow(info, send, on));
  const closeThen = useCloseThen();
  if (!info.mailReady) {
    return (
      <Sheet>
        <p className="v2s-sec-msg" data-tone="plain">{SECURITY_TEXT.mailClosed}</p>
        <p>你仍然可以用另外两种方式保证忘记密码时找得回来:<br />· 两步验证:{info.totpEnabled ? '已开启' : '未开启'}<br />· 支付密码:{info.paymentPinSet ? '已设置' : '未设置'}</p>
      </Sheet>
    );
  }
  const pin = s.kind === 'paymentPin';
  const address = (label: string) => <V2Field label={label} type="email" autoComplete="email" placeholder="you@example.com" value={s.email} onChange={(e) => flow.set({ email: e.target.value })} />;
  return (
    <Sheet>
      <p>当前:{info.email ?? '未绑定'}{info.pendingEmail ? ` · 正在验证 ${info.pendingEmail}` : ''}</p>
      {s.step === 'prove' ? (
        <>
          <p className="v2s-sec-msg" data-tone="plain">{SECURITY_TEXT.mailChange}</p>
          <div className="v2s-field">
            <span>用哪种方式验证</span>
            <V2Filters label="用哪种方式验证" items={proofKinds(info)} value={s.kind} onChange={flow.setKind} />
          </div>
          {s.kind === 'emailCode' ? <V2Button tone="secondary" busy={s.busy} onClick={flow.sendIdentityCode}>给旧邮箱发验证码</V2Button> : null}
          <V2Field label={pin ? '支付密码' : '验证码'} type={pin ? 'password' : 'text'} inputMode="numeric" autoComplete="off" maxLength={8} value={s.proof} onChange={(e) => flow.setProof(e.target.value)} />
          {address('更换为新邮箱')}
          <SecurityMsg msg={s.msg} />
          <V2Button busy={s.busy} disabled={!s.proof || !s.email} onClick={flow.prove}>{s.busy ? '提交中…' : '验证身份并发送新邮箱验证码'}</V2Button>
        </>
      ) : s.step === 'fill' ? (
        <>
          {address('绑定邮箱')}
          <SecurityMsg msg={s.msg} />
          <V2Button busy={s.busy} disabled={!s.email} onClick={flow.sendBindCode}>{s.busy ? '发送中…' : '发送验证码'}</V2Button>
        </>
      ) : (
        <>
          <V2Field label="新邮箱收到的 6 位验证码" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={s.code} onChange={(e) => flow.setCode(e.target.value)} />
          <SecurityMsg msg={s.msg} />
          <V2Button busy={s.busy} disabled={s.code.length !== 6} onClick={() => flow.confirm(() => closeThen(onSaved))}>{s.busy ? '验证中…' : '完成绑定'}</V2Button>
        </>
      )}
    </Sheet>
  );
}
