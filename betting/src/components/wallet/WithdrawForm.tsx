'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Alert } from '@/components/ui/Alert';
import { ArrowUpOutlined } from '@/components/ui/icons';
import { Label, famOf, pcNetParts, type NetworkOpt } from './fields';
import { useMemberShellData } from '@/components/aurora/pcMember/MemberShellContext';
import { computeWithdrawalFee } from '@/lib/fundsMath';
import { toMinorUnits, fromMinorUnits, formatUsd, formatUsdCents, ACCOUNT_CURRENCY } from '@/lib/money';
import { randomId } from '@/components/ui/randomId';

/** 租户配的提现规则(由 `GET /api/wallet/withdraw` 下发)。0 一律表示「不限 / 无」。 */
interface WithdrawRules {
  feePercent: number; feeFixedUsd: number;
  minUsd: number; maxUsd: number;
  dailyMaxUsd: number; dailyMaxCount: number;
  requirePaymentPassword: boolean;
}
import { useAddressBook } from './addressBook';
import { PinInput } from '@/components/ui/PinInput';
import { WITHDRAW_CLOSED_MSG } from '@/lib/withdrawNotice';
import { isAutoRecordedLabel } from '@/lib/withdrawalCooldownSpec';

// 提现表单。**弹窗版与页面版(/wallet/withdraw)共用这一份** —— 金额校验、
// 支付密码 428 分支、白名单限制、手续费文案只有一处实现。
// 地址簿走 useAddressBook,与独立的「收款地址」页共用同一套加/删调用。
//
// ── 没有出款网络时不许出表单(2026-08-10 实机撞到)────────────────────────
// 原来这里有一条「只选到账币种、不填地址」的旧分支,租户没配出款网络时就退回它。
// 那条路**永远走不到头**:单子建出来 network=null,后台一批准就被
// `approveWithdrawal` 的闸拒掉(它只认链上出款),运营只能手工拒绝退回。
// 玩家那一侧看到的是「提现申请已提交」+ 余额被冻,而且页面上**根本没有填地址的地方**
// —— 用户原话是「这提现到哪里了?」。现在没网络就直接说没开放,一分钱不冻。
// 判据推广:**出口装了闸,入口就必须装同一道**(纪律①「数同类」)。

export function WithdrawForm() {
  const router = useRouter();
  const [balance, setBalance] = useState('0');
  const [wAmount, setWAmount] = useState('');
  // 提现规则(手续费 / 限额)。**在玩家按下按钮之前就要看得到** ——
  // 改之前这四条只有提交成功之后才在提示里出现,而提交即冻结余额。
  const [rules, setRules] = useState<WithdrawRules | null>(null);
  const [hasPin, setHasPin] = useState(false);
  const [wNetworks, setWNetworks] = useState<NetworkOpt[]>([]);
  // 「还没查回来」和「查回来是空的」必须分开 —— 合成一个的话,页面加载的头一瞬
  // 会闪一下「暂未开放提现」,而下一帧又变成正常表单。
  const [netsLoaded, setNetsLoaded] = useState(false);
  const [wNetwork, setWNetwork] = useState<string | null>(null);
  const [wAddress, setWAddress] = useState('');
  const [wMsg, setWMsg] = useState<string | null>(null);
  // 成功提示单独一份状态(T2 走查 #28①),不再借用 `wMsg`:`wMsg` 现在**只装失败原因**,
  // 走 `Alert`(全站错误提示统一那套);成功走下面一个高对比度的自定义盒子
  // (与充值页「已到账」同一套 `--au-up` 令牌写法),不再是 `Alert` 淡绿底淡绿字那版。
  const [withdrawOk, setWithdrawOk] = useState<string | null>(null);
  const [wLoading, setWLoading] = useState(false);
  // 新收款地址冷静期的小时数(T2 走查 #27,事前提示)。**接口一直在下发**
  // (`GET /api/wallet/withdraw` 的 `addressCooldownHours`,与拒绝话术 / 地址簿标记同一份
  // 配置),这里只是把它接进玩家在提交之前就能看到的地方 —— 之前只在被拒之后才说。
  const [addressCooldownHours, setAddressCooldownHours] = useState<number | null>(null);
  // 提现的幂等钥匙。**首渲染不能取随机值**(服务端与浏览器必然不同 = 水合失败),
  // 所以初值给空串、挂载后在 effect 里补 —— 与 `useDayNight` 同一处理。
  // 取值走 `randomId()` 不直接 `crypto.randomUUID()` —— 后者在非 HTTPS 的演示环境下
  // 不存在,裸调用会让整页崩溃(2026-09-15 实撞,见 `randomId.ts` 顶部注释)。
  const [idemKey, setIdemKey] = useState('');
  useEffect(() => { setIdemKey(randomId()); }, []);
  const [wPin, setWPin] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [whitelistOnly, setWhitelistOnly] = useState(false);
  const [showAddAddr, setShowAddAddr] = useState(false);
  const [naAddress, setNaAddress] = useState('');
  const [naLabel, setNaLabel] = useState('');
  const [naPin, setNaPin] = useState('');
  const [naMsg, setNaMsg] = useState<string | null>(null);
  const [naLoading, setNaLoading] = useState(false);
  const book = useAddressBook();
  // 电脑端「可提现余额」那一行括号里的锁定奖金(原型 `.fee`)。取自个人中心外壳已取好的那份;
  // 不在外壳里(游戏内弹窗)时是 null,括号整段不画 —— 不补 0。
  const shell = useMemberShellData();
  const sub = { color: 'var(--au-sub)' };

  // 没填金额时把规则本身说出来。**只说真的有的**(0 = 不限,说了反而是噪音)。
  const rulesLine = (() => {
    if (!rules) return null;
    const parts: string[] = [];
    if (rules.feePercent > 0 || rules.feeFixedUsd > 0) {
      const f = [rules.feePercent > 0 ? `${rules.feePercent}%` : '', rules.feeFixedUsd > 0 ? formatUsd(rules.feeFixedUsd) : '']
        .filter(Boolean).join(' + ');
      parts.push(`手续费 ${f}`);
    } else parts.push('免手续费');
    if (rules.minUsd > 0) parts.push(`单笔最低 ${formatUsd(rules.minUsd)}`);
    if (rules.maxUsd > 0) parts.push(`单笔最高 ${formatUsd(rules.maxUsd)}`);
    if (rules.dailyMaxUsd > 0) parts.push(`每日最多 ${formatUsd(rules.dailyMaxUsd)}`);
    if (rules.dailyMaxCount > 0) parts.push(`每日最多 ${rules.dailyMaxCount} 笔`);
    return parts.join(' · ');
  })();

  const loadBalance = useCallback(async () => {
    try {
      const res = await fetch('/api/wallet', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) setBalance(json.data.display);
    } catch { /* ignore */ }
  }, []);

  const loadPayoutNetworks = useCallback(async () => {
    try {
      const res = await fetch('/api/wallet/withdraw', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        const ns: NetworkOpt[] = json.data.networks ?? [];
        setWNetworks(ns); setWNetwork((cur) => cur ?? ns[0]?.network ?? null);
        setWhitelistOnly(!!json.data.whitelistOnly);
        setRules(json.data.rules ?? null);
        setHasPin(!!json.data.hasPaymentPassword);
        // `0` 是「关闭」的合法值,要与「没读到」分开 —— 用 `typeof … === 'number'` 而不是
        // `??`(那会把 0 判成假值,吃掉「租户显式关闭冷静期」这一档,导致关闭的提示反而出现)。
        setAddressCooldownHours(typeof json.data.addressCooldownHours === 'number' ? json.data.addressCooldownHours : null);
        setNetsLoaded(true);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { loadBalance(); loadPayoutNetworks(); }, [loadBalance, loadPayoutNetworks]);

  async function addSavedAddress(family: string) {
    setNaLoading(true); setNaMsg(null);
    const r = await book.add({ family, address: naAddress.trim(), label: naLabel.trim() || undefined, paymentPassword: naPin || undefined });
    setNaLoading(false);
    if (!r.ok) { setNaMsg(r.error); return; }
    setNaAddress(''); setNaLabel(''); setNaPin(''); setShowAddAddr(false);
    setWAddress(r.address);
  }

  // 手续费与到账的**实时预估**。走后端同一个纯函数 `computeWithdrawalFee` ——
  // 在前端重写一份的形态是「页面说到账 95,实际到账 94.5」,而两边代码单看都对。
  // (`fundsMath` 无 IO、无 server-only,进客户端组件是安全的 —— 这一点实测过,
  //  不是假设:2026-08-05 的生产停机正是「引进客户端组件的东西依赖链上有 node:crypto」。)
  const preview = (() => {
    if (!rules) return null;
    let cents: bigint;
    try { cents = toMinorUnits(wAmount.trim(), ACCOUNT_CURRENCY); } catch { return null; }
    if (cents <= 0n) return null;
    const { feeCents, netCents } = computeWithdrawalFee(cents, rules);
    return { fee: fromMinorUnits(feeCents, ACCOUNT_CURRENCY), net: fromMinorUnits(netCents, ACCOUNT_CURRENCY), hasFee: feeCents > 0n };
  })();

  async function withdraw(e: React.FormEvent) {
    e.preventDefault(); setWMsg(null); setWithdrawOk(null); setWLoading(true);
    try {
      const body: Record<string, unknown> = {
        // **幂等键取自 state,不在这里现生成**(2026-08-30 修)。
        // 改之前是 `idempotencyKey: crypto.randomUUID()` 写在这一行 —— 每次提交都是新值,
        // 于是服务端 `@@unique(tenantId, idempotencyKey)` 那道防重复**从来没有触发过**:
        // 开两个标签页、超时后重发、点两下(按钮禁用只是客户端的事),都会变成**两笔真实提现**。
        // 现在与后台「调整余额」弹窗同一形状:键在表单准备好时固定,
        // 同一张单子不管点几次带的都是同一个值;**只有提交成功之后才换新的**。
        amount: wAmount, idempotencyKey: idemKey,
        network: wNetwork, toAddress: wAddress.trim(),
      };
      if (wPin) body.paymentPassword = wPin;
      const res = await fetch('/api/wallet/withdraw', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (res.status === 428) {
        const j = await res.json().catch(() => null);
        setNeedPin(true);
        setWMsg('❌ ' + (j?.error || '请输入支付密码以授权提现'));
        return;
      }
      const json = await res.json();
      if (!json.ok) { if (String(json.error || '').includes('支付密码')) setNeedPin(true); setWMsg('❌ ' + (json.error || '提现失败')); return; }
      const d = json.data;
      // 这一单成了,下一单才换新钥匙 —— 提前换会让"重发"重新变成两笔。
      setIdemKey(randomId());
      setWPin(''); setNeedPin(false);
      const feeNote = d.fee && Number(d.fee) > 0 ? `(手续费 ${formatUsd(d.fee)} USD,实付 ${formatUsd(d.net)} USD)` : '';
      const tail = d.status === 'PROCESSING' ? '已放行,打款中(链上确认后到账)' : d.status === 'COMPLETED' ? '已自动放行,处理中' : '等待审核';
      setWithdrawOk(`提现申请已提交:${formatUsd(d.usd)} USD${feeNote} → 约 ${d.payoutAmount} ${d.payoutCurrency},${tail}`);
      await loadBalance();
      window.dispatchEvent(new Event('wallet:changed'));
      router.refresh();
    } finally { setWLoading(false); }
  }

  // 余额的**分**值:比例按钮按它做整数运算。串形不对(加载中的占位)时当 0。
  const balanceCents = (() => { try { return toMinorUnits(balance, ACCOUNT_CURRENCY); } catch { return 0n; } })();
  const fam = famOf(wNetwork);
  /** 选中的那条链。出款币由它带出来 —— 「选网络」和「选币」共用同一个来源,
   *  不另存一份 selectedToken:另存的形态是换链之后币没跟着换。 */
  const selectedNet = wNetworks.find((n) => n.network === wNetwork) ?? null;
  const famAddrs = book.addresses.filter((a) => a.family === fam);

  return (
    <div className="nfgg-wallet-form nfgg-wallet-withdraw-form space-y-5">
      <div className="nfgg-withdraw-balance glass-thin flex items-center justify-between rounded-2xl px-4 py-3">
        <span className="text-sm" style={sub}>可提现余额</span>
        <span className="font-mono text-lg font-semibold">{formatUsd(balance)} <span className="text-xs" style={sub}>USD</span></span>
      </div>
      {netsLoaded && wNetworks.length === 0 ? (
        <div className="pc-wf-note glass-thin rounded-2xl px-4 py-4 text-sm leading-relaxed" data-tone="warn"
          style={{ border: '1px solid color-mix(in srgb, var(--au-down) 35%, transparent)' }}>
          <p style={{ color: 'var(--au-ink)' }}>{WITHDRAW_CLOSED_MSG}</p>
          <p className="mt-2 text-xs" style={sub}>你的余额不受影响,开放后可正常提现。</p>
        </div>
      ) : (
      <>
      <p className="nfgg-withdraw-intro pc-wf-note text-xs" style={sub}>选择网络并填写你的收款地址。小额自动放行,大额/风险提现需人工审核,链上确认后到账。</p>
      {/* 电脑端余额行(原型 `.fee`):左可提现余额(+ 锁定奖金打码中不可提),右手续费。手机那张余额卡在电脑端由 wallet.css 藏起来。 */}
      <div className="pc-wf-fee hidden">
        <span>
          可提现余额 <b>{formatUsd(balance)}</b>
          {shell && BigInt(shell.lockedBonusCents) > 0n && <>(锁定奖金 {formatUsdCents(shell.lockedBonusCents)} 打码中不可提)</>}
        </span>
        {rules && <span><b data-free={!(rules.feePercent > 0 || rules.feeFixedUsd > 0)}>{rules.feePercent > 0 || rules.feeFixedUsd > 0
          ? `手续费 ${[rules.feePercent > 0 ? `${rules.feePercent}%` : '', rules.feeFixedUsd > 0 ? formatUsd(rules.feeFixedUsd) : ''].filter(Boolean).join(' + ')}`
          : '免手续费'}</b></span>}
      </div>
      {/* autoComplete=off 挂在 form 上:浏览器把「文本框 + 密码框」的组合认成登录表单,
          会把保存的用户名塞进第一个文本框(实机拍到金额框被填成 admin1)。
          form 级只是第一道,真正生效的是下面每个输入框自己的挡法。 */}
      <form onSubmit={withdraw} className="space-y-5" autoComplete="off">
        <div>
          <div className="lg:hidden"><Label>提现金额（USD）· 可用 {formatUsd(balance)}</Label></div>
          <div className="hidden lg:block"><Label>提现金额(USD)</Label></div>
          <div className="nfgg-withdraw-amount relative">
            <span className="nfgg-withdraw-currency lg:hidden" aria-hidden>$</span>
            <input className="au-input font-mono text-lg" inputMode="decimal" placeholder="0.00" value={wAmount} onChange={(e) => setWAmount(e.target.value)}
              name="withdraw-amount" autoComplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" />
            <span className="nfgg-withdraw-unit lg:hidden">USD</span>
            {/* 电脑端:输入框内左「$」、右「最大」(原型 `.amtin`)。「最大」与手机那排的最大档同一个算法(分的整数运算)。 */}
            <span className="pc-wf-cur hidden" aria-hidden>$</span>
            <button type="button" className="pc-wf-max hidden" onClick={() => setWAmount(fromMinorUnits(balanceCents, ACCOUNT_CURRENCY))}>最大</button>
          </div>
          <div className="mt-2">
            <div className="nfgg-withdraw-ratios flex flex-wrap gap-2">
              {/* 比例按钮走**分的整数运算**,不碰浮点(金额红线)。`Number(balance) * 0.25` 再 toFixed
                  会在某些余额上四舍五入到**比例之上**(如 $10.10 的 25% 算出 $2.53),
                  而「最大」那一档一旦向上进位就是提超余额、当场被服务端拒。 */}
              {([[1, 4], [1, 2], [1, 1]] as const).map(([num, den]) => (
                <button type="button" key={den} className="au-seg" data-outline="true"
                  onClick={() => setWAmount(fromMinorUnits(balanceCents * BigInt(num) / BigInt(den), ACCOUNT_CURRENCY))}>
                  {den === 1 ? '最大' : `${(num / den) * 100}%`}
                </button>
              ))}
            </div>
          </div>
          {/* 填了金额就当场算给他看。没填时显示规则本身 —— 两种情况都别让他"提交了才知道"。 */}
          {preview ? (
            <p className="nfgg-withdraw-rules mt-2 font-mono text-xs tabular-nums" style={sub}>
              {/* 两个分支都要走 `formatUsd`(2026-08-31 盘点 #13)。改之前**只有收费那一档**加了,
                  而 `feePercent`/`feeFixedUsd` 默认都是 0 —— 免手续费才是多数租户的那一档,
                  于是绝大多数玩家看到的是 `到账 100.00 USD`(无 $、无千分位),
                  而同一页别处是 `$100.00`。守卫只禁「自己拼 $」,禁不了「漏加」。 */}
              {preview.hasFee ? <>手续费 {formatUsd(preview.fee)} USD · <b style={{ color: 'var(--au-ink)' }}>到账 {formatUsd(preview.net)} USD</b></> : <>免手续费 · <b style={{ color: 'var(--au-ink)' }}>到账 {formatUsd(preview.net)} USD</b></>}
            </p>
          ) : rulesLine && <p className="nfgg-withdraw-rules mt-2 text-xs leading-relaxed" style={sub}>⚠️ {rulesLine}</p>}
        </div>
        {wNetworks.length > 0 && (
          <>
            {/* ── 先选网络,再看币(2026-09-02 用户要求,与充值页同一个形状)────────
                原先是一排「Ethereum (ERC20) · USDT」的按钮:网络和币挤在一个按钮上,
                按钮长短不一、币种那半截还容易被当成"可以换"。拆成两步之后,
                两个页面的操作顺序一致(充值也是先选网络再选币),而**提现的币是
                平台按链定死的** —— 拆开正好把这句说清楚,而不是让人自己从按钮里猜。 */}
            <div>
              <Label>提现网络</Label>
              {/* 电脑端网络卡片(原型 `.netgrid`):同一个 setWNetwork / wNetwork;手机那排在电脑端藏起来。 */}
              <div className="pc-netgrid hidden">
                {wNetworks.map((n) => {
                  const p = pcNetParts(n.label);
                  return (
                    <button type="button" key={n.network} onClick={() => setWNetwork(n.network)} className="pc-mem-net" data-on={wNetwork === n.network}>
                      <b>{p.main}{n.isTestnet && <span className="pc-tst">测试</span>}</b>
                      <small>{[p.sub, famOf(n.network) === 'TRON' ? 'T 开头' : '0x'].filter(Boolean).join(' · ')}</small>
                    </button>
                  );
                })}
              </div>
              <div className="nfgg-withdraw-networks flex flex-wrap gap-2">
                {wNetworks.map((n) => (
                  <button type="button" key={n.network} onClick={() => setWNetwork(n.network)} className="au-seg" data-outline="true" data-active={wNetwork === n.network}>
                    {/* 测试网 label 本身多半已带「(测试网)」,带了就不再补,
                        否则出现「Arbitrum Sepolia (测试网) (测试)」。 */}
                    {n.label}{n.isTestnet && !n.label.includes('测试') ? ' (测试网)' : ''}
                  </button>
                ))}
              </div>
            </div>
            {selectedNet && (
              <div className="hidden lg:block">
                <Label>提现币种</Label>
                {/* 这条链只有一个出款币,所以这里是**一个选中的芯片**,不是可切换的列表 ——
                    做成能点的样子而点了没反应更糟。要收别的币只能换一条链。 */}
                <div className="pc-coins">
                  <button type="button" className="pc-mem-chip" data-on="true" aria-disabled>
                    {selectedNet.token}
                  </button>
                </div>
                <small className="pc-mem-ah">这条链只提 {selectedNet.token},换币请换一条链。</small>
              </div>
            )}
            <div>
              <Label>收款地址({selectedNet?.token})</Label>
              {/* 事前提示(T2 走查 #27):原来玩家只在选了、填完、提交之后才被同一句红框拒绝,
                  而接口其实一直下发着这个小时数。**冷静期为 0 / 关闭时这句不出现**,
                  也不在这里写死 24 —— 数字来自接口,读不到就不提具体数字。 */}
              {!!addressCooldownHours && addressCooldownHours > 0 && (
                <p className="mb-2 text-xs leading-relaxed" style={sub}>
                  首次使用的新收款地址需等待一段时间后才能提现(<b style={{ color: 'var(--au-ink)' }}>{addressCooldownHours} 小时</b>);
                  已经提现成功过的老地址不受影响。
                </p>
              )}
              {/* 电脑端地址簿(原型 `.abook`:单选行 · 链标 · 备注 · 地址)。点一行 = setWAddress,与手机那排同一个动作。 */}
              {famAddrs.length > 0 && (
                <div className="pc-abook hidden" role="radiogroup" aria-label="收款地址">
                  {famAddrs.map((a) => (
                    <label key={a.id} data-on={wAddress === a.address} title={a.address}>
                      <input type="radio" name="pc-withdraw-address" checked={wAddress === a.address} onChange={() => setWAddress(a.address)} />
                      <em>{fam === 'TRON' ? 'Tron' : 'EVM'}</em>
                      {a.label && !isAutoRecordedLabel(a.label) && <span>{a.label}</span>}
                      <code>{a.address}</code>
                      {a.cooling && a.coolingLabel && <small style={{ color: 'var(--au-down)' }}>{a.coolingLabel}</small>}
                    </label>
                  ))}
                </div>
              )}
              {famAddrs.length > 0 && (
                <div className="nfgg-withdraw-addresses mb-2 flex flex-wrap gap-2">
                  {famAddrs.map((a) => (
                    // **冷静期中的地址带标记**(T2 走查 #27):用服务端算好的 `coolingLabel`
                    // 整句,玩家端不自己算。**来源说明不当名字**(#28②)与地址簿同一个判据
                    // `isAutoRecordedLabel`,别各判一次。
                    <button type="button" key={a.id} onClick={() => setWAddress(a.address)}
                      className="au-seg flex flex-col items-start gap-0.5 text-left font-mono text-xs leading-normal"
                      data-outline="true" data-active={wAddress === a.address} title={a.address}>
                      <span>{a.label && !isAutoRecordedLabel(a.label) ? `${a.label} · ` : ''}{a.address.slice(0, 6)}…{a.address.slice(-4)}</span>
                      {a.cooling && a.coolingLabel && (
                        <span className="font-sans text-xs font-normal" style={{ color: 'var(--au-down)' }} data-cooling-marker="1">{a.coolingLabel}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {whitelistOnly ? (
                famAddrs.length === 0 && !showAddAddr && (
                  <p className="text-xs" style={{ color: 'var(--au-down)' }}>本站仅允许提现到已绑定地址,请先添加一个 {fam} 收款地址。</p>
                )
              ) : (
                <input className="au-input font-mono text-sm" placeholder={fam === 'TRON' ? 'T… (Tron 地址)' : '0x… (对应网络)'} value={wAddress} onChange={(e) => setWAddress(e.target.value)}
                  name="payout-address" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-form-type="other" />
              )}
              {!showAddAddr && (
                <button type="button" className="pc-wf-add mt-2 text-xs" style={{ color: 'var(--au-tag)' }} onClick={() => { setShowAddAddr(true); setNaMsg(null); }}>＋ 添加收款地址到地址簿</button>
              )}
              {showAddAddr && (
                <div className="glass-thin mt-2 space-y-2 rounded-2xl p-3">
                  <input className="au-input font-mono text-sm" placeholder={fam === 'TRON' ? 'T… (Tron 地址)' : '0x… (EVM 地址)'} value={naAddress} onChange={(e) => setNaAddress(e.target.value)} name="new-payout-address" autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" />
                  <input className="au-input text-sm" placeholder="备注(可选,如「我的欧易」)" value={naLabel} onChange={(e) => setNaLabel(e.target.value)} maxLength={40} />
                  {/* 绑定收款地址也是支付密码的落点之一 —— 这里原来是个普通密码框,
                      与另外三处(安全中心/提现授权/找回)长得不一样。守卫只断言「本文件里
                      出现过 <PinInput>」,而本文件有两个密码输入点,所以那一处漏了照样绿
                      (纪律②⁷:一条断言盖多个落点)。 */}
                  <div>
                    <Label>支付密码(若已设置)</Label>
                    <PinInput value={naPin} onChange={setNaPin} ariaLabel="支付密码" placeholder="支付密码" />
                  </div>
                  <Alert msg={naMsg} />
                  <div className="flex gap-2">
                    <button type="button" className="au-btn flex-1" disabled={naLoading || !naAddress.trim()} onClick={() => addSavedAddress(fam)}>{naLoading ? '添加中…' : '保存地址'}</button>
                    <button type="button" className="au-ghost" onClick={() => setShowAddAddr(false)}>取消</button>
                  </div>
                </div>
              )}
              <p className="pc-wf-mobwarn mt-1 text-xs" style={{ color: 'var(--au-down)' }}>⚠️ 请填对应链的地址,转错链/错址不可追回。</p>
              {/* 电脑端同一句警示画成原型的橙色提示条,白名单开着时把那一句并进来(原型 `.note.warn`)。 */}
              <p className="pc-wf-warn pc-mem-note hidden" data-tone="warn">
                ⚠️ 请填对应链的地址,转错链/错址不可追回。
                {whitelistOnly && <>本站开启了<b>提现地址白名单</b>:只能提现到这里绑定过的地址。</>}
              </p>
            </div>
          </>
        )}
        {/* **本站要求提现必须有支付密码,而这个人还没设** —— 直接把他引到设置页,
            别让他填完金额、选完网络才吃一个 428(2026-08-30,与 B 档同批)。
            判据来自服务端下发的租户规则 + 玩家自己的状态,前端不重算。 */}
        {rules?.requirePaymentPassword && !hasPin ? (
          <div className="pc-wf-note glass-thin rounded-2xl px-4 py-3 text-xs leading-relaxed" data-tone="bad" style={sub}>
            <b style={{ color: 'var(--au-ink)' }}>本站提现需要支付密码</b>
            ,你还没有设置。设置之后才能提现 —— 它也是忘记登录密码时的找回方式之一。
            <a href="/account/security" className="au-btn mt-3 w-full text-xs">去设置支付密码</a>
          </div>
        ) : (
          <div className={needPin || rules?.requirePaymentPassword ? undefined : 'hidden lg:block'}>
            <Label>支付密码{!needPin && '(如已设置)'}</Label>
            <PinInput value={wPin} onChange={setWPin} ariaLabel="支付密码" placeholder="请输入支付密码以授权提现" />
            {needPin && <p className="mt-1 text-xs" style={sub}>该账户已设置支付密码,提现需验证。</p>}
          </div>
        )}
        {/* 成功提示改成读得清的对比度(T2 走查 #28①);见 `AddressBookManager.tsx` 同一处的
            注释 —— 这里与它共用同一套 `--au-up` 令牌写法,失败仍走 `Alert`。 */}
        {withdrawOk && (
          <div className="rounded-xl px-3 py-2.5 text-sm font-bold leading-relaxed"
            style={{ background: 'color-mix(in srgb, var(--au-up) 16%, transparent)', color: 'var(--au-up)', border: '1px solid color-mix(in srgb, var(--au-up) 38%, transparent)' }}>
            {withdrawOk}
          </div>
        )}
        <Alert msg={wMsg} />
        <button className="nfgg-withdraw-submit au-btn w-full" disabled={wLoading || (!!rules?.requirePaymentPassword && !hasPin)}>
          {wLoading ? '处理中…' : <><ArrowUpOutlined /><span className="lg:hidden">确认提现</span><span className="hidden lg:inline">提交提现</span></>}
        </button>
        <div className="nfgg-withdraw-freeze-note hidden gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed lg:hidden">
          <span aria-hidden>⚠️</span>
          <span>提交后金额立即冻结，审核通过再链上打款。审核中的金额会显示在上面的“提现冻结中”里。</span>
        </div>
      </form>
      </>
      )}
    </div>
  );
}
