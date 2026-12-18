# T34 · 人工配对 · 实机验收记录(2026-09-25,1440×900)

> 读者:租户运营(`recon.manage`)。
> 实例:`node scripts/withTestEnv.mjs -- npx next start -p 3101`(库址自动换成 `betting_test`,`PLATFORM_ADMIN_HOST` 清空)。跑完已 `kill` 停掉,`lsof -nP -iTCP:3101 -sTCP:LISTEN` 回查端口已释放。
> 夹具:`scripts/adminLiveFixture.ts up --prefix t34lv-`,一次性租户 `t34lv- fixture tenant` + 操作员 A(角色 `recon`,权限 `recon.manage`)。数据不借共享验收租户 `test1`,自建。
> `.log` 全局 gitignore,不入库——这份 md 是实机验收的入库凭证,原始日志只存本机工作树(见同目录 `server-3101-live.log`)。

## 0. 夹具数据怎么来的

不手搓 `ReconException.theirsSnapshot`,用真实服务层函数造:在夹具租户下建两张 `CREDITED` 法币订单(订单① 100 CNY,订单② 200 CNY),各调一次真实 `importSettlementStatement`(T5 的结算导入函数)喂一条查不到订单的流水行(参考号故意不存在),产出两张挂账(`suspense`)差错单——`theirsSnapshot` 是 T5 落库的真实格式,不是拼出来的假数据。

## 1. 路径一:金额相等 → 一键关单

1. 打开差错台「待认领」视图,两条挂账单都在列;点第一条「查看」,详情抽屉打开,「两边证据」区 `theirsSnapshot` 正确展示 `lines`/`source`/`batchId`/`channel`/`_candidates`。
2. 点「人工配对」,弹窗打开,标题下方一行「外部项:no-such-order-1」;因为流水行没带时间戳,候选区显示「流水行未带时间,无法按时间窗匹配候选」(不是候选 Select,退化成纯手填,见第 6 节)。
3. 「或手填订单号」填入订单①的 id,点「确定」。
4. **接口**:`POST /api/admin/reconciliation/exceptions/{id}/match` 返回 200;toast「两边相等,配对成功」;人工配对弹窗自动关闭,**紧接着自动打开「关闭差错单」弹窗**,「关闭原因」已预填「已人工配对」,原因说明区「系统会核实已人工配对对应的凭据是否成立,不成立会拒绝关闭」。
5. 填入「关闭说明」,点「确定」——toast「已提交关闭」,单子状态变「已关闭」,处置按钮区收敛成「重开」可用、其余置灰。
6. 回到列表:「待认领」从 2 条变 1 条(这一张已关闭、不再出现在待处理视图),「全部」仍是 2 条。

## 2. 路径二:金额不等 → 自动开差额单,原单仍可关

1. 打开第二条挂账单(外部项:no-such-order-2,金额 150 CNY),点「人工配对」,手填订单②的 id(200 CNY,金额不等)。
2. 提交成功,toast「部分匹配,差额已另开差错单 #cmugq8q7…」——`equal:false` 分支走的是同一段代码,同样自动弹出并预填「关闭差错单」弹窗。
3. 填说明、确认关闭——「已提交关闭」,原单状态「已关闭」。
4. **验证自动开的差额单**:回到列表「全部」从 2 条变 3 条,新出现一条细类「金额不符」、状态「待认领」的差错单——与代码里 `openOrRecur({kind:'amount_diff', ...})` 的行为一致,差额单独立存在、不随原单关闭而消失。

## 3. 列宽 / 横滚 / 行高

**不适用**——本单的界面改动是「人工配对」按钮 + 一个 `Modal`(候选 `Select` + 手填 `Input` + 说明文字),不是表格,没有列宽/`scroll.x`/行高这几个判据可量。抽屉里其余既有表格(时间线、评论区)本单没有改动列定义,不重复量。

## 4. 抽屉在 1440 宽下有没有横滚

没有。「人工配对」按钮加进抽屉底部既有的 `Space`(认领/放弃/转派/重开/关闭/**人工配对**/去人工入账/去冲正),抽屉本身宽度固定 720(`Drawer width={720}`,既有值,本单未改),1440 屏下抽屉左侧还有约 720px 空白,抽屉内部按钮区在既有 `Space wrap` 布局下自动换行、无横向滚动条。弹窗(`Modal`)默认居中定宽,同样没有横滚。

## 5. 控制台报错

两条路径全程 `read_console_messages onlyErrors` 均为**空**(0 条)——包含弹窗打开/关闭、两次接口调用、自动预填并二次弹窗、列表刷新在内的整个操作序列。

## 6. 「系统建议」候选路径做不了(不是本卡缺陷)

理论上差错单 `theirsSnapshot._candidates` 唯一命中时,前端会在候选 `Select` 里标一条「系统建议」并预选。这条路径**在今天的任何入口下都无法触发**:`reconStatementImport.ts:90` 把落库的每一行 `occurredAt` 硬编码成 `null`(`lineInputs = input.lines.map((l, i) => ({..., occurredAt: null}))`),而结算导入的上传接口 `src/app/api/admin/settlements/route.ts` 的 zod 校验本身就只收 `currency`/`amount`/`reference` 三项、根本不接收时间字段——纯层 `findCandidates` 因此永远落进「流水行未带时间」分支,`_candidates.orderIds` 恒为空数组。这是 T5 上线起就存在的限制,`docs/flows.md`「流水文件核对」一节 T5 作者自己也留了同一句注;本单只是在实机时又确认了一遍,并把退化后的正确文案(第 1 节步骤 2)记录在案,免得下一个人把「候选区是空的」当成 T34 的新缺陷去排查。UI 侧对「候选为空」的处理是正确的(不崩、不显示假候选,给出可读原因 + 手填入口),已实机验证。

## 7. 部署形态

**中心托管与自托管在这个功能上没有差异**:人工配对只读写业务表(`ReconException`/`ReconMatch`)和复用既有的差错复核审批闸,不碰任何按部署形态分叉的配置(出款密钥、托管地址、`Tenant.config` 里那些托管相关字段一概不涉及)。本单因此只在一种夹具环境(开发机连 `betting_test` 的独立实例)验证过,结论对两种部署形态同样成立,不需要分别验一遍。

## 8. 收尾回查

`adminLiveFixture.ts down --prefix t34lv-`:`{"operators":0,"roles":0,"sessions":0,"tenants":0,"rateWindows":0,"notificationReads":0}`——全部为 0,夹具与两笔配对生成的挂账单、订单、差额单一并清干净(`down` 按租户 id 逐表扫「任何带 tenantId 列的表」,不是只删几张点名表)。临时种子脚本(`scripts/_t34live-seed.ts`)与 token 文件用完已删除,未提交。
