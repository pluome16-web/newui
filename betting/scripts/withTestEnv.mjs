// 实机 / 夹具脚本的环境包装:从**主工作树**的 `.env` 按键名逐个读取需要的几项,把库址换成 `betting_test`,
// 清空 PLATFORM_ADMIN_HOST,再执行 `--` 之后的命令。
//
// 用法:  node scripts/withTestEnv.mjs [--env-path <路径>] -- <命令> [参数…]
//   (`--env-path` 只给测试用假 .env;**不叫 `--env-file`**:那是 Node 自己的选项,Node 会在整条命令行里抢着解析它,
//   把「读不到文件」变成 Node 自己的退出码 9,而不是本脚本的 4。)
//   例:  node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts up --prefix xx1- --spec spec.json --out /tmp/x.json
//        node scripts/withTestEnv.mjs -- npx next dev -p 3200
//
// ── 为什么有这一份 ──────────────────────────────────────────────────────────
// TW2 / TW3 / TW5 各自带了一份 `run-with-test-env.mjs`(TW2 与 TW3 逐字节相同),原型里主树 `.env` 路径写死了用户目录。
// 每张后台页修补单都要「起一个指向 betting_test 的实例 + 程序化会话」,这一步该只有一份。
//
// ── 三条口径 ────────────────────────────────────────────────────────────────
// ① **不 source、不打印、不落盘**:只读白名单里的几个键(`ENV_KEYS`),值只进子进程的环境变量。
//    本脚本任何输出里都不出现值 —— 连「库址换成了什么」都只说结论,不回显。
// ② **库址换不成 `betting_test` 就中止**(退出码 3),判定在无 IO 的纯函数 `testDbUrlOf`:
//    库名恰为 `betting` → 换成 `betting_test`;已是 `betting_test` → 原样;其它库名(含 `betting_prod`、
//    `betting_test_x`、空串、解析不了)一律拒绝 —— 宁可误拒,不许把一个没见过的库当成测试库。
// ③ **主树 `.env` 用 git 求**(`git rev-parse --git-common-dir`),在 worktree 里也指向主树那份;
//    求不出来就中止并说明,不猜、不回退到写死的路径。
//    ⚠️ **位置 = 主工作树根 + 项目相对 git 根的前缀**(L-216,2026-12-19 T00c),取法在 `repo-shape.mjs`。
//    原来是「主工作树根/.env」—— 默认项目就在 git 根;项目在 git 子目录(本仓库导入后 git 根在上一层、
//    项目在 `betting/`)时那里没有 `.env`,恒报「读不到 .env」,只能靠 `--env-path` 绕。
//    前缀按**本脚本所在项目**求(`PROJECT_DIR`),不按 `process.cwd()`:从项目的子目录调起时 cwd 的前缀会多一截。

import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROJECT_DIR, repoShape, mainWorktreeRootOf, mainProjectRootOf } from './repo-shape.mjs';

// 主工作树根的推法搬进了 `repo-shape.mjs`(仓库形状只有一份取法);原导出名保留,调用方不变。
export { mainWorktreeRootOf, mainProjectRootOf };

/** 白名单:只有这些键会从 .env 读出来传给子进程。 */
export const ENV_KEYS = ['DATABASE_URL', 'AUTH_SECRET', 'DEFAULT_TENANT_SLUG', 'APP_URL', 'CUSTODY_ENC_KEY'];

export const EXIT_BAD_DB = 3;
export const EXIT_NO_ENV = 4;
export const EXIT_USAGE = 64;

const DB_URL_RE = /^(postgres(?:ql)?:\/\/[^/?#]*)\/(betting|betting_test)(\?[^#]*)?$/;

/** 库名恰为 betting → betting_test;恰为 betting_test → 原样;其它一律 null(= 拒绝)。 */
export function testDbUrlOf(url) {
  if (typeof url !== 'string') return null;
  const m = DB_URL_RE.exec(url.trim());
  if (!m) return null;
  return `${m[1]}/betting_test${m[3] ?? ''}`;
}

/** 这个库址是不是 betting_test(而不是「换一换就能变成 betting_test」)。 */
export function isTestDbUrl(url) {
  return typeof url === 'string' && testDbUrlOf(url) === url.trim() && /\/betting_test(\?|$)/.test(url.trim());
}

/** 从 .env 文本里取一个键的值:行首 `KEY=`、去掉成对的引号、去掉行尾空白;没有返回空串。不 source、不展开变量。 */
export function envValueOf(text, key) {
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.startsWith(`${key}=`)) continue;
    let v = line.slice(key.length + 1).trim();
    const q = v[0];
    if ((q === '"' || q === "'") && v.length >= 2 && v.endsWith(q)) v = v.slice(1, -1);
    return v;
  }
  return '';
}

/** 组装子进程环境:只覆盖白名单里 .env 有值的键;PLATFORM_ADMIN_HOST 一律清空。库址换不成就返回 null。 */
export function buildChildEnv(envText, baseEnv) {
  const db = testDbUrlOf(envValueOf(envText, 'DATABASE_URL'));
  if (db === null) return null;
  const out = { ...baseEnv, DATABASE_URL: db, PLATFORM_ADMIN_HOST: '' };
  for (const k of ENV_KEYS) {
    if (k === 'DATABASE_URL') continue;
    const v = envValueOf(envText, k);
    if (v) out[k] = v;
  }
  return out;
}

function fail(code, msg) {
  console.error(`withTestEnv: ${msg}`);
  process.exit(code);
}

function main() {
  const argv = process.argv.slice(2);
  const sep = argv.indexOf('--');
  if (sep < 0 || sep === argv.length - 1) fail(EXIT_USAGE, '用法:node scripts/withTestEnv.mjs [--env-path <路径>] -- <命令> [参数…]');
  const opts = argv.slice(0, sep);
  const [cmd, ...args] = argv.slice(sep + 1);
  let envFile = null;
  for (let i = 0; i < opts.length; i += 1) {
    if (opts[i] === '--env-path' && opts[i + 1]) { envFile = resolve(opts[i + 1]); i += 1; }
    else fail(EXIT_USAGE, `认不出的参数:${opts[i]}`);
  }
  if (envFile === null) {
    let shape;
    try {
      shape = repoShape(PROJECT_DIR);
    } catch {
      fail(EXIT_NO_ENV, '求不出主工作树(本脚本所在目录不在 git 仓库里)。可以用 --env-path 显式指定');
    }
    if (shape.mainProjectRoot === null) fail(EXIT_NO_ENV, '求不出主工作树根(git-common-dir 不是 .git 目录)。可以用 --env-path 显式指定');
    envFile = join(shape.mainProjectRoot, '.env');
  }
  let text;
  try { text = readFileSync(envFile, 'utf8'); } catch { fail(EXIT_NO_ENV, `读不到 .env(${envFile})`); }
  const env = buildChildEnv(text, process.env);
  if (env === null) fail(EXIT_BAD_DB, '库址换不成 betting_test(库名不是 betting / betting_test,或 .env 里没有 DATABASE_URL),中止');
  const child = spawn(cmd, args, { stdio: 'inherit', env });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  child.on('error', (e) => fail(127, `命令起不来:${e.code ?? e.message}`));
  child.on('exit', (code) => process.exit(code ?? 1));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
