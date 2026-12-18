# T8e · 加密勾对三处缺陷修复 —— TRON 归集不再误报「不明来款」、同源取数不再把没扫完的地址算成扫完、出款 / 归集核对不再被 D01 连带跳过

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据：台账 **D-541**(T8c 执行者发现、指挥官核实、决定开卡)· **D-546**(本卡)· PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.1–3.4(D01 D02 D03)。
>
> 前置:T8c、T8d 已合本地 master。
>
> 流程档 **C**(资金对账判定 + 取数层计数口径 + 调度)· 验证档 **T3**。不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

T8c 执行者在交付时报了三处既有缺陷(不在它的范围),指挥官已逐一对照 master `bdd5db92` 源码核实:

| # | 缺陷 | 在哪 | 后果 |
|---|---|---|---|
| a | **TRON 归集转入永远判成「不明来款」** | `src/lib/cryptoRecon.ts:837`:国库转入认领归集记录时对合约地址一律 `.toLowerCase()`;TRON 地址(base58)区分大小写，归集记录里存的是原样 —— 永远查不到。同文件出款段 :669 用的是分链写法 `anchorTokenContract(…, family)`(`sweepVerifySpec.ts:140`)| TRON 勾对一上线，每一笔正常归集都开一张 `unidentified_inflow` 误报单，差错台被淹没 |
| b | **TRON 同源取数：预算中途用尽的地址仍计「已扫」;来源健康逐地址覆盖写** | `src/lib/chainEvidence.ts` 的 `runSameSource`(约 :240-272):`if (attempted) scanned++` 不看 `addrOk`;`recordSourceAttempt` 每个地址写一次同一行 | 最后一个地址翻到一半没预算了，已扫 = 应扫，整窗口被判「取全」→ 本该「核不了」的窗口判成一致;前面地址的失败被最后一个成功盖掉。**与 T8c 已修掉的第三方那一支同形**(T8c 的改法见同文件 :284-317)|
| c | **定时轮 D01 已有结论时，同一窗口的 D02 / D03 被连带跳过** | `src/lib/cryptoRecon.ts:1047`:D01 幂等短路用的是 `continue`,跳出的是 `for (network)` 这一层，下面 D02、D03 两段根本不执行(:1049 取数层没结论那一处同理)| D02 / D03 某一轮出错或还没轮到、而 D01 已写了结论 → 之后每小时都被跳过，**出款与归集的反向核对静默永久缺失** |
| d | 调度注释过时 | `src/lib/scheduler.ts:336-341`(`crypto-recon-d01` 那段):仍写「幂等按 (租户, D01:<网络>, 窗口)」,没提 trigger 与 T8c 的复核段、也没提 D02 / D03 | 读注释的人会误判幂等口径 |

**D-546 口径(指挥官代定，PO 可推翻)**:

1. **(a) 合约地址归一只有一份写法**:国库转入认领改用 `anchorTokenContract(fact.tokenContract, family)`,与出款段同一个函数。**数同类**:在 `src/lib/cryptoRecon*.ts` · `src/lib/chainEvidence*.ts` · `src/lib/cryptoBalanceScreen*.ts` · `src/lib/sweepVerify*.ts` 里 `grep -n "tokenContract.*toLowerCase\|toLowerCase().*tokenContract"`,逐处判「EVM 专用(可以)/ 跨族(改成分链写法)」,判定表贴进回报;同形的一并改。地址(`to` / `from`)的归一同样查一遍(`addrKey(network, …)` 是现成的分链写法)。
2. **(b) 同源照第三方的改法**:只有翻到底的地址才算已扫;预算中途用尽直接停、不计已扫;来源健康**循环结束后只记一次**(有失败记 partial 并点名第一个失败地址 → 否则预算用尽记 partial → 否则 ok)。**EVM 同源**(`chainEvidenceEvm.ts`)查一遍是否同形，同形一并改;不同形在回报里写明理由。
3. **(c) 三个维度各自短路**:D01 的「已有结论 / 取数层没结论」只跳过 D01 自己，不许跳过同窗口的 D02 / D03。写法由执行者定(把 D01 那段也改成 `if … else` 结构即可),但**不许改变 D01 / D02 / D03 各自的幂等口径**。T8c 的复核段(:1090 起)查一遍有没有同样的 `continue` 连带跳过，有则同改。
4. **(d)** 注释照实写：幂等按 (租户, 维度, 窗口, 轮次);同一任务内 D01 → D02 → D03 各自独立短路;另挂 T+1 / T+7 到期复核。
5. **存量数据**:(a) 修好之前如果 betting_test 或任何库里已经有 TRON 的 `unidentified_inflow` 误报单，**本卡不自动关单**(关单是运营动作、要留痕)。回报里写一条只读查询(按租户数 TRON 网络 + `unidentified_inflow` + 有同哈希归集记录的单数),指挥官转给 PO 决定是否批量关。

## 2. 范围 + 明确不做

### 做

1. 第 1 节四项 + 两处「数同类」排查(合约 / 地址归一;EVM 同源)。
2. 单测(纯层若有改动)+ **新 E2E** `scripts/e2e-crypto-recon-t8e-fixes.ts`(betting_test、夹具租户、链上桩按真实入参返回):
   - ① **测量工具**:TRON 国库地址收到一笔转入，归集记录里有同哈希、合约地址大小写原样 → **0 张** `unidentified_inflow`、D01 计一致;把归集记录删掉 → **恰好 1 张**。EVM 同样两步(大小写混写的合约地址)结果相同;
   - ② (b) 两个地址，第二个翻到一半预算用尽 → 已扫 1/2、窗口「核不了」、来源健康 partial 且点名预算用尽;第一个地址失败、第二个成功 → 健康仍 partial、点名第一个;一轮只写一次健康;
   - ③ (c) 同一窗口 D01 已有定时轮结论、D02 还没有 → 再跑一轮，D02 / D03 照常跑出结论;D02 已有、D01 没有 → D01 照常跑、D02 幂等跳过;
   - ④ (c) 取数层没结论 → 三个维度都跳过(`skipped_no_chain_run`),下一轮取数层有了 → 三个都跑;
   - ⑤ 跨租户：租户 B 的归集记录不能认领租户 A 的转入;
   - ⑥ 不动钱：分录、余额、订单、归集记录前后不变。

### 明确不做

- 不关存量误报单(第 1 节第 5 条)· 不改 D01 / D02 / D03 的判定规则与严重度 · 不改第三方取数(T8c 已修)· 不做第三方覆盖方案 A(那是 T7c)· 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)· 不打真实主网 / 测试网。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t8e/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:国库转入认领的地址归一口径;同源「已扫」口径;D01 / D02 / D03 各自短路 |
| 新文件落点 → `modules.md` | ❌ / 视情况 | 只新增 E2E 脚本则不动;若新增 lib 文件则 `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 加密对账条目补一句「TRON 归集不再误报;同源覆盖率如实」 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;rules 不改 |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ❌ | 不碰页面(理由：只改后端判定与计数，差错台展示不变) |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | 写明存量误报单的只读查询结果 |

### 取证(master `bdd5db92`,指挥官核过)

```
src/lib/cryptoRecon.ts:669 / :837-838           出款段分链归一 · 国库转入一律 toLowerCase
src/lib/sweepVerifySpec.ts:140-142              anchorTokenContract:TRON 原样、EVM 小写
src/lib/chainEvidence.ts:240-272 (:264-269)     runSameSource:attempted 即计已扫 · 逐地址写健康
src/lib/chainEvidence.ts:284-317                T8c 修过的第三方一支(照抄对象)
src/lib/cryptoRecon.ts:1044-1085 (:1047 / :1049)   定时轮 D01 短路用 continue,连带跳过 D02 / D03
src/lib/scheduler.ts:336-341                    过时注释
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:有归集记录 → 0 张;删掉归集记录 → 恰好 1 张。**在改前代码上先跑一次 ①**,TRON 那一步必须红(改前「有归集记录」也建了 1 张)—— 证明测量工具量得出这个缺陷;日志 `before-fix-e2e.log`。

### 行为

- 第 2 节 E2E ①–⑥ 全绿;`e2e-crypto-recon-d01.ts` · `e2e-crypto-recon-d02-d03.ts` · `e2e-crypto-recon-recheck.ts` · `e2e-crypto-recon-circuit.ts`(HTTP)· `e2e-chain-evidence-tron.ts` · `e2e-chain-evidence-evm.ts` · `e2e-chain-evidence-thirdparty.ts` · `e2e-crypto-recon-d04.ts` · `e2e-sweep-verify.ts` 改前 / 改后各跑一次，全绿。
- 调用方枚举:`runSameSource` 所在函数 · `runCryptoReconSweep` · 国库转入判定所在函数，行为变没变。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 国库转入改回 `.toLowerCase()` → ① TRON 红;
- 同源改回 `attempted` 即计已扫 → ② 红;
- 同源改回逐地址写健康 → ②「点名第一个」红;
- D01 短路改回 `continue` → ③ 红;
- (去掉租户条件那类若做，先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户;夹具删净并回查为 0(回查落日志)。

## 5. 文件触碰面

**写**:`src/lib/cryptoRecon.ts` · `src/lib/chainEvidence.ts` · `src/lib/chainEvidenceEvm.ts`(仅当同形)· `src/lib/scheduler.ts`(**只改注释**)· 数同类排查命中的文件(回报里逐个列出)· 新增 / 改动的 `test/*.test.ts` · `scripts/e2e-crypto-recon-t8e-fixes.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t8e/`

**不碰**:`src/lib/chainEvidenceTronscan*.ts` / `chainEvidenceEtherscan.ts`(第三方，T8c 已修)· `src/lib/cryptoReconSpec.ts` 的判定规则(只许加纯函数，不改现有判定)· `src/lib/reconExceptions.ts` / `reconExceptionSpec.ts`(只调用)· `src/lib/fiat*.ts` · `src/lib/deposits.ts` · `src/lib/ledger*.ts` · `prisma/` · `src/app/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **工作区准备**:软链主树 `node_modules` 与 `.env`,确认 `node_modules/.bin/tsx` 存在;不跑 `npm ci`。
- **临时文件一律放 `<scratchpad>/t8e/` 子目录**,不写 scratchpad 根目录(L-199:并行会话撞过同名文件)。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);**typecheck / 单测一律走 `npm run`,不直接 `npx tsc` / `npx tsx --test`**(重活闸,L-200)。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。链上调用走桩;第三方 key 原文不许出现在任何输出里(含调试打印),要标识只用 sha256 前 8 位。
- 桩按真实入参返回，喂错承重入参必须查不到;判定结论读库。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。
- 金额一律 BigInt 最小单位;差错体系不写分录。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ 自查 v2 核验 4′;第一步先 `ls verify/t8e/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(试行 v2,D-534)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>` —— 上下文压缩会把它冲掉，试行第一轮 5 张里 2 张因此答成了别的清单。
第 ② 段按 ①–⑦ 题号原样作答，每条三行:**跑了什么**(命令原文)· **输出**(原样贴，可截断，不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试：把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -nE 'take:|limit|cursor|budget|orderBy'`,
   逐条写：没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测：列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到：未登录 / 无权限 / 别的租户三种请求各一条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报，**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径：同一个数 / 判定有没有两处各算一次;有，写哪一份是唯一来源(文件:行号)。
⑥ 调用方全过：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表：调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库：原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库，不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
