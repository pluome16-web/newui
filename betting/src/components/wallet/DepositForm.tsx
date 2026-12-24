'use client';
import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Alert } from '@/components/ui/Alert';
import { CopyButton } from '@/components/ui/CopyButton';
import { ThunderboltOutlined, ReloadOutlined, RightOutlined, CustomerServiceOutlined } from '@/components/ui/icons';
import { Label, Segmented, ChipRow, pcNetParts } from './fields';
import { formatUsd, formatCny } from '@/lib/money';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { openSupport } from '@/lib/openSupport';
import type { CryptoAddr, SgpayOrder, TokenOpt } from './depositFlow';
import { useDeposit } from './useDeposit';
import {
  contractNote, mismatchText, ORDER_ACT, ORDER_LEAVE, orderText, orderHead, orderPhase, estimateUsd,
  payQrKeep, payRows, phraseOf, RESCAN_TEXT, tokenNote, tokenPhrase, usePayQr, wrongTransferText,
} from './depositView';

// 充值表单。**弹窗版(WalletModals)与页面版(/wallet/deposit)共用这一份** ——
// 提交链路、最低充值提示、转错网络警告只有一处实现,不可能两边说法不一致。
// 组件本身不含任何容器样式,由调用方决定放进 Modal 还是页面卡片。
// 流程(取地址 / 下单 / 重试 / 轮询)在 `depositFlow.ts`,话与订单状态口径在 `depositView.tsx`,
// 都与新版 `/v2/deposit` 共用(v2-features T07);这里只剩旧站外观。

// `fiatCurrencies`(经 layout→WalletModals 传入)本期只有 CNY,SGPay 支付方式改由 GET 下发
// (`sgpayChannels`)。prop 保留是既有 plumbing,不在本任务里拆链;将来接第二法币币种时用得上。
export function DepositForm({ fiatCurrencies: _fiatCurrencies, supportEnabled = false }: { fiatCurrencies: string[]; supportEnabled?: boolean }) {
  const [s, flow] = useDeposit();
  const { method, networks, channels: sgpayChannels, minUsd, selNet, addr: cryptoAddr, selToken, gateway, catalogLoaded, order: fiatOrder } = s;
  // 合约地址默认折叠(2026-09-02 用户拍板):它是**核对用**的,不是收款地址,
  // 默认摊开会和收款地址抢注意力,而这两个地址弄混的后果是钱永久丢失。
  const [showContract, setShowContract] = useState(false);
  const loading = s.addrLoading || s.busy;
  const msg = s.msg && `❌ ${s.msg.text}`;
  const rescanning = s.rescan.busy;
  const rescanMsg = s.rescan.say && `${{ ok: '✅ ', bad: '❌ ', plain: '' }[s.rescan.say.tone]}${s.rescan.say.text}`;
  const catalogError = s.catalogFailure && ({
    0: '网络没有连上，充值通道暂时无法显示。', 401: '登录状态已失效，请重新登录后再充值。', 429: '请求太频繁，请稍后再试。',
  }[s.catalogFailure.status] ?? '充值通道暂时没有加载出来，请稍后重试。');
  const sub = { color: 'var(--au-sub)' };
  // 选中的那个币(含合约)。找不到就是 null —— 切链的一瞬间会有这一帧。
  const selectedToken = (cryptoAddr?.tokens ?? []).find((t) => t.symbol === selToken) ?? null;

  function selectNetwork(network: string) { setShowContract(false); void flow.selectNetwork(network); }
  function pickToken(symbol: string) { flow.setToken(symbol); setShowContract(false); }

  // NFGG 手机原型进入充值页就展示第一条可用网络的专属地址。只在手机端自动选择，
  // 电脑端继续维持原有“玩家主动选网络”的行为，避免手机改版改变桌面交互。
  useEffect(() => {
    if (selNet || networks.length === 0 || !window.matchMedia('(max-width: 1023.98px)').matches) return;
    void flow.selectNetwork(networks[0].network);
  }, [networks, selNet, flow]);

  // 法币原型默认点亮第一条真实通道；只在手机端代选，桌面原交互保持不变。
  useEffect(() => {
    if (gateway || sgpayChannels.length === 0 || !window.matchMedia('(max-width: 1023.98px)').matches) return;
    flow.setGateway(sgpayChannels[0].code);
  }, [gateway, sgpayChannels, flow]);

  const selChannel = sgpayChannels.find((c) => c.code === gateway) ?? null;
  const missingFiatEntries = [
    { label: '支付宝', match: /alipay|支付宝/i },
    { label: 'USDT 代购', match: /usdt/i },
  ].filter((item) => !sgpayChannels.some((channel) => item.match.test(`${channel.code} ${channel.name}`)));

  const mobileCatalogState = !catalogLoaded ? 'loading' : catalogError ? 'error' : networks.length === 0 && sgpayChannels.length === 0 ? 'closed' : 'ready';

  return (
    <div className="nfgg-wallet-form nfgg-wallet-deposit-form space-y-5">
      {mobileCatalogState !== 'ready' && (
        <div className="nfgg-wallet-mobile-state glass-thin rounded-2xl px-4 py-6 text-center lg:hidden" data-state={mobileCatalogState}>
          {mobileCatalogState === 'loading' ? (
            <div className="nfgg-wallet-state-skeleton" aria-label="正在加载充值通道"><i /><i /><i /></div>
          ) : mobileCatalogState === 'error' ? (
            <>
              <b className="block text-sm">充值通道没加载出来</b>
              <p className="mt-1.5 text-xs leading-relaxed" style={sub}>{catalogError}</p>
              <button type="button" className="au-ghost mt-3 text-xs" onClick={() => void flow.reload()}>重新加载</button>
            </>
          ) : (
            <>
              <b className="block text-sm">本站暂未开通充值通道</b>
              <p className="mt-1.5 text-xs leading-relaxed" style={sub}>这不是你的账户问题。通道开放后会直接出现在这里。</p>
              {supportEnabled && <button type="button" className="au-ghost mt-3 text-xs" onClick={openSupport}>联系在线客服</button>}
            </>
          )}
        </div>
      )}
      <div className={mobileCatalogState === 'ready' ? 'contents' : 'hidden lg:contents'}>
      <div className="nfgg-wallet-methods">
        <Segmented value={method} onChange={(v) => flow.pickMethod(v as 'CRYPTO' | 'FIAT')}
          options={[
            { value: 'CRYPTO', label: '加密货币' },
            { value: 'FIAT', label: <><span className="lg:hidden">银行 / 支付</span><span className="hidden lg:inline">法币</span></> },
          ]} />
      </div>

      {method === 'CRYPTO' ? (
        <div className="nfgg-wallet-crypto space-y-5">
          <p className="pc-wf-note text-xs" style={sub}>选择网络,向下方专属地址转入。到账并达所需确认数后自动入账。</p>
          {minUsd != null && (
            <div className="nfgg-wallet-minimum nfgg-wallet-minimum-before glass-thin flex items-center gap-3 rounded-2xl px-4 py-3"
              style={{ border: '1px solid color-mix(in srgb, var(--au-tag) 45%, transparent)' }}>
              <span style={{ fontSize: 22, lineHeight: 1 }}>⚡</span>
              <div>
                <div className="font-mono text-base font-bold" style={{ color: 'var(--au-tag)' }}>单笔最低充值 {formatUsd(minUsd)} USD</div>
                <div className="text-xs" style={sub}>低于此金额的转账<b>不会到账</b>,请勿小额转入。</div>
              </div>
            </div>
          )}
          {networks.length === 0 ? (
            // `data-loading`:目录还没取回来时 networks 也是空的 —— 电脑端这一刻先不说「暂未开放」(wallet.css 藏起来),
            // 否则每次打开都先闪一下红字。手机那一支有自己的加载态(`mobileCatalogState`),这个属性对它不生效。
            <div className="pc-wf-note glass-thin rounded-2xl p-4 text-sm" data-tone="bad" data-loading={!catalogLoaded} style={sub}>
              该品牌暂未开放加密货币充值,请联系在线客服咨询。
            </div>
          ) : (
            <div>
              <Label>选择网络</Label>
              {/* 电脑端网络卡片(原型 `.netgrid` 三列:粗体网络名 + 灰色小字)。与下面手机那排按钮
                  调的是同一个 selectNetwork、读的是同一个 selNet;手机那排在电脑端由 wallet.css 藏起来。 */}
              <div className="pc-netgrid hidden">
                {networks.map((n) => {
                  const p = pcNetParts(n.label);
                  return (
                    <button type="button" key={n.network} onClick={() => selectNetwork(n.network)} className="pc-mem-net" data-on={selNet === n.network}>
                      <b>{p.main}{n.isTestnet && <span className="pc-tst">测试</span>}</b>
                      <small>{[p.sub, n.token].filter(Boolean).join(' · ')}</small>
                    </button>
                  );
                })}
              </div>
              <div className="nfgg-wallet-network-row flex flex-wrap gap-2">
                {networks.map((n) => (
                  <button type="button" key={n.network} onClick={() => selectNetwork(n.network)} className="au-seg" data-outline="true" data-active={selNet === n.network}>
                    {/* **只显示网络名**(2026-09-02 用户要求)。币种在选完链之后的
                        「选择币种」那一步逐个列出并可核对合约地址 —— 挤在按钮上
                        既读不清,又让按钮长短不一。 */}
                    {/* 测试网的 label 本身就带「(测试网)」,再追加一个「(测试)」会变成
                        「Arbitrum Sepolia (测试网) (测试)」—— 去掉币种那段之后这个重复才显出来。
                        label 里没带的才补,补的目的是**别让测试网看起来像主网**。 */}
                    {n.label}{n.isTestnet && !n.label.includes('测试') ? ' (测试网)' : ''}
                  </button>
                ))}
              </div>
            </div>
          )}

          <Alert msg={msg} />
          {loading && <p className="pc-wf-note text-xs" style={sub}>加载地址中…</p>}
          {cryptoAddr && <PcDepositAddress addr={cryptoAddr} token={selectedToken} selToken={selToken} minUsd={minUsd}
            onToken={pickToken} rescanning={rescanning} rescanMsg={rescanMsg} onRescan={() => void flow.rescan()} />}
          {!cryptoAddr && minUsd != null && networks.length > 0 && (
            <p className="pc-wf-minw hidden">低于此金额的转账 <b>{formatUsd(minUsd)}</b> 不会到账,请勿小额转入。</p>
          )}

          {cryptoAddr && (
            <div className="nfgg-wallet-address-card glass-thin rounded-2xl p-4">
              <div className="nfgg-wallet-address-heading mb-3 flex items-center justify-between">
                <span className="text-sm font-semibold">{cryptoAddr.label}</span>
                <span className="font-mono text-sm" style={{ color: 'var(--au-tag)' }}>{cryptoAddr.token}</span>
              </div>
              {/* ── 转错币种 / 转错网络的警示(2026-09-01 资金板块盘点 F1)──────────────
                  排在地址和复制按钮**之前**:玩家复制完地址就走了。话与口径见 `wrongTransferText`;
                  手机那一句是更短的说法,币种仍按 `creditedTokens`(我们实际认的)列。 */}
              <div
                className="nfgg-wallet-danger mb-3 rounded-xl px-3 py-2.5"
                style={{
                  background: 'color-mix(in srgb, var(--au-down) 16%, transparent)',
                  color: 'var(--au-down)',
                  border: '1px solid color-mix(in srgb, var(--au-down) 38%, transparent)',
                }}
              >
                <div className="text-sm font-bold">
                  <span className="lg:hidden">⚠️ 只转 {cryptoAddr.label} 上的 {phraseOf(cryptoAddr.creditedTokens, cryptoAddr.token)}</span>
                  <span className="hidden lg:inline">{wrongTransferText(cryptoAddr).title}</span>
                </div>
                <div className="mt-1 text-xs leading-relaxed lg:hidden">
                  转其他网络或币种会永久丢失，我们无法找回，也查不到记录。
                </div>
                <div className="mt-1 hidden text-xs leading-relaxed lg:block">
                  {wrongTransferText(cryptoAddr).body}
                </div>
              </div>
              <div className="nfgg-wallet-address flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                <div className="nfgg-wallet-qr rounded-2xl bg-white p-2.5"><QRCodeSVG value={cryptoAddr.address} size={120} bgColor="#ffffff" fgColor="#0B0E17" /></div>
                <div className="nfgg-wallet-address-copy min-w-0 flex-1">
                  {/* 跟着**玩家选中的那个币**走:上面的警示已经说清"这几种都收",
                      这一行说的是"你打算转的那个" —— 两句合起来才是完整的核对。 */}
                  <div className="text-xs" style={sub}>向以下地址转入 {selectedToken?.symbol ?? tokenPhrase(cryptoAddr.tokens, cryptoAddr.token)}:</div>
                  <div className="nfgg-wallet-address-text mt-1 break-all rounded-lg px-2 py-1.5 font-mono text-xs" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}>{cryptoAddr.address}</div>
                  <div className="nfgg-wallet-copy mt-2"><CopyButton value={cryptoAddr.address} label="复制地址" /></div>
                  <div className="nfgg-wallet-address-meta mt-2 text-xs" style={sub}>
                    <span><small>最低充值</small><b>{formatUsd(cryptoAddr.minUsd)}</b></span>
                    <span><small>到账确认数</small><b>{cryptoAddr.confirmations}</b></span>
                  </div>
                </div>
              </div>
              {/* 先让手机首屏完成“核对网络 → 扫码 / 复制地址”主任务，再展示币种与合约核对。
                  这项真实安全能力仍完整保留，只调整信息顺序，不复制业务判定。 */}
              {(cryptoAddr.tokens ?? []).length > 0 && (
                <div className="nfgg-wallet-token-check mt-3">
                  <Label>选择币种</Label>
                  <ChipRow
                    items={(cryptoAddr.tokens ?? []).map((t) => t.symbol)}
                    value={selToken ?? ''}
                    onChange={pickToken}
                  />
                  <div className="mt-1.5 text-xs" style={sub}>
                    {tokenNote(cryptoAddr, '上面')}
                  </div>
                  {selectedToken && (
                    <div className="mt-2">
                      <button
                        type="button"
                        className="text-xs underline"
                        style={sub}
                        onClick={() => setShowContract((v) => !v)}
                      >
                        {showContract ? '收起' : `核对 ${selectedToken.symbol} 的合约地址`}
                      </button>
                      {showContract && (
                        <div
                          className="mt-1.5 rounded-lg px-2 py-1.5"
                          style={{ background: 'var(--au-chip)', border: '1px dashed var(--au-brd)' }}
                        >
                          <div className="break-all font-mono text-xs" style={sub}>{selectedToken.contract}</div>
                          <div className="mt-1 text-xs" style={{ color: 'var(--au-down)' }}>
                            {contractNote()}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div className="nfgg-wallet-rescan mt-3 flex flex-wrap items-center gap-2">
                <button type="button" className="au-ghost text-xs" disabled={rescanning}
                  onClick={() => void flow.rescan()}>
                  {rescanning ? RESCAN_TEXT.busy : RESCAN_TEXT.idle}
                </button>
                <span className="text-xs" style={sub}>{RESCAN_TEXT.hint}</span>
              </div>
              {rescanMsg && <p className="mt-2 text-xs" style={{ color: 'var(--au-ink)' }}>{rescanMsg}</p>}
            </div>
          )}
          {minUsd != null && cryptoAddr && (
            <div className="nfgg-wallet-minimum nfgg-wallet-minimum-after glass-thin items-start gap-3 rounded-2xl px-4 py-3">
              <span aria-hidden>⚠️</span>
              <div className="text-xs leading-relaxed" style={sub}>
                单笔少于 <b style={{ color: 'var(--au-ink)' }}>{formatUsd(minUsd)}</b> 不会入账。
                到账需 <b style={{ color: 'var(--au-ink)' }}>{cryptoAddr.confirmations}</b> 个区块确认，通常几分钟。
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {sgpayChannels.length === 0 ? (
            <>
              <div className="nfgg-fiat-channel lg:hidden">
                <Label>支付方式</Label>
                <FiatComingSoonEntries entries={missingFiatEntries} />
              </div>
              <div className="pc-wf-note glass-thin rounded-2xl p-4 text-sm" data-tone="bad" style={sub}>
                该品牌暂未开放法币充值,请联系在线客服咨询。
              </div>
            </>
          ) : fiatOrder ? (
            <SgpayOrderView order={fiatOrder} busy={loading} msg={msg}
              onRetry={() => void flow.retryOrder()} onReset={flow.resetOrder} />
          ) : (
            <>
              <p className="pc-wf-note text-xs" style={sub}>选择支付方式并填写金额,下单后按页面指引完成支付。系统收到到账确认后按锁定牌价折算入账。</p>
              <form onSubmit={(e) => { e.preventDefault(); void flow.placeOrder(); }} className="nfgg-wallet-fiat-form space-y-5">
                <div className="nfgg-fiat-channel">
                  <Label>支付方式</Label>
                  {/* 电脑端通道卡片(原型法币段的 `.netgrid`:通道名 + 单笔限额)。同一个 setGateway / gateway;
                      手机那排按钮在电脑端由 wallet.css 藏起来。 */}
                  <div className="pc-netgrid hidden">
                    {sgpayChannels.map((c) => (
                      <button type="button" key={c.code} onClick={() => flow.setGateway(c.code)} className="pc-mem-net" data-on={gateway === c.code}>
                        <b>{c.name || c.code}</b>
                        <small>单笔 {formatCny(c.minCny)} – {formatCny(c.maxCny)}</small>
                      </button>
                    ))}
                    <FiatComingSoonEntries entries={missingFiatEntries} card />
                  </div>
                  <div className="pc-wf-mobrow flex flex-wrap gap-2">
                    {sgpayChannels.map((c) => (
                      <button type="button" key={c.code} onClick={() => flow.setGateway(c.code)} className="au-seg" data-outline="true" data-active={gateway === c.code}>
                        {c.name || c.code}
                      </button>
                    ))}
                    <FiatComingSoonEntries entries={missingFiatEntries} />
                  </div>
                  {selChannel && (
                    <div className="mt-1.5 text-xs" style={sub}>单笔 {formatCny(selChannel.minCny)} – {formatCny(selChannel.maxCny)}</div>
                  )}
                </div>
                <div className="nfgg-fiat-amount">
                  <Label>充值金额(CNY)</Label>
                  {/* ⚠️ 快捷金额按钮(100/500/1000/5000)**没有加回来** —— PO 2026-09-13 定删除,只留手输。
                      设计稿那一版把它们带回来了(而且只在桌面 `hidden lg:flex`),那是供体从更早的代码分叉出去
                      时留下的,不是这次设计稿的要求(手机原型上根本没有这一行)。本批只换手机视觉,
                      不顺手把桌面上一个已经被拍掉的东西复活。 */}
                  <span className="pc-wf-cur hidden" aria-hidden>¥</span>
                  <input className="au-input font-mono text-lg" inputMode="decimal" value={s.amount} onChange={(e) => flow.setAmount(e.target.value)} />
                </div>
                <p className="pc-demo-fiat-rate hidden lg:block">
                  锁定牌价 1 USD = 7.24 CNY · 预计到账 <b>{estimateUsd(s.amount, '7.24') ?? '—'}</b>
                </p>
                <Alert msg={msg} />
                <button className="nfgg-fiat-submit au-btn w-full" disabled={loading}>{loading ? '处理中…' : <><ThunderboltOutlined /><span className="lg:hidden">下一步</span><span className="hidden lg:inline">创建充值订单</span></>}</button>
              </form>
            </>
          )}
        </div>
      )}
      </div>
    </div>
  );
}

/**
 * 电脑端的地址段(原型 NFGG-PC-钱包 充值栏:选择币种 → 地址卡 → 最低额 → 转错币警示 → 合约核对)。
 *
 * **只换版面,不换内容与判定**:地址 / 币种 / 合约 / 最低额 / 确认数 / 回溯查询全是上面同一份 state 与同一个 rescan;
 * 转错币那句警示仍按 `creditedTokens`(我们实际认的)说,理由见手机那一份地址卡上的长注释 —— 两份措辞一致。
 * 手机那张 `.nfgg-wallet-address-card` 在电脑端由 wallet.css 藏起来;本段默认 `hidden`,只在电脑端显示。
 */
function PcDepositAddress({ addr, token, selToken, minUsd, onToken, rescanning, rescanMsg, onRescan }: {
  addr: CryptoAddr; token: TokenOpt | null; selToken: string | null; minUsd: number | null;
  onToken: (v: string) => void; rescanning: boolean; rescanMsg: string | null; onRescan: () => void;
}) {
  const tokens = addr.tokens ?? [];
  const credited = addr.creditedTokens.filter(Boolean);
  return (
    <div className="pc-dep-addr hidden">
      {tokens.length > 0 && (
        <div className="pc-mem-fld2">
          <span className="pc-mem-al">选择币种</span>
          <div className="pc-coins">
            {tokens.map((t) => (
              <button type="button" key={t.symbol} className="pc-mem-chip" data-on={selToken === t.symbol} onClick={() => onToken(t.symbol)}>{t.symbol}</button>
            ))}
          </div>
          <small className="pc-mem-ah">
            {tokenNote(addr, '下面')}
          </small>
        </div>
      )}
      <div className="pc-addr">
        <div className="pc-addr-qr"><QRCodeSVG value={addr.address} size={84} bgColor="#ffffff" fgColor="#0B0E17" /></div>
        <div className="pc-addr-at">
          <small>{addr.label} · {token?.symbol ?? tokenPhrase(addr.tokens, addr.token)} 专属充值地址</small>
          <code>{addr.address}</code>
          <div className="pc-addr-acts">
            <CopyButton value={addr.address} label="复制地址" className="pc-mem-ghost" />
            <button type="button" className="pc-mem-ghost" disabled={rescanning} onClick={onRescan}>
              {rescanning ? RESCAN_TEXT.busy : RESCAN_TEXT.idle}
            </button>
          </div>
        </div>
      </div>
      {rescanMsg && <p className="pc-mem-ah">{rescanMsg}</p>}
      <p className="pc-wf-minw">
        {minUsd != null && <>低于此金额的转账 <b>{formatUsd(minUsd)}</b> 不会到账,请勿小额转入。</>}
        到账需 {addr.confirmations} 个区块确认。
      </p>
      <p className="pc-mem-note" data-tone="warn">
        ⚠️ 这个地址只认 {phraseOf(addr.creditedTokens, addr.token)},只能走 {addr.label}。
        {credited.length > 1 ? <>转成<b>这几种以外</b>的币</> : <>转成<b>别的币</b></>},
        而且<b>系统里不会留下任何记录</b> —— 你在这一页查不到,客服也查不到。
        转之前请把交易所里的<b>币种</b>和<b>网络</b>都核一遍。
      </p>
      {token?.contract && (
        <details className="pc-dep-details">
          <summary>这是 {token.symbol} 代币的合约地址,用来在钱包里核对币种</summary>
          <code>{token.contract}</code> —— <b>不是收款地址,别往这里转账</b>
        </details>
      )}
    </div>
  );
}

function FiatComingSoonEntries({ entries, card = false }: { entries: { label: string }[]; card?: boolean }) {
  const has = (label: string) => entries.some((item) => item.label === label);
  // 电脑端画成原型的通道卡片(小字「接入中」),点了同样只走「正在接入」。
  if (card) {
    return (
      <>
        {entries.map((item) => (
          <button type="button" key={item.label} className="pc-mem-net"
            onClick={() => openComingSoon({ feature: item.label, description: `${item.label}通道正在接入中。当前可使用已开放的法币通道，或通过加密货币充值。` })}>
            <b>{item.label}</b><small>接入中</small>
          </button>
        ))}
      </>
    );
  }
  return (
    <>
      {has('支付宝') && (
        <button type="button" className="au-seg" data-outline="true" onClick={() => openComingSoon({ feature: '支付宝', description: '支付宝通道正在接入中。当前可使用已开放的法币通道，或通过加密货币充值。' })}>
          支付宝<span className="ml-1 text-[9px]" style={{ color: 'var(--au-sub)' }}>接入中</span>
        </button>
      )}
      {has('USDT 代购') && (
        <button type="button" className="au-seg" data-outline="true" onClick={() => openComingSoon({ feature: 'USDT 代购', description: 'USDT 代购通道正在接入中。当前可使用已开放的法币通道，或通过加密货币充值。' })}>
          USDT 代购<span className="ml-1 text-[9px]" style={{ color: 'var(--au-sub)' }}>接入中</span>
        </button>
      )}
    </>
  );
}

/** SGPay 充值订单视图(旧站外观)。哪一态、说什么、按钮叫什么都从 `depositView.tsx` 来;文本字段走 React 渲染天然转义。 */
function SgpayOrderView({ order, busy, msg, onRetry, onReset }: {
  order: SgpayOrder; busy: boolean; msg: string | null; onRetry: () => void; onReset: () => void;
}) {
  const sub = { color: 'var(--au-sub)' };
  const phase = orderPhase(order);
  const f = order.payForm;
  const num = (text: string) => <span className="font-mono tabular-nums">{text}</span>;
  const { title, sub: rate } = orderHead(order, num);
  const mismatch = mismatchText(order, num);
  const note = (tone: '--au-tag' | '--au-up' | '--au-down' | null, back = 0, edge = 0) => ({
    background: tone ? `color-mix(in srgb, var(${tone}) ${back}%, transparent)` : 'var(--au-chip)',
    color: tone && tone !== '--au-tag' ? `var(${tone})` : 'var(--au-ink)',
    border: `1px solid ${tone ? `color-mix(in srgb, var(${tone}) ${edge}%, transparent)` : 'var(--au-brd)'}`,
  });
  const orderId = (
    <div className="mt-2 flex items-center gap-2">
      <span className="break-all rounded-lg px-2 py-1.5 font-mono text-xs" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}>{order.orderId}</span>
      <CopyButton value={order.orderId} label={ORDER_ACT.copyId} />
    </div>
  );
  const leave = (className: string) => <button type="button" className={className} onClick={onReset}>{ORDER_LEAVE[phase]}</button>;

  return (
    <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state={phase}>
      <div className="mb-3">
        <div className="text-sm font-semibold">{title}</div>
        {rate && <div className="mt-0.5 text-xs" style={sub}>{rate}</div>}
      </div>
      {phase === 'blocked' && (
        <>
          <div className="rounded-xl px-3 py-2.5 text-sm" style={note('--au-tag', 12, 34)}>{orderText('blocked')}</div>
          {orderId}
          {leave('au-ghost mt-3 text-xs')}
        </>
      )}
      {phase === 'credited' && (
        <>
          <div className="rounded-xl px-3 py-2.5 text-sm font-bold" style={note('--au-up', 16, 38)}>{orderText('credited')}</div>
          {mismatch && <div className="mt-2 rounded-xl px-3 py-2.5 text-xs" style={note(null)}>{mismatch}</div>}
          {leave('au-ghost mt-3 text-xs')}
        </>
      )}
      {phase === 'failed' && (
        <>
          <div className="rounded-xl px-3 py-2.5 text-sm" style={note('--au-down', 14, 34)}>{orderText('failed')}</div>
          {leave('au-btn mt-3')}
        </>
      )}
      {phase === 'expired' && (
        <>
          <div className="rounded-xl px-3 py-2.5 text-sm" style={note(null)}>{orderText('expired')}</div>
          {leave('au-ghost mt-3 text-xs')}
        </>
      )}
      {phase === 'redirect' && (
        <>
          <a className="au-btn flex w-full items-center justify-center gap-1.5" href={f?.url} target="_blank" rel="noreferrer noopener">
            {ORDER_ACT.pay} <RightOutlined />
          </a>
          <div className="mt-3 text-xs" style={sub}>{orderText('redirect')}</div>
        </>
      )}
      {phase === 'instruction' && f && (
        <>
          {f.payAmount && (
            <div className="mb-3 rounded-xl px-3 py-2.5 text-center"
              style={{ background: 'color-mix(in srgb, var(--au-tag) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--au-tag) 34%, transparent)' }}>
              <div className="text-xs" style={sub}>{ORDER_ACT.payAmount}</div>
              <div className="font-mono text-2xl font-black tabular-nums" style={{ color: 'var(--au-tag)' }}>{formatCny(f.payAmount)}</div>
            </div>
          )}
          {f.qrCodeUrl && <PayQrCode url={f.qrCodeUrl} />}
          {payRows(f).length > 0 && <div className="space-y-2">{payRows(f).map((r) => <PayRow key={r.label} {...r} />)}</div>}
          <div className="mt-3 text-xs" style={sub}>{orderText('instruction')}</div>
        </>
      )}
      {phase === 'retryable' && (
        <>
          <div className="rounded-xl px-3 py-2.5 text-sm" style={note(null)}>{orderText('retryable')}</div>
          {msg && <p className="mt-2 text-xs" style={{ color: 'var(--au-down)' }}>{msg}</p>}
          <button type="button" className="au-btn mt-3 flex items-center justify-center gap-1.5" disabled={busy} onClick={onRetry}>
            <ReloadOutlined /> {busy ? ORDER_ACT.retrying : ORDER_ACT.retry}
          </button>
          {leave('au-ghost mt-2 w-full text-xs')}
        </>
      )}
      {phase === 'pending' && (
        <>
          <div className="rounded-xl px-3 py-2.5 text-sm" style={note(null)}>{orderText('pending')}</div>
          {orderId}
          <button type="button" className="au-ghost mt-3 text-xs flex items-center gap-1" onClick={onReset}>
            <CustomerServiceOutlined /> {ORDER_LEAVE.pending}
          </button>
        </>
      )}
    </div>
  );
}

/** 收款二维码(旧站外观)。三级降级的判定与话见 `usePayQr`。 */
function PayQrCode({ url }: { url: string }) {
  const qr = usePayQr(url);
  return (
    <div className="mb-3">
      {qr.show && (
        <div className="flex justify-center">
          <div className="rounded-2xl bg-white p-2.5">
            {qr.show === 'img'
              ? <img src={url} alt="收款二维码" width={140} height={140} style={{ display: 'block' }} onError={qr.onImgError} />
              : <QRCodeSVG value={url} size={140} bgColor="#ffffff" fgColor="#0B0E17" />}
          </div>
        </div>
      )}
      {qr.note && (
        <div className="mt-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed"
          style={{ background: 'var(--au-chip)', color: 'var(--au-ink)', border: '1px solid var(--au-brd)' }}>
          {qr.note}
          <div className="mt-2 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-lg px-2 py-1.5 font-mono text-xs"
              style={{ background: 'var(--au-bg)', color: 'var(--au-tag)' }}>{url}</span>
            <span className="shrink-0"><CopyButton value={url} label="复制链接" /></span>
          </div>
          <div className="mt-1.5" style={{ color: 'var(--au-sub)' }}>{payQrKeep()}</div>
        </div>
      )}
    </div>
  );
}

/** 指引型收款信息的一行:标签 + 值(可选复制)。值缺失时由调用方传「—」占位。 */
function PayRow({ label, value, copy }: { label: string; value: string; copy?: string }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg px-3 py-2" style={{ background: 'var(--au-chip)' }}>
      <span className="text-xs shrink-0" style={{ color: 'var(--au-sub)' }}>{label}</span>
      <span className="min-w-0 flex items-center gap-2">
        <span className="truncate font-mono text-sm" style={{ color: 'var(--au-ink)' }}>{value}</span>
        {copy && <span className="shrink-0 whitespace-nowrap"><CopyButton value={copy} label="复制" /></span>}
      </span>
    </div>
  );
}
