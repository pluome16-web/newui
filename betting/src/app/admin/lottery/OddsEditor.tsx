'use client';
import { useEffect, useState } from 'react';
import { Button, InputNumber, Popconfirm, Radio, Space, Table, Typography } from 'antd';
import { PLAY_LIST } from '@/lib/lotteryConfig';
import {
  PLAY_BY_CODE, LIANGMIAN_LABEL, ZODIAC_LABEL, WUXING_LABEL, COLOR_LABEL, ZODIAC_RING,
  NUMBER_OPTIONS, LIANGMIAN_OPTIONS, TOUWEI_OPTIONS, BANBO_OPTIONS, WUXING_KEYS,
  LIANMA_ODDS_ITEMS, TIER_CN, formatOddsMilli,
} from '@/lib/lotteryRules';
import { AdminEmpty } from '@/components/admin';
import type { ColumnsType } from 'antd/es/table';
import { COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import type { PlayConfig } from './LotteryShared';

// 赔率编辑器:**期次管理的「本期赔率」与六合彩配置的「默认赔率模板」共用这一份**。
// (2026-09-11 战役「六合彩修复」T14 拆页)两个使用方从此住在两个目录里,编辑器单独成文件、
// 两边 import 同一份 —— 复制一份的话,赔率项清单以后改一次要改两处,必然漂移。

const { Text } = Typography;

const odds = formatOddsMilli;

// 赔率编辑器的玩法按钮:连肖+连尾合并为「连肖连尾」(内部 10 个子档切换)。
const EDITOR_PLAYS: { code: string; label: string }[] = [
  ...PLAY_LIST.filter((p) => p !== 'lianxiao' && p !== 'lianwei').map((p) => ({ code: p, label: PLAY_BY_CODE.get(p)?.label ?? p })),
  { code: 'lianxiaowei', label: '连肖连尾' },
];
const LIAN_TIERS: { kind: 'LX' | 'LW'; n: number; label: string }[] = [
  ...[1, 2, 3, 4, 5].map((n) => ({ kind: 'LX' as const, n, label: `${TIER_CN[n - 1]}肖` })),
  ...[1, 2, 3, 4, 5].map((n) => ({ kind: 'LW' as const, n, label: `${TIER_CN[n - 1]}尾` })),
];

// 规范顺序的赔率项清单(不依赖 JSON 键序——JSONB 存取会打乱键顺序)。
// item.play = 该项实际写入的玩法键(连肖连尾合并档下分别是 lianxiao/lianwei)。
function editorItems(
  play: string, pos: number, tier: { kind: 'LX' | 'LW'; n: number },
  zn?: Record<string, number[]>, wx?: Record<string, number[]>,
): { play: string; key: string; label: string }[] {
  const pad = (n: number) => String(n).padStart(2, '0');
  const fl: Record<string, string> = { BIG: '大', SMALL: '小', ODD: '单', EVEN: '双' };
  switch (play) {
    case 'tema': case 'zhengma':
      return NUMBER_OPTIONS.map((k) => ({ play, key: k, label: k }));
    case 'liangmian':
      return LIANGMIAN_OPTIONS.map((k) => ({ play, key: k, label: LIANGMIAN_LABEL[k] ?? k }));
    case 'texiao':
      return ZODIAC_RING.map((z) => ({ play, key: z, label: `${ZODIAC_LABEL[z]}(${(zn?.[z] ?? []).map(pad).join(' ')})` }));
    case 'touwei':
      return TOUWEI_OPTIONS.map((k) => ({ play, key: k, label: k.startsWith('H') ? `${k.slice(1)}头` : `${k.slice(1)}尾` }));
    case 'wuxing':
      return WUXING_KEYS.map((k) => ({ play, key: k, label: `${WUXING_LABEL[k]}(${(wx?.[k] ?? []).map(pad).join(' ')})` }));
    case 'sebo':
      return (['RED', 'BLUE', 'GREEN'] as const).map((k) => ({ play, key: k, label: COLOR_LABEL[k] }));
    case 'banbo':
      return BANBO_OPTIONS.map((k) => { const [c, f] = k.split('_'); return { play, key: k, label: `${COLOR_LABEL[c as keyof typeof COLOR_LABEL]}${fl[f]}` }; });
    case 'zhengmate':
      return NUMBER_OPTIONS.map((k) => ({ play, key: `P${pos}:${k}`, label: k }));
    case 'lianma':
      return LIANMA_ODDS_ITEMS.map((i) => ({ play, key: i.key, label: i.label }));
    case 'lianxiaowei':
      return tier.kind === 'LX'
        ? ZODIAC_RING.map((z) => ({ play: 'lianxiao', key: `LX${tier.n}:${z}`, label: `${ZODIAC_LABEL[z]}(${(zn?.[z] ?? []).map(pad).join(' ')})` }))
        : Array.from({ length: 10 }, (_, d) => ({ play: 'lianwei', key: `LW${tier.n}:${d}`, label: `${d} 尾` }));
    default:
      return [];
  }
}

// ── 赔率编辑器(默认模板 与 本期赔率 共用)────────────────────
// plays = 全部玩法的 { enabled, odds, minCents, maxCents };onSave 收到编辑后的完整 plays。
export function OddsEditor({ plays, canEdit, onSave, saveLabel = '保存赔率', onPublish, publishLabel, zodiacNumbers, wuxing }: {
  plays: Record<string, PlayConfig>; canEdit: boolean; onSave: (p: Record<string, PlayConfig>) => Promise<void>; saveLabel?: string;
  onPublish?: (p: Record<string, PlayConfig>) => Promise<void>; publishLabel?: string;
  zodiacNumbers?: Record<string, number[]>; wuxing?: Record<string, number[]>;
}) {
  const [local, setLocal] = useState<Record<string, PlayConfig>>(() => JSON.parse(JSON.stringify(plays)));
  const [play, setPlay] = useState('tema');
  const [pos, setPos] = useState(1); // 正码特位置(正一~正六)
  const [tierIdx, setTierIdx] = useState(0); // 连肖连尾子档
  const [bulk, setBulk] = useState<number>(0);
  const [saving, setSaving] = useState(false);
  useEffect(() => { setLocal(JSON.parse(JSON.stringify(plays))); }, [plays]);

  const items = editorItems(play, pos, LIAN_TIERS[tierIdx], zodiacNumbers, wuxing);
  const setOdd = (ip: string, k: string, v: number) => setLocal((l) => ({ ...l, [ip]: { ...l[ip], odds: { ...l[ip].odds, [k]: v } } }));
  const fillAll = () => setLocal((l) => {
    const next = { ...l };
    for (const it of items) next[it.play] = { ...next[it.play], odds: { ...next[it.play].odds, [it.key]: bulk } };
    return next;
  });
  const save = async () => { setSaving(true); try { await onSave(local); } finally { setSaving(false); } };
  const publish = async () => { setSaving(true); try { await onPublish!(local); } finally { setSaving(false); } };

  const oddsCols: ColumnsType<(typeof items)[number]> = [
    { title: '选项', width: COL_NAME, ellipsis: true, render: (_, r) => r.label },
    { title: '赔率(倍)', width: 120, render: (_, r) => <Text className="font-mono">{odds(local[r.play]?.odds[r.key] ?? 0)}</Text> },
    {
      title: '赔率毫值(×1000)', width: 180, render: (_, r) => (
        <InputNumber value={local[r.play]?.odds[r.key]} min={0} disabled={!canEdit}
          onChange={(v) => setOdd(r.play, r.key, v ?? 0)} style={{ width: 140 }} />
      ),
    },
  ];

  return (
    <>
      {/* 玩法切换按钮组(连肖+连尾合并为一个) */}
      <Radio.Group value={play} onChange={(e) => setPlay(e.target.value)} buttonStyle="solid"
        style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {EDITOR_PLAYS.map((p) => (
          <Radio.Button key={p.code} value={p.code} style={{ borderRadius: 6 }}>{p.label}</Radio.Button>
        ))}
      </Radio.Group>
      {play === 'zhengmate' && (
        <Radio.Group value={pos} onChange={(e) => setPos(e.target.value)} style={{ marginBottom: 12 }}>
          {[1, 2, 3, 4, 5, 6].map((p) => <Radio.Button key={p} value={p}>正{'一二三四五六'[p - 1]}特</Radio.Button>)}
        </Radio.Group>
      )}
      {play === 'lianxiaowei' && (
        <Radio.Group value={tierIdx} onChange={(e) => setTierIdx(e.target.value)} style={{ marginBottom: 12 }}>
          {LIAN_TIERS.map((t, i) => <Radio.Button key={t.label} value={i}>{t.label}</Radio.Button>)}
        </Radio.Group>
      )}
      <Space style={{ marginBottom: 12 }} wrap>
        <span>批量填充(毫,×1000):</span>
        <InputNumber value={bulk} min={0} onChange={(v) => setBulk(v ?? 0)} />
        <Button onClick={fillAll} disabled={!canEdit}>应用到当前列表</Button>
        {canEdit && <Button loading={saving} onClick={save}>{saveLabel}</Button>}
        {canEdit && onPublish && (
          <Popconfirm title="确认本期赔率并开盘?开盘后玩家即可投注(若已有在售期次,本期将排队等候)。" onConfirm={publish}>
            <Button type="primary" loading={saving}>{publishLabel ?? '确认赔率并开盘'}</Button>
          </Popconfirm>
        )}
      </Space>
      <Table rowKey={(r) => `${r.play}:${r.key}`} size="small" pagination={{ pageSize: 50, hideOnSinglePage: true }}
        dataSource={items}
        scroll={{ x: sumColumnWidths(oddsCols), y: 380 }}
        columns={oddsCols}  locale={{ emptyText: <AdminEmpty text="这个玩法下没有可配置的投注项" /> }}/>
    </>
  );
}
