'use client';
import { useCallback, useEffect, useState } from 'react';
import { App, Alert, Button, Card, Checkbox, Divider, Input, InputNumber, Radio, Space, Tabs, Tag, Typography } from 'antd';
import { SgpayConfigTab } from './SgpayConfigTab';
import { copyText } from '@/components/ui/clipboard';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';
import type { WithdrawalConfig } from '@/lib/withdrawalConfigSpec';

const { Title, Paragraph, Text } = Typography;

type Family = 'EVM' | 'TRON';
interface FamilyView { configured: boolean; verified: boolean; address0: string | null; readable: boolean }
/** 「最近一轮实际数据源」(T7b,D-523 第 9 条)——`sourceKind` 为 `null` = 这条链的第三方对账还没跑过。 */
interface ThirdPartyLastRun { sourceKind: 'THIRD_PARTY' | 'SAME_SOURCE' | null; fallbackReason: string | null }
interface CatalogItem { network: string; label: string; family: Family; token: string; isTestnet: boolean; allowed: boolean; contractConfigured: boolean; tokens: string[]; offTokens: string[]; visibleTokens: string[];
  /** 这条链出款用哪个币(平台定,每链至多一个);null = 这条链发不出款 */
  payoutToken: string | null;
  /** 这条链是否已实现第三方独立取数(T7b;TRON 系走 TronScan,EVM 系走 Etherscan)。 */
  thirdPartyReady: boolean;
  thirdPartyLastRun: ThirdPartyLastRun | null }
interface RpcStatus { configured: boolean; masked: string; readable: boolean }
interface CustodyView {
  evm: FamilyView; tron: FamilyView; enabled: string[]; liveNetworks: string[]; catalog: CatalogItem[];
  rpc?: Record<string, RpcStatus>; tronApiKeySet?: boolean; minDepositUsd?: number;
  minDepositUsdRaw?: number | null; minDepositUsdDefault?: number;
  sweepAlertUsdRaw?: number | null; sweepAlertUsdDefault?: number;
  /** 第三方独立取数 key 的三态(T7b):`tenantSet` 本租户是否存过值;`origin` 此刻真正解析出的来源,
   *  `null` = 两边都没有(回落同源)。**不回显任何字符**。 */
  tronScanApiKeySet?: boolean; tronScanApiKeyOrigin?: 'tenant' | 'platform' | null;
  etherscanApiKeySet?: boolean; etherscanApiKeyOrigin?: 'tenant' | 'platform' | null;
  /** 「签名器在敲门但进不来」——null = 没有这个故障 */
  signerAuth?: { title: string; detail: string } | null; payoutSecretSet?: boolean;
  /** 开放提现的网络(2026-09-02 从「提现规则」页搬到资金托管 · 提现) */
  payoutNetworks: string[];
  /** 打款方式(2026-09-02 同批搬来):AUTO=自己跑签名器,MANUAL=人工打款回填哈希。
   *  联合类型从 spec 里取,不在这里再写一遍字面量 —— 抄一遍就是两份口径。 */
  payoutMode: PayoutMode;
  treasury?: { evm: string[]; tron: string[]; observedEvm: string | null; observedTron: string | null; observedAt: string | null };
}

type PayoutMode = WithdrawalConfig['payoutMode'];

/** 本页有本地草稿的五个分区(X10)。说明见组件里 `refillSection` 上方。 */
type DraftSection = 'chains' | 'mindep' | 'sweep' | 'payoutMode' | 'payoutNets';
const ALL_SECTIONS: readonly DraftSection[] = ['chains', 'mindep', 'sweep', 'payoutMode', 'payoutNets'];

const FAMILY_LABEL: Record<Family, string> = { EVM: 'EVM(Ethereum / Arbitrum / Arb Sepolia 共用地址)', TRON: 'Tron(TRC20)' };

export function CustodyForm() {
  const { message, modal } = App.useApp();
  const [view, setView] = useState<CustodyView | null>(null);
  const [loading, setLoading] = useState(true);
  const [xpubInput, setXpubInput] = useState<Record<Family, string>>({ EVM: '', TRON: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [enabled, setEnabled] = useState<string[]>([]);
  // 每条链展示哪些币(丙)。未改动时用接口给的值,改了才覆盖。
  const [visible, setVisible] = useState<Record<string, string[]>>({});
  // 开放提现的网络(2026-09-02 从「提现规则」页搬来)
  const [payoutNets, setPayoutNets] = useState<string[]>([]);
  // 打款方式(2026-09-02 从「提现规则」页搬来)。**初值是 null,不是 'AUTO'** ——
  // 在这里写 'AUTO' 等于把默认值抄了第二份(唯一一份在 withdrawalConfigSpec.ts),
  // 而它一旦和那边不一致,页面会显示一个和生效值不同的选中项。
  const [payoutMode, setPayoutMode] = useState<PayoutMode | null>(null);
  const [rpcInput, setRpcInput] = useState<Record<string, string>>({});
  const [tronKey, setTronKey] = useState('');
  const [tronScanKey, setTronScanKey] = useState('');
  const [etherscanKey, setEtherscanKey] = useState('');
  // **三态**:null = 未配置(回退平台默认)· 0 = 不设下限 · 有值 = 显式下限。
  // 存 `number|null` 而不是 number —— 用 0 冒充"没配"的话,清空输入框会静默把下限设成
  // "任何金额都入账",而运营以为自己只是恢复了默认。
  const [minDep, setMinDep] = useState<number | null>(null);
  const [minDepDefault, setMinDepDefault] = useState<number>(1);
  // 待归集提醒阈值(2026-09-02 盘点 #9)。三态与最小充值金额同一套。
  const [sweepAlert, setSweepAlert] = useState<number | null>(null);
  const [sweepAlertDefault, setSweepAlertDefault] = useState<number>(1000);
  const [signerSecret, setSignerSecret] = useState('');
  // 保存成功后一次性回显的值。**只活在这一次渲染里** —— 不落库、不重取、刷新即消失。
  const [justSaved, setJustSaved] = useState<string | null>(null);
  // 上一次保存有没有被转成审批单(T13c)。**出款密钥那块的一次性回显要跟着它改口径** ——
  // 转审批时说「现在把它填到签名器」是假话:批准之前签名器认的还是旧密钥,照着填会当场 401。
  const [pending, setPending] = useState(false);
  const [treasuryEvm, setTreasuryEvm] = useState('');
  const [treasuryTron, setTreasuryTron] = useState('');

  // ── 草稿按分区回填(X10,2026-12-21)───────────────────────────────────────────
  // 这一页有五份「勾了 / 改了、还没点那一块的保存」的本地草稿,各属一个分区:
  //   启用网络 `enabled`(充值 · 保存启用网络)· 最小充值 `minDep` · 待归集阈值 `sweepAlert`
  //   · 打款方式 `payoutMode` · 开放提现网络 `payoutNets`。
  // 修前 `put` 在**任一**分区保存成功后无条件用响应覆盖前三份,转审批时又 `load()` 把五份全换回
  // 服务端值 —— 运营在 A 块改了没存、先去存 B 块,A 块的输入被悄悄换回旧值(X10 修前实机复现三处)。
  // 现在:首次加载回填全部;**保存某一块成功(含转审批后的回读)只回填那一块自己的草稿**。
  //
  // 与 T09d `SettingsForm` / X8 `MailForm` 的关系(合入清单第 6 条):
  //  · **相同的一半**:即时动作 / 别的块保存成功后只静默换 `view`(状态、回显、就绪条),不翻骨架屏、
  //    不整页回填;「该回填的」只有首次加载与被保存的那一块自己。
  //  · **刻意不同的一半**:那两页是 antd `Form`,回填是一次 `setFieldsValue` 整表写,所以用
  //    `refillWanted` 开关闸住「要不要整表写」;这一页的草稿是**五个独立的 useState**,没有「整表」可闸,
  //    闸住就等于连被保存那一块也不回显了。所以按分区拆:`refillSection(分区, 数据)` 只写那一块。
  //  · 收敛条件:这一页若改成 antd `Form`,改用那两页的 `refillWanted` 写法。
  //
  // ⚠️ 只改**回填时机**,不改保存内容:每个保存按钮提交的仍是它自己那份草稿,一个字节没变;
  // 默认值仍只来自服务端(`minDepositUsdDefault` / `sweepAlertUsdDefault` 是占位提示,不是草稿,照旧随响应刷新)。
  const refillSection = useCallback((section: DraftSection, data: CustodyView) => {
    switch (section) {
      case 'chains': setEnabled(data.enabled ?? []); break;
      case 'mindep': setMinDep(data.minDepositUsdRaw ?? null); break;
      case 'sweep': setSweepAlert(data.sweepAlertUsdRaw ?? null); break;
      case 'payoutMode': setPayoutMode(data.payoutMode ?? null); break;
      case 'payoutNets': setPayoutNets(data.payoutNetworks ?? []); break;
    }
  }, []);

  /** 服务端回显里不是草稿的占位默认值。随任何一次响应刷新都不会冲掉运营的输入(`setView` 照旧由各调用处无条件写)。 */
  const applyDefaults = useCallback((data: CustodyView) => {
    setMinDepDefault(data.minDepositUsdDefault ?? 1);
    setSweepAlertDefault(data.sweepAlertUsdDefault ?? 1000);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/custody');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setView(json.data);
      applyDefaults(json.data);
      for (const s of ALL_SECTIONS) refillSection(s, json.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, applyDefaults, refillSection]);

  useEffect(() => { load(); }, [load]);

  /**
   * 转审批后的回读(`notifyTenantSave` 的 reload 参数):静默重读服务端,**只回填被保存那一块**。
   * 不翻 `loading`(否则三个 Tab 换成骨架屏),不碰别的分区的草稿。
   */
  async function refreshSection(own: DraftSection | null) {
    try {
      const res = await fetch('/api/admin/custody');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setView(json.data);
      applyDefaults(json.data);
      if (own) refillSection(own, json.data);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    }
  }

  /** @param own 这个保存按钮属于哪个有草稿的分区;xpub / RPC / key / 密钥 / 国库这类保存后由调用方自己清空输入框的传 null。 */
  async function put(body: Record<string, unknown>, okMsg: string, tag: string, own: DraftSection | null = null) {
    setBusy(tag);
    try {
      const res = await fetch('/api/admin/custody', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      setView(json.data);
      applyDefaults(json.data);
      if (own) refillSection(own, json.data);
      // 国库地址 / 出款密钥 / 最小充值 / 出款模式这四个动作会动资金闸 —— 闸开着时放松的那几项
      // 被还原成旧值、转成一张审批单,这里必须说清「已生效 X / 哪几项在等谁批 / 批准前仍是旧值」
      // 并回读服务端的值(共用 `notifyTenantSave`,T13b 定的那一份;别在这一页另写解读代码)。
      // 回读只回填被保存的那一块(X10):别的分区里运营改了没存的草稿不许被换回。
      // 其余动作的响应里没有 `pendingApproval`,它会原样用这一页平时的成功文案。
      notifyTenantSave(json.data, okMsg, () => { void refreshSection(own); }, message);
      setPending((json.data?.pendingApproval ?? null) !== null);
      return true;
    } catch (e) {
      // 「已有一张放松管控申请在等批」不是报错,是一件可以等的事(黄色,并说清这次一格都没写)。
      notifyTenantSaveError(e, '操作失败', message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  function familyCard(family: Family) {
    const fv = family === 'EVM' ? view?.evm : view?.tron;
    return (
      <Card size="small" title={FAMILY_LABEL[family]} style={{ marginBottom: 16 }}>
        <Space direction="vertical" style={{ display: 'flex' }} size={10}>
          <Input.TextArea
            rows={2}
            placeholder={`粘贴 ${family} 账户级 xpub(扩展公钥,只读)`}
            value={xpubInput[family]}
            onChange={(e) => setXpubInput((s) => ({ ...s, [family]: e.target.value }))}
          />
          {/* 2026-09-03 用户实撞后加:换了 xpub 去归集,发现老地址上的钱新种子归不走。 */}
          {fv?.configured && (
            <Text type="warning" style={{ fontSize: 12 }}>
              ⚠️ <b>换 xpub 不会改动已分配的充值地址</b>(地址是玩家手里的永久资产,会继续收钱入账)——
              但老地址上的钱只有<b>老钱包的种子</b>能归集。换之前先用老种子把待归集清零,否则旧树会持续积累归不走的入账。
            </Text>
          )}
          <Space>
            <Button type="primary" loading={busy === `set-${family}`} disabled={!xpubInput[family].trim()}
              onClick={async () => { const ok = await put({ action: 'setXpub', family, xpub: xpubInput[family].trim() }, '已保存,请核对派生地址并完成校验', `set-${family}`); if (ok) setXpubInput((s) => ({ ...s, [family]: '' })); }}>
              保存 xpub
            </Button>
            {fv?.configured && (!fv.readable
              ? <Tag color="red">xpub 读不出来 · 需重填</Tag>
              : fv.verified ? <Tag color="green">已校验 · 可上线</Tag> : <Tag color="orange">待校验</Tag>)}
          </Space>

          {fv?.configured && fv.address0 && (
            <Alert
              type={fv.verified ? 'success' : 'warning'}
              showIcon
              message="派生地址校验(0 号地址)"
              description={
                <Space direction="vertical" size={6} style={{ display: 'flex' }}>
                  <Text code copyable style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{fv.address0}</Text>
                  {/* **这句是唯一的防线,别删**(2026-08-31 实撞后加)。
                      0 号地址同时是**第一个玩家的充值地址**(ADR-44,用户拍板维持现状)——
                      往这里转的钱会变成那个玩家的余额,不是运营的钱。
                      当天生产演示环境就有人照着这个地址转了 20 USDC,而页面上没有任何字提示。
                      触发者是最熟悉这套系统的人 —— 所以这不是「看仔细点就能避免」的问题。 */}
                  <Text type="danger" strong style={{ fontSize: 12 }}>
                    ⚠️ 仅用于核对,请勿向此地址转账 —— 它同时是第一个玩家的充值地址,转进来的钱会变成那个玩家的余额。
                  </Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    请在你自有的 {family} 钱包中确认此地址由你控制(私钥在你手中)。确认后点击下方按钮,该家族的链方可上线充值。
                    <b>若 xpub 配错或非你所有,玩家充值将无法取回。</b>
                  </Text>
                  {!fv.verified && (
                    <Button danger size="small" loading={busy === `verify-${family}`}
                      onClick={() => put({ action: 'verify', family }, '已校验,该家族链可上线', `verify-${family}`)}>
                      我已在自有钱包确认此地址属于我
                    </Button>
                  )}
                </Space>
              }
            />
          )}
        </Space>
      </Card>
    );
  }

  /**
   * 保存「启用哪些链 + 每条链展示哪些币」。
   *
   * ⚠️ **关掉一条链会让那条链停止扫链** —— 而充值地址是**永久且公开**的:
   * 老玩家、交易所里存了提币模板的,停用之后照样会转过来,而我们不再扫
   * = 钱到了我方地址却**零记录**(F1 那个形态)。
   *
   * 而这个按钮**同时写两件事**(启用哪些链 / 展示哪些币),所以「我只是想改个币种」
   * 也会把本地那份启用列表一并写回去 —— 本地状态若不完整(另一个标签页刚改过、
   * 首次加载失败),就会**静默关掉几条链**。2026-09-02 实撞过一次这个形状。
   *
   * 所以:**只要这次保存会关掉当前已启用的链,就先弹确认并列出是哪几条。**
   * 只对「关」拦一道,「开」不拦 —— 开不会让任何钱消失。
   */
  async function saveChains() {
    const body = {
      action: 'setDepositChains',
      networks: enabled,
      // 全勾 = 存空数组(等于「全部展示」)—— 不存一份与平台目录等价的名单,
      // 否则平台以后加币,这个租户会莫名其妙看不到新币。
      tokens: Object.fromEntries(enabled.map((n) => {
        const c = catalog.find((x) => x.network === n);
        const v = visible[n] ?? c?.visibleTokens ?? [];
        return [n, c && v.length === c.tokens.length ? [] : v];
      })),
    };
    // 比的是**服务端当前值**与将要提交的值,不是「用户点了几下」——
    // 静默关闭的成因恰恰是本地状态与服务端不一致,拿本地跟本地比等于没比。
    const willDisable = (view?.enabled ?? []).filter((n) => !enabled.includes(n));
    if (willDisable.length === 0) {
      await put(body, '已保存启用网络与展示币种', 'chains', 'chains');
      return;
    }
    const names = willDisable.map((n) => catalog.find((c) => c.network === n)?.label ?? n);
    modal.confirm({
      title: `这次保存会关闭 ${willDisable.length} 条链的充值`,
      width: 560,
      okText: '确认关闭',
      okButtonProps: { danger: true },
      cancelText: '取消',
      content: (
        <div>
          <Paragraph style={{ marginBottom: 8 }}>
            将关闭:<b>{names.join('、')}</b>
          </Paragraph>
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            关闭之后这些链<b>不再扫链</b>。而充值地址是<b>永久且公开</b>的 ——
            老玩家、交易所里存了提币模板的,照样会往那儿转,
            而我们不再扫,那些钱<b>不会入账、也不会留下任何记录</b>。
            <br />如果你只是想改「展示哪些币种」,请先把上面这几条链勾回来再保存。
          </Paragraph>
        </div>
      ),
      onOk: () => put(body, '已保存启用网络与展示币种', 'chains', 'chains'),
    });
  }

  const catalog = view?.catalog ?? [];
  // 就绪条要的:登记了几个国库地址(归集的目的地)
  const treasuryCount = (view?.treasury?.evm?.length ?? 0) + (view?.treasury?.tron?.length ?? 0);
  function familyVerified(f: Family) { return (f === 'EVM' ? view?.evm.verified : view?.tron.verified) === true; }

  return (
    <div>
      {/* 标题由页头承担(custody/page.tsx);2026-07-31 批 4 实机拍到本页两个标题 ——
          与 VIP/签到/提现规则/系统配置/风控规则同类,第 6 处。level 5 的分节小标题保留。 */}
      <Paragraph type="secondary">
        你自持私钥,仅向平台提供只读的收款公钥(xpub)。平台用它为每个玩家派生充值地址、监听到账并入账,<b>私钥永不上平台</b>。归集与出款由你用自有钱包完成。
      </Paragraph>
      <Alert
        type="error" showIcon style={{ marginBottom: 16 }}
        message="重要:请务必核对派生地址"
        description="xpub 配错、或填入你没有对应私钥的 xpub,会导致玩家充值的资金永久无法取回。每个家族必须完成「派生地址校验」后其网络才会对玩家开放。"
      />

      {/* ── 三个 Tab(2026-09-01 用户拍板)──────────────────────────────────────
          充值 / 提现 / 归集三块配的是三件事,原来是一条长页面往下滚,
          配到一半不知道还剩什么没配。

          ⚠️ **Tab 会把没打开的那一块藏起来** —— 而这一页配错的后果是收不到钱或钱追不回来
          (2026-07-31 把它从「系统配置」的 Tab 里提成独立页,判据正是「动钱的配置不该藏起来」)。
          所以 Tab **之上**常驻一条「配置就绪」条:不打开也看得出哪一块还没配好。
          少了那条,分 Tab 就是把可见性换成了整洁。 */}
      <div style={{ marginBottom: 16, padding: '8px 12px', background: 'rgba(0,0,0,0.02)', borderRadius: 8 }}>
        <Space size="large" wrap>
          <span><Text type="secondary">充值:</Text>{' '}
            {(view?.liveNetworks ?? []).length
              ? <Tag color="green">已开放 {(view?.liveNetworks ?? []).length} 条链</Tag>
              : <Tag color="red">还没有链对玩家开放</Tag>}</span>
          <span><Text type="secondary">提现:</Text>{' '}
            {/* **三态,不是两态**(2026-09-01 用户实撞一小时):
                签名器在敲门但进不来,与「租户就是不跑签名器」是两件事 ——
                前者一分钟能修好,后者根本不用管。此前两者都显示成「未配」。 */}
            {view?.signerAuth
              ? <Tag color="red">{view.signerAuth.title}</Tag>
              : view?.payoutSecretSet
                ? <Tag color="green">自动出款已配</Tag>
                : <Tag color="orange">未配 · 出款走手动回填</Tag>}</span>
          <span><Text type="secondary">归集:</Text>{' '}
            {treasuryCount > 0
              ? <Tag color="green">国库地址已登记</Tag>
              : <Tag color="orange">未登记国库地址 · 归集无处可去</Tag>}</span>
        </Space>
      </div>

      <Tabs
        defaultActiveKey="deposit"
        items={[
          { key: 'deposit', label: '充值', children: (<Card loading={loading}>

      <Card size="small" title="最小充值金额" style={{ marginBottom: 16 }}>
        <Space>
          <InputNumber min={0} max={1_000_000} step={1} value={minDep}
            onChange={(v) => setMinDep(v == null ? null : Number(v))}
            style={{ width: 200 }} addonAfter="USD" placeholder={`留空=平台默认 $${minDepDefault.toLocaleString()}`} />
          <Button type="primary" loading={busy === 'mindep'} onClick={() => put({ action: 'setMinDeposit', usd: minDep }, '已保存最小充值金额', 'mindep', 'mindep')}>保存</Button>
        </Space>
        <div style={{ marginTop: 6 }}>
          <Text type="secondary" style={{ fontSize: 12 }}>
            低于此金额的到账不入账(避免灰尘/gas 浪费)。玩家充值页会<b>醒目提示</b>此下限。
            <br /><b>留空 = 用平台默认(${minDepDefault.toLocaleString()});填 0 = 不设下限,任何金额都入账</b> —— 留空和填 0 不是一回事。
          </Text>
        </div>
      </Card>

      {familyCard('EVM')}
      {familyCard('TRON')}

      <Divider />
      <Title level={5}>启用充值网络与展示币种</Title>
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        先勾选对玩家开放的链,再勾这条链上要<b>推荐给玩家</b>的币种。
        仅当对应家族已校验、且平台已配置该链合约时可启用;生产环境自动隐藏测试网。
        <br />每条链有哪些币是<b>平台定的</b>(合约地址是链的事实,不是你的选择);
        某条链一个币都不勾 = 全部展示。
      </Paragraph>
      {/* ⚠️ 这段提示是这一块的**边界说明**,不能省:
          运营最容易把「取消勾选」理解成「以后转这个币过来我们就不认了」,而事实相反。 */}
      <Alert
        type="info" showIcon style={{ marginBottom: 14 }}
        message="取消勾选币种不会让那个币「收不到」"
        description={
          <>玩家仍然可能转没勾选的币过来 —— 同一条链上所有币<b>共用同一个地址</b>,链上没人拦得住。
          收到照样入账:钱已经到了,拒收等于把玩家的钱变没。
          所以币种勾选只减少「我们推荐你转什么」,<b>不减少「我们认什么」</b>。</>}
      />
      <Space direction="vertical" size={14} style={{ display: 'flex' }}>
        {catalog.map((c) => {
          const disabled = !c.allowed || !c.contractConfigured || !familyVerified(c.family);
          const reason = !c.allowed ? '(测试网,生产禁用)' : !c.contractConfigured ? '(平台未配置合约)' : !familyVerified(c.family) ? '(该家族尚未校验)' : '';
          const on = enabled.includes(c.network);
          const picked = visible[c.network] ?? c.visibleTokens;
          return (
            <div key={c.network}>
              <Checkbox
                disabled={disabled}
                checked={on}
                onChange={(e) => setEnabled((s2) => e.target.checked ? [...s2, c.network] : s2.filter((x) => x !== c.network))}
              >
                <b>{c.label}</b> {c.isTestnet && <Tag color="blue">测试网</Tag>}
                {reason && <Text type="secondary" style={{ fontSize: 12 }}> {reason}</Text>}
              </Checkbox>
              {/* 币种缩进在链下面:**没启用的链不显示币种** —— 链都没开,谈不上展示哪几个币。
                  单币种的链也要**列出来并说明**,不能静默省略:缺席与故障长得一模一样
                  (2026-09-02 用户实拍过一次)。 */}
              {on && (
                <div style={{ marginLeft: 24, marginTop: 6 }}>
                  {c.tokens.length > 1 ? (
                    <Checkbox.Group
                      value={picked}
                      // **平台关掉的币列出来但不可勾选**,并写明是谁关的 ——
                      // 静默去掉的话租户会以为「币没了 / 功能坏了」。
                      options={c.tokens.map((t) => (c.offTokens.includes(t)
                        ? { label: `${t}(平台已关闭充值)`, value: t, disabled: true }
                        : { label: t, value: t }))}
                      onChange={(v) => setVisible((s2) => ({ ...s2, [c.network]: v as string[] }))}
                    />
                  ) : (
                    // **单币种的链也要看「平台关没关它」**(2026-09-02 第二轮盘点 #9)。
                    // 上面那个多币种分支会写「(平台已关闭充值)」,这一支原来完全不看 ——
                    // 同一个页面上两个分支对同一件事一个说得清、一个说不出。
                    // 当前结构上关不掉(不许停用出款代币),但库里可表示(老环境的历史行)。
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      只有 {c.tokens[0] ?? '—'} 一种币,没得选
                      {c.tokens[0] && c.offTokens.includes(c.tokens[0]) && (
                        <Text type="warning" style={{ fontSize: 12 }}>—— 而且<b>平台已关闭它的充值</b>,玩家在这条链上选不到任何币</Text>
                      )}
                    </Text>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </Space>
      <div style={{ marginTop: 16 }}>
        {/* **一个保存按钮**:两块合并之后,分两个按钮最容易「改了三条链只存了一条」。
            后端也合成了一个原子动作 —— 分两次写会出现「链开了但币种没存上」的半成品。 */}
        <Button type="primary" loading={busy === 'chains'} onClick={saveChains}>
          保存
        </Button>
      </div>

      <Divider />
      <Title level={5}>RPC 节点(每租户自带,可选)</Title>
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        填你自己的节点 —— 充值扫链走你的配额,<b>打款/归集签名器也会随单收到它</b>(签名器机器上自己配的 RPC_URL_* 优先)。留空则回退平台默认 RPC。含 API key,<b>加密存储、只回显脱敏</b>。
        <br /><b>EVM 链</b>填 jsonrpc 端点(Infura / Alchemy 给的完整地址);
        <b>Tron 链</b>填 TronGrid 站点<b>根地址</b>(如 <Text code>https://nile.trongrid.io</Text>,<b>不带 /jsonrpc 等路径</b> —— 系统会自己拼接口路径,填了路径整条链会静默扫不到,2026-09-03 实撞)。
      </Paragraph>
      <Space direction="vertical" size={12} style={{ display: 'flex' }}>
        {catalog.filter((c) => c.allowed && c.contractConfigured).map((c) => {
          const st = view?.rpc?.[c.network];
          return (
            <div key={`rpc-${c.network}`}>
              <Text>{c.label}</Text>{st?.configured && (st.readable
                ? <Text type="secondary" style={{ fontSize: 12 }}> · 当前:{st.masked}</Text>
                : <Text type="danger" style={{ fontSize: 12 }}> · ⚠️ 已配置但<b>读不出来</b>,需重新填写</Text>)}
              <Space.Compact style={{ display: 'flex', marginTop: 4 }}>
                <Input
                  placeholder={c.family === 'TRON' ? 'https://api.trongrid.io' : 'https://arbitrum-mainnet.infura.io/v3/<KEY>'}
                  value={rpcInput[c.network] ?? ''}
                  onChange={(e) => setRpcInput((s) => ({ ...s, [c.network]: e.target.value }))}
                  autoComplete="off" data-1p-ignore data-lpignore="true" data-form-type="other"
                />
                <Button type="primary" loading={busy === `rpc-${c.network}`}
                  onClick={async () => { const ok = await put({ action: 'setRpc', network: c.network, url: rpcInput[c.network] ?? '' }, '已保存 RPC', `rpc-${c.network}`); if (ok) setRpcInput((s) => ({ ...s, [c.network]: '' })); }}>
                  保存
                </Button>
              </Space.Compact>
              {c.thirdPartyReady && (() => {
                // 第三方独立取数三态(T7b,D-523 第 9 条)——两行事实:key 来源 · 最近一轮实际数据源。
                // 按链族取对应那把 key 的来源:TRON 系 = TronScan,EVM 系 = Etherscan。
                const origin = c.family === 'EVM' ? view?.etherscanApiKeyOrigin : view?.tronScanApiKeyOrigin;
                return (
                <div style={{ marginTop: 4 }}>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    第三方 key:{
                      origin === 'tenant' ? '本租户'
                        : origin === 'platform' ? '共用平台'
                          : '未配置(同源)'
                    }
                  </Text>
                  <br />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    最近一轮实际数据源:{
                      c.thirdPartyLastRun?.sourceKind === 'THIRD_PARTY' ? '第三方'
                        : c.thirdPartyLastRun?.sourceKind === 'SAME_SOURCE'
                          ? (c.thirdPartyLastRun.fallbackReason ? `同源(第三方失败,${c.thirdPartyLastRun.fallbackReason})` : '同源')
                          : '还没跑过'
                    }
                  </Text>
                </div>
                );
              })()}
            </div>
          );
        })}
        {catalog.some((c) => c.family === 'TRON' && c.allowed) && (
          <div>
            <Text>TronGrid API Key(可选){view?.tronApiKeySet && <Text type="secondary" style={{ fontSize: 12 }}> · 已配置</Text>}</Text>
            <Space.Compact style={{ display: 'flex', marginTop: 4 }}>
              <Input.Password placeholder="TRON-PRO-API-KEY" value={tronKey} onChange={(e) => setTronKey(e.target.value)} autoComplete="new-password" data-1p-ignore data-lpignore="true" data-form-type="other" />
              <Button type="primary" loading={busy === 'tronkey'}
                onClick={async () => { const ok = await put({ action: 'setTronApiKey', key: tronKey }, '已保存 Tron API Key', 'tronkey'); if (ok) setTronKey(''); }}>
                保存
              </Button>
            </Space.Compact>
          </div>
        )}
        {catalog.some((c) => c.family === 'TRON' && c.allowed) && (
          <div>
            {/* 与上面的 TronGrid key 是两码事——那是同源节点的 key,这个是第三方独立数据源
                (TronScan)的 key(战役「对账优化」T7b)。留空 = 回落同源,不报错。 */}
            <Text>TronScan API Key(可选,第三方独立取数){view?.tronScanApiKeySet && <Text type="secondary" style={{ fontSize: 12 }}> · 已配置</Text>}</Text>
            <Space.Compact style={{ display: 'flex', marginTop: 4 }}>
              <Input.Password placeholder="TronScan API Key" value={tronScanKey} onChange={(e) => setTronScanKey(e.target.value)} autoComplete="new-password" data-1p-ignore data-lpignore="true" data-form-type="other" />
              <Button type="primary" loading={busy === 'tronscankey'}
                onClick={async () => { const ok = await put({ action: 'setTronScanApiKey', key: tronScanKey }, '已保存 TronScan API Key', 'tronscankey'); if (ok) setTronScanKey(''); }}>
                保存
              </Button>
            </Space.Compact>
          </div>
        )}
        {catalog.some((c) => c.family === 'EVM' && c.allowed) && (
          <div>
            {/* EVM 三条链(Ethereum / Arbitrum One / Arb Sepolia)共用一把 Etherscan V2 多链 key
                (战役「对账优化」T7b 第②段)。只写不读;留空保存 = 清除,回落平台 key 或同源,不报错。 */}
            <Text>Etherscan API Key(可选,第三方独立取数){view?.etherscanApiKeySet && <Text type="secondary" style={{ fontSize: 12 }}> · 已配置</Text>}</Text>
            <Space.Compact style={{ display: 'flex', marginTop: 4 }}>
              <Input.Password placeholder="Etherscan API Key" value={etherscanKey} onChange={(e) => setEtherscanKey(e.target.value)} autoComplete="new-password" data-1p-ignore data-lpignore="true" data-form-type="other" />
              <Button type="primary" loading={busy === 'etherscankey'}
                onClick={async () => { const ok = await put({ action: 'setEtherscanApiKey', key: etherscanKey }, '已保存 Etherscan API Key', 'etherscankey'); if (ok) setEtherscanKey(''); }}>
                保存
              </Button>
            </Space.Compact>
          </div>
        )}
      </Space>

      <Divider />
      <div>
        <Text type="secondary">当前对玩家开放的链:</Text>{' '}
        {(view?.liveNetworks ?? []).length
          ? (view?.liveNetworks ?? []).map((n) => <Tag key={n} color="green">{n}</Tag>)
          : <Text type="secondary">暂无(完成校验并启用后开放)</Text>}
      </div>
          </Card>) },
          { key: 'withdraw', label: '提现', children: (<Card loading={loading}>

      {/* ── 打款方式(2026-08-11 建,2026-09-02 从「提现规则」页搬来)─────────────
          放在这一页的**最前面**,因为它决定下面还要不要配签名器:
          「谁来把币打出去」和「在哪条链上打、用哪个币」是同一件事的两个面,
          原先一个在提现规则页、一个在这里,配的人要来回跳。
          它本身不是新能力,是让系统知道你选了哪条已有的路 —— 在此之前系统无从区分
          「故意不跑签名器」和「签名器挂了」,于是走人工打款的租户,服务状况页那张
          签名器卡片永远红着,而长期红着的牌等于没有牌。 */}
      <Title level={5} style={{ marginTop: 0 }}>打款方式</Title>
      <Radio.Group
        optionType="button" buttonStyle="solid"
        value={payoutMode ?? undefined}
        onChange={(e) => setPayoutMode(e.target.value as PayoutMode)}
        options={[
          { value: 'AUTO', label: '自动打款(签名器)' },
          { value: 'MANUAL', label: '人工打款' },
        ]}
      />
      <Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 12, maxWidth: 760 }}>
        {payoutMode === 'AUTO'
          ? <>你在自己主机上运行签名器(<Text code>npm run payout:signer</Text>),它持金库私钥自动打币、回报哈希。私钥不上平台。<b>选了这项而没把签名器跑起来,服务状况页会报红</b> —— 那正是它该报的。</>
          : <>不运行签名器。提现放行后进「待打款」,由你在<b>提现审核</b>页用自有钱包打币,再回填交易哈希。适合量小。选了这项后:服务状况页不再要求签名器在线;若有签名器仍在轮询,平台会<b>拒绝给它派单</b>(否则它和你可能各打一次)。</>}
      </Paragraph>
      <Button type="primary" loading={busy === 'payoutMode'} disabled={payoutMode === null}
        onClick={() => put({ action: 'setPayoutMode', mode: payoutMode }, '已保存打款方式', 'payoutMode', 'payoutMode')}>
        保存打款方式
      </Button>

      <Divider />
      <Title level={5}>开放提现的网络</Title>
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        勾选允许玩家提现的链。<b>每条链用哪个币出款是平台定的</b>(见括号里那个)——
        你只决定在哪几条链上开放提现。
        {/* 2026-09-02:用户提「自动打款才需要配提现网络」。**这一条两种打款方式都要配** ——
            它决定的是**玩家在提现页能选到哪几条链**,不是签名器往哪打。人工打款下不配的话,
            玩家看到的是「暂未开放提现」、连表单都没有(2026-08-10 实撞过一次)。
            所以它不跟着打款方式收起来,只在人工打款时把话说清楚。 */}
        <br />
        <b>两种打款方式都要配这一项</b> —— 它决定玩家在提现页能选到哪几条链
        {payoutMode === 'MANUAL' ? '(人工打款也一样:玩家先选链填地址,你再照单打款)' : ''}
        ,一条都不勾玩家就提不了现。
      </Paragraph>
      {/* 一条都没勾 = 玩家提现页整页显示「暂未开放提现」。这不是异常,是**配置没做完**,
          而它此前完全没有信号(2026-08-10 实机:玩家看到的提现页没有填地址的地方,
          提交后钱被冻住,单子在后台既批不了也只能拒)。常驻警示,不是 toast。 */}
      {payoutNets.length === 0 && (
        <Alert
          type="warning" showIcon style={{ marginBottom: 12 }}
          message="当前一条出款网络都没开放 —— 玩家提不了现"
          description="玩家打开提现页会看到「暂未开放提现」,没有可提交的表单。勾选下面至少一条。"
        />
      )}
      <Space direction="vertical" size={8} style={{ display: 'flex' }}>
        {catalog.map((c) => {
          // 平台没给这条链定出款代币 = 它发不出款,勾了也没用 —— 置灰并说明,不静默省略。
          const noToken = !c.payoutToken;
          return (
            <Checkbox
              key={`pn-${c.network}`}
              disabled={noToken}
              checked={payoutNets.includes(c.network)}
              onChange={(e) => setPayoutNets((s2) => e.target.checked
                ? [...s2, c.network] : s2.filter((x) => x !== c.network))}
            >
              <b>{c.label}</b>{' '}
              {noToken
                ? <Text type="secondary" style={{ fontSize: 12 }}>(平台未给这条链指定出款代币,开不了)</Text>
                : <Text type="secondary" style={{ fontSize: 12 }}>提现用 {c.payoutToken}</Text>}
              {c.isTestnet && <Tag color="blue" style={{ marginLeft: 6 }}>测试网</Tag>}
            </Checkbox>
          );
        })}
      </Space>
      <div style={{ marginTop: 14 }}>
        <Button type="primary" loading={busy === 'payoutNets'}
          onClick={() => put({ action: 'setPayoutNetworks', networks: payoutNets }, '已保存开放提现的网络', 'payoutNets', 'payoutNets')}>
          保存
        </Button>
      </div>

      <Divider />
      {/* ── 签名器那一整段只在「自动打款」下出现(2026-09-02 用户要求)──────────────
          人工打款不跑签名器,鉴权密钥、一次性回显、"不要填私钥"的警示对他一条都用不上;
          摆在那里只会让人以为"是不是还得配这个"。
          **只藏不删**:改回自动打款,原样出现,已保存的密钥也还在(平台只回
          `payoutSecretSet` 这个布尔值,藏起来不等于清掉了)。 */}
      {payoutMode === 'MANUAL' ? (
        <Alert
          type="info" showIcon style={{ marginBottom: 16, maxWidth: 760 }}
          message="人工打款不需要配签名器"
          description={<>放行的单子进「待打款」,你在<b>提现审核</b>页用自有钱包打币、回填交易哈希。
          想改成让程序自动打,把上面的打款方式切成「自动打款(签名器)」,这里会出现签名器的配置。</>}
        />
      ) : (<>
      <Title level={5}>M2 自动出款签名(可选)</Title>
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        设一个密钥给你的 <b>signer 守护进程</b>(命令 npm run payout:signer,持金库私钥、在你自己主机运行,<b>私钥不上平台</b>)。它用此密钥拉取待打款、自动签名广播、回报 txHash。不配则出款用后台「回填 txHash」手动完成(M1)。
      </Paragraph>
      {/* ── 「不要填私钥」(2026-09-01 用户提出)────────────────────────────────
          用户 —— 本系统最熟悉的人 —— 问了一句「这里是不是填国库地址的私钥」。
          按 F1 那条同一个判据:**连他都要确认一次,说明文案挡不住手滑**。
          而这一处填错的后果是**金库当场失守**:私钥会被加密存进平台的租户配置表,
          任何能读平台库的人 + CUSTODY_ENC_KEY 就拿到了它,
          而私钥泄漏**换不了** —— 钱当场可以被转走。
          所以补一条危险色的说明,并**给一个看得出形状的例子** ——
          「强随机串」四个字对没做过这件事的人是抽象的,一个例子胜过一句形容。 */}
      <Alert
        type="error" showIcon style={{ marginBottom: 12, maxWidth: 640 }}
        message="不要填私钥"
        description={
          <span style={{ fontSize: 13 }}>
            这里填的是<b>你自己编的一串随机字符</b>,只用来让 signer 证明「我是这个租户的」——
            它<b>动不了一分钱</b>。<br />
            金库私钥只放在 signer 那台机器的 <code>.env</code> 里(<code>PAYOUT_PRIVATE_KEY</code>),
            <b>任何情况下都不要填进这个框</b> —— 填进来等于把金库私钥交给平台,而私钥泄漏是换不了的。
            <br />
            <Text type="secondary" style={{ fontSize: 12 }}>
              例子:<code>a7f3c9e2b18d4056a1c7e93f2b6d80f4</code>(随便一串,够长够乱就行;
              可以用 <code>openssl rand -hex 16</code> 生成)。<br />
              私钥长这样 —— <b>看到 0x 开头的 64 位十六进制就是私钥,不要往这里填</b>:
              <code>0x4c0883a69102937d6231471b5dbb6204fe512961708279a48e0f2b1a1b2c3d4e</code>
            </Text>
          </span>
        }
      />
      <div style={{ marginBottom: 16 }}>
        <Text>signer 鉴权密钥{view?.payoutSecretSet && <Text type="secondary" style={{ fontSize: 12 }}> · 已配置</Text>}</Text>
        <Space.Compact style={{ display: 'flex', marginTop: 4, maxWidth: 600 }}>
          <Input.Password placeholder="你自己编的随机串(不是私钥),填进 signer 的 PAYOUT_SECRET" value={signerSecret} onChange={(e) => setSignerSecret(e.target.value)} autoComplete="new-password" data-1p-ignore data-lpignore="true" data-form-type="other" />
          {/* 「帮我生成」(2026-09-01):省掉 `openssl rand -hex 16` 那一步,
              也避免有人图省事填个太短的 —— 用户 `.env` 里那个就是 8 位手打的。
              用 `crypto.getRandomValues`,不用 `Math.random`(后者不是密码学随机)。 */}
          <Button onClick={() => {
            const b = new Uint8Array(16);
            crypto.getRandomValues(b);
            setSignerSecret([...b].map((x) => x.toString(16).padStart(2, '0')).join(''));
          }}>帮我生成</Button>
          <Button type="primary" loading={busy === 'signer'} onClick={async () => {
            const typed = signerSecret;
            const ok = await put({ action: 'setPayoutSecret', secret: typed }, '已保存 signer 密钥', 'signer');
            // **保存成功后一次性回显**(2026-09-01)。见下方那块的说明。
            if (ok) { setJustSaved(typed); setSignerSecret(''); }
          }}>保存</Button>
        </Space.Compact>
      </div>
      {/* ── 一次性回显(2026-09-01 用户实撞一小时)────────────────────────────
          这个框是**只写不读**的(平台只回一个「已配置」的布尔值,永远不把值显示回来)——
          那本身是对的,密钥不该在页面上能被看到。但它造出一个流程缺口:

            ① 你填了一串 → 保存 → ② **它立刻消失,再也看不到**
            ③ 而你还得把**同一串**填到第二个地方(签名器所在机器的 `.env`)
            ④ 没做、或填了别的值 —— 此前**没有任何东西告诉你**

          2026-09-01 实撞:`.env` 里是个 8 位旧串、后台是新的 32 位串,
          签名器连敲一小时 401,最后靠人从三个方向对出来。

          值本来就是你自己刚刚输入的,保存后回显给你**不多泄漏任何东西**;
          而不回显的代价就是那一小时。**只在这一次渲染里存在**(state,不落库、不重取)。 */}
      {justSaved && (
        <Alert
          type={pending ? 'warning' : 'success'} showIcon closable onClose={() => setJustSaved(null)}
          style={{ marginBottom: 16, maxWidth: 640 }}
          message={pending ? '已提交审批 —— 批准之后再把它填到签名器那台机器上' : '已保存 —— 现在把它填到签名器那台机器上'}
          description={
            <div style={{ fontSize: 13 }}>
              <div style={{ marginBottom: 6 }}>
                {pending
                  ? <>这把新密钥<b>还没有生效</b>:批准之前签名器认的仍是旧密钥,现在就换过去会连不上。批准之后,在签名器所在机器的 <code>.env</code> 里加上这一行(<b>两边必须是同一个值</b>):</>
                  : <>在签名器所在机器的 <code>.env</code> 里加上这一行(<b>两边必须是同一个值</b>):</>}
              </div>
              <Input.TextArea readOnly value={`PAYOUT_SECRET="${justSaved}"`} autoSize style={{ fontFamily: 'monospace', fontSize: 12 }} />
              <Space style={{ marginTop: 8 }}>
                {/* 原来不管复制成没成都提示「已复制」—— http 环境下剪贴板接口不存在,运营以为复制了、签名器那边却拿不到这一行 */}
                <Button size="small" onClick={async () => {
                  if (await copyText(`PAYOUT_SECRET="${justSaved}"`)) message.success('已复制');
                  else message.error('复制失败,请手动选中上面这一行复制');
                }}>复制这一行</Button>
                <Text type="danger" style={{ fontSize: 12 }}>只显示这一次,刷新后就看不到了</Text>
              </Space>
              <div style={{ marginTop: 6 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  改完重启签名器(<code>npm run payout:signer</code>)—— 它是启动时读 <code>.env</code> 的。
                </Text>
              </div>
            </div>
          }
        />
      )}

      </>)}

      <Divider />
      <Title level={5}>国库地址登记(选填 · 偿付能力核对)</Title>
      <Paragraph type="secondary" style={{ marginBottom: 12 }}>
        平台<b>每天</b>核对一次「可用链上资产 ≥ 欠玩家的钱」:可用资产 = 国库与真的收到过钱的充值地址上的链上稳定币,<b>扣掉被发行方冻结的那部分</b>;
        欠玩家的钱 = 玩家余额 + 未决提现 + 待领返佣 / 返水;有过法币入账的站点资产不足时判「核不了」(链上看不到法币那一半),不判资不抵债。
        (2026-09-01 起资产侧逐地址打链,每小时一轮是白烧配额,所以每天一轮。)热钱包地址由 signer 连上来<b>自动上报</b>,不用填;
        这里登记的是 signer 够不到的<b>冷钱包 / 储备钱包</b> —— 不登记就不算进可见资产。
        {/* 2026-08-30 勘误:原文写「不登记的话核对会一直提示资产偏低」,而那句话在
            **一个地址都没有**的时候是假的 —— 判定层此时返回 skipped(不报警),
            理由是"一行永远黄着的提醒会让整页没人看"。真实行为分两档,要说清楚。 */}
        <b>一个地址都没有时,这项核对整条不生效</b>(不会报警,<a href="/admin/reconciliation/safety">资金安全</a>页会写明「当前不生效」);
        登记了一部分而资金大头在冷钱包里,核对才会提示资产偏低。
        只填地址(公开信息),<b>绝不要填私钥</b>。
      </Paragraph>
      {(view?.treasury?.observedEvm || view?.treasury?.observedTron) && (
        <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
          signer 已自报:{view.treasury?.observedEvm && <Text code>{view.treasury.observedEvm}</Text>}{' '}
          {view.treasury?.observedTron && <Text code>{view.treasury.observedTron}</Text>}
        </Paragraph>
      )}
      <div style={{ marginBottom: 12 }}>
        <Text>EVM 冷钱包地址(每行一个,最多 20;保存 = 整组替换{(view?.treasury?.evm?.length ?? 0) > 0 && <Text type="secondary" style={{ fontSize: 12 }}> · 已登记 {view?.treasury?.evm.length} 个</Text>})</Text>
        <Space.Compact style={{ display: 'flex', marginTop: 4, maxWidth: 640 }}>
          <Input.TextArea rows={2} placeholder={view?.treasury?.evm?.join('\n') || '0x…'} value={treasuryEvm} onChange={(e) => setTreasuryEvm(e.target.value)} />
          <Button type="primary" loading={busy === 'treasury-evm'} onClick={async () => {
            const ok = await put({ action: 'setTreasury', family: 'EVM', addresses: treasuryEvm.split('\n') }, '已保存 EVM 国库地址', 'treasury-evm');
            if (ok) setTreasuryEvm('');
          }}>保存</Button>
        </Space.Compact>
      </div>
      <div style={{ marginBottom: 16 }}>
        <Text>Tron 冷钱包地址(每行一个{(view?.treasury?.tron?.length ?? 0) > 0 && <Text type="secondary" style={{ fontSize: 12 }}> · 已登记 {view?.treasury?.tron.length} 个</Text>})</Text>
        <Space.Compact style={{ display: 'flex', marginTop: 4, maxWidth: 640 }}>
          <Input.TextArea rows={2} placeholder={view?.treasury?.tron?.join('\n') || 'T…'} value={treasuryTron} onChange={(e) => setTreasuryTron(e.target.value)} />
          <Button type="primary" loading={busy === 'treasury-tron'} onClick={async () => {
            const ok = await put({ action: 'setTreasury', family: 'TRON', addresses: treasuryTron.split('\n') }, '已保存 Tron 国库地址', 'treasury-tron');
            if (ok) setTreasuryTron('');
          }}>保存</Button>
        </Space.Compact>
      </div>

          </Card>) },
          { key: 'sweep', label: '归集', children: (<Card loading={loading}>
            {/* 归集清单原来挂在 CustodyClient 里(整页最下面)。挪进这个 Tab ——
                它读的就是这一页配的 xpub 派生出来的地址,归集的目的地是「提现」Tab 里
                登记的国库地址,三者在一条链路上。 */}
            <Paragraph type="secondary">
              归集 = 把玩家充值地址上的钱收进国库。由你在<b>自己的机器</b>上跑
              <code> npm run sweep:signer </code>完成 —— 它持有的是<b>整棵钱包树的根</b>
              (助记词 / 账户级 xprv),因为每个充值地址的私钥都要按派生序号算出来,
              <b>比出款签名器那把单私钥更敏感</b>。平台永远不碰它。
            </Paragraph>
            <Alert
              type="info" showIcon style={{ marginBottom: 16, maxWidth: 720 }}
              message="归集要准备三样"
              description={
                <span style={{ fontSize: 13 }}>
                  ① <b>鉴权密钥</b> —— 与「提现」Tab 里那把是同一个,填进 <code>SWEEP_SECRET</code>;<br />
                  ② <b>国库地址</b> —— 归集的目的地,在「提现」Tab 登记;<br />
                  ③ <b>助记词 / xprv</b> —— 只放在你自己机器的 <code>.env</code> 里
                  (<code>SWEEP_MNEMONIC</code> 或 <code>SWEEP_XPRV</code>),<b>永远不要填进后台任何一个框</b>。
                  <br />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    默认<b>只看不动</b>;要真的广播加 <code>-- --apply</code>。
                    哪条链堆了多少没归、已归集多少、验真结果,在「<a href="/admin/sweep">资金归集</a>」页看。
                  </Text>
                </span>
              }
            />
            <Card size="small" title="待归集提醒阈值" style={{ marginBottom: 16 }}>
              <Space>
                <InputNumber min={0} max={100_000_000} step={100} value={sweepAlert}
                  onChange={(v) => setSweepAlert(v == null ? null : Number(v))}
                  style={{ width: 220 }} addonAfter="USD" placeholder={`留空=平台默认 $${sweepAlertDefault.toLocaleString()}`} />
                <Button type="primary" loading={busy === 'sweep-alert'} onClick={() => put({ action: 'setSweepAlert', usd: sweepAlert }, '已保存待归集提醒阈值', 'sweep-alert', 'sweep')}>保存</Button>
              </Space>
              <div style={{ marginTop: 6 }}>
                <Text type="secondary" style={{ fontSize: 12 }}>
                  散在玩家充值地址上还没归进国库的钱超过这个金额时,发一条运营提醒(随每日链上核对判定,归完自动恢复)。
                  归集签名器没有心跳,「忘了跑」唯一的痕迹就是这个数一直涨 —— 所以默认开着。
                  <br /><b>留空 = 用平台默认(${sweepAlertDefault.toLocaleString()});填 0 = 关闭提醒</b> —— 留空和填 0 不是一回事。
                </Text>
              </div>
            </Card>
            {/* 「归集地址清单」块 2026-09-03 用户拍板删除 —— 哪些地址有钱/派生对不对,
                都在「资金归集」页看(签名器自己从平台拉清单,从不需要这里的表)。
                组件与它的接口(SweepAddresses / api/admin/custody/addresses)已一并删除。 */}

          </Card>) },
          { key: 'fiatpay', label: '法币支付', children: <SgpayConfigTab /> },
        ]}
      />

    </div>
  );
}
