'use client';
import { useEffect, useState, useCallback, useRef } from 'react';
import { Alert, App } from 'antd';
import { STATUS_LABEL, type DrawStatus } from '@/lib/lotteryDrawActions';
import { useServerPage, applyPageParams, pageBeyondEnd, type ServerPageState } from '@/components/admin';

// 六合彩后台几页共用的类型、状态文案、取数与「彩种未启用」提醒。
// (2026-09-11 战役「六合彩修复」T14 拆页,D-164)这些原来都长在 `LotteryClient.tsx` 里;
// 拆成「期次管理」「开奖管理」两页之后两页都要用,**收在这一处,不许各写一份**。
// 放在 `admin/lottery/` 下是沿用既有先例:注单页的敞口 / 报表(`LotteryReports.tsx`)也住在这里、被兄弟页 import。

export type PlayConfig = { enabled: boolean; odds: Record<string, number>; minCents: number; maxCents: number; maxOptionCents?: number };
export type YearMapping = { startAt: string; zodiacYear: string; wuxing: Record<string, number[]> };
export interface Config {
  enabled: boolean; plays: Record<string, PlayConfig>; zodiacYear: string;
  wuxing: Record<string, number[]>; yearMappings: YearMapping[]; reviewersRequired: number; maxSelections: number;
  zodiacNumbers?: Record<string, number[]>; effectiveZodiacYear?: string;
}
export interface Draw {
  id: string; issue: string; status: string; closeAt: string; openAt: string | null;
  /** 期号占位:0 = 占着期号;≥1 = 开盘前作废、已让出期号(同一期号可以重建)。 */
  issueSlot: number;
  /** 开奖日期(`YYYY-MM-DD`,香港 UTC+8 的日历日)。服务端已对存量空值兜底,页面原样显示。 */
  drawDate: string | null;
  confirmedBy: string | null; confirmedAt: string | null;
  normals: number[]; special: number | null;
  enteredBy: string | null; reviewers: string[]; reviewersRequired: number;
  betCount: number; betCents: string; payoutCents: string; settledAt: string | null;
  plays?: Record<string, PlayConfig>; // 本期赔率快照
  /**
   * 封盘后作废的待确认申请(T02;**T15 起它就是一张 `lottery.void` 审批单**,不再是期次表上的三列)。
   * `byMe` 由服务端算好 —— 撤回只有提交人本人能点、批准只有别人能点,而页面拿不到当前操作员 id。
   */
  voidRequest: {
    approvalId: string; byLabel: string; byMe: boolean; at: string; reason: string;
  } | null;
}

// 状态标签:**文案来自纯表 `STATUS_LABEL`**(服务层的拒绝理由说的是同一个词),这里只配颜色。
// 各写一份的后果是「后台标签写『待录入』、接口报错说『已封盘』」,运营对不上。
const STATUS_COLOR: Record<string, string> = {
  DRAFT: 'gold', SCHEDULED: 'cyan', OPEN: 'green', CLOSED: 'orange', ENTERED: 'blue',
  SETTLING: 'purple', SETTLED: 'default', VOIDED: 'red', REVERSED: 'volcano',
};
export const STATUS: Record<string, { c: string; t: string }> = Object.fromEntries(
  Object.entries(STATUS_COLOR).map(([k, c]) => [k, { c, t: STATUS_LABEL[k as DrawStatus] ?? k }]),
);

/**
 * 期次管理与开奖管理都读 `/api/admin/lottery`,但**要的不是同一份**(T09,口径在 `lotteryDrawListSpec`):
 *  · `page`(期次管理)= 服务端分页的一页,翻到最后一页就是最早那一期;
 *  · `review`(开奖管理)= 待录号 / 待审核 / 结算中的**全部**期次 —— 待办表不许被第一页截掉。
 * 原来两页共用「最近 100 期」,第 101 期以后在两页上一起消失。
 */
export function useLotteryAdmin(view: 'page' | 'review', opts: { hideVoided?: boolean } = {}) {
  // 「隐藏已作废」只对期次管理那一页有意义(开奖管理的待办里本来就没有已作废)。
  // 它进了 `load` 的依赖:开关一拨,`load` 换一个、下面那个 effect 按新条件重取一次(末页越界由 pageBeyondEnd 退回)。
  const hideVoided = view === 'page' && opts.hideVoided === true;
  // 提示走 `App.useApp()`(D-179):静态 `message` 在开发构建下每动作打一条 antd 告警,
  // 而「零 console 报错」是后台的收尾判据 —— 一条常驻噪音会把别人的真报错埋掉。
  const { message } = App.useApp();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [draws, setDraws] = useState<Draw[]>([]);
  const [loading, setLoading] = useState(true);
  const { state: page, setState: setPage } = useServerPage();
  // 当前页记在 ref 里:`load` 会被当成 `reload` 交给工具栏与「结算中」轮询,它的引用不能跟着页码变 ——
  // 跟着变的话,取数回来一写总数就换一个新 `load`,挂在它上面的 effect 再取一次,没完没了。
  const pageRef = useRef<ServerPageState>(page);
  // 每次渲染同步(`test/serverPageReload.test.ts` ② 钉的形状):不同步的 ref 与闭包一样是旧值。
  pageRef.current = page;

  /** 不带参数 = 按当前页重取(各种动作之后的刷新);带参数 = 翻到那一页。 */
  const load = useCallback(async (to?: { page: number; pageSize: number }) => {
    const want: ServerPageState = { ...pageRef.current, ...(to ?? {}) };
    setLoading(true);
    try {
      const fetchView = async (p: ServerPageState) => {
        const qs = view === 'review' ? new URLSearchParams({ view: 'review' }) : applyPageParams(new URLSearchParams(), p);
        if (hideVoided) qs.set('hideVoided', '1');
        const j = await fetch(`/api/admin/lottery?${qs.toString()}`).then((r) => r.json());
        if (!j.ok) throw new Error(j.error);
        return j.data as { config: Config; draws: Draw[]; total: number };
      };
      let data = await fetchView(want);
      let at = want;
      // 停在末页刷新、而末页已经不存在时退回新的末页(与资金列表同一个写法)。
      if (view !== 'review') {
        const back = pageBeyondEnd(want, data.total);
        if (back !== null) { at = { ...want, page: back }; data = await fetchView(at); }
      }
      pageRef.current = { ...at, total: data.total };
      setPage(pageRef.current);
      setCfg(data.config); setDraws(data.draws);
    } catch (e) { message.error(e instanceof Error ? e.message : '加载失败'); }
    finally { setLoading(false); }
  }, [message, view, setPage, hideVoided]);
  useEffect(() => { void load(); }, [load]);

  return { cfg, draws, loading, load, page };
}

/** 「彩种未启用」提醒:建期与开奖两件事都受它影响,所以两页都挂(配置没回来之前也显示,与拆页前一致)。 */
export function LotteryDisabledAlert({ cfg }: { cfg: Config | null }) {
  if (cfg?.enabled) return null;
  return (
    <Alert
      type="warning" showIcon style={{ marginBottom: 16 }}
      message="彩种未启用,玩家端看不到六合彩"
      description={<>到「六合彩配置」页打开「启用彩种」。<b>要两道闸都开玩家才看得到</b>:彩种启用 + 在「游戏上架」页把六合彩上架。已建的期次会先存着。</>}
    />
  );
}
