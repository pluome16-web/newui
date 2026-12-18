# F3b · 放行写宽一档:数字也放行

- 拆的位置:`src/lib/configAudit.ts 第 382 行`(改前 `cp` 字节级备份,恢复用备份 + `cmp` 一致,恢复命令里没有版本控制命令;回读注入点已还原)
- 跑法:`node scripts/heavy-gate.mjs 单测 -- tsx --test test/configAuditFmt.test.ts`(F2 / F6 另带 `test/riskPolicySpec.test.ts`)
- 原始日志:`F3b-放行过头-数字也放行.log`(被忽略,留在 worktree;**末行 `EXIT=1`**)

## 红的用例

- 6 - ② 真敏感键的对象 / 数组 / 数字值仍脱敏;布尔放行不许放宽到别的类型

## 错误文案(点名的正是被拆的那一项)

- 数字值仍脱敏(只放行布尔,数字是有意保守)
