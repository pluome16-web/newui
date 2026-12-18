'use client';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { CopyButton } from '@/components/ui/CopyButton';
import { useAddressBook } from './addressBook';
import { PinInput } from '@/components/ui/PinInput';
import { Modal } from '@/components/ui/Modal';
import { isAutoRecordedLabel } from '@/lib/withdrawalCooldownSpec';
import { NfggStateCard } from '@/components/aurora/NfggStateCard';
import { classifyAddressSubmitIssue, visibleAddressFamily, type AddressFamilyKey, type AddressSubmitIssue } from './addressBookPresentation';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { NfggInboxOutlined } from '@/components/ui/icons';

// 收款地址簿的**独立管理界面**(/wallet/addresses)。
//
// 为什么值得单独一页:这套能力早就做好了,但一直**只存在于提现弹窗内部** ——
// 玩家不发起一次提现就找不到它。开了地址白名单的租户尤其糟:想提前绑好地址,
// 无路可走,只能先点提现、再在弹窗里找到那个折叠入口。
//
// 加/删走 useAddressBook,与提现表单里的选择器**同一套调用**。

const FAMILIES: { key: AddressFamilyKey; label: string; hint: string; placeholder: string }[] = [
  { key: 'EVM', label: 'EVM 链', hint: '以太坊 / BSC / Polygon 等共用同一个地址', placeholder: '0x…' },
  { key: 'TRON', label: 'Tron 链', hint: 'TRC20 · 地址以 T 开头', placeholder: 'T…' },
];

export function AddressBookManager({
  whitelistOnly,
  cooldownHours = 0,
  requirePaymentPassword = false,
  paymentPasswordSet = false,
}: {
  whitelistOnly: boolean;
  cooldownHours?: number;
  requirePaymentPassword?: boolean;
  paymentPasswordSet?: boolean;
}) {
  const book = useAddressBook();
  const [family, setFamily] = useState<AddressFamilyKey>('EVM');
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [pin, setPin] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  // 刚成功添加的地址(T2 走查 #28①)。**只存地址,不存冷静期状态** —— 那一行的
  // `cooling`/`coolingLabel` 渲染时从 `book.addresses`(reload 之后的最新值)里现查,
  // 不在这里另算一遍(与拒绝话术 · 地址簿标记同一份口径,玩家端不自己算)。
  const [addedAddress, setAddedAddress] = useState<string | null>(null);
  const [issue, setIssue] = useState<{ kind: AddressSubmitIssue; text: string } | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // 删除确认(2026-08-30)。删地址现在要支付密码(与添加同一道闸),
  // 所以不能再是"点一下就没了" —— 要有一个能输密码、能显示失败原因的地方。
  const [delId, setDelId] = useState<string | null>(null);
  const [delPin, setDelPin] = useState('');
  const [delMsg, setDelMsg] = useState<string | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const sub = { color: 'var(--au-sub)' };
  const t = useSiteTime();

  async function confirmDelete() {
    if (!delId) return;
    setDelBusy(true); setDelMsg(null);
    const r = await book.remove(delId, delPin || undefined);
    setDelBusy(false);
    if (r.ok) { setDelId(null); setDelPin(''); return; }
    if (r.status === 401) setDelPin('');
    setDelMsg(r.error);
  }
  const fam = FAMILIES.find((f) => f.key === family)!;
  const detectedFamily = useMemo(() => visibleAddressFamily(address), [address]);
  const wrongFamily = detectedFamily && detectedFamily !== family ? detectedFamily : null;

  function changeFamily(next: AddressFamilyKey) {
    setFamily(next);
    setIssue(null);
    setMsg(null);
  }

  function changeAddress(next: string) {
    setAddress(next);
    setIssue(null);
    setMsg(null);
    setHighlightId(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (wrongFamily) return;
    setBusy(true); setMsg(null); setAddedAddress(null); setIssue(null);
    const r = await book.add({ family, address: address.trim(), label: label.trim() || undefined, paymentPassword: pin || undefined });
    setBusy(false);
    if (!r.ok) {
      const kind = classifyAddressSubmitIssue(r.status, r.error);
      setIssue({ kind, text: r.error });
      if (kind === 'wrongPin') setPin('');
      if (kind === 'duplicateAddress') {
        const existing = book.addresses.find((item) => item.family === family && item.address.toLowerCase() === address.trim().toLowerCase());
        if (existing) {
          setHighlightId(existing.id);
          requestAnimationFrame(() => rowRefs.current[existing.id]?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
        }
      }
      return;
    }
    setAddress(''); setLabel(''); setPin('');
    // `r.address` 是服务端规范化后的地址,与 `book.addresses`(reload 完成后)里的行
    // 精确匹配 —— 用它去查这一行现在冷不冷静,而不是自己重新算一遍。
    setAddedAddress(r.address);
    // ⚠️ **不要改回 `setMsg('✅ …')`**:那是 Alert 的淡绿底淡绿字,2026-09-20(T2 #28①)已经换成
    // 下面 `addedAddress` 那条高对比度令牌写法。设计稿那一版还停在 Alert 上,不采纳。
    setIssue(null);
  }
  // 刚添加那一行的最新状态(用于成功提示要不要补一句冷静期说明)。
  const addedRow = addedAddress ? book.addresses.find((a) => a.address === addedAddress) : null;
  // 「保存地址」能不能点、按钮上写什么 —— 手机与电脑两份版面共用这一份判定(PRD 2026-09-23-pc-nfgg-desktop)。
  const saveDisabled = busy || !address.trim() || !!wrongFamily || issue?.kind === 'rateLimited' || (requirePaymentPassword && !paymentPasswordSet);
  const saveLabel = busy ? '添加中…' : wrongFamily ? '请先切换到正确链' : '保存地址';

  return (
    <>
    <div className="space-y-4 lg:hidden">
      {whitelistOnly && (
        <div className="glass-thin rounded-2xl px-4 py-3 text-xs" style={{ border: '1px solid color-mix(in srgb, var(--au-tag) 45%, transparent)' }}>
          本站开启了<b style={{ color: 'var(--au-ink)' }}>提现地址白名单</b>:只能提现到这里绑定过的地址。
          {cooldownHours > 0 && <>新地址绑定后需经过 <b style={{ color: 'var(--au-ink)' }}>{cooldownHours} 小时冷静期</b>。</>}
          <b style={{ color: 'var(--au-ink)' }}>建议提前绑好</b>,免得要提现时才发现绑不上。
        </div>
      )}

      {requirePaymentPassword && !paymentPasswordSet && (
        <div className="glass-thin rounded-2xl px-4 py-3 text-xs" style={{ border: '1px solid color-mix(in srgb, var(--au-down) 38%, transparent)' }}>
          <b style={{ color: 'var(--au-down)' }}>添加地址前需要先设置支付密码。</b>
          <span style={sub}> 这是本站的提现授权要求，设置完成后再回来绑定。</span>
          <Link href="/account/security" className="ml-1 font-bold" style={{ color: 'var(--au-tag)' }}>去账户安全设置 ›</Link>
        </div>
      )}

      <div className="glass rounded-3xl p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-extrabold">已绑定地址</h2>
          {book.reloadError && <button type="button" className="au-ghost au-btn-sm" onClick={book.reload}>重新加载</button>}
        </div>
        {book.reloadError && <div className="mt-3"><NfggStateCard compact tone="error" title="地址列表刷新失败" description={book.reloadError} actionLabel="重试" onAction={book.reload} /></div>}
        {book.loading && book.addresses.length === 0 ? (
          <p className="mt-3 text-sm" style={sub}>加载中…</p>
        ) : book.reloadError && book.addresses.length === 0 ? null : book.addresses.length === 0 ? (
          <p className="mt-3 text-sm" style={sub}>还没有绑定任何收款地址。在下方添加一个,提现时就能直接选。</p>
        ) : (
          <div className="mt-3 flex flex-col gap-2">
            {book.addresses.map((a) => (
              // 版式照设计稿「收款地址」:左边链家族方块、中间名字 + 地址 + 状态、右边复制 / 删除。
              // ⚠️ **冷静期那一行仍然读服务端算好的 `a.cooling` / `a.coolingLabel`** ——
              // 设计稿那一版在客户端按 `createdAt + cooldownHours` 重算,而整句的口径
              // (哪些地址算、按租户时区怎么显示)2026-09-20(T53)已经收到服务端一份,
              // 客户端再算一遍就是两套口径:提现被拒时说「还差 3 小时」而这里写「还剩 17 小时」,
              // 两处代码单看都对。本项目明令玩家端不自己算这类口径。
              <div
                key={a.id}
                className="glass-thin flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 transition"
                data-highlighted={a.address === addedAddress || undefined}
              >
                <span className="au-seg shrink-0" data-outline="true">{a.family === 'TRON' ? 'Tron' : 'EVM'}</span>
                <span className="min-w-0 flex-1">
                  {/* **自动记入那句备注不当「名字」显示**(T2 走查 #28②):它是来源说明,不是玩家起的名字。
                      判定走纯层 `isAutoRecordedLabel`,提现页的选择按钮用同一个函数,不许各判一次。 */}
                  {a.label && (
                    isAutoRecordedLabel(a.label)
                      ? <span className="au-seg" data-outline="true" style={{ color: 'var(--au-sub)' }}>自动记入</span>
                      : <b className="block truncate text-xs font-bold">{a.label}</b>
                  )}
                  <span className="block break-all font-mono text-xs" style={{ color: 'var(--au-tag)' }}>{a.address}</span>
                  {a.cooling && a.coolingLabel
                    ? <small className="mt-1 block text-[10.5px] font-semibold" style={{ color: 'var(--au-down)' }} data-cooling="1">{a.coolingLabel}</small>
                    : <small className="mt-1 block text-[10.5px]" style={{ color: 'var(--au-up)' }}>可提现</small>}
                </span>
                <CopyButton value={a.address} label="复制" />
                <button type="button" onClick={() => setDelId(a.id)} className="au-ghost au-btn-sm" style={{ color: 'var(--au-down)' }}>删除</button>
              </div>
            ))}
          </div>
        )}
      </div>

      <form onSubmit={submit} className="glass space-y-4 rounded-3xl p-5 sm:p-6">
        <h2 className="text-base font-extrabold">添加收款地址</h2>
        <div>
          <span className="mb-1.5 block text-xs font-semibold" style={sub}>选择链</span>
          <div className="flex flex-wrap gap-2">
            {FAMILIES.map((f) => (
              <button type="button" key={f.key} onClick={() => changeFamily(f.key)} className="au-seg" data-outline="true" data-active={family === f.key}>{f.label}</button>
            ))}
          </div>
          <p className="mt-1.5 text-xs" style={sub}>{fam.hint}</p>
        </div>
        <div>
          <span className="mb-1.5 block text-xs font-semibold" style={sub}>地址</span>
          <input
            className="au-input font-mono text-sm"
            style={issue?.kind === 'invalidAddress' || issue?.kind === 'duplicateAddress' ? { borderColor: 'var(--au-down)' } : undefined}
            placeholder={fam.placeholder} value={address} onChange={(e) => changeAddress(e.target.value)}
            name="new-payout-address" autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-form-type="other" />
          {wrongFamily && (
            <div className="mt-2 flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-xs" style={{ background: 'color-mix(in srgb, var(--au-gold) 12%, transparent)', color: 'var(--au-ink)' }}>
              <span>检测到这是 {wrongFamily === 'TRON' ? 'Tron' : 'EVM'} 地址，当前选错链了。</span>
              <button type="button" className="shrink-0 font-bold" style={{ color: 'var(--au-tag)' }} onClick={() => changeFamily(wrongFamily)}>
                切到 {wrongFamily === 'TRON' ? 'Tron' : 'EVM'} 链
              </button>
            </div>
          )}
          {issue?.kind === 'invalidAddress' && <p className="mt-1.5 text-xs" style={{ color: 'var(--au-down)' }}>{issue.text}，请核对后重试。</p>}
          {issue?.kind === 'duplicateAddress' && (
            <p className="mt-1.5 text-xs" style={{ color: 'var(--au-down)' }}>
              这个地址已经绑定过。{highlightId ? '已为你定位到上方记录。' : '请刷新上方列表确认。'}
            </p>
          )}
        </div>
        <div>
          <span className="mb-1.5 block text-xs font-semibold" style={sub}>备注(可选)</span>
          <input className="au-input text-sm" placeholder="如「我的欧易」" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} />
        </div>
        <div>
          <span className="mb-1.5 block text-xs font-semibold" style={sub}>支付密码{paymentPasswordSet ? '' : '(若已设置)'}</span>
          <PinInput value={pin} onChange={(next) => { setPin(next); if (issue?.kind === 'wrongPin' || issue?.kind === 'missingPin' || issue?.kind === 'rateLimited') setIssue(null); }} ariaLabel="支付密码" disabled={requirePaymentPassword && !paymentPasswordSet} placeholder="支付密码" />
          {issue?.kind === 'missingPin' && <p className="mt-1.5 text-xs" style={{ color: 'var(--au-down)' }}>请输入 6 位支付密码后再保存。</p>}
          {issue?.kind === 'wrongPin' && <p className="mt-1.5 text-xs" style={{ color: 'var(--au-down)' }}>支付密码不正确，已清空，请重新输入。</p>}
        </div>
        {/* 成功提示改成读得清的对比度(T2 走查 #28①):`Alert` 的 success 变体是淡绿底淡绿字
            (`src/components/ui/Alert.tsx` 的 `#7CEBAC` on `rgba(61,220,132,.10)`,裸十六进制、
            对比度低),全站的错误提示仍走它、不动;这里的成功提示改用与充值页「已到账」同一套
            令牌写法(`DepositForm.tsx`:`color-mix(in srgb, var(--au-up) …)`),字更深、底更实。
            冷静期状态从 reload 之后的 `book.addresses` 现查,不自己算。 */}
        {addedAddress && (
          <div className="rounded-xl px-3 py-2.5 text-sm font-bold"
            style={{ background: 'color-mix(in srgb, var(--au-up) 16%, transparent)', color: 'var(--au-up)', border: '1px solid color-mix(in srgb, var(--au-up) 38%, transparent)' }}>
            地址已添加
            {addedRow?.cooling && addedRow.coolingLabel && (
              <p className="mt-1 text-xs font-normal leading-relaxed">这个新地址需等待冷静期后才能提现到它 —— {addedRow.coolingLabel}</p>
            )}
          </div>
        )}
        <Alert msg={msg} />
        {issue?.kind === 'setupPin' && (
          <NfggStateCard compact tone="error" title="还没有支付密码" description="本站要求先设置支付密码，完成后才能绑定收款地址。" />
        )}
        {issue?.kind === 'rateLimited' && (
          <NfggStateCard compact tone="error" title="操作暂时受限" description="尝试次数过多，请稍后再试；修改输入后可重新提交。" />
        )}
        {issue?.kind === 'internalAddress' && (
          <NfggStateCard compact tone="error" title="不能绑定本站充值地址" description="转到该地址会被系统当成一笔新充值，可能形成资金循环，因此不能作为你的提现收款地址。" />
        )}
        {issue?.kind === 'generic' && (
          <NfggStateCard compact tone="error" title="地址保存失败" description={issue.text} />
        )}
        {issue?.kind === 'setupPin' && <Link href="/account/security" className="au-ghost flex w-full justify-center">去账户安全设置</Link>}
        <p className="text-xs" style={{ color: 'var(--au-down)' }}>⚠️ 请填对应链的地址,转错链/错址不可追回。</p>
        <button className="au-btn w-full" disabled={saveDisabled}>{saveLabel}</button>
      </form>
    </div>

    {/* ════ 电脑端(≥1024px)版面 —— 原型 NFGG-PC-收款地址:白名单提示 · 两列地址卡 · 添加表单(链二选一卡片)════
        **两套并存,写明三件事**(合入清单第 6 条):
        · 共用的口径只有一份:数据与加 / 删全走上面同一个 `book`(useAddressBook)与同一组 state / `submit` /
          `setDelId`;冷静期整句仍是服务端给的 `a.coolingLabel`;自动记入判定仍是 `isAutoRecordedLabel`;
          保存按钮的可点判定与文案是上面的 `saveDisabled` / `saveLabel`;删除确认弹窗两端同一个(下方 Modal)。
        · 刻意不同的只有版面:手机是单列行式(NFGG H5 原型),电脑是两列卡片 + 链选择卡片(NFGG PC 原型)。
        · 收敛条件:两端原型改成同一种版面时,删掉其中一份 JSX。
        手机那一份(上面)只多了一个 `lg:hidden`,其余一个字没动。 */}
    <div className="pc-addr-page hidden lg:block">
      {whitelistOnly && (
        <p className="pc-mem-note mb-[14px]" data-tone="warn">
          本站开启了<b>提现地址白名单</b>:只能提现到这里绑定过的地址。
          {cooldownHours > 0 && <>新地址绑定后需经过 <b>{cooldownHours} 小时冷静期</b>。</>}
          <b>建议提前绑好</b>,免得要提现时才发现绑不上。
        </p>
      )}
      {requirePaymentPassword && !paymentPasswordSet && (
        <p className="pc-mem-note mb-[14px]" data-tone="bad">
          <b>添加地址前需要先设置支付密码。</b> 这是本站的提现授权要求，设置完成后再回来绑定。
          <Link href="/account/security" className="ml-1 font-bold underline">去账户安全设置 ›</Link>
        </p>
      )}

      <div className="pc-mem-card">
        <h3 className="pc-mem-h3">
          已绑定地址
          {book.reloadError
            ? <button type="button" className="pc-mem-ghost ml-auto" onClick={book.reload}>重新加载</button>
            : <small>{book.addresses.length} 个</small>}
        </h3>
        {book.reloadError && <div className="mb-3"><NfggStateCard compact tone="error" title="地址列表刷新失败" description={book.reloadError} actionLabel="重试" onAction={book.reload} /></div>}
        {book.loading && book.addresses.length === 0 ? (
          <div className="pc-addr-list"><div className="pc-mem-skel h-[128px]" /><div className="pc-mem-skel h-[128px]" /></div>
        ) : book.reloadError && book.addresses.length === 0 ? null : book.addresses.length === 0 ? (
          <div className="pc-mem-empty"><span className="pc-eg"><NfggInboxOutlined /></span>还没有绑定任何收款地址。在下方添加一个,提现时就能直接选。</div>
        ) : (
          <div className="pc-addr-list">
            {book.addresses.map((a) => {
              const f = FAMILIES.find((x) => x.key === a.family) ?? FAMILIES[0];
              return (
                <div key={a.id} className="pc-acard" data-highlighted={a.address === addedAddress || a.id === highlightId || undefined}>
                  <div className="pc-acard-ch">
                    <em>{f.label}</em>
                    {a.label && (
                      isAutoRecordedLabel(a.label)
                        ? <span className="pc-mem-st" data-tone="mut">自动记入</span>
                        : <b>{a.label}</b>
                    )}
                    <small>{f.hint} · {t.date(a.createdAt)} 绑定</small>
                  </div>
                  <code>{a.address}</code>
                  {a.cooling && a.coolingLabel
                    ? <small className="pc-acard-st block" style={{ color: 'var(--au-down)' }} data-pc-cooling="1">{a.coolingLabel}</small>
                    : <small className="pc-acard-st block" style={{ color: 'var(--au-up)' }}>可提现</small>}
                  <div className="pc-acard-acts">
                    <CopyButton value={a.address} label="复制" />
                    <button type="button" className="pc-mem-ghost" data-danger="true" onClick={() => setDelId(a.id)}>删除</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <form onSubmit={submit} className="pc-mem-card">
        <h3 className="pc-mem-h3">添加收款地址</h3>
        <div className="pc-mem-stack">
          <div className="pc-mem-fld2">
            <span className="pc-mem-al">选择链</span>
            <div className="pc-chainpick">
              {FAMILIES.map((f) => (
                <button type="button" key={f.key} className="pc-mem-net" data-on={family === f.key} onClick={() => changeFamily(f.key)}>
                  <b>{f.label}</b><small>{f.hint}</small>
                </button>
              ))}
            </div>
          </div>
          <div className="pc-mem-fld2">
            <span className="pc-mem-al">地址</span>
            <span className="pc-mem-fld" data-bad={issue?.kind === 'invalidAddress' || issue?.kind === 'duplicateAddress'}>
              <input className="pc-mono" placeholder={`${fam.placeholder} (${family === 'TRON' ? 'Tron' : 'EVM'} 地址)`} value={address}
                onChange={(e) => changeAddress(e.target.value)}
                autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-form-type="other" aria-label="地址" />
            </span>
            {wrongFamily && (
              <div className="mt-2 flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-xs" style={{ background: 'color-mix(in srgb, var(--au-gold) 12%, transparent)', color: 'var(--au-ink)' }}>
                <span>检测到这是 {wrongFamily === 'TRON' ? 'Tron' : 'EVM'} 地址，当前选错链了。</span>
                <button type="button" className="shrink-0 font-bold" style={{ color: 'var(--au-tag)' }} onClick={() => changeFamily(wrongFamily)}>
                  切到 {wrongFamily === 'TRON' ? 'Tron' : 'EVM'} 链
                </button>
              </div>
            )}
            {issue?.kind === 'invalidAddress' && <small className="pc-mem-ah" style={{ color: 'var(--au-down)' }}>{issue.text}，请核对后重试。</small>}
            {issue?.kind === 'duplicateAddress' && (
              <small className="pc-mem-ah" style={{ color: 'var(--au-down)' }}>
                这个地址已经绑定过。{highlightId ? '已为你定位到上方记录。' : '请刷新上方列表确认。'}
              </small>
            )}
          </div>
          <div className="pc-mem-fld2">
            <span className="pc-mem-al">备注(可选)</span>
            <span className="pc-mem-fld"><input placeholder="如「我的欧易」" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} aria-label="备注" /></span>
          </div>
          <div className="pc-mem-fld2">
            <span className="pc-mem-al">支付密码{paymentPasswordSet ? '' : '(若已设置)'}</span>
            <PinInput value={pin} onChange={(next) => { setPin(next); if (issue?.kind === 'wrongPin' || issue?.kind === 'missingPin' || issue?.kind === 'rateLimited') setIssue(null); }} ariaLabel="支付密码" disabled={requirePaymentPassword && !paymentPasswordSet} placeholder="支付密码" className="pc-wallet-pin" />
            {issue?.kind === 'missingPin' && <small className="pc-mem-ah" style={{ color: 'var(--au-down)' }}>请输入 6 位支付密码后再保存。</small>}
            {issue?.kind === 'wrongPin' && <small className="pc-mem-ah" style={{ color: 'var(--au-down)' }}>支付密码不正确，已清空，请重新输入。</small>}
          </div>
          <p className="pc-mem-note" data-tone="warn">⚠️ 请填对应链的地址,转错链/错址不可追回。</p>
          <div><button className="pc-mem-bigbtn" style={{ width: 'auto', padding: '0 28px' }} disabled={saveDisabled}>{saveLabel}</button></div>
          {addedAddress && (
            <p className="pc-mem-note" data-tone="good">
              地址已添加
              {addedRow?.cooling && addedRow.coolingLabel && <> · 这个新地址需等待冷静期后才能提现到它 —— {addedRow.coolingLabel}</>}
            </p>
          )}
          <Alert msg={msg} />
          {issue?.kind === 'setupPin' && (
            <NfggStateCard compact tone="error" title="还没有支付密码" description="本站要求先设置支付密码，完成后才能绑定收款地址。" />
          )}
          {issue?.kind === 'rateLimited' && (
            <NfggStateCard compact tone="error" title="操作暂时受限" description="尝试次数过多，请稍后再试；修改输入后可重新提交。" />
          )}
          {issue?.kind === 'internalAddress' && (
            <NfggStateCard compact tone="error" title="不能绑定本站充值地址" description="转到该地址会被系统当成一笔新充值，可能形成资金循环，因此不能作为你的提现收款地址。" />
          )}
          {issue?.kind === 'generic' && (
            <NfggStateCard compact tone="error" title="地址保存失败" description={issue.text} />
          )}
          {issue?.kind === 'setupPin' && <Link href="/account/security" className="pc-mem-ghost">去账户安全设置</Link>}
        </div>
      </form>
    </div>

      {/* 删除确认。**要支付密码**(设过的前提下)—— 与添加同一道闸,
          理由见接口那侧:同一张表上的两个动作待遇不该不同。 */}
      {delId && (
        <Modal open title="删除收款地址" onClose={() => { setDelId(null); setDelPin(''); setDelMsg(null); }}>
          <div className="space-y-3">
            {/* 冷静期的说明按新定义写(2026-09-20 T53):判据从「绑了多久」换成
                「有没有成功提到过它」,所以「重新添加还要重新过冷静期」这句原话只对一半 ——
                已经提过的地址删了再加回来仍然直接可用。两种情况分开说。 */}
            <p className="text-xs leading-relaxed" style={sub}>
              删除后这个地址不再出现在提现页。已经用它提现过的地址,删掉再加回来仍可直接提现;
              从没提现成功过的地址,删掉后再提现会重新开始计算新地址冷静期。
              {whitelistOnly && ' 本站开启了提现白名单 —— 删掉之后不再绑回来就不能提现到这个地址。'}
            </p>
            <div>
              {/* **支付密码的输入只有一份实现**(`PinInput`)—— 四个入口不许各写各的。
                  第一版这里写了个裸 input,被守卫当场抓住:各写一遍的形态是
                  某一处的位数/键盘类型/遮挡与别处不一样,而每一处单看都对。 */}
              <span className="mb-1.5 block text-xs font-semibold" style={sub}>支付密码(如已设置)</span>
              <PinInput value={delPin} onChange={setDelPin} ariaLabel="支付密码" placeholder="支付密码" className="pc-wallet-pin" />
            </div>
            <Alert msg={delMsg} />
            <button type="button" className="au-btn w-full" style={{ background: 'var(--au-down)' }} disabled={delBusy} onClick={confirmDelete}>
              {delBusy ? '删除中…' : '确认删除'}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
