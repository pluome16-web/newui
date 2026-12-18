/**
 * **删租户必须删到 schema 里每一个带 `tenantId` 的模型**(2026-09-27)。
 *
 * 守的那句话:运维清库 CLI `scripts/purge-tenants.ts` 与 E2E 收尾共用同一份删除面
 * (`scripts/tenantPurgeScope.ts`),而这份删除面**覆盖 schema 里每个带 `tenantId` 的模型**。
 *
 * 为什么要钉:`purge-tenants.ts` 原来手写 48 张表,schema 里已有 91 个带 `tenantId` 的模型,
 * 漏掉的里有 36 个没有外键链(整组 `Recon*` 等)—— 删租户时它们不报错、只留下孤儿行。
 * 「最后那句 `tenant.delete()` 是完整性证明」只对**有外键**的表成立,够不着这一类。
 *
 * 判据取**另一个来源**:直接读 `prisma/schema.prisma` 原文数模型,不拿删除面自己用的 DMMF 对自己
 *(同源对照恒真)。两个方向都钉:
 *   · 拆掉任何一个模型的覆盖 → 必红(③,逐个模型各验一次);
 *   · schema 里凭空多一个带 `tenantId` 却没被覆盖的模型 → 必红(④);
 *   · CLI 不许退回手写清单(⑤)—— 否则删除面对了、CLI 却不走它。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { purgeCoveredModels, TENANT_SCOPED_MODELS } from '../scripts/tenantPurgeScope';
import { blankComments } from './riskEvalSites';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const SCHEMA = read('prisma/schema.prisma');

/** schema 原文里带 `tenantId` 字段的模型名(不含 `Tenant` 自己)。注释行不算。 */
function tenantModelsInSchema(schema: string): string[] {
  const out: string[] = [];
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const [, name, body] = m;
    if (name === 'Tenant') continue;
    const hasTenantId = body.split('\n').some((line) => /^\s*tenantId\s+\w/.test(line.replace(/\/\/.*$/, '')));
    if (hasTenantId) out.push(name);
  }
  return out;
}

/** 带 `tenantId` 却不在删除面里的模型 —— 非空即红。 */
function uncovered(schema: string, covered: ReadonlySet<string>): string[] {
  return tenantModelsInSchema(schema).filter((m) => !covered.has(m));
}

const COVERED = purgeCoveredModels();
const FROM_SCHEMA = tenantModelsInSchema(SCHEMA);

test('① 扫描面没塌:schema 原文里数得出带 tenantId 的模型,代表样本都在', () => {
  // 前置断言:判据取空的话,② 恒真通过(纪律 ②ᶻ″)。
  assert.ok(FROM_SCHEMA.length >= 80, `只数到 ${FROM_SCHEMA.length} 个带 tenantId 的模型 —— 解析大概坏了`);
  // 样本各代表一种形状:有外键的主表 · 无外键的对账主表 · 两层 Restrict 链的叶子 · 可空 tenantId
  for (const n of ['User', 'ReconException', 'ReconAttachment', 'GameSubCategory']) {
    assert.ok(FROM_SCHEMA.includes(n), `判据认不出 ${n} 带 tenantId 了 —— 它是本守卫的代表性样本`);
  }
  assert.ok(!FROM_SCHEMA.includes('Tenant'), 'Tenant 自己不算租户数据');
});

test('② schema 里每个带 tenantId 的模型都在删租户的删除面里', () => {
  const missing = uncovered(SCHEMA, COVERED);
  assert.deepEqual(missing, [],
    `这些模型带 tenantId,删租户时不会被删(没外键的会变成孤儿行,且不报错):${missing.join('、')}`
    + ' —— 若刚改了 schema,先跑 npx prisma generate(删除面按生成出的 DMMF 枚举)');
  // 反方向:DMMF 枚举出的每一个都真在 schema 里(否则是 client 没重新生成、删除面按旧结构在删)
  const stale = TENANT_SCOPED_MODELS.filter((m) => !FROM_SCHEMA.includes(m));
  assert.deepEqual(stale, [], `删除面里有 schema 已经没有的模型(prisma client 过期?):${stale.join('、')}`);
});

test('③ 拆掉任何一个模型的覆盖都必红(逐个验,不是抽一个)', () => {
  // 合并成「抽一个试试」的话,判据对某一类模型失灵也照样绿(纪律 ②⁷)。
  for (const m of FROM_SCHEMA) {
    const cut = new Set(COVERED);
    cut.delete(m);
    assert.deepEqual(uncovered(SCHEMA, cut), [m], `从删除面拿掉 ${m} 之后判据没红`);
  }
});

test('④ schema 里凭空多一个带 tenantId 的模型,没进删除面就必红', () => {
  const probe = (field: string) => `${SCHEMA}\nmodel ZzOrphanProbe {\n  id String @id\n  ${field}\n}\n`;
  assert.deepEqual(uncovered(probe('tenantId String'), COVERED), ['ZzOrphanProbe'], '必填 tenantId 没被认出');
  assert.deepEqual(uncovered(probe('tenantId String? @db.Text'), COVERED), ['ZzOrphanProbe'], '可空 tenantId 没被认出');
  // 反向对照:注释掉的字段、名字只是含 tenantId 的字段不算 —— 否则判据会假红
  assert.deepEqual(uncovered(probe('// tenantId String'), COVERED), [], '注释行被当成了字段');
  assert.deepEqual(uncovered(probe('ownerTenantId String'), COVERED), [], '别的字段名被当成了 tenantId');
});

test('⑤ 运维 CLI 走共享的 purgeTenants,不再手写表清单', () => {
  const src = blankComments(read('scripts/purge-tenants.ts'));
  assert.match(src, /import \{[^}]*\bpurgeTenants\b[^}]*\} from '\.\/e2eCleanup'/, 'purge-tenants.ts 没有 import 共享的 purgeTenants');
  assert.match(src, /await purgeTenants\(ids\b/, 'purge-tenants.ts 没有调用共享的 purgeTenants');
  // 只许剩「与租户无关、只有 CLI 才清」的调度游标;再出现逐表 deleteMany = 手写清单又回来了
  const handDeletes = [...src.matchAll(/prisma\.(\w+)\.deleteMany\(/g)].map((m) => m[1]);
  assert.deepEqual(handDeletes, ['systemState'], `purge-tenants.ts 里又出现了手写的逐表删除:${handDeletes.join('、')}`);
  // 删完按同一份计划回数残留 —— 无外键的表只能靠这一步兜
  assert.match(src, /countTenantRows\(ids\)[\s\S]*process\.exitCode = 1/, 'apply 之后没有回数残留并退非零');
});

test('⑥ purgeTenants 的删除面就是 purgePlan,转完删不掉的表会抛错点名', () => {
  const src = blankComments(read('scripts/e2eCleanup.ts'));
  const body = src.slice(src.indexOf('export async function purgeTenants'), src.indexOf('export async function countTenantRows'));
  assert.ok(body.length > 0, '找不到 purgeTenants / countTenantRows');
  assert.match(body, /presentPlan\(ids\)/, 'purgeTenants 没有按 purgePlan 删');
  assert.match(src, /const plan = purgePlan\(ids\)/, 'presentPlan 没有取自 purgePlan');
  // 吞掉「删不掉」= 无外键表的孤儿静默留下(tenant.delete 够不着它们)
  assert.match(body, /if \(left\.length > 0\) \{\s*throw new Error/, '多轮之后仍删不掉的表没有抛错');
});
