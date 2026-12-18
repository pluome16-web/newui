// 打码贡献范围迁移(2026-07-25):`params.wageringGameScope` → `params.wageringScope`。
//
// ── 为什么必须先跑这个再上新代码 ────────────────────────────────────────────
// `RuleSpecSchema` 是 `.strict()` 的,新 schema 里 `wageringGameScope` 已不存在、
// `wageringScope` 是**必填**。库里还带着旧字段的 spec 会同时踩两条:多余键 + 缺必填键
// → `parseRuleSpec` 失败 → 执行器把该规则计入 `invalidRules` 并跳过 → **静默停发**。
// **这一次生产上有 3 条 ACTIVE 规则在真实发放**(上一次只有 1 条 ENDED),顺序反了
// 就是活规则停发,而症状是"没人收到奖金"而不是报错。
//
// ── 一律落 `ALL_GAMES`,不做任何"聪明"的推断 ────────────────────────────────
// 旧字段的值恒为 null(三个执行器从没传过它,所以也从没有过非 null 的存量),
// 语义就是全游戏 100%。落 `ALL_GAMES` = **零经济变化**。要改成按游戏加权是运营的
// 显式决定,不该由一次迁移替他做 —— 那会在没有任何人知情的情况下改变在途玩法的打码难度。
//
// ── 顺带补上一个盲点(上一版迁移脚本的教训)────────────────────────────────
// `migrate-limits-narrow.ts` 只对「需要改的」规则调 parseRuleSpec,判成「本来干净」的
// 那些**根本没验证过** —— 于是"本来干净 N"只证明没有那两个旧字段,不证明能被引擎解析。
// 上次只有 1 条 ENDED 规则时无所谓;现在它是"静默停发"的唯一守门人。所以本脚本
// **对每一条规则都做最终校验**,任一条不过就非零退出。

import { prisma } from '../src/lib/prisma';
import { contentHashOf, parseRuleSpec } from '../src/lib/promoRules';

const APPLY = process.argv.includes('--apply');

/** 把一条 spec 的每个 grantLockedBonus 动作从旧字段换成新字段。null = 本来就不用动。 */
function migrate(spec: unknown): unknown | null {
  if (spec === null || typeof spec !== 'object') return null;
  const s = spec as Record<string, unknown>;
  const actions = s.actions;
  if (!Array.isArray(actions)) return null;

  let touched = false;
  const next = actions.map((a) => {
    if (a === null || typeof a !== 'object') return a;
    const act = a as Record<string, unknown>;
    if (act.type !== 'grantLockedBonus') return a; // creditCash 的 params 是空对象,不涉及
    const params = (act.params ?? {}) as Record<string, unknown>;
    if (!('wageringGameScope' in params) && 'wageringScope' in params) return a; // 已经是新形态
    touched = true;
    const { wageringGameScope: _drop, ...rest } = params;
    // 旧值恒 null(从没被写过非 null);即便有,也不推断 —— 一律 ALL_GAMES,保持现有经济。
    return { ...act, params: { ...rest, wageringScope: 'ALL_GAMES' } };
  });
  return touched ? { ...s, actions: next } : null;
}

async function main() {
  const db = process.env.DATABASE_URL?.split('/').pop()?.split('?')[0] ?? '?';
  const rows = await prisma.promoRule.findMany({
    select: { id: true, displayName: true, status: true, triggerKind: true, version: true, spec: true },
  });
  console.log(`库 ${db} · 规则 ${rows.length} 条 · ${APPLY ? '**写入模式**' : 'dry-run(加 --apply 才写)'}\n`);

  let changed = 0, clean = 0, bad = 0;
  for (const r of rows) {
    const next = migrate(r.spec);
    const finalSpec = next ?? r.spec;

    // **每一条都验**(不只是改动过的)—— 见文件头的盲点说明。
    const parsed = parseRuleSpec(finalSpec);
    if (!parsed.ok) {
      bad += 1;
      console.log(`  ✗ ${r.status}/${r.triggerKind} 「${r.displayName}」:${next ? '迁移后' : '未改动但'}仍不过 zod`);
      console.log(`      ${parsed.issues.join(' ; ')}`);
      continue;
    }
    if (!next) { clean += 1; continue; }

    const hash = contentHashOf(parsed.spec);
    changed += 1;
    console.log(`  ${APPLY ? '✔' : '·'} ${r.status}/${r.triggerKind} 「${r.displayName}」 v${r.version}→v${r.version + 1}`);
    if (APPLY) {
      await prisma.promoRule.update({
        where: { id: r.id },
        data: { spec: parsed.spec as object, contentHash: hash, version: r.version + 1 },
      });
    }
  }

  console.log(`\n需迁移 ${changed} · 已是新形态且合法 ${clean} · **不过 zod ${bad}**`);
  if (bad > 0) {
    console.log('\n⚠️ 有规则过不了新 schema —— 上新代码会让它们静默停发。先处理再部署。');
    process.exitCode = 1;
  } else {
    console.log('全部规则都能被新引擎解析 —— 可以安全部署新代码。');
  }
  if (!APPLY && changed > 0) console.log('\n确认无误后加 --apply 重跑。');
}

main().finally(() => prisma.$disconnect());
