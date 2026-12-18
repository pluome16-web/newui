# T09 · 对账页三处「把列表长度当笔数」改成真计数

> 战役:`docs/campaigns/2026-09-07-按形态扫全仓/`。**插队单**(裁决 D-65,PO 2026-09-07 拍板),
> 不等阶段二、不等返水 A 档收口 —— 理由:它此刻正在对运营报错的数字。
> 来源:`docs/inventory/audit-2026-09-07-A规模-分诊.md` 的 A1-02 / A1-03 / A1-05(判级:高)。
> **这是四张扫描单里唯一一张动 `src/` 的单。**

## 1. 背景(零上下文可读)

资金对账页(`/admin/reconciliation`)顶部有一行异常提示,写着「**N 笔出款卡在「待打款」超 X 分钟
(已扣款、未打链)**」。这个 N **不是笔数,是列表数组的长度**,而那个列表被写死只取 30 条。

于是:真的卡住 500 笔时,页面白纸黑字写「30 笔」。**那是已经从玩家账上扣掉、还没打到链上的钱。**
运营据此判断严不严重,而这个数字有上限。同一形态还有两处:已广播未确认的出款、长时间确认中的充值。

**压死这条的证据**:同一个文件里另外两个指标(`sweepMismatchCount`、`playerAcc`)用的就是
`prisma.*.count()` —— 不是不会写,是这三条漏了。

## 2. 范围 + 明确不做

**做**:让页面上那三个「笔数」显示**真实总数**。

| 编号 | 落点 | 现状 |
|---|---|---|
| A1-05 | `src/lib/payoutStuck.ts:26` | 「待打款」清单 `take: 30`,消费方拿 `.length` 当笔数 |
| A1-02 | `src/app/api/admin/reconciliation/funds/route.ts:41` | 「已广播未确认」`take: 30`,同上 |
| A1-03 | `src/app/api/admin/reconciliation/funds/route.ts:42` | 「确认中的充值」`take: 30`,同上 |

**改法**(照同文件已有先例,不要发明):列表**保持 `take: 30`**(只展示前 30 条是合理的),
另用 `prisma.*.count({ where: 同一个 where })` 取真实总数,与列表一起下发;
UI 那三处把 `xxx.length` 换成下发的真计数。列表下方在总数 > 已展示条数时给一句
「共 N 笔,此处展示最早 30 笔」——**不给这句的话,页面会变成「说 500 笔却只列 30 行」,
运营会以为列表坏了**。

**明确不做**:
- **不修同一个文件里的「对账页整页崩溃」**(`ReconciliationClient.tsx:178-180`,
  账本漂移时 `SyntaxError: Cannot convert ... to a BigInt`)。它已有归属:
  **PO 2026-09-04 已拍板交对账板块盘点**(见 `docs/roadmap.md` 该行)。你会在改这个文件时
  一眼看到它,**不要顺手修** —— 但**要在回报里确认它还在、你没动它**。
- 不改列表的 `take: 30` 本身(截断展示是有意的,错的是那个数字)
- 不碰对账页其他指标 · 不做 A1 其余 25 条(阶段二 T04)

## 3. 交付物

三处改动 + 一份回报。**没有新文件。**

> **取证(动手前自己复跑一遍,别信这张单)**:
> `grep -n "stuckQueued" src/app/admin/reconciliation/ReconciliationClient.tsx` → 第 76 行是那句文案
> `grep -n "take: 30" src/app/api/admin/reconciliation/funds/route.ts` → 41 / 42
> `grep -n "count(" src/app/api/admin/reconciliation/funds/route.ts` → 同文件已有的正确写法

## 4. 完成判据

1. 三处显示的都是真实总数,不是数组长度。
2. 总数 > 展示条数时,列表下方有一句说明(见第 2 节改法),**打开浏览器看过**。
3. **实机验收**:构造一个超过 30 条的场景(`betting_test` 库,不要碰 `betting`),
   确认页面显示的是真实笔数而不是 30。**渲染层缺陷 typecheck 不看、单测不渲染、E2E 断的是发没发钱,
   只有打开浏览器点一遍才看得见** —— 这条不许用"代码上看是对的"替代。
4. 「整页崩溃」那条**仍在原处未被改动**,回报里说明(`git diff` 里不出现 178-180 行附近的改动)。
5. `npm run typecheck` 绿 · `npm test` 绿 · `npm run docs:check` 绿。
6. 三处改动**只动这三个文件**,`git diff --stat` 数得出来。

## 5. 文件触碰面

`src/lib/payoutStuck.ts` · `src/app/api/admin/reconciliation/funds/route.ts` ·
`src/app/admin/reconciliation/ReconciliationClient.tsx`。**三个都是已有文件**,
是本战役唯一一张动存量代码的单 —— 开工前必须逐个 `git status` 查在途状态,
**有任何一个正被别的会话改,立刻停下报 PO**,不要自己挪、不要 `stash`。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 这三个路径;**禁 `git add -A` / `git add .`**(已由 settings 拦);
`git commit` 之前先 `git diff --cached --stat` 确认暂存区里没有别人的文件;
验证/证伪一律独立 worktree,主树里别人的在途文件一个都不许动(**含 `git stash`**);
报「推没推」前先 `git fetch`。

**本单相关红线**:
- 金额一律 BigInt 最小单位,展示走 `money.ts` —— 本单动的是**计数**不是金额,但同文件有金额展示,
  别顺手动它(`.claude/rules/money-and-ledger.md`)
- 后台文案规矩见 `.claude/rules/admin-design.md`(那句「共 N 笔」要过它的反馈节)
- `src/lib/` 有本地 `CLAUDE.md` 护栏,`payoutStuck.ts` 在它管辖内,动手前读

## 7. 验收方式

- **PO 实机**(本单是渲染面 + 运营看的数字,判据 #2 #3 必须由人打开浏览器看)
- 指挥官核:改动只落在三个文件、整页崩溃那条未被动、真计数确实是 `count()` 而不是把 `take` 调大
- 战役收口时并入关卡验收
