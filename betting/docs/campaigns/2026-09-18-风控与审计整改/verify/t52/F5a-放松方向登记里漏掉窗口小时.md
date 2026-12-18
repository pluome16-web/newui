# F5a · 放松方向登记里漏掉窗口小时

- 拆法:`src/lib/configAudit.ts` 的 `RISK_LEAVES.splitWithdrawal` 里删掉 `windowHours` 一条(漏登记一个叶子)。
- 恢复:cp <文件> t52-bak-<轮次>.log(改前同一条命令里备份)→ 跑完 `cp` 回去 → `cmp` 确认字节相同,恢复命令里没有 git。
- 原始全量输出(worktree 内,`*.log` 已被忽略):`t52-F5a-unit-run1.log`、`t52-F5a-typecheck-run1.log`

## 单测 `test/controlWeakening.test.ts` + `test/splitWithdrawal.test.ts`

`# tests 107 / # pass 103 / # fail 4`;红的用例:

- **① 反向:本文件的方向表里每一项都在登记表里(没有多登记 / 漏登记)**
  ```
  'risk.splitWithdrawal.windowHours 在期望表里,不在登记表里'
  ```
- **① 风控规则的每个叶子(由 RISK_RULE_DEFAULTS 现算)都登记了方向;登记表里的 risk.* 也没有多出来的**
  ```
  '风控叶子 risk.splitWithdrawal.windowHours 没登记方向 —— 规则里新加一项而登记表没跟上'
  ```
- **② risk.splitWithdrawal.windowHours(调低算松):松的方向被判为放松,紧的方向不判**
  ```
  risk.splitWithdrawal.windowHours:72 → 24 应恰好判出这一项放松
  + actual - expected
  
  + []
  - [
  -   'risk.splitWithdrawal.windowHours'
  - ]
  ```
- **登记 ⑤ RISK_LEAVES(放松方向):三个叶子逐个登记,方向 enabled 关 = 放松 · minCount 调大 = 放松 · windowHours 调小 = 放松**
  ```
  回看窗口调短该算放松
  + actual - expected
  
  + undefined
  - 'down'
  
  ```

## `npm run typecheck`(退出码 2,tsc 的非零码)

```
src/lib/configAudit.ts(169,3): error TS2741: Property 'windowHours' is missing in type '{ enabled: { label: string; fmt: "bool"; dir: "off"; }; minCount: { label: string; fmt: "raw"; dir: "up"; }; }' but required in type '{ enabled: { label: string; fmt: Fmt; dir: Direction; }; minCount: { label: string; fmt: Fmt; dir: Direction; }; windowHours: { label: string; fmt: Fmt; dir: Direction; }; }'.
```

## 核对:红点名的正是被拆的那一项

tsc:`Property 'windowHours' is missing in type …` —— 漏登记一个叶子编译不过,点名 `windowHours`;单测:「风控规则的每个叶子(由 RISK_RULE_DEFAULTS 现算)都登记了方向」「risk.splitWithdrawal.windowHours(调低算松)」「登记 ⑤ RISK_LEAVES」都红,点名了这个叶子。

EXIT=1
