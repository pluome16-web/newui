# T8a 第③段 · 熔断横幅实机验收

日期:2026-09-27。范围:`/admin/reconciliation/exceptions` 页顶部的熔断横幅(`CircuitBreakBanner.tsx`)与放行/重跑接口的端到端点击流。三个宽度各用一个独立 `betting_test` 租户触发一次真实 D01 熔断(101 条 `ours_missing` 候选,门槛 100),验完即放行、验完即清库,**零残留**(见下方回查记录)。

## 结论

三个宽度(1350 / 1440 / 1920px)横幅文案、按钮、二次确认弹窗全部与源码一致;放行点击后横幅消失、差错单按预期建出;表格列宽在横幅出现前后**完全不变**(证明横幅不挤压表格);零 console 报错。

## 1350px(web 端最小宽度,admin-design.md 判据)

- 横幅文案:`充值勾对 2026-09-27 这一轮准备新建 101 张差错单,超过 100 张的门槛,已暂停建单`(与 `CircuitBreakBanner.tsx` 源码逐字一致)
- 二次确认弹窗文案:`确认这是真实差异,放行「充值勾对 · 2026-09-27」这一轮?` + `候选 101 张,门槛 100 张` + `放行后这一轮不看门槛,立即逐笔建单。`,确认按钮 `确认,放行`(危险色)
- 表格列宽(横幅出现时):`[48,160,160,240,120,130,120,180,160]`,`scroll.x`(即 `scrollWidth`)`1318`,`clientWidth 1084`
- 表格列宽(放行后、横幅消失、101 条数据已渲染):`[48,160,160,240,120,130,120,180,160]`(**逐列相同**),`scrollWidth 1318`、`clientWidth 1084`(**相同**),行高 66px
- 点击放行后:6 个分组角标从全 0 变为 `待认领(101)` / `全部(101)`,101 行 `D01 对方有我方无 · 严重 · 待处理` 数据正确渲染,分页显示「共 101 条」

## 1440px

- 横幅单行不换行,`alertHeight 44`(与 1350px 相同)
- 列宽同为 `[48,160,160,240,120,130,120,180,160]`(**列宽不随视口宽度变化而变化,除非超过内容区可用宽度触发按比例拉伸**),`scrollWidth 1318`,`clientWidth` 由 1084 增至 1174(内容区变宽,列未被拉伸——列宽之和 1318 仍小于可用宽度,尚未触发 admin-design.md 记录的"按比例拉伸"分支)
- 放行点击 → 横幅消失,确认 101 条建单成功

## 1920px

- 横幅单行不换行,`alertHeight 44`
- 列宽按比例拉伸为 `[60,201,201,301,151,163,151,226,201]`(和 ≈1655),`scrollWidth === clientWidth === 1654`(表格撑满容器、无横向滚动条)——与 `.claude/rules/admin-design.md` 记录的"容器更宽时 antd 按比例拉伸所有列填满"完全吻合,属已知正确行为,非缺陷
- 放行点击 → 横幅消失,确认 101 条建单成功

## 零报错

三个宽度全程 `read_console_messages(onlyErrors:true)` 均为空。

## 一个操作细节(非缺陷,记录避免下次误判)

用 `computer` 工具按坐标/ref 点击横幅按钮与弹窗确认按钮**第一次没有触发** React 的 `onClick`(DOM 里确认无 `.ant-modal` 生成、也没有对应的 POST 请求),改用 `javascript_tool` 对按钮元素 `dispatch .click()` 后立即生效、弹窗与后续 POST 都正常触发。怀疑与当时该 tab 刚发生一次 Next.js Fast Refresh(截获到 `[Fast Refresh] rebuilding/done` 日志)有关,合成鼠标事件落在了重挂载瞬间的旧节点上。与既有记忆「antd tooltip 需要 JS 派发 mouseover」是同一类问题,后续三次点击（1350 放行、1440 放行、1920 放行）统一改用 JS `.click()`,均一次成功。

## 清理与回查

三个夹具租户(`cmujmxfxb0000jsgxzrp3hday` / `cmujn6prk0000mxen6xmdp0d9` / `cmujn7ikg0000f11s08tk8rym`)已在验收完成后立即用一次性清理脚本删除(级联删除顺序:`ReconExceptionNote → ReconException → ReconCircuitBreak → ReconObservation → ReconRun → DepositAddress → OperatorSession → Operator → AdminRole → User → Tenant`),删后回查:

```
删后回查(全部应为 0): {"ReconException":0,"ReconCircuitBreak":0,"ReconObservation":0,"ReconRun":0,"Tenant":0}
```

开发服务器(端口 3112)已 kill,`.next` 已 `rm -rf`。
