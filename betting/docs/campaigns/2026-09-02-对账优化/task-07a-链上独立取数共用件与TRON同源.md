# T7a · 链上独立取数：通道能力声明 + 取数共用件 + TRON 同源取数(按日窗从头枚举，落库存证，不建单、不入账)

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §2.0.1(通道能力声明)· §2.0.4(「取全了」判据、数据源健康)· §2.2.1(独立性边界，承重)· §2.2.2(地址集与覆盖)· §2.2.3(TRON)· §2.7 实施约束 2(没填声明的对象不许启用对账)· §3.17(日界后 1 小时跑);
> - 台账 D-475(T6 拆法)· **D-485**(PO:T6c 并入使用方;T7 先同源、第三方另起 T7b)· **D-486**(本卡指挥官代定的口径，见第 1 节末)。
>
> 前置:T6ab 已合本地 master(`src/lib/reconEvidence.ts` 可用)。
>
> 流程档 **C**(新取数模块 + 跨租户定时任务 + 链上外部数据)· 验证档 **T3**。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位，可推翻。
>
> T7 拆成三张:**T7a**(本卡：能力声明 + 共用件 + TRON 同源)· **T7e**(Ethereum / Arbitrum 同源，含 Arbitrum 两种切法实测)· **T7b**(第三方接口 + 资金托管页 key 配置，等 PO 拿到 key)。

## 1. 背景

现在所有链上充值都是扫链程序(`src/integrations/chainWatcher.ts`)发现、入账的。拿它的结果去对账，等于自己对自己:历史上漏扫全是扫链自己的逻辑出错(翻页没翻完就推进游标、冷地址不扫、空闲时游标冻结)。

对账需要一份**不经扫链程序**的链上事实:
- 代码、扫描进度、扫哪些地址，都不和扫链程序共用;
- 结果只落库存证(`ReconObservation`),从不建单、从不入账;
- 后续 T8 拿它和我方记录勾对。

**本卡只做 TRON 的同源取数**:用同一个节点(租户配的 TronGrid,没配用平台的),但走独立的代码与独立的扫描范围。页面以后标「同源核对」。

**D-486 代定(PO 可推翻)**:
1. **存证的维度按链记**,不按 D01 / D02 / D03 记:`dimension = 'CHAIN:<网络枚举值>'`(如 `CHAIN:TRON`)。
   - 理由：取数层不做判断，一笔转账算充值、出款还是归集，由 T8 勾对时按地址集判定;
   - 同一份存证供 D01–D04、D22 共用(PRD §2.2 标题)。
2. **每轮取数写一行 `ReconRun`**,维度同上:
   - 记应扫 / 实扫地址数(覆盖率)、「核不了」原因;
   - 一致 / 不一致计数填 0,取数层不下结论(在 `flows.md` 写明);
   - T8 的勾对结论另写自己维度(D01 等)的 `ReconRun`。
3. **数据源健康的键**:`sourceKey = '<网络枚举值>:SAME_SOURCE'`(如 `TRON:SAME_SOURCE`),与 `docs/data-model.md` 的 `TRON:THIRD_PARTY` 同一拼法。
4. **地址覆盖**按 PRD §2.2.2 做「每日必扫集 + 7 天轮转集」:
   - 每日必扫集 = 入过账的地址 ∪ 当前热地址 ∪ 全部出款 / 国库地址;
   - 轮转集 = 其余地址按 `derivationIndex` 对 7 取模、按日轮;
   - 「D04 判余额不符的地址」要到 T8 才有，本卡不纳入，在代码注释里留一句。
5. **限频**:
   - 与扫链共用进程内的 `tronThrottle`,不另开一条更快的通道;
   - 另设**每轮请求预算**(独立常量),用完即停。没扫到的地址计入覆盖率缺口，该窗口最多判「核不了(覆盖 N%)」。
   - PRD 要求「低于扫链优先级、同源时让路」:本卡用「预算 + 共用节流闸」近似,**不做真正的优先级队列**,在接受的风险里写明。

## 2. 范围 + 明确不做

### 做

1. **通道能力声明**:新文件 `src/lib/reconChannelCapability.ts`,纯数据 + 类型。
   - 每个网络一行，字段照 PRD §2.0.1:逐笔查询 · 明细枚举 · 余额查询 · 推送回调 · 退款通知 · 日切 · **本期取数实现状态**(`SAME_SOURCE` 已实现 / 未实现)。
   - 本卡填 TRON、ETHEREUM、ARBITRUM 三个主网:TRON 标同源已实现，另两条标未实现(T7e 改)。测试网行按 `isTestnet` 处理，写法自定，但 E2E 要能在测试网上跑。
   - **真实读者**:取数定时任务只对「声明了明细枚举 且 同源已实现」的网络跑。没实现的网络不跑，并在任务结果里列为「未接入对账」,**不许**当成「无异常」。
   - **守卫**:`networkSpec.ts` 的每个主网都必须有一行声明(PRD §2.7 约束 2),新加链没填就红。
2. **取数共用件**(纯层 `src/lib/chainEvidenceSpec.ts`,无 IO):
   - 租户日窗:`[日界, 下一日界)`,按租户时区(复用现有读租户时区的函数，不新写);
   - 「取全了」判据：数据源自报的最新块时间 ≥ 窗口终点 + 缓冲(独立常量，默认 1 小时),**且**每个地址每个代币都翻到了末页。任一不满足 → 该窗口「核不了」,并给出原因(「节点未追上」/「地址 X 翻页未完」/「覆盖 N%」/「地址集不完整」);
   - 地址集完整性：按 (租户, 链族) 核 `derivationIndex` 从 0 开始连续，不连续 → 「核不了(地址集不完整)」,原因里带缺口;
   - 必扫集 / 轮转集的划分(输入地址列表 + 日期 → 今天要扫哪些)。
3. **TRON 同源取数**(IO 层 `src/lib/chainEvidence.ts`,`server-only`):
   - 枚举：对每个地址 × 每个代币调 TronGrid `/v1/accounts/{addr}/transactions/trc20`,带 `only_confirmed=true`、`contract_address`、`min_timestamp` / `max_timestamp`(= 窗口),**不带 `only_to`**(收付两向都要),按 fingerprint 翻到底;
   - 不用游标：每个窗口从窗口起点枚举到终点;
   - 取链头:`/wallet/getnowblock` 的块时间;
   - 每笔转账调 `recordObservation`:
     - `factKey` 必须唯一标识一笔转账事件。先实测 TronGrid 这个接口有没有事件序号;有就用 `交易号:序号`,没有就用 `交易号:代币:付方:收方:金额`,并在回报里写明取了哪个、为什么;
     - `raw` 原样存对方返回的那一条;
     - `windowDate` 为租户日;
   - 每个地址每次请求调 `recordSourceAttempt`(成功 / 失败 + 最近失败原因截断);
   - 一轮结束调 `recordRun`(见 D-486 ②)。
   - 节点地址与 key:沿用 `tenantRpcUrl` / `tenantTronApiKey` / 平台兜底的现有写法(`chainWatcher.ts:370-378` 那套惯例)。**只 import 这些读配置的函数，不 import 扫链本身。**
4. **定时任务**:`scheduler.ts` 登记一个新任务。
   - 每小时一轮，内部按各租户时区判「昨天的窗口已过日界 + 1 小时」,照 `rebate-daily` 的做法;
   - 幂等:该租户 × 维度 × 窗口已有 `ReconRun` 就不重跑(补跑 / 回补是 T8 的事);
   - 跨租户查询按 `crossTenantSweeps.ts` / `tenantScopeGuard` 的现有要求处理(条件展开写法能过守卫就不登记，同 T37 / T36 先例);
   - 任务结果带每个租户每个网络的:覆盖率 · 是否取全 · 请求数 · 失败数 · 「未接入对账」的网络列表。结果进服务状况页(现有机制)。
5. **守卫：取数层禁 import 扫链与入账**。扩展 `test/reconExceptionImportGuard.test.ts`(或照它新建一份):
   - 入口加上 `chainEvidence*.ts` 与 `reconChannelCapability.ts`;
   - 禁止名单加 `src/integrations/chainWatcher.ts`,入账与出款执行层沿用现有名单;
   - 正控：构造一个 import 了 `chainWatcher.ts` 的入口，守卫必须能挡住。
6. **文档**:
   - `docs/flows.md` 数据接入层一节加「链上独立取数」:独立性边界表的落地情况、日窗、「取全了」判据、覆盖、预算;
   - `docs/data-model.md`:在 `ReconObservation` / `ReconRun` / `ReconSourceHealth` 的说明里补 `CHAIN:<网络>` 维度与 `<网络>:SAME_SOURCE` 这两种取值;
   - `docs/product-architecture.md` 一句;`docs/modules.md`(`docs:sync`);CHANGELOG 一条;
   - `docs/handover-deployment.md`:判断本卡有没有加「人必须记得做的一步」(新定时任务是自动登记的，一般没有;若有，照表更新)。

### 明确不做

- 不做 Ethereum / Arbitrum(T7e)、第三方接口与 key 配置页(T7b)。
- 不做勾对、不建差错单(T8)。
- 不做点查 `readPayoutTx`(它在 `payout*` 执行层名单里，取数层不许 import;T8 需要时另议)。
- 不做冻结 / 黑名单查询(PRD §2.2.6,归 T8 的 D04)。
- 不做健康展示页面(数据源块在 T9 / T29 的页面上)。
- 不改扫链程序、不改 `tronRate.ts` 的节流参数。
- 不改表结构。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- `docs/campaigns/2026-09-02-对账优化/verify/t07a/`:
  - 所有原始日志存 `.log`(被 gitignore,留在工作区磁盘上,L-187),**每份末行都有 `EXIT=<码>`**(typecheck 也不例外);
  - 入库的 `证伪摘要.md` 与 `实测记录.md`。`实测记录.md` 写 TronGrid 这个接口的真实返回形状:字段、有没有事件序号、分页上限、fingerprint 行为。**只读调用主网公开接口**,不带任何密钥进日志。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表;`data-model.md` 只补取值约定 |
| flows | ✅ | 链上独立取数 |
| modules | ✅ | `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则 |
| handover | 视情况 | 见第 2 节第 6 条 |
| knowledge-base-player | ❌ | 玩家不可见 |
| 后台页面 → 实机 | ❌ | 本卡无页面;服务状况页的任务结果看一眼(见第 4 节) |
| CHANGELOG | ✅ | 一条 |

### 取证(探查代理只读核过，本地 master `2694dfd5`,2026-09-26)

```
src/integrations/chainWatcher.ts:185-311   scanTron:TronGrid trc20 接口,only_to=true、fingerprint 翻页、TRON_MAX_PAGES=100
src/integrations/chainWatcher.ts:77-83     只扫热地址(watchUntil > now)
src/integrations/chainWatcher.ts:370-378   节点 URL / key 的取法惯例
src/lib/tronRate.ts                        tronThrottle:进程内共享，两次调用间隔 ≥ 1.2 秒
src/lib/tronRead.ts:122-124 / :188-189     getnowblock 取链头
src/lib/networkSpec.ts:76-108              TRON:USDT(6 位)· USDD(18 位)· 19 确认 · 3 秒出块;测试网 NILE :149-172
src/lib/custody.ts:159-161 / :186-188 / :577-583   tenantRpcUrl · tenantTronApiKey · treasuryAddressSet
prisma/schema.prisma:1850-1866             DepositAddress:family · derivationIndex · watchUntil
src/lib/reconEvidence.ts:66-81 / :111-125 / :195-226   recordObservation · recordRun · recordSourceAttempt
src/lib/scheduler.ts:314-321               rebate-daily:每小时一轮、按租户时区判日界
test/reconExceptionImportGuard.test.ts     禁 import 守卫(BFS 走闭包、带正控)
scripts/e2e-deposit-scan-lag.ts:36-99      本地 HTTP 桩(JSON-RPC + TronGrid GET),env 先赋值再 import networks
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 按 ADR-54 照跑照报。新 E2E 会让 `test/e2eCleanupGuard.test.ts` 自动多出 ④ / ⑪ 两条，照实写进算式。

### 先证明测量工具是对的

纯层逐格断言:
- 日窗：租户时区 UTC+8 与 UTC−5 各一格，跨日界那一刻各一格;
- 「取全了」:链头刚好 = 窗口终点 + 缓冲(取全)、差 1 秒(核不了)、某地址翻页未完(核不了)、覆盖 99%(核不了，原因带「覆盖 99%」);
- 地址集连续性：连续、缺一个、不从 0 开始各一格;
- 必扫 / 轮转：同一地址集连续 7 天，轮转部分每个地址恰好被排到一次。

### 行为(服务层 E2E,新脚本 `scripts/e2e-chain-evidence-tron.ts`,本地 HTTP 桩 + 测试网 NILE)

1. 夹具租户：若干充值地址(含热地址、冷地址、入过账的冷地址)+ 国库地址;桩返回收、付两向转账各几笔，其中一笔出现在冷地址上(扫链程序看不到的那种)→ 跑一轮 → 该笔进了 `ReconObservation`,维度、窗口、`factKey`、`raw` 逐项对;`ReconRun` 覆盖率与应扫 / 实扫对。
2. **同一窗口再跑一次 → 存证不增行**(内容不变不重复写)、`ReconRun` 不重跑(已有该窗口的结论)。
3. 桩把某笔转账的内容改了 → 以补跑方式调用(测试直接调取数函数、不走定时任务的幂等)→ 新写一行，旧行不动。
4. 桩让某地址第二页返回错误 → 该窗口「核不了(地址 X 翻页未完)」,`ReconSourceHealth` 记失败原因，`ReconSourceDaily` 失败计数 +1。
5. 桩让链头落后于窗口终点 + 缓冲 → 「核不了(节点未追上)」,且**没有**写一行判定为已取全的 `ReconRun`。
6. 地址 `derivationIndex` 缺一个 → 「核不了(地址集不完整)」。
7. 请求预算调小(参数注入)→ 覆盖率 < 100%,原因带覆盖百分比。
8. 能力声明：把 TRON 测试网临时标成「未实现」→ 任务不跑它，并出现在「未接入对账」列表里。
9. **不经扫链**:全程扫链程序的游标(`ChainCursor`)、`ChainScanStatus`、`DepositOrder` 数量不变。
10. **不动钱**:分录数、余额不变。
11. **隔离**:租户 B 的地址不出现在 A 的存证里，存证都挂在对的租户下;带 `tenantId = A` 调用不碰 B。

### 实测(只读，主网公开接口)

- 对一个公开的 USDT 活跃地址调一次 TronGrid 这个接口(不带 key、不带 `only_to`),把返回形状写进 `实测记录.md`。**不许**把任何租户的真实地址或 key 带进日志。

### 实机(轻量)

- 起自己的 dev 实例(不用 3000),让定时任务在夹具租户上跑一轮，打开服务状况页确认任务结果可读(覆盖率、「未接入对账」列表)。控制台零报错。读者：平台运维 / 租户财务。
- 用完删夹具并回查为 0。**不借用现成租户**。

### 证伪(4 份，日志最后一行必须是 `EXIT=1`,用 `; echo EXIT=$? >> 日志` 追加，报错点名被拆项)

1. 「翻页未完」不判核不了(把末页判断拿掉)→ 行为 4 红;
2. 链头判据去掉缓冲 → 纯层「差 1 秒」那格或行为 5 红;
3. 地址集连续性检查拿掉 → 行为 6 红;
4. 在取数模块里加一行 import `chainWatcher.ts` → 守卫红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:`recordObservation` / `recordRun` / `recordSourceAttempt` / `tenantRpcUrl` / `tenantTronApiKey` / `treasuryAddressSet` 的全部调用方逐个核;`test-rewards.mjs` 里名字带「扫链」「充值」「对账」「证据」的 E2E 全部实跑，原始日志存 `verify/t07a/`。
- 已知旧红:`scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段(别的会话在修,**不许在本卡改**)。

## 5. 文件触碰面

**写**:
- `src/lib/reconChannelCapability.ts`(新)· `src/lib/chainEvidenceSpec.ts`(新)· `src/lib/chainEvidence.ts`(新)
- `src/lib/scheduler.ts`(只加一个任务)· `src/lib/crossTenantSweeps.ts`(如需登记)
- `test/`(新纯层测试 · 能力声明守卫 · 禁 import 守卫扩展;同步现有测试，不许放宽)
- `scripts/e2e-chain-evidence-tron.ts`(新，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)
- `docs/flows.md`(或分册)· `docs/data-model.md`(只补取值约定)· `docs/product-architecture.md` · `docs/modules.md`(`docs:sync`)· `docs/handover-deployment.md`(视情况)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t07a/`

**不碰**:
- `prisma/` · `src/integrations/chainWatcher.ts` · `src/lib/tronRate.ts`(只 import)· `src/lib/tronRead.ts`(只 import)· `src/lib/custody.ts`(只 import)· `src/lib/networkSpec.ts` / `networks.ts`(只 import)· `src/lib/reconEvidence.ts`(只 import;确需改签名就停下报告)· 记账与出款执行层
- `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/inventory/overview-2026-09-10.html`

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
  - 起服务一律用 `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>`(不用 npx),起之前和关掉之后都 `rm -rf .next`,关掉用 `pkill -f "next dev -p <端口>"`。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(含「对账体系不写分录」)· `.claude/rules/multi-tenant-isolation.md`。
  - 金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类。
- **资金红线**:取数只写存证与数据源健康，绝不 `postJournal`、绝不建 `DepositOrder`(ADR-20)。
- **共享库与跨租户任务**(L-189):
  - `betting_test` 的夹具只在自己的租户里;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170);
  - E2E 一律带自己夹具租户的 `tenantId` 调取数函数;
  - 实机让定时任务跑时，先只读数一遍共享库里别的租户有没有会被扫到的地址。有的话，改为只对夹具租户调用、或在一次性库 `betting_test_<n>` 里做(做完删库，回报写明建库、删库与删后回查)。
- **外部网络**:只对主网公开只读接口做一次实测;E2E 一律走本地桩，不连真实节点;任何 key、租户真实地址都不许进日志与提交。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
- 第一步先 `ls verify/t07a/`,没有原始日志直接退回(L-187)。
- 一期关卡 G1 与 PO 走查带上：一笔落在冷地址上、扫链程序没看到的 TRON 转入，出现在存证里。
