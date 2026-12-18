// 后台实机夹具:自建一个一次性租户 + 若干角色 / 操作员 + 程序化会话,只连 betting_test;`down` 只按前缀 / 自己的租户 id 清。
//
// 用法(库址与主树 .env 里的几项由 scripts/withTestEnv.mjs 注入,值不落盘、不打印):
//   node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts up   --prefix <前缀> --spec <json 文件或内联 JSON> --out <token 文件> [--ttl-hours 3]
//   node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts check --prefix <前缀> [--tenant-id <id>]      只数、不删:夹具行(操作员 / 角色 / 租户 …)与租户下所有表的行一起数,所以 up 之后必然非 0,down 之后应为 0;
//                                                                                      租户行已删但还怀疑有孤儿行时,用 --tenant-id 指定当时的租户 id(up 的 --out 文件里有)
//   node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts down --prefix <前缀>                          清干净并回查,任一残留非 0 退出
//
// spec 形状(权限键要写全,写错会直接拒绝 —— 写错的键不报错、只是那个操作员静默没有权限):
//   { "roles":     { "reviewer": { "permissions": ["approvals.review"] },
//                    "plat":     { "permissions": ["audit.view"], "platform": true } },
//     "operators": { "A": { "super": true },                         // 租户超管
//                    "B": { "role": "reviewer", "twoFactorEnabled": false },
//                    "P": { "platform": true, "super": true } } }    // 平台操作员(tenantId 为空)
// 操作员邮箱 = `<前缀><key>@fixture.test`(全小写);角色名 = `<前缀><key>`;租户 slug = `<前缀>probe`。
// twoFactorEnabled 默认 true(避免被强制两步验证挡成一屏红字),mustChangePassword 默认 false。
//
// ── 口径 ────────────────────────────────────────────────────────────────────
// ① **库址闸在最前面,两层**:模块顶层的全仓统一闸 `assertTestDb`(库名里没有 betting_test 就退出码 1),
//    再加 main() 里更严的一层 `isTestDbUrl`(库名必须**恰好**是 betting_test,`betting_test_x` 之类相似库名退出码 2)。
//    两层都排在构造 PrismaClient 之前,没有任何库连接尝试。`isTestDbUrl` 与 withTestEnv 是同一个函数。
//    纯函数(前缀 / spec / 残留判定)拆在 `adminLiveFixtureSpec.ts`:本文件顶层有闸,单测进程里 import 会被闸杀掉。
// ② **程序化签发会话,不走登录接口**(它每 5 分钟限流 8 次):随机 token → 存 sha256 → cookie `bs_admin_session`,
//    口径照抄 `src/lib/adminSession.ts`。密码哈希是占位串,夹具不涉及密码 —— 所以拿它做「连错密码」实验时每一次都必然是错的。
// ③ **清理只认两样东西**:自己的租户 id、按前缀找到的操作员 / 角色 id。**不许出现任何无 where 的批量删除**
//    (共享库上清全表会把别人的夹具带走,L-141;`test/adminLiveFixture.test.ts` 扫这个文件钉着)。
//    租户下的行先按已知表逐张清,再对「任何带 tenantId 列的表」按 `tenantId = <自己的租户>` 扫一遍并重试(FK 顺序自愈),
//    最后**回查**:任一表还有行就以非 0 退出并点名那张表。回查用的还是「任何带 tenantId 列的表」这一口径 ——
//    页面在测试中写进新表的行,也逃不掉。
// ④ **token 文件由调用方给名字**:脚本拒绝写进仓库里没被 git 忽略的路径(放 scratchpad 或被忽略的 .log 旁边),用完请删。
//    本脚本不会把 token 打印到任何输出。
// ⑤ 前缀是**调用方之间的命名空间**:两个并行会话别用互为前缀的前缀(如 `tw5` 与 `tw5fx-`)。前缀校验只挡「空 / 太短 / 含奇怪字符」。

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { assertTestDb } from './assertTestDb';
import { isTestDbUrl } from './withTestEnv.mjs';
import {
  EXIT_BAD_DB, EXIT_USAGE, FIXTURE_EMAIL_SUFFIX, SESSION_COOKIE, emailOf, insideRepo, parseSpec, rateKeyOfOperator,
  residueVerdict, roleNameOf, sessionRowOf, slugOf, tenantNameOf, validatePrefix, type FixtureSpec,
} from './adminLiveFixtureSpec';

// 全仓统一的启动闸(登记在 scripts/dbScriptScopes.ts 的 test-only 档):库名里没有 betting_test 就退出非 0,排在一切之前。
// main() 里还有一道更严的(库名必须**恰好**是 betting_test,`betting_test_x` 这类相似库名也拒绝)。
assertTestDb();

// ── 参数与闸 ─────────────────────────────────────────────────────────────────

function parseArgs(rest: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new Error(`认不出的参数:${a}`);
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`参数 ${a} 缺值`);
    out[a.slice(2)] = v;
    i += 1;
  }
  return out;
}

function assertOutPathSafe(outFile: string): void {
  let root: string;
  try {
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return; } // 不在 git 仓库里 = 不会被提交
  if (!insideRepo(root, outFile)) return;
  try {
    execFileSync('git', ['check-ignore', '-q', '--', resolve(outFile)], { stdio: 'ignore' });
  } catch {
    throw new Error(`--out 指向仓库里没被 git 忽略的路径(${outFile}),token 文件会被顺手提交。换到 scratchpad 或被忽略的位置`);
  }
}

// ── 库操作 ───────────────────────────────────────────────────────────────────

const errBrief = (e: unknown): string => String((e as { message?: string })?.message ?? e).split('\n').filter(Boolean).slice(-1)[0]?.slice(0, 160) ?? '';

async function tenantIdTables(prisma: PrismaClient): Promise<string[]> {
  const cols = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
    `SELECT c.table_name FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_name = c.table_name AND t.table_schema = c.table_schema
      WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name`,
  );
  return cols.map((c) => c.table_name).filter((t) => /^[A-Za-z0-9_]+$/.test(t));
}

async function findFixtureTenant(prisma: PrismaClient, prefix: string): Promise<{ id: string } | null> {
  const t = await prisma.tenant.findUnique({ where: { slug: slugOf(prefix) } });
  if (!t) return null;
  if (t.name !== tenantNameOf(prefix)) throw new Error(`slug「${slugOf(prefix)}」被一个不是本夹具建的租户占着(名称对不上),不动它`);
  return { id: t.id };
}

async function operatorIdsOf(prisma: PrismaClient, prefix: string): Promise<string[]> {
  const ops = await prisma.operator.findMany({
    where: { email: { startsWith: prefix, endsWith: FIXTURE_EMAIL_SUFFIX } },
    select: { id: true },
  });
  return ops.map((o) => o.id);
}

async function residueOf(prisma: PrismaClient, prefix: string, tenantId: string | null, opIds: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  out.operators = await prisma.operator.count({ where: { email: { startsWith: prefix, endsWith: FIXTURE_EMAIL_SUFFIX } } });
  out.roles = await prisma.adminRole.count({ where: { name: { startsWith: prefix }, OR: [{ tenantId: null }, ...(tenantId ? [{ tenantId }] : [])] } });
  out.sessions = await prisma.operatorSession.count({ where: { operator: { email: { startsWith: prefix, endsWith: FIXTURE_EMAIL_SUFFIX } } } });
  out.tenants = await prisma.tenant.count({ where: { slug: slugOf(prefix) } });
  out.rateWindows = await prisma.rateWindow.count({ where: { key: { in: opIds.map(rateKeyOfOperator) } } });
  out.notificationReads = await prisma.notificationRead.count({ where: { readerId: { in: opIds } } });
  if (tenantId) {
    for (const table of await tenantIdTables(prisma)) {
      const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*)::bigint AS n FROM "${table}" WHERE "tenantId" = $1`, tenantId);
      const n = Number(rows[0]?.n ?? 0);
      if (n > 0) out[`tenantId@${table}`] = n;
    }
  }
  return out;
}

async function down(prisma: PrismaClient, prefix: string): Promise<Record<string, number>> {
  const tenant = await findFixtureTenant(prisma, prefix);
  const opIds = await operatorIdsOf(prisma, prefix);
  const warn: string[] = [];
  const step = async (label: string, fn: () => Promise<unknown>): Promise<void> => {
    try { await fn(); } catch (e) { warn.push(`${label}: ${errBrief(e)}`); }
  };

  if (tenant) {
    const notifIds = (await prisma.notification.findMany({ where: { tenantId: tenant.id }, select: { id: true } })).map((n) => n.id);
    await step('notificationRead', () => prisma.notificationRead.deleteMany({ where: { OR: [{ readerId: { in: opIds } }, { notificationId: { in: notifIds } }] } }));
    await step('operatorLoginEvent', () => prisma.operatorLoginEvent.deleteMany({ where: { tenantId: tenant.id, operatorId: { in: opIds } } }));
    await step('notification', () => prisma.notification.deleteMany({ where: { tenantId: tenant.id } }));
    await step('approvalRequest', () => prisma.approvalRequest.deleteMany({ where: { tenantId: tenant.id } }));
    await step('riskFlag', () => prisma.riskFlag.deleteMany({ where: { tenantId: tenant.id } }));
    await step('auditLog', () => prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } }));
    await step('user', () => prisma.user.deleteMany({ where: { tenantId: tenant.id } }));
  } else {
    await step('notificationRead', () => prisma.notificationRead.deleteMany({ where: { readerId: { in: opIds } } }));
  }
  await step('rateWindow', () => prisma.rateWindow.deleteMany({ where: { key: { in: opIds.map(rateKeyOfOperator) } } }));
  await step('operatorSession', () => prisma.operatorSession.deleteMany({ where: { operatorId: { in: opIds } } }));
  // 登录留痕只在租户分支里按 (租户 id, 操作员 id) 清;租户已不在时靠删操作员时的外键级联

  // 页面在测试中写进任何带 tenantId 列的表的行:按「自己的租户 id」逐表清,FK 顺序不对的下一轮再来。
  if (tenant) {
    const tables = await tenantIdTables(prisma);
    for (let pass = 0; pass < 8; pass += 1) {
      let deleted = 0;
      for (const table of tables) {
        try { deleted += Number(await prisma.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = $1`, tenant.id)); } catch { /* 下一轮或回查里说 */ }
      }
      if (deleted === 0) break;
    }
  }

  await step('operator', () => prisma.operator.deleteMany({ where: { id: { in: opIds } } }));
  const roleIds = (await prisma.adminRole.findMany({
    where: { name: { startsWith: prefix }, OR: [{ tenantId: null }, ...(tenant ? [{ tenantId: tenant.id }] : [])] },
    select: { id: true },
  })).map((r) => r.id);
  await step('adminRole', () => prisma.adminRole.deleteMany({ where: { id: { in: roleIds } } }));
  if (tenant) await step('tenant', () => prisma.tenant.delete({ where: { id: tenant.id } }));

  for (const w of warn) console.warn(`  清理时遇到(回查会给结论):${w}`);
  return residueOf(prisma, prefix, tenant?.id ?? null, opIds);
}

async function up(prisma: PrismaClient, prefix: string, spec: FixtureSpec, outFile: string, ttlHours: number): Promise<void> {
  const left = await down(prisma, prefix);
  const v = residueVerdict(left);
  if (!v.clean) throw new Error(`建之前的清理没清干净,不继续:${v.dirty.join(' ')}`);

  const needTenant = spec.operators.some((o) => !o.platform) || spec.roles.some((r) => !r.platform);
  const tenant = needTenant ? await prisma.tenant.create({ data: { slug: slugOf(prefix), name: tenantNameOf(prefix) } }) : null;
  const roleIds = new Map<string, string>();
  for (const r of spec.roles) {
    const role = await prisma.adminRole.create({
      data: { tenantId: r.platform ? null : tenant!.id, name: roleNameOf(prefix, r.key), permissions: r.permissions },
    });
    roleIds.set(r.key, role.id);
  }
  const operators: Record<string, { id: string; email: string; token: string; platform: boolean }> = {};
  for (const o of spec.operators) {
    const email = emailOf(prefix, o.key);
    const op = await prisma.operator.create({
      data: {
        email, passwordHash: '!fixture-no-login', tenantId: o.platform ? null : tenant!.id, isSuper: o.isSuper,
        roleId: o.roleKey ? roleIds.get(o.roleKey)! : null, twoFactorEnabled: o.twoFactorEnabled, mustChangePassword: o.mustChangePassword,
      },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, ...sessionRowOf(token, ttlHours, Date.now()) } });
    operators[o.key] = { id: op.id, email, token, platform: o.platform };
  }
  writeFileSync(outFile, JSON.stringify({ tenantId: tenant?.id ?? null, prefix, cookieName: SESSION_COOKIE, operators }), { mode: 0o600 });
  console.log(`夹具已建:租户 ${tenant ? tenant.id : '(无,只有平台操作员)'};操作员 ${Object.values(operators).map((o) => o.email).join(', ')}`);
  console.log(`token 已写入 ${outFile}(不在输出里;用完请删除)`);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  // ① 库址闸:在构造 PrismaClient 之前 —— 不满足就没有任何库连接尝试
  if (!isTestDbUrl(process.env.DATABASE_URL ?? '')) {
    console.error('拒绝运行:DATABASE_URL 不是 betting_test(请经 scripts/withTestEnv.mjs 起本脚本)。未读写任何表');
    process.exit(EXIT_BAD_DB);
  }
  let args: Record<string, string>;
  try { args = parseArgs(rest); } catch (e) { console.error((e as Error).message); process.exit(EXIT_USAGE); }
  if (cmd !== 'up' && cmd !== 'down' && cmd !== 'check') { console.error('用法:adminLiveFixture.ts up|down|check --prefix <前缀> …(见文件头)'); process.exit(EXIT_USAGE); }
  const bad = validatePrefix(args.prefix ?? '');
  if (bad) { console.error(bad); process.exit(EXIT_USAGE); }
  const prefix = args.prefix;

  let spec: FixtureSpec | null = null;
  let ttl = 3;
  if (cmd === 'up') {
    if (!args.spec || !args.out) { console.error('up 需要 --spec 与 --out'); process.exit(EXIT_USAGE); }
    try {
      const text = args.spec.trim().startsWith('{') ? args.spec : readFileSync(args.spec, 'utf8');
      spec = parseSpec(JSON.parse(text));
      ttl = args['ttl-hours'] === undefined ? 3 : Number(args['ttl-hours']);
      if (!Number.isFinite(ttl) || ttl < 1 || ttl > 72) throw new Error('--ttl-hours 必须在 1–72 之间');
      assertOutPathSafe(args.out);
    } catch (e) { console.error((e as Error).message); process.exit(EXIT_USAGE); }
  }

  const prisma = new PrismaClient();
  let code = 0;
  try {
    if (cmd === 'up') {
      await up(prisma, prefix, spec!, args.out, ttl);
      const t = await findFixtureTenant(prisma, prefix);
      console.log('建成后概况:', JSON.stringify(await residueOf(prisma, prefix, t?.id ?? null, await operatorIdsOf(prisma, prefix))));
    } else if (cmd === 'down') {
      const left = await down(prisma, prefix);
      const v = residueVerdict(left);
      console.log('清理后残留', JSON.stringify(left));
      if (!v.clean) { console.error(`残留非 0:${v.dirty.join(' ')}`); code = 1; }
    } else {
      const t = await findFixtureTenant(prisma, prefix);
      const tenantId = args['tenant-id'] ?? t?.id ?? null;
      const left = await residueOf(prisma, prefix, tenantId, await operatorIdsOf(prisma, prefix));
      const v = residueVerdict(left);
      console.log('残留回查', JSON.stringify(left));
      if (!v.clean) { console.error(`有残留:${v.dirty.join(' ')}`); code = 1; }
    }
  } catch (e) {
    console.error(errBrief(e) || e);
    code = 1;
  } finally {
    await prisma.$disconnect();
  }
  process.exit(code);
}

if (require.main === module) void main();
