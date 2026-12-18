'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert, App, Card, Collapse, Divider, Progress, Space, Table, Tag, Typography } from 'antd';
import { CheckCircleFilled, CloseCircleOutlined, MinusCircleOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { useAdminTime } from '@/components/admin';
import { COL, COL_NOTE, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';

const { Title, Paragraph, Text } = Typography;

interface NetRow {
  network: string; label: string; family: string; token: string; contract: string;
  confirmations: number; isTestnet: boolean; payoutSupported: boolean; enabled?: boolean; payoutEnabled?: boolean;
}
interface CheckItem { key: string; label: string; done: boolean; required: boolean; group?: string }
interface TenantRow {
  slug: string; name: string; depositReady: boolean; withdrawalReady: boolean; signerConfigured: boolean;
  requiredDone: number; requiredTotal: number; missing: string[];
}
interface ConfigRow {
  key: string; label: string; owner: 'platform' | 'tenant';
  where: 'env' | 'platform-admin' | 'tenant-admin' | 'tenant-host' | 'process';
  required: boolean; secret?: boolean; group: string; impact: string; href?: string; note?: string;
  envConfigured?: boolean;
  /** 本实例形态下的落点(接口算好,见 deployLandingSpec)。 */
  landing?: string;
}
interface GuideData {
  mode: 'platform' | 'tenant';
  tenantSlug?: string;
  networks: NetRow[];
  derivationPaths: Record<string, string>;
  signerEnvVars: { key: string; desc: string; secret?: boolean }[];
  defaults: { minDepositUsd: number; cryptoAutoApproveMaxUsd: number; autoApprove: boolean };
  // tenant mode
  status?: { minDepositUsd: number | null; availablePayoutNetworks: string[]; autoApprove: boolean; cryptoAutoApproveMaxUsd: number };
  checklist?: CheckItem[];
  // platform mode
  platformCheck?: CheckItem[];
  tenants?: TenantRow[];
  watcherLastTick?: string | null;
  geo?: { rows: number; loaded: boolean; importedAt: string | null; ageDays: number | null; stale: boolean };
  acq?: { recent7d: number; lastAgeHours: number | null; droppedRateLimited: number | null; droppedLookup: number | null };
  configItems?: ConfigRow[];
}

// 落点**由接口给**(它知道本实例是中心托管还是自托管);这张表只是接口没给时的兜底。
// 别在这里重新判形态 —— 浏览器读不到 DEPLOYMENT_MODE,判出来的一定是错的。
const WHERE_LABEL: Record<ConfigRow['where'], string> = {
  env: '实例环境变量',
  'platform-admin': '平台后台',
  'tenant-admin': '租户后台',
  'tenant-host': '租户自有主机',
  process: '常驻进程',
};
const WHERE_COLOR: Record<ConfigRow['where'], string> = {
  env: 'purple', 'platform-admin': 'geekblue', 'tenant-admin': 'blue', 'tenant-host': 'orange', process: 'magenta',
};

// 平台版「缺:xxx」用中文名显示 —— 内部 key 对平台运营没有意义。
// 与 deploymentConfig.ts 的租户必须项一一对应;那边加了必须项,这里补一行。
const CONFIG_LABEL: Record<string, string> = {
  brand: '品牌名', 'custody.xpub': '收款 xpub', 'custody.networks': '充值网络',
  'withdrawal.networks': '提现网络', 'withdrawal.limits': '提现限额', 'games.shelf': '游戏上架',
  'risk.rules': '风控规则',
};

const Req = ({ on }: { on: boolean }) => on ? <Tag color="red">必须</Tag> : <Tag color="default">可选</Tag>;
const YesNo = ({ v }: { v: boolean }) => v
  ? <CheckCircleFilled style={{ color: '#52c41a' }} />
  : <CloseCircleOutlined style={{ color: '#ff4d4f' }} />;
const Code = ({ children }: { children: string }) => (
  <pre style={{ background: 'rgba(0,0,0,.04)', border: '1px solid #eee', borderRadius: 8, padding: 12, overflowX: 'auto', fontSize: 12, lineHeight: 1.6, margin: '8px 0' }}>{children}</pre>
);

// Guide step definitions (with 必须/可选). Static narrative; live values come from the API.
const PLATFORM_STEPS: { req: boolean; title: string; body: string }[] = [
  { req: true, title: '数据库', body: '配置 DATABASE_URL;prisma generate + db push 到 betting 与 betting_test 两库。' },
  { req: true, title: '平台密钥(.env)', body: 'AUTH_SECRET(后台/玩家会话)、WATCH_TICK_SECRET(扫链服务鉴权)。上线用强随机值并启用 HTTPS。' },
  { req: true, title: 'worker 进程', body: '常驻运行 npm run worker —— 平台唯一的定时心跳,内部两条循环:① 充值到账监听 + 出款链上确认(跨所有租户共享);② 全部定时任务(返水、优惠、对账、三方游戏、风控)。停了则充值不入账、出款不确认,且所有定时任务一起停。' },
  { req: true, title: '创建租户与操作员', body: '平台后台创建租户、初始化各租户的操作员与角色。' },
  { req: false, title: '测试网门禁', body: 'ALLOW_TESTNET_DEPOSITS=1 才开放 Arb Sepolia(仅 staging 验证用;生产环境勿开)。' },
  { req: false, title: '平台默认 RPC(.env)', body: 'RPC_URL_ETH / RPC_URL_ARB / TRONGRID_URL 作兜底;留空则每个租户必须在其后台自带 RPC。' },
  { req: false, title: '代币 / 确认数覆盖', body: 'TOKEN_CONTRACT_* / TOKEN_DECIMALS_* / CONFIRMATIONS_* 可覆盖默认(一般无需改)。' },
];
const DEPOSIT_STEPS: { req: boolean; title: string; body: string }[] = [
  { req: true, title: '离线生成 xpub', body: 'npm run gen:xpub;助记词冷保管、绝不外发,只把只读 xpub 交平台。' },
  { req: true, title: '后台填入 xpub', body: '系统配置 → 资金托管 → 对应家族粘贴保存。' },
  { req: true, title: '握手校验(资金安全闸)', body: '核对后台 0 号地址 == 脚本输出地址,确认后该链方可对玩家开放。配错会导致充值不可追回。' },
  { req: false, title: '配置 RPC 节点', body: '资金托管 → RPC 节点,填你的 Infura/Alchemy/TronGrid;留空回退平台默认。' },
  { req: true, title: '启用充值网络', body: '勾选对玩家开放的链并保存(需该家族已校验)。' },
  { req: false, title: '最小充值金额', body: '设一个下限,低于此金额的到账不入账;有默认值。' },
];


/** 获客来源采集的**健康出口**(获客采集批)。
 *
 *  这**不是报表** —— 不分渠道、不算转化、不进菜单,只回答一个运维问题:**它还活着吗**。
 *  为什么非有不可:采集在后台不产生任何可见产物,而**静默停采与「本来就没人带 UTM 来」
 *  长得一模一样**。没有这一行的话,零永远不会引起注意,三个月后才发现来源全是空。 */
function AcquisitionCard({ acq }: { acq?: { recent7d: number; lastAgeHours: number | null; droppedRateLimited: number | null; droppedLookup: number | null } }) {
  if (!acq) return null;
  const silent = acq.recent7d === 0;
  return (
    <Card size="small" title="获客来源采集(运行时自检)" style={{ marginBottom: 16 }}>
      <Space direction="vertical" size={6} style={{ width: '100%' }}>
        <Text>
          {silent ? <Tag color="orange">最近 7 天没有采到</Tag> : <Tag color="green">正在采集</Tag>}
          最近 7 天 <Text style={{ fontFamily: 'monospace' }}>{acq.recent7d.toLocaleString()}</Text> 条
          {acq.lastAgeHours != null
            ? <Text type="secondary">　最后一条 {acq.lastAgeHours} 小时前</Text>
            : <Text type="secondary">　还没有过任何一条</Text>}
        </Text>
        {silent && (
          <Alert type="warning" showIcon
            message="要么真的没人带推广链接进站,要么采集停了 —— 这两种情况长得一模一样"
            description="验证办法:用带 ?utm_source=selftest 的地址打开一次玩家首页,再刷新本页看数字有没有 +1。" />
        )}
        {(acq.droppedRateLimited ?? 0) > 0 && (
          <Text type="warning" style={{ fontSize: 12 }}>
            累计 {acq.droppedRateLimited} 条被写入限流挡下(同一 IP 高频)。少量正常;持续增长要看是不是有人在刷。
          </Text>
        )}
        {(acq.droppedLookup ?? 0) > 0 && (
          <Text type="danger" style={{ fontSize: 12 }}>
            累计 {acq.droppedLookup} 次注册时取来源失败 —— 注册本身照常成功,但这些人的来源永久为空。&gt;0 就该查。
          </Text>
        )}
        <Text type="secondary" style={{ fontSize: 12 }}>
          只在访客<b>带着来源标记</b>进站时记一行(推广链接 / UTM / 外站点进来);直接访问与站内跳转不记,这是有意的。
          数据保留 180 天。本批只做采集,渠道报表在后续批次。
        </Text>
      </Space>
    </Card>
  );
}

/** 地理数据集自检:**平台与租户视角都要显示** —— 自托管实例的运维正是最需要这条提醒的人。
 *  「陈旧」比「缺失」更危险:缺失时页面上看得出来(全空),陈旧时会**静默错判**。 */
function GeoDatasetCard({ geo }: { geo?: { rows: number; loaded: boolean; importedAt: string | null; ageDays: number | null; stale: boolean } }) {
  const T = useAdminTime();
  if (!geo) return null;
  if (!geo.loaded) {
    return (
      <Card size="small" title="地理数据集(运行时自检)" style={{ marginBottom: 16 }}>
        <Alert type="warning" showIcon
          message="地理数据集未导入 —— 玩家归属地对所有人都是空"
          description={<>
            后果不是报错,是<b>静默不生效</b>:后台看不到玩家来自哪里;营销按国家圈人一个都圈不到;
            画像里的「市场分层」因子即使配了也不参与打分,而配置页上它看着一切正常。
            <br />在服务器上执行 <Text code>npm run geoip:import</Text>(数据源 DB-IP Lite,约 70 万行,一次几十秒)。
          </>} />
      </Card>
    );
  }
  return (
    <Card size="small" title="地理数据集(运行时自检)" style={{ marginBottom: 16 }}>
      <Space direction="vertical" size={6} style={{ width: '100%' }}>
        <Text>
          <Tag color="green">已导入</Tag>
          <Text style={{ fontFamily: 'monospace' }}>{geo.rows.toLocaleString()}</Text> 条 IP 段
          {geo.importedAt && <Text type="secondary">　最近导入 {T.dateTime(geo.importedAt)}（{geo.ageDays} 天前）</Text>}
        </Text>
        {geo.stale ? (
          <Alert type="warning" showIcon
            message={`数据集已 ${geo.ageDays} 天没更新,建议重导`}
            description={<>IP 段会被运营商重新分配。<b>过期数据不会报错,它会静默给出错误的国家</b> ——
              这比「没数据」更难发现(没数据时页面上是空的,看得见)。执行 <Text code>npm run geoip:import</Text> 覆盖即可,幂等。</>} />
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            玩家归属地识别、营销的「按国家圈人」、画像的「市场分层」因子都依赖它。
            数据源 DB-IP Lite 月度更新,<b>建议每月重跑一次</b> <Text code>npm run geoip:import</Text>(幂等,可反复跑)。
          </Text>
        )}
        {!geo.importedAt && (
          <Text type="secondary" style={{ fontSize: 12 }}>
            (这份数据是在记录导入时间的功能上线之前导的,所以显示不出时效 —— 下次重导后就有了。)
          </Text>
        )}
      </Space>
    </Card>
  );
}

export function DeploymentGuideClient() {
  const { message } = App.useApp();
  const [d, setD] = useState<GuideData | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/deployment-guide');
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setD(json.data as GuideData);
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message]);
  useEffect(() => { load(); }, [load]);

  const isPlatform = d?.mode === 'platform';

  const netCols: ColumnsType<NetRow> = [
    // 链名 + 「测试网」标签并排:链名档(最长的「Arbitrum Sepolia (测试网)」约 173)再加标签约 50 与间距,
    // 1350 屏实测只给 COL.chain 会折成两行。合约只显示前 10 后 6 位 + 复制,走短 ID 档。
    { title: '链', dataIndex: 'label', width: COL.chain + 60, render: (l: string, r) => <Space size={6}>{l}{r.isTestnet && <Tag color="blue">测试网</Tag>}</Space> },
    // 一条链上的全部币种写在一格里(「USDT / USDC / DAI (ERC20)」),实测约 175px,走偏长标签档。
    { title: '币种', dataIndex: 'token', width: COL.chain },
    { title: '确认数', dataIndex: 'confirmations', width: 90, align: 'center' },
    { title: '代币合约', dataIndex: 'contract', width: COL.shortId, render: (c: string) => <Text copyable={{ text: c }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{c.length > 20 ? `${c.slice(0, 10)}…${c.slice(-6)}` : c}</Text> },
    { title: '出款', dataIndex: 'payoutSupported', width: 80, align: 'center', render: (v: boolean) => v ? <Tag color="green">支持</Tag> : <Tag>—</Tag> },
    ...(!isPlatform ? [
      { title: '本租户充值', dataIndex: 'enabled', width: 100, align: 'center' as const, render: (v: boolean) => v ? <Tag color="green">已开放</Tag> : <Tag>未开放</Tag> },
      { title: '本租户提现', dataIndex: 'payoutEnabled', width: 100, align: 'center' as const, render: (v: boolean, r: NetRow) => !r.payoutSupported ? <Text type="secondary">—</Text> : v ? <Tag color="green">已开放</Tag> : <Tag>未开放</Tag> },
    ] : []),
  ];

  const envCols: ColumnsType<{ key: string; desc: string; secret?: boolean }> = [
    // 「说明」是这张表存在的理由(配 signer 的人要逐条读完),走 `COL_NOTE`:换行完整显示、不截断。
    { title: '变量', dataIndex: 'key', width: COL_TEXT, render: (k: string, r) => <Space size={6}><Text code style={{ fontFamily: 'monospace' }}>{k}</Text>{r.secret && <Tag color="red">机密</Tag>}</Space> },
    { title: '说明', dataIndex: 'desc', width: COL_NOTE },
  ];

  const tenantCols: ColumnsType<TenantRow> = [
    { title: '租户', dataIndex: 'name', width: COL_TEXT, ellipsis: true, render: (n: string, r) => <Space size={6}>{n}<Text type="secondary" style={{ fontSize: 12 }}>({r.slug})</Text></Space> },
    {
      // 全部必须项完成度。**只显示进度与缺哪几项的名字,不显示任何配置值** ——
      // 平台需要知道租户卡在哪一步(才能去催/去帮),但不该看到租户的密钥与经营策略。
      title: '配置完成度', key: 'progress', width: 220,
      render: (_, r) => {
        const pct = r.requiredTotal ? Math.round((r.requiredDone / r.requiredTotal) * 100) : 100;
        return (
          <Space direction="vertical" size={0} style={{ width: '100%' }}>
            <Progress percent={pct} size="small" status={pct === 100 ? 'success' : 'active'} format={() => `${r.requiredDone}/${r.requiredTotal}`} />
            {r.missing.length > 0 && (
              <Text type="secondary" style={{ fontSize: 11 }}>缺:{r.missing.map((k) => CONFIG_LABEL[k] ?? k).join('、')}</Text>
            )}
          </Space>
        );
      },
    },
    { title: '充值就绪', dataIndex: 'depositReady', align: 'center', width: 100, render: (v: boolean) => <YesNo v={v} /> },
    { title: '提现就绪', dataIndex: 'withdrawalReady', align: 'center', width: 100, render: (v: boolean) => <YesNo v={v} /> },
    { title: 'signer(可选)', dataIndex: 'signerConfigured', align: 'center', width: 110, render: (v: boolean) => v ? <CheckCircleFilled style={{ color: '#52c41a' }} /> : <MinusCircleOutlined style={{ color: '#bbb' }} /> },
  ];

  // 配置清单表。租户版每项**可点进对应后台页**(需求点①:看到清单就能直接去配,
  // 而不是拿着一句"去系统配置→资金托管"自己找)。
  const configCols: ColumnsType<ConfigRow> = [
    {
      title: '配置项', dataIndex: 'label', width: 240,
      render: (label: string, r) => (
        <Space direction="vertical" size={0}>
          <Space size={6}>
            {r.href ? <Link href={r.href}>{label}</Link> : <span>{label}</span>}
            {r.secret && <Tag color="red">机密</Tag>}
          </Space>
          {r.where === 'env' && <Text code style={{ fontSize: 11 }}>{r.key}</Text>}
        </Space>
      ),
    },
    { title: '配在哪', key: 'where', width: 150, render: (_, r) => <Tag color={WHERE_COLOR[r.where]}>{r.landing ?? WHERE_LABEL[r.where]}</Tag> },
    { title: '必须', dataIndex: 'required', width: 80, align: 'center', render: (v: boolean) => <Req on={v} /> },
    {
      // env 项显示"已配置/未配置"——**只回布尔,值永不出后端**(机密安全边界)。
      title: '状态', key: 'state', width: 100, align: 'center',
      render: (_, r) => r.where !== 'env'
        ? <Text type="secondary">—</Text>
        : r.envConfigured ? <Tag color="green">已配置</Tag> : <Tag color={r.required ? 'red' : 'default'}>未配置</Tag>,
    },
    // 「不配会怎样」是排障第一线索,要完整读到:`COL_NOTE`,换行不截断。
    { title: '不配会怎样', dataIndex: 'impact', width: COL_NOTE, render: (v: string) => <Text style={{ fontSize: 12 }}>{v}</Text> },
  ];

  const checkList = (items: CheckItem[]) => (
    <ul style={{ listStyle: 'none', paddingLeft: 0, margin: '6px 0' }}>
      {items.map((c) => (
        <li key={c.key} style={{ lineHeight: 2.2 }}>
          {c.done
            ? <CheckCircleFilled style={{ color: '#52c41a', marginRight: 8 }} />
            : c.required ? <CloseCircleOutlined style={{ color: '#ff4d4f', marginRight: 8 }} /> : <MinusCircleOutlined style={{ color: '#bbb', marginRight: 8 }} />}
          <Req on={c.required} /> <span style={{ marginLeft: 4 }}>{c.label}</span>
        </li>
      ))}
    </ul>
  );

  const stepList = (steps: { req: boolean; title: string; body: string }[]) => (
    <ol style={{ paddingLeft: 18, margin: 0, lineHeight: 2 }}>
      {steps.map((s, i) => (
        <li key={i}><Req on={s.req} /> <b>{s.title}</b> —— {s.body}</li>
      ))}
    </ol>
  );

  // Required-progress: only 必须 items count toward the % (可选 shown but not blocking).
  const reqProgress = (items?: CheckItem[]) => {
    const req = (items ?? []).filter((c) => c.required);
    const done = req.filter((c) => c.done).length;
    return { done, total: req.length, pct: req.length ? Math.round((done / req.length) * 100) : 100 };
  };

  const withdrawBlock = d && (
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <ol style={{ paddingLeft: 18, margin: 0, lineHeight: 2 }}>
        <li><Req on /> <b>提现规则</b>(系统配置 → 提现规则):勾选提现网络、设自动放行上限(默认 ${d.defaults.cryptoAutoApproveMaxUsd})、限额、手续费、支付密码。</li>
        <li><Req on={false} /> <b>signer 鉴权密钥</b>:资金托管 → signer 密钥,设强随机串(非私钥,仅门禁)。<b>M2 自动出款需要;M1 手动出款不需要。</b></li>
        <li><Req on /> <b>金库钱包充资金</b>:出款地址备 USDT(打给玩家)+ 原生 gas 币(ETH / Arbitrum ETH)。</li>
        <li><Req on={false} /> <b>在你自己主机跑 signer</b>(M2):配 <Text code>.env</Text> 并启动,私钥只在你侧。</li>
      </ol>
      <div>
        <Text strong>signer 环境变量(你主机的 .env)</Text>
        <Table rowKey="key" size="small" pagination={false} style={{ marginTop: 8 }} columns={envCols} dataSource={d.signerEnvVars} scroll={{ x: sumColumnWidths(envCols) }} />
      </div>
      <div>
        <Text strong>启动 signer(单实例 · 一个金库钱包一个进程)</Text>
        <Code>{`PAYOUT_TENANT=${d.tenantSlug ?? '<租户 slug>'} \\
PAYOUT_SECRET=<后台设的 signer 密钥> \\
PAYOUT_PRIVATE_KEY=0x<金库钱包私钥> \\
RPC_URL_ARB=https://arbitrum-mainnet.infura.io/v3/<KEY> \\
npm run payout:signer`}</Code>
      </div>
      <Alert type="info" showIcon message="M1 手动出款(不跑 signer)" description="不部署 signer 时,提现放行后在「提现审核」页用自有钱包打款,再回填 txHash 即可。" />
    </Space>
  );

  const sharedSections = [
    { key: 'deposit', label: '充值配置(收款 · 租户)', children: stepList(DEPOSIT_STEPS) },
    { key: 'withdraw', label: '提现配置(出款 · 租户 · M2 自动 / M1 手动)', children: withdrawBlock },
    { key: 'sweep', label: '资金归集(sweep · 租户)', children: <Paragraph type="secondary" style={{ margin: 0 }}>方案 T 下由租户用自有私钥归集。后台「充值订单 / 资金托管」提供归集清单(派生序号 → 地址),据此把叶子地址资金归集到金库地址。平台不签名、无自动 sweep。</Paragraph> },
    {
      key: 'safety', label: '安全红线', children: (
        <ul style={{ paddingLeft: 18, margin: 0, lineHeight: 2 }}>
          <li><b>私钥/助记词永不上平台</b>、不提交、不外发。</li>
          <li>交平台的只有只读 xpub 与自设 signer 密钥(门禁,非私钥)。</li>
          <li><b>单实例 signer</b>:一个金库钱包一个进程,防 nonce 错乱。</li>
          <li>测试网与主网隔离;主网先用 <b>$1 小额</b>试。</li>
          <li>握手校验必做;金库钱包备好 USDT + gas。</li>
        </ul>
      ),
    },
  ];

  return (
    <Card loading={loading}>
      <Title level={3} style={{ marginTop: 0 }}>
        部署指南 · 上线配置总览 {d && <Tag color={isPlatform ? 'purple' : 'blue'}>{isPlatform ? '平台' : '租户'}</Tag>}
      </Title>
      <Paragraph type="secondary">
        内容<b>实时来自系统配置与代码</b>(链/确认数/合约/默认阈值随系统更新自动同步)。标注 <Tag color="red">必须</Tag> / <Tag>可选</Tag> 区分配置项。
      </Paragraph>

      <Alert type="success" showIcon style={{ marginBottom: 16 }}
        message="自托管模型(方案 T):平台零私钥"
        description="租户自持私钥,只向平台提供只读 xpub 与自设 signer 密钥。平台派生充值地址、监听到账入账、生成待打款队列;出款由租户在自有主机用私钥签发。私钥永不上平台。" />

      <GeoDatasetCard geo={d?.geo} />
      <AcquisitionCard acq={d?.acq} />

      {/* ===== Platform mode: platform self-check + all-tenant readiness ===== */}
      {isPlatform && d && (
        <>
          <Card size="small" title="平台自检(实时)" style={{ marginBottom: 16 }}>
            {(() => { const p = reqProgress(d.platformCheck); return <Progress percent={p.pct} status={p.pct === 100 ? 'success' : 'active'} style={{ marginBottom: 8 }} format={() => `必须项 ${p.done}/${p.total}`} />; })()}
            {checkList(d.platformCheck ?? [])}
          </Card>
          <Card size="small" title={`各租户配置完成度(${d.tenants?.length ?? 0} 个 · 只看进度,不含任何配置值)`} style={{ marginBottom: 16 }}>
            <Table rowKey="slug" size="small" pagination={{ pageSize: 10, hideOnSinglePage: true }} columns={tenantCols} dataSource={d.tenants ?? []} scroll={{ x: sumColumnWidths(tenantCols) }} />
            <Text type="secondary" style={{ fontSize: 12 }}>完成度 = 该租户全部必须项的完成比例(品牌 / 收款 / 充值网络 / 提现网络 / 提现限额 / 游戏上架 / 风控规则)。充值就绪 = xpub 已校验 + 已启用充值网络;提现就绪 = 已开放提现网络;signer 为自动出款可选项。</Text>
          </Card>
        </>
      )}

      {/* ===== Tenant mode: this tenant's readiness ===== */}
      {!isPlatform && d && (
        <Card size="small" title="配置就绪进度(本租户,实时)" style={{ marginBottom: 16 }}>
          {(() => { const p = reqProgress(d.checklist); return <Progress percent={p.pct} status={p.pct === 100 ? 'success' : 'active'} style={{ marginBottom: 8 }} format={() => `必须项 ${p.done}/${p.total}`} />; })()}
          {['充值', '提现'].map((g) => (
            <div key={g} style={{ marginBottom: 4 }}>
              <Text strong>{g}</Text>
              {checkList((d.checklist ?? []).filter((c) => c.group === g))}
            </div>
          ))}
          {d.status && <Text type="secondary" style={{ fontSize: 12 }}>当前:自动放行 {d.status.autoApprove ? '开' : '关'} · 加密自动放行上限 ${d.status.cryptoAutoApproveMaxUsd} · 最小充值 ${d.status.minDepositUsd ?? '未设'} · 已开放提现网络 {d.status.availablePayoutNetworks.length} 条</Text>}
        </Card>
      )}

      {/* ===== 全量配置清单(2026-07-25):此前本页只讲加密充提,其余配置项一个字没有 ===== */}
      {d?.configItems && d.configItems.length > 0 && (
        <Card
          size="small"
          title={isPlatform ? `全量配置清单(平台 + 租户 · ${d.configItems.length} 项)` : `本租户配置清单(${d.configItems.length} 项 · 点标题直接跳转)`}
          style={{ marginBottom: 16 }}
        >
          <Alert
            type="info" showIcon style={{ marginBottom: 12 }}
            message={isPlatform ? '机密项只显示「已配置 / 未配置」,永不显示值' : '本清单只含租户自己要配的项;平台侧配置由平台运营方负责'}
            description={isPlatform
              ? '服务器配置文件改完需要重启应用;后台配置项即时生效。「不配会怎样」一列是排障的第一线索。'
              : '带链接的配置项可直接点进对应页面。留空的项会回退到平台默认值 —— 不是"没配就不工作",而是"用别人替你定的值"。'}
          />
          {[...new Set(d.configItems.map((c) => c.group))].map((g) => (
            <div key={g} style={{ marginBottom: 12 }}>
              <Text strong style={{ fontSize: 13 }}>{g}</Text>
              <Table<ConfigRow>
                rowKey="key" size="small" pagination={false} style={{ marginTop: 6 }}
                columns={configCols} dataSource={d.configItems!.filter((c) => c.group === g)}
                scroll={{ x: sumColumnWidths(configCols) }}
              />
            </div>
          ))}
        </Card>
      )}

      <Card size="small" title="支持的链与币种(实时)" style={{ marginBottom: 16 }}>
        <Table rowKey="network" size="small" pagination={false} loading={loading} columns={netCols} dataSource={d?.networks ?? []} scroll={{ x: sumColumnWidths(netCols) }} />
        {d && <Text type="secondary" style={{ fontSize: 12 }}>派生路径:EVM <Text code>{d.derivationPaths.EVM}</Text> · TRON <Text code>{d.derivationPaths.TRON}</Text>。每玩家 1 个 EVM 地址(以太坊/Arbitrum/Arb Sepolia 共用)+ 1 个 Tron 地址。出款目前仅 EVM。</Text>}
      </Card>

      <Collapse
        defaultActiveKey={isPlatform ? ['platform', 'deposit', 'withdraw'] : ['deposit', 'withdraw']}
        items={[
          ...(isPlatform ? [{ key: 'platform', label: '平台配置(平台运营方)', children: stepList(PLATFORM_STEPS) }] : []),
          ...sharedSections,
        ]}
      />

      <Divider />
      <Text type="secondary" style={{ fontSize: 12 }}>
        本页链 / 合约 / 确认数 / 阈值均由系统实时生成;配置或代码变更后自动更新。{isPlatform ? '平台版含完整配置(平台 + 租户)。' : '本页为租户配置,平台侧配置由平台运营方负责。'}
      </Text>
    </Card>
  );
}
