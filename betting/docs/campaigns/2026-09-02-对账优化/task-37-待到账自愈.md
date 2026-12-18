# T37 · 待到账自愈:流水里「待到账」的单子，订单后来入账且金额对上了，系统自动关掉

> 战役「对账优化」一期。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§4.3 细类表「待到账 ✅ 可自愈」(第 621 行)· §4.2 状态图「系统:重核变一致(仅可自愈细类)」(第 581 行);
> - 台账 D-462(拆分:「每 10 分钟那一轮加一步，只读 `kindSelfHealable` 登记表，不另起白名单，判定抽成纯层」)· **D-467**(本卡指挥官代定的口径)。
>
> 前置:T5(`83760214`)、T34(`f552bc47`)已合本地 master。「待到账」差错单由 T5 的流水核对产生。
>
> 流程档 **C**(自动关单属对账规则;服务 + 定时轮 + 纯层)· 验证档 **T3**(系统在无人参与下关闭差错单 = 新的自动处置口;判错会把真问题悄悄关掉，拿不准升一档)。**本卡不改表结构、不碰页面**，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

T5 上线后，流水里「对上了订单、但订单还没入账」的行会建一张 `awaiting_credit`(待到账)差错单，提示运营去「确认到账」。运营按提示入账之后，这张单子**不会自己消失**，要人再来关一次；忘了关，它就一直挂在差错台上、到期升级、占着「一般单每日汇总」。

PRD 把「待到账」标为可自愈。`autoClearException`(`reconExceptions.ts:655`)已经写好，但**全仓零调用方**(D-462 ④)。本卡把它接进差错台每 10 分钟一轮的升级巡检(`reconExceptionEscalate.ts:94`)。

## 2. 范围 + 明确不做

### 做

1. **纯层**(新文件 `src/lib/reconExceptionSelfHealSpec.ts`，名字带 `reconException` 前缀，自动进禁 import 守卫):
   - `selfHealVerdict(kind, facts)` 返回四种之一:
     - `heal`(可以自愈);
     - `blocked`(带可读原因：看起来该好了但对不上，不许自愈);
     - `not_yet`(还没好，下一轮再看);
     - `no_resolver`(这个细类还没有自愈判据)。
   - **按细类分派的判据表**，本卡只实现 `awaiting_credit` 一个。其余可自愈细类(`ours_missing` · `theirs_missing` · `status_diff` · `recon_unbalanced` · `player_claim_unverified`，以 `KIND_REGISTRY` 里 `selfHealable: true` 的实际集合为准)一律返回 `no_resolver`。它们目前没有建单方，等对应维度的采集卡再接。
   - 判据表**只从 `kindSelfHealable` 登记表派生可自愈集合**，不另写一份细类白名单(D-462)。`selfHealable: false` 的细类传进来，一律 `no_resolver` 并在调用层跳过。
2. **`awaiting_credit` 的判据**(指挥官代定,D-467):
   - 订单(差错单的 `orderId`,带 `tenantId` 回查)**仍未入账** → `not_yet`;
   - 订单已入账，且 `creditedUsdCents` = 外部项金额合计经 `manualDepositSpec.fiatCreditUsd(订单, 合计)` 换算的美元分 → `heal`。口径与 T5 判定、T34 配对**同一个换算函数**，不许另写;
   - 订单已入账但金额不等 → `blocked`,原因写明「订单已入账，但入账金额(我方)与流水(对方)不等」及两边数;
   - 订单已不是本租户的 / 查不到 / 外部项流水行查不到 / 币种不同 / 换算失败 → `blocked`,原因可读;
   - 订单是其他终态(过期、失败、已冲正等)→ `blocked`,原因写状态。
   - 外部项取自差错单 `theirsSnapshot.lines`(T5 格式 `reference` + `lineId`),按 `lineId` 回查 `SettlementLine`(带 `tenantId`)。
3. **接线**(`src/lib/reconExceptionEscalate.ts` 的 `runReconExceptionEscalationSweep`):
   - 在现有步骤**之前**加一步「0′ 自愈」。先自愈的原因：已经好了的单子，不该在同一轮里再被发升级通知。
   - 这一步抽成可单独调用的导出函数 `selfHealOpenExceptions({ now, tenantId? })`。巡检调用时不传 `tenantId`(全库);E2E 按自己的夹具租户调用。原因:`betting_test` 是共享库，全库巡检会顺带处理别的会话夹具里的单子，行为断言只许落在自己的租户上。只有行为 6 需要调整轮巡检。
   - 取状态为待处理 / 处理中(`OPEN` / `CLAIMED`)、细类可自愈的单子，每轮上限 500 张，按 `firstSeenAt` 升序。`PENDING_REVIEW` 不碰。
   - 逐张:回查事实(带该单 `tenantId`)→ 纯层判定 →
     - `heal`:调 `autoClearException`。遇到版本冲突(运营恰好同时处理了)就跳过，计入摘要，不抛;
     - `blocked`:**不关单**。给该单写一条系统时间线笔记「自愈受阻：<原因>」，**每张单只写一次**:原因不变就不重复写，原因变了再写一条。幂等做法自己定，回报写明;
     - `not_yet` / `no_resolver`:什么都不做。
   - `ReconEscalationSummary` 加字段:`selfHealed` · `selfHealBlocked` · `selfHealConflicts`。现有字段不动。
   - 单张单子出错(查询抛错等)不许拖垮整轮:记下来、跳过、计数，其余照跑。
4. **审计**:沿用 `autoClearException` 里现有的 `recon.exception.autocleared`,不新增。受阻笔记不写审计(它不改状态)。
5. **文档**:
   - `flows.md` 差错单生命周期节加「系统自愈」一段(哪些细类、判据、受阻怎么显示);
   - `product-architecture.md` 一句;
   - `modules.md`(仅 `docs:sync`);
   - `CHANGELOG`。

### 明确不做

- 其余可自愈细类的判据(没有建单方，留 `no_resolver`);
- 自愈后又不一致的「重开」:走 `openOrRecur` 现有逻辑，本卡不动;
- 页面改动:自愈后的单子在差错台按现有「已自愈」状态显示;受阻笔记走现有时间线;
- 归集(T35)、历史存量(T36);
- 改 `autoClearException` 本身的状态机或审计。确实要改的话，停下报告。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- 留档 `docs/campaigns/2026-09-02-对账优化/verify/t37/`:
  - 每个 E2E 的原始日志都存进这里(L-183),口头「全绿」不算;
  - 另写一份入库的 `证伪摘要.md`,原因是 `.log` 被 gitignore;照 `verify/t5/证伪摘要.md` 的格式。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表(本单不新增模型) |
| flows | ✅ | 系统自愈一段 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则 |
| handover / knowledge-base-player | ❌ | 挂在已有的 10 分钟巡检上，无新运维动作;玩家不可见 |
| 后台页面 → 实机 | ✅ | 不改页面，但要看一眼自愈后的单子在差错台的显示，见第 4 节 |
| CHANGELOG | ✅ | 一条 |
| reporting.ts | ❌ | 本单不改 schema,不涉及 |

### 取证(本地 master `f552bc47`,2026-09-25,指挥官核过)

```
src/lib/reconExceptions.ts:655          autoClearException:kindSelfHealable 校验 + OPEN/CLAIMED → AUTO_CLEARED,全仓零调用方
src/lib/reconExceptionSpec.ts:274       状态机:只有 OPEN / CLAIMED 能到 AUTO_CLEARED
src/lib/reconExceptionSpec.ts:32-64     KIND_REGISTRY;awaiting_credit / player_claim_unverified 等 selfHealable: true
src/lib/reconExceptionEscalate.ts:94    runReconExceptionEscalationSweep(scheduler 每 10 分钟;crossTenantSweeps 登记)
src/lib/reconStatementImport.ts:196-212 待到账单:orderId = 匹配到的订单;theirsSnapshot.lines = [{reference, lineId}]
src/lib/manualDepositSpec.ts            fiatCreditUsd(T5 / T34 同一换算)
```

## 4. 完成判据

**档位 T3**。基线 = 本地 master `f552bc47` 全量:**8445 / pass 8430 / todo 15 / fail 0**。15 条 todo 按 ADR-54 照跑照报，不许改。收尾写「基线 + 新增 − 删除 = 终数」;有动态生成的用例变化，也逐条说明。

### 先证明测量工具是对的

纯层逐格断言，不合成「至少一项」:
- `awaiting_credit`:未入账 → `not_yet` 一格;入账且金额相等 → `heal` 一格;入账金额差 1 分 → `blocked` 一格;订单终态非入账 → `blocked` 一格;流水行缺失 → `blocked` 一格;
- 每个 `selfHealable: true` 但没判据的细类 → `no_resolver`,逐个一格。这份清单从登记表派生，并在测试里**写死期望集合**,登记表一改测试就红，逼下一个人表态;
- `selfHealable: false` 的细类(抽 `suspense` · `amount_diff` 两个)→ `no_resolver` 各一格。

### 行为(服务层 E2E,新脚本 `scripts/e2e-recon-selfheal.ts`)

1. 待到账单 → 订单随后入账(用现有入账路径造，不绕账本)、金额相等 → 跑一轮巡检 → 单子变「已自愈」,时间线有「系统重核一致」,审计有 `recon.exception.autocleared`;摘要 `selfHealed` = 1。
2. 订单入账金额与流水不等 → 跑一轮 → 单子**仍未关**;时间线一条「自愈受阻：…」;**再跑一轮不重复写笔记**;摘要 `selfHealBlocked` 计数。
3. 订单仍未入账 → 跑一轮 → 单子不变、没有笔记。
4. 挂账(`suspense`)、差额(`amount_diff`)单子 → 巡检不碰(状态、版本、笔记数前后一致)。
5. 处于待复核(`PENDING_REVIEW`)的待到账单 → 不碰。
6. 同一轮里自愈掉的单子，**不出现在**这一轮发出的升级 / 日汇总通知计数里(断摘要数字或站内信条数)。
7. **隔离**:A 租户的待到账单，把订单号指向 B 租户的一张已入账订单(构造快照)→ `blocked`(查不到本租户订单),B 的订单不被读成 A 的。
8. **不动钱**:巡检前后分录数、玩家余额、订单状态与 `creditedUsdCents` 完全不变(逐字段比)。
9. 单张出错不拖垮整轮：构造一张快照损坏的单子，其余单子照常自愈。
10. 守卫：新文件在禁 import 扫描面内(贴证据)。

### 实机(差错台 1440 一份;自己的实例、`betting_test`、自己的夹具租户)

- 造一张待到账单并让订单入账，跑一轮巡检(直接调函数即可)→ 差错台列表里它显示「已自愈」,抽屉时间线有系统笔记;再造一张金额不等的，抽屉里看到「自愈受阻」笔记。
- 控制台零报错。本单不改列表列，写「列宽 / 横滚 / 行高：未改」,并按 verification-tiers §4 量一次确认。
- 读者：租户财务 / 运营。中心托管与自托管各写一句。
- 用完删夹具并回查为 0。**不借用现成租户**。

### 证伪(4 份，日志最后一行必须是 `EXIT=1`,用 `; echo EXIT=$? >> 日志` 追加，报错点名被拆项)

1. 纯层把金额比较去掉(入账即 `heal`)→ 行为 2 红;
2. 巡检取单去掉「细类可自愈」过滤、直接对所有单子调判据 → 行为 4 红(或 `autoClearException` 抛错使整轮红，都算，写明哪种);
3. 回查订单去掉 `tenantId` → 行为 7 红;
4. 受阻笔记去掉幂等 → 行为 2 的「不重复写」红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:`grep` 出 `runReconExceptionEscalationSweep` / `autoClearException` / `ReconEscalationSummary` 的全部调用方，**包括经 HTTP 路由或定时任务间接调用的**(T34 返修教训：纯文字 grep 会漏掉路由内部调用);`test-rewards.mjs` 里名字带「差错」「流水」「审批」的 E2E 全部实跑，原始日志存 `verify/t37/`。
- 已知旧红(另有会话在修，**不许在本卡里改**,跑到时写明「已知旧红，非本卡引入」):
  - `scripts/e2e-audit-same-tx-http.ts` 第 ② 段(解绑邮箱已下线);
  - `scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段(群发站内信已免审批)。

## 5. 文件触碰面

**写**:
- `src/lib/reconExceptionSelfHealSpec.ts`(新)
- `src/lib/reconExceptionEscalate.ts`
- `test/`(新纯层测试;同步现有测试，不许放宽)
- `scripts/e2e-recon-selfheal.ts`(新，服务层，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)
- `scripts/e2e-recon-exceptions.ts`:只在它断言 `ReconEscalationSummary` 形状、需要补新字段时改
- `docs/flows.md` · `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t37/`

**不碰**:
- `prisma/` · `src/lib/ledger.ts` · `src/lib/deposits.ts` · `src/lib/manualDeposit.ts` · `src/lib/manualDepositRun.ts` · `src/lib/approvals.ts` · `src/lib/reconStatement*.ts` · `src/lib/reconExceptionMatch.ts`(只读)
- `src/lib/reconExceptions.ts`:只读，本卡不需要改它。确实要改就停下报告
- 任何页面与接口文件(本卡不改前端、不加路由)· 归集相关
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
  - 后果(L-184 / L-185):build 会在 `.next/standalone/` 留下指向**全机共享 `node_modules`** 的软链，下一次 `next dev` 启动清理 `.next` 时会顺着软链把它整个删空，本机所有会话一起停摆。
  - 需要起服务一律用 `node_modules/.bin/next dev -p <端口>`(不用 npx),起之前先 `rm -rf .next`,跑完关服务再 `rm -rf .next`。
  - 发现共享目录异常，先查自己 worktree 的操作史，再说「外部」。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(含「对账体系不写分录」)· `.claude/rules/multi-tenant-isolation.md`。
  - 金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类。
- **资金红线**:自愈只改差错单状态、写笔记，不动钱、不改订单。**宁可不愈，不许错愈**:任何拿不准的情形都归 `blocked` 或 `not_yet`。
- **共享库**:`betting_test` 造的数据只在自己的夹具租户里，用完删掉;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170)。实机用自己的端口(不要 3000),先探端口。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
- 指挥官亲跑 `test-rewards.mjs` 里差错 / 流水 / 审批族 E2E。
- 一期关卡 G1 与 PO 走查带上：一张待到账单从上传到入账到自愈走完。
