'use client';
import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Alert, App, Button, Card, InputNumber, Modal, Segmented, Select, Space, Switch, Table, Tag, Typography } from 'antd';
import { ExclamationCircleFilled, PlusOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { useAdminTime } from '@/components/admin/adminTime';
import { AdminEmpty } from '@/components/admin';
import {
  MAX_REFERRAL_LEVELS, anyRate, pctToPerWan, perWanToPct, referralRateConfigFrom, referralRateSumFor, type ReferralRateConfig,
} from '@/lib/referralDailySpec';
import { rebateOverMargin, marginOverText, type SavedVenueMarginInput } from '@/lib/venueMarginSpec';

const { Text, Paragraph } = Typography;
// 默认值**只引用 referralConfig 那一份**(返佣盘点 #12):原来这里另抄了 $1 / 1 倍 / 30 天,
// 靠注释「必须与 xx 一致」维持 —— 改默认值时漏改一处,表单预填与实际发放口径就分家了。
import {
  DEFAULT_REFERRAL_MIN_CLAIM_CENTS, DEFAULT_MILESTONE_WAGERING, DEFAULT_MILESTONE_EXPIRY_DAYS,
} from '@/lib/referralConfig';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';

export interface ReferralSettingsInitial {
  loyalty: Record<string, unknown>;
  /** 新规则起算时刻(ISO);null = 还没起算。 */
  since: string | null;
  categories: { key: string; label: string }[];
  venues: { key: string; name: string; categoryKey: string; categoryLabel: string; enabled: boolean; margin: SavedVenueMarginInput }[];
  /** 返水排除名单里有几款游戏(推广沿用这份名单,PO 2026-09-17 选 1A)。 */
  excludedGames: number;
}

/** 表单里的一行比例:每级填百分比(两位小数,与返水规则页同一个填法),null = 没填。存储换算走纯层。 */
type RateRow = (number | null)[];

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
/** 分 → 美元(两位小数)。 */
const toUsd = (cents: number) => cents / 100;
/** 表单里的美元 → 分。 */
const toCents = (usd: number | null | undefined) => Math.round((usd ?? 0) * 100);

function rowsFrom(raw: unknown, levels: number): Record<string, RateRow> {
  const out: Record<string, RateRow> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(v)) continue;
    out[k] = Array.from({ length: levels }, (_, i) => (typeof v[i] === 'number' ? perWanToPct(v[i]) : null));
  }
  return out;
}

/** 改级数时把每行补齐 / 截短到新级数 —— 服务端要求长度正好等于级数(PRD §3.1)。 */
const resize = (rows: Record<string, RateRow>, levels: number) => Object.fromEntries(
  Object.entries(rows).map(([k, r]) => [k, Array.from({ length: levels }, (_, i) => r[i] ?? null)]),
);

const LEVEL_NAMES = ['一级', '二级', '三级'];

// 推广返佣设置。读写 tenant.config.loyalty(PRD 2026-09-17-referral-turnover-commission §3.1 / §3.7)。
export function ReferralSettingsForm({ initial }: { initial: ReferralSettingsInitial }) {
  const { message } = App.useApp();
  const router = useRouter();
  const T = useAdminTime();
  const l = initial.loyalty;
  const initLevels = num(l.referralRateLevels, 1);

  const [enabled, setEnabled] = useState(l.referralEnabled !== false);
  const [levels, setLevels] = useState<number>(initLevels >= 1 && initLevels <= MAX_REFERRAL_LEVELS ? initLevels : 1);
  const [byCategory, setByCategory] = useState<Record<string, RateRow>>(() => rowsFrom(l.referralRateByCategory, initLevels));
  const [byVenue, setByVenue] = useState<Record<string, RateRow>>(() => rowsFrom(l.referralRateByVenue, initLevels));
  const [minDepositUsd, setMinDepositUsd] = useState<number | null>(typeof l.referralMinDepositCents === 'number' ? toUsd(l.referralMinDepositCents) : null);
  const [minTurnoverUsd, setMinTurnoverUsd] = useState<number | null>(typeof l.referralMinTurnoverCents === 'number' ? toUsd(l.referralMinTurnoverCents) : null);
  const [minClaimUsd, setMinClaimUsd] = useState<number>(toUsd(num(l.referralMinClaimCents, DEFAULT_REFERRAL_MIN_CLAIM_CENTS)));
  const [milestoneWagering, setMilestoneWagering] = useState(
    typeof l.referralMilestoneWagering === 'number' && l.referralMilestoneWagering >= 0 ? Math.round(l.referralMilestoneWagering) : DEFAULT_MILESTONE_WAGERING);
  const [milestoneExpiryDays, setMilestoneExpiryDays] = useState(
    typeof l.referralMilestoneExpiryDays === 'number' && l.referralMilestoneExpiryDays >= 1 ? Math.round(l.referralMilestoneExpiryDays) : DEFAULT_MILESTONE_EXPIRY_DAYS,
  );
  const [milestones, setMilestones] = useState<{ invites: number; reward: number }[]>(() => (
    Array.isArray(l.referralMilestones)
      ? (l.referralMilestones as { invites: number; rewardCents: number }[]).map((m) => ({ invites: Number(m.invites) || 0, reward: (Number(m.rewardCents) || 0) / 100 }))
      : []
  ));
  const [lifetimeCapUsd, setLifetimeCapUsd] = useState(toUsd(num(l.referralLifetimeCapCents, 0)));
  const [dailyCapUsd, setDailyCapUsd] = useState(toUsd(num(l.referralDailyCapCents, 0)));
  const [pickVenue, setPickVenue] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function changeLevels(next: number) {
    setLevels(next);
    setByCategory((p) => resize(p, next));
    setByVenue((p) => resize(p, next));
  }

  /** 表单 → 保存体的比例(分)。没填的格记 0。 */
  const payloadRows = (rows: Record<string, RateRow>) => Object.fromEntries(
    Object.entries(rows).map(([k, r]) => [k, Array.from({ length: levels }, (_, i) => pctToPerWan(r[i] ?? 0))]),
  );

  /** 当前表单换算成的比例配置 —— 喂超额判定,与结算读的是同一个纯函数。 */
  const rates: ReferralRateConfig = useMemo(() => referralRateConfigFrom({
    referralRateLevels: levels,
    referralRateByCategory: payloadRows(byCategory),
    referralRateByVenue: payloadRows(byVenue),
  }), [levels, byCategory, byVenue]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 每个场馆的利润空间判定(PRD §3.6):返水取已保存的,推广取当前表单,调同一个 `rebateOverMargin`。 */
  const verdicts = useMemo(() => new Map(initial.venues.map((v) => {
    const m = v.margin;
    const verdict = !v.enabled || m.allExcluded ? null : rebateOverMargin({
      maxRebateBps: m.maxRebateBps, coefBps: m.coefBps, margin: m.source,
      referralPerWan: referralRateSumFor(rates, v.key, v.categoryKey),
    });
    return [v.key, { verdict, unset: v.enabled && m.source.kind === 'unset' }];
  })), [initial.venues, rates]);

  const overVenues = initial.venues.filter((v) => verdicts.get(v.key)?.verdict?.over);
  const unsetVenues = initial.venues.filter((v) => verdicts.get(v.key)?.unset);
  const venuesOf = (cat: string) => initial.venues.filter((v) => v.categoryKey === cat);

  const rateInput = (value: number | null | undefined, onChange: (v: number | null) => void, placeholder?: string) => (
    <InputNumber size="small" min={0} max={100} step={0.01} precision={2} suffix="%" style={{ width: 110 }}
      placeholder={placeholder ?? '0'} value={value ?? null}
      onChange={(x) => onChange(x === null || x === undefined ? null : Number(x))} />
  );
  const levelCols = <T extends { key: string }>(get: (r: T) => RateRow | undefined, set: (r: T, i: number, v: number | null) => void, placeholderOf?: (r: T, i: number) => string | undefined): ColumnsType<T> =>
    Array.from({ length: levels }, (_, i) => ({
      title: `${LEVEL_NAMES[i]} · 有效投注返佣比例`, key: `l${i}`, width: 190,
      render: (_: unknown, r: T) => rateInput(get(r)?.[i], (v) => set(r, i, v), placeholderOf?.(r, i)),
    }));

  type CatRow = { key: string; label: string };
  const catColumns: ColumnsType<CatRow> = [
    { title: '游戏大类', dataIndex: 'label', key: 'label', width: COL_NAME },
    { title: '场馆数', key: 'n', width: COL.num, render: (_, r) => venuesOf(r.key).length },
    ...levelCols<CatRow>(
      (r) => byCategory[r.key],
      (r, i, v) => setByCategory((p) => ({ ...p, [r.key]: Array.from({ length: levels }, (_, j) => (j === i ? v : (p[r.key]?.[j] ?? null))) })),
    ),
    {
      title: '利润空间提示', key: 'over', width: 180,
      render: (_, r) => {
        const n = venuesOf(r.key).filter((v) => verdicts.get(v.key)?.verdict?.over).length;
        return n > 0 ? <Tag color="red" style={{ marginInlineEnd: 0 }}>{n} 个场馆超出</Tag> : <Text type="secondary">—</Text>;
      },
    },
  ];

  type VenueRow = ReferralSettingsInitial['venues'][number];
  const overrideRows = initial.venues.filter((v) => byVenue[v.key]);
  const venueColumns: ColumnsType<VenueRow> = [
    { title: '场馆', dataIndex: 'name', key: 'name', width: COL_NAME, ellipsis: true },
    { title: '所属大类', dataIndex: 'categoryLabel', key: 'cat', width: COL.tag },
    ...levelCols<VenueRow>(
      (r) => byVenue[r.key],
      (r, i, v) => setByVenue((p) => ({ ...p, [r.key]: Array.from({ length: levels }, (_, j) => (j === i ? v : (p[r.key]?.[j] ?? null))) })),
      // 占位显示大类的值:运营一眼看出「不单独改会是多少」。
      (r, i) => { const c = byCategory[r.categoryKey]?.[i]; return c === null || c === undefined ? '0' : String(c); },
    ),
    {
      title: '利润空间提示', key: 'margin', width: 300,
      render: (_, r) => {
        const s = verdicts.get(r.key);
        if (s?.verdict?.over) return <Tag color="red" style={{ marginInlineEnd: 0 }}>{marginOverText(s.verdict)}</Tag>;
        if (s?.unset) return <Text type="secondary">未填利润空间</Text>;
        return <Text type="secondary">—</Text>;
      },
    },
    {
      title: '操作', key: 'op', width: COL.ops(1), fixed: 'right',
      render: (_, r) => (
        <Button type="link" danger size="small" onClick={() => setByVenue((p) => { const n = { ...p }; delete n[r.key]; return n; })}>删除</Button>
      ),
    },
  ];
  const sumWidth = (cols: ColumnsType<never>) => cols.reduce((s, c) => s + Number(c.width ?? 0), 0);

  // 门槛 X 填 0 = 不要求下线充值。这是防刷佣最核心的一道闸,关掉要确认(说清后果)。
  function confirmZeroDeposit(): Promise<boolean> {
    return new Promise((resolve) => {
      Modal.confirm({
        title: '有效下线门槛「累计充值」填的是 0?',
        icon: <ExclamationCircleFilled />,
        okText: '确认不设门槛',
        okButtonProps: { danger: true },
        cancelText: '返回修改',
        content: (
          <span>
            填 0 之后,<b>推广人注册一批空号就能产生佣金</b> —— 下线不需要充值,零成本。
            这是防刷佣最核心的一道闸。确认不设吗?
          </span>
        ),
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
  }

  async function save() {
    if (minDepositUsd === null || minTurnoverUsd === null) {
      message.error('请先填写有效下线门槛:累计充值 / 累计有效投注(可填 0 表示不设门槛)');
      return;
    }
    if (minDepositUsd === 0 && !(await confirmZeroDeposit())) return;
    setSaving(true);
    try {
      const minc = Number(minClaimUsd);
      if (!Number.isFinite(minc) || minc < 0) throw new Error('最低领取门槛必须为非负数');
      const referralMilestones = milestones
        .filter((m) => Number(m.invites) > 0 && Number(m.reward) > 0)
        .map((m) => ({ invites: Math.round(Number(m.invites)), rewardCents: Math.round(Number(m.reward) * 100) }));

      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          referralRateLevels: levels,
          referralRateByCategory: payloadRows(byCategory),
          referralRateByVenue: payloadRows(byVenue),
          referralMinDepositCents: toCents(minDepositUsd),
          referralMinTurnoverCents: toCents(minTurnoverUsd),
          referralMinClaimCents: Math.round(minc * 100),
          referralMilestones,
          referralMilestoneWagering: Math.round(Number(milestoneWagering) || 0),
          referralMilestoneExpiryDays: Math.max(1, Math.round(Number(milestoneExpiryDays) || DEFAULT_MILESTONE_EXPIRY_DAYS)),
          referralEnabled: enabled,
          referralLifetimeCapCents: Math.round(Math.max(0, Number(lifetimeCapUsd) || 0) * 100),
          referralDailyCapCents: Math.round(Math.max(0, Number(dailyCapUsd) || 0) * 100),
        }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // 起算时刻只由服务端在「有任一比例 > 0」时写入(anyRate,同一个函数);一个比例都没填就保存,新规则没有开始,不许说「从现在起计佣」。
      // 这一页的初值由服务端直出(`initial`),本地 state 不跟着 `router.refresh()` 走 ——
      // 所以转审批时要**按接口回的那一份**把本页的资金闸项回填回去(整页刷新会把刚弹出的提示一起冲掉)。
      // 回填的就是这一页里会被判为放松的那几项(开关 / 两个封顶 / 最低领取额),其余项本页保存后不会变。
      const backfill = () => {
        const ly = ((json.data?.config ?? {}) as { loyalty?: Record<string, unknown> }).loyalty ?? {};
        setEnabled(ly.referralEnabled !== false);
        setLifetimeCapUsd(toUsd(num(ly.referralLifetimeCapCents, 0)));
        setDailyCapUsd(toUsd(num(ly.referralDailyCapCents, 0)));
        setMinClaimUsd(toUsd(num(ly.referralMinClaimCents, DEFAULT_REFERRAL_MIN_CLAIM_CENTS)));
      };
      notifyTenantSave(json.data, initial.since ? '已保存'
        : anyRate(rates) ? '已保存 —— 从现在起按下线有效投注计佣'
        : '已保存 —— 还没有填任何比例,新规则尚未开始,不产生推广佣金',
        backfill);
      router.refresh();
    } catch (e) {
      notifyTenantSaveError(e);
    } finally {
      setSaving(false);
    }
  }

  const categoryRows: CatRow[] = initial.categories;
  const venueOptions = initial.categories.map((c) => ({
    label: c.label,
    options: venuesOf(c.key).filter((v) => !byVenue[v.key]).map((v) => ({ label: v.name, value: v.key })),
  })).filter((g) => g.options.length > 0);

  return (
    <Card title="返佣设置">
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {/* 横幅(PO 8甲):新规则起没起算,运营第一眼要知道现在发不发钱。 */}
        {initial.since ? (
          <Alert type="info" showIcon message={`新规则于 ${T.dateTime(initial.since)}(${T.tzLabel})起生效:佣金 = 下线每天的有效投注 × 下面的比例,次日结算进推广人的待领佣金`} />
        ) : (
          <Alert
            type="warning"
            showIcon
            message="新规则尚未开始 —— 当前不产生推广佣金"
            description="填好有效下线门槛与比例并保存后,从保存那一刻起按下线有效投注计佣。以前按净亏算出来的待领佣金,玩家仍可照常领取。"
          />
        )}

        <div>
          <Space>
            <Switch checked={enabled} onChange={setEnabled} />
            <Text strong style={{ fontSize: 13 }}>启用推广返佣</Text>
          </Space>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: '6px 0 0' }}>
            关掉后<b>不再产生新的佣金,也不再发里程碑奖金</b>;推广人已经算出来的待结算佣金<b>不受影响</b>,仍可照常领取
            —— 开关是运营策略,不是没收工具。玩家推广页会显示「已暂停」。
            关闭期间下线的投注不计佣,重新打开后也不补;关之前还没结算的日子,重新打开后照常结算(关闭超过两个月的除外)。
          </Paragraph>
        </div>

        <div>
          <Text strong style={{ fontSize: 13 }}>佣金比例</Text>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: '4px 0 8px' }}>
            佣金 = 下线当天的<b>有效投注</b>(扣掉当天结算前到账的退款,乘场馆的有效投注系数)× 比例。
            比例按<b>游戏大类</b>填;个别场馆要不一样,在下面「场馆单独设置」里加一行,那一行<b>整行</b>盖过大类(某一级填 0 就是这一级不给)。
            大类与场馆都没填的格按 0 算。
          </Paragraph>
          <Space size={8} align="center" style={{ marginBottom: 12 }}>
            <Text style={{ fontSize: 13 }}>发几级</Text>
            <Segmented value={levels} onChange={(v) => changeLevels(Number(v))}
              options={[1, 2, 3].map((n) => ({ label: `${n} 级`, value: n }))} />
            <Text type="secondary" style={{ fontSize: 12 }}>一级 = 直接推荐人,依次向上</Text>
          </Space>
          {(overVenues.length > 0 || unsetVenues.length > 0 || initial.excludedGames > 0) && (
            <Space direction="vertical" size={8} style={{ width: '100%', marginBottom: 12 }}>
              {overVenues.length > 0 && (
                <Alert type="error" showIcon
                  message={`${overVenues.length} 个场馆的返水最高档加推广各级合计超过利润空间(只提示,不拦保存)`}
                  description={overVenues.slice(0, 10).map((v) => v.name).join('、') + (overVenues.length > 10 ? ` 等 ${overVenues.length} 个` : '')} />
              )}
              {unsetVenues.length > 0 && (
                <Alert type="warning" showIcon
                  message={`${unsetVenues.length} 个场馆没填利润空间,无法判断比例是否超出 —— 这些场馆照常计佣`}
                  description="利润空间在「返水规则」页按场馆填。" />
              )}
              {initial.excludedGames > 0 && (
                <Alert type="info" showIcon
                  message={`返水排除名单里的 ${initial.excludedGames} 款游戏不计推广佣金(推广沿用返水那份名单)`} />
              )}
            </Space>
          )}
          <Alert type="info" showIcon style={{ marginBottom: 12 }}
            message="没归属任何场馆的游戏不计返水,也不计推广佣金 —— 在「生效值总览」页标红" />
          <Table<CatRow> size="small" rowKey="key" pagination={false} dataSource={categoryRows} columns={catColumns}
            locale={{ emptyText: <AdminEmpty text="本站还没有游戏大类 —— 在「分类管理」建好分类后,这里按大类配比例" /> }}
            scroll={{ x: sumWidth(catColumns as ColumnsType<never>) }} />
        </div>

        <div>
          <Text strong style={{ fontSize: 13 }}>场馆单独设置</Text>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: '4px 0 8px' }}>
            只在某个场馆要与所属大类不同时才加。输入框里的灰字是大类的值。场馆删除后,这一行会自动清掉。
          </Paragraph>
          <Space style={{ marginBottom: 8 }}>
            <Select style={{ width: 260 }} placeholder="选择场馆" showSearch optionFilterProp="label"
              value={pickVenue} onChange={setPickVenue} options={venueOptions} />
            <Button icon={<PlusOutlined />} disabled={!pickVenue} onClick={() => {
              if (!pickVenue) return;
              const cat = initial.venues.find((v) => v.key === pickVenue)?.categoryKey ?? '';
              setByVenue((p) => ({ ...p, [pickVenue]: Array.from({ length: levels }, (_, i) => byCategory[cat]?.[i] ?? null) }));
              setPickVenue(null);
            }}>添加场馆</Button>
          </Space>
          <Table<VenueRow> size="small" rowKey="key" pagination={false} dataSource={overrideRows} columns={venueColumns}
            locale={{ emptyText: <AdminEmpty text="没有单独设置的场馆 —— 全部按大类比例" /> }}
            scroll={{ x: sumWidth(venueColumns as ColumnsType<never>) }} />
        </div>

        <div style={{ maxWidth: 560 }}>
          <Text strong style={{ fontSize: 13 }}>有效下线门槛(必填)</Text>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: '4px 0 8px' }}>
            <b>累计充值</b>:下线累计到账充值达到这个数,才开始给上级产生佣金,也才算里程碑里的「有效邀请」。
            <b>累计有效投注</b>:只用于里程碑数人 —— 从新规则生效起累计,按天结算,下线当天的下注次日才计入(玩家页「已邀请用户」里的累计投注是全部下注,两个数不同)。两项都填 0 表示不设门槛。
          </Paragraph>
          <Space size={8} wrap>
            <span style={{ color: 'rgba(0,0,0,0.45)' }}>累计充值 ≥</span>
            <InputNumber min={0} step={10} precision={2} prefix="$" value={minDepositUsd} placeholder="必填"
              onChange={(v) => setMinDepositUsd(v === null || v === undefined ? null : Number(v))} style={{ width: 160 }} />
            <span style={{ color: 'rgba(0,0,0,0.45)' }}>累计有效投注 ≥</span>
            <InputNumber min={0} step={100} precision={2} prefix="$" value={minTurnoverUsd} placeholder="必填"
              onChange={(v) => setMinTurnoverUsd(v === null || v === undefined ? null : Number(v))} style={{ width: 160 }} />
          </Space>
          {/* 这是防刷佣最核心的一道闸:填 0 要确认(保存时),填 0 之后常驻警示 —— 两件都要。 */}
          {minDepositUsd === 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 8 }}
              message="当前不要求下线充值"
              description="推广人注册一批空号就能产生佣金,零成本。只在你确实要做「注册即计佣」的活动时才填 0,活动结束记得改回来。"
            />
          )}
        </div>

        <div style={{ maxWidth: 560 }}>
          <Text style={{ fontSize: 13 }}>最低领取门槛</Text>
          <InputNumber min={0} step={1} value={minClaimUsd} onChange={(v) => setMinClaimUsd(Number(v ?? 0))} style={{ width: '100%', marginTop: 6 }} addonAfter="USD" />
        </div>

        <div>
          <Text style={{ fontSize: 13 }}>单个推广人佣金封顶</Text>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: '4px 0 8px' }}>
            两道各管一件事:<b>终身封顶</b>挡「一个号长期薅」,<b>单日封顶</b>挡「一天之内爆量」。
            填 0 = 不限。<b>单日按结算日(租户时区的自然日)</b>算;终身含新规则之前按净亏发的佣金。
            达到封顶后这个人那一天(或永久)不再产生新佣金,<b>链上其他层级不受影响</b>。
          </Paragraph>
          <Space size={8} wrap>
            <span style={{ color: 'rgba(0,0,0,0.45)' }}>终身</span>
            <InputNumber min={0} step={100} value={lifetimeCapUsd} onChange={(v) => setLifetimeCapUsd(Number(v ?? 0))} addonAfter="USD" style={{ width: 190 }} />
            <span style={{ color: 'rgba(0,0,0,0.45)' }}>单日</span>
            <InputNumber min={0} step={10} value={dailyCapUsd} onChange={(v) => setDailyCapUsd(Number(v ?? 0))} addonAfter="USD" style={{ width: 190 }} />
          </Space>
        </div>

        <div>
          <Text style={{ fontSize: 13 }}>推广里程碑奖金</Text>
          <Paragraph type="secondary" style={{ fontSize: 12, margin: '4px 0 8px' }}>
            推广人邀满 N 个有效用户(达到上面的有效下线门槛)时发一次性奖金。新规则生效前暂停发放。
            {milestoneWagering > 0 ? (
              <>
                {' '}当前发的是<b>锁定奖金</b>:需打码 <b>{milestoneWagering} 倍</b>后才转成可提现现金,
                <b>{milestoneExpiryDays} 天未完成则过期没收</b>。这道打码闸是防「开 N 个号各充最低额、跨过门槛就把现金提走」。
              </>
            ) : (
              <> 当前打码倍数为 0,发的是<b>可直接提现的现金</b>(无打码)。</>
            )}
          </Paragraph>
          {/* 打码倍数的编辑入口(2026-08-03 补)。此前这里只有一句话告诉运营去改数据库,
              而代码一直在读这个值。配置入口必须与读它的代码同批存在。 */}
          <Space size={8} align="center" style={{ marginBottom: 12 }}>
            <Text style={{ fontSize: 13 }}>打码倍数</Text>
            <InputNumber
              min={0} max={100} step={1} value={milestoneWagering}
              onChange={(v) => setMilestoneWagering(Math.round(Number(v ?? 0)))}
              addonAfter="倍" style={{ width: 130 }}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>填 0 = 直接发可提现现金(会失去防薅闸)</Text>
          </Space>
          {/* 有效期的编辑入口(2026-08-08 补)。打码倍数为 0 时发的是现金、不会过期,这一项就不该出现。 */}
          {milestoneWagering > 0 && (
            <Space size={8} align="center" style={{ marginBottom: 12 }}>
              <Text style={{ fontSize: 13 }}>锁定奖金有效期</Text>
              <InputNumber
                min={1} max={365} step={1} value={milestoneExpiryDays}
                onChange={(v) => setMilestoneExpiryDays(Math.max(1, Math.round(Number(v ?? DEFAULT_MILESTONE_EXPIRY_DAYS))))}
                addonAfter="天" style={{ width: 130 }}
              />
              <Text type="secondary" style={{ fontSize: 12 }}>到期未打满流水,奖金过期没收</Text>
            </Space>
          )}
          <Space direction="vertical" size={8} style={{ width: '100%' }}>
            {milestones.map((m, i) => (
              <Space key={i}>
                <span style={{ color: 'rgba(0,0,0,0.45)' }}>邀</span>
                <InputNumber min={1} value={m.invites} onChange={(v) => setMilestones((prev) => prev.map((x, j) => (j === i ? { ...x, invites: Number(v ?? 0) } : x)))} addonAfter="人" />
                <span style={{ color: 'rgba(0,0,0,0.45)' }}>送</span>
                <InputNumber min={0.01} step={1} value={m.reward} onChange={(v) => setMilestones((prev) => prev.map((x, j) => (j === i ? { ...x, reward: Number(v ?? 0) } : x)))} addonAfter="USD" />
                <Button type="link" danger size="small" onClick={() => setMilestones((prev) => prev.filter((_, j) => j !== i))}>删除</Button>
              </Space>
            ))}
            <Button type="dashed" icon={<PlusOutlined />} disabled={milestones.length >= 20} onClick={() => setMilestones((prev) => [...prev, { invites: 5, reward: 10 }])}>
              添加里程碑
            </Button>
          </Space>
        </div>
      </Space>

      <div style={{ marginTop: 24 }}>
        <Button type="primary" loading={saving} onClick={save}>保存返佣设置</Button>
      </div>
    </Card>
  );
}
