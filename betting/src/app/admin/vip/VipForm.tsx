'use client';
import { AdminEmpty } from '@/components/admin';
import { useEffect, useState } from 'react';
import { App, Button, Card, Divider, Input, InputNumber, Popconfirm, Select, Switch, Table, Tooltip, Typography } from 'antd';
import { PlusOutlined, QuestionCircleOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { DEFAULT_VIP_TIERS } from '@/lib/vipConfig';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';

const { Paragraph, Text } = Typography;

// 后台 VIP 配置编辑器(config.vip):开关 / 等级表 / 礼金打码 / 结算日 / 周·月礼金开关。金额以美元编辑、存分。
// 等级表由后端 zod 强校验(F1:名称非空、金额非负整数)。游戏经验/返水/打码贡献配置已抽到
// 独立页「游戏返水规则」(config.gamePlane)。
//
// ⚠️ **同一张等级表里 0 有两种含义**(2026-09-05 双门槛):周/月礼金的经验门槛 / 充值门槛
// 0 = **这条不启用**(`vipStipendSpec.stipendGate`)。每一列表头各带 tooltip 写死,缺一个必出事 ——
// 运营按「不限」的直觉把门槛配成 0,结果是该档礼金一分不发且零报错。
// 经验门槛列还要与「XP门槛」列分开:前者是**本周期新得**的经验,后者是**终身累计**、用来升级,同单位不同含义。
//
// ── 2026-09-07(战役 T04,PRD D-10):「日返上限」那一列已从这张表**摘掉** ─────────
// 它按 VIP 等级配,而返水规则页本来就有等级这根轴;**存储也一起搬**到
// `config.rebate.dailyCapByLevel` —— 留在 `vip.tiers` 数组里的话,返水页每次保存都要
// 整包提交 `tiers`,而接口对数组**不浅合并**,会把这一页刚改的等级表整个打回去。
//
// ⚠️ **摘的是那一列,不是那一格数据。** `dailyCap` 仍然在 `TierRow` 里读进来、
//    保存时原样写回去(下面 `save()` 的 `dailyRebateCapCents`)。理由是硬的:
//    接口对 `vip` 是浅合并、而 `tiers` 是**整块替换**,所以这个表单一旦少带这一格,
//    运营在这一页改一下周礼金并保存,`vip.tiers[].dailyRebateCapCents` 就被静默清空 ——
//    而那正是**物化脚本(战役 T06)唯一的取值源**(PRD §3.8 3b),清空了物化就复制不出
//    任何东西,而 PRD §7 的硬闸要求日封顶差异为零才许切换。页面不报错,只有物化那天才发现。
//    这与 T05「摘编辑面、不摘数据」是同一条,`test/rebateVenueSpec.test.ts` 钉住。

const c2d = (c: number | bigint) => Number(c) / 100;
const d2c = (d: number) => Math.round(Number(d) * 100);
const REWARD_KINDS: { key: 'levelUp' | 'weekly' | 'monthly' | 'birthday'; label: string }[] = [
  { key: 'levelUp', label: '升级礼金' }, { key: 'weekly', label: '周礼金' }, { key: 'monthly', label: '月礼金' }, { key: 'birthday', label: '生日礼金' },
];

interface TierRow {
  key: string; name: string; xp: number; levelUp: number; weekly: number; monthly: number; birthday: number;
  weeklyXp: number; weeklyDep: number; monthlyXp: number; monthlyDep: number; dailyCap: number;
}
type Rewards = Record<'levelUp' | 'weekly' | 'monthly' | 'birthday', { wagerX: number; expiryDays: number }>;

let seq = 0;
const nextKey = () => `t-${seq++}`;
const defaultTiers = (): TierRow[] => DEFAULT_VIP_TIERS.map((t) => ({
  key: nextKey(), name: t.name, xp: c2d(t.xpThresholdCents), levelUp: c2d(t.levelUpCents), weekly: c2d(t.weeklyCents),
  monthly: c2d(t.monthlyCents), birthday: c2d(t.birthdayCents),
  weeklyXp: c2d(t.weeklyXpThresholdCents), weeklyDep: c2d(t.weeklyDepositCents),
  monthlyXp: c2d(t.monthlyXpThresholdCents), monthlyDep: c2d(t.monthlyDepositCents),
  dailyCap: c2d(t.dailyRebateCapCents),
}));
const defaultRewards = (): Rewards => ({
  levelUp: { wagerX: 1, expiryDays: 30 }, weekly: { wagerX: 1, expiryDays: 30 }, monthly: { wagerX: 1, expiryDays: 30 }, birthday: { wagerX: 1, expiryDays: 30 },
});

export function VipForm() {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [tiers, setTiers] = useState<TierRow[]>([]);
  const [rewards, setRewards] = useState<Rewards>(defaultRewards());
  const [weeklyDay, setWeeklyDay] = useState(1);
  const [monthlyDay, setMonthlyDay] = useState(1);
  const [bdayDays, setBdayDays] = useState(30);
  // 周/月礼金开关(2026-09-05):未配 = 开。关闭 = 结算日不发、不通知,关闭期间的周期开回来也不补。
  const [weeklyOn, setWeeklyOn] = useState(true);
  const [monthlyOn, setMonthlyOn] = useState(true);

  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const res = await fetch('/api/admin/tenant');
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        const cfg = json.data?.config ?? {};
        const vip = cfg.vip ?? {};
        setEnabled(!!vip.enabled);
        const t = Array.isArray(vip.tiers) && vip.tiers.length ? vip.tiers : null;
        // 旧键 weeklyActiveCents / monthlyActiveCents 已作废(不读);新键缺失按 0 读 —— 与 getVipTiers 同一处理。
        setTiers(t ? t.map((r: Record<string, number>) => ({
          key: nextKey(), name: String((r as { name?: string }).name ?? ''), xp: c2d(r.xpThresholdCents), levelUp: c2d(r.levelUpCents),
          weekly: c2d(r.weeklyCents), monthly: c2d(r.monthlyCents), birthday: c2d(r.birthdayCents),
          weeklyXp: c2d(r.weeklyXpThresholdCents ?? 0), weeklyDep: c2d(r.weeklyDepositCents ?? 0),
          monthlyXp: c2d(r.monthlyXpThresholdCents ?? 0), monthlyDep: c2d(r.monthlyDepositCents ?? 0),
          dailyCap: c2d(r.dailyRebateCapCents),
        })) : defaultTiers());
        const rw = defaultRewards();
        for (const k of REWARD_KINDS) if (vip.rewards?.[k.key]) rw[k.key] = { wagerX: Number(vip.rewards[k.key].wagerX ?? 1), expiryDays: Number(vip.rewards[k.key].expiryDays ?? 30) };
        setRewards(rw);
        setWeeklyDay(Number(vip.weeklyStipendDay ?? 1));
        setMonthlyDay(Number(vip.monthlyStipendDay ?? 1));
        setBdayDays(Number(vip.birthdayMinSetDays ?? 30));
        setWeeklyOn(typeof vip.weeklyEnabled === 'boolean' ? vip.weeklyEnabled : true);
        setMonthlyOn(typeof vip.monthlyEnabled === 'boolean' ? vip.monthlyEnabled : true);
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
        setTiers(defaultTiers());
      } finally { setLoading(false); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setTier = (key: string, patch: Partial<TierRow>) => setTiers((p) => p.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const setReward = (k: keyof Rewards, patch: Partial<Rewards[keyof Rewards]>) => setRewards((p) => ({ ...p, [k]: { ...p[k], ...patch } }));

  async function save() {
    setSaving(true);
    try {
      for (const [i, r] of tiers.entries()) if (!r.name.trim()) throw new Error(`第 ${i + 1} 档名称不能为空`);
      const vip = {
        enabled,
        tiers: tiers.map((r) => ({
          name: r.name.trim(), xpThresholdCents: d2c(r.xp), levelUpCents: d2c(r.levelUp), weeklyCents: d2c(r.weekly),
          monthlyCents: d2c(r.monthly), birthdayCents: d2c(r.birthday),
          weeklyXpThresholdCents: d2c(r.weeklyXp), weeklyDepositCents: d2c(r.weeklyDep),
          monthlyXpThresholdCents: d2c(r.monthlyXp), monthlyDepositCents: d2c(r.monthlyDep),
          dailyRebateCapCents: d2c(r.dailyCap),
        })),
        rewards,
        weeklyStipendDay: weeklyDay, monthlyStipendDay: monthlyDay, birthdayMinSetDays: bdayDays,
        weeklyEnabled: weeklyOn, monthlyEnabled: monthlyOn,
      };
      const res = await fetch('/api/admin/tenant', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ vip }) });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // 这一页今天提交的键都不在资金闸登记表里,所以不会转审批 —— 仍然走共用提示:
      // 判据是「调了那个保存接口」,不是「我觉得这一页不会命中」(登记表加一项就会命中)。
      notifyTenantSave(json.data, '已保存', () => window.location.reload());
    } catch (e) { notifyTenantSaveError(e); }
    finally { setSaving(false); }
  }

  // 最终等级号 = 按 XP 门槛升序的排名(getVipTiers 读时正是这样重排+重编号)。展示它,让「游戏
  // 返水规则」页的返水矩阵与这里的等级对齐,避免插入中间档后矩阵错位(复核 F1)。
  const levelByKey = (() => {
    const m = new Map<string, number>();
    [...tiers].sort((a, b) => a.xp - b.xp).forEach((t, i) => m.set(t.key, i));
    return m;
  })();

  const cell = (row: TierRow, key: keyof TierRow, w: number, prefix?: string) => (
    <InputNumber min={0} step={1} value={row[key] as number} onChange={(v) => setTier(row.key, { [key]: Number(v ?? 0) })} style={{ width: w }} prefix={prefix} />
  );
  /** 金额格:美元,带 `$`。 */
  const money = (row: TierRow, key: keyof TierRow, w = 96) => cell(row, key, w, '$');
  /**
   * 经验格:**不带 `$`** —— 经验是「加权打码额折算出来的点数」,不是钱
   * (2026-09-06 PO 实机指出这三列挂着美元号)。玩家端那一侧也是裸数字(`xpDisplay`),
   * 带上 `$` 会让运营把它当成一个美元额度去配,而它和美元只是恰好同一个刻度。
   * 三列各自的含义仍不一样:XP门槛是**终身累计**(用来升级),周/月经验门槛是**本周期新得**。
   */
  const expv = (row: TierRow, key: keyof TierRow, w = 110) => cell(row, key, w);
  // 表头 + 问号 tooltip。**三种 0 的含义各写各的**(见文件头):同一张表两种 0,缺一个必出事。
  const head = (title: string, tip: string) => (
    <Tooltip title={tip}><span>{title} <QuestionCircleOutlined style={{ opacity: 0.6 }} /></span></Tooltip>
  );
  const TIP_XP = 'XP 门槛:终身累计经验达到此值即升到这一档(只升不降)。与右侧「经验门槛」不是一回事。';
  const TIP_GATE_XP = '本周期新得的经验(不是终身累计)达到此值即发该礼金;0 = 这条不启用。与「充值门槛」满足任一即发。';
  const TIP_GATE_DEP = '本周期到账充值(按到账时间归期,人工调额不算)达到此值即发该礼金;0 = 这条不启用。与「经验门槛」满足任一即发;两条都 0 = 该档不发。';
  // 列宽一律走档位(`adminColumnWidths`),`scroll.x` = 各列宽之和(admin-design)。
  const W = { lvl: COL.num, name: COL_NAME, money: COL.money, ops: COL.ops(1) } as const;
  const cols: ColumnsType<TierRow> = [
    { title: '等级', key: 'lvl', fixed: 'left', width: W.lvl, render: (_, r) => <b style={{ color: '#1677ff' }}>VIP{levelByKey.get(r.key) ?? 0}</b> },
    { title: '名称', dataIndex: 'name', fixed: 'left', width: W.name, render: (_, r) => <Input value={r.name} onChange={(e) => setTier(r.key, { name: e.target.value })} /> },
    { title: head('XP门槛', TIP_XP), dataIndex: 'xp', width: W.money, render: (_, r) => expv(r, 'xp') },
    { title: '升级礼金', dataIndex: 'levelUp', width: W.money, render: (_, r) => money(r, 'levelUp') },
    { title: '周礼金', dataIndex: 'weekly', width: W.money, render: (_, r) => money(r, 'weekly') },
    { title: head('周经验门槛', TIP_GATE_XP), dataIndex: 'weeklyXp', width: W.money, render: (_, r) => expv(r, 'weeklyXp') },
    { title: head('周充值门槛', TIP_GATE_DEP), dataIndex: 'weeklyDep', width: W.money, render: (_, r) => money(r, 'weeklyDep', 110) },
    { title: '月礼金', dataIndex: 'monthly', width: W.money, render: (_, r) => money(r, 'monthly') },
    { title: head('月经验门槛', TIP_GATE_XP), dataIndex: 'monthlyXp', width: W.money, render: (_, r) => expv(r, 'monthlyXp') },
    { title: head('月充值门槛', TIP_GATE_DEP), dataIndex: 'monthlyDep', width: W.money, render: (_, r) => money(r, 'monthlyDep', 110) },
    { title: '生日礼金', dataIndex: 'birthday', width: W.money, render: (_, r) => money(r, 'birthday') },
    // 「日返上限」那一列 2026-09-07 摘走(PRD D-10),编辑入口在「游戏管理 · 返水规则」页页脚。
    // 数据仍在 `TierRow.dailyCap` 里透传,见文件头那条 ⚠️。
    { title: '操作', key: 'x', fixed: 'right', width: W.ops, render: (_, r) => (
      <Popconfirm title="删除该档?" onConfirm={() => setTiers((p) => p.filter((x) => x.key !== r.key))} okText="删除" cancelText="取消"><Button danger type="link" size="small">删除</Button></Popconfirm>
    ) },
  ];
  // 金额列现在是 9 个(摘掉日返上限那一列之后)。`scroll.x` 必须**恰好等于列宽之和**:
  // 比和大会让 `fixed:'right'` 的操作列盖住左邻列,比可用宽大会挂无谓横滚条。
  const scrollX = W.lvl + W.name + W.money * 9 + W.ops;

  return (
    <Card loading={loading}>
      {/* 标题与说明由外层页头承担(page.tsx 的 PageTitle → AdminPageHeader);
          这里只留总开关 —— 2026-07-31 查出本页顶着两个「VIP 会员体系」标题,
          与用户验收指出的「双行说明」同类。 */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <Switch checked={enabled} onChange={setEnabled} checkedChildren="已开启" unCheckedChildren="已关闭" />
        {/* PRD D-1:返水有自己的开关了,这个总开关**不再连带停返水**。
            不写这一句的话,运营关掉 VIP 会以为返水也跟着停了 —— 而钱照发。 */}
        <Paragraph type="secondary" style={{ margin: 0 }}>
          关闭后玩家端整体隐藏,经验冻结不累计。<b>不再连带停返水</b> —— 返水有自己的开关,在「游戏管理 · 返水规则」页;
          VIP 关闭期间返水照常计提,按玩家当前(已冻结的)等级取那一列的费率。
        </Paragraph>
      </div>

      <Divider orientation="left">等级表</Divider>
      <Paragraph type="secondary">保留一档 XP 门槛为 0 的入门档。金额单位美元;<b>「等级」列按 XP 门槛升序自动编号</b>,「返水规则」页的返水矩阵与日返上限按此等级号对应(改门槛/插档后等级号会即时刷新)。</Paragraph>
      <Table<TierRow> rowKey="key" columns={cols} dataSource={tiers} pagination={false} size="small" scroll={{ x: scrollX }}
        locale={{ emptyText: <AdminEmpty text="还没有 VIP 等级。至少保留一档 XP 门槛为 0 的入门档,否则玩家无法进入 VIP 体系。" /> }} />
      <Paragraph type="secondary" style={{ marginTop: 8 }}>
        <b>周/月礼金门槛</b>:本周期<b>经验</b>或<b>到账充值</b>满足任一门槛即发,<b>门槛 0 = 这条不启用</b>(两条都 0 = 该档不发)。经验门槛看的是本周期新得的经验,不是升级用的终身累计 XP。<br />
        {/* 只读指路,**不是第二个入口** —— 同一个设置不许两个页面都能改。 */}
        找<b>日返上限</b>?2026-09-07 起它和返水费率在同一张表上,去「游戏管理 · 返水规则」页的页脚配,按等级一格一个数。
      </Paragraph>
      <Button type="dashed" icon={<PlusOutlined />} style={{ marginTop: 12 }}
        onClick={() => setTiers((p) => [...p, { key: nextKey(), name: '', xp: 0, levelUp: 0, weekly: 0, monthly: 0, birthday: 0, weeklyXp: 0, weeklyDep: 0, monthlyXp: 0, monthlyDep: 0, dailyCap: 0 }])}>添加一档</Button>

      <Divider orientation="left">礼金打码</Divider>
      <Paragraph type="secondary">倍数 0 = 免打码直入余额;≥1 = 建锁定奖金(需 打码额 = 金额 × 倍数)。</Paragraph>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(220px,1fr))', gap: 12 }}>
        {REWARD_KINDS.map((k) => (
          <Card key={k.key} size="small" title={k.label}>
            <div style={{ display: 'flex', gap: 8 }}>
              <div><Text type="secondary">打码倍数</Text><InputNumber min={0} max={100} value={rewards[k.key].wagerX} onChange={(v) => setReward(k.key, { wagerX: Number(v ?? 0) })} style={{ width: '100%' }} addonAfter="×" /></div>
              <div><Text type="secondary">过期天数</Text><InputNumber min={1} max={3650} value={rewards[k.key].expiryDays} onChange={(v) => setReward(k.key, { expiryDays: Number(v ?? 30) })} style={{ width: '100%' }} /></div>
            </div>
          </Card>
        ))}
      </div>

      <Divider orientation="left">结算配置</Divider>
      <Paragraph type="secondary">周/月礼金可分别暂停:暂停后结算日不发、不通知;<b>暂停期间的周期恢复后也不补发</b>,从下一个周期起算。</Paragraph>
      {/* 只读指路,**不是第二个入口** —— 同一个设置不许两个页面都能改:改一处之后
          另一处保存时会拿它加载时的旧值盖回来,而两边界面看起来都正常。 */}
      <Paragraph type="secondary">找<b>返水最低领取金额</b>?它没有会员维度(不分等级),2026-09-07 起在「游戏管理 · 返水规则」页。</Paragraph>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <div><Text type="secondary">周礼金</Text><br /><Switch checked={weeklyOn} onChange={setWeeklyOn} checkedChildren="发放中" unCheckedChildren="已暂停" /></div>
        <div><Text type="secondary">周礼金结算日</Text><br /><Select value={weeklyDay} onChange={setWeeklyDay} style={{ width: 120 }} options={['一', '二', '三', '四', '五', '六', '日'].map((d, i) => ({ value: i + 1, label: `周${d}` }))} /></div>
        <div><Text type="secondary">月礼金</Text><br /><Switch checked={monthlyOn} onChange={setMonthlyOn} checkedChildren="发放中" unCheckedChildren="已暂停" /></div>
        <div><Text type="secondary">月礼金结算日</Text><br /><InputNumber min={1} max={28} value={monthlyDay} onChange={(v) => setMonthlyDay(Number(v ?? 1))} addonBefore="每月" addonAfter="日" /></div>
        <div><Text type="secondary">生日资格天数</Text><br /><InputNumber min={0} max={3650} value={bdayDays} onChange={(v) => setBdayDays(Number(v ?? 30))} addonAfter="天前设置" /></div>
      </div>

      <Divider />
      <Button type="primary" loading={saving} onClick={save}>保存 VIP 配置</Button>
    </Card>
  );
}
