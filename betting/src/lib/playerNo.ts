import 'server-only';
import { prisma } from './prisma';
import { PLAYER_NO_LEN } from './playerNoSpec';
// 生成器**单独一个文件**:`prisma/seed.ts` 要用它,而 seed 用自己的 PrismaClient,
// 不该被拖进 `./prisma` 这条引用链。规则仍然只有一处 —— 见 playerNoGen 的说明。
import { newPlayerNo } from './playerNoGen';

export { newPlayerNo };

/**
 * 玩家编号的**分配**(口径在 `playerNoSpec.ts`,那一层无 IO、可单测)。
 *
 * ── 为什么要重试 ──────────────────────────────────────────────────────────
 * 90 亿个号里随机取,百万玩家时撞号的概率也只有百万分之几 —— 但「概率极低」不是
 * 「不会发生」,而它发生时的形态是**注册接口 500**。所以撞了就换一个再试。
 *
 * ⚠️ **唯一性由数据库约束保证,不由「先查再插」保证**:先 `findUnique` 再 `create`
 * 的写法在并发下会双双查到「没人用」然后一起插入 —— 而这条路径正是注册,
 * 高峰期天然并发。这里的做法是**直接插,撞了(P2002)再换号**,让约束当裁判。
 */

/**
 * 撞号重试的次数上限。
 *
 * 4 次在百万玩家规模下的「全部撞上」概率约 (1e-4)^4 = 1e-16 —— 实际不可达;
 * 设上限是为了**让它有个确定的失败点**,而不是在极端情况下无限循环占着连接。
 */
export const PLAYER_NO_MAX_TRIES = 4;

/** Prisma 的唯一约束冲突。 */
function isUniqueViolation(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: string }).code === 'P2002';
}

/**
 * 给一个**已存在**的用户补一个编号(幂等:已有就不动)。回填脚本用。
 *
 * 返回它最终的编号 —— 调用方据此计数,而不是按「改了几行」计数:
 * 幂等跳过的那些也该算「已就位」。
 */
export async function ensurePlayerNo(userId: string): Promise<string> {
  const cur = await prisma.user.findUnique({ where: { id: userId }, select: { playerNo: true } });
  if (cur?.playerNo) return cur.playerNo;
  for (let i = 0; i < PLAYER_NO_MAX_TRIES; i++) {
    const no = newPlayerNo();
    try {
      await prisma.user.update({ where: { id: userId }, data: { playerNo: no } });
      return no;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  throw new Error(`分配玩家编号失败:连续 ${PLAYER_NO_MAX_TRIES} 次撞号(${PLAYER_NO_LEN} 位)`);
}
