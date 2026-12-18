import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { requirePermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { listTenantGames } from '@/lib/games';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { matchesAdminQuery, type AdminGrantStatus } from '@/lib/adminGameListSpec';
import { subCatOfGames } from '@/lib/gameVendors';

// 平台:**按当前筛选**批量授权 / 取消授权(2026-08-27)。
//
// 为什么必须有:目录 2366 款、15 个厂牌,而平台的决定通常是厂商级或品类级的
// （「这个租户能不能用某厂商的整个库」「这个租户不做真人厅」)。只给单款开关的话,
// 「不给真人厅」要点 121 次 —— 于是没人表达,全平台 9464 条授权全是「允许」。
// 这与租户侧 `api/admin/games/bulk` 是同一件事的两侧,做法照搬那边(它先被治好)。
//
// ── 两种作用域,2026-08-29 用户要求两者并存 ──────────────────────────────────
//   `filter`    = 当前筛选的**命中全集**(含所有分页)。原有能力:按厂商/品类一句话
//                 圈一大片,正是「这个租户不做真人厅」那类决定的粒度。
//   `selection` = 运营**逐个勾出来**的那些。新增:筛不出来的组合(收回某几款、
//                 单独放行几款试玩)此前只能一个个点开关 —— 而那正是这一页最初的病。
//
// ⚠️ **两者必须显式互斥,不许靠推断**(与租户侧批量上架同一形态)。本仓库为这件事栽过:
//    平台侧 `games/category/bulk` 的注释原话是「收筛选条件会让『我勾了 20 款』和
//    『筛出来 399 款』两种理解并存,而两种都会出事故」。所以用 `scope` 做**判别式**:
//    两支的字段各自独立、不可能混,意图写在请求里而不是由服务端猜。
//    靠「有没有传 gameCodes」推断是不行的 —— 前端「按筛选」那条路会传 `grant: 'denied'`,
//    而「没传」和「传了空」在 JSON 里分不出来。
//
// 四条口径,改动时别抹掉:
// ① **筛选与列表 GET 同一份判定**(`matchesAdminQuery`)—— 运营看到「共 N 款」,
//    批量作用的就是那 N 款。各写一遍的形态是按钮说 121、实际动了 119,查不出差在哪。
// ② **filter 那支不收分页参数** —— 它作用于**命中全集**。收了会让人以为只动当前页而
//    实际动全集(或反过来),两种理解都会出事故。按钮文案必须把数字写出来。
// ③ **取消授权会连带让玩家看不见**(可见 = 授权 && 上架),而租户那边的「已上架」
//    标记不动 —— 重新授权后它照旧可见。所以这里**不碰 `published`**:
//    代平台改租户的上架状态,是越过职责边界(而且事后无从还原)。
// ④ **selection 那支的游戏码必须来自这个租户的目录**(`listTenantGames`,与列表 GET
//    同一个读侧)。各写一遍的形态是页面上能勾、提交时说未知游戏。

const ACTION = z.enum(['allow', 'deny']);

const schema = z.discriminatedUnion('scope', [
  z.object({
    scope: z.literal('filter'),
    action: ACTION,
    // 与列表 GET 的筛选参数同名同义。`grant` 也收:运营常做的是
    // 「先筛出未授权的,再全部授权回去」——不收的话那一步表达不出来。
    q: z.string().optional(),
    category: z.string().optional(),
    // 两级筛选:一级 source(聚合商/直连/自研)→ 二级 provider(真实厂商)。
    source: z.string().optional(),
    provider: z.string().optional(),
    grant: z.enum(['all', 'allowed', 'denied'] as const).optional(),
    // ⚠️ **筛选框有几维,这里就要收几维**(2026-09-12 补 `sub`)。此前少收这一维:
    // 页面按「厂商 X · 二级 Y」筛出 399 款、确认框写着 399,而 zod 把 `sub` 静默剥掉,
    // **实际动的是没筛二级的全集**(2361 款)—— 取消授权会让一整批不在筛选里的游戏
    // 对该租户玩家立刻不可见。租户侧 `admin/games/bulk` 2026-08-29 就补齐了,这条没跟上。
    // 少收一维不会报错,只会静默多动一批,而运营是照着按钮上的数字按的。
    // 加新筛选维度时**必须回来加这里**(守卫钉住:与列表 GET 的筛选键集合必须相等)。
    sub: z.string().optional(),
  }),
  z.object({
    scope: z.literal('selection'),
    action: ACTION,
    // 上限 2000:目录当前 2366 款,留一档余量。与其余几个批量接口同一个数。
    gameCodes: z.array(z.string().min(1)).min(1).max(2000),
  }),
]);

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const operator = await requirePermission('tenants.manage');
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const d = parsed.data;

    const tenant = await prisma.tenant.findUnique({ where: { id: params.id } });
    if (!tenant) return jsonError('租户不存在', 404);

    // `listTenantGames` 内部先 `ensureTenantGames`,行齐了才算 —— 否则新游戏不在命中集里。
    // **两条作用域共用这一份**:勾选模式再查一次库的话,两次之间的目录变化会让
    // 回执里的数与列表对不上。
    const games = await listTenantGames(params.id);

    let hits: typeof games;
    let unknown = 0;
    if (d.scope === 'filter') {
      // 二级归属:与列表 GET 同一侧、同一个函数(`subCatOfGames(params.id, …)`)——
      // 各查各的话「按钮上的数」与「实际动的那批」会从二级这一维开始分叉。
      // ⚠️ `subOf` 漏传时 `matchesAdminQuery` 的二级那一维**直接不生效**(不是筛空),
      // 所以「收了 sub 但没传 subOf」与「压根没收 sub」是同一个故障形态。
      const subOf = await subCatOfGames(params.id, games);
      hits = games.filter((g) => matchesAdminQuery(g, {
        q: d.q, category: d.category, provider: d.provider, source: d.source,
        grant: d.grant as AdminGrantStatus | undefined, sub: d.sub,
      }, subOf));
    } else {
      // 去重后再比对目录:同一个码被勾两次不该让「命中数」虚高。
      const asked = [...new Set(d.gameCodes)];
      const want = new Set(asked);
      hits = games.filter((g) => want.has(g.code));
      unknown = asked.length - hits.length;
      // 全都不认识时直接说清楚,而不是返回一个 changed=0 的「成功」——
      // 那会让运营以为已经改完了。
      if (hits.length === 0) return jsonError('这些游戏码都不在该租户的游戏目录里', 404);
    }

    const allow = d.action === 'allow';
    // 只动**状态不同**的:幂等,重按不重写,也让 `changed` 这个数说的是真话。
    const targets = hits.filter((g) => g.allowed !== allow);

    if (targets.length > 0) {
      await prisma.tenantGame.updateMany({
        where: { tenantId: params.id, gameCode: { in: targets.map((g) => g.code) } },
        data: { allowed: allow },
      });
    }
    await writeAudit({
      tenantId: operator.tenantId, actorLabel: operator.email,
      action: allow ? 'tenant.game_allow_bulk' : 'tenant.game_deny_bulk',
      targetType: 'tenant', targetId: params.id,
      // 审计要能回答「那次批量到底动了多少、筛的是什么」——
      // 只记 action 的话,事后看到「批量取消授权」却不知道范围。
      // **作用域一并留痕**:事后看「按筛选收回了 300 款」和「有人勾了 300 款」
      // 是两件性质不同的事,只记数字与筛选条件的话分不出来。
      metadata: d.scope === 'filter'
        ? {
            scope: 'filter', changed: targets.length, matched: hits.length,
            filter: {
              q: d.q ?? '', category: d.category ?? 'all', source: d.source ?? 'all',
              // 二级也要记:不记的话,事后看到「按筛选取消授权 2361 款」却无法还原
              // 运营当时筛的是哪个二级 —— 而那正是「动多了」时唯一能对质的东西。
              provider: d.provider ?? 'all', sub: d.sub ?? 'all', grant: d.grant ?? 'all',
            },
          }
        : {
            scope: 'selection', changed: targets.length, matched: hits.length,
            // 勾选模式留**具体动了哪些码**(截断 50):按筛选那支靠筛选条件就能复现范围,
            // 勾选这支不留码的话,事后完全无从知道动的是哪几款。
            codes: targets.slice(0, 50).map((g) => g.code),
          },
    });
    return jsonOk({
      scope: d.scope,
      matched: hits.length,
      changed: targets.length,
      alreadyInState: hits.length - targets.length,
      unknown,
    });
  } catch (e) {
    return handleError(e);
  }
}
