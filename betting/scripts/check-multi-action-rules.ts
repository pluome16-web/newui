/**
 * 一次性排查:库里有没有「一条活动配了多个奖励动作」的规则。
 *
 * ── 为什么要在上线前跑一次 ─────────────────────────────────────────────────
 * 2026-09-11(积木台批 1)给 DSL 加了一道闸:一条活动只能有一个奖励动作。
 * 加这道闸之前,这种配置的行为是**回读说发两笔、引擎只发第一笔、零报错**;
 * 加了之后,它会被 `parseRuleSpec` 判成 `spec-invalid` —— 该规则**停止发放**并进
 * `promo.exec.anomaly` 的 `invalidRules` 计数。
 *
 * 停发是有意的(停发看得见,少发看不见),但**得先知道会停哪几条**。
 * 这个脚本只读,不改任何东西;跑完照它的输出决定:改成单动作,还是让它结束。
 *
 * 用法(在目标库的环境变量下跑):
 *   npx tsx scripts/check-multi-action-rules.ts
 *
 * 退出码:0 = 没有这种规则(可以直接上);1 = 有,输出里列出了是哪几条。
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const rules = await prisma.promoRule.findMany({
    select: { id: true, tenantId: true, displayName: true, status: true, spec: true },
    orderBy: { createdAt: 'asc' },
  });

  const bad = rules.filter((r) => {
    const spec = r.spec as { actions?: unknown } | null;
    return Array.isArray(spec?.actions) && spec.actions.length > 1;
  });

  console.log(`扫了 ${rules.length} 条活动规则。`);
  if (bad.length === 0) {
    console.log('没有配多个奖励动作的规则 —— 这道闸不会拦下任何存量活动。');
    return 0;
  }

  console.log(`\n⚠️ 有 ${bad.length} 条配了多个奖励动作。加了新闸之后它们会停止发放:\n`);
  for (const r of bad) {
    const n = (r.spec as { actions: unknown[] }).actions.length;
    console.log(`  · [${r.status}] ${r.displayName}  (租户 ${r.tenantId} · 规则 ${r.id} · ${n} 个动作)`);
  }
  console.log(`
处理办法(逐条决定,不要批量改):
  · 这条活动本来就只该发一笔 → 在积木台里打开它,删掉多余的奖励积木(引擎本来也只发第一笔,改完行为不变)
  · 这条活动真的要发两笔     → 它今天就没有在发第二笔;拆成两条活动,或等批 4 的「加成」积木
  · 这条活动已经不用了       → 置为已结束
`);
  return 1;
}

main()
  .then(async (code) => { await prisma.$disconnect(); process.exit(code); })
  .catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(2); });
