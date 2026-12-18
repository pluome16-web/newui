# 云端环境基线(战役「新玩家前端 /v2 接入」T00 · 2026-12-18 量)

> 这台云端容器上「开发子代理一开工就能跑三绿和起站」所需的环境,以及后面每张单「基线 + 新增 = 终数」的起点。
> 只写键名与结论,**不写任何值**。原始日志在 T00 worktree 的 `.tmp-T00/*.log`(不入库)。

## 1. 数据库

| 项 | 值 |
|---|---|
| PG 版本 | PostgreSQL 16.15(Ubuntu 16.15-0ubuntu0.24.04.1),程序在 `/usr/lib/postgresql/16/bin` |
| 数据目录 | `/home/user/pgdata`(仓库外;`initdb -E UTF8 --locale=C.UTF-8`,本地 peer、TCP 走 scram) |
| 监听 | `listen_addresses = 'localhost'`,端口 5432,socket 在 `/var/run/postgresql` |
| 库 | `betting` · `betting_test`(属主角色 `betting`,带 CREATEDB,方便按需建一次性库 `betting_test_<任务号>`) |
| 库时区 | 两库都已 `ALTER DATABASE … SET timezone TO 'UTC'`(`.env.example` 末段要求的一次性动作) |
| schema / 种子 | 主树(`3535dc5`)对两库各 `npx prisma db push --skip-generate` 一次、`npm run seed` 一次;两库 `select count(*) from "Tenant"` 均为 1 |

⚠️ 系统里另有一个 Debian 默认簇 `16/main`(`/var/lib/postgresql/16/main`,状态 down,同样配 5432 端口)。**不要启动它**,会与上面这个抢端口。

## 2. `.env`(主树 `/home/user/newui/betting/.env`,权限 600,已被 `betting/.gitignore:18` 忽略)

由 `.env.example` 原样复制后只改值,键集与样例一致(28 个键;任务单写的「27 个」是用 `^[A-Z_]+=` 数的,漏了带数字的 `BACKUP_S3_BUCKET`)。worktree 里的 `.env` 是指向它的软链。

- **已设**:`DATABASE_URL`(本地 PG,库名 `betting`)· `CUSTODY_ENC_KEY` · `WATCH_TICK_SECRET` · `PAYMENT_WEBHOOK_SECRET`(三者 `openssl rand -hex 32` 现生成)· `TRUSTED_PROXY` · `DEFAULT_TENANT_SLUG` · `APP_URL` · `TZ`(后四项沿用样例值)
- **留空**:`PLATFORM_ADMIN_HOST` · `BACKUP_S3_BUCKET` · `AWS_ACCESS_KEY_ID` · `AWS_SECRET_ACCESS_KEY` · `RPC_URL_ETH` · `RPC_URL_ARB` · `TRONGRID_URL_TRON` · `TRONGRID_API_KEY` · `PROVIDER_FORCE_OFF` · `CRYPTOGAME_ORDER_RETENTION_DAYS` · `CRYPTOGAME_ORPHAN_REFUND` · `CRYPTOGAME_ALLOWED_IPS` · `ELITEHUBZ_DEMO` · `ELITEHUBZ_ALLOWED_IPS` · `APP_EGRESS_IP` · `ELITEHUBZ_DUP_RETURNS_502` · `ELITEHUBZ_ACCEPT_TEST_TX` · `PAYMENT_PROVIDER` · `ENABLE_MOCK_FIAT` · `BLOCKED_COUNTRIES`

⚠️ **Prisma 客户端不会自己读 `.env`**:共享 `node_modules/.prisma/client` 是在 `.env` 还不存在时生成的,生成物里 `relativeEnvPaths.rootEnvPath` 为 `null`。
后果:直接 `npm run seed` / `npx tsx scripts/…` 报 `Environment variable not found: DATABASE_URL`(Next 自己加载 `.env`,起站不受影响;`scripts/withTestEnv.mjs` 显式注入,也不受影响)。
本单的绕法是**显式传 `DATABASE_URL`**(从 `.env` 按键名读、不回显),没有重跑 `prisma generate`。

## 3. 基线(派单提交 `3535dc5` 原样内容,worktree `/home/user/wt/T00`)

| 命令 | 末行 / 结论 |
|---|---|
| `npm run typecheck` | `EXIT=0` |
| `npm test` | `# tests 9399` · `# pass 9375` · `# fail 7` · `# skipped 2` · `# todo 15`;`EXIT=1` |
| `npm run docs:check` | `docs:check 通过 — 清单与代码一致(124 模型 / 253 路由 / 630 lib)。` `EXIT=0` |

**`# tests 9399` 与仓库里记录过的数对不对得上**:`plan.md` 里最近一次记录是 `8057`(09-18 风控战役),但 changelog 分片里还有更晚的:`8879`、`8896 / fail 0 / todo 15`(09-28–09-30 分片)。
从 8896 到 9399 的 +503 落在 `docs/CHANGELOG.md` 收件区 09-30 之后到 10-11 的条目(每条都新增守卫文件)与远端同事的改动上 ——
本仓库历史被压成了一个导入提交(`05a4be3 Import betting folder`),**逐条归因做不到**;能对上的硬指标是 `todo 15` 与历次记录完全一致、`skipped 2`。判定:量级可解释,测量可信。

**7 条红,逐条判(纪律 ②ᵈ:不修,只判与登记)**:

| # | 守卫 | 红因 | 判定 |
|---|---|---|---|
| 2451 | `docsEvidenceSize`:docs/ 下不许有白名单外 > 300 KiB 的文件 | 本战役设计稿原件 `design-source/app.html`(4656 KiB)、`pc-h5.html`(8011 KiB)已提交 | **真红**(战役自己提交的大文件,不是环境) |
| 5358 | `preLaunchFixes2`:版本库里没有 > 2MB 的被跟踪文件 | 同上两份设计稿 | **真红**(同上) |
| 2452 | `docsEvidenceSize` 自清洁:白名单每条都必须仍然超标 | 白名单里的 `…/2026-09-08-注单编号与状态/verify/task-08/物证/合入后-npm-test.log` 不存在 | **环境原因**:`*.log` 被忽略,只活在原开发机磁盘上,导入新仓库时没带过来 |
| 7340 | `retiredMechanisms`:物证豁免放过的 `.log` 必须全在 docs/campaigns/ 下 | 「只扫到 0 个 .log —— 扫描面塌了」 | **环境原因**:同上,新克隆里 docs/ 下一个 `.log` 都没有 |
| 8196 | `stagedImportsResolve` ①:`git show HEAD:src/lib/clientIp.ts` | `path 'betting/src/lib/clientIp.ts' exists, but not 'src/lib/clientIp.ts'` | **环境原因(仓库形状)**:与 L-213 同一个病 —— 写死「项目根 = git 根」 |
| 8204 | `stagedImportsResolve` ⑨:全仓索引零误拒 | 「索引里取不到 scripts/ad2-fixture.ts」 | **环境原因(仓库形状)**:同上 |
| 8205 | `stagedImportsResolve` ⑩:索引批量读 | `m.get('src/lib/clientIp.ts')` 取不到 | **环境原因(仓库形状)**:同上 |

另有 15 条 `not ok … # TODO PO 2026-09-24 定先不拦`(ADR-54),计入 todo,不算红。

## 4. 起站冒烟

worktree 里 `npm run build:verify`(`EXIT=0`)→ `npx next start -p 3417` → `curl -s -o /dev/null -w '%{http_code}'`:首页 `200`,`/admin/login` `200`;随后按自己的 PID kill。

⚠️ 这台容器里 **`lsof -ti tcp:<端口>` 看不到任何套接字**(实测站点在听 3417 时它也是空的),拿它判「端口空」等于没判。
改用 `awk '$2 ~ /:<十六进制端口>$/ && $4=="0A"' /proc/net/tcp`(0A = LISTEN;3417 = `0D59`),为空才算端口空。

## 5. 新会话 / 容器重启后恢复环境

```bash
# ① 起 PG(常驻,跑完不停)
mkdir -p /var/run/postgresql && chown postgres:postgres /var/run/postgresql
runuser -u postgres -- /usr/lib/postgresql/16/bin/pg_ctl -D /home/user/pgdata -l /home/user/pgdata/server.log status \
  || runuser -u postgres -- /usr/lib/postgresql/16/bin/pg_ctl -D /home/user/pgdata -l /home/user/pgdata/server.log start
runuser -u postgres -- psql -tAc 'select datname from pg_database order by 1'   # 应含 betting / betting_test

# ② 确认 .env 在(只看在不在,不打印内容)
test -f /home/user/newui/betting/.env && echo ENV_OK
```

容器被**重建**(`/home/user/pgdata` 与主树 `.env` 都没了)时,按本文件第 1、2 节重做:`initdb` 到仓库外目录 → 建角色 `betting`(随机密码)与两库、两库设 UTC → 由 `.env.example` 生成 `.env`(只改第 2 节「已设」那几项)→ 主树对两库 `npx prisma db push`(不带 `--accept-data-loss`)与 `npm run seed`(seed 要显式传 `DATABASE_URL`,见第 2 节 ⚠️)。

## 6. 取号工具(L-213)

`scripts/scan-campaign-ledger.mjs --next D|L` 现在认得出本仓库形状:已提交来源的 ref 按 `master → origin/HEAD 指向的默认分支 → main` 自动取(本仓库取到 `main`),路径补上 `git rev-parse --show-prefix`(`betting/`),已提交来源读到 0 份 plan 时拒绝出号。本单收尾时输出 `D-664` / `L-214`,与工作树扫描一致。
