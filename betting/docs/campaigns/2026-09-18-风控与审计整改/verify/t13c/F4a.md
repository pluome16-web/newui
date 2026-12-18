# F4a 审批执行时不取 LotteryConfig 行锁(只剩 advisory 锁,行在时与别的写者不互斥)

- 判据:`npm test` 的 `test/lotteryCustodyRelax.test.ts`(经本机重活闸,未绕过)
- 改坏的地方:`src/lib/lotteryConfigStore.ts`
- 恢复:只用改坏前那一刻 `cp` 的字节级备份(恢复命令里没有 `git`);恢复后回读原文 → **已恢复**

## 红在哪几条(要点名被拆掉的那一项,只看退出码不算证伪)

```
not ok 30 - ⑤ 审批执行器:按前缀分派,六合彩两类各自在自己那一行的锁内比对
    error: '模板写入口没有取行锁'
```

## 汇总

```
# tests 33
# pass 32
# fail 1
```

末行:EXIT=1
