'use client';
import { useEffect, useState } from 'react';
import {
  Tag, Table, Button, Input, InputNumber, DatePicker, Switch, Select, Space, message, Popconfirm, Descriptions, Divider, Typography,
} from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
// 年界的读写**只有这一对纯函数**(2026-09-12 T21 · Q-8):`yearBoundaryStartAt` 写、
// `yearBoundaryDay` 读,前端与服务层共用。别在这里自己 `toISOString()` —— 那是改之前的写法,
// 存的是运营浏览器本地时区解释出的瞬间(见下面输入框那一段的注释)。
import { PLAY_LIST, yearBoundaryStartAt, yearBoundaryDay, lotteryDayOf } from '@/lib/lotteryConfig';
import { PLAY_BY_CODE, ZODIAC_LABEL, WUXING_LABEL, ZODIAC_RING, WUXING_KEYS } from '@/lib/lotteryRules';
import { templateEditorLabels } from '@/lib/lotteryAdminView';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';
import { AdminEmpty } from '@/components/admin';
import type { ColumnsType } from 'antd/es/table';
import { COL, sumColumnWidths } from '@/lib/adminColumnWidths';
import type { Config, PlayConfig, YearMapping } from '../lottery/LotteryShared';
import { OddsEditor } from '../lottery/OddsEditor';

// 六合彩配置页的两个 Tab(2026-09-11 战役「六合彩修复」T14 从 `lottery/LotteryClient.tsx` 搬来)。
// 它们**只有配置页在用**,所以跟着配置页住;赔率编辑器与「期次管理」的本期赔率共用,留在 `../lottery/OddsEditor`。
// 只搬家,两个组件的内容与拆页前逐字相同。

const { Text } = Typography;

// 默认模板赔率(应用于之后新建的期次;不改已建期)。
export function OddsTab({ cfg, canManage, reload }: { cfg: Config | null; canManage: boolean; reload: () => void }) {
  if (!cfg) return null;
  const save = async (plays: Record<string, PlayConfig>) => {
    const j = await fetch('/api/admin/lottery', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ plays }) }).then((r) => r.json());
    // 调高赔率 / 调高或取消上限会被转成一张「放松管控」审批单(T13c)——
    // 那时这一页必须说清「哪几项在等谁批、批准前仍是旧值」并回读,否则运营看到「已保存」而值没变,
    // 他只会再点一次(而第二次会被「已有一张在等批」整次拒绝,更像系统坏了)。共用 `notifyTenantSave`。
    if (!j.ok) { notifyTenantSaveError(new Error(j.error), '保存失败'); return; }
    notifyTenantSave(j.data, '默认赔率模板已保存(仅影响之后新建的期次)', reload);
  };
  // 选项标签按**今天生效的那一年**(T08)。原来读配置顶层的 `wuxing` —— 那是建配置时的初值,
  // 跨春节之后五行分组就是旧年的。基准年(模板按哪一年写)仍是顶层的 `zodiacYear`,两者刻意不同。
  const labels = templateEditorLabels(cfg, new Date());
  const zl = (z: string) => ZODIAC_LABEL[z as keyof typeof ZODIAC_LABEL] ?? z;
  return (
    <>
      <Tag color="blue" style={{ marginBottom: 12 }}>默认赔率模板 — 建期时快照进该期;此处修改<b>不影响</b>已建期次。改单期赔率请到「期次管理」点「本期赔率」。</Tag>
      <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
        本模板按基准年<b>{zl(cfg.zodiacYear)}年</b>编写,建期时系统会按每期的生肖年自动对调本命肖那一档,不要手工改。
        选项里的号码按当前生效的{zl(labels.zodiacYear)}年显示。
      </Text>
      <OddsEditor plays={cfg.plays} canEdit={canManage} onSave={save} saveLabel="保存默认模板"
        zodiacNumbers={labels.zodiacNumbers} wuxing={labels.wuxing} />
    </>
  );
}

// ── 设置 ────────────────────────────────────────────────────
export function SettingsTab({ cfg, canManage, reload }: { cfg: Config | null; canManage: boolean; reload: () => void }) {
  const [local, setLocal] = useState<Config | null>(null);
  useEffect(() => { setLocal(cfg ? JSON.parse(JSON.stringify(cfg)) : null); }, [cfg]);
  if (!local) return null;
  const save = async () => {
    const plays = Object.fromEntries(Object.entries(local.plays).map(([p, c]) => [p, { enabled: c.enabled, odds: c.odds, minCents: c.minCents, maxCents: c.maxCents, maxOptionCents: c.maxOptionCents ?? 0 }]));
    const body = { enabled: local.enabled, plays, zodiacYear: local.zodiacYear, wuxing: local.wuxing, yearMappings: local.yearMappings ?? [], reviewersRequired: local.reviewersRequired, maxSelections: local.maxSelections };
    const j = await fetch('/api/admin/lottery', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    if (!j.ok) return notifyTenantSaveError(new Error(j.error), '保存失败');
    // 这一页同时保存总开关 / 审核人数 / 映射与每玩法限额 —— **只有放松的那几个限额路径转审批**,
    // 其余立即生效,所以这里也要走共用提示(它会说清「已生效 X;另有 Y 在等 N 人批」)。
    notifyTenantSave(j.data, '设置已保存', reload);
    // 审核人数凑不齐(T04):**保存照常成功**,接口另带一句提示。停留 10 秒 —— 这句话要读完,
    // 而人数没改之前每次保存都会再提示一次,做成不自动消失会在页面上越堆越多。
    for (const w of (j.data?.warnings ?? []) as string[]) message.warning(w, 10);
  };
  const setPlay = (p: string, patch: Partial<PlayConfig>) => setLocal((l) => l ? { ...l, plays: { ...l.plays, [p]: { ...l.plays[p], ...patch } } } : l);
  const parseNums = (s: string) => s.split(',').map((x) => parseInt(x.trim(), 10)).filter((n) => n >= 1 && n <= 49);
  const setYm = (i: number, patch: Partial<YearMapping>) => setLocal((l) => l ? { ...l, yearMappings: (l.yearMappings ?? []).map((m, j) => j === i ? { ...m, ...patch } : m) } : l);
  // 新增一条的默认年界 = **今天(按香港时间 UTC+8)**那一天的零点,经同一个写入函数。
  // 原来是 `dayjs().toISOString()`(运营此刻的瞬间)—— 落库的墙钟不是 00:00,折算成日历日时
  // 会随运营所在时区飘一天。
  const addYm = () => setLocal((l) => l ? { ...l, yearMappings: [...(l.yearMappings ?? []), { startAt: yearBoundaryStartAt(lotteryDayOf(new Date())), zodiacYear: l.zodiacYear, wuxing: { ...l.wuxing } }] } : l);

  const playLimitCols: ColumnsType<{ p: (typeof PLAY_LIST)[number] }> = [
    // 三个限额列的宽由表头定(表头比输入框长,admin-design「有的列由表头定宽」)。
    { title: '玩法', dataIndex: 'p', width: COL.tag, render: (p) => PLAY_BY_CODE.get(p)?.label ?? p },
    { title: '开放', width: COL.num, render: (_, r) => <Switch size="small" checked={local.plays[r.p]?.enabled} disabled={!canManage} onChange={(v) => setPlay(r.p, { enabled: v })} /> },
    { title: '单注最低($)', width: COL.money, render: (_, r) => <InputNumber min={0} value={(local.plays[r.p]?.minCents ?? 0) / 100} disabled={!canManage} onChange={(v) => setPlay(r.p, { minCents: Math.round((v ?? 0) * 100) })} /> },
    { title: '单注最高($,0=不限)', width: COL.money + 30, render: (_, r) => <InputNumber min={0} value={(local.plays[r.p]?.maxCents ?? 0) / 100} disabled={!canManage} onChange={(v) => setPlay(r.p, { maxCents: Math.round((v ?? 0) * 100) })} /> },
    { title: '单选项接单上限($,0=不限)', width: COL.money + 60, render: (_, r) => <InputNumber min={0} value={(local.plays[r.p]?.maxOptionCents ?? 0) / 100} disabled={!canManage} onChange={(v) => setPlay(r.p, { maxOptionCents: Math.round((v ?? 0) * 100) })} /> },
  ];

  return (
    <Space direction="vertical" style={{ width: '100%' }} size="large">
      <Descriptions bordered size="small" column={2} title="彩种">
        <Descriptions.Item label={<>启用彩种<br /><span style={{ fontWeight: 400, fontSize: 12, color: '#888' }}>关掉后玩家端整体看不到六合彩</span></>}><Switch checked={local.enabled} disabled={!canManage} onChange={(v) => setLocal({ ...local, enabled: v })} /></Descriptions.Item>
        <Descriptions.Item label="开奖审核所需人数"><InputNumber min={1} max={10} value={local.reviewersRequired} disabled={!canManage} onChange={(v) => setLocal({ ...local, reviewersRequired: v ?? 1 })} /></Descriptions.Item>
        <Descriptions.Item label="复式最多选项数"><InputNumber min={2} max={20} value={local.maxSelections} disabled={!canManage} onChange={(v) => setLocal({ ...local, maxSelections: v ?? 10 })} /></Descriptions.Item>
      </Descriptions>

      <div>
        <Divider orientation="left">每玩法开关与单注限额($)</Divider>
        <Table rowKey="p" size="small" pagination={false}
          dataSource={PLAY_LIST.map((p) => ({ p }))}
          scroll={{ x: sumColumnWidths(playLimitCols) }}
          columns={playLimitCols}  locale={{ emptyText: <AdminEmpty text="还没有玩法可配 —— 玩法清单由系统内置,出现此提示请联系技术" /> }}/>
      </div>

      <div>
        <Divider orientation="left">生肖 / 五行号码映射(按农历年 · 起始时间生效)</Divider>
        <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>
          每年一套:设「起始日期」(农历年边界,<b>按香港时间 UTC+8 的那一天</b>),系统按每期<b>开奖日期</b>自动匹配生效映射并快照进期次。
          生肖号码由「当年生肖」公式自动推导(号码1=当年生肖,逆时针递减);五行无公式,需逐年手工填(逗号分隔号码)。
          {'　'}当前生效生肖:{ZODIAC_LABEL[(local.effectiveZodiacYear ?? local.zodiacYear) as keyof typeof ZODIAC_LABEL] ?? '—'}。
        </Text>
        {(local.yearMappings ?? []).length === 0 && (
          <Text type="warning" style={{ display: 'block', marginBottom: 8 }}>尚未配置年份映射 —— <b>建期会被直接拒绝</b>,请至少新增当年一条。</Text>
        )}
        {(local.yearMappings ?? []).map((m, i) => (
          <div key={i} style={{ border: '1px solid #f0f0f0', borderRadius: 8, padding: 12, marginBottom: 12 }}>
            <Space wrap style={{ marginBottom: 8 }}>
              {/*
                年界**只选日期**(2026-09-12 T21 · Q-8 = A)。原来是 `showTime` + `d.toISOString()` ——
                落库的是**运营浏览器本地时区**解释出的瞬间:UTC+9 的机器上选「2027-02-07 00:00」
                会存成 `2027-02-06T15:00Z`,按 UTC+8 折日历日得 **02-06**,**年界差一天**,
                而整期的生肖、家野肖、本命肖赔率都挂在这一天上。
                现在读写各只有一个函数:显示走 `yearBoundaryDay`、落库走 `yearBoundaryStartAt`,
                两边都固定按 UTC+8 —— 运营坐在哪个时区不再影响年界是哪一天。
              */}
              <span>起始日期(香港时间 UTC+8)</span>
              <DatePicker disabled={!canManage} value={m.startAt ? dayjs(yearBoundaryDay(m)) : null}
                onChange={(d: Dayjs | null) => setYm(i, { startAt: d ? yearBoundaryStartAt(d.format('YYYY-MM-DD')) : '' })} />
              <span>当年生肖</span>
              <Select value={m.zodiacYear} disabled={!canManage} style={{ width: 100 }}
                options={ZODIAC_RING.map((z) => ({ value: z, label: ZODIAC_LABEL[z] }))}
                onChange={(v) => setYm(i, { zodiacYear: v })} />
              {canManage && <Popconfirm title="删除该年份映射?" onConfirm={() => setLocal((l) => l ? { ...l, yearMappings: (l.yearMappings ?? []).filter((_, j) => j !== i) } : l)}>
                <Button danger size="small">删除</Button>
              </Popconfirm>}
            </Space>
            {WUXING_KEYS.map((w) => (
              <div key={w} style={{ marginBottom: 6, display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ width: 40 }}>{WUXING_LABEL[w]}</span>
                <Input value={(m.wuxing[w] ?? []).join(',')} disabled={!canManage} style={{ maxWidth: 480 }}
                  onChange={(e) => setYm(i, { wuxing: { ...m.wuxing, [w]: parseNums(e.target.value) } })} />
              </div>
            ))}
          </div>
        ))}
        {canManage && <Button onClick={addYm} style={{ marginBottom: 8 }}>+ 新增年份映射</Button>}
      </div>

      {canManage && <Button type="primary" onClick={save}>保存设置</Button>}
    </Space>
  );
}
