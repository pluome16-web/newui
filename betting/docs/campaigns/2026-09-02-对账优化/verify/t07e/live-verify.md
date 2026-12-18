# T07e 实机验收(2026-09-27)

**环境**:`betting_test`,一次性夹具(前缀 `t7elv-`)+ 一次性租户超管会话;dev 服务器起在端口 3102(非 3000),`DEPLOYMENT_MODE=instance`(自托管形态,租户视图才渲染全部 51 条定时任务列表,与 T7a 同一做法);用完即 `rm -rf .next`。**先查过 `betting_test` 里其它租户的真实 EVM 数据**(L-189):`family='EVM'` 的 `DepositAddress` 只有 1 行(属另一个既有租户)、7 个租户里 0 个配过 `custody.treasury.evm` —— 触发面小,判断可以直接跑真实的 `runDueJobs` 全量调度(会扫全部 `ACTIVE` 租户),不会对其它租户产生大量意外的真实链上调用。

## 步骤

1. `adminLiveFixture.ts up --prefix t7elv- --spec '{"operators":{"a":{"super":true}}}'` 建一个租户超管(带出探测租户 `t7elv-probe`)。
2. 用 `setEnabledNetworks` / `setRpcUrl` / `setTreasuryAddresses` 三个**真实的生产写入函数**(不是手写 config)给探测租户开 `ARBITRUM_SEPOLIA`、配 RPC(`https://sepolia-rollup.arbitrum.io/rpc`,Arbitrum 官方公开测试网端点)、配一个占位国库地址;手写建一个玩家 `User` + 一条 `family:'EVM'` 的 `DepositAddress`(`derivationIndex:0`)。
3. **踩到一个新坑**(自曝):`isNetworkLive` 除了看 `custody.enabled` 还要求 `isFamilyVerified`(EVM 家族的 xpub 握手确认过)——生产走 `setFamilyXpub`+`verifyFamily`,要一个真实可派生的 xpub。手写补了 `config.custody.evm = {xpub:占位, address0:占位, verified:true}` 让调度器判定路径跑通(与 T7a 自曝②同类:为了实机验收手写 config,而不是走完整钱包接入流程)。
4. 直接调用 `runDueJobs(now, [JOBS.find(chain-evidence-tron 那条)])`(调度器真实执行路径),`now` 拨快 3 小时让"昨天窗口已过日界+1 小时缓冲"这个前置条件在真实时钟下成立。
5. `rm -rf .next` → `DEPLOYMENT_MODE=instance PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3102` 起服务。
6. 浏览器注入 `bs_admin_session` cookie,打开 `/admin/services`。

## 结论

- **调度器真实跑通,而且真的打了公网 RPC**:`runDueJobs` 返回 `{"key":"chain-evidence-tron","ran":true}`,耗时约 155 秒(与本地桩 E2E 的毫秒级形成对比,证明这一轮是真实网络往返,不是走了什么短路);`SystemState['cron:chain-evidence-tron']` 落库的 `entries` 里有一条 `{"tenantId":"…","network":"ARBITRUM_SEPOLIA","windowDate":"2026-09-26","status":"complete","expected":1,"scanned":1,"written":0}`——`written:0` 符合预期(占位地址在链上没有真实转账历史,取全了但没有可写的观测)。
- **「未接入对账」列表从 T7a 时的 3 条(`["ARBITRUM","ARBITRUM_SEPOLIA","ETHEREUM"]`)变成 0 条**(`notWiredNetworks: []`)——五条链(TRON/NILE/ETHEREUM/ARBITRUM/ARBITRUM_SEPOLIA)现在全部标「已接入对账」,这正是本卡要交付的变化。
- **服务状况页正确显示新任务名**:任务名从 T7a 时的「链上独立取数(TRON 同源)」变成**本卡改的**「链上独立取数(TRON + EVM 同源)」(`scheduler.ts` 展示名同批更新,见下方「顺带修的一处文档真相」)、业务列「账本与对账」、频率「每 1 小时」、状态「运行中」(绿)、最近一次显示为刚才手动触发的那一轮,「2 分钟前」。**说明列仍是通用文案**,不含逐网络覆盖率——与 T7a 记录的既有机制一致,本卡同样没有为这条任务另写专属展示逻辑,不在本卡范围内。
- **顺带发现并修的一处文档真相**:调度器里这条任务的展示名此前一直叫「链上独立取数(TRON 同源)」,而 `runChainEvidenceSweep` 内部从本卡起已经按 `family` 分派到 TRON 与 EVM 两条实现——名字如果不改,运营在服务状况页看到的仍是「只做 TRON」,与实际不符。**任务 key(`chain-evidence-tron`)没有改名**(改 key 要动 `cronDegraded.ts`/`cronDegradedOwner.ts`/`jobAreas.ts` 等多处登记键,风险大于收益,且没有任何测试断言这个展示名字符串),只改了显示给人看的 `name` 字段,连带更新了 `scheduler.ts` 里那段注释。
- **附带验证到「本租户充值扫描」卡片也正确反映了新配置**:该卡片显示「启用链:ARBITRUM_SEPOLIA」,证明 `setEnabledNetworks` 写入的配置不仅链上独立取数这条任务在读,充值扫描状态展示也在读同一份 `custody.enabled`——两处读的是同一个事实源,没有出现「两套并存」的口径分裂。
- **控制台**:刷新页面后 `read_console_messages({onlyErrors:true})` 返回「No console logs」,零控制台错误。

## 自曝(实机这一段)

- ①第一次用 `document.cookie` 在 `localhost:3102` 注入会话 cookie 失败(写入静默不生效)——排查后发现是**这台机器上早先某次实机验收(可能是 T7a 在 3101 端口那次)留下了一个同名 `bs_admin_session` 的 **HttpOnly** cookie,cookie 不按端口隔离、只按域名,所以 `localhost` 这个域名下已经有一个 HttpOnly 版本挡住了 JS 覆盖(浏览器规范行为:JS 不能覆盖已存在的同名 HttpOnly cookie)。换成 `127.0.0.1:3102`(不同域名、全新 cookie jar)后一次成功,不需要也不应该去清另一个域名下别的会话可能还在用的 cookie。
- ②与 T7a 自曝②同一个坑又踩了一次:第一次配置探测租户的 `treasury` 时用的是真实写入函数 `setTreasuryAddresses`,但传的 `family` 参数写成小写 `'evm'`,被 `treasuryMutation` 内部按「非 EVM」分支拿去做 Tron 地址正则校验,直接抛「不是合法的 Tron 地址」。改成大写字面量类型 `'EVM'` 才过。
- ③`isNetworkLive` 除了 `custody.enabled` 还有一道没预料到的 `isFamilyVerified` 闸(EVM 家族 xpub 握手)——本卡的 13 项 E2E 行为覆盖是直接调用 `runEvmChainEvidenceForTenantNetwork`(绕过这道闸,因为它不检查 `isNetworkLive`),所以这道闸在写 E2E 脚本时完全没有暴露出来,是这次真正走调度器全链路(`runChainEvidenceSweep` → `tenantLive.has(network)`)才发现的。这提醒了一件事:**E2E 直调 IO 函数与「实机走调度器全链路」覆盖的不是完全同一条路径**,后者能抓到前者天然绕不过去的接线缺口——本卡范围内没有发现代码缺陷(这道闸是既有产品行为,不是本卡引入的),但确认了它的存在。

## 清理

先手工清了本轮手写建的行(不在 `adminLiveFixture.ts` 的清理登记范围内):`ReconSourceDaily` 1 行、`ReconSourceHealth` 1 行、`ReconObservation` 0 行、`ReconRun` 1 行、`DepositAddress` 1 行、`User` 1 行,回查全部为 0。再 `adminLiveFixture.ts down --prefix t7elv-`,回查 `{"operators":0,"roles":0,"sessions":0,"tenants":0,"rateWindows":0,"notificationReads":0}`。四个一次性辅助脚本(`scripts/_t7e_live_*.ts`)已删除,未提交。`.next` 已删除,dev 服务器已 `pkill` 停止,浏览器标签页已关闭。
