import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit, writePendingApprovalAudit } from '@/lib/audit';
import {
  loadLotteryConfig, listDrawsPage, listReviewQueueDraws, searchDrawIssues, createDraw,
  closeDueDraws, openDueDraws, enforceSingleOpen,
} from '@/lib/lottery';
import { updateLotteryConfigLocked } from '@/lib/lotteryConfigStore';
import { gateLotteryPlaysRelax, relaxGateOpen, type PlaysRelaxSave } from '@/lib/relaxGate';
import { diffLotteryPlays, type LotteryRelaxScope } from '@/lib/lotteryRelaxSpec';
import { relaxSummaryText } from '@/lib/controlRelaxSpec';
import { summarizeChanges } from '@/lib/configAudit';
import { tenantById } from '@/lib/tenant';
import {
  zodiacNumbers, resolveYearMapping, playsSchema, drawDateOrFallback, isDrawDate, normalizeConfig,
  yearMappingsSaveCheck, type LotteryConfigShape, type PlayConfig,
} from '@/lib/lotteryConfig';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { reviewersShortfall } from '@/lib/lotteryDrawActions';
import { pendingVoidRequestsByDraw } from '@/lib/lotteryVoidRequests';
import { countPermissionHolders } from '@/lib/permissionHolders';
import { isValidLotteryBet } from '@/lib/lotteryValidBet';
import { parseDrawListQuery } from '@/lib/lotteryDrawListSpec';

// 展示用生肖号码按**当前时刻**解析生效的农历年映射(**宽容版**:没配也不许 500)。
// 建期那条路走的是严格版 `requireYearMapping(cfg, drawDate)` —— 按**本期开奖日期**解析、漏配拒建。
function configView(cfg: LotteryConfigShape) {
  const effective = resolveYearMapping(cfg, new Date());
  return { ...cfg, effectiveZodiacYear: effective.zodiacYear, zodiacNumbers: zodiacNumbers(effective.zodiacYear) };
}

// 后台六合彩:GET 按 `view` 取期次或配置;POST 建期(**一次一期**,2026-09-12 T21);PUT 保存配置。全部租户级(tenantOnly)。
//
// GET 要哪一份由调用方**显式说**(T09,口径在 `lotteryDrawListSpec`):
//   不带 / `page` = 期次管理的一页 · `review` = 开奖管理的全部待办 · `issues` = 注单页期号搜索 · `config` = 只要配置。
// 原来一律给「最近 100 期」,第 101 期以后在期次页、冲正、待办表、注单页期号下拉里同时消失。
export async function GET(req: Request) {
  try {
    // GET 只读期次列表+配置:建期/录入/审核三种角色都要看(录入人/审核人无 manage 权也要能拉列表干活),
    // 与页面守卫一致——三权限任一放行;写操作(POST 建期 / PUT 配置)仍收敛到 lottery.manage。
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    if (!(hasPermission(operator, 'lottery.manage') || hasPermission(operator, 'lottery.enter') || hasPermission(operator, 'lottery.review'))) {
      return jsonError('无权限', 403);
    }
    const tid = operator.tenantId!;
    const query = parseDrawListQuery(new URL(req.url).searchParams);
    // 认不出来的 view 直接拒:回落成「第一页」的话,拼错一个字的调用方会静默只拿到 20 期。
    if (query.view === 'invalid') return jsonError(`不认识的取数方式 view=${query.raw}`);
    // 配置页只要配置:不碰期次,也不跑下面的自愈(它不显示期次状态)。
    if (query.view === 'config') return jsonOk({ config: configView(await loadLotteryConfig(tid)) });
    // 注单页期号下拉:按期号搜,不给全量;打全期号的那一期一定在结果里。
    if (query.view === 'issues') return jsonOk(await searchDrawIssues(tid, query.q));

    // 读列表前先收敛过期期次(OPEN→CLOSED)。调度器 lottery-tick 挂在扫链 worker 的 tick 上,
    // worker 没起时期次会卡在「投注中」而无法录入——这里自愈,后台状态不依赖 worker。
    await closeDueDraws(tid);
    // 同一时刻只卖一期:先把并存的在售期收敛掉(历史数据可能有多期 OPEN),再让排队的下一期顶上。
    await enforceSingleOpen(tid);
    await openDueDraws(tid);

    const [cfg, listed] = await Promise.all([
      loadLotteryConfig(tid),
      query.view === 'review'
        ? listReviewQueueDraws(tid).then((rows) => ({ rows, total: rows.length }))
        : listDrawsPage(tid, query.page, undefined, { hideVoided: query.hideVoided }),
    ]);
    const draws = listed.rows;

    // 注数/投注额/派彩**实时聚合**:betCount/betCents 列只在结算时回写,未结算期次一直是 0。
    // 只算有效注(`lotteryValidBet`,与结算回写期次那一份同一个判定)。只对**这一次取出来的期次**算(一页 / 全部待办)。
    const agg = draws.length
      ? await prisma.lotteryBet.groupBy({
        by: ['drawId', 'status'],
        where: { tenantId: tid, drawId: { in: draws.map((d) => d.id) } },
        _sum: { amountCents: true, payoutCents: true }, _count: true,
      })
      : [];
    const live = new Map<string, { count: number; bet: bigint; payout: bigint }>();
    for (const r of agg) {
      if (!isValidLotteryBet(r.status)) continue;
      const cur = live.get(r.drawId) ?? { count: 0, bet: 0n, payout: 0n };
      cur.count += r._count;
      cur.bet += r._sum.amountCents ?? 0n;
      cur.payout += r._sum.payoutCents ?? 0n;
      live.set(r.drawId, cur);
    }

    // 待确认的作废申请(T15 起来源是**未结的 `lottery.void` 审批单**,不再是 LotteryDraw 上那三列)。
    // **一次批量查**,不逐行查 —— 期次列表一页最多 100 行,而这一页 5 秒轮询一次。
    // 发起人的显示名取审批单上提交时固化的那一份:操作员事后改名 / 被删号也说得出是谁。
    const voidRequests = await pendingVoidRequestsByDraw(tid, draws.map((d) => d.id));

    return jsonOk({
      config: configView(cfg),
      // 总数按**全集**算(期次管理页脚「共 N 条」),不是这一页的条数。
      total: listed.total,
      ...(query.view === 'page' ? { page: query.page.page, pageSize: query.page.pageSize } : {}),
      draws: draws.map((d) => {
        const l = live.get(d.id) ?? { count: 0, bet: 0n, payout: 0n };
        const vr = voidRequests.get(d.id) ?? null;
        return {
          id: d.id, issue: d.issue, status: d.status, closeAt: d.closeAt, openAt: d.openAt,
          // ≥1 = 开盘前作废、已让出期号(同一期号可能已重建出一期新的),页面据此标「已让出期号」。
          issueSlot: d.issueSlot,
          // 开奖日期(UTC+8 日历日字符串)。存量为空时退到「该期 closeAt 那一天」——
          // 与玩家端、与回填脚本同一条兜底,不在页面里另算一次。
          drawDate: drawDateOrFallback(d.drawDate, d.closeAt),
          confirmedBy: d.confirmedBy, confirmedAt: d.confirmedAt,
          normals: d.drawNumbers, special: d.specialNumber, enteredBy: d.enteredBy,
          reviewers: d.reviewedBy, reviewersRequired: d.reviewersRequired,
          betCount: l.count, betCents: l.bet, payoutCents: l.payout, settledAt: d.settledAt,
          plays: d.plays, // 本期赔率快照(供「本期赔率」编辑器加载)
          // 封盘后作废的待确认申请(T02;T15 起是一张审批单)。`byMe` 是**服务端算好的**:
          // 「撤回」只有提交人本人能点、「批准」只有别人能点,而页面拿不到当前操作员 id,
          // 各自猜的话两个按钮迟早对不上引擎那条判定。
          voidRequest: vr
            ? { approvalId: vr.approvalId, byLabel: vr.requestedByLabel, byMe: vr.requestedBy === operator.id, at: vr.requestedAt, reason: vr.reason }
            : null,
        };
      }),
    });
  } catch (e) {
    return handleError(e);
  }
}

// 建期 = **一个期次一个对象**(2026-09-12 T21,PO 定)。
// 原来收 `draws[]` 循环建 —— 而「一行一个期号」这种输入形态带不了各自的开奖日期。
// ⚠️ 这个 schema **不许再退回数组**:退回去就等于又有一条「一批期次共用一个开奖日期」的路,
// 而那正是本单要消灭的近似。`test/lotteryDrawDate.test.ts` 两个方向钉住。
const createSchema = z.object({
  issue: z.string().min(1),
  drawDate: z.string().refine(isDrawDate, '开奖日期应为 YYYY-MM-DD'),
  closeAt: z.string(),
  openAt: z.string().optional(),
});

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('lottery.manage', { tenantOnly: true });
    const tid = operator.tenantId!;
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;
    const closeAt = new Date(d.closeAt);
    if (isNaN(closeAt.getTime())) return jsonError(`截止时间无效:${d.issue}`);
    const openAt = d.openAt ? new Date(d.openAt) : null;
    if (openAt && isNaN(openAt.getTime())) return jsonError(`开盘时间无效:${d.issue}`);
    const row = await createDraw(tid, { issue: d.issue, drawDate: d.drawDate, closeAt, openAt });
    // 审计**动作名保留** `lottery.createDraws`(对外资产,改名会让既有审计查询断档);
    // 只有 metadata 从「一批期号」改成这一期。五行回退那条警示同批进审计,不只发给当前这个人。
    await writeAudit({
      tenantId: tid, actorLabel: operator.email, action: 'lottery.createDraws',
      metadata: { issue: row.issue, drawDate: row.drawDate, warnings: row.warnings },
    });
    // `warnings` 要原样透出给页面(`message.warning` 且不自动消失)—— 只在服务端 console.warn
    // 就是静默失败的标准形态(Q-3 = A 要的是运营**看得见**)。
    return jsonOk({ id: row.id, issue: row.issue, drawDate: row.drawDate, warnings: row.warnings });
  } catch (e) {
    return handleError(e);
  }
}

/** 模板那一档的放松路径前缀。常量化是为了让路由与审计说的是同一个 scope。 */
const LOTTERY_CONFIG_SCOPE: LotteryRelaxScope = { kind: 'config' };

// 配置保存:总开关 / 每玩法赔率+限额 / 映射 / 审核人数。
const configSchema = z.object({
  enabled: z.boolean().optional(),
  // 每玩法赔率 + 限额:引用唯一那份玩法配置校验(与期次接口同一份,盘点 #1)。
  plays: playsSchema.optional(),
  zodiacYear: z.string().optional(),
  wuxing: z.record(z.array(z.number().int().min(1).max(49))).optional(),
  // 按农历年映射:每条 { startAt(ISO), zodiacYear, wuxing };服务层再规范化(过滤/排序/校验生肖)。
  yearMappings: z.array(z.object({
    startAt: z.string(),
    zodiacYear: z.string(),
    wuxing: z.record(z.array(z.number().int().min(1).max(49))),
  })).optional(),
  reviewersRequired: z.number().int().min(1).max(10).optional(),
  maxSelections: z.number().int().min(2).max(20).optional(),
});

export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('lottery.manage', { tenantOnly: true });
    const tid = operator.tenantId!;
    const parsed = configSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const patch = parsed.data as Partial<LotteryConfigShape>;
    // 年界间隔校验与直调服务层同一份(不合格整份不写)。
    const spans = yearMappingsSaveCheck(patch);
    if (!spans.ok) return jsonError(spans.message);

    // ── 放松管控:按叶子路径拆开(T13c,PRD §3.3「六合彩这两类不在租户配置里」)─────────
    // 这一页保存的不只是赔率 —— 总开关、审核人数、映射、生肖年都在同一次请求里。
    // **只有放松的那几个玩法路径转审批,其余立即生效**(不这么拆的话,一次同时含收紧与放松的保存
    // 会把收紧也押到批准之后,等于拖慢加固)。闸开不开按**改前**的租户配置判。
    const gateOpen = relaxGateOpen((await tenantById(tid))?.config);
    let gated: PlaysRelaxSave | null = null;
    let beforePlays: Record<string, PlayConfig> = {};
    const merged = await updateLotteryConfigLocked(tid, async (cur) => {
      beforePlays = structuredClone(cur.plays);
      const wanted = normalizeConfig({ ...cur, ...patch });
      // 拆分 / 还原 / 锁内建单 —— 建单走独立连接、立刻可见,于是第二个并发保存拿到锁之后看得到它。
      gated = await gateLotteryPlaysRelax({
        tenantId: tid, operator, before: beforePlays, next: wanted.plays, scope: LOTTERY_CONFIG_SCOPE, gateOpen,
      });
      return { ...wanted, plays: gated.plays };
    });
    const g = gated as PlaysRelaxSave | null;
    // **改前改后进审计**(PRD §3.3「改前改后」):原来这里只记 `{ enabled }` ——
    // 「谁把特码赔率从 1:48 调到 1:98」在审计里查不到,而那是庄家敞口里最贵的一格。
    const changes = diffLotteryPlays(beforePlays, merged.plays, LOTTERY_CONFIG_SCOPE, g?.weakenedApplied ?? []);
    const weakened = g?.weakenedApplied ?? [];
    await writeAudit({
      tenantId: tid, actorLabel: operator.email, action: 'lottery.saveConfig',
      targetType: 'Tenant', targetId: tid,
      metadata: {
        enabled: merged.enabled,
        summary: summarizeChanges(changes),
        changes,
        ...(weakened.length > 0
          ? { weakened: true, weakenedPaths: weakened.map((w) => w.path), weakenedLabels: weakened.map((w) => w.label) }
          : {}),
      },
    });
    if (g?.submitted) {
      await writePendingApprovalAudit({
        tenantId: tid, actorLabel: operator.email, action: 'lottery.saveConfig',
        targetType: 'Tenant', targetId: tid,
        approvalId: g.submitted.id, requiredCount: g.submitted.requiredCount,
        metadata: {
          weakened: true,
          weakenedPaths: g.pending.map((i) => i.path),
          summary: relaxSummaryText(g.pending),
        },
      });
    }
    // 审核人数凑不齐的提示(T04):**先保存、再算、只提示不拦**。只在这次提交带了人数时算 ——
    // 「默认赔率模板」那一页保存时不带它,在那里弹一句审核人数的提示是答非所问。
    // 人数按本租户算(`countPermissionHolders` 只查 `tid` 的操作员),判定口径在纯层。
    const warnings: string[] = [];
    if (parsed.data.reviewersRequired !== undefined) {
      const w = reviewersShortfall(merged.reviewersRequired, await countPermissionHolders(tid, 'lottery.review'));
      if (w) warnings.push(w);
    }
    // `applied` / `pendingApproval` 的形状与两个租户配置保存接口一致 ——
    // 页面用的是同一个共用提示函数(`notifyTenantSave`),形状各起一套等于那一页要另写解读代码。
    return jsonOk({
      ok: true,
      warnings,
      applied: changes.map((c) => c.path),
      pendingApproval: g?.submitted
        ? {
            id: g.submitted.id,
            requiredCount: g.submitted.requiredCount,
            approverHint: g.submitted.approverHint,
            items: g.pending.map((i) => ({ path: i.path, label: i.label, from: i.from, to: i.to })),
          }
        : null,
    });
  } catch (e) {
    return handleError(e);
  }
}
