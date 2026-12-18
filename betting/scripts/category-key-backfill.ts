/**
 * 给**存量的自建一级分类**补稳定标识(2026-09-07,战役「返水按场馆定价」T02 · 裁决 D-21)。
 *
 * 为什么需要它:内置的 8 个分类各有一个稳定 key,而租户/平台**自己建的**一级分类
 * 一直没有。旧的五层继承链里这不痛不痒(没 key 就落默认层,默认层有值);
 * 场馆模型没有默认层 —— 解析不出一级 key = 未归属 = **不返水 + 打码 0%**,
 * 对玩家是静默的少给钱。新建的分类从这一批起在建行时就有标识,存量只能靠这条命令。
 *
 * ── 三条性质,照着它判断能不能重跑 ────────────────────────────────────────
 * ① **幂等**:只写 `key IS NULL` 的行,可以反复跑。漏跑一次的补救就是再跑一次。
 * ② **不覆盖已有标识**:标识一旦生成就是费率网格/结算模式/打码贡献三块配置的键,
 *    改它等于把配置对应的格子丢掉,而且不报错。
 * ③ **与自动建行共用同一份实现**(`src/lib/categoryKeys.ts`)—— 各写一遍的形态是
 *    两条路生成规则不同,而库里混着两种形态的标识没人看得出来。
 *
 * 漏跑的表现:那些分类下的游戏在场馆表里建不出行 → 玩家的这批投注不返水、
 * 礼金打码不推进 —— **不报错**。
 * 但它**不完全依赖人记得**:目录同步任务(`elitehubz-catalog-sync`)每轮开头也会跑
 * 同一个函数,所以最迟第二天会自愈。这条命令是给「上线当天立刻补齐」用的。
 *
 * 用法:`npx tsx scripts/category-key-backfill.ts`(跑在哪个库由 DATABASE_URL 决定)
 */
import { prisma } from '../src/lib/prisma';
import { backfillCategoryKeys } from '../src/lib/categoryKeys';
import { isBuiltinCategoryKey, isSynthesizedCategoryKey } from '../src/lib/categoryKeySpec';

async function main() {
  const before = await prisma.gameCategory.findMany({
    select: { id: true, tenantId: true, key: true, label: true },
    orderBy: { createdAt: 'asc' },
  });
  const pending = before.filter((c) => !c.key);
  console.log(`一级分类共 ${before.length} 个,其中 ${pending.length} 个没有稳定标识`);
  for (const c of pending) console.log(`  待补:${c.label}(${c.tenantId ? '租户自建' : '平台自建'})`);
  if (pending.length === 0) console.log('无需回填(这条命令是幂等的,重复跑没有副作用)');

  const res = await backfillCategoryKeys();
  console.log(`补了 ${res.filled} 个`);

  // ── 收尾自检:不许「跑完了」就当成「补齐了」──────────────────────────────
  // 逐行写里任何一次静默失败都会留下 null,而脚本照样正常退出。
  const after = await prisma.gameCategory.findMany({ select: { key: true, label: true, tenantId: true } });
  const stillEmpty = after.filter((c) => !c.key);
  // 顺带验一条**这次改动的核心不变量**:合成标识不许与内置标识混为一谈 ——
  // 混了的表现是自建分类在后台显示成「内置」、删除按钮消失(能力凭空没了而全绿)。
  const misjudged = after.filter((c) => isSynthesizedCategoryKey(c.key) && isBuiltinCategoryKey(c.key));
  console.log(`复核:仍无标识 ${stillEmpty.length} · 被误判成内置的合成标识 ${misjudged.length}`);
  if (stillEmpty.length || misjudged.length) {
    for (const c of stillEmpty) console.error(`  仍无标识:${c.label}`);
    throw new Error('回填未达成:上面两个数必须都是 0');
  }
  const synth = after.filter((c) => isSynthesizedCategoryKey(c.key)).length;
  console.log(`✅ 全部分类都有稳定标识(内置 ${after.length - synth} 个 · 自建 ${synth} 个)`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error(e); process.exit(1); });
