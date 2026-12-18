'use client';
import { AdminEmpty, AdminPageHeader, usdCell, useAdminTime } from '@/components/admin';
import { COL, COL_NAME, COL_NOTE, COL_TEXT, sumColumnWidths } from '@/lib/adminColumnWidths';
import { gapWindowLabel, type MetricTone } from '@/lib/providerRoundGapSpec';
import { cronStatusLabel } from '@/lib/cronSpec';
import { RISK_SWEEP_JOB_KEY, type RiskHealthOverview } from '@/lib/riskHealthSpec';
import { RiskHealthCard } from './RiskHealthCard';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Col, Collapse, Row, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';

const { Title, Paragraph, Text } = Typography;

type SvcStatus = 'up' | 'warn' | 'down' | 'na';
interface Health { status: SvcStatus; lastSeenMs: number | null; supervisor?: string | null }
// 与 `serviceHealth.Service` 是两份声明(那边 server-only,同 CronRow 的理由),字段集由 `test/providerProbe.test.ts` 钉相等。
interface Service extends Health { key: string; name: string; scope: 'platform' | 'tenant'; command: string; runBy: 'tenant' | 'platform' | 'none'; detail: string; statusLabel?: string; lines?: string[] }
interface TenantRow {
  slug: string; name: string;
  cryptoDeposit: boolean; live: string[]; depositScan: Health & { statusLabel?: string };
  hasPayout: boolean; signer: Health; queuedPayouts: number; manualPayout: boolean;
}
// 与 `serviceHealth.CronRow` 是**刻意的两份**:那个文件是 server-only,客户端组件引不动它
// (引了会把服务端依赖打进浏览器包)。代价是加字段要改两处 —— `degraded` 就差点漏在这里。
interface CronRow {
  key: string; name: string; intervalMs: number;
  status: SvcStatus; running: boolean; ok: boolean | null;
  /** 非 null = 跑完了但没干成事。与 status 分开,因为 warn 的标签文案是给心跳写的。 */
  degraded: string | null;
  lastRunAt: string | null; detail: string;
  /** 业务域(服务端按 `jobAreas` 登记表给,未登记给「未归类」)。 */
  area: string;
  /** 状态格的标签词(只有中心托管租户那一行六合彩会带,T10)。 */
  statusLabel?: string | null;
}
interface RuntimeNotice { key: string; level: 'danger' | 'warn'; title: string; detail: string }
// `selfHosted`:只有租户视图带(T10)。本页**不读它**(T11,D-314):读者由服务端页面经 `audience` 告诉组件,见下。
// `riskHealth` 只有平台视图带(T43):null = 这一块取数失败,不是「没有未结案件」。
interface Data { scope: 'platform' | 'tenant'; selfHosted?: boolean; services?: Service[]; platform?: Service[]; tenants?: TenantRow[]; cron?: CronRow[]; notices?: RuntimeNotice[]; riskHealth?: RiskHealthOverview | null }

// ── 覆盖缺口度量(PRD §3.4 + D-5;2026-09-15 T06 按厂牌重画,接上补计)。与 `CronRow`
// 同一理由的两份声明:取数层带 server-only。 ──
interface GapVendorRow {
  provider: string; vendor: string | null; name: string; note: string;
  totalRounds: number; realtimeSettled: number; lossAccrued: number;
  pending: number; preLaunchExpired: number; stillGap: number; gapBetCents: string;
  latePayoutAfterAccrual: number; counterpartyMismatch: number;
  tone: MetricTone; verdict: string; disposition: string;
}
interface GapMetricRow { key: string; label: string; value: number; tone: MetricTone; verdict: string; disposition: string; note: string }
interface GapData {
  windowDays: number; from: string;
  vendors: GapVendorRow[]; reversal: GapMetricRow[]; reversalEvents: number;
  overflow: null | 'rounds' | 'settled' | 'anomalies'; error: string | null;
}

const META: Record<SvcStatus, { color: string; badge: 'success' | 'warning' | 'error' | 'default'; label: string }> = {
  up: { color: 'green', badge: 'success', label: '运行中' },
  warn: { color: 'orange', badge: 'warning', label: '延迟' },
  down: { color: 'red', badge: 'error', label: '停止' },
  na: { color: 'default', badge: 'default', label: '未启用' },
};

// 与服务端 `cronSpec.fmtEvery` 同口径。展示用,不参与判定 —— 判定全在服务端那一份。
function every(ms: number): string {
  if (ms >= 86_400_000) return `${Math.round(ms / 86_400_000)} 天`;
  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)} 小时`;
  if (ms >= 60_000) return `${Math.round(ms / 60_000)} 分钟`;
  return `${Math.round(ms / 1000)} 秒`;
}

function ago(ms: number | null): string {
  if (ms == null) return '从未';
  if (ms < 5000) return '刚刚';
  if (ms < 60_000) return `${Math.floor(ms / 1000)} 秒前`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分钟前`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} 小时前`;
  return `${Math.floor(ms / 86_400_000)} 天前`;
}

function StatusTag({ h }: { h: Health & { statusLabel?: string } }) {
  const m = META[h.status];
  // 这一格自带标签词时(充值扫描落后导致的黄 / 红:「落后 X 分钟 · 链名」)照它显示,
  // 不再拼「· 几秒前」—— 游标刚写过,拼上去就成了「延迟 · 刚刚」,与事实打架。
  if (h.statusLabel) return <Tag color={m.color}>{h.statusLabel}</Tag>;
  return <Tag color={m.color}>{m.label}{h.status !== 'na' && h.status !== 'up' ? `· ${ago(h.lastSeenMs)}` : ''}</Tag>;
}

// Supervision badge: does a process supervisor (pm2/systemd/…) auto-restart this on
// crash? Green = supervised, gray = 未守护 (手动启动,崩溃不会自动拉起). Hidden for
// na (inactive) services. Complements StatusTag: liveness vs. recovery.
function SupervisorTag({ h }: { h: Health }) {
  if (h.status === 'na') return null;
  return h.supervisor
    ? <Tooltip title="进程受守护,崩溃会自动重启"><Tag color="green">受守护 · {h.supervisor}</Tag></Tooltip>
    : <Tooltip title="手动启动,崩溃不会自动拉起(建议 pm2 / systemd 守护)"><Tag>未守护</Tag></Tooltip>;
}

function ServiceCard({ s }: { s: Service }) {
  const m = META[s.status];
  return (
    <Card size="small" style={{ height: '100%' }}>
      <Space direction="vertical" size={4} style={{ width: '100%' }}>
        {/* `wrap` + 名字不折行(2026-09-13 实机):充值扫描落后时标签是「落后 41 分钟 · Arbitrum Sepolia (测试网)」,
            不换行的话它把卡片名挤成一字一行的竖排。放不下时标签整组掉到下一行,短标签的卡形状不变。 */}
        <Space wrap style={{ justifyContent: 'space-between', width: '100%' }}>
          <Badge status={m.badge} text={<Text strong style={{ whiteSpace: 'nowrap' }}>{s.name}</Text>} />
          <Space size={4}>
            <SupervisorTag h={s} />
            {/* 标签词优先用这一行自带的(游戏方拨测行:在线 / 不可用 / 未拨测…),没有才套常驻进程那套 ——
                套过来的话「运营主动关闭」会显示成「未启用」、「对方不可用」显示成「停止」,与说明列打架 */}
            <Tag color={m.color} style={{ marginInlineEnd: 0 }}>{s.statusLabel ?? m.label}</Tag>
          </Space>
        </Space>
        <Text type="secondary" style={{ fontSize: 12 }}>{s.detail}</Text>
        {/* 补充读数各占一行(EliteHubz 卡的入站来源 IP / 出站 IP,T16)。没有就一行都不渲染,别的卡形状不变 */}
        {(s.lines ?? []).map((line, idx) => (
          <Text key={idx} type="secondary" style={{ fontSize: 12, display: 'block' }}>{line}</Text>
        ))}
        {/* command 为空 = 应用内置读数(如「数据库压力」卡),没有独立进程 ——
            心跳与启动命令两行都不渲染,免得运营照着卡片去找一个不存在的进程 */}
        {s.command ? (
          <>
            <Space size={4} wrap>
              <Text type="secondary" style={{ fontSize: 12 }}>最近心跳:{ago(s.lastSeenMs)}</Text>
            </Space>
            <Text code copyable style={{ fontSize: 12 }}>{s.command}</Text>
          </>
        ) : null}
      </Space>
    </Card>
  );
}

/**
 * 这一页给哪种读者看(T11,D-314)。**由服务端页面直接给,不等接口**:
 * 平台侧那一页恒为 `platform`;租户侧那一页按部署形态(`isInstanceMode()`,与 `serviceHealth` 读同一个
 * `DEPLOYMENT_MODE`)给 `instance` 或 `central`。
 * 原来读者是从接口数据推出来的(`d.scope` / `d.selfHosted`),数据回来之前三元式落进兜底分支 ——
 * 实例租户与平台打开页面时,页头先闪一两秒中心托管租户那句,再换成对的。
 * **本组件里所有「按读者说不同的话」只读这一个 prop**,别再从 `d` 里推一份:两套判定并存正是那次的病根。
 * 接口数据只管「数有没有、是多少」。
 */
export type ServicesAudience = 'platform' | 'instance' | 'central';

export function ServicesClient({ audience }: { audience: ServicesAudience }) {
  const T = useAdminTime();
  const [d, setD] = useState<Data | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/services');
      const json = await res.json();
      if (json.ok) setD(json.data as Data);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, []);
  // 缺口度量**不挂在 15 秒轮询上** —— 它是全窗口扫描,比这一页其余取数贵一个量级。
  // 首次加载 + 手动刷新时取;服务端另有 60 秒缓存兜住多开窗口的情形。
  const [gaps, setGaps] = useState<GapData | null>(null);
  const [gapLoading, setGapLoading] = useState(false);
  const loadGaps = useCallback(async () => {
    setGapLoading(true);
    try {
      const res = await fetch('/api/admin/services/gaps');
      const json = await res.json();
      if (json.ok) setGaps(json.data as GapData);
    } catch { /* ignore */ } finally { setGapLoading(false); }
  }, []);
  useEffect(() => { load(); const id = setInterval(load, 15000); return () => clearInterval(id); }, [load]);
  useEffect(() => { loadGaps(); }, [loadGaps]);

  const platformSvcs = (audience === 'platform' ? d?.platform : d?.services) ?? [];
  // 「有服务已停止」那条横幅教的是「按卡片里的命令把进程起回来」—— 只对可启动的进程成立。
  // 游戏方拨测行(runBy='none')的 down 是**对方**不可用,起什么都没用,单独一条横幅说清该找谁。
  const anyDown = [...platformSvcs].some((s) => s.status === 'down' && s.runBy !== 'none')
    || (d?.tenants ?? []).some((t) => (t.cryptoDeposit && t.depositScan.status === 'down') || (t.hasPayout && t.signer.status === 'down'));
  const vendorsDown = platformSvcs.filter((s) => s.status === 'down' && s.runBy === 'none');

  const cols: ColumnsType<TenantRow> = [
    // 三格都是「主体 + 一串附注」(租户名 + slug / 状态标签 + 链清单),按长尾文本档给,长的截断。
    { title: '租户', dataIndex: 'name', key: 'name', width: COL_TEXT, ellipsis: true, render: (_, r) => <><Text strong>{r.name}</Text> <Text type="secondary">({r.slug})</Text></> },
    {
      title: '加密充值扫描', key: 'deposit', width: COL_TEXT, ellipsis: true,
      render: (_, r) => r.cryptoDeposit
        ? <Space><StatusTag h={r.depositScan} /><SupervisorTag h={r.depositScan} /><Text type="secondary" style={{ fontSize: 12 }}>{r.live.join('、')}</Text></Space>
        : <Tag>未启用</Tag>,
    },
    {
      // M1(人工打款)是租户的**声明**,不是故障 —— 这一格显示「人工打款」而不是红。
      // 待打款笔数照旧显示,但颜色跟着「有没有人该管这笔」走:人工模式下积压是要看的,
      // 只是它指向的动作是「去提现审核页打款」,不是「去把签名器拉起来」。
      title: '出款打款', key: 'signer', width: COL_TEXT, ellipsis: true,
      render: (_, r) => {
        if (!r.hasPayout) return <Tag>未启用</Tag>;
        if (r.manualPayout) {
          return <Space><Tag color="default">人工打款(M1)</Tag>{r.queuedPayouts > 0 && <Tag color="blue">待打款 {r.queuedPayouts}</Tag>}</Space>;
        }
        return <Space><StatusTag h={r.signer} /><SupervisorTag h={r.signer} />{r.queuedPayouts > 0 && <Tag color={r.signer.status === 'up' ? 'blue' : 'red'}>待打款 {r.queuedPayouts}</Tag>}</Space>;
      },
    },
  ];

  // 定时任务的状态标签。**只有这一处渲染**:「后台定时任务」表的状态列与「风控健康度」块里的「风控巡检」状态
  // 都调它(T43)—— 同一条任务在两处各写一遍判定,迟早显示成两个颜色。
  const cronTag = (r: CronRow) => (
    <Tag color={r.status === 'down' ? META.down.color : r.degraded ? 'orange' : META[r.status].color}>
      {cronStatusLabel(r)}
    </Tag>
  );

  // 定时任务列。状态直接复用常驻进程那套四态标签 —— 运营不需要学两套颜色。
  const cronCols: ColumnsType<CronRow> = [
    { title: '任务', dataIndex: 'name', width: COL_TEXT, render: (v: string) => <Text strong>{v}</Text> },
    // 「业务」列(2026-09-12 PO 定):运营扫这一列就知道「这条停了谁会疼」。
    // 归属来自 `lib/jobAreas` 的登记表,**不从 key 前缀猜** —— 猜的话 `promo-dispatch`
    // 会被归进「优惠」,而它真正驱动的是实时返水(2026-09-12 就是没人把这两件事连起来,
    // 玩家返水停了一整天)。
    { title: '业务', dataIndex: 'area', width: COL.tag, render: (v: string) => <Tag>{v}</Tag> },
    // 状态标签**不能直接套 META**:`warn` 那一档的文案「延迟」是给常驻进程的心跳写的,
    // 而定时任务的 `warn` 有两种来源 —— 「跑晚了」(会自愈)与「跑完了但没干成」(不会)。
    // 套过来的话降级行会顶着「延迟」,同一行的说明却写着「跑完了但没干成」,自相矛盾。
    // 2026-08-06 实机验收当场撞到:单测断言 status='warn' 与 detail 含原因**都是对的**,
    // 页面上那两个字来自另一个地方 —— 典型的「纯函数守卫不覆盖渲染」。
    // 标签用与说明列同一个词(「没干成」),运营才能一眼把标签和原因连起来。
    // ⚠️ **两条例外**(T31,#16 另一半):`ledger-audit` / `solvency-check` 这两条,任务本身
    // 是跑成功的,只是核出来的事实是坏的 ——「没干成」读起来像任务坏了,标签改说「核出问题」;
    // 说明列不变,仍是「跑完了但没干成:…」。同一形态的其他任务(`backup-watchdog` 等)不改,
    // 判据在 `cronSpec.DEGRADED_FACT_KEYS`。
    // 标签词的判定收在纯层 `cronSpec.cronStatusLabel`(T10):已停止的行不再带「没干成」/「核出问题」,
    // 中心托管租户那一行带自己的词(「待录号」「卡住」…),两件事都要能真跑着断,留在组件里断不了。
    // 颜色:停了就是红(中心托管租户那一行可能「任务停了」与「本租户有滞留」同时成立),其余降级是橙。
    { title: '状态', dataIndex: 'status', width: COL.tag, render: (_: SvcStatus, r) => cronTag(r) },
    { title: '运行频率', dataIndex: 'intervalMs', width: COL.num, render: (v: number) => <Text type="secondary">每 {every(v)}</Text> },
    { title: '最近一次', dataIndex: 'lastRunAt', width: COL.datetime,
      render: (v: string | null) => v ? T.cell(v) : <Text type="secondary">从未运行</Text> },
    // 这一列配了 `ellipsis` + 悬停看全 —— 按档位注释的用途判据,那是 `COL_TEXT` 那一档
    // (「排查时才看的长尾内容,截断是设计内的」),不是 `COL_NOTE`(「必须完整读到、不配 ellipsis」)。
    // 第一版给了 COL_NOTE=320,实测列宽之和 1060 > 容器 1053 → 多出 7px 的无谓横滚条。
    { title: '说明', dataIndex: 'detail', width: COL_TEXT, ellipsis: true, render: (v: string) => <Tooltip title={v}><Text type="secondary">{v}</Text></Tooltip> },
  ];

  // ── 覆盖缺口度量的两张表 ───────────────────────────────────────────────
  // 语气三档,**接受项与待办分开**:accepted 是 PO 已拍板不追的量(要可见,不是待办),
  // warn 才是要有人去查的。把接受项也画成黄的,就是在制造那一行永远黄着的东西 ——
  // 而一页里只要有一行永远黄着,整页就没人看了(本页那张四态表正是这条教训的出处)。
  const toneColor: Record<MetricTone, string> = { ok: 'green', warn: 'orange', accepted: 'default' };

  // 每列都写 width,`scroll.x` = 各列宽之和
  // (180+90×7+130+120+320 = 1380;⑥「仍缺口」用 COL.money 那一档——同一格里放局数+金额)。
  const gapCols: ColumnsType<GapVendorRow> = [
    { title: '供应商 · 厂牌', dataIndex: 'name', width: COL_NAME, render: (v: string) => <Text strong>{v}</Text> },
    { title: '① 总局数', dataIndex: 'totalRounds', width: COL.num, align: 'right',
      render: (v: number) => <Text type="secondary">{v}</Text> },
    { title: '② 实时有结算', dataIndex: 'realtimeSettled', width: COL.num, align: 'right',
      render: (v: number) => <Text type="secondary">{v}</Text> },
    { title: '③ 我方补计', dataIndex: 'lossAccrued', width: COL.num, align: 'right',
      render: (v: number) => <Text type="secondary">{v}</Text> },
    { title: '④ 待补', dataIndex: 'pending', width: COL.num, align: 'right',
      render: (v: number) => <Text type="secondary">{v}</Text> },
    { title: '⑤ 上线前到期', dataIndex: 'preLaunchExpired', width: COL.num, align: 'right',
      render: (v: number) => <Text type="secondary">{v}</Text> },
    { title: '⑥ 仍缺口', dataIndex: 'stillGap', width: COL.money, align: 'right',
      render: (v: number, r) => (
        <>
          <Text strong={v > 0} type={v > 0 && r.tone === 'warn' ? 'warning' : undefined}>{v} 局</Text>
          <br /><Text type="secondary" style={{ fontSize: 12 }}>{usdCell(r.gapBetCents)}</Text>
        </>
      ) },
    { title: '⑦ 补计后迟到派彩', dataIndex: 'latePayoutAfterAccrual', width: COL.num, align: 'right',
      render: (v: number) => <Text type={v > 0 ? undefined : 'secondary'}>{v}</Text> },
    { title: '⑧ 对方仍非完结', dataIndex: 'counterpartyMismatch', width: COL.num, align: 'right',
      render: (v: number) => <Text type={v > 0 ? undefined : 'secondary'}>{v}</Text> },
    { title: '判定', dataIndex: 'verdict', width: COL.tag,
      render: (v: string, r) => <Tag color={toneColor[r.tone]}>{v}</Tag> },
    { title: '这家的机理 / 处置', dataIndex: 'note', width: COL_NOTE,
      render: (v: string, r) => <><Text>{r.disposition}</Text><br /><Text type="secondary" style={{ fontSize: 12 }}>{v}</Text></> },
  ];

  // 180+90+120+240+320 = 950
  const reversalCols: ColumnsType<GapMetricRow> = [
    { title: '项目', dataIndex: 'label', width: COL_NAME, render: (v: string) => <Text strong>{v}</Text> },
    { title: `最近 ${gaps?.windowDays ?? ''} 天`, dataIndex: 'value', width: COL.num, align: 'right',
      render: (v: number, r) => <Text strong={v > 0} type={v > 0 && r.tone === 'warn' ? 'warning' : undefined}>{v}</Text> },
    { title: '判定', dataIndex: 'verdict', width: COL.tag,
      render: (v: string, r) => <Tag color={toneColor[r.tone]}>{v}</Tag> },
    { title: '处置', dataIndex: 'disposition', width: COL_TEXT, render: (v: string) => <Text>{v}</Text> },
    { title: '说明', dataIndex: 'note', width: COL_NOTE, render: (v: string) => <Text type="secondary" style={{ fontSize: 12 }}>{v}</Text> },
  ];

  return (
    <div>
      <Space style={{ justifyContent: 'space-between', width: '100%', marginBottom: 12 }} align="start">
        <div>
          {/* 页头按三种读者写(T10,D-307):实例里没有平台,那里的页头**一个「平台」都不许出现** ——
              原来租户页头叫人去平台后台看定时任务,在实例里那是一个不存在的地方。
              只读 `audience`(T11,D-314):页头在接口数据回来之前就要说对的那句。 */}
          <AdminPageHeader title="服务状况" desc={audience === 'platform'
            ? "常驻进程与全部后台定时任务的运行状态。红色代表该功能当前不工作,不是显示问题。"
            : audience === 'instance'
              ? "本实例常驻服务与全部后台定时任务的运行状态。红色代表该功能当前不工作,不是显示问题。"
              : "本租户相关服务的运行状态,以及与本租户相关的定时任务(数字只算本租户)。红色代表该功能当前不工作,不是显示问题。"} />
          <Paragraph type="secondary" style={{ marginBottom: 0 }}>
            运营所需的常驻服务实时状态。每 15 秒自动刷新;心跳超过 90 秒记「延迟」、超过 10 分钟记「停止」。
            灰色的「未拨测」不是故障 —— 那家游戏供应商被关闭 / 未配置 / 被服务器总闸切断时就不拨测,
            具体是哪一种写在同一行的说明里。
          </Paragraph>
        </div>
        <Button onClick={() => { load(); loadGaps(); }} loading={loading || gapLoading}>刷新</Button>
      </Space>

      {/* 「正开着的高危开关」放在最上面 —— 它与下面所有卡片方向相反:那些是「没起来 = 红」,
          这条是「开着 = 红」。判定在服务端纯函数 `runtimeNotices` 里,这里只负责显示。

          **2026-08-24 改成「标题平铺 + 修复步骤折叠」**(与游戏方结算同一套做法):
          改前每条把 60~140 字的说明全文摊开,三条同时命中时占 274px、吃掉首屏一半。
          而这些说明讲的多是**怎么修**,不是"出了什么事" —— 后者才需要一眼看到。
          现在:有几条、分别是什么,**不点开就能看全**;修复步骤点开即得,一个字没删。
          ⚠️ 每条仍**各自独立判断**(notices 来自服务端逐条产出,anyDown 是另一个条件),
          合并的只是外观,不是判定 —— 不会出现「一条不成立时另一条跟着消失」。 */}
      {(() => {
        const 条目: { key: string; 级: 'error' | 'warning'; 题: string; 详: string }[] = [
          ...(d?.notices ?? []).map((n) => ({
            key: n.key, 级: (n.level === 'danger' ? 'error' : 'warning') as 'error' | 'warning',
            题: n.title, 详: n.detail,
          })),
        ];
        if (anyDown) 条目.push({
          key: 'down', 级: 'error', 题: '有服务已停止',
          详: '停止的服务会导致充值不到账或出款积压。请在对应主机上按卡片里的命令启动(建议用 pm2 / systemd 守护,崩溃自动重启)。',
        });
        if (vendorsDown.length) 条目.push({
          key: 'vendor-down', 级: 'error', 题: `有游戏供应商不可用:${vendorsDown.map((s) => s.name).join('、')}`,
          详: '玩家进不了这家的游戏厅。这是对方侧或网络的故障,不是本机进程停了 —— 先看对应卡片的说明(连败起点 / 累计次数 / 最近错误),再联系供应商;若这家已停止合作,到平台后台「游戏供应商」关闭它,这一行会变成「未拨测」。',
        });
        if (!条目.length) return null;
        return (
          <Alert
            type={条目.some((x) => x.级 === 'error') ? 'error' : 'warning'}
            showIcon
            style={{ marginBottom: 16 }}
            message={`${条目.length} 件事需要处理`}
            description={
              <Collapse ghost size="small" style={{ marginTop: 4 }}
                items={条目.map((x) => ({
                  key: x.key,
                  label: (
                    <Text style={{ fontSize: 13 }}>
                      <Tag color={x.级 === 'error' ? 'red' : 'orange'} style={{ marginInlineEnd: 6 }}>
                        {x.级 === 'error' ? '需处理' : '需留意'}
                      </Tag>
                      {x.题}
                    </Text>
                  ),
                  children: <div style={{ fontSize: 13 }}>{x.详}</div>,
                }))} />
            } />
        );
      })()}

      <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
        {platformSvcs.map((s) => <Col xs={24} md={12} lg={8} key={s.key}><ServiceCard s={s} /></Col>)}
      </Row>

      {audience === 'platform' && d && (
        <Card title="各租户服务状况" size="small">
          <Table<TenantRow> rowKey="slug" size="small" pagination={false} columns={cols} scroll={{ x: sumColumnWidths(cols) }} dataSource={d.tenants ?? []}  locale={{ emptyText: <AdminEmpty text="还没有任何租户 —— 新建租户后,它的充值扫描与出款签名器状态会出现在这里" /> }}/>
        </Card>
      )}

      {/*
        风控健康度(T43,决定 8:平台只看健康度,风控接口收成租户专属)。**只有平台读者渲染**;
        「风控巡检」的状态取自下面「后台定时任务」清单里同一行(key = `RISK_SWEEP_JOB_KEY`)、走同一个 `cronTag`,不另写一套判定。
      */}
      {audience === 'platform' && d && (() => {
        const sweep = (d.cron ?? []).find((c) => c.key === RISK_SWEEP_JOB_KEY) ?? null;
        return (
          <RiskHealthCard
            health={d.riskHealth}
            sweepTag={sweep ? cronTag(sweep) : null}
            sweepMeta={sweep ? (
              <Text type="secondary">
                每 {every(sweep.intervalMs)}一轮 · 最近一次 {sweep.lastRunAt ? T.cell(sweep.lastRunAt) : '从未运行'}
                {sweep.degraded ? ` · ${sweep.detail}` : ''}
              </Text>
            ) : null} />
        );
      })()}

      {/*
        全部后台定时任务。**清单来自调度器注册表本身**,不是这里手抄 ——
        2026-08-03 盘点查出:本页标题一直写着「后台定时任务…的运行状态」,而数据源只有
        四个常驻进程,21 条定时任务一条都没看过。调度器一停,20 多条任务全停,
        而这一页会继续显示一切正常。这是与链上对账那条假绿同形、范围更大的一处。
      */}
      {/*
        T10(D-307 / D-308):**接口给了就渲染**,不再只在平台侧。三种读者:
        · 平台 —— 全部定时任务;
        · 自托管实例的租户 —— 同一张全量表(实例里全局 = 本租户),同一个组件、同一份行;
        · 中心托管的租户 —— 只有「六合彩封盘与开奖」一行,数字只算本租户(服务端 `tenantLotteryCronRow`)。
      */}
      {d?.cron && (
        <Card title={audience === 'central' ? '与本租户相关的定时任务' : '后台定时任务'} size="small" style={{ marginTop: 16 }}
          extra={<Text type="secondary">{audience === 'platform'
            ? '全部由「定时任务调度循环」驱动(worker 进程里的独立循环)—— 上方那张卡一停,下面全部停'
            : audience === 'instance'
              ? '全部由本实例 worker 进程里的「定时任务调度循环」驱动 —— 上方那张卡一停,下面全部停'
              : '这些任务由平台统一运行;这里只列与本租户有关的,数字只算本租户'}</Text>}>
          {/*
            调度器整体没跑时,逐行说明会是同一句话 —— 那不是信息,是噪音。
            根因说一次就够,放在这里;逐行只留短句。(2026-08-03 实机验收改)
          */}
          {/* 横幅教的是「去服务器上起 worker」—— 中心托管的租户起不了平台的进程,那一行自己会说「由平台运行」,不挂横幅。 */}
          {audience !== 'central' && (d.cron ?? []).length > 0 && (d.cron ?? []).every((c) => !c.lastRunAt) && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }}
              message="调度器没有在运行"
              description={`下面 ${(d.cron ?? []).length} 条定时任务一条都没有执行过 —— 它们全部由「定时任务调度循环」驱动。在服务器上启动 npm run worker 之后,这里会陆续变绿。`} />
          )}
          {/* 列宽之和 240+120+120+90+170+240 = 980,小于 1350 屏的容器宽(实测 1053)——
              antd 会把各列按比例拉伸填满容器,所以不留白也不横滚(实测 1060 时多出 7px 横滚条)。
              **不写 'max-content'**(admin-design 明令):那会让表格宽度恒等于列宽和、
              不跟容器走,同屏各页宽度当场不齐。 */}
          <Table<CronRow> rowKey="key" size="middle" pagination={false} scroll={{ x: 980 }}
            columns={cronCols} dataSource={d.cron ?? []}
            locale={{ emptyText: <AdminEmpty text="读不到任何定时任务 —— 这不代表它们正常,是这一页取数失败了,请联系技术" /> }} />
        </Card>
      )}

      {/*
        ── 覆盖缺口度量(2026-09-04 战役 T07;PRD §3.4 + D-5)────────────────────
        本页其余卡片回答的是「进程活没活」。这两张表回答的是另一类问题:
        **有些事实压根不产生行,所以现有的补漏机制在结构上发现不了它**。
        · 上面那张:三方的整局结算事件缺了 → 那一局的返佣一分不计;
        · 下面那张:冲正里没追回来的量(其中两项是 PO 已拍板接受的,只要求可见)。
        **两张表各自独立取数、各自独立出错**,不合并 —— 合并的话一张空了另一张跟着看不见。
        **只度量,不自动补计提**(PRD §2 非目标)。
      */}
      <Card size="small" style={{ marginTop: 16 }} title="三方整局结算缺口 · 按厂牌 · 返佣覆盖"
        extra={<Text type="secondary">{gapLoading ? '统计中…' : gaps ? gapWindowLabel(gaps.windowDays) : ''}</Text>}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          推广返佣自 2026-09-17 起<b>按下线每日有效投注结算</b>,不再依赖整局结算事件;这张表仍然有用:
          「按局触发」的活动与缺局监控还读整局结算。「只在派彩时给信号」的厂牌
          (cryptogame 全部、EliteHubz 的 JILI/JDB)全输局不产生任何行——补计任务(10 分钟一轮)
          会把这类局的「输光了」补成一条结算事件,③④⑤⑥⑦⑧ 六列反映补计的覆盖情况;
          有独立完结动词的厂牌(如 PRGM)出现缺口 = 对方没发完结,要找供应商核对。
          宽限期随各供应商自己的「悬单判定小时数」(平台接入面配置);整局被撤销的注不算(那本就不该计提)。
        </Paragraph>
        {gaps?.error && <Alert type="error" showIcon style={{ marginBottom: 12 }} message="这两张表取数失败" description={`显示的不是「零缺口」,是查不到 —— ${gaps.error}`} />}
        {gaps?.overflow && <Alert type="warning" showIcon style={{ marginBottom: 12 }}
          message="数据量超出本面板的扫描上限,本次不出数"
          description="宁可不出数,也不给一个偏大的缺口数 —— 少读到一条结算事件就会多出一个假缺口。处置二选一:把统计窗口改短(界面上那个天数),或者把它改成离线统计任务。" />}
        <Table<GapVendorRow> rowKey={(r) => `${r.provider}-${r.vendor ?? 'none'}`} size="middle" pagination={false} scroll={{ x: 1380 }}
          columns={gapCols} dataSource={gaps?.vendors ?? []}
          locale={{ emptyText: <AdminEmpty text={gapLoading ? '统计中…' : `最近 ${gaps?.windowDays ?? ''} 天没有已过宽限期的三方注单 —— 这不是故障,是这段时间没有三方下注`} /> }} />
      </Card>

      <Card size="small" style={{ marginTop: 16 }} title="冲正里没追回的量 · 只留痕"
        extra={<Text type="secondary">{gaps ? `最近 ${gaps.windowDays} 天共 ${gaps.reversalEvents} 次冲正留痕` : ''}</Text>}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          一笔注被撤销时,打码 / VIP 经验 / 推广返佣 / 打码返水 四样要逐样撤回来。
          下面三个数是「没撤干净」的三种形态,<b>处置完全不同,所以分三行,不合并成一个「异常数」</b>:
          前两行是已经拍过板的接受项(只要求看得见),最后一行是真的要有人去查。
        </Paragraph>
        <Table<GapMetricRow> rowKey="key" size="middle" pagination={false} scroll={{ x: 950 }}
          columns={reversalCols} dataSource={gaps?.reversal ?? []}
          locale={{ emptyText: <AdminEmpty text={gapLoading ? '统计中…' : '读不到冲正留痕 —— 这不代表没有,是这一段取数失败了'} /> }} />
      </Card>

      <Card size="small" style={{ marginTop: 16 }} title={audience === 'platform' ? '平台需要常驻的服务' : '本租户需要常驻的服务'}>
        {(() => {
          // 「谁来跑」由 `runBy` 表达,不再从命令字符串反推(2026-09-02)。
          // 分两组渲染:自己要跑的给可复制的命令;平台跑的**也给出命令**,只是标明不用自己起
          // —— 知道它是什么,与知道该不该自己去起,是两件事。
          // 此前中心化形态下租户在这一页**连扫链命令都看不到**(命令被写成
          // `(由平台…承载)`,再被 `startsWith('(')` 过滤掉),而实例重启后心跳没起来时,
          // 运营正是在这一页找「怎么把它起回来」。
          const mine = platformSvcs.filter((s) => s.runBy === 'tenant' && s.command);
          const byPlatform = platformSvcs.filter((s) => s.runBy === 'platform' && s.command);
          return (
            <>
              {mine.length === 0 && byPlatform.length === 0 && (
                <Paragraph type="secondary" style={{ marginBottom: 0 }}>没有需要常驻的服务。</Paragraph>
              )}
              {mine.length > 0 && (
                <ul style={{ marginBottom: 8, paddingInlineStart: 20 }}>
                  {mine.map((s) => (
                    <li key={s.key}>
                      <Text strong>{s.name}</Text>{' '}
                      <Text code copyable={{ text: s.command }}>{s.command}</Text> —— <Text type="secondary">{s.detail}</Text>
                    </li>
                  ))}
                </ul>
              )}
              {byPlatform.length > 0 && (
                <>
                  <Paragraph type="secondary" style={{ marginBottom: 6 }}>
                    以下由<b>平台</b>运行,你不需要自己起 —— 命令列在这里只是让你知道它是什么、出问题时该找谁:
                  </Paragraph>
                  <ul style={{ marginBottom: 0, paddingInlineStart: 20 }}>
                    {byPlatform.map((s) => (
                      <li key={s.key}>
                        <Text strong>{s.name}</Text>{' '}
                        <Text code copyable={{ text: s.command }}>{s.command}</Text>{' '}
                        <Tag>由平台运行</Tag> —— <Text type="secondary">{s.detail}</Text>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          );
        })()}
      </Card>
    </div>
  );
}
