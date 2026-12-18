# T02 · 「跑完」那条出口从来没清过 —— 三个 E2E 在 `main()` 结尾自己 `process.exit`,`runE2E` 的收尾轮不到

> 独立单(**B 档**:只动测试基建 `scripts/` + `test/`,不碰产品代码;要碰 `src/` 就停下来升档上报)。**本单自包含**,新会话零上下文可直接开工。
> PO 2026-09-13 定:开这张单(裁决 D-215)。来源:「聚合器加密密钥透传」T01 执行会话第二轮回归停在第 39 步,顺藤摸瓜查出;指挥官已逐条核实。
> **从当前 master 起分支**(显式写 `master`),在自己的 worktree 里干活;worktree 要软链 `node_modules` 与 `.env`。

## 1. 为什么要修

T01(`6f4789cc`,本战役)把 5 个 E2E 的顶层出口换成 `scripts/e2eCleanup.ts` 的 `runE2E`,承诺「**成功与异常两条出口**都清」。而其中三个脚本的 `main()` 结尾**原本就有**一行 `process.exit(failed)`,T01 没挪走它 —— 进程在 `main()` resolve 之前就退出了,`runE2E` 的 `then` 分支(`runCleanups()`)**正常跑完时从不执行**,只有抛异常才清。

T01 合入时指挥官的验证只注入了异常、没测正常跑完;守卫 `test/e2eCleanupGuard.test.ts` 只钉「顶层是 `runE2E`、没有裸 `main()`」,没钉「`main` 里自己退出」。

**后果已兑现**(指挥官只读实测,2026-09-13):共享夹具租户 `e2e-fixture` 的客服协助每日上限停在 **1**(脚本只在收尾里改回 10)· 协助令牌 11 条 · `displayName=e2e-pwreset` 玩家 18 个 · `e2e-loginalert` 玩家 9 个 —— 于是本机聚合器停在第 39 步「密码找回 E2E」(`agentQuota` 按操作员滚动 24 小时计数,夹具 2 个操作员、脚本用无排序 `findFirst` 取人,抽到用过的那个就红),第 40 步以后全部没跑到。
上限与玩家已由指挥官经 PO 批准恢复(D-215);**另有 7 个对照租户(`e2e-pr-other-*` / `e2e-la-other-*`)同因残留,PO 尚未批准清理,你不许删**,只在回报里复核数目有没有再涨。

## 2. 事实(指挥官已核,你要自己复核再动手)

| 脚本 | `main` 里的退出 | 被跳过的收尾 |
|---|---|---|
| `scripts/e2e-password-reset.ts` | `:315` `process.exit(failed)` | 邮件出口还原 · 自建玩家 · **上限改回 10** · `e2e-pr-other-*` 租户 |
| `scripts/e2e-login-alert.ts` | `:347` `process.exit(failed)`;另有 `:111` / `:121` / `:131` 三处早退 | 9 个玩家 · `e2e-la-other-*` 租户 · 改过的租户配置 |
| `scripts/e2e-category-override.ts` | `:100` `process.exit(failed)`(在 `finally` 之后) | 覆盖行(固定 slug 租户,开局会清,危害小) |

`runE2E`(`scripts/e2eCleanup.ts:216`)的成功分支自己会 `process.exit(process.exitCode ?? 0)`,所以脚本只需要**设退出码、正常返回**。

## 3. 范围

### 3.1 要做的
1. 三个脚本把 `main()` 里的 `process.exit(failed)` 改成设 `process.exitCode`(注意 `failed` 的类型,退出码必须是 0/1)后正常返回;早退(`:111` / `:121` / `:131`)**改成抛错**(走 `runE2E` 的异常出口),除非你判定它们发生在任何清理登记之前、且改了会变坏 —— 那就写理由保留。
2. **守卫**:扩 `test/e2eCleanupGuard.test.ts`(或新文件):凡是顶层用 `runE2E` 的脚本,**代码行里不许出现 `process.exit(`**(注释不算;用 `test/sliceAt.ts` 的 `regionFrom` 或整文件扫,锚点丢了要炸)。报错点名文件与行号并说明「设 `process.exitCode` 后返回,否则 `runE2E` 的收尾轮不到」。
3. **数同类**:`grep -lE 'process\.exit' scripts/e2e-*.ts` 逐个判「它有没有登记在 `process.exit` 之后才会跑的收尾」(`onCleanup` / `trackTenant` / `finally` / 顶层 `.then` 里的清理)。给一张表:**文件:行 · 退出前登记了什么收尾 · 会不会被跳过 · 判定**。`runE2E` 用户以外的同形态**只报不修**。

### 明确不做
- 不改 `scripts/e2eCleanup.ts` 的 `runE2E` 语义(不许用「在 `process.on('exit')` 里跑异步清理」这类办法 —— `exit` 事件里异步不会执行);
- **不删那 7 个对照租户**,不对共享库做任何本单验证之外的写;
- 不改规矩文本:`.claude/rules/change-discipline.md` 那句「才真正补上」的勘误由指挥官在合入时按 PO 已批原文提交,你不碰;
- 不写 `docs/CHANGELOG.md`(指挥官写)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| schema / 业务流程 / 功能 / 后台页 / 玩家口径 | ❌ | 不碰产品代码,不新增模型 |
| 命令 / 运维动作 | ❌ | 不新增 |
| `.claude/rules/change-discipline.md` 勘误 | ✅ | 指挥官合入时提交,你不碰 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在 master 上**正常跑完**一次 `e2e-password-reset`(经 `npm run test:rewards` 聚合器或指挥官同口径 runner,**不许裸跑**),跑前跑后各只读数一次:`displayName=e2e-pwreset` 玩家数、`e2e-fixture` 的 `agentResetDailyMax`、`e2e-pr-other-*` 租户数 —— 修前应**涨**(玩家 +6、上限停在 1、租户 +1)。复现不出来就先查为什么,不许直接改。跑完你造出来的这批残留,修后第一次正常跑时由新代码清掉(说明清掉了哪批)。
- [ ] **两条出口都要测,三个脚本逐个**:① **正常跑完**:跑前跑后残留计数不变;② **中途抛异常**(字节备份后注入一个 `throw`,恢复不用 git、恢复后 `cmp`):残留同样不变。这一轮 T01 漏的正是 ①,**两条都要贴物证**。
- [ ] **守卫两个方向都要断**:① 把 `process.exit(failed)` 放回任一脚本 → 必红且点名那个文件与行号(纪律 ②ᵉ);② 只在注释里写 `process.exit(` → 不红;③ 扫描面前置断言(`runE2E` 用户数有下限,且三个脚本都在集合里)。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;回归 `SKIP_HTTP=1 npm run test:rewards` 跑一轮,报每步状态,**第 39 步应越过**;跑后复核三项残留计数与 7 个对照租户没有再涨。
- [ ] 数同类表(§3.1 第 3 条)交齐。

## 5. 文件触碰面

```
scripts/e2e-password-reset.ts
scripts/e2e-login-alert.ts
scripts/e2e-category-override.ts
test/e2eCleanupGuard.test.ts          (或新守卫文件)
docs/campaigns/2026-09-12-e2e夹具清理出口/verify/t02/   (新)
```
**不碰**:`src/` · `prisma/` · `scripts/e2eCleanup.ts` 的 `runE2E` 语义 · `.claude/rules/*` · `docs/CHANGELOG.md` · 那 7 个对照租户。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- scripts/ test/e2eCleanupGuard.test.ts` —— 有在途就停下来回报。
- **Bash 工具是 zsh**:不加引号的变量不拆词,测试文件逐个写出;`$变量` 后面紧跟 `:` 或中文一律写 `${变量}`;采证写 `cmd > f 2>&1; echo "EXIT=$?"`;存在性用 `grep -q`,别把期望为 0 的计数放在 `&&` 链尾。
- **提交进仓库的脚本不许写死本机绝对路径**(L-126)。
- 只 `git add` 自己动过的路径,暂存区校验与 commit 同一条命令(纪律 ②ᶠ);不合并、不推、不动 master;守卫红了三不许一必须(②ᵈ);证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(②⁵)。

### 提交
```
E2E「跑完」出口也清:三个脚本不再在 main 里自己 process.exit,守卫禁 runE2E 用户直接退出
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交跑三绿 + 回归,读两条出口的残留物证与守卫证伪。
- **回报固定五段**:① 做了什么(含数同类表)② 物证(逐条 `EXIT=`;修前复现的残留计数;三个脚本 × 两条出口的前后计数;守卫报错文案)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
