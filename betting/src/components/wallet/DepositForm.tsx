'use client';
import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Alert } from '@/components/ui/Alert';
import { CopyButton } from '@/components/ui/CopyButton';
import { ThunderboltOutlined, ReloadOutlined, RightOutlined, CustomerServiceOutlined } from '@/components/ui/icons';
import { Label, Segmented, ChipRow, pcNetParts, type NetworkOpt } from './fields';
import { formatUsd, formatCny, formatUsdCents } from '@/lib/money';
// 纯口径模块(无 IO / 无 server-only,client 安全):精确的分↔USD 换算走它,不在前端算浮点。
import { cnyToCents, fiatCentsToUsdCents, looksLikeImageUrl, qrEncodable, type SgpayPayForm } from '@/lib/sgpaySpec';
import { openComingSoon } from '@/components/aurora/MobileFeedback';
import { openSupport } from '@/lib/openSupport';

// SGPay 通道(GET 下发:未启用为空数组 → 法币段不渲染任何通道)。
interface SgpayChannel { code: string; name: string; minCny: string; maxCny: string }
// 一张 sgpay 充值订单在玩家侧的白名单形状(建单响应 / 按单查询同形)。
interface SgpayOrder {
  orderId: string; status: string; requestedCurrency: string; requestedAmount: string;
  lockedRate: string | null; expiresAt: string | null;
  payForm: SgpayPayForm | null; pendingForm: boolean; retryable: boolean;
  /**
   * 到账后的三样**事实**(FP-01,2026-09-04)。少声明一个字段的代价不是报错,
   * 是页面结构上取不到它 —— 少付到账后这一页曾恒显示「下单额 + 按下单额算的预计到账
   * + ✅已到账」,三句话拼起来只能读成「我那笔 ¥720 到账了,进来 $100」,而实际
   * 进来 $41.66。**同一笔充值的站内信写的是对的**,两处自相矛盾,错的是玩家正在看的这处。
   *
   * 建单响应里没有这三样(那时还没到账),所以是可选的 —— 只有列表接口会给。
   */
  usdCredited?: string | null;   // 实际到账 USD(建单响应不给)
  paidAmount?: string | null;    // 实付 CNY(同上)
  reconStatus?: string | null;   // 'MISMATCH' = 实付与下单额不一致,要明写出来
  creditBlocked?: boolean;       // 入账被 fail-closed 拒过 → 需人工处理(FP-02)
}

/** 预计到账 USD:按订单锁定牌价精确换算(BigInt,不走浮点),认不出就不显示。 */
function estimateUsd(cny: string, rate: string | null): string | null {
  if (!rate) return null;
  try { return formatUsdCents(fiatCentsToUsdCents(cnyToCents(cny), rate)); } catch { return null; }
}

// 充值表单。**弹窗版(WalletModals)与页面版(/wallet/deposit)共用这一份** ——
// 提交链路、最低充值提示、转错网络警告只有一处实现,不可能两边说法不一致。
// 组件本身不含任何容器样式,由调用方决定放进 Modal 还是页面卡片。

interface CryptoAddr { address: string; token: string; tokens?: TokenOpt[]; label: string; confirmations: number; minUsd: number; network: string;
  /**
   * **我们实际认哪几个币**(2026-09-02 第二轮盘点 #3)——「转错币会怎样」那句话的口径。
   *
   * 和 `tokens` 不是一回事:`tokens` 是「推荐你转什么」(租户勾的 ∩ 平台开着的),
   * 而入账走的是平台目录**全量** —— 没勾的、平台关了充值的,转过来照样入账。
   * 用 `tokens` 写那句警告的话,页面会告诉玩家「这笔钱不会到账、系统里不会留下任何记录」,
   * 而它其实已经入账了。**防线说假话比没有防线更糟。**
   *
   * **必填,没有兜底。** 兜底回 `tokens` 的话,接口哪天漏了这个字段,页面会**静默**
   * 退回那句谎话 —— 而它看起来一切正常。宁可这一段渲染不出来,也不要它说错。
   */
  creditedTokens: string[] }

/**
 * 把可收币种说成人话:一种 → `USDT`;多种 → `USDT、USDC 或 DAI`。
 *
 * 2026-09-01 一链多币之后接口给的是一个数组。直接 `join('/')` 读起来像路径而不像
 * 「这几种都行」—— 而这句话是 F1 唯一的防线(用户拍板不做转错币检测),
 * 它读不顺就等于少一层保护。
 */
interface TokenOpt { symbol: string; contract: string }

function phraseOf(list: string[], fallback: string): string {
  const l = list.filter(Boolean);
  if (l.length === 0) return fallback;
  if (l.length === 1) return l[0];
  return `${l.slice(0, -1).join('、')} 或 ${l[l.length - 1]}`;
}

function tokenPhrase(tokens: TokenOpt[] | undefined, fallback: string): string {
  return phraseOf((tokens ?? []).map((t) => t.symbol), fallback);
}

// `fiatCurrencies`(经 layout→WalletModals 传入)本期只有 CNY,SGPay 支付方式改由 GET 下发
// (`sgpayChannels`)。prop 保留是既有 plumbing,不在本任务里拆链;将来接第二法币币种时用得上。
export function DepositForm({ fiatCurrencies: _fiatCurrencies, supportEnabled = false }: { fiatCurrencies: string[]; supportEnabled?: boolean }) {
  const [method, setMethod] = useState<'CRYPTO' | 'FIAT'>('CRYPTO');
  const [networks, setNetworks] = useState<NetworkOpt[]>([]);
  const [selNet, setSelNet] = useState<string | null>(null);
  const [cryptoAddr, setCryptoAddr] = useState<CryptoAddr | null>(null);
  // 选中的币种。**只影响「核对」这一步,不影响地址** —— 同一条链上所有币共用
  // 同一个充值地址(地址按玩家派生,与币种无关)。界面上必须把这句说出来,
  // 否则玩家会以为"选错币就转错地址",反而制造出一个不存在的恐慌。
  const [selToken, setSelToken] = useState<string | null>(null);
  // 合约地址默认折叠(2026-09-02 用户拍板):它是**核对用**的,不是收款地址,
  // 默认摊开会和收款地址抢注意力,而这两个地址弄混的后果是钱永久丢失。
  const [showContract, setShowContract] = useState(false);
  const [minUsd, setMinUsd] = useState<number | null>(null);
  const [fiatAmount, setFiatAmount] = useState('100');
  // SGPay:通道清单 + 选中的通道编码 + 当前订单(建单后才有)。
  const [sgpayChannels, setSgpayChannels] = useState<SgpayChannel[]>([]);
  const [gateway, setGateway] = useState<string | null>(null);
  const [fiatOrder, setFiatOrder] = useState<SgpayOrder | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [rescanMsg, setRescanMsg] = useState<string | null>(null);
  const sub = { color: 'var(--au-sub)' };
  // 选中的那个币(含合约)。找不到就是 null —— 切链的一瞬间会有这一帧。
  const selectedToken = (cryptoAddr?.tokens ?? []).find((t) => t.symbol === selToken) ?? null;

  /** 「我已转账,帮我查」:回溯扫描自己这个地址。结果原样转达接口给的那句话 ——
   *  四种结局(入账了/等确认/早就入过了/没查到)各有各的下一步,不许糊成「查询完成」。 */
  async function rescan(network: string, address: string) {
    setRescanning(true); setRescanMsg(null);
    try {
      const res = await fetch('/api/wallet/deposit/rescan', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ network, address }),
      });
      const json = await res.json();
      if (!json.ok) { setRescanMsg('❌ ' + (json.error || '查询失败')); return; }
      setRescanMsg((json.data.credited > 0 ? '✅ ' : '') + json.data.message);
      if (json.data.credited > 0) window.dispatchEvent(new Event('wallet:changed'));
    } catch {
      setRescanMsg('❌ 查询失败,请稍后再试');
    } finally { setRescanning(false); }
  }

  const loadNetworks = useCallback(async () => {
    setCatalogError(null);
    try {
      const res = await fetch('/api/wallet/deposit', { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        setCatalogError(res.status === 401
          ? '登录状态已失效，请重新登录后再充值。'
          : res.status === 429
            ? '请求太频繁，请稍后再试。'
            : '充值通道暂时没有加载出来，请稍后重试。');
        return;
      }
      setNetworks(json.data.networks ?? []); setMinUsd(json.data.minUsd ?? null);
      setSgpayChannels(json.data.sgpayChannels ?? []);
    } catch {
      setCatalogError('网络没有连上，充值通道暂时无法显示。');
    } finally {
      setCatalogLoaded(true);
    }
  }, []);

  useEffect(() => { loadNetworks(); }, [loadNetworks]);

  // **订单视图可重建**(PRD §3.7·6):刷新 / 从 return_url 跳回后组件 state 丢了 ——
  // 拉自己的订单列表,挑最近一张仍在「待支付(CREATED)」的 sgpay 单接着显示。
  // return_url 指向 /wallet/deposit(不带单号),所以按「最近的在途单」认,不靠 URL 参数。
  // 首渲染不做这件事(会读到与服务端不一致的时间/状态);放进 effect。
  useEffect(() => {
    if (fiatOrder) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/wallet/deposits?limit=10', { cache: 'no-store' });
        const json = await res.json();
        if (!alive || !json.ok) return;
        const pending = (json.data.orders ?? []).find((o: SgpayOrder & { channel?: string }) => o.channel === 'sgpay' && o.status === 'CREATED');
        if (pending) { setMethod('FIAT'); setFiatOrder(pending); }
      } catch { /* ignore */ }
    })();
    return () => { alive = false; };
    // 只在挂载时找一次在途单 —— 之后由建单/轮询驱动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 地址已展示 / 法币订单待支付时轮询:到账后余额与顶栏胶囊自动更新;
  // sgpay 单还要顺便刷新订单本身的状态(CREATED→CREDITED/FAILED/EXPIRED)与表单。
  useEffect(() => {
    if (!cryptoAddr && !fiatOrder) return;
    const id = setInterval(async () => {
      window.dispatchEvent(new Event('wallet:changed'));
      if (fiatOrder && fiatOrder.status === 'CREATED') {
        try {
          const res = await fetch('/api/wallet/deposits?limit=10', { cache: 'no-store' });
          const json = await res.json();
          if (json.ok) {
            const fresh = (json.data.orders ?? []).find((o: SgpayOrder) => o.orderId === fiatOrder.orderId);
            if (fresh) setFiatOrder(fresh);
          }
        } catch { /* ignore */ }
      }
    }, 5000);
    return () => clearInterval(id);
  }, [cryptoAddr, fiatOrder]);

  function pickMethod(m: 'CRYPTO' | 'FIAT') {
    setMethod(m); setMsg(null); setCryptoAddr(null);
  }

  const selectNetwork = useCallback(async (network: string) => {
    setSelNet(network); setMsg(null); setCryptoAddr(null);
    setSelToken(null); setShowContract(false); setLoading(true);
    try {
      const res = await fetch('/api/wallet/deposit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ network }) });
      const json = await res.json().catch(() => null);
      if (!json?.ok) { setMsg('❌ ' + (json?.error || '获取充值地址失败')); return; }
      const d = json.data as CryptoAddr;
      setCryptoAddr(d);
      // 默认选中**第一个**(= 这条链的出款代币,也是最常用的那个)。
      // 顺序由后端的链登记表决定,前端不再排一次序 —— 两处排序迟早不一致。
      setSelToken(d.tokens?.[0]?.symbol ?? null);
      window.dispatchEvent(new Event('wallet:changed'));
    } catch {
      setMsg('❌ 网络没有连上，充值地址获取失败，请重试');
    } finally { setLoading(false); }
  }, []);

  // NFGG 手机原型进入充值页就展示第一条可用网络的专属地址。只在手机端自动选择，
  // 电脑端继续维持原有“玩家主动选网络”的行为，避免手机改版改变桌面交互。
  useEffect(() => {
    if (selNet || networks.length === 0 || !window.matchMedia('(max-width: 1023.98px)').matches) return;
    void selectNetwork(networks[0].network);
  }, [networks, selNet, selectNetwork]);

  // 法币原型默认点亮第一条真实通道；只在手机端代选，桌面原交互保持不变。
  useEffect(() => {
    if (gateway || sgpayChannels.length === 0 || !window.matchMedia('(max-width: 1023.98px)').matches) return;
    setGateway(sgpayChannels[0].code);
  }, [gateway, sgpayChannels]);

  const selChannel = sgpayChannels.find((c) => c.code === gateway) ?? null;
  const missingFiatEntries = [
    { label: '支付宝', match: /alipay|支付宝/i },
    { label: 'USDT 代购', match: /usdt/i },
  ].filter((item) => !sgpayChannels.some((channel) => item.match.test(`${channel.code} ${channel.name}`)));

  async function depositFiat(e: React.FormEvent) {
    e.preventDefault(); setMsg(null);
    if (!gateway) { setMsg('❌ 请先选择支付方式'); return; }
    setLoading(true);
    try {
      // 服务端拒绝(通道未开 / 超限 / 无 IP / 牌价未配 / 在途 ≤3)的原因原样透出 —— 玩家要看得懂
      const res = await fetch('/api/wallet/deposit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ gateway, amount: fiatAmount }) });
      const json = await res.json().catch(() => null);
      if (!json?.ok) { setMsg('❌ ' + (json?.error || '创建充值订单失败')); return; }
      setFiatOrder(json.data as SgpayOrder);
      window.dispatchEvent(new Event('wallet:changed'));
    } catch {
      setMsg('❌ 网络没有连上，订单没有创建成功，请确认后重试');
    } finally { setLoading(false); }
  }

  /** 「支付信息获取失败」态的重试:同 order_no 重新下单(不换号),只对超时态开放。 */
  async function retryFiat(orderId: string) {
    setMsg(null); setLoading(true);
    try {
      const res = await fetch('/api/wallet/deposit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ retryOrderId: orderId }) });
      const json = await res.json().catch(() => null);
      if (!json?.ok) { setMsg('❌ ' + (json?.error || '重试失败')); return; }
      setFiatOrder(json.data as SgpayOrder);
    } catch {
      setMsg('❌ 网络没有连上，支付信息仍未取回，请稍后再试');
    } finally { setLoading(false); }
  }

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
              <button type="button" className="au-ghost mt-3 text-xs" onClick={() => { setCatalogLoaded(false); void loadNetworks(); }}>重新加载</button>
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
        <Segmented value={method} onChange={(v) => pickMethod(v as 'CRYPTO' | 'FIAT')}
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
            onToken={(v) => { setSelToken(v); setShowContract(false); }}
            rescanning={rescanning} rescanMsg={rescanMsg} onRescan={() => rescan(cryptoAddr.network, cryptoAddr.address)} />}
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
                  **这是唯一的防线**:用户拍板不做「转错币种」的链上检测,
                  所以转错之后**系统不会发现、库里不会有记录、客服也查不到** ——
                  玩家和运营都以为「没转过来」。

                  ── 相对上一版改了三件事 ────────────────────────────────────
                  ① **挪到地址和复制按钮之前**。原来排在后面 —— 玩家复制完地址就走了,
                     一句排在动作之后的警告等于没写。
                  ② **后果写具体**。原文是「无法到账且无法找回」,太笼统,读起来像样板;
                     真正要让玩家怕的是**「查不到」**:不是钱少了一笔能对账,而是
                     整件事在系统里不存在。
                  ③ **币种与网络提到最显眼的一行**,不再混在一段小字里。

                  刻意**不写「联系客服可以找回」**:那笔钱确实落在本租户 xpub 派生的地址上、
                  私钥在租户手里,但我方**没有任何自动路径**能把它捞回来 ——
                  写「能找回」会让玩家以为有兜底,而实际取不取得回全看运营愿不愿意手工处理。 */}
              <div
                className="nfgg-wallet-danger mb-3 rounded-xl px-3 py-2.5"
                style={{
                  background: 'color-mix(in srgb, var(--au-down) 16%, transparent)',
                  color: 'var(--au-down)',
                  border: '1px solid color-mix(in srgb, var(--au-down) 38%, transparent)',
                }}
              >
                {/* ⚠️ 这一段的口径是 `creditedTokens`(**我们实际认的**),不是上面那个
                    「推荐」清单(2026-09-02 第二轮盘点 #3)。用推荐清单写的话,这句话
                    在一个方向上是**假的** —— 玩家转了一个我们其实会收的币,页面却告诉他
                    钱没了、客服也查不到。防线在一个方向上说假话,另一个方向也就没人信了。 */}
                <div className="text-sm font-bold">
                  <span className="lg:hidden">⚠️ 只转 {cryptoAddr.label} 上的 {phraseOf(cryptoAddr.creditedTokens, cryptoAddr.token)}</span>
                  <span className="hidden lg:inline">⚠️ 这个地址只认 {phraseOf(cryptoAddr.creditedTokens, cryptoAddr.token)},只能走 {cryptoAddr.label}</span>
                </div>
                <div className="mt-1 text-xs leading-relaxed lg:hidden">
                  转其他网络或币种会永久丢失，我们无法找回，也查不到记录。
                </div>
                <div className="mt-1 hidden text-xs leading-relaxed lg:block">
                  {/* 一条链可能只认一个币,也可能认好几个 —— 「这几种以外」在只有一个时
                      读着就是错的,而这句是 F1 唯一的防线,读不顺就等于少一层保护。 */}
                  {cryptoAddr.creditedTokens.filter(Boolean).length > 1
                    ? <>转成<b>这几种以外</b>的币</>
                    : <>转成<b>别的币</b></>}、或者转错网络,这笔钱<b>不会到账</b>,
                  而且<b>系统里不会留下任何记录</b> —— 你在这一页查不到,客服也查不到。
                  转之前请把交易所里的<b>币种</b>和<b>网络</b>都核一遍。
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
                    onChange={(v) => { setSelToken(v); setShowContract(false); }}
                  />
                  <div className="mt-1.5 text-xs" style={sub}>
                    {(cryptoAddr.tokens ?? []).length > 1
                      ? '这几种币共用上面同一个地址 —— 选币不会换地址,只是帮你核对。'
                      : '这条链只推荐转这一种币。'}
                    {cryptoAddr.creditedTokens.length > (cryptoAddr.tokens ?? []).length && (
                      <> 上面列的另外几种也会入账,只是本站当前不推荐。</>
                    )}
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
                            这是<b>代币的合约地址</b>,用来在钱包里核对币种 —— <b>不是收款地址,别往这里转账</b>。
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              {/* 「我已转账,帮我查」(2026-08-10 盘点补)。
                  地址是**永久**的,而常规扫链是游标驱动、只往前走 —— 隔了几天再转账,
                  那几个块早被扫过去了,钱进不来**且零记录**:玩家看不到、运营也看不到。
                  此前唯一的补救是找客服 + 后台手工补记。这里把补救权交回玩家自己:
                  点一下,从链头往回翻他自己这个地址的到账记录。
                  刻意**常驻**而不是「超时才出现」:玩家不知道有个窗口,做成条件出现就等于没有。 */}
              <div className="nfgg-wallet-rescan mt-3 flex flex-wrap items-center gap-2">
                <button type="button" className="au-ghost text-xs" disabled={rescanning}
                  onClick={() => rescan(cryptoAddr.network, cryptoAddr.address)}>
                  {rescanning ? '查询中…' : '已转账但没到账?点这里查一下'}
                </button>
                <span className="text-xs" style={sub}>会从链上重新核对这个地址的到账记录</span>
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
              onRetry={() => retryFiat(fiatOrder.orderId)}
              onReset={() => { setFiatOrder(null); setMsg(null); }} />
          ) : (
            <>
              <p className="pc-wf-note text-xs" style={sub}>选择支付方式并填写金额,下单后按页面指引完成支付。系统收到到账确认后按锁定牌价折算入账。</p>
              <form onSubmit={depositFiat} className="nfgg-wallet-fiat-form space-y-5">
                <div className="nfgg-fiat-channel">
                  <Label>支付方式</Label>
                  {/* 电脑端通道卡片(原型法币段的 `.netgrid`:通道名 + 单笔限额)。同一个 setGateway / gateway;
                      手机那排按钮在电脑端由 wallet.css 藏起来。 */}
                  <div className="pc-netgrid hidden">
                    {sgpayChannels.map((c) => (
                      <button type="button" key={c.code} onClick={() => setGateway(c.code)} className="pc-mem-net" data-on={gateway === c.code}>
                        <b>{c.name || c.code}</b>
                        <small>单笔 {formatCny(c.minCny)} – {formatCny(c.maxCny)}</small>
                      </button>
                    ))}
                    <FiatComingSoonEntries entries={missingFiatEntries} card />
                  </div>
                  <div className="pc-wf-mobrow flex flex-wrap gap-2">
                    {sgpayChannels.map((c) => (
                      <button type="button" key={c.code} onClick={() => setGateway(c.code)} className="au-seg" data-outline="true" data-active={gateway === c.code}>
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
                  <input className="au-input font-mono text-lg" inputMode="decimal" value={fiatAmount} onChange={(e) => setFiatAmount(e.target.value)} />
                </div>
                <p className="pc-demo-fiat-rate hidden lg:block">
                  锁定牌价 1 USD = 7.24 CNY · 预计到账 <b>{estimateUsd(fiatAmount, '7.24') ?? '—'}</b>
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
            {tokens.length > 1 ? '这几种币共用下面同一个地址 —— 选币不会换地址,只是帮你核对。' : '这条链只推荐转这一种币。'}
            {addr.creditedTokens.length > tokens.length && <> 上面列的另外几种也会入账,只是本站当前不推荐。</>}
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
              {rescanning ? '查询中…' : '已转账但没到账?点这里查一下'}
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

/**
 * SGPay 充值订单视图 —— **六态**(PRD §3.7·3)。哪一态由订单字段判,不看通道编码:
 *   CREDITED → 到账成功;FAILED → 失败(可重开);EXPIRED → 超时(付了会自动入账);
 *   CREATED 且有 payForm.url → 跳转型;有 cardNo/qrCodeUrl → 指引型;
 *   CREATED 无表单且 retryable → 支付信息获取失败(可重下);无表单且不可重试 → 订单占位中。
 * `url`/`qrCodeUrl` 已在服务端按 https 白名单清洗过(非 https 剥成 undefined),这里只管渲染;
 * 文本字段(卡号/户名/银行)走 React 文本渲染天然转义,绝不 dangerouslySetInnerHTML。
 */
function SgpayOrderView({ order, busy, msg, onRetry, onReset }: {
  order: SgpayOrder; busy: boolean; msg: string | null; onRetry: () => void; onReset: () => void;
}) {
  const sub = { color: 'var(--au-sub)' };
  const f = order.payForm;
  const est = estimateUsd(order.requestedAmount, order.lockedRate);
  const credited = order.status === 'CREDITED';
  // 到账之后「下单额」与「预计到账」都不再是事实,页头换成**实付额**;
  // 实付额拿不到(旧单没留证据)才退回下单额,并且退回时不写「实付」二字。
  const paid = credited ? order.paidAmount ?? null : null;
  const headAmount = paid ?? order.requestedAmount;
  const head = (
    <div className="mb-3">
      <div className="text-sm font-semibold">
        订单 #{order.orderId.slice(0, 8)} · {credited && paid ? '实付 ' : ''}
        <span className="font-mono tabular-nums">{formatCny(headAmount)}</span>
      </div>
      {credited
        ? order.usdCredited != null && (
          <div className="mt-0.5 text-xs" style={sub}>
            已到账 <span className="font-mono tabular-nums">{formatUsd(order.usdCredited)}</span>
          </div>
        )
        : order.lockedRate && (
          <div className="mt-0.5 text-xs" style={sub}>
            锁定牌价 <span className="font-mono tabular-nums">{formatCny(order.lockedRate)}/USD</span>
            {est && <> · 预计到账 <span className="font-mono tabular-nums">{est}</span></>}
          </div>
        )}
    </div>
  );

  // ── 入账被拒:任何未到账的状态下都优先说这一句(FP-02)────────────────────
  // 玩家真付了钱、SGPay 也报了成功,但报文里有一样我方读不了 → fail-closed 拒绝入账。
  // 这张单**不会自动补进来**(SGPay 重发 5 次即止,2 小时后单子退出兜底轮询扫描面),
  // 所以「到账后会自动入账」对它是假话,必须换成「需人工处理」。
  if (order.creditBlocked && !credited) {
    return (
      <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="blocked">
        {head}
        <div className="rounded-xl px-3 py-2.5 text-sm" style={{ background: 'color-mix(in srgb, var(--au-tag) 12%, transparent)', color: 'var(--au-ink)', border: '1px solid color-mix(in srgb, var(--au-tag) 34%, transparent)' }}>
          我们收到了这笔订单的支付通知,但其中的金额信息无法自动核对,<b>已转人工处理</b>。
          <b>请不要重复支付</b> —— 请联系客服并提供下方订单号,我们会尽快为你入账。
        </div>
        <div className="mt-2 flex items-center gap-2">
          <span className="break-all rounded-lg px-2 py-1.5 font-mono text-xs" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}>{order.orderId}</span>
          <CopyButton value={order.orderId} label="复制单号" />
        </div>
        <button type="button" className="au-ghost mt-3 text-xs" onClick={onReset}>返回充值</button>
      </div>
    );
  }

  // ── 终态三种 ───────────────────────────────────────────────────────────────
  if (credited) {
    return (
      <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="credited">
        {head}
        <div className="rounded-xl px-3 py-2.5 text-sm font-bold"
          style={{ background: 'color-mix(in srgb, var(--au-up) 16%, transparent)', color: 'var(--au-up)', border: '1px solid color-mix(in srgb, var(--au-up) 38%, transparent)' }}>
          ✅ 已到账,余额已更新
        </div>
        {order.reconStatus === 'MISMATCH' && (
          <div className="mt-2 rounded-xl px-3 py-2.5 text-xs" style={{ background: 'var(--au-chip)', color: 'var(--au-ink)', border: '1px solid var(--au-brd)' }}>
            你实际支付 <span className="font-mono tabular-nums">{formatCny(headAmount)}</span>,
            与下单金额 <span className="font-mono tabular-nums">{formatCny(order.requestedAmount)}</span> 不一致 ——
            <b>已按实际支付金额入账</b>。如有疑问请联系客服并提供订单号。
          </div>
        )}
        <button type="button" className="au-ghost mt-3 text-xs" onClick={onReset}>再充一笔</button>
      </div>
    );
  }
  if (order.status === 'FAILED') {
    return (
      <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="failed">
        {head}
        <div className="rounded-xl px-3 py-2.5 text-sm" style={{ background: 'color-mix(in srgb, var(--au-down) 14%, transparent)', color: 'var(--au-down)', border: '1px solid color-mix(in srgb, var(--au-down) 34%, transparent)' }}>
          这笔订单支付失败或已被通道拒绝。若你并未付款,可直接重新发起。
        </div>
        <button type="button" className="au-btn mt-3" onClick={onReset}>重新充值</button>
      </div>
    );
  }
  if (order.status === 'EXPIRED') {
    return (
      <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="expired">
        {head}
        <div className="rounded-xl px-3 py-2.5 text-sm" style={{ background: 'var(--au-chip)', color: 'var(--au-ink)', border: '1px solid var(--au-brd)' }}>
          订单已超时。<b>若你已经付款,到账后会自动入账</b>,无需重复支付;还没付的话请重新发起。
        </div>
        <button type="button" className="au-ghost mt-3 text-xs" onClick={onReset}>重新发起</button>
      </div>
    );
  }

  // ── CREATED:跳转型 / 指引型 / 获取失败 / 占位 ────────────────────────────────
  if (f?.url) {
    return (
      <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="redirect">
        {head}
        <a className="au-btn flex w-full items-center justify-center gap-1.5" href={f.url} target="_blank" rel="noreferrer noopener">
          前往支付 <RightOutlined />
        </a>
        <div className="mt-3 text-xs" style={sub}>会在新页面打开收银台。支付完成后回到本页,到账后余额自动更新(每 5 秒刷新)。</div>
      </div>
    );
  }
  if (f && (f.cardNo || f.qrCodeUrl)) {
    const dash = (v?: string) => v && v.trim() ? v : '—'; // 缺项占位,不整行消失
    return (
      <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="instruction">
        {head}
        {f.payAmount && (
          <div className="mb-3 rounded-xl px-3 py-2.5 text-center"
            style={{ background: 'color-mix(in srgb, var(--au-tag) 12%, transparent)', border: '1px solid color-mix(in srgb, var(--au-tag) 34%, transparent)' }}>
            <div className="text-xs" style={sub}>请按此金额付款</div>
            <div className="font-mono text-2xl font-black tabular-nums" style={{ color: 'var(--au-tag)' }}>{formatCny(f.payAmount)}</div>
          </div>
        )}
        {f.qrCodeUrl && <PayQrCode url={f.qrCodeUrl} />}
        {(f.cardNo || f.cardName || f.bankName) && (
          <div className="space-y-2">
            <PayRow label="收款账号" value={dash(f.cardNo)} copy={f.cardNo} />
            <PayRow label="收款户名" value={dash(f.cardName)} />
            <PayRow label="收款银行" value={dash(f.bankName)} />
            {f.bankBranch && <PayRow label="开户支行" value={dash(f.bankBranch)} />}
          </div>
        )}
        <div className="mt-3 text-xs" style={sub}>按上方信息转账,到账确认后自动入账(每 5 秒刷新)。</div>
      </div>
    );
  }
  // 无表单:下单超时(可重试) vs 10105 表单丢失(占位,不可重试)
  if (order.retryable) {
    return (
      <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="retryable">
        {head}
        <div className="rounded-xl px-3 py-2.5 text-sm" style={{ background: 'var(--au-chip)', color: 'var(--au-ink)', border: '1px solid var(--au-brd)' }}>
          支付信息获取失败(网络波动)。点下方按钮重试,不会重复扣款。
        </div>
        {msg && <p className="mt-2 text-xs" style={{ color: 'var(--au-down)' }}>{msg}</p>}
        <button type="button" className="au-btn mt-3 flex items-center justify-center gap-1.5" disabled={busy} onClick={onRetry}>
          <ReloadOutlined /> {busy ? '重试中…' : '重新获取支付信息'}
        </button>
        <button type="button" className="au-ghost mt-2 w-full text-xs" onClick={onReset}>放弃这笔,重新发起</button>
      </div>
    );
  }
  return (
    <div className="nfgg-sgpay-order glass-thin rounded-2xl p-4" data-state="pending">
      {head}
      <div className="rounded-xl px-3 py-2.5 text-sm" style={{ background: 'var(--au-chip)', color: 'var(--au-ink)', border: '1px solid var(--au-brd)' }}>
        订单处理中,请稍候。若长时间没有支付信息,<b>请勿重复下单</b> —— 请联系在线客服并提供订单号查询。
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="break-all rounded-lg px-2 py-1.5 font-mono text-xs" style={{ background: 'var(--au-chip)', color: 'var(--au-tag)' }}>{order.orderId}</span>
        <CopyButton value={order.orderId} label="复制单号" />
      </div>
      <button type="button" className="au-ghost mt-3 text-xs flex items-center gap-1" onClick={onReset}>
        <CustomerServiceOutlined /> 重新发起
      </button>
    </div>
  );
}

/**
 * 收款二维码(FP-13,2026-09-05)。**这一格是纯二维码通道玩家唯一的付款方式** ——
 * 只给 `qrCodeUrl`、没有 `cardNo` 的那一支里,它挂了就等于这张单没有任何可执行的动作。
 *
 * 原来这里是一个裸 `<img>`:图片 404 / 被拦 / CDN 挂掉时,浏览器画一个破图占位,
 * 页面**一个字都不说**,玩家只看到一片空白然后去重复下单。三级降级:
 *  ① 图片地址 → `<img>`(对方给的原图);
 *  ② 图片加载失败 或 本来就不是图片地址 → 按这串地址**自己画一个**二维码;
 *  ③ 连画都画不了(超容量,见 `qrEncodable`)→ **说人话 + 给可复制的链接**。
 *
 * ⚠️ ② 是**降级不是等价物**:对方给的若是「二维码图片」的地址,按地址画出来的码
 * 扫到的是那张图片的网址,不是收款码。所以 ② 必须**明写它是备用的**,并同时给出
 * 「复制链接自己打开」这条真正管用的路 —— 让玩家以为扫了就付了,比不显示更糟。
 *
 * ⚠️ ③ 不是洁癖:`qrcode.react` 超容量是**渲染期 throw**,而玩家端没有错误边界 ——
 * 不拦的话表现是**整个充值页空白**,不是「二维码没出来」。
 */
function PayQrCode({ url }: { url: string }) {
  // 首渲染必须与服务端一致(纪律:首渲染不许取「服务端与浏览器必然不同」的值)——
  // 所以初值恒为 false,失败只可能由浏览器里的 onError 置位。
  const [imgFailed, setImgFailed] = useState(false);
  const useImg = looksLikeImageUrl(url) && !imgFailed;
  const canDraw = qrEncodable(url);

  return (
    <div className="mb-3">
      {(useImg || canDraw) && (
        <div className="flex justify-center">
          <div className="rounded-2xl bg-white p-2.5">
            {useImg
              ? <img src={url} alt="收款二维码" width={140} height={140} style={{ display: 'block' }}
                  onError={() => setImgFailed(true)} />
              : <QRCodeSVG value={url} size={140} bgColor="#ffffff" fgColor="#0B0E17" />}
          </div>
        </div>
      )}
      {(imgFailed || !canDraw) && (
        <div className="mt-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed"
          style={{ background: 'var(--au-chip)', color: 'var(--au-ink)', border: '1px solid var(--au-brd)' }}>
          {canDraw
            ? <>收款二维码图片没能加载,上面是按收款链接生成的<b>备用二维码</b>。扫不出来的话,复制下面的链接在手机浏览器里打开付款。</>
            : <>收款二维码没能显示。请复制下面的链接在手机浏览器里打开付款。</>}
          <div className="mt-2 flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate rounded-lg px-2 py-1.5 font-mono text-xs"
              style={{ background: 'var(--au-bg)', color: 'var(--au-tag)' }}>{url}</span>
            <span className="shrink-0"><CopyButton value={url} label="复制链接" /></span>
          </div>
          <div className="mt-1.5" style={{ color: 'var(--au-sub)' }}>
            <b>请勿重复下单</b> —— 这笔订单仍然有效,付款后会自动入账;打不开就联系在线客服并提供订单号。
          </div>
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
