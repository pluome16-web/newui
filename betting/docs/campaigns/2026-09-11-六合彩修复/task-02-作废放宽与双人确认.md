# T02 · 封盘后可作废:发起 → 另一人确认 + 玩家通知(盘点 #2 · Q-2 · #17 · #8)

> 战役「六合彩修复」第 2 单(**C 档** · 资金规则)。**本单自包含**,新会话零上下文可直接开工。
> PRD `docs/prd/2026-09-11-lottery-fixes.md` §3.2 / §3.3 / §3.4 / §3.6(**已批、定稿冻结**);计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`。
> 落实:决定 2(方案 A)· 决定 11(Q-2 冲正通知玩家)· 决定 9(#17)· D-159(用六合彩自己的审核权,不接统一审批闸)· D-171(原因**原样发给玩家**、所有档位作废都要填)· D-179(动作提示改用 `App.useApp()`)。
> **从 master 起分支**(含 T01 合并,即 `bf2461e4` 或更新),在自己的 worktree 里干活。

## 1. 背景

已封盘(待录入)和已录号(待审核)的期次**今天不能作废**:官方延期、取消、或需要整期退款时无路可走,玩家的投注款无限期冻着(本机生产库有一期封盘 28 天、$40 冻着)。
而服务状况的降级文案还在提示运营「去后台录号**或作废**」—— 那个按钮根本不存在。原 PRD(`2026-07-13-hk-lottery.md:80`)写的本来就是「任意未结算态可作废」,实现当年收窄到了开卖前。

另外两件一起做:**整期冲正不通知玩家**(赢家被收回派彩、可能变成负余额,只通知运营);**中奖站内信指向「六合彩注单」**,那是后台菜单名,玩家端叫「我的投注」。

## 2. 范围 + 明确不做

> **本单只给已有表加列,不新增模型**(PRD §5;`test/capture.test.ts` 按 model 查上报归属,已有 model 早登记过)。

### A · schema:期次表加三个可空列
`LotteryDraw` 加 `voidRequestedBy` / `voidRequestedAt` / `voidReason`(都可空、不加唯一约束)。
⚠️ **你只改 `prisma/schema.prisma` 文件本身,不许跑 `prisma generate` / `db push`** —— `node_modules` 与两个库都是所有会话共用的,你一跑就把别人的 schema 形状顶掉。**指挥官在合并后统一落库**。
单测里需要新字段的类型时用 `as` 断言过渡,并在回报第 ① 段写明「schema 有改动,等指挥官合并后统一 push」。

### B · 状态 → 动作,收成一张纯表(新文件,如 `src/lib/lotteryDrawActions.ts`,无 IO、无 `server-only`)
- 输入:期次状态 + 有没有待确认的作废申请;输出:此刻允许的动作、每个动作要什么权限、要不要第二个人。
- **三个消费方都读它**:两页的按钮 · 服务层每个动作入口的前置判断 · `cronDegraded.ts` 里 `lottery-tick`(`:443`)那条降级的补救动作文案。
- 守卫:**每个未结算状态至少有一条通往「退款」或「结算」的动作**(今天「已封盘」「已录号」两态违反它 —— 先写守卫会当场红,修完才绿);按钮与服务层对同一状态给同一结论(逐状态喂一遍)。

### C · 服务层(`src/lib/lottery.ts`)
1. **作废放宽到已封盘 / 已录号**,原子抢占的状态集合从 `['DRAFT','SCHEDULED','OPEN','VOIDED']`(`:712`)扩成加上 `CLOSED` / `ENTERED`;退款那一段一个字不改。
2. **四个动作**:发起(`lottery.manage`,写三列 + 审计)· 撤回(发起人本人)· 驳回(`lottery.review`)· 确认(`lottery.review` **且 ≠ 发起人**)。确认时锁期次行复检「状态仍是已封盘 / 已录号 · 申请仍在 · 确认人 ≠ 发起人」,再原子抢占 → 退款 → 发通知 → 审计。复检不过(比如期间已被结算)→ 失败并说清原因,同时清掉三列。
3. **原因必填**(去空白非空、≤200 字),**所有档位的作废都要填**(草稿 / 待开盘 / 投注中的单人作废也加同一个输入框,D-171);**原因原样进玩家站内信**。
4. **挂起期间禁审核**:`reviewDraw`(`:451`)遇到有待确认申请的期次要拒,理由写清。录号、驳回录号、到点封盘照常。
5. **通知玩家**(PRD §3.3,`sendToTenantUsers` 已在 `:19` 引入、`:693` 是中奖信的用法):
   - 作废(任何档位,只要有退款):每个被退款的玩家一条,含期号、原因原文、退回金额;
   - 整期冲正:每个参与的玩家一条,**按金额出文案,不按「赢家 / 输家」分** —— 本金合计、派彩合计(含和局退回)、余额变动;净额为负加一句「如余额变为负数,之后的充值会先抵扣」;**净额为 0 的写「余额不受影响」,不许写「本金已退回」**(那一次并没有钱动)。三个金额从冲正事务里已经读出的注单算,不另查库。
   - best-effort(与中奖信同口径),但**发成功 / 失败的人数要进这次动作的审计元数据**。
   - 金额一律走 `money.ts`(`fromMinorUnits`),与中奖信同一写法。
6. **审计记「如果照常结算,庄家本期盈亏」**:已录号的期次用 `previewSettlement`(`:425`);⚠️ 它今天只返回应派彩合计与注数,**没有投注合计**,在同一次遍历里补上(注单已经读出来了,不多查一次)。未录号的写「未录号,无法计算」。审计同时记封盘时间与作废时间。
7. **中奖站内信**(`:693` 那段)「详情见『六合彩注单』」→「详情见六合彩页的『我的投注』」(玩家端那个弹层就叫这个名字)。

### D · 接口(`src/app/api/admin/lottery/draws/[id]/route.ts`)
`action` 枚举(`:22`)加四个动作,权限映射照 `:37-39` 的写法扩;每个动作各写一条审计(`lottery.void.request` / `.withdraw` / `.reject` / 确认那次仍记 `lottery.void`,元数据按 C-6)。

### E · 两个页面
- **期次管理页**(`src/app/admin/lottery-draws/LotteryDrawsClient.tsx`):已封盘 / 已录号的行出「申请作废」(填原因,输入框旁写明「这段话会原样发给本期所有下过注的玩家」);已申请的行显示「作废待确认(发起人 · 原因)」+ 撤回;`:112` 那个「作废该期?尚未开卖,无注单。」的 Popconfirm 也要改成带原因输入(D-171)。
- **开奖管理页**(`src/app/admin/lottery/LotteryClient.tsx`):待确认的行标「作废待确认」并给确认 / 驳回;有申请时「审核通过」按钮置灰并写明原因。
- **#8 冲正确认弹窗**(`LotteryDrawsClient.tsx:119`)那句「实时返水需另到返水中心人工核减(会站内信提醒)」改成现状:能自动核减的已自动核减,只有存量计提行与已日结的那部分要人工,且**只有真出现时**才会收到提醒。
- 两页的动作提示改用 `App.useApp()` 的 `message`(D-179:静态 `message` 在开发构建下每次动作打一条 antd 告警;配置页已经是这种写法)。

### F · 文档
`flows.md` 六合彩一节(作废状态、双人确认、通知、审计记盈亏)· `product-architecture.md:424`(#8 同一句)· `data-model.md`(三列)· `knowledge-base-player.md`(作废 / 冲正会收到站内信、钱怎么退、负余额怎么抵扣;**不写具体数值**)· `features.gen.py` 加行并跑 `npm run features`。

### 明确不做
- **平台报表那两列**(封盘后作废频次 + 冲正次数改按期数)—— 另一张单 T20,本单只负责在作废分录的元数据里留下「封盘后」这个标记(如 `afterClose: true`),给它数;
- 结算后置(T03)· 期次列表分页与表格规范(T09)· 顶栏待办条(T05,它数的是 `CLOSED`+`ENTERED`,本单不碰);
- 不接统一审批闸(D-159);不改冲正的资金逻辑;不改投注中及之前作废的**权限**(仍单人);
- 不跑 `prisma generate` / `db push`;不写 `docs/CHANGELOG.md`(D-169:指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `prisma/schema.prisma` 三列(**只改文件**) |
| 2 | `src/lib/lotteryDrawActions.ts`(新纯表)+ 单测 |
| 3 | `src/lib/lottery.ts`(作废放宽 + 四动作 + 通知 + 审计盈亏 + 中奖信文案)· `previewSettlement` 补投注合计 |
| 4 | `src/app/api/admin/lottery/draws/[id]/route.ts` |
| 5 | 两个页面(见 §2 E) |
| 6 | `src/lib/cronDegraded.ts` 的 `lottery-tick` 文案从动作表生成 |
| 7 | 守卫 + `scripts/e2e-lottery.ts` 扩用例 |
| 8 | 文档(见下表) |
| 9 | 证伪留档 `docs/campaigns/2026-09-11-六合彩修复/verify/task-02/*.log` ≥5 份,末行 `EXIT=1`(**不 `git add -f`**;进 git 的是同目录 `证伪摘要.md`:命令、退出码、点名项、sha256) |
| 10 | 实机记录 `verify/task-02/实机记录.md`(见 §4 L) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ✅ | `docs/data-model.md` 三列;**本单只加列、不新增模型**,不动 `src/lib/reporting.ts` |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 六合彩一节 |
| 新增模块 / 新文件落点 | ✅ | `docs/modules.md`(AUTO,`npm run docs:sync`)—— 新纯表文件 |
| 新增功能 / 阶段推进 | ✅ | `docs/product-architecture.md`:封盘后可作废(双人确认)+ `:424` 的 #8 同句 |
| 已实现功能 → 功能清单 | ✅ | `docs/features.gen.py` 的 `ROWS` 加行 + `npm run features`(xlsx 一起提交) |
| 玩家侧口径 → 知识库 | ✅ | `docs/knowledge-base-player.md`:作废 / 冲正会收到站内信、钱怎么退 |
| 新增 / 改后台页面 | ✅ | 实机(§4 L) |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有(schema 落库由指挥官做) |
| CHANGELOG | ❌(不归你) | D-169 |

### 取证(合并 `bf2461e4`,2026-09-12,指挥官逐条核过)

```
① 今天能作废的状态(要放宽的就是这一行)
$ sed -n 704,715p src/lib/lottery.ts
export async function voidDraw(tenantId: string, drawId: string): Promise<{ refunded: number }> {
  …  const seize = await prisma.lotteryDraw.updateMany({
    where: { id: drawId, tenantId, status: { in: ['DRAFT', 'SCHEDULED', 'OPEN', 'VOIDED'] } },
    data: { status: 'VOIDED', settledAt: now },
  });
  if (seize.count === 0) throw new LotteryError('仅草稿/待开盘/投注中的期次可作废(已封盘/已结算不可作废)');

② 审核锁行复检(作废确认要与它天然串行)
$ grep -n "export async function reviewDraw\|FOR UPDATE" src/lib/lottery.ts | head -3
451:export async function reviewDraw(
(reviewDraw 内部 `SELECT … FOR UPDATE` 锁期次行)

③ 通知的现成用法(作废 / 冲正通知照它写)
$ sed -n 19p src/lib/lottery.ts
import { sendToTenantUsers, sendToTenantOperators } from './notifications';
$ sed -n 693,700p src/lib/lottery.ts        (中奖站内信;`详情见「六合彩注单」`就在这段里)

④ 接口的动作枚举与权限映射
$ sed -n 22p src/app/api/admin/lottery/draws/[id]/route.ts
  action: z.enum(['enter', 'review', 'reject', 'void', 'reverse', 'setOdds', 'close', 'publish']),
$ sed -n 37,39p src/app/api/admin/lottery/draws/[id]/route.ts
    const need = action === 'enter' ? 'lottery.enter'
      : action === 'review' || action === 'reject' ? 'lottery.review'
        : 'lottery.manage';

⑤ 两个页面上的落点(T14 拆页之后)
$ grep -n "作废\|冲正" src/app/admin/lottery-draws/LotteryDrawsClient.tsx | head -6
112:                  <Popconfirm title="作废该期?尚未开卖,无注单。" onConfirm={() => act(d.id, 'void', '已作废')}>…
117-124:            (整期冲正的 Popconfirm;:119 那句「实时返水需另到返水中心人工核减」就是 #8 要改的)
$ grep -n "const review = async\|已审核\|审核通过" src/app/admin/lottery/LotteryClient.tsx | head -3
54:  const review = async (id: string, action: 'review' | 'reject') => {

⑥ 降级文案(补救动作要从动作表生成)
$ grep -n "lottery-tick" src/lib/cronDegraded.ts
443:  'lottery-tick': (s) => {

⑦ 结算预览的返回(缺投注合计)
$ sed -n 425,447p src/lib/lottery.ts     → 返回 { pendingBets, totalPayoutCents, perPlay, numbers }

⑧ 期次表字段(三列加在这里)
$ grep -n "reviewersRequired\|settledAt\|@@unique" prisma/schema.prisma | sed -n '/2907/,+4p'
2907:  reviewersRequired Int       @default(1)
2916:  settledAt DateTime?
2918:  @@unique([tenantId, lotteryCode, issue])
```

## 4. 完成判据

### 行为(`betting_test`,夹具租户自建、跑完删掉,含异常出口)
- [ ] 已封盘的期次:甲发起(原因空白被拒)→ 甲自己确认被拒 → 乙(`lottery.review`)确认 → 本期所有注单退本金、期次「已作废」;已录号的期次同样走通。
- [ ] 挂起期间「审核通过」被拒,理由说得出是因为有待确认的作废申请;录号照常。
- [ ] 甲可撤回、乙可驳回,撤回 / 驳回后三列清空,期次照常能录号 / 审核。
- [ ] 竞速两个方向:先审核通过再确认作废 → 确认失败并说清原因;先确认作废再审核 → 审核失败。
- [ ] 「结算中」的期次发起作废被拒。
- [ ] 作废后每个被退款的玩家收到一条站内信,原因 = 发起时写的原文,金额与账本一致;整期冲正后每个参与的玩家各一条,三个金额与账本一致,**只押和局的人收到的是「余额不受影响」**。
- [ ] 审计:发起 / 撤回 / 驳回 / 确认四类各一条;确认那条带「如果照常结算,庄家本期盈亏」(已录号)或「未录号」,并带发信成功 / 失败人数。
- [ ] 中奖信写「我的投注」。
- [ ] 投注中作废也要填原因,并给玩家发信。
- [ ] 隔离:别的租户的期次发起 / 确认被拒。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥5 份)
- [ ] 每个未结算状态都有出口(先写会红、修完才绿);按钮与服务层同结论;
- [ ] 确认人 ≠ 发起人(拆掉 → 红);挂起期间禁审核(拆掉 → 红);
- [ ] 通知:净额为 0 的文案不许是「本金已退回」(拆成统一模板 → 红);
- [ ] 降级文案从动作表生成(把文案写死回去 → 红)。
- [ ] 证伪在独立 worktree 做,`cp` 备份、恢复命令里不许出现 `git`、恢复后 `cmp`;逐份核对报错点名了被拆的那一项。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`;`npm run features` 后 xlsx 已提交。
- [ ] `scripts/e2e-lottery.ts` 全绿(含新加的作废 / 通知用例)。
- [ ] ⚠️ 你**没有**跑 `prisma generate` / `db push`(回报里明写);单测里用 `as` 过渡的地方逐处列出。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
`betting_test` 实例(`next dev`)+ 自建租户 + 两个算子(一个 `lottery.manage`、一个 `lottery.review`),`实机记录.md` 写:
- 发起 → 确认的完整一遍(截图或 DOM);甲自己确认被拒的提示;挂起期间审核按钮置灰的样子;
- 玩家侧:用玩家账号看站内信,原因原文与金额;
- 两页表格的**实测列宽**、**`scroll.x`**、**行高**,1350 / 1920 两档有无横滚(本单加了按钮与标记,要证明没把表格挤坏);
- 控制台零报错(`next dev` 下;动作提示改用 `App.useApp()` 之后那条 antd 告警应当消失);
- 实例是你这个分支起的:端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′)。
- **本机 `betting` 库 `test1` 的 2026-090 期是 PO 指定样本,不许碰**;验作废在 `betting_test` 自己造一期。

## 5. 文件触碰面

```
prisma/schema.prisma                              (三列;只改文件,不落库。**本单不新增模型**)
src/lib/lotteryDrawActions.ts                     (新)
src/lib/lottery.ts · src/lib/cronDegraded.ts
src/app/api/admin/lottery/draws/[id]/route.ts
src/app/admin/lottery-draws/LotteryDrawsClient.tsx · src/app/admin/lottery/LotteryClient.tsx
test/(新守卫)· scripts/e2e-lottery.ts
docs/flows.md · docs/product-architecture.md · docs/data-model.md · docs/modules.md · docs/knowledge-base-player.md · docs/features.gen.py + docs/features.xlsx
docs/campaigns/2026-09-11-六合彩修复/verify/task-02/   (新)
```
**不碰** `src/lib/platformReports.ts` 与平台报表页(T20)· `src/app/admin/lottery-bets/`(T09 / T19)· `src/lib/reporting.ts`(不新增模型)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报。
  **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段退回收口单(D-169)。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,暂存区校验与提交写在同一条命令里。
- 不合并、不推远端、不动 master;**不跑 `npm run build` / `prisma generate` / `prisma db push`**(schema 由指挥官合并后统一落库)。
- 编辑 `src/lib/` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`:退款仍走 `postJournal`、沿用既有幂等键;金额一律 BigInt 最小单位。
- 后台页动手前读 `.claude/rules/admin-design.md`(弹层选型:动钱 / 不可逆用 Modal 二次确认 + 关键数字回显 + 原因必填;业务拒绝抛 `DomainError` 的子类,不抛裸 `Error`)。
- 守卫红了三不许(纪律 ②ᵈ)。证伪时若某条拆法因为下游兜底而不红,**先推演再动手**,拆到兜底之外那一层(L-104)。

### 提交
```
T02 六合彩封盘后可作废:发起 → 另一名审核人确认,原因必填并原样通知玩家;冲正也通知玩家(盘点 #2 · Q-2 · #17 · #8)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 检出你的提交跑三绿与 `e2e-lottery`;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;**实机记录里要有发起→确认全程、玩家站内信、两页表格三维**。
- 本单合入后触发**关卡验收**(包 A 的最后一单是 T03,两单都合入后开)。
- **回报固定五段**:① 做了什么(文件级;三列的名字、纯表的形状)② 物证(`EXIT=`;证伪摘要;实机记录;**明写没跑 generate / db push**)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(C)与理由。
