# T8h-1 · TRON 对单修复 + 转出侧清单外代币忽略 —— 已入账的 TRON 充值 / 已确认的 TRON 出款不再被判严重单;伪造「从我方地址转出假币」不再建严重单

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - **PO 2026-09-29 定「四个问题都修」**(D-621);T8g 执行者卡外发现(D-620 (a)(b));
> - 只读摸底(D-622,指挥官已亲自复核 (b) 与卡外疑点的关键行);
> - PO 定不做错币识别(D-616)· T8g 共用判据 `cryptoReconSpec.tokenListingOf`(D-620)。
>
> 流程档 **C**(改 D01 / D02 / D03 资金核对判定 + 自愈回查)· 验证档 **T2**(不动钱;改判定会少建单 → 改前改后对照必做)。**本卡由 PO 过目后才派**(PO 2026-09-29 答「照准」,D-623)。**本单不新增模型、不加列、不加定时任务、不改取数层与入账层**。
> 与 T8h-2(客服代建单侧)串行:**本卡先派**;T8h-2 复用本卡挪进纯层的函数。

## 1. 背景与口径

### (b) TRON 对单永远对不上(真缺陷，严重)

- 真实 TronGrid / TronScan 响应**没有事件序号**(`verify/t07a/实测记录.md:66`、`verify/t7b/字段对照表.md:36,71`)→ 观测的 `logIndex` 恒为 null(`cryptoRecon.ts:152`)。
- 我方入账写入点把缺失序号记成 0(`src/integrations/chainWatcher.ts:255`、`depositRescan.ts:117`、`manualDeposit.ts:92` 均 `event_index ?? 0`);出款侧序号取日志数组下标(`tronRead.ts:197`),也非空。
- 对单的退化匹配只接「我方单序号也为 null」(`cryptoReconSpec.ts:143-145` D01、`:443` D02 出款配对)→ **每一笔 TRON 已入账充值判 `ours_missing`(严重)、每一笔 TRON 已确认出款判 `unregistered_outflow`(严重)**;自愈回查按 `logIndex: null` 找订单(`reconExceptionEscalate.ts:198-200`)→ 这些误报单永远不会自己关。
- 被测试掩盖:TRON 桩都自己塞了 `event_index`(`e2e-crypto-recon-d02-d03.ts:706`、`recheck.ts:89`、`t8e-fixes.ts:84`);D01 E2E 只测了 EVM。

### (a) 转出侧没剔除清单外代币

- D02 / D03 分拣转出只看 from(`cryptoRecon.ts:472-478` / `:687-692`),不调 `tokenListingOf`、不跳零值 → 配不上即判 `unregistered_outflow`(严重)。任何人部署假合约发一条「从我方地址转出」的 Transfer 事件即可触发;真 USDT 的零值 transferFrom(地址投毒)同样触发。

**口径(PO 定的标「PO 定」,其余指挥官代定、PO 可推翻)**:

1. **(b) 修法 = 观测无序号时按「交易号 + 收款地址 + 代币合约」唯一匹配**,不再要求我方单序号为 null;匹配上再比金额(金额不符按原有金额差异口径建单，不再落「我方漏单」)。命中多条仍判「退化键多命中」。先例:`deposits.ts:743-746` 防重组闸用同一组键。D01 对单、D02 出款配对、自愈回查 `gatherOursMissingFacts` 三处同改，**共用一份匹配函数**(放 `cryptoReconSpec`)。观测带序号时(EVM)行为不变。
   - 不许:逐笔反查事件序号(耗预算、改事实键、打穿已有去重)· 把我方单序号改成 null(破坏入账幂等，有双入账风险)。
2. **(a) 转出方向清单外代币一律忽略**(**PO 定 A**,D-623):D02 / D03 分拣后按 `tokenListingOf(observedContractOf(...))` 剔除清单外代币;零值转出一并跳过;分别计入已有的 `outsideTokenIgnored` / `dustIgnored`,进 run 摘要。**判据必须复用 `observedContractOf`**(`cryptoRecon.ts:185`),不许用 `toKeyedFact.tokenContractKey` —— EVM 清单外那一行它是 null,判据会给 unknown、不剔除(`:393`)。
3. **不漏真异常的底线**:清单内代币的非零转出照旧判(伪造不了，需要余额或授权);配不上仍建单。
4. **`observedContractOf` 挪进纯层 `cryptoReconSpec`**(T8h-2 要复用;行为不变)。
5. **存量**:修好后，已有的 TRON「我方漏单」误报单由现有自愈机制关掉(前提：已入账且账本闭合，既有机制);D02 的 TRON 误报单与转出侧清单外误报单**不自动关**(按 T8g 先例,D-621 ③ 不查线上存量)。

## 2. 范围 + 明确不做

### 做

1. 共用匹配函数(无序号时按交易号 + 收款地址 + 合约唯一匹配)· D01 / D02 配对 / 自愈回查三处改调。
2. D02 / D03 剔除清单外代币与零值转出，摘要计数。
3. `observedContractOf` 挪进 `cryptoReconSpec`。
4. TRON 桩改成**不带** `event_index`(真实形状)· 新写 / 扩 E2E · 文档。

### 明确不做

- 取数层(`chainEvidence*`)· 入账层(`deposits.ts` / `chainWatcher.ts` / `depositRescan.ts` / `manualDeposit.ts`)· **TRON 入账幂等键**(卡外疑点,PO 定另开卡先摸底,D-623)· 客服代建单(T8h-2)· 自动关 D02 误报单 · schema / 定时任务 · `reconExceptionSpec` 细类登记。

## 3. 交付物与取证

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md` D01 / D02 / D03 节:无序号时的匹配键 · 转出侧清单外与零值忽略 · 自愈回查同键 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync`(若新增文件) |
| 功能状态 → `product-architecture.md` | ✅ | 一句:TRON 对单修复、转出侧清单外代币忽略 |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;`.claude/rules/` 不动 |
| 后台页 → 实机 | ❌ | 不改页面(差错台 / 对账总览自然少单,无需实机;若执行者判断需要,写理由) |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | |

### 取证

- 执行者在 `docs/campaigns/2026-09-02-对账优化/verify/t08h1/` 留原始日志(末行 `EXIT=<n>`,不入库)与 `证伪摘要.md`(入库)。
- E2E(第三方与同源取数全用本地桩,**TRON 桩不带 `event_index`**,按真实入参返回;新写 `scripts/e2e-crypto-recon-tron-match.ts` + 扩 `e2e-crypto-recon-d02-d03.ts`):
  - ① TRON 已入账充值(我方单序号 0、观测无序号)→ D01 判一致,不建 `ours_missing`。
  - ② TRON 已确认出款 → D02 配对成功,不建 `unregistered_outflow`。
  - ③ 存量 TRON `ours_missing` 误报单 → 自愈回查找到订单、关单(既有机制)。
  - ④ 回归:TRON 观测没有我方单 → 仍判 `ours_missing`;同一交易同一地址两条我方单 → 「退化键多命中」;金额不符 → 按金额差异口径建单。
  - ⑤ 回归:EVM(带序号)行为不变。
  - ⑥ 国库转出清单外代币 → 不建单,摘要忽略 +1;充值地址转出清单外代币 → 不建单。
  - ⑦ 真 USDT 零值转出(投毒)→ 不建单,灰尘 +1。
  - ⑧ EVM 清单外那一行(合约只在 token 字段)→ 不建单。
  - ⑨ 回归:清单内代币非零转出到外部未登记地址 → 仍建 `unregistered_outflow` 严重单。
  - ⑩ 隔离:别的租户的观测 / 订单不影响本租户;不动钱:分录数、余额前后不变。

## 4. 完成判据

### 先证明测量工具是对的

- 桩按真实入参返回:喂错地址 / 错合约 / 错链必须查不到 —— 要有一条直接断言;**TRON 桩响应里没有 `event_index` 这个键**也要有一条断言。

### 行为

- 第 3 节 E2E 全绿;**改前改后对照**(`scripts/e2eRun.mjs`):`e2e-crypto-recon-d01` · `e2e-crypto-recon-d02-d03` · `e2e-crypto-recon-recheck` · `e2e-crypto-recon-t8e-fixes` · `e2e-crypto-recon-outside-token` · `e2e-crypto-recon-circuit` · `e2e-chain-evidence-thirdparty*` · `e2e-recon-selfheal`;改前新 E2E ①②③ 应红(证明缺陷真实存在);条数变化逐条解释,**原有 TRON 桩去掉 `event_index` 后的断言变化要点名**。

### 证伪(至少 4 份,末行 `EXIT=1`,用 `scripts/falsify.mjs`)

- 匹配改回「我方单序号为 null」→ ①②③ 红;
- 转出剔除改用 `tokenContractKey` → ⑧ 红;
- 去掉 D03 那一处剔除 → ⑥ 充值地址那条红;
- 匹配去掉收款地址条件 → ④「退化键多命中」或隔离断言红。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(全量只在收尾跑一次,D-591);不借用现成租户。计数与别的线撞,由指挥官合入时修。

## 5. 文件触碰面

**写**:`src/lib/cryptoReconSpec.ts`(共用匹配函数 · 挪入 `observedContractOf`)· `src/lib/cryptoRecon.ts`(三处改调 · D02 / D03 剔除与计数)· `src/lib/reconExceptionEscalate.ts`(只动 `gatherOursMissingFacts` 的匹配)· 单测与守卫(按红补)· E2E(新写 + 扩写 + TRON 桩改形状)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-对账优化/verify/t08h1/`

**不碰**:取数层 · 入账层(`deposits.ts` / `chainWatcher.ts` / `depositRescan.ts` / `manualDeposit.ts` / `tronRead.ts`)· `reconExceptionSupportClaim*.ts`(T8h-2)· `reconExceptionSpec.ts` 细类登记 · 调节表 · `prisma/schema.prisma` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上,**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工,不为 0 停下报告。**不许另建 git 工作树**(改前对照用 `git archive <派单提交>` 导出)。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t08h1/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`**(L-202);`prisma validate` / `format` 也别用;连 `ls .env` 也别跑。**被权限拦下即停手,在回报里写明被拦的命令与理由,不换写法再试**。
- **单个测试文件也走本机重活闸**:`node scripts/heavy-gate.mjs 单测 -- npx tsx --test <文件>`(L-206);**typecheck 只走 `npm run typecheck`,不许直接 `npx tsc`**(L-200);开发中与证伪只跑受影响的单测文件或单条 E2E,全量只在收尾跑一次(D-591);证伪用 `scripts/falsify.mjs`、E2E 改前改后用 `scripts/e2eRun.mjs`(D-593)。单跑守卫时把 `grep -l` 引用了你改动文件的测试**全部**列进去(D-619 教训)。
- **等进程结束 / 数进程不许用 `pgrep -f <自己命令行里也有的字样>`**(L-205);交付前确认自己起的后台进程全部已退出。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道,看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- **共享库**:夹具只在自己的租户里;D01 / D02 / D03 勾对一律传租户范围;不调真实链上 / 通道接口;起 dev 的话,链上节点与第三方 key 变量指向本机死端口 `http://127.0.0.1:9` 或置空(TRON 节点变量置空会回退到公开地址,必须指向死端口;L-212);实机 / E2E 进程里**先 import 再删平台第三方 key,并装非本地请求拦截、断言非本地请求 0 次**(L-209);不打印任何密钥 / 会话 cookie / 会话 token(L-208)。
- 授权后查询一律带租户作用域;金额一律 BigInt 最小单位。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化(D01 对单、D02 配对、D03、自愈回查、熔断计数必然在列),行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明,或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验 + 遗留后台进程检查(L-205);第一步先 `ls verify/t08h1/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(按协议 §8.2)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>`。
第 ② 段按 ①–⑦ 题号原样作答,每条三行:**跑了什么**(命令原文)· **输出**(原样贴,可截断,不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试:把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转:贴 `git diff <派单提交>..HEAD -U0 -- src | grep -niE 'take:|limit|cursor|budget|orderBy'`(不分大小写),
   逐条写:没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测:列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到:本卡无新接口 —— 写「隔离」:别的租户的观测 / 订单不影响本租户的那条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报,**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径:同一个数 / 判定有没有两处各算一次;有,写哪一份是唯一来源(文件:行号)—— 匹配函数与 `observedContractOf` 必须各只有一份。
⑥ 调用方全过:贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表:调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库:原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库,不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
