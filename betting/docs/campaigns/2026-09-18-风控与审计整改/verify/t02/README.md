# T02 证伪与判据留档(EliteHubz 三条派彩补报大额中奖)

原始运行输出存为 `.log`(被 .gitignore 忽略,留在执行 worktree 本机);这里提交的是每份证伪的摘要 `.txt`,末行 `EXIT=`。
每份证伪:执行前 `cp` 新鲜备份 → `sed` 改 → 跑守卫 `test/walletFundGates.test.ts`(与 E2E `scripts/e2e-wallet-fund-gates.ts`,betting_test)→ 用备份恢复并 `cmp` 核对字节一致。恢复命令里没有 `git`。

| 编号 | 拆掉的是什么 | 守卫 | 守卫点名 | E2E | E2E 点名 |
|---|---|---|---|---|---|
| f1 | `ehComplete` 新加的 `evaluateBigWin(` 那一行 | EXIT=1 | `elitehubz.ehComplete(完结…):登记为报大额中奖,函数体里却没有 evaluateBigWin(` | EXIT=1 | `㉑a 完结:应落 1 条大额中奖标记,实际 0 条` |
| f2 | `ehResettle` 新加的那一行 | EXIT=1 | `elitehubz.ehResettle(重新结算…):…没有 evaluateBigWin(` | EXIT=1 | `㉑b 重新结算:应落 1 条…实际 0 条` |
| f3 | `ehRefund` Type 8 Adjust 分支新加的那一行 | EXIT=1 | `elitehubz.ehRefund(/refund Type 8 Adjust 正数入账):…没有 evaluateBigWin(` | EXIT=1 | `㉑c Type 8 Adjust 正数:应落 1 条…实际 0 条` |
| f4 | 登记表 `ehWin` 行 `bigWinGate` 改成 `gate: false` | EXIT=1 | `elitehubz.ehWin(派彩…):方向是局内派彩,却表态不报大额中奖` + 前置断言(表态报的行数 < 6) | — | — |
| f5 | 真文件删 `ehWin` 那一句(派单第 4 节第一条) | EXIT=1 | `elitehubz.ehWin(派彩…):…没有 evaluateBigWin(` | EXIT=1 | `㉓ 派彩:应落 1 条…实际 0 条` |
| f6 | 把调用塞进 `ehComplete` 的重放分支 `if (existing) { … }` 里 | EXIT=1 | `…evaluateBigWin( 排在幂等短路之前(或长在重放分支里)` | EXIT=1 | `㉑a 完结:同一回调重放又落了一条大额中奖标记` |
| f7 | 退款族也报(条件去掉 `isAdjustPositive &&`) | **EXIT=0(按设计)** | 静态守卫对 `ehRefund` 退款族那一行走「同一 fn 多行」口子,看不见 | EXIT=1 | `㉒c 取消整局退回本金 $1500 报了大额中奖` |

f7 不是漏证:它证明的是分工 ——「同一函数里另一支没被误报」这一半由 E2E ㉒c 承担(`test/providerCreditSteps.ts` 文件头写明),静态守卫在这里恒绿是已知口子。

f4 / f5 里 `①ᵇ 检查器本身会红:真实 ehWin 拿掉那一句…` 那条 fixture 也跟着红,是连带(f4 那一行已改成不报;f5 那一句已经被真删,fixture 切不到),不是被拆的那一项。

## 「重放不多落」为什么能证伪

大额中奖按玩家去重(窗口内已有一条未处理的就不再落)。E2E 重放前先把首条标记置为已处理,否则即便重放路径又调了一次,去重也会把它吞掉,断言测不出任何东西。f6 证明置为已处理之后这条断言真的会红。
