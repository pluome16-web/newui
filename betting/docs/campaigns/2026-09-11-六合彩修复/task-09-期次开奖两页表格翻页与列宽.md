# T09 · 期次 / 开奖两页表格:更早的期次不再从后台消失,表格按列宽规范,建期按钮与空态说同一个名字

> 战役「六合彩修复」第 9 单(**B 档**,台账已定:期次列表服务端分页 + 两页表格按规范补齐,不改资金、不改 schema;**做着做着发现接口响应的消费方超出下面 §2 ⑤ 列的 4 处,或要改结算 / 冲正逻辑,当场停下来回报**)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:主树常有别的会话在途;本单改 `src/lib/lottery.ts` 与后台期次接口,T16 玩法规则也在六合彩相关文件上在途,改动必须隔开验证。卡片若开在主工作树,也要先 `git worktree add` 建独立目录;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据:盘点 `docs/inventory/audit-2026-09-11-六合彩.md` **#12 ①** 与 **#16** · 台账 `docs/campaigns/2026-09-11-六合彩修复/plan.md` §2 T09 行 · 裁决 **D-156**(#12 ① 与 #16 合成一单)· **D-228**(依赖 T08 · T10 · T15 · T25 均已合,本单解锁)。
> 规范:`.claude/rules/admin-design.md`「列表区的具体形态」与「数据可能上千行的页面,分页与搜索放服务端」两节 —— **动手前先读这两节**。

## 1. 为什么要做(业务语言)

① 期次列表只取最近 100 期:开张一年多的租户,更早的期次在后台**直接消失** —— 看不到、点不到冲正,注单页的「期号」下拉也只剩这 100 期,查不了老注单。这是**能力消失**,不是慢。
② 两页表格没按后台列宽规范:列没写宽度、横滚写的是 `scroll.x: true`,窄屏会挤压叠字;期次页的空态叫运营点「新建期次」,而按钮叫「建期」;建期按钮不在列表左上角。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | `src/lib/lottery.ts` 约 `:262` `listDraws` | `findMany` + `orderBy: createdAt desc` + `take: opts.limit ?? 50`,无分页、无总数 |
| ② | `src/app/api/admin/lottery/route.ts` 约 `:29` | GET 里 `listDraws(tid, { limit: 100 })`,之后按 `drawId, status` 实时聚合注数 / 投注额 / 派彩(T25 刚把跳过条件换成 `isValidLotteryBet`,**别动那段口径**)|
| ③ | `src/app/admin/lottery-draws/LotteryDrawsClient.tsx` | 约 `:226` 建期按钮在表格上方(`marginBottom`);约 `:227` `<AdminTable … pagination={{ pageSize: 20 }} scroll={{ x: true }}`;约 `:306` 空态「点上方「新建期次」开出第一期」 |
| ④ | `src/app/admin/lottery/LotteryClient.tsx`(开奖管理)| 约 `:157` 待录号 / 待审核表是裸 `<Table … pagination={false}>`;约 `:256` 抽屉里的小赔率表是嵌套小表(规范允许不换)|
| ⑤ | GET `/api/admin/lottery` 的**消费方** | `src/app/admin/lottery/LotteryShared.tsx`(期次管理 + 开奖管理共用)· `src/app/admin/lottery-config/LotteryConfigClient.tsx` · `src/app/admin/lottery-bets/LotteryBetsClient.tsx`(约 `:60` 期号下拉候选)—— 响应形状一变,这几处都要逐个核 |
| ⑥ | 规范 | 列宽走 `src/lib/adminColumnWidths.ts` 档位、`scroll.x` = 列宽之和;新建类按钮进 `AdminTable` 的 `headerTitle`;分页形态见 `LIST_PAGINATION` 与「服务端分页的页面不在此列」那条 |

## 3. 要做的

1. **期次列表服务端分页**:`listDraws` 支持页码 / 每页条数并返回总数(或另起一个分页读口,`listDraws` 旧调用方行为不变),期次管理页走服务端分页(切换器能真用,见规范「服务端分页的页面」);**「全都够得着」**:最早的一期也翻得到、冲正按钮照常。实时聚合只对**当前页**的期次算。
2. **注单页期号下拉**:候选不再截断 —— 按期号服务端搜索(或同等方案,**要整份数据的消费方必须显式说**,规范 ③),默认不给全量;选中老期次后注单查询照常。
3. **消费方逐个核**(§2 ⑤):开奖管理(只需要待录号 / 待审核 / 结算中的期次,确认分页后它仍拿得到**全部**这类期次,不被第一页截掉)· 六合彩配置页(只读配置的话别让它白拉期次)· 注单页。每处写清「它要什么 · 改后怎么取 · 为什么不会漏」。
4. **两页表格按规范**:期次表、开奖管理待处理表每列写 `width`(取档位)、`scroll.x` = 列宽之和;开奖管理待处理表换 `AdminTable`(规范「表格」一行);建期按钮挪进期次表 `headerTitle`(规范「新建类主操作」);期次页空态文案里的按钮名改成与按钮一致(「建期」)。

### 明确不做
- 不改结算 / 冲正 / 作废逻辑与实时聚合的有效注口径(D-158、T25);不改 schema;
- #12 ②③(敞口看板全量加载、报表全量拉取)不在本单(D-156,进 T17 → roadmap);
- 不改建期弹窗、赔率编辑器、历史开奖页签(T15)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 新增模块 / 文件落点 | 可能 | `docs/modules.md`(若新增分页读口或纯模块;AUTO 块 `docs:sync`)|
| 业务流程 | 核一次 | `docs/flows.md` 六合彩一节若写了「后台期次列表最近 N 期」类句子就改 |
| 后台页面 | ✅ | §4 实机 |
| 功能状态 | 核一次 | `docs/product-architecture.md` 若写了期次列表上限就改 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在 `betting_test` 自建租户造 **≥ 130 期**(含已结算、作废、冲正各几期,最早一期带注单),先在修前代码上确认**第 101 期以后在期次页、冲正入口、注单页期号下拉里都找不到**(贴原文);造的量不够让它消失就先补夹具。夹具跑完清掉(正常跑完与异常两条出口都清)。
- [ ] **两个方向都要断**:
  ① 修后最早一期在期次页翻得到、冲正按钮在、注单页期号下拉搜得到并能查出它的注单;
  ② 分页不串:第 1 页与第 N 页期次不重不漏(按创建时间逐期核总数 = 造的期数);翻页后实时聚合的注数 / 金额与修前同一期一致;
  ③ 开奖管理:待录号 / 待审核 / 结算中的期次**即使不在最新 20 期里**也全部出现(造一期很早封盘未录号的);
  ④ 守卫:`listDraws` / 接口不许再出现把期次截到固定条数的写法(或同等可证伪的判据);期次表与开奖管理待处理表每列 `width` 取档位、`scroll.x` = 列宽之和;空态文案里的按钮名 = 按钮文字;建期按钮在 `headerTitle`。每条守卫证伪:拆掉它守的那一项必红,且报错点名那一项;点不到名的红不算数。
- [ ] **实机**(`next dev`,`betting_test`):期次管理页、开奖管理页、注单页在 **1350 / 1920** 两档:**各列宽度**、**`scroll.x`**(有无横滚、表格宽与列宽和一致)、**行高**(各行一致、无折行)逐项记录修前修后;翻页、切每页条数(若保留切换器)真生效;控制台零报错。本单不碰玩家页(375 / 桌面玩家端无改动,核一次玩家六合彩页近期开奖不受影响即可)。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;六合彩相关 E2E(`scripts/e2e-lottery*.ts`,开工时列出)对 `betting_test` 跑一轮全过、残留 0。

## 5. 文件触碰面

```
src/lib/lottery.ts                                   (只动 listDraws 或新增分页读口)
src/app/api/admin/lottery/route.ts                   (GET 取期次与分页参数;实时聚合口径不动)
src/app/admin/lottery-draws/LotteryDrawsClient.tsx
src/app/admin/lottery/LotteryClient.tsx · src/app/admin/lottery/LotteryShared.tsx
src/app/admin/lottery-bets/LotteryBetsClient.tsx
src/app/admin/lottery-config/LotteryConfigClient.tsx (仅当它白拉期次时)
test/ · scripts/(夹具,若需要)
docs/campaigns/2026-09-11-六合彩修复/verify/t09/      (新)
```
**不碰**:`prisma/` · 结算 / 冲正 / 作废函数 · `src/lib/lotteryValidBet.ts` · T16 的玩法规则文件与新路由 · `.claude/rules/*` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/lib/lottery.ts src/app/api/admin/lottery src/app/admin/lottery-draws src/app/admin/lottery src/app/admin/lottery-bets src/app/admin/lottery-config` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`;若 `tsc` 报的是 Prisma 模型缺失(client 比 schema 旧),**不要在软链目录里 `prisma generate`**(那会改所有会话共用的客户端)—— 把报错原文停下来回报。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑;输出里不打印库址与密钥。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;写库只在 `betting_test`;物证原始输出存 `.log`(被忽略),只提交摘要。

### 提交
```
六合彩 T09:期次列表服务端分页(最早一期也够得着)· 注单页期号服务端搜索 · 期次 / 开奖两页表格按列宽规范 · 建期按钮进列表左上角
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿,读修前「第 101 期消失」复现、证伪与实机物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么 ② 物证(含 §3.3 消费方逐个核的表)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
