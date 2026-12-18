# TTR2 · 获客来源采集 E2E 域名竞速修补 · 验证留档

**T1 档**(只改测试脚本 + 一份脚本侧公用小模块 + 一条被连带过期的登记项,无产品行为变化)。任务单 `../../task-tr2-获客E2E域名竞速修补.md`,台账 D-385。TTR(`../ttr/`)修了 `e2e-track.ts` 的同一处竞速,本单是它「数同类」报告里指出的第二个。

## 做了什么(一句话)

`scripts/e2e-acquisition.ts` 原来把 `localhost` 改绑到夹具租户再立刻发依赖 Host 的请求(`/api/acq` 采集接口 + 三处注册),被测服务的租户缓存(版本号 2 秒 / 快照 10 秒)还没看到这次改绑,写入落在旧租户里。
现在改绑**本次运行独有**的域名(`e2e-acq-<pid>-<时间戳>.localhost`),依赖 Host 的请求只把 Host 头换成它;收尾只删这一条(带租户),不再动 `localhost`。
「带指定 Host 头发请求」抽成公用模块 `scripts/e2eHostRequest.ts`,`e2e-track.ts` 与 `e2e-acquisition.ts` 都从它取,口径只有一份。

## 测试库

共享 `betting_test` 的 `localhost` 那一行是别的会话 / 实例在用的平台级数据,而复现与证伪必须改绑甚至删掉它,所以按红线(L-142)自建一次性库 `betting_test_ttr2`:
`pg_dump --schema-only betting_test` 复制结构(110 张表)→ `seed-e2e-fixture.ts` 造夹具租户 → 另造种子租户 `ttr-seed` 并把 `localhost` 绑在它上面(复刻种子库状态,`repro-seed.ts.txt`)。
**跑完已 `DROP DATABASE`,删后回查 `betting_test_ttr2 exists: 0`**(`drop-and-recheck.txt`)。共享 `betting_test` 全程只读(`pg_dump --schema-only`、一次只读探针,以及以它为跳板连库的 `CREATE DATABASE` / `DROP DATABASE`)。
被测实例:worktree 里 `next dev -p 3071`(`PLATFORM_ADMIN_HOST=` `TRUSTED_PROXY=1` `DEFAULT_TENANT_SLUG=ttr-seed`,`dev-instance.sh.txt`),收尾只杀了自己的两个 PID(54872 / 54913),`lsof -ti tcp:3071 -sTCP:LISTEN` 为空。

## 物证索引

| 判据 | 文件 | 结论 |
|---|---|---|
| 基线 `npm test`(改前) | `baseline-npm-test.txt` | `# tests 7774` · `# pass 7774` · `# fail 0` · `EXIT=0` |
| 竞速能确定性复现:**旧写法**(改前 HEAD 原文) | `repro-old-1.txt` `repro-old-2.txt` `repro-old-3.txt` | **3 次全红**:预热后第一处依赖 Host 的断言 `0 !== 1`(① 写入落在种子租户、夹具租户里 0 行);每份末行 `EXIT=1`。**另外每次跑后 `localhost` 的种子绑定「无此行」——旧脚本收尾把它删了**(第二个缺陷,见下) |
| 同样预热条件下**新写法** | `repro-new.txt` | 全绿(14 项),跑后 `localhost -> ttr-seed` 未变、域名残留 0,末行 `EXIT=0` |
| 复现步骤本身 | `repro-harness.sh.txt` | 预编译路由 → 等 11 秒让旧缓存过期 → 预热(服务端此刻缓存住 `localhost → ttr-seed`)→ 立刻开跑;三种模式预热完全相同 |
| 新写法整脚本连跑 3 次(不重启服务,同时有保活流量) | `new-3runs-acquisition.txt` | 3 次 `EXIT=0`,每次 14 项全过;每次跑前跑后 `localhost -> ttr-seed` 未变、`e2e-acq-*` 域名残留 0、`e2e_acq_*` 玩家残留 0;末行 `EXIT=0` |
| `e2e-track.ts` 换用公用模块后连跑 3 次 | `new-3runs-track.txt` | 3 次 `EXIT=0`,每次 9 项全过,前后 `localhost` 未变、`e2e-track-*` 残留 0、`e2e_track_newbie` 残留 0;末行 `EXIT=0` |
| 中途被杀后的残留能被下一轮清掉,且不碰别人的绑定 | `leftover-cleanup.txt` | 预埋「夹具租户下崩溃残留」1 条 → 跑完 0;预埋「种子租户下同前缀」1 条 → 跑完仍 1(带租户才删,别人的绑定不碰);`EXIT=0` |
| F1 证伪 | `F1.txt`(辅助 `F1-mutate.py.txt`) | 新写法被改回「改绑 localhost」→ 预热条件下 ① 红并点名「夹具租户里应有 1 行来源,实际 0 —— 多半是 Host(localhost)没解析到夹具租户」,**末行 `EXIT=1`** |
| 改后 `npm run typecheck` | — | `EXIT=0` |
| 改后 `npm test` | — | `# tests 7774`(与基线相同,本单不增删测试)· `# pass 7774` · `# fail 0` · `EXIT=0` |
| 改后 `npm run docs:check` | — | 「清单与代码一致(110 模型 / 214 路由 / 517 lib)」· `EXIT=0` |

`new-3runs-acquisition-attempt1-429.txt` 是第一次连跑 3 次的记录:第 3 次红在注册 429「注册过于频繁」,**不是本单改动的问题** —— 注册限流是每 IP 每 10 分钟 10 次(`register:::1` 窗口),我前面的复现 / 预热请求(预热就是一次空 body 的注册)已经占了额度,而本脚本每轮注册 3 次。整轮回归里排在它前面的 `e2e-track` 开头会清 `register:` 窗口,所以聚合器里没这个问题;第二次连跑在每轮前清窗口(`new-3runs.sh.txt`),3 次全绿。留档是因为「红过一次又被我改了跑法」必须让人看得见。

## 与任务单不同 / 任务单没写到的几处(我选了什么、为什么)

1. **只有 `/api/acq` 与三处注册依赖 Host,页面 GET(`visit`)保持默认 Host。** 任务单要求先读脚本区分。`visit` 只是让 middleware 种 cookie,不依赖 Host 定租户;而 ⑤ 的「站内跳转」判定拿 `referer`(`BASE`)去对**请求的 Host**,换成独有域名会把「站内」判成「外部」。所以只有 `beacon` 与三处 `register` 走独有域名。
2. **`Jar` 增加 `absorbRaw`**:`node:http` 拿到的是 Set-Cookie 字符串数组,不是 `fetch` 的 `Response`,两条路共用同一段 cookie 解析,不各抄一份。
3. **① 那条断言加了失败说明**(原来只会说 `0 !== 1`)。它是全脚本第一处依赖 Host 的断言,0 行 = 写入落在别的租户,不是采集逻辑坏了 —— 让失败自己说出根因,免得排查方向被指到采集代码上。F1 留档里能看到这句话。
4. **动了一个任务单触碰面里已写明的文件 `test/e2eSharedDbScope.ts`,删了其中 1 条登记**(`scripts/e2e-acquisition.ts` · `tenantDomain` · `host: 'localhost'`)。它的理由原文是「删本脚本自己 upsert 的 localhost 域名映射 / 已知仍与 e2e-track 争同一行」,这两半都已不存在;守卫「登记表自清洁」会红并要求删掉。新写的收尾 `deleteMany` 带 `tenantId`(`{ tenantId, host }`),由守卫按「租户收敛」判过,不靠登记豁免。没有改判定、没加豁免、没改被扫内容的措辞。
5. **旧脚本还有一个 TTR 报告里已点出、本单顺带修掉的缺陷**:开头 / 结尾 / 异常出口三处 `tenantDomain.deleteMany({ host: 'localhost' })` 会把种子租户的 `localhost` 绑定整行删掉。`repro-old-*.txt` 里每次「跑后: localhost 绑在 <无此行>」就是它;新写法三次连跑前后 `localhost -> ttr-seed` 都没变。

## 数同类(`grep -rn "tenantDomain.upsert\|tenantDomain.create\|host: 'localhost'" scripts --include='*.ts'`,只报告不改)

| 位置 | 判断 |
|---|---|
| `scripts/e2e-track.ts:192`(TTR 已改) | 已修;本单只把 `postWithHost` 换成从公用模块取,行为不变 |
| `scripts/e2e-acquisition.ts:125`(本单已改) | 已修 |
| `scripts/fixtures-banner-browser.ts:54` · `scripts/fixtures-login-alert-browser.ts:45` · `scripts/fixtures-support-dataapi.ts:132` | 与 TTR 报告一致:人工 / 浏览器实机验收夹具,`test-rewards.mjs` 里没有 `fixtures-`(不在聚合器),绑完没有立刻发 HTTP,**无竞速**。TTR 已列过,不重复展开 |
| `scripts/purge-tenants.ts:158` | 只是按租户范围删 `TenantDomain`(清理工具),不绑定、不发 HTTP,无关 |
| 其余 `scripts/e2e-*.ts` | 逐个 grep 过:没有第三个「改绑域名后立刻发依赖 Host 的 HTTP 请求」的聚合器内脚本;也没有别的脚本发带自定义 Host 头的请求(`e2e-channel-report.ts` 命中的 `Host` 是 `acqReferrerHost` 字段名,无关) |

**结论:聚合器里除已修的这两个,没有第三个。**

## 临时物

`repro-harness.sh.txt` / `new-3runs.sh.txt` / `leftover.sh.txt` / `F1-mutate.py.txt` / `repro-seed.ts.txt` / `setup.sh.txt` / `env.sh.txt` / `dev-instance.sh.txt` 是复现、连跑与证伪用的辅助脚本原文(运行时以 `.log` 后缀放在 worktree 根目录,该后缀被 git 忽略;不进仓库根)。F1 与「旧写法」两个副本(`scripts/ttr2-f1-acquisition.ts`、`scripts/ttr2-old-acquisition.ts`)用完已删除,旧写法原文即 `git show 58ef4711:scripts/e2e-acquisition.ts`;F1 是对新文件做两处替换的机械产物(`F1-mutate.py.txt`),**没有改动 `scripts/e2e-acquisition.ts` 本体来做证伪,所以无需恢复**。
