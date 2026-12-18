# task-04 · 法币充值玩家端支付流

> 战役:法币充值支付(`docs/campaigns/2026-09-02-法币充值支付/plan.md`)。
> 本单自包含,可直接粘进新执行会话。
> **规格 = 已批准的 PRD §3.7 / §4**:`docs/prd/2026-09-02-fiat-deposit-sgpay.md`(冻结;
> 与代码现实打架不许自行改 PRD,报 PO 转指挥官裁决)。

## 1. 背景

task-03 已交付 SGPay 服务端整条链(分支 `claude/fiat-sgpay-impl`,至 `5bdc6da`,
指挥官已验收:三绿 + E2E 28 组全过)。玩家侧接口已就位:
`/api/wallet/deposit` GET 下发通道清单(含限额),`/api/wallet/deposits` 按单查询
(findOwnTx,白名单字段:payForm/通道/`expiresAt`/锁定牌价)。
本任务把玩家端充值页的法币段从 mock 表单重做成真实 SGPay 支付流。

**工作位置**:直接在既有工作树
`/Users/luckin/Documents/AI/betting-saas/.claude/worktrees/fiat-payment-material-intake-37ffc8`
(分支 `claude/fiat-sgpay-impl`)继续,提交叠在 task-03 之上。
⚠️ **不合 master、不 push**(战役决策 D6),收尾报提交号。

## 2. 范围 + 明确不做

**做**(PRD §3.7 全部 8 条 + §5 玩家端三行):
- `src/components/wallet/DepositForm.tsx`:法币段重做 —— 通道选择(服务端下发,未启用不出现)、
  金额输入 + 锁定牌价与预计 USD 展示、**支付视图六态**(url 跳转 / 指引型逐项复制+二维码+
  `pay_amount` 大字+缺项渲「—」/ 支付信息获取失败(可重试同 order_no)/ 订单占位中(不给重试)/
  FAILED(原因+重开)/ 超时(「若已付款到账后会自动入账」));
- 订单状态轮询与到账反馈;订单视图可重建(刷新/回跳后按单取回);`return_url` 跳回订单视图;
- `url`/`qrCodeUrl` 渲染前走 task-03 已交付的协议断言(拒非 https);指引型文本走 React
  文本渲染(禁 `dangerouslySetInnerHTML`);
- CNY 金额格式化纯函数 + `usdDisplayGuard` 扩 CNY 守卫(单口径,页面不许自拼符号);
- 在途 ≤3 闸、牌价未配拒建单等服务端拒绝的**可读提示**(失败要有信号,玩家能看懂)。

**明确不做**:
- 不动服务端逻辑(task-03 已验收;发现服务端缺口报 PO 裁决,不许顺手改);
- 不动 mock 法币与结算导入;不做取消订单(Q9);不做 i18n;
- 真金联调不做(task-05;本单用本地实例 + betting_test 验)。

## 3. 交付物

1. 玩家端代码 + 测试,提交叠在 `claude/fiat-sgpay-impl`(收尾报提交号);
2. 守卫:六态渲染的单测/守卫按 PRD §4(两种形态渲染、协议断言拒 `javascript:`);
3. 文档:`knowledge-base-player.md`(玩家可见口径:怎么充、多久到账、超时怎么办 ——
   遵守其顶部「不写具体数值」约定)、`CHANGELOG.md` 一条;`features.gen.py` ROWS 加行。

## 4. 完成判据

- [ ] `npm run typecheck` && `npm test` && `npm run docs:check` 全绿(退出码判);
- [ ] PRD §4 剩余两条落实:「两种形态渲染;字段判形态不依赖通道编码;url/qrCodeUrl 拒非
      https(单测钉 `javascript:`)」+「实机三条」中的玩家六态;
- [ ] 🖥️ **玩家端浏览器实机**:六态各截一态(stub 或手工构造数据均可)、移动(<1024)与桌面、
      昼(`data-mode="light"`)夜两模式、零 console 报错(含水合警告 —— 首渲染禁
      `Date.now()`/`Math.random()`,见 frontend-aurora 水合那条);
- [ ] `usdDisplayGuard` 扩展后对 CNY 落点逐处各钉一条(不许合并成「至少一处」);
- [ ] 金额展示 `font-mono + tabular-nums`;零裸十六进制;弹窗用 `ui/Modal`;
      图标进 `icons.tsx`(import + export 两列表);
- [ ] 合入清单五条逐条写结论(重点:玩家点得到吗 —— 从 `/wallet/deposit` 进入法币段全流程可达);
- [ ] master 未动、未 push。

## 5. 文件触碰面

`src/components/wallet/` · `src/app/(player)`(如需)· `src/lib/`(仅 CNY 格式化纯函数,新文件)·
`test/` · 第 3 节列的文档。**不碰**服务端已验收文件(`deposits.ts`/`sgpay*`/`fiatPay.ts`/
回调路由/scheduler)与 `src/app/admin/`。

## 6. 规矩摘要

- **并行会话**:提交只 `git add` 自己动过的路径,禁 `git add -A`;不认识的路径不碰。
- **玩家端规则**:动手前读 `.claude/rules/frontend-aurora.md` 全文,本单最相关的:
  颜色只用 `--au-*`;美元只走 `formatUsd/formatUsdCents`(CNY 仿此单口径);
  存取款常规入口是独立页、弹窗只留游戏内余额不足例外(别动);四态(加载/空/错/pending)+
  reduced-motion 降级 + 昼夜两模式;守卫钉落点不钉实现机制;入口按屏宽形态拆开钉。
- `.claude/rules/change-discipline.md`:写完守卫当场证伪;证伪备份用 `cp` 不用 git。
- E2E/实机只打 betting_test;密钥不进代码。

## 7. 验收方式

- 谁验:指挥官核验 + **PO 实机过一遍玩家充值流**(与 task-03 的后台两页抽验可以同一次做);
- 条款:本单第 4 节;
- 🖥️ 需开浏览器:第 4 节标 🖥️ 那条(六态 × 两端 × 昼夜)。
