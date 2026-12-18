# F6 · 服务端zod整组去掉拆单

- 拆法:`src/app/api/admin/tenant/route.ts` 的 `risk` zod 里删掉整行 `splitWithdrawal: z.object(…)`(z.object 默认剥掉未声明的键,页面保存后被静默丢弃)。
- 恢复:cp <文件> t52-bak-<轮次>.log(改前同一条命令里备份)→ 跑完 `cp` 回去 → `cmp` 确认字节相同,恢复命令里没有 git。
- 原始全量输出(worktree 内,`*.log` 已被忽略):`t52-F6-unit-run1.log`

## 单测 `test/riskRulesZod.test.ts` + `test/splitWithdrawal.test.ts`

`# tests 28 / # pass 25 / # fail 3`;红的用例:

- ****RiskRules 类型的每个键都必须出现在租户 PUT 的 risk zod 里**(少一个 = 静默丢弃)**
  ```
  'risk.splitWithdrawal 不在 PUT 的 zod 里 —— 运营在风控规则页改了会被静默丢弃,界面显示已改而闸按默认值在跑'
  ```
- ****每个场景的子键也要逐个声明**(整块在、子键漏 = 同一个静默丢弃)**
  ```
  'risk.splitWithdrawal 整块不在 zod 里'
  ```
- **⑩ zod 的上下限与读侧夹值是同一组常量(zod 放行的值不会被读侧悄悄改成别的数)**
  ```
  'PUT 的 zod 里没有 risk.splitWithdrawal 整组 —— 运营在风控规则页改了会被静默丢弃'
  ```

## 核对:红点名的正是被拆的那一项

既有守卫「RiskRules 类型的每个键都必须出现在租户 PUT 的 risk zod 里」红,文案「risk.splitWithdrawal 不在 PUT 的 zod 里 —— 运营在风控规则页改了会被静默丢弃」;「每个场景的子键也要逐个声明」与本单加的 ⑩ 也红。键清单由 `RiskRules` 类型推出来,新加一组自动被守卫盯住,不靠手写清单。

EXIT=1
