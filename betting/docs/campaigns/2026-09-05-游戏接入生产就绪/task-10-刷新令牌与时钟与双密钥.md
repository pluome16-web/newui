# task-10 · 最后一个被拒的动词,加上两件上线前必须有的事

> 战役 plan 的 T10,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.5**。PO 已拍板 **P-7**(时间窗 ±120 秒;出站量对方偏差,超 5 秒告警)。
> **前置已腾出**:T22(`c7e7136`)刚收工,`src/integrations/elitehubz/wallet.ts` **现在没人占**。

## 1. 背景

对方的五个「会动钱或会动会话」的动词,四个已经实现,**只剩 `/refreshtoken` 还在拒**:

```
grep -n "REJECTED_ACTIONS = " "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"
```
→ 第 47 行 `new Set(['refreshtoken'])`。

对方文档 §2.9:它只收 `PlayerCode` + `ProviderCode`,返回 `SessionToken` + `Balance`。用途是玩家在游戏里挂久了、票过期时,对方主动来换一张新票 —— **拒掉的后果是玩家被踢出游戏**,而我方这边看起来一切正常。

另外两件是 PRD §3.5 列的、上线前必须有的:
- **时钟偏差量测**:两边时钟差超过 ±120 秒,所有回调会被时间窗拒掉,而表现是「对方全部回调失败」,极难归因。取证:`grep -rn -i "clock\|skew\|偏差" src/integrations/elitehubz/` → **0 命中**,今天没有任何量测。
- **双密钥**:今天只有一把密钥,换钥要双方同秒切;过渡期新旧都验签即零停机。取证:`grep -rn "apiKeySecondary" src/lib/providerIntegrationSpec.ts` → **0 命中**。

## 2. 范围 + 明确不做

**范围**

1. **`/refreshtoken`**:从 `REJECTED_ACTIONS` 摘掉(**摘完那个集合就空了 —— 若确实为空,把这件事写进回报,并检查空集合会不会让 `recordUnsupported` 那条路变成死代码**;若变成死代码,**不要删它**,那是接第四家供应商时的公共骨架,加一句注释说明即可)。
   实现:收 `PlayerCode` → 解出我方玩家 → **签一枚新的 `ProviderGameToken`** → 返 `SessionToken` + 当前余额。
   - **有效期跟随玩家自己的会话**:`expiresAt = min(默认票期, 玩家会话到期时刻)`。玩家会话已失效 → 返 **203**(对方码表的 `Player Session Expired`),**不是 500**;
   - 玩家不存在 → 201;玩家被停用 → 202;
   - **资金保护态的玩家**:换票**照常**(换票不动钱),下注那一步由 T08 的闸拦 —— **不要在这里再加一道**(第二套判定会与那一道分叉)。
2. **时钟偏差**:出站请求(目录同步 / 拉注单 / 启动)拿对方响应头的 `Date` 与本机比,`|Δ| > 5s` → `reportCondition` 告警;值写进 `SystemState[elitehubz:clockSkew]`,服务状况页 EliteHubz 卡显示一行。
   **告警文案要说得出「差多少、往哪边差、会导致什么」**(超 ±120 秒时对方回调会被我方时间窗全拒)。
   **「正常的不许黄」**:偏差在阈值内不亮。
3. **双密钥**:`PROVIDER_FIELDS.elitehubz` 加 `apiKeySecondary`(`secret: true`, `required: false`)。
   - **入站验签:主副任一通过即放行**;
   - **出站:只用主密钥**;
   - 换钥流程写进 `docs/handover-deployment.md`(填副 → 对方切 → 主副对调 → 清副),**每一步写「漏了会怎样」**;`test/handover.test.ts` 对那一节的命名与分类有要求,照它的报错改。
4. E2E:`scripts/e2e-elitehubz.ts` 续场景,每条独立断言。

**明确不做**
- 不做对方的 `/lobby`(我方按游戏逐款启动,不用它);
- 不做预留额度族、批量回调族(战役明确不做);
- 不碰悬单(T09,**与本单碰同一个结算页?不碰** —— 本单不动页面,只动服务状况页那一行);
- 不碰 `prisma/`;
- 不碰 T22 刚落的欠款信号与 T08 的保护态读方。

## 3. 交付物

- `route.ts`(摘最后一个动词)· `src/integrations/elitehubz/{wallet,client,spec}.ts`
- `src/lib/providerIntegrationSpec.ts`(加 `apiKeySecondary`)+ 验签取值层
- 时钟偏差量测 + 告警 + 服务状况页一行
- `scripts/e2e-elitehubz.ts` 续场景 · 守卫
- `docs/CHANGELOG.md` · `docs/handover-deployment.md`(换钥流程)· `docs/product-architecture.md` · `docs/integrations.md`(EH 那节)· `docs/features.gen.py`

## 4. 完成判据

**每条独立断言。**

- [ ] `/refreshtoken`:正常换票 → 返新票 + 当前余额;**旧票在过期前仍可用**(不许换一张就作废旧的 —— 对方可能还在用它)。两条分开
- [ ] 票期 = `min(默认, 玩家会话到期)`:构造一个快到期的玩家会话,断言新票**不超过**它
- [ ] 玩家会话已失效 → **203**;玩家不存在 → 201;被停用 → 202。**三条分开,且都不是 500**
- [ ] 资金保护态玩家换票**成功**,随后下注**被拒**(证明没在这里加第二道闸)
- [ ] 时钟偏差:注入 6 秒偏差 → 告警且文案含差值与方向;偏差 1 秒 → **不亮**。两条分开
- [ ] 双密钥:副密钥签的请求**通过**;主密钥签的**通过**;两把都不对的**拒**。三条分开
- [ ] 出站**只用主密钥**(守卫钉住)
- [ ] `REJECTED_ACTIONS` 变空之后,未知动词仍走 906 + 计数(**这条最容易断** —— 集合空了,那条分支可能永远走不到)
- [ ] 换钥流程进交接文档,`npx tsx --test test/handover.test.ts` 绿
- [ ] 每条守卫**当场证伪**
- [ ] `npm run typecheck && npm test` 绿、`docs:check` 绿、`e2e-elitehubz` 全绿,**贴退出码**

**渲染层产出只有服务状况页那一行** —— 🖥 打开看一眼并截图。

## 5. 文件触碰面

`src/app/api/integrations/elitehubz/wallet/[action]/route.ts` · `src/integrations/elitehubz/{wallet,client,spec}.ts` · `src/lib/providerIntegrationSpec.ts` · 服务状况页与它的取数 · `scripts/e2e-elitehubz.ts` · `test/` · 五份 docs。
**不碰** `prisma/` · 结算页(T09 在动)· `fundsHold*.ts` · `providerTxnNet.ts`。

## 6. 规矩摘要

并行会话四条:只 `git add` 自己的路径,**禁 `-A` / `.`** —— ⚠️ **本战役已因此第四次把别人的文档卷进提交**(裁决 D-45),`git commit` 前**逐个**核对暂存区里每个路径都在本单第 5 节里;不动别人在途文件、含 `git stash`;不碰 schema;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 五份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
**⚠️ `rm -rf .next` 前先看有没有实例开着**;用 `NEXT_DIST_DIR=.next-verify` 隔离(本机 :3000 已被删过两次)。
敏感目录必读:`src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(**撞唯一约束先查归属**;业务拒绝抛 `DomainError` 不抛裸 `Error`)· `.claude/rules/change-discipline.md`(②′ 写完守卫立刻证伪;**改了写入点先列消费方**)。
**密钥红线**:副密钥走 `secretBox` 密文,**连平台超管也不回显**;任何密钥**绝不写进代码、种子或提交**。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**。条款 = 本单第 4 节。本单**收口块 A 的最后一个动词**,进关卡验收考纲。
