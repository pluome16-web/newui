'use client';
import { useEffect, useRef, useState } from 'react';
import {
  App, Table, Button, Modal, Form, InputNumber, Tag, Space, Popconfirm, Descriptions, Divider, Tooltip, Typography, Tabs,
} from 'antd';
import { PLAY_BY_CODE } from '@/lib/lotteryRules';
import { AdminEmpty, AdminPageHeader, AdminTable, fmtUsd, usdCell } from '@/components/admin';
import type { ColumnsType } from 'antd/es/table';
import { COL, COL_NAME, sumColumnWidths } from '@/lib/adminColumnWidths';
import { type Draw, STATUS, useLotteryAdmin, LotteryDisabledAlert } from './LotteryShared';
import { HistoryTab } from './HistoryTab';
import { canDrawAction, explainDrawAction, isVoidPending, type DrawStatus } from '@/lib/lotteryDrawActions';
import { settlingHint } from '@/lib/tenantCronSpec';

const { Text } = Typography;

// `selfHosted`:这台机器是不是自托管实例(服务端页面按 `DEPLOYMENT_MODE` 判好传进来 —— 浏览器读不到它)。
// 只用来让「结算中」那格的提示按部署形态说对(T10)。
export function LotteryClient({ canEnter, canReview, canWriteHistory, selfHosted }: { canEnter: boolean; canReview: boolean; canWriteHistory: boolean; selfHosted: boolean }) {
  // 只取待办(T09):待录号 / 待审核 / 结算中的**全部**期次。原来从「最近 100 期」里筛,
  // 一期很早就封盘、一直没录号的期次会从这张待办表里消失。
  const { cfg, draws, loading, load } = useLotteryAdmin('review');

  return (
    <div>
      {/* (2026-07-31 批 4 拆页)原为 1 页 6 Tab:高频运维(建期/录号/审核)与低频配置
          (彩种/赔率/限额)挤在一起,还混着两张统计表。按**使用频率与意图**拆成三处:
          运维 · 「六合彩配置」(上线时配一次)· 敞口与统计并入「六合彩注单」页顶部。
          (2026-09-11 战役「六合彩修复」T14 再拆,D-164)运维这一页又拆成两个菜单:
          · 本页「开奖管理」保留原地址,只放录入 / 审核(三种六合彩权限任一可进);
          · 建期 / 本期赔率 / 开盘 / 封盘 / 作废去了「期次管理」`/admin/lottery-draws`(只给 lottery.manage)。
          T14 时只剩一块内容,所以当时不留 Tabs 容器(拆页纪律 6)。
          (2026-09-13 T15)加「历史开奖」,恢复成两个 Tab(PRD 2026-09-11-lottery-history-and-rules §3.1.1,PO 定位置)。
          「彩种未启用」提醒挂在 Tabs 外面:两块内容都受它影响。 */}
      <AdminPageHeader
        title="开奖管理"
        desc="录入开奖号码,审核通过后期次转「结算中」,派彩由后台任务自动完成(通常一分钟内)。建期、改本期赔率、开盘、封盘、作废在「期次管理」页。「历史开奖」列出全部已开奖期次(正式期次 + 导入的历史);新站没有开奖记录时,可在那里导入官方历史号码给玩家看走势。"
      />
      <LotteryDisabledAlert cfg={cfg} />
      <Tabs
        items={[
          { key: 'review', label: '开奖录入 / 审核', children: <ReviewTab draws={draws} canEnter={canEnter} canReview={canReview} reload={load} selfHosted={selfHosted} /> },
          { key: 'history', label: '历史开奖', children: <HistoryTab canWrite={canWriteHistory} /> },
        ]}
      />
      {loading && !cfg && <div style={{ padding: 24 }}>加载中…</div>}
    </div>
  );
}

/**
 * 「点不动的按钮 + 说得出为什么」。
 *
 * ⚠️ **disabled 的元素不触发鼠标事件,所以 `<Tooltip><Button disabled/></Tooltip>` 的提示根本不弹**
 * (2026-09-12 T02 实机撞到:hover 上去什么都没有)。antd 的写法是外面包一层 `span` 承接 hover,
 * 里面那颗按钮 `pointerEvents: 'none'`。**别把这里改回裸的 Tooltip 包 Button** ——
 * 改回去之后页面看起来一模一样,只是运营再也不知道为什么点不动
 * (admin-design:「一个点不动又不说话的按钮,运营只会以为页面坏了」)。
 */
function DisabledWithReason({ reason, children }: { reason: string; children: React.ReactNode }) {
  return (
    <Tooltip title={reason}>
      <span style={{ display: 'inline-block', cursor: 'not-allowed' }}>{children}</span>
    </Tooltip>
  );
}

/**
 * 「结算中」是**会自己变**的中间态(T03:审核通过只置 SETTLING,派彩交 `lottery-tick` 续跑),
 * 所以这一页有 SETTLING 行时要自己刷新 —— 不刷的话运营盯着「结算中」不动,只能猜是不是卡住了,
 * 而「以为卡住了就再点一次」正是本单要消灭的形态。
 *
 * 三条口径,少一条就变成常驻打接口:
 * ① **只在页面上真有 SETTLING 行时才轮**(依赖数组里就是这个布尔值,没有 SETTLING 行时
 *    effect 直接返回、连定时器都不建);
 * ② **结算完自动停** —— 结算完那一次取数回来就没有 SETTLING 行了,`settling` 翻 false,
 *    effect 重跑并清掉定时器;
 * ③ **间隔 5 秒**:tick 每 60 秒一轮,再密也拿不到新信息,只是白打接口。
 *
 * 这里刻意**不**做「N 次之后放弃」:真的十分钟还没结完是异常,而那一档由**平台侧**服务状况页
 * 的黄灯负责喊(`cronDegraded` 的 `staleSettling`),不该由这一页安静地停掉刷新。
 * ⚠️ 那盏灯**租户运营看不到**(`serviceHealth` 把 cron 放在 `platform:` 那一路),所以
 * 页面上给运营看的话不许指向它 —— 见下面 SETTLING 那格的占位文案(2026-09-12 包 A 验收 F-3)。
 */
function useSettlingPoll(draws: Draw[], reload: () => void) {
  const { message } = App.useApp();
  const settling = draws.some((d) => d.status === 'SETTLING');
  useEffect(() => {
    if (!settling) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [settling, reload]);

  // **结算完成要明说一声。** 这张表是待办列表(只装待录入 / 待审核 / 结算中),所以一期结算完
  // 就从表里走掉了 —— 运营看到的是「刚才那一行不见了」,而不是「它成了」。实机撞到:
  // 轮询确实把行撤走了,可屏幕上没有任何一处出现过「已开奖」三个字,与「点了之后不知道办没办成」
  // 是同一种焦虑(那正是本单要消灭的东西)。
  // **不把已结算的期次留在表里**:那会让这张待办页变成一份越积越长的历史列表(接口只给待办,T09),
  // 把 T14 拆页的意义抹掉。所以给一条 toast,把「已开奖」这个词说出来。
  const prev = useRef<string[]>([]);
  const issueById = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const now = draws.filter((d) => d.status === 'SETTLING').map((d) => d.id);
    const done = prev.current.filter((id) => !now.includes(id));
    prev.current = now;
    for (const id of done) {
      // 走掉的那一行已经不在 `draws` 里了,所以期号要在它还在的时候记下来。
      const issue = issueById.current.get(id);
      message.success(`${issue ? `${issue} 期` : '本期'}结算完成,状态「已开奖」—— 中奖玩家的奖金已派发`);
    }
    for (const d of draws) issueById.current.set(d.id, d.issue);
  }, [draws, message]);
}

// ── 录入 / 审核 ─────────────────────────────────────────────
/**
 * 待办表的列宽(T09,后台规范:每列写 `width`、取档位、`scroll.x` = 列宽之和)。
 * 一列一个键,列定义里只许引用这里(守卫数「列数 = 键数」)。操作列最宽的一行是
 * 待审核且有作废申请:「审核」+「确认作废」+「驳回作废」三颗按钮。
 */
const REVIEW_COL = {
  issue: COL.tag, status: COL.tag, numbers: COL_NAME, reviewers: COL.num, voidRequest: COL.tag, ops: COL.ops(4),
} as const;
const REVIEW_SCROLL_X = Object.values(REVIEW_COL).reduce((a, b) => a + b, 0);

// 审核弹窗里的「结算预览」:按玩法拆的中 / 和 / 未中注数与派彩。
type PerPlayRow = { play: string; won: number; drawn: number; lost: number; payoutCents: string };
const PER_PLAY_COLS: ColumnsType<PerPlayRow> = [
  { title: '玩法', dataIndex: 'play', width: COL.tag, render: (p: string) => PLAY_BY_CODE.get(p)?.label ?? p },
  { title: '中', dataIndex: 'won', width: COL.num }, { title: '和', dataIndex: 'drawn', width: COL.num }, { title: '未中', dataIndex: 'lost', width: COL.num },
  { title: '派彩', dataIndex: 'payoutCents', width: COL.money, align: 'right', render: (v: string) => usdCell(v) },
];

export function ReviewTab({ draws, canEnter, canReview, reload, selfHosted }: { draws: Draw[]; canEnter: boolean; canReview: boolean; reload: () => void; selfHosted: boolean }) {
  // **SETTLING 也留在这张表里**(T03)。审核通过之后期次进「结算中」,原来这张表只筛
  // CLOSED / ENTERED —— 后置结算之后那一行会在运营眼前**凭空消失**几十秒再出现在别处,
  // 比不动更糟。它没有任何人工动作(动作表对 SETTLING 返回空),只是让运营看得见它在走。
  const pending = draws.filter((d) => d.status === 'CLOSED' || d.status === 'ENTERED' || d.status === 'SETTLING');
  useSettlingPoll(draws, reload);
  const { message } = App.useApp();
  const [enterFor, setEnterFor] = useState<Draw | null>(null);
  const [preview, setPreview] = useState<{ draw: Draw; data: { pendingBets: number; totalBetCents: string; totalPayoutCents: string; perPlay: PerPlayRow[]; numbers: { normals: number[]; special: number } } } | null>(null);
  const [form] = Form.useForm();

  const submitEnter = async () => {
    // `validateFields()` 校验不过是 reject,而 antd 的 onOk 不接它 —— 不 catch 每次都在
    // 控制台留一条 `Uncaught (in promise)`(2026-09-12 实机数出来的,存量同形态)。
    const v = await form.validateFields().catch(() => null);
    if (!v) return;
    const normals = [v.n1, v.n2, v.n3, v.n4, v.n5, v.n6].map(Number);
    const j = await fetch(`/api/admin/lottery/draws/${enterFor!.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'enter', normals, special: Number(v.special) }) }).then((r) => r.json());
    if (!j.ok) return message.error(j.error);
    message.success('已录入,待审核'); setEnterFor(null); form.resetFields(); reload();
  };
  const openPreview = async (d: Draw) => {
    const j = await fetch(`/api/admin/lottery/draws/${d.id}`).then((r) => r.json());
    if (!j.ok) return message.error(j.error);
    setPreview({ draw: d, data: j.data });
  };
  const review = async (id: string, action: 'review' | 'reject') => {
    const j = await fetch(`/api/admin/lottery/draws/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }).then((r) => r.json());
    if (!j.ok) return message.error(j.error, 8);
    // `settling` 与服务层返回的字段同名(T03 把 `settled` 改成了它)—— 改名不是洁癖:
    // 留着旧名字的话,这里永远拿到 undefined,于是**审核通过了却提示「已审核(2/2)」**,
    // 运营会以为没生效、再点一次。
    message.success(action === 'review' ? (j.data.settling ? '审核通过,结算中' : `已审核(${j.data.approvals}/${j.data.required})`) : '已驳回,可重录');
    setPreview(null); reload();
  };
  // 作废申请:确认(执行作废 + 退款 + 通知玩家)/ 驳回。**确认人不能是发起人** ——
  // 页面这里只是不给按钮,真正的判定在服务层锁行复检里(前端拦等于没拦)。
  const voidAct = async (id: string, action: 'voidConfirm' | 'voidReject') => {
    const j = await fetch(`/api/admin/lottery/draws/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) }).then((r) => r.json());
    if (!j.ok) return message.error(j.error, 8);
    if (action === 'voidReject') { message.success('已驳回作废申请,本期照常录号 / 审核'); reload(); return; }
    // 批准走审批引擎,有**三态**(T15):人数配得比 1 高时这一下只是记一票;达标才真的退款;
    // 复检不过(期间被审核通过 / 已结算)落「失败」并说清原因。
    // 只说「已作废」是说假话 —— 运营会以为钱已经退了。
    const d = j.data as { status?: string; approvals?: number; required?: number; failReason?: string };
    if (d.status === 'PENDING') {
      message.success(`已记录你的批准(${d.approvals}/${d.required}),还差 ${Number(d.required ?? 0) - Number(d.approvals ?? 0)} 人批准后才会执行作废`, 8);
    } else if (d.status === 'FAILED') {
      message.error(`批准已记录,但作废没有执行:${d.failReason ?? '期次状态已变化'}`, 10);
    } else {
      message.success('已作废本期:本期注单全额退回本金,已通知下过注的玩家', 8);
    }
    reload();
  };

  return (
    <>
      {/* 待办表不分页:接口给的就是全部待办(T09),分页只会把第 21 期以后的待办藏到第二页去。 */}
      {/* 工具栏左侧给一个表名:刷新钮只在工具栏本来就有东西时才出(2026-09-30,见 `AdminTable`),否则它单独占一行。 */}
      <AdminTable reload={reload} rowKey="id" dataSource={pending} headerTitle="待办期次" pagination={false} scroll={{ x: REVIEW_SCROLL_X }}
        columns={[
          { title: '期号', dataIndex: 'issue', width: REVIEW_COL.issue, ellipsis: true },
          { title: '状态', dataIndex: 'status', width: REVIEW_COL.status, render: (s) => <Tag color={STATUS[s]?.c}>{STATUS[s]?.t ?? s}</Tag> },
          { title: '开奖号码', width: REVIEW_COL.numbers, ellipsis: true, render: (_, d) => d.special != null ? `${d.normals.join(' ')} + ${d.special}` : '—' },
          { title: '审核', width: REVIEW_COL.reviewers, render: (_, d) => d.status === 'ENTERED' ? `${d.reviewers.length}/${d.reviewersRequired}` : '—' },
          {
            // 作废申请这一格**恒定渲染一个元素**(没有申请时是「—」),不随数据消失 ——
            // 一格里元素数量随数据变是「整页看着乱」的头号根因(admin-design)。
            title: '作废申请', width: REVIEW_COL.voidRequest, render: (_, d) => isVoidPending(d.status as DrawStatus, d.voidRequest?.approvalId ?? null)
              ? (
                <Tooltip title={`发起人 ${d.voidRequest?.byLabel ?? '—'};原因:${d.voidRequest?.reason ?? '—'}`}>
                  <Tag color="volcano">作废待确认</Tag>
                </Tooltip>
              )
              : '—',
          },
          {
            title: '操作', width: REVIEW_COL.ops, fixed: 'right', render: (_, d) => {
              const st = d.status as DrawStatus;
              const ctx = { voidPending: isVoidPending(st, d.voidRequest?.approvalId ?? null) };
              // 「这一刻能做什么」问同一张表(服务层用的也是它)。
              const reviewBlocked = explainDrawAction(st, 'review', ctx);
              // 「结算中」这一行**一个人工动作都不给**(动作表对 SETTLING 返回空集):
              // 手动重试会和 `lottery-tick` 抢同一期,而抢过来就是双付的入口。
              // 但**不许留一个空格子** —— 一格里元素数随数据变是「整页看着乱」的头号根因
              // (admin-design),而且空着的操作格看起来像「按钮没加载出来」,运营会去刷新。
              // 恒定渲染一个「—」,并把「为什么没有按钮」说在 tooltip 里。
              if (st === 'SETTLING') {
                return (
                  // 这句话按部署形态说(T10,D-307 / D-308,PRD 2026-09-18-cron-visibility-by-deploy-mode),文案在纯层
                  // `tenantCronSpec.settlingHint`,两种形态都真跑着断(`test/lotteryVoidRequest.test.ts` ⑧″):
                  // · 实例里**不许出现「平台」**(实例里没有平台,结算进程就是本实例的 worker);
                  // · 中心托管下不再说「平台侧会收到告警」—— 积压那一档平台收不到(D-308),
                  //   改为指向本租户服务状况页的六合彩那一行(那一行 D-307 起租户看得到了)。
                  // 勘误:原注释写「不许指向租户看不到的页…那盏灯在平台侧」—— 那个前提已被 D-307 推翻。
                  <Tooltip title={settlingHint(selfHosted)}>
                    <Text type="secondary">—</Text>
                  </Tooltip>
                );
              }
              return (
                <Space wrap>
                  {canDrawAction(st, 'enter', ctx) && canEnter && <Button size="small" type="primary" onClick={() => setEnterFor(d)}>录入开奖</Button>}
                  {st === 'ENTERED' && canReview && (
                    reviewBlocked
                      // 置灰要**写明为什么** —— 一个点不动又不说话的按钮,运营只会以为页面坏了。
                      ? <DisabledWithReason reason={reviewBlocked}><Button size="small" disabled style={{ pointerEvents: 'none' }}>审核</Button></DisabledWithReason>
                      : <Button size="small" onClick={() => openPreview(d)}>审核</Button>
                  )}
                  {canDrawAction(st, 'voidConfirm', ctx) && canReview && (d.voidRequest?.byMe
                    ? (
                      <DisabledWithReason reason="不能批准自己发起的作废申请 —— 请由另一名有审核权的同事确认;要收回它请到「期次管理」页撤回">
                        <Button size="small" danger disabled style={{ pointerEvents: 'none' }}>确认作废</Button>
                      </DisabledWithReason>
                    )
                    : (
                      <Popconfirm
                        title="确认作废本期?"
                        description={<div style={{ maxWidth: 340 }}>将<b>全额退回</b>本期所有注单的本金,期次置「已作废」,并给<b>每个下过注的玩家</b>发一条站内信(含发起人写的原因原文)。此操作不可撤销。</div>}
                        okText="确认作废" okButtonProps={{ danger: true }} cancelText="取消"
                        onConfirm={() => voidAct(d.id, 'voidConfirm')}
                      >
                        <Button size="small" danger>确认作废</Button>
                      </Popconfirm>
                    ))}
                  {canDrawAction(st, 'voidReject', ctx) && canReview && (
                    <Popconfirm title="驳回这条作废申请?驳回后本期照常录号 / 审核。" onConfirm={() => voidAct(d.id, 'voidReject')}>
                      <Button size="small">驳回作废</Button>
                    </Popconfirm>
                  )}
                </Space>
              );
            },
          },
        ]}  locale={{ emptyText: <AdminEmpty text="没有待录入、待审核或结算中的期次 —— 封盘后的期次会出现在这里等录号" /> }}/>

      <Modal open={!!enterFor} onCancel={() => setEnterFor(null)} onOk={submitEnter} title={`录入开奖 · ${enterFor?.issue}`} okText="提交(待他人审核)">
        <Text type="secondary">6 个正码按开出顺序录入,最后录特码。7 个号码不可重复。</Text>
        <Form form={form} layout="inline" style={{ marginTop: 16, gap: 8 }}>
          {['n1', 'n2', 'n3', 'n4', 'n5', 'n6'].map((n, i) => (
            <Form.Item key={n} name={n} label={`正${'一二三四五六'[i]}`} rules={[{ required: true }]}>
              <InputNumber min={1} max={49} style={{ width: 70 }} />
            </Form.Item>
          ))}
          <Form.Item name="special" label="特码" rules={[{ required: true }]}>
            <InputNumber min={1} max={49} style={{ width: 70 }} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal open={!!preview} onCancel={() => setPreview(null)} width={640} footer={null} title={`结算预览 · ${preview?.draw.issue}`}>
        {preview && (
          <>
            <Descriptions bordered size="small" column={1}>
              <Descriptions.Item label="开奖号码">{preview.data.numbers.normals.join(' ')} + <b>{preview.data.numbers.special}</b></Descriptions.Item>
              <Descriptions.Item label="待结算注数">{preview.data.pendingBets}</Descriptions.Item>
              <Descriptions.Item label="本期投注总额">{fmtUsd(preview.data.totalBetCents)}</Descriptions.Item>
              <Descriptions.Item label="预计派彩总额"><b>{fmtUsd(preview.data.totalPayoutCents)}</b></Descriptions.Item>
            </Descriptions>
            <Table size="small" rowKey="play" style={{ marginTop: 12 }} pagination={false}
              dataSource={preview.data.perPlay}
              scroll={{ x: sumColumnWidths(PER_PLAY_COLS) }}
              columns={PER_PLAY_COLS}  locale={{ emptyText: <AdminEmpty text="这一期还没有可编辑的赔率项" /> }}/>
            <Divider />
            <Space>
              <Popconfirm title="确认开奖号码无误,通过并进入结算?" onConfirm={() => review(preview.draw.id, 'review')}>
                <Button type="primary">通过审核</Button>
              </Popconfirm>
              <Button danger onClick={() => review(preview.draw.id, 'reject')}>驳回(号码有误,退回重录)</Button>
            </Space>
            <div style={{ marginTop: 8 }}><Text type="secondary">审核人不能是录入人;达到所需人数后期次转「结算中」,派彩由后台任务自动完成(通常一分钟内),列表会自己刷新。</Text></div>
          </>
        )}
      </Modal>
    </>
  );
}
