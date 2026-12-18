# T29 · 资金监控页(卡单三线 · 各链扫描 · 签名器心跳 · 外部净头寸 · 燃料水位)—— 回答运营一个问题：现在有没有钱卡住?链、签名器、燃料够不够?

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。**与 T8 线并行**(PO 2026-09-27「最多 2 个」,D-515)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§5.1 页面地图 T2(第 773 行:`/admin/reconciliation/monitor` · `recon.manage` · 卡单三线 · 各链扫描与落后 · 签名器心跳 · 燃料水位 · 外部净头寸)· §5.3 旧对账页去留(第 805 行:上半 → T2;偿付 / 账本卡片 → T6 页;导入与批次表 → T4)· §1.B 燃料水位(第 221 行)· 第 108 行(燃料水位扩展既有 `payoutFundsShortfall`);
> - 台账 D-417 · D-434(T17 共用展示原语已合)· D-512(交付前自查，见 §8)· **D-515**(本卡口径与并行)· **D-516**(燃料水位口径，见 §1 第 5 条)。
>
> 前置:T17 已合(快照读数 · 三态标签 · 金额格式 · 两条展示守卫);T27 卡单计时锚已修(`payoutStuck.ts` / `depositStuck.ts`)。
>
> 流程档 **C**(新页面 + 新判定 + 接口 + 菜单)· 验证档 **T3**。本卡不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

旧的租户对账页 `/admin/reconciliation` 顶上那张「资金对账与监控」大卡片(`ReconciliationClient.tsx:97-361`,数据来自 `api/admin/reconciliation/funds/route.ts`)把两类东西混在一起:
- **实时监控**(现在有没有钱卡住):卡单三线 · 各链扫描落后 · 扫链心跳 · 签名器 · 外部净头寸 · 「需要关注」提示;
- **偿付与账本**(账对不对):欠玩家负债 · 链上可见资产 · 账本自洽。

PRD §5.3 定：前者搬到新页「资金监控」`/admin/reconciliation/monitor`,后者将来去「资金安全」页(T28,本卡不做);导入与批次表去法币对账页(T11,本卡不做)。本卡只接走前者，并补上 PRD 新增的**燃料水位**判定。

**D-515 代定口径(PO 可推翻)**:
1. **新页 `/admin/reconciliation/monitor`**,菜单挂「对账」分组，权限 `recon.manage`(`permissions.ts` 与既有两项同组)。按 `.claude/rules/admin-design.md` 做;展示一律用 T17 的共用原语(快照读数带完整日期 + 新鲜度 · 三态标签「对象 0 不许绿」· 金额格式)。
2. **从旧页搬走、不复制**:卡单三线 · 各链扫描与落后 · 扫链心跳 · 签名器 · 外部净头寸 · 「需要关注」提示，从旧卡片**删掉**,只在新页出现(同一件事两处展示 = 两套并存，合入清单第 6 条)。旧页剩下的偿付 / 账本部分与导入区原样保留，卡片标题改成与剩余内容相符的名字，并加一行「实时监控已搬到『资金监控』页」的链接。
3. **接口**:新建 `api/admin/reconciliation/monitor`,或把 `funds/route.ts` 拆成两支 —— 你选，理由写进回报;**判定口径只有一份**:卡单三线继续用 `payoutStuck.ts` / `depositStuck.ts` 的同一份条件(T27 已焊死「列表与笔数同一份条件」),不许在新接口里另写。
4. **签名器心跳**:用国库配置里签名器自报的 `observedAt`(`custody.ts:55` / `:571`,`noteObservedTreasury` 写)。**先核实它是不是每次签名器来领单都会刷新** —— 若只在地址变化时才刷新，就不能当心跳：停下报告，不许自己加写入点。心跳判「停了」的门槛用独立常量(建议 = 签名器轮询间隔 × 3,写明出处)。未配置签名器的租户显示「未启用自动出款」,不是红。
5. **燃料水位**(D-516,**PO 待定，本卡先按推荐项 A 写**,PO 选别的项指挥官改卡再派):
   - 需求 = 未来 24 小时预计笔数 × 单笔燃料;**预计笔数** = 近 7 日该链日均(出款笔数 + 归集笔数);**单笔燃料** = 既有常量 `payoutRetrySpec.PAYOUT_FEE_CAP`(每链族一个上限值,偏保守);
   - 判定：出款钱包原生币余额 < 当前排队所需(既有 `payoutFundsShortfall` 那条)→ **红**;< 未来 24 小时需求 → **黄**;否则绿;余额没取到 → 「核不了」(不下结论，不许当 0);
   - 扩展 `payoutFundsShortfall` 所在纯层，不另写一份燃料换算;取余额复用 `solvency.ts` 的取数函数(`fetchNative`,可注入)。
6. **外部净头寸**照旧口径搬过去，不改算法(PRD §1.B:以后被 D22 / D23 吸收)。
7. **刷新**:页面手动刷新 + 进入页面时取一次;不做自动轮询(旧页也没有)。

## 2. 范围 + 明确不做

### 做

1. 新页面 `src/app/admin/reconciliation/monitor/`(page + Client)、菜单项、接口。
2. 燃料水位纯层判定(扩展 `payoutRetrySpec.ts` 或同目录新纯层文件)+ 单测(红 / 黄 / 绿 / 核不了四格，边界两侧)。
3. 旧页 `ReconciliationClient.tsx` 删掉被搬走的部分，加跳转链接;`funds/route.ts` 若不再需要被搬走的字段就删掉那部分计算(别留没人读的字段)。
4. **新 E2E** `scripts/e2e-recon-monitor.ts`(betting_test、夹具租户，走 HTTP):
   - ① 造一张超时的 QUEUED 出款、一张超时的 CONFIRMING 充值、一张超时的 SENT → 新接口三线计数各为 1,列表与计数一致;
   - ② 燃料：注入取余额桩 —— 余额 < 排队所需 → 红;介于两者之间 → 黄;充足 → 绿;取数失败 → 核不了;
   - ③ 签名器心跳：`observedAt` 很新 → 正常;超过门槛 → 停了;未配置 → 「未启用」;
   - ④ 无 `recon.manage` 的操作员 → 403;租户 B 的操作员只看得到 B 的数;未登录 → 401;
   - ⑤ 旧接口若保留，被搬走的字段已不在返回里(防两处各算一次)。
5. 守卫：后台表格横滚守卫(`scroll.x` = 列宽之和)照既有规矩;新页进 `singleSiteRegistry` 等守卫要求的登记。

### 明确不做

- 不做「资金安全」页(T28)、不动偿付 / 账本卡片的内容;不做对账总览(T18);不动导入与批次表(T11)。
- 不改卡单三线的判定条件(T27 已定);不改扫链、签名器、出款执行层。
- 不做燃料自动补充;不做告警推送(只在页面标色)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t29/`:原始日志 `.log`(gitignore,L-187)、入库的 `证伪摘要.md`、`live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md` 加「资金监控页读哪些口径」一段(只引用，不复制判定) |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 资金监控页上线;旧对账页上半已搬走 |
| `change-map.md` | ❌ | |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| 玩家端 / 发放规则 / 玩家侧口径 | ❌ | |
| 新 env / 运维动作 → `handover-deployment.md` | 视情况 | 预计无 |
| `docs/operations.md`「后台页面的实机验收」 | ✅ 照跑 | |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master,2026-09-27,指挥官核过)

```
src/app/admin/reconciliation/ReconciliationClient.tsx:97-361   「资金对账与监控」卡片(监控与偿付 / 账本混在一起)
src/app/api/admin/reconciliation/funds/route.ts:1-27            数据来源(payoutStuck · depositStuck · chainLagSpec · solvency · ledgerAudit · sweepByChain)
src/lib/payoutRetrySpec.ts:42-62                                PAYOUT_FEE_CAP(EVM 0.004 ETH · TRON 100 TRX)· payoutFundsShortfall(只在有待打款时判)
src/lib/solvency.ts:285-316                                     按链取国库原生币 / 出款币余额并调 payoutFundsShortfall
src/lib/custody.ts:55 / :554-571                                签名器自报 observedAt(noteObservedTreasury)
src/lib/permissions.ts:289-290                                  「对账」分组现有两项(对账管理 · 差错台)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;先比对用例名再解释数字差(D-510 ③)。

### 先证明测量工具是对的

- E2E 第一步：不造任何卡单 → 三线全 0、页面标「无卡单」但**不许**因「对象 0」标绿(T17 三态规则:对象 0 显示「无对象」);再造一张 → 恰好对应那条线 +1。
- 燃料四格断言必须承重(L-190)。

### 行为

- 第 2 节 E2E ①–⑤ 全绿;既有 `e2e-stuck-anchor-proof.ts`(T27)重跑全绿(卡单口径没被搬坏)。
- 调用方枚举(L-181):`funds/route.ts` 的消费方(旧页)、`payoutFundsShortfall` 的调用方(`solvency.ts`)行为不变或已同步。

### 证伪(至少 3 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 燃料判定把「核不了」当成 0 → ② 取数失败那格红;
- 新接口去掉租户作用域 → ④ 租户 B 那条红(先查共享库有无别的租户数据，有就用一次性库并删库回查,L-189);
- 心跳门槛比较写反 → ③ 红。

### 实机(后台页)

- 起服务：`rm -rf .next` → `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` → 用完 `pkill` 该进程 → `rm -rf .next`。**绝不跑 build**(L-185)。
- 新页在 1350 / 1440 / 1920 px 各看一遍:各表格各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高(JS 量测，附数字);燃料红 / 黄 / 绿 / 核不了四态各截一张或 DOM 取证;零控制台报错。
- 旧页确认被搬走的部分已不在、跳转链接可点;旧页剩余表格同样量一遍列宽 / 横滚 / 行高(证明删改没把旧页挤坏)。
- 结论写进 `live-verify.md`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;夹具删净并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/app/admin/reconciliation/monitor/`(新)· `src/app/admin/reconciliation/ReconciliationClient.tsx` · `src/app/api/admin/reconciliation/monitor/`(新)或 `src/app/api/admin/reconciliation/funds/route.ts` · `src/lib/payoutRetrySpec.ts`(或同目录新燃料纯层)· `src/lib/permissions.ts` · `scripts/e2e-recon-monitor.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · 守卫要求的登记文件与对应 `test/*.test.ts` 登记数据 · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t29/`

**不碰**:`src/app/admin/reconciliation/exceptions/`(T8a 在改)· `src/lib/cryptoRecon*.ts` · `src/lib/reconCircuitBreak*.ts` · `src/lib/reconException*.ts` · `src/lib/chainEvidence*.ts` · `src/lib/payoutStuck.ts` · `src/lib/depositStuck.ts`(只 import)· `src/lib/withdrawals.ts` · `src/lib/solvency.ts`(只 import 取数函数;若必须改，停下报告)· `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/flows.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。**本卡与 T8 线同时在跑**:第 5 节「不碰」里的路径是对方的，一个都不许改。
- `git commit` 前 `git diff --cached --stat`;不 amend;单个 `-m`(或 `-F <文件>`);git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- `node_modules` / `.env` 软链主树，绝不提交。
- **共享库**:夹具只在自己的租户里;调任何全库 sweep 必须传 `onlyTenantIds`(L-189)。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;shell 是 zsh。
- 金额一律 BigInt 最小单位;玩家端不碰;后台只用 antd。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份);第一步先 `ls verify/t29/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(PO 2026-09-27 试行,D-512)

交付前自查(逐条写结论：命令 + 输出，或「不适用 + 理由」,放进回报第 ② 段):
① 并发与重试：同一单、同一动作并发两次或重试，是不是只生效一次?靠的是什么(唯一约束 / 锁 / 幂等键)?
② 取数与轮转：分批取、带游标或排序的查询，会不会有行永远轮不到、或被跳过?(本卡：卡单列表 `take` 上限之外的行，计数里有没有)
③ 测试是不是真测：断言走的是生产代码路径，不是测试自己改库、自己撤销状态;金额等关键值由服务端取，不信传参。
④ 谁看得到：新字段 / 附件 / 接口，未登录或别的租户能不能读到?
⑤ 一份口径：列表与计数、页面与接口，是不是派生自同一份条件?(本卡：搬家后旧页与新页不许各算一次)
⑥ 调用方全过：改了共享服务，它的所有调用方的测试 / E2E 都跑过了吗?(本卡:`payoutFundsShortfall` · `funds/route.ts`)
⑦ 物证齐：卡里要求的留档(原始日志、实机记录、证伪摘要)都已落盘。
