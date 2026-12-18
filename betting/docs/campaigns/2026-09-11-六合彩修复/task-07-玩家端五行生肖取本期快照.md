# T07 · 玩家端五行 / 生肖取本期快照(盘点 #5 玩家侧)

> 战役「六合彩修复」第 7 单(B 档 · 接口 + 玩家页两层,不碰资金)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`(PO 2026-09-11 批)。盘点原件 `docs/inventory/audit-2026-09-11-六合彩.md` #5。
> 落实的裁决:决定 4(#5 做,**到期 2027-02-06**)· D-157(#5 拆两段,本单只做玩家侧)· D-161(为历史导入留口)。
> **从 master 起分支**(`ca52716e` 或更新),在自己的 worktree 里干活。

## 1. 背景

六合彩的生肖号码与五行号码**每个农历年都会换**。结算用的是每一期**建期时快照**进 `LotteryDraw.mappings` 的那一份(按开奖时刻解析生效年),
而玩家端「特码五行」页显示的号码读的是配置表上一个**已经没人维护的顶层旧字段** `LotteryConfig.wuxing`;
历史开奖、近期开奖、路单里的生肖标签又一律按「当前这一期的生肖年」给**所有旧期**重算。

今天不显形(旧字段恰好等于马年映射,库里各期也都在马年)。**2027-02-06 春节后**运营加羊年映射,
玩家押「金」看到的号码和结算实际判定的号码就不是同一组 —— 必然客诉;跨年的历史期生肖标签也会整体错位。

## 2. 范围 + 明确不做

### A · 玩家接口 `GET /api/lottery/draws`
- `config.wuxing` / `config.zodiacYear` / `config.zodiacNumbers` **一律取本期快照** `draw.mappings`;
  没有当前期(`currentDraw` 为空)时,按 `resolveYearMapping(cfg, 现在)` 解析(与建期同一个函数),**不许读顶层 `cfg.wuxing` / `cfg.zodiacYear`**。
- `recent` 的**每一期带上自己的生肖年**(新字段,如 `zodiacYear`,**必填**):取那一期的 `mappings.zodiacYear`;
  快照里缺这个键的老期,按 `resolveYearMapping(cfg, 那一期的 closeAt)` 补 —— **不许回退成当前期的年份**。
  这一格是给 T15(历史开奖导入)留的口:导入的期次以后直接填它,不用再改玩家页。
- 建议把「期次 + 配置 → 玩家看到的映射」抽成**无 IO 的纯函数**(放 `src/lib/`,别放带 `server-only` 的文件),接口只调它 ——
  这样守卫能喂真实数据形状跑一遍,而不是 grep 源码(纪律 ②ˣ)。

### B · 玩家页 `src/app/lottery/[code]/LotteryPlay.tsx`
按每一期**自己的**生肖年画,逐处改(取证 ②):
- 头部「上期」特码生肖(`:367`);
- 历史开奖弹窗的 `ResultBall`(`:538` / `:540`);
- 右栏 / 移动端抽屉 `SideBoard` 里「近期开奖」的 `ResultBall`(`:632` / `:634`);
- 路单家野肖:`roadCells(特码序列, 单一生肖年)`(`lotteryRules.ts:387`)改成**每个特码带自己的年份**。
  `roadCells` 是纯函数,签名改了要同步改 `test/lottery.test.ts` 里它的用例,并补一条「跨年两期,家野肖各按各的年份判」。
- 「特码五行」玩法的号码标签(`:129` 读 `cfg.wuxing`)与生肖玩法的号码(`:119` 读 `cfg.zodiacNumbers`)走 A 改好的接口字段,页面本身应该不用改取数逻辑;若要改,写理由。

### C · 首渲染不许取服务端与浏览器必然不同的值
本页是服务端直出 + 水合。若要在页面里算「现在」来兜底,按 `.claude/rules/frontend-aurora.md`「首渲染不许取『服务端与浏览器必然不同』的值」处理 —— **兜底放在接口里算**,别放在组件首渲染里。

### 明确不做
- 后台赔率编辑器的五行 / 生肖标签(T08 做);
- 不改结算、不改 `src/lib/lottery.ts`、不改建期快照的内容;
- 不删 schema 里的顶层 `wuxing` / `zodiacYear` 列(本单之后它们在玩家侧不再有读者,删不删留给以后);
- 不扩历史期数(仍是最近 30 期,D-161);不做历史导入(T15);
- 不写 `docs/CHANGELOG.md`(D-169:指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/app/api/lottery/draws/route.ts`(改)+ 纯函数(新,放 `src/lib/`) |
| 2 | `src/app/lottery/[code]/LotteryPlay.tsx`(改) |
| 3 | `src/lib/lotteryRules.ts`(`roadCells` 按期带年份)+ `test/lottery.test.ts` 同步 |
| 4 | 守卫(见 §4)+ 新测试文件 |
| 5 | 证伪留档 `docs/campaigns/2026-09-11-六合彩修复/verify/task-07/*.log`,≥3 份,末行 `EXIT=1`(**不 `git add -f`**;进 git 的是同目录 `证伪摘要.md`:命令、退出码、报错点名的那一项、sha256 —— `docs/review-protocol.md` §10) |
| 6 | 实机记录 `verify/task-07/实机记录.md`(见 §4 L) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema |
| 新增 / 改业务流程 | ✅ | `docs/flows.md` 六合彩一节(`:203` 起)写明「玩家展示与结算同读本期快照,历史每期按自己的生肖年」 |
| 新增模块 / 新文件 | ✅ | `docs/modules.md`(AUTO 块,`npm run docs:sync`)—— 新纯函数文件 |
| 新增功能 / 阶段推进 | ❌ | 不是新功能,是口径修正(状态不变) |
| 已实现功能 → 功能清单 | ❌ | 没有新增功能 |
| 玩家侧规则 / 口径 → 知识库 | ✅(条件) | `grep -n "生肖\|五行" docs/knowledge-base-player.md`;若有一句说生肖按「当年」统一标,改成按每期自己的年份;没有就不动,回报里写明查过 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| 新增 / 改后台页面 | ❌ | 不碰后台 |
| CHANGELOG | ❌(不归你) | D-169 |

### 取证(master `ca52716e`,2026-09-11,指挥官逐条核过)

```
① 玩家接口读的是顶层旧字段
$ sed -n 13p src/app/api/lottery/draws/route.ts
    const [draw, recent] = await Promise.all([currentDraw(user.tenantId), recentSettled(user.tenantId, 'hk6', 30)]);
$ sed -n 18,19p src/app/api/lottery/draws/route.ts
    const drawMappings = (draw?.mappings as { zodiacYear?: string } | undefined);
    const zodiacYear = drawMappings?.zodiacYear ?? cfg.zodiacYear;
$ sed -n 25,27p src/app/api/lottery/draws/route.ts
        zodiacYear,
        wuxing: cfg.wuxing,                                   ← 顶层单值,后台从不更新它
        zodiacNumbers: zodiacNumbers(zodiacYear),
$ sed -n 32p src/app/api/lottery/draws/route.ts
      recent: recent.map((d) => ({ issue: d.issue, normals: d.drawNumbers, special: d.specialNumber, settledAt: d.settledAt })),
                                                                 ← 每期没带自己的年份

② 玩家页全部按同一个年份画
$ grep -n "zodiacYear" 'src/app/lottery/[code]/LotteryPlay.tsx'
21:  plays: Record<string, PlayConfig>; zodiacYear: string;
322:  const zodiacYear = cfg?.zodiacYear ?? 'HORSE';
367:                <span className="au-cap shrink-0 ml-0.5 hidden lg:inline">特{ZODIAC_LABEL[cfg ? zodiacOfClient(data.recent![0].special, cfg.zodiacYear) : 'RAT']}</span>
513:          <SideBoard recent={data.recent ?? []} zodiacYear={zodiacYear} collapsed={sideCollapsed} onToggle={toggleSide} />
524:        <SideBoard recent={data.recent ?? []} zodiacYear={zodiacYear} bare initialTab={sheet === 'recent' ? 'recent' : 'road'} />
538:                  {d.normals.map((n) => <ResultBall key={n} n={n} zodiacYear={zodiacYear} />)}        (历史开奖弹窗)
540:                  <ResultBall n={d.special} zodiacYear={zodiacYear} special />
552:function ResultBall({ n, zodiacYear, special }: { n: number; zodiacYear: string; special?: boolean }) {
556:      <span …>{ZODIAC_LABEL[zodiacOfClient(n, zodiacYear)]}</span>
602:function SideBoard({ recent, zodiacYear, bare, initialTab = 'road', collapsed, onToggle }: {
603:  recent: Recent[]; zodiacYear: string; bare?: boolean; initialTab?: 'road' | 'recent';
608:  const roads = useMemo(() => roadCells([...recent].reverse().map((d) => d.special), zodiacYear), [recent, zodiacYear]);
632:                  {d.normals.map((n) => <ResultBall key={n} n={n} zodiacYear={zodiacYear} />)}        (近期开奖)
634:                  <ResultBall n={d.special} zodiacYear={zodiacYear} special />
794:function zodiacOfClient(n: number, zodiacYear: string): Zodiac {
795:  const base = ZODIAC_RING.indexOf(zodiacYear as Zodiac);
$ sed -n 562p 'src/app/lottery/[code]/LotteryPlay.tsx'
type Recent = { issue: string; normals: number[]; special: number; settledAt: string };
$ grep -n "cfg.wuxing\|cfg.zodiacNumbers" 'src/app/lottery/[code]/LotteryPlay.tsx'
119:        label: <><span className="font-medium mr-1">{ZODIAC_LABEL[z]}</span>{(cfg.zodiacNumbers[z] ?? []).map((n) => <Ball key={n} n={n} small />)}</>,
129:        label: <><span className="font-medium mr-1">{WUXING_LABEL[k]}</span><span className="au-cap font-mono">{(cfg.wuxing[k] ?? []).map(pad).join(' ')}</span></>,

③ 结算用的是本期快照;快照由建期时解析
$ grep -n "mappings" src/lib/lottery.ts | head -4
90:  const mappings: Mappings = resolveYearMapping(cfg, args.closeAt);
96:        status: 'DRAFT', mappings: mappings as unknown as Prisma.InputJsonValue,
418:  const m = draw.mappings as unknown as Mappings;        (结算预览)
487:  const m = draw.mappings as unknown as Mappings;        (结算)
$ sed -n 387p src/lib/lotteryRules.ts
export function roadCells(specialsAsc: number[], zodiacYear: string): Record<RoadKind, RoadCell[]> {
$ grep -n "export function resolveYearMapping" src/lib/lotteryConfig.ts
150:export function resolveYearMapping(cfg: LotteryConfigShape, at: Date): { zodiacYear: string; wuxing: Record<string, number[]> } {

④ 既有测试已覆盖跨年解析(可复用其形状)
test/lottery.test.ts:272-278   startAt 2026-02-17 HORSE / 2027-02-06 GOAT;早于所有 startAt → 用最早一年
```

## 4. 完成判据

### 行为
- [ ] 纯函数:喂「本期快照 = 羊年、顶层字段 = 马年」→ 输出的五行、生肖号码是**羊年**的;喂「没有当前期」→ 按现在解析的年份,不是顶层字段。
- [ ] `recent` 两期分属马年与羊年 → 各自带对的年份;快照缺年份的老期 → 按它自己的 `closeAt` 解析,不是当前期的年份。
- [ ] `roadCells`:跨年两期,家野肖各按各的年份判(新增用例)。
- [ ] 接口响应里每一期都有生肖年这一格(T15 要用)。

### 守卫与证伪(守卫**两个方向都要断**,报错点名被拆的那一项,≥3 份)
- [ ] 守卫一:**玩家接口不许读顶层 `wuxing` / `zodiacYear`**(源码守卫要滤掉注释行、按函数定位,纪律 ②′);配一条行为断言(纯函数喂真实形状)。
- [ ] F1 把接口改回 `wuxing: cfg.wuxing` → 两条都红;F2 `recent` 每期年份改回用当前期的 → 跨年那条红;F3 `roadCells` 改回单一年份 → 家野肖跨年那条红。
- [ ] 证伪在独立 worktree 做,备份用 `cp`、恢复命令里不许出现 `git`,恢复后 `cmp`。

### 收尾(判绿只认退出码)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(若 master 上有别的会话留下的红,逐名列出并证明与本单无关);`npm run docs:check` → `EXIT=0`。
- [ ] `scripts/e2e-lottery.ts` 在 `betting_test` 上仍全绿(本单不改结算,但接口形状变了,要确认没打坏它读的字段)。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
在 `betting_test` 起实例(`next dev`),**造两期已结算、生肖年不同的数据**(一期马年、一期羊年快照;只在 `betting_test`),玩家账号打开六合彩页,`实机记录.md` 写:
- **375px** 与**桌面**(≥1280)各一份截图或 DOM 证据:头部「上期」生肖、「近期开奖」、「历史开奖」弹窗、「路单走势」家野肖 —— 两期的生肖标签按各自年份;
- 「特码五行」玩法的号码与本期快照一致;
- 控制台零报错(`next dev` 下,含水合警告)。

## 5. 文件触碰面

```
src/app/api/lottery/draws/route.ts
src/app/lottery/[code]/LotteryPlay.tsx
src/lib/lotteryRules.ts(roadCells)· src/lib/(新纯函数文件)
test/lottery.test.ts · test/(新测试)
docs/flows.md · docs/modules.md · docs/knowledge-base-player.md(条件)
docs/campaigns/2026-09-11-六合彩修复/verify/task-07/   (新)
```
**不碰** `src/lib/lottery.ts`、`src/lib/lotteryConfig.ts`(T01 要改它)、`src/app/admin/`(T14 在做)、`prisma/`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报。
  **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段退回收口单(D-169)。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里。
- 不合并、不推远端、不动 master;**不跑 `npm run build` / `prisma generate` / `db push`**。
- 造数据与实机**只连 `betting_test`**。**本机 `betting` 库 `test1` 的 2026-090 期是 PO 指定样本,任何写操作都不许碰它。**
- 玩家端动手前读 `.claude/rules/frontend-aurora.md`(`--au-*` 令牌 · `font-mono` 数字 · 首渲染取值 · 每页一个 h1)。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;可能为 0 的 `grep -c` 写 `|| true`。

### 提交
```
T07 玩家端五行 / 生肖取本期快照;历史每期按自己的生肖年(盘点 #5 玩家侧,到期 2027-02-06)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 检出你的提交跑 typecheck / 单测 / docs:check / `e2e-lottery`;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;**实机记录里必须有 375px 与桌面两份证据**。
- 收口前 PO 实机走 plan §4 第 4 条。
- **回报固定五段**:① 做了什么(文件级;纯函数放哪)② 物证(`EXIT=`;证伪摘要路径;实机记录路径)③ 停下来的问题(没有写「无」)④ 未做的与原因(含退回收口单的文档内容)⑤ 自曝(没有写「这轮没有」)。
  回报第一句声明档位(B)与理由。遇到范围 / 归属 / 口径 / 与既有冲突 / 真金停下来问。
