import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { MANUAL_VENUE_RULES } from '@/lib/venueSpec';
import { listVenues, createVenue, updateVenue, deleteVenue } from '@/lib/venues';

// 场馆表的后台 CRUD(PRD `2026-09-07-rebate-venue-split` §3.2;战役 T01)。
//
// **权限 `games.manage`**(PRD D-13),与游戏目录同一把钥匙 —— 场馆是"游戏怎么分堆"
// 这件事,和上架、分类同一个人管。**不新增权限键。**
//
// **`tenantOnly: true`**:场馆表没有平台级(`RebateVenue.tenantId` 非空),
// 平台操作员在这里没有可操作的对象。租户 id 只来自会话,**不从请求体取**(隔离铁律)。
//
// ⚠️ **本单不进菜单、不加图标、没有页面** —— 那是 T05 连页面一起做。这里只交接口。
//
// 判定与拒绝理由全在 `venues.ts` / `venueSpec.ts`;这一层只做鉴权、解参、写审计。
// 业务拒绝一律是 `VenueError extends DomainError`,`handleError` 会原样透出给运营看 ——
// 抛裸 `Error` 的话运营看到的是「服务器错误,请稍后重试」,而真实原因被吞掉。

export const dynamic = 'force-dynamic';

async function scopeOf() {
  const { operator } = await adminScope('games.manage', { tenantOnly: true });
  return { operator, tenantId: operator.tenantId! };
}

export async function GET() {
  try {
    const { tenantId } = await scopeOf();
    return jsonOk({ venues: await listVenues(tenantId) });
  } catch (e) {
    return handleError(e);
  }
}

// **运营可手工建的规则**(2026-09-08 PRD D-9)。用 `MANUAL_VENUE_RULES` 而不是 `VENUE_RULES`:
// 后者是 `rule` 列的取值集合,里面还有系统自动维护的那两档(`vendor` 由目录同步建、
// `game` 是平台游戏每款一行)。直接拿全集当 zod,等于每加一档自动规则就顺手给运营
// 开了一个「手工建自动行」的口子 —— 而那种行下一轮同步会与自动行撞唯一约束,
// 表现是运营建完看着好好的,第二天变成一条建行失败的记录。
const ruleSchema = z.enum(MANUAL_VENUE_RULES);

const createSchema = z.object({
  // 稳定标识:费率网格、结算模式、打码贡献三块配置都按它做键,所以限成好写好认的字符集。
  key: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/, '标识只能用小写字母、数字、- 和 _,2~40 位'),
  name: z.string().trim().min(1).max(40),
  rule: ruleSchema,
  categoryKey: z.string().trim().min(1).max(40).optional(),
  vendorKey: z.string().trim().min(1).max(64).optional(),
  subCategoryId: z.string().trim().min(1).optional(),
  gameCodes: z.array(z.string().trim().min(1)).max(500).optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  enabled: z.boolean().optional(),
});

export async function POST(req: Request) {
  try {
    const { operator, tenantId } = await scopeOf();
    const parsed = createSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const row = await createVenue(tenantId, parsed.data);
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'rebate.venue_create',
      targetType: 'rebate_venue', targetId: row.key,
      metadata: { name: row.name, rule: row.rule, categoryKey: row.categoryKey, members: row.gameCodes.length },
    });
    return jsonOk(row);
  } catch (e) {
    return handleError(e);
  }
}

const patchSchema = z.object({
  key: z.string().trim().min(1),
  name: z.string().trim().min(1).max(40).optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  enabled: z.boolean().optional(),
  gameCodes: z.array(z.string().trim().min(1)).max(500).optional(),
  // 场馆费率(游戏商收取),万分比:0–10000(= 0%–100%);null = 清空(未填)。只给游戏报表用(PRD 2026-10-05 §3.3)。
  feeRateBps: z.number().int().min(0, '场馆费率不能小于 0%').max(10000, '场馆费率不能超过 100%').nullable().optional(),
});

export async function PATCH(req: Request) {
  try {
    const { operator, tenantId } = await scopeOf();
    const parsed = patchSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '参数错误');
    const { key, ...patch } = parsed.data;
    // 改费率要留「改前 → 改后」:先记下改前的值(审计里只有改后的话,事后答不出是从多少改的)。
    const before = patch.feeRateBps !== undefined ? (await listVenues(tenantId)).find((v) => v.key === key)?.feeRateBps ?? null : undefined;
    const row = await updateVenue(tenantId, key, patch);
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'rebate.venue_update',
      targetType: 'rebate_venue', targetId: key,
      metadata: before !== undefined ? { ...patch, feeRateBpsBefore: before } : patch,
    });
    return jsonOk(row);
  } catch (e) {
    return handleError(e);
  }
}

export async function DELETE(req: Request) {
  try {
    const { operator, tenantId } = await scopeOf();
    const key = new URL(req.url).searchParams.get('key') ?? '';
    await deleteVenue(tenantId, key);
    await writeAudit({
      tenantId, actorLabel: operator.email, action: 'rebate.venue_delete',
      targetType: 'rebate_venue', targetId: key,
    });
    return jsonOk({ key });
  } catch (e) {
    return handleError(e);
  }
}
