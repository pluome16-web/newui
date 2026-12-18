import 'server-only';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { countRuleChars, ruleDocIntent } from './lotteryRuleDocSpec';

// 六合彩 · **玩法规则**的读写(2026-09-13 战役「六合彩修复」T16,PRD 2026-09-11-lottery-history-and-rules §3.2)。
//
// **这是 `LotteryRuleDoc` 这张表唯一的读写处**(读者白名单 `test/lotteryRuleDocReaders.test.ts`)。
// 下注路由、`placeBets`、`loadLotteryConfig` 一处都不许读它 —— 规则另存一张表的全部理由就是「每笔注不白读 20KB」。
// 口径(字数、上限、空白 = 清空)全在纯层 `lotteryRuleDocSpec.ts`,这里只取数、落库。

const DEFAULT_CODE = 'hk6';

/** 业务拒绝(超字数)。消息写给运营看。 */
export class LotteryRuleDocError extends DomainError {}

/** 后台编辑器 / 玩家弹层取原文。没配 = null。 */
export async function getRuleDoc(tenantId: string, lotteryCode = DEFAULT_CODE) {
  return prisma.lotteryRuleDoc.findFirst({
    where: { tenantId, lotteryCode },
    select: { content: true, updatedBy: true, updatedAt: true },
  });
}

/**
 * 玩家近期开奖接口用:**只判那一行在不在,不读原文**(PRD §3.2.4)。
 * 那个接口每次进六合彩页都打一次,读原文 = 每次进页白读最多 20KB。
 */
export async function hasRuleDoc(tenantId: string, lotteryCode = DEFAULT_CODE): Promise<boolean> {
  const row = await prisma.lotteryRuleDoc.findFirst({ where: { tenantId, lotteryCode }, select: { id: true } });
  return row !== null;
}

export type SaveRuleDocResult =
  | { action: 'saved'; beforeChars: number; afterChars: number }
  | { action: 'cleared'; beforeChars: number; deleted: boolean };

/** 保存:超字数拒绝;只有空白 = 清空(删掉那一行);否则按 (租户, 彩种) 唯一键写入。 */
export async function saveRuleDoc(tenantId: string, text: string, actor: string, lotteryCode = DEFAULT_CODE): Promise<SaveRuleDocResult> {
  const intent = ruleDocIntent(text);
  if (intent.kind === 'tooLong') throw new LotteryRuleDocError(intent.message);
  return prisma.$transaction(async (tx) => {
    const before = await tx.lotteryRuleDoc.findFirst({ where: { tenantId, lotteryCode }, select: { content: true } });
    const beforeChars = before ? countRuleChars(before.content) : 0;
    if (intent.kind === 'clear') {
      const { count } = await tx.lotteryRuleDoc.deleteMany({ where: { tenantId, lotteryCode } });
      return { action: 'cleared' as const, beforeChars, deleted: count > 0 };
    }
    await tx.lotteryRuleDoc.upsert({
      where: { tenantId_lotteryCode: { tenantId, lotteryCode } },
      create: { tenantId, lotteryCode, content: text, updatedBy: actor },
      update: { content: text, updatedBy: actor },
    });
    return { action: 'saved' as const, beforeChars, afterChars: intent.chars };
  });
}
