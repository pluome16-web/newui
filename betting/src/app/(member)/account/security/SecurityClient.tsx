'use client';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Modal } from '@/components/ui/Modal';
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
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import {
  SECURITY_TEXT, REVOKE_ALL_KEY, copiedMsg, createDevicesFlow, createEmailFlow, createOverviewFlow, createPasswordFlow,
  createPinFlow, createTwoFactorFlow, enableReady, mailRow, otherSessions, passwordReady, pinReady, proofKinds,
  remainingText, securityFetch, securityNudge, type EmailInfo, type FlowMsg, type ProofKind,
} from '@/lib/accountSecurityFlow';

// 流程(校验、提交锁、提示语、关掉即清空)在 `lib/accountSecurityFlow.ts`,与 /v2 安全中心共用;这个文件只管旧站的外观。

const SUB = { color: 'var(--au-sub)' };
const INK = { color: 'var(--au-ink)' };

type Which = 'password' | 'pin' | '2fa' | 'devices' | 'email';

/** 流程给的提示 → 旧站 `Alert`:成败靠开头那个符号认。 */
const alertMsg = (m: FlowMsg | null) => m && ({ ok: '✅ ', bad: '❌ ', plain: '' }[m.tone] + m.text);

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
  const [{ profile, mail, sessionCount, failed }, overview] = useSecurityFlow((on) => createOverviewFlow(securityFetch, true, on));
  const [open, setOpen] = useState<Which | null>(null);
  // 从头像菜单「修改密码」进来(`?open=password`):挂载后弹出「修改登录密码」。
  // **初值仍是 null、在 effect 里打开** —— 首渲染两边一致,不触发水合重画;弹出后把地址里那个参数去掉,
  // 否则关掉弹层再刷新一次,它又会自己弹出来。
  useEffect(() => {
    if (!openOnLoad) return;
    setOpen(openOnLoad);
    window.history.replaceState(null, '', window.location.pathname);
  }, [openOnLoad]);
  const load = overview.load;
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

  const { nudge, text: nudgeText } = securityNudge(profile, mail);
  const mr = mailRow(mail);

  // ── 电脑端(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 14 条)──────────────────────────────
  // 原型:4 行设置(状态标签 + 右侧按钮)+ 「登录与设备」面板直接铺在页面上 + 登录历史表。
  // 按钮打开的仍是下面那几个弹层(同一份实现);「登录与设备」不再是一行入口,而是 `SessionsPanel` 的电脑端形态 ——
  // 手机仍从那一行打开弹层,弹层里渲染的是**同一个** `SessionsPanel`。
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
                {mr.desc}
                {mail?.email ? ` · 当前: ${mail.email}` : ''}
              </small>
            </div>
            <span className={`pc-ac-st pc-ac-${mr.tone}`}>{mr.status}</span>
            <button type="button" className="pc-ac-ghostbtn" disabled={!mail} onClick={() => setOpen('email')}>{mr.action}</button>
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
        desc={mr.desc}
        status={
          !mail ? <span className="text-xs" style={SUB}>—</span>
            : <Pill tone={mr.tone === 'ok' ? 'ok' : 'muted'}>{mr.status}</Pill>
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
  const [s, flow] = useSecurityFlow((on) => createPasswordFlow(securityFetch, on));

  return (
    <Modal open onClose={onClose} title="修改登录密码" sheet maxWidth="max-w-md">
      <div className="space-y-4">
        <div>
          <Label htmlFor="pw-cur">当前密码</Label>
          <input id="pw-cur" className="au-input" type="password" autoComplete="current-password" value={s.current} onChange={(e) => flow.set({ current: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="pw-new">新密码(至少 8 位)</Label>
          <input id="pw-new" className="au-input" type="password" autoComplete="new-password" value={s.next} onChange={(e) => flow.set({ next: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="pw-cfm">确认新密码</Label>
          <input id="pw-cfm" className="au-input" type="password" autoComplete="new-password" value={s.confirm} onChange={(e) => flow.set({ confirm: e.target.value })} />
        </div>
        <Alert msg={alertMsg(s.msg)} />
        <button className="au-btn h-11 w-full" onClick={() => flow.save(onClose)} disabled={s.busy || !passwordReady(s)}>
          {s.busy ? '处理中…' : '保存'}
        </button>
        <Alert variant="info" msg={SECURITY_TEXT.passwordAfter} />
      </div>
    </Modal>
  );
}

/* ---------------- 支付密码 ---------------- */
function PaymentPasswordModal({ hasPin, onClose, onSaved }: { hasPin: boolean; onClose: () => void; onSaved: () => void }) {
  const [s, flow] = useSecurityFlow((on) => createPinFlow(securityFetch, on));

  return (
    <Modal open onClose={onClose} title={hasPin ? '修改支付密码' : '设置支付密码'} sheet maxWidth="max-w-md">
      <div className="space-y-4">
        <p className="text-sm leading-relaxed" style={SUB}>{SECURITY_TEXT.pinIntro}</p>
        <div>
          <Label htmlFor="pin-login">登录密码</Label>
          <input id="pin-login" className="au-input" type="password" autoComplete="current-password" value={s.loginPassword} onChange={(e) => flow.set({ loginPassword: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="pin-new">6 位支付密码</Label>
          <PinInput id="pin-new" value={s.newPin} onChange={(newPin) => flow.set({ newPin })} />
        </div>
        <Alert msg={alertMsg(s.msg)} />
        <button className="au-btn h-11 w-full" onClick={() => flow.save(onSaved)} disabled={s.busy || !pinReady(s)}>
          {s.busy ? '保存中…' : '保存'}
        </button>
        <Alert variant="info" msg={SECURITY_TEXT.pinAfter} />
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
  const [s, flow] = useSecurityFlow((on) => createTwoFactorFlow(securityFetch, on));
  // 新发的恢复码。**只在这一次拿得到**,所以必须让玩家确认保存过才让他关掉(开启成功不立刻 `onSaved`:那会关掉弹层)。
  const [codes, setCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => { if (enabled) flow.loadRemaining(); }, [enabled, flow]);

  async function copy(text: string) {
    flow.set({ msg: copiedMsg(await copyText(text)) });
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
        value={s.token}
        onChange={(e) => flow.setToken(e.target.value)}
      />
    </div>
  );

  const pwInput = (id: string) => (
    <div>
      <Label htmlFor={id}>登录密码</Label>
      <input id={id} className="au-input" type="password" autoComplete="current-password"
        placeholder="确认是你本人在操作" value={s.pw} onChange={(e) => flow.set({ pw: e.target.value })} />
    </div>
  );

  /** 第二凭证的输入区 + 「改用备用恢复码」切换。 */
  const secondFactorInput = (idBase: string) => (
    <div className="space-y-2">
      {s.useRecovery ? (
        <div>
          <Label htmlFor={`${idBase}-rc`}>备用恢复码</Label>
          <input id={`${idBase}-rc`} className="au-input font-mono tracking-[0.2em]" maxLength={16}
            placeholder="开启时保存的那 10 位" value={s.recovery}
            onChange={(e) => flow.setRecovery(e.target.value)} />
        </div>
      ) : codeInput(idBase, '验证器动态码')}
      <button type="button" className="text-xs underline" style={SUB}
        onClick={flow.switchSecond}>
        {s.useRecovery ? '改用验证器动态码' : '验证器不在手边?改用备用恢复码'}
      </button>
    </div>
  );

  // ── 恢复码展示。**这是唯一一次能看到明文的机会** ────────────────────────
  if (codes) {
    return (
      <Modal open onClose={() => { if (saved) { onSaved(); } }} title="备用恢复码" sheet maxWidth="max-w-md">
        <div className="space-y-4">
          <Alert variant="info" msg={SECURITY_TEXT.codesOnce} />
          <div className="grid grid-cols-2 gap-2">
            {codes.map((c) => (
              <code key={c} className="au-input text-center font-mono tracking-[0.15em]">{c}</code>
            ))}
          </div>
          <button type="button" className="au-ghost w-full" onClick={() => copy(codes.join('\n'))}>全部复制</button>
          <Alert msg={alertMsg(s.msg)} />
          <label className="flex items-center gap-2 text-xs" style={SUB}>
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
            {SECURITY_TEXT.codesSaved}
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
            <span style={SUB}>{SECURITY_TEXT.tfaOn}</span>
          </p>
          {s.remaining && <Alert variant={s.remaining.low ? 'error' : 'info'} msg={remainingText(s.remaining)} />}
          {pwInput('tfa-pw')}
          {secondFactorInput('tfa-off')}
          <Alert msg={alertMsg(s.msg)} />
          <div className="flex gap-2">
            <button className="au-ghost h-11 flex-1" onClick={() => flow.disable(onSaved)} disabled={s.busy || !s.pw}>
              {s.busy ? '处理中…' : '关闭两步验证'}
            </button>
            <button className="au-btn h-11 flex-1" onClick={() => flow.regenerate(setCodes)} disabled={s.busy || !s.pw}>
              重新生成恢复码
            </button>
          </div>
        </div>
      ) : s.setup ? (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed" style={SUB}>
            {SECURITY_TEXT.tfaScan}
          </p>
          <div className="mx-auto w-fit rounded-2xl bg-white p-2.5">
            <QRCodeSVG value={s.setup.otpauthUrl} size={156} bgColor="#ffffff" fgColor="#111111" />
          </div>
          <div>
            <Label>或手动输入密钥</Label>
            <div className="flex gap-2">
              <code className="au-input break-all font-mono text-xs">{s.setup.secret}</code>
              <button type="button" className="au-ghost shrink-0" onClick={() => copy(s.setup!.secret)}>复制</button>
            </div>
          </div>
          {codeInput('tfa-on', '输入验证码')}
          {pwInput('tfa-on-pw')}
          <Alert msg={alertMsg(s.msg)} />
          <button className="au-btn h-11 w-full" onClick={() => flow.enable(setCodes)} disabled={s.busy || !enableReady(s)}>
            {s.busy ? '验证中…' : '确认开启'}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed" style={SUB}>{SECURITY_TEXT.tfaOff}</p>
          <Alert msg={alertMsg(s.msg)} />
          <button className="au-btn h-11 w-full" onClick={flow.startSetup} disabled={s.busy}>
            {s.busy ? '处理中…' : '开启两步验证'}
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

  const [{ sessions, events, busyId }, flow] = useSecurityFlow((on) => createDevicesFlow(securityFetch, on));
  const [mobileTab, setMobileTab] = useState<'now' | 'log'>('now');
  const load = flow.load;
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

  const revoke = (id: string) => flow.revoke({ id }, onChanged);

  if (variant === 'pc') {
    const others = otherSessions(sessions);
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
                  <button type="button" className="pc-ac-ghostbtn pc-ac-danger" onClick={() => flow.revoke({ all: true }, onChanged)} disabled={busyId === REVOKE_ALL_KEY}>
                    {busyId === REVOKE_ALL_KEY ? '注销中…' : '退出其他所有设备'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="pc-ac-card">
          <h3>登录历史 <small>{SECURITY_TEXT.eventsHint}</small></h3>
          {events === null ? (
            <div className="space-y-2">
              <div className="au-skel h-10 rounded-xl" />
              <div className="au-skel h-10 rounded-xl" />
            </div>
          ) : events.length === 0 ? (
            <p className="pc-ac-empty2">{SECURITY_TEXT.eventsEmpty}</p>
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
          {otherSessions(sessions) > 0 && (
            <button
              className="au-ghost au-btn-sm shrink-0"
              onClick={() => flow.revoke({ all: true }, onChanged)}
              disabled={busyId === REVOKE_ALL_KEY}
            >
              {busyId === REVOKE_ALL_KEY ? '注销中…' : '退出其他所有设备'}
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
          {SECURITY_TEXT.eventsHint}
        </p>
        {events === null ? (
          <div className="space-y-2">
            <div className="au-skel h-14 rounded-2xl" />
            <div className="au-skel h-14 rounded-2xl" />
          </div>
        ) : events.length === 0 ? (
          <p className="py-6 text-center text-sm" style={SUB}>
            {SECURITY_TEXT.eventsEmpty}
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
function EmailModal({ state, onClose, onSaved }: { state: EmailInfo; onClose: () => void; onSaved: () => void }) {
  const [s, flow] = useSecurityFlow((on) => createEmailFlow(state, securityFetch, on));
  const { step, kind, busy: loading } = s;

  // 本站没开通邮件 = 这条路整个不可用(2026-08-30)。不再留「能保存但永远验证不了」
  // 那个中间态 —— 它会让玩家以为自己已经有退路了。
  if (!state.mailReady) {
    return (
      <Modal open title="邮箱" onClose={onClose}>
        <div className="space-y-3 text-xs leading-relaxed" style={SUB}>
          <Alert variant="info" msg={SECURITY_TEXT.mailClosed} />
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
            <Alert variant="info" msg={SECURITY_TEXT.mailChange} />
            <div>
              <Label htmlFor="pv-kind">用哪种方式验证</Label>
              <select id="pv-kind" className="au-input" value={kind}
                onChange={(e) => flow.setKind(e.target.value as ProofKind)}>
                {proofKinds(state).map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}
              </select>
            </div>
            {kind === 'emailCode' && (
              <button type="button" className="au-ghost w-full" disabled={loading}
                onClick={flow.sendIdentityCode}>
                给旧邮箱发验证码
              </button>
            )}
            <div>
              <Label htmlFor="pv-code">{kind === 'paymentPin' ? '支付密码' : '验证码'}</Label>
              <input id="pv-code" className="au-input font-mono tracking-[0.3em]"
                type={kind === 'paymentPin' ? 'password' : 'text'} inputMode="numeric" maxLength={8}
                value={s.proof} onChange={(e) => flow.setProof(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="pv-email">更换为新邮箱</Label>
              <input id="pv-email" className="au-input" type="email" autoComplete="email"
                placeholder="you@example.com" value={s.email} onChange={(e) => flow.set({ email: e.target.value })} />
            </div>
            <Alert msg={alertMsg(s.msg)} />
            <button className="au-btn w-full" disabled={loading || !s.proof || !s.email} onClick={flow.prove}>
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
                placeholder="you@example.com" value={s.email} onChange={(e) => flow.set({ email: e.target.value })} />
            </div>
            <Alert msg={alertMsg(s.msg)} />
            <button className="au-btn w-full" disabled={loading || !s.email} onClick={flow.sendBindCode}>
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
                value={s.code} onChange={(e) => flow.setCode(e.target.value)} />
            </div>
            <Alert msg={alertMsg(s.msg)} />
            <button className="au-btn w-full" disabled={loading || s.code.length !== 6} onClick={() => flow.confirm(onSaved)}>
              {loading ? '验证中…' : '完成绑定'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
