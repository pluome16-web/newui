'use client';
import { useEffect, useState } from 'react';
import { App, Button, Modal, Form, Input, DatePicker, Tag, Space, Popconfirm, Tooltip, Typography, Switch } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { AdminTable, AdminEmpty, AdminPageHeader, fmtUsd, usdCell, useAdminTime, serverPagination, type ServerPageState } from '@/components/admin';
import { COL, COL_NAME } from '@/lib/adminColumnWidths';
import { type Config, type Draw, type PlayConfig, STATUS, useLotteryAdmin, LotteryDisabledAlert } from '../lottery/LotteryShared';
import {
  canDrawAction, isVoidPending, STATUS_LABEL, VOID_REASON_MAX, type DrawStatus,
} from '@/lib/lotteryDrawActions';
// 生肖年 / 五行的判定**全仓只有一份**(`lotteryConfig` 是纯模块,前后端共用)。
// 这一页显示的「本期生肖年」必须与服务端建期时快照进 `mappings` 的值来自**同一个函数** ——
// 前端另写一份判定就是第二来源,而那正是关卡验收 F-1 抓到的形态(守卫答不出哪份是对的)。
import { requireYearMapping, lotteryDayOf } from '@/lib/lotteryConfig';
// 「修改期次」每个状态能改哪几格、已封盘填截止 = 重开投注:判定只在纯层一份,页面不写状态 if。
import { rescheduleFields, closeAtReopens, ISSUE_MAX, type RescheduleField } from '@/lib/lotteryRescheduleSpec';
import { ZODIAC_LABEL, WUXING_LABEL, WUXING_KEYS, type Zodiac, type Wuxing } from '@/lib/lotteryRules';
// 编辑器标签按本期开奖日期那一年(不读配置顶层的五行)
import { drawEditorLabels } from '@/lib/lotteryAdminView';
import { TenantDateTimePicker } from '@/components/admin/TenantDateTimePicker';
import { useIsomorphicLayoutEffect } from '@/components/admin/isomorphicLayoutEffect';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';
import { OddsEditor } from '../lottery/OddsEditor';

const { Text } = Typography;

// 期次管理(2026-09-11 战役「六合彩修复」T14 从「开奖管理」拆出,D-164)。
// **只搬家、不改任何动作的行为**:下面的 DrawsTab 与拆页前逐字相同;录入 / 审核留在「开奖管理」。
/** 「隐藏已作废」开关记在本浏览器(只是个人查看偏好;读写失败一律按默认打开)。 */
const HIDE_VOIDED_KEY = 'admin.lotteryDraws.hideVoided';

export function LotteryDrawsClient({ canManage }: { canManage: boolean }) {
  // 「隐藏已作废」默认打开(PO 2026-09-24 选它替代「删除作废期次」:只筛选,数据不删)。
  // 挂载后再读本地偏好:首屏按默认渲染,避免服务端与浏览器首帧不一致。
  const [hideVoided, setHideVoided] = useState(true);
  useEffect(() => {
    try { if (window.localStorage.getItem(HIDE_VOIDED_KEY) === '0') setHideVoided(false); } catch { /* 读不到按默认 */ }
  }, []);
  const toggleHideVoided = (on: boolean) => {
    setHideVoided(on);
    try { window.localStorage.setItem(HIDE_VOIDED_KEY, on ? '1' : '0'); } catch { /* 写不进去只影响下次打开 */ }
  };
  // 服务端分页(T09):翻到最后一页就是最早那一期,作废照常点得到。
  const { cfg, draws, loading, load, page } = useLotteryAdmin('page', { hideVoided });

  return (
    <div>
      <AdminPageHeader
        title="期次管理"
        desc="建期、确认本期赔率并开盘、修改期次(官方延期)、封盘、作废。封盘后的录号与审核在「开奖管理」页;彩种开关、默认赔率模板与限额在「六合彩配置」页。"
      />
      <LotteryDisabledAlert cfg={cfg} />
      <DrawsTab
        draws={draws} cfg={cfg} canManage={canManage} reload={load} page={page} goTo={load}
        hideVoided={hideVoided} onHideVoided={toggleHideVoided}
      />
      {loading && !cfg && <div style={{ padding: 24 }}>加载中…</div>}
    </div>
  );
}

/**
 * 这一行**一个按钮都没有**的时候说清为什么(2026-09-12 包 A 验收 F-2)。
 *
 * ⚠️ 不许留一个空格子:一格里元素的数量随数据变是「整页看着乱」的头号根因(admin-design),
 * 而且空着的操作格看起来像「按钮没加载出来」,运营会去刷新。开奖管理页对「结算中」早就渲染了
 * 同款占位,这一页漏了 —— 同一条规矩做了一处漏一处,正是纪律 ②⁷ 的形态。
 *
 * 文案按**这一页**的语境写(这一页管建期 / 赔率 / 开盘 / 封盘 / 作废),
 * 别照抄开奖管理页那句 —— 那一页的语境是录号与审核。
 */
function noActionHint(st: DrawStatus): string {
  if (st === 'SETTLING') {
    return '结算中:派彩由后台任务自动完成(通常一分钟内)。这期间本期不接受任何人工操作 —— 手动介入会和后台任务抢同一期,那是重复派彩的入口。';
  }
  if (st === 'VOIDED') return '本期已作废,投注本金已全额退回玩家 —— 终态,没有后续操作。开盘前作废的期次已让出期号,可用同一期号重建。';
  if (st === 'REVERSED') return '本期已整期冲正,投注与派彩都已撤销 —— 终态,没有后续操作。';
  if (st === 'SETTLED') return '本期已开奖 —— 终态,没有后续操作。';
  return `期次当前是「${STATUS_LABEL[st] ?? st}」,此时没有可做的操作。`;
}

/**
 * 建期表单里**当场显示**这个开奖日期解析出来的生肖年与五行(2026-09-12 T21 护栏之二)。
 *
 * PO 选的是「年界仍以运营配的为准、不内置春节表」,代价是「运营把那一天填错」这一档 ——
 * 它**看得见、改得了**,前提是运营在提交前真的看得到解析结果。这一块就是那个前提。
 *
 * ⚠️ 判定走 `requireYearMapping`(与服务端 `createDraw` **同一个纯函数**),这里只负责渲染。
 * 漏配那一年时它返回 null —— 页面要说得出去哪补,与服务端的拒绝理由是同一句话,
 * 否则运营会看到「页面说没配、提交后报另一套说法」。
 */
function CreateDrawPreview({ cfg, drawDate: day }: { cfg: Config | null; drawDate?: string }) {
  if (!cfg || !day) return null;
  const m = requireYearMapping(cfg, day);
  // 拒绝理由**原样取纯层那一句** —— 与服务端拒建时抛出的是同一句话。
  // 各写各的话,运营会看到「页面说没配、提交后报另一套说法」,而他没法判断该信哪一个。
  if (!m.ok) {
    return (
      <Text type="danger" style={{ display: 'block', marginBottom: 16 }}>
        {m.message}(按这个开奖日期建期会被拒绝)
      </Text>
    );
  }
  return (
    <div style={{ marginBottom: 16 }}>
      <Text>本期生肖年:<b>{ZODIAC_LABEL[m.zodiacYear as Zodiac] ?? m.zodiacYear}</b></Text>
      <div style={{ marginTop: 4 }}>
        {WUXING_KEYS.map((w) => (
          <Text key={w} type="secondary" style={{ display: 'block' }}>
            {WUXING_LABEL[w as Wuxing]} {(m.wuxing[w] ?? []).map((n) => String(n).padStart(2, '0')).join(' ') || '—'}
          </Text>
        ))}
      </div>
      {m.wuxingFallback && (
        <Text type="warning">
          {day.slice(0, 4)} 年的映射没有填五行号码 —— 建期不会被拦下,但本期会按<b>系统默认五行</b>快照,请到「六合彩配置」页补齐。
        </Text>
      )}
    </div>
  );
}

// 本期赔率编辑的初值:模板(含新键默认值)← 本期快照覆盖。旧期快照缺逐选项键时用模板值预填,
// 保存即把完整键集写回本期,避免编辑器出现一排 0。
function mergedDrawPlays(d: Draw, cfg: Config | null): Record<string, PlayConfig> {
  const base = cfg?.plays ?? {};
  const out: Record<string, PlayConfig> = {};
  for (const p of Object.keys(base)) {
    const dp = d.plays?.[p];
    out[p] = { ...base[p], ...(dp ?? {}), odds: { ...base[p].odds, ...(dp?.odds ?? {}) } };
  }
  return out;
}

// ── 期次管理 ────────────────────────────────────────────────
/**
 * 「本期还没开卖」= 这一刻**开得了盘**(草稿 / 待开盘两档)。
 *
 * ⚠️ 这里原来是页面自己列的一份状态集合常量,而赔率弹窗的 `onPublish` 给不给正是**按它**
 * 决定的 —— 那是「按状态决定某个动作可不可用」的第二份来源,与动作表今天恰好一致、明天就未必
 * (2026-09-12 包 A 验收 F-1 把守卫改成枚举式之后当场扫出来的)。现在问同一张表,
 * 页面里不再留任何状态集合常量。
 */
const notYetOpen = (status: string) => canDrawAction(status as DrawStatus, 'publish', { voidPending: false });

/**
 * 期次表的列宽(T09,后台规范:每列写 `width`、取档位、`scroll.x` = 列宽之和)。
 * **一列一个键,列定义里只许引用这里**;横滚宽度由这张表加出来,所以加一列忘了登记,守卫会红
 * (`test/lotteryDrawList.test.ts` 数的是「列数 = 键数」且每列都引用了这张表)。
 * 开奖日期是 `YYYY-MM-DD` 日历日,没有专门的日期档,借标签档 120;开奖号码最长形如
 * `12 23 34 45 46 49 + 10`,借名称档 180;操作列最宽的一行是「作废待确认」标签 + 「等审核人…确认」那句话。
 */
const DRAW_COL = {
  // 期号借名称档:开盘前作废的行在期号后面带「· 已让出期号」(同一期号可能已重建出一期新的)。
  issue: COL_NAME, status: COL.tag, openAt: COL.datetime, drawDate: COL.tag, closeAt: COL.datetime,
  numbers: COL_NAME, betCount: COL.num, betCents: COL.money, payoutCents: COL.money, pnl: COL.money, ops: COL.ops(4),
} as const;
const DRAW_SCROLL_X = Object.values(DRAW_COL).reduce((a, b) => a + b, 0);

export function DrawsTab({ draws, cfg, canManage, reload, page, goTo, hideVoided, onHideVoided }: {
  draws: Draw[]; cfg: Config | null; canManage: boolean; reload: () => void;
  /** 服务端分页的当前页与总数;`goTo` 翻页(切每页条数也走它)。 */
  page: ServerPageState; goTo: (to: { page: number; pageSize: number }) => void;
  /** 「隐藏已作废」开关(打开时列表与总数都不含已作废期次)。 */
  hideVoided: boolean; onHideVoided: (on: boolean) => void;
}) {
  const T = useAdminTime();
  const { message } = App.useApp();
  const [open, setOpen] = useState(false);
  const [oddsForId, setOddsForId] = useState<string | null>(null);
  // 作废弹窗:两档共用一个(`void` = 一个人直接作废;`voidRequest` = 封盘后发起、等另一人确认)。
  // **两档都必须填原因**(D-171)—— 原因会原样发给本期所有下过注的玩家。
  const [voidFor, setVoidFor] = useState<{ draw: Draw; action: 'void' | 'voidRequest' } | null>(null);
  const [form] = Form.useForm();
  // 开奖日期默认跟着截止时间走(按 **UTC+8** 那一天),**运营手改之后不再被覆盖**。
  // 这个「改没改过」必须自己记 —— 拿「当前值等不等于默认值」去猜的话,运营手动选到
  // 与默认相同的那一天之后,再改截止时间又会被冲掉,而他明明动过。
  const [drawDateTouched, setDrawDateTouched] = useState(false);
  // ⚠️ 表单里存的是 **`YYYY-MM-DD` 字符串**,不是 Dayjs(见下面那个 Form.Item 的
  // `getValueProps` / `normalize`):它本来就是个日历日字符串(Q-1 = A),
  // 存 Dayjs 等于在表单里多放一次时区解释,提交时还要再 `.format()` 回去。
  //
  // ⚠️ **勘误(2026-09-12 实机)**:这一段原先还写着「换成字符串是为了消掉控制台那条
  // `There may be circular references`」—— **那句话是错的,换完它照样出现**。
  // 真正的出处与本页的值是什么类型无关:rc-field-form 去比**新旧 meta 对象**
  // (`Field.js` 的 `isEqual(this.metaCache, meta)`),rc-util 的 `isEqual` 把见过的对象丢进 refSet
  // (只加不删),同一个数组第二次撞上就误判成循环引用;它是**库层的误报、每次页面加载只打一条**。
  // ⚠️ 勘误(2026-09-13 实机,方案戊):原写「任何 form.setFieldValue 都会触发」「全仓另有 6 处 setFieldsValue 同样会打」,两句都不对。
  // 只有**单数** setFieldValue 会打 —— 它经 setFields 传两个新空数组,而旧 meta 的 errors 与 warnings 共用 EMPTY_ERRORS;
  // 复数 setFieldsValue 把两项都设回 EMPTY_ERRORS,结构上走不到,那 6 处实测 0 条。
  // 所以下面带出开奖日期改用复数;守卫 `test/noSingularSetFieldValue.test.ts` 禁 src 里再出现单数。
  // 记在这里是因为:验收判据是「零 console 报错」,而下一个人看到这条会先怀疑这一页。
  const drawDateWatch = Form.useWatch<string | undefined>('drawDate', form);
  const [voidForm] = Form.useForm();
  // 修改期次弹窗(PRD 2026-09-24):哪几格可改由 `rescheduleFields(状态)` 决定。
  const [resFor, setResFor] = useState<Draw | null>(null);
  const [resForm] = Form.useForm();
  const [resSaving, setResSaving] = useState(false);
  const oddsFor = draws.find((d) => d.id === oddsForId) ?? null;
  // 本期赔率编辑器的生肖 / 五行标签按**这一期的开奖日期**那一年(T08;原来读配置顶层 = 旧年的五行)。
  const oddsLabels = oddsFor && cfg ? drawEditorLabels(cfg, oddsFor) : null;

  const post = async (id: string, body: Record<string, unknown>) =>
    fetch(`/api/admin/lottery/draws/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

  const saveDrawOdds = async (plays: Record<string, PlayConfig>) => {
    const j = await post(oddsForId!, { action: 'setOdds', plays });
    // 调高本期赔率 / 调高或取消上限会转成一张「放松管控」审批单(T13c):共用提示会说清
    // 「哪几项在等谁批、批准前仍是旧值」并回读 —— 不说的话运营看到「已保存」而赔率没变。
    if (!j.ok) { notifyTenantSaveError(new Error(j.error), '保存失败', message); return; }
    notifyTenantSave(j.data, '本期赔率已保存', reload, message);
  };
  // 确认赔率并开盘:先落本期赔率,再 publish(服务端校验赔率完整 + 同时只卖一期)。
  // **同时带「发布」与「调高赔率」时:发布立即生效(按原赔率开售),调高的赔率进审批**(PRD §3.3)。
  const publishDraw = async (plays: Record<string, PlayConfig>) => {
    const j = await post(oddsForId!, { action: 'publish', plays });
    if (!j.ok) { notifyTenantSaveError(new Error(j.error), '开盘失败', message); return; }
    notifyTenantSave(j.data, j.data.status === 'OPEN' ? '已开盘,玩家可投注' : '赔率已确认;当前有在售期次,本期排队等候自动开盘', reload, message);
    setOddsForId(null);
  };

  // 建期 = **一次一期**(2026-09-12 T21,PO 定):期号 / 开奖日期 / 截止时间一组一组填。
  // 原来是「每行一个期号」的多行批量 —— 加了逐期的开奖日期之后,那种输入形态带不了各自的日期。
  const create = async () => {
    // 同上:建期弹窗也是这个形态(存量),顺手一起收掉 —— 同一个文件里留一半更糟。
    const v = await form.validateFields().catch(() => null);
    if (!v) return;
    // 截止 / 开盘在表单里已经是 **UTC 时刻的 ISO 串**,由 `TenantDateTimePicker` 按租户时区换好(T08)。
    // 原来是 `(v.closeAt as Dayjs).toISOString()` —— 按运营电脑所在时区解释,换台电脑截止时间就漂。
    const body = {
      issue: String(v.issue).trim(),
      drawDate: String(v.drawDate),
      closeAt: String(v.closeAt),
      openAt: v.openAt ? String(v.openAt) : undefined,
    };
    const j = await fetch('/api/admin/lottery', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    if (!j.ok) return message.error(j.error, 8);
    message.success(`已建草稿 ${j.data.issue}(开奖日 ${j.data.drawDate})— 确认赔率后才会开盘`);
    // 五行回退那条警示:**不自动消失**(0 = 不自动关),运营必须真的看到。
    for (const w of (j.data.warnings ?? []) as string[]) message.warning(w, 0);
    // 回到第一页再取:列表按创建时间倒序,新建的这一期在第一页。停在别的页刷新的话,
    // 下面推出来的赔率编辑器在当前页里找不到这一期,弹窗就不出现。
    setOpen(false); form.resetFields(); setDrawDateTouched(false); goTo({ page: 1, pageSize: page.pageSize });
    // 建期不等于开卖:直接把这一期的赔率编辑器推到运营面前,逼着看一眼再开盘。
    if (j.data.id) setOddsForId(j.data.id as string);
  };
  // 成功提示可以是固定一句,也可以按接口回包算。
  const act = async (
    id: string, action: string,
    okMsg: string | ((data: unknown) => { level: 'success' | 'warning'; text: string; duration?: number }),
    extra?: Record<string, unknown>,
  ) => {
    const j = await post(id, { action, ...extra });
    if (!j.ok) return message.error(j.error, 8);
    const n: { level: 'success' | 'warning'; text: string; duration?: number } =
      typeof okMsg === 'string' ? { level: 'success', text: okMsg } : okMsg(j.data);
    message[n.level](n.text, n.duration); reload();
  };
  // 作废 / 申请作废:原因必填,提交后由服务层再校验一次(只在前端拦等于没拦)。
  //
  // ⚠️ `validateFields()` 校验不过时是 **reject**,而 antd 的 `onOk` 不接这个 promise ——
  // 不 catch 的话每按一次「原因没填就提交」控制台就多一条 `Uncaught (in promise)`
  // (2026-09-12 实机数出来的)。红字提示本来就已经显示了,这里静默返回即可。
  // 「零 console 报错」是后台的收尾判据,而一条常驻噪音会把别人的真报错埋掉。
  const submitVoid = async () => {
    const v = await voidForm.validateFields().catch(() => null);
    if (!v) return;
    const { draw, action } = voidFor!;
    const reason = String(v.reason ?? '').trim();
    // 发起之后的提示要说清**下一步该去哪等**:只说「已提交」的话,运营会不知道去哪确认。
    // 不点名具体批准人(D-394 ①:名单里可能混着已被强制两步验证挡在后台外、实际批不了的账号)。
    const okMsg: string | ((data: unknown) => { level: 'success' | 'warning'; text: string; duration?: number }) =
      action === 'void'
        ? (draw.betCount > 0 ? '已作废并全额退款,已通知本期玩家' : '已作废')
        : () => ({
          level: 'success',
          text: '已发起作废申请,需另一名有审核权的同事批准,可在「开奖管理」页确认',
          duration: 8,
        });
    await act(draw.id, action, okMsg, { reason });
    setVoidFor(null); voidForm.resetFields();
  };
  // 只把**真的改了**的格子发出去:没改的不带,服务端按「没有要修改的内容」拒,运营知道自己什么都没动。
  const submitReschedule = async () => {
    const v = await resForm.validateFields().catch(() => null);
    if (!v || !resFor) return;
    const fields = rescheduleFields(resFor.status as DrawStatus);
    const body: Record<string, unknown> = { action: 'reschedule' };
    if (fields.includes('issue') && String(v.issue ?? '').trim() !== resFor.issue) body.issue = String(v.issue ?? '').trim();
    if (fields.includes('drawDate') && v.drawDate && v.drawDate !== resFor.drawDate) body.drawDate = v.drawDate;
    if (fields.includes('closeAt') && v.closeAt && new Date(v.closeAt).getTime() !== new Date(resFor.closeAt).getTime()) body.closeAt = v.closeAt;
    if (fields.includes('openAt')) {
      const next = v.openAt ? new Date(v.openAt).getTime() : null;
      const cur = resFor.openAt ? new Date(resFor.openAt).getTime() : null;
      if (next !== cur) body.openAt = v.openAt ?? null;
    }
    setResSaving(true);
    try {
      const j = await post(resFor.id, body);
      if (!j.ok) { message.error(j.error, 8); return; }
      const r = j.data as { issue: string; reopen: boolean; backToDraft: boolean; warnings: string[] };
      message.success(r.reopen ? `第 ${r.issue} 期已重新开放投注` : `第 ${r.issue} 期已修改`);
      // 五行缺配 / 退回草稿:**不自动消失**(0 = 不自动关),与建期那条警示同一个处理。
      for (const w of r.warnings ?? []) message.warning(w, 0);
      setResFor(null); resForm.resetFields(); reload();
    } finally { setResSaving(false); }
  };
  // 回填放在 layout effect 里、等弹窗里的 <Form> 挂上之后(后台规范「弹窗是另一种子形状」):
  // 在点击处回填会撞上 Form 还没挂的那一刻,控制台留一条「not connected to any Form element」。
  // 用复数 setFieldsValue(单数会让 rc-field-form 误报 circular references,见上面 drawDateWatch 那段)。
  // 已封盘那一格是「重新开放投注至」,默认留空 = 只改开奖日期;其余状态预填当前截止时间。
  useIsomorphicLayoutEffect(() => {
    if (!resFor) return;
    resForm.setFieldsValue({
      issue: resFor.issue, drawDate: resFor.drawDate ?? undefined,
      closeAt: closeAtReopens(resFor.status as DrawStatus) ? undefined : resFor.closeAt,
      openAt: resFor.openAt ?? undefined,
    });
  }, [resFor, resForm]);
  const resFields: readonly RescheduleField[] = resFor ? rescheduleFields(resFor.status as DrawStatus) : [];
  const resReopens = resFor ? closeAtReopens(resFor.status as DrawStatus) : false;
  return (
    <>
      {/* 建期按钮在列表工具栏左侧(后台规范「新建类主操作」:建出来的那一期就出现在这张表里)。
          分页在服务端(T09):原来前端翻的是接口给的最近 100 期,第 101 期以后在这页上不存在。 */}
      <AdminTable reload={reload} rowKey="id" dataSource={draws}
        // 列表工具栏左侧:建期(新建类主操作)+「隐藏已作废」开关(默认打开,只筛选不删数据)。
        // 不给 Space / Switch 传 size:AdminTable 的守卫把表格开头一段里的 size= 都算成「表格自己传了密度」。
        headerTitle={(
          <Space wrap>
            {canManage && <Button type="primary" onClick={() => setOpen(true)}>建期</Button>}
            <Switch checked={hideVoided} onChange={onHideVoided} aria-label="隐藏已作废" />
            <Text>隐藏已作废</Text>
          </Space>
        )}
        pagination={serverPagination(page, (p, ps) => goTo({ page: p, pageSize: ps }))}
        scroll={{ x: DRAW_SCROLL_X }}
        columns={[
          // 开盘前作废让出了期号的行:期号后面带一句说明(同一格恒定一个元素,只是文字多几个字)。
          { title: '期号', dataIndex: 'issue', width: DRAW_COL.issue, ellipsis: true, render: (v: string, d) => (d.issueSlot > 0 ? `${v} · 已让出期号` : v) },
          { title: '状态', dataIndex: 'status', width: DRAW_COL.status, render: (s) => <Tag color={STATUS[s]?.c}>{STATUS[s]?.t ?? s}</Tag> },
          { title: '开盘时间', dataIndex: 'openAt', width: DRAW_COL.openAt, render: (v, d) => d.status === 'SCHEDULED' || d.status === 'DRAFT' ? (v ? T.cell(v) : '上期封盘后') : '—' },
          // 开奖日期:**原样显示那个日历日字符串,不按各自时区再换算一次** ——
          // 换算会让同一期在不同租户后台显示成不同的日子(它是香港那边的日期,不是谁的本地时间)。
          // 与截止时间(按租户时区显示时刻)并排不冲突,两者本来就是两件事。
          { title: '开奖日期', dataIndex: 'drawDate', width: DRAW_COL.drawDate, render: (v: string | null) => v ?? '—' },
          { title: '截止时间', dataIndex: 'closeAt', width: DRAW_COL.closeAt, render: (v) => T.cell(v) },
          { title: '开奖', width: DRAW_COL.numbers, ellipsis: true, render: (_, d) => d.special != null ? `${d.normals.join(' ')} + ${d.special}` : '—' },
          { title: '注数', dataIndex: 'betCount', width: DRAW_COL.betCount },
          { title: '投注额', dataIndex: 'betCents', width: DRAW_COL.betCents, align: 'right', render: (v: string) => usdCell(v) },
          { title: '派彩', dataIndex: 'payoutCents', width: DRAW_COL.payoutCents, align: 'right', render: (v: string) => usdCell(v) },
          { title: '盈亏', width: DRAW_COL.pnl, render: (_, d) => { const p = Number(d.betCents) - Number(d.payoutCents); return <Text type={p >= 0 ? 'success' : 'danger'}>{fmtUsd(p)}</Text>; } },
          {
            // 「这一刻能做什么」**一律问 `canDrawAction`**(T02):按钮、服务层前置判断、
            // 服务状况页的补救文案读的是同一张表。各写一份 if 的后果已经付过一次代价 ——
            // 服务状况页教运营「去后台录号或作废」,而封盘后作废按钮根本不存在。
            title: '操作', width: DRAW_COL.ops, fixed: 'right', render: (_, d) => {
              if (!canManage) return null;
              const st = d.status as DrawStatus;
              const ctx = { voidPending: isVoidPending(st, d.voidRequest?.approvalId ?? null) };
              const can = (a: Parameters<typeof canDrawAction>[1]) => canDrawAction(st, a, ctx);
              const items: React.ReactNode[] = [];
              if (can('publish')) items.push(
                // 与同一格里别的按钮同一个尺寸:默认尺寸会把这一行撑高几像素,整张表行高就不齐了(T09 实机量出来的)。
                <Button key="odds" size="small" type="primary" onClick={() => setOddsForId(d.id)}>
                  {d.status === 'DRAFT' ? '确认赔率并开盘' : '改赔率 / 重新开盘'}
                </Button>,
              );
              if (can('close')) items.push(
                <Popconfirm key="close" title="立即封盘?封盘后玩家不能再投注/撤单,可开始录入开奖;排队中的下一期会自动开盘。" onConfirm={() => act(d.id, 'close', '已封盘,可录入开奖')}>
                  <Button size="small" type="primary" ghost>封盘</Button>
                </Popconfirm>,
              );
              if (can('setOdds') && !can('publish')) items.push(
                <Button key="odds2" size="small" onClick={() => setOddsForId(d.id)}>本期赔率</Button>,
              );
              if (can('reschedule')) items.push(
                <Button key="resched" size="small" onClick={() => setResFor(d)}>修改期次</Button>,
              );
              // 作废(单人档)与申请作废(封盘后)走同一个弹窗 —— 两档都要填原因(D-171)。
              if (can('void')) items.push(
                <Button key="void" danger size="small" onClick={() => setVoidFor({ draw: d, action: 'void' })}>作废</Button>,
              );
              if (can('voidRequest')) items.push(
                <Button key="voidReq" danger size="small" onClick={() => setVoidFor({ draw: d, action: 'voidRequest' })}>申请作废</Button>,
              );
              // 已有待确认申请:标出来 + 只有发起人本人能撤回(确认 / 驳回在「开奖管理」页)。
              if (ctx.voidPending) {
                items.push(
                  <Tooltip key="pending" title={`发起人 ${d.voidRequest?.byLabel ?? '—'};原因:${d.voidRequest?.reason ?? '—'}`}>
                    <Tag color="volcano">作废待确认</Tag>
                  </Tooltip>,
                );
                items.push(d.voidRequest?.byMe
                  ? (
                    <Popconfirm key="withdraw" title="撤回这条作废申请?撤回后本期照常录号 / 审核。" onConfirm={() => act(d.id, 'voidWithdraw', '已撤回作废申请')}>
                      <Button size="small">撤回申请</Button>
                    </Popconfirm>
                  )
                  : <Text key="whose" type="secondary">等审核人在「开奖管理」确认</Text>,
                );
              }
              // 一个按钮都没有时(结算中 / 已作废 / 已冲正)**恒定渲染一个「—」**,不留空格子。
              return items.length
                ? <Space wrap>{items}</Space>
                : <Tooltip title={noActionHint(st)}><Text type="secondary">—</Text></Tooltip>;
            },
          },
        ]}  locale={{ emptyText: <AdminEmpty text="还没有期次 —— 点「建期」开出第一期,玩家才能下注" /> }}/>
      <Modal
        open={!!resFor} onCancel={() => { setResFor(null); resForm.resetFields(); }} onOk={submitReschedule}
        confirmLoading={resSaving} destroyOnHidden
        title={`修改期次 · ${resFor?.issue ?? ''}`} okText={resReopens ? '保存' : '保存修改'}
      >
        <Form form={resForm} layout="vertical">
          {resFields.includes('issue') && (
            <Form.Item name="issue" label="期号" rules={[{ required: true, whitespace: true, message: '请填期号' }, { max: ISSUE_MAX }]}>
              <Input />
            </Form.Item>
          )}
          {resFields.includes('drawDate') && (
            <Form.Item
              name="drawDate" label="开奖日期(香港时间 UTC+8)" rules={[{ required: true }]}
              extra="官方延期时改这里。已有注单的期次(投注中 / 已封盘)不能改到另一个生肖年 —— 那会改变玩家押中的范围,要作废重建。"
              getValueProps={(x) => ({ value: x ? dayjs(x as string) : undefined })}
              normalize={(x: Dayjs | null) => (x ? x.format('YYYY-MM-DD') : undefined)}
            >
              <DatePicker style={{ width: '100%' }} />
            </Form.Item>
          )}
          {resFields.includes('closeAt') && (
            <Form.Item
              name="closeAt"
              label={resReopens ? `重新开放投注至(可选 · ${T.tzLabel})` : `截止投注时间(${T.tzLabel})`}
              rules={resReopens ? [] : [{ required: true }]}
              extra={resReopens
                ? '留空 = 只改开奖日期,已下注单原样等开奖;填了 = 本期重新开卖到这个时刻,玩家可继续下注与撤单(当时不能有别的期次在卖)。'
                : '必须晚于现在。要提前封盘请用「封盘」。'}
            >
              <TenantDateTimePicker style={{ width: '100%' }} />
            </Form.Item>
          )}
          {resFields.includes('openAt') && (
            <Form.Item name="openAt" label={`开盘时间(可选 · ${T.tzLabel})`} extra="留空 = 排到它时(上期封盘后)立即开盘">
              <TenantDateTimePicker style={{ width: '100%' }} />
            </Form.Item>
          )}
        </Form>
      </Modal>
      <Modal
        open={!!voidFor} onCancel={() => { setVoidFor(null); voidForm.resetFields(); }} onOk={submitVoid} destroyOnHidden
        title={voidFor?.action === 'voidRequest' ? `申请作废 · ${voidFor?.draw.issue}` : `作废该期 · ${voidFor?.draw.issue}`}
        okText={voidFor?.action === 'voidRequest' ? '提交申请(待另一人确认)' : '确认作废'}
        okButtonProps={{ danger: true }}
      >
        {voidFor && (
          <>
            <Text type="secondary">
              {voidFor.action === 'voidRequest'
                ? <>本期已封盘,作废要<b>两个人</b>:你发起,另一名有<b>审核权</b>的同事在「开奖管理」页确认后才真的执行。执行时本期 {voidFor.draw.betCount} 张注单全额退回本金。</>
                : voidFor.draw.betCount > 0
                  ? <>将作废本期并<b>全额退回</b>这 {voidFor.draw.betCount} 张注单的本金。此操作不可撤销。</>
                  : <>本期尚未开卖、无注单,作废后不再排队开盘。</>}
            </Text>
            <Form form={voidForm} layout="vertical" style={{ marginTop: 16 }}>
              <Form.Item
                name="reason" label="作废原因"
                rules={[{ required: true, whitespace: true, message: '请填写作废原因' }, { max: VOID_REASON_MAX, message: `不超过 ${VOID_REASON_MAX} 字` }]}
                extra="⚠️ 这段话会原样发给本期所有下过注的玩家,请不要写内部信息。"
              >
                <Input.TextArea rows={3} maxLength={VOID_REASON_MAX} showCount placeholder="例:官方公告本期延期开奖,本期投注全额退回" />
              </Form.Item>
            </Form>
          </>
        )}
      </Modal>
      <Modal
        open={open} onCancel={() => { setOpen(false); form.resetFields(); setDrawDateTouched(false); }} onOk={create}
        title="建期(一次一期)" okText="建期(草稿)" destroyOnHidden
      >
        <Form
          form={form} layout="vertical"
          // 截止时间一变,开奖日期跟着带出来(**除非运营已经手改过**)。
          onValuesChange={(changed: Record<string, unknown>) => {
            if ('drawDate' in changed) { setDrawDateTouched(true); return; }
            // 截止时间在表单里是 UTC 时刻的 ISO 串(`TenantDateTimePicker` 已按租户时区换好)。
            const c = changed.closeAt as string | undefined;
            // 用复数不用单数:单数会让 rc-field-form 误报 circular references 并多触发一次 meta 事件(docs/campaigns/2026-09-13-循环引用告警/task-01 §8)
            if (c && !drawDateTouched) form.setFieldsValue({ drawDate: lotteryDayOf(new Date(c)) });
          }}
        >
          <Form.Item name="issue" label="期号" rules={[{ required: true, whitespace: true, message: '请填期号' }]}>
            <Input placeholder="2026-076" />
          </Form.Item>
          {/* 截止 / 开盘按**租户时区**解释(T08):与列表显示同一个钟,与运营电脑在哪个时区无关。 */}
          <Form.Item name="closeAt" label={`截止投注时间(${T.tzLabel})`} rules={[{ required: true }]}>
            <TenantDateTimePicker style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="drawDate" label="开奖日期(香港时间 UTC+8)" rules={[{ required: true }]}
            extra="默认跟着截止时间自动带出(按香港时间那一天),可改。生肖 / 五行按这一天解析并快照进本期。"
            // 表单里存字符串、只在渲染那一刻转成 Dayjs 给选择器 —— 理由见上面 drawDateWatch 那段注释。
            getValueProps={(v) => ({ value: v ? dayjs(v as string) : undefined })}
            normalize={(d: Dayjs | null) => (d ? d.format('YYYY-MM-DD') : undefined)}
          >
            <DatePicker style={{ width: '100%' }} />
          </Form.Item>
          <CreateDrawPreview cfg={cfg} drawDate={drawDateWatch} />
          <Form.Item name="openAt" label={`开盘时间(可选 · ${T.tzLabel})`} extra="留空 = 排到它时(上期封盘后)立即开盘">
            <TenantDateTimePicker style={{ width: '100%' }} />
          </Form.Item>
          <Text type="secondary">
            建期只落<b>草稿</b>,不开卖。赔率按默认模板预填,运营可改;必须在赔率编辑器点「确认赔率并开盘」才进入排队/开卖。
            同一时刻只卖一期,其余排队,上期封盘后自动开下一期。
          </Text>
        </Form>
      </Modal>
      <Modal open={!!oddsFor} onCancel={() => setOddsForId(null)} footer={null} width={760}
        title={`本期赔率 · ${oddsFor?.issue}`} destroyOnHidden>
        {oddsFor && (
          <>
            {notYetOpen(oddsFor.status)
              ? <Tag color="gold" style={{ marginBottom: 12 }}>本期<b>尚未开卖</b> — 赔率已按默认模板预填,请核对(可改)后点「确认赔率并开盘」。</Tag>
              : <Tag color="orange" style={{ marginBottom: 12 }}>仅改本期,不影响默认模板与其他期次;已下注单按下注时快照的赔率结算,不受影响。</Tag>}
            <OddsEditor
              plays={mergedDrawPlays(oddsFor, cfg)}
              canEdit={canManage} onSave={saveDrawOdds} saveLabel={notYetOpen(oddsFor.status) ? '暂存草稿' : '保存本期赔率'}
              onPublish={notYetOpen(oddsFor.status) ? publishDraw : undefined}
              zodiacNumbers={oddsLabels?.zodiacNumbers} wuxing={oddsLabels?.wuxing} />
          </>
        )}
      </Modal>
    </>
  );
}
