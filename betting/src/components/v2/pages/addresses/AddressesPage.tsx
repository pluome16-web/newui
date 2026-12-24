'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import { PinInput } from '@/components/ui/PinInput';
import { copyText } from '@/components/ui/clipboard';
import { useAddressBook, type AddressBook } from '@/components/wallet/addressBook';
import { addressSaveState, createAddressForm, createAddressRemoval } from '@/components/wallet/addressBookFlow';
import {
  ADDRESS_FAMILIES, ADDRESS_TEXT, SETUP_PIN_NOTICE, addressIssueView, familyOfAddress, pinHint, removeNote, switchFamilyText, whitelistNotice, wrongFamilyText,
} from '@/components/wallet/addressBookPresentation';
import type { SavedAddr } from '@/components/wallet/fields';
import { copiedMsg } from '@/lib/accountSecurityFlow';
import { isAutoRecordedLabel } from '@/lib/withdrawalCooldownSpec';
import { V2_NETWORK_ERROR } from '@/lib/v2/api';
import { v2LoginHref } from '@/lib/v2/nextPath';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Empty, V2Failed, V2Field, V2Filters, V2Loading } from '../../common/V2Kit';
import { v2AddressSend } from './addressSend';

type Props = { whitelistOnly: boolean; cooldownHours: number; requirePaymentPassword: boolean; paymentPasswordSet: boolean };

const rowId = (id: string) => `v2s-addr-${id}`;
const CHAINS = ADDRESS_FAMILIES.map((f) => ({ v: f.key, l: f.label }));

/**
 * 钱包管理 = 收款地址(T06)。数据、流程、提示语与旧站同一份(`components/wallet/addressBook*.ts`),这里只管外观。
 * 冷静期只显示服务端给的整句 `coolingLabel`;支付密码只在内存:添加表单离开页面即清空,删除在弹层里、关掉即清空。
 */
export function AddressesPage({ whitelistOnly, cooldownHours, requirePaymentPassword, paymentPasswordSet }: Props) {
  const router = useRouter();
  const here = usePathname();
  const { openPanel, closePanel, notice } = useV2Surfaces();
  const [send] = useState(() => v2AddressSend(() => router.replace(v2LoginHref(here))));
  const { addresses, loaded, reloadError, failure, reload, book } = useAddressBook(send);
  const [s, form] = useSecurityFlow((on) => createAddressForm(book, on));
  const { wrongFamily, needSetup, saveDisabled, saveLabel } = addressSaveState(s, { requirePaymentPassword, paymentPasswordSet });

  // 弹层画在外壳上,换页不会自己关 —— 离开这一页时关掉,里面填的支付密码一起清空。
  useEffect(() => () => closePanel(), [closePanel]);
  // 去安全中心设好支付密码再退回来,拿到的可能是设之前那一份页面 —— 还显示「没设」就向服务端重取一次。
  useEffect(() => { if (needSetup) router.refresh(); }, [needSetup, router]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await form.submit();
    if (!r || !('duplicateId' in r)) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(rowId(r.duplicateId))?.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  }
  const askRemove = (a: SavedAddr) => openPanel({
    title: '删除收款地址',
    body: <RemoveForm book={book} row={a} whitelistOnly={whitelistOnly} onRemoved={(live) => { if (live) closePanel(); notice('收款地址已删除'); }} />,
  });

  const say = addressIssueView(s.issue, !!s.highlightId);
  const family = familyOfAddress(s.family);
  const added = s.addedAddress ? addresses.find((a) => a.address === s.addedAddress) : null;
  return (
    <V2Subpage title="钱包管理">
      {whitelistOnly ? <p className="v2s-sec-msg v2s-sec-nudge" data-tone="wait">{whitelistNotice(cooldownHours)}</p> : null}
      {needSetup ? (
        <p className="v2s-sec-msg v2s-sec-nudge" data-tone="bad">{SETUP_PIN_NOTICE}<SetupLink /></p>
      ) : null}
      <V2Card>
        <h2 className="v2s-addr-title">已绑定地址</h2>
        {!loaded ? (failure ? <V2Failed error={{ status: failure.status, message: failure.error || V2_NETWORK_ERROR }} onRetry={() => void reload()} /> : <V2Loading />) : (
          <>
            {reloadError ? <div className="v2s-addr-stale" role="alert"><p>{reloadError}</p><V2Button tone="secondary" onClick={() => void reload()}>重试</V2Button></div> : null}
            {addresses.length === 0 ? <V2Empty title={ADDRESS_TEXT.emptyTitle} text={ADDRESS_TEXT.emptyText} /> : (
              <ul className="v2s-addrs">
                {addresses.map((a) => <AddressRow key={a.id} a={a} on={a.id === s.highlightId || a.address === s.addedAddress} onRemove={() => askRemove(a)} />)}
              </ul>
            )}
          </>
        )}
      </V2Card>
      <V2Card>
        <form className="v2s-addr-form" onSubmit={submit}>
          <h2 className="v2s-addr-title">添加收款地址</h2>
          <div className="v2s-field">
            <span>选择链</span>
            <V2Filters label="选择链" items={CHAINS} value={s.family} onChange={form.setFamily} />
            <p className="v2s-field-note">{family.hint}</p>
          </div>
          <V2Field label="地址" name="new-payout-address" placeholder={family.placeholder} value={s.address} error={say.address} onChange={(e) => form.setAddress(e.target.value)}
            autoComplete="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-form-type="other" />
          {wrongFamily ? (
            <p className="v2s-sec-msg" data-tone="wait" role="status">
              {wrongFamilyText(wrongFamily)}
              <button type="button" className="v2s-link" onClick={() => form.setFamily(wrongFamily)}>{switchFamilyText(wrongFamily)}</button>
            </p>
          ) : null}
          <V2Field label="备注(可选)" placeholder="如「我的欧易」" maxLength={40} autoComplete="off" value={s.label} onChange={(e) => form.setLabel(e.target.value)} />
          <div className="v2s-field">
            <label htmlFor="v2s-addr-pin">支付密码{pinHint(paymentPasswordSet)}</label>
            <PinInput id="v2s-addr-pin" className="v2s-pin" ariaLabel="支付密码" value={s.pin} onChange={form.setPin} disabled={needSetup} />
            {say.pin ? <p className="v2s-field-note" data-tone="bad" role="alert">{say.pin}</p> : null}
          </div>
          {say.card ? (
            <p className="v2s-sec-msg" data-tone="bad" role="alert"><b>{say.card.title}</b><br />{say.card.description}{s.issue?.kind === 'setupPin' ? <SetupLink /> : null}</p>
          ) : null}
          {s.addedAddress ? (
            <p className="v2s-sec-msg" data-tone="ok" role="status"><b>地址已添加</b>{added?.cooling && added.coolingLabel ? <><br />{ADDRESS_TEXT.addedCooling}{added.coolingLabel}</> : null}</p>
          ) : null}
          <p className="v2s-field-note v2s-addr-warn">{ADDRESS_TEXT.warn}</p>
          <V2Button type="submit" busy={s.busy} disabled={saveDisabled}>{saveLabel}</V2Button>
        </form>
      </V2Card>
    </V2Subpage>
  );
}

function SetupLink() {
  return <button type="button" className="v2s-link" data-action="info/安全中心">去账户安全设置 ›</button>;
}

/** 列表里的一条。冷静期那句原样显示服务端给的整句,不自己算。 */
export function AddressRow({ a, on, onRemove }: { a: SavedAddr; on: boolean; onRemove: () => void }) {
  const t = useSiteTime();
  const { notice } = useV2Surfaces();
  return (
    <li id={rowId(a.id)} className="v2s-addr" data-highlighted={on || undefined}>
      <div>
        <em>{familyOfAddress(a.family).short}</em>
        {/* 自动记入的那句备注是来源说明,不当名字显示(与旧站同一个判定) */}
        {a.label ? (isAutoRecordedLabel(a.label) ? <em>自动记入</em> : <b>{a.label}</b>) : null}
        <code>{a.address}</code>
        <small data-cooling={a.cooling || undefined}>{a.cooling && a.coolingLabel ? a.coolingLabel : '可提现'}</small>
        <small className="v2s-addr-date">{t.date(a.createdAt)} 绑定</small>
      </div>
      <div className="v2s-addr-acts">
        <V2Button tone="secondary" onClick={async () => notice(copiedMsg(await copyText(a.address)).text)}>复制</V2Button>
        <V2Button tone="secondary" onClick={onRemove}>删除</V2Button>
      </div>
    </li>
  );
}

/** 删除确认(弹层内容)。弹层关掉 = 组件卸载 = 支付密码清空;`live` = 办成时弹层还开着。 */
export function RemoveForm({ book, row, whitelistOnly, onRemoved }: { book: Pick<AddressBook, 'remove'>; row: SavedAddr; whitelistOnly: boolean; onRemoved: (live: boolean) => void }) {
  const [s, flow] = useSecurityFlow((on) => createAddressRemoval(book, on, row.id));
  const { wide } = useV2Surfaces();
  return (
    <div className={`v2s v2s-sheet${wide ? '' : ' v2s-sheet-phone'}`}>
      <p className="v2s-addr-gone"><code>{row.address}</code></p>
      <p>{removeNote(whitelistOnly)}</p>
      <div className="v2s-field">
        <label htmlFor="v2s-addr-del-pin">支付密码(如已设置)</label>
        <PinInput id="v2s-addr-del-pin" className="v2s-pin" ariaLabel="支付密码" value={s.pin} onChange={flow.setPin} />
      </div>
      {s.msg ? <p className="v2s-sec-msg" data-tone="bad" role="alert">{s.msg}</p> : null}
      <V2Button busy={s.busy} onClick={async () => { const r = await flow.confirm(); if (r?.ok) onRemoved(r.live); }}>{s.busy ? '删除中…' : '确认删除'}</V2Button>
    </div>
  );
}
