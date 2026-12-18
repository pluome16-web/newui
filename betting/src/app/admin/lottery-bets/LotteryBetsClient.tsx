'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Card, Input, Select, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AdminTable, AdminEmpty, AdminPageHeader, FilterBar, StatusTag, lotteryBetStatusKey, usdCell,
  useServerPage, serverPagination, applyPageParams, type ServerPageState,
} from '@/components/admin';
import { LOTTERY_BET_STATUS_LABEL, LOTTERY_BET_VIEW_KEYS } from '@/lib/lotteryBetStatus';
import { PLAY_LIST } from '@/lib/lotteryConfig';
import { PLAY_BY_CODE, formatOddsMilli } from '@/lib/lotteryRules';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { roundNoText } from '@/lib/adminRoundSpec';

const { Text } = Typography;

type Draw = { id: string; issue: string };
type Bet = {
  id: string; issue: string; username: string; play: string; desc: string;
  amountCents: string; payoutCents: string; status: string;
  /** 下单时的赔率快照(毫值,×1000,含本金);结算按它算派彩。 */
  oddsMilli: number;
  /** 给人看的状态档(接口按期次状态从 VOIDED 里分出冲正,口径在 `lotteryBetStatus`)。 */
  statusKey: string;
  /** 注单号(16 位,未格式化)。同一次提交的各注同号;没有组的老注一注一个号(D-129);没有号 = null。 */
  roundNo: string | null;
};

const MONO = { fontFamily: 'ui-monospace, Menlo, monospace' } as const;

// 列宽一律走档位(后台规范),`scroll.x` = 各列宽之和 —— T06 加「注单号」列时顺手改齐:
// 原来是 `'max-content'` + 裸数字 140/150/110,且「投注」列没写 width(它会吞掉大屏多出来的全部宽度)。
const COLUMNS: ColumnsType<Bet> = [
  {
    // **注单号排第一列**,与游戏注单页同一个读序(PRD §3.5)。没有号显示占位,不许回退显示别的 id。
    title: '注单号', dataIndex: 'roundNo', width: COL.shortId,
    render: (no: string | null) => (
      <Text copyable={no ? { text: roundNoText(no) } : false} type={no ? undefined : 'secondary'}
        style={{ ...MONO, fontSize: 12 }}>{roundNoText(no)}</Text>
    ),
  },
  { title: '期号', dataIndex: 'issue', width: COL.tag, ellipsis: true, render: (v) => <span style={MONO}>{v || '—'}</span> },
  { title: '用户', dataIndex: 'username', width: COL_NAME, ellipsis: true },
  // 投注内容是长尾文本(单注「特码 07」到多选一长串),按常见长度给、长的截断 + 悬停看全(规范 COL_TEXT)。
  { title: '投注', dataIndex: 'desc', width: COL_TEXT, ellipsis: true },
  // 赔率是**下单那一刻的快照**(不是当前配置):运营核对「派彩 = 注额 × 赔率」看的就是它。口径与玩家「我的投注」同一个函数。
  { title: '赔率', dataIndex: 'oddsMilli', width: COL.num, align: 'right', render: (v: number) => <span style={MONO}>{formatOddsMilli(v)}</span> },
  { title: '注额', dataIndex: 'amountCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
  { title: '派彩', dataIndex: 'payoutCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
  // 颜色出自共享注册表的 `LOTTERY_*` 档,文案与玩家「我的投注」、AI 客服同一份(T10)。
  // 原来借通用键:作废显示成「已过期」、撤单「已取消」、待开奖「待处理」。
  // 宽度用「偏长标签」那一档(`COL.chain`),不是 `COL.tag`:冲正那档「整期冲正 · 已撤销」标签实测 110px,
  // 1350 屏上 120 宽的列扣掉左右各 8px 内边距只剩 104,溢出 6px(至少要 126)。档位表里 ≥126 的标签档只有这一档。
  { title: '状态', dataIndex: 'statusKey', width: COL.chain, render: (v: string, r: Bet) => <StatusTag status={lotteryBetStatusKey(v)} fallback={r.status} /> },
];
const SCROLL_X = COLUMNS.reduce((a, c) => a + (typeof c.width === 'number' ? c.width : 0), 0);

// 六合彩注单查询:独立页(原为「香港六合彩」页内的「注单查询」Tab,拆出)。按期号/玩法/状态筛选,可按注单号查。
export function LotteryBetsClient({ initialDraw = null, initialUser = null }: {
  initialDraw?: Draw | null;
  initialUser?: { id: string; username: string } | null;
}) {
  const [drawHits, setDrawHits] = useState<{ issues: Draw[]; total: number }>({ issues: [], total: 0 });
  // 选中的那一期单独记住:接着搜别的词时它可能不在结果里,下拉框就只剩一串 id。
  const [pickedDraw, setPickedDraw] = useState<Draw | null>(initialDraw);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [rows, setRows] = useState<Bet[]>([]);
  const [loading, setLoading] = useState(false);
  // 服务端分页(2026-09-18 战役「风控与审计整改」T03):原来一次拉下全部注单再在前端翻。
  const { state: page, setState: setPage } = useServerPage();
  // 玩家框的显示值与筛选值分开:报表带入的是 userId(显示用户名),运营手输的是用户名(接口精确匹配)。
  const [playerText, setPlayerText] = useState(initialUser?.username ?? '');
  const [f, setF] = useState<{ drawId?: string; play?: string; status?: string; roundNo?: string; userId?: string; username?: string }>(
    { drawId: initialDraw?.id, userId: initialUser?.id },
  );

  // 期号下拉**按期号服务端搜索**(T09)。原来的候选是期次列表那一份「最近 100 期」,
  // 更早的老注单根本选不到期号。空词给最新几期;打全期号的那一期一定在结果里。
  const searchDraws = useCallback(async (q: string) => {
    try {
      const j = await fetch(`/api/admin/lottery?${new URLSearchParams({ view: 'issues', q }).toString()}`).then((r) => r.json());
      if (j.ok) setDrawHits(j.data); else message.error(j.error ?? '加载期次失败');
    } catch { message.error('加载期次失败'); }
  }, []);
  useEffect(() => { void searchDraws(''); }, [searchDraws]);
  useEffect(() => () => { if (searchTimer.current) clearTimeout(searchTimer.current); }, []);
  const onSearchDraw = (v: string) => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => { void searchDraws(v.trim()); }, 300);
  };
  const drawOptions = [
    ...(pickedDraw && !drawHits.issues.some((d) => d.id === pickedDraw.id) ? [pickedDraw] : []),
    ...drawHits.issues,
  ].map((d) => ({ value: d.id, label: d.issue }));
  // 匹配的比列出来的多时,在下拉底部说一句 —— 不说的话,列出来的 20 期看起来就是「全部」。
  const moreDrawsHint = drawHits.total > drawHits.issues.length
    ? [{ value: '__more', disabled: true, label: `共 ${drawHits.total} 期匹配,只列最新 ${drawHits.issues.length} 期 —— 继续输入期号缩小范围` }]
    : [];

  // 页码**显式传入**,不给默认值(默认值会被 useCallback 记成首次渲染那一份)。
  const load = useCallback(async (pg: ServerPageState) => {
    setLoading(true);
    try {
      const qs = applyPageParams(new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]), pg).toString();
      const j = await fetch(`/api/admin/lottery/bets?${qs}`).then((r) => r.json());
      // 接口的几个早退分支(认不出的状态 / 查不到的注单号 / 查不到的玩家)只回 `{ items: [] }`,没有 total —— 按 0 读。
      if (j.ok) { setRows(j.data.items); setPage((s) => ({ ...s, total: j.data.total ?? 0 })); }
      else message.error(j.error ?? '加载注单失败');
    } catch { message.error('加载注单失败'); }
    finally { setLoading(false); }
  }, [f, setPage]);
  // 筛选条件一变(`f` 变 → `load` 变)就**回到第 1 页**,每页条数保留 —— 停在原页码上,新条件下那一页可能不存在。
  useEffect(() => {
    const next = { ...page, page: 1 };
    setPage(next);
    void load(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const hasFilter = !!(f.drawId || f.play || f.status || f.userId || f.username);

  return (
    <div>
      <AdminPageHeader
        title="六合彩注单"
        desc="按期号、玩家、玩法、状态查注单,或输入注单号直接定位那一次提交。"
      />
      <Card>
        <FilterBar onRefresh={() => load(page)} refreshing={loading}>
          {/* 按注单号查是**精确定位**,不是第四个筛选条件:回车才发请求,同一次提交的各注一起出来。
              号带不带横杠都行;号的一部分不认(PRD §3.1)。 */}
          <Input.Search allowClear placeholder="注单号(带不带横杠都行)" style={{ width: 320 }}
            onSearch={(v) => setF((x) => ({ ...x, roundNo: v.trim() || undefined }))} />
          <Select allowClear showSearch filterOption={false} placeholder="期号(可输入搜索)" style={{ width: 160 }}
            value={f.drawId}
            popupMatchSelectWidth={320} notFoundContent="没有这个期号"
            onSearch={onSearchDraw}
            onClear={() => { void searchDraws(''); }}
            onChange={(v: string | undefined, opt) => {
              setF((x) => ({ ...x, drawId: v }));
              setPickedDraw(v && opt && !Array.isArray(opt) ? { id: v, issue: String(opt.label) } : null);
            }}
            options={[...drawOptions, ...moreDrawsHint]} />
          <Input.Search allowClear placeholder="玩家账号(精确)" style={{ width: 180 }} value={playerText}
            onChange={(e) => setPlayerText(e.target.value)}
            onSearch={(v) => setF((x) => ({ ...x, userId: undefined, username: v.trim() || undefined }))} />
          <Select allowClear placeholder="玩法" style={{ width: 140 }} onChange={(v) => setF((x) => ({ ...x, play: v }))}
            options={PLAY_LIST.map((p) => ({ value: p, label: PLAY_BY_CODE.get(p)?.label ?? p }))} />
          <Select allowClear placeholder="状态" style={{ width: 130 }} onChange={(v) => setF((x) => ({ ...x, status: v }))}
            options={LOTTERY_BET_VIEW_KEYS.map((k) => ({ value: k, label: LOTTERY_BET_STATUS_LABEL[k] }))} />
        </FilterBar>
        <AdminTable ghost rowKey="id" dataSource={rows} loading={loading}
          pagination={serverPagination(page, (p, ps) => {
            const next = { ...page, page: p, pageSize: ps };
            setPage(next);
            void load(next);
          })}
          scroll={{ x: SCROLL_X }}
          locale={{ emptyText: <AdminEmpty text={f.roundNo
            ? '没有这个注单号的六合彩注单 —— 注单号是 16 位数字(带不带横杠都行),号的一部分查不到;游戏注单的号请到「游戏注单」页查'
            : hasFilter
              ? '没有匹配当前筛选的注单,试试放宽条件'
              : '还没有六合彩注单 —— 玩家在已开卖的期次下注后会出现在这里'} /> }}
          columns={COLUMNS} />
      </Card>
    </div>
  );
}
