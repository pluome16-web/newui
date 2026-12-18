# T00 · 云端环境就绪 + 取号工具认得出本仓库(B 档 · T1)

> 战役「新玩家前端 /v2 接入」第一批,与 T00′ 并行(D-660 / plan §3)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`。

## 1. 背景

这个战役在一台云端容器里跑:后面每张开发单都要靠「typecheck / 全量单测 / docs:check 三绿 + 浏览器实机」证明自己做对了,而这台容器刚起,**数据库没起、`.env` 不存在、基线没人量过**。本单把环境搭到「开发子代理一开工就能跑三绿和起站」的程度,并记下基线数字,后面每张单的「基线 + 新增 = 终数」都从这里算。

顺带修一个工具:本仓库的 git 根是 `/home/user/newui`,项目在子目录 `betting/`,主分支叫 `main`(没有 `master`)。台账取号脚本按「项目根 = 仓库根、分支叫 master」写死,于是在这里**拒绝出号**;换个 ref 调用又**静默读到 0 份台账**,会给出 `D-01` 这种必撞的号(plan L-213)。

## 2. 范围 + 明确不做

做:
1. **起本地 Postgres**(容器以 root 运行,须 `runuser -u postgres`):数据目录放仓库**外**(如 `/home/user/pgdata`),只监听 localhost;建 `betting` 与 `betting_test` 两库。
   取证:`ls /usr/lib/postgresql/*/bin | head -3` → `clusterdb createdb createuser`;`which psql` → `/usr/bin/psql`;`id postgres` 由你开工时自跑。
2. **写主树 `/home/user/newui/betting/.env`**(已被忽略:`git check-ignore -v .env` → `betting/.gitignore:18:.env`)。键名照 `.env.example`(`grep -oE '^[A-Z_]+=' .env.example` → `DATABASE_URL= PLATFORM_ADMIN_HOST= CUSTODY_ENC_KEY= …` 共 27 个键名),本地值:库址指本地 PG;各 SECRET / KEY 类用 `openssl rand` 现生成;外部服务类(RPC、AWS、支付)留空或用 `.env.example` 的桩值。**任何值不许出现在提交、日志、回报里**(回报里只写键名与「已设 / 留空」)。
3. **主树 schema 落库 + 种子**:主树 `node_modules` 已由指挥官 `npm ci` 装好(`ls node_modules/.prisma/client` → `default.d.ts default.js deno …`,即 `prisma generate` 已成功,引擎下载通)。在**主树**对两库各 `npx prisma db push`(**不带 `--accept-data-loss`**)、`npm run seed`。这是本战役唯一一次允许在主树跑 `db push` 的单(主树此刻无人在途:`git status --short` 为空,由你开工时复核;非空就停)。
4. **记基线**:在你的 worktree 里 `npm run typecheck`、`npm test`、`npm run docs:check` 各一次(各占一次命令调用,输出存 `.log`),记 `# tests` / `# pass` / `# fail`。若有红,**不修**,逐条判「环境原因 / 真红」写进 `env-baseline.md`(纪律 ②ᵈ)。
5. **实机冒烟**:worktree 里 `npm run build:verify`(不是 `npm run build`),`next start -p <自选端口>` 起站,`curl` 首页与 `/admin/login` 各一次拿状态码,然后按自己的 PID 停掉。开工前先 `lsof -ti tcp:<端口>` 必须为空。
6. **取号工具**:`scripts/scan-campaign-ledger.mjs` 让 `--next D|L` 在本仓库形状下出对号:
   - 现状取证:`grep -n "ref = 'master'" scripts/scan-campaign-ledger.mjs` → `389:export function collectLedgerSources(root = ROOT, { ref = 'master' } = {}) {`;`node scripts/scan-campaign-ledger.mjs --next D` → `master(已提交):fatal: Not a valid object name master`;以 `ref:'HEAD'` 调 `collectLedgerSources` → `sources= 0`,`unreadable` 为 `path 'betting/docs/campaigns/…/plan.md' exists, but not 'docs/campaigns/…/plan.md'`。
   - 要的行为:已提交来源的 ref **自动取**(有 `master` 用它,否则取 `origin/HEAD` 指向的默认分支或 `main`,写清优先级);`git show` 的路径补上项目相对仓库根的前缀(`git rev-parse --show-prefix`);**已提交来源读到 0 份 plan 时拒绝出号**(扫描面塌了不许出号)。
   - 当前正确答案(派单时用工具自带的工作树扫描算出,工作树干净、单一 worktree):`nextD D-664`、`nextL L-214`(plan 最新登记为 D-663 / L-213)。修好后 `--next D` 必须给出与当时工作树扫描一致的号。
7. 写 `docs/campaigns/2026-12-19-new-ui-v2/env-baseline.md`:PG 版本与数据目录、两库名、`.env` 键名清单(只写名不写值)、基线三项的命令与末行、起站冒烟的状态码、每次新会话 / 容器重启后**恢复环境的命令清单**(起 PG、确认 `.env` 在)。

明确不做:不改 `src/` 任何文件;不改 `prisma/schema.prisma`;不修基线里出现的任何红(只判与登记);不在 worktree 里跑 `prisma db push` / `prisma generate` / `npm run build`;不提交 `.env`;不动 `docs/campaigns/` 下除本战役 `env-baseline.md` 以外的文件。

## 3. 交付物

- `docs/campaigns/2026-12-19-new-ui-v2/env-baseline.md`(新建,提交)
- `scripts/scan-campaign-ledger.mjs`(改,提交)
- `test/campaignLedger.test.ts`(加用例,提交;取证:`ls test/campaignLedger.test.ts` 由你开工时自跑确认存在)
- 不提交但必须存在:本地 PG 在跑、`betting` / `betting_test` 两库有表有种子、主树 `.env`
- 原始日志:worktree 里 `.tmp-T00/*.log`(不入库)

## 4. 完成判据

**档位 T1**(理由:只改脚本、测试、文档与本机环境,产品行为不变)。**基线 `# tests`:由本单首次量出**(之前没有人在这台机器上跑过)。

先证明测量工具是对的:
- 基线数字:`# tests` 若与仓库里最近一次有记录的数(`grep -rn "# tests" docs/campaigns/*/plan.md | tail -3` 由你取)差得多,**先解释这个数与已有数字的差**(新增文件 / 环境里跑不起来的文件);说不清 = 测量不可信,停下报。
- 取号守卫**两个方向都要断**:① 构造一个「项目在子目录、没有 master 分支」的临时 git 仓库(fixture 用构造的,不拿真实仓库当唯一样本),含一份带 `D-05` 的 plan → 出号必须是 `D-06`;② 同一形状下让已提交来源读到 0 份 → 必须拒绝出号(非 0 退出、不印号)。证伪 1 份:把「读到 0 份就拒绝」那行拆掉 → 用例 ② 红,且报错文案点名「读到 0 份」这一项。

行为:
1. `psql` 连本地 `betting` 与 `betting_test` 各 `select count(*) from "Tenant"` ≥ 1(贴命令与输出,库址不打印)。
2. 主树 `node scripts/scan-campaign-ledger.mjs --next D` 输出 `D-664`(或你开工时工作树扫描给出的同一个号),`--next L` 输出 `L-214`;贴原样输出。
3. 起站冒烟:首页与 `/admin/login` 状态码(贴 `curl -s -o /dev/null -w '%{http_code}'` 原样输出),进程已按 PID 停掉(贴 `lsof -ti tcp:<端口>` 为空)。
4. 收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=` 原样贴;`# tests` 写成「本单量出的基线 + 本单新增 = 终数」。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 npm 脚本 / 常驻进程 / 运维动作 / 新 env 配置项 → `docs/handover-deployment.md` | ❌ | 不新增脚本与 env 键;本地 PG 只是本容器的开发环境,写进 `env-baseline.md` |
| 命令 / dev-prod 流程 → `docs/operations.md` | ❌ | 不改流程 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 `src/` 文件 |
| 其余(schema / 流程 / 玩家口径 / CHANGELOG) | ❌ | 无;CHANGELOG 由收口单写 |

## 5. 文件触碰面

- 写(提交):`scripts/scan-campaign-ledger.mjs` · `test/campaignLedger.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/env-baseline.md`
- 写(不提交,本机环境):主树 `.env` · 仓库外的 PG 数据目录
- **不碰** `src/` · `prisma/` · `public/` · 其余 `docs/` 与其余 `scripts/`

## 6. 规矩摘要

- 并行会话:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;本单与 T00′ 并行,T00′ 只写 `design-diff.md` 与 `extract/`,你不碰。
- 凡本单要写的 `docs/*.md`,**开工前逐份 `git status` 查**,在途的一份都不碰,退回并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。
- **安全红线**:密钥只进 `.env`,绝不进代码、种子、提交、日志、回报;要标识只用哈希前 8 位。不对 `betting` 库跑破坏性操作(首次 `db push` 建表不算,但**不带 `--accept-data-loss`**)。
- 判绿只认退出码:`cmd > f.log 2>&1; echo EXIT=$?`,不加 `head`(纪律 ①″)。守卫红了三不许一必须(②ᵈ)。
- 起进程只杀自己的 PID,禁 `pkill -f next` / `pkill node` 之类宽匹配(L-152)。PG 是常驻服务,**跑完不停**,后续单要用。

## 7. 验收方式

指挥官按协议 §8.3 核验:读 diff、逐条对第 4 节、在合并验证目录跑三绿、复跑 `--next D`;本单 T1,复证取号证伪 1 份。PO 不需要实机(无可见面)。
