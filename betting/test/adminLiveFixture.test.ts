import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  testDbUrlOf, isTestDbUrl, envValueOf, mainWorktreeRootOf, buildChildEnv, ENV_KEYS,
} from '../scripts/withTestEnv.mjs';
import {
  validatePrefix, parseSpec, sessionRowOf, residueVerdict, insideRepo, emailOf, slugOf,
  rateKeyOfOperator, FIXTURE_EMAIL_SUFFIX,
} from '../scripts/adminLiveFixtureSpec';
import { tenantModels, prismaWrites, stripComments } from './e2eSharedDbScope';

// 后台实机夹具(`scripts/adminLiveFixture.ts` + `scripts/withTestEnv.mjs`)的守卫。
// 为什么有这一份:TW2 / TW3 / TW5 各自重写了一份夹具与环境包装(TW2 与 TW3 的包装逐字节相同),
// 而它们的共同风险是「在共享库 betting_test 上清掉别人的行」与「把 .env 里的值打出来」。
// 全部是行为断言(喂真实形状跑一遍),不靠 grep 证明「某句话在文件里」;源码扫描只用在「不许出现无条件批量删除」这一件上。

const ROOT = join(__dirname, '..');
const FIXTURE = 'scripts/adminLiveFixture.ts';
const fixtureSrc = readFileSync(join(ROOT, FIXTURE), 'utf8');
const code = stripComments(fixtureSrc);

// ── ① 库址判定:两个方向都断 ─────────────────────────────────────────────────
test('testDbUrlOf:betting → betting_test;betting_test 原样;其余库名一律拒绝', () => {
  assert.equal(testDbUrlOf('postgresql://u:p@localhost:5601/betting?schema=public'), 'postgresql://u:p@localhost:5601/betting_test?schema=public');
  assert.equal(testDbUrlOf('postgres://u:p@h/betting'), 'postgres://u:p@h/betting_test');
  assert.equal(testDbUrlOf('postgresql://u:p@h/betting_test?schema=public'), 'postgresql://u:p@h/betting_test?schema=public');
  for (const bad of [
    'postgresql://u:p@h/betting_prod', 'postgresql://u:p@h/betting_test_x', 'postgresql://u:p@h/neondb',
    'postgresql://u:p@h/bettingx', 'postgresql://u:p@h/', 'postgresql://u:p@h', '', '   ', 'not a url', 'mysql://u:p@h/betting',
    'postgresql://u:p@h/betting/extra', 'postgresql://u:p@h/betting#frag',
  ]) assert.equal(testDbUrlOf(bad), null, `应拒绝:「${bad}」`);
  assert.equal(testDbUrlOf(undefined as unknown as string), null);
  assert.equal(testDbUrlOf(null as unknown as string), null);
});

test('isTestDbUrl:只有「已经是 betting_test」才算;betting(还没换)与其它库名都不算', () => {
  assert.equal(isTestDbUrl('postgresql://u:p@h:5601/betting_test?schema=public'), true);
  for (const bad of ['postgresql://u:p@h/betting', 'postgresql://u:p@h/betting?schema=public', 'postgresql://u:p@h/betting_test_x', '', 'x']) {
    assert.equal(isTestDbUrl(bad), false, `不该放行:「${bad}」`);
  }
});

test('envValueOf / mainWorktreeRootOf:按键名取值、去引号;主工作树根从 git-common-dir 推(相对路径按 cwd 解)', () => {
  const text = 'A=1\nAUTH_SECRET="quoted value"\nAPP_URL=\'http://x\'\r\nEMPTY=\nDATABASE_URL=postgresql://u:p@h/betting?schema=public  \n# COMMENT=1\n';
  assert.equal(envValueOf(text, 'AUTH_SECRET'), 'quoted value');
  assert.equal(envValueOf(text, 'APP_URL'), 'http://x');
  assert.equal(envValueOf(text, 'DATABASE_URL'), 'postgresql://u:p@h/betting?schema=public');
  assert.equal(envValueOf(text, 'EMPTY'), '');
  assert.equal(envValueOf(text, 'MISSING'), '');
  assert.equal(envValueOf(text, 'COMMENT'), '', '注释行不算');
  assert.equal(envValueOf('AUTH_SECRET_X=1\n', 'AUTH_SECRET'), '', '键名要整词匹配(前缀不算)');
  assert.equal(mainWorktreeRootOf('/repo/main/.git\n', '/anywhere'), '/repo/main');
  assert.equal(mainWorktreeRootOf('.git', '/repo/main'), '/repo/main');
  assert.equal(mainWorktreeRootOf('/repo/bare.git', '/x'), null, '裸仓库求不出主树根 —— 中止而不是猜');
});

test('buildChildEnv:库址换成 betting_test、PLATFORM_ADMIN_HOST 清空、只带白名单里 .env 有值的键;换不成返回 null', () => {
  const envText = [
    'DATABASE_URL=postgresql://u:p@h/betting?schema=public', 'AUTH_SECRET=s1', 'DEFAULT_TENANT_SLUG=demo', 'APP_URL=http://x',
    'CUSTODY_ENC_KEY=', 'NOT_WHITELISTED=leak', 'PLATFORM_ADMIN_HOST=admin.example.com',
  ].join('\n');
  const env = buildChildEnv(envText, { KEEP: 'k', PLATFORM_ADMIN_HOST: 'from-parent' });
  assert.ok(env);
  assert.equal(env!.DATABASE_URL, 'postgresql://u:p@h/betting_test?schema=public');
  assert.equal(env!.PLATFORM_ADMIN_HOST, '');
  assert.equal(env!.AUTH_SECRET, 's1');
  assert.equal(env!.KEEP, 'k');
  assert.equal(env!.NOT_WHITELISTED, undefined, '白名单之外的键不读');
  assert.equal(env!.CUSTODY_ENC_KEY, undefined, '.env 里为空的键不覆盖调用方自己的环境');
  assert.deepEqual(ENV_KEYS.slice().sort(), ['APP_URL', 'AUTH_SECRET', 'CUSTODY_ENC_KEY', 'DATABASE_URL', 'DEFAULT_TENANT_SLUG']);
  for (const bad of ['DATABASE_URL=postgresql://u:p@h/betting_prod', 'DATABASE_URL=postgresql://u:p@h/betting_test_x', 'AUTH_SECRET=s1', '']) {
    assert.equal(buildChildEnv(bad, {}), null, `换不成就中止:「${bad}」`);
  }
});

// ── ② withTestEnv.mjs 真的跑一遍(假 .env,不碰真 .env)──────────────────────
function runWrapper(envText: string, cmdArgs: string[]): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'wte-'));
  try {
    const f = join(dir, 'fake.env');
    writeFileSync(f, envText);
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts/withTestEnv.mjs'), '--env-path', f, '--', ...cmdArgs], { encoding: 'utf8' });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('withTestEnv.mjs:子进程拿到换过的库址与清空的 PLATFORM_ADMIN_HOST;输出里没有任何值', () => {
  const probe = "console.log(JSON.stringify({db:/\\/betting_test\\?/.test(process.env.DATABASE_URL||''),plat:process.env.PLATFORM_ADMIN_HOST===''&&'PLATFORM_ADMIN_HOST' in process.env,sec:process.env.AUTH_SECRET==='sekret-xyz',leak:process.env.NOT_WHITELISTED??null}))";
  const r = runWrapper('DATABASE_URL=postgresql://uu:pp-zz@h/betting?schema=public\nAUTH_SECRET=sekret-xyz\nNOT_WHITELISTED=leak\n', [process.execPath, '-e', probe]);
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(JSON.parse(r.out.trim()), { db: true, plat: true, sec: true, leak: null });
  for (const secret of ['sekret-xyz', 'pp-zz', 'uu:']) assert.ok(!r.out.includes(secret), `包装脚本输出里不许出现 .env 的值:${secret}`);
});

test('withTestEnv.mjs:库名不是 betting / betting_test → 退出码 3、子命令根本没跑、不回显库址', () => {
  for (const url of ['postgresql://uu:pp-zz@h/betting_prod', 'postgresql://uu:pp-zz@h/betting_test_x', 'postgresql://uu:pp-zz@h/neondb']) {
    const r = runWrapper(`DATABASE_URL=${url}\nAUTH_SECRET=s\n`, [process.execPath, '-e', "console.log('RAN')"]);
    assert.equal(r.status, 3, `${url}:${r.out}`);
    assert.ok(!r.out.includes('RAN'), '子命令不许跑');
    for (const leak of ['pp-zz', 'betting_prod', 'neondb']) assert.ok(!r.out.includes(leak), `拒绝话术里不许回显库址片段:${leak}`);
  }
  assert.equal(runWrapper('AUTH_SECRET=s\n', [process.execPath, '-e', "console.log('RAN')"]).status, 3, '.env 里没有 DATABASE_URL 同样中止');
});

test('withTestEnv.mjs:不给 -- 命令 / 读不到 .env → 非 0 退出', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/withTestEnv.mjs')], { encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  const r2 = spawnSync(process.execPath, [join(ROOT, 'scripts/withTestEnv.mjs'), '--env-path', join(tmpdir(), 'no-such-env-file-xyz'), '--', process.execPath, '-e', '0'], { encoding: 'utf8' });
  assert.equal(r2.status, 4);
});

// ── ③ 夹具脚本:拒绝路径(读写任何表之前就退出)────────────────────────────
function runFixture(env: Record<string, string>, args: string[]): { status: number | null; out: string } {
  const r = spawnSync(join(ROOT, 'node_modules/.bin/tsx'), [join(ROOT, FIXTURE), ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test('夹具脚本:库名里没有 betting_test → 全仓统一闸(assertTestDb)退出码 1;相似库名 → 更严的一层退出码 2;两者都没有库连接尝试', () => {
  // 主机是 127.0.0.1:1(不可达):若脚本试图连库,输出里会出现 Prisma 的连接错误,而不是拒绝话术。
  const cases: Array<[string, number]> = [
    ['postgresql://u:p@127.0.0.1:1/betting', 1], ['postgresql://u:p@127.0.0.1:1/betting_prod', 1], ['postgresql://u:p@127.0.0.1:1/neondb', 1], ['', 1],
    ['postgresql://u:p@127.0.0.1:1/betting_test_x', 2], ['postgresql://u:p@127.0.0.1:1/x_betting_test', 2],
  ];
  for (const [url, want] of cases) {
    const r = runFixture({ DATABASE_URL: url }, ['down', '--prefix', 'abc-']);
    assert.equal(r.status, want, `${url}:${r.out}`);
    assert.match(r.out, /拒绝运行/);
    assert.doesNotMatch(r.out, /P1001|Can't reach|ECONNREFUSED|PrismaClient/, '拒绝之前不许有任何连库尝试');
    assert.ok(!r.out.includes('u:p@'), '拒绝话术里不许回显库址');
  }
});

test('夹具脚本:前缀非法 → 退出码 64,同样在连库之前', () => {
  for (const prefix of ['', 'ab', '1abc', 'ABC-', 'ab c', 'a/b']) {
    const r = runFixture({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/betting_test' }, ['down', '--prefix', prefix]);
    assert.equal(r.status, 64, `「${prefix}」:${r.out}`);
    assert.doesNotMatch(r.out, /P1001|Can't reach|ECONNREFUSED/);
  }
  const noPrefix = runFixture({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/betting_test' }, ['down']);
  assert.equal(noPrefix.status, 64, '不给 --prefix 也不许当成「匹配全部」');
});

// ── ④ 纯函数 ────────────────────────────────────────────────────────────────
test('validatePrefix:空 / 太短 / 大写 / 数字开头 / 奇怪字符都拒绝', () => {
  for (const ok of ['tw5fx-', 'abc', 'a1-b2-c3', 'x'.repeat(32)]) assert.equal(validatePrefix(ok), null, ok);
  for (const bad of ['', 'ab', '1abc', '-abc', 'ABC', 'ab_c', 'ab c', 'a.b', 'x'.repeat(33)]) assert.notEqual(validatePrefix(bad), null, `应拒绝:「${bad}」`);
  assert.match(validatePrefix('') ?? '', /不能为空/);
});

test('命名口径:邮箱全小写并带前缀与固定后缀;slug 与前缀绑定', () => {
  assert.equal(emailOf('tw5fx-', 'TenantSuper'), `tw5fx-tenantsuper${FIXTURE_EMAIL_SUFFIX}`);
  assert.equal(slugOf('tw5fx-'), 'tw5fx-probe');
  assert.equal(rateKeyOfOperator('op1'), 'admin-chpwd:op1');
});

test('parseSpec:合法 spec 得到默认值(2FA 开、不强制改密);各类写错都当场拒绝并点名', () => {
  const spec = parseSpec({
    roles: { reviewer: { permissions: ['audit.view'] }, plat: { permissions: ['tenants.manage'], platform: true } },
    operators: { A: { super: true }, B: { role: 'reviewer', twoFactorEnabled: false, mustChangePassword: true }, P: { platform: true, super: true }, Q: { platform: true, role: 'plat' } },
  });
  const byKey = Object.fromEntries(spec.operators.map((o) => [o.key, o]));
  assert.deepEqual([byKey.A.twoFactorEnabled, byKey.A.mustChangePassword, byKey.A.isSuper, byKey.A.platform], [true, false, true, false]);
  assert.deepEqual([byKey.B.twoFactorEnabled, byKey.B.mustChangePassword, byKey.B.roleKey], [false, true, 'reviewer']);
  assert.deepEqual([byKey.P.platform, byKey.Q.roleKey], [true, 'plat']);
  const bad: Array<[unknown, RegExp]> = [
    [{ operators: {} }, /至少要有一个操作员/],
    [{ operators: { A: { role: 'nope' } } }, /不存在的角色「nope」/],
    [{ roles: { r: { permissions: ['no.such.key'] } }, operators: { A: {} } }, /不认识的权限键「no\.such\.key」/],
    [{ roles: { r: { permissions: ['tenants.manage'] } }, operators: { A: {} } }, /租户角色,不能带平台专属权限键/],
    [{ roles: { r: { permissions: ['audit.view'] } }, operators: { A: { platform: true, role: 'r' } } }, /平台操作员,角色「r」却是租户角色/],
    [{ operators: { A: {}, a: {} } }, /只差大小写/],
    [{ operators: { 'a b': {} } }, /只许字母/],
    [{ operators: { A: { sup: true } } }, /spec 不合法/],
    [{ operators: { A: {} }, extra: 1 }, /spec 不合法/],
    ['nope', /spec 不合法/],
  ];
  for (const [raw, re] of bad) assert.throws(() => parseSpec(raw), re);
});

test('sessionRowOf:库里只存 sha256(与 adminSession.hashToken 同口径),过期时间 = 现在 + 小时数', () => {
  const now = Date.UTC(2026, 8, 21, 0, 0, 0);
  const row = sessionRowOf('tok', 3, now);
  assert.equal(row.tokenHash, createHash('sha256').update('tok').digest('hex'));
  assert.equal(row.tokenHash.length, 64);
  assert.equal(row.expiresAt.getTime(), now + 3 * 3_600_000);
  assert.ok(!row.tokenHash.includes('tok'));
});

test('residueVerdict:全 0 才干净;任何一项非 0 都点名那一项', () => {
  assert.deepEqual(residueVerdict({ operators: 0, roles: 0, 'tenantId@Notification': 0 }), { clean: true, dirty: [] });
  const v = residueVerdict({ operators: 0, roles: 0, 'tenantId@Notification': 2, tenants: 0 });
  assert.equal(v.clean, false);
  assert.deepEqual(v.dirty, ['tenantId@Notification=2']);
  assert.equal(residueVerdict({ tenants: 1 }).clean, false);
});

test('insideRepo:仓库内路径为真,仓库外(含同名前缀目录)为假', () => {
  assert.equal(insideRepo('/r/main', '/r/main/docs/x.json'), true);
  assert.equal(insideRepo('/r/main', '/r/main/../other/x.json'), false);
  assert.equal(insideRepo('/r/main', '/r/main-other/x.json'), false);
  assert.equal(insideRepo('/r/main', '/tmp/x.json'), false);
  assert.equal(insideRepo('/r/main', '/r/main'), false);
});

// ── ⑤ 源码守卫:不许出现无条件批量删除(共享库上清全表会带走别人的夹具,L-141)──
function callsOf(src: string, re: RegExp): Array<{ line: number; args: string }> {
  const out: Array<{ line: number; args: string }> = [];
  for (const m of src.matchAll(re)) {
    let depth = 0;
    let i = m.index! + m[0].length - 1;
    const start = i;
    for (; i < src.length; i += 1) {
      if (src[i] === '(') depth += 1;
      else if (src[i] === ')') { depth -= 1; if (depth === 0) break; }
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, args: src.slice(start + 1, i) });
  }
  return out;
}
/** where 里必须出现的「自己的」收敛标识:自己的租户 id / 按前缀找到的 id 集合。 */
const OWN = /\btenant\.id\b|\bopIds\b|\broleIds\b|\bnotifIds\b|\btenantId\b/;

test('夹具脚本源码:每一处 deleteMany / updateMany 都带非空 where,且 where 里出现自己的租户 id / 前缀找到的 id 集合', () => {
  const calls = callsOf(code, /\.\s*\w+\s*\.\s*(?:deleteMany|updateMany)\s*\(/g);
  assert.ok(calls.length >= 10, `只找到 ${calls.length} 处批量删改 —— 扫描失效时守卫会空转全绿`);
  const bad = calls.filter((c) => {
    const m = /where\s*:\s*\{([\s\S]*)\}\s*(?:,\s*data\s*:[\s\S]*)?$/.exec(c.args.trim());
    return !m || m[1].trim() === '' || !OWN.test(m[1]);
  });
  assert.deepEqual(bad.map((c) => `${FIXTURE}:${c.line} ${c.args.replace(/\s+/g, ' ').slice(0, 100)}`), [], '无 where / 空 where / where 里没有自己的租户 id 或前缀 id 集合');
});

test('夹具脚本源码:同一批删改用共享库守卫的判定口径再判一遍 —— 打在带 tenantId 列的模型上的,不许有「未收敛」', () => {
  const models = tenantModels(readFileSync(join(ROOT, 'prisma/schema.prisma'), 'utf8'));
  const writes = prismaWrites(FIXTURE, fixtureSrc, models);
  assert.ok(writes.length >= 6, `只认出 ${writes.length} 处打在租户模型上的删改`);
  assert.deepEqual(writes.filter((w) => w.verdict === 'unscoped').map((w) => `${w.model}.${w.op} where=${w.where}`), []);
});

test('夹具脚本源码:裸 SQL 里的 DELETE 都带 WHERE "tenantId" = $1;没有 TRUNCATE / DROP / 无条件 UPDATE', () => {
  const raws = callsOf(code, /\.\s*\$(?:executeRaw|queryRaw)(?:Unsafe)?\s*\(/g);
  const deletes = raws.filter((c) => /\bDELETE\b/i.test(c.args));
  assert.ok(deletes.length >= 1, '没认出裸 SQL 的 DELETE —— 扫描失效或清理逻辑被删');
  for (const d of deletes) assert.match(d.args, /\bWHERE\s+"tenantId"\s*=\s*\$1/i, `第 ${d.line} 行的裸 DELETE 没有租户条件`);
  assert.doesNotMatch(code, /\bTRUNCATE\b|\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b/i);
  for (const r of raws.filter((c) => /\bUPDATE\b/i.test(c.args) && /\bSET\b/i.test(c.args))) assert.match(r.args, /\bWHERE\b/i, `第 ${r.line} 行的裸 UPDATE 没有 WHERE`);
});

test('夹具脚本源码:库址闸与前缀校验都排在 new PrismaClient() 之前(拒绝路径不构造客户端)', () => {
  const ctor = code.indexOf('new PrismaClient()');
  assert.ok(ctor > 0, '找不到 new PrismaClient()');
  const gate = code.indexOf('isTestDbUrl(process.env.DATABASE_URL');
  const prefix = code.indexOf('validatePrefix(args.prefix');
  assert.ok(gate > 0 && gate < ctor, '库址闸必须在构造 PrismaClient 之前');
  const top = code.search(/^assertTestDb\(\);$/m);
  assert.ok(top > 0 && top < gate, '全仓统一闸 assertTestDb() 必须顶格在模块顶层,排在 main() 里那一层之前');
  assert.ok(prefix > 0 && prefix < ctor, '前缀校验必须在构造 PrismaClient 之前');
  assert.equal(code.split('new PrismaClient()').length - 1, 1, '只许构造一次(在闸之后)');
  const mainStart = code.indexOf('async function main');
  assert.ok(mainStart > 0 && mainStart < ctor, '找不到 main()');
  assert.doesNotMatch(code.slice(mainStart, ctor), /\bprisma\./, 'main 里构造之前不许出现对 prisma 的调用');
});

test('夹具脚本源码:不读 .env、不打印 token(输出里只有邮箱与租户 id)', () => {
  assert.doesNotMatch(code, /readFileSync\([^)]*\.env/);
  assert.doesNotMatch(code, /process\.env\.(?!DATABASE_URL\b)/, '夹具只读 DATABASE_URL 这一个环境变量');
  for (const c of callsOf(code, /console\.(?:log|error|warn)\s*\(/g)) {
    assert.doesNotMatch(c.args, /\btoken\b(?!\s*已)/, `第 ${c.line} 行的输出里出现了 token 变量`);
  }
});
