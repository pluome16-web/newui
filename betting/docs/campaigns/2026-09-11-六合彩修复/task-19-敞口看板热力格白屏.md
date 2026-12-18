# T19 · 敞口看板一展开就整页白屏(热力格把分转成美元又转回去)

> 战役「六合彩修复」第 19 单(**A 档** · 单文件展示层,不跨层、不碰资金逻辑)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`(裁决 D-182)。来源:T01 实机时撞到并上报,指挥官核实为**存量缺陷**(2026-07-31 就在)。
> **从 master 起分支**(含 T14 拆页与 T12,即 `e2cc2646` 或更新),在自己的 worktree 里干活。

## 1. 背景

后台「六合彩注单」页顶部的「盘中敞口看板」一展开就**整页白屏**,控制台报 `Cannot convert 14697.999999999998 to a BigInt`。
它挡住的正是本战役 PO 验收清单第 1 条 —— 运营要在这张看板上看「单选项上限使用」那一列,确认接单上限真的生效。

根因是同一个数被换算了两次:
- 接口下发的是**分**(字符串);页面顶部的 `money()` 把它 `Number(...) / 100` 变成**美元浮点**(`LotteryReports.tsx:11`);
- 热力格拿到的已经是美元(`:87` 传的是 `money(h.netCents)` / `money(h.payoutCents)`),显示时却又 `* 100` 交给按分计算的 `fmtUsd`(`:44`)—— `146.98 × 100 = 14697.999999999998`,`BigInt()` 当场抛错,整页崩。
- 只要在售期里有一注特码、潜在派彩带零头就会触发,与接单上限无关(T01 做过对照实验:把上限拿掉,崩法一样)。

这与 roadmap 里「对账页整页崩溃」是同一族:**接口按分下发、页面按美元渲染,两边各自看都对**。

## 2. 范围 + 明确不做

- 修 `src/app/admin/lottery/LotteryReports.tsx` 的热力格:**分一路传到底**。`HeatCell` 收的应当是分(字符串或 bigint),显示金额一律走 `fmtUsd(<分>)`;颜色深浅要用的「美元幅度」在格子内部自己算,不要把换算后的美元再传给金额函数。
- 顺带看同一个文件里**别处有没有同样的写法**(`money(...)` 之后又 `* 100` 交给 `fmtUsd` / `usdCell`)。指挥官粗查只发现热力格这一处,你逐处核一遍;发现别处同形,一起修并在回报里列出来。
- **金额展示只用共享外壳**:`fmtUsd` / `usdCell` / `centsToAmount`(`src/components/admin/index.tsx:254-283`),页面不许自己拼 `$`(`.claude/rules/admin-design.md`)。
- 守卫一条(两个方向都要断):喂一个会产生零头的分值(如 `'14698'` 或让潜在派彩 = 注额 × 赔率毫 / 1000 带零头的组合),渲染不抛错且显示的金额正确;把修法拆回「先除 100 再乘 100」必须红。用 `react-dom/server` 渲染成字符串断言即可,不用起浏览器。

### 明确不做
- 不改接口、不改 `src/lib/lotteryReports.ts` 的口径(下发单位仍是分);
- 不改这张看板的布局、列、排序;不碰期次管理 / 开奖管理两页(T09 的事);
- 不修 roadmap 里「对账页整页崩溃」那一条(那是对账板块的事,只在回报里提一句两者同族);
- 不写 `docs/CHANGELOG.md`(A 档免,提交说明即记录)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/app/admin/lottery/LotteryReports.tsx`(热力格 + 同文件同形写法) |
| 2 | 守卫(新测试文件或并进既有六合彩后台测试,写理由) |
| 3 | 实机记录 `docs/campaigns/2026-09-11-六合彩修复/verify/task-19/实机记录.md` |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| 新增 / 改业务流程 | ❌ | 展示层修复,口径不变 |
| 新增模块 / 新文件 | ❌(条件) | 若新建测试文件,`docs/modules.md` 的 AUTO 块不含 `test/`,不用动 |
| 新增功能 / 阶段推进 | ❌ | 不是新功能 |
| 已实现功能 → 功能清单 | ❌ | 没有新增功能 |
| 玩家侧口径 → 知识库 | ❌ | 后台页面 |
| 新增 / 改后台页面 | ✅ | 实机(§4) |
| CHANGELOG | ❌ | A 档免 |

### 取证(master `e2cc2646` 或更新,2026-09-12,指挥官逐条核过)

```
$ sed -n 10,11p src/app/admin/lottery/LotteryReports.tsx
const pct = (bps: number) => `${(bps / 100).toFixed(1)}%`;
const money = (s: string) => Number(s ?? 0) / 100;          ← 分 → 美元浮点

$ sed -n 37,39p src/app/admin/lottery/LotteryReports.tsx
function HeatCell({ n, net, payout }: { n: number; net: number; payout: number }) {
  // net>0 庄家盈(绿),net<0 庄家亏(红);强度按幅度(net 已是美元;$500 净为最深)。
  const mag = Math.min(1, Math.abs(net) / 500);

$ sed -n 44p src/app/admin/lottery/LotteryReports.tsx
    <Tooltip title={<span>特码 …<br />潜在派彩 {fmtUsd(payout * 100)}<br />庄家净 …{fmtUsd(net * 100)}</span>}>
                                        ↑ 美元 × 100 = 带零头的「分」,fmtUsd 里 BigInt() 抛错

$ sed -n 87p src/app/admin/lottery/LotteryReports.tsx
          {data.heat.map((h) => <HeatCell key={h.special} n={h.special} net={money(h.netCents)} payout={money(h.payoutCents)} />)}

$ grep -n "export function fmtUsd\|export function usdCell\|export function centsToAmount" src/components/admin/index.tsx
254:export function centsToAmount(cents: string | number | bigint): string {
260:export function fmtUsd(cents: string | number | bigint | null | undefined, dash = '—'): string {
283:export function usdCell(cents: string | number | bigint | null | undefined): ReactNode {

$ git log --format='%h %ad %s' --date=short -1 -L 44,44:src/app/admin/lottery/LotteryReports.tsx
e274a9f7 2026-07-31 feat(admin): 批4 六合彩拆页 + 资金托管独立页 + 批3 补漏     ← 存量,不是本战役引入
```

## 4. 完成判据

- [ ] 热力格不再把美元乘回 100:潜在派彩、庄家净都由分直接格式化;颜色深浅仍按美元幅度,观感不变。
- [ ] 同文件里所有「`money()` 之后再 `* 100` 交给金额函数」的写法都清掉(逐处列在回报里;没有别处就写「只此一处,已逐行核过」)。
- [ ] **守卫两个方向都要断**:喂带零头的分值渲染不抛错、金额显示正确;把写法拆回「先除后乘」必须红,且报错点名这一处。
- [ ] 全量验证(A 档不许省):`npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(`# tests` 不减);`npm run docs:check` → `EXIT=0`。判绿只认退出码。
- [ ] **实机**(A 档不许免):在 `betting_test` 实例(`next dev`)上造一期在售期 + 一注特码(注额与赔率要让潜在派彩带零头,例如 $3 × 48.995),打开「六合彩注单」页展开「盘中敞口看板」:
  - 页面不白屏,热力格显示出来,悬停提示里的潜在派彩 / 庄家净金额与接口下发的分一致;
  - 「单选项上限使用」那一列看得到(本战役 PO 验收第 1 条要看的就是它);
  - 记表格的**实测列宽**、**`scroll.x`**、**行高**,以及 1350 / 1920 两档宽度有没有横滚;
  - 控制台零报错;
  - 实例是你这个分支起的:端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′)。
  - 夹具跑完删掉并回查残留为 0。**本机 `betting` 库 `test1` 的 2026-090 期不许碰。**

## 5. 文件触碰面

```
src/app/admin/lottery/LotteryReports.tsx
test/(守卫:新文件或并进既有六合彩后台测试)
docs/campaigns/2026-09-11-六合彩修复/verify/task-19/   (新)
```
**不碰** `src/lib/lotteryReports.ts`、`src/app/admin/lottery/LotteryClient.tsx` 与 `lottery-draws/`(T09)、`src/lib/lottery.ts`(T01 / T02)、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/app/admin/lottery/ test/`,有在途就停下来回报。本单不写 `docs/*.md`(实机记录除外)。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,暂存区校验与提交写在同一条命令里。
- 不合并、不推远端、不动 master;不在共享 `.next` 上 `build`,不跑 `prisma generate` / `db push`;实机只连 `betting_test`。
- 后台页动手前读 `.claude/rules/admin-design.md`「金额 / 时间 / 状态一律走共享外壳」那一节。
- 守卫红了三不许(纪律 ②ᵈ)。

### 提交
```
T19 敞口看板热力格:金额一路按分传到底,不再把美元乘回 100(整页白屏,存量缺陷)
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交跑三绿、读守卫与实机记录;**实机记录里必须有列宽 / `scroll.x` / 行高与「看板打得开」的证据**。
- **回报固定五段**:① 做了什么 ② 物证(`EXIT=`;守卫两个方向;实机记录路径)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。回报第一句声明档位(A)与理由。
