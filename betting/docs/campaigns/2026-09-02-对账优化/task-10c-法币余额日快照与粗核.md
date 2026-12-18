# T10c · SGPay 商户余额日快照 + 粗核(D06)—— 每天给 SGPay 商户余额拍一张快照，与这段时间我方入账对一遍，多了少了都进差错台

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:维度表第 195 行(D06:我方 Σ实付 − Σ手续费 − 已登记出金，对方余额日快照)· 第 162 / 471 行(**按两次快照时刻之间比，不按日界切**)· 第 240 / 243 行(SGPay 余额 ✅、限频 ≥2 秒、日切 UTC+8)· 第 346 / 523 行(每日一次，UTC+8 日界后 30 分钟)· 第 395 行(判定层不许出现 SGPay 专有字段)· 第 428 行(容差 = 笔数 × 1 分)· 第 471 / 596 / 619 行(`balance_up` / `balance_down` 严重、不自愈、任一日快照缺失 → 核不了)· 第 659 / 705 行(商户出金只作 D06 调节项，经差错台「登记为商户出金」关闭，不记账);
> - 台账 D-485(SGPay 能力声明)· D-518(T10 拆法;`balance_down` 维持严重)· D-531(T10a 已合：适配器、查单闸)· **D-532**(本卡口径)。
>
> 前置:T10a 已合本地 master(`fiatChannelAdapter.ts` · `fiatAdapters/sgpay*.ts` · `fiatRecon*.ts` · `sgpay.ts` 按商户号的间隔闸)。
>
> 流程档 **C**(资金对账判定 + 对外接口调用 + 新定时任务)· 验证档 **T3**。不改表结构(只可改 `prisma/schema.prisma` 里一行**注释**,见第 1 节第 3 条),不做页面，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

`ChannelBalanceSnapshot` 表与写函数 `recordBalanceSnapshot` 早就建好，但生产代码零调用;`sgpayQueryBalance` 只有后台「测试连接」在用。D06 的意思是：通道那边的商户余额，每天的变化量应当等于这段时间我们入账的钱(实付 − 手续费)。SGPay 不做代付(README 第 6 / 180 行，产品拍板),所以余额减少只可能是商户出金、盗用或通道扣款;增加而我方没有对应入账，可能是漏入账或别人的钱打错进来 —— 两个方向都严重。

**D-532 口径(指挥官代定，PO 可推翻)**:

1. **适配器扩一个余额方法位**:`FiatChannelQuery` 加可选的 `queryBalance(tenant) → { balanceMinor, currency, raw } | transportError`;SGPay 实现读返回里的 **`balance`(商户总余额)**,不用 `available_balance`(可用余额会随结算冻结变化，与入账不同步)。元 → 分沿用适配器已有的 `minorOf`。**单位未实测**,与 T10a 的手续费同一条已知风险，写进 integrations。**另一条已知风险(写进 integrations 与回报)**:文档没说 `balance` 是付款即入还是结算(如 T+1)才入 —— 若是结算才入，每个窗口都会差一整天的量，第 5 条的「推迟一天合并」吸收不了，D06 会每天报严重单。本卡不猜，按「付款即入总余额」实现;首次真实运行若每天都报、且差额≈前一日入账，先核这一条。判定纯层不许出现 SGPay 字样(沿用 `fiatReconSpecChannelNeutral` 守卫，把新文件纳入扫描面)。
2. **查余额走同一道按商户号的间隔闸**,优先级 `low`(与复核同级，让兜底轮询先走)。PRD 把 ≥2 秒限频写在余额那一行，文档没说余额与查单是否共用额度 —— 按共用处理最稳妥。
3. **快照时点与幂等**:
   - 新定时任务 `fiat-recon-d06`,每小时跑一次;每个 租户 × 通道 在**通道日界(UTC+8)后 30 分钟起**,若当天还没有快照就查一次余额、写一张快照;查失败 → 不写快照，来源健康表 `sgpay:balance` 记失败，下一小时再试(当天最多试到 23:59 UTC+8 为止，过了就是「这天缺快照」)。
   - 表没有唯一约束、注释定为只追加:幂等在应用层 ——「这个 (租户, 通道, snapshotDate) 已有快照就不再查」;同任务并发靠调度租约。
   - `snapshotDate` 用**通道日**(UTC+8)。`prisma/schema.prisma` 该字段注释现写「租户日界」,改成「通道日界(由适配器给出)」—— **只改注释，不跑 db push / generate**,并同步 `docs/data-model.md`。
4. **粗核窗口 = 相邻两天的两张快照之间**(PRD 第 162 / 471 行):
   - 对方变化量 = 后一张 `balanceMinor` − 前一张;
   - 我方变化量 = 这段时间(前一张 `takenAt`,后一张 `takenAt`] 里**入账**的该通道订单 Σ(实付 − 手续费),时刻锚用 `creditedAt`;
   - 容差 = 窗口内笔数 × 1 分;
   - 差额 > 容差 → 对方多 `balance_up`、对方少 `balance_down`;
   - 任一日缺快照 → 涉及它的窗口都「核不了(缺 X 日快照)」,不跨缺口合并计算;
   - 窗口内有入账单**手续费未知**(运营「确认到账」路径不写 `sgpayCredit`,T10a 路径表已查实)→ 该窗口「核不了(N 笔手续费未知)」,不猜。T10d 接入合同费率后可改用合同价，本卡不做。
5. **边界漂移：推迟一天再下结论**。我方按 `creditedAt` 归窗，SGPay 余额按它自己的时刻入账 —— 快照前几分钟付的单，可能我方算进了窗口 N、SGPay 余额却到窗口 N+1 才体现，窗口 N 就会少、窗口 N+1 多同样的数。所以:
   - 窗口 N 超容差时**先不建单**,记「待下一窗口」;
   - 等窗口 N+1 的快照出来，把 N 与 N+1 合并成一个窗口重判：合并后在容差内 → 判「边界漂移」一致，两个窗口都不建单(ReconRun 里写明);合并后仍超 → 为窗口 N 建单(差额取窗口 N 自己的),窗口 N+1 按自己的数继续走同一规则;
   - 窗口 N+1 缺快照 → 窗口 N 按自己的数建单(不能无限等)。
   - 代价：余额问题最晚晚一天报出来(D06 本来就是日粗核)。
6. **建单**:维度 `D06:<通道>`,细类 `balance_up` / `balance_down`(严重、不自愈，已在 `KIND_REGISTRY` 登记);`dedupeKey = D06:<细类>:<通道>:<窗口前一张快照的 snapshotDate>`;快照写两张快照的时刻与余额、我方逐单合计与笔数、容差、是否经过边界合并。每天最多一张，**不接熔断**(登记表不加 D06,理由写进 flows-recon)。
7. **商户出金**:不在取数里扣。商户出金导致的 `balance_down` 由运营在差错台用既有关闭原因「登记为商户出金」关单(一律复核，D-447),差额即单上的差额。窗口两两不相交，事后登记不影响别的窗口，不会重复扣。
8. **能力声明与规则登记**:`reconChannelCapability.ts` 的法币能力加余额粗核实现状态(如 `balanceReconImpl: 'SNAPSHOT_COARSE' | 'NOT_IMPLEMENTED'`),SGPay 一行填上，定时任务只跑「余额查询 ✅ 且已实现」的通道;`reconRuleRegistry.ts` 登记 D06(容差规则、日切来自适配器、不可自愈、不熔断)。
9. **顺手改掉两处过时说明**:`reconExceptionSpec.ts` 第 48–49 行 `balance_down`「需要指挥官确认口径」的注释改成「已确认严重(台账 D-518)」;台账 D-518 里「查余额无调用方」一句不准确(后台测试连接在用)—— 台账由指挥官勘误，执行者不碰 `plan.md`。

## 2. 范围 + 明确不做

### 做

1. 适配器余额方法位 + SGPay 实现(`src/lib/fiatAdapters/`)+ 请求层把 `sgpayQueryBalance` 接进间隔闸(**「测试连接」的行为只多等闸**)。
2. 判定纯层 `src/lib/fiatBalanceSpec.ts`(新，或并入 `fiatReconSpec.ts`,你选并说理由):窗口、容差、边界合并、核不了原因 —— 全部纯函数。
3. IO 层 `src/lib/fiatBalanceRecon.ts`(新):取快照、写快照、按窗口汇总我方入账、建单、写 ReconRun 与来源健康表;sweep 带 `onlyTenantIds`。
4. 新定时任务 `fiat-recon-d06` 及其全部协同登记(照 T10a 那一套:`scheduler.ts` · `jobAreas.ts` · `cronDegraded.ts` · `cronDegradedOwner.ts` · `test/cronDegradedShape.test.ts` · 活文档里的定时任务总数 —— 以 docFacts 守卫报出的位置为准)。
5. 能力声明、规则登记(第 1 节第 8 条)、两处注释(第 3、9 条)。
6. 单测(纯层)+ **新 E2E** `scripts/e2e-fiat-recon-d06.ts`(betting_test、夹具租户、SGPay 余额与查单都用本地桩，桩按商户号返回，不认识的商户号返回错误):
   - ① **测量工具**:两张快照之间只入账一单(实付 100.00、手续费 1.00),对方余额 +99.00 → 一致、不建单;把桩余额改成 +99.01 → 仍一致(容差 1 笔 × 1 分);改成 +99.02 → 恰好 1 张 `balance_up`;
   - ② 对方少 → `balance_down`,快照里写明两张快照与我方合计;
   - ③ **边界漂移**:窗口 N 我方多算一单、窗口 N+1 对方多出同额 → 两窗口都不建单，ReconRun 写「边界合并一致」;合并后仍差 → 只为窗口 N 建单;
   - ④ 窗口 N+1 缺快照 → 窗口 N 按自身建单;
   - ⑤ 缺一天快照 → 相关窗口核不了，不跨缺口计算;
   - ⑥ 窗口内有一单手续费未知(运营确认到账路径)→ 核不了，原因写明笔数;
   - ⑦ 查余额失败 → 不写快照、来源健康表记失败、下一小时重试成功后写快照;同一天第二次跑不再查(幂等);
   - ⑧ 日界：租户时区设成别的，断言快照日期与窗口仍按 UTC+8;日界后 30 分钟之前不查;
   - ⑨ 同一商户号上查余额与查单间隔 ≥ 2 秒，查单(轮询)优先;
   - ⑩ 商户出金：对方少一笔 → `balance_down` → 经既有关闭接口以「登记为商户出金」提交 → 进复核(不直接关);
   - ⑪ 跨租户：租户 B 的快照与入账不进租户 A 的窗口;
   - ⑫ 不动钱：分录、余额、订单前后不变;`balance_up` 不会被系统自愈扫到。

### 明确不做

- 本单不新增模型(`prisma/schema.prisma` 只改 `snapshotDate` 一行注释,不改表结构,`src/lib/reporting.ts` 不用动)。
- 不做页面(快照展示归资金监控页或 T11,另议)· 不做合同费率(T10d)· 不做 `MISMATCH` 单一出口与日汇总(T10b)· 不改 `sgpayPoll.ts` / `deposits.ts` / `fiatAlerts.ts` / 入账路径 · 不改表结构 · 不调真实 SGPay。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t10c/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | 只改一行注释 | `snapshotDate` 注释;不 db push,`docs/data-model.md` 同步那一句 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:D06 窗口、容差、边界合并、核不了原因、不熔断的理由、商户出金走关单 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 差错台建单来源加 D06;定时任务总数 |
| 三方接入 → `docs/integrations.md` | ✅ | SGPay 余额接口：用 `balance` 不用 `available_balance`、单位未实测、与查单共用间隔闸 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;rules 不改 |
| 新 env / 运维动作 → `handover-deployment.md` | 视情况 | 无新 env 则不改，回报写明 |
| 后台页 → 实机 | ❌ | 本卡无页面改动(实机「列宽 / scroll.x / 行高」量测不适用;差错单沿用既有差错台) |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master `fed48285`,只读探查，指挥官核过)

```
prisma/schema.prisma:2585-2601            ChannelBalanceSnapshot(无唯一约束、只追加;snapshotDate 注释写租户日界)
src/lib/reconEvidence.ts:160-182          recordBalanceSnapshot(生产零调用)· balanceSnapshots(按 takenAt 正序全取)
src/lib/sgpay.ts:113-165                  间隔闸 acquireQuerySlot(只有查单在用)· sgpayQueryBalance(POST /api/v3/balance,不经闸)
src/app/api/admin/fiatpay/route.ts:62-77  「测试连接」:查余额唯一现有调用方
docs/法币充值/README.md:114 / :174         返回 balance · available_balance · poll_interval(不得低于 2 秒)
src/lib/reconExceptionSpec.ts:47-50       balance_up / balance_down:D06、严重、不自愈;:48-49「待确认」注释
src/lib/reconExceptionSpec.ts:205-209     REGISTERED_MERCHANT_WITHDRAWAL:只适用 balance_down,一律复核，不收金额
src/lib/fiatChannelAdapter.ts:62-102      适配器与查询接口，无余额方法位
src/lib/fiatAdapters/sgpay.ts:18-45 / :84-95   日切 480 分钟 · CNY · minorOf(元 → 分)· 手续费只对成功单取
src/lib/reconChannelCapability.ts:120-156 FiatChannelCapability.balanceQuery · SGPay 行 balanceQuery: true · 实现状态只有 PER_TX_RECHECK
src/lib/scheduler.ts:348-359              fiat-recon-d05 登记先例
src/lib/fiatPay.ts:19 / :144-180          租户级、单个 mid、mid 全平台唯一
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释(D-510 ③)。

### 先证明测量工具是对的

- E2E ①:+99.00 一致 · +99.01 一致 · +99.02 恰好 1 张 `balance_up`。断言承重，读的是库里真实的 ReconRun / 差错单，不许写死 `true`(L-190)。

### 行为

- 第 2 节 E2E ①–⑫ 全绿;`e2e-fiat-sgpay.ts`(到账与轮询)· `e2e-fiat-recon-d05.ts`(T10a)· `e2e-recon-selfheal.ts` · `e2e-crypto-recon-circuit.ts` 改前 / 改后各跑一次，全绿。
- 调用方枚举(L-181):`sgpayQueryBalance` 的全部调用方(测试连接 · 本卡)· `recordBalanceSnapshot` / `balanceSnapshots` 的全部调用方 · 适配器接口改动波及的全部实现与调用方，行为不变或只多等闸。

### 证伪(至少 5 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 容差改成 0 → ① 的「+99.01 一致」红;
- 去掉边界合并(窗口 N 超了直接建单)→ ③ 红;
- 手续费未知时按 0 算 → ⑥ 红;
- 窗口按租户时区切 → ⑧ 红;
- 查余额不走间隔闸 → ⑨ 红;
- (去掉租户条件那类若做，先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;夹具删净并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/fiatChannelAdapter.ts` · `src/lib/fiatAdapters/`(余额实现)· `src/lib/fiatBalanceSpec.ts`(新，或并入 `fiatReconSpec.ts`)· `src/lib/fiatBalanceRecon.ts`(新)· `src/lib/sgpay.ts`(只把查余额接进闸)· `src/lib/reconEvidence.ts`(必要时加「按日取快照」读函数)· `src/lib/reconChannelCapability.ts` · `src/lib/reconRuleRegistry.ts` · `src/lib/reconExceptionSpec.ts`(只改第 48–49 行注释)· `prisma/schema.prisma`(只改 `snapshotDate` 一行注释)· `src/lib/scheduler.ts` · `src/lib/jobAreas.ts` · `src/lib/cronDegraded.ts` · `src/lib/cronDegradedOwner.ts` · `test/cronDegradedShape.test.ts` · `test/fiatReconSpecChannelNeutral.test.ts`(扫描面加新文件)· 新增单测 · `scripts/e2e-fiat-recon-d06.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/data-model.md` · docFacts 报出的定时任务总数所在文档 · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t10c/`

**不碰**:`src/lib/sgpayPoll.ts` · `src/lib/deposits.ts` · `src/lib/fiatAlerts.ts` · `src/lib/manualDeposit*.ts` · `src/lib/sgpayCallback.ts` · `src/lib/cryptoRecon*.ts` · `src/lib/chainEvidence*.ts` · `src/lib/custody.ts` · `src/lib/withdrawals.ts` · `src/lib/ledger*.ts` · `src/app/` 全部 · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/flows.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **工作区准备**:软链主树 `node_modules` 与 `.env`,确认 `node_modules/.bin/tsx` 存在;不跑 `npm ci`。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。**不调真实 SGPay**;不在任何地方打印密钥或请求头(含调试 console)。
- **桩按真实入参返回**(按商户号、按单号),不许不看入参一律返回成功 —— 判定结论读库。
- 动了共用函数(适配器接口、`sgpay.ts` 的闸、`reconEvidence.ts`)→ 回报列出全部调用方与各自行为是否变化。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;shell 是 zsh。金额一律 BigInt 最小单位;差错体系不写分录。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份);第一步先 `ls verify/t10c/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(PO 2026-09-27 试行,D-512)

交付前自查(逐条写结论：命令 + 输出，或「不适用 + 理由」,放进回报第 ② 段):
① 并发与重试：同一天两个进程同时跑，会不会写出两张快照、建出两张单?靠的是什么?
② 取数与轮转：调度停一天后，缺的那天会不会永远是「核不了」而不再重试?边界合并会不会让某个窗口永远等下去?
③ 测试是不是真测：桩按商户号返回;判定结论读库，不是测试自己算的。
④ 谁看得到：快照与差错单是否都带租户作用域;别的租户看不到。
⑤ 一份口径：窗口 / 容差 / 边界合并只在纯层一份;SGPay 字段只在适配器里出现。
⑥ 调用方全过：`sgpayQueryBalance`、适配器接口、`reconEvidence.ts` 读写函数的全部调用方都跑过了。
⑦ 物证齐：真的 `ls verify/t10c/` 并原样贴出;贴 `git show --stat HEAD` 证明没有 `.log` 入库。
