# 盘点 · 平台↔租户↔游戏方商业模式的实现现状(2026-08-07)

> 触发:用户澄清商业模式 —— **平台与游戏方签约,租户不签;平台分发游戏给租户;
> 游戏方只知道平台、向平台收费;平台再向租户收钱。**
>
> **这是一次性快照,不是状态追踪器。** 2026-08-07 复核勘误 —— 本文中两条已在同日修复:
> §4.3「自建模式出站方向未封」(目录/启动/两个回调四处已共用 `deploymentMode.ts` 单源判定)、
> §5.2 缺口 A「分租户分摊快照写了没人读」(已加读取方,签核后读快照并返回冻结标志)。
> 最新一次全量盘点见 `docs/inventory/product-status.html`。
> 方法:五条线并行扒真实代码(不凭文档措辞),关键结论逐条回到源码交叉验证。
> 状态标记:✅ 已做 · 🟡 半成品 · ⚠️ 桩/有风险 · ❌ 没做 · 🅿️ 已决定不做

---

## 0. 一句话结论

商业链条 **签约 → 分发 → 玩家玩 → 游戏方收平台的钱 → 平台收租户的钱** 共五环。
**前四环成立**(第三、四环做得超出常规:第二信源独立复算、宁可不给数也不给假数);
**第五环完全不存在** —— 平台垫付给游戏方的钱,没有任何机制变成对租户的应收。

另有 **3 处会让钱算错或算不清的硬缺口**,以及 **1 处商业前提被技术细节破坏**(游戏方能数出平台下有几个品牌)。

---

## 1. 逐环状态

| 环 | 结论 | 关键缺口 |
|---|---|---|
| ① 平台签约、租户不签 | ✅ 严格成立 | 无 |
| ② 对游戏方只暴露平台 | 🟡 载荷成立,传输层泄漏 | iframe Referer 带租户域名;PP 回传 username |
| ③ 分发给租户 | 🟡 中心托管完整,自建模式半开 | 转发网关不存在;目录无生产建行路径 |
| ④ 游戏方向平台收费 | 🟡 算得扎实,管得几乎没有 | 快照白写、冻结校验漏费率、无人看信号 |
| ⑤ **平台向租户收钱** | ❌ **完全不存在** | 零表、零字段、零 UI、零任务 |

---

## 2. ①平台签约、租户不签 — ✅ 严格成立

| 功能点 | 状态 | 证据 |
|---|---|---|
| 凭据平台级一份 | ✅ | `src/integrations/cryptogame/signing.ts:32-35`、`src/integrations/pragmaticPlay.ts:32-34`,全部 `process.env`,无租户入参 |
| schema 无租户级凭据字段 | ✅ | `prisma/schema.prisma` 无 operatorId/secretKey/secureLogin 的租户列 |
| 入站验签只认请求头 operatorId,body 里的删掉防越权 | ✅ | `src/app/api/integrations/cryptogame/wallet/[action]/route.ts:61-62` |
| 单一回调地址,不走租户 Host | ✅ | 同上 `:8-9`;PP 同理 `pp/wallet/[action]/route.ts:37-38` |
| 无任何按租户去调游戏方接口 | ✅ | 出站调用点穷举(`client.ts:20-27`、结算/对账/健康各处)无一以租户为维度;对照 `chainWatcher.ts:153-166` 是按租户循环的,反证此处是刻意平台级 |

---

## 3. ②对游戏方只暴露平台 — 🟡 载荷成立,两处泄漏

| 功能点 | 状态 | 证据 / 后果 |
|---|---|---|
| cryptogame 启动只发随机 token,不带身份 | ✅ | `src/integrations/cryptogame/client.ts:50-57`;token = 24 字节随机 hex(`src/lib/providerGames.ts:216`) |
| cryptogame 回传 playerId = 全局唯一 cuid | ✅ | `src/integrations/cryptogame/wallet.ts:155`,无租户成分 |
| 出站字段(货币/语言/端/回调址)无租户信息 | ✅ | 货币走平台 env;语言写死 `'zh'`(`games/launch/[code]/page.tsx:56`) |
| 对账/订单出站载荷无租户参数 | ✅ | 穷举 6 处出站 body,均只含日期/期间/游标 |
| **PP 回传的玩家标识是 username** | ⚠️ | `src/app/api/integrations/pp/wallet/[action]/route.ts:52` `userId: r.identity.username`;而 username 只在租户内唯一(`schema:197 @@unique([tenantId, username])`)。**两个品牌各有一个 `player001`,在 PP 眼里是同一个人** —— 不泄露租户名,但会把跨租户的两个真人并成一个。资金不受影响(入账走 token→tenantId)。修法:换成 `r.identity.userId`(已备好,`pp/wallet.ts:97`) |
| **游戏 iframe 没有 referrerPolicy** | ⚠️ | `src/app/games/launch/[code]/page.tsx:92-97`。租户各有独立品牌域名(`src/lib/tenant.ts:10-18`),游戏方服务器从 Referer 就能看到 `https://<租户域名>/games/launch/...`,**仅凭这一项就能数出平台下有几个品牌、各占多少流量**。与「只知道平台」的商业前提直接冲突。修法:加 `referrerPolicy="no-referrer"`(一行);父窗口 origin 要彻底遮蔽需中间跳转页 |

**隔离红线对照**(`.claude/rules/multi-tenant-isolation.md`):token 与用户租户一致性断言 ✅(`pp/wallet.ts:68`、`cryptogame/wallet.ts:151`)· 资金查询双作用域 ✅ · tenantId 不取自载荷 ✅ · 后台平台判定用 isPlatform ✅。
**一处偏离**:`src/lib/risk.ts:267-271` 投注频次三条计数只按 userId、未带 tenantId(结果值不受影响,userId 全局唯一;但属规则点名形态且少索引前缀)。

**两处次级观察**:`cgWin` 的原注引用未校验归属(`wallet.ts:255-264`,对比 `cgRollback:345` 有校验)——资金隔离不破,但会存下指向他人注单的脏引用;`resolvePlayer` 不校验 role(`wallet.ts:108-115`),协议本身不带 token,属协议性风险。

---

## 4. ③分发给租户 — 🟡 中心托管完整,自建模式半开

### 4.1 四层分发链 — ✅ 做得好

| 层 | 字段 | 谁控制 | 证据 |
|---|---|---|---|
| ① 对方是否开放 | `ProviderGame.upstreamEnabled` | 游戏方(同步) | `src/lib/cryptogameHealth.ts:192-196` |
| ② 平台全局启停 | `ProviderGame.enabled` | 平台(**无 UI**) | `src/lib/providerGames.ts:119` |
| ③ 授权给某租户 | `TenantGame.allowed` | 平台后台 | `src/app/api/admin/tenants/[id]/games/route.ts:25-49` |
| ④ 租户上架 | `TenantGame.published` | 租户后台 | `src/app/api/admin/games/route.ts:22-47` |

跨层越权保护 ✅:租户不能上架未授权游戏(`api/admin/games/route.ts:34` 403 + 前端 disable `GamesClient.tsx:447`);权限键分离(`permissions.ts:107` vs `:133`)。

### 4.2 缺口清单

| 功能点 | 状态 | 证据 / 后果 |
|---|---|---|
| 平台授权/取消授权入口 | ✅ | `TenantDetailClient.tsx:122` → `TenantGamesPanel.tsx:48-89`,带审计 |
| 租户上架/归类/私有分类/卡片图 | ✅ | `GamesClient.tsx:319-336,413-434,465,398-410` |
| **平台全局停用一款三方** | ❌ | 全仓无 `providerGame.update({enabled})`,只能改库 |
| **批量/按分类/按厂商授权** | ❌ | API 只收单个 gameCode;新租户要逐款点 20+ 次 |
| **按游戏设限额** | ❌ | 只有租户全局两项(`src/lib/gameLimits.ts:7-10`);无法「三方上限 $500、自研 $5000」 |
| 目录同步(状态/名称/封面) | ✅ | `cryptogameHealth.ts:156-234`,10 分钟一轮,只写 `upstreamEnabled` 不碰 `enabled`,空清单不信 |
| **新游戏引入通道** | ⚠️ | 只告警不落地(`cryptogameHealth.ts:220-229`),告警旁无「引入」按钮 |
| **cryptogame 目录的生产建行路径** | ❌ | `syncCryptoGameCatalog` 唯一调用者是 `scripts/e2e-cryptogame.ts:109`;`prisma/seed.ts:89` 只建 8 款 PP。**生产库现有 12 行是当初手跑脚本留下的;重装一套环境目录就是空的,且不报错** |
| `/recon/changes` 主信源 | ❌ 从未实现 | `scheduler.ts:252` / `cryptogameHealth.ts:152` 注释称它是主信源,全仓从未调用。轮询是唯一信源,下架最坏延迟 10 分钟 |
| 对方下架的处理 | ✅ | 目录层 + 启动层两道闸(`providerGames.ts:119`、`launch.ts:12-14`) |
| 取消授权不清 published | ⚠️ | `api/admin/tenants/[id]/games/route.ts:37-40` 只写 allowed;重新授权 → 对玩家**立刻恢复可见**,租户零通知。此行为无任何注释 |

### 4.3 自建模式 — ❌ 转发网关不存在,且大厅/启动未封

- **转发网关不存在**:`src/app/api/central/` 6 个路由全是上报/授权中心;全仓无 forward/proxy/relay 逻辑。PRD 三处均写「后置」,文档在这一点上是诚实的(`prd/2026-07-25-cryptogame-integration.md:16-17,30`;`deployment-modes.md:147`)。
- **入站已封**:两个钱包回调在 instance 模式 404(`pp/wallet/[action]/route.ts:36-41`、`cryptogame/.../route.ts:31-36`);mock RGS 关闭(`pragmaticPlay.ts:27`)。
- **出站未封**:`providerGames.ts` / `games.ts` / `launch.ts` / `games/launch/[code]/page.tsx` **全无 instance 判定**。后果链:三方游戏照常进目录 → 进大厅 → 玩家点进去 → 最后才「游戏启动失败」。
- `deployment-modes.md:138` 把 A2 标 ✅ —— 那个 ✅ 只覆盖入站三处。
- **无守卫钉住「新供应商必须加这道闸」**,而 `cryptogame/.../route.ts:31-32` 的注释专门叮嘱了这一条。

---

## 5. ④游戏方向平台收费 — 🟡 算得扎实,管得几乎没有

### 5.1 做得好的部分 ✅

日单拉取+存档+幂等(`cryptogameSettlement.ts:409-523`)· 我方每轮重算防绿灯骗人(`:424-439`)· 冻结违约判定 + 原档不覆盖 + 冲突留证(`:477-498`)· 四态差异标记 · 月度状态机单向 + 两道签核前置闸(`:1159-1184`)· PAID 必填凭证号 · 每次标记写审计(`route.ts:70-82`)· 差异看得见(总额差红字、总额相等但逐笔不符不给绿灯)· 分租户成本分摊(2026-08-06 交付)。

### 5.2 硬缺口(会让钱算错或算不清)

| # | 缺口 | 状态 | 证据 |
|---|---|---|---|
| 🔴 A | **分租户分摊快照写了没人读** | ❌ | `tenantAllocSnapshot` 全仓唯一出现是写入点 `cryptogameSettlement.ts:1190`。页面下钻与 CSV 导出都走实时 `tenantAllocForPeriod`(`api/.../provider-settlement/route.ts:23,33`)。而 schema 注释 `:668-671` 明写「标记 CONFIRMED 时同事务写入,**此后页面读它、不再实时重算**」——**签过字的数仍会自己变,冻结凭据白写**。这是 2026-08-06 本轮引入的,属「假配置面」形态(有写入、有字段、无消费方) |
| 🔴 B | **冻结恒定性校验漏掉费率** | ❌ | `:477-483` 只比 4 个金额字段;`revShareBp`/`frozen`/`generatedAt`/`statementId` 变了都算合规。对方在已冻结的过去日把费率 0.15 改成 0.18 而金额不变 → 判定不违约 → `:518` 静默覆盖我方存档费率,差异标志仍是 CLEAN |
| 🔴 C | **费率无我方侧事实源** | ❌ | 全仓唯一 `revShareBp` 来自对方日单(`:470`);无 `ProviderContract` 类模型;改数据库也没用(7 天窗内会被覆盖回去)。合同约定的费率在系统里没有第二信源可校 |
| D | 超出 7 天窗的 UNCHECKED 日永久失联 | ❌ | `:877` 固定回看 7 天且无手动重拉 → 对方挂 8 天,那些日子永远 UNCHECKED,月度复算永久返 null,**该月永远不能签核** |
| E | UNRESOLVABLE 只落标志,无处置面 | ❌ | 模型无 note/resolvedBy/resolvedAt;UI 只有一句「请把两版数字发给对方核实」 |
| F | UNRESOLVABLE 会自己消失 | ❌ | 对方改回去 → 下轮重算 → 红旗变绿,`raw.conflicts` 全仓无消费方,曾经违约过只有翻库 JSON 才知道 |
| G | 打款记录面残缺 | ❌ | 无 `paidBy`、无实付金额字段;`confirmedAt`/`paidAt` 存了但客户端未声明未渲染(`ProviderSettlementClient.tsx:37-49,175-250`)。汇款手续费/少付/多付无处可记 |
| H | voucherRef 一格两用 | 🟡 | `:1189` CONFIRMED 填的备注会被 PAID 的凭证号覆盖 |
| I | 无账期提醒且信号无角标 | ❌ | 无「该确认没确认」「该付没付」;所有信号只在结算页顶部,菜单项无角标(对比审批待办有 —— `AdminShell.tsx:118` 注释自己写着「没有角标的待办列表等于没有待办」) |
| J | 争议处置全无 | 🅿️→⚠️ | 无申诉/挂账/部分确认。**2026-07-27 决定「归商务合同」**(`prd/2026-07-27-cryptogame-settlement.md:30`),但那时还没有我方独立复算层。现在系统每小时算出「对方多收了 X 美元」的红字,而运营能做的唯一动作是照对方的数标已付款 —— **该决定的前提已变形,建议复议** |
| K | 三方成本不进账本,且无完整利润视图 | ❌ | 成本侧零资金动作(刻意,`:22`);毛利桥不含它(`platformReports.ts:219`),UI 已主动免责。但**没有任何地方能看到「毛利 − 三方成本」**,且两边口径不同(UTC+8 自然月 vs UTC 滚动窗),手工减也减不准 |
| L | 逐笔对账成品但没接线 | 🅿️ | `reconcileTransactions` 实现完整有守卫,但生产零调用点(只有 CLI 与 E2E);PRD 承诺的「差异日下钻」「归日分歧单列」未做。用户已顺延 |

---

## 6. ⑤平台向租户收钱 — ❌ 完全不存在

| 功能点 | 状态 | 证据 |
|---|---|---|
| 账单/计费/应收数据模型 | ❌ | 100+ 张表零命中 Invoice/Billing/TenantCharge/Fee/Receivable 语义 |
| `Tenant` 上的费率字段 | ❌ | `schema:18-40` 只有 slug/name/status/defaultCurrency/config |
| 费率/月费/保底配置入口 | ❌ | `TenantConfigPanel.tsx:156-165` 只有四个字段;全仓无 `ggrShareBp`/`monthlyFee`/`minGuarantee` |
| 月度可结算 GGR | 🟡 只有分子 | `platformReports.ts:249-299`,返回只有 GGR,无费率无应收无状态;**每次实时重算,上个月的数今天还会变** |
| 账单状态机/账期/逾期/催收 | ❌ | 无表即无状态机;`scheduler.ts` 57 个 job 无一计费相关(数字随代码走 —— `docFacts` 扫本文件,结论未变) |
| 欠费后处置 | ❌ | `TenantStatus` 只有 ACTIVE/SUSPENDED,停用是纯人工按钮,与欠费无关联 |
| 三方成本流向应收 | ❌(刻意) | `tenantAllocSnapshot` 只停在内部核算;UI 写死「这是成本不是收费」 |
| 租户可见自己要付多少 | ❌(刻意) | 租户侧 8 个报表视图无账单;三道闸挡着 |
| 租户详情页「计费」卡片 | ⚠️ 诚实的桩 | `TenantDetailClient.tsx:128-133` 明写「尚未开发」,不留假控件 |
| **PRD** | ✅ 已写完待审 | `docs/prd/2026-07-30-tenant-billing.md`,商务口径用户 2026-07-30 已拍板:`应收 = 月费 + max(GGR分成, 保底)`,GGR 为负按 0、不跨月结转、逾期只告警不停服 |

**关键约束(PRD §0,至今未兑现)**:计费不许重写 SQL,要抽出「单租户单月 GGR」共用函数,报表与账单永远同一把尺子。目前那份 SQL 仍内嵌在报表函数里 —— 一旦计费另写一份,两处永远对不上。

---

## 7. 文档与代码不一致

| # | 文档/注释说 | 代码实际 | severity |
|---|---|---|---|
| 1 | schema `:668-671` + `product-architecture.md:62`:分摊快照「标 CONFIRMED 后页面读它、不再实时重算」 | 快照零读取方,页面实时重算 | 🔴 |
| 2 | `cryptogameSettlement.ts:406-407`:冻结恒定性 = 同版本内容必须一致 | 「内容」只含 4 个金额字段 | 🔴 |
| 3 | `scheduler.ts:252` / `cryptogameHealth.ts:152`:上下架主信源是 `/recon/changes` | 该端点全仓从未调用 | 🟡 |
| 4 | `TenantGamesPanel.tsx:106`:「先在『游戏目录』页接入游戏」 | 该页无任何接入功能 | 🟡 |
| 5 | `deployment-modes.md:138`:A2 三方禁用 ✅ | 只封入站回调,出站大厅/启动一处未封 | 🟡 |
| 6 | `product-architecture.md:263-264`:对账服务含「分租户 GGR 拆账」 | `tenantSplit` 已于 2026-08-06 删除 | 🟡 |
| 7 | `backlog.md:68`:平台计费模块标 🟡 | 代码是 ❌(零表零字段零 UI) | 🟡 |
| 8 | `prd/2026-07-28-...:165-170`:逐笔差异清单挂在该日报表下 | 未实现,UI 让人敲 CLI;旧 PRD 未回填顺延状态 | 🟡 |
| 9 | `CentralLicense.plan` 有后台输入框 + 写入路径 | 全仓零读取方,填什么都不改变行为(反向假配置面) | 🟡 |
| 10 | `scripts/cryptogame-recon.ts:1-4` 文件头称输出分租户拆账 | 已退役,运行时打印空表头 | 🟢 |

---

## 8. 多供应商扩展性(战略卖点「租户侧不用改」)

- **「租户侧不用改」是真的** ✅:玩家端厂商厅由上架数据聚合、组件里无厂商字面量(守卫钉住);租户后台按 kind 判不认厂商。
- **「新增供应商很轻」不成立**:
  - 只要玩家能玩:新写 ~700 行 + 改 13 处硬编码,**3–5 人日**
  - 要能和供应商结账:再镜像 ~2100 行(结算/对账/健康/注单全是逐字写死 cryptogame 的),后台报表页无供应商维度,**再加 3–4 周**
- **两处资损级硬编码**(已自查证实):`src/lib/promoSubscribers.ts:15` 锚前缀 `provider === 'cryptogame' ? 'cg' : 'pp'`;`:104` 整局重聚合只对 cryptogame 生效 —— **第三家若也是 1 注 N 派彩,推广返佣按首个快照计提会超额发钱,且零报错**
- **数据模型已多供应商就绪** ✅(全部以 provider 为复合键第一列),两处隐含假设:`refundsTxRef` 唯一约束是 PP 语义、`roundSettleTime` 仅 cryptogame 下发而整个结算层归日依赖它
- 两道资金红线的守卫按**手写文件数组**扫描(`test/walletGuards.test.ts:20` 只扫 PP、`test/betLimits.test.ts:36`),第三家钱包一落地,撞号归属与限额对它完全是瞎的

---

## 9. 三条主线

**主线一 · 把第五环建起来(平台向租户收钱)**
这是商业模式能不能成立的必要环节,也是唯一一个**纯内部、无外部依赖、PRD 已写完待审、一行代码没动**的模块。做的时候必须兑现 PRD §0 那条约束:抽出共用的「单租户单月 GGR」函数,别让报表和账单各算一遍。

**主线二 · 把第四环的账管起来(而不只是算出来)**
成本侧的计算做得比常规扎实,但人拿这个数能做的事只有一个状态按钮。按代价÷风险排:
① 快照加读取方(A,快照已在写,只差一个分支)· ② 冻结校验加费率等 4 个字段(B)· ③ 打款时间/人/实付金额补上(G)· ④ 菜单角标(I,否则所有信号等于没有)· ⑤ 手动重拉某日(D,否则对方挂超 7 天的月份永久锁死)。
另需复议 J:「争议归商务合同」这个决定是在独立复算层建成之前做的,前提已变。

**主线三 · 补上两处会被外部看见的破绽**
iframe 的 Referer 让游戏方能数出平台下有几个品牌,PP 把跨租户同名玩家并成一个人 —— 这两条都直接违反「游戏方只知道平台」这个商业前提,而修法各只有一行。自建模式的出站链路(大厅/启动不判模式)在卖出第一个自建客户前必须封上。
