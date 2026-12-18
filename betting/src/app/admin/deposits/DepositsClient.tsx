'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Card, Descriptions, Input, Modal, Popconfirm, Space, Statistic, Tag, Tooltip, Typography } from 'antd';
import { ProFormDateRangePicker, ProFormSelect, ProFormText } from '@ant-design/pro-components';
import { queryDateRange, queryText } from '@/lib/adminQuerySpec';
import type { ColumnsType } from 'antd/es/table';
import { AdminQueryFilter, AdminTable, useServerPage, serverPagination, applyPageParams, pageBeyondEnd } from '@/components/admin';
import { AdminEmpty, AdminPageHeader, useAdminTime, StatusTag, depositStatusKey, reconStatusKey, STATUS_TAGS, fmtUsd } from '@/components/admin';
import { ManualCreditModal } from './ManualCreditModal';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { reconMatched } from '@/lib/reconMatchSpec';

const { Title, Paragraph, Text } = Typography;

interface Order {
  id: string;
  username: string;
  method: 'CRYPTO' | 'FIAT';
  channel: string;
  status: string;
  reconStatus: string;
  requestedCurrency: string;
  requestedAmount: string;
  usdCredited: string | null;
  address: string | null;
  txHash: string | null;
  payerRef: string | null;
  createdAt: string;
  creditedAt: string | null;
  // crypto on-chain detail
  network: string | null;
  networkLabel: string | null;
  confirmations: number;
  tokenContract: string | null;
  logIndex: number | null;
  receivedAmount: string | null;
  externalId: string | null;
  txUrl: string | null;
  addressUrl: string | null;
  // sgpay 单的通道侧信息(服务端只对 channel='sgpay' 的行下发)
  sgpay?: {
    gateway: string | null; lockedRate: string | null; actualAmount: string | null;
    fee: string | null; providerNo: string | null; payerName: string | null;
    failReason: string | null; snapshot: unknown;
    /** 二次到账(T31):这张单是否收到过与首次不一致的第二笔到账(`fiatAlerts.noteDuplicateSgpayArrival` 留的痕迹)。 */
    duplicateArrival: boolean;
    duplicateArrivalCount: number;
  } | null;
}

/**
 * 表格总宽 = **各列宽之和**(FP-12)。写成一个具名常量而不是内联算式,是为了让
 * 守卫能拿它和列定义对账 —— `scroll.x` 与列宽之和不等的后果只有打开浏览器才看得见:
 * 大于列宽和时,多出来那截会让 `fixed:'right'` 的操作列**盖住**它左边那一列
 * (看起来像少做了一列);小于时挂无谓的横滚条。
 *
 * 展开列 + 13 个数据列(操作列只在有 `deposits.review` 权限时出现,所以分两档)。
 *
 * 「对账」列用 `COL.tag2`(T31):二次到账的单要在对账标签旁边多挂一个「二次到账」标记
 * (与「不一致」并列显示,PRD §5.4),单档 `COL.tag` 放不下两个标签。
 */
const DEPOSIT_TABLE_X_BASE = COL.select + COL.shortId + COL.tag + COL.chain + COL_NAME
  + COL.money * 3 + COL.num + COL.shortId + COL.tag + COL.tag2 + COL.datetime;

/** 牌价新鲜度(FP-07):判定在服务端纯层算好,这里只渲染。 */
interface FiatRate { enabled: boolean; rateCny: string | null; ageDays: number | null; stale: boolean }

const shortHash = (s?: string | null) => (s ? (s.length > 20 ? `${s.slice(0, 10)}…${s.slice(-8)}` : s) : '—');

function CryptoDetail({ r }: { r: Order }) {
  const T = useAdminTime();
  const link = (text: string, url: string | null) =>
    url ? <a href={url} target="_blank" rel="noreferrer">{text}</a> : <span>{text}</span>;
  return (
    <Descriptions size="small" column={2} bordered style={{ maxWidth: 900 }}>
      <Descriptions.Item label="链">{r.networkLabel ?? '—'}</Descriptions.Item>
      <Descriptions.Item label="代币">{r.requestedCurrency}</Descriptions.Item>
      <Descriptions.Item label="链上实收">
        <span style={{ fontFamily: 'monospace' }}>{r.receivedAmount ?? '—'} {r.receivedAmount ? r.requestedCurrency : ''}</span>
      </Descriptions.Item>
      <Descriptions.Item label="确认数">{r.confirmations}</Descriptions.Item>
      <Descriptions.Item label="交易哈希" span={2}>
        {r.txHash ? (
          <Text copyable={{ text: r.txHash }} style={{ fontFamily: 'monospace' }}>{link(shortHash(r.txHash), r.txUrl)}</Text>
        ) : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="充值地址" span={2}>
        {r.address ? (
          <Text copyable={{ text: r.address }} style={{ fontFamily: 'monospace' }}>{link(shortHash(r.address), r.addressUrl)}</Text>
        ) : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="代币合约" span={2}>
        {r.tokenContract ? <Text copyable={{ text: r.tokenContract }} style={{ fontFamily: 'monospace' }}>{shortHash(r.tokenContract)}</Text> : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="logIndex">{r.logIndex ?? '—'}</Descriptions.Item>
      <Descriptions.Item label="幂等键(externalId)">
        {r.externalId ? <Text copyable={{ text: r.externalId }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{shortHash(r.externalId)}</Text> : '—'}
      </Descriptions.Item>
      <Descriptions.Item label="渠道">{r.channel}</Descriptions.Item>
      <Descriptions.Item label="入账时间">{T.dateTime(r.creditedAt)}</Descriptions.Item>
    </Descriptions>
  );
}

function SgpayDetail({ r }: { r: Order }) {
  const T = useAdminTime();
  const g = r.sgpay!;
  return (
    <Descriptions size="small" column={2} bordered style={{ maxWidth: 900 }}>
      <Descriptions.Item label="通道">{g.gateway ?? '—'}</Descriptions.Item>
      <Descriptions.Item label="SGPay 单号">{g.providerNo ? <Text copyable={{ text: g.providerNo }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{g.providerNo}</Text> : '—'}</Descriptions.Item>
      <Descriptions.Item label="下单金额"><span style={{ fontFamily: 'monospace' }}>{r.requestedAmount} CNY</span></Descriptions.Item>
      <Descriptions.Item label="实付金额"><span style={{ fontFamily: 'monospace' }}>{g.actualAmount ? `${g.actualAmount} CNY` : '—'}</span></Descriptions.Item>
      <Descriptions.Item label="锁定牌价">{g.lockedRate ? <span style={{ fontFamily: 'monospace' }}>{g.lockedRate} CNY/USD</span> : '—'}</Descriptions.Item>
      <Descriptions.Item label="通道手续费"><span style={{ fontFamily: 'monospace' }}>{g.fee ? `${g.fee} CNY` : '—'}</span></Descriptions.Item>
      <Descriptions.Item label="付款人">{g.payerName ?? '—'}</Descriptions.Item>
      <Descriptions.Item label="入账时间">{T.dateTime(r.creditedAt)}</Descriptions.Item>
      {g.failReason && <Descriptions.Item label="失败原因" span={2}><Text type="danger">{g.failReason}</Text></Descriptions.Item>}
      {/* 二次到账(T31):与列表的「二次到账」标记同一份数据,详情里说清笔数。 */}
      {g.duplicateArrival && (
        <Descriptions.Item label="二次到账" span={2}>
          <Text type="danger">已收到 {g.duplicateArrivalCount} 笔与首次不一致的到账,系统未重复入账(这是对的)——请与 SGPay 核对是玩家重复付款还是回调串了单。</Text>
        </Descriptions.Item>
      )}
      {!!g.snapshot && (
        <Descriptions.Item label="回调快照" span={2}>
          <pre style={{ margin: 0, fontSize: 11, maxHeight: 160, overflow: 'auto' }}>{JSON.stringify(g.snapshot, null, 2)}</pre>
        </Descriptions.Item>
      )}
    </Descriptions>
  );
}

// 状态与对账走**共享注册表**(2026-08-31 盘点 #7)。这里原来有两张私有色表 ——
// 而交易记录页那边走的是另一张,同一笔充值在两页显示成「已加值」和灰色的英文 `CREDITED`。
// 后台规范原文:同一业务状态在全后台必须同色同文案,页面里不许自配色。

// 状态筛选项**从枚举生成**,不手写(2026-08-31 盘点 #18)。
// 手写那份只有 4 档,缺「确认中 / 失败 / 已过期」—— 而运营最需要筛的恰恰是
// 卡在确认中的单子,和被最低充值额挡下的那些「失败」。文案取自共享注册表,
// 与表格里那一列同源:筛选写「已加值」而表格显示别的词,是同一类漂移。
const DEPOSIT_STATUSES = ['CREATED', 'CONFIRMING', 'CREDITED', 'EXPIRED', 'FAILED', 'REVERSED'] as const;
const STATUS_FILTER = [
  { value: '', label: '全部状态' },
  ...DEPOSIT_STATUSES.map((v) => ({ value: v, label: STATUS_TAGS[depositStatusKey(v) as keyof typeof STATUS_TAGS].text })),
];

// 对账状态筛选项(T31):文案从登记表取,不另写字面量 —— 筛选项与列表标签必须是同一套词。
// 只给「一致 / 不一致」两档可筛(与改之前一致):「无需对账」是绝大多数订单的默认态,
// 筛它意义不大;「待对账」是法币在途的中间态,当前也不筛。要不要扩到四档全可筛是产品决定,
// 不在本单范围内。
const RECON_FILTER = [
  { value: '', label: '全部对账状态' },
  { value: 'MATCHED', label: STATUS_TAGS[reconStatusKey('MATCHED') as keyof typeof STATUS_TAGS].text },
  { value: 'MISMATCH', label: STATUS_TAGS[reconStatusKey('MISMATCH') as keyof typeof STATUS_TAGS].text },
];

export function DepositsClient({ canReview, initial }: {
  canReview: boolean;
  /** **首屏充值订单 + 待到账合计,服务端直出**(2026-08-27)。 */
  initial?: { orders: Order[]; pendingArrival: string; pendingArrivalUnpriced?: number; fiatRate?: FiatRate | null; total?: number } | null;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [rows, setRows] = useState<Order[]>(initial?.orders ?? []);
  const { state: page, setState: setPage } = useServerPage({ total: initial?.total ?? 0 });
  const [pendingArrival, setPendingArrival] = useState(initial?.pendingArrival ?? '0.00');
  // 「算不出 USD 的在途单」笔数(FP-05)。缺锁定牌价 = 这笔没有真实成交价可用,
  // 不许拿静态汇率表估一个数糊进合计里 —— 那会得到一个看着精确、来源不明的金额。
  const [pendingUnpriced, setPendingUnpriced] = useState(initial?.pendingArrivalUnpriced ?? 0);
  const [fiatRate, setFiatRate] = useState<FiatRate | null>(initial?.fiatRate ?? null);
  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [recon, setRecon] = useState('');
  const [user, setUser] = useState('');
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // 冲正弹窗:哪一笔 + 运营填的原因(服务端要求非空,这里就是它的输入口)
  const [reverseOf, setReverseOf] = useState<Order | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  // 确认到账弹窗(T11):动钱 = Modal 二次确认 + 关键数字回显 + 原因必填。原来是一个 `Popconfirm`,装不下
  // 「原因 / 实到金额 / 链上哈希」这三个输入框 —— 而服务端现在要原因、加密单要哈希,不给输入框 = 这个按钮永远点不成。
  const [confirmOf, setConfirmOf] = useState<Order | null>(null);
  const [confirmReason, setConfirmReason] = useState('');
  const [confirmAmount, setConfirmAmount] = useState('');
  const [confirmHash, setConfirmHash] = useState('');

  // **默认页取自 ref,不取闭包**:`page` 不在下面那个 useCallback 的依赖里,
  // 直接写 `pg = page` 会在筛选态变化触发的那次取数里拿到**旧的**日期与页码
  // (2026-09-06「二档」把筛选改成表单提交后,这条路径才第一次被走到)。
  const pageRef = useRef(page); pageRef.current = page;
  const load = useCallback(async (pg = pageRef.current) => {
    setLoading(true);
    try {
      const fetchPage = async (p: typeof pg) => {
        const qs = new URLSearchParams();
        if (method) qs.set('method', method);
        if (status) qs.set('status', status);
        if (recon) qs.set('recon', recon);
        if (user) qs.set('user', user);
        if (q) qs.set('q', q);
        // 分页与日期区间(2026-08-30):改之前硬顶 100 条、无日期筛选、无提示。
        applyPageParams(qs, p);
        const res = await fetch(`/api/admin/deposits?${qs.toString()}`);
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        return json.data as { orders: Order[]; pendingArrival: string; pendingArrivalUnpriced?: number; fiatRate?: FiatRate | null; total?: number };
      };
      let data = await fetchPage(pg);
      // 确认到账 / 冲正 / 反查会让这一行离开当前筛选(比如只看「待付款」);恰好是末页最后一行时,
      // 那一页已经不存在了,退到新的末页 —— 否则表格是空的、页脚却还写着「共 N 条」(2026-09-11)。
      const back = pageBeyondEnd(pg, data.total ?? 0);
      if (back !== null) data = await fetchPage({ ...pg, page: back });
      setRows(data.orders);
      setPendingArrival(data.pendingArrival);
      setPendingUnpriced(data.pendingArrivalUnpriced ?? 0);
      setFiatRate(data.fiatRate ?? null);
      setPage((s) => ({ ...s, ...(back !== null ? { page: back } : {}), total: data.total ?? 0 }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, method, status, recon, user, q]);

  // 首屏已由服务端直出,挂载时**不再重复拉一次**;筛选/刷新照常走接口。
  const seeded = useRef(!!initial);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    load();
  }, [load]);

  async function act(
    id: string, action: 'credit' | 'reverse' | 'sgpayRequery',
    extra: { reason?: string; receivedAmount?: string; txHash?: string } = {},
  ) {
    setBusy(id);
    try {
      const res = await fetch(`/api/admin/deposits/${id}`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...extra }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '操作失败');
      // 审批闸开着:人工入账只是**提交了审批单**,玩家余额一分没动 —— 说清楚,别报「操作成功」让运营以为钱已经到了。
      if (json.data?.pending) message.info(`已提交审批(需 ${json.data.requiredCount} 人批准),批准后才会入账,玩家余额暂时不变`);
      else message.success('操作成功');
      await load();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(null);
    }
  }

  // 确认到账弹窗还缺什么:缺项要**说出来**(点不动的按钮必须说得出为什么),而不是只把确认键置灰。
  const confirmMissing = confirmOf
    ? [
      ...(confirmReason.trim() ? [] : ['原因']),
      ...(confirmOf.method === 'CRYPTO' && !confirmHash.trim() ? ['链上交易哈希'] : []),
    ]
    : [];
  function openConfirm(o: Order) {
    setConfirmOf(o); setConfirmReason(''); setConfirmAmount('');
    setConfirmHash(o.method === 'CRYPTO' ? (o.txHash ?? '') : ''); // 扫链已看到这笔转账的话,哈希直接带出来核对
  }

  // ── 列宽:全部走 `adminColumnWidths` 的档位常量(FP-12,2026-09-05)──────────
  // 改之前 13 列里有 7 列没写 `width`,而 antd 的规则是「写死 width 的列固定不动,
  // **没写的列瓜分掉全部剩余空间**」—— 于是大屏上那 7 列会把多出来的宽度全吃掉,
  // 「用户」这种长度基本固定的列白占一大片,而同一张表里「链/通道」却放不下。
  // `scroll.x` 同批从 `'max-content'` 改成**列宽之和的数字**:`max-content` 让表格
  // 宽度恒等于内容需要的宽度、不跟容器走,同屏各页宽度当场不齐。
  const DEPOSIT_TABLE_X = DEPOSIT_TABLE_X_BASE + (canReview ? COL.ops(2) : 0);
  const columns: ColumnsType<Order> = [
    { title: '单号', dataIndex: 'id', width: COL.shortId, render: (id: string) => <Text copyable={{ text: id }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id}</Text> },
    // 「加密 / 法币」是两字标签,档位 tag(120)是按四字状态标签定的、这里略有富余;
    // **不另拍一个数** —— 档位表是另一个会话在途改的文件,而 40px 的富余在
    // 「放不下就给横滚条」的口径下不值得开一个新档。
    { title: '方式', dataIndex: 'method', width: COL.tag, render: (m: string) => m === 'CRYPTO' ? <Tag color="blue">加密</Tag> : <Tag color="gold">法币</Tag> },
    // 链名档(190):`Arbitrum Sepolia (测试网)` 实测需 173,原来的 140 会截断。
    { title: '链/通道', dataIndex: 'networkLabel', width: COL.chain, render: (v: string | null, r) => v
      ? <Tag color="geekblue">{v}</Tag>
      : r.sgpay?.gateway ? <Tag color="gold">{r.sgpay.gateway}</Tag> : <Text type="secondary">—</Text> },
    { title: '用户', dataIndex: 'username', width: COL_NAME, ellipsis: true, render: (v: string) => <Text type="secondary">{v}</Text> },
    { title: '金额', key: 'amount', width: COL.money, render: (_, r) => <span style={{ fontFamily: 'monospace' }}>{r.requestedAmount} {r.requestedCurrency}</span> },
    { title: '入账(USD)', dataIndex: 'usdCredited', width: COL.money, render: (v: string | null) => <span style={{ fontFamily: 'monospace' }}>{fmtUsd(v)}</span> },
    // sgpay 两列:格里没值渲「—」占位,不整格消失(admin-design:一格元素数量不随数据变)
    { title: '牌价', key: 'lockedRate', width: COL.num, render: (_, r) => <span style={{ fontFamily: 'monospace' }}>{r.sgpay?.lockedRate ?? '—'}</span> },
    { title: '实付(CNY)', key: 'actualCny', width: COL.money, render: (_, r) => <span style={{ fontFamily: 'monospace' }}>{r.sgpay?.actualAmount ?? '—'}</span> },
    // 「交易哈希」2026-08-24 一度撤进展开行以压宽度,**当日恢复**:用户定「不刻意隐藏列,
    // 可以给横向滑动条」+ 内容列改成跟随窗口之后,1350 最小屏可用宽已从 967 涨到 1037,
    // 压列宽这条路本身就不必要了。哈希是排查充值最常用的一栏,放回主区。
    { title: '交易哈希', dataIndex: 'txHash', width: COL.shortId, render: (v: string | null, r) => v
      ? <Text copyable={{ text: v }} style={{ fontFamily: 'monospace', fontSize: 12 }}>{r.txUrl ? <a href={r.txUrl} target="_blank" rel="noreferrer">{shortHash(v)}</a> : shortHash(v)}</Text>
      : <Text type="secondary">—</Text> },
    { title: '状态', dataIndex: 'status', width: COL.tag, render: (s: string) => <StatusTag status={depositStatusKey(s)} /> },
    // 「一致」的判定只调 `reconMatched`(与筛选查询同一个函数,T31):SGPay 金额一致的单
    // 存的仍是 `NOT_REQUIRED`,这里按它显示为「一致」,不逐字读 `reconStatus`。
    // 二次到账与「不一致」并列显示 —— 同样标 `MISMATCH` 的单,运营要分得出是哪一种。
    { title: '对账', dataIndex: 'reconStatus', width: COL.tag2, render: (s: string, r: Order) => (
      <Space size={4}>
        <StatusTag status={reconMatched(r) ? 'RECON_MATCHED' : reconStatusKey(s)} />
        {r.sgpay?.duplicateArrival && <Tag color="volcano">二次到账</Tag>}
      </Space>
    ) },
    { title: '时间', dataIndex: 'createdAt', width: COL.datetime, render: (v: string) => T.cell(v) },
    ...(canReview ? [{
      // **操作列一律 `fixed: 'right'`**(后台规范):表格横滚时它必须一直在,
      // 否则运营每次操作都要先把表格拖到最右边。
      // 宽度按 `ops(2)` 而不是 `ops(1)`:同一时刻确实只会出现一颗按钮,但那颗可能是
      // 「向 SGPay 反查」—— 公式按「按钮数」算,算不出文案长短(规范里写过的教训)。
      title: '操作', key: 'ops', width: COL.ops(2), fixed: 'right' as const, render: (_: unknown, r: Order) => (
        <Space size="small">
          {(r.status === 'CREATED' || r.status === 'CONFIRMING') && !r.sgpay && (
            <Button size="small" type="link" loading={busy === r.id} onClick={() => openConfirm(r)}>确认到账</Button>
          )}
          {/* sgpay 单不给「确认到账」—— 手工入账绕不过实付金额绑定(服务端也会拒);
              入账只有两条真路:回调/轮询,以及这颗按「SGPay 实际状态」走的反查。 */}
          {/* 只许待付款 / 确认中 / 已过期的单反查(与服务端状态闸同一份:已失败的单玩家没有付款成功,反查也入不了账)。 */}
          {r.sgpay && (r.status === 'EXPIRED' || r.status === 'CREATED' || r.status === 'CONFIRMING') && (
            <Popconfirm title="向 SGPay 查询这笔订单的真实状态,已付款则按实付金额入账?" onConfirm={() => act(r.id, 'sgpayRequery')}>
              <Button size="small" type="link" loading={busy === r.id}>向 SGPay 反查</Button>
            </Popconfirm>
          )}
          {r.status === 'CREDITED' && (
            // 冲正是**动钱且不可逆**,按后台规范走「Modal 二次确认 + 关键数字回显 + 原因必填」
            // (调整余额是正面样板),不用 Popconfirm —— Popconfirm 装不下输入框,
            // 而服务端 2026-08-12 起要求原因非空,不给输入框 = 这个按钮永远点不成。
            <Button size="small" type="link" danger loading={busy === r.id}
              onClick={() => { setReverseOf(r); setReverseReason(''); }}>冲正</Button>
          )}
        </Space>
      ),
    }] : []),
  ];

  return (
    <div>
      <AdminPageHeader title="充值订单" desc="加密货币与法币均为「收到资金到账确认后才入账」:加密充值链上确认后自动入账,法币到账确认来自渠道回调或导入银行结算文件(法币渠道对账)。" />

      {/* 牌价旧了(FP-07)。**手填的静态牌价漂了不会报错** —— 表现是每一笔都按错价
          成交、系统一切正常、零报错,只有对账才发现少收了钱。所以这条提醒挂在
          「充值订单」这一页:运营在这里看法币进账,发现问题的那一刻就在这里。
          去哪儿改也直接写出来,不让人自己找。**只在启用了 SGPay 时出现** ——
          没在收法币的租户看到它只是噪声,而一页里有一行永远黄着,整页就没人看了。 */}
      {fiatRate?.stale && (
        <Alert type="warning" showIcon style={{ marginBottom: 16 }}
          message={fiatRate.ageDays === null
            ? 'CNY 牌价从未记录过更新时间'
            : `CNY 牌价已 ${fiatRate.ageDays} 天未变更(当前 ${fiatRate.rateCny ?? '—'})`}
          description="牌价是手工填的,漂了不会报错 —— 新下单的每一笔都会按它锁价成交,少收的钱要到对账才发现。请到「资金托管 → 法币支付 · SGPay」核对市场价。" />
      )}

      <Card style={{ marginBottom: 16 }}>
        <Statistic title="待到账法币(已下单未确认)" value={pendingArrival} prefix="$" />
        {/* 口径必须写在数字旁边(FP-05):这个合计**按每张单下单时锁定的牌价**折算,
            与将来真入账用的是同一个价 —— 而不是系统的静态参考汇率。 */}
        <Text type="secondary" style={{ fontSize: 12 }}>按每张单下单时锁定的牌价折算(与入账用的是同一个价)</Text>
        {pendingUnpriced > 0 && (
          // **算不出来的要说出来,不要抹平。** 这些单没有锁定牌价(非 SGPay 通道 /
          // 更早的历史单),没有"真实成交价"这个东西;给它们估一个数塞进上面的合计里,
          // 运营就再也看不出这个数里混了多少估算值。
          <div style={{ marginTop: 6 }}>
            <Text type="warning" style={{ fontSize: 12 }}>
              另有 {pendingUnpriced} 笔无锁定牌价,<b>未计入上面的金额</b> —— 它们没有可用的成交价,估算出来的数会误导对账。
            </Text>
          </div>
        )}
      </Card>

      <Card>
        {/* 筛选表单(2026-09-06「二档」):6 个条件原来各自即时触发一次取数,
            设三个条件就是三次往返、列表闪三下;现在填完点「查询」发一次。
            提交只写 state —— 取数由下面那个 effect(依赖这几个筛选态)统一发一次。
            ⚠️ 日期仍是 `YYYY-MM-DD`,由后端按**租户时区**换算(ADR-42)。 */}
        <AdminQueryFilter
          onRefresh={() => load()} refreshing={loading}
          onQuery={(v) => {
            const [from, to] = queryDateRange(v.range);
            setMethod(queryText(v.method)); setStatus(queryText(v.status)); setRecon(queryText(v.recon));
            setUser(queryText(v.user)); setQ(queryText(v.q));
            setPage((s) => ({ ...s, from, to, page: 1 }));   // 换筛选条件要回第一页
          }}
          onReset={() => {
            setMethod(''); setStatus(''); setRecon(''); setUser(''); setQ('');
            setPage((s) => ({ ...s, from: null, to: null, page: 1 }));
          }}
        >
          <ProFormSelect name="method" label="方式" initialValue="" allowClear={false}
            options={[{ value: '', label: '全部方式' }, { value: 'CRYPTO', label: '加密货币' }, { value: 'FIAT', label: '法币' }]} />
          <ProFormSelect name="status" label="状态" initialValue="" allowClear={false} options={STATUS_FILTER} />
          {/* 「不一致」可筛(PRD §3.6):差额单只有逐行标记的话,月度对账要人肉翻页找。
              「一致」筛选口径见 `reconMatched('where')`——SGPay 金额一致的单虽存 `NOT_REQUIRED`
              也筛得出来,加密单不会混进来。 */}
          <ProFormSelect name="recon" label="对账状态" initialValue="" allowClear={false}
            options={RECON_FILTER} />
          <ProFormDateRangePicker name="range" label="日期" fieldProps={{ allowEmpty: [true, true] }} />
          <ProFormText name="user" label="用户名" placeholder="按用户名筛选" />
          <ProFormText name="q" label="单号" placeholder="按单号 / txHash / 地址" />
        </AdminQueryFilter>
        <AdminTable<Order> ghost rowKey="id" loading={loading} dataSource={rows} columns={columns}
          /* 「人工上分」2026-09-08 从页头 `extra` 挪到列表工具栏左侧(全后台统一,见 admin-design):
             补记出来的那一笔就出现在下面这张表里,按钮该挨着它。
             `canReview` 与「确认到账/冲正」同一条权限 —— 补记也是动钱。 */
          headerTitle={canReview ? <ManualCreditModal onDone={load} /> : undefined}
          // 展开列也占一列宽,**必须显式给**并计进 `scroll.x` —— 不给的话 antd 自己
          // 塞一个宽度进去,而 `scroll.x` 里没算它,总宽就对不上(与复选框列同一个坑)。
          expandable={{ columnWidth: COL.select, rowExpandable: (r) => r.method === 'CRYPTO' || !!r.sgpay, expandedRowRender: (r) => (r.sgpay ? <SgpayDetail r={r} /> : <CryptoDetail r={r} />) }}
          locale={{ emptyText: <AdminEmpty text="还没有充值订单 —— 玩家发起充值后会出现在这里" /> }} pagination={serverPagination(page, (p, ps) => {
            const next = { ...page, page: p, pageSize: ps };
            setPage(next); void load(next);
          })} scroll={{ x: DEPOSIT_TABLE_X }} />
      </Card>

      {/* 确认到账(T11):凭人工判断给玩家加钱,**单笔上限 / 原因必填 / 加密必带链上哈希 / 审批闸**都在服务端。
          关键数字回显在最上面;缺项在确认键旁边说出来,不只置灰。 */}
      <Modal open={!!confirmOf} title="确认这笔充值已到账" destroyOnHidden width={560}
        onCancel={() => setConfirmOf(null)}
        footer={[
          <Button key="cancel" onClick={() => setConfirmOf(null)}>再看看</Button>,
          <Tooltip key="ok" title={confirmMissing.length ? `还需填写:${confirmMissing.join('、')}` : undefined}>
            <span style={{ display: 'inline-block', cursor: confirmMissing.length ? 'not-allowed' : undefined }}>
              <Button type="primary" danger disabled={confirmMissing.length > 0} loading={busy === confirmOf?.id}
                onClick={async () => {
                  const t = confirmOf!; setConfirmOf(null);
                  await act(t.id, 'credit', {
                    reason: confirmReason.trim(),
                    ...(t.method === 'FIAT' && confirmAmount.trim() ? { receivedAmount: confirmAmount.trim() } : {}),
                    ...(t.method === 'CRYPTO' ? { txHash: confirmHash.trim() } : {}),
                  });
                }}>已核实到账,确认入账</Button>
            </span>
          </Tooltip>,
        ]}>
        {confirmOf && (
          <>
            <Alert type="warning" showIcon style={{ marginBottom: 12 }}
              message="这是凭你的人工判断给玩家加钱,系统没有外部凭据在验"
              description="请先核对款项确实到账。入账后玩家余额立即增加;单笔超过「人工入账单笔上限」会被拒绝,租户开了审批闸则先提交审批。" />
            <Descriptions size="small" column={1} bordered style={{ marginBottom: 12 }}>
              <Descriptions.Item label="玩家">{confirmOf.username}</Descriptions.Item>
              <Descriptions.Item label="单号"><span style={{ fontFamily: 'monospace', fontSize: 12 }}>{confirmOf.id}</span></Descriptions.Item>
              <Descriptions.Item label="下单金额">
                <b style={{ fontFamily: 'monospace' }}>{confirmOf.requestedAmount} {confirmOf.requestedCurrency}</b>
              </Descriptions.Item>
              {confirmOf.method === 'CRYPTO' && <Descriptions.Item label="链">{confirmOf.networkLabel ?? '—'}</Descriptions.Item>}
            </Descriptions>
            {confirmOf.method === 'FIAT' && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ marginBottom: 4 }}>实到金额(选填)</div>
                {/* 留空 = 按下单金额入账。实际到账比下单少 / 多时填这里 —— 入账金额以这一格为准,不再一律按下单金额。 */}
                <Input value={confirmAmount} onChange={(e) => setConfirmAmount(e.target.value)}
                  style={{ fontFamily: 'monospace' }} suffix={confirmOf.requestedCurrency}
                  placeholder={`留空 = 按下单金额 ${confirmOf.requestedAmount} 入账`} />
                <Text type="secondary" style={{ fontSize: 12 }}>下单金额是玩家自己填的;银行 / 渠道实际到账的数额不同就填实到金额。</Text>
              </div>
            )}
            {confirmOf.method === 'CRYPTO' && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ marginBottom: 4 }}>链上交易哈希(必填)</div>
                <Input value={confirmHash} onChange={(e) => setConfirmHash(e.target.value)}
                  style={{ fontFamily: 'monospace' }} placeholder="0x… / 交易哈希" />
                <Text type="secondary" style={{ fontSize: 12 }}>在区块浏览器上核对这笔转账确实到了玩家的充值地址。同一个哈希全平台只能入账一次。</Text>
              </div>
            )}
            <div style={{ marginBottom: 4 }}>确认原因(必填)</div>
            <Input.TextArea rows={3} value={confirmReason} onChange={(e) => setConfirmReason(e.target.value)} maxLength={200} showCount
              placeholder="例:银行流水已核对到账 / 区块浏览器已核对该笔转账" />
            <Text type="secondary" style={{ fontSize: 12 }}>原因会连同操作人和 IP 写进审计日志,事后追责只能靠它。</Text>
          </>
        )}
      </Modal>

      <Modal open={!!reverseOf} title="冲正这笔充值" okText="确认冲正" okButtonProps={{ danger: true, disabled: !reverseReason.trim() }}
        confirmLoading={busy === reverseOf?.id} onCancel={() => setReverseOf(null)}
        onOk={async () => { const t = reverseOf!; setReverseOf(null); await act(t.id, 'reverse', { reason: reverseReason.trim() }); }}>
        {reverseOf && (
          <>
            <Paragraph type="danger" style={{ marginBottom: 12 }}>
              {/* **2026-09-22 修正**:`usdCredited` 此前一度被读侧改成 `fromMinorUnits` 吐出来的
                  十进制美元串(如 "20.00"),而这里当时喂给了按「分」设计的 `fmtUsd` —— `BigInt("20.00")`
                  直接抛错,每次点「冲正」必现(不是偶发)。第一次修复图快改成了 `formatUsd`(money.ts,
                  能吃小数串),但撞红了 #19「冲正弹窗的金额走后台共享外壳」那条守卫(它认的是 `fmtUsd`)。
                  真正的错位在读侧:`adminDepositList.ts` 已改回吐**分**(与 `fmtUsd` 的契约一致),
                  这里跟着改回 `fmtUsd`。不再兜底 `requestedAmount`(原币种金额,可能是 BTC/ETH,
                  混进来是另一个单位错位)——按钮只在 `status === 'CREDITED'` 时出现,那时
                  `usdCredited` 不会是 null;`fmtUsd` 本身对 null 也会回落显示「—」,不需要业务兜底。 */}
              会从 <b>{reverseOf.username}</b> 的账上扣回 <b style={{ fontFamily: 'monospace' }}>{fmtUsd(reverseOf.usdCredited)}</b>
              ,并作废这笔充值发出的奖金。余额不足会记成欠款。
            </Paragraph>
            <Input.TextArea rows={3} value={reverseReason} onChange={(e) => setReverseReason(e.target.value)}
              placeholder="冲正原因(必填)—— 例:拒付 / 渠道退单 / 重复入账" />
            <Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>
              原因会连同操作人和 IP 写进审计日志。事后追责只能靠它,所以不能留空。
            </Paragraph>
          </>
        )}
      </Modal>
    </div>
  );
}
