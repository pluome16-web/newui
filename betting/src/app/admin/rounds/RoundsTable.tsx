'use client';
import { useCallback, useEffect, useState, useRef } from 'react';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { oddsLine, linesLine, matchKind, type RoundInfoLeg } from '@/lib/roundInfoSpec';
import { roundInfoAbsentNote, launchSourceAbsentNote } from '@/lib/roundInfoSpec';
import { App, Button, Card, Descriptions, Drawer, Space, Tag, Tooltip, Typography, theme } from 'antd';
import { DownloadOutlined } from '@ant-design/icons';
import { ProFormSelect, ProFormText, ProFormDateRangePicker } from '@ant-design/pro-components';
import dayjs from 'dayjs';
import { queryText, queryPick, queryDateRange } from '@/lib/adminQuerySpec';
import {
  applyRoundsQuery, defaultRoundsRange, roundTagKey, roundNoText, EMPTY_ROUNDS_QUERY, PLAYER_NO_UNASSIGNED,
  exportRefusal, ROUNDS_EXPORT_MAX, roundTagText,
  type RoundsQuery, type RoundStatusKey,
} from '@/lib/adminRoundSpec';
import type { ColumnsType } from 'antd/es/table';
import {
  AdminQueryFilter, AdminTable, AdminEmpty, AdminPageHeader, useAdminTime,
  StatusTag, SubCatCell, useServerPage, serverPagination, applyPageParams,
} from '@/components/admin';

const { Text } = Typography;

interface Round {
  key: string;
  id: string;
  /** 注单号(16 位,未格式化)。没有号 = null。 */
  roundNo: string | null;
  source: 'inhouse' | 'provider';
  provider: string | null;
  userId: string;
  username: string;
  playerNo: string | null;
  gameCode: string;
  game: string;
  categoryLabel: string;
  subId?: string;
  vendorKey?: string;
  currency: string;
  bet: string;
  payout: string;
  net: string;
  /** 玩法一行(供应商局内明细算出来的);`null` = 对方没给这一局的明细。 */
  betTypeLabel: string | null;
  /** 输赢额 = |净输赢|;`null` = 还没结算(**不是 0**)。 */
  effectiveStake: string | null;
  statusKey: RoundStatusKey;
  /** 「待结算」且已超阈值 —— 在标签之外**额外标黄**,不是第六个状态档。 */
  pendingOverdue: boolean;
  result: Record<string, unknown>;
  nonce: number | null;
  createdAt: string;
}

interface Facet {
  categoryOptions: Array<{ value: string; label: string }>;
  vendorOptions: { vendors: Array<{ value: string; label: string }>; subs: Array<{ value: string; label: string }> };
  subCats: Array<{ id: string; label: string; tenantId: string | null }>;
}

interface Detail {
  key: string;
  source: 'inhouse' | 'provider';
  id: string;
  roundNo: string | null;
  provider: string | null;
  username: string;
  playerNo: string | null;
  gameCode: string;
  currency: string;
  bet: string;
  payout: string;
  net: string;
  statusKey: RoundStatusKey;
  /** 局内明细(供应商给的);`null` = 对方没给 → 抽屉显式说出来,不留空白。 */
  roundInfo: RoundInfoLeg[] | null;
  /** 输赢额 = |净输赢|;`null` = 尚未结算。 */
  effectiveStake: string | null;
  /** 启动本局时的来源;**不是逐注 IP**(口径写在抽屉里)。 */
  betIp: string | null;
  betDevice: string | null;
  createdAt: string;
  fair: { serverSeedHash: string; serverSeed: string; clientSeed: string; nonce: number } | null;
  params: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  txns: Array<{ type: string; typeLabel: string; amount: string; bucket: string; txRef: string; createdAt: string }> | null;
  settleTime: string | null;
}

/**
 * 玩法结果 → 一句人话。
 *
 * **不再处理「已退款」** —— 那是状态,归状态列(2026-09-07)。混在这里的时候,
 * 同一行会出现「结果:已退款」而状态列另说一套。
 */
function fmt(r: Record<string, unknown> | null | undefined): string {
  if (!r || typeof r !== 'object') return '—';
  const m = typeof r.multiplier === 'number' ? ` · ${r.multiplier}×` : '';
  if (r.roll !== undefined) return `掷出 ${r.roll}${m}`;
  if (r.crash !== undefined) return `爆点 ${r.crash} · 目标 ${r.target ?? '?'}`;
  if (r.landed !== undefined) return `${r.landed === 'heads' ? '正面' : '反面'}${m}`;
  if (r.bucket !== undefined) return `落点 ${r.bucket}${m}`;
  return m ? m.replace(' · ', '') : '—';
}

/** 状态筛选的选项。取值就是**标签键**(`roundTagKey` 的产出)—— 与状态列同一组词,运营看到什么就能筛什么。 */
const STATUS_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'ROUND_WIN', label: '已结算 · 赢' },
  { value: 'ROUND_DRAW', label: '已结算 · 平局' },
  { value: 'ROUND_LOSE', label: '已结算 · 输' },
  // 「待结算」排在已结算三档之后、两个「只有一源有」的档之前 —— 它也是只有三方才有的档。
  { value: 'ROUND_PENDING', label: '待结算(第三方)' },
  // 超时那一档单独可筛,与「待结算」**互斥**(D-116):选「待结算」只出蓝的,选这一项只出黄的。
  { value: 'ROUND_PENDING_OVERDUE', label: '待结算 · 超时(第三方)' },
  { value: 'ROUND_VOID', label: '已作废(自研)' },
  { value: 'ROUND_REFUNDED', label: '已退款(第三方)' },
];

const short = (s: string, head = 10, tail = 6) => (s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s);

export function RoundsTable({ initialRows, initialTotal, initialFacet, defaultRange }: {
  /** **首屏注单,服务端直出**(2026-08-27)。 */
  initialRows?: Round[];
  /** 首屏的**全集**条数 —— 不带它的话分页器一开始显示"只有一页"。 */
  initialTotal?: number;
  /** 两个下拉的选项 + 二级清单(与列显示同一次目录解析产出)。 */
  initialFacet: Facet;
  /**
   * 默认时间窗(租户时区的本地日期串)。**由服务端算好传下来** ——
   * 客户端自己算一遍的话按浏览器时区算,运营在别的时区打开就与首屏那一页对不上。
   */
  defaultRange: { from: string; to: string };
}) {
  const T = useAdminTime();
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [rows, setRows] = useState<Round[]>(initialRows ?? []);
  const [facet, setFacet] = useState<Facet>(initialFacet);
  const [q, setQ] = useState<RoundsQuery>({ ...EMPTY_ROUNDS_QUERY, from: defaultRange.from, to: defaultRange.to });
  const [loading, setLoading] = useState(false);
  const { state: pg, setState: setPg } = useServerPage({ total: initialTotal ?? 0 });
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailErr, setDetailErr] = useState<string | null>(null);

  /** 导出用的查询串:**与列表同一份拼法**(少一维就会导出比页面上多的数据)。
   *  刻意不带分页参数 —— 导出作用于筛选命中的全集,带了会让人以为只导当前页。 */
  const exportQs = (query: RoundsQuery) => {
    const params = new URLSearchParams();
    applyRoundsQuery(params, query);
    if (query.from) params.set('from', query.from);
    if (query.to) params.set('to', query.to);
    return params.toString();
  };

  const load = useCallback(async (query: RoundsQuery, page = pg) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      applyRoundsQuery(params, query);
      if (query.from) params.set('from', query.from);
      if (query.to) params.set('to', query.to);
      applyPageParams(params, page);
      const res = await fetch(`/api/admin/rounds?${params}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '加载失败');
      setRows(json.data.rounds);
      setFacet(json.data.facet);
      setPg((s) => ({ ...s, total: json.data.total ?? 0 }));
    } catch (e) {
      message.error(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [message, pg, setPg]);

  // 首屏(默认窗口、无其它筛选)已由服务端直出,挂载时**不再重复拉一次**。
  const seeded = useRef(!!initialRows);
  useEffect(() => { if (seeded.current) seeded.current = false; }, []);

  // 抽屉:点开才取详情。种子与逐笔流水只在排查那一局时才看,不塞进列表。
  useEffect(() => {
    if (!openKey) return;
    setDetail(null); setDetailErr(null);
    fetch(`/api/admin/rounds/detail?key=${encodeURIComponent(openKey)}`)
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        if (!r.ok || !j?.ok) throw new Error(j?.error ?? `加载失败(${r.status})`);
        setDetail(j.data.detail);
      })
      .catch((e: Error) => setDetailErr(e.message));
  }, [openKey]);

  const submit = (next: RoundsQuery) => {
    setQ(next);
    // 换筛选条件要**回到第一页** —— 不回的话会停在新条件下不存在的页码上,列表空着。
    const first = { ...pg, page: 1 };
    setPg(first);
    void load(next, first);
  };

  const money = (v: string, cur: string) => (
    <span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{v} <Text type="secondary">{cur}</Text></span>
  );

  const columns: ColumnsType<Round> = [
    // 「来源」(自研 / 第三方)**列表里不给**(PO 2026-09-08)——「二级分类」那一列已经
    // 把厂商说出来了,再加一枚标签是同一个信号说两遍。抽屉里仍然写着来源与供应商名。
    {
      // **注单号排第一列**(PRD §3.5,T06;原先这一列是「局号」,PO 2026-09-08 定它排第一 ——
      // 读序不变,换成三条线通用、人念得出的那个号)。与「充值订单」页把「单号」放首列同一个读序:
      // 台账类页面第一眼要回答的是「这是哪一单」。
      // 对方局号 / 本地局 id **没有删**,挪进详情抽屉单独一行、写明口径 —— 核对供应商时用。
      // 没有号的局显示「编号未分配」,**不许回退显示别的 id**(那会被当成注单号抄给客服,查不到)。
      title: '注单号', dataIndex: 'roundNo', width: COL.shortId,
      render: (no: string | null) => (
        <span onClick={no ? (e) => e.stopPropagation() : undefined}>
          <Text copyable={no ? { text: roundNoText(no) } : false} type={no ? undefined : 'secondary'}
            style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{roundNoText(no)}</Text>
        </span>
      ),
    },
    {
      title: '游戏', key: 'game', width: COL_NAME,
      // **两行,游戏代码在游戏名下方**(PO 2026-09-08,与「用户名/编号」同一种写法)。
      // 代码缺席时占位不塌行:一格里元素的数量随数据变会让行高逐行不同,
      // 那是「整页看着乱」的头号根因(后台规范)。
      render: (_, r) => (
        <div style={{ lineHeight: 1.3 }}>
          {/* 名字也要 `title`:这一列原来是 `ellipsis: true`(antd 自带悬停看全),
              改成两行自绘之后那个能力不会自己跟过来 —— 截断了却看不全,比不截更糟。 */}
          <div title={r.game} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            <Text strong>{r.game}</Text>
          </div>
          {/* 代码也要**单行截断**:目录里最长 30 个字符(`eh:IOUT_chicken-road-two-bonus`),
              不截的话那几行会折成两行、行高比别人高一截 —— 与上面那条占位是同一件事的两半。
              截断了就得能看全,所以挂 `title` 悬停显示全码。 */}
          <Text type="secondary" title={r.gameCode || undefined}
            style={{ fontSize: 11, fontFamily: 'ui-monospace, Menlo, monospace', display: 'block',
              overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {r.gameCode || '—'}
          </Text>
        </div>
      ),
    },
    { title: '一级分类', dataIndex: 'categoryLabel', width: COL.tag, ellipsis: true, render: (v: string) => <Text type="secondary">{v}</Text> },
    {
      title: '二级分类', key: 'sub', width: COL.tag,
      // 与「游戏上架」页**同一个组件** —— 自建二级 > 厂商;已提升为一级的供应商显示「—」;
      // 指向已删二级显示「已删除的二级」(那与"没指派"是两回事,不许吞成同一个样子)。
      render: (_, r) => <SubCatCell subId={r.subId} subCats={facet.subCats} kind={r.source} provider={r.vendorKey} />,
    },
    {
      title: '用户名/编号', key: 'user', width: COL_NAME,
      // **两行,编号缺席时占位不塌行**:一格里元素的数量随数据变会让行高逐行不同,
      // 那是「整页看着乱」的头号根因。
      render: (_, r) => (
        <div style={{ lineHeight: 1.3 }}>
          <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.username}</div>
          <Text type="secondary" style={{ fontSize: 11, fontFamily: 'ui-monospace, Menlo, monospace' }}>
            {r.playerNo ?? PLAYER_NO_UNASSIGNED}
          </Text>
        </div>
      ),
    },
    {
      // 玩法 / 选项(PRD 2026-09-13)。来自供应商每笔回调里的局内明细;
      // 自研游戏与没给明细的供应商一律画「—」——**不许留空白**,空白与「我方没存下来」分不开。
      title: '玩法', dataIndex: 'betTypeLabel', width: COL.tag, ellipsis: true,
      render: (v: string | null) => (v ? <Text>{v}</Text> : <Text type="secondary">—</Text>),
    },
    { title: '投注', dataIndex: 'bet', width: COL.money, align: 'right', render: (v: string, r) => money(v, r.currency) },
    { title: '派彩', dataIndex: 'payout', width: COL.money, align: 'right', render: (v: string, r) => money(v, r.currency) },
    {
      // 输赢额 = |净输赢|(PO 2026-09-13 选的 A,与对照件同口径)。D-247 由「有效投注」改名:
      // 返水 / 打码的「有效投注」= 注额 × 系数,同名不同义,运营拿这一列去核返水只会对不上。
      // **待结算画「—」而不是 0** —— 派彩等于投注的局输赢额真的是 0,两者在页面上必须分得开。
      title: '输赢额', dataIndex: 'effectiveStake', width: COL.money, align: 'right',
      render: (v: string | null, r) => (v === null ? <Text type="secondary">—</Text> : money(v, r.currency)),
    },
    {
      title: '净盈亏', dataIndex: 'net', width: COL.money, align: 'right',
      // **只有这一列上色**(改版前是「派彩」列给赢的行套绿标签)。赢没赢由状态列说,
      // 两列都上色就是同一个信号说两遍,而眼睛会去找差别。
      // 颜色取主题令牌,不裸写十六进制(后台规范)。
      render: (v: string, r) => {
        const positive = !v.startsWith('-') && Number(v) > 0;
        return (
          <span style={{ fontFamily: 'ui-monospace, Menlo, monospace', color: positive ? token.colorSuccess : undefined }}>
            {positive ? '+' : ''}{v} <Text type="secondary">{r.currency}</Text>
          </span>
        );
      },
    },
    {
      title: '结果', dataIndex: 'result', width: COL.tag, ellipsis: true,
      render: (r: Record<string, unknown>) => <Text type="secondary">{fmt(r)}</Text>,
    },
    {
      title: '状态', dataIndex: 'statusKey', width: COL.tag,
      // 「待结算」久到该有人去查时**额外标黄**(裁决 G)。两件事不合成一个样子:
      // 合了之后正常在途的和真出事的长得一样,而一页里有一行永远黄着整页就没人看了。
      // 颜色仍然只在 `STATUS_TAGS` 里定,这里只决定用哪个键 —— 而「用哪个键」与筛选口径同一处定义。
      // D-272:「已结算 · 平局」这一档要按来源分流(三方无对方标记不叫平局,叫已结算)——
      // `text` 覆盖只改文案,颜色照旧读 `STATUS_TAGS`(见 `roundTagText` 与 `StatusTag` 的文件头注释)。
      render: (v: RoundStatusKey, r: Round) => {
        const key = roundTagKey(v, r.pendingOverdue);
        return <StatusTag status={key} text={roundTagText(r.source, key)} />;
      },
    },
    { title: '时间', dataIndex: 'createdAt', width: COL.datetime, render: (v: string) => T.cell(v) },
  ];

  // `scroll.x` = 各列宽之和。**不许写 `'max-content'`**(后台规范):那让表格宽度恒等于
  // 列宽和、不跟容器走,同屏各页宽度当场不齐。
  const scrollX = columns.reduce((a, c) => a + (typeof c.width === 'number' ? c.width : 0), 0);

  const vendorGroups = [
    ...(facet.vendorOptions.vendors.length ? [{ label: '厂商', options: facet.vendorOptions.vendors }] : []),
    ...(facet.vendorOptions.subs.length ? [{ label: '自建二级', options: facet.vendorOptions.subs }] : []),
  ];

  return (
    <div>
      <AdminPageHeader
        title="游戏注单"
        desc="自研游戏含可证明公平 nonce;第三方游戏由无缝钱包投注/派彩合并为单局。首列是注单号,可按注单号或对方局号查;点任意一行看这一局的完整明细,核对供应商用的对方局号也在里面。"
        extra={
          /* 导出放**页头**而不是列表工具栏:判据是「这个按钮产出的东西会不会出现在下面那张表里」
             (`.claude/rules/admin-design.md` 列表页标准形态表)—— 导出产出的是一个下载文件,
             不会出现在表里,所以留页头。
             ⚠️ 走**整页跳转**而不是 fetch + blob:沙箱与部分浏览器会拦 script 触发的下载,
             而 `<a download>` 在跨会话时又带不上 Cookie;直接开地址最稳,浏览器自己按
             Content-Disposition 存盘。查询串复用当前筛选,与列表同一份解析。 */
          exportRefusal(pg.total, ROUNDS_EXPORT_MAX) === null ? (
            <a href={`/api/admin/rounds/export?${exportQs(q)}`}>
              <Button icon={<DownloadOutlined />}>导出 CSV</Button>
            </a>
          ) : (
            /* 命中数超过导出上限:置灰并说清原因(与接口拒绝同一句话)。整页跳转去一个超限的地址,
               运营看到的是一页原始报错 —— 所以在这里先挡,接口照样再判一次。
               `disabled` 的按钮不触发鼠标事件,Tooltip 要包在外层容器上(admin-design「点不动的按钮」)。 */
            <Tooltip title={exportRefusal(pg.total, ROUNDS_EXPORT_MAX)}>
              <span style={{ display: 'inline-block', cursor: 'not-allowed' }}>
                <Button icon={<DownloadOutlined />} disabled>导出 CSV</Button>
              </span>
            </Tooltip>
          )
        }
      />

      <Card>
        <AdminQueryFilter
          onQuery={(v) => {
            const [from, to] = queryDateRange(v.range);
            submit({
              category: queryPick<string>(v.category) ?? '',
              vendorAxis: queryPick<string>(v.vendorAxis) ?? '',
              game: queryText(v.game),
              user: queryText(v.user),
              roundId: queryText(v.roundId),
              status: (queryPick<string>(v.status) ?? '') as RoundsQuery['status'],
              from, to,
            });
          }}
          onReset={() => submit({ ...EMPTY_ROUNDS_QUERY, from: defaultRange.from, to: defaultRange.to })}
        >
          <ProFormDateRangePicker
            name="range" label="时间"
            initialValue={[dayjs(defaultRange.from), dayjs(defaultRange.to)]}
          />
          <ProFormSelect
            name="category" label="一级分类" initialValue=""
            options={[{ value: '', label: '全部分类' }, ...facet.categoryOptions]}
            fieldProps={{ showSearch: true, optionFilterProp: 'label' }}
          />
          <ProFormSelect
            name="vendorAxis" label="二级分类" initialValue=""
            options={[{ value: '', label: '全部厂商 / 二级' }, ...vendorGroups]}
            fieldProps={{ showSearch: true, optionFilterProp: 'label' }}
          />
          <ProFormText name="game" label="游戏名" placeholder="游戏名或代码" />
          <ProFormText name="user" label="用户" placeholder="用户名或玩家编号" />
          {/* 字段名仍叫 `roundId`(查询串对外不变);像注单号就按号查,不像就按对方局号 / 本地局 id 精确查(D-133)。 */}
          <ProFormText name="roundId" label="注单号 / 局号" placeholder="注单号(带不带横杠都行)或对方局号" />
          <ProFormSelect name="status" label="状态" initialValue="" allowClear={false} options={STATUS_OPTIONS} />
        </AdminQueryFilter>

        <AdminTable<Round> ghost
          rowKey="key"
          loading={loading}
          dataSource={rows}
          columns={columns}
          onRow={(r) => ({ onClick: () => setOpenKey(r.key), style: { cursor: 'pointer' } })}
          locale={{ emptyText: <AdminEmpty text="这个条件下没有注单 —— 默认只看最近 7 天,查更早的把时间往前拉" /> }}
          pagination={serverPagination(pg, (page, pageSize) => {
            const next = { ...pg, page, pageSize };
            setPg(next);
            void load(q, next);
          })}
          scroll={{ x: scrollX }}
        />
      </Card>

      <Drawer
        title="注单明细" width={520} open={!!openKey} onClose={() => setOpenKey(null)} destroyOnHidden
      >
        {detailErr && <Text type="danger">{detailErr}</Text>}
        {!detail && !detailErr && <Text type="secondary">加载中…</Text>}
        {detail && (
          <Space direction="vertical" size={16} style={{ width: '100%' }}>
            <Descriptions column={1} size="small" bordered items={[
              {
                key: 'no', label: '注单号',
                children: <Text copyable={detail.roundNo ? { text: roundNoText(detail.roundNo) } : false} type={detail.roundNo ? undefined : 'secondary'}
                  style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{roundNoText(detail.roundNo)}</Text>,
              },
              {
                // 原来的「局号」:口径写在标签上(PRD §3.5)—— 三方是对方给的局号,没给局号时是那一笔的交易号;
                // 自研是本地局 id。**不叫「局号」了**:首列已经是注单号,两个都叫「号」的话运营分不清抄哪个给客服。
                key: 'id', label: detail.source === 'provider' ? '对方局号(缺则为交易号)' : '本地局 id',
                children: <Text copyable style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{detail.id}</Text>,
              },
              { key: 'src', label: '来源', children: detail.source === 'provider' ? `第三方 · ${detail.provider}` : '平台' },
              { key: 'game', label: '游戏', children: <Text style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{detail.gameCode || '—'}</Text> },
              { key: 'user', label: '玩家', children: `${detail.username} / ${detail.playerNo ?? PLAYER_NO_UNASSIGNED}` },
              {
                key: 'st', label: '状态',
                // 抽屉同样按来源分流(D-272):三方局的「已结算 · 平局」在这里也不说平局。
                children: <StatusTag status={detail.statusKey} text={roundTagText(detail.source, detail.statusKey)} />,
              },
              { key: 'at', label: '时间', children: T.dateTime(detail.createdAt) },
            ]} />

            <Descriptions column={1} size="small" bordered title="金额" items={[
              { key: 'bet', label: '投注', children: money(detail.bet, detail.currency) },
              { key: 'pay', label: '派彩', children: money(detail.payout, detail.currency) },
              { key: 'net', label: '净盈亏', children: money(detail.net, detail.currency) },
              {
                // 口径写在标签里(PRD §3.3):这一列与返水的营业额口径**不是同一个**,
                // 不写明的话两个数字对不上时,看到的人只会得出「平台算错了」。
                key: 'eff', label: '输赢额(= |净输赢|)',
                children: detail.effectiveStake === null
                  ? <Text type="secondary">—(尚未结算)</Text>
                  : money(detail.effectiveStake, detail.currency),
              },
            ]} />

            {/* ── 这一注:玩法 / 赔率 / 线数 / 对局画面(PRD §3.4)───────────────────
                数据来自供应商每笔回调里的局内明细。对方**不一定给** —— 没给时显式说出来,
                不许留空白:空白与「我方没存下来」在页面上长得一模一样。 */}
            {detail.source === 'provider' ? (
              detail.roundInfo && detail.roundInfo.length ? (
                <Space direction="vertical" size={8} style={{ width: '100%' }}>
                  {detail.roundInfo.map((leg, i) => (
                    <Descriptions
                      key={i} column={1} size="small" bordered
                      title={detail.roundInfo!.length > 1 ? `这一局的第 ${i + 1} 注` : '这一注'}
                      items={[
                        { key: 'bt', label: '玩法', children: leg.betType ?? <Text type="secondary">—</Text> },
                        { key: 'sel', label: '选项', children: leg.selection ?? <Text type="secondary">—</Text> },
                        { key: 'od', label: '赔率', children: oddsLine(leg) ?? <Text type="secondary">—</Text> },
                        { key: 'ln', label: '每线注额 × 线数', children: linesLine(leg) ?? <Text type="secondary">—</Text> },
                        {
                          key: 'm', label: matchKind(leg) === 'link' ? '对局画面' : '对局',
                          children: matchKind(leg) === 'link'
                            // 指向对方域名,`noreferrer` 不把我方地址带过去(PRD §6)
                            ? <a href={leg.match!} target="_blank" rel="noreferrer noopener">打开</a>
                            : leg.match ?? <Text type="secondary">—</Text>,
                        },
                      ]}
                    />
                  ))}
                </Space>
              ) : (
                /* 空的原因按供应商分(盘点 #22):EliteHubz 是对方没给,cryptogame 是我方没接 ——
                   原来两家共用「对方选填」那句,把运营引去找一个根本没有这一格的供应商。 */
                <Text type="secondary" style={{ fontSize: 12 }}>
                  {roundInfoAbsentNote(detail.provider)}
                </Text>
              )
            ) : null}

            {/* ── 来源与标记:启动本局时的 IP 与设备 ───────────────────────────── */}
            {detail.source === 'provider' ? (
              <Descriptions column={1} size="small" bordered title="来源" items={[
                {
                  // ⚠️ 口径必须写在脸上:对方的下注回调不带会话票,所以这是
                  // 「该玩家最近一次启动这个游戏」的记录,**不是逐注 IP**。
                  key: 'ip', label: '启动本局时的 IP',
                  // 空的时候按供应商说原因(盘点 #22):启动时根本不记的那家写明「启动时未记录」,
                  // 记录的那家缺值才画「—」。一格恒定一个元素,行高不随数据变。
                  children: detail.betIp
                    ? <Text copyable style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }}>{detail.betIp}</Text>
                    : <Text type="secondary">{launchSourceAbsentNote(detail.provider) ?? '—'}</Text>,
                },
                {
                  key: 'dev', label: '启动本局时的设备',
                  children: detail.betDevice ?? <Text type="secondary">{launchSourceAbsentNote(detail.provider) ?? '—'}</Text>,
                },
                {
                  key: 'note', label: '口径',
                  children: <Text type="secondary" style={{ fontSize: 12 }}>
                    按该玩家「最近一次启动这个游戏」记录,不是逐注采集 —— 同时开两处玩同一款时,
                    先开那处下的注会记成后开那处的来源。
                  </Text>,
                },
              ]} />
            ) : null}

            {detail.fair ? (
              <Descriptions column={1} size="small" bordered title="可证明公平" items={[
                { key: 'h', label: '服务端种子哈希', children: <Text copyable style={{ fontSize: 11, wordBreak: 'break-all' }}>{detail.fair.serverSeedHash}</Text> },
                { key: 's', label: '服务端种子', children: <Text copyable style={{ fontSize: 11, wordBreak: 'break-all' }}>{detail.fair.serverSeed}</Text> },
                { key: 'c', label: '客户端种子', children: <Text copyable style={{ fontSize: 11, wordBreak: 'break-all' }}>{detail.fair.clientSeed}</Text> },
                { key: 'n', label: 'Nonce', children: <Text style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{detail.fair.nonce}</Text> },
                { key: 'p', label: '玩法参数', children: <Text style={{ fontSize: 11 }}>{JSON.stringify(detail.params ?? {})}</Text> },
                { key: 'r', label: '原始结果', children: <Text style={{ fontSize: 11 }}>{JSON.stringify(detail.result ?? {})}</Text> },
              ]} />
            ) : (
              // **覆盖面不对称写在脸上** —— 不说清楚的话运营看到空白会以为数据坏了。
              <Text type="secondary" style={{ fontSize: 12 }}>
                第三方游戏没有可证明公平的种子:局是对方生成的,我方只收到投注与派彩。
              </Text>
            )}

            {detail.txns ? (
              <div>
                <Text strong>逐笔流水</Text>
                <div style={{ marginTop: 8 }}>
                  {detail.txns.map((t) => (
                    <div key={t.txRef} style={{ fontSize: 12, marginBottom: 4 }}>
                      <Text type="secondary">{T.dateTime(t.createdAt)}</Text>{' '}
                      <Tag style={{ marginInlineEnd: 4 }}>{t.typeLabel}</Tag>
                      <Text style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{t.amount} {detail.currency}</Text>{' '}
                      <Text type="secondary" copyable={{ text: t.txRef }} style={{ fontSize: 11 }}>{short(t.txRef)}</Text>
                    </div>
                  ))}
                </div>
                <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
                  {detail.settleTime
                    ? `归结算日:${T.date(detail.settleTime)} —— 商业结算按它归日,不按落库时间。`
                    : '这家供应商不下发归结算日(只有 cryptogame 有)。'}
                </Text>
              </div>
            ) : (
              <Text type="secondary" style={{ fontSize: 12 }}>
                自研游戏一次成局,没有逐笔流水:投注与派彩在同一笔凭证里。
              </Text>
            )}
          </Space>
        )}
      </Drawer>
    </div>
  );
}
