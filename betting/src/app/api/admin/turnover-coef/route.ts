import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { tenantById, updateTenantConfig } from '@/lib/tenant';
import { isKnownGameCode, catalogMeta } from '@/lib/games';
import { listVenues, venueOfGame } from '@/lib/venues';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import {
  COEF_FULL_BPS, turnoverCoefOf, coefBpsOf, coefExceptionCount,
  withGameCoef, withVenueCoef, validateCoefBps, type TurnoverCoefMap,
} from '@/lib/turnoverCoef';

// 有效投注系数(PRD 2026-09-07 §3.1;PRD 2026-09-08 §3.1/§3.4/§3.5/§3.6,战役 T03)。
// 存 `Tenant.config.turnoverCoef`,两层:**场馆行价 `byVenue` + 逐游戏例外 `byGame`**。
//
// ── 为什么是**单开一条路由**,而不是走 `api/admin/tenant` 的 PUT(战役裁决 D-20)──
// PRD 把这一列的权限定为 `games.manage`(与游戏目录同一把钥匙:决定"哪款游戏算流水"
// 的是管游戏的人,不是管站点设置的人)。而 `api/admin/tenant` 的 GET/PUT 两处都是
// `settings.manage` —— 走它的话,只持 `games.manage` 的运营会「页面点得开、保存必被拒」。
//
// ⚠️ 这**不破**「`Tenant.config` 只有一个写入口」那条铁律:那条约束的是**函数**
// (`updateTenantConfig` 的锁内读改写),不是路由 —— 全仓已有 8 个路由文件各自调它。
// 本路由同样在它的回调里**只改自己那一块**,别的键一个不碰。
//
// ── 两块住在同一个键里,所以写入只许改自己那一半(PRD §7 风险⑤)────────────────
// 场馆页的「投注系数」列写 `byVenue`,下方「游戏例外」板块写 `byGame`。
// **绝不许整块替换 `turnoverCoef`** —— 整块提交会让后保存的一块把另一块打回旧值,
// 而两处代码单看都对(`withVenueCoef` / `withGameCoef` 各自只动一半,纯层已钉住)。
//
// ── 生效值是**服务端算的**,不在页面上拼第二份口径 ──────────────────────────────
// 「这款游戏此刻算多少流水」= 例外 → 行价 → 100%,而取哪一档取决于**它归哪一行**,
// 那是一次查库(`venueOfGame`)。所以目录页那一列要显示生效值,只能由这里给
// (`?codes=` 那一支)。页面自己按 `byVenue` 拼一遍的形态是后台显示一套、计提按另一套。

/** `?codes=` 一次最多解析多少款。目录三千多款,不封顶的话一个调用方就能拖垮这条路由。 */
const MAX_EFFECTIVE_CODES = 200;
/** 归属解析的并发上限(每款 3 条查询)—— 不限并发会把连接池打满。 */
const RESOLVE_CONCURRENCY = 16;

/** 逐款解析归属,分批跑。返回 `code → venueKey`(`null` = 未归属)。 */
async function venueKeysOf(
  tenantId: string,
  games: readonly { code: string; kind: string }[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (let i = 0; i < games.length; i += RESOLVE_CONCURRENCY) {
    const batch = games.slice(i, i + RESOLVE_CONCURRENCY);
    const found = await Promise.all(batch.map(async (g) => {
      const kind = g.kind === 'inhouse' ? 'inhouse' as const : 'provider' as const;
      return [g.code, (await venueOfGame(tenantId, g.code, kind))?.key ?? null] as const;
    }));
    for (const [code, key] of found) out.set(code, key);
  }
  return out;
}

/**
 * 「不看例外时这款游戏会拿到的值」= 那一行的行价(未归属则 0,没定过价则 100%)。
 *
 * **喂同一个解析器**(把 `byGame` 挖空再问一次),不在这里照着 `byVenue[k]` 读一遍 ——
 * 越界夹住、乱码当没配这两条容错口径就长在 `coefBpsOf` 里,各读一遍必漂,
 * 而漂了之后例外板块上写的「行价」就不是计提真正用的那个。
 */
function rowBpsOf(coef: TurnoverCoefMap, venueKey: string | null): number {
  return coefBpsOf({ byVenue: coef.byVenue, byGame: {} }, '', { venueKey });
}

async function viewFor(tenantId: string, codes: string[] | null) {
  const tenant = await tenantById(tenantId);
  if (!tenant) return jsonError('租户不存在', 404);
  const coef = turnoverCoefOf(tenant.config);
  // 例外那几款连**名字**一起给:后台要展示「哪几款不按 100% 算」,只给游戏码的话
  // 运营得自己去目录里一个个搜。名字取自与游戏目录同一个 `catalogMeta`,
  // 所以「共 N 款」与那一页的 `catalogTotal` 必然是同一个数(各查一遍必漂)。
  const catalog = await catalogMeta(tenantId);
  const metaOf = new Map(catalog.map((g) => [g.code, g]));

  // ── 例外清单(场馆页下方那个板块的数据源)────────────────────────────────
  // 只遍历**逐游戏例外**那一半。改形状之前这里是 `Object.keys(coef)`(整张平表),
  // 新形状下照旧写法会把 `byVenue` / `byGame` 两个**结构键**当成游戏码列出来。
  // 行价有几行是另一个数(下面的 `byVenue`),不混进这份清单。
  const exceptionCodes = Object.keys(coef.byGame)
    .filter((code) => coefBpsOf(coef, code, { venueKey: undefined }) !== COEF_FULL_BPS)
    .sort((a, b) => a.localeCompare(b));
  // 例外表里可能留着已从目录消失的码(平台撤了授权 / 对方下架)。**不过滤掉** ——
  // 藏起来的话「例外 M 款」与列出来的行数对不上,运营会以为界面坏了。
  // 那几款**不解析归属**:它们已经不在目录里,`resolveCategory` 会按默认推出一个
  // 看起来像模像样的场馆来,而那是编的 —— 页面显示「已不在目录里」才是真话。
  const exVenues = await venueKeysOf(
    tenantId,
    exceptionCodes.filter((c) => metaOf.has(c)).map((c) => ({ code: c, kind: metaOf.get(c)!.kind })),
  );
  const items = exceptionCodes.map((code) => {
    const meta = metaOf.get(code) ?? null;
    const venueKey = meta ? exVenues.get(code) ?? null : null;
    return {
      code,
      name: meta?.name ?? null,
      /** 这一款的例外值(PRD §3.4 块二四要素之一)。 */
      bps: coefBpsOf(coef, code, { venueKey: undefined }),
      /** 归属哪个场馆 —— 不在目录里的那几款给 null,页面写「已不在目录里」。 */
      venueKey: meta ? venueKey : null,
      inCatalog: !!meta,
      /** 那一行的行价:运营得看得出这一款在偏离什么。 */
      rowBps: meta ? rowBpsOf(coef, venueKey) : null,
      /** 此刻真正生效的值(例外优先;未归属压过例外 → 0)。 */
      effectiveBps: meta ? coefBpsOf(coef, code, { venueKey }) : coefBpsOf(coef, code, { venueKey: undefined }),
    };
  });
  // 每一行**压着几款例外**(PRD §7 风险⑩):运营给行定完价,得知道下面还有几款不跟着走。
  const exceptionsByVenue: Record<string, number> = {};
  for (const it of items) {
    if (it.venueKey) exceptionsByVenue[it.venueKey] = (exceptionsByVenue[it.venueKey] ?? 0) + 1;
  }

  // ── 行价(场馆页那一列)────────────────────────────────────────────────────
  // **只回真的定过价的那几行**:`withVenueCoef` 把 100% 当成删键,所以库里存着的
  // 一定是非 100%。反过来说,键在这里出现 = 运营显式定过价,没出现 = 从没配过 ——
  // 页面那一列的「未设置 · 100%」与「配了 X%」就是靠这个分开的(两者行为相同、
  // 而「谁定过价」是运营唯一能据以下手的信息)。乱码值经解析器当成没配,同样不回。
  const venueBps: Record<string, number> = {};
  for (const key of Object.keys(coef.byVenue)) {
    const bps = rowBpsOf(coef, key);
    if (bps !== COEF_FULL_BPS) venueBps[key] = bps;
  }

  // ── 目录页那一列要的**生效值**(`?codes=`,PRD §3.5 D-6)────────────────────
  // 按**本页可见的那几个码**取,不整份算:全目录逐款解析归属是「生效值总览」页的量级
  // (三千多款 × 3 条查询),而目录页是每次翻页都要打开的。
  let effective: Record<string, number> | null = null;
  if (codes) {
    const want = codes.filter((c) => metaOf.has(c)).slice(0, MAX_EFFECTIVE_CODES);
    const keys = await venueKeysOf(tenantId, want.map((c) => ({ code: c, kind: metaOf.get(c)!.kind })));
    effective = {};
    for (const c of want) effective[c] = coefBpsOf(coef, c, { venueKey: keys.get(c) ?? null });
  }

  return jsonOk({
    byVenue: venueBps, items, exceptionsByVenue,
    exceptions: coefExceptionCount(coef),
    catalogTotal: catalog.length, fullBps: COEF_FULL_BPS,
    effective,
  });
}

/** `?codes=a,b,c` —— 目录页把**本页可见的那几个码**报上来,换回它们此刻的生效值。 */
function codesOf(req: Request): string[] | null {
  const raw = new URL(req.url).searchParams.get('codes');
  if (raw === null) return null;
  return [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean))];
}

export async function GET(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    return await viewFor(operator.tenantId!, codesOf(req));
  } catch (e) {
    return handleError(e);
  }
}

/**
 * **判别式写在请求里,不由服务端猜**(照 `api/admin/games/bulk`,它的文件头写着为什么)。
 *
 * 靠「有没有传 `venueKey`」来推断是不行的:两种模式的字段一旦能混,一次前端笔误就会把
 * 「给这一行定价」写成「给这款游戏定例外」——两块住在同一个配置键里,而两边都会返回成功。
 *
 * ⚠️ **每个键都要在这里出现**(`CoefWriteBody` 是事实源,守卫⑩ 逐键钉):
 * `z.object()` 默认剥掉未声明的键、不报错不警告,漏一个的形态是运营改了、界面显示改了、
 * 值被静默丢弃。`bps` 两支各写一遍、不提出去共用一个变量,为的就是这条守卫读得到。
 */
const schema = z.discriminatedUnion('scope', [
  z.object({
    scope: z.literal('venue'),
    venueKey: z.string().min(1).max(64),
    /** 万分比 0–10000。**整数**:小数没有意义(0.5bps),而 `z.number()` 收得下小数。 */
    bps: z.number().int().min(0).max(COEF_FULL_BPS),
  }),
  z.object({
    scope: z.literal('game'),
    gameCode: z.string().min(1).max(120),
    bps: z.number().int().min(0).max(COEF_FULL_BPS),
  }),
]);

export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const d = parsed.data;
    // zod 已经把范围挡住了;这一道是**纯层的同一份判据**再跑一遍,
    // 为的是将来别处(脚本/批量导入)调 `withGameCoef` 时也有同一条拒绝理由。
    if (validateCoefBps(d.bps)) return jsonError('系数必须是 0–100% 之间的整数万分比');
    const tenantId = operator.tenantId!;

    if (d.scope === 'venue') {
      // 未知场馆键要挡:放进去的话它永远读不到(归属只解析到真实存在的行),
      // 而场馆页那一列根本没有这一行 —— 运营会以为定价丢了。
      const rows = await listVenues(tenantId);
      const venue = rows.find((v) => v.key === d.venueKey);
      if (!venue) return jsonError('未知场馆', 404);
      // 「影响 N 款」:**逐款喂 `venueOfGame`**(与计提、与生效值总览同一份归属),
      // 不在这里照成员规则再拼一遍。算在锁外,失败不挡写入 —— 它是留痕用的诊断数,
      // 不该让一次统计失败卡住运营改价。
      const catalog = await catalogMeta(tenantId).catch(() => []);
      const affectedGames = await venueKeysOf(tenantId, catalog)
        .then((m) => [...m.values()].filter((k) => k === d.venueKey).length)
        .catch(() => null);

      let before = COEF_FULL_BPS;
      await updateTenantConfig(tenantId, (cfg) => {
        const cur = turnoverCoefOf(cfg);
        before = rowBpsOf(cur, d.venueKey);
        // `withVenueCoef` **只改 `byVenue` 那一半**,`byGame` 原样带过去 ——
        // 两块住在同一个 `turnoverCoef` 键里,整块替换会把例外打回旧值(PRD §7 风险⑤)。
        cfg.turnoverCoef = withVenueCoef(cur, d.venueKey, d.bps);
      });

      await writeAudit({
        tenantId, actorLabel: operator.email,
        action: 'venue.turnoverCoef.set', targetType: 'rebate_venue', targetId: d.venueKey,
        // **改前改后都留痕**,否则事后只知道现在是多少。`affectedGames` 是这一改
        // 当时收着几款游戏 —— 归属会随目录同步漂,所以它是快照不是恒等式。
        metadata: {
          scope: 'venue', venueName: venue.name,
          beforeBps: before, afterBps: d.bps, affectedGames,
        },
      });
      return await viewFor(tenantId, null);
    }

    // 未知游戏码要挡:放进去的话它永远读不到(计提只对目录里的游戏发生),
    // 而后台的「例外 M 款」会把它一直算进去 —— 运营找不到那一款却减不掉那个数。
    const meta = (await catalogMeta(tenantId)).find((g) => g.code === d.gameCode);
    if (!meta || !(await isKnownGameCode(d.gameCode))) return jsonError('未知游戏', 404);
    // 归属**在锁外解析一次**(一次查库),锁内只做纯计算 —— 锁里做 IO 会把
    // `Tenant` 那一行的锁持有时间拉长,别的写者(站点设置、托管配置)跟着排队。
    const venueKey = (await venueOfGame(tenantId, d.gameCode, meta.kind === 'inhouse' ? 'inhouse' : 'provider')
      .catch(() => null))?.key ?? null;

    let before = COEF_FULL_BPS;
    let after = d.bps;
    await updateTenantConfig(tenantId, (cfg) => {
      const cur = turnoverCoefOf(cfg);
      // 留痕的「改前改后」记的是**生效值**,不是那一格里的数:例外改回 100% = 取消例外,
      // 而那一款接下来按行价走(可能是 50%)—— 记「改成 100%」会把这件事说错。
      before = coefBpsOf(cur, d.gameCode, { venueKey });
      const next = withGameCoef(cur, d.gameCode, d.bps);
      after = coefBpsOf(next, d.gameCode, { venueKey });
      // `withGameCoef` 只改 `byGame` 那一半,`byVenue` 原样带过去(同上)。
      cfg.turnoverCoef = next;
    });

    // 这是**运营直接决定"这款游戏算多少流水"**的动作,影响返水、奖金打码与 VIP 成长 ——
    // 改前改后两个值都要留痕,否则事后只知道现在是多少。
    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: 'game.turnoverCoef.set', targetType: 'game', targetId: d.gameCode,
      metadata: { scope: 'game', venueKey, exceptionBps: d.bps, beforeBps: before, afterBps: after },
    });
    return await viewFor(tenantId, null);
  } catch (e) {
    return handleError(e);
  }
}
