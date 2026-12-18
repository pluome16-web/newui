/**
 * 只读扫描:库里有没有「事件触发 + 免打码现金」的存量活动。
 *
 * **为什么必须在拆闸之前跑**(PRD `2026-09-19-uncapped-cash-on-event` §-1 第 6 问):
 * 这种形态今天过不了 zod,所以**理论上**不该存在。但 `promoExecutor.ts:236-240` 明写着
 * 存在绕过服务层的写入路径(直改库 / 迁移脚本 / 将来新增写入点),而这种行今天会被判
 * `spec-invalid` 而**停发** —— 闸一撤,它们**当场开始发免打码现金**,方向正好是最坏的那个。
 *
 * 所以这不是「顺手查一下」,是拆闸的前置动作:先看见有没有,再决定拆不拆得起。
 * 照 `check-multi-action-rules.ts` 的形状(只读、可反复跑、输出给人看)。
 *
 * 用法:`npx tsx scripts/check-event-creditcash-rules.ts`
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

type Spec = { trigger?: { kind?: string; event?: string }; actions?: Array<{ type?: string }> };

async function main() {
  // 跨租户扫 —— 这是一次性的上线前体检,不是业务查询(故不带租户作用域,见文件头)。
  const rules = await prisma.promoRule.findMany({
    select: { id: true, tenantId: true, displayName: true, status: true, visible: true, spec: true },
  });
  const hits = rules.filter((r) => {
    const s = (r.spec ?? {}) as Spec;
    return s.trigger?.kind === 'event' && (s.actions ?? []).some((a) => a.type === 'creditCash');
  });

  console.log(`扫了 ${rules.length} 条活动。`);
  if (hits.length === 0) {
    console.log('✅ 0 条「事件触发 + 免打码现金」的存量行 —— 拆闸不会让任何存量活动突然开始发钱。');
    return;
  }
  console.log(`⚠️ ${hits.length} 条命中。**闸一撤它们会立刻开始发免打码现金**,逐条确认再上线:`);
  for (const h of hits) {
    const s = h.spec as Spec;
    console.log(`  · [${h.status}${h.visible ? ' 玩家可见' : ''}] ${h.displayName}`
      + ` (租户 ${h.tenantId} · 规则 ${h.id} · 触发 ${s.trigger?.event})`);
  }
  process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
