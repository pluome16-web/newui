# task-06 · 轮询补单入账也记下付款人姓名

> 战役:法币充值支付(`docs/campaigns/2026-09-02-法币充值支付/plan.md`,决策 D8)。
> 本单自包含,可直接粘进新执行会话。PO 2026-09-10 拍板:**生产验收前补上**。

## 1. 背景

SGPay 法币代收已接入(代码在本地 master)。一笔充值有两条入账路:SGPay **回调**,
或回调没到时我方**轮询**查询接口补单。后台充值详情有一格「付款人」。

2026-09-10 指挥官只读查了本地联调的两笔真金:
- ¥2000 走回调:报文带 `payer_name`,后台「付款人」正常显示;
- ¥1000 走轮询:查询接口实际返回了**文档字段表里没有的 `pay_name`**(键名和回调不一样),
  值有,也已经进了订单留痕快照 —— 但轮询入账代码没读它,后台「付款人」显示「—」。

不影响钱(金额/账本都对),影响追溯:靠轮询补进来的单,运营看不到是谁付的。
E2E 没抓到,是因为测试用的模拟 SGPay 按文档造查询响应,没有这个字段。

## 2. 范围 + 明确不做

**做**:
- `src/lib/sgpayPoll.ts` 约 114 行:轮询入账传给 `creditFiatDeposit` 的 `gatewayMeta` 加上
  `payerName`,取值 `pay_name`,缺失时再看 `payer_name`(两个键名都认,谁有值用谁);
- `src/lib/sgpayCallback.ts` 约 151 行:回调这边同样两个键名都认(`payer_name` 优先,
  缺失再看 `pay_name`)—— 防 SGPay 哪天在回调里也换成另一个键名;
- `scripts/e2e-fiat-sgpay.ts`:模拟 SGPay 的查询响应(约 80 行)补上 `pay_name`,
  并加断言:**轮询入账的单,后台详情能读到付款人**;回调那组已有 `payer_name`,
  补一条断言确认它仍然被记下;
- 文档:`docs/法币充值/README.md` §4 查询接口加一句「实测响应多一个文档未列的 `pay_name`
  (付款人姓名,键名与回调的 `payer_name` 不同)」;`docs/CHANGELOG.md` 一条;
  联调记录 `docs/campaigns/2026-09-02-法币充值支付/liantiao-record.md` 问题清单补一条 P8(已修)。

**明确不做**:
- 不动任何金额、状态、幂等逻辑 —— 本单只多记一个展示字段;
- **不做存量回填**:受影响的只有本地联调那一笔 ¥1000,是测试数据,且原值还在快照里可查;
- 不改后台页面(`DepositsClient` 读的 `payerName` 路径不变,写对了它就自动显示);
- 付款人姓名**不许下发玩家端**(玩家接口的白名单字段不动);
- 不推远端。

## 3. 交付物

1. 上面两处代码 + E2E 改动,提交进**本地 master**;
2. README / CHANGELOG / 联调记录 P8 三处文档;
3. 收尾汇报:提交号 + 证伪记录(见第 4 节第 3 条)。

## 4. 完成判据

- [ ] `npm run typecheck` && `npm test` && `npm run docs:check` 全绿(**用退出码判,不截断输出**);
- [ ] SGPay E2E 在 `betting_test` 上跑全过,且组数比原来多(新断言真的加上了);
- [ ] **证伪**:把轮询那处的 `payerName` 临时删掉,新断言必须红;恢复后绿。
      改之前先 `cp` 字节级备份,恢复只用这份备份,恢复命令里不许出现 `git`;
- [ ] 两处代码都是「两个键名都认」,不是只换成另一个键名;
- [ ] `git log master -1` 是本单的提交;未发生 push。

## 5. 文件触碰面

`src/lib/sgpayPoll.ts` · `src/lib/sgpayCallback.ts` · `scripts/e2e-fiat-sgpay.ts` ·
`docs/法币充值/README.md` · `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-法币充值支付/liantiao-record.md`。
**越界即停、先报后动**:要碰这张表以外的文件,先停下报 PO。

## 6. 规矩摘要

- **并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A` / `git add .`**;
  不认识的路径不碰;禁裸 `git stash`。本地 master 上常有别的战役在提交,开工前 `git log -3` 看一眼。
- **落在哪**:本单要赶在生产验收前进 master,**适合在本地主工作树直接做、直接提交到 master**。
  如果你被开在 `.claude/worktrees/` 下的独立工作树里:在分支上做完,收尾时合回本地 master,
  再删掉分支和工作树目录(合入本地 master 已由 PO 授权,见战役决策 D8);**推送一律不做**。
- **敏感目录**:动 `src/lib/` 前先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`
  (本单不碰金额,但入账函数在那个目录,读一遍防误伤)。
- **E2E 只打 `betting_test`**:库址从主检出的 `.env` 推导、库名换成 `betting_test`(聚合器同款做法);
  绝不碰 `betting` 生产库。
- 付款人姓名是个人信息:只进订单留痕和后台,不进日志、不进玩家接口。

## 7. 验收方式

- 谁验:指挥官核验(读 diff、复跑 E2E、查证伪记录);
- 条款:本单第 4 节;
- 不需要开浏览器 —— 后台那一格读的路径没变;生产验收时 PO 顺带看一眼轮询单的「付款人」。
