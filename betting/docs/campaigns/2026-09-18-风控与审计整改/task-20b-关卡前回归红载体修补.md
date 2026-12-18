# T20b · 关卡前全量回归摸出的两处红载体:后来的任务撞坏了前面任务留下的 E2E(T19 原因必填 · T24 告警排序)

> 战役「风控与审计整改」批 1 / 批 2 收口修补(T20 的延续,台账 D-357 已批「聚合器若摸出别的因合并而红的载体并入」)。派单模式:自动。档位 **B**(只改两个 E2E 夹具,不碰产品代码)。受战役附加约束 3 管 —— 指挥官在合并提交上复跑这两个 E2E,逐份复核证伪留档。
> **来源**:指挥官 2026-09-20 在独立 worktree + 一次性私有测试库(`db push` + `seed`,与 CI 同做法)上跑关卡前全量回归聚合器 `npm run test:rewards`(协议 §8.5 新增的硬动作),得到两处**产品行为正确、测试载体过时**的红:

1. `scripts/e2e-lottery-draw-list.ts:129`「六合彩期次列表 HTTP E2E」:调用 `POST /api/admin/lottery/draws/<id>` `{action:'reverse'}` **没带原因**,收到 HTTP 400「整期冲正必须填写原因 —— 回收整期派彩是不可撤销的资金动作…」。**这是批 1 的 T19 加的规则**(整期冲正原因必填),该脚本是别的战役(六合彩期次数据报表)的载体,T19 合并时没人跑到它。
2. `scripts/e2e-admin-list-paging.ts:75-79`「三张列表服务端分页 HTTP E2E」:对风控告警逐页取完后,与库里 `orderBy [{severity:'desc'},{createdAt:'desc'},{id:'desc'}]` 比顺序,三档(OPEN / RESOLVED / ALL)共用同一个期望顺序。**批 2 的 T24 把「待处理(OPEN)」页签改成「严重度降序、等待最久在前」**(`createdAt` 升序、`id` 升序;已处理 / 全部仍是降序,见 `src/lib/adminRiskList.ts` 的 `riskListOrder`),OPEN 那一档的期望顺序过时。

两处都是**载体过时,不是产品缺陷**(指挥官已核代码:T19 的原因必填与 T24 的排序都是 PRD 批过的行为)。本单的价值不只是把两个脚本改绿,而是**数同类**:还有没有别的脚本 / 测试钉着被批 1、批 2 改过的行为。

## 2. 范围 + 明确不做

### 做

1. **`scripts/e2e-lottery-draw-list.ts`**:冲正那一步带上非空原因(字段名先读 `src/app/api/admin/lottery/draws/[id]/route.ts` 的 `reverse` 分支与 T19 的 `scripts/e2e-reason-required-http.ts` 的写法,照它);原因文案写成运营可读的一句话,别写占位串。**别的断言不动**。
2. **`scripts/e2e-admin-list-paging.ts`**:风控告警那一段的期望顺序改成**按档位各自的正确顺序**:`OPEN` = `[{severity:'desc'},{createdAt:'asc'},{id:'asc'}]`,`RESOLVED` 与 `ALL` = 原来的降序。
   - ⚠️ **期望顺序要写成字面**(逐档一个 `orderBy` 常量),**不许 `import` 产品里的 `riskListOrder`** —— 用被验对象自己算期望,就是「守卫与被验对象同源」(change-discipline 那一行):产品把排序改错,期望跟着错,断言恒真。注释里写明这三行与 PRD `docs/prd/2026-09-18-risk-case-model.md` §3.3 的对应关系。
   - 该脚本的夹具(`PAGING_FIXTURE.risk` 里「同一时刻的一簇」等)是否足以让 OPEN 的升序显出差异(同严重度里有不同 `createdAt`):**先核**;不足就补夹具(纪律 ②⁶:初始状态要能显出差异)。
3. **数同类(这是本单的主体,结论逐条写进回报 ②)**:
   - `grep -rn "action: 'reverse'\|action:\"reverse\"" scripts test --include='*.ts'`、`grep -rn "cancelGrant\|failPayout\|标记打款失败\|撤销奖金" scripts --include='*.ts'` —— T19 加了三处「原因必填」(六合彩整期冲正 · 出款「标记打款失败」· 撤销奖金),**逐个核有没有其它脚本 / 测试没带原因**;
   - `grep -rn "severity.*desc.*createdAt" scripts test --include='*.ts'`、`grep -rn "/api/admin/risk" scripts test --include='*.ts'` —— 有没有别处钉着告警列表旧顺序;
   - 批 1 / 批 2 还改过这些**对外行为**,各自 grep 一遍有没有钉着旧行为的脚本:人工入账上限默认(未配 = $1,000)· 审批动作清单(动作数 / 名字:不要手写数字)· `RiskFlag` 行为型累加(同一玩家同类只有一个未结案件,反复命中不再新开)· 风险档口径(每类只计一次)。
   - 发现的一律**修载体**(改测试让它贴合已批准的产品行为);**任何一条要靠改产品代码才能绿 → 停下来报**,不许改。
4. **聚合器整体复核**(你不能跑聚合器 —— 它要一次性私有库与构建,由指挥官跑):你只需保证这两个脚本本身各自 `EXIT=0`,并把数同类的结论交出来。

### 明确不做

- **不改**任何产品代码(`src/` 一个字不动)、不改 T19 / T24 的行为、不改 PRD、不改验收报告(`docs/reviews/` 冻结)。
- **不改**聚合器 `scripts/test-rewards.mjs` 的步骤顺序与登记。
- 不新增 E2E 脚本;不碰 schema / 权限 / 页面。

## 3. 交付物与取证

- `scripts/e2e-lottery-draw-list.ts` · `scripts/e2e-admin-list-paging.ts`(及数同类发现的其它脚本 / 测试)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t20b/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 代码 / 业务流程 / 状态 / 功能清单 / schema | ❌ | 只改测试夹具,无产品变化 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master 以你开工时的提交为准,指挥官核过)

```
$ sed -n 125,132p scripts/e2e-lottery-draw-list.ts                 ← 冲正没带原因(第 129 行)
$ sed -n 68,80p scripts/e2e-admin-list-paging.ts                    ← 三档共用降序期望(第 75 行 orderBy)
$ sed -n 90,110p src/lib/adminRiskList.ts                           ← riskListOrder:OPEN 升序,其余降序(只读,不 import)
$ grep -n "reverse" "src/app/api/admin/lottery/draws/[id]/route.ts"  ← 原因字段名与校验
```

## 4. 完成判据

### 先证明测量工具是对的
- **开工先实测基线 `# tests`**(提交前干净状态跑一次 `npm test`,记下数),回报给出新旧总数并解释差值(本单不增删单测,差应为 0;若新增了守卫,逐条列出)。
- 两个 E2E 都要**先确认它们改前确实是红的**(在改之前各跑一次,贴末几行):不红 = 你的环境与指挥官的不同,先停下来说明差异。

### 行为
1. `e2e-lottery-draw-list` 在你的提交上 `EXIT=0`(整期冲正带原因,后面「冲正后最早一期变已冲正」等断言全过)。
2. `e2e-admin-list-paging` 在你的提交上 `EXIT=0`;风控告警三档各按自己的正确顺序比对。
3. **数同类**结论(第 2 节第 3 条)逐条写进回报 ②:哪些脚本 / 测试核过、哪些需要改、哪些不受影响,每条附取数命令。
4. 既有守卫与 E2E 全绿,改锚只随形状改、意图不变。

### 证伪(≥ 4 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 冲正的原因去掉 → `e2e-lottery-draw-list` 红并点名「整期冲正必须填写原因」(证明修复是必要的)· F2 OPEN 档期望顺序改回降序 → `e2e-admin-list-paging` 红并点名「风控告警 OPEN:逐页取完的顺序」· F3 **把产品的 OPEN 排序临时改回降序**(在你自己的 worktree 里改 `riskListOrder`,证完按备份恢复)→ 同一个脚本红(证明期望是独立于产品写的、且真的在守 OPEN 排序)· F4 ALL 档期望误写成升序 → 红。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);初始状态要能显出差异(OPEN 里要有同严重度、不同 `createdAt` 的行)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;两个脚本在 `betting_test` 上 `EXIT=0`(需要 HTTP 实例的用自己的 `next dev`,端口 **3180–3189**,`PLATFORM_ADMIN_HOST=` 置空;**收尾只杀你自己起的进程**(记 PID 或按自己的端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node` 这类按名字的宽匹配**)。注意:共享测试库上别的会话可能在同时跑数据脚本,若某条断言因外部并发而偶发红,复跑并如实写进回报,别据此改断言。

## 5. 文件触碰面

- 写:见第 3 节交付物 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t20b/`
- **不碰**:`src/**` · `prisma/` · `scripts/test-rewards.mjs` · `docs/reviews/` · `docs/prd/` · `docs/CHANGELOG.md` · `.claude/rules/` · `docs/commander-protocol.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/` 本单不碰;读 `.claude/rules/change-discipline.md` 里「守卫与被验对象同源 / 至少一处不等于每一处 / 走到那一行」几条。
- **共享库**:`betting_test` 是共用的,造的租户 / 操作员 / 期次用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`)。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;要放就放 `.log`(已忽略)或收尾前删干净并回报确认。证据留档用 `.md` / `.txt`。
- 文档里**不要手写计数**(`docFacts` 会红)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;**`for f in F*.md` 之类通配符没匹配到时,zsh 会中止整行命令,先 `ls` 再逐个写文件名**。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;附加约束 3:指挥官在合并提交上复跑两个 E2E,并在合并后**重跑一遍关卡前全量回归**(私有测试库),逐份 `tail` 证伪留档核点名。
