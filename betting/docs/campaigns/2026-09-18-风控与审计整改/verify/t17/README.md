# T17 证伪与收尾留档(2026-09-19)

每份 `.txt` 是「注入一处破坏 → 跑对应载体 → 红」的原始输出,**末行 `EXIT=1`**;每次注入前先 `cp` 字节级备份,恢复只用 `cp`(恢复命令里没有 `git`),恢复后 `git status` 确认工作树与提交一致。
「单测」列跑的是 `test/auditSameTx.test.ts`(F1 / F4 / F7 另带 `fundsHardening` / `identitySpec`,F8 另带 `fiatRemainder`);「E2E」是服务层 `scripts/e2e-audit-same-tx.ts`(betting_test);「HTTP」是 `scripts/e2e-audit-same-tx-http.ts` 打在本 worktree 起的 `next dev`(betting_test,`PLATFORM_ADMIN_HOST=` 置空)上。

| 编号 | 拆掉了什么 | 单测红在 | E2E / HTTP 红在 |
|---|---|---|---|
| F1 | 调额审计改回事务之后(不带 tx) | 「调额:审计写在业务事务里面」「加钱与扣钱共用事务里那一句」 | ①b 余额没动 · ①c 没有发放留痕 · ①d 没有分录 · ②b/c/d |
| F2 | `creditCryptoTransfer` 去掉 audit 参数的落库(手工补记) | 「creditCryptoTransfer:收 audit 参数,并在自己的入账事务内」 | ④a 审计写失败 → 补记抛错(没抛)· ④b 余额没动 · ④c 没建订单 · ④d 没风控标记 |
| F2b | `creditFiatDeposit` 去掉 audit 参数的落库(确认到账 / 反查 / 结算导入) | 「creditFiatDeposit:收 audit 参数……」 | ⑤a/⑤b/⑤d/⑤e/⑤h · ⑥a–⑥e |
| F3 | 结算导入逐行审计拿掉(退回只记批次) | 「结算导入:逐行一条 settlement.credit……」 | ⑥a–⑥i |
| F4 | 解绑邮箱审计改回事务外并恢复 `.catch(() => {})` | 「解绑邮箱:两条审计都在解绑自己的事务里」(第一版守卫只报「没传 tx」,加强后点名「在解绑事务之外」) | ⑦a 审计写失败 → 解绑抛错(没抛)· ⑦b 邮箱仍在 · ⑦c–⑦f |
| F5 | 调额被拒不再写 `.rejected`(超上限那一条随之消失) | 「调额:服务层的业务拒绝写 user.adjust.rejected」 | ③a–③e |
| F6 | 「被拒审计写失败要吞掉」改成会抛 | 「被拒 / 转审批留痕自己写失败时吞掉、不抛」「writeAuditBestEffort 里出现了 throw」 | ③g · ④o · ⑧b(拒绝本身被审计故障改样) |
| F7 | users 路由:调额转审批不再留痕 | 「调额转审批:提交后写 user.adjust.pending_approval」 | (源码守卫红;HTTP 层 ④ 那组断言没有单独证伪,如实标注) |
| F8 | deposits/[id] 路由:入账函数抛业务拒绝时不再写被拒审计 | 「确认到账 / 冲正 / 反查路由:每一处拒绝返回之前都写被拒」 | — |
| F9 | deposits/[id] 路由:`refuse()` 不再写被拒审计 | — | HTTP:「被拒记一条」0 ≠ 1 |
| F10 | 解绑:核身说明不再交给服务层(`.note` 审计消失) | — | HTTP:`user.email_unbind.note` 0 ≠ 1 |
| F11 | 结算导入:逐行审计不再传给入账函数 | — | HTTP:`settlement.credit` 0 ≠ 1 |

其中「E2E 的注入点」是 `audit.ts` 的 `_setAuditFailureForTest`:让指定动作的审计写入抛错,再逐条数余额 / 订单状态 / 分录 / 发放留痕 / 邮箱。它只在测试里设置,生产代码从不碰。

`closing-checks.txt` 是收尾判绿:提交之后的 worktree 上跑 typecheck · 全量单测 · docs:check · 两条新 E2E,每段末行 `EXIT=`。
