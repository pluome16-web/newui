# T27 · 卡单监控的两条「超过 N 分钟」线,计时会不会被没有变化的写入刷新 —— 先实证，再定怎么修

> 战役「对账优化」一期，可插队。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - 盘点 `docs/inventory/audit-2026-09-15-对账.md` 第 50 行(问题 #11)· 第 113–117 行(N-4 判据)· 第 180 行(「先写 E2E 实证，证实了再改」);
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` 第 220 行 · 第 853 行(B15)· 第 889 行(「修前先实证」);
> - 台账 D-484(本卡口径)。
>
> 前置：无。
>
> **本卡分两段**:
> - **第①段 · 实证**:只写测试、不改产品代码。流程档 **B**,验证档 T2。
> - **第②段 · 修复**:等指挥官看完第①段的证据再定(可能改写入点，也可能要加列 —— 加列就要按含 schema 的卡分段走)。**第①段做完就停，回报指挥官，不许顺手修。**
>
> 执行者在回报第一句声明档位，可推翻。

## 1. 背景

资金监控页(`src/app/api/admin/reconciliation/funds/route.ts`)有三条「卡单」线，都按 `updatedAt` 算「卡了多久」:

| 线 | 条件 | 疑点 |
|---|---|---|
| 充值长时间确认中 | `DepositOrder.status = 'CONFIRMING'` 且 `updatedAt` 早于 N 分钟(`route.ts:42`) | 扫链每一轮都会重写确认中的订单，确认数没变也写 → `updatedAt` 一直是新的 → 永远不满 N 分钟 |
| 卡在待打款 | `payoutStatus` ∈ QUEUED / STALLED 且 `updatedAt` 早于 N 分钟、且不在退避中(`payoutStuck.ts` `stuckQueuedWhere`) | 签名器领单的租约 10 分钟一续，比 15 分钟门槛短 → 签名器领了单反复失败时，这条线可能恒为 0 |
| 已广播未确认 | `payoutStatus = 'SENT'` 且 `updatedAt` 早于 N 分钟，或 DISPUTED | **09-11 已修过**(`payoutStuck.ts` `stuckSentWhere` 注释:出款监听「内容没变就不写库」)—— 本卡拿它当对照组 |

后果：这两条线本该报警的时候，页面显示「没有卡单」,而且没有任何报错。其中「卡在待打款」对应的是**已经从玩家余额里扣掉、还没打到链上的钱**。

盘点只推断了原因，还没有实证。

## 2. 范围 + 明确不做

### 第①段 · 做

1. **找到真实的写入点**:扫链程序里重写确认中订单的那一处(文件已经不叫 `chainWatcher.ts`,自己 grep `CONFIRMING` 与确认数字段找)· 签名器领单 / 续租写 `Transaction` 的那一处。每一处写明文件:行号、写了哪些列、确认数 / 状态没变时写不写。
2. **新 E2E `scripts/e2e-stuck-anchor-proof.ts`**(夹具租户、`betting_test`):
   - **充值线**:造一张 CONFIRMING 订单，把它的 `updatedAt` 调到 N+5 分钟前 → 断言资金监控的判定条件能数到它;然后用**真实的扫链写入函数**跑一轮「确认数没变」(桩掉链上读数，只让确认数保持不变)→ 再判一次，看还数不数得到。
   - **待打款线**:造一张 QUEUED 出款单、`updatedAt` 调到 N+5 分钟前 → 断言能数到;然后用**真实的签名器领单 / 续租函数**模拟「领了单、不回报」×3 轮 → 再判。
   - **对照组**:已广播未确认线同样造数据 → 跑一轮出款监听「内容没变」→ 断言**仍然**数得到(09-11 修过，应当是绿的;要是也红了，说明测试手法有问题，先查手法)。
   - 判定必须调**页面实际用的那份条件**(`stuckQueuedWhere` / `longConfirmingWhere` 的同一份写法;如果 `longConfirmingWhere` 是写在路由里的局部变量，E2E 里照抄并在回报里注明「照抄自 `route.ts:42`,第②段要抽出来」)。
3. **E2E 的断言写成「现状」**:问题被证实，就断言「刷新之后数不到」,并在断言文案里写明这是缺陷的实证、第②段修完要翻转;没被证实，就断言「仍然数得到」。**两种结果都不是失败，如实回报即可。**
4. 不登记进 `test-rewards.mjs` 的常规回归(第②段修完、断言翻转之后再登记);登记进 `dbScriptScopes.ts`(守卫会逼)。

### 第①段 · 明确不做

- 不改任何产品代码(`src/` 一行不动)。
- 不改门槛常量。
- 不动已广播未确认那条线。

## 3. 交付物与取证

- 一个提交，不 amend。
- `docs/campaigns/2026-09-02-对账优化/verify/t27/`:
  - 原始日志 `.log`(被 gitignore,留在工作区磁盘上,L-187);
  - 入库的 `实证结论.md`:三条线各一段 —— 证实 / 未证实 · 写入点文件:行号 · 刷新前后判定结果 · 你建议的修法(至少两种、各自的代价,**不许动手**)。

### 文档回写

| 表里那一行 | 本段 | 说明 |
|---|---|---|
| 其他各行 | ❌ | 第①段只加测试脚本，不改行为 |
| CHANGELOG | ✅ | 一条(「实证」) |

### 取证(本地 master `aca40fd2`,2026-09-26,指挥官核过)

```
src/app/api/admin/reconciliation/funds/route.ts:42   longConfirmingWhere:CONFIRMING + updatedAt < N 分钟前
src/lib/payoutStuck.ts                                stuckQueuedWhere(QUEUED/STALLED + updatedAt)· stuckSentWhere(09-11 修过的对照组)
docs/inventory/audit-2026-09-15-对账.md:50 / :113-117 / :180   问题 #11 与判据 N-4
```

## 4. 完成判据

**档位 T2**。基线由指挥官在派单消息里给出;15 条 todo 按 ADR-54 照跑照报。新 E2E 会让 `test/e2eCleanupGuard.test.ts` 自动多出 ④ / ⑪ 两条，照实写进算式。

### 先证明测量工具是对的

- 三条线在「没有任何后续写入」时都数得到(E2E 第一步，每条线各一个断言)。
- 对照组(已广播未确认)在「内容没变」的一轮之后仍然数得到。

### 行为

- 充值线、待打款线各得出一个明确结论(证实 / 未证实),并有原始日志支撑;
- 写入点逐个列出，含「没变化时写不写」的依据(代码行 + E2E 观测到的 `updatedAt` 前后值)。

### 证伪(1 份，末行 `EXIT=1`)

- 把对照组的「内容没变就不写库」临时拆掉(`payoutWatcher.noteCheckIssue` 那一处),对照组断言必须红 —— 证明这套 E2E 手法抓得到这类问题。恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`。
- 用完删夹具并回查为 0;不借用现成租户。

## 5. 文件触碰面

**写**:`scripts/e2e-stuck-anchor-proof.ts`(新)· `scripts/dbScriptScopes.ts`(登记)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t27/`

**不碰**:`src/` 全部 · `prisma/` · `scripts/test-rewards.mjs` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/inventory/`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径，禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;单个 `-m`。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185:build 留下的软链会让下一次 `next dev` 删空全机共享的 `node_modules`)。本段不需要起服务。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **共享库**:`betting_test` 的夹具只在自己的租户里;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170)。**调扫链 / 签名器 / 出款监听的真实函数时，只对自己夹具租户的行调用**;若某个函数只能全库跑，停下报告，不许在共享库上全库跑(L-189)。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T2:读 diff + 复证 1 份);第一步先 `ls verify/t27/`,没有原始日志直接退回(L-187)。
- 第②段由指挥官读 `实证结论.md` 之后另行定稿。
