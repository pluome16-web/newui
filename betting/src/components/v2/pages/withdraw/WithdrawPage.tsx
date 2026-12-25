'use client';

import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import { PinInput } from '@/components/ui/PinInput';
import { useAddressBook, type AddressBook } from '@/components/wallet/addressBook';
import { addressSaveState, createAddressForm } from '@/components/wallet/addressBookFlow';
import {
  SETUP_PIN_NOTICE, addressIssueView, familyOfAddress, pinHint, visibleAddressFamily, wrongFamilyText, type AddressFamilyKey,
} from '@/components/wallet/addressBookPresentation';
import { famOf, type SavedAddr } from '@/components/wallet/fields';
import { useWithdraw } from '@/components/wallet/useWithdraw';
import type { WithdrawFlow, WithdrawOrder, WithdrawState } from '@/components/wallet/withdrawFlow';
import {
  addressPlaceholder, chargedFee, networkName, newAddressWait, ratioAmount, ratioLabel, rulesLine, whitelistEmptyText, withdrawFacts, withdrawPreview, withdrawProgress,
  WITHDRAW_RATIOS, WITHDRAW_TEXT,
} from '@/components/wallet/withdrawView';
import { formatUsd } from '@/lib/money';
import { V2_NETWORK_ERROR, v2WalletHistory } from '@/lib/v2/api';
import { V2_SUPPORT_ACTION } from '@/lib/v2/entries';
import { V2_HOME, v2LoginHref } from '@/lib/v2/nextPath';
import { recordStatusOf, type WalletHistoryItem } from '@/lib/walletHistoryView';
import { WITHDRAW_CLOSED_MSG } from '@/lib/withdrawNotice';
import { isAutoRecordedLabel } from '@/lib/withdrawalCooldownSpec';
import { useV2BalanceChange, useV2Query } from '../../common/useV2Data';
import { useV2Action, useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Empty, V2Failed, V2Field, V2Filters, V2Loading, V2Tip } from '../../common/V2Kit';
import { v2AddressSend } from '../addresses/addressSend';
import { v2WithdrawSend } from './withdrawSend';

/** 「提款记录」去资金明细的提现分类。 */
const RECORDS = { label: '提款记录', action: 'withdraw-records' };

type Book = Pick<ReturnType<typeof useAddressBook>, 'addresses' | 'loaded' | 'failure' | 'reload' | 'book'>;

/**
 * 提款(T08)。流程、幂等钥匙、规则的话跟旧站同一份(`components/wallet/withdrawFlow.ts` · `withdrawView.ts`),
 * 地址簿也是同一份,这里只管外观。金额、限额、冷静期、白名单、支付密码全由服务端判,拒绝时原样显示那句话。
 */
export function WithdrawPage({ resetNotice }: { resetNotice: string | null }) {
  const router = useRouter();
  const here = usePathname();
  const { closePanel } = useV2Surfaces();
  const gone = () => router.replace(v2LoginHref(here));
  const [send] = useState(() => v2WithdrawSend(gone));
  const [addressSend] = useState(() => v2AddressSend(gone));
  const [s, flow] = useWithdraw(send);
  const book = useAddressBook(addressSend);
  useV2Action(RECORDS.action, () => router.push(`${V2_HOME}/funds?type=withdraw`));
  useV2BalanceChange(flow.refreshBalance);
  // 添加地址的弹层画在外壳上,换页不会自己关 —— 离开时关掉,里面填的支付密码一起清空。
  useEffect(() => () => closePanel(), [closePanel]);

  return (
    <V2Subpage title="提款" right={RECORDS}>
      {resetNotice ? <p className="v2s-sec-msg v2s-sec-nudge" data-tone="wait">{resetNotice}</p> : null}
      <WithdrawBody s={s} flow={flow} book={book} />
    </V2Subpage>
  );
}

export function WithdrawBody({ s, flow, book }: { s: WithdrawState; flow: WithdrawFlow; book: Book }) {
  if (!s.loaded) {
    return (
      <V2Card>
        {s.failure ? <V2Failed error={{ status: s.failure.status, message: s.failure.error || V2_NETWORK_ERROR }} onRetry={() => void flow.load()} /> : <V2Loading />}
      </V2Card>
    );
  }
  if (withdrawFacts(s).closed) {
    return (
      <V2Card>
        <V2Empty title={WITHDRAW_CLOSED_MSG} text={WITHDRAW_TEXT.closedSafe}><V2Button data-action={V2_SUPPORT_ACTION}>联系客服</V2Button></V2Empty>
      </V2Card>
    );
  }
  if (s.done) return <V2Card><Done d={s.done} s={s} onAgain={flow.again} /></V2Card>;
  return <WithdrawFields s={s} flow={flow} book={book} />;
}

function WithdrawFields({ s, flow, book }: { s: WithdrawState; flow: WithdrawFlow; book: Book }) {
  const { openPanel, closePanel, notice } = useV2Surfaces();
  const { net, needSetup } = withdrawFacts(s);
  const family = famOf(s.network) as AddressFamilyKey;
  const preview = withdrawPreview(s.amount, s.rules);
  const rules = rulesLine(s.rules);
  const typed = visibleAddressFamily(s.address);

  async function submit(e: FormEvent) {
    e.preventDefault();
    // 没收到结果时钱可能已经冻结:这一页与顶栏的余额都重取一次,别让同一屏出现两个数。
    if ((await flow.submit()) !== 'lost') return;
    void flow.refreshBalance();
    window.dispatchEvent(new Event('wallet:changed'));
  }
  function pickNetwork(network: string) {
    // 换到另一族链,上一族的地址不能留着:留着就是把 T 地址提交给以太坊。
    if (famOf(network) !== family) flow.setAddress('');
    flow.setNetwork(network);
  }
  const add = () => openPanel({
    title: `添加 ${familyOfAddress(family).short} 收款地址`,
    body: (
      <AddAddress book={book.book} family={family} need={{ requirePaymentPassword: !!s.rules?.requirePaymentPassword, paymentPasswordSet: s.hasPin }}
        onAdded={(address) => { flow.setAddress(address); closePanel(); notice('收款地址已添加,并填进收款地址'); }} />
    ),
  });

  return (
    <form className="v2s-wd" onSubmit={submit} autoComplete="off">
      <V2Card>
        <p className="v2s-wd-balance"><span>可提余额</span><b>{s.balanceLoaded ? formatUsd(s.balance) : '—'}</b></p>
        <V2Field label="提款金额(USD)" name="withdraw-amount" inputMode="decimal" placeholder="0.00" value={s.amount} onChange={(e) => flow.setAmount(e.target.value)}
          autoComplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" />
        <div className="v2s-wd-ratios" role="group" aria-label="按余额比例填金额">
          {WITHDRAW_RATIOS.map(([num, den]) => (
            <V2Button key={den} tone="secondary" disabled={!s.balanceLoaded} onClick={() => flow.setAmount(ratioAmount(s.balance, num, den))}>{ratioLabel(num, den)}</V2Button>
          ))}
        </div>
        {preview ? (
          <dl className="v2s-wd-rows" aria-live="polite">
            <div><dt>手续费</dt><dd>{preview.hasFee ? formatUsd(preview.fee) : '免手续费'}</dd></div>
            <div><dt>预计到账</dt><dd><b>{formatUsd(preview.net)}</b></dd></div>
          </dl>
        ) : null}
        {rules ? <V2Tip>{rules}</V2Tip> : null}
      </V2Card>

      <V2Card>
        <div className="v2s-field">
          <span>提款网络</span>
          <V2Filters label="提款网络" items={s.networks.map((n) => ({ v: n.network, l: networkName(n) }))} value={s.network ?? ''} onChange={pickNetwork} />
          {net ? <p className="v2s-field-note">这条链只提 {net.token},换币请换一条链。</p> : null}
        </div>
        <Address s={s} flow={flow} book={book} family={family} />
        {typed && typed !== family ? <p className="v2s-sec-msg v2s-wd-gap" data-tone="wait" role="status">{wrongFamilyText(typed)}</p> : null}
        <p className="v2s-field-note v2s-wd-warn">{WITHDRAW_TEXT.wrongChain}</p>
        <V2Button tone="secondary" onClick={add}>＋ 添加收款地址到地址簿</V2Button>
      </V2Card>

      <V2Card>
        {needSetup ? (
          <p className="v2s-sec-msg v2s-wd-gap" data-tone="bad">
            <b>{WITHDRAW_TEXT.setupTitle}</b>{WITHDRAW_TEXT.setupText}
            <button type="button" className="v2s-link" data-action="info/安全中心">{WITHDRAW_TEXT.setupAct} ›</button>
          </p>
        ) : s.hasPin || s.needPin || s.rules?.requirePaymentPassword ? (
          <div className="v2s-field">
            <label htmlFor="v2s-wd-pin">支付密码</label>
            <PinInput id="v2s-wd-pin" className="v2s-pin" ariaLabel="支付密码" value={s.pin} onChange={flow.setPin} />
          </div>
        ) : null}
        {s.msg ? <p className="v2s-sec-msg v2s-wd-gap" data-tone="bad" role="alert">{s.msg}</p> : null}
        {(s.unsure || s.duplicate) && !s.busy ? <Unsure lost={s.unsure} /> : null}
        <V2Button type="submit" busy={s.busy} disabled={needSetup || !s.key || !s.amount.trim() || !s.address.trim()}>{s.busy ? '处理中…' : '提交提款'}</V2Button>
        <V2Tip>提交后金额立即冻结。{WITHDRAW_TEXT.review}</V2Tip>
      </V2Card>
    </form>
  );
}

/** 收款地址:地址簿里这一族的(点一条就填上)+ 手填。白名单开着时没有手填框。 */
function Address({ s, flow, book, family }: { s: WithdrawState; flow: WithdrawFlow; book: Book; family: AddressFamilyKey }) {
  const wait = s.cooldownHours && s.cooldownHours > 0 ? newAddressWait(s.cooldownHours) : null;
  const saved = book.addresses.filter((a) => a.family === family);
  return (
    <div className="v2s-field">
      <span>收款地址({familyOfAddress(family).short})</span>
      {wait ? <p className="v2s-field-note">{wait.before}<b>{wait.hours}</b>{wait.after}</p> : null}
      {book.failure ? (
        <p className="v2s-field-note" data-tone="bad" role="alert">地址簿没取到。<button type="button" className="v2s-link" onClick={() => void book.reload()}>重试</button></p>
      ) : null}
      {saved.length > 0 ? (
        <div className="v2s-wd-book" role="radiogroup" aria-label="从地址簿选">
          {saved.map((a) => <SavedRow key={a.id} a={a} on={a.address === s.address} onPick={() => flow.setAddress(a.address)} />)}
        </div>
      ) : null}
      {!s.whitelistOnly ? (
        <input aria-label="收款地址" name="payout-address" placeholder={addressPlaceholder(family)} value={s.address} onChange={(e) => flow.setAddress(e.target.value)}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-form-type="other" />
      ) : saved.length > 0 ? <p className="v2s-field-note">本站开启了提现地址白名单:只能提现到这里绑定过的地址。</p>
        : book.loaded ? <p className="v2s-field-note" data-tone="bad">{whitelistEmptyText(family)}</p> : null}
    </div>
  );
}

function SavedRow({ a, on, onPick }: { a: SavedAddr; on: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick}>
      {a.label && !isAutoRecordedLabel(a.label) ? <b>{a.label}</b> : null}
      <code>{a.address}</code>
      {/* 冷静期只显示服务端给的整句,不自己算 */}
      {a.cooling && a.coolingLabel ? <small>{a.coolingLabel}</small> : null}
    </button>
  );
}

/** 成功:字全来自服务端返回的那张单,不取玩家框里的。表单收起来,免得误点成第二笔。 */
function Done({ d, s, onAgain }: { d: WithdrawOrder; s: WithdrawState; onAgain: () => void }) {
  const net = s.networks.find((n) => n.network === d.network);
  return (
    <div className="v2s-wd-done" role="status">
      <h2>提款申请已提交</h2>
      <strong>{formatUsd(d.usd)}</strong>
      <p>{withdrawProgress(d.status)}</p>
      <dl className="v2s-wd-rows">
        <div><dt>手续费</dt><dd>{chargedFee(d) ? formatUsd(d.fee) : '免手续费'}</dd></div>
        <div><dt>预计到账</dt><dd><b>{d.payoutAmount} {d.payoutCurrency}</b></dd></div>
        <div><dt>网络</dt><dd>{net ? networkName(net) : d.network}</dd></div>
        <div><dt>收款地址</dt><dd>{d.toAddress}</dd></div>
      </dl>
      <V2Button data-action={RECORDS.action}>看提款记录</V2Button>
      <V2Button tone="secondary" disabled={s.busy} onClick={onAgain}>再提一笔</V2Button>
    </div>
  );
}

/**
 * 说不清这次提交成没成时:讲明白 + 把服务端记着的最近一笔提款摆出来。
 * 服务端对重复提交只回一句「请在记录中查看」,**不带原来那张单** —— 所以这里不说「这就是你那一笔」,更不拿玩家框里的金额去猜。
 */
function Unsure({ lost }: { lost: boolean }) {
  return (
    <div className="v2s-wd-unsure" role="alert">
      <p>{lost
        ? <><b>没有收到提交结果,这笔钱可能已经冻结。</b>先对一下提款记录;在这一页再点「提交提款」不会变成两笔,离开或刷新之后就不保证了。</>
        : <><b>这笔提款之前已经提交成功,没有重复建单。</b>要再提一笔,请先离开这一页再进来。</>}</p>
      <LastWithdrawal />
      <V2Button tone="secondary" data-action={RECORDS.action}>看提款记录</V2Button>
    </div>
  );
}

function LastWithdrawal() {
  const t = useSiteTime();
  const load = useCallback(() => v2WalletHistory<WalletHistoryItem>({ type: 'withdraw', limit: 1, offset: 0 }), []);
  const { phase, data } = useV2Query(load);
  if (phase === 'loading') return <p>正在取你最近的一笔提款…</p>;
  if (!data) return <p>最近的提款没取到,请打开提款记录看。</p>;
  const h = data.items[0];
  if (!h) return <p>目前没有查到提款记录。刚提交的可能还没记上,过一会儿再看。</p>;
  return (
    <dl className="v2s-wd-rows" aria-label="你最近的一笔提款">
      <div><dt>最近一笔提款</dt><dd><b>{formatUsd(h.amount)}</b> {recordStatusOf(h)?.label}</dd></div>
      <div><dt>时间</dt><dd>{t.dateTime(h.createdAt)}</dd></div>
      {h.toAddress ? <div><dt>收款地址</dt><dd>{h.toAddress}</dd></div> : null}
    </dl>
  );
}

/** 就地添加收款地址(弹层内容)。流程与「钱包管理」同一份;链跟着当前选的网络走。弹层关掉 = 组件卸载 = 支付密码清空。 */
export function AddAddress({ book, family, need, onAdded }: {
  book: AddressBook; family: AddressFamilyKey; need: { requirePaymentPassword: boolean; paymentPasswordSet: boolean }; onAdded: (address: string) => void;
}) {
  const { wide } = useV2Surfaces();
  const [s, form] = useSecurityFlow((on) => createAddressForm(book, on));
  useEffect(() => { form.setFamily(family); }, [form, family]);
  const { wrongFamily, needSetup, saveDisabled, saveLabel } = addressSaveState(s, need);
  const say = addressIssueView(s.issue, false);
  const chain = familyOfAddress(family);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const r = await form.submit();
    if (r && !('duplicateId' in r)) onAdded(r.added);
  }
  return (
    <form className={`v2s v2s-sheet${wide ? '' : ' v2s-sheet-phone'}`} onSubmit={submit} autoComplete="off">
      <V2Field label={`地址(${chain.label})`} name="new-payout-address" placeholder={chain.placeholder} value={s.address} error={say.address} onChange={(e) => form.setAddress(e.target.value)}
        autoComplete="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-form-type="other" />
      {wrongFamily ? <p className="v2s-sec-msg" data-tone="wait" role="status">{wrongFamilyText(wrongFamily)}</p> : null}
      <V2Field label="备注(可选)" placeholder="如「我的欧易」" maxLength={40} autoComplete="off" value={s.label} onChange={(e) => form.setLabel(e.target.value)} />
      <div className="v2s-field">
        <label htmlFor="v2s-wd-add-pin">支付密码{pinHint(need.paymentPasswordSet)}</label>
        <PinInput id="v2s-wd-add-pin" className="v2s-pin" ariaLabel="支付密码" value={s.pin} onChange={form.setPin} disabled={needSetup} />
        {say.pin ? <p className="v2s-field-note" data-tone="bad" role="alert">{say.pin}</p> : null}
      </div>
      {needSetup ? <p className="v2s-sec-msg" data-tone="bad">{SETUP_PIN_NOTICE}<button type="button" className="v2s-link" data-action="info/安全中心">去账户安全设置 ›</button></p> : null}
      {say.card ? <p className="v2s-sec-msg" data-tone="bad" role="alert"><b>{say.card.title}</b><br />{say.card.description}</p> : null}
      <V2Button type="submit" busy={s.busy} disabled={saveDisabled}>{saveLabel}</V2Button>
    </form>
  );
}
