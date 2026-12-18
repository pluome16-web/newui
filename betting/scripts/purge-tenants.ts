// **清空全部租户数据**(重置测试环境)。默认 dry-run,不写库。
//
//   npx tsx scripts/purge-tenants.ts               # 只统计会删什么
//   npx tsx scripts/purge-tenants.ts --apply       # 真删
//   npx tsx scripts/purge-tenants.ts --apply --keep demo   # 保留指定租户(可重复)
//
// ── 保留什么 ────────────────────────────────────────────────────────────────
// · 平台级操作员与角色(`tenantId = null`)—— 否则没人能登录平台后台建新租户;
// · 平台级游戏目录(`ProviderGame` / `GameImage` / 平台 `GameCatalogImage`)—— 否则新租户没游戏可上架;
// · schema 本身(**不跑任何迁移**,这是 CLAUDE.md 的红线)。
// 清空:全部租户及其名下所有业务数据 + `SystemState`(调度器游标,重来即可)。
//
// ── 删哪些表:不在这里写 ────────────────────────────────────────────────────
// 删除面与删除动作都复用 `scripts/e2eCleanup.ts` 的 `purgeTenants`(E2E 夹具收尾用的同一个函数),
// 表清单由 `scripts/tenantPurgeScope.ts` 按 Prisma DMMF 枚举:**schema 里每个带 `tenantId` 的模型**
// + 5 张挂在租户数据下的关系表 + 2 张松引用孤儿(`NotificationRead` / `SeedState`)。
// 守卫 `test/tenantPurgeScope.test.ts` 拿 `schema.prisma` 原文逐个对照,少覆盖一个就红。
//
// 为什么不再手写清单(2026-09-27):原来这里逐张 `deleteMany` 48 张表,而 schema 里带 `tenantId`
// 的模型已有 91 个。漏掉的 50 个里有 36 个**没有外键链**(整组对账 `Recon*`、促销进度、画像、
// LLM 用量、审批单……)—— 下面那句「删得掉租户行」的完整性证明够不着它们,于是租户删掉了、
// 孤儿行留着,**脚本报绿**。现在两道判据各管一半:外键表靠 `tenant.delete()` 拦;
// 无外键表删失败时 `purgeTenants` 抛错点名,删完再按同一份计划回数一遍,残留非零就退非零。
//
// ── 只有这个 CLI 才做的两件事(E2E 收尾不做)──────────────────────────────────
// · 清 `SystemState`(调度器游标,与租户无关,但重来一遍要归零,否则 job 以为"刚跑过");
// · dry-run 逐表报会删多少行,apply 之后回数残留。

import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';
import { countTenantRows, purgeTenants } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const KEEP = args.reduce<string[]>((acc, a, i) => (a === '--keep' && args[i + 1] ? [...acc, args[i + 1]] : acc), []);

function say(s = '') { console.log(s); }

async function main() {
  const dbUrl = process.env.DATABASE_URL ?? '';
  const dbName = dbUrl.split('/').pop()?.split('?')[0] ?? '?';

  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true, name: true } });
  const targets = tenants.filter((t) => !KEEP.includes(t.slug));

  say(`库:${dbName}   ${APPLY ? '【apply 真删】' : '【dry-run,不写库】'}`);
  say(`租户共 ${tenants.length} 个,将删 ${targets.length} 个${KEEP.length ? `(保留:${KEEP.join('、')})` : ''}`);
  say('─'.repeat(72));
  if (targets.length === 0) { say('没有要删的租户。'); await prisma.$disconnect(); return; }

  const ids = targets.map((t) => t.id);

  // 逐租户统计(让人看清代价,而不是只报一个总数)
  for (const t of targets) {
    const [users, orders, tx, grants, rounds, journal] = await Promise.all([
      prisma.user.count({ where: { tenantId: t.id } }),
      prisma.depositOrder.count({ where: { tenantId: t.id } }),
      prisma.transaction.count({ where: { tenantId: t.id } }),
      prisma.bonusGrant.count({ where: { tenantId: t.id } }),
      prisma.gameRound.count({ where: { tenantId: t.id } }),
      prisma.journalEntry.count({ where: { tenantId: t.id } }),
    ]);
    say(`  ${t.slug.padEnd(12)} 用户 ${users} · 充值单 ${orders} · 交易 ${tx} · 奖金 ${grants} · 局 ${rounds} · 分录 ${journal}`);
  }
  say();

  const plan = (await countTenantRows(ids)).filter((r) => r.count > 0);
  say(`会删除 ${plan.reduce((n, r) => n + r.count, 0)} 行(另加租户行 ${ids.length} 行),逐表:`);
  for (const r of plan) say(`  − ${r.model.padEnd(26)} ${r.count}`);
  say();

  if (!APPLY) {
    say('保留:平台级操作员/角色(tenantId=null)· 平台游戏目录 · schema 不动。');
    say('确认无误后加 --apply 执行。');
    await prisma.$disconnect();
    return;
  }

  let total = 0;
  say('删除中(按外键多轮重试,顺序由库自己决定):');
  await purgeTenants(ids, (model, count) => {
    total += count;
    if (count > 0) say(`  − ${model.padEnd(26)} ${count}`);
  });

  // 调度器游标(与租户无关,但重来一遍要归零,否则 job 以为"刚跑过")
  const { count: sys } = await prisma.systemState.deleteMany({});
  total += sys;
  if (sys > 0) say(`  − ${'SystemState(调度游标)'.padEnd(26)} ${sys}`);

  // 回数:无外键的表不会被 tenant.delete() 替我们查,删完按同一份计划再数一遍
  const residue = (await countTenantRows(ids)).filter((r) => r.count > 0);
  if (residue.length > 0) {
    say(`❌ 删完仍有残留:${residue.map((r) => `${r.model} ${r.count}`).join('、')}`);
    process.exitCode = 1;
  }
  say();
  say(`${residue.length > 0 ? '⚠️' : '✅'} 共删除 ${total} 行。`);

  // 收尾自检:剩余租户 + 平台级资产还在
  const left = await prisma.tenant.count();
  const platformOps = await prisma.operator.count({ where: { tenantId: null } });
  const catalog = await prisma.providerGame.count();
  say(`剩余租户 ${left} 个 · 平台操作员 ${platformOps} 个 · 平台游戏目录 ${catalog} 条`);
  if (platformOps === 0) say('⚠️ 平台操作员为 0 —— 你将无法登录平台后台,需要重跑 seed 或手工建账号。');

  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
