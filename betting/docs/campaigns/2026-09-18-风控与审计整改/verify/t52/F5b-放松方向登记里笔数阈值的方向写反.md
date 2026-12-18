# F5b · 放松方向登记里笔数阈值的方向写反

- 拆法:`src/lib/configAudit.ts` 的 `RISK_LEAVES.splitWithdrawal.minCount` 的 `dir: 'up'` 改成 `dir: 'down'`。
- 恢复:cp <文件> t52-bak-<轮次>.log(改前同一条命令里备份)→ 跑完 `cp` 回去 → `cmp` 确认字节相同,恢复命令里没有 git。
- 原始全量输出(worktree 内,`*.log` 已被忽略):`t52-F5b-unit-run1.log`

## 单测 `test/controlWeakening.test.ts` + `test/splitWithdrawal.test.ts`

`# tests 107 / # pass 103 / # fail 4`;红的用例:

- **① 资金闸登记表每一项都有方向,且与本文件独立写出的期望方向逐项一致**
  ```
  risk.splitWithdrawal.minCount 的方向与期望不一致(登记 down,期望 up)
  
  'down' !== 'up'
  
  ```
- **② risk.splitWithdrawal.minCount(调高算松):松的方向被判为放松,紧的方向不判**
  ```
  risk.splitWithdrawal.minCount:5 → 10 应恰好判出这一项放松
  + actual - expected
  
  + []
  - [
  -   'risk.splitWithdrawal.minCount'
  - ]
  ```
- **⑤ 截断:放松项排在 41 条之后也不被截掉,判定读的是完整差异**
  ```
  判定应恰好只判出那一条放松(其余都是收紧)
  + actual - expected
  
    [
  +   'risk.splitWithdrawal.minCount',
      'withdrawal.whitelistOnly'
    ]
  ```
- **登记 ⑤ RISK_LEAVES(放松方向):三个叶子逐个登记,方向 enabled 关 = 放松 · minCount 调大 = 放松 · windowHours 调小 = 放松**
  ```
  笔数阈值调大该算放松
  
  'down' !== 'up'
  
  ```

## 核对:红点名的正是被拆的那一项

「risk.splitWithdrawal.minCount 的方向与期望不一致(登记 down,期望 up)」「risk.splitWithdrawal.minCount:5 → 10 应恰好判出这一项放松」(把笔数从 5 调到 10,放松判定漏判)、「笔数阈值调大该算放松」—— 都点名了 `minCount`。期望方向写在用例文件里、不从登记表读(纪律 ②ᵉ),所以翻反登记表时用例不会跟着翻。

EXIT=1
