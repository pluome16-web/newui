import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { hasPermission } from '@/lib/adminSession';
import { writeAudit } from '@/lib/audit';
import { getRuleDoc, saveRuleDoc } from '@/lib/lotteryRuleDoc';
import { RULE_DOC_MAX_CHARS, ruleDocAccess } from '@/lib/lotteryRuleDocSpec';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 后台 · 六合彩「玩法规则」(2026-09-13 战役「六合彩修复」T16,PRD 2026-09-11-lottery-history-and-rules §3.2)。
// GET 取原文 · PUT 保存(只有空白 = 清空,删掉那一行 → 玩家端入口消失)。**租户一律取会话**。
// 读写都要 `lottery.manage`(与配置页同一个权限):页面不给按钮不算数,直接调接口同样在这里拒。
// 另开这条路由而不是往 `api/admin/lottery/route.ts` 里加分支:那个文件 T25 在改,且规则不进 `LotteryConfig`。

async function access() {
  const { operator } = await adminScope(undefined, { tenantOnly: true });
  return { operator, ...ruleDocAccess((k) => hasPermission(operator, k)) };
}

export async function GET() {
  try {
    const { operator, canRead } = await access();
    if (!canRead) return jsonError('无权限:玩法规则需要「六合彩配置」权限', 403);
    const doc = await getRuleDoc(operator.tenantId!);
    return jsonOk({ content: doc?.content ?? '', updatedBy: doc?.updatedBy ?? null, updatedAt: doc?.updatedAt ?? null, maxChars: RULE_DOC_MAX_CHARS });
  } catch (e) {
    return handleError(e);
  }
}

const bodySchema = z.object({ content: z.string() });

export async function PUT(req: Request) {
  try {
    const { operator, canWrite } = await access();
    if (!canWrite) return jsonError('无权限:修改玩法规则需要「六合彩配置」权限', 403);
    const parsed = bodySchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return jsonError('参数错误');
    const tid = operator.tenantId!;
    const r = await saveRuleDoc(tid, parsed.data.content, operator.email);
    if (r.action === 'cleared') {
      // 本来就没有规则时再「清空」一次:不是一次改动,不留审计
      if (r.deleted) {
        await writeAudit({
          tenantId: tid, actorLabel: operator.email, action: 'lottery.rules.clear', targetType: 'LotteryRuleDoc',
          metadata: { lotteryCode: 'hk6', beforeChars: r.beforeChars },
        });
      }
      return jsonOk({ action: 'cleared' });
    }
    // 审计留**保存后的全文**:这是规则唯一的版本历史 —— 玩家拿「当时写的是 X」来客诉时,只有它能对质。
    await writeAudit({
      tenantId: tid, actorLabel: operator.email, action: 'lottery.rules.save', targetType: 'LotteryRuleDoc',
      metadata: { lotteryCode: 'hk6', beforeChars: r.beforeChars, afterChars: r.afterChars, content: parsed.data.content },
    });
    return jsonOk({ action: 'saved', chars: r.afterChars });
  } catch (e) {
    return handleError(e);
  }
}
