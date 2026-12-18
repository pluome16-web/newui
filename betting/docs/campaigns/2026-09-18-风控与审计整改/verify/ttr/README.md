# TTR · 行为埋点 E2E 域名竞速修补 · 验证留档

**T1 档**(只改一个测试脚本 + 一条被它连带的登记项,无产品行为变化)。任务单 `../../task-tr-埋点E2E域名竞速修补.md`,台账 D-384。

## 做了什么(一句话)

`scripts/e2e-track.ts` 第 ⑧ 段(注册埋点)原来把 `localhost` 改绑到夹具租户再立刻注册;被测服务是另一个进程,它的租户缓存(版本号 2 秒读一次、快照 10 秒 TTL)还没看到这次改绑,注册会落在旧租户里。
现在改成绑一个**本次运行独有**的域名(`e2e-track-<pid>-<时间戳>.localhost`),注册请求只把 Host 头换成它;收尾只删这一条,不再动 `localhost`。

## 测试库

共享 `betting_test` 的 `localhost` 那一行是别的会话 / 实例在用的平台级数据,而**复现与证伪必须改绑、甚至删掉它**,所以按红线(L-142)自建一次性库 `betting_test_ttr`:
`pg_dump --schema-only betting_test` 复制结构 → `seed-e2e-fixture.ts` 造夹具租户 → 另造种子租户 `ttr-seed` 并把 `localhost` 绑在它上面(复刻种子库状态)。
**跑完已 `DROP DATABASE`,删后回查 `betting_test_ttr exists: 0`**。共享 `betting_test` 全程只读(`pg_dump --schema-only`、一次只读探针,以及以它为跳板连库执行 `CREATE DATABASE` / `DROP DATABASE`),库里一个字节没写。
被测实例:worktree 里 `next dev -p 3081`(`PLATFORM_ADMIN_HOST=` `TRUSTED_PROXY=1` `DEFAULT_TENANT_SLUG=ttr-seed`),两次都只杀了自己的三个 PID,收尾 `lsof -ti tcp:3081` 为空。

## 物证索引

| 判据 | 文件 | 结论 |
|---|---|---|
| 基线 `npm test`(改前) | 见下 | `# tests 7774` · `# pass 7774` · `# fail 0` · `EXIT=0` |
| 竞速能确定性复现:旧写法 | `repro-old.txt` | **3 次全红**,「注册返回 200 但没落到 Host 对应的租户」,用户实际落在 `ttr-seed`;每次末行 `EXIT` 为 1 |
| 同样预热条件下新写法 | `repro-new.txt` | **3 次全绿**(用户落在夹具租户),`EXIT=0` |
| 复现步骤本身 | `repro-harness.ts.txt` | 先让服务端缓存住 `localhost → ttr-seed`,预热与改绑注册之间只隔约 100 毫秒;两种模式预热完全相同 |
| 新写法整脚本连跑 3 次(不重启服务,同时有保活流量) | `new-3runs.txt` | 3 次 `EXIT=0`,9 项全过;每次跑前跑后 `localhost -> ttr-seed` 未变、`e2e-track-*` 域名残留 0、`e2e_track_newbie` 残留 0 |
| 中途被杀后的残留能被下一轮清掉 | `leftover-cleanup.txt` | 预埋 1 条残留域名 → 跑完 0,`EXIT=0` |
| F1 证伪 | `F1.txt` | 新写法改回「改绑 localhost」→ 注册断言红并点名,**末行 `EXIT=1`** |
| 改后 `npm run typecheck` | — | `EXIT=0` |
| 改后 `npm test` | — | `# tests 7774`(与基线相同)· `# pass 7774` · `# fail 0` · `EXIT=0` |
| 改后 `npm run docs:check` | — | 「清单与代码一致(110 模型 / 214 路由 / 517 lib)」· `EXIT=0` |

`F1-mutate.py.txt` / `F1-run.sh.txt` / `new-3runs.sh.txt` 是证伪与连跑用的辅助脚本原文(临时物,未进仓库根)。

## 与任务单不同的两处(我选了什么、为什么)

1. **不用 `fetch('http://<独有域名>.localhost:端口')`,用 `node:http` 连 BASE 自己的主机端口、只把 Host 头换成独有域名。**
   任务单建议靠 URL 主机名让 Host 天然正确;Node 的 `fetch` 确实会丢自定义 Host 头(实测,见 `repro-harness.ts.txt` 同类探针结论),
   (开工时用一个本地回显服务实测:`fetch` 带 `Host` 头,服务端收到的仍是 URL 里的主机;`node:http` 带 `Host` 头则原样收到。)
   但 `*.localhost` 要本机能解析:macOS 能,Linux CI 上不保证(解析不了会红在被测逻辑之前,而且红得很像被测逻辑的问题)。
   `node:http` 那条路不依赖任何 DNS,效果等价(服务端读到的 Host 就是独有域名)。**全脚本只有注册这一个请求依赖 Host**,其余请求(`/api/track` 各段、登出)租户来自会话,保持原样。
2. **动了一个任务单触碰面之外的文件 `test/e2eSharedDbScope.ts`,删了其中 1 条登记**(`scripts/e2e-track.ts` · `tenantDomain` · `host: 'localhost'`)。
   那条登记的理由原文是「删本脚本自己 upsert 的那一行 localhost 映射」;这段调用已被本单删掉,守卫「登记表自清洁」当场红并明写「把这一条删掉,别让它变成过期通行证」。
   这是守卫要求的那条正当出路(它断的那句话已不存在),没有改判定、没加豁免、没改被扫内容的措辞。
   同一守卫的另一条红是我新写的收尾 `deleteMany({ host })` 没带租户;改成 `deleteMany({ tenantId, host })`(真收敛,不是登记豁免)。
   **指挥官可否决这一处**:若不想在本单动 `test/`,把那两行登记恢复、把它挪给别的单,则本单的 `npm test` 会红 2 条(就是上面这两条)。

## 数同类(`grep -rn "tenantDomain.upsert\|tenantDomain.create" scripts --include='*.ts'`,只报告不改)

| 位置 | 判断 |
|---|---|
| `scripts/e2e-track.ts:76`(本单已改) | 已修 |
| `scripts/e2e-acquisition.ts:103` | **有同样的竞速,且没有任何缓冲**:改绑 `localhost` 后第一行就是 `visit(...)`/`/api/acq`/注册,断言「行落在夹具租户」。它在聚合器里排在 e2e-track 之后(`test-rewards.mjs:475`),同样是「服务端前面几步早已缓存 `localhost`」。另外它开头 / 结尾 / 异常出口三处 `deleteMany({ host: 'localhost' })` 会把种子的 `localhost` 绑定一并删掉(登记表 `OWNED_MARKER_WRITES` 里那条理由还写着「已知仍与 e2e-track 争同一行」—— 本单之后这半句已过期)。**建议另开一单,照本单同一改法**。 |
| `scripts/fixtures-banner-browser.ts:54` · `scripts/fixtures-login-alert-browser.ts:45` | 人工 / 浏览器实机验收用的夹具,不在聚合器里(`test-rewards.mjs` 里没有 `fixtures-`),绑完没有立刻发 HTTP,**无竞速**。另:它们绑的是 `host: 'localhost:3001'`(带端口),而 `resolveTenant` 取 Host 时会先去掉端口再查,这条绑定按现有解析口径**可能永远命中不到**(未验证,只是读代码的观察,不在本单范围)。 |
| `scripts/fixtures-support-dataapi.ts:132` | 人工实机夹具,不在聚合器里,无竞速;它先 `deleteMany({ host: 'localhost' })` 再 `create`,同样会删掉种子的 `localhost` 绑定(注释里写着「betting_test 里 localhost 本来就没被占用」,与现状——`localhost` 被夹具租户占着——不符)。 |
