# T35 · 归集验真失败进差错台:链上核不到按严重、金额不符按一般,「已核实，知悉」改成经差错服务关单、原因必填

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:第 16 行(旧 R3「已核实，知悉」改走差错服务、原因必填)· 第 109 行(验真判定不动;MISMATCH 进差错台)· §3.3 D03(第 456–458 行)· 细类表第 609 行(**2026-09-25 勘误**:`theirs_missing` 加 D03,D03 不自愈)· 第 742 行(归集页按钮与差错台「同一张单、同一关闭服务」)· 第 781 / 805 行(归集页保留，处置改调差错服务);
> - 旧 PRD `docs/prd/2026-09-02-sweep-chain-verify.md` R3;
> - 台账 D-462(拆分)· **D-473**(PO 选 A:分级口径)· **D-474**(本卡指挥官代定的其余口径)。
>
> 前置:T3 / T30 / T34 / T37 已合本地 master。
>
> 流程档 **C**(验真 + 差错服务 + 接口 + 归集页，跨 3 层;资金事实的处置)· 验证档 **T3**(新的严重单来源 + 双人复核接线 + 告警恢复条件)。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

归集验真(`sweepVerify.ts:170` `verifyPendingSweeps`,挂在每日偿付核对轮上)把「签名器回报的归集」逐笔对链上。对不上的行记为 `MISMATCH`,附一句原因(`verifyNote`)。

现在的处置是归集页一个按钮「已核实，知悉」(`sweep-ack/route.ts`):
- 一键写 `acknowledgedAt`,**不填原因、不经差错服务、不要第二个人**;
- 「未处置的 MISMATCH」计数(`sweepVerify.ts:275` `countUnackedMismatches`)有两个消费方：资金监控页的计数、偿付核对的告警恢复条件(`solvency.ts:416`)。

PO 2026-09-25 定(D-473 ②):
- 「链上核不到」(没有这笔交易、交易回滚、找不到对应转账)是**严重**:它可能是有人拿一笔假归集掩盖资金去向;
- 「金额不符」是**一般**;
- 系统自动标出的「交易号大小写重复行」不进差错台。

## 2. 范围 + 明确不做

### 做

1. **验真结论带原因码**(`src/lib/sweepVerifySpec.ts`):
   - `SweepVerdict` 的 MISMATCH 分支加 `reason`,取值为:
     - `not_on_chain`(链上没有这笔交易);
     - `no_matching_transfer`(交易里没有对应转账;Tron 回滚也落这里，取数层给的具体文案照旧放 `note`);
     - `missing_contract`(旧格式行缺合约，无法核对);
     - `amount_mismatch`(金额不符，带链上与回报两个数)。
   - 判定逻辑与文案**一字不改**,只加原因码。PRD 第 109 行「验真判定不动」。
2. **原因码 → 差错单细类**(纯层，放 `sweepVerifySpec.ts` 或新文件 `src/lib/sweepExceptionSpec.ts`):
   - `not_on_chain` / `no_matching_transfer` → `theirs_missing`(严重);
   - `amount_mismatch` → `amount_diff`(一般):
     - 差额 = 回报 − 链上，单位为该代币最小单位;
     - `diffUnit` 写代币合约;
     - 能按该代币精度换算美元分的，用 `fundsMath.usdCentsFromBaseUnits` 写 `diffUsdCents`,不能换算的留空;
   - `missing_contract` → `field_diff`(一般。D-474 ①:这是「核不了」,不是「证实造假」)。
3. **登记表**(`src/lib/reconExceptionSpec.ts`):`theirs_missing` 的 `dimensions` 加 `D03`(PRD 勘误)。**不改它的 `selfHealable`**。T37 的自愈判据表对 `theirs_missing` 本来就是 `no_resolver`;在自愈纯层的注释里写一句「D03 的 `theirs_missing` 不许自愈：验真 MISMATCH 是终态」,并用一条测试钉住：给 `theirs_missing` 加判据时，必须按维度排除 D03。
4. **建单**:`verifyPendingSweeps` 判 MISMATCH 时，在**同一事务**里:
   - 更新 `SweepRecord`;
   - `openOrRecur({ ..., tx })` 建 D03 差错单:
     - `sweepId` = 该行;
     - `dedupeKey` = `D03:<细类>:sweep:<sweepId>`;
     - 快照：我方写回报的 from / to / 合约 / 数额 / txHash,对方写链上看到的,`_verifyNote` 放原文。
   - 事务失败 → 这一行保持 PENDING,下一轮重验。不许出现「标了 MISMATCH 但没建单」。
5. **大小写重复行**(`normalizeSweepTxHashes`):
   - 标 MISMATCH 的**同一条语句**里一并写 `acknowledgedAt`(系统判定无需处理);
   - 存量里已标、但 `acknowledgedAt` 为空的重复行，也在这一步补上(靠 `verifyNote` 原文 + 大小写变体条件圈定，幂等);
   - **不建差错单**。
   - `countUnackedMismatches` 的定义(MISMATCH 且 `acknowledgedAt` 为空)**不改**。
6. **关单 ↔ `acknowledgedAt` 同事务**(`src/lib/reconExceptions.ts`):
   - `applyClose`(直接关单和复核批准后执行，两条路都经过它)里：若该单 `dimension = 'D03'` 且有 `sweepId`,同一事务把那条 `SweepRecord` 的 `acknowledgedAt` 写成关单时刻(条件：本租户、`MISMATCH`、尚未写过);
   - `reopenException` 里对称地把它清空。
   - 这样无论从归集页还是差错台关，归集页和告警恢复条件看到的都是同一个事实。
7. **归集页按钮改造**:
   - `sweep-ack` 路由改为收 `{ id, reason, note }`:
     - `reason` 只许三个判断型原因:「确认无需处理」「已转技术处理」「确认不追回」;
     - `note` 必填;
     - 找到或建出这条 `SweepRecord` 的差错单(存量没有单的行，用 `verifyNote` 原文经纯层反推原因码;推不出的按 `theirs_missing` 从严)→ 调 `closeWithReview`。
   - 严重单走双人复核，返回「已提交复核」。
   - 权限不变(`recon.manage`)、租户作用域不变;拒绝原因可读、写 `.rejected` 审计。
   - `SweepClient.tsx` 的「已核实，知悉」改成弹窗：选原因 + 填说明 → 显示「已关闭」或「已提交复核，等第二个人批准」。按 `admin-design.md`,弹窗里写明「严重单需要第二个人批准」。
   - 页面上 MISMATCH 行显示关联差错单号，能点到差错台。
8. **文档**:
   - `flows.md` 归集验真一节(分级、建单、关单同事务、重复行);
   - `product-architecture.md` 一句;
   - 旧 PRD `2026-09-02-sweep-chain-verify.md` 的 R3 处加一行推翻指针(「2026-09-25 起改经差错服务关单，见 reconciliation-system PRD 第 16 行 · 对账战役 T35」),正文不改;
   - `modules.md`(仅 `docs:sync`);
   - `CHANGELOG`;
   - `docs/knowledge-base-player.md` 不涉及(玩家不可见)。

### 明确不做

- 验真判定本身、验真频率、补录轮;
- D03 反向(充值地址的每笔转出去向核对,PRD §3.3 后半):属加密勾对(T8);
- 历史 MISMATCH 存量**批量**建单:T36 做。本卡只保证归集页点按钮时能「找到或建出」单;
- 差错台页面改动(D03 单按现有差错台显示即可)。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- 留档 `docs/campaigns/2026-09-02-对账优化/verify/t35/`:
  - 每个 E2E 的原始日志都存进这里(L-183);
  - 另写一份入库的 `证伪摘要.md` 与 `live-verify.md`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表(本单不新增模型) |
| flows | ✅ | 归集验真一节 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则(对账不写分录已在 T5 落地) |
| handover / knowledge-base-player | ❌ | 无新运维动作;玩家不可见 |
| 后台页面 → 实机 | ✅ | 归集页 + 差错台，见第 4 节 |
| CHANGELOG | ✅ | 一条 |
| reporting.ts | ❌ | 本单不改 schema,不涉及 |

### 取证(本地 master `a1e8872a`,2026-09-25,指挥官核过)

```
src/lib/sweepVerifySpec.ts:27-29 / :69-78   SweepVerdict 只有 note;四种 MISMATCH 文案
src/lib/sweepVerify.ts:154-168             normalizeSweepTxHashes:大小写变体标 MISMATCH,不写 acknowledgedAt
src/lib/sweepVerify.ts:170-205             verifyPendingSweeps:逐行 update,无事务、不建单
src/lib/sweepVerify.ts:275                 countUnackedMismatches(消费方:solvency.ts:416 · api/admin/reconciliation/funds · api/admin/sweep/overview)
src/app/api/admin/reconciliation/sweep-ack/route.ts   一键写 acknowledgedAt,无原因
src/app/admin/sweep/SweepClient.tsx:194 / :347-354     「已核实,知悉」按钮
src/lib/reconExceptions.ts:411 / :681      applyClose · reopenException
src/lib/reconExceptionSpec.ts              theirs_missing dimensions 不含 D03(PRD 已勘误)
```

## 4. 完成判据

**档位 T3**。基线在派单提交上由指挥官给出(见派单消息);15 条 todo 按 ADR-54 照跑照报，不许改。收尾写「基线 + 新增 − 删除 = 终数」;有动态生成的用例变化，也逐条说明。

### 先证明测量工具是对的

纯层逐格断言:
- 四种原因码 → 细类，各一格;
- `verifyNote` 原文反推原因码：四种文案各一格，外加推不出一格(从严给 `theirs_missing`);
- `amount_mismatch` 的差额与美元分换算：正负各一格、不能换算一格;
- 验真判定文案不变：现有四种文案逐字断言。

### 行为(服务层 E2E,新脚本 `scripts/e2e-sweep-exception.ts`;HTTP 部分可并入或另起)

1. 注入桩取数：一行「链上没有」、一行「金额不符」、一行「缺合约」→ 跑验真 → 三行 MISMATCH,各有一张 D03 单，细类与严重度对:`theirs_missing` 严重 · `amount_diff` 一般 · `field_diff` 一般。**同一行再验不重复建单**。
2. 建单失败(构造)→ 该行仍是 PENDING,没有「MISMATCH 无单」的行。
3. 大小写重复行 → MISMATCH 且 `acknowledgedAt` 已写，没有差错单;`countUnackedMismatches` 不计它。
4. 归集页按钮(HTTP):
   - 一般单 + 「确认无需处理」+ 说明 → 单子关闭、`acknowledgedAt` 已写、计数减 1;
   - 严重单 → 返回「已提交复核」,`acknowledgedAt` 仍空;另一人批准后才关单并写 `acknowledgedAt`;
   - 缺说明 / 原因不在三个之内 → 拒绝，原因可读，写 `.rejected` 审计。
5. 从**差错台**关同一类单子 → 归集页那行同样显示已核实，计数同样减 1(同一事实)。
6. 重开 → `acknowledgedAt` 清空，计数加回。
7. 存量行(没有单的 MISMATCH)点按钮 → 先建出单再走关单;原因码从 `verifyNote` 反推正确。
8. **不动钱**:全程分录数、余额不变。
9. **隔离**:A 租户操作员调 B 租户那行的 `sweep-ack` → 按「找不到」拒绝(与现状一致，不泄露状态);A 的差错台看不到 B 的 D03 单。
10. 偿付核对的告警恢复条件：所有 MISMATCH 都处置完(关单)后，恢复条件判为已处置(调纯层或直接断 `countUnackedMismatches = 0`)。

### 实机(1440;自己的实例、`betting_test`、自己的夹具租户)

- **归集页**:
  - MISMATCH 行显示关联差错单号，点得到差错台;
  - 按钮弹窗能选原因、必须填说明;
  - 一般单关闭后显示已核实;严重单显示「已提交复核」。
- **差错台**:D03 单抽屉可读(回报 vs 链上)。
- 控制台零报错。归集页表格若加了列：各列实测列宽 / 横滚(`scroll.x`)/ 行高附数字;没加列写「列宽 / 横滚 / 行高：未改」并量一次确认。
- 读者：租户财务 / 运营。中心托管与自托管各写一句。
- 用完删夹具并回查为 0。**不借用现成租户**。

### 证伪(4 份，日志最后一行必须是 `EXIT=1`,用 `; echo EXIT=$? >> 日志` 追加，报错点名被拆项)

1. 原因码映射把「链上没有」映成一般 → 行为 1 红;
2. `applyClose` 去掉写 `acknowledgedAt` → 行为 4 或 5 红;
3. 建单挪出事务(先标 MISMATCH、后建单，中间构造失败)→ 行为 2 红;
4. `sweep-ack` 去掉租户条件 → 行为 9 红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:
  - `verifyPendingSweeps` / `normalizeSweepTxHashes` / `countUnackedMismatches` / `applyClose` / `reopenException` / `closeWithReview` 的全部调用方(含定时任务、路由的间接调用)逐个核;
  - `test-rewards.mjs` 里名字带「归集」「差错」「审批」「偿付」的 E2E 全部实跑，原始日志存 `verify/t35/`。
- 已知旧红：别的会话正在修,**不许在本卡改**;跑到时如果还红，写明「已知旧红，非本卡引入」:
  - `scripts/e2e-audit-same-tx-http.ts` 第 ② 段;
  - `scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段。

## 5. 文件触碰面

**写**:
- `src/lib/sweepVerifySpec.ts` · `src/lib/sweepVerify.ts`(纯层映射如另开文件，一并写)
- `src/lib/reconExceptionSpec.ts`(只给 `theirs_missing` 加 `D03`)
- `src/lib/reconExceptionSelfHealSpec.ts`(只加注释与守卫需要的导出，不改判定)
- `src/lib/reconExceptions.ts`(`applyClose` · `reopenException`)
- `src/app/api/admin/reconciliation/sweep-ack/route.ts` · `src/app/admin/sweep/SweepClient.tsx` · 归集记录读接口(若要带出差错单号)
- `src/lib/auditActionLabels.ts`(如新增审计动作)
- `test/`(新纯层测试;同步现有测试，不许放宽)
- `scripts/e2e-sweep-exception.ts`(新，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)
- `docs/flows.md`(或分册)· `docs/product-architecture.md` · `docs/prd/2026-09-02-sweep-chain-verify.md`(只加一行指针)· `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t35/`

**不碰**:
- `prisma/` · `src/lib/ledger.ts` 等记账执行层 · `src/lib/solvency.ts`(只读，它读 `countUnackedMismatches`,定义不改)· `src/lib/reconExceptionEscalate.ts`
- 两份已知旧红脚本 · `.claude/rules/` · `docs/prd/2026-09-22-reconciliation-system.md`(勘误已由指挥官补)· 本战役 `plan.md` · `docs/inventory/overview-2026-09-10.html`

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
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(含「对账体系不写分录」)· `.claude/rules/multi-tenant-isolation.md`;后台页读 `.claude/rules/admin-design.md`。
  - 金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类。
- **资金红线**:验真与处置只写 `SweepRecord` 与差错单，绝不 `postJournal`(ADR-20)。
- **共享库**:`betting_test` 的夹具只在自己的租户里;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170)。验真轮如是跨租户调用,E2E 只对自己的夹具租户调，桩取数注入。实机用自己的端口(不要 3000),先探端口。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
- 指挥官亲跑 `test-rewards.mjs` 里归集 / 差错 / 审批 / 偿付族 E2E。
- 一期关卡 G1 与 PO 走查带上：一笔「链上核不到」的归集从验真到双人关单走完。
