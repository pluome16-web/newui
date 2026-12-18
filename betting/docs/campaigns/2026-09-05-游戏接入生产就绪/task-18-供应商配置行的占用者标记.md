# task-18 · 供应商配置那一行是全库唯一的:两个 E2E 同时用它,谁都不知道

> 战役 plan 的**教训 L-17 升级判据**(协议 §6 ③:同一形态第二次出现,必须升级成机器判据,不许再写一条纪律)。
> 小单,与块 A / 块 B 全部不相交,可随时并行。

## 1. 背景(这是真撞出来的,不是推演)

2026-09-05 同一时段跑的两张单:

- **T02** 要验「余额不足弹充值」,按规矩用 `scripts/providerIntegrationFixture.ts` 做了快照 → 把 `betting_test` 的 EliteHubz 那一行指向自己的 mock 服务器 → 跑完原样放回。**它没做错任何事。**
- **T03** 要验「启动成功才发埋点」,用的是自建租户。**它也没做错任何事。**

结果:T03 的实机里,那款 EliteHubz 游戏**真的启动成功了** —— 而本机根本没有对方凭据。它顺着 T02 的 mock 走通了。
T03 差一点把这次成功当成自己的正向用例(它本来就要验「启动成功」),是它自己查了那一行**十分钟内被改过两次**才发现。**假绿只差一步。**

**为什么既有纪律挡不住**:项目已有的那条是「整个租户自建、跑完删掉」(`scripts/e2eFixture.ts` 的 `fixtureTenant`),
它解决的是「共享租户里的残留数据顶进本用例的人群/计数」。而 `ProviderIntegration` 的主键是 `provider` ——
**全库一行、没有 `tenantId`**(取证:`awk '/^model ProviderIntegration \{/,/^\}/' prisma/schema.prisma` → `provider String @id`,无租户列)。
自建租户在结构上躲不开它。**这条纪律在没有租户维度的表上,结构性地不成立。**

快照/复原也不够:它保证「我跑完把它放回去」,**不保证「我跑的时候没有别人也在改」** —— 两个会话的快照-改-复原区间一交叠,后放回的那个把先放回的覆盖掉,而两边都以为自己复原了。

现有使用方 7 个(取证 `grep -rln "providerIntegrationFixture" scripts/ test/`):
`e2e-provider-integration` · `e2e-elitehubz` · `e2e-cryptogame` · `e2e-cryptogame-settlement` · `e2e-provider-config` · `e2e-nonce-replay` · 聚合器 `test-rewards.mjs`。

## 2. 范围 + 明确不做

**范围**

1. **占用者标记**:在 `scripts/providerIntegrationFixture.ts` 里,`snapshotIntegrationRow` 之前先取一把「占用」——
   写一行 `SystemState`(`key = 'e2efixture:providerIntegration:<provider>'`,`value` 含**脚本名 + 进程号 + 取得时刻**)。
   - **拿不到就直接失败**,错误消息**说清是谁占着、占了多久**(例:「`elitehubz` 的接入行正被 `scripts/e2e-elitehubz.ts`(pid 123)占用,已 4 分钟 —— 等它跑完再来,或确认那个进程已死后手工清 `SystemState` 那一行」)。**不许排队等、不许静默继续**;
   - **过期自动接管**:占用超过 N 分钟(建议 15,写成常量并说明理由)视为死进程留下的,可接管并在日志里写明「接管了 X 的陈旧占用」;
   - 复原时释放;**异常出口也要释放**(挂在「跑完」上,不是挂在「跑绿」上 —— 一次失败就把锁永久留下,而下一轮的红出现在别人身上)。
2. **守卫** `test/regressionCoverage.test.ts`(或紧邻的新文件):**每个直接写 `providerIntegration` 表的脚本都必须经这个夹具** ——
   扫 `scripts/` 下所有 `e2e-*.ts`,出现 `prisma.providerIntegration.` 的**写方法**(`update` / `upsert` / `create` / `delete*`)而**没有** import 该夹具的,红。
   ⚠️ **扫描面要 `git ls-files` ∪ `git ls-files --others --exclude-standard`**(教训 ②ᶻ″:只用前者对每一批新代码都是瞎的),复用 `test/scanFiles.ts`;并加**前置断言**「扫到的脚本数 ≥ 5」防扫描面塌了空转。
3. 夹具里补一句注释:说清这一行**没有租户维度**,所以 `fixtureTenant` 那条纪律覆盖不到它。

**明确不做**

- **不改** `ProviderIntegration` 的表结构(不加租户维度 —— 那是产品决定,而且平台级正是它该有的形状);
- 不改任何 E2E 的业务断言;
- 不做「排队等锁」(等待会让回归跑得莫名其妙地慢,而且掩盖了「两个会话在抢」这件事本身);
- 不碰生产库。

## 3. 交付物

- `scripts/providerIntegrationFixture.ts`(占用/释放/过期接管)
- 守卫(新文件或并进 `test/regressionCoverage.test.ts`)
- 现有 7 个使用方**按需最小改动**(若夹具签名不变则零改动 —— 优先做到零改动)
- `docs/CHANGELOG.md` 一条

## 4. 完成判据

- [ ] **占用冲突真的会失败**:同进程内连取两次(不释放)→ 第二次抛错,消息里含**占用者脚本名**与**已占用时长**。一条断言
- [ ] **释放**:正常跑完释放;**注入异常**跑完也释放(证伪:在夹具用完之后 `throw`,确认那一行没了)。两条分开
- [ ] **过期接管**:把占用时刻手工改成 N+1 分钟前 → 可接管,且日志写明接管了谁。一条
- [ ] **守卫**:随便挑一个现有 E2E,把它的夹具 import 拆掉并直接 `prisma.providerIntegration.update(...)` → **守卫红**;恢复 → 绿。**当场证伪并在回报写明**
- [ ] 守卫前置断言:扫到的脚本数 ≥ 5(防扫描面塌了空转)
- [ ] 7 个现有使用方**跑得起来**:至少把 `scripts/e2e-elitehubz.ts` 与 `scripts/e2e-provider-config.ts` 各真跑一遍(`betting_test`),绿
- [ ] `npm run typecheck && npm test` 绿、`npm run docs:check` 绿,**贴退出码**

**本单无渲染层产出,不需要浏览器实机。**

## 5. 文件触碰面

`scripts/providerIntegrationFixture.ts` · `test/`(守卫)· 必要时 7 个 `scripts/e2e-*.ts` 的 import 行 · `docs/CHANGELOG.md`。
**不碰** `src/**` · `prisma/` · 任何页面。
⚠️ 与 T12 有**间接**关系:T12 会新写一个 E2E 并用这个夹具。两单文件面不相交,但**本单先合入更好**(否则 T12 那个新脚本会成为守卫的第一个漏网者)。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己动过的路径,**禁 `-A` / `.`**;验证与证伪在独立 worktree,主树里别人的在途文件一个不动、含 `git stash`;不碰 schema;收尾判据红了先查是不是自己造成的。
必含两条(协议 §3):① `docs/CHANGELOG.md` **开工前 `git status` 查**,在途就不碰、退回收口单;② **`git commit` 之前先 `git diff --cached --stat`**。
**开工前若见 `MERGE_HEAD` 或 `UU`,先报回来**(L-18)。
`.claude/rules/change-discipline.md`:**写完守卫立刻证伪,不能攒到最后**(②′);**负向断言尤其要防「锚点没了切出空串、断言恒真」**(②ᵃ,用 `test/sliceAt.ts` 的 `regionFrom`)。
本单跑 E2E 会真的动 `betting_test` 的接入行 —— **跑之前先确认没有别的会话在跑供应商类 E2E**(这正是本单要根治的事,在它生效之前靠人看一眼)。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**(临时 worktree + `git show --stat`)。条款 = 本单第 4 节。
