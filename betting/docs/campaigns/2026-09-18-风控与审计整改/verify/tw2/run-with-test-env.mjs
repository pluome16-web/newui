// TW2 实机辅助:从主树 .env **逐个读取**需要的几项(不 source、不打印任何值),把库址换成 betting_test,
// 再执行 `--` 之后的命令。库址换不成 betting_test 就中止。用法:node run-with-test-env.mjs -- <命令> [参数…]
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const ENV_FILE = '/Users/luckin/Documents/AI/betting-saas/.env';
const lines = readFileSync(ENV_FILE, 'utf8').split('\n');
const get = (k) => {
  const line = lines.find((l) => l.startsWith(`${k}=`));
  return line ? line.slice(k.length + 1).replace(/^"(.*)"$/, '$1') : '';
};

const db = get('DATABASE_URL').replace('/betting?', '/betting_test?');
if (!db.includes('/betting_test?')) {
  console.error('库址没换成 betting_test,中止');
  process.exit(3);
}
const env = {
  ...process.env,
  DATABASE_URL: db,
  AUTH_SECRET: get('AUTH_SECRET'),
  DEFAULT_TENANT_SLUG: get('DEFAULT_TENANT_SLUG'),
  APP_URL: get('APP_URL'),
  CUSTODY_ENC_KEY: get('CUSTODY_ENC_KEY'),
  PLATFORM_ADMIN_HOST: '',
};
const sep = process.argv.indexOf('--');
const [cmd, ...args] = process.argv.slice(sep + 1);
const child = spawn(cmd, args, { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 1));
