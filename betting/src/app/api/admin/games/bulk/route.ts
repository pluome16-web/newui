import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { listTenantGames } from '@/lib/games';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { matchesAdminQuery } from '@/lib/adminGameListSpec';
import { subCatOfGames } from '@/lib/gameVendors';
import type { GameStateFilter } from '@/lib/gameStateSpec';
import { providerStatesMap } from '@/lib/providerConsole';
import { publishGate } from '@/lib/providerConsoleSpec';
import { currencyGates } from '@/lib/providerVendors';
import { vendorCurrencyState, blocksPublish, vendorKeyOf } from '@/lib/providerVendorSpec';

// 租户:按当前筛选**批量**上架/下架(2026-08-17,EliteHubz 批二)。
//
// 为什么必须有:聚合商一次带来 2342 款游戏,逐款点开关不是入口是惩罚 ——
// 没有这个动作,「演示网站上有游戏」永远兑现不了(合入清单 #3:运营点得到吗)。
//
// ── 两种作用域,2026-08-29 用户要求两者并存 ──────────────────────────────────
//   `filter`    = 当前筛选的**命中全集**(含所有分页)。原有能力,一句话圈一大片。
//   `selection` = 运营**逐个勾出来**的那些。新增:筛不出来的组合(挑三款试玩、
//                 上架某几款新游戏)此前只能一个个点开关。
//
// ⚠️ **两者必须显式互斥,不许靠推断**。本仓库为这件事栽过:平台侧 `category/bulk`
//    的注释原话是「收筛选条件会让『我勾了 20 款』和『筛出来 399 款』两种理解并存,
//    而两种都会出事故」。所以这里用 `scope` 做**判别式**(discriminatedUnion):
//    两种模式的字段各自独立、不可能混,意图写在请求里而不是由服务端猜。
//    靠「有没有传 gameCodes」来推断是不行的 —— 前端「按筛选」那条路会传
//    `status: 'all'`,而「都没传」和「传了空」在 JSON 里分不出来。
//
// 三条口径,别在改动时抹掉:
// ① **筛选与列表页同一份判定**(`matchesAdminQuery`)—— 运营看到「共 N 款」,
//    批量作用的就是那 N 款。各写一遍的形态是按钮说 2342、实际动了 2340,查不出差在哪。
// ② **未授权(allowed=false)的跳过并计数,不整批失败** —— 单个上架对未授权返回 403,
//    批量里若照搬,一款未授权就挡住全部;正确形态是干完能干的、把跳过数回显给运营。
//    **勾选模式下这一条更要紧**:租户列表默认不筛授权状态,勾一屏很容易带上未授权的。
// ③ **勾选模式的游戏码必须来自本租户的目录**(`listTenantGames`,与列表 GET 同一读侧)。
//    各写一遍的形态是页面上能勾、提交时说未知游戏,或者反过来放进一个目录里没有的码。

const ACTION = z.enum(['publish', 'unpublish']);
const STATUS = z.enum(['all', 'published', 'unpublished', 'blocked']);

const schema = z.discriminatedUnion('scope', [
  z.object({
    scope: z.literal('filter'),
    action: ACTION,
    // 与列表 GET 的筛选参数同名同义;page/pageSize 刻意不收 —— 批量作用于**命中全集**,
    // 收了分页参数会让人以为只动当前页,而实际动全集(或反过来),两种理解都会出事故。
    //
    // ⚠️ **筛选框有几维,这里就要收几维**(2026-08-29 补齐 source/provider/state/sub)。
    // 此前只收 q/category/status,而页面上还有来源、厂商、状态、二级 —— 于是
    // 「筛出 Red Tiger 那 399 款 → 点批量上架筛选结果」按钮上写着 399、
    // **实际动了 2361 款**。少收一维不会报错,只会静默多动一批,
    // 而运营是照着按钮上的数字按的。加新筛选维度时**必须回来加这里**(守卫钉住)。
    q: z.string().optional(),
    category: z.string().optional(),
    status: STATUS.optional(),
    source: z.string().optional(),
    provider: z.string().optional(),
    state: z.string().optional(),
    sub: z.string().optional(),
  }),
  z.object({
    scope: z.literal('selection'),
    action: ACTION,
    // 上限 2000:目录当前 2366 款,留一档余量。与平台侧几个批量接口同一个数。
    gameCodes: z.array(z.string().min(1)).min(1).max(2000),
  }),
]);

export async function POST(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;
    const tenantId = operator.tenantId!;

    const games = await listTenantGames(tenantId); // 内部先 ensureTenantGames,行齐了才算

    // 命中集按作用域分流。**两条路都从同一份 `games` 里取**,所以「列表看到的」
    // 与「批量动的」永远是同一批数据 —— 勾选模式再各查一次库的话,
    // 两次之间的目录变化会让回执里的数对不上。
    let hits: typeof games;
    let unknown = 0;
    if (d.scope === 'filter') {
      // 二级归属:与列表 GET 同一侧、同一个函数 —— 各查各的话「按钮上的数」
      // 与「实际动的那批」会从二级这一维开始分叉。
      const subOf = await subCatOfGames(tenantId, games);
      hits = games.filter((g) => matchesAdminQuery(g, {
        q: d.q, category: d.category, status: d.status,
        source: d.source, provider: d.provider,
        state: d.state as GameStateFilter | undefined, sub: d.sub,
      }, subOf));
    } else {
      // 去重后再比对目录:同一个码被勾两次不该让「命中数」虚高。
      const asked = [...new Set(d.gameCodes)];
      const want = new Set(asked);
      hits = games.filter((g) => want.has(g.code));
      unknown = asked.length - hits.length;
      // 全都不认识时直接说清楚,而不是返回一个 changed=0 的「成功」——
      // 那会让运营以为已经改完了。
      if (hits.length === 0) return jsonError('这些游戏码都不在你的游戏目录里', 404);
    }

    const publish = d.action === 'publish';
    // 供应商连接未启用的整批**跳过并计数**(与未授权同一处理,不整批失败;task-06):
    // 只挡新上架,下架照常 —— 已上架的要能撤下来。
    const providerStates = publish ? await providerStatesMap() : {};
    const providerOff = (g: { source?: string }) => publish && publishGate(g.source, providerStates).blocked;
    // 厂牌币种闸(2026-09-05,T15):与「未授权」「供应商未启用」**同一处理** ——
    // 跳过并计数,不整批失败。一款不支持币种就挡住全部的话,运营勾一屏里带上一个
    // PRGM 就什么都上不了架;而单款那条路仍然是 403 + 原因。
    //
    // 判据与页面、与单款 PUT 走**同一个** `vendorCurrencyState`;厂牌码走同一个 `vendorKeyOf`。
    // 这里的 `g.provider` 已经是 `catalogMeta` 算好的厂牌码(`vendorCode ?? provider`),
    // 所以再套一次 `vendorKeyOf` 是幂等的 —— 写出来是为了让「键怎么来的」在三处都指向同一行代码。
    const gates = publish ? await currencyGates() : {};
    const currencyOff = (g: { source?: string; provider?: string }) =>
      publish && blocksPublish(vendorCurrencyState(g.source, vendorKeyOf(g.source ?? '', g.provider), gates));
    // 上架只动「未授权之外、供应商开着、币种对得上、且还没上架」的;下架只动「已上架」的 —— 幂等,重按不重写
    const targets = hits.filter((g) => (publish ? g.allowed && !providerOff(g) && !currencyOff(g) && !g.published : g.published));
    const skippedBlocked = publish ? hits.filter((g) => !g.allowed).length : 0;
    const skippedProviderOff = publish ? hits.filter((g) => g.allowed && !g.published && providerOff(g)).length : 0;
    const skippedCurrency = publish
      ? hits.filter((g) => g.allowed && !g.published && !providerOff(g) && currencyOff(g)).length
      : 0;

    if (targets.length > 0) {
      await prisma.tenantGame.updateMany({
        where: { tenantId, gameCode: { in: targets.map((g) => g.code) } },
        data: { published: publish },
      });
    }
    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: publish ? 'game.bulk-publish' : 'game.bulk-unpublish',
      targetType: 'game',
      // 审计要能回答「那次批量到底动了多少」:动了/命中/跳过 三个数一起留痕。
      // **作用域一并留痕**:事后看审计,「按筛选动了 300 款」和「有人勾了 300 款」
      // 是两件性质不同的事,只记数字的话分不出来。
      targetId: `scope=${d.scope}/changed=${targets.length}/matched=${hits.length}/skipped=${skippedBlocked}/providerOff=${skippedProviderOff}/currencyOff=${skippedCurrency}`,
    });
    return jsonOk({
      scope: d.scope,
      matched: hits.length,
      changed: targets.length,
      skippedBlocked,
      skippedProviderOff,
      // 因厂牌不支持本站结算币种被跳过的款数。**必须单独回显**:和 `skippedBlocked` 合并的话,
      // 运营看到「跳过 40 款」会去查平台授权,而真正的原因是币种 —— 那是两个完全不同的处理动作。
      skippedCurrency,
      alreadyInState: hits.length - targets.length - skippedBlocked - skippedProviderOff - skippedCurrency,
      // 勾选模式专有:勾了但目录里没有的(理论上不该有,有就是前后端目录不同步)。
      unknown,
    });
  } catch (e) {
    return handleError(e);
  }
}
