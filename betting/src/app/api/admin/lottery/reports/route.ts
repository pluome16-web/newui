import { adminScope } from '@/lib/adminScope';
import { z } from 'zod';
import { drawExposure, drawExposureOptions } from '@/lib/lotteryReports';
import { drawReportOverview, drawReportPlays, drawReportPlayers, drawReportDetail, findDrawByIssue } from '@/lib/lotteryDrawReport';
import { QUICK_RANGES } from '@/lib/lotteryDrawReportSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 六合彩运营统计报表(只读,tenant 作用域)。view 分发:
//   exposure 盘中敞口看板(默认期次或 ?drawId=)· exposure-options 敞口看板的全部投注项(drawId 必填,服务端分页)
//   期次数据报表(PRD 2026-09-17-lottery-draw-report):draw-overview 总览 · draw-plays 玩法 · draw-players 玩家(服务端分页)
//   · draw-detail 单期复盘 · draw-issue 期号查期次。旧的 pnl / plays / numbers / players / tempo 已删,请求返回「未知报表视图」。
// 权限:lottery.manage(盘中敞口是设赔率者的风控依据;分析类同管理层口径)。
const optionsQuery = z.object({
  drawId: z.string().min(1),
  family: z.enum(['special', 'normal', 'combo']).optional(),
  play: z.string().max(32).optional(),
  q: z.string().max(64).optional(),
  sort: z.enum(['maxPayout', 'stake']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeQuery = z.object({
  quick: z.enum(QUICK_RANGES).optional(),
  from: DAY.optional(),
  to: DAY.optional(),
});
const playersQuery = rangeQuery.extend({
  sort: z.enum(['turnover', 'net', 'package']).default('turnover'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('lottery.manage', { tenantOnly: true });
    const tid = operator.tenantId!;
    const { searchParams } = new URL(req.url);
    const view = searchParams.get('view') ?? 'exposure';
    const params = Object.fromEntries([...searchParams].filter(([, v]) => v !== ''));

    switch (view) {
      case 'exposure': return jsonOk(await drawExposure(tid, searchParams.get('drawId') || undefined));
      case 'exposure-options': {
        const p = optionsQuery.safeParse(Object.fromEntries([...searchParams].filter(([, v]) => v !== '')));
        if (!p.success) return jsonError('参数不正确:期次必填,每页最多 100 条');
        const { drawId, ...q } = p.data;
        return jsonOk(await drawExposureOptions(tid, drawId, q));
      }
      case 'draw-overview': case 'draw-plays': {
        const r = rangeQuery.safeParse(params);
        if (!r.success) return jsonError('区间参数不正确');
        return jsonOk(view === 'draw-overview' ? await drawReportOverview(tid, r.data) : await drawReportPlays(tid, r.data));
      }
      case 'draw-players': {
        const r = playersQuery.safeParse(params);
        if (!r.success) return jsonError('参数不正确:每页最多 100 条');
        const { sort, page, pageSize, ...rest } = r.data;
        return jsonOk(await drawReportPlayers(tid, rest, { sort, page, pageSize }));
      }
      case 'draw-detail': {
        const drawId = searchParams.get('drawId');
        if (!drawId) return jsonError('期次必填');
        return jsonOk(await drawReportDetail(tid, drawId));
      }
      case 'draw-issue': {
        const issue = (searchParams.get('issue') ?? '').trim();
        if (!issue || issue.length > 32) return jsonError('请输入期号');
        // 查不到返回 `null` 而不是 404:这是运营输错期号,不是请求出错 —— 404 会在浏览器控制台留一条红字,
        // 而「零 console 报错」是后台收尾判据(实机撞到)。页面拿到 null 自己提示。
        return jsonOk(await findDrawByIssue(tid, issue));
      }
      default: return jsonError('未知报表视图');
    }
  } catch (e) {
    return handleError(e);
  }
}
