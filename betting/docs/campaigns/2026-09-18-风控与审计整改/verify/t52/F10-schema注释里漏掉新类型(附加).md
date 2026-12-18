# F10 · schema注释里漏掉新类型(附加)

- 拆法:`prisma/schema.prisma` 的 `RiskFlag.type` 行内注释里去掉 `split_withdrawal`。
- 恢复:cp <文件> t52-bak-<轮次>.log(改前同一条命令里备份)→ 跑完 `cp` 回去 → `cmp` 确认字节相同,恢复命令里没有 git。
- 原始全量输出(worktree 内,`*.log` 已被忽略):`t52-F10-unit-run1.log`

## 单测 `test/riskFlagSchemaComment.test.ts`

`# tests 3 / # pass 2 / # fail 1`;红的用例:

- **T21 ① RiskFlag 有可空无默认值的 lastHitAt,且 type 注释列全了会写入的类型**
  ```
  Expected values to be strictly deep-equal:
  + actual - expected
  
  + [
  +   'type 的注释里没有列出「split_withdrawal」—— 登记表里加了一种告警,schema 注释没跟上'
  + ]
  - []
  ```

## 核对:红点名的正是被拆的那一项

「type 的注释里没有列出「split_withdrawal」—— 登记表里加了一种告警,schema 注释没跟上」。键取自 `RISK_TYPE_LABELS` 的真实 `Object.keys`,加一种类型忘了改注释会当场红。

EXIT=1
