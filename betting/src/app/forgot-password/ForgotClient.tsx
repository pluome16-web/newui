'use client';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { ReloadOutlined } from '@/components/ui/icons';
import { openSupport } from '@/lib/openSupport';
import { PinInput } from '@/components/ui/PinInput';
import { SupportEntry } from '@/components/aurora/SupportEntry';
import { openComingSoon } from '@/components/aurora/MobileFeedback';

// 找回密码页(2026-08-05)。**玩家端 = Aurora Glass,禁用 antd。**
//
// ── 三条自助方式对所有人展示,不做「可用性探测」 ──────────────────────────
// 初稿设计过「只显示该账号真正可用的那几种」,第五轮复审推翻了它:
// 要知道哪些可用,接口就得先回答「这个账号存在、且开没开两步验证」——
// 而那正是给攻击者一份「挑没开两步验证的软柿子」的名单。
//
// 代价(接受并写在界面上):玩家可能选一个自己没设过的方式白试一次。
// 所以失败文案要引导他换一种,而不是让他以为账号出了问题。

type Tab = 'email' | 'totp' | 'paymentPin';

const TABS: { key: Tab; label: string; hint: string }[] = [
  { key: 'email', label: '邮箱', hint: '向你已验证过的邮箱发一条重置链接。注册时填过但没完成验证的邮箱不算。' },
  { key: 'totp', label: '两步验证', hint: '用你的验证器 App(Google Authenticator 等)里的 6 位动态码。' },
  { key: 'paymentPin', label: '支付密码', hint: '用你设置过的 6 位支付密码。连续输错会临时锁定,提现也会一起被锁。' },
];

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>{label}</label>
      {children}
      {hint && <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>{hint}</p>}
    </div>
  );
}

export function ForgotClient({ mailReady, supportWidget }: { mailReady: boolean; supportWidget: boolean }) {
  // NFGG 原型固定展示三条恢复路径。租户没配邮件时保留邮箱入口并明确提示“正在接入”，
  // 不发送一个注定收不到的请求；这是租户级能力，不是账号级可用性探测。
  const tabs = TABS;
  const [tab, setTab] = useState<Tab>('email');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [captcha, setCaptcha] = useState('');
  // 验证码图的 URL 后缀。**必须是从 0 起的计数器,不能是 `Date.now()`** ——
  // 本页是服务端直出的,`Date.now()` 在服务端与浏览器各取一次,两个值必然不同,
  // 于是 `<img src>` 服务端与客户端对不上、控制台每次进页都报一次水合失败
  // (2026-08-16 实测:`Server: /api/captcha?ts=1786876791844  Client: …793690`)。
  // 换一张时 +1 即可:URL 变了就是新请求,而 `/api/captcha` 本身是 `no-store`,
  // 这个后缀只是防中间层缓存的第二道保险,不需要真实时间。
  const [captchaNonce, setCaptchaNonce] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // ── 电脑端(≥1024)的图形验证码只能有**一张**在请求 ──────────────────────────────
  // 验证码的题号存在一个 cookie 里,**后出的图覆盖先出的**。手机那一支与电脑那一支各挂一张 <img> 的话,
  // 两张都会去请求,玩家看见的那张未必是 cookie 里那道题 → 恒报「验证码错误」。
  // 所以:首渲染(服务端 / 手机)照旧只画手机那一张(`wide` 为 null / false,手机输出不变);
  // 浏览器量出是电脑宽度后,手机那张卸掉、电脑那张挂上 —— 后挂上的那张出的题就是 cookie 里那道。
  // 这只决定「哪一张 <img> 在」,不决定排版(排版仍是 CSS 显隐,首渲染两端一致,不会水合失败)。
  const [wide, setWide] = useState<boolean | null>(null);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  function refreshCaptcha() { setCaptchaNonce((n) => n + 1); setCaptcha(''); }

  function switchTab(t: Tab) {
    if (t === tab) return;
    setTab(t); setError(null); setDone(null); setCode(''); refreshCaptcha();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null); setDone(null); setLoading(true);
    try {
      if (tab === 'email') {
        if (!mailReady) {
          openComingSoon({
            feature: '邮件找回',
            description: '邮件找回正在接入中。你可以先使用两步验证或支付密码找回。',
          });
          return;
        }
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, captcha }),
        });
        const j = await res.json();
        if (!res.ok) { setError(j.error ?? '提交失败'); refreshCaptcha(); return; }
        setDone(j.data?.message ?? '已提交');
      } else {
        const res = await fetch('/api/auth/recover-by-credential', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, kind: tab, code, captcha }),
        });
        const j = await res.json();
        if (!res.ok) { setError(j.error ?? '验证失败'); refreshCaptcha(); return; }
        // 验过了就直接带令牌去设新密码 —— 中间不必再让他点一次。
        window.location.href = `/reset-password?token=${encodeURIComponent(j.data.token)}`;
      }
    } catch {
      setError('网络错误,请重试');
      refreshCaptcha();
    } finally {
      setLoading(false);
    }
  }

  const active = tabs.find((t) => t.key === tab)!;

  // 客服**不能**代为找回密码,也给不出重置码(「客服协助重置密码」2026-09-22 已下线,D-409);
  // 客服能做的是核实身份后,告诉玩家他设置过哪一种方式。所以兜底只说「帮你确认」,不说「协助找回」。
  const supportText = supportWidget ? '不确定设置过哪种?问在线客服' : '不确定设置过哪种?可联系本站客服';
  // 电脑端方式卡片的图标照原型用 emoji(PO 2026-09-23 定)。
  const WAY_ICON: Record<Tab, string> = { email: '✉️', totp: '🛡️', paymentPin: '💳' };

  return (
    <>
    <div className="nfgg-forgot mx-auto w-full max-w-md px-4 py-8 lg:hidden">
      <h1 className="mb-1 text-2xl font-bold" style={{ color: 'var(--au-ink)' }}>找回密码</h1>
      <p className="mb-4 text-sm leading-relaxed" style={{ color: 'var(--au-sub)' }}>
        选一种你设置过的方式验证身份，然后设置新密码。
      </p>

      <div className="nfgg-forgot-note mb-4">
        三种方式全部列出。为保护账号隐私，页面不会预先判断某个账号设置过哪一种；一次验证失败不代表账号有问题，可以换一种方式继续。
      </div>

      <div className="nfgg-forgot-steps" aria-label="找回密码步骤">
        <span data-active="true"><i>1</i>验证身份</span>
        <b />
        <span><i>2</i>设置新密码</span>
      </div>

      <div className="glass mt-4 rounded-2xl p-4 sm:p-5">
        {/* 三种方式并列。**全部展示** —— 判断哪些可用就是在泄漏账号信息 */}
        <div className="mb-4 flex gap-1 rounded-pill p-1" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)' }}>
          {tabs.map((t) => (
            <button key={t.key} type="button" onClick={() => switchTab(t.key)}
              className="au-seg flex-1 whitespace-nowrap text-center" data-active={tab === t.key}>
              {t.label}
            </button>
          ))}
        </div>

        {done ? (
          // 成功态(邮箱那条)。**这句话对「邮箱不存在」和「已发出」是同一句** ——
          // 措辞上不要暗示我们确认过这个邮箱存在。
          <Alert msg={done} variant="success" />
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <p className="text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>
              {active.hint}
            </p>
            {tab === 'email' && !mailReady && (
              <div className="nfgg-forgot-pending">邮件找回正在接入中，入口暂时保留。你可以先切换到两步验证或支付密码。</div>
            )}

            {tab === 'email' ? (
              <Field label="邮箱">
                <input className="au-input" type="email" autoComplete="email" required
                  value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
            ) : (
              <>
                <Field label="账号">
                  <input className="au-input" type="text" autoComplete="username" required
                    value={username} onChange={(e) => setUsername(e.target.value)} />
                </Field>
                {/* 两条都是 6 位数字 —— 用同一个基元,玩家不必在两条路上适应两种输入方式。
                    动态码不遮蔽(它 30 秒就换,遮了只会让人输错),支付密码遮蔽。 */}
                <Field label={tab === 'totp' ? '6 位动态码' : '支付密码'}>
                  <PinInput value={code} onChange={setCode} masked={tab !== 'totp'}
                    ariaLabel={tab === 'totp' ? '6 位动态码' : '支付密码'} />
                </Field>
              </>
            )}

            <Field label="图形验证码">
              <div className="flex items-center gap-2">
                <input className="au-input flex-1" type="text" required maxLength={16}
                  value={captcha} onChange={(e) => setCaptcha(e.target.value)} />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {wide !== true && <img src={`/api/captcha?ts=${captchaNonce}`} alt="图形验证码" className="h-10 rounded-lg" />}
                <button type="button" onClick={refreshCaptcha} aria-label="换一张"
                  className="au-icon-btn" style={{ color: 'var(--au-sub)' }}>
                  <ReloadOutlined />
                </button>
              </div>
            </Field>

            <Alert msg={error} variant="error" />

            <button type="submit" className="au-btn w-full" disabled={loading}>
              {loading ? '处理中…' : tab === 'email' ? '发送重置邮件' : '验证并继续'}
            </button>
          </form>
        )}
      </div>

      {/* **常驻的客服兜底。不是条件显示** —— 页面不知道(也不该知道)这个玩家
          哪几种方式可用,所以不能写成「三种都不可用时才出现」。
          具体的「你还没绑邮箱」这类提示只出现在登录后的场景(安全中心 / 账户总览)。

          2026-08-10:原来这里渲染的是租户配的一条联系方式(Telegram / 网址 / 邮箱),
          已随该配置整体退役,改指站内的在线客服。注意这一页是未登录页,
          靠的是客服系统的匿名访客能力 —— 玩家不需要先登录才能找到人。

          【勘误 2026-09-05,FP-04】原文写的是「点右下角的客服按钮」。
          【勘误·续】而移动端右下角没有那个按钮 —— 悬浮球在 <1024px 被 CSS 摁住
          (那里是底部 Tab 的「我的」,2026-08-10 用户拍板)。**文案改成不指方位**;
          方位在这个项目里是随屏宽变的量,而一句话只能说一个方位。
          ⚠️ 上面两行的「勘误」二字**是给守卫看的**,不是排版:扫描声明的守卫
          按整行滤掉带「勘误」的行(约定见 `preLaunchFixes2` 的 `noErrata`),
          写勘误时旧说法必须与标记同行,否则守卫会把这段留痕当成实现而红。 */}
      <div className="mt-4 rounded-2xl px-4 py-3 text-xs leading-relaxed glass-thin" style={{ color: 'var(--au-sub)' }}>
        {/* **兜底本身无条件显示**(页面不知道、也不该知道这个玩家有哪几种方式可用);
            **变的只是入口叫什么** —— 「在线客服」是站内那个面板的名字,只在租户接了
            AI 客服时才存在;没接就只能说「本站客服」,由玩家自己找我们。 */}
        以上方式都不可用?目前没有其他找回渠道。不确定自己设置过哪一种,可以{supportWidget ? '联系在线客服' : '联系本站客服'}帮你确认。
        {supportWidget && <SupportEntry variant="link" />}
      </div>

      {/* 移动端的客服入口(FP-04,2026-09-05)。这一页是**未登录页**,没有个人中心;
          而客服悬浮球在 <1024px 被隐藏 —— 于是在这次修文案之前,移动端玩家在这一页
          **一个客服入口都没有**,改完文案也只是"不再说错",人还是找不到。
          2026-09-20:`SupportEntry` 的 `link` 档桌面也渲染(去掉了 `lg:hidden`);悬浮球先全端隐藏、晚上又加回桌面,这里成了桌面的第二个门,有意保留。 */}
      {supportWidget && <SupportEntry variant="link" />}

      <div className="mt-4 text-center">
        <a href="/?auth=login" className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>← 返回登录</a>
      </div>
    </div>

    {/* ── 电脑端:原型「找回密码」—— 480 居中卡 · 三段进度 · 三种方式竖排卡片(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 16 条)──
        与手机那一支**同一份 state、同一个 submit()**;三种方式照旧全部列出、不做可用性探测。
        验过两步验证 / 支付密码后照旧跳 `/reset-password?token=`,那一页的电脑端用同一张卡、进度点亮到第三段,视觉上是连着的。
        主标题用 role=heading(整页只允许一个一级标题元素,在手机那一支里)。 */}
    <div className="hidden lg:flex pc-ac-forgot">
      <div className="pc-ac-fcard">
        <div className="pc-ac-steps" aria-hidden><span className="pc-ac-on" /><span className={done ? 'pc-ac-on' : ''} /><span /></div>
        {done ? (
          <div className="pc-ac-fstep">
            <div role="heading" aria-level={1} className="pc-ac-fh">已提交</div>
            {/* 这句话对「邮箱不存在」和「已发出」是同一句 —— 不暗示我们确认过这个邮箱存在 */}
            <p className="pc-ac-subp" style={{ margin: 0 }}>{done}</p>
            <div className="pc-ac-flinks">
              <button type="button" onClick={() => { setDone(null); refreshCaptcha(); }}>← 换一种方式找回</button>
              {supportWidget ? <button type="button" onClick={openSupport}>{supportText}</button> : <span>{supportText}</span>}
            </div>
          </div>
        ) : (
          <form onSubmit={submit}>
            <div role="heading" aria-level={1} className="pc-ac-fh">找回密码</div>
            <p className="pc-ac-subp">选一种你设置过的方式验证身份,然后设置新密码。</p>
            <div className="pc-ac-ways" role="radiogroup" aria-label="验证方式">
              {tabs.map((t) => (
                <button key={t.key} type="button" role="radio" aria-checked={tab === t.key}
                  className={`pc-ac-way${tab === t.key ? ' pc-ac-on' : ''}`} onClick={() => switchTab(t.key)}>
                  <span className="pc-ac-ic" aria-hidden>{WAY_ICON[t.key]}</span>
                  <div>
                    <b>{t.label}{t.key === 'email' && !mailReady && <span className="pc-soon">正在接入</span>}</b>
                    <small>{t.hint}</small>
                  </div>
                </button>
              ))}
            </div>
            {tab === 'email' && !mailReady && (
              <p className="pc-ac-note pc-ac-warn" style={{ marginBottom: 10 }}>邮件找回正在接入中，入口暂时保留。你可以先切换到两步验证或支付密码。</p>
            )}

            {tab === 'email' ? (
              <label className="pc-ac-fld2">
                <span className="pc-ac-al">邮箱</span>
                <span className="pc-ac-fld"><input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></span>
              </label>
            ) : (
              <>
                <label className="pc-ac-fld2">
                  <span className="pc-ac-al">账号</span>
                  <span className="pc-ac-fld"><input type="text" autoComplete="username" placeholder="用户名" required value={username} onChange={(e) => setUsername(e.target.value)} /></span>
                </label>
                <div className="pc-ac-fld2" style={{ marginTop: 10 }}>
                  <span className="pc-ac-al">{tab === 'totp' ? '6 位动态码' : '支付密码'}</span>
                  <PinInput value={code} onChange={setCode} masked={tab !== 'totp'} ariaLabel={tab === 'totp' ? '6 位动态码' : '支付密码'} />
                </div>
              </>
            )}

            <div className="pc-ac-fld2" style={{ marginTop: 10 }}>
              <span className="pc-ac-al">图形验证码</span>
              <span className="pc-ac-cap">
                <span className="pc-ac-fld"><input className="pc-ac-mono" type="text" required maxLength={16} aria-label="图形验证码" value={captcha} onChange={(e) => setCaptcha(e.target.value)} /></span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {wide === true && <img src={`/api/captcha?ts=${captchaNonce}`} alt="图形验证码" />}
                <button type="button" className="pc-ac-ghostbtn" onClick={refreshCaptcha}>换一张</button>
              </span>
            </div>

            {error && <p className="pc-ac-aerr" style={{ marginTop: 10 }}>{error}</p>}

            <button type="submit" className="pc-ac-bigbtn" style={{ marginTop: 14 }} disabled={loading}>
              {loading ? '处理中…' : tab === 'email' ? '发送重置邮件' : '验证并继续'}
            </button>
            <div className="pc-ac-flinks">
              <a href="/?auth=login">← 返回登录</a>
              {/* 客服兜底常驻(页面不知道、也不该知道这个玩家有哪几种方式可用);入口名字跟着租户有没有接在线客服走 */}
              {supportWidget ? <button type="button" onClick={openSupport}>{supportText}</button> : <span>{supportText}</span>}
            </div>
          </form>
        )}
      </div>
    </div>
    </>
  );
}
