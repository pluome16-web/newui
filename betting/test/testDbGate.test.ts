import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { dbScripts, scriptFiles, specsOf, stripNonCode } from './dbScriptScan';
import { TEST_ONLY_DB_SCRIPTS, PROD_OK_DB_SCRIPTS } from '../scripts/dbScriptScopes';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// 「E2E 只许连测试库」的守卫(2026-09-12,战役 T01;来源:战役「六合彩修复」教训 L-115)。
//
// ── 它守的是什么 ──────────────────────────────────────────────────────────
// 各 e2e 脚本自己不读 `.env`,库址完全来自 `process.env.DATABASE_URL`;而 `.env` 里
// 那一行指向**生产库 `betting`**(聚合器把 `/betting?` 换成 `/betting_test?` 才得到测试库)。
// 于是裸跑一个 e2e 连哪个库,取决于那一刻环境里有什么 —— 而 e2e 会建租户、建玩家、
// 下注、结算、写账本分录,**打在生产库上不会有任何抱怨**。
//
// ── 为什么不是「给 scripts/ 下所有脚本加闸」─────────────────────────────────
// 回填 / 导入 / 迁移 / 实例供给 / 联调探针 / 对账 CLI **设计上就要连生产库**。
// 所以是两档登记表(`scripts/dbScriptScopes.ts`),两个方向都钉:
// `test-only` 的必须有闸 · `prod-ok` 的**不许**有闸。少了后一半,下一个人
// 「顺手统一一下」就会把生产运维动作全部摁死,而那比现在更糟。

const DB = dbScripts();
const PROD_OK_FILES = PROD_OK_DB_SCRIPTS.map((r) => r.file);

test('前置断言:扫描面还在(扫不到东西的「绿」没有意义)', () => {
  const all = scriptFiles();
  assert.ok(all.length > 150, `scripts/ 只扫到 ${all.length} 个源码文件 —— repoFiles 过滤式大概烂了`);
  assert.ok(DB.size > 100, `只认出 ${DB.size} 个连库脚本 —— import 闭包解析大概失效了`);
  // 代表性样本:这三个分别代表 e2e / 运维回填 / 自己 new PrismaClient 三种形状。
  // 只断言数量的话,判据塌了会被存量掩盖(纪律 ②ᶻ″)。
  for (const n of ['e2e-lottery.ts', 'playerno-backfill.ts', 'cg-verify-rounds.ts']) {
    assert.ok(DB.has(n), `判据认不出 ${n} 是连库脚本了 —— 它是本守卫的代表性样本`);
  }
  // 动态 import() 那一条单独钉:`e2e-payout-probe` 顶层只 import node 内置,
  // 业务模块是 `await import()` 进来的。漏掉它的那一版判据,恰好漏掉最该抓的两个。
  assert.ok(DB.has('e2e-payout-probe.ts'), '判据不再认动态 import() —— 先起桩再 import 业务模块的脚本会整批漏出去');
});

test('判据自检:注释/模板字符串里的 import 不算,真 import 一个都不许少', () => {
  const sample = [
    "// import { a } from 'fake-in-line-comment';",
    "/* import { b } from 'fake-in-block-comment'; */",
    'const FIXTURE = `',
    "import { Prisma } from '@prisma/client';",
    '`;',
    "import { c } from './real-one';",
    "export { d } from './real-two';",
    "import './real-three';",
    "import type { E } from './type-only';",
    "const m = await import('./dynamic-one');",
  ].join('\n');
  assert.deepEqual(specsOf(sample), ['./real-one', './real-two', './real-three', './dynamic-one']);
  assert.doesNotMatch(stripNonCode('const s = `new PrismaClient()`;'), /new PrismaClient\(\)/,
    '模板字符串没被挖掉 —— 示例代码会把纯扫描器判成连库脚本');
});

test('**每个连库脚本都必须登记在某一档** —— 新增脚本不登记就红', () => {
  const registered = new Set<string>([...TEST_ONLY_DB_SCRIPTS, ...PROD_OK_FILES]);
  const unregistered = [...DB.keys()].filter((n) => !registered.has(n)).sort();
  assert.deepEqual(unregistered, [],
    '这些脚本会自己连数据库,但没登记档位 —— 它们裸跑时连哪个库取决于环境里有什么:\n  '
    + unregistered.map((n) => `${n}\n      连法:${DB.get(n)!.join(' → ')}`).join('\n  ')
    + '\n做法:按它**实际该连谁**判(不按文件名),在 scripts/dbScriptScopes.ts 里登记:\n'
    + '  · 测试用的 → TEST_ONLY_DB_SCRIPTS,并在脚本模块顶层调 assertTestDb()\n'
    + '  · 运维脚本(回填/导入/迁移/联调)→ PROD_OK_DB_SCRIPTS,写清它为什么必须能连生产库');
});

test('登记表会自清洁:指着不存在 / 已不连库的条目要红', () => {
  const dead = [...TEST_ONLY_DB_SCRIPTS, ...PROD_OK_FILES].filter((n) => !DB.has(n)).sort();
  assert.deepEqual(dead, [],
    '登记表里这些条目已经不是连库脚本了(文件删了、或改得不再碰 Prisma):\n  ' + dead.join('\n  ')
    + '\n把它们从 scripts/dbScriptScopes.ts 删掉 —— 陈旧的登记会让下一个人以为这件事还有人管着。');
  const both = TEST_ONLY_DB_SCRIPTS.filter((n) => PROD_OK_FILES.includes(n));
  assert.deepEqual(both, [], `同一个脚本被登记成两档,档位就没有意义了:${both.join(', ')}`);
});

test('**`test-only` 的每个脚本都真的装了闸,且装在模块顶层**', () => {
  const noImport: string[] = [];
  const noCall: string[] = [];
  for (const name of TEST_ONLY_DB_SCRIPTS) {
    // 不存在的条目由上面那条「自清洁」点名 —— 在这里读它只会让本条红在 ENOENT 上,
    // 也就是「守卫红在一个与它要守的东西完全无关的原因上」。
    if (!existsSync(join(ROOT, 'scripts', name))) continue;
    const src = read(`scripts/${name}`);
    if (!/import \{ assertTestDb \} from '\.\/assertTestDb';/.test(src)) noImport.push(name);
    // **顶格**:闸在函数体/分支里的话,它只在那条路径被走到时才起作用,
    // 而顶层代码(`const prisma = new PrismaClient()`、读 env 做初始化)排在它前面。
    if (!/^assertTestDb\(\);$/m.test(stripNonCode(src))) noCall.push(name);
  }
  assert.deepEqual(noImport, [], `这些 test-only 脚本没 import 共享闸:\n  ${noImport.join('\n  ')}`);
  assert.deepEqual(noCall, [],
    '这些 test-only 脚本没在**模块顶层**调 assertTestDb()(顶格一行 `assertTestDb();`):\n  '
    + noCall.join('\n  ')
    + '\n放在 main() 里也能拦住大部分情况,但顶层那几行(new PrismaClient / 读 env)会排在它前面。');
});

test('**`prod-ok` 的一个都不许装测试库闸** —— 装了就是把生产运维动作摁死', () => {
  const wronglyGated = PROD_OK_FILES
    .filter((n) => existsSync(join(ROOT, 'scripts', n)))
    .filter((n) => /assertTestDb/.test(stripNonCode(read(`scripts/${n}`))));
  assert.deepEqual(wronglyGated, [],
    '这些脚本设计上就要连生产库(回填/导入/迁移/联调/对账),却装上了 betting_test 闸:\n  '
    + wronglyGated.join('\n  ')
    + '\n后果不是「更安全」,是**生产运维动作全部失效** —— 存量回填跑不了、联调探针打不通,'
    + '而测试库上跑一遍对生产毫无作用。理由逐条写在 scripts/dbScriptScopes.ts 的 why 里。');
});

test('`prod-ok` 每条都要写清**为什么必须能连生产库**,「同上」不算', () => {
  const bad = PROD_OK_DB_SCRIPTS.filter((r) => {
    const w = r.why.trim();
    return w.length < 25 || /^(同上|见上|运维脚本|一次性脚本)[。.]?$/.test(w);
  }).map((r) => `${r.file}: ${r.why}`);
  assert.deepEqual(bad, [],
    '这些 prod-ok 条目的理由写得不足以让下一个人判断该不该保留:\n  ' + bad.join('\n  ')
    + '\n要回答的是「为什么它必须能连生产库」,不是「它是什么」。');
});

test('共享闸本体:判据与聚合器同一条,且没有逃生口', () => {
  const src = read('scripts/assertTestDb.ts');
  assert.match(src, /url\.includes\('betting_test'\)/, '闸不再按 betting_test 判了');
  assert.match(src, /process\.exit\(1\)/, '闸不退非零 —— 调用方(含 CI)看不出它拒绝了');
  // 逃生口的形态是「多读一个 env 把闸关掉」。DATABASE_URL 是它唯一该读的东西。
  const envs = [...stripNonCode(src).matchAll(/process\.env\.([A-Z_]+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(envs)], ['DATABASE_URL'],
    `共享闸里读了别的环境变量(${envs.join(', ')})—— 那通常就是一个把红线变软的开关。`
    + '判据必须与 test-rewards.mjs 那条(TEST_URL.includes("betting_test"))保持同一条。');
  // 聚合器那条也钉住:两边判据一旦分叉,CI 与本机就会对同一个库址给出不同结论。
  assert.match(read('scripts/test-rewards.mjs'), /TEST_URL\.includes\('betting_test'\)/,
    '聚合器那条判据改了 —— 它和共享闸必须是同一条');
});

test('聚合器那句「双保险」必须指向登记表,不许再让人凭它推断', () => {
  const src = read('scripts/test-rewards.mjs');
  // 旧文案断言的是「各脚本内部还有自己的 betting_test 守卫」——补闸之前它对 1/3 的脚本不成立。
  // 勘误留痕按纪律 ②ʸ 带「勘误」二字,所以这里只禁那句**没有勘误标记**的原话。
  const offending = src.split('\n')
    .filter((l) => /各脚本内部还有自己的/.test(l) && !/勘误/.test(l));
  assert.deepEqual(offending, [],
    '聚合器里还留着那句没带勘误标记的「各脚本内部还有自己的 betting_test 守卫」:\n  '
    + offending.join('\n  '));
  assert.match(src, /dbScriptScopes/,
    '聚合器的注释没指向档位登记表 —— 「哪些脚本有闸」这件事又只能靠读注释推断了');
});
