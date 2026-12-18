# F8a 出款密钥的**明文**落进审批单 payload(不再加密)

- 判据:`scripts/e2e-lottery-custody-relax-http.ts`(HTTP 层 E2E,实例 3108 指向 betting_test)
- 改坏的地方:`src/lib/custody.ts`
- 恢复:只用改坏前那一刻 `cp` 的字节级备份(恢复命令里没有 `git`);恢复后回读原文 → **已恢复**

## 红在哪几条(要点名被拆掉的那一项,只看退出码不算证伪)

```
❌ T13c 六合彩 / 托管并入放松管控 HTTP E2E 失败: AssertionError [ERR_ASSERTION]: 审批单 payload 里出现了密钥明文
    at main (/Users/luckin/Documents/AI/betting-saas/.claude/worktrees/agent-a0eb61e5ea270afce/scripts/e2e-lottery-custody-relax-http.ts:293:12) {
  generatedMessage: false,
  code: 'ERR_ASSERTION',
  actual: false,
  expected: true,
  operator: '==',
  diff: 'simple'
```

## 汇总

```
  ✓ 本期赔率:调高转审批;批准时已封盘 → 这一项作废并写明,不是整单失败
  ✓ publish:发布立即生效(按原赔率开售)、调高的赔率进审批
  ✓ 国库地址:任何变化转审批、批准前旧值、批准后生效、审计带改前改后
```

末行:EXIT=1
