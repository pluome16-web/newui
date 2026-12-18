# T25 · 六合彩 4 处手写「排除撤单和作废」收敛到有效注条件(行为逐位不变)

> 战役「六合彩修复」第 25 单(**B 档**:3 个文件内的等价替换 + 守卫,不改任何口径、不改 schema;**做着做着发现某一处替换后行为会变,当场停下来升档上报**)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:主树常有别的会话在途;`src/lib/lottery.ts` 是下注与结算的核心文件,T15 返修分支也在六合彩相关文件上,改动必须隔开验证。卡片若开在主工作树,也要先 `git worktree add` 建独立目录;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据:台账 `docs/campaigns/2026-09-11-六合彩修复/plan.md` §2 T25 行与裁决 **D-219 ③** / **D-221**(T11 数同类查出);依赖 T08 ✅ · T18 ✅(同改 `lottery.ts` 与期次管理相关文件,均已合入 master)。

## 1. 为什么要做(业务语言)

「哪些注单算数」T11 已收成一份条件(`src/lib/lotteryValidBet.ts`:撤单 CANCELED 与作废 VOIDED 不算,其余都算),而六合彩自己的下注限额、结算汇总、敞口看板、期次列表这 4 处还各自手写「不是撤单也不是作废」。今天 4 处写得都对;但哪天注单状态多一个值,改的人只会想起那份条件,这 4 处会**静默**地把新状态算进(或漏掉)单选项限额与报表 —— 单选项限额是风控闸,漏算就是限额被击穿。本单只做收敛,**玩家与运营看到的一切不变**。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 | 用途 |
|---|---|---|---|
| ① | `src/lib/lottery.ts` 约 `:390` | `groupBy` 的 where 里 `status: { notIn: ['CANCELED', 'VOIDED'] }` | 下注时**单选项上限累计**(advisory 锁内读已接注额)|
| ② | `src/lib/lottery.ts` 约 `:728` `finalizeDraw` | 按 status 分组后 `if (r.status === 'CANCELED' \|\| r.status === 'VOIDED') continue;` | 结算收尾回写期次的注数 / 投注额 / 派彩 |
| ③ | `src/lib/lotteryReports.ts` 约 `:44` `drawExposure` | `findMany` 的 where 里 `status: { notIn: ['CANCELED', 'VOIDED'] }` | 敞口看板 |
| ④ | `src/app/api/admin/lottery/route.ts` 约 `:42` | 按 `drawId, status` 分组后同 ② 的 `continue` | 期次列表的注数 / 投注额 / 派彩实时聚合 |
| ⑤ | `src/lib/lotteryValidBet.ts` | `LOTTERY_BET_COUNTED` 全集表 + `isValidLotteryBet(status)` + `validLotteryBetWhere()`;已被 `playerStats` / `tenantDashboard` / `profile360` 使用 | 唯一口径 |
| ⑥ | **不在本单范围** | `lotteryReports.ts` 约 `:116` / `:251` 的 `status: 'CANCELED'`(**专门数撤单**,有意为之)· 结算口径 `status in [WON, LOST]` + `settledAt`(返水 / 打码 / 经验,**不许**换成有效注条件 —— 会把和局与待开奖算进发钱的流水)· `lottery.ts` 里写入 `CANCELED` / `VOIDED` 的状态迁移语句 | — |

## 3. 要做的

1. **where 片段两处(①③)换成 `...validLotteryBetWhere()`**;**分组后跳过两处(②④)换成 `if (!isValidLotteryBet(r.status)) continue;`**。①在事务 `tx` 上、锁内,替换不许挪动它与 `pg_advisory_xact_lock` 的先后。
2. **先证明行为逐位不变**:对 `LotteryBetStatus` 的**每一个**枚举值,断言旧写法与新写法的判定相同(穷举,由枚举推出而不是手写 6 个值);再在 `betting_test` 用同一份夹具(含撤单注、整期作废、结算后冲正各至少一注)对比修前 / 修后 4 处的实际输出(单选项已接注额、期次回写的三个数、敞口看板、期次列表三个数)逐项相等,贴原文。
3. **守卫**:`src/` 下除 `lotteryValidBet.ts` 外,六合彩注单查询里**手写「CANCELED 与 VOIDED 成对排除」**的写法不许再出现(where 里的 `notIn` 两值 · `=== 'CANCELED' || === 'VOIDED'` 两种形状都要认;注释不算);4 处接线**逐处各钉一条**(不许合成「至少有一处用了」)。扫描面要有下限,并断言包含上面 3 个文件。
4. **顺手修一句过期注释**:`lottery.ts` 约 `:103` `createDraw` 头注释写「漏配就拒建(两档,见 `requireYearMapping`)」—— 年界判定已不止两档,且 T15 返修还会再加一档。**改成不写档数**,只指向 `requireYearMapping`(写数字必然再漂)。
5. **不碰存量**:不回写任何已结算期次的 `betCount` / `betCents` / `payoutCents`。

### 明确不做
- 不改 §2 ⑥ 的任何一处;不改有效注口径本身(D-158);
- 不改页面、接口响应形状与 schema;不改结算 / 返水 / 打码 / 经验 / 出款条件。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表;本单**不新增模型、不新增模块**)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 新增模块 / 文件落点 | ❌ | 不新增文件(守卫若新建测试文件,不进 `modules.md`)|
| 业务流程 / 账本副作用 | ❌ | 行为逐位不变;`docs/flows.md` 若写了「单选项上限累计排除撤单作废」这类句子,核一次仍成立即可 |
| 后台页面 | 核一次 | 期次管理页与注单敞口页的数字修前修后一致(§4 实机)|
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在 `betting_test` 自建租户按 §3.2 造夹具,先记下 4 处修前输出;把撤单注的状态临时当成有效注(只在证伪副本里改)时,4 处输出**确实变了** —— 证明这份夹具能区分「排除了」与「没排除」。区分不出来先补夹具。夹具跑完清掉(正常跑完与异常两条出口都清)。
- [ ] **两个方向都要断**:① 4 处任一处换回手写成对排除 → 守卫红,且报错点名那一处(文件 + 行);② 注释里写成对排除、`lotteryValidBet.ts` 自身、`lotteryReports.ts` 专门数撤单的 `status: 'CANCELED'` → 守卫**不红**;③ 把 ① 那处 where 换成不带状态条件 → 该处逐处守卫红(不是被别处救回来);④ 穷举断言:往 `LOTTERY_BET_COUNTED` 里把 `CANCELED` 翻成 true → 行为断言红。每次证伪报错要点名被拆的那一项,点不到名的红不算数。
- [ ] **实机**(`next dev`,`betting_test`):期次管理页(`/admin/lottery-draws`)与注单页敞口看板(`/admin/lottery-bets`)在 **1350 / 1920** 两档的**各列宽度**、**`scroll.x`**(横滚有无)与**行高**修前修后不变,数字与修前一致;玩家投注页(`/lottery/[code]`,**375 / 桌面** 各一眼)单选项超限的拒绝文案不变;控制台零报错。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;六合彩相关 E2E(`scripts/e2e-lottery*.ts`,开工时列出实际有哪几个)对 `betting_test` 各跑一轮全过、夹具残留 0。

## 5. 文件触碰面

```
src/lib/lottery.ts                                   (只动 ①② 两处 + :103 注释)
src/lib/lotteryReports.ts                            (只动 ③)
src/app/api/admin/lottery/route.ts                   (只动 ④)
test/                                                (穷举断言 + 守卫)
docs/campaigns/2026-09-11-六合彩修复/verify/t25/      (新)
```
**不碰**:`src/lib/lotteryValidBet.ts`(除非穷举断言需要从它导出枚举全集 —— 要改先在回报里说明)· 页面 · `prisma/` · `.claude/rules/*` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/lib/lottery.ts src/lib/lotteryReports.ts src/app/api/admin/lottery/route.ts` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;写库只在 `betting_test`。

### 提交
```
六合彩 4 处手写「排除撤单和作废」收敛到有效注条件(行为逐位不变);守卫逐处钉接线;createDraw 头注释不再写年界档数
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿,读修前修后对比、证伪与实机物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么 ② 物证 ③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
