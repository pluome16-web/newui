'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { copyText } from '@/components/ui/clipboard';
import { useDeposit } from '@/components/wallet/useDeposit';
import type { CryptoAddr, DepositFlow, DepositState, SgpayChannel, SgpayOrder } from '@/components/wallet/depositFlow';
import {
  contractNote, mismatchText, ORDER_ACT, ORDER_LEAVE, orderText, orderHead, orderPhase, payQrKeep, payRows, RESCAN_TEXT, tokenNote, usePayQr, wrongTransferText,
  type OrderPhase,
} from '@/components/wallet/depositView';
import { copiedMsg } from '@/lib/accountSecurityFlow';
import { formatCny, formatUsd } from '@/lib/money';
import { V2_SUPPORT_ACTION } from '@/lib/v2/entries';
import { V2_HOME, v2LoginHref } from '@/lib/v2/nextPath';
import { useV2Action, useV2Surfaces } from '../../common/V2Surfaces';
import { V2Subpage } from '../../common/V2Subpage';
import { V2Button, V2Card, V2Empty, V2Failed, V2Field, V2Filters, V2Loading } from '../../common/V2Kit';
import { v2DepositSend } from './depositSend';

const asset = (file: string) => `/v2/assets/${file}`;
/** 充值方式的图标:按编码与名字认,认不出 → null(画通用图标)。 */
export function payIcon(...names: string[]): string | null {
  const s = names.join(' ');
  if (/alipay|支付宝/i.test(s)) return asset('d55fe.svg');
  if (/union|银联/i.test(s)) return asset('08363.svg');
  return /usdt/i.test(s) ? asset('d96d2.svg') : null;
}

/** 「充值记录」去资金明细的充值分类。 */
const RECORDS = { label: '充值记录', action: 'deposit-records' };

/**
 * 充值(T07,设计稿 view-deposit / view-wallet-deposit)。流程、订单状态口径与话跟旧站同一份
 * (`components/wallet/depositFlow.ts` · `depositView.tsx`),这里只管外观:链与法币通道排成一排,点哪个就办哪个。
 */
export function DepositPage() {
  const router = useRouter();
  const here = usePathname();
  const [send] = useState(() => v2DepositSend(() => router.replace(v2LoginHref(here))));
  const [s, flow] = useDeposit(send);
  useV2Action(RECORDS.action, () => router.push(`${V2_HOME}/funds?type=deposit`));

  // 没有在途单要接着看 → 先替玩家选中第一个方式。等在途单查完再选,免得白取一次地址。
  const first = s.catalogLoaded && s.resumed && !s.picked && !s.order ? s.networks[0]?.network ?? s.channels[0]?.code : undefined;
  const firstIsChain = s.networks.length > 0;
  useEffect(() => {
    if (!first) return;
    if (firstIsChain) void flow.pickNetwork(first);
    else flow.pickChannel(first);
  }, [first, firstIsChain, flow]);

  return (
    <V2Subpage title="充值" right={RECORDS}>
      <DepositBody s={s} flow={flow} />
    </V2Subpage>
  );
}

export function DepositBody({ s, flow }: { s: DepositState; flow: DepositFlow }) {
  const { notice } = useV2Surfaces();
  const fiat = s.method === 'FIAT';
  const order = fiat ? s.order : null;
  const code = order?.gateway ?? s.gateway;
  const channel = s.channels.find((c) => c.code === code) ?? null;
  const none = s.networks.length === 0 && s.channels.length === 0;
  const pickChannel = (c: string) => {
    if (!flow.pickChannel(c) && c !== code) notice('还有一笔充值没付完，先处理这一笔');
  };

  if (!s.order && !(s.catalogLoaded && s.resumed)) return <V2Card><V2Loading /></V2Card>;
  return (
    <>
      {s.catalogFailure ? (
        <V2Card><V2Failed error={{ status: s.catalogFailure.status, message: s.catalogFailure.error ?? '' }} onRetry={() => void flow.reload()} /></V2Card>
      ) : none ? (s.order ? null : (
        <V2Card>
          <V2Empty title="本站暂未开通充值通道" text="这不是你的账户问题。通道开放后会直接出现在这里。">
            <V2Button data-action={V2_SUPPORT_ACTION}>联系客服</V2Button>
          </V2Empty>
        </V2Card>
      )) : (
        <V2Card>
          <h2 className="v2s-dep-title">充值方式</h2>
          <div className="v2s-dep-methods" role="group" aria-label="充值方式">
            {s.networks.map((n) => (
              <Method key={n.network} name={`${n.label}${n.isTestnet && !n.label.includes('测试') ? ' (测试网)' : ''}`} icon={payIcon(n.token)}
                on={!fiat && s.selNet === n.network} disabled={s.busy} onPick={() => void flow.pickNetwork(n.network)} />
            ))}
            {s.channels.map((c) => (
              <Method key={c.code} name={c.name || c.code} icon={payIcon(c.code, c.name)} on={fiat && code === c.code} disabled={s.busy} onPick={() => pickChannel(c.code)} />
            ))}
          </div>
          {fiat ? (!order && channel ? <FiatForm s={s} flow={flow} channel={channel} /> : null) : <Chain s={s} flow={flow} />}
        </V2Card>
      )}
      {order ? <V2Card><OrderView order={order} s={s} flow={flow} /></V2Card> : null}
      {fiat ? (!order && channel ? (
        <Notes items={[`单笔充值 ${formatCny(channel.minCny)} – ${formatCny(channel.maxCny)}。`, '下单后按页面指引完成支付。系统收到到账确认后按锁定牌价折算入账。']} />
      ) : null) : s.addr ? (
        <Notes items={[`单笔少于 ${formatUsd(s.addr.minUsd)} 不会入账，请勿小额转入。`, `到账需 ${s.addr.confirmations} 个区块确认，通常几分钟，确认后自动入账。`]} />
      ) : null}
    </>
  );
}

function Method({ name, icon, on, disabled, onPick }: { name: string; icon: string | null; on: boolean; disabled: boolean; onPick: () => void }) {
  return (
    <button type="button" aria-pressed={on} disabled={disabled} onClick={onPick}>
      {icon ? <img src={icon} alt="" /> : (
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9.5" /><path d="M12 6.5v11M15 9c-.6-1-1.7-1.4-3-1.4-1.7 0-3 .8-3 2.2 0 3 6 1.4 6 4.4 0 1.4-1.300 2.2-3 2.2-1.300 0-2.400-.4-3-1.4" /></svg>
      )}
      <span>{name}</span>
    </button>
  );
}

function Notes({ items }: { items: string[] }) {
  return (
    <V2Card>
      <h2 className="v2s-dep-title v2s-dep-notes"><img src={asset('70d09.svg')} alt="" />注意事项</h2>
      <ul className="v2s-dep-list">{items.map((t) => <li key={t}>{t}</li>)}</ul>
    </V2Card>
  );
}

/** 一条文字 + 复制图标(地址、单号、付款链接)。 */
function CopyBar({ text, label }: { text: string; label: string }) {
  const { notice } = useV2Surfaces();
  return (
    <div className="v2s-dep-copy">
      <code>{text}</code>
      <button type="button" aria-label={label} onClick={async () => notice(copiedMsg(await copyText(text)).text)}><img src={asset('8d965.svg')} alt="" /></button>
    </div>
  );
}

// ── 链上 ────────────────────────────────────────────────────────────────

function Chain({ s, flow }: { s: DepositState; flow: DepositFlow }) {
  if (s.addr) return <Address key={s.addr.network} a={s.addr} s={s} flow={flow} />;
  if (s.addrLoading) return <div className="v2s-dep-part"><V2Loading /></div>;
  const net = s.selNet;
  if (!s.msg || !net) return null;
  return (
    <div className="v2s-dep-part v2s-dep-retry">
      <p className="v2s-sec-msg" data-tone="bad" role="alert">{s.msg.text}</p>
      <V2Button tone="secondary" onClick={() => void flow.pickNetwork(net)}>重试</V2Button>
    </div>
  );
}

function Address({ a, s, flow }: { a: CryptoAddr; s: DepositState; flow: DepositFlow }) {
  const tokens = a.tokens ?? [];
  const token = tokens.find((t) => t.symbol === s.selToken) ?? null;
  const warn = wrongTransferText(a);
  const say = s.rescan.network === a.network ? s.rescan.say : null; // 上一条链查到的结果不留在这条链下面
  return (
    <div className="v2s-dep-part">
      <h2 className="v2s-dep-title">扫码或使用以下地址完成存款</h2>
      {/* 警告排在地址前面:玩家复制完地址就走了 */}
      <p className="v2s-sec-msg" data-tone="bad"><b>{warn.title}</b><br />{warn.body}</p>
      <div className="v2s-dep-qr">
        <span><QRCodeSVG value={a.address} size={120} bgColor="#ffffff" fgColor="#000000" /></span>
        <dl>
          <dt>最小充值金额为：</dt><dd className="v2s-dep-min">{formatUsd(a.minUsd)}</dd>
          <dt>到账确认数：</dt><dd>{a.confirmations}</dd>
        </dl>
      </div>
      <CopyBar text={a.address} label="复制地址" />
      {tokens.length > 0 ? (
        <div className="v2s-field v2s-dep-token">
          <span>选择币种</span>
          <V2Filters label="选择币种" items={tokens.map((t) => ({ v: t.symbol, l: t.symbol }))} value={s.selToken ?? ''} onChange={flow.setToken} />
          <p className="v2s-field-note">{tokenNote(a, '上面')}</p>
          {token ? (
            <details key={token.symbol} className="v2s-dep-contract">
              <summary>核对 {token.symbol} 的合约地址</summary>
              <code>{token.contract}</code>
              <p>{contractNote()}</p>
            </details>
          ) : null}
        </div>
      ) : null}
      <V2Button tone="secondary" className="v2s-dep-wide" busy={s.rescan.busy} onClick={() => void flow.rescan()}>{s.rescan.busy ? RESCAN_TEXT.busy : RESCAN_TEXT.idle}</V2Button>
      {say ? <p className="v2s-sec-msg v2s-dep-say" data-tone={say.tone} role="status">{say.text}</p> : <p className="v2s-tip">{RESCAN_TEXT.hint}</p>}
    </div>
  );
}

// ── 法币 ────────────────────────────────────────────────────────────────

function FiatForm({ s, flow, channel }: { s: DepositState; flow: DepositFlow; channel: SgpayChannel }) {
  return (
    <form className="v2s-dep-part" onSubmit={(e) => { e.preventDefault(); void flow.placeOrder(); }}>
      <V2Field label="充值金额(CNY)" inputMode="decimal" autoComplete="off" value={s.amount} disabled={s.busy} onChange={(e) => flow.setAmount(e.target.value)}
        hint={`单笔 ${formatCny(channel.minCny)} – ${formatCny(channel.maxCny)}`} />
      {s.msg ? <p className="v2s-sec-msg v2s-dep-gap" data-tone="bad" role="alert">{s.msg.text}</p> : null}
      <V2Button type="submit" className="v2s-dep-wide" busy={s.busy}>{s.busy ? '处理中…' : '下一步'}</V2Button>
    </form>
  );
}

const TONE: Record<OrderPhase, string | undefined> = {
  blocked: 'wait', credited: 'ok', failed: 'bad', expired: undefined, redirect: undefined, instruction: undefined, retryable: undefined, pending: undefined,
};
const num = (text: string) => <b className="v2s-dep-num">{text}</b>;

/** 订单视图。哪一态、说什么、按钮叫什么都从 `depositView.tsx` 来。 */
export function OrderView({ order, s, flow }: { order: SgpayOrder; s: Pick<DepositState, 'busy' | 'msg'>; flow: Pick<DepositFlow, 'retryOrder' | 'closeOrder'> }) {
  const phase = orderPhase(order);
  const head = orderHead(order, num);
  const f = order.payForm;
  const mismatch = mismatchText(order, num);
  const leave = ORDER_LEAVE[phase];
  const askHelp = phase === 'blocked' || phase === 'pending';
  const say = <p className="v2s-sec-msg" data-tone={TONE[phase]} role="status">{orderText(phase)}</p>;
  return (
    <div className="v2s-dep-order" data-state={phase}>
      <div><h2 className="v2s-dep-title">{head.title}</h2>{head.sub ? <p className="v2s-tip">{head.sub}</p> : null}</div>
      {phase === 'redirect' ? <a className="v2s-btn primary" href={f?.url} target="_blank" rel="noreferrer noopener">{ORDER_ACT.pay}</a> : null}
      {phase === 'instruction' && f ? (
        <>
          {f.payAmount ? <div className="v2s-dep-pay"><span>{ORDER_ACT.payAmount}</span>{num(formatCny(f.payAmount))}</div> : null}
          {f.qrCodeUrl ? <PayQr key={f.qrCodeUrl} url={f.qrCodeUrl} /> : null}
          {payRows(f).map((r) => (
            <div key={r.label} className="v2s-dep-row"><span>{r.label}</span>{r.copy ? <CopyBar text={r.copy} label={`复制${r.label}`} /> : <b>{r.value}</b>}</div>
          ))}
        </>
      ) : null}
      {say}
      {mismatch ? <p className="v2s-sec-msg">{mismatch}</p> : null}
      {askHelp ? <CopyBar text={order.orderId} label={ORDER_ACT.copyId} /> : null}
      {phase === 'retryable' && s.msg ? <p className="v2s-sec-msg" data-tone="bad" role="alert">{s.msg.text}</p> : null}
      {phase === 'retryable' ? <V2Button busy={s.busy} onClick={() => void flow.retryOrder()}>{s.busy ? ORDER_ACT.retrying : ORDER_ACT.retry}</V2Button> : null}
      {askHelp ? <V2Button data-action={V2_SUPPORT_ACTION}>联系客服</V2Button> : null}
      {leave ? <V2Button tone={phase === 'failed' || phase === 'credited' || phase === 'expired' ? 'primary' : 'secondary'} disabled={s.busy} onClick={flow.closeOrder}>{leave}</V2Button> : null}
    </div>
  );
}

/** 收款二维码。三级降级的判定与话见 `usePayQr`。 */
function PayQr({ url }: { url: string }) {
  const qr = usePayQr(url);
  return (
    <>
      {qr.show ? (
        <div className="v2s-dep-payqr">
          {qr.show === 'img' ? <img src={url} alt="收款二维码" onError={qr.onImgError} /> : <QRCodeSVG value={url} size={140} bgColor="#ffffff" fgColor="#000000" />}
        </div>
      ) : null}
      {qr.note ? (
        <div className="v2s-sec-msg v2s-dep-fallback"><p>{qr.note}</p><CopyBar text={url} label="复制链接" /><p>{payQrKeep()}</p></div>
      ) : null}
    </>
  );
}
