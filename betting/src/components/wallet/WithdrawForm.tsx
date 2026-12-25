'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSecurityFlow } from '@/components/account/useSecurityFlow';
import { Alert } from '@/components/ui/Alert';
import { ArrowUpOutlined } from '@/components/ui/icons';
import { Label, famOf, pcNetParts } from './fields';
import { useMemberShellData } from '@/components/aurora/pcMember/MemberShellContext';
import { formatUsd, formatUsdCents } from '@/lib/money';
import { useAddressBook } from './addressBook';
import { createForm } from './submitForm';
import { useWithdraw } from './useWithdraw';
import {
  addressPlaceholder, doneLine, feeText, networkName, newAddressWait, ratioAmount, ratioLabel, rulesLine, whitelistEmptyText,
  withdrawFacts, withdrawPreview, WITHDRAW_RATIOS, WITHDRAW_TEXT,
} from './withdrawView';
import { PinInput } from '@/components/ui/PinInput';
import { WITHDRAW_CLOSED_MSG } from '@/lib/withdrawNotice';
import { isAutoRecordedLabel } from '@/lib/withdrawalCooldownSpec';

// 提现表单。**弹窗版与页面版(/wallet/withdraw)共用这一份** ——
// 流程(取数、幂等钥匙、提交锁、支付密码 428 分支)在 `withdrawFlow.ts`,规则与预估的话在 `withdrawView.ts`,
// 两者都与新版 `/v2/withdraw` 共用(v2-features T08);这里只剩旧站的外观与「就地添加地址」那张小表单。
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
  const [s, flow] = useWithdraw();
  const { rules, networks, network, address, needPin, whitelistOnly, cooldownHours } = s;
  const { closed, net: selectedNet, family: fam, needSetup } = withdrawFacts(s);
  const [showAddAddr, setShowAddAddr] = useState(false);
  const [naAddress, setNaAddress] = useState('');
  const [naLabel, setNaLabel] = useState('');
  const [naPin, setNaPin] = useState('');
  const [naMsg, setNaMsg] = useState<string | null>(null);
  // 就地添加的提交锁:按钮的 disabled 要等 React 渲染完才生效,同一刻连点两下挡不住。
  const [adding, addLock] = useSecurityFlow((on) => { const f = createForm({ busy: false }, on); return { ...f, clear: () => f.reset() }; });
  const book = useAddressBook();
  // 电脑端「可提现余额」那一行括号里的锁定奖金(原型 `.fee`)。取自个人中心外壳已取好的那份;
  // 不在外壳里(游戏内弹窗)时是 null,括号整段不画 —— 不补 0。
  const shell = useMemberShellData();
  const sub = { color: 'var(--au-sub)' };
  const rulesText = rulesLine(rules);
  const wait = cooldownHours && cooldownHours > 0 ? newAddressWait(cooldownHours) : null;
  const preview = withdrawPreview(s.amount, rules);
  const famAddrs = book.addresses.filter((a) => a.family === fam);

  async function addSavedAddress(family: string) {
    await addLock.once({}, async () => {
      setNaMsg(null);
      const r = await book.add({ family, address: naAddress.trim(), label: naLabel.trim() || undefined, paymentPassword: naPin || undefined });
      if (!r.ok) { setNaMsg(r.error); return; }
      setNaAddress(''); setNaLabel(''); setNaPin(''); setShowAddAddr(false);
      flow.setAddress(r.address);
    }, () => ({}));
  }

  async function withdraw(e: React.FormEvent) {
    e.preventDefault();
    if ((await flow.submit()) === 'done') router.refresh();
  }

  return (
    <div className="nfgg-wallet-form nfgg-wallet-withdraw-form space-y-5">
      <div className="nfgg-withdraw-balance glass-thin flex items-center justify-between rounded-2xl px-4 py-3">
        <span className="text-sm" style={sub}>可提现余额</span>
        <span className="font-mono text-lg font-semibold">{formatUsd(s.balance)} <span className="text-xs" style={sub}>USD</span></span>
      </div>
      {closed ? (
        <div className="pc-wf-note glass-thin rounded-2xl px-4 py-4 text-sm leading-relaxed" data-tone="warn"
          style={{ border: '1px solid color-mix(in srgb, var(--au-down) 35%, transparent)' }}>
          <p style={{ color: 'var(--au-ink)' }}>{WITHDRAW_CLOSED_MSG}</p>
          <p className="mt-2 text-xs" style={sub}>{WITHDRAW_TEXT.closedSafe}</p>
        </div>
      ) : (
      <>
      <p className="nfgg-withdraw-intro pc-wf-note text-xs" style={sub}>{WITHDRAW_TEXT.intro}</p>
      {/* 电脑端余额行(原型 `.fee`):左可提现余额(+ 锁定奖金打码中不可提),右手续费。手机那张余额卡在电脑端由 wallet.css 藏起来。 */}
      <div className="pc-wf-fee hidden">
        <span>
          可提现余额 <b>{formatUsd(s.balance)}</b>
          {shell && BigInt(shell.lockedBonusCents) > 0n && <>(锁定奖金 {formatUsdCents(shell.lockedBonusCents)} 打码中不可提)</>}
        </span>
        {rules && <span><b data-free={!feeText(rules)}>{feeText(rules) ? `手续费 ${feeText(rules)}` : '免手续费'}</b></span>}
      </div>
      {/* autoComplete=off 挂在 form 上:浏览器把「文本框 + 密码框」的组合认成登录表单,
          会把保存的用户名塞进第一个文本框(实机拍到金额框被填成 admin1)。
          form 级只是第一道,真正生效的是下面每个输入框自己的挡法。 */}
      <form onSubmit={withdraw} className="space-y-5" autoComplete="off">
        <div>
          <div className="lg:hidden"><Label>提现金额（USD）· 可用 {formatUsd(s.balance)}</Label></div>
          <div className="hidden lg:block"><Label>提现金额(USD)</Label></div>
          <div className="nfgg-withdraw-amount relative">
            <span className="nfgg-withdraw-currency lg:hidden" aria-hidden>$</span>
            <input className="au-input font-mono text-lg" inputMode="decimal" placeholder="0.00" value={s.amount} onChange={(e) => flow.setAmount(e.target.value)}
              name="withdraw-amount" autoComplete="off" data-1p-ignore data-lpignore="true" data-form-type="other" />
            <span className="nfgg-withdraw-unit lg:hidden">USD</span>
            {/* 电脑端:输入框内左「$」、右「最大」(原型 `.amtin`)。「最大」与手机那排的最大档同一个算法(分的整数运算)。 */}
            <span className="pc-wf-cur hidden" aria-hidden>$</span>
            <button type="button" className="pc-wf-max hidden" onClick={() => flow.setAmount(ratioAmount(s.balance, 1, 1))}>最大</button>
          </div>
          <div className="mt-2">
            <div className="nfgg-withdraw-ratios flex flex-wrap gap-2">
              {/* 比例按钮走**分的整数运算**,不碰浮点(金额红线),见 `ratioAmount`。 */}
              {WITHDRAW_RATIOS.map(([num, den]) => (
                <button type="button" key={den} className="au-seg" data-outline="true"
                  onClick={() => flow.setAmount(ratioAmount(s.balance, num, den))}>
                  {ratioLabel(num, den)}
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
          ) : rulesText && <p className="nfgg-withdraw-rules mt-2 text-xs leading-relaxed" style={sub}>⚠️ {rulesText}</p>}
        </div>
        {networks.length > 0 && (
          <>
            {/* ── 先选网络,再看币(2026-09-02 用户要求,与充值页同一个形状)────────
                原先是一排「Ethereum (ERC20) · USDT」的按钮:网络和币挤在一个按钮上,
                按钮长短不一、币种那半截还容易被当成"可以换"。拆成两步之后,
                两个页面的操作顺序一致(充值也是先选网络再选币),而**提现的币是
                平台按链定死的** —— 拆开正好把这句说清楚,而不是让人自己从按钮里猜。 */}
            <div>
              <Label>提现网络</Label>
              {/* 电脑端网络卡片(原型 `.netgrid`):同一个选中状态;手机那排在电脑端藏起来。 */}
              <div className="pc-netgrid hidden">
                {networks.map((n) => {
                  const p = pcNetParts(n.label);
                  return (
                    <button type="button" key={n.network} onClick={() => flow.setNetwork(n.network)} className="pc-mem-net" data-on={network === n.network}>
                      <b>{p.main}{n.isTestnet && <span className="pc-tst">测试</span>}</b>
                      <small>{[p.sub, famOf(n.network) === 'TRON' ? 'T 开头' : '0x'].filter(Boolean).join(' · ')}</small>
                    </button>
                  );
                })}
              </div>
              <div className="nfgg-withdraw-networks flex flex-wrap gap-2">
                {networks.map((n) => (
                  <button type="button" key={n.network} onClick={() => flow.setNetwork(n.network)} className="au-seg" data-outline="true" data-active={network === n.network}>
                    {networkName(n)}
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
              {wait && (
                <p className="mb-2 text-xs leading-relaxed" style={sub}>
                  {wait.before}<b style={{ color: 'var(--au-ink)' }}>{wait.hours}</b>{wait.after}
                </p>
              )}
              {/* 电脑端地址簿(原型 `.abook`:单选行 · 链标 · 备注 · 地址)。点一行 = 填进收款地址,与手机那排同一个动作。 */}
              {famAddrs.length > 0 && (
                <div className="pc-abook hidden" role="radiogroup" aria-label="收款地址">
                  {famAddrs.map((a) => (
                    <label key={a.id} data-on={address === a.address} title={a.address}>
                      <input type="radio" name="pc-withdraw-address" checked={address === a.address} onChange={() => flow.setAddress(a.address)} />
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
                    <button type="button" key={a.id} onClick={() => flow.setAddress(a.address)}
                      className="au-seg flex flex-col items-start gap-0.5 text-left font-mono text-xs leading-normal"
                      data-outline="true" data-active={address === a.address} title={a.address}>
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
                  <p className="text-xs" style={{ color: 'var(--au-down)' }}>{whitelistEmptyText(fam)}</p>
                )
              ) : (
                <input className="au-input font-mono text-sm" placeholder={addressPlaceholder(fam)} value={address} onChange={(e) => flow.setAddress(e.target.value)}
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
                    <button type="button" className="au-btn flex-1" disabled={adding.busy || !naAddress.trim()} onClick={() => addSavedAddress(fam)}>{adding.busy ? '添加中…' : '保存地址'}</button>
                    <button type="button" className="au-ghost" onClick={() => setShowAddAddr(false)}>取消</button>
                  </div>
                </div>
              )}
              <p className="pc-wf-mobwarn mt-1 text-xs" style={{ color: 'var(--au-down)' }}>{WITHDRAW_TEXT.wrongChain}</p>
              {/* 电脑端同一句警示画成原型的橙色提示条,白名单开着时把那一句并进来(原型 `.note.warn`)。 */}
              <p className="pc-wf-warn pc-mem-note hidden" data-tone="warn">
                {WITHDRAW_TEXT.wrongChain}
                {whitelistOnly && <>本站开启了<b>提现地址白名单</b>:只能提现到这里绑定过的地址。</>}
              </p>
            </div>
          </>
        )}
        {/* **本站要求提现必须有支付密码,而这个人还没设** —— 直接把他引到设置页,
            别让他填完金额、选完网络才吃一个 428(2026-08-30,与 B 档同批)。
            判据来自服务端下发的租户规则 + 玩家自己的状态,前端不重算。 */}
        {needSetup ? (
          <div className="pc-wf-note glass-thin rounded-2xl px-4 py-3 text-xs leading-relaxed" data-tone="bad" style={sub}>
            <b style={{ color: 'var(--au-ink)' }}>{WITHDRAW_TEXT.setupTitle}</b>
            {WITHDRAW_TEXT.setupText}
            <a href="/account/security" className="au-btn mt-3 w-full text-xs">{WITHDRAW_TEXT.setupAct}</a>
          </div>
        ) : (
          <div className={needPin || rules?.requirePaymentPassword ? undefined : 'hidden lg:block'}>
            <Label>支付密码{!needPin && '(如已设置)'}</Label>
            <PinInput value={s.pin} onChange={flow.setPin} ariaLabel="支付密码" placeholder={WITHDRAW_TEXT.pinPlaceholder} />
            {needPin && <p className="mt-1 text-xs" style={sub}>{WITHDRAW_TEXT.pinNeeded}</p>}
          </div>
        )}
        {/* 成功提示改成读得清的对比度(T2 走查 #28①);见 `AddressBookManager.tsx` 同一处的
            注释 —— 这里与它共用同一套 `--au-up` 令牌写法,失败仍走 `Alert`。 */}
        {s.done && (
          <div className="rounded-xl px-3 py-2.5 text-sm font-bold leading-relaxed"
            style={{ background: 'color-mix(in srgb, var(--au-up) 16%, transparent)', color: 'var(--au-up)', border: '1px solid color-mix(in srgb, var(--au-up) 38%, transparent)' }}>
            {doneLine(s.done)}
          </div>
        )}
        <Alert msg={s.msg && `❌ ${s.msg}`} />
        <button className="nfgg-withdraw-submit au-btn w-full" disabled={s.busy || needSetup}>
          {s.busy ? '处理中…' : <><ArrowUpOutlined /><span className="lg:hidden">确认提现</span><span className="hidden lg:inline">提交提现</span></>}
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
