# T8c · 加密勾对的第 2 天 / 第 8 天复核(T+1 / T+7)+ 链重组撤销 + 「核不了」窗口自动重拉 —— 当天判一致的，过几天再核一次;钱入了账、链上那笔却没了，就是严重单

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526;原 D-430 的 Sonnet 5 已作废)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§2.0.2 观测存证 · 历史回补(第 247–250 行)· §2.0.3 多次复核(第 252–260 行:D01 / D02 链上 = T+1 · T+7;后一次覆盖前一次;由一致变不一致 → 新建差错单并标「复核发现」)· §2.0.4「取全了」判据(T+1 / T+7 再兜一次迟到索引)· §3.1 重组撤销(T+7 复核时 T+1 判一致的交易在链上消失或回执失败，严重);
> - 台账 D-485(复核调度与回补执行并入 T8)· D-502 · D-503 · D-504(PO:**历史回补手动入口随 T9,T8c 只做自动重拉**)· D-512(交付前自查，见 §8)· **D-514**(本卡口径)。
>
> 前置:T8a 三段、T8b 已合本地 master。**T8b 合入前不派本卡。**
>
> **补充(指挥官 2026-09-27,D-523)**:`cryptoRecon.ts` 里 D01(以及 T8b 加的 D02 / D03)写 `ReconRun` 时把 `sourceKind` 写死成 `SAME_SOURCE`(D01 在第 221 行附近)。T7b 接入第三方数据源后，取数层同一窗口的实际来源可能是 `THIRD_PARTY`。本卡顺手改成**透传取数层该窗口 `ReconRun` 的 `sourceKind`**,E2E 加一条断言：取数层来源是第三方时，勾对轮次的来源也是第三方。本卡要重写这几轮的 `ReconRun` 写法，所以放在这里改，T7b 不碰 `cryptoRecon.ts`。
>
> 流程档 **C**(资金对账判定 + 调度 + 取数层接口扩展)· 验证档 **T3**。本卡**不改表结构**(D-514 ②),一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

T8a / T8b 每个窗口只核一次(`SCHEDULED`,窗口过日界 + 1 小时后)。两类问题当天核不出来:
1. **迟到索引**:节点当时没追上、或翻页没翻完 → 当天「核不了」,之后没人再拉(取数层与勾对层都按「该窗口已有 `ReconRun` 就跳过」)。
2. **链重组**:当天链上有、判一致、钱也入了账;几天后那笔交易从链上消失或回执变失败。**钱已经记给玩家了，链上却没有这笔钱** —— PRD 定为严重。

**D-514 代定口径(PO 可推翻)**:
1. **复核时点**:窗口 D 在 D+1 与 D+7 各复核一次(按租户时区的日界 + 1 小时后可跑，同 T8a 的调度判断)。挂在 T8a 的同一定时任务里，每小时扫**过去 8 天内所有已到期、还没有对应 trigger 的窗口**(不是只看「前 1 天」「前 7 天」两个窗口 —— 那样定时任务停一天，那天的窗口就永远漏复核);已过期太久(超出 8 天)的不补。**幂等键改为 (租户, 维度, 窗口, trigger)**:`SCHEDULED` / `RECHECK_T1` / `RECHECK_T7` 各跑一次。当前结论仍 = 该窗口最新一行 `ReconRun`(D-473),「后一次覆盖前一次」由此自然成立。
2. **复核必须重新取数，且判定只认本次取到的事实(不改表)**:
   - 复核流程 = 取数层对该窗口重新取一遍(`trigger: RECHECK_T1 / RECHECK_T7`,绕过取数层「已有即跳过」)→ 勾对层判定;
   - **难点**:观测表按「内容不变就不写新行」存(`reconEvidence.ts:66-81`),一笔交易从链上消失后，库里它的旧观测**还在** —— 勾对层若照旧读「该窗口全部观测」,消失的那笔会被当成还在，重组永远抓不到;
   - **做法**:取数层单窗口函数返回本次实际取到的事实键集合(`seenFactKeys`,内存里已有，只是没返回);复核时勾对层**只用这个集合里的观测**做判定。不新增「每次看到」的记录表(存储翻倍、且本卡的需要用内存集合就够)。**接受的代价**:「T+7 那次到底看到了哪些」不单独留存，只体现在该轮 `ReconRun` 的计数与新建差错单的快照里 —— 写进 flows-recon 与回报。
3. **重组撤销**(`reorg`,D01 / D02,严重):仅在 `RECHECK_T7`(PRD 原文)判 —— 已 `CREDITED` 的充值单 / 已 `CONFIRMED` 的提现，其链上事实不在本次 `seenFactKeys` 里 → 按哈希点查(复用 T8a 的点查函数):交易不存在或回执失败 → `reorg`;点查到且相等 → 一致(可能只是这次翻页窗口边界);点查失败 → 核不了。`RECHECK_T1` 遇到同样情形仍按 T8a / T8b 原判 `theirs_missing`(T+1 时还不足以断定重组)。
4. **「复核发现」**:复核轮新建的差错单(`openOrRecur` 判为新建的那些),在 `theirsSnapshot` 里写 `detectedBy: 'RECHECK_T1' | 'RECHECK_T7'`,`actorLabel` 写「系统(T+1 复核发现)」/「系统(T+7 复核发现)」。**不加列**;差错台详情抽屉的快照区本来就展示这些字段 —— 实机确认看得到即可，不改页面。复核轮里「复现」的旧单只 `seenCount` 递增，不打这个标。
5. **核不了的窗口自动重拉**:由第 1 条自然覆盖 —— 当天「核不了」的窗口在 T+1、T+7 各重新取数一次。T+7 仍核不了 → 该窗口最终结论就是「核不了」,不再自动重拉;要再拉只能等 T9 的手动回补入口(PO D-504)。
6. **T8b 留下的「等归集补录」**:充值地址转到本租户国库、`SweepRecord` 暂无的那类「待判」,在 `RECHECK_T7` 时仍无记录 → 建 `field_diff`(D03,一般),快照写「归集记录缺失，补录未捕回」(PRD §3.3「有登记无记录 → 不一致(一般，补录)」);`RECHECK_T1` 时仍按待判。
7. **不做历史回补执行器**:`ReconBackfillJob` 的执行器与手动入口一起随 T9 交付(配置入口与执行同批，否则是没人能触发的执行器)。本卡不读不写 `ReconBackfillJob`。
8. **熔断**:复核轮同样套 T8a 的熔断(维度同 `D01:<网络>` 等,`ReconCircuitBreak.trigger` 记 `RECHECK_T1 / T7`);放行 / 重跑按登记表分派时要能重跑**复核轮**(trigger 透传),不许重跑成 `SCHEDULED`。
9. **自愈**:`reorg` 不可自愈(`KIND_REGISTRY` 已如此)。复核轮判一致的，已有的 `ours_missing` / `theirs_missing`(D01 / D02)走 T8a / T8b 已接的自愈判据，本卡不另写。

## 2. 范围 + 明确不做

### 做

1. **取数层接口扩展**(唯一碰取数层的地方):`runChainEvidenceForTenantNetwork` / `runEvmChainEvidenceForTenantNetwork` 的返回值加 `seenFactKeys: string[]`,并接受 `trigger: RECHECK_T1 / RECHECK_T7`;**取数与写入行为逐字不变**(`e2e-chain-evidence-tron.ts` / `e2e-chain-evidence-evm.ts` 前后都绿为证)。
2. **勾对层**:`runD01ForTenantNetwork` / D02 / D03 的单窗口函数接受 `{ trigger, seenFactKeys? }`;传了 `seenFactKeys` 就只用这些观测;按第 1 节第 3、4、6 条加复核轮特有的判定。纯层加 `reorg` 判定与「复核发现」标记。
3. **调度**:`runCryptoReconSweep` 加「到期复核」扫描(每租户每网络每维度，按第 1 节第 1 条补扫过去 8 天内已到期、缺对应 trigger 的窗口);复核轮 = 取数(trigger)→ D01 → D02 → D03。失败留痕、`onlyTenantIds` 同 T8a。
4. **熔断登记表**:放行 / 重跑透传 trigger。
5. **新 E2E** `scripts/e2e-crypto-recon-recheck.ts`(betting_test、夹具租户;取数层用本地桩节点或注入函数，按窗口返回可控的事实集合):
   - ① 当天「核不了」(桩:节点未追上)→ T+1 复核桩恢复正常 → 该窗口最新结论变为正常判定、四数正确;
   - ② T+1 复核新发现一笔「链上有我方无」→ 新建单、快照 `detectedBy = RECHECK_T1`;当天已有的单在复核轮只 `seenCount` 递增、不打标;
   - ③ **重组**:当天一致、已入账的充值单，T+7 桩里那笔消失、点查桩返回「不存在」→ `reorg`(D01,严重);点查返回「存在且相等」→ 一致;
   - ④ **旧观测不会掩盖重组**:同 ③,但断言库里那笔的旧观测**仍然存在**(证明判定确实只用了 `seenFactKeys`,不是碰巧没读到);
   - ⑤ D02:已 CONFIRMED 的提现 T+7 消失 → `reorg`(D02);
   - ⑥ T+1 遇到同样「消失」→ 仍按 `theirs_missing`,不判 `reorg`;
   - ⑦ D03「等补录」:T+1 仍待判;T+7 仍无 `SweepRecord` → `field_diff`(D03);期间补上了 → 一致;
   - ⑧ 幂等:同一窗口同一 trigger 跑两次，第二次跳过;`SCHEDULED` / `RECHECK_T1` / `RECHECK_T7` 各自独立;
   - ⑨ 复核轮熔断 → 记录的 trigger 正确;经放行接口放行 → 重跑的是复核轮(`ReconRun.trigger` 断言);
   - ⑫ **漏跑补扫**:模拟定时任务停了两天(直接用 `now` 参数跳过两天)→ 恢复后那两个窗口的 `RECHECK_T1` 都被补上;
   - ⑩ 跨租户隔离;⑪ 不动钱(分录、余额、订单 / 提现状态前后不变)。

### 明确不做

- 不做 `ReconBackfillJob` 执行器与手动回补入口(随 T9)。
- 不做月末复核(那是 D05 SGPay 的,归 T10)。
- 不改表结构;不改页面(「复核发现」靠已有快照展示)。
- 不改取数层的取数与写入逻辑(只扩返回值与 trigger 透传)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t8c/`:原始日志 `.log`(gitignore,L-187)、入库的 `证伪摘要.md`、`live-verify.md`(第 4 节实机一条)。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表(D-514 ②) |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:复核时点、只认本次取到的事实、重组判定、「复核发现」标记、「核不了」窗口的自动重拉上限 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 差错台 / 加密勾对一段加复核与重组 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 / 隔离 → flows + rules | ✅ | flows 同上;rules 不改 |
| 页面 / 玩家侧 / 发放规则 | ❌ | 不改页面(实机只核快照可见) |
| 新 env / 运维动作 → `handover-deployment.md` | 视情况 | 预计无;若有必须回写 |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master,2026-09-27,指挥官核过)

```
src/lib/reconEvidence.ts:66-81          recordObservation:按 (租户, 维度, factKey, contentHash) 有则跳过 —— 消失的交易旧观测仍在库里
prisma/schema.prisma ReconObservation   唯一键 [tenantId, dimension, factKey, contentHash];无「本次看到」字段
prisma/schema.prisma ReconException     无「复核发现」列;theirsSnapshot / actorLabel 可承载
prisma/schema.prisma:2689               ReconRunTrigger 含 RECHECK_T1 / RECHECK_T7 / MANUAL
src/lib/chainEvidence.ts:302            runChainEvidenceSweep 幂等按 (租户, 维度, 窗口) 已有 ReconRun 即跳过
src/lib/cryptoRecon.ts                  runCryptoReconSweep 同上(T8a);D02 / D03 见 T8b
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;先比对用例名再解释数字差(D-510 ③)。

### 先证明测量工具是对的

- E2E 第一步：同一窗口先跑 `SCHEDULED`、再跑 `RECHECK_T1`,两轮桩数据完全相同 → 断言两轮四数相同、复核轮零新建单;再只让 T+7 桩少一笔已入账的交易 → 断言恰好多 1 张 `reorg`。
- ④ 必须同时断「旧观测还在库里」与「判出了 reorg」,缺一不可(L-190:不许写死 `true`)。

### 行为

- 第 2 节 E2E ①–⑪ 全绿;T8a / T8b 的 E2E 与取数层两支 E2E(`e2e-chain-evidence-tron.ts` · `e2e-chain-evidence-evm.ts`)重跑全绿。
- 调用方枚举(L-181):取数层单窗口函数、`runD01…` / D02 / D03 单窗口函数、熔断登记表的全部既有调用方，写进回报。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 复核判定改回读「该窗口全部观测」(不用 `seenFactKeys`)→ ④ 红;
- 幂等键去掉 trigger → ⑧ 或 ① 红;
- `reorg` 判定放到 T+1 也生效 → ⑥ 红;
- 放行重跑时 trigger 写死 `SCHEDULED` → ⑨ 红。

### 实机(不改页面，只核看得到)

- 起服务(`rm -rf .next` → `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` → 用完 `pkill` → `rm -rf .next`),造一张 `detectedBy = RECHECK_T7` 的 `reorg` 单，打开差错台详情抽屉，确认快照区看得到「T+7 复核发现」字样;在 1440 px 量抽屉内快照表的列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高(附数字),截图或 DOM 量测写进 `live-verify.md`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;夹具删净并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/chainEvidence.ts` · `src/lib/chainEvidenceEvm.ts`(只扩返回值与 trigger)· `src/lib/cryptoReconSpec.ts` · `src/lib/cryptoRecon.ts` · T8a 的熔断重跑登记表文件 · `scripts/e2e-crypto-recon-recheck.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · 守卫要求的登记文件 · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t8c/`

**不碰**:`prisma/` · `src/lib/reconEvidence.ts`(只 import)· `src/lib/withdrawals.ts` · `src/lib/payout*.ts` · `src/lib/sweepVerify*.ts` · `src/lib/deposits.ts` · `src/lib/ledger*.ts` · `src/app/` 全部 · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/flows.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;单个 `-m`(或 `-F <文件>`);git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- `node_modules` / `.env` 软链主树，绝不提交。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;shell 是 zsh。
- 金额一律 BigInt 最小单位;差错体系不写分录。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份);第一步先 `ls verify/t8c/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(试行 v2,D-534)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>` —— 上下文压缩会把它冲掉,试行第一轮 5 张里 2 张因此答成了别的清单。
第 ② 段按 ①–⑦ 题号原样作答,每条三行:**跑了什么**(命令原文)· **输出**(原样贴,可截断,不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试:把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转:贴 `git diff <派单提交>..HEAD -U0 -- src | grep -nE 'take:|limit|cursor|budget|orderBy'`,
   逐条写:没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测:列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到:未登录 / 无权限 / 别的租户三种请求各一条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报,**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径:同一个数 / 判定有没有两处各算一次;有,写哪一份是唯一来源(文件:行号)。
⑥ 调用方全过:贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表:调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库:原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库,不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
