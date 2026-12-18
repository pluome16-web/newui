# T01 · 法币余项修复批 A:玩家可见面 + 后台监控面(FP-04/13/05/07/12/15)

> 粘进**新会话**第一条消息。自包含。盘点快照 `docs/inventory/audit-2026-09-04-法币充值.md`(冻结,不回改)。

## 1. 背景

法币充值盘点 15 条,重的一族(FP-01/02/03/06/08/11)已修并通过关卡验收(🟢,`REVIEW-法币充值-2026-09-04.md`)。
余下 9 条 PO 定进任务池,现在派两张单做完。本单是其中的 **A 批:玩家看得见的 + 运营看得见的**。
另一批(测试覆盖缺口)是同战役 task-02,触碰面不相交,可能有人在并行做 —— 别碰它的文件。

## 2. 范围(六条)· 明确不做

| 条 | 要改成什么 |
|---|---|
| **FP-04** 🟡 | 文案让玩家「点右下角客服按钮」,而**移动端右下角没有那个按钮** —— 悬浮球在 `<1024px` 被 CSS 摁住(`globals.css:705` 起,2026-08-10 用户拍板,为了不盖住底部 Tab 的「我的」)。移动端的客服入口在**个人中心**。<br>⚠️ **快照说 4 处,实际更多**:`grep -rn "右下角" src/` 自己数一遍,已知含 `DepositForm.tsx`(加密未开放 / 法币未开放 / 占位态 三处)· `ProfileForm.tsx`(生日已锁)· `ForgotClient.tsx` · `api/account/profile/route.ts`。**行号已漂,按 grep 结果为准,别照快照抄。**<br>修法二选一:① 文案改成不指方位(「联系客服并提供订单号」);② 抽一个按屏宽给不同指引的共享组件(调起动作单源已在 `src/lib/openSupport.ts`)。<br>**`ForgotClient.tsx:173` 已有一个部分先例**(按 `supportWidget` 配没配分支)—— 但它分的是「配没配」,而真正的变量是**屏宽**,两者不是一回事,别照抄 |
| **FP-13** ⚪ | 二维码 `<img>` 没有 `onError` 兜底(`DepositForm.tsx` 指引型那一支)。**纯二维码通道**(只给 `qrCodeUrl`、没有 `cardNo`)下图片挂了玩家什么都没有、页面也不说发生了什么。修法:`onError` 降级成 `<QRCodeSVG value={qrCodeUrl}>`(**那个分支已经写好了**),两条都失败再显示一句人话 |
| **FP-05** 🟡 | 后台「待到账法币(已下单未确认)」统计用 `toUsdCents` 走 `rates.ts` **静态表**(`adminDepositList.ts:84-86`),而 `creditFiatDeposit` 明令禁止回退那张表。实测 ¥720 一张在途单:静态口径 $100.80,锁价 7.20 真实 $100.00,锁价 7.50 真实 $96.00(**虚高 5%**)。不是资损,是**监控面失真**。修法:用订单**锁定牌价**算;锁价缺失的历史单要显式表态(单列/标注),**不要静默回退静态表** |
| **FP-07** 🟡 | 牌价手填静态、`SgpayStored.rates` 不存最后更新时间(`fiatPay.ts:24`)、没有任何过期信号。牌价漂了的后果是**每笔按错价成交、零报错**。**手工牌价是 PO 拍过板的(D3),不接外部价源** —— 只补信号:存 `ratesUpdatedAt`,配置面显示「牌价已 N 天未更新」,超阈值(建议 7 天)在服务状况页或充值订单页挂一条提醒。<br>⚠️ 写 `Tenant.config` **只能经 `updateTenantConfig`(锁内读改写)**,见 `.claude/rules/money-and-ledger.md` |
| **FP-12** ⚪ | 充值订单表 13 列中 **7 列没写 `width`**,且 `scroll={{ x: 'max-content' }}` —— 两条都与 `.claude/rules/admin-design.md`(2026-08-24 用户拍板)明文相反。列宽走 `src/lib/adminColumnWidths.ts` 的档位常量,`scroll.x` 写**列宽之和的数字**。**档位是起点不是答案:量一遍再定**(多值堆叠的格、操作列按钮文案长短,公式算不准) |
| **FP-15** ⚪ | 后台「向 SGPay 反查」入账在账本 metadata 里传 `via: 'webhook'`,与真回调分不开。而这个字段存在的理由就是把两条路分开。修法:联合类型加 `'requery'` 成员(`src/lib/deposits.ts:695`/`:711` 两处签名),反查那条路(`src/app/api/admin/deposits/[id]/route.ts`)改传它 |

**不做**:不碰入账判定与资金正确性逻辑(盘点逐条验过是对的,别顺手动)· 不接外部价源 ·
不动 task-02 的文件(`scripts/e2e-fiat-sgpay.ts` · `src/lib/sgpayCallback.ts` · `test/depositFiatFlow.test.ts`)· 不推远端。

## 3. 交付物

代码修改 + **每条一个会红的载体** + `docs/CHANGELOG.md` 一条 + 按 Doc Maintenance 表回写受影响文档。

## 4. 完成判据

1. **六条各有一条会红的守卫,每条当场证伪**(把修法改回旧写法 → 必须红)。证伪新鲜 `cp` 备份,
   恢复命令里**不许出现 `git`**;
2. **FP-04 与 FP-13 必须真开浏览器**,且 **FP-04 要在 375px 下看**(桌面上那句话是对的,只有窄屏才错)——
   渲染层缺陷单测与 E2E 都抓不到;
3. FP-05 改完要有一条用例:同一张单在两种锁价下,后台统计跟着锁价走而不是跟着静态表走;
4. FP-12 改完**量一遍同屏宽度**:与另一张已补齐的后台列表页并排看,总宽应一致(规范判据是「同屏各页宽度相同」);
5. FP-04 的「数同类」结果写进回报:**扫了几处、改了几处、剩几处为什么不改**;
6. 合入清单五条过一遍;`npm run typecheck` + `npm test` 绿,`npm run docs:check` 绿
   (别人在途造成的漂移除外,查明归属后写进回报)。

## 5. 文件触碰面

`src/components/wallet/DepositForm.tsx` · `src/components/account/ProfileForm.tsx` ·
`src/app/forgot-password/ForgotClient.tsx` · `src/app/api/account/profile/route.ts` ·
`src/app/admin/deposits/DepositsClient.tsx` · `src/lib/adminDepositList.ts` · `src/lib/fiatPay.ts` ·
`src/app/admin/config/SgpayConfigTab.tsx` · `src/app/api/admin/deposits/[id]/route.ts` ·
`src/lib/deposits.ts`(仅 `via` 联合类型两处签名)· `test/` 新增 · `docs/`。
⚠️ `deposits.ts` 是资金主路径,动手前读 `.claude/rules/money-and-ledger.md`;
后台页改动前读 `.claude/rules/admin-design.md`;玩家端读 `.claude/rules/frontend-aurora.md`。

## 6. 规矩摘要

提交只 `git add` 自己动过的路径(**禁 `-A`**)· 不 push · 数据库只 `betting_test` ·
**主工作树不 `npm run build`** · **验证/证伪一律独立 worktree,主树里别人的在途文件一个都不动(含 `git stash`)** ·
别人在途文件引起的文档漂移不修也不 `docs:sync` · 采证 `cmd > f 2>&1; echo "EXIT=$?"`,**不用 `| head`** ·
汇报带取数命令与自曝。

## 7. 验收方式

本批合入后由 PO 抽验:① 六处证伪的原始输出;② FP-04 的 375px 实机截图或 DOM 证据;
③ FP-12 的同屏宽度对照。**不单开验收会话** —— 规模不够开关卡。
