# X4 · 数同类:后台「奖金发放记录」的每个处理函数与组件调用的每个接口

> 任务卡 `task-X4-后台奖金逐笔记录排除现金返现占位行.md` 第 2 节第 1 项(**先于改代码**写成)。行号是派单提交 `3f30371` 的(修前)。
> 占位行 = 周期结算现金档在 `src/lib/promoGrantCore.ts` `grantSweepAward` 末尾写的那条:`sourceType='cashback'`、`status='COMPLETED'`、`ruleId` 非空、`amountCents = convertedCents = 发放额`(判别口径 D-688 / X2 · `src/lib/promoGrantSql.ts:64` `LOCKED_GRANT_ROWS`)。
> 取法:`ls -R src/app/api/admin/bonus-grants/` 列处理函数;`grep -n "fetch(" src/app/admin/promo-rules/BonusGrants.tsx` 列组件调用;`grep -rn "BonusGrants" src` 列组件落点。

## 一、接口处理函数(`src/app/api/admin/bonus-grants/`)

| # | 文件:行号 | 做什么 | 占位行会不会出现 / 被操作 | 本单 |
|---|---|---|---|---|
| 1 | `src/app/api/admin/bonus-grants/route.ts:31` `GET` | 后台逐笔列表 + 总数(`:96` 组 `where`,`:98` 列表 / `:99` 总数共用);`?ruleId=` 服务端过滤;`?q=` 搜索(`:56-92`)经同一个 `where` | **会出现**:`where` 只有租户 / ruleId / 状态 / 搜索,没有 sourceType 条件 —— 占位行以「已转入」状态列出;带 `ruleId` 时抽屉总览 0 笔而列表 1 条。搜索按规则名命中(`:74` `ruleId in`)时,占位行也会进搜索结果(规则名含「亏损返现」时尤甚);按来源档搜(`:84`)因带 `ruleId: null` 不会命中占位行 | **改**:`where` 并上 `LOCKED_GRANT_WHERE`(列表与总数仍共用一个 `where`;搜索分支只产 `qWhere`,并进同一个 `where`,不另走) |
| 2 | `src/app/api/admin/bonus-grants/route.ts:139` `POST` | 旧手动发放入口,已退役,恒返回错误文案 | 不读行、不写行 | 不改 |
| 3 | `src/app/api/admin/bonus-grants/[id]/route.ts:17` `DELETE` | 撤销一笔奖金(原因必填)→ `src/lib/bonus.ts:417` `cancelGrant` | **能按 id 打到占位行**(`cancelGrant` 按 `(id, tenantId)` 取单,不看 sourceType),但会被状态闸拒:`src/lib/bonus.ts:426` `if (g.status !== 'ACTIVE') throw new BonusCancelError('该奖金已结算,无法取消')` —— 占位行恒为 `COMPLETED`,所以拿 id 直接调 DELETE 得到 400 + 一条 `bonus.cancel.rejected` 留痕,不动钱 | **只记,不改**(卡 §2 第 4 项:列表里已点不到;「作废一条占位锚会怎样」属真金题。现状状态闸已挡住) |
| — | `[id]` 下的 `GET` | **不存在**(`[id]/route.ts` 只导出 `DELETE`) | — | — |

## 二、`BonusGrants.tsx` 调用的每个接口

| # | 文件:行号 | 调哪个接口 | 占位行 | 本单 |
|---|---|---|---|---|
| 4 | `src/app/admin/promo-rules/BonusGrants.tsx:80` | `GET /api/admin/bonus-grants?ruleId&q&status&page&pageSize` = 上表第 1 项 | 修前出现;修后由接口排除,组件不改 | 组件不改(随接口) |
| 5 | `src/app/admin/promo-rules/BonusGrants.tsx:108` | `DELETE /api/admin/bonus-grants/{id}` = 上表第 3 项 | 列表里「取消」按钮只在 `status === 'ACTIVE'` 时渲染(`:138`),占位行恒 COMPLETED,修前修后都点不到 | 不改 |

组件两处落点(同一个组件、同一个接口,PO Q8 A「两处一起去掉」):
- `src/app/admin/promo-rules/RuleStatsDrawer.tsx:239` 活动数据下钻抽屉 `<BonusGrants ruleId={data.ruleId} />`;
- `src/app/admin/bonus-grants/page.tsx:14` 营销管理 → 独立菜单「奖金发放记录」`<BonusGrants />`。

## 三、与「不动」的两处是否共用改动点(卡 §2「遇到即停」)

| 面 | 取数位置 | 与本单改动点共用吗 |
|---|---|---|
| 玩家奖金中心历史 | `src/app/api/account/bonus/route.ts:3` → `src/lib/bonus.ts:478` `getBonusSummary`(自己的 `prisma.bonusGrant.findMany({ where: { tenantId, userId } })`) | **不共用**:不 import 后台路由,也不 import `promoGrantSql.ts` |
| AI 客服奖金查询 | `src/lib/supportDataApi.ts:682` `queryBonuses`(自己的 `where`) | **不共用**:同上 |

结论:没有触发「遇到即停」。本单只在 `promoGrantSql.ts` 新增导出(不改 `LOCKED_GRANT_ROWS` 本身),既有消费方 `promoRuleStats.ts` / `tenantReports.ts` 不受影响。
