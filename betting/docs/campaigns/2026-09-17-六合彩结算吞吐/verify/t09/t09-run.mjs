// T09 实机用的小 runner:把主树 .env 读进子进程环境,DATABASE_URL 换成 betting_test、
// PLATFORM_ADMIN_HOST 置空(否则程序化会话一路 401),再在本 worktree 根目录 spawn 给定命令。
// 连接串只进子进程环境,不落盘、不打印。用法:node t09-run.mjs <命令> [参数…]
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
if (!WT.endsWith('agent-aa51b62dd858839e4')) { console.error(`不在 T09 的 worktree 里:${WT}`); process.exit(9); }
const MAIN_ENV = '/Users/luckin/Documents/AI/betting-saas/.env';

const env = { ...process.env };
for (const line of readFileSync(MAIN_ENV, 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  let v = m[2];
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  if (!(m[1] in process.env)) env[m[1]] = v;
}
const url = env.DATABASE_URL ?? '';
env.DATABASE_URL = url.replace(/\/betting(\?|$)/, '/betting_test$1');
if (!/\/betting_test(\?|$)/.test(env.DATABASE_URL)) { console.error('换不成 betting_test,拒绝执行'); process.exit(9); }
if (!/:5601\//.test(env.DATABASE_URL)) { console.error('库不在本机 5601,拒绝执行'); process.exit(9); }
env.PLATFORM_ADMIN_HOST = '';
env.PATH = `${WT}/node_modules/.bin:${env.PATH}`;

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) { console.error('用法:node t09-run.mjs <命令> [参数…]'); process.exit(9); }
const child = spawn(cmd, args, { cwd: WT, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
