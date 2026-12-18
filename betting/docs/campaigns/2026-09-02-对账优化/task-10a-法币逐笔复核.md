# T10a · 法币通道适配器 + SGPay 逐笔复核(D05,T+1 / T+7 / 月末)+ 法币三方闭合(D20)—— 每张 SGPay 充值单在第 2 天、第 8 天各向 SGPay 再查一次，状态 / 实付 / 手续费 / 凭证都要对上

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526;原 D-430 的 Sonnet 5 已作废)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§2.0.1 通道能力声明(SGPay 一行：逐笔 ✅ 限频 ≥2s · 明细 ❌ · 余额 ✅ · 日切 UTC+8)· §2.0.3 多次复核(D05 = T+1 · T+7 · 月末)· §2.3 法币表(第 341–352 行)· **§2.7 判定层不许出现 SGPay 专有字段**(第 380–400 行，单号格式 / `metadata.sgpayCredit` 位置 / UTC+8 日切都由适配器提供)· §3.5 D05(第 465–467 行)· §2.5 D20;
> - 台账 D-485(SGPay 能力声明并入 T10)· D-503(谁建单谁补自愈判据:D05 随 T10)· D-512(交付前自查，见 §8)· **D-518**(T10 拆法与本卡口径)。
>
> 前置:T8a 第③段已合(自愈判据表、熔断维度登记表可用;本卡要往两张表里加 D05)。
>
> 流程档 **C**(资金对账判定 + 对外接口调用 + 调度 + 碰 SGPay 请求层)· 验证档 **T3**。本卡不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

法币充值(SGPay)今天只在入账那一刻核一次(回调 / 2 分钟轮询到账时比实付与下单额)。PRD 要求像加密那样事后复核：通道事后改单常在数日后，所以在 T+1、T+7、月末各向 SGPay 查一次每张已进入终态的单，比状态 · 实付 · 手续费 · 凭证。

同时 PRD §2.7 要求**判定层不认识 SGPay**:单号格式、实付 / 手续费藏在 `metadata.sgpayCredit` 的哪里、日切是 UTC+8,这些都由「通道适配器」翻译成通用形状，判定层只比通用字段 —— 下一个法币通道接进来时只写适配器。

**D-518 代定口径(PO 可推翻)**:
1. **适配器形状**:`src/lib/fiatChannelAdapter.ts`(接口)+ `src/lib/fiatAdapters/sgpay.ts`(实现),把一张我方法币单与一次对方查单结果都翻成通用事实:`{ channel, providerNo, status: 'succeeded'|'failed'|'pending'|'not_found', paidMinor, feeMinor, currency, dayCutTz }`。判定纯层 `fiatReconSpec.ts` **只 import 这个通用形状**;加一条守卫：判定纯层文件里不许出现 `sgpay` 字样(大小写不敏感)与 `sgpayCredit`。
2. **通道能力声明补 SGPay 一行**:`reconChannelCapability.ts` 现在按 `DepositNetwork` 建键，没有法币通道的位置。扩成「链 + 法币通道」两类键(或并列一张法币能力表，你选，理由写回报),SGPay 一行照 PRD §2.0.1 填。
3. **复核对象与时点**:
   - 对象 = 该窗口内**进入终态**的 SGPay 单(`CREDITED` / `FAILED` / 过期未付);窗口按 SGPay 日切(适配器提供 UTC+8,不是租户时区 —— PRD §2.0.1 明写);
   - T+1、T+7 各一次;**月末 = 次月 1 日起，对上月最后 7 天里还没到 T+7 的那些单补跑一次 T+7**(目的是「月结前每张单都至少过了一次 T+7」,不是把整月重查一遍 —— 整月重查在 2 秒限频下不可承受);`ReconRun.trigger` 用 `RECHECK_T1` / `RECHECK_T7` / `MONTH_END`;
   - 幂等键 (租户, `D05:<通道>`, 窗口, trigger);漏跑补扫过去 8 天内已到期未复核的窗口(同 T8c 的做法，调度停一天不许永久漏)。
4. **限频与预算**:SGPay 查单限频 ≥ 2 秒(同一商户号)。现有 `sgpayPoll.ts` 的到账兜底轮询也用这个接口，而且它是**防玩家漏入账的资金链路，优先级高于复核**。做法:
   - 在 SGPay 请求层(`sgpay.ts`)加一个按商户号的进程内间隔闸(≥ 2 秒),轮询与复核共用;
   - 复核每轮设请求预算(独立常量，建议每小时 ≤ 600 次 ≈ 占满 20 分钟),用完即停，剩下的计入「核不了(覆盖 N%)」,下一轮接着查(起点轮转，不许每次都从同一批开始 —— 自查第②条);
   - 轮询的行为、批量上限、退避**逐字不变**(只多等闸)。`e2e-fiat-sgpay.ts` 前后都绿为证。
5. **判定**(PRD §3.5,键 = SGPay 单号 `externalId = <mid>:<no>`,反查用 `order_no = DepositOrder.id`,同轮询):
   - 我方过期 / 失败，对方成功 → `ours_missing`(D05,严重:玩家付了没入账);
   - 我方已入账，对方未成功 / 查无此单 → `theirs_missing`(D05,严重：虚增);
   - 双方成功，实付(分)不等 → `amount_diff`;手续费(分)不等 → `amount_diff`(快照写明是哪一项);
   - 状态其余不一致(如我方 pending 超窗、对方 failed)→ `status_diff`;
   - 查询失败 / 超预算 → 核不了，不建单;
   - 容差 0(分精确，§3.0.4)。
6. **法币 D20**:每张 `CREDITED` 的法币单必须有凭证，幂等键 `deposit:credit:<orderId>`(`deposits.ts:906`,与加密人工确认同一格式)。**先列全法币入账路径与幂等键**(回调 · 轮询 · 人工确认 · 结算导入历史路径等，D-510 教训),按全部已知键精确查;0 条 / 多条 / 金额不等 → `ledger_link_missing`(D20)。
7. **与既有「二次到账」的关系**:`fiatAlerts.noteDuplicateSgpayArrival` 已在到账时给重复到账打 `MISMATCH`(D-485 维持严重)。本卡**不改它**;D05 复核遇到同一单号对应我方两张单时，按「退化键多命中」计 `field_diff`,快照注明「已由到账时的二次到账告警处理」。`MISMATCH` 打标 / 告警 / 建单收成一个函数是 **T10b** 的事，本卡不碰那三处写入点。
8. **自愈的既有闸(T8a 第③段合入后的现状，指挥官 2026-09-27 补，D-521)**:自愈纯层黑名单 `NEVER_SELF_HEAL_DIMENSIONS` 目前挡着 `ours_missing` 与 `theirs_missing` 的 **D05** —— 因为 `reconStockBackfill.ts` 的 SGPay **存量补建**也建 D05 `ours_missing`,含义与本卡复核建的不一定相同。放开前先对照存量补建单的 `dedupeKey` 与快照形状:含义相同就从黑名单摘 D05,并在回报里写明依据;含义不同就按 `dedupeKey` 前缀区分来源、只让本卡建的单走新判据,存量补建单继续不自愈。**不许整个 D05 一起放开**。服务层 `computeSelfHealVerdict` 目前只有 D01 会回查事实，本卡为 D05 另写回查函数，不塞进 D01 的函数。
9. **熔断与自愈**:D05 按维度套 T8a 的熔断(登记 `D05` 与单窗口复核函数);自愈(D-503):`ours_missing` —— 后来我方补入账且三方闭合 → 自愈;`theirs_missing` / `status_diff` —— 后来对方查单变成与我方一致 → 自愈。
10. **dedupeKey**:`D05:<细类>:order:<DepositOrder.id>`;`D20:ledger_link_missing:order:<id>`(与加密同前缀，同一订单表，天然不撞)。

## 2. 范围 + 明确不做

### 做

1. 适配器接口 + SGPay 适配器 + 判定纯层 `fiatReconSpec.ts` + IO 层 `fiatRecon.ts`(单窗口复核函数 + 调度 sweep,`onlyTenantIds` 同 T8a)。
2. `reconChannelCapability.ts` 补法币通道与 SGPay 一行;`reconRuleRegistry.ts` 登记 D05(复核时点、容差 0、日切来自适配器、可自愈细类)。
3. `sgpay.ts` 请求层加按商户号的间隔闸(轮询与复核共用;行为只多「等闸」)。
4. 新定时任务 `fiat-recon-d05`(每小时，处理到期窗口;调度与守卫登记照 T8a)。
5. 熔断维度登记 D05;自愈判据加 D05 的三类。
6. 守卫:`fiatReconSpec.ts` 不许出现 SGPay 专有字样(两个方向：拆掉守卫扫描面必红、构造一处违规必红);差错体系不许 import 记账 / 入账执行层(新文件落进扫描面)。
7. **新 E2E** `scripts/e2e-fiat-recon-d05.ts`(betting_test、夹具租户;SGPay 查单用本地桩):
   - ① 我方入账 · 对方成功 · 实付手续费都等 · 凭证在 → 一致;
   - ② 我方过期、对方成功 → `ours_missing`;③ 我方入账、对方查无 → `theirs_missing`;
   - ④ 实付差 1 分 → `amount_diff`;手续费差 1 分 → `amount_diff`(快照指明手续费);
   - ⑤ 删凭证 → `ledger_link_missing`;**每条法币入账路径各一张单**判一致(按第 1 节第 6 条的路径表);
   - ⑥ 查询失败 → 核不了;预算用尽 → 覆盖率 < 100%,下一轮从未查的那批接着查(断言第二轮查询的单号集合与第一轮不重叠);
   - ⑦ 窗口按 UTC+8 日切：租户时区设成别的，断言分窗仍按 UTC+8;
   - ⑧ T+1 / T+7 / 月末三个 trigger 各自幂等;月末只补「上月最后 7 天还没过 T+7」的单;
   - ⑨ 自愈：我方补入账后 `ours_missing` 自愈;
   - ⑩ 熔断 100 / 101 两侧;⑪ 跨租户;⑫ 不动钱(分录、余额、订单状态前后不变)。
8. 主网 / 真实对方：**不调真实 SGPay**(全用桩);在回报里写明「真实接口的手续费字段单位(元 / 分)未实测」若确实没实测。

### 明确不做

- `MISMATCH` 单一出口与日汇总(T10b)· 余额快照与粗核(T10c)· 合同费率(T10d,待 PO 定口径)。
- 不改入账函数(`creditFiatDeposit`)、回调、轮询的判定与批量逻辑;不改 `fiatAlerts.ts`。
- 不做页面(法币对账页归 T11)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t10a/`:原始日志 `.log`(gitignore,L-187)、入库的 `证伪摘要.md` 与 `路径表.md`(法币入账路径 → 凭证幂等键)。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:D05 复核时点、适配器边界、限频共用闸与轮询优先、法币 D20 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 差错台建单来源加 D05 / 法币 D20;法币对账状态 |
| 三方接入 → `docs/integrations.md` | ✅ | SGPay 一节补「查单被复核共用、共用间隔闸」这条坑 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;rules 不改 |
| 页面 / 玩家侧 | ❌ | |
| 新 env / 定时任务 → `handover-deployment.md` | 视情况 | 若新增 env(如预算)必须回写 + `deploymentConfig.ts` 登记 |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master,2026-09-27,指挥官核过)

```
src/lib/sgpay.ts                         sgpayQueryDeposit(POST /api/v3/deposits/query,按 order_no)· sgpayQueryBalance(无调用方)
src/lib/sgpayPoll.ts:1-30 / :100-125     到账兜底轮询:order_no = DepositOrder.id · 串行 × ≥2s 限频 × 批量上限;返回 status / actual_amount / fee / no / pay_name
src/lib/deposits.ts:379 / :906 / :935    externalId = <mid>:<no> · 法币凭证幂等键 deposit:credit:<orderId> · 入账时实付≠下单额打 MISMATCH
src/lib/deposits.ts:948                  metadata.sgpayCredit = { ...gatewayMeta, receivedAmount, receivedCurrency }
src/lib/fiatAlerts.ts:92                 二次到账打 MISMATCH(本卡不改)
src/lib/reconChannelCapability.ts        按 DepositNetwork 建键，无法币通道位置
src/lib/reconExceptionSpec.ts:33-39      ours_missing / theirs_missing / status_diff 已含 D05;amount_diff ANY
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;先比对用例名再解释数字差(D-510 ③)。

### 先证明测量工具是对的

- E2E 第一步只造 ① 一致那张 → 一致 1、建单 0;再只把桩的手续费改 1 分 → 恰好多 1 张 `amount_diff`。断言承重(L-190)。

### 行为

- 第 2 节 E2E ①–⑫ 全绿;`e2e-fiat-sgpay.ts`(到账主流程与轮询)重跑全绿;T8a 的熔断 / 自愈 E2E 重跑全绿。
- 调用方枚举(L-181):`sgpayQueryDeposit` / `sgpayQueryBalance` 的全部调用方(轮询 · 配置页测试连接 · 本卡)行为不变或只多等闸。

### 证伪(至少 5 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 窗口按租户时区切(不走适配器 UTC+8)→ ⑦ 红;
- 预算轮转起点固定 → ⑥ 第二轮重叠断言红;
- D20 只留一种法币入账键 → ⑤ 另一路径那张红;
- 判定纯层里写一处 `sgpayCredit` → 适配器守卫红;
- 月末改成整月重查 → ⑧「只补最后 7 天」红;
- (去掉租户条件那类若做，先查共享库，有别的租户数据就用一次性库并删库回查,L-189)

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;夹具删净并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/fiatChannelAdapter.ts`(新)· `src/lib/fiatAdapters/sgpay.ts`(新)· `src/lib/fiatReconSpec.ts`(新)· `src/lib/fiatRecon.ts`(新)· `src/lib/sgpay.ts`(只加间隔闸)· `src/lib/reconChannelCapability.ts` · `src/lib/reconRuleRegistry.ts` · `src/lib/reconCircuitBreakActions.ts`(只往 `RELEASE_FNS` / `RERUN_FNS` 加 `D05` 键)· `src/lib/reconCircuitBreakSpec.ts`(文案表加 `D05`)· `src/lib/reconExceptionSelfHealSpec.ts` · `src/lib/reconExceptionEscalate.ts` · `src/lib/scheduler.ts` 及守卫要求的登记文件 · `scripts/e2e-fiat-recon-d05.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · 新增的守卫 `test/*.test.ts` · 必要时 `src/lib/deploymentConfig.ts` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/handover-deployment.md`(视情况)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t10a/`

**不碰**:`src/lib/deposits.ts` · `src/lib/fiatAlerts.ts` · `src/lib/sgpayPoll.ts` · `src/lib/sgpayCallback.ts` · `src/lib/reconStockBackfill*.ts` · `src/lib/cryptoRecon*.ts` · `src/lib/chainEvidence*.ts` · `src/lib/withdrawals.ts` · `src/lib/ledger*.ts` · `src/app/` 全部 · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/flows.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;单个 `-m`(或 `-F <文件>`);git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- `node_modules` / `.env` 软链主树，绝不提交。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。**不调真实 SGPay**。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;shell 是 zsh。
- 金额一律 BigInt 最小单位;差错体系不写分录。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份);第一步先 `ls verify/t10a/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(PO 2026-09-27 试行,D-512)

交付前自查(逐条写结论：命令 + 输出，或「不适用 + 理由」,放进回报第 ② 段):
① 并发与重试：同一单、同一动作并发两次或重试，是不是只生效一次?靠的是什么(唯一约束 / 锁 / 幂等键)?(本卡：两个进程同时复核同一窗口;轮询与复核同时查同一单)
② 取数与轮转：分批取、带游标或排序的查询，会不会有行永远轮不到、或被跳过?(本卡：预算轮转起点;调度停一天后的补扫)
③ 测试是不是真测：断言走的是生产代码路径，不是测试自己改库、自己撤销状态;金额等关键值由服务端取，不信传参。
④ 谁看得到：新字段 / 附件 / 接口，未登录或别的租户能不能读到?
⑤ 一份口径：列表与计数、页面与接口，是不是派生自同一份条件?(本卡:SGPay 专有字段只在适配器里出现一次)
⑥ 调用方全过：改了共享服务，它的所有调用方的测试 / E2E 都跑过了吗?(本卡:`sgpay.ts` 加闸 → 轮询与配置页测试连接)
⑦ 物证齐：卡里要求的留档(原始日志、路径表、证伪摘要)都已落盘。
