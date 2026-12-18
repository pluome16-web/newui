# T16 · 中心链上对账饿死:核不了的行不再永远堵在前 20 位，服务状况看得到三态计数

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§3.10–3.12 D13(第 490 行)· 批次 B7(第 840 行)· 盘点 #5(第 883 行)、#10(第 888 行)· 三态标签「对象数 0 不许绿」(第 815 行);
> - 台账 **D-470**(本卡指挥官代定的口径)。
>
> 前置：无(PRD 标「可插队」)。
>
> 流程档 **B**(服务层 + 服务状况的状态词;不碰资金、不跨租户数据)· 验证档 **T2**(改取数条件与判定)。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

自托管中心每小时核一次「实例上报的充值 / 出款」和链上是否一致(`scheduler.ts:548` 的 `central-recon` → `centralRecon.ts:106` 的 `runRecon`)。PO 定了自托管不再上报别的东西之后，这是平台看自托管资金真伪的**唯一信号**(PRD 第 840 行)。

但它会**饿死**:
1. 每轮每实例、每类只取 20 行，取数条件只排除「已有非『核不了』结论」的行(`centralRecon.ts:138`、`:168`),**没有排序**。
2. 「核不了」(`unverified`)的行每轮都会被重新选中。至于那些被 `continue` 跳过、**根本不落结论**的行(网络不支持、缺 `logIndex`,`centralRecon.ts:142`、`:172`),更是每轮都回来。
3. 只要这类行凑满 20 行，后面新上报的单子就永远轮不到核对，而且没有任何信号。

另外:
- 中心页 09-15 已删。服务状况那一行只在「不一致 > 0」时变黄(`cronDegraded.ts:757`),「核不了」和「待判」的数量**哪里都看不到**;
- 实例数为 0 或对象数为 0 时，那一行显示绿色「正常」—— 等于对一个没核过任何东西的检查给了肯定结论(盘点 #10)。

## 2. 范围 + 明确不做

### 做

1. **选取改为轮转**(`src/lib/centralRecon.ts` 的 `runRecon`,充值、出款两段都改):
   - 候选 = 最新状态满足现有条件、且**没有结论或结论为「核不了」**的行(已有「一致 / 不一致」结论的仍然排除，这一点不变)。
   - 排序:**从没核过的优先**,其次按 `CentralRecon.checkedAt` 最早。
   - 每类每实例每轮仍是 `limit` 行(默认 20,调度传 20,不改)。
   - 用 `LEFT JOIN "CentralRecon"` 取代 `NOT EXISTS`,排序写在 SQL 里，不在内存里排。
2. **核不了也落结论**:凡是本轮选中、但因网络不支持或缺 `logIndex` 没法核的行，落 `unverified`,并写可读原因(照现有「缺 netCents 元数据，待人工核对」的写法)。这样它们的 `checkedAt` 会更新，参与轮转。
3. **三态计数**(新纯层函数，放 `src/lib/centralReconSpec.ts`,新文件):
   - `runRecon` 返回值与调度的 summary 增加**全量**计数(不是本轮计数):
     - `consistent`(一致 = `ok`);
     - `mismatched`(不一致 = `mismatch`);
     - `unresolvable`(核不了 = `unverified`);
     - `pending`(待判 = 符合候选条件、但还没有结论);
     - `objects`(总对象数)。
     调度层按实例求和，保留现有 `instances` / `checked` / `mismatches` 字段不动。
   - 纯层判定 `centralReconState(summary)` 返回状态词和说明:
     - `instances = 0` → 「无实例」;
     - `objects = 0` → 「无对象」;
     - 否则给出一句含四个数的说明，例如「一致 N · 不一致 N · 核不了 N · 待判 N」。
4. **服务状况**:
   - `central-recon` 那一行的说明显示上面那句四个数。
   - 实例或对象为 0 时，状态词显示「无实例 / 无对象」,**不显示绿色「正常」**。走 `cronSpec.ts:225-236` 已有的 `statusLabel` 优先机制;行的数据在哪里拼，照六合彩那一行的先例，自己查清楚。
   - **降级判据**(`cronDegraded.ts:757`):「不一致 > 0 → 黄」不变;「核不了」**不单独变黄**,只在说明里显示数量(D-470 ②)。
5. **文档**:
   - `flows.md` 自托管中心对账一段(轮转规则、三态计数、状态词);
   - `product-architecture.md` 一句;
   - `modules.md`(仅 `docs:sync`);
   - `CHANGELOG`。

### 明确不做

- 「核不了」行的人工处置入口(没有页面可放;随 T23 平台对账总览的下钻再做，回报里写一句留位);
- 改核验本身(`verifyDeposit` / `verifyPayout`)、调频率、调 `limit`;
- 把 D13 接进差错台(平台侧，不建租户差错单);
- 恢复中心页。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- 留档 `docs/campaigns/2026-09-02-对账优化/verify/t16/`:
  - 每个 E2E 的原始日志都存进这里(L-183);
  - 另写一份入库的 `证伪摘要.md` 与 `live-verify.md`,原因是 `.log` 被 gitignore。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表(本单不新增模型) |
| flows | ✅ | 自托管中心对账一段 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则 |
| handover / knowledge-base-player | ❌ | 挂在已有的每小时任务上，无新运维动作;玩家不可见 |
| 后台页面 → 实机 | ✅ | 服务状况那一行，见第 4 节 |
| CHANGELOG | ✅ | 一条 |
| reporting.ts | ❌ | 本单不改 schema,不涉及 |

### 取证(本地 master `f771cb70`,2026-09-25,指挥官核过)

```
src/lib/scheduler.ts:548-560        central-recon:每小时,每实例 runRecon(prisma, id, 20),summary = { instances, checked, mismatches }
src/lib/centralRecon.ts:106         runRecon(db, instanceId, limit = 20)
src/lib/centralRecon.ts:138 / :168  NOT EXISTS ... verdict <> 'unverified':无排序,核不了的行每轮重选
src/lib/centralRecon.ts:142 / :172  网络不支持 / 缺 logIndex → continue,不落结论
src/lib/cronDegraded.ts:757-760     只在 mismatches > 0 时黄;注释说 unverified「由中心页单独列」,而中心页 09-15 已删
src/lib/cronSpec.ts:225-236         cronStatusLabel:行自带 statusLabel 优先(六合彩先例)
prisma/schema.prisma:2027-2036      CentralRecon @@id([instanceId, kind, pk]),checkedAt 已有
```

## 4. 完成判据

**档位 T2**。基线 = 本地 master `f771cb70` 全量:**8470 / pass 8455 / todo 15 / fail 0**。15 条 todo 按 ADR-54 照跑照报，不许改。收尾写「基线 + 新增 − 删除 = 终数」;有动态生成的用例变化，也逐条说明。

### 先证明测量工具是对的

纯层 `centralReconState` 逐格断言，不合成「至少一项」:
- 无实例一格;
- 有实例、无对象一格;
- 四个数各自非零、其余为零，各一格(说明里数字对得上);
- 不一致 > 0 时降级判据给黄一格;只有核不了 > 0 时不黄一格。

### 行为(服务层 E2E,新脚本 `scripts/e2e-central-recon-rotation.ts`)

用自建的一次性 `CentralInstance` 夹具(实例号带随机后缀),只对它调 `runRecon`,**不跑整轮调度**(共享库里可能还有别的实例)。造出款事件时**不带 `netCents`**,这样结论必然是「核不了」,不用打链上 RPC。

1. **不饿死**:造 25 笔出款(都会判核不了)。
   - 第一轮核 20 笔;
   - 第二轮必须先核剩下 5 笔从没核过的，再补最早核过的 15 笔;
   - 断言两轮之后 25 笔**都有结论**。
2. **核不了参与轮转**:第三轮选中的是 `checkedAt` 最早的那批(断言 `checkedAt` 被更新)。
3. **跳过的行也落结论**:造一笔网络不在支持列表里的充值事件 → 本轮落 `unverified`,原因可读，不再是「不落结论」。
4. **已有「一致 / 不一致」结论的行不再被选中**(预置两条结论行，断言它们的 `checkedAt` 不变)。
5. **三态计数**:`runRecon` 返回的四个数与夹具构造一致;对象为 0 的实例返回 `objects = 0`。
6. **隔离**:另一个夹具实例的事件不出现在本实例的计数和选取里。
7. 跑完删夹具(实例、事件、结论)并回查为 0。

### 实机(服务状况 1440 一份;自己的实例、`betting_test`)

- 平台视图打开服务状况 → 「自托管中心链上对账」那一行:
  - 说明显示四个数;
  - 没有实例或对象时，状态词是「无实例 / 无对象」,不是绿色「正常」。
- 这一行的数据来自调度结果。实机可以直接调一次该任务的 `run()` 或往调度结果里写一条，写法自己定，回报写明;跑完恢复原值(`SystemState` 的 `cron:central-recon` 行:先读现值、再按差量放回，不整行覆盖别人的)。
- 控制台零报错。本单不改表格列，写「列宽 / 横滚 / 行高：未改」,并按 verification-tiers §4 量一次确认。
- 读者：平台运营。中心托管写一句;自托管写一句(自托管实例里没有这个任务或它不适用的话，写明)。

### 证伪(2 份，日志最后一行必须是 `EXIT=1`,用 `; echo EXIT=$? >> 日志` 追加，报错点名被拆项)

1. 去掉排序(或改回 `NOT EXISTS` 不排序)→ 行为 1 红;
2. 纯层把「对象 0」判成正常 → 纯层「无对象」那一格红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:列出 `runRecon` 的全部调用方，包括 `src/app/api/central/recon/route.ts` 这条路由和调度，改了返回形状就逐个核;`test/cronDegraded*.test.ts` · `test/cronSpec.test.ts` 相关用例同步(不许放宽)。
- 已知旧红(另有会话在修，不许在本卡改;跑到时写明「已知旧红，非本卡引入」):`scripts/e2e-audit-same-tx-http.ts` 第 ② 段 · `scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段。

## 5. 文件触碰面

**写**:
- `src/lib/centralRecon.ts`
- `src/lib/centralReconSpec.ts`(新)
- `src/lib/scheduler.ts`(只改 `central-recon` 那一段的 summary)
- `src/lib/cronDegraded.ts`(只改 `central-recon` 判据与注释)
- 服务状况行的状态词拼装处(照六合彩 `statusLabel` 先例，在 `src/lib/` 里)
- `test/`(新纯层测试;同步现有测试，不许放宽)
- `scripts/e2e-central-recon-rotation.ts`(新，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)
- `docs/flows.md` · `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t16/`

**不碰**:
- `prisma/` · 资金与账本文件 · 差错台相关文件(`src/lib/reconException*`)· 服务状况页面组件本身(状态词和说明由服务端给，页面现有渲染即可)
- 两份已知旧红脚本 · `.claude/rules/` · 两份 PRD · 本战役 `plan.md` · `docs/inventory/overview-2026-09-10.html`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径，禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- 凡本单要写的 `docs/*.md`,开工前 `git status` 查，在途的不碰、退回指挥官。
- `git commit` 前 `git diff --cached --stat`;add + 校验 + commit 写在同一条命令里;不 amend;单个 `-m`。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**。
  - 后果(L-185):build 会在 `.next/standalone/` 留下指向全机共享 `node_modules` 的软链，下一次 `next dev` 清理 `.next` 时会把它整个删空，本机所有会话一起停摆。
  - 起服务一律用 `node_modules/.bin/next dev -p <端口>`(不用 npx),起之前和关掉之后都 `rm -rf .next`。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/multi-tenant-isolation.md`(平台监管查询怎么写)。
- **共享库**:`betting_test` 里造的夹具只用自己的实例号，用完删掉;不许写任何无 `tenantId`、也无自己实例号的全局单例行(L-170);`SystemState` 的调度结果行按差量恢复。实机用自己的端口(不要 3000),先探端口。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T2:读 diff + 树恒等 + 复证 1 份;第 8 条逐条对本卡第 4 节)。
- 一期关卡 G1 与 PO 走查带上：服务状况里这一行的四个数。
