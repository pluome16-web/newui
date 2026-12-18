import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { jsonOk, handleError } from '@/lib/api';

// 「AI 说做不到」的台账(PRD `2026-08-08-ai-campaign-spec-generation.md` §3.6)。
//
// **纯只读、纯租户自见。** 写入在 `promoSpecDraftService`,这里只负责让运营回看
// 自己提过什么 —— 重复提正是需求强度信号,所以**不去重**;
// 也**不设已读/处理状态**(2026-08-08 用户定:等有真实使用量再说,
// 现在加只会多一个没人维护的字段)。
//
// ── 为什么用 tenantOnly 而不是 tenantFilter ────────────────────────────────
// 这张表逐行存的是**运营亲手打的那句话**。产品决定是「明细只租户自见,
// 平台只看一个聚合条数」(§3.6)—— 所以这条路径对平台超管也不开,
// 平台侧的那个数在 `/api/admin/tenants/[id]/config` 里单独给。
// 用 tenantFilter 的话平台超管会连原文一起读到,那正好把这条决定架空。

/** 一次给多少条。台账是回看用的,不做分页 —— 真到几百条那天再说。 */
const LIMIT = 200;

export async function GET() {
  try {
    const { operator } = await adminScope('marketing.manage', { tenantOnly: true });
    const tenantId = operator.tenantId ?? '';

    const [rows, total] = await Promise.all([
      prisma.promoCantDo.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: LIMIT,
        select: { id: true, description: true, cantDo: true, createdAt: true },
      }),
      prisma.promoCantDo.count({ where: { tenantId } }),
    ]);

    // `total` 与 `rows.length` 分开回:截断了要让界面说得出来,
    // 否则运营看到 200 条会以为总共就这些(「我没看到问题」不是「没有问题」)。
    return jsonOk({ rows, total, limit: LIMIT });
  } catch (e) {
    return handleError(e);
  }
}
