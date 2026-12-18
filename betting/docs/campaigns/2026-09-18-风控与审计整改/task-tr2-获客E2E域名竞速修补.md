# TTR2 · 获客来源采集 E2E 的同一处域名绑定竞速修补(T1 档,只改测试脚本,顺手把公用的「带 Host 请求」抽成一份)

> 战役「风控与审计整改」批 3–5 关卡前回归的收尾修补(台账 D-385)。TTR(合并 `07cb2550`)修了 `scripts/e2e-track.ts` 的域名绑定竞速;它的「数同类」报告指出 **`scripts/e2e-acquisition.ts` 有一模一样的竞速**,而且它在聚合器里**紧挨着排在 e2e-track 之后**——TTR 修好后,下一次整轮多半就红在它身上。D-372 验证分档 **T1 档**:只改测试脚本,无产品行为变化。派单模式:自动(D-373)。模型 Sonnet 5。**PRD 免**。

## 1. 背景

先读 `docs/campaigns/2026-09-18-风控与审计整改/verify/ttr/README.md` 与已合入的 `scripts/e2e-track.ts`(文件上方 `TRACK_HOST_PREFIX` 那段注释就是原理):被测服务是另一个进程,它的租户缓存(版本号 2 秒 / 快照 10 秒)不会因测试进程里的一次域名写而立刻失效;测试若改绑 `localhost`(种子库里它绑着种子租户)后立刻发依赖 Host 的请求,会被解析到旧租户。`e2e-acquisition.ts` 目前:开头 / 结尾 / 异常出口三处 `tenantDomain.deleteMany({ host: 'localhost' })`(**会把种子租户的 `localhost` 绑定一并删掉**),开头 `tenantDomain.upsert` 改绑 `localhost` 到夹具租户,然后立刻发 HTTP。

## 2. 要做的事(照 TTR 已验证的做法)

1. **把 TTR 里的 `postWithHost`(用 `node:http` 连 BASE 的主机端口、只把 Host 头换成独有域名;原因:Node 的 `fetch` 会丢自定义 Host 头,`*.localhost` 在 Linux CI 上不一定能解析)抽成一份公用小模块**(如 `scripts/e2eHostRequest.ts`,同时提供 `getWithHost` 或按需的形状),`e2e-track.ts` 与 `e2e-acquisition.ts` **都从它取**——口径只有一份,不各抄一遍。`e2e-track.ts` 只做「换成从公用模块取」这一件事,行为不变。
2. `e2e-acquisition.ts`:改绑**本次运行独有的域名**(前缀如 `e2e-acq-`,加 pid + 时间戳);**先读脚本区分哪些请求依赖 Host**(公开的 `/api/acq` 采集接口与三处 `/api/auth/register` 都按请求 Host 定租户;靠会话定租户的请求不受影响),依赖 Host 的都改用独有域名的 Host 头;开头先清上一轮崩掉残留的本脚本前缀域名(只清 `tenantId` + 前缀,不碰别人的绑定);收尾 / 异常出口**只删自己那一条**,**不许再去删 `localhost`** 那条种子绑定(现有三处 `deleteMany({ host: 'localhost' })`)。
3. 你的改动会让 `test/e2eSharedDbScope.ts` 里 `e2e-acquisition` 的登记(删 `localhost` 映射那条,理由里还有「已知仍与 e2e-track 争同一行」半句)过期:该守卫「自清洁」会红并要求删掉——**按守卫的话做**(删掉那条登记;新写的收尾 `deleteMany` 要带 `tenantId`,让它真收敛,而不是靠登记豁免),**不许改判定、不许加豁免、不许改被扫内容的措辞**(纪律 ②ᵈ)。
4. 数同类:再核一遍 `grep -rn "tenantDomain.upsert\|tenantDomain.create\|host: 'localhost'" scripts --include='*.ts'`,除 TTR 已列过的两个人工实机夹具外,还有没有**在聚合器里**、改绑后立刻发 HTTP 的脚本;**只报告,不改**(范围只有这两个脚本 + 一份公用模块)。
5. 不改产品代码、不改聚合器、不改 `tenantCache`。

## 3. 完成判据(T1 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);改后 `# tests` 总数**不变**(本单不增删测试;若新增了公用模块的单测,逐条列出)。
- **竞速要能被确定性地复现,修法才算被证明**(照 `verify/ttr/` 的复现方法):在**一次性私有库**里(库名 `betting_test_ttr2`,`pg_dump --schema-only betting_test` 复制结构后 `seed` 或自建种子租户绑 `localhost`;**跑完必删并回查**),先让服务端缓存住 `localhost → 种子租户`,然后立刻按**旧写法**跑 `e2e-acquisition` 依赖 Host 的那几步 —— **必须红**;再用**新写法**在同样预热条件下 —— **必须绿**。两次输出留档。
### 行为
1. 新写法下 `e2e-acquisition.ts` 在自起的 `next dev` 上 `EXIT=0`,**连续跑 3 次**都绿(不重启服务);每次跑前跑后 `localhost` 的种子绑定未变、本脚本域名残留 0。`e2e-track.ts` 换用公用模块后同样连跑 3 次绿。
2. 数同类清单写进回报。
3. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;判绿只认退出码,不加 `head`)。
### 证伪(1 份,留档,末行 `EXIT=1`;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`)
- F1 在预热缓存的条件下把 `e2e-acquisition` 新写法改回「改绑 `localhost`」→ 依赖 Host 的断言红并点名。

## 4. 文件触碰面

- 写:`scripts/e2eHostRequest.ts`(新,公用)· `scripts/e2e-track.ts`(仅换用公用模块)· `scripts/e2e-acquisition.ts` · `test/e2eSharedDbScope.ts`(仅删已过期的那一条登记)· `docs/campaigns/2026-09-18-风控与审计整改/verify/ttr2/`
- **不碰**:产品代码 · `scripts/test-rewards.mjs` · 其它 E2E 脚本(只报告)· `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 全部(流程 / 状态 / 模块 / 功能清单 / schema / 命令 / 部署) | ❌ | 只改测试脚本与一份脚本侧公用小模块;若 `docs:sync` 因新文件改了 `modules.md` 的 AUTO 块,提交它 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

## 5. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- **测试库**:共享 `betting_test` 只读(它的 `localhost` 行有别的会话在用,复现与证伪必须改绑甚至删掉它,所以**用一次性私有库**;库址里的 `?` 别被 shell 当通配符,用字符串替换;`tsx` 不会自动读 `.env`,要显式喂环境变量)。自起 `PLATFORM_ADMIN_HOST= TRUSTED_PROXY=1 npx next dev -p <端口>`(端口 **3070–3079**),**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口> -sTCP:LISTEN`),**禁止 `pkill -f next-server` / `pkill node`**;夹具与一次性库用完清掉并回查残留。
- 临时文件与证伪备份**放 worktree 里被忽略的 `.log`,不许写进指挥官的 scratchpad**;判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝);这是 T1 档小任务,按上面做完即可;**回合结束前不要留下后台监视器 / 等待进程**。

## 6. 验收方式

- 指挥官按协议 §8.3 核验(T1 档):合并验证目录三件套 + **重跑批 3–5 整轮全量回归(私有库)确认 132 步全绿**。
