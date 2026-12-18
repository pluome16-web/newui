'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Card, Input, Select, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AdminEmpty, AdminTable, FilterBar, fmtUsd, usdCell, useAdminTime,
  useServerPage, serverPagination, applyPageParams, type ServerPageState,
} from '@/components/admin';
import { COL, COL_NAME, COL_TEXT } from '@/lib/adminColumnWidths';
import { roundNoText } from '@/lib/adminRoundSpec';

const { Text } = Typography;

export type Round = {
  id: string; roundNo: string | null; createdAt: string; username: string; game: string; gameName: string;
  betAmount: string; payoutAmount: string; params: unknown; result: unknown;
};

const MONO = { fontFamily: 'ui-monospace, Menlo, monospace' } as const;
const TIER_NAME: Record<string, string> = { silver: '白银', gold: '黄金', star: '星耀' };
const SIDE_NAME: Record<string, string> = { even: '双', odd: '单' };

/** 下注内容:转盘「黄金 × 10 抽」/ 猜单双「押双」。 */
/** 局的 JSON 列收窄成对象(形状由服务端的 `.strict()` 字典保证,这里只做展示)。 */
function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function betText(r: Round): string {
  const p = obj(r.params);
  if (r.game === 'luckywheel') return `${TIER_NAME[String(p.tier)] ?? String(p.tier)} × ${String(p.times)} 抽`;
  return `押${SIDE_NAME[String(p.side)] ?? String(p.side)}`;
}

/** 结果摘要:转盘「10 抽 · 最高一抽 $58.88」/ 猜单双「3 + 5 = 8 双 · 中」。 */
function resultText(r: Round): string {
  const res = obj(r.result);
  if (r.game === 'luckywheel') {
    const draws = Array.isArray(res.draws) ? (res.draws as Array<{ prizeCents: string }>) : [];
    const top = draws.reduce((m, d) => (BigInt(d.prizeCents) > m ? BigInt(d.prizeCents) : m), 0n);
    return draws.length > 1 ? `${draws.length} 抽 · 最高一抽 ${fmtUsd(top)}` : `抽中 ${fmtUsd(top)}`;
  }
  const dice = Array.isArray(res.dice) ? (res.dice as number[]) : [];
  return `${dice.join(' + ')} = ${String(res.sum)} ${SIDE_NAME[String(res.parity)] ?? ''} · ${res.win ? '中' : '未中'}`;
}

// 逐局列表:服务端分页(局表按注累积,运营要够得着全部,不截断)。首屏由 page.tsx 直出,挂载时不再拉一次。
export function MinigameRoundsTable({ games, initial }: { games: Array<{ code: string; name: string }>; initial: { total: number; items: Round[] } }) {
  const t = useAdminTime();
  const [rows, setRows] = useState<Round[]>(initial.items);
  const [loading, setLoading] = useState(false);
  const { state: page, setState: setPage } = useServerPage({ total: initial.total });
  const [f, setF] = useState<{ game?: string; q?: string }>({});

  // 页码**显式传入**,不给默认值(默认值会被 useCallback 记成首次渲染那一份)。
  const load = useCallback(async (pg: ServerPageState) => {
    setLoading(true);
    try {
      const qs = applyPageParams(new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]), pg).toString();
      const j = await fetch(`/api/admin/minigames/rounds?${qs}`).then((r) => r.json());
      if (j.ok) { setRows(j.data.items); setPage((s) => ({ ...s, total: j.data.total ?? 0 })); }
      else message.error(j.error ?? '加载失败');
    } catch { message.error('加载失败'); }
    finally { setLoading(false); }
  }, [f, setPage]);
  // 筛选条件一变就回到第 1 页(每页条数保留);首屏已直出,第一次不拉。
  const seeded = useRef(true);
  useEffect(() => {
    if (seeded.current) { seeded.current = false; return; }
    const next = { ...page, page: 1 };
    setPage(next);
    void load(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const columns: ColumnsType<Round> = [
    {
      title: '注单号', dataIndex: 'roundNo', width: COL.shortId,
      render: (no: string | null) => <Text copyable={no ? { text: roundNoText(no) } : false} style={{ ...MONO, fontSize: 12 }}>{roundNoText(no)}</Text>,
    },
    { title: '时间', dataIndex: 'createdAt', width: COL.datetime, render: (v: string) => t.cell(v) },
    { title: '玩家', dataIndex: 'username', width: COL_NAME, ellipsis: true },
    { title: '游戏', dataIndex: 'gameName', width: COL.tag },
    { title: '下注内容', key: 'bet', width: COL.tag, render: (_: unknown, r: Round) => betText(r) },
    { title: '注额', dataIndex: 'betAmount', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '派彩', dataIndex: 'payoutAmount', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
    { title: '结果', key: 'result', width: COL_TEXT, ellipsis: true, render: (_: unknown, r: Round) => resultText(r) },
  ];
  const scrollX = columns.reduce((a, c) => a + (typeof c.width === 'number' ? c.width : 0), 0);

  return (
    <Card title="逐局记录">
      <FilterBar onRefresh={() => load(page)} refreshing={loading}>
        <Select allowClear placeholder="全部游戏" style={{ width: 130 }} value={f.game}
          options={games.map((g) => ({ label: g.name, value: g.code }))}
          onChange={(v: string | undefined) => setF((x) => ({ ...x, game: v }))} />
        {/* 按注单号查要完整 16 位;不是注单号的当作玩家账号(精确)。回车才发请求。 */}
        <Input.Search allowClear placeholder="玩家账号或注单号" style={{ width: 320 }}
          onSearch={(v) => setF((x) => ({ ...x, q: v.trim() || undefined }))} />
      </FilterBar>
      <AdminTable<Round> ghost rowKey="id" columns={columns} dataSource={rows} loading={loading}
        scroll={{ x: scrollX }}
        pagination={serverPagination(page, (p, ps) => { const next = { ...page, page: p, pageSize: ps }; setPage(next); void load(next); })}
        locale={{ emptyText: <AdminEmpty text="没有符合条件的小游戏局。按注单号查要输入完整的 16 位号码;按玩家查要输入完整账号。" /> }} />
    </Card>
  );
}
