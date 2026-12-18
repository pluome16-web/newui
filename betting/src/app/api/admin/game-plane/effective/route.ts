import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listTenantGames } from '@/lib/games';
import { gamePlaneKeys } from '@/lib/gameCategories';
// 「这款游戏算不算流水」——**与玩家端游戏页读同一个函数**(见下方 `coefBps` 那一行)。
import { coefBpsOf, turnoverCoefOf } from '@/lib/turnoverCoef';
import { listVenues } from '@/lib/venues';
import {
  attributeGame, countByVenue, factsFromPlaneKeys, lostGamesRowMembers, lostMemberIndex,
  rebateEffectiveFor, wagerEffectiveFor,
} from '@/lib/venueOverviewSpec';
import { venueGameKey } from '@/lib/venueSpec';
// 返水与打码的生效值:**取数一律走计提/推进侧那批函数**(见下方 `rebate:` / `wager:` 两行)。
import { rebateBlockOf } from '@/lib/rebateVenueSpec';
import { wagerScopeV2Of } from '@/lib/wagerVenueSpec';
import { getVipTiers } from '@/lib/vipConfig';

// 「各游戏当前生效值」总览(2026-07-25;2026-09-07 战役 T05 加**归属场馆**一栏)。
//
// 为什么需要它:三个旋钮的**生效值**都是推导出来的,让运营在脑子里跑一遍必定跑错。
// 缘起是旧的五层继承(链上任何一层留空都往下落,全空兜底 100%):生产上有人只给两款
// 游戏配了经验/打码,以为其余游戏没有贡献,而真实值是 100%。今天推导换了形状
// (归属 + 系数),但「配错的后果是钱」没变,所以生效值仍然要直接摆出来。
//
// 生效值一律**喂发放侧那个函数**,不在这里照谓词再拼一遍 —— 另写一份"展示用"的解析
// 等于制造一个必然漂移的第二事实源,而漂移后页面显示的恰恰是"看起来对的错值",
// 比不显示更糟。今天这一页只剩两个数,两个都是这么取的:
// 归属场馆走 `venueOverviewSpec.attributeGame`(与计提同一份归属),
// 有效投注系数走 `turnoverCoef`(与玩家端游戏页同一个函数)。
//
// ── 2026-09-07(T05)加的那一半:归属场馆 ────────────────────────────────────
// 新模型按**场馆行**定价,**没有默认行** —— 归不上就是「未归属」,语义 fail-closed
// (不返水、打码 0%)。这一页因此多了一个职责:**让 fail-closed 看得见**。
// 未归属必须显式标出来并说清是哪一步没做,否则那批游戏会安静地不返水。
//
// 这份返回同时是 **T06 物化脚本的导出源**(PRD §3.7):它要拿「旧生效值 vs 新生效值」
// 逐款对照,所以每一行既有五层算出来的旧值,也有新模型的归属。
//
// ⚠️ **查询数没有变**:归属复用这一轮已经查好的 `gamePlaneKeys`,经
// `venueOverviewSpec.factsFromPlaneKeys` 转成事实形状(那里写了逐项等价的理由)。
// 直接调 `gameVenueFacts` 会把同样的三条查询对每款游戏再发一遍。
// ── 权限:**两把钥匙任一**(战役裁决 D-23,2026-09-07)────────────────────────
// 改之前只认 `games.manage`,而这份总览渲染在准入是 `settings.manage` 的那一页上 ——
// 只持后者的运营点进去接口 403,页面曾把它显示成「共 0 款,全部已归属」(把「我没看到」
// 说成「全都好」),T05 已改成显式报错,但那只是让人看见错误,人还是看不到数。
//
// 放开的理由:① 这是**只读诊断面**,不发钱、不改配置;② PRD §3.7 给每一页都写了权限,
// 唯独这一行只写了「只读」——是遗漏不是决定;③ 两个角色都真的需要它:配返水的
// (`settings.manage`)要看「我这条费率落到哪些游戏」,配场馆与系数的(`games.manage`)
// 要看「哪些游戏没归属」;④ 它是「未归属 = 不返水 + 打码 0%」的**唯一信号面**,
// 而 fail-closed 的信号面被权限挡住,等于闸装了没人看得见。
//
// `adminScope` 只收一个键,所以这里传 undefined 拿会话、自己判「任一」——
// 与 `api/admin/game-categories` 那几条按侧别挑键的写法同形。**`tenantOnly` 不许去掉**:
// 场馆与配置都是租户内的东西,平台操作员没有「自己的租户」可看。
export async function GET() {
  try {
    const { operator } = await adminScope(undefined, { tenantOnly: true });
    if (!hasPermission(operator, 'games.manage') && !hasPermission(operator, 'settings.manage')) {
      return jsonError('无权限', 403);
    }
    const tenantId = operator.tenantId!;
    const [tenant, games, venues] = await Promise.all([
      prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } }),
      listTenantGames(tenantId),
      listVenues(tenantId),
    ]);

    // 系数表整份读一次,逐行只做一次 map 查找(它是 `Tenant.config` 里的一块,没有额外查询)。
    const coef = turnoverCoefOf(tenant.config);
    // ── 返水 / 打码的取数料(2026-09-09 战役 T102)────────────────────────────
    // 三样都是 `Tenant.config` 里的块,**整份读一次**,逐行只做查表 —— 零额外查询。
    // `rebateBlock` 喂 `venueRateConfig` + `rebateRateBps`(计提侧那两个),
    // `wagerScope` 喂 `resolveWagerBpsV2`(推进侧 `bonus.recordWagering` 调的那个),
    // `levels` 与返水规则页那张表的等级轴同源(`getVipTiers` 会按 XP 门槛重排并重新编号 ——
    // 在这里自己数一遍 `config.vip.tiers` 的话,运营在 VIP 页插一档之后两处会错开一位)。
    const rebateBlock = rebateBlockOf(tenant.config);
    const wagerScope = wagerScopeV2Of(tenant.config);
    const levels = getVipTiers(tenant).map((t) => t.level);
    const rows = await Promise.all(games.map(async (g) => {
      const kind = g.kind === 'inhouse' ? 'inhouse' : 'provider';
      // 分组解析可能失败(分类表缺行等);失败即按"无分组"处理,与发放侧的
      // best-effort 口径一致 —— 展示面比发放面更严会让人以为配错了。
      const keys = await gamePlaneKeys(tenantId, g.code, kind).catch(() => undefined);
      const at = attributeGame(venues, factsFromPlaneKeys(g.code, kind, keys));
      return {
        code: g.code, name: g.name, kind: g.kind, published: g.published,
        groupKey: keys?.group ?? null,
        // 厂商也回给前端 —— 「生效值来自哪一层」现在有 vendor 这一档,
        // 只回 groupKey 的话运营看到「来自:厂商」却不知道是哪一家。
        vendorKey: keys?.vendor ?? null,
        // ── 有效投注系数(2026-09-08 战役 T12)────────────────────────────────
        // ⚠️ **不再回「经验比例」那五层继承值**。经验已改按有效投注系数算(PRD D-3),
        // 这条五层链不再给它供值 —— 回一个没人读的数出去,页面上就是一列
        // 「看起来对的错值」,而运营会照着它调玩家的升级速度。与 T09 摘掉打码那一列同因。
        //   `effectiveKnob` 本身**留在 `gamePlane.ts` 里**:存量物化脚本要拿它取旧值。
        //
        // 换上来的这个数**必须与玩家端读同一个函数**(`turnoverCoef`),不许在这里
        // 照谓词再拼一遍:拼错的形态是后台说「不计成长」而玩家页照涨(纪律:后台回答
        // 「玩家看不看得到」的数,直接喂玩家端那个函数)。系数 0 的那一档正是玩家页
        // 显示「本游戏不计成长」的那一档,两边同一个判据。
        // **归属就在同一个 `at` 对象上**(下面那行 `venueKey` 用的是同一个值),不多查一次。
        // `attributeGame` 是**同步**的,拿不到「查库失败」那一档,所以这里只会是
        // `string | null` —— 但仍然显式写出来,不用 `?? undefined` 糊过去:糊过去的形态是
        // **未归属的游戏在这一页显示 100%**,而计提侧按 0 走,后台与真实值当场分叉。
        //
        // ⚠️ 已知的一处近似(**不是本次引入的**):上面那句 `gamePlaneKeys(...).catch(() => undefined)`
        // 把「分类查询失败」也变成了「归不到场馆」,于是那一行会显示成未归属 + 0%。
        // 这一页的归属列从 T05 起就是这么算的,系数列现在跟着它走 —— 两列同源比各判一次好;
        // 真要把「查库失败」单列出来是产品决定(它要多一档展示状态),不在本单范围内。
        coefBps: coefBpsOf(coef, g.code, { venueKey: at.venue?.key ?? null }),
        // ⚠️ **三个旋钮的五层生效值一个都不回**,同一个理由、分三次摘干净:
        //   打码贡献 T09 · 经验比例 T12 · **返水档 T13**(本次)。
        // 三者都已改按场馆/系数定价,这条五层链不再给它们供值 —— 回一个没人读的数
        // 出去,页面上就是一列「看起来对的错值」,而运营会照着它调返水、调风控。
        // 返水的真实值在「返水规则」页那张 场馆 × 等级 的费率表上,那里才有等级这一维
        //(旧的 `{mode, pricing}` 连费率都不含,只是「日结·矩阵」这类档位标签)。
        // ⚠️ 勘误(2026-09-09,T102):上面这两句仍然成立 —— 五层那批值一个都没回来;
        // 变的是下面新增了 `rebate` / `wager` 两个字段,它们**不走五层**,走的是
        // 场馆价目那条现役链(所以「这一页看不到返水费率」这个事实此后不再成立)。
        // ── 返水 / 打码的生效值(2026-09-09 战役 T102,PO 实机提)────────────
        // 🔴 **这两列不是「把当年摘掉的三列加回来」**:当年摘的是五层继承链上
        // 那批**已经没人读**的值,而这两个此刻真的在被读(返水在 `rebate.byVenue`、
        // 打码在 `wager.byVenue`)。判定全部在纯层 `venueOverviewSpec`,
        // 那里逐档调的就是计提/推进侧那几个函数 —— **这一层不许再判一次**。
        //
        // ⚠️ 归属这一维三处传的是**同一个表达式** `at.venue?.key ?? null`
        //(系数、返水、打码),别抽成局部变量:抽了之后三处会各自演化,
        // 而「有一处悄悄让开了归属」在返回值上完全看不出来(纪律 ②⁷)。
        rebate: rebateEffectiveFor({
          block: rebateBlock, gameCode: g.code, venueKey: at.venue?.key ?? null, levels,
        }),
        wager: wagerEffectiveFor({
          scope: wagerScope, gameCode: g.code, venueKey: at.venue?.key ?? null,
        }),
        // ── 新模型的归属(T05)。`venueKey` 为 null = 未归属,前端标红。
        venueKey: at.venue?.key ?? null,
        venueName: at.venue?.name ?? null,
        venueRule: at.rule,
        unassignedReason: at.unassignedReason,
        disabledVenueKey: at.disabledVenueKey ?? null,
      };
    }));

    // 每行场馆实际收着几款 —— **与上面同一次归属算出来**,不另数一遍
    // (各算一遍的形态是「场馆页说 12 款,总览里只数得出 9 款」)。
    const counts = countByVenue(rows.map((r) => ({ venue: r.venueKey ? { key: r.venueKey } : null })));

    // ── 手工行掉出去的成员(战役 T06,2026-09-09 PO 拍板①)──────────────────────
    // 手工行(`rule='games'`)的名单是存下来的,而一级可以事后改 —— 改完那一款就
    // **悄悄掉出**这一行,落到下一档能收它的行上,**按另一个价继续发钱**。
    // 未归属至少会在这一页标红,掉出手工行连红都没有,所以它需要自己的信号。
    //
    // 判定在纯层(`lostGamesRowMembers`),**这里不重算一遍**;喂进去的一级与归属
    // 都是上面那一轮已经算好的,**零额外查询**。
    const lostByVenue = lostGamesRowMembers(
      venues,
      new Map(rows.map((r) => [venueGameKey(r.code), { categoryKey: r.groupKey, venueKey: r.venueKey }])),
    );
    // 按行 / 按游戏是**同一份事实的两个视角**(场馆页要前者,这一页的表格要后者),
    // 所以后者是前者翻出来的,不另算 —— 各算的形态是两处的数对不上。
    const lostByGame = lostMemberIndex(lostByVenue);

    return jsonOk({
      rows: rows.map((r) => ({
        ...r,
        // 这一款是从哪一行手工名单里掉出来的(null = 没掉,或压根不在任何名单里)。
        lostFromVenueKey: lostByGame.get(venueGameKey(r.code))?.venueKey ?? null,
        lostReason: lostByGame.get(venueGameKey(r.code))?.reason ?? null,
      })),
      venueCounts: Object.fromEntries(counts),
      unassignedCount: rows.filter((r) => !r.venueKey).length,
      // 场馆页那一列读它(键不在 = 这一行一款都没掉)。
      lostByVenue: Object.fromEntries([...lostByVenue].map(([k, v]) => [k, v])),
      lostCount: [...lostByVenue.values()].reduce((n, v) => n + v.length, 0),
    });
  } catch (e) {
    return handleError(e);
  }
}
