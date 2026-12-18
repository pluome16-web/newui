# task-01 · `cryptogame-order-pull` 那盏红灯:根因已定位在我方,换到对方确认的接口

> 战役 `docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md` 的 T01(块 D1)。**派出前置:PO 答 Q7(推荐 A)。**
> 本单不依赖 PRD。做完报指挥官(经 PO),不自行合入 master。

## 1. 背景

平台每天拉一次 cryptogame 的注单明细做「第二份账」(客服按局排查 + 对账)。服务状况页那条
`cryptogame-order-pull` 已经红了一整轮,文案是「注单拉取失败(未知游戏码: null)」。

根因不在对方,在我方**打错了接口**,而且代码注释里早就写着:

```
sed -n 66,85p src/lib/cryptogameOrders.ts
```
> 「勘误 2026-08-09:本函数用错了接口。对方第十五轮答复已确认:`recon/orders` **只支持按局号(gameCode + roundId)查**,
> 不支持日期区间、也没有分页 … 每日常态全量要走 `recon/transactions`(支持 from/to + 游标翻页 + 单页上限 1000)。
> 改造尚未做(任务 #462),前置是对方再回一句:四款游戏补齐的 betType/betValue 在 `transactions` 里是否同样返回」

而 `pullTheirOrders` 至今仍是:
```
sed -n 86,98p src/lib/cryptogameOrders.ts
```
→ `cgReconPost('/provider/recon/orders', { from, to, cursor, limit })`,**不带 gameCode**。对方对「没有 gameCode 的 orders 查询」
回的就是「未知游戏码: null」(错误信息经 `src/integrations/cryptogame/client.ts:30` 原样抛出)。

红灯判据在 `src/lib/cronDegraded.ts:223-232`(读返回值里的 `ingest.error`),它是对的 —— 这次是**真故障**,不是误报。

## 2. 范围 + 明确不做

**范围**
- `pullTheirOrders` 改打 `/provider/recon/transactions`(from/to + 游标 + 单页 ≤1000),字段映射按对方 r16 答复
  (`docs/prd/correspondence/2026-08-09-cryptogame-provider-reply-r16.md`)与现有 `TheirOrder` 形状对齐;
- **押注字段缺席不算失败**:`betType/betValue` 在 `transactions` 里若为空,落 `null`,并在 `OrderIngestSummary`
  加一个 `missingBetFields` 计数;`cronDegraded.ts` 那条判据补一句:该计数 > 0 时**黄灯**并写明「押注字段缺席 N 条(对方 transactions 未返回)」——
  这是「为了不中断整轮而吞掉的局部失败」,必须回到人看得见的地方(纪律:「没抛异常」≠ 一切正常);
- 单测:`test/cryptogameOrders*.test.ts`(纯映射函数抽出来测,喂 r16 里的真实响应形状,不喂自己想的形状 —— L-07);
- 若 `pullTheirOrders` 的分页/游标形状与 `recon/transactions` 不同,以对方 r16 为准改。

**明确不做**
- 不改归日口径(`dayOf` 仍复用结算层 UTC+8);
- 不改保留期清理 `pruneOrders`;
- 不动 EliteHubz 任何文件;
- 不在真实对方接口上「试一下」—— 本机无凭据;联调留给已登记部署。

## 3. 交付物

- `src/lib/cryptogameOrders.ts`(`pullTheirOrders` + 映射 + summary 新字段)
- `src/lib/cronDegraded.ts`(`'cryptogame-order-pull'` 那条判据补黄灯分支)
- `test/cryptogameOrdersMap.test.ts`(新,或并进已有文件)
- `docs/CHANGELOG.md` 一条(业务语言:红灯为什么红、现在怎么拉)

取证(派单时已跑):
- `grep -n "recon/orders\|recon/transactions" src/lib/cryptogameOrders.ts` → 第 72/73/77(注释)与 92(调用)
- `grep -n "'cryptogame-order-pull'" src/lib/cronDegraded.ts` → 223
- `grep -n "^export async function ingestYesterday" src/lib/cryptogameOrders.ts` → 218
- `grep -n "cryptogameOrders" src/lib/crossTenantSweeps.ts` → 64(`pruneOrders`)、208(`betTxnIds`)—— 本单不加新的集合查询,登记表不动;**若加了,守卫会叫,按它说的登记**

## 4. 完成判据

- [ ] `pullTheirOrders` 不再出现 `/provider/recon/orders` 字面(`grep -c "recon/orders" src/lib/cryptogameOrders.ts` 只剩注释里的);
- [ ] 映射单测:喂 r16 里的真实响应样例,断言 `orderId/roundRef/gameCode/betAmount/payout/betTime/settleTime` 逐字段;押注字段缺席 → `betType=null` 且 `missingBetFields` 计数 +1(**两条分开断言**);
- [ ] `cronDegraded` 判据:`{ingest:{error:'x'}}` → 红(维持);`{ingest:{missingBetFields:3}}` → 黄且文案含「押注字段」;`{ingest:{fetched:10,stored:10,missingBetFields:0}}` → **不黄**(「正常的不许黄」与「该黄的要黄」一样重要);
- [ ] `npm run typecheck && npm test` 绿;`npm run docs:check` 绿;
- [ ] CHANGELOG 一条。

## 5. 文件触碰面

`src/lib/cryptogameOrders.ts` · `src/lib/cronDegraded.ts` · `test/`(新文件)· `docs/CHANGELOG.md`。
**不碰** `src/integrations/**`、`scheduler.ts`、`prisma/`。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):
- 提交只 `git add` 自己动过的路径;禁 `git add -A` / `git add .`;不认识的路径不碰。
- 验证与证伪一律在独立 worktree 做;主工作树里别人的在途文件一个都不许动 —— 含 `git stash`。
- 跑 `db push` 前先确认 `prisma/schema.prisma` 没有别人在途的改动(本单不该碰 schema)。
- 收尾判据红了先查是不是自己造成的(文档漂移常来自别人在途的未提交文件)。

必含两条(协议 §3):
- ① 凡本单要写的 `docs/*.md`(这里是 `docs/CHANGELOG.md`),**开工前 `git status` 查一遍**,在途的一份都不碰、退回收口单并在回报里写明。
- ② **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径。

敏感目录:`src/lib/CLAUDE.md`(资金/认证)自动加载;本单不动余额,但 `ProviderBetOrder` 是对账凭据 —— **不许删改已落库的行**,只增。
证伪恢复只用字节级备份,命令里不许出现 `git`(纪律 ②⁵)。

## 7. 验收方式

指挥官核实(对着提交:临时 worktree 检出跑 typecheck + `git show --stat` 数新增文件);条款 = 本单第 4 节。
不需要浏览器实机(无渲染层产出);服务状况页那盏灯**要等部署后**才真正变色,回报里写明。
