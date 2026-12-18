import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FILL_KEYS, planEnvFill, fillEnvFromFile, describeEnvFill, rejectMessage,
} from '../scripts/e2eEnvFill.mjs';

// ── 回归聚合器从 .env 补加密密钥给子进程(2026-09-13,战役「聚合器加密密钥透传」T01)──────────
//
// 缺陷:`scripts/test-rewards.mjs` 从不加载 `.env`,透传的是它自己的 `process.env`;注释却假设
// 「脚本 import src/lib/prisma 时 Prisma Client 会顺手装 .env」—— 不成立。于是 shell 里没 export
// `CUSTODY_ENC_KEY` 的机器上,SGPay / 密码找回 / 登录提醒这些 E2E 全部红在「CUSTODY_ENC_KEY 未配置」,
// 红在被测逻辑之前。CI 不受影响(workflow 现造一把喂进环境变量),所以 CI 绿证明不了本机能跑。
//
// 本文件四个方向,各自会红:
//   ① 该补的要补 —— 白名单里少了 `CUSTODY_ENC_KEY`、或聚合器没接线,都红并点名这把钥匙;
//   ② 不该补的绝不补 —— 喂一份含 `DATABASE_URL`(指向 betting)的 .env,补进来的只能是白名单里的键;
//      聚合器自己也不许整份加载 .env、不许读 `process.env.DATABASE_URL`;
//   ③ CI 形态不回退 —— 没有 .env 不报错、不拒绝、不覆盖环境里已有的值、不发明钥匙;
//   ④ 两把钥匙不一致(含 shell 里设成空串)→ 拒绝运行(PO 2026-09-13 定,台账 D-214):
//      纯函数判得对 · 聚合器在第一个 spawn **之前**按它退出 · 输出里不出现值。

const AGG = 'scripts/test-rewards.mjs';
const codeOnly = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

// 喂给判定的假值:带明显标记,用来断言「输出里不出现值」
const REAL = 'sentinel-real-enc-key-from-dotenv-0123456789';
const OLD = 'sentinel-old-enc-key-from-dotenv-9876543210';
const SHELL_OTHER = 'sentinel-a-different-shell-key';
const PROD_DB = 'postgresql://fixture-user@db.invalid/betting?schema=public';
const DOTENV = [
  '# 本机 .env 的形状缩影',
  `DATABASE_URL="${PROD_DB}"`,
  'AUTH_SECRET="sentinel-auth-secret"',
  `CUSTODY_ENC_KEY="${REAL}"`,
  `CUSTODY_ENC_KEY_OLD='${OLD}'`,
  'PLATFORM_ADMIN_HOST=admin.example.com',
  'E2E_DATABASE_URL=postgresql://fixture-user@db.invalid/not_test',
  'WATCH_TICK_SECRET=sentinel-tick',
].join('\n');

function withTmpEnvFile<T>(content: string | null, fn: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-env-fill-'));
  try {
    const p = join(dir, '.env');
    if (content !== null) writeFileSync(p, content);
    return fn(p);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 聚合器里第一处起子进程的位置(只看代码行)。 */
function firstSpawnAt(code: string): number {
  const at = code.search(/\bspawn(Sync)?\(/);
  assert.ok(at > 0, '前置断言:聚合器里没找到 spawn —— 守卫已失去目标,不是代码没问题');
  return at;
}

// ── ① 该补的要补 ─────────────────────────────────────────────────────────────

test('① 白名单与加密层实际读的键**双向一致** —— 少了哪一把,那把在本机子进程里就没有', () => {
  const secretBoxKeys = [...new Set([...codeOnly(readFileSync('src/lib/secretBox.ts', 'utf8'))
    .matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1]))].sort();
  // 前置断言:扫描面没塌(纪律 ②ᶻ″)
  assert.ok(secretBoxKeys.includes('CUSTODY_ENC_KEY'),
    `前置断言:没从 src/lib/secretBox.ts 扫到 CUSTODY_ENC_KEY —— 守卫已失去目标,不是代码没问题(扫到:${secretBoxKeys.join(', ')})`);
  for (const k of secretBoxKeys) {
    assert.ok((FILL_KEYS as readonly string[]).includes(k),
      `加密层读 ${k},而聚合器的补缺白名单(scripts/e2eEnvFill.mjs FILL_KEYS)里没有它 ——\n`
      + `shell 里没 export ${k} 的机器上,走到加密入库的 E2E 会红在「${k} 未配置」,红在被测逻辑之前。`);
  }
  for (const k of FILL_KEYS) {
    assert.ok(secretBoxKeys.includes(k),
      `补缺白名单里有 ${k},而加密层并不读它 —— 这张表只许放加密层要的钥匙,多一个键就多一个会被 .env 带进聚合器进程的值`);
  }
});

test('① shell 里没有、.env 里有:CUSTODY_ENC_KEY 与 CUSTODY_ENC_KEY_OLD 被补进来,值与 .env 逐字相同', () => {
  const plan = planEnvFill(DOTENV, {});
  assert.equal(plan.fill.CUSTODY_ENC_KEY, REAL, '.env 里有 CUSTODY_ENC_KEY 而没被补进来 —— 子进程拿不到它,加密入库的 E2E 红在「CUSTODY_ENC_KEY 未配置」');
  assert.equal(plan.fill.CUSTODY_ENC_KEY_OLD, OLD, '.env 里有 CUSTODY_ENC_KEY_OLD(单引号写法)而没按原值补进来 —— 轮换期间旧密文在脚本侧解不开');
  assert.deepEqual(plan.reject, [], '只缺、不冲突时被判成了拒绝 —— 本机最常见的情形会跑不起来');
});

test('① 接线:聚合器在**任何 spawn 之前**调了 fillEnvFromFile(.env),且子进程 env 仍从 process.env 展开', () => {
  const code = codeOnly(readFileSync(AGG, 'utf8'));
  assert.match(code, /import \{[^}]*\bfillEnvFromFile\b[^}]*\} from '\.\/e2eEnvFill\.mjs';/,
    `${AGG} 没从 e2eEnvFill.mjs 引 fillEnvFromFile —— 补缺逻辑没接上,子进程拿不到 CUSTODY_ENC_KEY`);
  const call = code.match(/^const ENC_FILL = fillEnvFromFile\(new URL\('\.\.\/\.env', import\.meta\.url\)\);$/m);
  assert.ok(call && call.index !== undefined,
    `${AGG} 顶层没有调 fillEnvFromFile(new URL('../.env', import.meta.url)) —— 补缺逻辑被拆掉了,`
    + 'shell 里没 export CUSTODY_ENC_KEY 的机器上 SGPay / 密码找回 / 登录提醒 E2E 会全部红在「CUSTODY_ENC_KEY 未配置」');
  assert.ok(call.index < firstSpawnAt(code),
    'fillEnvFromFile 的调用排在第一处 spawn 之后 —— 子进程起的时候 CUSTODY_ENC_KEY 还没补进来');
  // 补进 process.env 的值要真的传下去:两处起子进程都必须从 process.env 展开
  const spreads = code.match(/env: \{ \.\.\.process\.env, DATABASE_URL: TEST_URL,/g) ?? [];
  assert.equal(spreads.length, 2,
    `聚合器起子进程的两处(run() 与测试实例)应各从 ...process.env 展开并覆盖 DATABASE_URL,实际 ${spreads.length} 处 —— `
    + '补进来的 CUSTODY_ENC_KEY 可能没传下去,或测试库址没被覆盖');
});

// ── ② 不该补的绝不补(反例:整份加载 .env)───────────────────────────────────

test('② 反例:喂一份含 DATABASE_URL(指向 betting)的 .env,补进来的键只能在白名单内 —— 聚合器自己的库址不许被改', () => {
  const filled = Object.keys(planEnvFill(DOTENV, {}).fill);
  const outside = filled.filter((k) => !(FILL_KEYS as readonly string[]).includes(k));
  assert.deepEqual(outside, [],
    `补缺把白名单外的键带进了聚合器进程:${outside.join(', ')} ——\n`
    + '整份加载 .env 会让聚合器自己的 process.env.DATABASE_URL 变成 .env 里那个 betting 库;'
    + '今天两处 spawn 覆盖得住,将来新加的一处或任何直接读它的代码就会静默打到 betting。');
  assert.ok(!filled.includes('DATABASE_URL'), 'DATABASE_URL 被补进来了 —— 聚合器进程的库址变成了 .env 里的 betting');

  // 同一件事走 IO 那一层再验一次:聚合器进程(这里用假对象代替)的 DATABASE_URL 保持原样
  withTmpEnvFile(DOTENV, (p) => {
    const proc: Record<string, string | undefined> = { DATABASE_URL: 'postgresql://x@localhost/betting_test?schema=public' };
    fillEnvFromFile(p, proc);
    assert.equal(proc.DATABASE_URL, 'postgresql://x@localhost/betting_test?schema=public',
      'fillEnvFromFile 改掉了进程里的 DATABASE_URL —— 不再是 betting_test');
    assert.equal(proc.E2E_DATABASE_URL, undefined, 'fillEnvFromFile 把 E2E_DATABASE_URL 带进来了 —— 聚合器会拿它当测试库址');
    assert.deepEqual(Object.keys(proc).sort(), ['CUSTODY_ENC_KEY', 'CUSTODY_ENC_KEY_OLD', 'DATABASE_URL']);
  });
});

test('② 聚合器自己不整份加载 .env、不读 process.env.DATABASE_URL —— 库址只有 TEST_URL 一个来源', () => {
  const code = codeOnly(readFileSync(AGG, 'utf8'));
  assert.doesNotMatch(code, /loadEnvConfig|dotenv|Object\.assign\(process\.env/,
    `${AGG} 里出现了整份加载环境的写法 —— .env 里的 DATABASE_URL(betting)会进聚合器进程`);
  assert.doesNotMatch(code, /process\.env\[[^\]]+\]\s*=(?!=)|process\.env\.[A-Z0-9_]+\s*=(?!=)/,
    `${AGG} 里直接往 process.env 写了值 —— 写入只许经 fillEnvFromFile(白名单)`);
  assert.doesNotMatch(code, /process\.env\.DATABASE_URL\b/,
    `${AGG} 读了 process.env.DATABASE_URL —— 聚合器的库址只许来自 TEST_URL(含 betting_test 已校验)`);
});

// ── ③ CI 形态不回退 · 不发明 ─────────────────────────────────────────────────

test('③ 没有 .env(CI 形态):不报错、不拒绝、不改环境里任何值', () => {
  withTmpEnvFile(null, (p) => {
    const proc: Record<string, string | undefined> = { CUSTODY_ENC_KEY: 'from-ci-github-env' };
    const r = fillEnvFromFile(p, proc);
    assert.equal(r.envFile, false);
    assert.deepEqual(r.reject, [], 'CI 形态(没有 .env、密钥来自环境变量)被判成了拒绝 —— CI 的服务层 E2E 闸会整条跑不起来');
    assert.deepEqual(proc, { CUSTODY_ENC_KEY: 'from-ci-github-env' }, '没有 .env 时环境被改动了');
    assert.equal(rejectMessage(r), null);
    assert.deepEqual(describeEnvFill(r), ['加密密钥:没有 .env,不补(CI 形态:由环境变量提供)']);
  });
});

test('③ 环境里已有且与 .env 一致:不拒绝、不改', () => {
  withTmpEnvFile(DOTENV, (p) => {
    const proc: Record<string, string | undefined> = { CUSTODY_ENC_KEY: REAL };
    const r = fillEnvFromFile(p, proc);
    assert.deepEqual(r.reject, [], 'shell 与 .env 是同一把,却被判成了拒绝');
    assert.deepEqual(r.kept, ['CUSTODY_ENC_KEY']);
    assert.equal(proc.CUSTODY_ENC_KEY, REAL);
  });
});

test('③ .env 里没有这把:不发明钥匙、不拒绝', () => {
  const plan = planEnvFill('DATABASE_URL=postgresql://fixture-user@db.invalid/betting\nCUSTODY_ENC_KEY=\n', {});
  assert.deepEqual(plan.fill, {}, '.env 里没有(或为空)时补出了一把钥匙 —— 聚合器第一版就是这样盖掉真钥匙的');
  assert.deepEqual(plan.reject, [], '.env 里没有钥匙时判成了拒绝 —— 那不是「两把不一致」');
  assert.deepEqual(plan.missing, ['CUSTODY_ENC_KEY', 'CUSTODY_ENC_KEY_OLD']);
  const lines = describeEnvFill({ envFile: true, fill: [], kept: [], mismatched: [], emptyInShell: [], missing: plan.missing, reject: [] });
  assert.ok(lines.some((l) => /CUSTODY_ENC_KEY 未配置/.test(l)), '两边都没有钥匙时没提示后面会红在哪');
});

// ── ④ 两把钥匙不一致 → 拒绝运行 ─────────────────────────────────────────────

test('④ shell 里有另一把:判成拒绝并点名这把钥匙,且不补、不改环境', () => {
  withTmpEnvFile(DOTENV, (p) => {
    const proc: Record<string, string | undefined> = { CUSTODY_ENC_KEY: SHELL_OTHER };
    const r = fillEnvFromFile(p, proc);
    assert.deepEqual(r.reject, ['CUSTODY_ENC_KEY'],
      'shell 里的 CUSTODY_ENC_KEY 与 .env 不是同一把,却没被判成拒绝 —— 测试库里上一轮用 .env 那把写的密文会全部解不开,红出现在与加密无关的地方');
    assert.equal(proc.CUSTODY_ENC_KEY, SHELL_OTHER, '拒绝时仍改动了环境里的 CUSTODY_ENC_KEY');
    assert.equal(proc.CUSTODY_ENC_KEY_OLD, undefined, '拒绝时仍把 .env 里的其它钥匙补进了进程 —— 拒绝就不该动环境');
    const msg = rejectMessage(r);
    assert.ok(msg !== null && msg.includes('CUSTODY_ENC_KEY') && msg.includes('unset'), `拒绝说明没点名钥匙或没给改法:${msg}`);
  });
});

test('④ shell 里设成空串(.env 里有值):同样判成拒绝 —— 两边都不会用 .env 那把', () => {
  const plan = planEnvFill(DOTENV, { CUSTODY_ENC_KEY: '' });
  assert.equal(plan.fill.CUSTODY_ENC_KEY, undefined, '空串被 .env 补上了 —— 测试实例(next start)不会补,脚本与实例两边钥匙不同');
  assert.deepEqual(plan.reject, ['CUSTODY_ENC_KEY'],
    'shell 里 CUSTODY_ENC_KEY 是空串而 .env 里有值,却没被判成拒绝 —— 走到加密的 E2E 会红在远处');
});

test('④ 接线:聚合器按 reject 退出,且**退出排在第一处 spawn 之前**', () => {
  const code = codeOnly(readFileSync(AGG, 'utf8'));
  const exit = code.match(/^if \(ENC_FILL\.reject\.length > 0\) \{ console\.error\(rejectMessage\(ENC_FILL\)\); process\.exit\(1\); \}$/m);
  assert.ok(exit && exit.index !== undefined,
    `${AGG} 顶层没有「ENC_FILL.reject 非空就打印 rejectMessage 并 process.exit(1)」—— `
    + 'shell 里的 CUSTODY_ENC_KEY 与 .env 不一致时聚合器会照跑,测试库里的密文全部解不开,红出现在与加密无关的地方');
  const call = code.indexOf('const ENC_FILL = fillEnvFromFile(');
  assert.ok(call >= 0 && call < exit.index, '拒绝判断排在 fillEnvFromFile 调用之前 —— 读的是还没算出来的结果');
  assert.ok(exit.index < firstSpawnAt(code),
    '拒绝退出排在第一处 spawn 之后 —— CUSTODY_ENC_KEY 不一致时已经有步骤按错的钥匙跑起来了,再退出为时已晚');
});

test('给人看的输出里**不出现任何值**(含库址)—— 放行与拒绝两种说明都查', () => {
  withTmpEnvFile(DOTENV, (p) => {
    const cases: Record<string, string | undefined>[] = [{}, { CUSTODY_ENC_KEY: REAL }, { CUSTODY_ENC_KEY: SHELL_OTHER }, { CUSTODY_ENC_KEY: '' }];
    for (const proc of cases) {
      const r = fillEnvFromFile(p, { ...proc });
      const text = [...describeEnvFill(r), rejectMessage(r) ?? ''].join('\n');
      for (const secret of [REAL, OLD, SHELL_OTHER, PROD_DB, 'postgresql://']) {
        assert.ok(!text.includes(secret), `补缺 / 拒绝说明里出现了值(${secret.slice(0, 12)}…)—— 聚合器输出会被贴进聊天与报告`);
      }
    }
  });
});
