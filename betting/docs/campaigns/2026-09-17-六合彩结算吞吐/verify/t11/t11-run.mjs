// T11 实机用的小 runner(照 T10 那份复制):把主树 .env 读进子进程环境,DATABASE_URL 换成 betting_test、
// PLATFORM_ADMIN_HOST 置空(否则程序化会话一路 401),再在本 worktree 根目录 spawn 给定命令。
// 连接串只进子进程环境,不落盘、不打印。用法:T11_MODE=instance|central node t11-run.mjs <命令> [参数…]
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
if (!WT.endsWith('agent-ae30c8e67d90579ef')) { console.error(`不在 T11 的 worktree 里:${WT}`); process.exit(9); }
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
// 部署形态由 T11_MODE 显式指定(instance / central),不继承主树 .env。
const mode = process.env.T11_MODE;
if (mode === 'instance') env.DEPLOYMENT_MODE = 'instance';
else if (mode === 'central') delete env.DEPLOYMENT_MODE;
else { console.error('要设 T11_MODE=instance 或 T11_MODE=central'); process.exit(9); }
console.error(`[t11-run] 部署形态:${mode}(DEPLOYMENT_MODE=${env.DEPLOYMENT_MODE ?? '未设'})`);
env.PATH = `${WT}/node_modules/.bin:${env.PATH}`;

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) { console.error('用法:node t11-run.mjs <命令> [参数…]'); process.exit(9); }
const child = spawn(cmd, args, { cwd: WT, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
