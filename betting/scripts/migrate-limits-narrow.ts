// limits 收窄迁移(#225,2026-07-25):从存量 `PromoRule.spec.limits` 里剥掉
// `dedupeBy` 与 `perUser.window` —— 两个引擎从没读过的字段(理由见 promoRules.ts)。
//
// ── 为什么必须先跑这个再上新代码 ────────────────────────────────────────────
// `RuleSpecSchema` 是 `.strict()` 的。新 schema 删掉这两个字段之后,库里**还带着它们**
// 的 spec 会被判「多余键」→ `parseRuleSpec` 失败 → 执行器把该规则计入 `invalidRules`
// 并跳过 → **所有规则静默停发**。顺序反了就是一次线上事故。
//
// ── contentHash 与 version ──────────────────────────────────────────────────
// spec 的字节变了,`contentHash` 必须跟着重算 —— 否则库里存的哈希与 spec 对不上,
// 之后第一次真实编辑会拿**陈旧哈希**去比,`nextVersion` 判成"内容没变"而不 bump,
// 于是「改了规则忘 bump」那条链(旧幂等键判已发 → 新版本首批用户静默拿不到钱)复活。
// `version` 也 +1:发放语义没变,但**存的 spec 文本变了**,审计要能区分这两版
// (幂等键不含 version,所以 bump 不会造成重发)。
//
// 默认 dry-run;`--apply` 才写。可重复跑(已清理过的规则不会再动)。

import { prisma } from '../src/lib/prisma';
import { contentHashOf, parseRuleSpec } from '../src/lib/promoRules';

const APPLY = process.argv.includes('--apply');

/** 剥字段。返回 null = 本来就干净,不用动。 */
function narrow(spec: unknown): unknown | null {
  if (spec === null || typeof spec !== 'object') return null;
  const s = spec as Record<string, unknown>;
  const limits = s.limits;
  if (limits === null || typeof limits !== 'object') return null;
  const l = limits as Record<string, unknown>;

  let touched = false;
  const nextLimits: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(l)) {
    if (k === 'dedupeBy') { touched = true; continue; }
    if (k === 'perUser' && v !== null && typeof v === 'object') {
      const pu = v as Record<string, unknown>;
      if ('window' in pu) {
        touched = true;
        const { window: _drop, ...rest } = pu;
        nextLimits.perUser = rest;
        continue;
      }
    }
    nextLimits[k] = v;
  }
  return touched ? { ...s, limits: nextLimits } : null;
}

async function main() {
  const db = process.env.DATABASE_URL?.split('/').pop()?.split('?')[0] ?? '?';
  const rows = await prisma.promoRule.findMany({
    select: { id: true, tenantId: true, displayName: true, status: true, version: true, spec: true },
  });
  console.log(`库 ${db} · 规则 ${rows.length} 条 · ${APPLY ? '**写入模式**' : 'dry-run(加 --apply 才写)'}\n`);

  let changed = 0, clean = 0, bad = 0;
  for (const r of rows) {
    const next = narrow(r.spec);
    if (!next) { clean += 1; continue; }

    // **迁移产物必须自己先过一遍新 zod** —— 剥完仍不合法就别写进去,
    // 否则等于用一次迁移把规则从"能发"改成"解析失败静默不发"。
    const parsed = parseRuleSpec(next);
    if (!parsed.ok) {
      bad += 1;
      console.log(`  ✗ ${r.displayName}(${r.id}):剥完仍不过 zod,跳过 —— ${parsed.issues.join('; ')}`);
      continue;
    }

    const hash = contentHashOf(parsed.spec);
    changed += 1;
    console.log(`  ${APPLY ? '✔' : '·'} ${r.status} 「${r.displayName}」 v${r.version}→v${r.version + 1}  hash ${String(hash).slice(0, 8)}…`);
    if (APPLY) {
      await prisma.promoRule.update({
        where: { id: r.id },
        data: { spec: parsed.spec as object, contentHash: hash, version: r.version + 1 },
      });
    }
  }

  console.log(`\n需清理 ${changed} · 本来干净 ${clean} · 剥后仍非法 ${bad}`);
  if (bad > 0) process.exitCode = 1; // 有规则没迁成 → 上新代码会让它停发,必须先处理
  if (!APPLY && changed > 0) console.log('\n确认无误后加 --apply 重跑。');
}

main().finally(() => prisma.$disconnect());
