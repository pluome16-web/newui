# T10d 实机记录:资金托管 · 法币支付 · 合同费率两列

> 执行会话 2026-09-28。
>
> **实例**
> - 改后:本 worktree 的 `next dev -p 3241`。
> - 改前:临时 worktree 检出 `2b4ced60`,起 `next dev -p 3242`。
> - 两个实例都用 `PLATFORM_ADMIN_HOST=` 起,库是 betting_test。
>
> **浏览器**:无头 Chrome + CDP,宽度 1350 / 1440 / 1920,deviceScaleFactor 1。
>
> **夹具**:`scripts/adminLiveFixture.ts up --prefix t10dlv-`,建一个租户和两名租户超管 a、b。另写了 SGPay 配置:3 个子通道,其中 alipay 配 1.85% + 每笔 ¥0.50;同时打开了审批闸。
> - 会话是程序化签发的,token 只存在 scratchpad 的文件里,用完已删,没有打印。
> - 验完 `down` 清理,再用 `check --tenant-id` 回查,全部为 0(`live-fixture-down.log` · `live-fixture-check.log`)。
>
> 原始数据:`live-measure-before.log` / `live-measure-after.log` / `live-flow-*.log`(gitignore,不入库)。

## 1. 列宽 / scroll.x / 行高(JS 量,改前 vs 改后)

| 宽度 | 改前 scroll.x | 改后 scroll.x | 表格实宽(前 / 后) | 横向滚动(容器 scrollWidth / clientWidth) | 首三行行高(前 / 后) | 页面横滚(doc scrollW / clientW) |
|---|---|---|---|---|---|---|
| 1350 | 650px | 870px | 1042 / 1042 | 无:1042 / 1042 | 49,49,49 / 49,49,49 | 无:1340 / 1340 |
| 1440 | 650px | 870px | 1132 / 1132 | 无:1132 / 1132 | 49,49,49 / 49,49,49 | 无:1430 / 1430 |
| 1920 | 650px | 870px | 1612 / 1612 | 无:1612 / 1612 | 49,49,49 / 49,49,49 | 无:1910 / 1910 |

逐列宽度(px):

| 宽度 | 改前:编码 / 展示名 / 开关 / 单笔最小 / 单笔最大 / 操作 | 改后:编码 / 展示名 / 开关 / 单笔最小 / 单笔最大 / **费率 %** / **每笔固定费(元)** / 操作 |
|---|---|---|
| 1350 | 224 / 224 / 112 / 192 / 192 / 96 | 168 / 168 / 84 / 144 / 144 / **108** / **156** / 72 |
| 1440 | 244 / 244 / 122 / 209 / 209 / 105 | 182 / 182 / 91 / 156 / 156 / **117** / **169** / 78 |
| 1920 | 347 / 347 / 174 / 298 / 298 / 149 | 259 / 259 / 130 / 222 / 222 / **167** / **241** / 111 |

结论:
- `scroll.x` = 列宽之和(870 = 140+140+70+120+120 + `COL.num` 90 + `COL.money` 130 + 删除列 60),三种宽度都小于容器,表格被拉伸到容器宽。
- 没有横滚,行高不变(49),两列表头都没有折行。
- 1350 下前五列按比例收窄,内容仍放得下。首行值:`alipay | 支付宝 | 开 | 10.00 | 50000.00 | 1.85 | 0.50 | 删除`。

## 2. 交互流(1440)

1. 操作员 a 打开「资金托管 → 法币支付」,alipay 行显示 1.85 / 0.50。
   - wechat 与 unionpay_quick 两行没配,费率格显示占位「未配」。第一版占位写的是「1.00」,截图里容易被读成「已配 1%」,当场改成了「未配」。
2. a 把 alipay 费率改成 2.00,点「保存」。弹出提示(`live-flow-1-save.log`),原文:
   「一部分改动已提交审批,还没有生效:这次没有可以立即生效的改动;另有 1 项放松了管控,已提交审批,需要 1 人批准:SGPay 合同费率 alipay 1.85% + 每笔 ¥0.50 → alipay 2.00% + 每笔 ¥0.50。批准之前这几项仍是原来的值」。
   - 页面重新取数后,alipay 仍是 1.85。
3. 查库(`live-flow-2-db-after-save.log`):
   - `contractFees.alipay` 仍是 `{rateBps:185, fixedMinor:"50"}`;
   - 有 1 张 `control.relax` 审批单,状态 PENDING;
   - 审计依次记了 `approval.submit` → `fiatpay.sgpay.save` → `fiatpay.sgpay.save.pending_approval`。
4. 操作员 b 打开「审批」页。那一行写着「放松管控 1 项:SGPay 合同费率 alipay 1.85% + 每笔 ¥0.50 → alipay 2.00% + 每笔 ¥0.50」,提交人 t10dlv-a,进度 0 / 1。b 点「批准」并确认,提示「已批准并执行」(`live-flow-3-approve.log`)。
5. a 重新打开页面,alipay 显示 2.00 / 0.50(`live-flow-4-readback.log`)。查库:`rateBps:200`,审批单 APPROVED,审计追加了 `approval.approve` / `tenant.update` / `approval.executed`(`live-flow-5-db-after-approve.log`)。

## 3. console

法币支付页改前、改后都是同样 2 种、每种 3 次:
- antd `InputNumber addonAfter` 弃用:来自同页其它标签,已登记在 `adminAntdDeprecations` 的 ACCEPTED 里;
- antd `Table rowKey index` 弃用:SGPay 通道表原本就是按行序做 key,改前就有。

**本卡新增 0 条**。审批页有 1 条 antd「message 静态函数不能消费主题上下文」,出自 `ApprovalsClient.tsx`(本卡没碰),改前就存在。

## 4. 提示文案的一处观察(没改,非本卡)

步骤 2 的提示开头是「一部分改动已提交审批」,但这次**全部**改动都在审批里,开头与后半句「这次没有可以立即生效的改动」对不上。
这句话来自全后台共用的保存提示(`src/components/admin/tenantSaveNotice.tsx` + `src/lib/tenantSaveResult.ts`),凡是走放松管控保存的页面都一样。本卡按卡面要求直接复用,没有改。
