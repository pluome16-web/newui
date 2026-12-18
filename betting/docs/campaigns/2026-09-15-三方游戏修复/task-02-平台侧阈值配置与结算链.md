# T02 · 平台侧:资金阈值只许收紧 + 结算链可运维(盘点 #6 · #19 · #12 · #13 · #20)

> 战役「三方游戏修复」第 2 单(**C 档**:资金闸默认语义 · 取值纯层 + 接口 + 后台页 + 定时任务,跨 ≥3 层)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-245**(孤儿退款不加列、水位进 `SystemState`)· **D-246**(同批三单的三条规矩)· **D-249 ①**(租户阈值页面放「资金限额」页)· **D-250**(不另写 PRD,规格 = 盘点 §3.5 + §6 + 本单)。
> 盘点原件 `docs/inventory/audit-2026-09-15-三方游戏.md`:**开工先读 §2 的 #6 #12 #13 #19 #20 五行与 §3.5 对应方案。**
> **从 master 起分支**(`f712dea0` 或更新),在自己的 worktree 里干活。

## 1. 背景

三方钱包有三道资金闸,值由「平台默认 + 租户覆盖」决定:无锚入账(没有对应下注的入账)的单笔上限、单日上限,以及负余额保护阈值(余额低于它就挂资金保护态)。盘点查出:
- **租户能把平台的闸放宽,不只是收紧** —— 取值层是「租户有值就用租户的」,租户可以把上限调到 1e12 分,把负余额阈值调到 −1e12(等于关掉保护)。而**后台没有任何页面**能改租户覆盖,运营想收紧也没地方点。PO 定:**只许收紧(生效值取更严)+ 同批补租户页面**。
- 平台「供应商接入」面的数值字段**保存时不校验**:分成率填「15%」保存成功、页面却说「未配置」;阈值 / 悬单小时数写错静默回落默认。
- cryptogame 孤儿注自动退款**每轮取 200 笔、不排序**;输掉的注永远不会有派彩行指回它,于是「对方已知」的注每轮都被重新选中 —— 超过 200 笔后真孤儿永远排不进来,钱不退,页面恒绿。PO 定**现在就修**。
- 两家注单拉取**只拉昨天**,常驻进程停两天再恢复,中间的日子永久缺第二份账。
- cryptogame 月单拉取失败被 `catch {}` 吞掉;注单拉取丢弃「认不出玩家 / 格式坏」的注不进黄灯 —— 两类失败零信号。

## 2. 范围 + 明确不做

### A · #6 租户阈值只许收紧 + 租户页面
- 取值纯层 `effectiveProviderLimits`(`src/lib/providerLimitsSpec.ts`,取值段约 `:95-135`):**生效值 = 平台值与租户值取更严**。上限:平台有效值为「不限」(0)时租户值照用;否则取两者较小。负余额阈值(≤ 0):取两者**较大**(更接近 0 = 更早挂保护)。认不出的值仍按现有口径回落到更保守的一层。
- 租户配置接口 `src/app/api/admin/tenant/route.ts`(zod 约 `:296-306`):保存时算出该供应商的**平台有效值**,租户值比它宽 → 拒绝,错误文案说清「平台值是多少」(`DomainError`,不许 500)。取值层的「取更严」**仍然保留**:平台以后改严,已存的租户值自动失效。
- 页面:在「资金限额」页 `/admin/limits`(`src/app/admin/limits/`,`tenantOnly`,风控组)加一块「三方游戏资金闸」,每家**真的读这三个值的**供应商一组(读方开工 grep 定,只列真有消费方的);每个输入框旁显示「平台值 X,只能调严」;留空 = 用平台值。配置入口与执行代码同批交付 —— **不许出现「页面能改、取值层不读」**。
- 页面写法:读 `.claude/rules/admin-design.md`「配置页表单的回填时机」— `LimitsForm` 是**服务端直出 + `initialValues`** 的写法,新块照它,**别改成挂载后回填**;`addonAfter` / `addonBefore` 在 `test/adminAntdDeprecations.test.ts` 的 `ACCEPTED` 登记表管着,**不许新增使用**。

### B · #19 接入面数值字段保存时校验
- `saveProviderConfig`(`src/lib/providerConsole.ts:278`)现在只校验同步周期。补齐:分成率 · 无锚入账两个上限 · 负余额阈值 · 悬单小时数 —— **解析函数与取值层共用一份**(`providerLimitsSpec` 里的 USD 串解析、小时数解析;分成率解析的现有位置开工 grep),保存时解析不出来 → `DomainError`(人话:哪个字段、为什么、应该怎么填)。
- 守卫:取值层与保存校验用的是同一个解析函数(拆成两份 → 红)。

### C · #12 孤儿退款不再饿死(D-245)
- `src/lib/cryptogameRecon.ts` 孤儿扫描(`findMany … take: 200` 约 `:286-292`):候选**按 `createdAt` 升序**,从 `SystemState` 里的**处理水位**之后取;已判「对方已知」(有回指行 / `final-state` 回 `refundable=false`)与已退款的注推进水位;**查询失败的注进一个有上限的重试名单**(也存 `SystemState`,离开 48 小时窗口即剔除),下一轮先重试它们,名单满时计数并黄灯。
- 口径依据:对方契约 `refundable=false` 的注单(WON / PENDING / LOST / REFUND)**不会再变回 NOT_FOUND**(见该文件 `:305-316` 附近注释)—— 所以推过水位不会漏掉真孤儿。**这条若你核实下来不成立,停下来问**。
- 「终态查询失败」计数(`:316-318` 现在 `catch { continue }` 不计)进返回值,并在降级判据 `cryptogame-orphan-sweep`(`src/lib/cronDegraded.ts:561`)里接成黄灯。
- **不改 schema、不加列**(D-245)。

### D · #13 两家拉单按游标补拉 + 超期变黄
- cryptogame `ingestYesterday`(`src/lib/cryptogameOrders.ts:361`)、EliteHubz `ingestEhYesterday`(`src/lib/elitehubzOrders.ts:332`):改为按「上次**成功**拉到的日期」游标(存 `SystemState`)补拉,**一轮最多补 7 天**(与 cryptogame 日单回看 7 天同口径);两家各自的归日口径不变(cryptogame 按 UTC 日切窗、EliteHubz 按 GMT+0 自然日)。
- 超过 7 天补不回来的日子 → 黄灯,文案说清缺哪几天。EliteHubz「未核对」那档现在刻意不黄(`cronDegraded.ts:376-382` 附近注释)—— **只把「超期仍未核对」接成黄**,当天 / 近几天未核对照旧不黄(「正常的不许黄」)。
- 重跑同一天仍幂等(两家都靠唯一键 + `skipDuplicates`,不许改成 `create + catch P2002`)。

### E · #20 月单失败与拉单丢弃进黄灯
- `sweepSettlementPeriods`(`src/lib/cryptogameSettlement.ts:623`)的 `catch {}` → 计数进返回值;降级判据 `cryptogame-daily-statement`(`cronDegraded.ts:594-601` 附近)接成黄灯。
- `cryptogame-order-pull` 的降级判据(`cronDegraded.ts:318-333`)补上 `unknownPlayer` / `malformed` > 0 → 黄(字段定义处 `cryptogameOrders.ts:252-257` 自己写着「必须出现」)。
- ⚠️ **先量再接**:只读查本机 `betting` 库 `SystemState` 里 `cryptogame-order-pull` 最近几轮的结果 JSON,看 `unknownPlayer` 是不是常态非 0(对方一个运营商账号可能被多个环境共用,别环境的玩家注单会被当成「认不出」)。**常态非 0 → 停下来问**(接成黄会让这一行永远黄,整页没人看),把实测数字写进回报。

### 明确不做
- 不改 `src/integrations/*/wallet.ts`、回调路由、`src/lib/ehRefundSpec.ts`、`src/lib/serviceHealth.ts`、`src/lib/providerUnsupported*`(T01);不改启动页、账户页、`src/integrations/elitehubz/client.ts`、`src/lib/launchFailureSpec.ts`(T03)。
- **不改 `prisma/schema.prisma`,本单不新增模型、不加列**。
- 不做 #27 规模落点(先量再定)、#18 注单键不含玩家(等对方口径)。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/product-architecture.md` / `docs/integrations.md` / `docs/features.gen.py`(T05,要点写回报第 ④ 段)、`docs/flows.md`(本批 T01 在写,孤儿退款流程变化的要点写回报第 ④ 段)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/providerLimitsSpec.ts` 取更严 + 单测(三个值 × 租户比平台严 / 宽 / 平台不限 / 认不出 四档)|
| 2 | 租户配置接口保存时拒宽 |
| 3 | `/admin/limits` 新增「三方游戏资金闸」一块 |
| 4 | `src/lib/providerConsole.ts` 保存校验(与取值层共用解析)|
| 5 | `src/lib/cryptogameRecon.ts` 水位 + 重试名单 + 失败计数 |
| 6 | 两家拉单游标补拉 |
| 7 | `src/lib/cronDegraded.ts` 三条判据(孤儿失败 · 超期未核对 / 未拉到 · 月单失败 + 拉单丢弃)+ 「正常的不许黄」反向断言 |
| 8 | 行为用例:新 `scripts/e2e-*.ts`(只连 `betting_test`,自建夹具租户、跑完删)|
| 9 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t02/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git)|
| 10 | 实机记录 `verify/t02/实机记录.md` · 恒定量清单 `verify/t02/恒定量.md` |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅(不归你)| `docs/flows.md` 本批归 T01;孤儿退款水位与补拉的要点写回报第 ④ 段,T05 回写 |
| 新增模块 / 新文件落点 | ✅ | `docs/modules.md`(AUTO 块跑 `npm run docs:sync`;合并冲突只在 AUTO 块时指挥官重跑,D-252)|
| 新增功能 / 阶段推进 | ❌(不归你)| `product-architecture.md` 由 T05 回写 |
| 已实现功能 → 功能清单 | ❌(不归你)| T05 |
| 「加功能要动哪几层」 | ❌ | 约定没变 |
| 充值/提现/账本/隔离逻辑 → rule | ❌ | 不改账本口径 |
| 新增 / 改后台页面 | ✅ | 实机见 §4 L |
| 玩家侧口径 → 知识库 | ❌ | 玩家不可见 |
| 新 npm 脚本 / 运维动作 / env | ✅(条件)| 若补拉需要人在某种情况下手动触发,写进 `docs/handover-deployment.md`;否则不动,回报写明查过 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `f712dea0`,2026-09-15,指挥官逐条核过)

```
① #6 取值层:租户有值就直接用,不与平台比
$ grep -n "const maxTx = tenMaxTx\|const maxDay = tenMaxDay\|const threshold = tenThreshold" src/lib/providerLimitsSpec.ts
(输出三行,形如)
  const maxTx = tenMaxTx !== null && tenMaxTx > 0n ? tenMaxTx
  const maxDay = tenMaxDay !== null && tenMaxDay > 0n ? tenMaxDay
  const threshold = tenThreshold !== null && tenThreshold <= 0n ? tenThreshold
$ grep -n "unanchoredMaxPerTxCents: z.number\|negativeBalanceThresholdCents: z.number" src/app/api/admin/tenant/route.ts
          unanchoredMaxPerTxCents: z.number().int().min(1).max(1_000_000_000_000).nullable(),
          negativeBalanceThresholdCents: z.number().int().min(-1_000_000_000_000).max(0).nullable(),
$ head -30 src/app/admin/limits/page.tsx | grep -n "资金限额\|tenantOnly\|越线即拒绝"
  const op = await pageGuard('settings.manage', { tenantOnly: true });
        title="资金限额"
        desc="越线即拒绝的资金闸:玩家侧的投注与派彩上限、运营侧的调额与补记上限。报警线在「风控规则」页。"
$ grep -rln "providerLimits" src
src/app/api/admin/tenant/route.ts
src/integrations/elitehubz/wallet.ts
src/lib/providerLimitsSpec.ts
src/lib/providerIntegrationSpec.ts
src/lib/providerLimits.ts
src/lib/deposits.ts
src/lib/pendingRounds.ts
src/lib/adminRoundList.ts
src/lib/lottery.ts

② #19 保存只校验同步周期
$ sed -n 283,289p src/lib/providerConsole.ts
  // 「fail-closed 的前置配置要在运营按下那个让它生效的按钮时校验,…」
  if (Object.prototype.hasOwnProperty.call(patch.set, SYNC_INTERVAL_FIELD)) {
    const err = validateSyncInterval(patch.set[SYNC_INTERVAL_FIELD]);
    if (err) throw new DomainError(err);
  }

③ #12 孤儿扫描:不排序、200、失败不计
$ grep -n "take: 200\|orderBy\|catch {\|continue; // 查不到结论" src/lib/cryptogameRecon.ts
(take: 200 在 findMany 里,无 orderBy;`} catch {` 后紧跟 `continue; // 查不到结论(网络/异常)= 不退,等下一轮`)
$ awk '/^model SystemState /,/^}/' prisma/schema.prisma
model SystemState {
  key       String   @id
  value     String
  updatedAt DateTime @updatedAt
}
$ grep -n "'cryptogame-orphan-sweep'" src/lib/cronDegraded.ts src/lib/scheduler.ts
src/lib/cronDegraded.ts:561:  'cryptogame-orphan-sweep': (s) => {
src/lib/scheduler.ts:407:    key: 'cryptogame-orphan-sweep',

④ #13 只拉昨天
$ sed -n 361,365p src/lib/cryptogameOrders.ts
export async function ingestYesterday(now = new Date()): Promise<OrderIngestSummary> {
  const today = dayOf(now);
  const from = today.getTime() - 86_400_000;
  return ingestOrders(from, today.getTime());
}
$ sed -n 332,335p src/lib/elitehubzOrders.ts
export async function ingestEhYesterday(now = new Date()): Promise<EhOrderIngestSummary> {
  const day = ehDateKeyUtc(new Date(now.getTime() - 86_400_000));
  return ingestEhOrders(day, day);
}

⑤ #20 月单失败吞掉;拉单丢弃不进黄灯
$ sed -n 627,633p src/lib/cryptogameSettlement.ts
  for (const p of periods) {
    try {
      if (await pullMonthlySettlement(p)) pulled++;
    } catch {
      // 单个月失败不影响另一个月,也不打断日单结果;下轮补
    }
  }
$ grep -n "periodsPulled = await sweepSettlementPeriods" src/lib/cryptogameSettlement.ts
656:  res.periodsPulled = await sweepSettlementPeriods(now);
$ grep -n "unknownPlayer: number;\|静默丢弃是最坏形态" src/lib/cryptogameOrders.ts
  /** 认不出玩家、被丢弃的条数。**必须出现在 summary 里** —— 静默丢弃是最坏形态 */
  unknownPlayer: number;
$ grep -n "'cryptogame-order-pull': (s)\|'cryptogame-daily-statement': (s)" src/lib/cronDegraded.ts
323:  'cryptogame-order-pull': (s) => {
594:  'cryptogame-daily-statement': (s) => {
```

## 4. 完成判据

### 行为(新 E2E / 单测逐条一个编号)
- [ ] 取值:平台上限 $500、租户填 $300 → 生效 $300;租户填 $800 → 生效 $500;平台 0(不限)、租户 $300 → 生效 $300;负余额阈值平台 −$100、租户 −$50 → 生效 −$50,租户 −$200 → 生效 −$100。
- [ ] 接口:租户提交比平台宽的值 → 400 级人话拒绝、文案含平台值、库里不落;比平台严 → 保存成功、刷新后页面显示同值、EliteHubz 钱包读到的生效值变了(**配置面与执行代码接上的证据**)。
- [ ] 接入面:分成率填 `15%` / 阈值填 `abc` / 悬单小时数填 `-3` → 保存被拒并点名字段;填合法值 → 保存成功、页面不再说「未配置」。
- [ ] 孤儿:夹具 250 笔「对方已知」的注 + 1 笔真孤儿(`final-state` 用夹具桩返回)→ **一轮或两轮内**真孤儿被退款;水位推进;再跑一轮不重复退款。查询失败的注进重试名单、计数 +1、降级判据返回黄灯文案;下一轮查询成功后出名单。
- [ ] 补拉:游标停在 5 天前 → 一轮补齐 5 天、游标推到昨天;停在 10 天前 → 补 7 天、剩下的日子黄灯并列出日期;重复跑同一天不长第二行。
- [ ] 黄灯:月单拉取失败 → `cryptogame-daily-statement` 黄;`unknownPlayer` > 0 → `cryptogame-order-pull` 黄(以 §2 E 先量的结论为前提)。
- [ ] **正常的不许黄**:水位推进正常、补拉无缺口、月单成功、丢弃为 0 时,三条判据都返回 `null`(反向断言逐条各一条)。
- [ ] 隔离:租户页面与接口只读写本租户 `Tenant.config`(经 `updateTenantConfig` 锁内读写,见 `.claude/rules/money-and-ledger.md`「`Tenant.config` 只有一个写入口」);孤儿扫描是跨租户任务,若新增查询,登记进 `src/lib/crossTenantSweeps.ts` 并写理由。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 7 份)
- [ ] 取更严:把取值改回「租户有值就用」→ 红;构造「租户比平台宽」的 fixture → 断言生效值 = 平台值。
- [ ] 保存拒宽:删掉接口里的平台值比较 → 红。
- [ ] 解析单源:保存校验改成自己写一个正则 → 红。
- [ ] 孤儿:去掉 `orderBy` → 红;去掉水位推进 → 250+1 用例红。
- [ ] 补拉:游标改回只拉昨天 → 红。
- [ ] 三条降级判据:逐条拆掉 → 各自红;把「当天未核对」也接成黄 → 反向断言红。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### C 档
- [ ] 动手前按 `.claude/rules/change-discipline.md` 列恒定量(至少:时钟 = 此刻〔游标跨日界 / 月界〕· 故障 = 无 · 规模 = 极小〔重试名单上限〕· 历史 = 空〔已存的放宽值怎么处理〕),逐条判,落 `verify/t02/恒定量.md`。
- [ ] **存量**:本机 `betting` 只读查一次各租户 `Tenant.config.providerLimits` 有没有已存的放宽值,数字写进回报(取值层取更严后它们自动失效,无需迁移;有的话页面上要能看出「已存值比平台宽、未生效」)。
- [ ] 合入清单六条逐条过,结论写进回报第 ① 段。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`;新 E2E 单跑 → `EXIT=0`。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md`「后台页面的实机验收(测试实例 + 程序化会话)」起连 `betting_test` 的实例(`next dev`),`实机记录.md` 写:
- 租户后台「资金限额」页新块:1350 与 1920 两种宽度截图或 DOM 证据;**列宽**(本块若是表格给各列实测宽度,是表单则写明「表单,无列」并给输入框实测宽度)· 有无**横滚**(`scroll.x` / 页面横向滚动条)· 表单项**行高**与原有几块是否一致;
- 保存一个比平台宽的值 → 页面上的拒绝提示原文;保存一个严的值 → 刷新后仍在;
- 平台「供应商接入」页填 `15%` 保存 → 拒绝提示原文;
- 平台服务状况页三条黄灯各一份证据(夹具造出来的);
- 控制台零报错(属性类水合告警只在 `next dev` 下打印);
- 实例是你这个分支起的:端口、`NEXT_DIST_DIR`、提交哈希;关实例后 `git diff tsconfig.json` 为空。
- 实机注意:平台超管走 `admin.localhost:<端口>`、租户走 `localhost:<端口>` 的前提是起实例时没把 `PLATFORM_ADMIN_HOST` 置空;按 operations.md 那节的做法来,置空后两边都走同一个 host。

## 5. 文件触碰面

```
src/lib/providerLimitsSpec.ts · src/lib/providerLimits.ts(如需)
src/app/api/admin/tenant/route.ts
src/app/admin/limits/                                  (新增「三方游戏资金闸」一块)
src/lib/providerConsole.ts
src/lib/cryptogameRecon.ts
src/lib/cryptogameOrders.ts · src/lib/elitehubzOrders.ts
src/lib/cryptogameSettlement.ts
src/lib/cronDegraded.ts
src/lib/crossTenantSweeps.ts(如新增跨租户查询)
test/(新守卫文件)· test/providerLimitsSpec.test.ts
scripts/(新 e2e 脚本)· scripts/test-rewards.mjs(只加一行登记,**紧跟在 `['系统账户快照 E2E', …]`(master 上 `:285`)之后** —— 同批 T01 登记在 `:244` 之后,分开是为了合并不冲突,D-252)
docs/modules.md · docs/handover-deployment.md(条件)
docs/campaigns/2026-09-15-三方游戏修复/verify/t02/
```
**不碰** `src/integrations/` 下全部文件 · `src/app/api/integrations/` · `src/lib/ehRefundSpec.ts` · `src/lib/serviceHealth.ts` · `src/lib/providerUnsupported*`(T01)· `src/app/games/` · `src/app/(member)/` · `src/lib/launchFailureSpec.ts`(T03)· `prisma/` · `docs/flows.md` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/features.gen.py`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里(纪律 ②ᶠ)。
- **D-246 同批三条**:① 不许改同批 T01 / T03 的代码文件(见 §5「不碰」);② 新守卫一律写新测试文件;③ 必须改下面这些**共读测试文件**时先停下报指挥官:`concurrencyGuard` · `cryptogameContract` · `ehUnanchoredCredit` · `elitehubz` · `elitehubzIpWatch` · `providerBatch20260807` · `providerOnboarding` · `providerReconcile` · `providerSourceSwap` · `roundNoLookup` · `roundNoWiring` · `roundReversal` · `scaleGuard` · `singleSiteRegistry` · `vipXpCoef` · `wagerReversal` · `bareThrowBaseline` · `ehDemoChannel`(均在 `test/` 下,`.test.ts`)。
- **资金 / 真金**:读 `.claude/rules/money-and-ledger.md` 与 `src/lib/CLAUDE.md`;阈值金额一律 BigInt 分;`Tenant.config` 只经 `updateTenantConfig` 锁内读写;业务拒绝抛 `DomainError` 子类。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;租户接口的租户来源只信会话。
- **后台页**:动手前读 `.claude/rules/admin-design.md`(「配置页表单的回填时机」「console 噪音:已弃用的 antd prop」「点不动的按钮必须说得出为什么」三节)。
- **C 档**:动手前过一遍 `.claude/rules/change-discipline.md`;**改了写入点,先列消费方**(`providerLimits` 有 9 个读方,见取证 ①)。
- 造数据与实机只连 `betting_test`;本机 `betting` 只许读(§2 E、§4 存量两处只读查询)。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。

### 提交
```
T02 平台侧:三方资金阈值只许收紧 + 资金限额页 · 接入面保存校验 · 孤儿退款水位 · 拉单补拉 · 月单与丢弃黄灯(盘点 #6 #19 #12 #13 #20)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;实机记录三维齐。
- 本单并入**收口关卡**(plan §5);若它是第一个合入的可见单,合入后 PO 五分钟实机(资金限额页 · 接入面保存 · 服务状况页黄灯)。
- 收口前 PO 实机走 plan §4 第 7、8 条。
- **回报固定五段**:① 做了什么(文件级;合入清单六条结论)② 物证(`EXIT=`;证伪摘要;实机记录;恒定量;§2 E 先量数字;§4 存量数字)③ 停下来的问题(没有写「无」)④ 未做的与原因(含给 T05 的回写要点)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(C)与理由。
