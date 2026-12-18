'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
import { recoveryNudge, recoveryNudgeText } from '@/lib/recoveryPathSpec';
import { PinInput } from '@/components/ui/PinInput';
import { copyText } from '@/components/ui/clipboard';
import {
  DesktopOutlined, KeyOutlined, LockOutlined, MailOutlined, SafetyCertificateOutlined,
  NfggDeviceOutlined, NfggKeyOutlined, NfggLockOutlined, NfggMailOutlined,
  NfggRightOutlined, NfggShieldOutlined, NfggWarningOutlined,
} from '@/components/ui/icons';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { deviceLocalHint } from '@/lib/siteTime';
import { QRCodeSVG } from 'qrcode.react';

interface Profile {
  twoFactorEnabled: boolean;
  hasPaymentPassword: boolean;
}

interface SessionRow {
  id: string;
  /** 「Chrome · macOS」这种人话。**服务端格式化**,与登录历史同一套函数 */
  deviceLabel: string;
  /** 脱敏后的 IP。玩家侧不给完整地址 */
  ipMasked: string | null;
  createdAt: string;
  current: boolean;
}

// 登录历史(异地/新设备提醒,2026-08-06)。**与上面的会话是两件事**:
// 会话是"现在还在线、可以下线的",历史是"发生过、删不掉的"。
// 初稿把它们做成安全中心里两个并排的入口,第二轮复审推翻了 ——
// 「登录设备」和「登录记录」两个名字挨在一起,玩家没有任何线索能看出差别,
// 只会随便点一个然后以为看全了。所以并成一个入口、弹层里分两段。
interface LoginEventRow {
  id: string;
  at: string;
  countryName: string | null;
  deviceLabel: string;
  newDevice: boolean;
  newCountry: boolean;
  notified: boolean;
}

const SUB = { color: 'var(--au-sub)' };
const INK = { color: 'var(--au-ink)' };

type Which = 'password' | 'pin' | '2fa' | 'devices' | 'email';

// 邮箱区的状态。**三条自助路的状态都从这一个接口来** —— 前端不重算,
// 否则「催我绑我已经绑了的东西」这类错位会静默出现(角标口径同一条纪律)。
interface EmailState {
  email: string | null;
  verified: boolean;
  /** 正在验证中的新地址(脱敏)。它不在 `User.email` 里 —— 验证通过才落库。 */
  pendingEmail: string | null;
  mailReady: boolean;
  totpEnabled: boolean;
  paymentPinSet: boolean;
}

function Label({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) {
  return <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-semibold" style={SUB}>{children}</label>;
}

function Pill({ tone, children }: { tone: 'ok' | 'muted'; children: React.ReactNode }) {
  const color = tone === 'ok' ? 'var(--au-up)' : 'var(--au-sub)';
  return (
    <span className="shrink-0 whitespace-nowrap rounded-pill px-2 py-0.5 text-xs font-bold"
      style={{ background: `color-mix(in srgb, ${color} 15%, transparent)`, color }}>
      {children}
    </span>
  );
}

// 设置行:图标 + 名称 + 右侧当前状态 + 箭头。点击唤起对应弹层(移动端底部抽屉 / 桌面居中对话框)。
function Row({ kind, icon, desktopIcon, label, desc, status, onClick }: {
  kind: 'password' | 'pin' | '2fa' | 'email' | 'devices';
  icon: React.ReactNode; desktopIcon: React.ReactNode;
  label: string; desc: string; status: React.ReactNode; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className="nfgg-security-row glass glass-hover flex w-full items-center gap-3 rounded-2xl px-4 py-3.5 text-left">
      <span className="nfgg-security-icon flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-base" data-kind={kind}>
        <span className="lg:hidden">{icon}</span>
        <span className="hidden lg:inline-flex">{desktopIcon}</span>
      </span>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-sm font-extrabold" style={INK}>{label}</b>
        <small className="mt-0.5 block text-balance text-xs" style={SUB}>{desc}</small>
      </span>
      {status}
      <span className="nfgg-security-chevron shrink-0 text-xs" style={SUB} aria-hidden><NfggRightOutlined /></span>
    </button>
  );
}

export function SecurityClient({ openOnLoad = null }: { openOnLoad?: 'password' | null } = {}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [sessionCount, setSessionCount] = useState<number | null>(null);
  const [mail, setMail] = useState<EmailState | null>(null);
  const [open, setOpen] = useState<Which | null>(null);
  // 从头像菜单「修改密码」进来(`?open=password`):挂载后弹出「修改登录密码」。
  // **初值仍是 null、在 effect 里打开** —— 首渲染两边一致,不触发水合重画;弹出后把地址里那个参数去掉,
  // 否则关掉弹层再刷新一次,它又会自己弹出来。
  useEffect(() => {
    if (!openOnLoad) return;
    setOpen(openOnLoad);
    window.history.replaceState(null, '', window.location.pathname);
  }, [openOnLoad]);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const [p, s, m] = await Promise.all([
        fetch('/api/account/profile').then((r) => r.json()),
        fetch('/api/account/sessions').then((r) => r.json()),
        fetch('/api/account/email').then((r) => r.json()),
      ]);
      if (!p.ok) throw new Error('load failed');
      setProfile(p.data);
      if (s.ok) setSessionCount(s.data.sessions.length);
      if (m.ok) setMail(m.data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (failed) return <Alert msg="无法加载账户信息,请稍后重试。" variant="error" />;
  if (!profile) {
    return (
      <div className="space-y-2.5">
        {[0, 1, 2, 3].map((i) => <div key={i} className="au-skel h-[68px] rounded-2xl" />)}
      </div>
    );
  }

  const close = () => setOpen(null);
  const done = () => { close(); load(); };

  // ⑨ 找回路径的聚合结论。**口径与账户总览那条提示条同一个函数** ——
  // 各算一次的形态是「总览催我去设置、安全中心说我已经有了」。
  const nudge = mail
    ? recoveryNudge({
        emailVerifiedAt: mail.verified ? new Date() : null,
        twoFactorEnabled: profile.twoFactorEnabled,
        hasPaymentPassword: profile.hasPaymentPassword,
        mailReady: mail.mailReady,
      })
    : 'ok';
  const nudgeText = mail ? recoveryNudgeText(nudge, mail.mailReady) : null;

  // ── 电脑端(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 14 条)──────────────────────────────
  // 原型:4 行设置(状态标签 + 右侧按钮)+ 「登录与设备」面板直接铺在页面上 + 登录历史表。
  // 按钮打开的仍是下面那几个弹层(同一份实现);「登录与设备」不再是一行入口,而是 `SessionsPanel` 的电脑端形态 ——
  // 手机仍从那一行打开弹层,弹层里渲染的是**同一个** `SessionsPanel`。
  const pcMailBtn = !mail ? '—' : !mail.mailReady ? '查看' : (mail.verified || mail.email) ? '更换邮箱' : '绑定邮箱';
  const pc = (
    <div className="hidden lg:block pc-ac-after-head">
      <div className="pc-ac-card">
        <div className="pc-ac-secl">
          <div className="pc-ac-si">
            <span className="pc-ac-ic" aria-hidden>🔑</span>
            <div className="pc-ac-t"><b>登录密码</b><small>用于登录账号</small></div>
            <span className="pc-ac-st pc-ac-ok">已设置</span>
            <button type="button" className="pc-ac-ghostbtn" onClick={() => setOpen('password')}>修改</button>
          </div>
          <div className="pc-ac-si">
            <span className="pc-ac-ic" aria-hidden>💳</span>
            <div className="pc-ac-t"><b>支付密码</b><small>提现时授权,保护资金安全</small></div>
            {profile.hasPaymentPassword ? <span className="pc-ac-st pc-ac-ok">已设置</span> : <span className="pc-ac-st pc-ac-mut">未设置</span>}
            <button type="button" className="pc-ac-ghostbtn" onClick={() => setOpen('pin')}>{profile.hasPaymentPassword ? '修改' : '设置'}</button>
          </div>
          <div className="pc-ac-si">
            <span className="pc-ac-ic" aria-hidden>🛡️</span>
            <div className="pc-ac-t"><b>两步验证</b><small>登录时额外校验动态码</small></div>
            {profile.twoFactorEnabled ? <span className="pc-ac-st pc-ac-ok">已开启</span> : <span className="pc-ac-st pc-ac-mut">未开启</span>}
            <button type="button" className="pc-ac-ghostbtn" onClick={() => setOpen('2fa')}>{profile.twoFactorEnabled ? '管理' : '开启'}</button>
          </div>
          <div className="pc-ac-si">
            <span className="pc-ac-ic" aria-hidden>✉️</span>
            <div className="pc-ac-t">
              <b>邮箱</b>
              <small>
                {mail?.mailReady === false ? '本站未开通邮箱找回,请用两步验证或支付密码' : '验证后可用于忘记密码时自助找回'}
                {mail?.email ? ` · 当前: ${mail.email}` : ''}
              </small>
            </div>
            {!mail ? <span className="pc-ac-st pc-ac-mut">—</span>
              : mail.verified ? <span className="pc-ac-st pc-ac-ok">已验证</span>
                : mail.email ? <span className="pc-ac-st pc-ac-wait">待验证</span>
                  : <span className="pc-ac-st pc-ac-mut">未绑定</span>}
            <button type="button" className="pc-ac-ghostbtn" disabled={!mail} onClick={() => setOpen('email')}>{pcMailBtn}</button>
          </div>
        </div>
      </div>
      <SessionsPanel variant="pc" onChanged={load} />
    </div>
  );

  return (
    <>
    <div className="nfgg-security-list space-y-2.5 lg:hidden">
      {/* 五行各显示各的状态,**没有一句话把它们加起来** —— 而加起来才是玩家真正要知道的
          「忘了密码还回不回得来」。这条横幅就是那句话(2026-08-30 盘点 ⑨)。 */}
      {nudgeText && (
        <div className="nfgg-security-nudge glass-thin rounded-2xl px-4 py-3 text-xs leading-relaxed" data-tone={nudge}>
          <NfggWarningOutlined className="lg:hidden" />
          <span><b>{nudgeText.lead}</b>{nudgeText.rest}</span>
        </div>
      )}
      <Row
        kind="password"
        icon={<NfggKeyOutlined />}
        desktopIcon={<LockOutlined />}
        label="登录密码"
        desc="用于登录账号"
        status={<><span className="hidden text-[11px] lg:inline" style={SUB}>修改</span><span className="lg:hidden"><Pill tone="ok">已设置</Pill></span></>}
        onClick={() => setOpen('password')}
      />
      <Row
        kind="pin"
        icon={<NfggLockOutlined />}
        desktopIcon={<KeyOutlined />}
        label="支付密码"
        desc="提现时授权,保护资金安全"
        status={profile.hasPaymentPassword ? <Pill tone="ok">已设置</Pill> : <Pill tone="muted">未设置</Pill>}
        onClick={() => setOpen('pin')}
      />
      <Row
        kind="2fa"
        icon={<NfggShieldOutlined />}
        desktopIcon={<SafetyCertificateOutlined />}
        label="两步验证"
        desc="登录时额外校验动态码"
        status={profile.twoFactorEnabled ? <Pill tone="ok">已开启</Pill> : <Pill tone="muted">未开启</Pill>}
        onClick={() => setOpen('2fa')}
      />
      {/* 邮箱区。**顺序是固定的,不按重要性排**(2026-08-30 勘误)。
          原注释写的是「放在最上面 —— 它是忘记密码时找不找得回来的主路径」,
          而实现一直把它渲染在第四位。留着那句话会让下一个人以为顺序是有意排的、不敢动。
          现在明确:引导责任交给页顶那条横幅(它按这个账号实际可用的找回路径数说话),
          顺序不再承担暗示作用。另外租户没配邮件服务时这一行是**不可操作**的,
          放第一位反而更糟。 */}
      <Row
        kind="email"
        icon={<NfggMailOutlined />}
        desktopIcon={<MailOutlined />}
        label="邮箱"
        // 本站没开通邮件时这一行**只说明、不引导去绑**(2026-08-30):
        // 绑了也验证不了,催他去绑是把人往死路上引。
        desc={mail?.mailReady === false
          ? '本站未开通邮箱找回,请用两步验证或支付密码'
          : '验证后可用于忘记密码时自助找回'}
        status={
          !mail ? <span className="text-xs" style={SUB}>—</span>
            : mail.verified ? <Pill tone="ok">已验证</Pill>
              : mail.email ? <Pill tone="muted">待验证</Pill>
                : <Pill tone="muted">未绑定</Pill>
        }
        onClick={() => setOpen('email')}
      />
      <Row
        kind="devices"
        icon={<NfggDeviceOutlined />}
        desktopIcon={<DesktopOutlined />}
        label="登录与设备"
        desc="在线设备可下线;登录历史可核对是不是本人"
        status={<span className="font-mono text-xs tabular-nums" style={SUB}>{sessionCount ?? '—'} 台在线</span>}
        onClick={() => setOpen('devices')}
      />

      <div className="nfgg-security-fact lg:hidden">
        <NfggWarningOutlined />
        <p>
          支付密码是一条能走通的找回路径，但它不代表你拥有独立的账户保护。
          建议同时验证邮箱或开启两步验证，让忘记密码时仍能自行找回。
        </p>
      </div>

      {open === 'password' && <PasswordModal onClose={close} />}
      {open === 'pin' && <PaymentPasswordModal hasPin={profile.hasPaymentPassword} onClose={close} onSaved={done} />}
      {open === '2fa' && <TwoFactorModal enabled={profile.twoFactorEnabled} onClose={close} onSaved={done} />}
      {open === 'devices' && <SessionsModal onClose={close} onChanged={load} />}
      {open === 'email' && mail && <EmailModal state={mail} onClose={close} onSaved={done} />}
    </div>
    {pc}
    </>
  );
}

/* ---------------- 修改登录密码 ---------------- */
function PasswordModal({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setMsg(null);
    if (next.length < 8) { setMsg('❌ 新密码至少 8 位'); return; }
    if (next !== confirm) { setMsg('❌ 两次密码不一致'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/account/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ current, next }),
      });
      const json = await res.json();
      if (!json.ok) { setMsg('❌ ' + (json.error || '修改失败')); return; }
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title="修改登录密码" sheet maxWidth="max-w-md">
      <div className="space-y-4">
        <div>
          <Label htmlFor="pw-cur">当前密码</Label>
          <input id="pw-cur" className="au-input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="pw-new">新密码(至少 8 位)</Label>
          <input id="pw-new" className="au-input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="pw-cfm">确认新密码</Label>
          <input id="pw-cfm" className="au-input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
        <Alert msg={msg} />
        <button className="au-btn h-11 w-full" onClick={save} disabled={busy || !current || !next || !confirm}>
          {busy ? '处理中…' : '保存'}
        </button>
        <Alert variant="info" msg="改完密码后，其他设备上的登录会全部失效，需要重新登录。" />
      </div>
    </Modal>
  );
}

/* ---------------- 支付密码 ---------------- */
function PaymentPasswordModal({ hasPin, onClose, onSaved }: { hasPin: boolean; onClose: () => void; onSaved: () => void }) {
  const [loginPassword, setLoginPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setMsg(null);
    if (newPin.length !== 6) { setMsg('❌ 支付密码必须为 6 位数字'); return; }
    setBusy(true);
    try {
      const res = await fetch('/api/account/payment-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginPassword, newPin }),
      });
      const json = await res.json();
      if (!json.ok) { setMsg('❌ ' + (json.error || '设置失败')); return; }
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={hasPin ? '修改支付密码' : '设置支付密码'} sheet maxWidth="max-w-md">
      <div className="space-y-4">
        <p className="text-sm leading-relaxed" style={SUB}>提现时用于授权,保护你的资金安全。</p>
        <div>
          <Label htmlFor="pin-login">登录密码</Label>
          <input id="pin-login" className="au-input" type="password" autoComplete="current-password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="pin-new">6 位支付密码</Label>
          <PinInput id="pin-new" value={newPin} onChange={setNewPin} />
        </div>
        <Alert msg={msg} />
        <button className="au-btn h-11 w-full" onClick={save} disabled={busy || !loginPassword || newPin.length !== 6}>
          {busy ? '保存中…' : '保存'}
        </button>
        <Alert variant="info" msg="支付密码用于提现授权与绑定、删除收款地址。设置后请妥善保管。" />
      </div>
    </Modal>
  );
}

/* ---------------- 两步验证 ---------------- */
//
// 2026-08-30 三处改动,每一处都对应一个查实的缺陷:
//  ① **开启与关闭都要登录密码**。改之前只要一个会话 —— 会话被盗的人可以给受害者的账号
//     绑上自己的验证器,而当时**没有任何路径能解除玩家的 2FA**,受害者从此永久进不去。
//  ② **开启时发备用恢复码**,明文只出现这一次。它是丢了验证器的人唯一的自助出路。
//  ③ **关闭时第二凭证接受恢复码**,不然"丢了验证器"照样解不开。
function TwoFactorModal({ enabled, onClose, onSaved }: { enabled: boolean; onClose: () => void; onSaved: () => void }) {
  const [setupData, setSetupData] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [token, setToken] = useState('');
  const [pw, setPw] = useState('');
  // 关闭 / 重新生成时,第二凭证用动态码还是恢复码。**显式切换,不靠输入形状猜**。
  const [useRecovery, setUseRecovery] = useState(false);
  const [recovery, setRecovery] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // 新发的恢复码。**只在这一次拿得到**,所以必须让玩家确认保存过才让他关掉。
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [remaining, setRemaining] = useState<{ remaining: number; low: boolean } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    fetch('/api/account/2fa/recovery-codes').then((r) => r.json())
      .then((j) => { if (j.ok) setRemaining({ remaining: j.data.remaining, low: j.data.low }); })
      .catch(() => { /* 数量取不到不影响关闭 2FA */ });
  }, [enabled]);

  async function call(url: string, body?: object) {
    setMsg(null);
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      return await res.json();
    } finally {
      setBusy(false);
    }
  }

  /** 第二凭证:动态码或恢复码,二选一按显式开关走。 */
  const secondFactor = () => (useRecovery ? { recoveryCode: recovery } : { token });

  async function startSetup() {
    const json = await call('/api/account/2fa/setup');
    if (!json.ok) { setMsg('❌ ' + (json.error || '初始化失败')); return; }
    setSetupData(json.data);
  }

  async function enable() {
    const json = await call('/api/account/2fa/enable', { token, loginPassword: pw });
    if (!json.ok) { setMsg('❌ ' + (json.error || '验证码错误')); return; }
    // **不立刻 onSaved()** —— 那会关掉弹层,而恢复码明文就此永远拿不到了。
    setCodes(json.data.recoveryCodes);
  }

  async function disable() {
    const json = await call('/api/account/2fa/disable', { loginPassword: pw, ...secondFactor() });
    if (!json.ok) { setMsg('❌ ' + (json.error || '验证码错误')); return; }
    onSaved();
  }

  async function regenerate() {
    const json = await call('/api/account/2fa/recovery-codes', { loginPassword: pw, ...secondFactor() });
    if (!json.ok) { setMsg('❌ ' + (json.error || '操作失败')); return; }
    setCodes(json.data.recoveryCodes);
  }

  async function copy(text: string) {
    setMsg((await copyText(text)) ? '✅ 已复制到剪贴板' : '请手动复制');
  }

  const codeInput = (id: string, label: string) => (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <input
        id={id}
        className="au-input font-mono tracking-[0.4em]"
        inputMode="numeric"
        maxLength={6}
        placeholder="6 位验证码"
        value={token}
        onChange={(e) => setToken(e.target.value.replace(/\D/g, ''))}
      />
    </div>
  );

  const pwInput = (id: string) => (
    <div>
      <Label htmlFor={id}>登录密码</Label>
      <input id={id} className="au-input" type="password" autoComplete="current-password"
        placeholder="确认是你本人在操作" value={pw} onChange={(e) => setPw(e.target.value)} />
    </div>
  );

  /** 第二凭证的输入区 + 「改用备用恢复码」切换。 */
  const secondFactorInput = (idBase: string) => (
    <div className="space-y-2">
      {useRecovery ? (
        <div>
          <Label htmlFor={`${idBase}-rc`}>备用恢复码</Label>
          <input id={`${idBase}-rc`} className="au-input font-mono tracking-[0.2em]" maxLength={16}
            placeholder="开启时保存的那 10 位" value={recovery}
            onChange={(e) => setRecovery(e.target.value.toUpperCase())} />
        </div>
      ) : codeInput(idBase, '验证器动态码')}
      <button type="button" className="text-xs underline" style={SUB}
        onClick={() => { setUseRecovery((v) => !v); setMsg(null); }}>
        {useRecovery ? '改用验证器动态码' : '验证器不在手边?改用备用恢复码'}
      </button>
    </div>
  );

  // ── 恢复码展示。**这是唯一一次能看到明文的机会** ────────────────────────
  if (codes) {
    return (
      <Modal open onClose={() => { if (saved) { onSaved(); } }} title="备用恢复码" sheet maxWidth="max-w-md">
        <div className="space-y-4">
          <Alert variant="info" msg="这 10 个码只显示这一次。验证器丢了的时候,它们是你自己能用的唯一出路 —— 请立刻复制保存到安全的地方。" />
          <div className="grid grid-cols-2 gap-2">
            {codes.map((c) => (
              <code key={c} className="au-input text-center font-mono tracking-[0.15em]">{c}</code>
            ))}
          </div>
          <button type="button" className="au-ghost w-full" onClick={() => copy(codes.join('\n'))}>全部复制</button>
          <Alert msg={msg} />
          <label className="flex items-center gap-2 text-xs" style={SUB}>
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            我已经把这些码保存好了
          </label>
          {/* 没勾就不给关 —— 关掉之后明文再也拿不回来,只能整批重新生成。 */}
          <button className="au-btn h-11 w-full" disabled={!saved} onClick={onSaved}>完成</button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title="两步验证" sheet maxWidth="max-w-md">
      {enabled ? (
        <div className="space-y-4">
          <p className="flex items-center gap-2 text-sm">
            <Pill tone="ok">已开启</Pill>
            <span style={SUB}>你的账户受到额外保护。</span>
          </p>
          {remaining && (
            <Alert
              variant={remaining.low ? 'error' : 'info'}
              msg={remaining.low
                ? `备用恢复码只剩 ${remaining.remaining} 个。用完之后,一旦验证器丢失就只能联系客服 —— 建议现在重新生成一批。`
                : `备用恢复码还剩 ${remaining.remaining} 个。`}
            />
          )}
          {pwInput('tfa-pw')}
          {secondFactorInput('tfa-off')}
          <Alert msg={msg} />
          <div className="flex gap-2">
            <button className="au-ghost h-11 flex-1" onClick={disable} disabled={busy || !pw}>
              {busy ? '处理中…' : '关闭两步验证'}
            </button>
            <button className="au-btn h-11 flex-1" onClick={regenerate} disabled={busy || !pw}>
              重新生成恢复码
            </button>
          </div>
        </div>
      ) : setupData ? (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed" style={SUB}>
            用身份验证器 App（如 Google Authenticator）扫描二维码，再输入生成的 6 位动态码。
          </p>
          <div className="mx-auto w-fit rounded-2xl bg-white p-2.5">
            <QRCodeSVG value={setupData.otpauthUrl} size={156} bgColor="#ffffff" fgColor="#111111" />
          </div>
          <div>
            <Label>或手动输入密钥</Label>
            <div className="flex gap-2">
              <code className="au-input break-all font-mono text-xs">{setupData.secret}</code>
              <button type="button" className="au-ghost shrink-0" onClick={() => copy(setupData.secret)}>复制</button>
            </div>
          </div>
          {codeInput('tfa-on', '输入验证码')}
          {pwInput('tfa-on-pw')}
          <Alert msg={msg} />
          <button className="au-btn h-11 w-full" onClick={enable} disabled={busy || token.length !== 6 || !pw}>
            {busy ? '验证中…' : '确认开启'}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed" style={SUB}>两步验证未开启。开启后每次登录需输入身份验证器生成的动态验证码,并会给你一批备用恢复码 —— 验证器丢失时用它登录。</p>
          <Alert msg={msg} />
          <button className="au-btn h-11 w-full" onClick={startSetup} disabled={busy}>
            {busy ? '处理中…' : '开启两步验证'}
          </button>
        </div>
      )}
    </Modal>
  );
}

/* ---------------- 登录与设备(上:在线会话 / 下:登录历史)---------------- */
// 「登录与设备」的**内容**(2026-09-23 从弹层里抽出来,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 14 条)。
// 两个消费方、一份实现:手机从安全中心那一行打开 `SessionsModal`,弹层里就是它(默认形态,逐字节是原来那段);
// 电脑端直接铺在安全中心页面上(`variant="pc"`,原型的两张卡:登录与设备 · 登录历史表)。
// 取数、下线、「退出其他所有设备」只有这一份 —— 各写一份的形态是「手机能踢下线、电脑踢了没反应」。
/** 电脑端原型「登录与设备」每行前那个 emoji:手机 📱 · Windows / Linux 台式 🖥️ · 其余(macOS 等)💻。只看设备标签,不改任何口径。 */
function pcDeviceEmoji(label: string): string {
  if (/iOS|iPhone|iPad|Android/i.test(label)) return '📱';
  if (/Windows|Linux/i.test(label)) return '🖥️';
  return '💻';
}

function SessionsPanel({ onChanged, variant }: { onChanged: () => void; variant?: 'pc' }) {
  const t = useSiteTime();

  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [events, setEvents] = useState<LoginEventRow[] | null>(null);
  const [mobileTab, setMobileTab] = useState<'now' | 'log'>('now');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    // 两条数据源并行取。**历史失败不能拖垮会话那段** —— 玩家开这个弹层
    // 最常见的目的是"把别的设备踢下线",那件事不能因为历史查不出来就做不了。
    const [s, e] = await Promise.all([
      fetch('/api/account/sessions').then((r) => r.json()).catch(() => null),
      fetch('/api/account/login-events').then((r) => r.json()).catch(() => null),
    ]);
    if (s?.ok) setSessions(s.data.sessions);
    setEvents(e?.ok ? e.data.events : []);
  }, []);
  useEffect(() => {
    if (variant !== 'pc') { load(); return; }
    // 电脑端那一份在手机上也挂着(只是 `hidden`),手机不该为它白发两次请求:
    // 只在屏宽 ≥1024 时取;窗口从窄拉宽时补取一次。这只决定「要不要取」,渲染仍是 CSS 显隐。
    const mq = window.matchMedia('(min-width: 1024px)');
    if (mq.matches) { load(); return; }
    const onChange = () => { if (mq.matches) { mq.removeEventListener('change', onChange); load(); } };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [load, variant]);

  // 两种形态走同一个提交函数,但**参数是显式的判别联合**(`{id}` 或 `{all:true}`),
  // 不靠「id 传没传」推断 —— 少传一个字段就从「踢一条」变成「踢全部」的写法太危险。
  async function submitRevoke(body: { id: string } | { all: true }, busyKey: string) {
    setBusyId(busyKey);
    try {
      await fetch('/api/account/sessions/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      await load();
      onChanged();
    } finally {
      setBusyId(null);
    }
  }
  const revoke = (id: string) => submitRevoke({ id }, id);

  if (variant === 'pc') {
    const others = sessions?.filter((x) => !x.current).length ?? 0;
    return (
      <>
        <div className="pc-ac-card">
          <h3>登录与设备 <small>在线设备可下线;登录历史可核对是不是本人</small></h3>
          {sessions === null ? (
            <div className="space-y-2">
              <div className="au-skel h-14 rounded-2xl" />
              <div className="au-skel h-14 rounded-2xl" />
            </div>
          ) : sessions.length === 0 ? (
            <p className="pc-ac-empty2">暂无活跃会话。</p>
          ) : (
            <div className="pc-ac-stack" style={{ gap: 8 }}>
              {sessions.map((s) => (
                <div key={s.id} className="pc-ac-sess">
                  <span className="pc-ac-dev" aria-hidden>{pcDeviceEmoji(s.deviceLabel)}</span>
                  <div className="min-w-0">
                    <b>{s.deviceLabel}{s.current && <span className="pc-ac-me">本机</span>}</b>
                    <small>{s.ipMasked ?? '—'} · {t.dateTime(s.createdAt)}</small>
                  </div>
                  {!s.current && (
                    <button type="button" className="pc-ac-ghostbtn" onClick={() => revoke(s.id)} disabled={busyId === s.id}>
                      {busyId === s.id ? '注销中…' : '注销'}
                    </button>
                  )}
                </div>
              ))}
              {/* 只在真的有别的设备时出现(与手机同一条口径:只剩本机时它是一个点了没反应的按钮) */}
              {others > 0 && (
                <div>
                  <button type="button" className="pc-ac-ghostbtn pc-ac-danger" onClick={() => submitRevoke({ all: true }, '__all__')} disabled={busyId === '__all__'}>
                    {busyId === '__all__' ? '注销中…' : '退出其他所有设备'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="pc-ac-card">
          <h3>登录历史 <small>最近 20 次登录。发现不是自己的,请立刻修改密码并联系客服。</small></h3>
          {events === null ? (
            <div className="space-y-2">
              <div className="au-skel h-10 rounded-xl" />
              <div className="au-skel h-10 rounded-xl" />
            </div>
          ) : events.length === 0 ? (
            <p className="pc-ac-empty2">还没有登录记录。下次登录起会记在这里。</p>
          ) : (
            // 接口按设计不给玩家 IP(`api/account/login-events`),所以原型「地点 / IP」这一列只写地点。
            // 这里记的都是**成功**登录(`recordLogin` 在建会话之后才写),「结果」列因此只有「成功」一种。
            <table className="pc-ac-tbl">
              <thead><tr><th>时间</th><th>设备</th><th>地点</th><th>结果</th></tr></thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id}>
                    <td className="pc-ac-mut">{t.dateTime(e.at)}</td>
                    <td>{e.deviceLabel}{e.newDevice && <> <span className="pc-ac-st pc-ac-bad" style={{ padding: '1px 6px' }}>新设备</span></>}</td>
                    <td>{e.countryName ?? '未知地点'}{e.newCountry && <> <span className="pc-ac-st pc-ac-bad" style={{ padding: '1px 6px' }}>新地点</span></>}</td>
                    <td><span className="pc-ac-st pc-ac-ok">{e.notified ? '成功 · 已提醒' : '成功'}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </>
    );
  }

  return (
    <div className="max-h-[65vh] space-y-5 overflow-y-auto">
      <div className="nfgg-device-tabs lg:hidden" role="tablist" aria-label="登录与设备">
        <button type="button" role="tab" aria-selected={mobileTab === 'now'} onClick={() => setMobileTab('now')}>当前在线</button>
        <button type="button" role="tab" aria-selected={mobileTab === 'log'} onClick={() => setMobileTab('log')}>登录记录</button>
      </div>
      {/* ── 上段:当前在线(可下线)── */}
      <section className={mobileTab === 'now' ? '' : 'hidden lg:block'}>
        {/* 「退出其他所有设备」(2026-08-30)。放在这一段的标题行右侧 ——
            玩家开这个弹层最常见的目的就是把别的设备踢下线,而在此之前只能一条一条点。
            **只在真的有别的设备时出现**:只剩本机时它是一个点了没反应的按钮。 */}
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-xs font-semibold" style={SUB}>当前在线</h3>
          {(sessions?.filter((x) => !x.current).length ?? 0) > 0 && (
            <button
              className="au-ghost au-btn-sm shrink-0"
              onClick={() => submitRevoke({ all: true }, '__all__')}
              disabled={busyId === '__all__'}
            >
              {busyId === '__all__' ? '注销中…' : '退出其他所有设备'}
            </button>
          )}
        </div>
        {sessions === null ? (
          <div className="space-y-2">
            <div className="au-skel h-16 rounded-2xl" />
            <div className="au-skel h-16 rounded-2xl" />
          </div>
        ) : sessions.length === 0 ? (
          <p className="py-6 text-center text-sm" style={SUB}>暂无活跃会话。</p>
        ) : (
          <div className="space-y-2.5">
            {sessions.map((s) => (
              <div key={s.id} className="glass-thin rounded-2xl p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold" style={INK}>{s.deviceLabel}</p>
                    <p className="mt-1 font-mono text-xs tabular-nums" style={SUB}>
                      {s.ipMasked ?? '—'} · {t.dateTime(s.createdAt)}
                    </p>
                  </div>
                  {s.current
                    ? <Pill tone="ok">本机</Pill>
                    : (
                      <button className="au-ghost au-btn-sm shrink-0" onClick={() => revoke(s.id)} disabled={busyId === s.id}>
                        {busyId === s.id ? '注销中…' : '注销'}
                      </button>
                    )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── 下段:登录历史(只读)──
          **这一段不是装饰。** 玩家收到一条「有人在俄罗斯登录了」之后,
          第一反应是「让我看看还有什么」—— 查不到的话,提醒只制造焦虑,
          不提供任何行动依据。所以它与提醒同批交付。 */}
      <section className={mobileTab === 'log' ? '' : 'hidden lg:block'}>
        <h3 className="mb-2 text-xs font-semibold" style={SUB}>登录历史</h3>
        <p className="mb-2.5 text-xs leading-relaxed" style={SUB}>
          最近 20 次登录。发现不是自己的,请立刻修改密码并联系客服。
        </p>
        {events === null ? (
          <div className="space-y-2">
            <div className="au-skel h-14 rounded-2xl" />
            <div className="au-skel h-14 rounded-2xl" />
          </div>
        ) : events.length === 0 ? (
          <p className="py-6 text-center text-sm" style={SUB}>
            还没有登录记录。下次登录起会记在这里。
          </p>
        ) : (
          <div className="space-y-2.5">
            {events.map((e) => (
              <div key={e.id} className="glass-thin rounded-2xl p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold" style={INK}>
                      {e.deviceLabel} · {e.countryName ?? '未知地点'}
                    </p>
                    <p className="mt-1 font-mono text-xs tabular-nums" style={SUB}>
                      {t.dateTime(e.at)}<span style={{ opacity: 0.55 }}> · 你的本地时间 {deviceLocalHint(e.at)}</span>
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1.5">
                    {e.newDevice && <Pill tone="muted">新设备</Pill>}
                    {e.newCountry && <Pill tone="muted">新地点</Pill>}
                    {e.notified && <Pill tone="ok">已提醒</Pill>}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function SessionsModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  return (
    <Modal open onClose={onClose} title="登录与设备" sheet maxWidth="max-w-lg">
      <SessionsPanel onChanged={onChanged} />
    </Modal>
  );
}

/* ---------------- 绑定 / 更换邮箱 ---------------- */
function EmailModal({ state, onClose, onSaved }: { state: EmailState; onClose: () => void; onSaved: () => void }) {
  // 两段式(2026-08-30 用户拍板「新旧都验」):
  //   首绑  → step 'fill'(填地址发码)→ 'code'(输码)
  //   换绑  → step 'prove'(证明本人)→ 'code'
  // ⚠️ 只验新邮箱是**挡不住会话被盗者的**:他填自己的邮箱、收自己的码,照样换成功。
  type Step = 'fill' | 'prove' | 'code';
  const [step, setStep] = useState<Step>(state.verified ? 'prove' : 'fill');
  const [email, setEmail] = useState('');
  // 第一步用哪条凭证。三条等价:旧邮箱码 / 动态码 / 支付密码 —— 与找回密码同一组。
  const [kind, setKind] = useState<'emailCode' | 'totp' | 'paymentPin'>(
    state.mailReady ? 'emailCode' : (state.totpEnabled ? 'totp' : 'paymentPin'),
  );
  const [proof, setProof] = useState('');
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function post(body: object) {
    setMsg(null); setLoading(true);
    try {
      const j = await fetch('/api/account/email', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      }).then((r) => r.json());
      if (!j.ok) { setMsg('❌ ' + (j.error || '操作失败')); return null; }
      return j.data as Record<string, unknown>;
    } finally { setLoading(false); }
  }

  // 本站没开通邮件 = 这条路整个不可用(2026-08-30)。不再留「能保存但永远验证不了」
  // 那个中间态 —— 它会让玩家以为自己已经有退路了。
  if (!state.mailReady) {
    return (
      <Modal open title="邮箱" onClose={onClose}>
        <div className="space-y-3 text-xs leading-relaxed" style={SUB}>
          <Alert variant="info" msg="本站尚未开通邮箱找回。绑定了也发不出验证信,所以这里暂时不开放。" />
          <p>
            你仍然可以用另外两种方式保证忘记密码时找得回来:
            <br />· 两步验证:{state.totpEnabled ? '已开启' : '未开启'}
            <br />· 支付密码:{state.paymentPinSet ? '已设置' : '未设置'}
          </p>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open title={state.verified ? '更换邮箱' : '绑定邮箱'} onClose={onClose}>
      <div className="space-y-4">
        <div className="text-xs leading-relaxed" style={SUB}>
          当前:<span className="font-mono" style={INK}>{state.email ?? '未绑定'}</span>
          {state.pendingEmail && <> · 正在验证 <span className="font-mono" style={INK}>{state.pendingEmail}</span></>}
        </div>

        {/* ── 第一步:证明本人(只有换绑才有)── */}
        {step === 'prove' && (
          <div className="space-y-3">
            <Alert variant="info" msg="更换邮箱会让旧邮箱不再能找回密码,所以要先确认是你本人。旧邮箱在验证完成之前一直有效。" />
            <div>
              <Label htmlFor="pv-kind">用哪种方式验证</Label>
              <select id="pv-kind" className="au-input" value={kind}
                onChange={(e) => { setKind(e.target.value as typeof kind); setProof(''); setMsg(null); }}>
                <option value="emailCode">旧邮箱验证码</option>
                {state.totpEnabled && <option value="totp">两步验证动态码</option>}
                {state.paymentPinSet && <option value="paymentPin">支付密码</option>}
              </select>
            </div>
            {kind === 'emailCode' && (
              <button type="button" className="au-ghost w-full" disabled={loading}
                onClick={async () => { const d = await post({ action: 'sendIdentityCode' }); if (d) setMsg(`✅ 验证码已发到 ${d.masked}`); }}>
                给旧邮箱发验证码
              </button>
            )}
            <div>
              <Label htmlFor="pv-code">{kind === 'paymentPin' ? '支付密码' : '验证码'}</Label>
              <input id="pv-code" className="au-input font-mono tracking-[0.3em]"
                type={kind === 'paymentPin' ? 'password' : 'text'} inputMode="numeric" maxLength={8}
                value={proof} onChange={(e) => setProof(e.target.value.replace(/\D/g, ''))} />
            </div>
            <div>
              <Label htmlFor="pv-email">更换为新邮箱</Label>
              <input id="pv-email" className="au-input" type="email" autoComplete="email"
                placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <Alert msg={msg} />
            <button className="au-btn w-full" disabled={loading || !proof || !email}
              onClick={async () => {
                const d = await post({ action: 'proveIdentity', kind, code: proof, email });
                if (d) { setStep('code'); setMsg(`✅ 验证码已发到 ${d.masked}`); }
              }}>
              {loading ? '提交中…' : '验证身份并发送新邮箱验证码'}
            </button>
          </div>
        )}

        {/* ── 首绑:直接填地址 ── */}
        {step === 'fill' && (
          <div className="space-y-3">
            <div>
              <Label htmlFor="bd-email">绑定邮箱</Label>
              <input id="bd-email" className="au-input" type="email" autoComplete="email"
                placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <Alert msg={msg} />
            <button className="au-btn w-full" disabled={loading || !email}
              onClick={async () => {
                const d = await post({ action: 'sendBindCode', email });
                if (d) { setStep('code'); setMsg(`✅ 验证码已发到 ${d.masked}`); }
              }}>
              {loading ? '发送中…' : '发送验证码'}
            </button>
          </div>
        )}

        {/* ── 第二步:输新邮箱收到的码 ── */}
        {step === 'code' && (
          <div className="space-y-3">
            <div>
              <Label htmlFor="bd-code">新邮箱收到的 6 位验证码</Label>
              <input id="bd-code" className="au-input font-mono tracking-[0.4em]" inputMode="numeric" maxLength={6}
                value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            </div>
            <Alert msg={msg} />
            <button className="au-btn w-full" disabled={loading || code.length !== 6}
              onClick={async () => { const d = await post({ action: 'confirm', code }); if (d) onSaved(); }}>
              {loading ? '验证中…' : '完成绑定'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
