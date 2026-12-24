// 安全中心的**流程**:校验、提交、提示语、什么时候清空(v2-features T04)。纯逻辑:不引 React、不带 IO 之外的外观。
//
// 两个消费方、一份实现:旧站 `app/(member)/account/security/SecurityClient.tsx` 与新版 `/v2/security`
// (`components/v2/pages/security/`)。React 侧的壳是 `components/account/useSecurityFlow.ts`。改校验或话术只改这里。
//
// 承重的三条:
// · **提交锁**(`submit` / `revoke` 里的 `locked`):同一张表单上一次没回来之前,再点直接丢掉。按钮的 disabled 要等
//   React 渲染完才生效,同一刻连点两下挡不住 —— 重复开启两步验证会把刚发的恢复码整批作废。
// · **关掉即清空**(`clear`):密码、动态码、密钥、恢复码只在内存里;弹层卸载时清掉,在途的响应回来也不再写回状态。
// · **不自动重试**。失败显示接口原话,已填的内容留着。

import { recoveryNudge, recoveryNudgeText } from './recoveryPathSpec';

// ── 请求 ────────────────────────────────────────────────────────────────

export type SecurityError = { ok: false; error?: string; status?: number };
export type SecurityReply<T> = { ok: true; data: T } | SecurityError;
/** `name` 是 `/api/account/` 之后那一段。两套外观各给一个:旧站 `securityFetch`,新版走 `lib/v2/api.ts`。 */
export type SecuritySend = <T>(method: 'GET' | 'POST', name: string, body?: object) => Promise<SecurityReply<T>>;

/** 旧站的请求:断网 / 响应不是 JSON 时**抛错**(旧站一直如此,页面上没有提示)。 */
export const securityFetch: SecuritySend = async (method, name, body) => {
  const url = `/api/account/${name}`;
  const res = await (method === 'GET' ? fetch(url) : fetch(url, {
    method: 'POST',
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }));
  return res.json();
};

/**
 * 给请求加一层「登录没了就走」。401 有两种意思:读接口的 401 = 没登录;提交的 401 多半是「密码错误」——
 * 所以提交收到 401 时再问一次资料接口,它也 401 才算会话没了(这台设备被别处踢下线)。
 */
export function withSessionCheck(send: SecuritySend, onGone: () => void): SecuritySend {
  return async (method, name, body) => {
    const r = await send<never>(method, name, body);
    if (r.ok || r.status !== 401) return r;
    const me = method === 'GET' ? r : await send<unknown>('GET', 'profile');
    if (!me.ok && me.status === 401) onGone();
    return r;
  };
}

// ── 表单底座 ────────────────────────────────────────────────────────────

export type FlowMsg = { tone: 'ok' | 'bad' | 'plain'; text: string };
type Base = { msg: FlowMsg | null; busy: boolean };
const IDLE: Base = { msg: null, busy: false };
const bad = (text: string): FlowMsg => ({ tone: 'bad', text });
const good = (text: string): FlowMsg => ({ tone: 'ok', text });

function createForm<S extends Base>(initial: S, onChange: (s: S) => void) {
  let state = initial;
  let round = 0;
  let locked = false;
  const set = (patch: Partial<S>) => { state = { ...state, ...patch }; onChange(state); };
  return {
    get: () => state,
    set,
    /** 提交一次。上一次没回来就什么都不做。`apply` 只在表单还开着时写状态。 */
    async submit(work: (apply: (patch: Partial<S>) => void) => Promise<void>): Promise<void> {
      if (locked) return;
      locked = true;
      const mine = round;
      const apply = (patch: Partial<S>) => { if (mine === round) set(patch); };
      apply({ msg: null, busy: true } as Partial<S>);
      try {
        await work(apply);
      } finally {
        locked = false;
        apply({ busy: false } as Partial<S>);
      }
    },
    /** 在途的读请求用:关掉之后回来的不写状态。 */
    guard() { const mine = round; return () => mine === round; },
    clear() { round += 1; state = initial; onChange(state); },
  };
}

// ── 改登录密码 ──────────────────────────────────────────────────────────

export type PasswordState = Base & { current: string; next: string; confirm: string };
export function createPasswordFlow(send: SecuritySend, onChange: (s: PasswordState) => void) {
  const f = createForm<PasswordState>({ ...IDLE, current: '', next: '', confirm: '' }, onChange);
  return {
    ...f,
    async save(onDone: () => void): Promise<void> {
      const { current, next, confirm } = f.get();
      if (next.length < 8) { f.set({ msg: bad('新密码至少 8 位') }); return; }
      if (next !== confirm) { f.set({ msg: bad('两次密码不一致') }); return; }
      await f.submit(async (apply) => {
        const r = await send('POST', 'password', { current, next });
        if (!r.ok) { apply({ msg: bad(r.error || '修改失败') }); return; }
        onDone();
      });
    },
  };
}
export const passwordReady = (s: PasswordState): boolean => Boolean(s.current && s.next && s.confirm);

// ── 设 / 改支付密码 ─────────────────────────────────────────────────────

export type PinState = Base & { loginPassword: string; newPin: string };
export function createPinFlow(send: SecuritySend, onChange: (s: PinState) => void) {
  const f = createForm<PinState>({ ...IDLE, loginPassword: '', newPin: '' }, onChange);
  return {
    ...f,
    async save(onDone: () => void): Promise<void> {
      const { loginPassword, newPin } = f.get();
      if (newPin.length !== 6) { f.set({ msg: bad('支付密码必须为 6 位数字') }); return; }
      await f.submit(async (apply) => {
        const r = await send('POST', 'payment-password', { loginPassword, newPin });
        if (!r.ok) { apply({ msg: bad(r.error || '设置失败') }); return; }
        onDone();
      });
    },
  };
}
export const pinReady = (s: PinState): boolean => Boolean(s.loginPassword) && s.newPin.length === 6;

// ── 两步验证 ────────────────────────────────────────────────────────────

export type TwoFactorState = Base & {
  setup: { secret: string; otpauthUrl: string } | null;
  token: string;
  pw: string;
  /** 第二凭证用备用恢复码。**显式切换,不靠输入形状猜**。 */
  useRecovery: boolean;
  recovery: string;
  remaining: { remaining: number; low: boolean } | null;
};
/** 新发的恢复码只在 `onCodes` 里给这一次,不进表单状态。 */
export function createTwoFactorFlow(send: SecuritySend, onChange: (s: TwoFactorState) => void) {
  const f = createForm<TwoFactorState>({ ...IDLE, setup: null, token: '', pw: '', useRecovery: false, recovery: '', remaining: null }, onChange);
  const second = () => { const s = f.get(); return s.useRecovery ? { recoveryCode: s.recovery } : { token: s.token }; };
  type Codes = { recoveryCodes: string[] };
  return {
    ...f,
    setToken: (v: string) => f.set({ token: v.replace(/\D/g, '') }),
    setRecovery: (v: string) => f.set({ recovery: v.toUpperCase() }),
    switchSecond: () => f.set({ useRecovery: !f.get().useRecovery, msg: null }),
    /** 恢复码剩几个。取不到不影响关闭两步验证。 */
    async loadRemaining(): Promise<void> {
      const live = f.guard();
      const r = await send<{ remaining: number; low: boolean }>('GET', '2fa/recovery-codes').catch(() => null);
      if (r?.ok && live()) f.set({ remaining: { remaining: r.data.remaining, low: r.data.low } });
    },
    startSetup: () => f.submit(async (apply) => {
      const r = await send<{ secret: string; otpauthUrl: string }>('POST', '2fa/setup');
      if (!r.ok) { apply({ msg: bad(r.error || '初始化失败') }); return; }
      apply({ setup: r.data });
    }),
    enable: (onCodes: (codes: string[]) => void) => f.submit(async (apply) => {
      const { token, pw } = f.get();
      const r = await send<Codes>('POST', '2fa/enable', { token, loginPassword: pw });
      if (!r.ok) { apply({ msg: bad(r.error || '验证码错误') }); return; }
      onCodes(r.data.recoveryCodes);
    }),
    disable: (onDone: () => void) => f.submit(async (apply) => {
      const r = await send('POST', '2fa/disable', { loginPassword: f.get().pw, ...second() });
      if (!r.ok) { apply({ msg: bad(r.error || '验证码错误') }); return; }
      onDone();
    }),
    regenerate: (onCodes: (codes: string[]) => void) => f.submit(async (apply) => {
      const r = await send<Codes>('POST', '2fa/recovery-codes', { loginPassword: f.get().pw, ...second() });
      if (!r.ok) { apply({ msg: bad(r.error || '操作失败') }); return; }
      onCodes(r.data.recoveryCodes);
    }),
  };
}
export const enableReady = (s: TwoFactorState): boolean => s.token.length === 6 && Boolean(s.pw);
export const copiedMsg = (ok: boolean): FlowMsg => (ok ? good('已复制到剪贴板') : { tone: 'plain', text: '请手动复制' });

// ── 邮箱 ────────────────────────────────────────────────────────────────

/** 邮箱区的状态。**三条自助路的状态都从这一个接口来**,前端不重算。 */
export interface EmailInfo {
  email: string | null;
  verified: boolean;
  /** 正在验证中的新地址(脱敏)。它不在 `User.email` 里 —— 验证通过才落库。 */
  pendingEmail: string | null;
  mailReady: boolean;
  totpEnabled: boolean;
  paymentPinSet: boolean;
}
export type ProofKind = 'emailCode' | 'totp' | 'paymentPin';
export type EmailFlowState = Base & { step: 'fill' | 'prove' | 'code'; email: string; kind: ProofKind; proof: string; code: string };

// 两段式(2026-08-30 用户拍板「新旧都验」):首绑 fill → code;换绑 prove(证明本人)→ code。
// ⚠️ 只验新邮箱是**挡不住会话被盗者的**:他填自己的邮箱、收自己的码,照样换成功。
export function createEmailFlow(info: EmailInfo, send: SecuritySend, onChange: (s: EmailFlowState) => void) {
  const f = createForm<EmailFlowState>({
    ...IDLE,
    step: info.verified ? 'prove' : 'fill',
    email: '',
    kind: info.mailReady ? 'emailCode' : info.totpEnabled ? 'totp' : 'paymentPin',
    proof: '',
    code: '',
  }, onChange);
  const post = (body: object, then: (d: { masked?: string }, apply: (p: Partial<EmailFlowState>) => void) => void) => f.submit(async (apply) => {
    const r = await send<{ masked?: string }>('POST', 'email', body);
    if (!r.ok) { apply({ msg: bad(r.error || '操作失败') }); return; }
    then(r.data, apply);
  });
  const sent = (masked?: string) => good(`验证码已发到 ${masked}`);
  return {
    ...f,
    setKind: (kind: ProofKind) => f.set({ kind, proof: '', msg: null }),
    setProof: (v: string) => f.set({ proof: v.replace(/\D/g, '') }),
    setCode: (v: string) => f.set({ code: v.replace(/\D/g, '') }),
    sendIdentityCode: () => post({ action: 'sendIdentityCode' }, (d, apply) => apply({ msg: sent(d.masked) })),
    prove: () => post({ action: 'proveIdentity', kind: f.get().kind, code: f.get().proof, email: f.get().email }, (d, apply) => apply({ step: 'code', msg: sent(d.masked) })),
    sendBindCode: () => post({ action: 'sendBindCode', email: f.get().email }, (d, apply) => apply({ step: 'code', msg: sent(d.masked) })),
    confirm: (onDone: () => void) => post({ action: 'confirm', code: f.get().code }, () => onDone()),
  };
}
/** 换绑第一步能用哪几种方式证明本人。 */
export function proofKinds(info: EmailInfo): Array<{ v: ProofKind; l: string }> {
  return [
    { v: 'emailCode', l: '旧邮箱验证码' },
    ...(info.totpEnabled ? [{ v: 'totp' as const, l: '两步验证动态码' }] : []),
    ...(info.paymentPinSet ? [{ v: 'paymentPin' as const, l: '支付密码' }] : []),
  ];
}

// ── 登录设备与登录记录 ──────────────────────────────────────────────────

export interface SessionRow {
  id: string;
  /** 「Chrome · macOS」这种人话。**服务端格式化**,与登录历史同一套函数 */
  deviceLabel: string;
  /** 脱敏后的 IP。玩家侧不给完整地址 */
  ipMasked: string | null;
  createdAt: string;
  current: boolean;
}
/** 登录历史。**与会话是两件事**:会话是「现在还在线、可以下线的」,历史是「发生过、删不掉的」。 */
export interface LoginEventRow {
  id: string;
  at: string;
  countryName: string | null;
  deviceLabel: string;
  newDevice: boolean;
  newCountry: boolean;
  notified: boolean;
}
/** 踢谁。**显式的判别联合**,不靠「id 传没传」推断 —— 少传一个字段就从「踢一条」变成「踢全部」的写法太危险。 */
export type RevokeTarget = { id: string } | { all: true };
export const REVOKE_ALL_KEY = '__all__';

export type DevicesState = {
  sessions: SessionRow[] | null;
  sessionsError: SecurityError | null;
  events: LoginEventRow[] | null;
  eventsError: SecurityError | null;
  busyId: string | null;
};
export function createDevicesFlow(send: SecuritySend, onChange: (s: DevicesState) => void) {
  const initial: DevicesState = { sessions: null, sessionsError: null, events: null, eventsError: null, busyId: null };
  let state = initial;
  let round = 0;
  const locked = new Set<string>();
  const set = (patch: Partial<DevicesState>) => { state = { ...state, ...patch }; onChange(state); };
  const lost = (): SecurityError => ({ ok: false });
  async function load(): Promise<void> {
    const mine = round;
    // 两条数据源并行取。**历史失败不能拖垮会话那段** —— 玩家来这里最常见的目的是「把别的设备踢下线」。
    const [s, e] = await Promise.all([
      send<{ sessions: SessionRow[] }>('GET', 'sessions').catch(lost),
      send<{ events: LoginEventRow[] }>('GET', 'login-events').catch(lost),
    ]);
    if (mine !== round) return;
    set({
      ...(s.ok ? { sessions: s.data.sessions } : {}),
      sessionsError: s.ok ? null : s,
      events: e.ok ? e.data.events : [],
      eventsError: e.ok ? null : e,
    });
  }
  return {
    get: () => state,
    load,
    /** 踢下线,完了重取列表。同一台连点只发一次。返回接口的结果(上一次没回来 → null)。 */
    async revoke(target: RevokeTarget, onChanged?: () => void): Promise<SecurityReply<unknown> | null> {
      const key = 'id' in target ? target.id : REVOKE_ALL_KEY;
      if (locked.has(key)) return null;
      locked.add(key);
      set({ busyId: key });
      try {
        const r = await send('POST', 'sessions/revoke', target);
        await load();
        onChanged?.();
        return r;
      } finally {
        locked.delete(key);
        set({ busyId: null });
      }
    },
    clear() { round += 1; state = initial; onChange(state); },
  };
}
/** 除本机外还有几台在线。为 0 时不画「退出其他所有设备」—— 那会是一个点了没反应的按钮。 */
export const otherSessions = (s: SessionRow[] | null): number => s?.filter((x) => !x.current).length ?? 0;

// ── 总览 ────────────────────────────────────────────────────────────────

export interface SecurityProfile { twoFactorEnabled: boolean; hasPaymentPassword: boolean }
export type OverviewState = { profile: SecurityProfile | null; mail: EmailInfo | null; sessionCount: number | null; failed: SecurityError | null };
/** `countSessions`:旧站手机那一行要显示几台在线;新版设备列表直接在页面上,不用多取一次。 */
export function createOverviewFlow(send: SecuritySend, countSessions: boolean, onChange: (s: OverviewState) => void) {
  const initial: OverviewState = { profile: null, mail: null, sessionCount: null, failed: null };
  let state = initial;
  let round = 0;
  const set = (patch: Partial<OverviewState>) => { state = { ...state, ...patch }; onChange(state); };
  return {
    get: () => state,
    async load(): Promise<void> {
      const mine = round;
      try {
        const [p, s, m] = await Promise.all([
          send<SecurityProfile>('GET', 'profile'),
          countSessions ? send<{ sessions: SessionRow[] }>('GET', 'sessions') : null,
          send<EmailInfo>('GET', 'email'),
        ]);
        if (mine !== round) return;
        if (!p.ok) { set({ failed: p }); return; }
        set({ profile: p.data, failed: null, ...(s?.ok ? { sessionCount: s.data.sessions.length } : {}), ...(m.ok ? { mail: m.data } : {}) });
      } catch {
        if (mine === round) set({ failed: { ok: false } });
      }
    },
    clear() { round += 1; state = initial; onChange(state); },
  };
}

/** 邮箱那一行:说明、状态、按钮。本站没开通邮件时**只说明、不引导去绑** —— 绑了也验证不了。 */
export function mailRow(mail: EmailInfo | null): { desc: string; status: string; tone: 'ok' | 'wait' | 'mut'; action: string } {
  return {
    desc: mail?.mailReady === false ? '本站未开通邮箱找回,请用两步验证或支付密码' : '验证后可用于忘记密码时自助找回',
    status: !mail ? '—' : mail.verified ? '已验证' : mail.email ? '待验证' : '未绑定',
    tone: mail?.verified ? 'ok' : mail?.email ? 'wait' : 'mut',
    action: !mail ? '—' : !mail.mailReady ? '查看' : (mail.verified || mail.email) ? '更换邮箱' : '绑定邮箱',
  };
}

/** 「忘了密码还回不回得来」的那句话。**口径与账户总览那条提示条同一个函数**(`recoveryPathSpec`)。 */
export function securityNudge(profile: SecurityProfile, mail: EmailInfo | null) {
  if (!mail) return { nudge: 'ok' as const, text: null };
  const nudge = recoveryNudge({
    emailVerifiedAt: mail.verified ? new Date() : null,
    twoFactorEnabled: profile.twoFactorEnabled,
    hasPaymentPassword: profile.hasPaymentPassword,
    mailReady: mail.mailReady,
  });
  return { nudge, text: recoveryNudgeText(nudge, mail.mailReady) };
}

// ── 两套外观共用的话 ────────────────────────────────────────────────────

export const SECURITY_TEXT = {
  passwordAfter: '改完密码后，其他设备上的登录会全部失效，需要重新登录。',
  pinIntro: '提现时用于授权,保护你的资金安全。',
  pinAfter: '支付密码用于提现授权与绑定、删除收款地址。设置后请妥善保管。',
  tfaOff: '两步验证未开启。开启后每次登录需输入身份验证器生成的动态验证码,并会给你一批备用恢复码 —— 验证器丢失时用它登录。',
  tfaScan: '用身份验证器 App（如 Google Authenticator）扫描二维码，再输入生成的 6 位动态码。',
  tfaOn: '你的账户受到额外保护。',
  codesOnce: '这 10 个码只显示这一次。验证器丢了的时候,它们是你自己能用的唯一出路 —— 请立刻复制保存到安全的地方。',
  codesSaved: '我已经把这些码保存好了',
  mailClosed: '本站尚未开通邮箱找回。绑定了也发不出验证信,所以这里暂时不开放。',
  mailChange: '更换邮箱会让旧邮箱不再能找回密码,所以要先确认是你本人。旧邮箱在验证完成之前一直有效。',
  eventsHint: '最近 20 次登录。发现不是自己的,请立刻修改密码并联系客服。',
  eventsEmpty: '还没有登录记录。下次登录起会记在这里。',
} as const;

export const remainingText = (r: { remaining: number; low: boolean }): string => (r.low
  ? `备用恢复码只剩 ${r.remaining} 个。用完之后,一旦验证器丢失就只能联系客服 —— 建议现在重新生成一批。`
  : `备用恢复码还剩 ${r.remaining} 个。`);
