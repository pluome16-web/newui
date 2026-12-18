// 验收会话 runner(照 verify/t09/t09-run.mjs):主树 .env 读进子进程环境,DATABASE_URL 换成一次性库
// betting_test_review0918、PLATFORM_ADMIN_HOST 置空,在本 worktree 根目录 spawn 给定命令。连接串不落盘、不打印。
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!WT.endsWith('agent-a382213da9e27034c')) { console.error(`不在验收 worktree 里:${WT}`); process.exit(9); }
const env = { ...process.env };
for (const line of readFileSync('/Users/luckin/Documents/AI/betting-saas/.env', 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  let v = m[2];
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  if (!(m[1] in process.env)) env[m[1]] = v;
}
env.DATABASE_URL = (env.DATABASE_URL ?? '').replace(/\/betting(\?|$)/, '/betting_test_review0918$1');
if (!/\/betting_test_review0918(\?|$)/.test(env.DATABASE_URL)) { console.error('换不成一次性库,拒绝执行'); process.exit(9); }
if (!/:5601\//.test(env.DATABASE_URL)) { console.error('库不在本机 5601,拒绝执行'); process.exit(9); }
env.PLATFORM_ADMIN_HOST = '';
env.PATH = `${WT}/node_modules/.bin:${env.PATH}`;
const [cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { cwd: WT, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
