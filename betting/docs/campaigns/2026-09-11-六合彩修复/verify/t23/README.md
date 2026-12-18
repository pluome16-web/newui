# T23 实机物证 · 建期弹窗点「取消」后清空

- 实例:`next dev -p 3123`(开发构建,库 `betting_test`,`PLATFORM_ADMIN_HOST` 置空),起实例时提交 `3771ab5b`(含 `3257fe64`),修前修后同一个实例(改文件后热更新)。
- 会话:test1 租户超管 + 程序化会话(`scripts/session.ts`,不涉及密码),收尾已按 email 删除。
- 驱动:本机 Chrome headless + CDP(`scripts/cdp-t23.mjs`),改值走字段实例自己的 `getControlled().onChange`。
- 全程**没有点「建期(草稿)」**,两轮流程的非 GET 请求都是 0 条。

## 修前复现(`raw/flow-before.txt`)

三种关法(「取消」键 / Esc / 点遮罩)各走一遍:填期号 → 改截止时间让开奖日期自动带出 → 关掉 → 重开。
**三种关法重开后,期号 / 截止时间 / 开奖日期都还是上一次的值**。控制台 0 条,非 GET 0 条。

## 修后五条(`raw/flow-after.txt`)

| # | 判据 | 结果 |
|---|---|---|
| ① | 取消后重开三框为空(另验 Esc、点遮罩两条关法) | 三种关法重开后都是 `""` |
| ② | 重开后改截止时间,开奖日期照常自动带出 | 截止 2026-10-06 20:00 → 开奖 2026-10-06 |
| ③ | 先手改开奖日期再改截止时间,不被覆盖 | 手改 2026-10-08,再改截止 2026-10-10 19:00 → 开奖仍 2026-10-08 |
| ④ | 控制台零报错(含 `useForm is not connected` / `There may be circular references`) | 0 条 error/warning;deepEqual 误判计数每步 +0 |
| ⑤ | 零非 GET 请求 | 0 条 |

## 列表三维(`raw/layout-*.json`)

test1 没有期次数据,量的是**空态行**。

| 屏宽 | 各列宽(期号 / 状态 / 开盘时间 / 开奖日期 / 截止时间 / 开奖 / 注数 / 投注额 / 派彩 / 盈亏 / 操作) | 横滚 | 空态行高 | 修前 = 修后 |
|---|---|---|---|---|
| 1350 | 79 / 79 / 128 / 128 / 128 / 79 / 79 / 103 / 79 / 79 / 79 | 无(scrollWidth 1037 = clientWidth 1037) | 215 | 是 |
| 1920 | 122 / 122 / 198 / 198 / 198 / 122 / 122 / 160 / 122 / 122 / 122 | 无(1607 = 1607) | 215 | 是 |

表格 `scroll={{ x: true }}`,本单没动。

## 守卫与证伪(`raw/guard-*.txt` · `raw/falsify-*.txt`)

守卫在 `test/lotteryDrawDate.test.ts`「六′」:按花括号配对切出 `onOk={create}` 那个弹窗的 `onCancel`,去掉注释后必须有 `form.resetFields()` 与 `setDrawDateTouched(false)`。

- 修前代码上跑:红,报「取消后不清空:…」。
- 证伪三次(每次新 `cp` 备份,恢复不用 git,恢复后 `cmp` 一致):删掉那一句 / 改成块注释 `/* form.resetFields(); */` / 改成单独一行 `// form.resetFields();` —— 三次都红,报错都点名「取消后不清空」。
- 自检用例钉住:块注释、行注释、`voidForm.resetFields()` 都不算命中。
