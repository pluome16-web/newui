// 读 .env 进进程环境(不落盘、不打印),DATABASE_URL 换成 betting_test,PLATFORM_ADMIN_HOST 置空,再 spawn 命令。
// 用法:node runner.mjs <cwd> <cmd> [args...]
// .env 默认取本脚本所在仓库的根目录(本文件在 docs/campaigns/<战役>/verify/t05/scripts/ 下,往上六级);
// 在 worktree 里跑时 worktree 没有 .env(gitignored),用 ENV_FILE=<主树>/.env 指过去。
// 照抄 docs/campaigns/2026-09-13-循环引用告警/verify/scripts/runner.mjs 的模式(仅多一层 t05 目录)。
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ENV_FILE = process.env.ENV_FILE || fileURLToPath(new URL('../../../../../../.env', import.meta.url));
if (!existsSync(ENV_FILE)) { console.error(`找不到 .env:${ENV_FILE}(worktree 里请用 ENV_FILE=<主树>/.env)`); process.exit(2); }
const env = { ...process.env };
delete env.ENV_FILE;
for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  let v = m[2];
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  if (!(m[1] in process.env)) env[m[1]] = v;
}
if (!/\/betting\?/.test(env.DATABASE_URL || '')) { console.error('DATABASE_URL 形状不认识,拒绝'); process.exit(2); }
env.DATABASE_URL = env.DATABASE_URL.replace('/betting?', '/betting_test?');
env.PLATFORM_ADMIN_HOST = '';
const [cwd, cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { cwd, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
