#!/usr/bin/env node
// 数据库备份 → 对象存储(2026-08-03 用户拍板落点)。
//
// ── 为什么这个脚本值得存在 ────────────────────────────────────────────────
// 盘点(2026-08-03)查出:这个库**一个备份都没有** —— 无脚本、无策略、无演练,
// 而交接文档自己把它列为「上线前第一优先」。资金类系统没有备份,一次误删就是终局。
//
// ── 密钥不经我手 ─────────────────────────────────────────────────────────
// 走 `.env`,与项目其它密钥同一条纪律(绝不进代码、绝不进提交)。
// 需要的四个变量在下面 `readEnv()` 里列全,缺任一个就明确报错并说清缺哪个 ——
// **不静默降级成"只存本地"**:那会让人以为异地备份在跑,而其实没有。
//
// ── 上传用 aws CLI,不引新依赖 ────────────────────────────────────────────
// S3 / Cloudflare R2 / 阿里云 OSS 都兼容 S3 API,`aws s3` 一条命令通吃。
// 没装 CLI 时**明确失败**并给出安装方式,同样不静默降级。
//
// 用法:
//   node scripts/db-backup.mjs              # 备份 + 上传 + 清理旧备份
//   node scripts/db-backup.mjs --local-only # 只落本地(演练/排查用,会大声说明)
//   node scripts/db-backup.mjs --list       # 列出对象存储里已有的备份

import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync, unlinkSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const args = new Set(process.argv.slice(2));
const LOCAL_ONLY = args.has('--local-only');
const LIST = args.has('--list');

/** 本地暂存目录。上传成功后就删 —— 本地留一份的价值远低于它带来的"以为有备份"的错觉。 */
const STAGE = process.env.BACKUP_STAGE_DIR || join(tmpdir(), 'betting-backups');
/** 保留多少份。对象存储侧按这个数清理。 */
const KEEP = Number(process.env.BACKUP_KEEP || 30);

function fail(msg) {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
}

/** 读必需的环境变量。**缺了就停**,不降级 —— 见文件头。 */
function readEnv() {
  // 从 .env 补齐(与项目其它脚本一致:不强制依赖 shell 已 export)
  if (existsSync('.env')) {
    for (const line of execSync('cat .env', { encoding: 'utf8' }).split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) fail('DATABASE_URL 没配 —— 不知道要备份哪个库');

  if (LOCAL_ONLY) return { dbUrl, bucket: null, prefix: '', endpoint: null };

  const missing = [];
  const bucket = process.env.BACKUP_S3_BUCKET;
  if (!bucket) missing.push('BACKUP_S3_BUCKET(桶名,如 my-betting-backups)');
  if (!process.env.AWS_ACCESS_KEY_ID) missing.push('AWS_ACCESS_KEY_ID');
  if (!process.env.AWS_SECRET_ACCESS_KEY) missing.push('AWS_SECRET_ACCESS_KEY');
  if (missing.length) {
    fail(
      '对象存储没配全,缺:\n  - ' + missing.join('\n  - ')
      + '\n\n把它们写进 .env(**不要提交**)。Cloudflare R2 / 阿里云 OSS 还要配:'
      + '\n  - BACKUP_S3_ENDPOINT=https://<账号>.r2.cloudflarestorage.com'
      + '\n  - BACKUP_S3_REGION=auto'
      + '\n\n只想先落本地跑通流程:node scripts/db-backup.mjs --local-only',
    );
  }
  return {
    dbUrl, bucket,
    prefix: process.env.BACKUP_S3_PREFIX || 'betting',
    endpoint: process.env.BACKUP_S3_ENDPOINT || null,
  };
}

/** `aws s3` 的公共参数(自定义 endpoint 走同一处,免得三条命令各写一遍)。 */
function awsArgs(env, rest) {
  const a = ['s3', ...rest];
  if (env.endpoint) a.push('--endpoint-url', env.endpoint);
  if (process.env.BACKUP_S3_REGION) a.push('--region', process.env.BACKUP_S3_REGION);
  return a;
}

function requireAws() {
  try {
    execFileSync('aws', ['--version'], { stdio: 'pipe' });
  } catch {
    fail(
      '没装 aws CLI(S3 / R2 / OSS 都用它上传)。装法:'
      + '\n  macOS:  brew install awscli'
      + '\n  Linux:  curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o a.zip && unzip a.zip && sudo ./aws/install'
      + '\n\n只想先落本地:node scripts/db-backup.mjs --local-only',
    );
  }
}

function dbName(url) {
  const m = url.match(/\/([^/?]+)(\?|$)/);
  return m ? m[1] : 'db';
}

/**
 * 剥掉 Prisma 特有的连接参数。
 *
 * **实测才发现的**(2026-08-03 首次跑就炸):`DATABASE_URL` 里带 `?schema=public`,
 * 那是 Prisma 的参数,`pg_dump` 不认,直接报 `invalid URI query parameter: "schema"`。
 * 不真跑一次这个脚本,交付的就是一个看起来完整、一执行就失败的备份方案 ——
 * 而备份的失败形态恰恰是「以为在跑,真要用时才发现没有」。
 */
function pgUrl(url) {
  try {
    const u = new URL(url);
    for (const k of ['schema', 'connection_limit', 'pool_timeout', 'pgbouncer', 'socket_timeout']) {
      u.searchParams.delete(k);
    }
    return u.toString().replace(/\?$/, '');
  } catch {
    return url;
  }
}

/**
 * 成功心跳(2026-08-24 生产级差距评估,第一批修复)。
 *
 * ── 为什么备份脚本要往库里写一行 ─────────────────────────────────────────
 * 评估当天查实:这个脚本存在了三周,而**仓库里没有任何东西在调度它** ——
 * 不在应用定时任务、不是 Fly 进程、CI 也没有定时触发,于是一次都没跑过。
 * 而「没跑」这件事**没有任何信号**:文档写着它存在,清单上是绿的,
 * 只有真出事那天才会发现没有备份可用。
 *
 * 所以判据换成:**执行方每次成功打一个心跳,由应用侧的看门狗判心跳新鲜度**
 * (`opsAlertSpec.backupVerdict` + 调度器里的 `backup-watchdog`)。
 * 好处是**备份怎么跑可以换**(CI 定时 / 主机 cron / 托管方自带),
 * 换执行方不用改看门狗;而漏接执行方会立刻被看门狗喊出来,不是静默。
 *
 * 用 `psql` 而不是 Prisma:`pg_dump` 与 `psql` 来自同一个包,已经是本脚本的前置依赖;
 * 引 Prisma 会让这个脚本从「装个 postgresql-client 就能跑」变成「必须先 npm ci」,
 * 而它最可能的执行环境恰恰是 CI 容器或一台只装了数据库客户端的机器。
 *
 * 心跳写失败**不判备份失败** —— 备份本身已经成了。但要大声提示,
 * 因为看门狗会因此报一条假警,而「假警」比没有警更快让人把通道静音。
 */
function heartbeat(env, name, mb) {
  const payload = JSON.stringify({ at: new Date().toISOString(), name, sizeMb: Number(mb) });
  const sql = `INSERT INTO "SystemState" (key, value, "updatedAt")
               VALUES ('backup:lastOk', $$${payload}$$, now())
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()`;
  try {
    execFileSync('psql', [pgUrl(env.dbUrl), '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql], { stdio: 'pipe' });
    console.log('   ✓ 已记录成功心跳(看门狗据此判断备份有没有停)');
  } catch (e) {
    const err = e.stderr ? e.stderr.toString().trim() : String(e);
    console.error(`\n   ⚠️  备份成功,但心跳没写进去:${err}`);
    console.error('      后果:应用侧看门狗会报「备份已停」的假警。请修好再跑一次。\n');
  }
}

function main() {
  const env = readEnv();

  if (LIST) {
    requireAws();
    console.log(`\n对象存储里的备份(${env.bucket}/${env.prefix}):\n`);
    execFileSync('aws', awsArgs(env, ['ls', `s3://${env.bucket}/${env.prefix}/`]), { stdio: 'inherit' });
    return;
  }

  if (!existsSync(STAGE)) mkdirSync(STAGE, { recursive: true });

  // 文件名带 UTC 时间戳 —— **不用本地时区**:跨时区看备份列表时本地时区会让排序错乱,
  // 而备份的第一用途就是"找到某个时间点之前的那一份"。
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${dbName(env.dbUrl)}-${stamp}.dump`;
  const path = join(STAGE, name);

  // `-Fc` 自定义格式:比纯 SQL 小很多,且恢复时可以只挑某几张表(演练时有用)。
  console.log(`\n① 导出 ${dbName(env.dbUrl)} …`);
  try {
    execFileSync('pg_dump', ['-Fc', '--no-owner', '--no-acl', '-f', path, pgUrl(env.dbUrl)], { stdio: 'pipe' });
  } catch (e) {
    const err = e.stderr ? e.stderr.toString() : String(e);
    fail(`pg_dump 失败:\n${err}\n(没装的话:brew install postgresql@16)`);
  }
  const mb = (statSync(path).size / 1024 / 1024).toFixed(1);
  console.log(`   ✓ ${name}  ${mb} MB`);

  if (LOCAL_ONLY) {
    console.log(`\n⚠️  --local-only:只落在本地 ${STAGE}`);
    console.log('   **这不算异地备份** —— 这台机器坏了备份跟着没。正式跑必须配对象存储。\n');
    return;
  }

  requireAws();
  console.log(`\n② 上传到 s3://${env.bucket}/${env.prefix}/ …`);
  execFileSync('aws', awsArgs(env, ['cp', path, `s3://${env.bucket}/${env.prefix}/${name}`]), { stdio: 'inherit' });

  // 上传成功才删本地。顺序反过来的话,上传失败就两头都没有。
  unlinkSync(path);
  for (const f of readdirSync(STAGE)) {
    if (f.endsWith('.dump')) unlinkSync(join(STAGE, f));  // 清掉上次失败留下的
  }

  console.log(`\n③ 清理旧备份(保留最近 ${KEEP} 份)…`);
  const out = execFileSync('aws', awsArgs(env, ['ls', `s3://${env.bucket}/${env.prefix}/`]), { encoding: 'utf8' });
  const keys = out.split('\n').map((l) => l.trim().split(/\s+/).pop()).filter((k) => k && k.endsWith('.dump')).sort();
  const stale = keys.slice(0, Math.max(0, keys.length - KEEP));
  for (const k of stale) {
    execFileSync('aws', awsArgs(env, ['rm', `s3://${env.bucket}/${env.prefix}/${k}`]), { stdio: 'pipe' });
    console.log(`   删 ${k}`);
  }
  console.log(`   ✓ 现存 ${keys.length - stale.length} 份`);

  heartbeat(env, name, mb);

  console.log('\n✅ 备份完成\n');
  console.log('   ⚠️  **备份没演练过就等于没有** —— 恢复步骤见 docs/operations.md「备份与恢复」。');
  console.log('      第一次配好后请立刻演练一次:恢复到一个临时库,跑一遍 npm test。\n');
}

main();
