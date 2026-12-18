import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, execSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { classifyEnvAdditions } from '../scripts/release-notes-env.mjs';
import { rollbackSection, SKIP_CI_TOKEN } from '../scripts/release-notes-rollback.mjs';

// 发布流水线的结构守卫(2026-08-15,把数据库并进自动部署时装的)。
//
// ── 为什么这几条必须是会红的东西 ────────────────────────────────────────────
// 这条流水线上的每一处退化都是**静默**的:
//   · 顺序反了(先发代码后对齐库)→ 新代码上线后查不存在的列,只有玩家撞到才知道;
//   · `needs` 掉了 → 数据库那步红着,代码照发,库与代码不一致;
//   · 加了 `--accept-data-loss` → 从此每次推送都有权删生产数据,而且删得静悄悄;
//   · `cancel-in-progress: true` → 连推两次会掐断正在跑的 DDL。
// 四条里没有一条会让构建变红、让站点报错,所以只能由这里替人记住(纪律 ②)。
const WF_DIR = fileURLToPath(new URL('../.gitea/workflows/', import.meta.url));
const deployWf = readFileSync(join(WF_DIR, 'deploy.yml'), 'utf8');

/** 取 yaml 里某个 job 的整段(下一个同缩进 job 开始处结束)。找不到直接失败,不返回空串(纪律 ②ᵃ)。 */
function jobBlock(src: string, name: string): string {
  const start = src.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `deploy.yml 里没有名为 ${name} 的 job —— 守卫在空转`);
  const rest = src.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9_-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

test('**测试闸要排在数据库之前** —— 闸在 db 之后 = 测试红了而生产库已经改完', () => {
  // 2026-08-26 装。`db push` 改的是生产库真实结构:闸放在它后面的话,
  // 「测试红了」时库已经变了,留下「库变了、代码没发」的分叉 —— 而这条流水线
  // 其余部分的设计前提正是「库与代码同进退」。
  const checksAt = deployWf.indexOf('\n  checks:\n');
  const dbAt = deployWf.indexOf('\n  db:\n');
  assert.ok(checksAt >= 0, '没有 checks job —— 测试闸没了,CI 又变回"测试红了照发"');
  assert.ok(dbAt >= 0, '没有 db job,守卫在空转');
  assert.ok(checksAt < dbAt, 'checks 要写在 db 前面');

  const db = jobBlock(deployWf, 'db');
  // 2026-08-31:闸从一道变两道(checks + e2e),写法从 `needs: checks` 变成数组。
  // 判据钉「checks 在 db 的依赖里」,不钉具体写法 —— 否则加第三道闸时又会假红。
  assert.match(db, /needs:.*\bchecks\b/, 'db 的依赖里没有 checks —— 闸变成了摆设,红着也照跑 db push');
});

test('**发布闸真的在跑类型检查** —— job 在而不跑东西,等于没有闸', () => {
  // 2026-09-24 PO 定:发布流水线不跑单测 / E2E(发布太慢),这两样改在本地合入前跑(ADR-54)。
  const checks = jobBlock(deployWf, 'checks');
  assert.match(checks, /run: npm run typecheck/, 'checks 没跑类型检查');
  // 两步的类型都来自生成的 client;不生成会红在「找不到 @prisma/client」上,
  // 那是环境问题却会被读成代码坏了。
  assert.match(checks, /run: npx prisma generate/, 'checks 没生成 Prisma 客户端');
});

test('**数据库要排在发代码之前** —— 反了的话新代码会去查还不存在的列', () => {
  const dbAt = deployWf.indexOf('\n  db:\n');
  const deployAt = deployWf.indexOf('\n  deploy:\n');
  assert.ok(dbAt >= 0, '没有 db job —— 数据库又变回手动的了,而发布说明还写着「自动」');
  assert.ok(deployAt >= 0, '没有 deploy job,守卫在空转');
  assert.ok(dbAt < deployAt, 'db 要写在 deploy 前面');

  const db = jobBlock(deployWf, 'db');
  assert.match(db, /prisma@[\d.]+ db push/, 'db job 没有真的在跑 db push');
});

test('**deploy 必须 needs: db** —— 少了它,数据库红着代码照发', () => {
  // 这是「库与代码不一致」唯一的闸。job 之间没有 needs 时是并行跑的,
  // 而并行 = 代码可能先于结构上线,正好是要避免的那个方向。
  const deploy = jobBlock(deployWf, 'deploy');
  assert.match(deploy, /needs:\s*db\b/, 'deploy job 没有 needs: db');
});

test('**任何 workflow 都不许出现 `--accept-data-loss`** —— 这是整条链唯一的安全边界', () => {
  // 勘误(2026-08-26 实测):不带它时 prisma 挡的是**数据丢失**,不是结构变更 ——
  // 删**有数据**的列会报错中止(实测 67 行非空 → 退出码 1、列保留);
  // 删**空列**会静默放行(退出码 0、列被真删)。所以这道闸守的是业务数据,
  // 加上那个参数才是"连有数据的列也随便删",那是绝对不许的。
  // 加上它,等于给「每一次 push」发了一张删生产数据的许可证,而且没有二次确认。
  const files = readdirSync(WF_DIR).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
  assert.ok(files.length >= 2, `只扫到 ${files.length} 个 workflow 文件 —— 扫描面塌了`);
  for (const f of files) {
    const src = readFileSync(join(WF_DIR, f), 'utf8');
    // 注释里要能解释「为什么不许加」,所以只判非注释行(纪律 ②ʸ)。
    const code = src.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    assert.ok(!code.includes('--accept-data-loss'), `${f} 里出现了 --accept-data-loss`);
  }
});

test('**workflow 里 `npm run X` 的每个 X 都必须真的存在** —— 脚本改名的话入口静默失效', () => {
  // 2026-08-31 装。手动入口("回填 · 玩家编号"那两个)在 Actions 页面上一直点得到,
  // 而它跑的那条 npm script 一旦被改名,job 会红在「Missing script」上 ——
  // 那时运维只知道"点了没用",不知道该改什么。改名的人也不会想到来看 workflow。
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const scripts: Set<string> = new Set(Object.keys(pkg.scripts ?? {}));
  assert.ok(scripts.size >= 10, `package.json 只解析出 ${scripts.size} 个脚本 —— 守卫在空转`);

  const files = readdirSync(WF_DIR).filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));
  let seen = 0;
  for (const f of files) {
    const src = readFileSync(join(WF_DIR, f), 'utf8');
    for (const line of src.split('\n')) {
      if (line.trim().startsWith('#')) continue; // 注释里会举例说明(纪律 ②ʸ)
      const m = /run:\s*npm run ([a-z0-9:_-]+)/i.exec(line);
      if (!m) continue;
      seen++;
      assert.ok(scripts.has(m[1]), `${f} 跑 \`npm run ${m[1]}\`,而 package.json 里没有这个脚本`);
    }
  }
  // typecheck + 两条回填入口 = 3(2026-09-24 发布闸不再跑 test:rewards)。
  assert.ok(seen >= 3, `只扫到 ${seen} 处 \`npm run\` —— 扫描面塌了`);
});

test('**两条一次性回填的手动入口必须还在** —— 交接文档教运维去 Actions 点它们', () => {
  // 这两条要连生产库,而连接串只存在 runner 的 secrets 里。2026-08-31 之前只能本地跑,
  // 实操连撞三种形态都没跑成(见 backfill-playerno.yml 头注释)。文档现在写着"去点这个按钮",
  // 按钮没了的话文档就变成谎话 —— 而这件事不会让任何构建变红(纪律 ②ᵇ)。
  // **逐个入口各钉一条**,不合并成「至少有一个回填 workflow」:合并的话删掉其中一个照样绿(纪律 ②⁷)。
  for (const [file, script] of [
    ['backfill-playerno.yml', 'playerno:backfill'],
    ['backfill-paypwd.yml', 'paypwd:require-backfill'],
  ] as const) {
    const path = join(WF_DIR, file);
    assert.ok(existsSync(path), `手动入口 ${file} 不见了 —— 交接文档还教运维去 Actions 点它`);
    const src = readFileSync(path, 'utf8');
    assert.match(src, /workflow_dispatch/, `${file} 不能手动触发了,Actions 页面上点不到`);
    assert.ok(src.includes(`npm run ${script}`), `${file} 没在跑 \`npm run ${script}\``);
    // 它在写生产库,取消一次留下的是"补了一半"。
    assert.match(src, /cancel-in-progress:\s*false/, `${file} 没有显式 cancel-in-progress: false`);
  }
});

test('**部署流水线不许 cancel-in-progress** —— 会掐断正在执行的 DDL', () => {
  // 取消 flyctl deploy 是安全的(构建成功才切流量);取消 prisma db push 不是。
  // 两者现在同属一个 workflow,所以整体只能按更危险的那个来。
  assert.match(deployWf, /concurrency:/, '没有 concurrency 段,守卫在空转');
  assert.match(deployWf, /cancel-in-progress:\s*false/, 'cancel-in-progress 必须显式为 false');
});

test('**动了 prisma/ 的发布说明必须自带「去看 db job 日志有没有 DDL」这一步**', () => {
  // 2026-08-15 登记「CI 的数据库步骤 = 空跑过」时,这一步是写在**规则文件**里的
  // 「下次动 prisma/ 那一批必须做的三件事」。下次(2026-08-16 的 9631543,新增
  // TenantCategoryOverride)真的来了 —— 那句提醒是**手写**进那一份发布说明的 §2 的,
  // 而生成器里没有,所以它只对那一次有效;更要命的是没有留痕,事后再也查不回来
  // 日志里到底有没有 DDL(结果侧可以补证:表确实在生产库里)。
  //
  // 靠记忆执行不住 —— 所以这一步现在由生成器**按 ddlLikely 自动吐出来**,由本条钉住。
  const gen = readFileSync(new URL('../scripts/release-notes.mjs', import.meta.url), 'utf8');
  const code = gen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /dbTouched/, '没扫到 dbTouched —— 守卫在空转');
  // ① 门要开在「结构真的可能变」上,不是整个 `prisma/` —— 改 seed.ts 也去翻日志的话
  //    什么都找不到,翻两次之后这一栏就没人看了(与「装依赖」误报同一判据)。
  assert.match(code, /const ddlLikely = files\.includes\('prisma\/schema\.prisma'\)/,
    'ddlLikely 没了 —— DDL 提醒又按整个 prisma/ 出,改种子也会触发');
  assert.match(code, /\$\{ddlLikely \?/, 'DDL 提醒那段没有挂在 ddlLikely 上');
  // ② 要教人去看日志,不是只看绿灯(空操作也是绿的);
  assert.match(code, /不要只看绿灯/, '发布说明模板里没有「不要只看绿灯」那条提醒');
  // ③ **判据是 `prisma db push` 的真实输出,不是 SQL**(2026-08-27 改)。
  //    上一版这里钉的是 `/CREATE TABLE/` —— 而 db push **默认一行 SQL 都不打印**
  //    (当日在 betting_test 上实测两种情形确认:干活了是「🚀 Your database is now
  //    in sync…」,没干活是「The database is already in sync…」,两种情形 SQL 命中数都是 0)。
  //    于是这条守卫在**保证模板教人去找一个永远找不到的东西**:运维翻开日志什么也没有,
  //    翻两次之后这一栏就没人看了 —— 与「装依赖」误报同一判据,只是这一次的误报是**必然**发生。
  //    钉法改成「两句原文都在」:少任何一句,运维就没法把「绿且干了活」和「绿但空转」分开,
  //    而那正是这一整段存在的唯一理由。
  assert.match(code, /now in sync with your Prisma schema/,
    '模板没写「它真的改了库」那一句的原文 —— 运维认不出成功态');
  assert.match(code, /already in sync with the Prisma schema/,
    '模板没写「它什么都没干」那一句的原文 —— 空操作会被当成发布正常');
  // ③ 还要留痕 —— 没有回填栏的话,下一次同样查不回来「验没验过」。
  assert.match(code, /发布后回填/, '模板没有给「看完了」留一个回填的地方');
});

test('**发布说明模板不许再教运维手动去点 DB Push**', () => {
  // 纪律「删一个机制,要 grep 它在运营文案里的名字」的同一形态:
  // 数据库已经自动了,而模板里那句「推之前先去 Actions 点 Run」会让运维
  // 每次都去点一次多余的手动流程 —— 更糟的是,他会以为不点就不会跑。
  const gen = readFileSync(new URL('../scripts/release-notes.mjs', import.meta.url), 'utf8');
  const code = gen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /动数据库/, '没扫到「动数据库」那一行 —— 守卫在空转');
  assert.ok(!/DB Push \(betting · 手动\)」点 Run/.test(code), '模板里还写着让运维手动点 DB Push');
});

test('**「改环境变量」那一条必须也看 `fly.toml` 的 `[env]`** —— 只扫 .env.example 会把改配置的那次发布说成「没动环境变量」', () => {
  // 2026-08-17 实撞:那次发布的全部内容就是把 `APP_URL` 从 https 改成 http
  // (不改的话明文站点上会话 Cookie 被浏览器丢弃、玩家登不上),而生成的说明里
  // 「改环境变量」写着「否 · 无新增变量,不用动」—— 与本次发布的实际内容正好相反。
  // 四条机械事实里,答错任何一条都会出事,而这一条错在**方向**上:说的比实际少。
  const gen = readFileSync(new URL('../scripts/release-notes.mjs', import.meta.url), 'utf8');
  const code = gen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /改环境变量/, '没扫到「改环境变量」那一行 —— 守卫在空转');
  assert.match(code, /diff \$\{range\} -- fly\.toml/, '没有对 fly.toml 取差异,`[env]` 的改动会被漏掉');
  // 判定必须真的进到那一行的输出里 —— 只是算出来放着不用,与没算等价。
  assert.match(code, /改环境变量\*\*\s*\|\s*\$\{yn\([^)]*flyEnvKeys/, '算了 flyEnvKeys 却没接进「改环境变量」的判定');
});

// ── 「改环境变量」的判定口径(2026-08-26 实撞后抽成纯函数)────────────────────
// 那次发布(01e2582..6900d88)给 .env.example 新增 46 行,全是注释掉的可选项
// (DB_POOL_SIZE / BACKUP_S3_* / OPS_ALERT_*),旧判定只认顶格 `KEY=`,说明里
// 写成「无新增变量」—— 说的比实际少,运维从此不知道这些可配项存在。
// 口径在 scripts/release-notes-env.mjs(纯函数),这里喂真实 diff 形状验证
// (纪律 ②ˣ:grep 源码只能证明正则还在,证明不了它认的是什么)。

test('**新增必填变量必须检出为「是」** —— 含「从可选提成必填」这一档,漏配的形态是静默失效', () => {
  const baseline = [
    '# ---- Core(必填)----',
    'DATABASE_URL="postgresql://betting:betting@localhost:5432/betting?schema=public"',
    '# 消息格式:slack / discord / feishu / json(默认)。',
    '# OPS_ALERT_WEBHOOK="https://open.feishu.cn/open-apis/bot/v2/hook/xxxx"',
  ].join('\n');
  const { required, optional } = classifyEnvAdditions(baseline, [
    'PAYOUT_SIGNER_KEY=""', // 全新的顶格键 → 必填
    'OPS_ALERT_WEBHOOK=""', // 基线里只有注释版,这次顶格出现 = 从可选提成必填 → 必填
    'DATABASE_URL="postgresql://betting:betting@db:5432/betting?schema=public"', // 已有必填键改示例值 → 不算新增
    '# 出款签名私钥,生产必填。',
  ]);
  assert.deepEqual(required, ['PAYOUT_SIGNER_KEY', 'OPS_ALERT_WEBHOOK']);
  assert.deepEqual(optional, []);

  // 接线(纪律 ②⁗):必填检出后必须真的落进「本次」那一格的 yn 判定,
  // 且文案说的是「推之前先设好」而不是只报个名字。
  const gen = readFileSync(new URL('../scripts/release-notes.mjs', import.meta.url), 'utf8');
  const code = gen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /classifyEnvAdditions/, 'release-notes.mjs 没在用纯模块的判定 —— 口径又回到脚本里各写一份');
  assert.match(code, /改环境变量\*\*\s*\|\s*\$\{yn\([^)]*newEnvKeys/, '必填检出没接进「改环境变量」的 yn 判定');
  assert.match(code, /新增必填,推之前先设好/, '必填那档的文案没了 —— 运维不知道要先设再推');
});

test('**只新增注释掉的可选项 → 如实说明「不配也能跑」,不许写「无新增」**(2026-08-26 的真实 diff 形状)', () => {
  // 基线取自 01e2582 的 .env.example 相关段:BACKUP_S3_ENDPOINT / REGION 当时已以注释存在。
  const baseline = [
    'BACKUP_S3_BUCKET=""',
    'AWS_ACCESS_KEY_ID=""',
    'AWS_SECRET_ACCESS_KEY=""',
    '# Cloudflare R2 / 阿里云 OSS 还要这两项:',
    '# BACKUP_S3_ENDPOINT="https://<账号>.r2.cloudflarestorage.com"',
    '# BACKUP_S3_REGION="auto"',
  ].join('\n');
  // 新增行取自那次真实 diff:全部是注释 —— 说明散文、可选项模板、已存在键的换写法。
  const { required, optional } = classifyEnvAdditions(baseline, [
    '# 数据库连接池(批六 2026-08-25 补)。不填按 15 —— 代码里已有默认值,这里只是覆盖口。',
    '# ⚠️ 不是越大越好:上游总连接数 = 实例数 × 池大小,超过数据库的 max_connections',
    '# DB_POOL_SIZE="15"',
    '# 桶内目录,可选,默认 betting',
    '# BACKUP_S3_PREFIX="betting"',
    '# BACKUP_KEEP="30"',
    '# ① Cloudflare R2(这类用途最划算:没有流出费)',
    '# BACKUP_S3_ENDPOINT="https://<你的账号ID>.r2.cloudflarestorage.com"', // 基线已有 → 不算新增
    '# BACKUP_S3_REGION="auto"', // 基线已有 → 不算新增
    '# BACKUP_S3_ENDPOINT="https://oss-ap-southeast-1.aliyuncs.com"',
    '# BACKUP_S3_REGION="oss-ap-southeast-1"',
    '# BACKUP_MAX_AGE_HOURS="26"',
    '# OPS_ALERT_WEBHOOK="https://open.feishu.cn/open-apis/bot/v2/hook/xxxx"',
    '# OPS_ALERT_FORMAT="feishu"',
  ]);
  assert.deepEqual(required, [], '注释掉的可选项被当成了必填 —— 运维会白设一堆 secrets');
  assert.deepEqual(optional, [
    'DB_POOL_SIZE',
    'BACKUP_S3_PREFIX',
    'BACKUP_KEEP',
    'BACKUP_MAX_AGE_HOURS',
    'OPS_ALERT_WEBHOOK',
    'OPS_ALERT_FORMAT',
  ]);

  // 接线:可选项要在「改环境变量」那一格如实说明。可选不逼运维动手,
  // 所以「本次」列保持否 —— 但说明文案必须存在,不能落回「无新增」的兜底句。
  const gen = readFileSync(new URL('../scripts/release-notes.mjs', import.meta.url), 'utf8');
  const code = gen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /\$\{newOptionalEnvKeys\.length\}\s*个/, '可选项没进「改环境变量」那一格的输出');
  assert.match(code, /不配也能跑/, '可选项的文案没说明「不配也能跑」—— 运维分不清必填与可选');
  assert.doesNotMatch(
    code,
    /改环境变量\*\*\s*\|\s*\$\{yn\([^)]*newOptionalEnvKeys/,
    '可选项不该把「本次」翻成是 —— 误报的代价是这一栏从此被忽略',
  );
});

test('测试闸里**只有版本钉定**允许失败 —— 真正的检查步骤不许 continue-on-error', () => {
  // 2026-08-26:setup-node 在本仓库的 runner 上没验过,所以它是 continue-on-error
  //(装不上就用 runner 自带 node —— 版本钉不住是小事,堵死发布链是大事)。
  // 但**这个豁免绝不能蔓延到 typecheck/单测上** —— 那等于闸永远开着而看起来还在。
  const checks = jobBlock(deployWf, 'checks');
  const lines = checks.split('\n');
  const offenders: string[] = [];
  for (const [i, line] of lines.entries()) {
    if (!/continue-on-error:\s*true/.test(line)) continue;
    // 往上找这一步是干什么的(uses/name 任一)
    let owner = '(未知步骤)';
    for (let k = i; k >= 0; k--) {
      const m = lines[k].match(/^\s+-\s+(?:uses|name):\s*(.+)$/);
      if (m) { owner = m[1].trim(); break; }
    }
    if (!/setup-node/.test(owner)) offenders.push(owner);
  }
  assert.deepEqual(offenders, [], '这些步骤被标成了"失败也继续" —— 闸会静默放行');
});

test('**类型检查在闸内,且 db 依赖它** —— 类型错了不许动生产库', () => {
  // 2026-09-24 PO 定(ADR-54):单测与服务层 E2E 移出发布闸、改为本地合入前必跑,
  // 本条从「三样都在闸内」收窄为只钉类型检查。以下为三样时代的判据演进,留作历史:
  //
  // 2026-08-31 补。当天一天之内,两个红都落在只有 E2E 才看得见的面上
  //(钉了变量名的守卫重构后假红 · fire-and-forget 发信的竞态),
  // 而类型检查 + 单测对它们完全是瞎的。
  //
  // ⚠️ **判据钉「意图」不钉「布局」**(同日改)。上一版写死了
  // `jobBlock(deployWf, 'e2e')` 与 `needs: [checks, e2e]` —— 而当天实测发现这台 runner
  // 只有一个并发槽(`checks` 10m4s + `e2e` 10m47s = 总耗时 20m51s,分毫不差),
  // 拆成两个 job 不但没并行,还多付一整次 `npm ci`,于是又合回了一个。
  // 钉死布局的守卫会在这种**正确的重构**上假红,而假红的守卫迟早被人关掉。
  // 现在的判据是:**沿着 db 的 needs 走过去,那些 job 加起来必须把三样都跑了。**
  const db = jobBlock(deployWf, 'db');
  const needs = /needs:\s*(\[[^\]]*\]|[a-z][a-z0-9_-]*)/i.exec(db);
  assert.ok(needs, 'db job 没有 needs —— 闸变成了摆设,红着也照跑 db push');
  const gateNames = needs[1].replace(/[[\]]/g, '').split(',').map((x) => x.trim()).filter(Boolean);
  assert.ok(gateNames.length >= 1, `db 的 needs 解析不出 job 名(原文 ${needs[1]})`);

  const gate = gateNames.map((n) => jobBlock(deployWf, n)).join('\n');
  assert.match(gate, /run: npm run typecheck/, '闸里没跑类型检查');
});

test('聚合器的"绝不碰生产库"判据对 CI 与本地是同一条', () => {
  // CI 没有 .env,地址由 E2E_DATABASE_URL 喂入 —— 但**安全断言不许因此放宽**。
  const src = readFileSync('scripts/test-rewards.mjs', 'utf8');
  assert.match(src, /E2E_DATABASE_URL/, '聚合器不接受 CI 喂入的地址,E2E 在 CI 上跑不起来');
  // 钉「它真的构成 if 条件」而不是「这串字出现过」:证伪时把判定注释成
  // `if (false && !TEST_URL.includes(...))` —— 字符串还在,守卫照样绿(纪律 ②′)。
  assert.match(src, /if \(!TEST_URL\.includes\('betting_test'\)\) \{[^}]*process\.exit\(1\)/,
    '测试库判据不再是一条会退出的 if —— 可能对生产库跑 E2E');
});

// ── 第五条:「一次性运维动作」(2026-09-08 T18 装)─────────────────────────────
// 前四条的答案**全都是「你不用做任何事」** —— Fly 那条链把它们都自动化了。于是运维
// 照着做的那份文书里,没有一处会让人真的动手;而 `scripts/` 下每隔一阵就新增一个
// **「必须有人跑一次」**的脚本,它们一个字都不会出现在上面。受害者不止一个:
// materialize-venues(漏了 = 配过返水的租户一分不发、打码比例全跳回 100%,而后台每一页都正常)、
// playerno:backfill、paypwd:require-backfill、geoip:import、seed……
//
// 口径抽在 scripts/release-notes-ops.mjs(纯函数),这里**喂真实形状跑一遍**
// (纪律 ②ˣ:grep 源码只能证明正则还在,证明不了它认的是什么)。
// 两个方向都钉:该吐的吐 · **不该吐的不吐** —— 后者一样重要,这一栏只要误报几次
// 就再也没人看(本文件上面两条注释各记了一次这样的翻车)。

/** 真实 §3 的形状缩影:小节标题 + 表格行 + 代码块,三种「点名」写法各一。 */
const HANDOVER_FIXTURE = [
  '# 交接文档 · 部署与运维',
  '',
  '## 2. 从零到跑起来(有顺序,别跳)',
  '',
  '# ③ 一次性数据准备(漏了会静默失效,见 §3)',
  '',
  '## 3. 漏了会**静默失效**的动作',
  '',
  '### ⚠️ 返水与打码改按场馆定价:切换**之前**必须先物化一次(2026-09-07 战役 T06)',
  '',
  '```bash',
  'npx tsx scripts/materialize-venues.ts            # 先只看,出对照报告',
  'npx tsx scripts/materialize-venues.ts --apply    # 确认报告后才写',
  '```',
  '',
  '### 一次性(首次部署必须跑)',
  '',
  '| 动作 | 不做会怎样 |',
  '|---|---|',
  '| `npm run playerno:backfill` | 存量玩家没有玩家编号 → 客服按编号搜不到他们 |',
  '',
  '## 4. 命令分类(全部 npm 脚本)',
  '',
  '| `npm run features:export` | 导出功能清单 |',
  '| `npx tsx scripts/bench-play.ts` | 压测 |',
  '',
].join('\n');

/** 与 package.json 同形:命令名 → 命令行。 */
const FIXTURE_SCRIPTS = {
  'playerno:backfill': 'tsx scripts/playerno-backfill.ts',
  'features:export': 'tsx scripts/features-export.ts',
  'test:rewards': 'node scripts/test-rewards.mjs',
};

/** 与 `scripts/dbScriptScopes.ts` 的 PROD_OK_DB_SCRIPTS 同形(条件 ③ 的输入)。 */
const FIXTURE_PROD_OK = new Set([
  'materialize-venues.ts',
  'playerno-backfill.ts',
  'category-key-backfill.ts',
  'features-export.ts',
]);

test('**§3 点名的新增脚本要吐出来** —— 含「只以 npm 命令名出现」那一档', async () => {
  const { silentFailureSection, findOneTimeOpsActions } = await import('../scripts/release-notes-ops.mjs');
  const section = silentFailureSection(HANDOVER_FIXTURE);
  assert.ok(section, '§3 切不出来 —— 后面全部判据都在空转');

  const { status, actions } = findOneTimeOpsActions(
    [
      'scripts/materialize-venues.ts', // §3 里写了文件名
      'scripts/playerno-backfill.ts', // §3 里**只有** `npm run playerno:backfill`
      'src/lib/venuePricing.ts', // 不在 scripts/ 下
    ],
    section,
    FIXTURE_SCRIPTS,
    FIXTURE_PROD_OK,
  );
  assert.equal(status, 'ok');
  assert.deepEqual(actions.map((a) => a.file), [
    'scripts/materialize-venues.ts',
    'scripts/playerno-backfill.ts',
  ]);
  // npm 别名那一档单独再断一次:去掉它的话 playerno / paypwd 两条**都会漏**
  // (实测 §3 里它们只以命令名出现),而漏报的方向正是这一栏要解决的问题本身。
  assert.equal(actions[1].mentionedAs, 'playerno:backfill', '命令名这把钥匙没了 —— 按文件名匹配会漏掉一整类');
  // 运维拿这句标题去文档里搜,所以它必须是文档里的**原文**(2026-08-27 的教训:
  // 上一次给这个生成器加提醒时,让运维去找一个根本不会出现的东西)。
  assert.ok(
    HANDOVER_FIXTURE.includes(actions[0].heading.replace(/\\\|/g, '|')),
    '吐出来的小节标题在文档里搜不到 —— 又是一条「让人去找找不到的东西」的提示',
  );
});

test('**没被 §3 点名的新增脚本不许吐** —— 误报几次这一栏就再没人看', async () => {
  const { silentFailureSection, findOneTimeOpsActions } = await import('../scripts/release-notes-ops.mjs');
  const section = silentFailureSection(HANDOVER_FIXTURE);
  const { actions } = findOneTimeOpsActions(
    [
      'scripts/e2e-auto-venues.ts', // E2E:`scripts/` 下绝大多数新增文件是这类
      'scripts/category-key-backfill.ts', // 名字很像回填,但文档没点它的名
      'scripts/features-export.ts', // ⚠️ 只在 **§4 命令分类** 出现 —— 扫全文的话必命中
      'scripts/test-rewards.mjs', // 同上
    ],
    section,
    FIXTURE_SCRIPTS,
    FIXTURE_PROD_OK,
  );
  assert.deepEqual(actions, [], '把没被 §3 点名的脚本报成了运维动作');
});

// ── 条件 ③(2026-09-13):§3 点了名 ≠ 要在生产上跑 ─────────────────────────────
// `docs/releases/2026-09-10-afa62dc.md` 把三个**开发机提交钩子**列成了「只有你能做」的一次性动作
// —— 它们确实在 §3 里(「提交前置检查」那一节),但一个字节都不碰生产。判据是
// `scripts/dbScriptScopes.ts` 的生产档,不是一张排除名单(名单式判据本仓库栽过)。
// **下面两条用的都是真实文件**(真交接文档 · 真登记表 · 真 package.json),样本就是 afa62dc 那 7 个:
// 喂夹具只能证明函数对夹具是对的,证明不了今天的登记表真的把钩子挡在外面。

const AFA62DC_HOOKS = [
  'scripts/changelog-completeness.mjs',
  'scripts/commit-msg-checks.mjs',
  'scripts/staged-imports-resolve.mjs',
];
const AFA62DC_BACKFILLS = [
  'scripts/materialize-venues.ts',
  'scripts/payout-token-backfill.ts',
  'scripts/pp-retire-cleanup.ts',
  'scripts/sweep-token-contract-backfill.ts',
];

async function realOpsActions(addedFiles: string[]) {
  const { silentFailureSection, findOneTimeOpsActions, prodOkScriptsFrom } = await import('../scripts/release-notes-ops.mjs');
  const section = silentFailureSection(readFileSync(new URL('../docs/handover-deployment.md', import.meta.url), 'utf8'));
  const prodOk = prodOkScriptsFrom(readFileSync(new URL('../scripts/dbScriptScopes.ts', import.meta.url), 'utf8'));
  const npm = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts;
  assert.ok(section, '前置:真交接文档切不出 §3 —— 下面的断言在空转');
  assert.ok(prodOk && prodOk.size >= 10, '前置:真登记表解析不出生产档 —— 下面的断言在空转');
  return findOneTimeOpsActions(addedFiles, section, npm, prodOk);
}

test('**开发机提交钩子不许进「一次性运维动作」** —— 就算 §3 点了它的名', async () => {
  // 前置:三个钩子今天**确实**被 §3 点名。不先断这一句的话,哪天 §3 把那一节挪走,
  // 下面的「不吐」会因为条件 ② 而绿,条件 ③ 被拆掉也看不出来(纪律 ②‴)。
  const section = (await import('../scripts/release-notes-ops.mjs'))
    .silentFailureSection(readFileSync(new URL('../docs/handover-deployment.md', import.meta.url), 'utf8'));
  for (const f of AFA62DC_HOOKS) {
    assert.ok(section?.includes(f.slice('scripts/'.length)), `前置:§3 已不再点 ${f} 的名 —— 这条守卫走不到条件 ③`);
  }
  // **逐个断**,不合并成「整体为空」:三个钩子各自会各自漏进来(纪律 ②⁷)。
  for (const f of AFA62DC_HOOKS) {
    const { status, actions } = await realOpsActions([f]);
    assert.equal(status, 'ok');
    assert.deepEqual(actions.map((a) => a.file), [], `${f} 是开发机的提交钩子,不碰生产,却被报成了「只有运维能做」的一次性动作`);
  }
});

test('**真的回填 / 清理脚本必须进「一次性运维动作」** —— 条件 ③ 不许把它们一起挡掉', async () => {
  // 反方向同样逐个断:漏报是这一栏存在要解决的问题本身(远端漏跑过 migrate-categories)。
  for (const f of AFA62DC_BACKFILLS) {
    const { actions } = await realOpsActions([f]);
    assert.deepEqual(actions.map((a) => a.file), [f], `${f} 是要在生产上跑一次的脚本,却没进「一次性运维动作」`);
  }
  // 整组再跑一次:七个一起喂进去,吐出来的恰好是那四个(afa62dc 那份说明本该长这样)。
  const { actions } = await realOpsActions([...AFA62DC_HOOKS, ...AFA62DC_BACKFILLS].sort());
  assert.deepEqual(actions.map((a) => a.file).sort(), [...AFA62DC_BACKFILLS].sort());
});

test('**登记表的文本解析与真 import 逐项一致** —— 生成器读源文,守卫用另一种原理再算一遍', async () => {
  // 生成器是 node 直跑的 .mjs、还要读 `--to` 那个版本,所以只能解析源文。
  // 解析和被解析的若只靠同一条正则互证,错误会对称抵消(change-discipline「守卫与被验对象同源」);
  // 这里拿 tsx 真 import 出来的数组对照。
  const { prodOkScriptsFrom } = await import('../scripts/release-notes-ops.mjs');
  const { PROD_OK_DB_SCRIPTS } = await import('../scripts/dbScriptScopes');
  const parsed = prodOkScriptsFrom(readFileSync(new URL('../scripts/dbScriptScopes.ts', import.meta.url), 'utf8'));
  assert.ok(parsed, '解析不出 PROD_OK_DB_SCRIPTS —— 生成器的「一次性运维动作」会恒为「判不了」');
  assert.deepEqual([...parsed].sort(), PROD_OK_DB_SCRIPTS.map((r) => r.file).sort(),
    '文本解析出的生产档与真登记表不一致 —— 要么漏吐真运维脚本,要么把夹具收尾档位越界吃了进来');
});

test('**§3 找不到时必须说「判不了」,不许静默当成「没有」**', async () => {
  const { silentFailureSection, findOneTimeOpsActions } = await import('../scripts/release-notes-ops.mjs');
  // 标题改了 / 该版本还没有这份文档 → 切出 null。若这里退回空串,
  // 判据会静默变成「本次没有一次性动作」—— 而那正是本栏存在要解决的问题(纪律 ②ᵃ)。
  assert.equal(silentFailureSection('# 别的文档\n\n## 3. 别的东西\n'), null);
  const { status, actions } = findOneTimeOpsActions(['scripts/materialize-venues.ts'], null, FIXTURE_SCRIPTS, FIXTURE_PROD_OK);
  assert.equal(status, 'section-missing', '切不到 §3 却报了 ok —— 漏报会被读成「本次没有」');
  assert.deepEqual(actions, []);
});

test('**登记表取不到时同样必须说「判不了」** —— 空集会让条件 ③ 恒假', async () => {
  const { silentFailureSection, findOneTimeOpsActions, prodOkScriptsFrom } = await import('../scripts/release-notes-ops.mjs');
  // 该版本还没有登记表(`fileAt` 返回空串)/ 声明改了名 → null,不是空集。
  assert.equal(prodOkScriptsFrom(''), null);
  assert.equal(prodOkScriptsFrom('export const SOMETHING_ELSE = [];\n'), null);
  const { status, actions } = findOneTimeOpsActions(
    ['scripts/materialize-venues.ts'], silentFailureSection(HANDOVER_FIXTURE), FIXTURE_SCRIPTS, prodOkScriptsFrom(''),
  );
  assert.equal(status, 'registry-missing', '登记表取不到却报了 ok —— 会被读成「本次没有一次性动作」');
  assert.deepEqual(actions, []);
});

// ── 小节标题要指向「给命令的那一节」,不是「第一次提到的那一节」(2026-09-13)──────
// 实撞:真交接文档 §3 里 materialize-venues 先在「配一次费率」那节被顺带提了一句,
// 执行说明在后面「切换之前必须先物化一次」。按首次出现取标题 → 2026-09-10 那份发布说明
// 把运维指到了配费率那一节,而物化必须排在部署之前。

test('**真交接文档:materialize-venues 的小节标题必须是「切换之前必须先物化」那一节**', async () => {
  const { silentFailureSection, findOneTimeOpsActions, prodOkScriptsFrom } = await import('../scripts/release-notes-ops.mjs');
  const doc = readFileSync(new URL('../docs/handover-deployment.md', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const section = silentFailureSection(doc);
  assert.ok(section, '真交接文档的 §3 切不出来 —— 本条在空转');
  // 条件 ③ 用真登记表:与生成器同一个口径,不喂夹具(否则登记表把它挡掉时本条会误报成「没点名」)。
  const prodOk = prodOkScriptsFrom(readFileSync(new URL('../scripts/dbScriptScopes.ts', import.meta.url), 'utf8'));
  const { actions } = findOneTimeOpsActions(['scripts/materialize-venues.ts'], section, pkg.scripts, prodOk);
  assert.equal(actions.length, 1, '§3 没点 materialize-venues 的名 —— 本条在空转');
  assert.match(
    actions[0].heading,
    /切换\*\*之前\*\*必须先物化一次/,
    `materialize-venues 被指到了「${actions[0].heading}」—— 运维会去错的小节找物化步骤`,
  );
});

test('**「正文先顺带提到、代码块在后」:取代码块那一节;一处命令形态都没有才退回首次出现**', async () => {
  const { findOneTimeOpsActions } = await import('../scripts/release-notes-ops.mjs');
  const section = [
    '## 3. 漏了会**静默失效**的动作',
    '',
    '### 顺带提到的那一节',
    '',
    '跑过 `scripts/fill-a.ts` 与 `fill:b` 回填的实例尤其要看这一条。',
    '只在正文里出现的 `scripts/prose-only.ts`。',
    '',
    '### 真正给 fill-a 命令的那一节',
    '',
    '```bash',
    '## 这是 bash 注释,不是小节标题',
    'npx tsx scripts/fill-a.ts --apply',
    '```',
    '',
    '### 真正给 fill-b 命令的那一节',
    '',
    '| `npm run fill:b` | 不跑会怎样 |',
    '',
  ].join('\n');
  const scripts = { 'fill:b': 'tsx scripts/fill-b.ts' };
  const { actions } = findOneTimeOpsActions(
    ['scripts/fill-a.ts', 'scripts/fill-b.ts', 'scripts/prose-only.ts'],
    section,
    scripts,
    // 本条测的是「选哪一节的标题」,与条件 ③ 无关 —— 三个夹具脚本都当成已登记的生产脚本。
    new Set(['fill-a.ts', 'fill-b.ts', 'prose-only.ts']),
  );
  const headingOf = (file: string) => actions.find((a: { file: string }) => a.file === file)?.heading;
  // 三种形态各一条,不合并(纪律 ②⁷)
  assert.equal(headingOf('scripts/fill-a.ts'), '真正给 fill-a 命令的那一节', '代码块那一处没被优先 —— 仍按首次出现取标题(或把 bash 注释当成了标题)');
  assert.equal(headingOf('scripts/fill-b.ts'), '真正给 fill-b 命令的那一节', '`npm run <别名>` 行内那一处没被优先');
  assert.equal(headingOf('scripts/prose-only.ts'), '顺带提到的那一节', '一处命令形态都没有时没退回首次出现');
});

// 「真实交接文档里 §3 还切得出来、还点着 materialize-venues 的名」已并进 test/handover.test.ts
// (2026-09-11 T09):那边的 §3 **直接用本生成器的 `silentFailureSection` 切**,切不出来即「前置 · 小节「§3」」红;
// ≥ 50 行 · 不越界到 §4 各一条结构测试;点名物化脚本是 G1-05。
// 原来这里是自己抄了一份 SECTION_HEADING 同形的正则 —— 生成器改了切法,这边不会跟。

test('**第五条真的接进了发布说明** —— 算出来放着不用,与没算等价(纪律 ②⁗)', () => {
  const gen = readFileSync(new URL('../scripts/release-notes.mjs', import.meta.url), 'utf8');
  const code = gen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /findOneTimeOpsActions/, '生成器没在用纯模块的判定 —— 口径又回到脚本里各写一份');
  // **两个落点各钉一条**,不合并:合并的话删掉其中一个照样绿(纪律 ②⁷)。
  // ① §1 表格那一行 —— 运维扫一眼就知道这次要不要动手;
  assert.match(code, /\*\*一次性运维动作\*\*\s*\|\s*\$\{opsStatus/, '§1 的表格里没有「一次性运维动作」这一行');
  // ② §3 发布步骤里那一段 —— 真正告诉他去哪儿照着做,且**排在 `git push` 之前**
  //    (有的动作必须先于部署,顺序反了的形态是账目全对、页面正常、钱不发)。
  const stepsAt = code.indexOf('## 3. 发布步骤');
  const pushAt = code.indexOf('git push origin master', stepsAt);
  assert.ok(stepsAt >= 0 && pushAt > stepsAt, '找不到 §3 发布步骤那一段 —— 守卫在空转');
  const beforePush = code.slice(stepsAt, pushAt);
  assert.match(beforePush, /opsActions\.length/, '一次性动作那一段没有排在 `git push` 之前 —— 必须先于部署的那类会被做反');
  assert.match(beforePush, /发布后回填/, '一次性动作那一段没给回填留位置 —— 跑没跑事后查不回来');
  // ③ 不许抄命令:这类脚本多数分 dry-run 与 `--apply` 两档,抄错一档就是直接写生产库,
  //    而抄一份必漂(本仓库为「手抄必漂」栽过,同一判据写在本文件开头)。
  assert.match(beforePush, /刻意不抄命令/, '模板开始替运维抄命令了 —— 抄一份必漂,且分不清 dry-run 与 --apply');
});

// ── §5「出问题怎么退回」:命令要**照着敲真的退得回去**(2026-09-14)──────────────────
// 原模板是 `git revert --no-edit 起..止`。区间里含合并提交时(本仓库推 master 的常态),
// 它先撤掉后面的普通提交、再撞上合并提交报错停下,停在「撤了一半」;而运维是照着它敲的。
// 这类命令平时不会走到、只在出事那天才走,grep「命令文本还在」证明不了任何事(纪律 ②ˣ)——
// 所以这里搭「本地仓库 + 远端」,把生成出来的命令块**当脚本整段真跑(含推送)**,断言远端 master 的树。
// 同日汇流岗实测补充两点,也钉在这里:要在新建工作树里做(主树的在途改动不许被抹)·
// 动库的退回提交要带 CI 逃生口(旧代码 + 新 schema 过不了测试闸)。口径在 scripts/release-notes-rollback.mjs。

type RollbackFixture = { dir: string; work: string; origin: string; from: string; to: string; git: (cwd: string, ...a: string[]) => string; env: NodeJS.ProcessEnv };

/** 形状照本仓库真实推送区间:中间有 --no-ff 合并提交,之后还有普通提交(改 schema · 加文件 · 删文件)。已推到远端。 */
function rollbackFixture(): RollbackFixture {
  const dir = mkdtempSync(join(tmpdir(), 'release-rollback-'));
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  mkdirSync(work);
  // 与本机全局配置隔离(签名 / 钩子 / 默认分支都会让生成出来的裸 `git commit` 在别人机器上表现不同)。
  // 语言也要钉成 C:前置那条按 git 的英文报错原文断言,而中文系统语言下 git 会输出
  // 「是一个合并提交但未提供 -m 选项」—— 写这条守卫时实测过,那台机器上它恒红、CI 上恒绿。
  const env: NodeJS.ProcessEnv = {
    ...process.env, LC_ALL: 'C', LANGUAGE: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t',
  };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(work, rel)), { recursive: true });
    writeFileSync(join(work, rel), text);
  };
  git(dir, 'init', '-q', '--bare', '-b', 'master', origin);
  git(work, 'init', '-q', '-b', 'master');
  git(work, 'config', 'commit.gpgsign', 'false');
  git(work, 'config', 'core.hooksPath', '/dev/null');
  git(work, 'remote', 'add', 'origin', origin);
  put('prisma/schema.prisma', 'model A { id Int }\n');
  put('prisma/seed.ts', 'seed v1\n');
  put('src/a.txt', 'a1\n');
  put('src/gone.txt', 'will be deleted\n');
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'from');
  const from = git(work, 'rev-parse', '--short', 'HEAD');

  git(work, 'switch', '-q', '-c', 'feat');
  put('src/b.txt', 'b\n'); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'feat b');
  git(work, 'switch', '-q', 'master');
  put('src/a.txt', 'a2\n'); git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'a2');
  git(work, 'merge', '-q', '--no-ff', '-m', 'merge feat', 'feat');
  put('prisma/schema.prisma', 'model A { id Int\n  extra Int? }\n');
  put('prisma/seed.ts', 'seed v2\n');
  put('src/c.txt', 'c\n');
  rmSync(join(work, 'src/gone.txt'));
  git(work, 'add', '-A'); git(work, 'commit', '-q', '-m', 'after merge');
  const to = git(work, 'rev-parse', '--short', 'HEAD');
  git(work, 'push', '-q', 'origin', 'master');
  return { dir, work, origin, from, to, git, env };
}

/** 取 §5 里的命令块。**必须恰好一块** —— 两块并列的话运维可能两块都敲。 */
function rollbackBlock(md: string): string {
  const blocks = [...md.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.equal(blocks.length, 1, `§5 里应恰好一个 bash 命令块,实际 ${blocks.length} 个`);
  return blocks[0];
}

/**
 * 照运维的姿势在仓库根目录把整块敲完(`cd` 要跨行生效,所以整段当一个脚本跑)。
 * 敲之前主树里放一处**未提交的改动**和一个**未跟踪文件** —— 退回不许碰它们。
 */
function runAsOperator(fx: RollbackFixture, block: string) {
  assert.match(block, /^git push origin HEAD:master\b/m, '§5 命令块里没有推远端那一步 —— 退回没发出去');
  writeFileSync(join(fx.work, 'src/c.txt'), 'c · 在途未提交\n');
  writeFileSync(join(fx.work, 'src/wip.txt'), '未跟踪的在途文件\n');
  execSync(`set -e\n${block}`, { cwd: fx.work, env: fx.env, encoding: 'utf8', stdio: 'pipe', shell: '/bin/sh' });
  // 先判存在再读:在主树里 restore 到旧提交时这个文件会被整个删掉,直接 readFileSync 会以 ENOENT 红 ——
  // 红了但说不出是哪一项(证伪时实撞)。
  assert.ok(existsSync(join(fx.work, 'src/c.txt')), '§5 退回抹掉了当前目录里未提交的改动(文件被删)—— 必须在新建的工作树里做');
  assert.equal(readFileSync(join(fx.work, 'src/c.txt'), 'utf8'), 'c · 在途未提交\n',
    '§5 退回抹掉了当前目录里未提交的改动 —— 必须在新建的工作树里做');
  assert.ok(existsSync(join(fx.work, 'src/wip.txt')), '§5 退回删掉了当前目录里的未跟踪文件 —— 必须在新建的工作树里做');
}

test('**§5 退回:前置 —— 夹具区间真的含合并提交,且旧的 `git revert 起..止` 在它上面确实跑不通**', () => {
  // 纪律 ②⁶:夹具要能显出差异。区间里没有合并提交的话,revert 与新写法同样成功,下面的行为断言证明不了什么。
  const fx = rollbackFixture();
  try {
    assert.ok(fx.git(fx.work, 'rev-list', '--merges', `${fx.from}..${fx.to}`).length > 0, '夹具区间里没有合并提交 —— 守卫在空转');
    assert.throws(
      () => execSync(`git revert --no-edit ${fx.from}..${fx.to}`, { cwd: fx.work, env: fx.env, stdio: 'pipe', shell: '/bin/sh' }),
      /is a merge but no -m option was given/,
      '旧写法在这个夹具上居然跑通了 —— 夹具形状不对,证明不了新写法的必要性',
    );
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('**§5 退回:没动数据库 —— 照着敲完,远端 master 的树 == 旧提交的树,且不带 CI 逃生口**(区间含合并提交)', () => {
  const fx = rollbackFixture();
  try {
    const md = rollbackSection({ fromSha: fx.from, toSha: fx.to, schemaChanged: false });
    runAsOperator(fx, rollbackBlock(md));
    assert.equal(fx.git(fx.origin, 'rev-parse', 'master^{tree}'), fx.git(fx.origin, 'rev-parse', `${fx.from}^{tree}`),
      '§5 退回命令敲完,远端 master 的树与旧提交不一致 —— 运维照着做退不回去');
    // 退回是在最新提交之上**新做一个提交**,不是改写历史(强推会让别人的本地分叉)。
    assert.equal(fx.git(fx.origin, 'rev-parse', '--short', 'master~1'), fx.to, '§5 退回改写了历史,不是在最新提交之上新做一个');
    // 没动库时退回后的树与上一版完全一致,它当初过过测试闸 —— 不许无故绕开。
    assert.ok(!fx.git(fx.origin, 'log', '-1', '--format=%B', 'master').includes(SKIP_CI_TOKEN),
      `§5 没动库的退回也带了 ${SKIP_CI_TOKEN} —— 无故绕开测试闸`);
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('**§5 退回:动了数据库 —— 只有 `prisma/schema.prisma` 留在新版,其余全部 == 旧提交,且提交带 CI 逃生口**', () => {
  const fx = rollbackFixture();
  try {
    const md = rollbackSection({ fromSha: fx.from, toSha: fx.to, schemaChanged: true });
    runAsOperator(fx, rollbackBlock(md));
    assert.equal(fx.git(fx.origin, 'diff', '--name-only', fx.from, 'master'), 'prisma/schema.prisma',
      '§5 动库退回:与旧提交的差异不是「只有 schema.prisma」—— 要么 schema 跟着退了(CI 会判删列、代码发不出去),要么别的文件没退干净');
    assert.equal(fx.git(fx.origin, 'rev-parse', 'master:prisma/schema.prisma'), fx.git(fx.origin, 'rev-parse', `${fx.to}:prisma/schema.prisma`),
      '§5 动库退回:schema.prisma 不是退回前那一版');
    assert.equal(fx.git(fx.origin, 'rev-parse', '--short', 'master~1'), fx.to, '§5 退回改写了历史');
    // 旧代码 + 新 schema 过不了 CI 测试闸(2026-09-14 汇流岗实测「捕获归属」红),不带逃生口 = 改库与发布都不跑。
    assert.ok(fx.git(fx.origin, 'log', '-1', '--format=%B', 'master').includes(SKIP_CI_TOKEN),
      `§5 动库退回的提交信息没带 ${SKIP_CI_TOKEN} 逃生口 —— 旧代码配新 schema 过不了测试闸,退回发不出去`);
  } finally {
    rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('**§5 退回:模板用的逃生口就是 deploy.yml 认的那一个,且它只跳测试闸、不跳改库与发布**', () => {
  // 标记一旦两边拼写不同,退回提交照样被测试闸挡住 —— 而模板与流水线单看都对(纪律 ②⁗ 的接线)。
  const skipIf = `!contains(github.event.head_commit.message, '${SKIP_CI_TOKEN}')`;
  assert.ok(jobBlock(deployWf, 'checks').includes(skipIf),
    `deploy.yml 的 checks job 不再认 ${SKIP_CI_TOKEN} —— §5 动库退回的提交会被测试闸挡住`);
  for (const job of ['db', 'deploy']) {
    assert.ok(!jobBlock(deployWf, job).includes(SKIP_CI_TOKEN),
      `deploy.yml 的 ${job} job 也被 ${SKIP_CI_TOKEN} 跳过了 —— 退回提交会不改库 / 不发布`);
  }
});

test('**§5 退回:生成物里不许再出现 `git revert 起..止` 的区间写法**,且生成器真的接的是纯模块', () => {
  for (const schemaChanged of [false, true]) {
    const md = rollbackSection({ fromSha: 'abc1234', toSha: 'def5678', schemaChanged });
    assert.doesNotMatch(rollbackBlock(md), /git revert/, `§5(schemaChanged=${schemaChanged})命令块里又出现了 git revert`);
    // 只认「提交号 / HEAD」两端的区间:说明文字里的 `git revert <起>..<止>` 是在告诉人别这么做,不许误伤(纪律 ②ʸ)。
    assert.doesNotMatch(md, /git revert[^\n]*\b(?:[0-9a-f]{7,40}|HEAD)\.\.(?:[0-9a-f]{7,40}|HEAD)\b/,
      `§5(schemaChanged=${schemaChanged})又教运维 \`git revert 起..止\` —— 区间含合并提交时会撤一半就停`);
  }
  // 接线(纪律 ②⁗):纯函数对了、生成器没用它,运维拿到的仍是旧命令。
  const gen = readFileSync(new URL('../scripts/release-notes.mjs', import.meta.url), 'utf8');
  const code = gen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const at = code.indexOf('## 5. 出问题怎么退回');
  assert.ok(at >= 0, '生成器里找不到 §5 标题 —— 守卫在空转');
  assert.match(code.slice(at, code.indexOf('## 6.', at)), /\$\{rollbackSection\(\{ fromSha, toSha, schemaChanged \}\)\}/,
    '生成器 §5 没接 rollbackSection —— 退回命令又回到模板里各写一份');
  // 保留 schema 与逃生口同进同退,条件必须是「schema.prisma 变了没有」:用 dbTouched 的话只改 seed.ts 也会
  // 白带逃生口(无故绕开测试闸);用 ddlLikely 的话只动迁移目录也会(2026-09-14 汇流岗提出)。
  assert.match(code, /const schemaChanged = files\.includes\('prisma\/schema\.prisma'\);/,
    '生成器的 schemaChanged 不再按 schema.prisma 算 —— §5 保留 schema / 逃生口的条件漂了');
  assert.doesNotMatch(code, /git revert/, '生成器模板里还写着 git revert');
});
