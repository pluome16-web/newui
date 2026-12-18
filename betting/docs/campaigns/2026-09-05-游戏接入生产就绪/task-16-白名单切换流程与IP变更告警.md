# task-16 · EliteHubz 上线那天的 IP 白名单怎么切,写进交接文档;IP 变了要有告警

> 战役 `docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md` 的 T16(块 C2)。PO 2026-09-05 批 plan 后派出。不依赖 PRD 里的资金部分。

## 1. 背景

对方回调我方时,我方可以按来源 IP 做一道减噪闸(主闸是签名)。P-5 定了:**不做「只记录」模式,留空 = 关闭,部署后看回调日志里的 `ip=` 再配**。
2026-09-05 实测发现 Fly 上「对方来源 IP」不是 XFF 最右项(那是我方 app 自己),已改成按部署形态取(`src/lib/clientIpSpec.ts`),坑与口径写在
`docs/integrations.md`「坑 · 回调入站 IP 白名单」一节(第 99–141 行)。

**缺的是两样**:① 交接文档里没有「上线那天按什么顺序做」这一节 —— `docs/handover-deployment.md` §3「漏了会静默失效的动作」里没有 EliteHubz
(`grep -n "elitehubz\|EliteHubz" docs/handover-deployment.md` → 496/522/527/532 四处都是凭据与同步周期,没有白名单);② IP 变了没有信号:
入站来源 IP 换了(对方换机房)我方会开始拒收、玩家侧所有三方下注失败,而日志里只有一行 `ip_not_allowed`;出站 IP 变了(我方换机器)对方会拒我方,`/start` 全 500。
两种都是「配过一次就以为永远对」的形态。

取证:
- `grep -n "ELITEHUBZ_ALLOWED_IPS" "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"` → 71/72(判定与拒收日志)
- `grep -n "ELITEHUBZ_ALLOWED_IPS" src/lib/deploymentConfig.ts` → 228(登记为 env,`where: 'env'`)
- `grep -n "export async function reportCondition" src/lib/opsAlert.ts` → 125(告警原语:`reportCondition(alert, failing)`)
- 上一战役 §12 实撞:拨测用错 HTTP 方法时,红灯与「对方挂了」长得一模一样(L-11)—— 本单的两条告警**文案必须说得出「是哪一端的 IP 变了、该找谁」**

## 2. 范围 + 明确不做

**范围**
1. `docs/handover-deployment.md` §3 加「EliteHubz 上线:白名单切换」节:部署 → 看回调日志 `ip=`(给出 `fly logs` 的 grep 命令)→ 配 `ELITEHUBZ_ALLOWED_IPS` → 观察一轮(至少一次真实回调通过)→ 故意用错 IP 探针确认拦截 → 回填到发布说明;以及**出站**那半:`fly machine egress-ip allocate` → 报对方加白名单 → 对方确认后才切真钱。**每一步写「漏了会怎样」**。
2. 入站 IP 变更告警:回调路由每次记录来源 IP 到 `SystemState[elitehubz:lastCallbackIp]`(只在通过验签之后记,防伪造刷屏);与上一次不同 → `reportCondition` warn,标题「EliteHubz 回调来源 IP 变了:旧 → 新;白名单若已配需要更新」;相同则 clear。
3. 出站 IP 变更告警:启动时与每日一次读本机公网出口(Fly 用 `FLY_PUBLIC_IP` 或 egress 分配值;自托管读 `APP_EGRESS_IP` 配置,没有则跳过并在服务状况页写「未配置,无法检测」),与 `SystemState[elitehubz:lastEgressIp]` 比,不同 → warn,标题写明「要报对方加白名单」。
4. 服务状况页 EliteHubz 那张卡加两行(入站最近来源 IP / 出站 IP),用现有卡片形状;`cronDegraded` 若新增任务则登记判据。
5. `test/handover.test.ts` 会要求新节按它的规则命名与分类,照它的报错改。
6. **顺手改一句过期文案(裁决 D-30)**:`src/lib/providerIntegrationSpec.ts:399` 的 `why` 还写着
   「ingestYesterday 调 **recon/orders** 拉昨天已成局的注单明细」,而 T01(提交 `0791be3`)已把每日常态换成
   `recon/transactions`(取证:`grep -n "cgReconPost(" src/lib/cryptogameOrders.ts` → `/provider/recon/transactions`)。
   它是**出站分类表的说明文字**、不是判据,不影响行为;但「删一个机制要 grep 它在文案里的名字」同一条,
   留着会误导下一个查出站的人。**只改这一行文字,不动 `side` 与判据。**

**明确不做**
- 不改 `clientIpSpec.ts` 的取值口径;
- 不做「只记录」模式(P-5);
- 不把 `ELITEHUBZ_ALLOWED_IPS` 搬进后台(供应商接入面战役 D-06 明确不收编运维告警通道的配置面,同一条判据);
- 不碰 cryptogame 的白名单(它有自己的登记;要做同类是另一张单,回报里写一句「cg 是否同形」即可)。

## 3. 交付物

- `docs/handover-deployment.md`(§3 新节)
- `src/app/api/integrations/elitehubz/wallet/[action]/route.ts`(记来源 IP 一行,验签之后)
- `src/lib/elitehubzIpWatch.ts`(新:两条比对 + 告警;判定抽纯函数)· 调度器一条任务或并进 `elitehubz-status-probe`(执行时二选一并写理由)
- 服务状况页两行
- `test/elitehubzIpWatch.test.ts`(纯函数:相同不告警 / 不同告警 / 首次无旧值不告警,三条分开)
- `docs/CHANGELOG.md` 一条

## 4. 完成判据

- [ ] 交接文档新节存在,`npx tsx --test test/handover.test.ts` 绿;
- [ ] 三条纯函数单测各自证伪过;
- [ ] 来源 IP **只在验签通过后**记录(守卫:`regionFrom` 切验签之前那段,不许出现 `lastCallbackIp`);
- [ ] **浏览器实机(必须)**:`betting_test` 实例服务状况页 EliteHubz 卡显示两行;用 `scripts/e2e-elitehubz.ts` 的签名工具从两个不同 `X-Forwarded-For` 发回调(本地 `trustForwarded` 形态)→ 第二次后告警行出现;截图一张;
- [ ] `npm run typecheck && npm test` 绿;`npm run docs:check` 绿。

## 5. 文件触碰面

`docs/handover-deployment.md` · `src/app/api/integrations/elitehubz/wallet/[action]/route.ts`(一行)· `src/lib/elitehubzIpWatch.ts`(新)· `src/lib/scheduler.ts` 或 `elitehubz-status-probe` 所在处 · 服务状况页组件 · `test/` · `docs/CHANGELOG.md`。
⚠️ **`route.ts` 与块 A 的 T06/T07 同文件**:本单只加一行且在验签之后;若 T06 已开工,本单那一行改由 T06 顺手加,回报里写明。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己的路径,禁 `-A`/`.`;证伪在独立 worktree,不动别人在途文件、不 `stash`;不碰 schema;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的 `docs/*.md`(handover / CHANGELOG)**开工前 `git status` 查**,在途的不碰、退回收口单;② **`git commit` 前 `git diff --cached --stat`**。
告警文案要说得出「哪一端变了、找谁」(L-11);「正常的不许黄」:首次记录没有旧值不告警。证伪恢复只用字节级备份,命令里不许出现 `git`。

## 7. 验收方式

指挥官核实(对着提交);第 4 节「浏览器实机」单独标出,回报附截图。条款 = 本单第 4 节。
