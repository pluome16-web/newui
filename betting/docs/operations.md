# 运维与本地流程

> 环境口径勘误（2026-09-13 用户确认）：当前 `wcc.fly.dev` 是测试版，Host 对应 FGG（test1）品牌；本文的 Fly 自动发布流程仍适用，但不代表它已作为正式运营环境。测试样本使用独立标签限定参与，不覆盖既有活动。

## 人工交互测试用例

给真人测试员的分阶段用例放在 `docs/testing/`:[第 1 阶段账本核心 + 后续阶段目录](testing/2026-12-26-交互测试用例-第1阶段账本核心.md),同目录的 `.xlsx` 供测试员填写。改了用例涉及的页面文字、限额或流程,两份要一起改。

## 2026-09-13 营销实机测试包

本次独立副本、启动与停止边界见 [交接文档](handover-deployment.md#本次本机营销验收实例2026-09-13)。人工清单见 [营销验收](reviews/UAT-2026-09-13-营销活动-操作清单.md)。通过 Tailscale 访问，未开放公网；不复用原目录 .next，不向 production 或 betting_test.public 推 schema。


> ⚠️ **先分清两条部署路径,本文大部分内容属于第二条**(2026-08-27 补,此前两份文档各说各的):
> - **正式生产 = Fly**(app `wcc`):推 master → Gitea Actions 测试闸 → 对齐数据库 → 发代码,
>   运维**不登录服务器**;进程由 Fly 托管,**不用 pm2、不用 `npm run deploy`**。
>   入口与顺序见 `docs/handover-deployment.md` §0。
> - **开发机与自托管实例**:本文的 dev/prod 共存、`npm run deploy`、pm2、本地 Postgres 这些节
>   只适用于这条路径。**别把它们写进给生产运维的文档**(handover-deployment 已明文)。

## dev 与 prod 不能并存(重要 · 开发机/自托管)

`next dev` 和 `next start` **共用 `.next` 目录**。先跑 dev(预览)、再想跑 prod,prod 会因 `.next` 被 dev 写脏而报 `MODULE_NOT_FOUND` 等 500。

预览(dev)之后恢复 prod,**首推 `npm run deploy`**(`scripts/deploy.mjs`:停 → 建 → 起;
检测到还有 next 实例存活时**硬闸拒绝构建**,完成后自证进程启动时间 > 构建时间):
```bash
npm run deploy    # http://localhost:3000
```
手写 `rm -rf .next && npm run build && npm run start` 降级为**确认无 next 实例存活时的兜底**。
它防的事故:2026-07-25 在 :3000 实例仍在运行时 `rm -rf .next`,导致 6 个后台页同时 Application error。
反之,跑过 prod 想回 dev,直接 `npm run dev` 即可(它会重建)。

**部署会先验再停(2026-08-05 加)**:`npm run deploy` 的顺序是 **验 → 停 → 建 → 起** ——
typecheck + 单测在停实例**之前**跑,不过就直接退出、**根本不停机**。
在此之前是「停 → 建 → 起」,构建失败时实例已经停了,于是站点起不来(08-05 兑现过一次)。
线上正躺着而检查因无关原因红时,用 `DEPLOY_SKIP_CHECKS=1 npm run deploy` 强行部署 ——
它会在成功输出里留一行「本次跳过了前置检查」,别让它变成默认用法。
**前置检查的失败有两种说法(2026-09-11 起)**:「X 未通过」= 检查跑完了、真的红;
「X 没跑完」= 子进程被杀 / 输出超过缓冲上限 / 命令不存在,**结论未知** —— 先照提示单独跑一次那条命令,
那边绿、这里红,就是部署脚本自己的问题。缘起:那天单测输出涨过 1MB,而脚本收输出的默认上限正好 1MB,
全绿的单测被报成「未通过」。现在每一处子进程的上限统一取 `scripts/deploySpawn.mjs`,
`test/deploySpawnBuffer.test.ts` 逐处钉着。
顺序本身被 `test/clientBundleSafety.test.ts` 钉住(挪到停机之后即红)。

## 服务日志:`logs/server.log`(2026-07-29 加)

`npm run deploy` 起的实例把 stdout/stderr **追加**写到 `logs/server.log`(此前是 `stdio:'ignore'`,
即什么都看不到)。三方回调逐条留痕(`[cryptogame] ← <动作> ip=<来源> <判定>`)——
外部对接排障必须有**我方独立证据**,不能只听对方口述"我调了"。

```bash
tail -f logs/server.log | grep cryptogame   # 联调期实时看对方打进来没有
```

**已知盲区**:路径写错(如少了 `/wallet` 一段)会被 Next 直接 404,**不经过路由代码,日志里看不到**。
所以「日志零条」只能推出「没打到正确路径」,推不出「完全没发请求」——两者要靠对方侧日志区分。

### 局域网联调:必须用 `http://`,不是 `https://`(2026-07-30 实测踩坑)

本机不跑 TLS,`3000` 端口只有 HTTP。对方用 `https://192.168.0.18:3000/` 访问会得到
**`ERR_SSL_PROTOCOL_ERROR`** —— 那不是「局域网不通」,是**协议用错**。
实测:服务监听 `*:3000`(所有网卡)、`http://192.168.0.18:3000/` 返回 200、
按 IP 访问时租户解析正常(页面渲染出真实游戏内容),对方服务器的回调也一直打得进来。

**同批修掉一个会让这件事「自己好不了」的配置**:我方原先**无条件**发
`Strict-Transport-Security`。这个头的语义是「本主机今后一年只准用 HTTPS」——
浏览器一旦记住,**再输 `http://` 也会被自己改写成 `https://`**,而我们没有 TLS,
于是每次都失败,清缓存/换标签页都没用。现改为**只有 `APP_URL` 是 `https://` 时才发**
(生产接了 TLS 照常发,安全等级不降),`test/walletGuards.test.ts` 两个方向都钉住。

> 原注释写的是「HSTS only meaningful over HTTPS; harmless otherwise」——
> **这个"harmless"是错的**,教训:安全头的副作用要按「浏览器会记住什么」来判,
> 不能按「这个头在当前协议下有没有用」来判。

**同批修掉的第二个坑:会话 Cookie 的 `Secure`。** 原判据是「生产构建一律加」,
而带 `Secure` 的 Cookie 在**非 HTTPS 页面会被浏览器丢弃**(`localhost` 除外)——
表现为「登录返回成功,但之后一直提示请先登录」。现改为**只有 `APP_URL` 明确以
`http://` 开头才关**(见 `src/lib/cookieSecurity.ts`,玩家端与后台共用)。
所以局域网联调时 `.env` 的 `APP_URL` **必须是 `http://`**,否则对方登不进去。

**给对方的话**(直接抄):
1. 地址用 `http://192.168.0.18:3000/`,**不要 https**;
2. 浏览器若已被钉住(输 http 自动跳 https),Chrome 打开 `chrome://net-internals/#hsts`,
   在 **Delete domain security policies** 填 `192.168.0.18` 点 Delete,再访问;
3. 若地址栏仍自动升级,是 Chrome 的 HTTPS-First 模式 —— 在报错页点「继续访问(不安全)」,
   或到 设置 → 隐私和安全 → 安全 里关掉「始终使用安全连接」。

### 三方联调排障脚本

| 脚本 | 作用 |
|---|---|
| `npx tsx scripts/cg-launch-probe.ts [游戏码] [玩家名]` | 走真实 launch 链路(我方 → 对方),看能否拿到 gameUrl |
| `npx tsx scripts/cg-raw-probe.ts <路径> '<json>'` | 直打对方接口,原样打印请求头/响应体(不经错误码翻译) |
| `npx tsx scripts/cg-inbound-probe.ts [基址]` | **扮演游戏方**按协议签名调我方回调,证明我方这条路通(回环恒放行,不受 IP 白名单影响) |
| `npx tsx scripts/cg-mint-tokens.ts [玩家名] [游戏码列表]` | 给游戏方批量铸 launch token(**TTL 1 小时**,对方开机那一刻现铸,别提前) |
| `npx tsx scripts/cg-daily-scan.ts [YYYY-MM]` | 逐日拉对方日单并与月单交叉核对(日单之和是否 = 月单) |
| `npx tsx scripts/cg-verify-rounds.ts [局数]` | 逐球订单 ↔ 我方扣款按**金额**对平(绝不按条数:对方一球一单、我方多球合并一笔回调)+ 打印开奖供人工比对行情。**验收 #11 的「复算」这一条对方接口下做不到**(种子未揭示),脚本显式报 ⏸ 阻塞、不计通过 |
| `npx tsx scripts/cg-repush-probe.ts [txRef]` | 验收 #8/#5:对已入账交易请对方补推,断言余额不变 / 无新增行 / 交易号仍单行 |
| `npx tsx scripts/cg-security-probe.ts` | 验收 #12:对方入站鉴权 —— 错签 1003 / 旧时戳·重放 nonce 1004(1009 需非白名单 IP,本机构造不出) |

## 重启 prod 之后:必查 worker 进程的两个心跳(2026-07-28 实测踩坑)

**所有周期任务都不在 next 进程里** —— 扫链入账、出款确认、每小时结算拉取、营销投递、
彩票开奖等全部 cron,由独立进程 `node scripts/worker.mjs` 每 15s POST
`/api/internal/watch` 驱动。**杀端口重启服务时它容易被连带杀掉**,死了没有任何报错,
表现为:充值不入账、结算不拉取、活动不发放 —— 全是静默停摆。实测踩坑:一轮 IP 白名单
联调反复重启 prod,worker 死了 2 小时才在体检时发现。

重启 prod 后固定跑一遍:
```bash
psql "postgresql://betting@127.0.0.1:5601/betting" -tAc \
  "SELECT key, (now() AT TIME ZONE 'UTC') - \"updatedAt\" FROM \"SystemState\" WHERE key='watch:lastTick'"
```
age 超过 1 分钟 = worker 死了,救活:`nohup node scripts/worker.mjs > /tmp/worker.log 2>&1 &`
(注意:`now()` 是本地时区、列存 UTC,不带 `AT TIME ZONE 'UTC'` 会看到恒差 8 小时的伪影。)
后台「服务状况」页也显示这个心跳,徽标见下方 pm2 段。

## 入口

- 玩家端:`/`、`/login`、`/register`
- 后台:`/admin/login`(独立会话 Cookie,玩家账号无法登录;后台 API 仅认管理会话)

## 后台权限模型(operator)

- 平台 vs 租户由 `operator.tenantId` 区分:**null = 平台后台**,**有值 = 租户后台**。判平台**一律用 `tenantId === null`(`adminScope.isPlatform`),不要用 `isSuper`**。
- 租户超管 = `isSuper` 标志 **或** 持有锁定的「超级管理员」角色(`TENANT_SUPER_ROLE_NAME`);两者都动态拥有全部**租户**权限(除平台专属 `tenants.manage`),**新增权限自动拥有,无需逐项勾选**。
  - 平台超管(tenantId null + isSuper)→ 全部权限(含 `tenants.manage`)。
  - 普通操作员 → 其角色 `permissions` 数组。
- **平台为租户创建管理员时,自动建一个锁定的「超级管理员」角色**(全部租户权限、不可编辑/删除)并赋予该管理员。该角色在角色列表显示为"系统角色",API 拒绝改名/改权限/删除/重名创建。
- 跨租户授权(改他租用户/提现/风控)只允许平台(`isPlatform`),租户超管也被限制在本租户。

## 后台域名分离(**生产必填**,env 驱动)

> 勘误(2026-08-12):本节标题原写「可选」。不设它 = 平台后台与租户后台**同域名、
> 共用一个会话 cookie**,域隔离整条不生效 —— 租户运营在自己的域名下就能打开平台后台的地址。
> 机制早就实现并接线了,缺的只有这个值,所以它属于「开关建好没开 = 没建」。
> 已改为生产必填并进部署指南的平台自检清单;**本地开发仍可留空**(那时分离自动关闭)。

设 `PLATFORM_ADMIN_HOST`(如 `admin.example.com`)后强制分离:
- 平台后台只能在该域登录;租户后台只能在各自租户绑定域(`TenantDomain.host`)登录。
- 平台操作员的会话在租户域失效,反之亦然(`src/lib/adminHost.ts`)。
- **未设置该 env 时不强制**(本地 localhost 默认混用,不受影响)。
- 本地体验分离:设 `PLATFORM_ADMIN_HOST=admin.localhost`,并把平台域指到 `admin.localhost:3000`、租户域用其绑定 host。

## 数据库

- 常用/生产库:`betting` —— **绝不**重置或跑破坏性迁移。
- 测试库:`betting_test` —— E2E / 任何可能清库的操作只在这里。
- 开发同步 schema:`npx prisma db push`;改完 `npx prisma generate`。
- 细节见 `prisma/CLAUDE.md`。

### 本地实例(开发机专用配置 — 防止数据丢失)

- 引擎:**homebrew `postgresql@16`**,数据目录 `/opt/homebrew/var/postgresql@16`(持久,**勿**用临时目录),端口 **5601**(已写入 `postgresql.conf`)。
- 连接:`postgresql://betting@127.0.0.1:5601/betting`(角色 `betting`,本地 trust 免密)。
- 托管:**brew services**(开机自启)。常用命令:
  ```bash
  brew services start postgresql@16     # 启动(自启)
  brew services restart postgresql@16   # 重启
  brew services list                    # 看状态
  ```
- 若 `postmaster became multithreaded` 报错(手动 pg_ctl 时):带 `LC_ALL=en_US.UTF-8` 启动。
- 重建(角色/库不存在时):
  ```bash
  psql -p 5601 -U $(whoami) -d postgres -c "CREATE ROLE betting LOGIN SUPERUSER;"
  psql -p 5601 -U $(whoami) -d postgres -c "CREATE DATABASE betting OWNER betting;"
  psql -p 5601 -U $(whoami) -d postgres -c "CREATE DATABASE betting_test OWNER betting;"
  npx prisma db push && npm run seed
  ```

## 常用命令

```bash
npm run dev          # 开发
npm run typecheck    # tsc --noEmit
npm test             # 纯逻辑单测
npm run build        # prisma generate + next build
# ↑ typecheck / test / build 过本机重活闸:同一时刻只跑一件,别的在跑就排队(每 30 秒报一次在等谁);
#   退出码 75 = 排队超时(默认 7 分钟)命令没跑,不是没过。口径见 scripts/heavyGateSpec.mjs
npm run start        # 生产
npm run deploy       # 停→建→起(有 next 实例存活时拒绝构建;开发机/自托管专用 —— 正式生产走 Fly CI,见本文顶部)
npm run seed         # 种子数据
npm run gen:xpub     # 离线生成充值托管 xpub(只读公钥)
npm run worker  # 平台唯一定时心跳:扫链(充值到账+出款确认) + 全部定时任务(返水/优惠/对账/三方/风控)
npm run payout:signer# 租户出款 signer(持私钥自动签发,单实例;演示环境 wcc 上由 fly-worker.mjs 在 worker 机器拉起,本机别再开,见 ADR-55)
npm run report:worker# 分布式实例上报 worker(仅 DEPLOYMENT_MODE=instance)
npm run gen:license-key # 生成中心 license Ed25519 密钥对(私钥→中心 env,公钥→实例)
npm run instance:setup  # 分布式实例初始化:建单租户+超管+打印接入清单
npm run geoip:import    # IP→国家数据集(首次必跑 + 每月重跑;不跑归属地恒为空且零报错)
npm run geoip:backfill  # 给存量用户补归属地(幂等;依赖会话记录,30 天前注册的补不了)
npm run prisma:push     # 同步 schema —— **本项目唯一的 schema 同步方式**
```

> ⚠️ `prisma:migrate` / `prisma:migrate:dev` 是脚手架留下的,**本项目不用 migrate**
> (`prisma/migrations` 目录不存在)。在有数据的库上乱跑 migrate 是危险动作。
>
> **完整的命令分类(一次性 / 常驻 / 周期性 / 危险)与首次部署顺序见
> `docs/handover-deployment.md`** —— 那份是给接手的人看的入口,本文件是按主题的细节手册。

> 测试库:`betting_test`(通用 E2E / 联调时当中心库)、`betting_test_instance`(实例模式专用,含捕获触发器)。生产 `betting` 永不做破坏性操作。

### 证伪与 E2E 改前改后:两个公共脚本(2026-09-28)
对账优化战役 12 张卡里 8 张各自手写了临时脚本(证伪 `falsify.sh` 7 张、E2E 改前改后 `run-e2e.sh` 3 张),收成下面两份,**别再手写**。

**证伪一键跑 `scripts/falsify.mjs`** —— 临时改一处代码,跑一条窄测试,无论成败(含 Ctrl-C / 被 kill / 命令起不来)都用原字节恢复并逐字节核对:

```bash
node scripts/falsify.mjs --name 边界放宽 --file src/lib/snapshotAgeSpec.ts \
  --find '< 60_000' --replace '<= 60_000' \
  --run 'npx tsx --test test/snapshotAgeSpec.test.ts' --log <scratchpad>/falsify-边界放宽.log
```

- `--find` 必须在文件里**恰好出现 1 次**,否则不改、退出码 3。`--run` 不许是全量单测(`npm test` / `test/*.test.ts`),只跑盯着这处改动的单文件单测或单条 E2E(E2E 写成 `node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-xxx.ts`)。`--cwd` 可选,在别的工作区跑测试时用。
- **看日志末两行下结论**:`VERDICT=证伪成立(测试红了)` / `VERDICT=证伪不成立(测试仍绿)` / `VERDICT=判不了(…)`(命令起不来或被打断 —— 不许当成「成立」),下一行 `EXIT=<测试命令退出码>`。
- 本脚本自己的退出码**只说恢复**:0 = 已恢复且逐字节一致,2 = 没恢复成(会大声报错,磁盘备份在 `<日志>.backup`,人工 cp 回去)。`kill -9` 救不了,下次开跑发现备份还在会拒跑。

**E2E 改前改后 `scripts/e2eRun.mjs`** —— 每条经 `withTestEnv.mjs` 跑(库址只能是 `betting_test`,本脚本不读 `.env`),顺序跑、各落一份日志(末行 `EXIT=`),打汇总表:

```bash
node scripts/e2eRun.mjs --phase before --out <scratchpad>/e2e e2e-deposit-credit e2e-withdrawal-concurrency
# …改代码…
node scripts/e2eRun.mjs --phase after  --out <scratchpad>/e2e e2e-deposit-credit e2e-withdrawal-concurrency
node scripts/e2eRun.mjs --compare before after --out <scratchpad>/e2e   # 对照表 + 「新红 / 不再红」的 ✗ 行
```

- 要连测试实例的 HTTP E2E 加 `--base-url http://localhost:<端口>`(只设子进程的 `BASE_URL`)。✓ / ✗ 数按「行首是 ✓ / ✗」的断言行计,✅ / ❌ 总结行不计。
- 任何一条 EXIT≠0,本脚本退出码 1 —— 改前阶段红是常态,**看表,不看退出码**。

## 进程守护(pm2 — 开发机/自托管实例必须,防"崩了没人知道";Fly 生产不用它,进程由平台托管)

**根因**:扫链 worker 曾崩溃 2 天无人发现 → 充值停止到账。常驻进程**必须**有守护:崩溃自动重启 + 开机自启。

配置见根目录 `ecosystem.config.js`(单实例约束已锁:signer/report/watch 均 `fork` + `instances:1`,勿 cluster)。
```bash
npm i -g pm2
npm run build                                        # 先出 prod 构建
pm2 start ecosystem.config.js --only bs-app,bs-watch # 中心托管:app + 扫链
pm2 save && pm2 startup                              # 持久化 + 开机自启(执行它打印的命令)
pm2 status / pm2 logs bs-watch                       # 查看
# 自托管实例额外:--only bs-app,bs-watch,bs-report,bs-signer
```
**改完代码重建后必须 `pm2 restart bs-app`**,否则 `next start` 仍服务旧 `.next` → 前端报 `(0, l.xx) is not a function`(见本文件顶部 dev/prod 红线)。

`ecosystem.config.js` 给每个进程注入 `SUPERVISOR:'pm2'`,进程会在心跳里自报守护态,**服务状况页每张卡显示「受守护 · pm2 / 未守护」**徽标(答"崩了会不会自动重启")。手动 `npm run …` 启动的进程无此 env → 显示「未守护」(正常)。systemd 部署则在 unit 里设 `Environment=SUPERVISOR=systemd`,徽标显示「受守护 · systemd」。

## Schema 变更发版清单(self-host 必读)

改了 `prisma/schema.prisma` 后:
1. `npx prisma generate` + **betting 与 betting_test 两库都 `db push`**(开发机)
2. **self-host 实例:在实例库单独 `prisma db push` / `migrate deploy`**(`scripts/instance-setup.mjs` 只做租户+操作员 seed,**不做 schema 初始化**)
3. ⚠️ **实例进程必须重启** —— `installCaptureTriggers` 由 `report/route.ts` 的**进程内 memo** 守护,一个进程只跑一次。不重启则新表**没有 `zz_outbox` 触发器 → 静默不上报中心**,排查成本极高。
4. `npm run docs:sync` + 回写 `data-model.md`

## L1 统一发放(营销体系 阶段 0)—— 双轨已于 2026-07-25 退役

**发放只有一条路径**:签到 / VIP 礼金 / 推广返佣(计提+领取+里程碑)/ 打码返水领取,
以及 L3 规则引擎的三个执行器,**全部经 `src/lib/rewards.ts` 的 5 原语**。
原来的 `tenant.config.rewardsV2` 开关与 `rewardsSwitch.ts` 已删除,不再有 v1 分支可切回。

> 退役前的实际状态值得记一笔:生产上 `rewardsV2` **一直是 null** —— 也就是阶段 0 建的
> 预算护栏与统一幂等,对这四个子系统**从来没生效过**,发放也不进 `RewardGrant`
> (不受预算约束、不出现在统一发放记录与活动 ROI 里)。而这件事此前只在 roadmap 里留了
> 一行「遗留」,没有任何会变红的东西盯着它。**判据:双轨开关的默认值就是它的真实状态 ——
> 「建好了但没开」和「没建」在生产上没有区别。**
> 守卫:`e2e-rewards.ts` 钉住四个子系统文件不得出现裸 `postJournal`,且 `rewardsSwitch.ts` 必须不存在(该开关已退役删除)。

**存量回填**(`scripts/rewards-backfill.ts`,默认 dry-run,`--apply` 写入,可反复跑):
退役时已对生产执行(test1:VIP 4 条,其余为 0)。它**不是**防重复发钱的手段 —— 域内锚点
本来就拦住了;它买到的是「`RewardGrant` 成为完整审计表」与「域表将来被归档/裁剪时仍有第二锚点」。
签到有意不回填(ADR-22):历史无逐日记录、金额只能反推,由 `lastCheckinAt` 双判据兜住。

**预算须知**:机制预算(`mech:checkin` / `mech:referral` / `mech:referral_milestone` / `mech:vip`)
默认**全部无限额** —— scope 档「未配置 = 无限额」,与规则档的「未配置 = 停发」正好相反,
所以退役切换**不会导致停发**;但反过来说,不去「系统配置 → 营销预算」配额度,护栏等于没开。
额度语义 = 累计毛发放额(只增不减,没收/过期不回冲)。

**回归命令**:任何涉及营销/发放的改动,收尾跑 `npm run test:rewards`。

## L2 事件总线(营销体系 阶段 1)—— 双轨已于 2026-07-25 退役

**接线只有一条路径**:推广返佣计提 / 推广里程碑 / 实时返水,全部由 `promoSubscribers.ts`
的订阅者驱动,直调分支与 `tenant.config.dispatchV2` 开关(及 `dispatchSwitch.ts`)已删除。

> 退役前的状态与 L1 同款:生产上 `dispatchV2` **一直是 null**,三个订阅者从没走过总线。
> 但性质不同 —— 直调调的是同一个领域函数,功能正确,少的是重试与可观测,**不是护栏被绕过**。
> 真正严重的是配套的观测陷阱:gate 关着时订阅者 `return`,**投递行照样标 `done`**,
> 生产实测 `done 17` 里一条都没处理过。gate 删除后 `done` 恢复原意。

**投递档位**:里程碑 = immediate(玩家期望即时到账);返佣与返水 = batch,由 `promo-dispatch`
job 每 15s 一轮 —— 计提延迟 ≤15s,这是设计不是缺陷。**这个 job 停了就是静默停发**,
`SystemState['cron:promo-dispatch']` 是它的心跳。

**守卫**:`scripts/e2e-promo-wiring.ts`(在 `npm run test:rewards` 聚合器内)跑真事件 →
真投递 → 真领域效果。它是退役时补的 —— 此前这条链**零覆盖**,把订阅者掏空全量回归照样绿。

## 营销发放(L3 规则引擎 · 单轨)runbook —— 双轨已于 2026-07-24 退役

> 历史:阶段 0–2c 的双轨切换 runbook(promoRulesV2 开关 / 影子 7 天零 diff gate / 四眼切换 /
> 回退反向搬运 / 周期口径过渡闸)已随双轨退役整段移除,细节见 `docs/CHANGELOG.md` 2026-07-23/24
> 各条。当前世界只有一条路径:

- **充值奖励**:`promo-executor`(immediate 订阅,**无租户开关** —— 不需要接线,任何租户有
  ACTIVE EVENT 规则即发)。
- **返现**:`promo-sweep-settle` job 每小时结算上一完整周期(SWEEP 规则)。
- **手动发放**:营销活动页对 INVOCATION 规则点「给指定用户发放」。

**上新活动**(2026-09-11 起走积木台):后台「营销管理 → 营销活动」→「新建活动」→
把积木拖进五条轨道(触发 / 条件 / 任务 / 奖励 / 出款)→ 底栏填名称、起止时间、限领、**活动预算** →
右栏「还缺什么」清零 → 点「确认并保存」,先看一张**资金要点**卡(第一行说清这条活动的参与者
提现要不要人工稽核),确认后存为草稿 → 回列表点「启用」。
**预算必须填**(rule 档 fail-closed:不配一分不发),不填也不许启用 —— `transitionPromoRule` 的激活闸会拦。
也可以在积木台顶部那一行说一句话让 AI 摆好:**绿色积木**是你原话说过的,**黄色**是它替你补的,
黄的要逐块点一下头才让提交;预算它不猜。
⚠️ **勘误(2026-09-11)**:本段原写「四步向导(①活动类型 ②奖励设置 ③打码规则 ④活动预算)」——
四步向导与模板层已整体删除(PRD `2026-09-11-promo-block-builder` 批 1)。

> 2026-07-25 起菜单叫「营销活动」(原「营销规则」)。代码/表/API 仍是 `promoRule`
> —— 内部名与产品名分离是有意的,改产品名不牵动 schema。

**止血**:活动行「暂停」,全实例 ≤10s 生效(缓存版本 bump 实测 ~2s)。没有整体回退 ——
双轨已删,回退无处可回;逐个活动暂停、「退回草稿」改配置再启用即可。

**监控信号**:`promo.exec.anomaly` 事件(budgetUnconfigured / triggerMismatch / rejected /
invalidRules / riskBlocked 任一 >0)· `promo-sweep-settle` job summary 的 `failed`/`tenantErrors`。

## 部署配置清单(平台 / 租户)

**全量清单见 `docs/deployment-config.md`**(自动生成,与代码同源)或后台「部署指南」页
—— 平台版含全部配置项 + 各租户完成度,租户版只含租户自己的项且每项可点击跳转(两版计数见 `deployment-config.md` 顶部,自动生成)。

一句话分工:
- **平台**:基础设施与安全边界(数据库 / 密钥 / 区块链节点 / 游戏供应商凭据)+ 建租户 + 常驻进程;
- **租户**:自己的经营参数,**全部在租户后台**,无需碰服务器 —— 只有开自动出款签名器时,
  才在自己主机配几个变量(私钥永不上平台)。
  **演示环境 wcc 例外**(ADR-55):签名器在 Fly worker 机器上跑。看它:`fly logs -a wcc`,找 `[signer]` 与 `[fly-worker]` 开头的行
  (`[fly-worker] 未配置签名器` = 缺密钥没起;`意外退出 … 后重启` = 在崩溃重启)。服务状况页签名器卡变红时照这里查,
  **不要照卡片提示在本机起签名器**(那就成了两个签名器同时跑)。

新增配置项时:改 `src/lib/deploymentConfig.ts` 一处,页面与文档同步;
漏登记会被 `npm test` 拦下(守卫与代码实际读取的 env 逐个对账)。

## cryptogame 游戏方接入(环境变量与运维)

平台统一签约 + 聚合分发(PRD `prd/2026-07-25-cryptogame-integration.md`)。`.env` 配置:

| 变量 | 说明 |
|---|---|
| `CRYPTOGAME_OPERATOR_ID` / `CRYPTOGAME_SECRET_KEY` | 对方签发的凭据(未配时:回调 5000、launch 优雅报"未接入") |
| `CRYPTOGAME_API_BASE` | 对方 Provider API 根地址(沙箱/生产) |
| `CRYPTOGAME_CURRENCY` | 默认 `USD`;等问题清单 Q7 答复定版 |
| `CRYPTOGAME_ALLOWED_IPS` | 回调入站 IP 白名单(逗号分隔);不配不启用。⚠️ 直连拓扑下可被伪造 `X-Forwarded-For` 绕过(2026-07-28 实测)——主闸是 HMAC 签名,上线经反代丢弃客户端 XFF 后才是硬闸 |
| `CRYPTOGAME_ORPHAN_REFUND` | **孤儿扣款自愈开关 —— 2026-07-29 已开启(=1)**。代码默认关;用户 07-25 定「联调期开」,07-29 执行。开启条件已满足(07-25 对方书面确认「被判失败的下注绝不会成局」)。放行位只有一个:对方 `order/final-state` 回 `refundable=true`;查不到结论(网络/异常)一律不退(fail-closed)。落库满 15 分钟才查、超 48 小时不再管、每轮最多 200 笔;重复扫描靠 `(provider, txRef)` 唯一约束天然不双退。**上生产前复核一次**(实跑一轮验证后) |

- 回调地址(给对方登记 walletBaseUrl):`https://<平台域名>/api/integrations/cryptogame/wallet`
- **联调第一步:契约实测** `npx tsx scripts/cryptogame-contract-probe.ts [YYYY-MM-DD]`
  —— 用我方生产代码(而非手写探针)打对方沙箱,逐字段比对真实格式。**先跑它再跑业务用例**:
  对方文档与实现已出现过五处不一致,其中一处(签名串)就是靠这个脚本当场判掉的。
- ⚠️ **反向代理不许改写这条路径**(剥前缀/重写/补尾斜杠)。签名串里含请求路径(2026-07-27 与游戏方定版),
  服务端看到的路径与对方签名时不一致 → **全部回调验签失败**,而报错只显示「签名错误」,极难定位。
- 对账后台页已落地:`/platform/provider-settlement`「游戏方结算」(平台身份)。对账 CLI 保留作
  CI/排障入口:`npx tsx scripts/cryptogame-recon.ts [YYYY-MM-DD]` ——
  逐笔勾对 + 三类差异清单 + 分租户 GGR 拆账;有差异退出码 2。
- 孤儿自愈由调度器 job `cryptogame-orphan-sweep`(10min)执行,双闸:凭据未配 no-op、开关未开 no-op。
  另有 `cryptogame-daily-statement`(每小时):补拉日对账单 + 重算我方快照。
- nonce 防重放已落 Postgres(`ProviderNonce` 表,插入撞主键即重放;2026-08-25 §3.1),多实例安全。勘误:原写「进程内存、多实例前要换共享存储」,已完成。

## 后台页面的实机验收(测试实例 + 程序化会话)

> **本节的方法同样适用于玩家端页面**,判据与配方见下方「玩家可见面」。标题保留原名
> 是因为 `CLAUDE.md` 与 `change-discipline.md` 都按这个名字指过来。

**为什么需要**:后台页在 `pageGuard` 后面,没会话进不去。于是它常常只被验到服务层函数,
而 **HTTP / zod / adminScope 鉴权 / 审计写入** 四层被绕过 —— 更要命的是**渲染层完全没被看过**。
实测教训:常量里写了 markdown `**累计毛发放额**`,经 API 原样进 antd `<Text>`,页面上显示成
**字面星号**;typecheck、单测、服务层 E2E、HTTP 层 E2E **全绿也发现不了**,只能靠看。

### 三步

> ⚠️ **动手前先定「验哪一类」**(2026-09-09 T100 补,展开在本节末尾那条勘误里):
> 下面这三步建的是**生产**包,它能验布局 / 文案 / 交互 / 落库,以及**结构类**水合失败;
> 但**属性类水合失败与所有库告警(antd 弃用、`useForm 未连接`)在生产构建里一个字都不打**。
> 要做③那条「零 console 报错」,**得另在 `next dev` 上跑一遍**(两者不许并存)。

**⓪ 先建到隔离目录,别碰生产的 `.next`**(2026-08-11 补)

生产实例正开着时 `npm run build` 会把共用的 `.next` 弄成没有 BUILD_ID 的半成品,站点当场起不来
(2026-08-03 实撞)。于是「验收」和「别把线上搞挂」变成二选一,结果就是验收被跳过。
`next.config.mjs` 的 `distDir` 现在读 `NEXT_DIST_DIR`(**不设时行为完全不变**):

> ⚠️ **`NEXT_DIST_DIR` 只隔离了 `.next`,没有隔离 `node_modules`(2026-08-17 实撞)。**
> `npm run build` 的第一步是 `prisma generate`,它会**重写 `node_modules/.prisma/client`**
> —— 那是所有实例共用的一份,`NEXT_DIST_DIR` 管不到。当天用隔离目录构建之后,
> :3000 上那个跑了三天的生产实例**进程没了**(`.next` 完好、BUILD_ID 在、数据无损,
> 纯粹是进程退出),最可能就是它正用着被替换掉的查询引擎二进制。
> **判据推广:「我把 X 隔离了」不等于「这条命令只碰 X」—— 先列一遍这条命令还会写哪些共享路径。**
> 处理:验收构建之前,要么接受本地实例可能需要重起,要么先停掉它;
> 重起就是 `npm run deploy`(它会重新构建 + 起 :3000),**这一步是用户的动作**。

```bash
NEXT_DIST_DIR=.next-verify npm run build   # 生产那份一个字节都不动
```

> ⚠️ **它还会改一个被跟踪的文件:`tsconfig.json`**(2026-09-18 实撞,同一条判据的第三例)。
> **`next dev` 带 `NEXT_DIST_DIR` 起验收实例时一模一样**(同日第二次撞到,所以这条不只针对 build)。
> `next build` / `next dev` 会把 `<distDir>/types/**/*.ts` 自动加进 `include`,于是隔离构建完成后
> 工作树里多一行 `".next-verify/types/**/*.ts"`。它**不报错、也不影响任何验证** ——
> 危险在于**下一次提交会顺手把它带进去**(而共享工作树上别人 `git add` 自己的路径时
> 更容易连着交走),而那一行指向一个只在某个人机器上存在过的目录。
> **收尾时把它删掉**(手工删那一行,别 `git checkout tsconfig.json` —— 这棵树上常有
> 别人的在途改动,见 `change-discipline` ②⁵);构建完顺手 `git diff --stat -- tsconfig.json`
> 确认为空。顺带把隔离目录本身删掉(`rm -rf .next-verify*`)。
> **判据仍是上面那一条**:「我把 X 隔离了」不等于「这条命令只碰 X」——
> 这条命令会写 `.next-verify`(隔离了)、`node_modules/.prisma`(没隔离)、
> `tsconfig.json`(没隔离,而且**它在版本控制里**)。

启验收实例时同样带上 `NEXT_DIST_DIR=.next-verify`。

> **验收实例要在普通终端里起**,不要写进 `.claude/launch.json`:预览面板的 shell 跑在沙箱里,
> 读不到仓库的 `.env`,而 `DATABASE_URL` 取空之后**会盖掉** Next 自己从 `.env` 读到的真值,
> 表现是整页 500、日志里写「DATABASE_URL resolved to an empty string」(2026-08-11 实撞)。

**① 另起一个指向 `betting_test` 的实例**(生产实例不受影响;两个 `next start` 共用同一份
只读 `.next`,安全 —— 禁忌是 `next dev` 与 `next start` 并存,见本文首节)

```bash
DATABASE_URL='…/betting_test?schema=public' PORT=3001 NEXT_DIST_DIR=.next-verify npm run start
```

**② 程序化签发会话**(与 Playwright 的 storageState 同一手法,**全程不涉及密码**)。
口径照抄 `src/lib/adminSession.ts`:随机 token → 存 sha256 → cookie `bs_admin_session`。

**不要再自己写夹具脚本**(2026-09-21 起收成两份公共脚本:此前每张后台页修补单各重写一份
「租户 + 操作员 + 角色 + 会话 + 清理回查」,环境包装还有逐字节相同的两份)——
`scripts/withTestEnv.mjs`(环境包装)+ `scripts/adminLiveFixture.ts`(夹具 up / down / check)。最短的可复制例子:

```bash
# spec:租户超管 A、带 audit.view 的角色 B、平台操作员 P。权限键写错会当场拒绝(写错的键不报错,只会让人静默没有权限)
echo '{"roles":{"r":{"permissions":["audit.view"]}},"operators":{"A":{"super":true},"B":{"role":"r"},"P":{"platform":true,"super":true}}}' > <被忽略的位置>/spec.json
# 建夹具:先按前缀清一遍再建;token 写进 --out(不打印),该文件放仓库之外或被忽略的路径,用完删
node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts up --prefix myfx- --spec <被忽略的位置>/spec.json --out <被忽略的位置>/tokens.json
# 验收实例(端口自己挑,并行会话之间错开);浏览器里设 cookie bs_admin_session=<tokens.json 里对应操作员的 token>
node scripts/withTestEnv.mjs -- npx next dev -p 3200
# 收尾:只按前缀 / 自己的租户 id 清,并回查「任何带 tenantId 列的表」;任一残留非 0 就以退出码 1 结束并点名那张表
node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts down --prefix myfx-
```

- `withTestEnv.mjs` 从**主工作树**的 `.env` 按键名读几项(白名单写死,不 source、不打印、不落盘),把库址换成
  `betting_test`,并置空 `PLATFORM_ADMIN_HOST`(见下面那条 ⚠️)。库名不是 `betting` / `betting_test` 就中止(退出码 3)。
- 夹具脚本自己也拒绝非 `betting_test` 的库(全仓统一的启动闸,退出码 1;库名相似但不恰好是 `betting_test` 的,如 `betting_test_x`,退出码 2;两层都排在构造数据库客户端之前,没有任何库连接尝试);前缀必须小写字母开头、至少 3 位。
  **前缀是并行会话之间的命名空间**,别用互为前缀的两个。
- 想只数不删:`... adminLiveFixture.ts check --prefix myfx-`(夹具行也会被数,所以 `up` 之后必然非 0、`down` 之后应为 0)。
- 操作员默认 `twoFactorEnabled: true`(否则被强制两步验证挡成一屏红字)、`mustChangePassword: false`;spec 的全部字段写在 `scripts/adminLiveFixture.ts` 文件头。
  守卫 `test/adminLiveFixture.test.ts`(库址判定两个方向 · 包装脚本不回显任何值 · 夹具源码不许出现无条件批量删除)。

⚠️ **算子要按页面实际需要配全权限**。踩过:只给了 `marketing.manage`,而 `/admin/config` 页
要的是 `settings.manage` → 被重定向,还在 console 留下两条 Server Components 报错
(那是 `pageGuard` 正常拒绝,不是缺陷 —— 判断前先开新标签做干净对照)。

⚠️ **验收实例要带 `PLATFORM_ADMIN_HOST=`(置空)起**(经 `scripts/withTestEnv.mjs` 起的已经替你置空),否则**会话签发全套做对了也一路 401**
(2026-09-05 T14 实撞,查了三轮)。`getOperator` 的最后一道是**域名隔离**
(`operatorMatchesContext`):`.env` 里设了 `PLATFORM_ADMIN_HOST` 时它是**开着的**,
而验收实例访问的是 `localhost:3001` —— 那个 Host 解析不到任何租户,于是租户算子被判定为
「不在自己的后台域上」,`getOperator` 返回 null。**表现与「token 错了」一模一样**
(都是 `请先登录` + 401),而会话行在库里查得到、`tokenHash` 也对得上,
所以第一反应必然是去查签发那一步 —— 那是查不出东西的。隔离本身按设计在 env 未设时关闭
(见 `adminHost.ts` 文件头),所以置空即可,不必改代码。

⚠️ **`npm run build` 不能用来建验收产物,即使带了 `NEXT_DIST_DIR`**(同日实撞的另一条):
它的 `prebuild` 会**重写 `docs/`**(docs:sync / 部署配置),
并行会话有在途的新文件时会把**别人的文件名写进文档**;`prisma generate` 又会重写
所有实例共用的 `node_modules/.prisma/client`(本节开头那条 2026-08-17 的坑)。
两样都绕开的写法是**直接调 next**,收成了 `build:verify`(2026-09-14 起过本机重活闸 ——
手敲 `npx next build` 会绕过闸,而一次构建就要吃掉几个 GB 内存):

```bash
NEXT_DIST_DIR=.next-verify npm run build:verify    # 不跑 prebuild、不跑 prisma generate
```

前提是**没动过 schema**(动了就必须 generate,那时请按开头那条先停本地实例)。
2026-09-05 实测:这么建的时候 :3000 上那个生产实例全程没掉。

> ⚠️ **内置浏览器面板被隐藏时,页面根本不渲染** —— 截图 / 滚动 / hover 一律超时
> (2026-09-06 T15 实撞:面板一被折叠,`computer:screenshot` 就 30s 超时,而
> `read_page` / `get_page_text` 仍然能用,所以**很容易误判成「页面挂了」**)。
> 退路是**本机 Chrome headless + CDP**,不依赖面板可见,还能做面板做不到的两件事:
> 注入会话 cookie、用 `Emulation.setEmulatedMedia` 切 `prefers-color-scheme` 出昼夜两张。
> 可直接照抄的样板:`scripts/t15-shots.mjs`(出图)与 `scripts/t15-console-check.mjs`
> (零 console 报错 —— 专抓水合失败那种「页面看起来完全正常」的缺陷)。
> 配套的夹具脚本 `scripts/t15-verify-{session,integration}.ts` 演示了两条纪律:
> 程序化签发会话(不碰密码)、平台级单例行**进门拍快照出门原样放回**。
> ⚠️ 快照要用**改动前那一刻**那一份 —— 同一轮里拍第二次快照再拿它复原,
> 复原到的是「已经被自己改过」的状态(本轮实撞,与「证伪备份必须新鲜」同一个病)。

**③ 浏览器里设 cookie 再进页面**,然后逐项看:布局/文案/状态标签 → 交互(输入→保存→toast→
回显)→ 落库与审计 → 非法输入被前端拦下 → **干净加载零 console 报错**。


> **配套(2026-09-09 补):后台的「已接受」清单只有一份,在 `test/adminAntdDeprecations.test.ts` 的 `ACCEPTED`。**
> 验收时控制台里出现的 antd 弃用告警,**对着那张表看**:表里登记过的算已接受(当前只有
> `addonAfter`/`addonBefore` 那一条,理由与排期写在表里),**其余一律当场处理**。
>
> ⚠️ **勘误(2026-09-09 T100)**:上一行原写「当前只有 **`InputNumber`** 的 `addonAfter`/`addonBefore`」。
> `Input` 上的那两个 prop **同样被弃用**(antd 5.29.3 两处各有一张 `Space.Compact` 映射表:
> `lib/input/Input.js:71-75` 与 `lib/input-number/index.js:37-38`),实测 `/admin/reconciliation`
> 打出的原文就是 `[antd: Input] addonBefore is deprecated`。**登记与「不迁」的结论都没变**,
> 变的是别照旧说法以为「`Input` 上可以放心新写」——那会多一条常驻告警。详见 `ACCEPTED` 里的同款勘误。
> 别在脑子里维护这份清单 —— 「这条我记得是老的」正是把真报错放过去的那句话。

> ⚠️ **「零 console 报错」这条判据会被一条常驻报错废掉,而它看起来只像一条老问题。**
> React 18 的**水合不匹配**警告是**一次性的**(`react-dom` 里模块级的 `didWarnInvalidHydration`,
> 同一次页面加载**只报第一条**)。2026-09-09 实撞:后台外壳有一条常驻的
> `Prop className did not match`,于是**后台每一页上其余的水合问题一条都不出现** ——
> 这条判据事实上关着。修掉外壳那条之后当场冒出被它盖着的第二条。
> **做法两条**:① 看到水合报错先修最外层那条,**修完再看一遍**(「只剩一条」不等于「只有一个问题」);
> ② 报错是**每次页面加载**重置一次,所以要**逐页刷新逐页看**,不要在同一个标签页里翻历史 ——
> 控制台里的旧条目会让人把别的页面的问题记到这一页头上。

> 🔴 **勘误(2026-09-09 T100)—— 这一条不改的话,照本节做的人会全绿地白验一遍。**
>
> **旧说法(留痕,别删)**:水合不匹配「**生产**构建下只留一个压缩错误码(#418/#423),
> 页面看起来完全正常,**只有打开控制台才看得见**」。本节整套配方也是照它写的 ——
> ⓪①两步建的是**生产**包(`next build` + `next start`),③ 才让你去扫控制台。
>
> **它对「结构 / 文本」类是真的,对「属性」类是假的** —— 属性类在生产上**一个字都不打**。
> 三类各自的可见性(React 18.3.1 / antd 5.29.3 实测):
>
> | 类别 | 生产构建(`next build` + `next start`) | 开发构建(`next dev`) |
> |---|---|---|
> | **结构**不匹配(标签对不上、少一个闭合、多一个节点) | **有** —— 压缩错误码 **#418** | 有,带完整信息 |
> | **文本**不匹配(同一节点两边文字不同) | **有** —— 压缩错误码 **#425**(经 #423 上报) | 有,`Text content did not match. Server: … Client: …` |
> | **属性**不匹配(`className` / `style` / `title` …) | **一个字都不打** —— React 默默把属性改对,不报错、不重画 | `Prop 'X' did not match. Server: … Client: …` |
> | **库告警**(antd 弃用、`useForm 未连接`、rc-* 的 warning) | **一个字都不打** | 有 |
>
> **所以**:③ 那条「干净加载**零 console 报错**」**必须在 `next dev` 上做**。
> 在生产实例上扫,只能证明「没有**结构类**问题」——**这不是零价值,但它证明不了**属性类与库告警,
> 而后台外壳那条把整单引出来的缺陷(`Prop className did not match`)**正是属性类,
> 从来没在生产上出现过**。⚠️ 生产扫出来的「干净」尤其危险:它看起来和真验过一模一样。
>
> **取证(别信这张表,自己跑一遍;三条都不需要起实例)**:
>
> ```bash
> grep -o 'did not match' node_modules/react-dom/cjs/react-dom.production.min.js | wc -l   # → 0
> grep -o 'did not match' node_modules/react-dom/cjs/react-dom.development.js    | wc -l   # → 2
> grep -n NODE_ENV node_modules/rc-util/lib/warning.js                                     # → 两个出口都锁在非生产
> ```
>
> 第一条为 0 就是「属性类与文本类的**那句人话**在生产版里根本不存在」;生产版留下的只有
> `Error(p(418))` / `p(425)` 那几个**压缩码**(`grep -o 'Error(p(4[12][0-9]))' …production.min.js` 可自查)。
>
> ⚠️ **`next dev` 与 `next start` 不许并存**(共用 `.next`,见本文首节)。要在 dev 上验就
> **只起 dev**,并且照 ⓪ 那条带上 `NEXT_DIST_DIR` 隔离目录,别碰生产那份 `.next`。
> **判据推广:凡是「去某个面板 / 日志里看有没有报错」的验收,先问一句「我这个构建/环境,
> 会不会根本不打印我要找的那一类?」** —— 通道自己被关掉时,它的表现就是一片绿。

参考实现:`scripts/e2e-admin-reward-budgets.ts`(HTTP 层 10 组断言 + 打印可直接用的 cookie)。
`KEEP_FIXTURES=1` 保留夹具供浏览器步骤复用。

### 收尾必做

停 3001 实例;清夹具(租户 / 算子 / 角色 / 会话 / 审计 / 事件);确认生产 3000 仍 200。
`OperatorSession` 无 tenant 关系,**删租户不会级联**,必须显式删。

⚠️ **只删自己铸的那几条会话,别按账号一把清**(2026-09-04 实撞,W-5)。收尾时按
`operatorId`(例如种子超管 `super@demo.com`)删会话,会连**别的会话正在用的 10 条**一起删掉 ——
`betting_test` 上常有多个验收会话并行,同一个种子超管是大家共用的。
表现是对方浏览器里突然被踢回登录页,而两边代码都没错。
做法:签发时把自己那几条记下来(token 的 sha256 就是主键侧的 `tokenHash`),
收尾**按 tokenHash 精确删**;要按账号批量删,先确认此刻没有别人在跑。

⚠️ **验收构建会往 `tsconfig.json` 追加 glob,收尾要删掉**(2026-09-04,W-7)。
`NEXT_DIST_DIR=.next-verify npm run build` 之后,Next 会把那个目录写进 `tsconfig.json` 的
`include`/`exclude`;换一个隔离目录名就再追加一条,目录删了那行也不会消失。
2026-09-04 一次盘点在里面数出 4 条指向早已删除的验收目录(`.next-verify-search` / `-t06` / `-t07` / `-t08`)。
它不报错、不影响构建,只是让一份承重的配置逐轮长胖、下一个人看不出哪条还有用。
**判据推广**(与上面 `node_modules/.prisma` 那条同源):**「我把 `.next` 隔离了」不等于
「这条命令只碰 `.next`」** —— 本仓库已知的第二个出口就是 `tsconfig.json`。
收尾时 `git diff tsconfig.json`,把本轮追加的那几条删掉再交。

### 玩家可见面:什么时候必须打开玩家页

**判据(2026-08-01 立,由一次 P1 换来)**:凡是动了**发放规则的类型 / 玩家可见字段 /
活动展示口径**,玩家活动页 `/promotions` 就是必看页面之一 —— 不是"顺便看看"。

那次的形态:批 1 给营销引擎加了「投注结算」触发类型,后台向导、执行器、8 组 E2E、
408 条单测、后台实机验收**全绿**,而玩家页把这类活动渲染成了充值奖励 ——
标题「充值按 5% 赠送」(实际按投注额)、标签「每人 1 次」(实际每天 5 次)、
按钮「**去充值**」(充多少次都不会命中)。三句话对玩家全是错的,且默认可达。
**根因不是某一行写错,是没有任何一样东西站在玩家那一侧看。**

玩家页的会话与租户解析与后台不同,配方(与上面三步并列):

```bash
# ① 实例必须带 DEFAULT_TENANT_SLUG —— 玩家侧按 Host 解析租户,随机 slug 的测试租户否则解析不到
DATABASE_URL='…/betting_test?schema=public' DEFAULT_TENANT_SLUG='<测试租户 slug>' PORT=3001 npm run start
```

② 程序化签发**玩家**会话:表是 `Session`(不是 `OperatorSession`),cookie 名
`bs_session`(见 `src/lib/session.ts` 的 `SESSION_COOKIE`),口径同后台:随机 token → 存 sha256。

③ `curl` 带 cookie 取页面、剥标签读文本即可 —— 卡片文案、标签、**按钮落点(href)**逐项对。
按钮尤其要看 href:文案对了而链接指向一个不会触发该活动的页面,是同一类缺陷的另一半。

### 已按此法验收过的页面

| 页面 | 验收发现 |
|---|---|
| 机制预算配置(T5) | 常量里的 markdown `**…**` 进 antd `<Text>` 显示成**字面星号** —— 四层测试全绿也抓不到 |
| 营销活动(原「营销规则」,2a A6) | `spec` 存进 jsonb 再读出来**键序被打乱**(Postgres 按键长+字典序重排),迁移产物读起来是 `limits/window/actions`。不影响正确性(contentHash 走键排序后的规范化 JSON,所以存取往返不会误 bump 版本),但这页的用途正是人工核对迁移产物,顺序乱直接拖慢核对 → 加了展示层的语义序 |
| 切换前对账(2c C2) | 无锚那一行显示「差异 **0**」而判定写「有差异」—— 运营会去找一笔并不存在的差异,然后开始怀疑整张表。真实语义是**不可对账**(算不了,所以不能判干净)。判定改为三态:干净 / 有差异 / 不可对账。typecheck + 9 组 E2E 全绿,只有肉眼看得见 |
| **玩家活动页**(批 1 代码审查,2026-08-01) | 新加的「投注结算」触发类型被渲染成充值奖励:文案说充值额(实际按投注额)、限领说「每人 1 次」(实际每天 5 次)、CTA「去充值」(充值不会触发)。**与 #227 附带项修过的 invocation 是同一缺陷类**,教训就写在同一个文件的注释里仍然复发 —— 根因是加新类型时**没数同类**:玩家可见面也是它的消费方。顺带查出两个既有缺陷:`oncePerUser` 布尔把「限领 3 次」说成「每人 1 次」;「已参与」按终身发放数判定,按天/按周限领的活动周期重置后仍灰显 |
| 切换前对账 · 空租户(2c C3 期间) | **一个零影子零发放的租户,卡片显示「已满足切换条件:连续 13/7 天零差异 ✅」** —— 空窗口的"零差异"是空洞真理,而它最可能的成因正是这张表要防的那件事:影子根本没在跑。gate 加「必须比对过真实记录」(`observedRows>0`)。教训与上一行同类但更重:**这是逻辑缺陷不是文案问题**,而发现它的唯一方式是拿一个"什么都没有"的租户把页面打开看一眼 —— 造数据的 E2E 天然不会构造这种空态 |

**HTTP 层 E2E 需要先起实例,故不在 `npm run test:rewards` 里**(它不拉服务)。两个脚本:
`e2e-admin-reward-budgets.ts` · `e2e-admin-promo-rules.ts`,用法见各自文件头。

## 性能基线 · 影子执行器(2026-07-22 实测,2b B5)【历史:影子已随双轨退役删除;数据保留作 promoExecutor 选择器的量级参考 —— 两者共用同一段选择逻辑】

`npx tsx scripts/perf-promo-shadow.ts`(betting_test)。每租户 20 条 SHADOW 规则(= §3.4c 的每事件上限),n=200:

| | p50 | p95 | p99 |
|---|---|---|---|
| 不命中(20 条规则条件全不满足) | 1.10 | 2.16 | 2.96 ms |
| 命中(第一条命中并写 PromoShadowHit —— 影子已随双轨退役停写,本行为当时的实测留档) | 2.05 | 3.92 | **7.98** ms |

**2c C1 后复测(2026-07-22)**:不命中 p50 ~2.2 / 命中 p50 ~3.7ms(p95 ~10 / p99 ~18,测时机器上另有两个 next 实例,尾部含噪)。增量可归因:预算档统一后每事件多一次 RewardBudget 批量读 + 每规则一次 zod parse(budgetRefFor 需要解析后的 spec)。接受理由同上段 —— 影子在 batch 档;若未来真要进请求线程,先做 parse 缓存(按 PromoRule.contentHash 缓存解析结果),但"不许 immediate"的源码断言仍是第一道闸。

**命中组 p99 超过 §3.4c 的 5ms —— 但那条预算约束的是「dispatch 不得拖响应」,而影子是 `mode: 'batch'`,跑在 `promo-dispatch`(15s 周期)里,不在任何请求线程上。** 所以真正要守的不是这个数字,是**模式不许被改成 `immediate`** —— 一改,这 8ms 就直接加到玩家的充值请求上,而且**没有任何测试会因为"变慢"而红**。故 `e2e-promo-shadow.ts` ⑧ 组有一条源码级断言钉住 `mode: 'batch'`。

> ⚠️ 对照组的选法吃过亏:**不能用「没有规则」当对照** —— 没规则时影子执行器第一行就 return,量出来是 0。对照组必须是「有 20 条规则但都不命中」。这与 2026-07-19 那次 2.3ms 假基线是同一类错误(空 config 租户下 hook 全部第一行 return)。脚本会打印命中组写出的影子行数自证。

**每事件规则数上限**:`RULE_LIMIT_PER_EVENT = 20`,按 priority 硬截断,被截断的条数进 `takeTruncatedCounts()` → job summary。静默截断 = 运营配了规则没生效还不知道。

## 性能基线 · 下注全链路(2026-07-19 实测)

改造前基线,供营销体系重构(PRD `prd/2026-07-19-promo-engine.md`)阶段 2b 出口 gate 判定。
重跑:`DATABASE_URL=…betting_test npx tsx scripts/bench-play.ts 1000`
测量段 = `playGame` 事务 + `play/route.ts:56-95` 的 6 个 post-commit await(不含 HTTP/认证)。

| | p50 | p90 | p95 | p99 | max |
|---|---|---|---|---|---|
| `playGame` 事务 | 8.7 | 14.8 | 17.2 | 24.2 | 68.1 ms |
| **post-commit 段** | 7.4 | 15.4 | 18.1 | **23.4** | 67.0 ms |
| 全链路 | 17.3 | 26.8 | 30.6 | **41.2** | 113.7 ms |

**关键事实:post-commit 段(p99 23.4ms)几乎与下注事务本身(24.2ms)等重 —— 现有 6 个 hook 已让下注耗时翻倍。**

> ⚠️ **租户必须配成营销全开才有意义**:VIP/返水/返佣三个 hook 都在函数第一行检查开关(`rebateAccrual.ts:32` `if (!vipEnabled(tenant)) return`)。空 config 租户下它们零 DB 往返,首次实测因此得出 post-commit 仅 2.3ms 的**错误基线**(偏低 10 倍),且恰好漏掉 L2 dispatch 未来的主要订阅者。脚本已内置 `MARKETING_CONFIG` 并打印「hook 落库自证」行数,重跑时确认该行非零。
> **据此定 gate**:dispatch 预算 **5ms**(≈post-commit 段现值的 +21%);PRD 原定的 50ms 会让 post-commit 段涨到 73ms(+214%)、全链路 91ms(+121%),不可接受。
> 环境:本机 dev(单实例 Postgres),**串行单线程、不含并发行锁/advisory 竞争**。判据用增量不用绝对值。
> **#163 增量实测(2026-07-22)**:`bet.settled` emit 挪进下注事务后,同环境 A/B 微测
> (空事务 vs 空事务+一条事件 insert,n=300)得 **emit 净增量 p50 +0.37ms / p99 +1.04ms** ——
> 约为下注事务 p50 的 3–4%,远低于 dispatch 的 5ms 预算。**基线漂移警示**:当日整表复跑与
> 07-19 基线不可比(post-commit 段在**减掉一个 hook** 后反而慢 70%,证明是本机负载差异
> 而非代码回归)—— 跨日比较必须用同 session A/B 差值,不能拿绝对值对旧表。

## 部署模式(中心化托管 vs 分布式自托管)

两种部署模式、各自进程/env/数据流、以及**分布式模式逐项完成度(含未做项)**,见 **`docs/deployment-modes.md`**(面向开发/部署人员)。

## 加密货币充值/提现配置(部署指南)

后台内置「部署指南」页(`/admin/deployment-guide`),双端自检、必须/可选标注、链表实时同步:
- **平台后台**:含完整配置要求(平台 + 租户)+ 平台自检(env / 扫链心跳)+ 各租户配置自检(仅完成态)。平台侧**必须**项:`DATABASE_URL`、`AUTH_SECRET`、`WATCH_TICK_SECRET`、`CUSTODY_ENC_KEY`、`APP_URL`、常驻 `npm run worker`;**可选**:`ALLOW_TESTNET_DEPOSITS`、默认 `RPC_URL_*`、`TOKEN_CONTRACT_*` 覆盖。
- **租户后台**:仅租户配置 + 本租户自检。可打印版见 `docs/tenant-crypto-deployment-guide.md`。

## 密钥

`AUTH_SECRET`、数据库密码、`CUSTODY_ENC_KEY` 等只放 `.env`,**绝不**入种子、入提交。
**勘误(2026-09-04,供应商接入面)**:本行原以 `PP_SECRET_KEY` 打头 —— 游戏供应商的签名密钥
已经**不在 `.env`** 了(而 `PP_SECRET_KEY` 这个键本身也没了:那家同日整家退役),改在平台后台填并以密文入库(见下方那段)。
上线前更换数据库强密码,启用 HTTPS。
**勘误(2026-08-31):原文还要求「上线前更换 `AUTH_SECRET`」,该项已删除。**
`AUTH_SECRET` 当前**没有任何代码消费方**(会话是随机 token + 库存 sha256,不签名);
在 secretBox 的回退被切断之前,更换它的唯一效果是让所有托管密文永久解不开。
真正要在上线前配好的是 `CUSTODY_ENC_KEY`(见 `.env.example`)。
⚠️ 换 `AUTH_SECRET` 前先单独配好 `CUSTODY_ENC_KEY`:若它未单独配置,secretBox 回退用 `AUTH_SECRET` 加密托管密文,直接换 `AUTH_SECRET` 会让已存托管密文(xpub / RPC key 等)全部解不开。

**三方无缝钱包的签名密钥(cryptogame / EliteHubz 两家)必须是强随机**:它是 provider→我方钱包回调的唯一鉴权。
**2026-09-04 起它们不在 `.env`,填在平台后台「游戏供应商接入」(`/platform/providers`)每家那张卡上**,
以密文入库(连平台超管也读不回明文,只显示「已配置 + 最后更新 + 掩码」,留空 = 不改)。
自签自测时用 `openssl rand -hex 32` 生成;接真实供应商时填厂商下发的密钥。不需定期轮换。
⚠️ **存它依赖 `CUSTODY_ENC_KEY`** —— 该密钥未设置时后台保存会失败(三方游戏从此也是它的消费方)。

> **勘误(2026-09-04,供应商接入面 task-03/task-12/task-18)**:本段原文写「代码内有一个源码公开的开发兜底值
> `mock-pp-secret-key`,仅供本地/测试;非生产环境会回落到它」,并教人去 `.env` 设 `PP_SECRET_KEY` ——
> **那个常量、那个回落、连同整家「PP 电子」都已删除**。所有环境一律 fail-closed,取不到密钥就抛错。
> 照旧文照做的后果是在 `.env` 里配一个**不会被任何代码读到**的值,而看不出为什么。
> 本地与 E2E 现在的做法是往 `ProviderIntegration` 写一行,不是设环境变量。

## Docker 一键部署(中心化演示档)

> **限定**:此 compose 只起 db + migrate + web(demo 种子),是中心化共库模式的演示档;
> **不含** `DEPLOYMENT_MODE=instance`、不起 `worker`/`report:worker`/`payout:signer`。
> 自托管实例的镜像分发/update agent 属 P4,未做(见 `deployment-modes.md` §2.4);实例部署现仍为 clone + npm。

```bash
docker compose up --build   # 拉起 Postgres → 建表 → 种子 → Web
```

## 备份与恢复(2026-08-03;2026-08-24 接上定时器与看门狗)

> **2026-08-24 交底**:在这一天之前,这套备份**一次都没跑过** —— 脚本在、本节文档写着、
> 交接清单是绿的,而仓库里没有任何东西在调度它,且「没跑」这件事零信号。
> 生产级差距评估把它列为第一优先。现在的形态是**两半**,少任何一半都会退回原状:
>
> | 半 | 是什么 | 在哪 |
> |---|---|---|
> | 执行 | 每日 18:00 UTC 由 CI 跑一次导出并上传 | `.gitea/workflows/backup.yml` |
> | 看门狗 | 每小时判「上次成功备份多久前」,超 26h 走告警通道找人 | `scheduler.ts` 的 `backup-watchdog` |
>
> 两者靠一个心跳连起来:备份成功后往 `SystemState` 的 `backup:lastOk` 写一行。
> **所以备份怎么跑可以换**(CI / 主机 cron / 托管方自带),换执行方不用动看门狗;
> 而漏接执行方会被看门狗立刻喊出来,不再是静默。

### 备份

```bash
npm run db:backup            # 导出 → 上传对象存储 → 清理旧份(默认保留 30)
npm run db:backup -- --list  # 看对象存储里有哪些
npm run db:backup -- --local-only  # 只落本地,排查用(会大声提醒这不算异地备份)
```

`.env` 需要(**绝不提交**):

| 变量 | 说明 |
|---|---|
| `BACKUP_S3_BUCKET` | 桶名 |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | 访问密钥 |
| `BACKUP_S3_ENDPOINT` | **R2 / 阿里云 OSS 必填**(S3 官方可不填) |
| `BACKUP_S3_REGION` | R2 填 `auto` |
| `BACKUP_S3_PREFIX` | 可选,默认 `betting` |
| `BACKUP_KEEP` | 可选,保留份数,默认 30 |
| `BACKUP_MAX_AGE_HOURS` | 可选,看门狗阈值(小时),默认 26 |

**缺任一必填项脚本直接停**,不会静默降级成"只存本地" —— 那会让人以为异地备份在跑而其实没有。

**CI 上跑的那一份**:上面这些变量要配成 Gitea 仓库的 secret(名字相同),
`DATABASE_URL` 复用已有的 `NEON_DATABASE_URL`。配好后先 **workflow_dispatch 手动触发一次** ——
定时任务第一次跑是在明天凌晨,而配错了要到那时才知道。

### 恢复演练(**配好之后立刻做一次**)

「没演练过的备份不算备份」不是口号:导出格式、权限、扩展、编码,任何一处不对都要到真出事那天才发现。

```bash
# ① 取一份备份
npm run db:backup -- --list
aws s3 cp s3://<桶>/betting/<文件名>.dump /tmp/restore.dump   # R2/OSS 加 --endpoint-url

# ② 恢复到一个**临时库**(绝不是 betting,也不是 betting_test)
createdb betting_restore_drill
pg_restore --no-owner --no-acl -d betting_restore_drill /tmp/restore.dump

# ③ 验证它是活的 —— 只看"恢复成功"没有意义,要看数据对不对
psql betting_restore_drill -c "select count(*) from \"Transaction\";"
psql betting_restore_drill -c "select sum(amount) from \"Posting\";"   # 应为 0(双分录借贷相抵)
DATABASE_URL='postgresql://…/betting_restore_drill' npm test

# ④ 清理
dropdb betting_restore_drill
```

**③ 里那条 `sum(amount) = 0` 是最有价值的一条**:它证明恢复出来的账本自洽,而不只是"表都在"。

### 还没有的(知道就好,别以为有)

- **异地多副本 / PITR 时间点恢复**:现在是单桶多份快照,丢的是两次备份之间的数据
- **备份加密**:落在对象存储侧的加密,依赖桶自身配置,脚本不做客户端加密
- **自动演练**(上面那条的现状说明):看门狗只判「有没有备份产出」,**不判「这份备份恢复得回来」**。
  后者仍然只能靠人按下面的步骤做一次 —— 而这正是「没演练过的备份不算备份」那句话仍然成立的原因

## 下注吞吐压测(2026-08-25 批三)

```bash
DATABASE_URL='…/betting_test?schema=public&connection_limit=50&pool_timeout=30' \
  npx tsx scripts/bench-concurrency.ts 400
```

带对照组:A=同租户(曾共享系统账户行)、B=跨租户。**有意义的是两组比值**,绝对值不代表
生产容量。判读:比值 ≈1 = 无同租户串行点(批三后的正常态);比值明显 >1 = 热点回来了
(多半是有人给无主账户加回了实时更新 —— 看 `ledger.ts` postJournal 的判据注释)。
基线存档:改造前同租户 ~250 笔/秒见顶、比值 3.3;改造后 ~650+、比值中位 1.01–1.08(本机)。
**单轮不作数**:并发 1 档两轮能差 60%,取两三轮中位。

## 扫链游标:怎么「只从现在开始扫」(2026-08-10 实操过一次)

**判据**:`chainWatcher.ts` 里 `fromBlock = cursor > 0 ? cursor + 1 : head - confirmations - 1`
—— **游标为 0 就是「从当前链头开始」**,这是留好的分支,不需要改代码。

停机多天后重启,游标会从旧位置一块块追(每轮 `EVM_MAX_RANGE = 2000` 块)。
2026-08-10 实测:停了 9 天 = 落后 314 万块 = 要 1572 轮才追得完。

**2026-09-13 起,「空闲」不再造成积压,只有「停机」会**(PRD `docs/prd/2026-09-13-deposit-scan-idle-cursor-and-lag.md`)。
此前租户一段时间没人打开充值页(零热地址),扫链整条跳过、游标原地不动,下一个玩家充值要从几天前追起
(当日线上 Arbitrum Sepolia 游标停在 9 天前)。现在零热地址时 EVM 链游标照样跟到「链头 − 确认数」。
两件连带:
- **部署含这次改动的版本后,第一轮就会把各空闲租户已攒下的积压直接跳过**。积压里转进冷地址的钱,
  由「地址由冷变热时自动补查」接住(回看深度内);更早的走后台手工补记。
- 下面「置 0 前先确认三件事」**从此只在停机场景适用**。追得慢不慢,看服务状况页「本租户充值扫描」
  是否显示「落后 X · 链名」,或资金对账页各链行的「落后约 X」。

置 0 前**先确认这三件事**,否则就是把真实充值永久跳过:
1. 未完成的充值单(`CREATED`/`CONFIRMING`)有多少 —— 有在途单就不能跳
2. 还有几个地址在监听窗口内(`DepositAddress.watchUntil > now`)
3. 是测试网还是主网

置 0 的命令(把旧值抄下来,想追历史时改回去):

```
UPDATE "ChainCursor" SET "lastScannedBlock" = 0 WHERE network = 'ARBITRUM_SEPOLIA';
```

**2026-08-10 那次的旧值:`ARBITRUM_SEPOLIA = 293553884`**(在途单 0 笔、热地址 1 个、测试网,
所以代价为零)。真漏了充值还有后台「手工补记」兜底。

> 附带一条实测事实,别再误判:**扫链落后不会拖慢出款确认**。
> `/api/internal/watch` 里两者是 `Promise.all` 并行,不是串行 ——
> 「扫链在追历史,所以提现验不了」这个推断是错的。
