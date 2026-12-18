# T05 · 给「轮询反查回来但入账被拒」补一条行为用例(FP-02 接线)

> 粘进**新会话**第一条消息。自包含。小单,预计一轮。

## 1. 背景

法币充值修复批(`e10a9ae`)给「入账被 fail-closed 拒掉」补了信号:审计 + 站内告警 + 订单上留痕
(`markFiatCreditRejected`)。**回调那条路已有行为用例**(`scripts/e2e-fiat-sgpay.ts` 第 ⑪ 段
「入账被拒要叫人(FP-02)」,断言站内信真发出、订单 `metadata.creditBlocked.reason` 真落库)。

**轮询那条路只有源码级断言**:`test/fiatDepositSignals.test.ts:83`「FP-02 轮询路径:同一处理」——
它做的是 `regionFrom(...)` 切出 `DepositError` 分支、`assert.match(branch, /markFiatCreditRejected\(\{/)`。

按纪律 ②⁗:**抽出纯函数/共享函数之后,必须再补一条钉住调用点的断言** —— 源码守卫能证明这个符号
出现过,永远证明不了它此刻被正确接上了。函数写对、接错地方,故障形态一模一样(卡单零信号)。
G2 验收会话点名了这条(第 3 问),PO 2026-09-04 拍板补。

## 2. 范围 · 明确不做

**做**:在 `scripts/e2e-fiat-sgpay.ts` 里加一组用例,走**真实轮询函数** `pollSgpayOrders()`,
构造「反查回来是 succeeded,但报文里的金额/牌价我方读不了 → `creditFiatDeposit` 抛 `DepositError`」,
断言三件副作用都发生了、且 `via` 是 `'poll'` 而不是 `'webhook'`。

**不做**:不改产品代码(除非发现接线真的断了 —— 那种情况停下来回报,别自行扩大范围)·
不动回调那条路的既有用例 · 不删源码守卫(两条并存:源码守卫防写法退化,行为用例防接线断)·
不推远端。

## 3. 怎么造这个场景(现成材料都在)

- 轮询入口:`pollSgpayOrders(new Date())`,脚本第 361 行已经在用(第 ⑩ 段)。
- 假 SGPay 的 stub 已在脚本里(第 79 行附近按路径分路应答)。让**查询接口**回
  `code: 200 / status = 支付成功`,但把金额字段做成我方读不了的形态 ——
  `receivedAmount: s(res.data!.actual_amount)`(`sgpayPoll.ts:112`)那一路,
  缺失或非法就会走 fail-closed。**具体用哪种畸形值,照回调那条路第 ⑪ 段用的同一种**,
  两条路的触发因保持一致才好对照。
- 拒绝分支在 `sgpayPoll.ts:142`(`if (e instanceof DepositError)`)。

## 4. 断言什么(四条,逐条独立)

| # | 断言 | 为什么单独钉 |
|---|---|---|
| 1 | 订单 `metadata.creditBlocked.reason` 是字符串,且 **`.via === 'poll'`** | `via` 是两条路唯一的区分位;不钉它的话,回调那条路的留痕能让本用例误绿 |
| 2 | 该租户收到一条站内告警(`sendToTenantOperators` 的落库行),**未读** | 「只写审计不算叫人」正是 FP-02 本身 |
| 3 | 审计里有 `sgpay.callback.creditRejected` 且 `metadata.via === 'poll'` | 三件副作用要各钉各的,不许合并成「至少有一样发生了」(纪律 ②⁷) |
| 4 | 该轮 `sum.errors >= 1` 且**订单没有被入账**(状态未变 CREDITED、余额未动) | 防「叫人叫了但钱也发了」这种更糟的形态 |

## 5. 完成判据

1. 四条断言各自独立,**逐条证伪**:把 `markFiatCreditRejected(...)` 那一行注释掉 → 1/2/3 必须红;
   把 `via` 改成 `'webhook'` → 1 和 3 必须红。**证伪要新鲜 `cp` 备份,恢复不许用 `git checkout/restore/stash`**;
2. 用例跑在**真实的 `pollSgpayOrders`** 上,不是直接调 `markFiatCreditRejected`
   —— 直接调等于又写了一条源码级断言(纪律 ②‴:要有一条用例真的走到那一行);
3. 夹具跑完清干净(本脚本已有清理段,照它的做法);
4. `npm run typecheck` + `npm test` 绿;
5. **`npm run test:rewards` 跑通一次并留档**(它会带上库址与夹具,比手拼环境变量稳)——
   ⚠️ 2026-09-04 实撞:手拼 `DATABASE_URL` 时 zsh 把 `?` 当通配符,替换没生效,
   差点让 E2E 打到生产库(被脚本自己的红线断言挡下)。**别手拼,用聚合器。**

## 6. 文件触碰面

`scripts/e2e-fiat-sgpay.ts`(加一段)· `docs/CHANGELOG.md` 一条 ·
若留档则 `docs/reviews/evidence-2026-09-04-资金补验/`。**产品代码不动。**

## 7. 规矩摘要

提交只 `git add` 自己动过的路径(**禁 `-A`**)· 不 push · 数据库只 `betting_test` ·
**主工作树不 `npm run build`** · **验证/证伪一律在独立 worktree,主树里别人的在途文件一个都不动(含 `git stash`)** ·
别人在途文件引起的文档漂移不修也不 `docs:sync` · 汇报带取数命令与自曝。

## 8. 验收方式

PO 看两样即可,不单开验收会话:① 五处证伪的原始输出(注释掉那行 → 三条红;改 `via` → 两条红);
② `npm run test:rewards` 的 `EXIT=0` 与步骤数。
