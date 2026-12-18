# T02 · 法币余项修复批 B:测试覆盖缺口 + 日志分流(FP-09/10/14)

> 粘进**新会话**第一条消息。自包含。盘点快照 `docs/inventory/audit-2026-09-04-法币充值.md`(冻结,不回改)。

## 1. 背景

法币充值盘点余项里,这三条是同一族:**代码大概率是对的,但没有任何东西会在它变错时变红**。
同战役 task-01 在改玩家可见面与后台监控面,触碰面与本单不相交 —— **别碰它的文件**。

## 2. 范围(三条)· 明确不做

### FP-09 🟡 E2E stub 备好的三种形态一次都没被用上

`scripts/e2e-fiat-sgpay.ts` 定义了 `type CreateMode = 'url' | 'card' | '10105' | 'reject' | 'http500'`,
而全部赋值只用了 `'url'` / `'card'` —— 后三种**零赋值**。于是这四样一条 E2E 都没走过:

| 没覆盖的 | 玩家看到的那一态 |
|---|---|
| 下单 HTTP 超时/500 → `lastSubmitError` | 「支付信息获取失败(可重试)」 |
| 下单回 `10105` → `pendingForm` | 「订单处理中(占位,不可重试)」 |
| 下单被通道拒(如 `10107`)→ 标 FAILED + `failReason` | 建单直接报错 |
| **`retrySgpayOrder` 整个函数** | 那颗「重新获取支付信息」按钮 |

`test/depositFiatFlow.test.ts` 钉的是**源码结构**(「文件里有 `order.retryable` 这个分支」),
不执行也不渲染 —— 按纪律 ②⁗ 它证明不了接线。
**盘点会话已在浏览器里手工走通这四条、没发现缺陷** —— 所以这是覆盖缺口不是 bug,
但下一个人改 `submitSgpayOrder` 的错误分支时没有任何东西会红。
**做**:三个 mode 已经写好,补三组断言,并覆盖 `retrySgpayOrder`。

### FP-10 🟡 没有任何测试证明真回调的数字型 mid 能被收下

`normalizeMid` 存在的**全部理由**写在 `src/lib/sgpaySpec.ts:86`:文档字段表标 Number、示例是字符串,
**严格比对会拒掉全部真回调**。而端到端只测了**反方向**(构造数字 mid → 断言 400)。
正方向只有纯函数单测。**把 `sgpayCallback.ts` 那一行两侧的 `normalizeMid(...)` 拆掉一个,
28 组 E2E 照样全绿** —— 而那个故障形态正是「全部真回调被拒」。
**做**:加一组「配置 mid 为纯数字串 + 回调发数字型 mid → **入账成功**」的 E2E。

### FP-14 ⚪ 回调日志把两种情况说成同一种

`src/lib/sgpayCallback.ts:70` 判据是 `!order || order.channel !== SGPAY_CHANNEL`,而日志一律写
「回调指向不存在的订单」。E2E 互斥那组跑的时候就打了这一行 —— 那笔订单**存在**,只是 mock 单。
联调时看到这行会往「单号丢了」的方向查。**做**:两种情况分开记(`订单不存在` / `订单存在但不是 sgpay 单`),
并各配一条 E2E 断言。

**不做**:不改任何入账判定 · 不动 task-01 的文件(`DepositForm.tsx` · `DepositsClient.tsx` ·
`adminDepositList.ts` · `fiatPay.ts` · `SgpayConfigTab.tsx` · `deposits.ts`)· 不推远端。

## 3. 交付物

`scripts/e2e-fiat-sgpay.ts` 新增用例组 · `src/lib/sgpayCallback.ts` 日志分流 ·
必要时 `test/depositFiatFlow.test.ts` 补接线断言 · `docs/CHANGELOG.md` 一条 · 证伪留档。

## 4. 完成判据

1. **新增断言逐条独立、逐条证伪**。FP-10 那条的证伪就是盘点里给的手法:
   **把 `sgpayCallback.ts` 里两侧 `normalizeMid(...)` 拆掉一个 → 新用例必须红**
   (拆之前它是全绿的,这正是这条要补的理由);
2. FP-09 三组各自走**真实的 `submitSgpayOrder` / `retrySgpayOrder`**,不是直接断言状态字段 ——
   直接构造状态等于又写了一条源码级断言(纪律 ②‴:要有一条用例真的走到那一行);
3. FP-14 两种情况**各钉一条**,不许合并成「日志里出现过这两个词之一」(纪律 ②⁷);
4. 源码守卫**保留不删**(两条并存:一条防写法退化,一条防接线断),并互相写一句指向对方的注释 ——
   否则下一个人会把其中一条当冗余删掉;
5. `npm run typecheck` + `npm test` 绿;
6. **`npm run test:rewards` 跑通一次并留档**(它自己带库址与夹具)。
   ⚠️ 2026-09-04 实撞:手拼 `DATABASE_URL` 时 zsh 把 `?` 当通配符、替换没生效,
   差点让 E2E 打到生产库(被脚本自己的红线断言挡下)。**别手拼,用聚合器。**
   HTTP 段若因构建比源码旧而跑不到,**明写进回报,不许静默缺项**。

## 5. 文件触碰面

`scripts/e2e-fiat-sgpay.ts` · `src/lib/sgpayCallback.ts` · `test/depositFiatFlow.test.ts` ·
`docs/CHANGELOG.md` · 证伪留档目录。**task-01 的文件一个都不碰。**

## 6. 规矩摘要

提交只 `git add` 自己动过的路径(**禁 `-A`**)· 不 push · 数据库只 `betting_test` ·
**主工作树不 `npm run build`** · **验证/证伪一律独立 worktree,主树里别人的在途文件一个都不动(含 `git stash`)** ·
别人在途文件引起的文档漂移不修也不 `docs:sync` · 采证 `cmd > f 2>&1; echo "EXIT=$?"`,**不用 `| head`** ·
汇报带取数命令与自曝。

## 7. 验收方式

PO 看两样即可,不单开验收会话:① 证伪原始输出(尤其 FP-10 那条:拆掉一侧 `normalizeMid` 必须红);
② `npm run test:rewards` 的 `EXIT=0` 与步骤数。
