'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Alert } from '@/components/ui/Alert';
import { CameraOutlined } from '@/components/ui/icons';
import { Avatar } from '@/components/ui/Avatar';
import { PlayerNo } from '@/components/ui/PlayerIdentity';
import { CopyButton } from '@/components/ui/CopyButton';
import { TELEGRAM_MAX } from '@/lib/identitySpec';

// 个人资料表单。阶段 2 起这是**唯一实现** —— 原来的 EditProfileModal 已删除,
// 「我的」页上的编辑按钮直接跳这一页。
//
// 为什么从弹窗改成页面:生日**只能填一次**(生日礼金资格),弹窗里那行小字太容易
// 被略过;页面上有地方把这件事讲清楚。

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const AVATAR_MAX_BYTES = 150 * 1024;

/** 头像统一压到 128×128 JPEG(与后端 200KB data-URL 上限留余量)。 */
async function squash(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('读取失败'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('图片解析失败'));
    el.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  canvas.width = 128; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法处理图片');
  ctx.drawImage(img, 0, 0, 128, 128);
  const out = canvas.toDataURL('image/jpeg', 0.8);
  if (out.length > AVATAR_MAX_BYTES) throw new Error('头像过大,请换一张图片');
  return out;
}

export function ProfileForm({ username, playerNo, avatarUrl, telegram, birthday, birthdaySet, email = null, vipLevel = null }: {
  username: string;
  /** 玩家编号(10 位)。只读 —— 它永不变,和下面那些可改的字段不是一回事。 */
  playerNo: string | null;
  avatarUrl: string | null;
  telegram: string | null;
  birthday: string | null;
  birthdaySet: boolean;
  /** 已脱敏的邮箱(电脑端原型「邮箱 · 只读」那一格用;页面已有的 user 对象上取,不另查)。改邮箱在安全中心。 */
  email?: string | null;
  /** 电脑端原型头像右下角的「V3」角标。租户关了 VIP 时由页面传 null,不画。 */
  vipLevel?: number | null;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [avatar, setAvatar] = useState<string | null>(avatarUrl);
  const [name, setName] = useState(username);
  const [tg, setTg] = useState(telegram ?? '');
  const [bday, setBday] = useState(birthday ?? '');
  const [savedAvatar, setSavedAvatar] = useState<string | null>(avatarUrl);
  const [savedName, setSavedName] = useState(username);
  const [savedTg, setSavedTg] = useState(telegram ?? '');
  const [savedBday, setSavedBday] = useState(birthday ?? '');
  const [birthdayLocked, setBirthdayLocked] = useState(birthdaySet);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sub = { color: 'var(--au-sub)' };
  const today = new Date().toISOString().slice(0, 10);

  async function onPickFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setMsg(null);
    try { setAvatar(await squash(file)); }
    catch (err) { setMsg('❌ ' + (err instanceof Error ? err.message : '上传失败')); }
  }

  const nameChanged = name.trim() !== savedName;
  const avatarChanged = avatar !== savedAvatar;
  const tgChanged = tg.trim() !== savedTg;
  const bdayChanged = !birthdayLocked && !!bday && bday !== savedBday;
  const dirty = nameChanged || avatarChanged || tgChanged || bdayChanged;

  async function save() {
    setMsg(null);
    if (nameChanged && !USERNAME_RE.test(name.trim())) {
      setMsg('❌ 用户名为 3–20 位字母、数字或下划线');
      return;
    }
    if (tg.trim().length > TELEGRAM_MAX) {
      setMsg(`❌ Telegram 不超过 ${TELEGRAM_MAX} 字`);
      return;
    }
    setBusy(true);
    try {
      const jobs: Promise<{ key: 'profile' | 'username'; ok: boolean; error?: string }>[] = [];

      // 头像、Telegram、生日与用户名是两个独立接口。两边都要执行并分别回报结果:
      // 一边成功一边失败时,笼统说「保存失败」会诱导玩家把已成功的生日再次提交。
      if (avatarChanged || tgChanged || bdayChanged) {
        const body: Record<string, string | null> = {};
        if (avatarChanged) body.avatarUrl = avatar;
        if (tgChanged) body.telegram = tg.trim();
        if (bdayChanged) body.birthday = bday; // 只能填一次,后端拒绝二次修改
        jobs.push((async () => {
          try {
            const res = await fetch('/api/account/profile', {
              method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
            });
            const json = await res.json().catch(() => null);
            return json?.ok
              ? { key: 'profile' as const, ok: true }
              : { key: 'profile' as const, ok: false, error: json?.error || '资料保存失败' };
          } catch {
            return { key: 'profile' as const, ok: false, error: '资料保存失败，请检查网络' };
          }
        })());
      }
      if (nameChanged) {
        jobs.push((async () => {
          try {
            const res = await fetch('/api/account/username', {
              method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: name.trim() }),
            });
            const json = await res.json().catch(() => null);
            return json?.ok
              ? { key: 'username' as const, ok: true }
              : { key: 'username' as const, ok: false, error: json?.error || '用户名保存失败' };
          } catch {
            return { key: 'username' as const, ok: false, error: '用户名保存失败，请检查网络' };
          }
        })());
      }

      const results = await Promise.all(jobs);
      const profileResult = results.find((result) => result.key === 'profile');
      const usernameResult = results.find((result) => result.key === 'username');
      if (profileResult?.ok) {
        setSavedAvatar(avatar);
        setSavedTg(tg.trim());
        if (bdayChanged) {
          setSavedBday(bday);
          setBirthdayLocked(true);
        }
      }
      if (usernameResult?.ok) setSavedName(name.trim());

      const failed = results.filter((result) => !result.ok);
      const succeeded = results.filter((result) => result.ok);
      if (failed.length === 0) {
        setMsg('✅ 已保存');
      } else if (succeeded.length > 0) {
        const done = succeeded.map((result) => result.key === 'profile' ? '头像、Telegram 与生日' : '用户名').join('、');
        const errors = failed.map((result) => result.error).join('；');
        setMsg(`⚠️ ${done}已保存；${errors}，可修正后只重试失败部分`);
      } else {
        setMsg(`❌ ${failed.map((result) => result.error).join('；')}`);
      }
      if (succeeded.length > 0) router.refresh();
    } finally {
      setBusy(false);
    }
  }

  // 保存结果那句话在电脑端按原型画成状态条:✅ 绿 · ⚠️ 琥珀 · 其余(❌)红。文字本身与手机同一句。
  const msgTone = msg?.startsWith('✅') ? 'pc-ac-good' : msg?.startsWith('⚠️') ? 'pc-ac-warn' : 'pc-ac-bad';

  return (
    <>
    <div className="nfgg-profile-card glass space-y-5 rounded-3xl p-5 sm:p-6 lg:hidden">
      <div className="flex justify-center">
        <button type="button" onClick={() => fileRef.current?.click()} className="nfgg-profile-avatar relative h-20 w-20 rounded-full" aria-label="更换头像">
          <Avatar avatarUrl={avatar} initial={name.slice(0, 1).toUpperCase()} size={86} className="lg:hidden" />
          <Avatar avatarUrl={avatar} initial={name.slice(0, 1).toUpperCase()} size={80} className="hidden lg:flex" />
          <span aria-hidden className="nfgg-profile-camera absolute -bottom-0.5 -right-0.5 flex h-7 w-7 items-center justify-center rounded-full text-xs"
            style={{ background: 'linear-gradient(135deg, var(--au-acc-from), var(--au-acc-to))', color: 'var(--au-onacc)', border: '2px solid var(--au-glass-solid)' }}>
            <CameraOutlined />
          </span>
        </button>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={onPickFile} />
      </div>

      {/* ── 玩家编号(2026-08-29 用户要求这一页也要有)────────────────────────
          放在头像**正下方居中**,和「我的」页头像右边那一条是同一个位置关系。
          **刻意不做成表单字段**:它永不变、也改不了 —— 摆成输入框的样子
          会让玩家去试着改它。 */}
      {playerNo && (
        <div className="nfgg-profile-number -mt-1 flex items-center justify-center gap-1.5">
          <PlayerNo value={playerNo} />
          <CopyButton value={playerNo} label="" className="lg:hidden !h-[22px] !w-[22px] !p-0 !text-[11px]" />
        </div>
      )}

      <p className="nfgg-profile-avatar-hint -mt-2 text-center text-[10.5px] leading-relaxed lg:hidden" style={sub}>
        点头像更换 · 本地压到 <b>128×128 JPEG</b> 再上传<br />（自查 150KB，给后端 200KB 的 data-URL 上限留余量）
      </p>

      <div>
        <label className="mb-1.5 flex items-center gap-2 text-xs font-semibold" style={sub} htmlFor="p-username">
          用户名 <span className="rounded-full px-2 py-0.5 text-[10px] lg:hidden" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}>也是登录账号</span>
        </label>
        <input id="p-username" className="au-input" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} autoComplete="username" />
        <p className="mt-1.5 hidden text-[11px] lg:block" style={sub}>3–20 位字母、数字或下划线</p>
        <p className="nfgg-profile-hint mt-1.5 text-[11px] leading-relaxed lg:hidden" style={sub}>
          3–20 位字母、数字或下划线。保存后页面回显<b>你输入的写法</b>，不是小写的登录键。
        </p>
      </div>

      <div>
        <label className="mb-1.5 flex items-center gap-2 text-xs font-semibold" style={sub} htmlFor="p-telegram">Telegram</label>
        <input id="p-telegram" className="au-input" placeholder="@yourname" value={tg} maxLength={TELEGRAM_MAX} onChange={(e) => setTg(e.target.value)} />
        <p className="nfgg-profile-hint mt-1.5 text-[11px] leading-relaxed lg:hidden" style={sub}>
          不做唯一性校验 —— <b>同一个号可以被两个人填</b>。没验证过归属的联系方式做唯一约束，会让真正的主人再也拿不回来。
        </p>
      </div>

      <div>
        <label className="mb-1.5 flex items-center gap-2 text-xs font-semibold" style={sub} htmlFor="p-birthday">
          生日
          <span className="rounded-full px-2 py-0.5 text-[10px] lg:hidden" style={{ background: 'var(--au-chip)', color: birthdayLocked ? 'var(--au-sub)' : 'var(--au-down)' }}>
            {birthdayLocked ? '已设置，改不了' : '只能填一次'}
          </span>
        </label>
        {birthdayLocked ? (
          <>
            <input id="p-birthday" className="au-input" value={savedBday} readOnly disabled />
            {/* 与接口拒绝时那句话**逐字相同**(`api/account/profile`):同一件事玩家可能
                先看到页面这句、再看到接口那句,两句不一样会让他以为遇到了两种情况。 */}
            <p className="mt-1.5 text-xs" style={sub}>生日已设置,如需修改请联系在线客服。</p>
          </>
        ) : (
          <>
            <input id="p-birthday" type="date" max={today} className="au-input" value={bday} onChange={(e) => setBday(e.target.value)} />
            <div className="nfgg-profile-birthday-note mt-2 rounded-2xl px-3.5 py-2.5 text-[11.5px] leading-relaxed"
              style={{ background: 'color-mix(in srgb, var(--au-gold) 13%, transparent)', border: '1px solid color-mix(in srgb, var(--au-gold) 32%, transparent)' }}>
              填写生日可领<b style={{ color: 'var(--au-ink)' }}>生日礼金</b>。
              <b style={{ color: 'var(--au-ink)' }}>只能填写一次，保存后无法自行修改</b>，请确认无误再保存。
              <span className="lg:hidden"><br />这一页之所以是页面而不是弹窗，就是为了给这句话一块地方。</span>
            </div>
          </>
        )}
      </div>

      <Alert msg={msg} />
      <button className="nfgg-profile-submit au-btn h-11 w-full" onClick={save} disabled={busy || !dirty}>{busy ? '保存中…' : dirty ? '保存' : '没有改动'}</button>
    </div>

    {/* 电脑端:原型「个人资料」卡(PRD 2026-09-23-pc-nfgg-desktop §3.2 第 13 条)—— 头像行 + 两列表单
        (用户名 · 玩家编号只读 · 邮箱只读 · Telegram · 生日)+ 保存。与手机那一支**同一份 state、同一个 save()**,
        只是排版不同;输入框 id 另起(`pc-p-*`),两支同在 DOM 里时不撞 id。 */}
    <div className="pc-ac-card pc-ac-after-head hidden lg:block">
      <div className="pc-ac-stack">
        <div className="pc-ac-avatar-row">
          <span className="pc-ac-ava"><Avatar avatarUrl={avatar} initial={name.slice(0, 1).toUpperCase()} size={72} />{vipLevel != null && <i className="pc-ac-vip">V{vipLevel}</i>}</span>
          <div>
            <button type="button" className="pc-ac-ghostbtn" onClick={() => fileRef.current?.click()}>更换头像</button>
            <small className="pc-ac-ah">JPG / PNG · 会裁成正方形 · 过大会提示换一张</small>
          </div>
        </div>
        <div className="pc-ac-two">
          <label className="pc-ac-fld2" htmlFor="pc-p-username">
            <span className="pc-ac-al">用户名(也是登录账号)</span>
            <span className="pc-ac-fld"><input id="pc-p-username" value={name} maxLength={20} onChange={(e) => setName(e.target.value)} autoComplete="username" /></span>
            <small className="pc-ac-ah">3–20 位字母、数字或下划线</small>
          </label>
          <label className="pc-ac-fld2">
            <span className="pc-ac-al">玩家编号</span>
            <span className="pc-ac-fld"><input value={playerNo ?? '—'} disabled readOnly /></span>
            <small className="pc-ac-ah">系统分配,不可修改</small>
          </label>
          <label className="pc-ac-fld2">
            <span className="pc-ac-al">邮箱</span>
            <span className="pc-ac-fld"><input value={email ?? '未绑定'} disabled readOnly /></span>
            <small className="pc-ac-ah">在「安全中心」更换 / 验证</small>
          </label>
          <label className="pc-ac-fld2" htmlFor="pc-p-telegram">
            <span className="pc-ac-al">Telegram 用户名</span>
            <span className="pc-ac-fld"><input id="pc-p-telegram" placeholder="@yourname" value={tg} maxLength={TELEGRAM_MAX} onChange={(e) => setTg(e.target.value)} /></span>
          </label>
          {birthdayLocked ? (
            <label className="pc-ac-fld2">
              <span className="pc-ac-al">生日</span>
              <span className="pc-ac-fld"><input value={savedBday} disabled readOnly /></span>
              {/* 与接口拒绝时那句话逐字相同(见手机那一支的注释) */}
              <small className="pc-ac-ah">生日已设置,如需修改请联系在线客服。</small>
            </label>
          ) : (
            <label className="pc-ac-fld2" htmlFor="pc-p-birthday">
              <span className="pc-ac-al">生日</span>
              <span className="pc-ac-fld"><input id="pc-p-birthday" type="date" max={today} value={bday} onChange={(e) => setBday(e.target.value)} /></span>
              <small className="pc-ac-ah">填写生日可领<b>生日礼金</b>。<b>只能填写一次,保存后无法自行修改</b>,请确认无误再保存。</small>
            </label>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button type="button" className="pc-ac-bigbtn" style={{ width: 'auto', padding: '0 28px' }} onClick={save} disabled={busy || !dirty}>
            {busy ? '保存中…' : dirty ? '保存' : '没有改动'}
          </button>
          {msg && <span className={`pc-ac-note ${msgTone}`} style={{ padding: '6px 10px' }}>{msg}</span>}
        </div>
      </div>
    </div>
    </>
  );
}
