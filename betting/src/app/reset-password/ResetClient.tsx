'use client';
import { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { EyeOutlined, EyeInvisibleOutlined } from '@/components/ui/icons';
import { resetCooldownNotice } from '@/lib/passwordResetSpec';

// 设置新密码。**四条恢复路径的共同终点。**
//
// 只有一种进入方式:链接带 `?token=`(邮件里的链接;两步验证/支付密码验过之后也会跳到这里)。
// 勘误(2026-10-03):原有第二种「手输客服给的一次性码」—— 客服协助重置 2026-09-22 已下线(D-409),
// 那个码再也没有来源,手输框留着就是在叫玩家去找客服要一个客服给不出的东西,已删。
// 不带 token 打开本页 = 直接告诉他从哪里进来,不再给一个填不了的框。

const NO_TOKEN = '请从重置邮件里的链接打开本页,或先在「找回密码」验证身份。';

const PASSWORD_MIN = 8;

export function ResetClient({ initialToken, cooldownHours }: { initialToken: string; cooldownHours: number }) {
  // 冷静期那一句按租户设置说;关闭(0)时为 null,不渲染(2026-10-07:原写死 24 小时)
  const cooldown = resetCooldownNotice(cooldownHours);
  const token = initialToken;
  // 带 token 进来的先探一次「这个码还有效吗」,免得他填完密码才被告知链接过期。
  const [probe, setProbe] = useState<{ state: 'idle' | 'checking' | 'ok' | 'bad'; message?: string; viaLabel?: string }>(
    initialToken ? { state: 'checking' } : { state: 'bad', message: NO_TOKEN },
  );
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ message: string; cooldownNotice: string | null } | null>(null);

  useEffect(() => {
    if (!initialToken) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch(`/api/auth/reset-password?token=${encodeURIComponent(initialToken)}`);
        const j = await res.json();
        if (!alive) return;
        if (!res.ok) setProbe({ state: 'bad', message: j.error ?? '链接无效' });
        else setProbe({ state: 'ok', viaLabel: j.data?.viaLabel });
      } catch {
        // 探测失败不该挡住他提交 —— 网络抖一下就让人重新申请一次链接太苛刻了。
        if (alive) setProbe({ state: 'idle' });
      }
    })();
    return () => { alive = false; };
  }, [initialToken]);

  const pwOk = password.length >= PASSWORD_MIN;
  const matchOk = password === confirmPassword && confirmPassword.length > 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!token) { setError(NO_TOKEN); return; }
    if (!pwOk) { setError(`新密码至少 ${PASSWORD_MIN} 位`); return; }
    if (!matchOk) { setError('两次密码不一致'); return; }
    setLoading(true);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password, confirmPassword }),
      });
      const j = await res.json();
      if (!res.ok) { setError(j.error ?? '重置失败'); return; }
      setDone({ message: j.data.message, cooldownNotice: j.data.cooldownNotice });
    } catch {
      setError('网络错误,请重试');
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
    <div className="nfgg-forgot mx-auto w-full max-w-md px-4 py-8 lg:hidden">
      {/* **单 h1,且四种状态下都在** —— 只写在成功分支里的话,失败态整页没有主标题,
          肉眼看不出来,读屏软件却播报不出这是哪一页。 */}
      <h1 className="mb-1 text-xl font-bold lg:text-2xl" style={{ color: 'var(--au-ink)' }}>设置新密码</h1>

      <div className="nfgg-forgot-steps mt-4" aria-label="找回密码步骤">
        <span><i>1</i>验证身份</span>
        <b />
        <span data-active="true"><i>2</i>设置新密码</span>
      </div>

      {done ? (
        <div className="mt-5 space-y-3">
          <Alert msg={done.message} variant="success" />
          {/* **冷静期在这里就说清楚**,不等他去提现才被拒 —— 事后才说等于没说。 */}
          {done.cooldownNotice && <Alert msg={done.cooldownNotice} variant="info" />}
          <a href="/?auth=login" className="au-btn w-full">去登录</a>
        </div>
      ) : (
        <>
          <p className="mb-5 text-sm" style={{ color: 'var(--au-sub)' }}>
            {probe.state === 'ok' && probe.viaLabel
              ? `身份已通过「${probe.viaLabel}」验证,请设置新密码。`
              : '验证身份后在这里设置新密码。'}
          </p>

          {probe.state === 'checking' && (
            <div className="glass rounded-2xl p-5">
              <div className="au-skel h-5 w-40 rounded" />
              <div className="au-skel mt-3 h-10 w-full rounded" />
            </div>
          )}

          {probe.state === 'bad' && (
            <div className="glass rounded-2xl p-4 sm:p-5">
              <Alert msg={probe.message ?? '链接无效'} variant="error" />
              <a href="/forgot-password" className="au-btn mt-4 w-full">重新申请</a>
            </div>
          )}

          {probe.state !== 'checking' && probe.state !== 'bad' && (
            <form onSubmit={submit} className="glass space-y-4 rounded-2xl p-4 sm:p-5">
              <div>
                <label className="mb-1.5 block text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>新密码</label>
                <div className="relative">
                  <input className="au-input pr-10" type={showPw ? 'text' : 'password'} autoComplete="new-password" required
                    value={password} onChange={(e) => setPassword(e.target.value)} />
                  <button type="button" onClick={() => setShowPw((v) => !v)}
                    aria-label={showPw ? '隐藏密码' : '显示密码'}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-sm" style={{ color: 'var(--au-sub)' }}>
                    {showPw ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  </button>
                </div>
                <p className="mt-1.5 text-xs" style={{ color: 'var(--au-sub)' }}>至少 {PASSWORD_MIN} 位。</p>
              </div>

              <div>
                <label className="mb-1.5 block text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>确认新密码</label>
                <input className="au-input" type={showPw ? 'text' : 'password'} autoComplete="new-password" required
                  value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
              </div>

              {/* 重置会踢掉所有设备的登录 —— **提前说**,否则玩家会以为自己被盗号了。 */}
              <p className="text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>
                重置成功后,你在<strong>所有设备</strong>上的登录都会失效,需要用新密码重新登录。
                {cooldown}
                开了两步验证的话,登录时仍然要输动态码。
              </p>

              <Alert msg={error} variant="error" />

              <button type="submit" className="au-btn w-full" disabled={loading}>
                {loading ? '提交中…' : '设置新密码'}
              </button>
            </form>
          )}
        </>
      )}

      <div className="mt-4 text-center">
        <a href="/forgot-password" className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>← 换一种方式找回</a>
      </div>
    </div>

    {/* ── 电脑端:原型「找回密码」第三段(设置新密码)/ 第四段(重置成功)——
        与找回页同一张 480 居中卡、三段进度全部点亮,两个路由在视觉上连成一条(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 16 条)。
        与手机那一支同一份 state、同一个 submit();主标题用 role=heading(整页只允许一个一级标题元素,在手机那一支里)。 */}
    <div className="hidden lg:flex pc-ac-forgot">
      <div className="pc-ac-fcard">
        <div className="pc-ac-steps" aria-hidden><span className="pc-ac-on" /><span className="pc-ac-on" /><span className="pc-ac-on" /></div>
        {done ? (
          <div className="pc-ac-fstep">
            <div role="heading" aria-level={1} className="pc-ac-fh">重置成功</div>
            <p className="pc-ac-note pc-ac-good">{done.message}</p>
            {/* 冷静期在这里就说清楚,不等他去提现才被拒 */}
            {done.cooldownNotice && <p className="pc-ac-note">{done.cooldownNotice}</p>}
            <a href="/?auth=login" className="pc-ac-bigbtn">去登录</a>
          </div>
        ) : (
          <div className="pc-ac-fstep">
            <div role="heading" aria-level={1} className="pc-ac-fh">设置新密码</div>
            <p className="pc-ac-subp" style={{ margin: '0 0 6px' }}>
              {probe.state === 'ok' && probe.viaLabel
                ? `身份已通过「${probe.viaLabel}」验证,请设置新密码。`
                : '验证身份后在这里设置新密码。'}
            </p>

            {probe.state === 'checking' && (
              <div className="space-y-2">
                <div className="au-skel h-5 w-40 rounded" />
                <div className="au-skel h-10 w-full rounded" />
              </div>
            )}

            {probe.state === 'bad' && (
              <>
                <p className="pc-ac-aerr">{probe.message ?? '链接无效'}</p>
                <a href="/forgot-password" className="pc-ac-bigbtn">重新申请</a>
              </>
            )}

            {probe.state !== 'checking' && probe.state !== 'bad' && (
              <form onSubmit={submit} className="pc-ac-fstep">
                <label className="pc-ac-fld2">
                  <span className="pc-ac-al">新密码</span>
                  <span className="pc-ac-fld">
                    <input type={showPw ? 'text' : 'password'} autoComplete="new-password" required placeholder={`至少 ${PASSWORD_MIN} 位`}
                      value={password} onChange={(e) => setPassword(e.target.value)} />
                    <button type="button" className="pc-ac-eye" onClick={() => setShowPw((v) => !v)} aria-label={showPw ? '隐藏密码' : '显示密码'}>
                      👁
                    </button>
                  </span>
                </label>
                <label className="pc-ac-fld2">
                  <span className="pc-ac-al">确认新密码</span>
                  <span className="pc-ac-fld"><input type={showPw ? 'text' : 'password'} autoComplete="new-password" required
                    value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} /></span>
                </label>
                {/* 重置会踢掉所有设备的登录 —— 提前说,否则玩家会以为自己被盗号了。 */}
                <p className="pc-ac-note pc-ac-warn">
                  重置成功后,你在<b>所有设备</b>上的登录都会失效,需要用新密码重新登录。{cooldown}开了两步验证的话,登录时仍然要输动态码。
                </p>
                {error && <p className="pc-ac-aerr">{error}</p>}
                <button type="submit" className="pc-ac-bigbtn" style={{ marginTop: 4 }} disabled={loading}>{loading ? '提交中…' : '提交'}</button>
              </form>
            )}
            <div className="pc-ac-flinks" style={{ marginTop: 4 }}>
              <a href="/forgot-password">← 换一种方式找回</a>
              <a href="/forgot-password">重新申请</a>
            </div>
          </div>
        )}
      </div>
    </div>
    </>
  );
}
