# T8b · 加密出款勾对(D02 正反向)+ 归集反向核对(D03)—— 每笔从国库 / 出款钱包、充值地址转出去的钱，都要对上一张提现或一笔已登记划转;对不上的是严重单

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§3.0.3 三方闭合 · §3.2 D02 加密提现(第 447–456 行)· §3.3 D03 资金归集(第 457–459 行)· §3.9 批量熔断;
> - 台账 D-502(T8 拆法)· D-503(谁建单谁补自愈判据)· D-510(**先列全写入路径再写判定** —— T8a 第②段漏了第二条入账路，本卡照此先列)· D-511(T8a 第②段已合)· D-512(交付前自查，见 §8)· **D-513**(本卡口径)。
>
> 前置:T8a 第②③段已合本地 master(`cryptoReconSpec.ts` · `cryptoRecon.ts` · `ReconCircuitBreak` 与差错台熔断横幅、按维度分派的放行 / 重跑登记表可用)。**T8a 第③段未合之前不派本卡。**
>
> 流程档 **C**(资金对账判定 + 调度 + 多个既有登记表)· 验证档 **T3**。本卡不改表结构、不碰页面，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

T8a 只判了「转进来的钱」。观测里还有另一半:**从国库 / 出款钱包、从充值地址转出去的钱**,T8a 把它们分类为 `OTHER`、没判。这一半恰恰最要紧 —— PRD §3.2:出款 / 国库地址的每笔代币转出必须对上一张提现，或一条已登记地址之间的内部划转;**对不上 = 严重**(重复出款 / 私钥泄露 / 未登记的手工转账)。

同时正向也要核：我方标了「已广播 / 已确认」的提现，链上真的有这笔、收款地址 / 代币 / 净额都对。

**D-513 代定口径(PO 可推翻)**:
1. **两个维度、同一个调度**:`ReconRun` 维度 `D02:<网络>`(出款正反向)与 `D03:<网络>`(归集反向);建单维度写 `D02` / `D03`(`KIND_REGISTRY` 精确匹配，见 D-510 那次踩坑)。挂在 T8a 的同一个定时任务里、D01 之后逐窗口跑，不新开定时任务;幂等、失败留痕、`onlyTenantIds` 同 T8a。
2. **出款钱包 = 国库地址集**:`payoutChainCheck.ts:27` `treasuryKeys`(登记 ∪ 签名器自报)。地址比较一律走 `payoutChainCheck.addrKey` 归一(TRON 转 hex20、EVM 小写),**不许自己再写一套归一**。
3. **D02 正向(我方 → 链上)**:
   - 我方集合:`payoutStatus ∈ {SENT, CONFIRMED}`、`network` = 本网络、`updatedAt ∈ [窗口起点, 窗口终点 + 2 小时)`(日界缓冲读 `reconRuleRegistry` 的 D02 登记，不另写常量)。锚用 `updatedAt` 的理由:这两个状态都是出款链路的最后一次写入;行没有被跳过的风险(每行的 `updatedAt` 总落在某一个窗口里，晚了的也会在后面的窗口被判到)。**但你必须先做第 4 条的路径表，若查出某条路径在进入 SENT / CONFIRMED 之后还会反复刷 `updatedAt`,停下报告，不许自己改锚。**
   - 键：有 `payoutLogRef`(`<network>:<txHash>:<logIndex>`)的按它精确对观测;没有的(还是 SENT)按 `(txHash, 收款地址, 代币合约)` 找，**唯一命中才算**,多命中 → `field_diff`。
   - 比：收款地址 · 代币合约 · **净额原始单位** = `fundsMath.payoutBaseUnits(netCents, payoutTokenDecimals)`,`netCents` 取 `metadata.netCents`,没有则 `amount`(与 `withdrawals.ts:806-807` 同一口径;**只 import `fundsMath` 的纯函数，不 import `withdrawals.ts`**);容差 0。
   - 本窗口观测里没有 → 先按哈希点查(复用 T8a 的点查函数，节点地址 `tenantRpcUrl || cfg.rpcUrl`):查到且相等 → 一致;查不到 → `theirs_missing`(D02,严重);点查失败 → 核不了。
   - `DISPUTED` 单 → 计「核不了(打款存疑，走专门流程)」,不建单、不比。
   - 三方(D20):提现单 ↔ `WITHDRAWAL` 凭证。**先按第 4 条列出出款记账路径与幂等键**,按全部已知键精确查;0 条 / 多条 / 金额不等 → `ledger_link_missing`(D20)。
4. **写卡前已知、执行时必须列全的两张路径表**(D-510 教训):
   - **「进入 SENT」的写入路径**(指挥官已查到 4 处，你要核全并补漏):`withdrawals.ts:721` `markPayoutSent`(调用方：后台人工标记已打款 `api/admin/withdrawals/route.ts:98` · 签名器回报 `api/internal/payouts/route.ts:111` · 探针恢复 `withdrawals.ts:820` / `:960`)· `withdrawals.ts:1263`(打款存疑「改指向另一笔链上转账」的处置，从 DISPUTED 回到 SENT)。每条写明：是否一定有 `txHash`、是否写 `payoutFirstClaimedAt`、之后还会不会刷 `updatedAt`。
   - **出款记账路径 → 凭证幂等键**(D20 用)。
5. **D02 反向(链上 → 我方)**:国库 / 出款钱包的每一笔**转出**观测，依次判:
   - 对上一张提现(同第 3 条的键)→ 一致(与正向共用同一份匹配函数，不写第二份);
   - 收款方也是本租户国库地址(内部划转)→ 一致;
   - 以上都不是 → `unregistered_outflow`(D02,严重)。
   - 「已审批的不明来款退回」(PRD §3.2 第三种出路)归 T12,**本卡在纯层留一个明确的分支位置与注释「T12 接入后在此认领」**,现在恒判不命中。
6. **D03 反向(充值地址转出)**:充值地址的每一笔**转出**观测:
   - 收款方是本租户国库地址 → 查 `SweepRecord`(同 `txHash` + 代币合约):有 → 一致;**没有 → 计「待判(等归集补录)」、不建单** —— 补录是 `sweepVerify.ts` 的职责(它按「to = 国库」扫链把漏报的归集补进来),本卡**不写第二份补录**;
   - 收款方不是本租户已登记地址 → `unregistered_outflow`(D03,严重);
   - D03 正向(验真)已由 T35 的 `sweepVerify.ts` 做，本卡不碰。
   - 在回报与 `flows-recon.md` 写明「D03 两半：正向验真 + 补录在 `sweepVerify`,反向去向在 `cryptoRecon`;共用的口径是『本租户已登记地址 = `treasuryKeys`』,只此一份;刻意不同的是触发频率(每日偿付轮 vs 每小时勾对);收敛条件:T8c 复核时若『等补录』超过 T+1 仍无记录，由 T8c 决定建单」(合入清单第 6 条)。
7. **熔断**:D02 / D03 各自按维度套 T8a 的熔断(同一纯层函数、同一张表);在 T8a 第③段的「维度 → 单窗口判定函数」登记表里登记 `D02` / `D03`,让放行 / 重跑对它们生效。
8. **自愈判据**(T8a 第③段合入后的现状，指挥官 2026-09-27 补，D-521):自愈纯层的维度闸现在是**黑名单**`NEVER_SELF_HEAL_DIMENSIONS`(`ours_missing`:D05 · `theirs_missing`:D02 / D03 / D05),服务层 `computeSelfHealVerdict` 另有一道「只有 D01 才回查事实」的判断;现有 `theirsMissingVerdict` 的事实形状是**充值订单**(CREATED / CREDITED + 点查)专用的。所以加 D02:① 从黑名单里**只摘 D02**,D03 / D05 原样留;② 服务层为 D02 另写一个回查函数(按提现单 + 出款哈希点查),**不许**把 D02 塞进 D01 的回查函数;事实形状不同就在纯层另立一个判据函数;③ 证伪加一份：把 D03 一起摘掉 → D03 不自愈断言红。原第 8 条如下:
8. **自愈判据**(D-503):D02 `theirs_missing` —— 后来点查到且相等 → 自愈关单。`unregistered_outflow` 不可自愈(`KIND_REGISTRY` 已如此)。**D03 `theirs_missing` 继续被 `NEVER_SELF_HEAL_DIMENSIONS` 排除**,本卡不建 D03 的 `theirs_missing`。
9. **dedupeKey**:`D02:<细类>:<网络>:<txHash>:<logIndex>` · 按单的 `D02:<细类>:withdrawal:<Transaction.id>` · `D03:unregistered_outflow:<网络>:<txHash>:<logIndex>` · `D20:ledger_link_missing:withdrawal:<Transaction.id>`(与充值单的 `order:` 前缀区分)。

## 2. 范围 + 明确不做

### 做

1. 纯层 `cryptoReconSpec.ts` 扩展：观测分类补「国库转出」「充值地址转出」两类;D02 匹配函数(正反向共用)、D03 反向判定、D20 出款凭证判定、T12 占位分支。
2. IO 层 `cryptoRecon.ts` 扩展:`runD02ForTenantNetwork` · `runD03ReverseForTenantNetwork`,接进 `runCryptoReconSweep`(D01 → D02 → D03 顺序、各自幂等);按第 4 条先列两张路径表。
3. `reconRuleRegistry.ts` 登记 D02 / D03(缓冲 2 小时 · 容差 0 · 可自愈细类)。
4. 熔断登记表登记 D02 / D03;自愈判据加 D02 `theirs_missing`。
5. 新 E2E `scripts/e2e-crypto-recon-d02-d03.ts`(betting_test、夹具租户、TRON 与一条 EVM 网络;观测用 `recordObservation` 造，点查桩;提现单**走真实的出款状态推进函数**造 SENT / CONFIRMED,不直接写库改状态):
   - ① 提现三方全对上 → 一致;
   - ② 净额差 1 个原始单位 → `amount_diff`;收款地址不符 → `field_diff`;
   - ③ 我方 CONFIRMED、本窗口无观测：点查「存在且相等」→ 一致;「不存在」→ `theirs_missing`;失败 → 核不了;
   - ④ `DISPUTED` → 核不了、不建单;
   - ⑤ **一笔交易付多张单**(同 txHash 不同 logIndex)→ 各自对上;
   - ⑥ 国库转出对不上任何提现、收款方非本租户地址 → `unregistered_outflow`(D02);收款方是本租户另一国库地址 → 一致(内部划转);
   - ⑦ 充值地址转出到本租户国库、有 `SweepRecord` → 一致;无记录 → 待判、不建单;转到未登记地址 → `unregistered_outflow`(D03);
   - ⑧ D20:删掉提现凭证 → `ledger_link_missing`;**每条出款记账路径各一张单**判一致(按第 4 条的表，别只测一条);
   - ⑨ 熔断:D02 造 101 张候选 → 熔断、零建单;100 张 → 不熔断(两侧都断);经 T8a 的放行接口放行 D02 记录 → 该窗口逐笔建单;
   - ⑩ 自愈:D02 `theirs_missing` 后来点查到 → 自愈关单;
   - ⑪ 跨租户：租户 B 的出款 / 观测不影响 A;
   - ⑫ 不动钱：分录数、余额、提现状态前后不变;
   - ⑬ 再跑一轮不重复建单。
6. 守卫：新代码落在「差错体系不许 import 记账函数与入账 / 出款执行层」守卫扫描面内(T8a 已扩面，核一遍);若需 import `fundsMath` / `payoutChainCheck` 的纯函数，确认它们本身不 import 执行层，并在回报写明。

### 明确不做

- 不做 D04 余额与冻结(T8d)、T+1 / T+7 复核与重组(T8c)、不明来款退回(T12)、D03 正向验真与补录(已由 `sweepVerify.ts` 负责)。
- 不改出款执行层(`withdrawals.ts` / `payout*.ts` / 签名器)的任何行为;不改取数层。
- 不碰页面(熔断横幅由 T8a 第③段做成按维度通用;本卡只往登记表加项)。

## 3. 交付物与取证

- 一个提交，不 amend。
- `docs/campaigns/2026-09-02-对账优化/verify/t8b/`:原始日志 `.log`(gitignore,留在工作区磁盘上,L-187),每份末行 `EXIT=<n>`;入库的 `证伪摘要.md` 与 `路径表.md`(第 1 节第 4 条两张表)。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | 写 `docs/flows-recon.md`(D-497):D02 正反向、D03 反向与 `sweepVerify` 的分工(第 1 节第 6 条那段「两半」说明) |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 差错台建单来源加 D02 / D03 反向;「还没接入」里去掉对应部分 |
| `change-map.md` | ❌ | |
| 充提 / 账本 / 隔离(`src/lib/*`)→ flows + rules | ✅ | flows 同上;rules 不改 |
| 玩家端 / 后台页面 / 发放规则 / 玩家侧口径 | ❌ | 不碰 |
| 新 env / 常驻进程 / 运维动作 → `handover-deployment.md` | 视情况 | 预计无;若有必须回写 |
| CHANGELOG | ✅ 一条 | 合入后指挥官跑切片 |

### 取证(本地 master,2026-09-27,指挥官核过)

```
src/lib/payoutChainCheck.ts:22-33      addrKey(地址归一)· treasuryKeys(出款钱包 = 登记 ∪ 自报)
src/lib/fundsMath.ts:49                payoutBaseUnits(netCents, tokenDecimals)
src/lib/withdrawals.ts:806-807         净额口径:metadata.netCents ?? amount → payoutBaseUnits
src/lib/withdrawals.ts:699-721         markPayoutSent;调用方 api/admin/withdrawals/route.ts:98 · api/internal/payouts/route.ts:111 · withdrawals.ts:820 · :960
src/lib/withdrawals.ts:737-751 / :1263 confirmPayout(payoutLogRef 全局唯一)· 另一处写 SENT
src/lib/sweepVerify.ts:18-29           D03 正向验真 + 补录(to = 国库扫链),挂每日偿付轮
prisma/schema.prisma:1476-1520 / :1549 Transaction(payoutLogRef · payoutTokenContract / Decimals)· PayoutStatus(含 DISPUTED)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报。新 E2E 会让参数化守卫自动多出条目 —— **先比对用例名再解释数字差**(D-510 ③)。

### 先证明测量工具是对的

- E2E 第一步只造「三方全对上」的一组提现 + 一笔内部划转，断言一致数 = 组数、建单 = 0;再只删一条提现凭证，断言恰好多 1 张 `ledger_link_missing`。
- 熔断门槛两侧(100 / 101)都断;断言必须承重，不许写死 `true`(L-190)。

### 行为

- 第 2 节 E2E ①–⑬ 全绿，原始日志齐;两张路径表入库。
- 调用方枚举(L-181):`runCryptoReconSweep`、T8a 的熔断 / 自愈 / 放行登记表、`openOrRecur` 的既有调用方未改行为;T8a 的 E2E(`e2e-crypto-recon-d01.ts` 及第③段的熔断 E2E)**重跑全绿**。

### 证伪(至少 5 份，每份末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 反向判定去掉「内部划转」分支 → ⑥ 内部划转那条红;
- 净额改用 `amount`(不看 `metadata.netCents`)→ 有手续费那组红;
- D20 只留一种出款凭证键 → ⑧ 另一条路径那张单红;
- D03 反向把「无 `SweepRecord`」改成建单 → ⑦「待判不建单」红;
- 观测查询去掉租户条件 → ⑪ 红(**先只读查 `betting_test` 别的租户有没有观测 / 提现，有就用一次性库 `betting_test_<任务号>`,跑完删库并回查**,L-189)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;夹具删净并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/cryptoReconSpec.ts` · `src/lib/cryptoRecon.ts` · `src/lib/reconRuleRegistry.ts` · `src/lib/reconCircuitBreakActions.ts`(只往 `RELEASE_FNS` / `RERUN_FNS` 加键)· `src/lib/reconCircuitBreakSpec.ts`(文案表已有 D02 / D03,只核不改)· `src/lib/reconExceptionSelfHealSpec.ts` · `src/lib/reconExceptionEscalate.ts` · `scripts/e2e-crypto-recon-d02-d03.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · 守卫要求的登记文件 · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t8b/`

**不碰**:`src/lib/withdrawals.ts` · `src/lib/payout*.ts`(只 import `payoutChainCheck` 的纯函数，行为不改)· `src/lib/sweepVerify*.ts` · `src/lib/chainEvidence*.ts` · `src/lib/deposits.ts` · `src/lib/ledger*.ts` · `src/app/` 全部 · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/flows.md`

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

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份);第一步先 `ls verify/t8b/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(PO 2026-09-27 试行,D-512)

交付前自查(逐条写结论：命令 + 输出，或「不适用 + 理由」,放进回报第 ② 段):
① 并发与重试：同一单、同一动作并发两次或重试，是不是只生效一次?靠的是什么(唯一约束 / 锁 / 幂等键)?
② 取数与轮转：分批取、带游标或排序的查询，会不会有行永远轮不到、或被跳过?(本卡:`updatedAt` 锚会不会让某张提现永远落不进任何窗口)
③ 测试是不是真测：断言走的是生产代码路径，不是测试自己改库、自己撤销状态;金额等关键值由服务端取，不信传参。(本卡：提现状态必须经真实推进函数)
④ 谁看得到：新字段 / 附件 / 接口，未登录或别的租户能不能读到?
⑤ 一份口径：列表与计数、页面与接口，是不是派生自同一份条件?(本卡:D02 正反向共用一份匹配函数;「已登记地址」只认 `treasuryKeys`)
⑥ 调用方全过：改了共享服务，它的所有调用方的测试 / E2E 都跑过了吗?(本卡:T8a 的两支 E2E 重跑)
⑦ 物证齐：卡里要求的留档(原始日志、路径表、证伪摘要)都已落盘。
