// 生成发布说明草稿:`node scripts/release-notes.mjs --from <上一个已发布的提交> [--to HEAD]`
//
// ── 为什么要有这个脚本,而不是每次手写一份 ──────────────────────────────────
// 运维拿到一份发布说明,只会问四件事:**要不要动数据库 · 要不要装依赖 ·
// 要不要改环境变量 · 怎么确认真的发上去了**。这四条答错任何一条都会出事,
// 而它们全都能从 git 差异里**算**出来。
//
// 本仓库已经栽过「手抄的数字必然漂」(docFacts 那一轮:文档里声称的任务数
// 与注册表真值对不上,而同一行还写着「别在文档里手写」)。所以这里的分工是:
// **机械事实由脚本算,业务说明由人写** —— 脚本把人写的部分留成 TODO,
// 没填的话草稿里那几个字会一直挂在那,比忘了写更显眼。
//
// ── 为什么不覆盖已存在的文件 ────────────────────────────────────────────────
// 发布说明是**某一次发布的历史记录**,定稿即冻结(与 PRD 同一条纪律)。
// 重跑会把人写的业务说明冲掉,所以撞名直接退出;真要重来加 --force。
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyEnvAdditions } from './release-notes-env.mjs';
import { silentFailureSection, findOneTimeOpsActions, prodOkScriptsFrom } from './release-notes-ops.mjs';
import { rollbackSection } from './release-notes-rollback.mjs';
import { repoShape, revPath, toProjectPaths } from './repo-shape.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'docs', 'releases');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const FORCE = process.argv.includes('--force');

function git(cmd) {
  return execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8' }).trim();
}
function gitLines(cmd) {
  const out = git(cmd);
  return out ? out.split('\n').filter(Boolean) : [];
}

const from = arg('from', null);
const to = arg('to', 'HEAD');
if (!from) {
  console.error('用法:node scripts/release-notes.mjs --from <上一个已发布的提交> [--to HEAD]');
  console.error('「上一个已发布的提交」= 演示/生产服务器现在跑的那个版本,不是随便一个 tag。');
  process.exit(2);
}

// ── 机械事实 ────────────────────────────────────────────────────────────────
const fromSha = git(`rev-parse --short ${from}`);
const toSha = git(`rev-parse --short ${to}`);
const range = `${from}..${to}`;

// ── 仓库形状(2026-12-19 T00d,L-213 / L-215 / L-217 同一个病)────────────────────────────────
// ⚠️ **原来的取法在「项目在 git 子目录」的仓库里是错的,别改回去。** `diff --name-only` 出的是**相对 git 根**的路径
// (`betting/prisma/schema.prisma`),下面所有判定按**项目根**比 →「动数据库」永远认不出 schema 改动;
// `git show <rev>:package.json` / `:.env.example` / `:<路径>` 的对象名同样相对 git 根,少前缀就取不到 →
// 「装依赖」永远是「是」、改了值的旧键也被当成新增必填(临时仓实测,改前子目录形状三栏全错,项目在根的对照仓全对)。
// 现在:`--name-only` 的输出用 `toProjectPaths` 去前缀(项目之外的路径丢掉),`<rev>:<路径>` 用 `revPath` 补前缀。
// pathspec(`-- .env.example` 等)本来就按 cwd(= ROOT)解析,不用动。项目在 git 根时前缀为空串,判定与原来相同。
// `core.quotepath=false`:非 ASCII 文件名(战役任务卡全是中文名)默认被 git 加引号输出成 `"betting/docs/\345…"`,
// 开头是引号、去前缀时会被当成项目之外的路径丢掉 → §6 的文件数少算(本仓库实跑 1c44b47..73fd175:10 个算成 9 个)。
const PREFIX = repoShape(ROOT).prefix;

const commits = gitLines(`log --oneline --no-merges ${range}`);
const files = toProjectPaths(PREFIX, gitLines(`-c core.quotepath=false diff --name-only ${range}`));
const added = toProjectPaths(PREFIX, gitLines(`-c core.quotepath=false diff --name-only --diff-filter=A ${range}`));

// 数据库:schema 与迁移目录任一有改动,运维就必须做一步动作。
const schemaFiles = files.filter((f) => f.startsWith('prisma/'));
// 迁移文件:**只认 `prisma/migrations/` 下的**。第一版写的是「文件名含 migration」,
// 于是 `scripts/tz-migration-parity.ts`(一个对拍脚本)被算成迁移文件,发布说明里
// 「动数据库」那栏会把它列出来 —— 而本仓库用的是 db push 模型,压根没有 migrations 目录。
// 误报的代价不是多看一眼,是**运维开始忽略这一栏**(与「装依赖」那条同一判据)。
const migrationFiles = files.filter((f) => f.startsWith('prisma/migrations/'));
const dbTouched = schemaFiles.length > 0 || migrationFiles.length > 0;
// **只有结构真的可能变时**,才让运维去 db job 日志里看 `prisma db push` 的最后一行(见 §3 那一段)。
// `dbTouched` 认的是整个 `prisma/`,连 `prisma/seed.ts` 都算 —— 而改种子不改表结构,那一步
// 必然落在「already in sync」。按 dbTouched 出那段提醒的话,运维每次都会撞上一次误报,下一次就不翻了;
// 那正是本文件已经写过两遍的判据(误报的代价是**这一栏从此被忽略**)。
const ddlLikely = files.includes('prisma/schema.prisma') || migrationFiles.length > 0;
// §5 退回:「保留 schema」那一步与 CI 逃生口 `[skip-ci-checks]` 只在 schema 本身变了时才出。
// 不用 dbTouched(只改 seed.ts 也算 → 白带逃生口)也不用 ddlLikely(只动迁移目录时 schema 仍是同一份,
// 退回后的树与上一版一致,本来就过得了测试闸)。理由见 release-notes-rollback.mjs 文件头。
const schemaChanged = files.includes('prisma/schema.prisma');

// 依赖:改了才需要重装。
//
// **判据不能是「package.json 变了」** —— 改一条 npm 脚本也会命中,于是每次发布都写着
// 「必须 npm ci」。误报的代价不是多跑一次(那只是慢),是**运维会开始忽略这一栏**,
// 等到真需要装依赖的那次也照样跳过。所以精确比对两个版本的依赖对象本身。
function depsOf(rev) {
  try {
    const j = JSON.parse(execSync(`git show ${revPath(rev, PREFIX, 'package.json')}`, { cwd: ROOT, encoding: 'utf8' }));
    return JSON.stringify({ d: j.dependencies ?? {}, dd: j.devDependencies ?? {} });
  } catch {
    return null; // 取不到就当变了(宁可让运维多跑一次 npm ci,也不漏报)
  }
}
const lockTouched = files.includes('package-lock.json');
const depsBefore = depsOf(from);
const depsAfter = depsOf(to);
const depsTouched = lockTouched || depsBefore === null || depsAfter === null || depsBefore !== depsAfter;

// 环境变量:只认 .env.example 的**新增行**。漏配的形态一律是静默失效,
// 所以这一条即使为空也要在文档里明写「无」,而不是省略掉。
//
// **只认非注释行也是漏的**(2026-08-26 实撞):一次发布新增 46 行全是注释掉的
// 可选项(DB_POOL_SIZE / BACKUP_S3_* / OPS_ALERT_*),旧判定写成「无新增变量」——
// 运维从此不知道这些可配项存在。所以分两档:顶格 `KEY=` 是**必填**(推之前先设好),
// `# KEY=` 是**可选**(不配也能跑,但要如实说明)。口径与基线比对(键在 from 版本
// 已存在就不算新增),抽在 release-notes-env.mjs(纯函数),由
// test/deployPipeline.test.ts 喂真实 diff 形状验证。
const envDiff = gitLines(`diff ${range} -- .env.example`);
const envBaseline = (() => {
  try {
    return execSync(`git show ${revPath(from, PREFIX, '.env.example')}`, { cwd: ROOT, encoding: 'utf8' });
  } catch {
    return ''; // 文件在 from 时还不存在:全部键都算新增(宁可多提醒)
  }
})();
const envAddedLines = envDiff
  .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
  .map((l) => l.slice(1));
const { required: newEnvKeys, optional: newOptionalEnvKeys } = classifyEnvAdditions(
  envBaseline,
  envAddedLines,
);

// **只扫 `.env.example` 是漏的**:非密钥变量的真正落点是 `fly.toml` 的 `[env]` 段。
// 2026-08-17 实撞:那次发布的全部内容就是把 `APP_URL` 从 https 改成 http(不改的话
// 明文站点上会话 Cookie 被浏览器丢弃、玩家登不上),而生成的说明里
// 「改环境变量」赫然写着「否 · 无新增变量,不用动」—— 与本次发布的实际内容正好相反。
// 判据靠大小写区分:`[env]` 里的变量名恒为全大写,fly.toml 其余键(app / internal_port /
// force_https …)恒为小写,故不会误伤。
const flyEnvKeys = gitLines(`diff ${range} -- fly.toml`)
  .filter((l) => /^\+\s+[A-Z][A-Z0-9_]*\s*=/.test(l))
  .map((l) => l.replace(/^\+\s*/, '').split('=')[0].trim());

// npm 脚本变化 = 可能新增了「人必须记得跑的一步」(交接文档那条纪律的同一判据)。
const scriptsDiff = gitLines(`diff ${range} -- package.json`)
  .filter((l) => /^\+\s*"[a-z:-]+"\s*:/.test(l))
  .map((l) => l.trim().replace(/^\+\s*/, ''));

// 新增接口 —— 发布后拿它当**版本身份证**:旧版本必然 404。
// 这比「站点能打开」强得多(端口上有人应答 ≠ 应答的是你)。
//
// **排序把公开接口放前面**:运维手上不一定有后台账号,而 `/api/admin/*`
// 未登录时返回 401/403 —— 那个码同样能证明路由存在,但它和「配置错了」长得像,
// 现场会多一轮猜。公开接口的 200/400 没有这种歧义。
const isAdminRoute = (p) => /^\/api\/(admin|platform|internal)\//.test(p);
const newRoutes = added
  .filter((f) => /^src\/app\/api\/.+\/route\.ts$/.test(f))
  .map((f) => '/' + f.replace(/^src\/app\//, '').replace(/\/route\.ts$/, ''))
  .sort((a, b) => Number(isAdminRoute(a)) - Number(isAdminRoute(b)));

// 常驻进程 / 定时任务相关文件,变了要提醒运维重启对应进程(它们不在 deploy.mjs 管辖内)。
const workerTouched = files.filter((f) => /^scripts\/(worker|report-worker|payout-signer)\.mjs$/.test(f));

// 一次性运维动作:`scripts/` 下新增的脚本里,**被交接文档 §3「漏了会静默失效」点了名、
// 且登记在 `scripts/dbScriptScopes.ts` 生产档**的那些(§3 里也住着开发机的提交钩子)。
//
// 上面四条的答案全都是「你不用做任何事」—— Fly 那条链把它们都自动化了。于是这份文书里
// 原本没有一处会让运维真的动手,而每隔一阵就会新增一个「必须有人跑一次」的脚本
// (存量物化 / 唯一索引回填 / 退役清理),它们一个字都不会出现在这里。
// 判据(两个条件都要,以及为什么不能只要一个)见 release-notes-ops.mjs 的文件头。
const HANDOVER_PATH = 'docs/handover-deployment.md';
function fileAt(rev, path) {
  try {
    // stderr 吞掉:文件在该版本不存在时 git 会打一行 fatal,而**那不是错误** ——
    // 结论由下面的 section-missing 一档明写在文书里,不靠这行红字传达。
    return execSync(`git show ${revPath(rev, PREFIX, path)}`, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    // 该版本里还没有这个文件(或路径改名了)。回退读工作区**是错的** ——
    // 那会拿今天的文档去判一段历史差异。宁可判不出来并**说出来**(见下面的 section-missing)。
    return '';
  }
}
const REGISTRY_PATH = 'scripts/dbScriptScopes.ts';
const { status: opsStatus, actions: opsActions } = findOneTimeOpsActions(
  added,
  silentFailureSection(fileAt(to, HANDOVER_PATH)),
  JSON.parse(fileAt(to, 'package.json') || '{}').scripts ?? {},
  prodOkScriptsFrom(fileAt(to, REGISTRY_PATH)),
);
// 判不了的两种原因要分开说 —— 运维拿这句话去找的东西不一样。
const opsUnknownWhy = opsStatus === 'section-missing'
  ? `在 \`${HANDOVER_PATH}\` 里找不到「§3 漏了会静默失效」那一节(标题改了?或该版本还没有这份文档)`
  : `在 \`${REGISTRY_PATH}\` 里取不到 \`PROD_OK_DB_SCRIPTS\`(改名了?或该版本还没有这张登记表),分不出哪些是生产脚本、哪些是开发机钩子`;

const area = (re) => files.filter((f) => re.test(f)).length;
const counts = {
  玩家端: area(/^src\/app\/(?!admin|platform|api)/) + area(/^src\/components\//),
  后台: area(/^src\/app\/(admin|platform)\//),
  接口: area(/^src\/app\/api\//),
  业务逻辑: area(/^src\/lib\//),
  测试: area(/^test\//),
  文档: area(/^docs\//),
};

const yn = (b) => (b ? '**是**' : '否');
const list = (xs, empty) => (xs.length ? xs.map((x) => `\`${x}\``).join(' · ') : empty);

const today = git(`log -1 --format=%cd --date=format:%Y-%m-%d ${to}`);
const outPath = join(OUT_DIR, `${today}-${toSha}.md`);
if (existsSync(outPath) && !FORCE) {
  console.error(`已存在:${outPath}`);
  console.error('发布说明定稿即冻结,重跑会冲掉人写的业务说明。确实要重来请加 --force。');
  process.exit(3);
}

const md = `# 发布说明 · ${today}(${fromSha} → ${toSha})

> **给运维**:照 §3 从上往下执行即可。§1 的五个「要不要」是从代码差异算出来的,不是人写的。
> 本文件**定稿即冻结**,不随后续版本更新。

## 1. 这次要不要做额外动作

**正式发布路径 = 推 master → Gitea Actions 自动部署到 Fly(app \`wcc\`)。**
下面五条是从代码差异算出来的,不是人写的。
**前四条的答案通常都是「你不用做任何事」;第五条不是 —— 它是这份说明里唯一可能要你动手的地方。**

| 项 | 本次 | 你要做什么 |
|---|---|---|
| **动数据库** | ${yn(dbTouched)} | ${dbTouched ? `改了 ${list([...schemaFiles, ...migrationFiles], '')} —— **自动跑,你不用做任何事**。发布流水线第一步就是对齐数据库,过了才发代码。它**不带** \`--accept-data-loss\`:凡是要删列/删表/改类型就直接报错中止、并**连代码一起不发**,所以自动放行的只有「加列/加表」这类对旧代码无害的改动` : '\`prisma/\` 无改动'} |
| 装依赖 | ${yn(depsTouched)} | ${depsTouched ? '依赖有变,但 **Docker 每次重建镜像时自动装**,你不用做任何事(只是这次构建慢一些)' : '依赖未变,构建会命中缓存'} |
| **改环境变量** | ${yn(newEnvKeys.length > 0 || flyEnvKeys.length > 0)} | ${[
  newEnvKeys.length
    ? `**新增必填,推之前先设好**:${list(newEnvKeys, '')}。Fly 上用 \`fly secrets set KEY=值\`(密钥类)或改 \`fly.toml\` 的 \`[env]\`(非密钥)—— **不是改服务器上的 .env**`
    : '',
  flyEnvKeys.length
    ? `改了 \`fly.toml\` 的 \`[env]\`:${list(flyEnvKeys, '')} —— **随代码一起发,你不用手动设**,部署完成即生效`
    : '',
  newOptionalEnvKeys.length
    ? `新增**可选项** ${newOptionalEnvKeys.length} 个(${list(newOptionalEnvKeys, '')}),**不配也能跑** —— 要启用就照 \`.env.example\` 里的注释配`
    : '',
].filter(Boolean).join(';') || '\`.env.example\` 无新增变量、\`fly.toml\` 的 \`[env]\` 也没动,不用动 \`fly secrets\`'} |
| 重启常驻进程 | ${yn(workerTouched.length > 0)} | ${workerTouched.length ? `改了 ${list(workerTouched, '')} —— Fly 部署会**自动重建** web 与 worker 两组机器,不用手动重启` : 'Fly 部署本来就会重建 web 与 worker 两组机器,无需额外动作'} |
| **一次性运维动作** | ${opsStatus !== 'ok' ? '**判不了**' : yn(opsActions.length > 0)} | ${opsStatus !== 'ok'
    ? `⚠️ **这一栏本次没有结论** —— ${opsUnknownWhy}。**请人工过一遍 \`${HANDOVER_PATH}\` §3 再发**,别当成「没有」`
    : opsActions.length
      ? `**是,而且只有你能做** —— 本次新增 ${opsActions.length} 个「必须有人跑一次」的脚本(${list(opsActions.map((a) => a.file), '')}),照 §3 那一段做`
      : '本次新增的 \`scripts/\` 脚本里,没有一个既被交接文档 §3「漏了会静默失效」点名、又是会连生产库的运维脚本,不用额外跑什么'} |

${scriptsDiff.length ? `> ⚠️ **npm 脚本有变化**,看一眼是不是引入了「人必须记得跑的一步」:\n> ${scriptsDiff.map((x) => '`' + x + '`').join(' · ')}\n` : ''}
## 2. 这次改了什么(业务语言)

<!-- TODO:用运维/产品看得懂的话写 2–5 条。写「玩家/运营现在会看到什么不同」,不要写文件名。 -->

## 3. 发布步骤

${opsStatus !== 'ok'
    ? '> ⚠️ **发布前先人工过一遍 `' + HANDOVER_PATH + '` 的「漏了会静默失效」那一节** —— ' + opsUnknownWhy + ',所以「一次性运维动作」那一栏**本次是判不了,不是没有**。\n\n'
    : opsActions.length
      ? [
          '> ⚠️ **本次有 ' + opsActions.length + ' 件事只有人能做 —— 这是整份说明里唯一要你动手的地方。**',
          '>',
          '> | 新增的脚本 | 照交接文档哪一节做 |',
          '> |---|---|',
          ...opsActions.map((a) => `> | \`${a.file}\` | \`${HANDOVER_PATH}\` §3 →「${a.heading}」|`),
          '>',
          '> **怎么做**:打开 \`' + HANDOVER_PATH + '\`,把上表右边那句标题原样搜一下,照那一节里的命令与顺序执行。',
          '> 这里**刻意不抄命令** —— 抄一份必漂(本仓库栽过),而且这类脚本多数分 dry-run 与 \`--apply\` 两档,抄错一档就是直接写生产库。',
          '>',
          '> ⚠️ **顺序不一定是「发完再跑」。** 有的必须排在部署**之前**(小节标题里往往就写着「切换之前」),',
          '> 反了的形态一律是**账目全对、页面正常、钱不发**。§2 要写明这次该在什么时候跑。',
          '',
          '- [ ] 上表逐条已执行(或已确认本实例不需要):`________`  <!-- 发布后回填,写清跑了哪几条、什么时候跑的 -->',
          '',
        ].join('\n')
      : ''}${dbTouched ? '> 本次动了数据库 —— **仍然只推代码就行**,流水线会先对齐库再发代码。\n\n' : ''}
\`\`\`bash
git push origin master
\`\`\`

推上去就会自动触发 **Deploy to Fly**。到 **Gitea → Actions** 看那次运行:绿了就是发布完成;
红了看日志 —— 构建失败时**线上仍是旧版本**,不会出现半死不活的状态。
${ddlLikely ? `
> ⚠️ **本次改了表结构,请多做一步:展开 \`db\` 这个 job 里 \`prisma db push\` 那一步,
> 看它输出的最后一行是下面哪一句** —— **不要只看绿灯,空操作也是绿的**:
>
> | 日志最后一行 | 含义 |
> |---|---|
> | \`🚀  Your database is now in sync with your Prisma schema. Done in NNNms\` | ✅ **它真的改了库**,这次发布正常 |
> | \`The database is already in sync with the Prisma schema.\` | ⚠️ **它什么都没干** —— 库没跟着这次代码走 |
>
> ⚠️ **\`prisma db push\` 不打印 SQL** —— 日志里不会出现 \`CREATE TABLE\` / \`ALTER TABLE\`,
> **别去找,找不到的**(2026-08-27 在测试库实测两种情形确认;在此之前这份模板一直让人去找 SQL,
> 那是一条**不可能完成**的检查项 —— 运维翻开日志什么也没有,下一次就不会再翻了)。
>
> 落在第二行 = 代码已经发出去了、库还是旧的,正是「新代码去查还不存在的列」的形态(表现是页面 500)。

**看完就在这里勾掉并把那一行原样抄下来**(不留痕的话,下一个人无从判断这条路验没验过 ——
2026-08-16 那次就是这样:库确实建出来了,而「日志里到底写了什么」事后再也查不回来):

- [ ] 已展开 \`db\` job 日志,\`prisma db push\` 的最后一行是:\`________\`  <!-- 发布后回填,原样抄 -->
` : ''}
## 4. 怎么确认真的发上去了

**别只看站点能不能打开** —— 端口上有人应答不等于应答的是新版本。**问它版本号:**

\`\`\`bash
git fetch origin && git rev-parse --short origin/master   # ① 远端 master 是哪个提交
curl -s https://wcc.fly.dev/api/health                    # ② 线上跑的是哪个提交
\`\`\`

**两个值相同 = 发布成功。** 这里刻意不写死提交号:发布说明本身就在这次提交里,
**一个提交不可能包含自己的哈希**,写死的必然比实际旧一位,会被误判成「发布失败」。

| ② 返回的 commit | 说明 |
|---|---|
| 与 ① 相同 | ✅ 发布成功 |
| 比 ① 旧 | Actions 没跑成功或还在跑 —— 去 Actions 看那次运行 |
| \`unknown\` | 构建时没拿到提交号(CI 的 \`--build-arg APP_VERSION\` 掉了) |

参考:本次代码范围 \`${fromSha}\` → \`${toSha}\`(发布说明提交在这之后,所以 ① 会新一位,属正常)。

## 5. 出问题怎么退回

${rollbackSection({ fromSha, toSha, schemaChanged })}

## 6. 本次改动清单(自动生成,供排查用)

- 提交 ${commits.length} 个 · 文件 ${files.length} 个
- 分布:${Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(' · ') || '(无)'}

<details><summary>逐条提交</summary>

${commits.map((c) => `- ${c}`).join('\n')}

</details>
`;

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(outPath, md, 'utf8');
console.log(`已生成:${outPath.replace(ROOT + '/', '')}`);
console.log(`范围 ${fromSha} → ${toSha}(${commits.length} 个提交 / ${files.length} 个文件)`);
if (md.includes('TODO:')) console.log('⚠️ §2「这次改了什么」还是 TODO —— 发出去之前必须用业务语言补上。');
