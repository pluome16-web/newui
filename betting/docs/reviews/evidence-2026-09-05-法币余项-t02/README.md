# T02 证伪与验证留档(2026-09-05)

战役 `docs/campaigns/2026-09-05-法币余项/task-02-测试覆盖缺口与日志分流.md`,覆盖 FP-09 / FP-10 / FP-14。

**全部在独立 worktree 里跑**(`git worktree add --detach` @ `8c62536` + 软链 node_modules),
主工作树里别人的在途文件一个都没动(T01 当时正在改 `deposits.ts` / `sgpaySpec.ts` /
`fiatAlerts.ts` / `DepositForm.tsx`)。每个证伪各 `cp` 一份新备份、用完即弃、恢复不用 `git`
(纪律 ②⁵),恢复后逐条 grep 回读确认。

## 绿

| 文件 | 内容 |
|---|---|
| `e2e-fiat-sgpay-绿.txt` | 新增三组 + `lastSubmitError` 第二档之后 **43 组全过**(改前 35) |
| `npm-test.txt` | `# tests 2830 / # pass 2830 / # fail 0`(第二轮,含 `deposits.ts` 那处修复) |
| `test-rewards.txt` | 聚合器 **60 步绿**(含 typecheck / 单测 / SGPay E2E);**HTTP 段未跑** —— worktree 里没有 `.next`,而主树不许 build、worktree 里 build 会经 `prisma generate` 动到软链过来的共享 `node_modules`。HTTP 段的四条(营销活动 / 营销预算 / cryptogame / EliteHubz / 供应商关闭)与本单触碰面不相交 |
| `docs-check.txt` | 通过(91 模型 / 183 路由 / 293 lib) |

## 证伪(每条注入一处破坏,单独跑,必须红在**自己那条**断言上)

| 文件 | 注入的破坏 | 红在哪条 |
|---|---|---|
| `falsify-fp10-normalizeMid.txt` | `sgpayCallback.ts` 拆掉一侧 `normalizeMid`(任务单点名的那一手) | 「数字型 mid 的回调被拒了 —— 生产上这一条等于『全部真回调被拒』」 |
| `falsify-fp14a-同一句日志.txt` | 两支写回同一句日志 | 「『订单在、但不是 sgpay 单』仍被写成『订单不存在』」 |
| `falsify-fp14b-应答分岔.txt` | 让对外应答按两支分岔 | 「应答分岔就是一个订单号存在性探测口」 |
| `falsify-fp09a-不记lastSubmitError.txt` | 建单 HTTP 失败时不写 `lastSubmitError` | 「接口算出的 retryable 恒为 false,那颗按钮永远不出现」 |
| `falsify-fp09b1-成功后不清lastSubmitError.txt` | 拿到表单后不清失败标记 | 「页面会同时显示表单与『获取失败』」 |
| `falsify-fp09b2-重试不真下单.txt` | `retrySgpayOrder` 不调 `submitSgpayOrder` | 「重试没有真的向 SGPay 重下一单」 |
| `falsify-fp09c1-重试漏归属闸.txt` | 查单 where 去掉 `userId` | 「Missing expected rejection」(别的玩家能重下这张单) |
| `falsify-fp09c2-重试漏状态闸.txt` | 去掉 `status !== 'CREATED'` 那道闸 | 「Missing expected rejection」(已到账的单还能再下) |
| `falsify-fp09d-10105不置pendingForm.txt` | 10105 分支不置 `pendingForm` | 「玩家端拿不到『订单处理中』这一态」 |
| `falsify-fp09e-拒单不标FAILED.txt` | 通道拒单后不标 FAILED | 「玩家页显示『待支付』,而这张单永远不会有人付」 |
| `falsify-接线-deposit.txt` | **建单响应**那个路由的 `retryable` 去掉 `lastSubmitError` 项 | 只红那一个路由名 |
| `falsify-接线-deposits.txt` | **列表**那个路由同上 | 只红那一个路由名 |

最后两行是分开跑的:两个路由各写了一遍同一个表达式,合成一条 `some` 的话删掉其中一处照样绿
(纪律 ②⁷)。

## 第二轮:`lastSubmitError` 恒记 '400'(PO 当日拍板一并修掉)

补 FP-09 时被自己的断言打红查出来的:`deposits.ts` 建单失败处写的是 `String(e.status)`,而
`SgpayHttpError` 自己没有 `status` 字段 —— 拿到的是基类 `DomainError` 的 HTTP 状态码,
**超时 / 网络错 / 对方 500 一律记成 `'400'`**。玩家侧看不出来(`retryable` 只判非空),
坏的是排查:timeout 那一档最该被认出来,它意味着单子很可能已经在 SGPay 侧建好了、
重下会撞 10105。改成 `String(e.reason)`,并把 E2E 的期望值同步。

`deposits.ts` 当时正被 T01 改着(第 25 / 696 / 712 行),所以**只把我这一处 hunk
`git apply` 进 worktree、也只把这一处 `git apply --cached` 进索引** —— T01 的三处改动
全程没进过我的任何一次运行,也没进我的提交。

| 文件 | 注入的破坏 | 红在哪条 |
|---|---|---|
| `falsify-fp09a1-写回e.status.txt` | 改回 `String(e.status)` | 「stub 回的是 HTTP 500,这一格却不是」 |
| `falsify-fp09a2-只认数字档位.txt` | `typeof e.reason === 'number' ? e.reason : e.status`(「把这一格归一成数字」那派写法) | **只红在第二档**「连接被掐断记的不是 network」,500 那一档照过 |

第二条就是**两个档位各自承重**的证明:只钉 500 的话,「记 HTTP 状态码」与「记失败类别」
两种写法都能给出一个数字、分不开,而真正承重的恰恰是 timeout/network 那一类。
E2E 的假网关为此加了第四种形态 `hangup`(一个字节不回、直接掐连接)。

## 一次自己的失误(留档)

第二轮往新 worktree 拷文件时,把主树里 **T01 在途的** `test/depositFiatFlow.test.ts` 一起拷了进去
(他们为 FP-13 把二维码那格抽成了组件、同步改了锚点),而配套的 `DepositForm.tsx` 没拷 ——
于是 `npm test` 红 1 条,报错指向「qrCodeUrl 没有交给二维码组件渲染」,与本轮改动毫无关系。
把那个文件退回 HEAD 后 2830/2830 绿。
**判据:往 worktree 拷验证材料时,只拷自己动过的文件 —— 「顺手多拷一个」会把别人半成品的
一半带进来,而红出来的地方指向别处。**
