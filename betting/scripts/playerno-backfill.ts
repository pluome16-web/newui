/**
 * 给**存量玩家**补玩家编号(2026-08-29)。
 *
 * 为什么需要它:`User.playerNo` 是随机 10 位数字,而随机值**做不了数据库默认值** ——
 * 加列那一刻库里已有的玩家全是 null。新注册的在注册路径里分配,存量只能靠这条命令。
 *
 * ── 三条性质,照着它判断能不能重跑 ────────────────────────────────────────
 * ① **幂等**:已有编号的跳过,可以反复跑。漏跑一次的补救就是再跑一次。
 * ② **只写 null 的行**,绝不覆盖已有编号 —— 编号一旦发给玩家就不能变
 *    (他记在本子上、写在工单里)。
 * ③ **逐个分配、撞号自动重试**(`ensurePlayerNo`),与注册路径共用同一套逻辑;
 *    各写一遍的形态是两条路生成规则不同,而库里混着两种形态的号没人看得出来。
 *
 * 漏跑的表现:那些玩家的账户页不显示编号、客服按编号也搜不到他们 ——
 * **不报错**,所以它在交接文档的「一次性动作」里。
 *
 * 用法:`npm run playerno:backfill`(跑在哪个库由 DATABASE_URL 决定)
 */
import { prisma } from '../src/lib/prisma';
import { ensurePlayerNo } from '../src/lib/playerNo';
import { isValidPlayerNo } from '../src/lib/playerNoSpec';

async function main() {
  const total = await prisma.user.count();
  const pending = await prisma.user.findMany({
    where: { playerNo: null },
    select: { id: true, username: true },
  });
  console.log(`玩家共 ${total} 人,其中 ${pending.length} 人没有编号`);
  if (pending.length === 0) {
    console.log('无需回填(这条命令是幂等的,重复跑没有副作用)');
  }

  let done = 0;
  for (const u of pending) {
    const no = await ensurePlayerNo(u.id);
    done++;
    if (done <= 5 || done % 500 === 0) console.log(`  ${u.username} → ${no}`);
  }
  if (pending.length > 5) console.log(`  …共分配 ${done} 个`);

  // ── 收尾自检:**不许「跑完了」就当成「补齐了」** ────────────────────────
  // 逐个分配的循环里任何一次静默失败(被吞的异常、库里并发插入)都会留下 null,
  // 而脚本照样正常退出。这里回头数一遍,并顺带验形态 —— 形态错的号
  // (位数不对/首位是 0)在客服那里的表现是「搜不到人」,而它看起来完全正常。
  const after = await prisma.user.findMany({ select: { playerNo: true } });
  const stillNull = after.filter((u) => !u.playerNo).length;
  const malformed = after.filter((u) => u.playerNo && !isValidPlayerNo(u.playerNo)).length;
  const distinct = new Set(after.map((u) => u.playerNo).filter(Boolean)).size;
  console.log(`复核:仍无编号 ${stillNull} · 形态不合法 ${malformed} · 去重后 ${distinct}/${after.length}`);
  if (stillNull || malformed || distinct !== after.length) {
    throw new Error('回填未达成:上面三个数必须是 0 / 0 / 全部不重复');
  }
  console.log('✅ 全部玩家都有唯一且合法的编号');
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
