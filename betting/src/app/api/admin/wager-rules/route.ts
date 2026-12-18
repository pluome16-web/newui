import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { tenantById, updateTenantConfig } from '@/lib/tenant';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { listVenues } from '@/lib/venues';
import {
  WAGER_FULL_BPS, WAGER_BLOCK_KEYS, wagerBlockOf, venueWagerBps, pricedVenueCount,
  type WagerBlock,
} from '@/lib/wagerVenueSpec';

// 打码贡献按场馆定价(PRD 2026-09-07 §3.4)。存 `Tenant.config.wager`。
//
// ── 为什么是**单开一条路由**,而不是走 `api/admin/tenant` 的 PUT(战役裁决 D-20)──
// PRD D-8 把这一页的权限定为 `games.manage`(与游戏目录的系数列同一把钥匙:决定
// 「哪款游戏能推进奖金打码」的是管游戏、管风控的人)。而 `api/admin/tenant` 的
// GET/PUT 两处都是 `settings.manage` —— 走它的话,只持 `games.manage` 的运营会
// 「页面点得开、保存必被拒」。与有效投注系数(T03)同一处理。
//
// ⚠️ 这**不破**「`Tenant.config` 只有一个写入口」那条铁律:那条约束的是**函数**
// (`updateTenantConfig` 的锁内读改写),不是路由 —— 全仓已有 9 个路由文件各自调它。
// 本路由同样在它的回调里**只改自己那一块**,别的键一个不碰。
//
// ⚠️ **键必须逐个声明**:`z.object()` 默认剥掉未声明的键、不报错不警告 ——
// 运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞两道防盗提币的闸)。
// 事实源是纯层 `wagerVenueSpec.WagerBlock`,键清单 `WAGER_BLOCK_KEYS`;
// `test/wagerVenueSpec.test.ts` 逐键钉着「类型里的键都要在这份 zod 里」。
const schema = z.object({
  /** `byVenue[场馆key] = bps`,0–10000 的整数。**缺 key = 100%**,所以只存例外。 */
  byVenue: z.record(z.string().min(1).max(64), z.number().int().min(0).max(WAGER_FULL_BPS)),
  /** 打码排除名单(游戏码)。上限与返水那份一致。 */
  excluded: z.array(z.string().min(1).max(80)).max(1000),
}).partial();

async function viewFor(tenantId: string) {
  const tenant = await tenantById(tenantId);
  if (!tenant) return jsonError('租户不存在', 404);
  const block = wagerBlockOf(tenant.config);
  return jsonOk({
    wager: block,
    priced: pricedVenueCount(block),
    fullBps: WAGER_FULL_BPS,
    // 行数与场馆页同源(各查一遍必漂):页脚那句「共 N 行 · 已定价 M 行」要对得上。
    venues: (await listVenues(tenantId)).length,
  });
}

export async function GET() {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    return await viewFor(operator.tenantId!);
  } catch (e) {
    return handleError(e);
  }
}

export async function PUT(req: Request) {
  try {
    const { operator } = await adminScope('games.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0].message);
    const d = parsed.data;
    const tenantId = operator.tenantId!;

    // 改前的价目留一份:这是**运营直接决定「哪些游戏能推进奖金打码」**的动作,
    // 事后只知道现在是多少的话追不了责(与调额上限那条同一理由)。
    let before: WagerBlock = {};
    await updateTenantConfig(tenantId, (cfg) => {
      before = wagerBlockOf(cfg);
      // **按键整块替换**,与返水块同一套口径,**不许用浅合并**:`byVenue` 与 `excluded`
      // 都是编辑器一次提交全表的整块数据 —— 浅合并的话,运营在页面上把某一行的定价
      // 删掉(改回 100%),保存后那一行**还留在库里**,于是「删掉了」这个动作静默失效,
      // 而页面看起来已经删了。键清单从纯层取,**不在这里手抄一份**。
      const w: Record<string, unknown> = { ...((cfg.wager as Record<string, unknown>) ?? {}) };
      for (const k of WAGER_BLOCK_KEYS) {
        const v = d[k];
        if (v !== undefined) w[k] = v;
      }
      cfg.wager = w;
    });

    const after = (await tenantById(tenantId).then((t) => wagerBlockOf(t?.config))) ?? {};
    // 只记**变了的那几行**:整张价目表塞进 metadata 会把审计行撑爆(与 configAudit 同一取舍)。
    const keys = [...new Set([...Object.keys(before.byVenue ?? {}), ...Object.keys(after.byVenue ?? {})])];
    const changed = keys
      .filter((k) => venueWagerBps(before, k) !== venueWagerBps(after, k))
      .map((k) => ({ venue: k, beforeBps: venueWagerBps(before, k), afterBps: venueWagerBps(after, k) }))
      .slice(0, 40);
    await writeAudit({
      tenantId, actorLabel: operator.email,
      action: 'game.wagerRules.set', targetType: 'tenant', targetId: tenantId,
      metadata: {
        changed,
        excludedBefore: (before.excluded ?? []).length,
        excludedAfter: (after.excluded ?? []).length,
      },
    });
    return await viewFor(tenantId);
  } catch (e) {
    return handleError(e);
  }
}
