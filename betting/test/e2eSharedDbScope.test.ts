import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import {
  tenantModels, prismaWrites, rawWrites, registeredFor, OWNED_MARKER_WRITES, type Write,
} from './e2eSharedDbScope';

// 口径与为什么有这一份:见 `test/e2eSharedDbScope.ts` 文件头(L-141 / L-138)。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const models = tenantModels(read('prisma/schema.prisma'));

function scanAll(): { files: string[]; writes: Write[] } {
  const files = repoFiles(/^scripts\/(e2e|bench)-[^/]*\.ts$/);
  const writes: Write[] = [];
  for (const f of files) {
    const src = read(f);
    writes.push(...prismaWrites(f, src, models), ...rawWrites(f, src, models));
  }
  return { files, writes };
}

test('前置:扫描面没有塌 —— 脚本数、模型数、删改调用数都在下限之上,且 L-141 那两个脚本在集合里', () => {
  const { files, writes } = scanAll();
  assert.ok(models.has('eventDispatch') && models.has('analyticsEvent'), 'schema 里认不出 EventDispatch / AnalyticsEvent 带 tenantId —— 模型解析坏了');
  assert.ok(models.size >= 60, `带 tenantId 的模型只认出 ${models.size} 个`);
  assert.ok(files.length >= 90, `只扫到 ${files.length} 个 e2e / bench 脚本`);
  for (const f of ['scripts/e2e-backfill.ts', 'scripts/e2e-dispatch.ts']) assert.ok(files.includes(f), `${f} 不在扫描面里`);
  assert.ok(writes.length >= 500, `只数到 ${writes.length} 处删改 —— 解析失效时守卫会空转全绿`);
  assert.ok(writes.some((w) => w.op === 'DELETE' || w.op === 'UPDATE'), '一条裸 SQL 删改都没认出来 —— 裸 SQL 那一半失效了');
});

test('共享测试库:e2e / bench 脚本的批量删改都收敛到了自己的行(租户 / 行键 / 登记的自有标记)', () => {
  const { writes } = scanAll();
  const offenders = writes.filter((w) => w.verdict === 'unscoped' && !registeredFor(w));
  assert.deepEqual(
    offenders.map((w) => `${w.file}:${w.line} ${w.model}.${w.op} where=${w.where.slice(0, 120)}`),
    [],
    'betting_test 是多个会话同时在用的库,不带租户 / 行 id 的批量删改会把别人的数据一起删改掉(L-141:'
      + '`eventDispatch.deleteMany({})` 清掉了并行压测的投递行)。改法:where 带上本脚本自建租户的 tenantId,'
      + '或按本脚本造的行 id 收敛;确实只能按自有标记收敛的,登记进 test/e2eSharedDbScope.ts 的 OWNED_MARKER_WRITES 并写明理由',
  );
});

test('登记表自清洁:每一条都还对应着一处真实调用,且理由不是空话', () => {
  const { writes } = scanAll();
  for (const e of OWNED_MARKER_WRITES) {
    const hit = writes.filter((w) => w.verdict === 'unscoped' && registeredFor(w) === e);
    assert.ok(hit.length >= 1, `登记项已无对应调用(${e.file} ${e.model} 「${e.fragment}」)—— 调用改了或删了,把这一条删掉,别让它变成过期通行证`);
    assert.ok(e.why.length >= 12 && !/^同上$/.test(e.why), `登记项理由太短:${e.file} ${e.model}`);
  }
});

// ── 判定口径的行为断言(喂真实形状进去跑,不是 grep 源码)─────────────────────
const judge = (code: string) => prismaWrites('scripts/e2e-x.ts', code, models);

test('判定:清全表 / 无 where / 空 where / 否定与范围条件 → 未收敛', () => {
  for (const code of [
    'await prisma.eventDispatch.deleteMany({});',
    'await prisma.eventDispatch.deleteMany();',
    'await prisma.analyticsEvent.deleteMany({ where: {} });',
    "await prisma.eventDispatch.updateMany({ where: { status: 'pending' }, data: { status: 'done' } });",
    'await prisma.eventDispatch.deleteMany({ where: { tenantId: { not: t.id } } });',
    'await prisma.eventDispatch.deleteMany({ where: { id: { notIn: keep } } });',
    "await prisma.user.deleteMany({ where: { id: { startsWith: 'x' } } });",
    'const w = { status: "done" };\nawait prisma.eventDispatch.deleteMany({ where: w });',
    'await prisma.eventDispatch.deleteMany({ where: fromElsewhere });',
  ]) {
    const [w] = judge(code);
    assert.ok(w, `没认出这条调用:${code}`);
    assert.equal(w.verdict, 'unscoped', `应判未收敛:${code}`);
  }
});

test('判定:带租户 / 按行收敛 → 通过(注释里的 tenantId 不算)', () => {
  const cases: Array<[string, string]> = [
    ['await prisma.eventDispatch.deleteMany({ where: { tenantId: t.id } });', 'tenant'],
    ['await prisma.eventDispatch.deleteMany({ where: { tenantId } });', 'tenant'],
    ['await prisma.eventDispatch.deleteMany({ where: { tenantId: { in: [a.id, b.id] }, status: "done" } });', 'tenant'],
    ['await tx.eventDispatch.updateMany({ where: { eventId: ev.id }, data: { status: "pending" } });', 'row'],
    ['await prisma.user.deleteMany({ where: { id: { in: mine } } });', 'row'],
    ['const w = { tenantId: t.id, status: "done" };\nawait prisma.eventDispatch.deleteMany({ where: w });', 'tenant'],
  ];
  for (const [code, want] of cases) assert.equal(judge(code)[0]?.verdict, want, code);
  assert.equal(judge('await prisma.eventDispatch.deleteMany({ /* tenantId: t.id */ });')[0]?.verdict, 'unscoped', '注释里写了 tenantId 不许算');
  assert.equal(judge('await prisma.systemState.deleteMany({});').length, 0, '无 tenantId 列的表(SystemState)不在本守卫的范围里');
});

test('判定:裸 SQL —— TRUNCATE 一律未收敛;DELETE / UPDATE 要带 tenantId 或行键', () => {
  const raw = (code: string) => rawWrites('scripts/e2e-x.ts', code, models);
  assert.equal(raw('await prisma.$executeRawUnsafe(`TRUNCATE "EventDispatch"`);')[0]?.verdict, 'unscoped');
  assert.equal(raw('await prisma.$executeRaw`DELETE FROM "EventDispatch" WHERE status = \'done\'`;')[0]?.verdict, 'unscoped');
  assert.equal(raw('await prisma.$executeRaw`DELETE FROM "AnalyticsEvent"`;')[0]?.verdict, 'unscoped');
  assert.equal(raw('await prisma.$executeRaw`DELETE FROM "EventDispatch" WHERE "tenantId" = ${t.id}`;')[0]?.verdict, 'tenant');
  assert.equal(raw('await prisma.$executeRaw`UPDATE "Account" SET balance = balance + 5 WHERE id = ${x}`;')[0]?.verdict, 'row');
  assert.equal(raw('await prisma.$executeRaw`UPDATE "Account" SET balance = 0 WHERE "userId" = ${u}`;')[0]?.verdict, 'row');
});

test('L-141 那两处按落点各钉一条:开头不许再清全库投递行', () => {
  const { writes } = scanAll();
  for (const f of ['scripts/e2e-backfill.ts', 'scripts/e2e-dispatch.ts']) {
    const mine = writes.filter((w) => w.file === f && w.model === 'eventDispatch');
    assert.ok(mine.length >= 1, `${f} 里一条 eventDispatch 删改都没认出来 —— 解析对这个文件失效了`);
    for (const w of mine) assert.notEqual(w.verdict, 'unscoped', `${f}:${w.line} eventDispatch.${w.op} 没有收敛到自己的行:${w.where}`);
  }
});
