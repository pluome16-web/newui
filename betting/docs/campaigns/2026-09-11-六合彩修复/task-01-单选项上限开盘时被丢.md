# T01 · 单选项接单上限在开盘时被丢(盘点 #1)

> 战役「六合彩修复」第 1 单(**C 档** · 碰庄家敞口护栏)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md` · PRD `docs/prd/2026-09-11-lottery-fixes.md` §3.1(**已批、冻结**,D-173)。
> 落实的裁决:决定 1(做;**存量不补回**)· D-155(本战役只修六合彩这一处,全仓同类由 T13 只读分诊)。
> **从 master 起分支**(`e318ae14` 或更新),在自己的 worktree 里干活。

## 1. 背景

六合彩每个玩法可以配「单选项接单上限」:同一期同一个选项(比如特码 07)全站累计最多接多少钱,用来给庄家的单边敞口封顶。
运营在「六合彩配置」页填了上限,新建期次时它会快照进这一期。**但「确认赔率并开盘」与「改本期赔率」这两个动作走的接口,
校验里没声明这个字段** —— zod 默认把没声明的键剥掉,于是开盘那一刻这一期的快照被覆盖成「没有上限」,**每一期实际都不封顶**,零报错。
唯一痕迹是敞口看板那一列显示「不限」。

后台页面其实把这个字段发出去了(编辑器从配置里带出 `maxOptionCents`,取证 ③),丢在接口那一步。
这次逃过测试,是因为 `scripts/e2e-lottery.ts` 全部直调服务层,**期次赔率那条 HTTP 接口和它的校验没有任何测试打到**。

## 2. 范围 + 明确不做

### A · 一份共用的玩法配置校验
- 在 `src/lib/lotteryConfig.ts` 导出**唯一**的玩法配置 zod(单个玩法一份 + 按玩法的记录一份,名字你定,如 `playConfigSchema` / `playsSchema`),
  字段与 `PlayConfig` 接口(取证 ②)一一对应。
- 配置接口 `src/app/api/admin/lottery/route.ts` 的 `configSchema.plays`(`:100-106`)与期次接口 `src/app/api/admin/lottery/draws/[id]/route.ts` 的 `schema.plays`(`:24-29`)**都改为引用这一份**,各自不再手写。
- ⚠️ `lotteryConfig.ts` **被后台客户端组件直接 import**(`LotteryClient.tsx` · `LotteryBetsClient.tsx`,取证 ⑤)。新加的东西只许用 zod 这种前后端通用的依赖,**不许带进 `server-only` 或 `node:` 模块**(`test/clientBundleSafety.test.ts` 会拦,那条守卫是一次生产停机换来的)。

### B · `setDrawOdds` 不再收 `unknown`
- 签名改成 A 那份 schema 推出来的类型(`src/lib/lottery.ts:111`);两条调用(`draws/[id]/route.ts:52` 改赔率 · `:58` 开盘)传解析后的值。
- **某个玩法的请求里缺 `maxOptionCents` 时,沿用本期快照里的原值,不许落成 0**(0 = 不限)。理由:今天页面总会带这个键,但「缺键 = 不限」正是这次缺陷的形状 —— 往「保住上限」那边兜底,而不是往「放开」那边。这是指挥官代定的实现口径,回报里写明你怎么做的。
- 除此之外 `setDrawOdds` 的行为不变(可改赔率的状态、整份替换本期赔率)。

### C · 守卫(两个方向都要断)
1. **`PlayConfig` 的键集 = schema 的键集**:给类型加一个键而 schema 没有 → 红;反之亦红。编译期断言 + 运行期比对键名清单都可以,写理由。
2. **两个路由都引用这一份**:任一路由里另写一份 `plays: z.record(z.object({ … }))` → 红。源码守卫要**滤掉注释行、按那个路由文件定位**(纪律 ②′);两个路由**各一条断言**,不许合成「至少一个引用了」(纪律 ②⁷)。
3. 这两条是 **CI 里真正拦得住复发的那一层** —— CI 不跑 HTTP 层(取证 ⑥)。

### D · 一条走 HTTP 接口的端到端用例
- 新建 `scripts/e2e-lottery-http.ts`,照 `scripts/e2e-admin-promo-rules.ts` 的形状:`BASE_URL` · 按 `adminSession.ts` 口径程序化签发后台会话当 cookie(`bs_admin_session`)· **拒绝非 `betting_test` 库** · 连不上实例就直说。
  玩家会话照 `scripts/e2e-track.ts` 的写法签发(`bs_session`,取证 ⑦)。**夹具租户自建、跑完删掉**(含异常出口,纪律:收尾挂在「跑完」上不挂在「跑绿」上)。
- 流程(**请求体必须与后台页面同形** —— 先 `GET /api/admin/lottery` 拿配置与期次,再照页面 `mergedDrawPlays` 的合并方式组出 `plays` 原样发,**不许手拼一份**,手拼的话测到的不是页面那条路):
  ① `PUT /api/admin/lottery` 给一个玩法配上限(如特码每选项 $5)→ ② `POST /api/admin/lottery` 建期 → ③ `POST /api/admin/lottery/draws/{id}` `action: publish` 带 `plays` 开盘 →
  ④ 玩家 `POST /api/lottery/bet` 押同一选项:上限内成功、累计超上限被拒(报错说出选项与上限)→
  ⑤ `action: setOdds` 再改一次本期赔率 → 同一选项再押仍被拒(上限没被改丢)。
- 登记进 `scripts/test-rewards.mjs` 的 `httpSteps`(取证 ⑧)。

### E · 存量不补回 + 一次性动作
- 已经开盘的在售 / 排队期,快照里没有上限这个键,**本单不补**(决定 1:中途封顶会拒掉玩家接下来的注)。修复只对之后开盘的期次生效。
- 这是「人必须记得做的一步」:在 `docs/handover-deployment.md` §3「漏了会**静默失效**的动作」加一节 ——
  发布后,发布之前就已开盘的在售 / 排队期**仍不封顶**;运营在六合彩注单页的敞口看板核一次这些期的单选项敞口,之后新开盘的期次才开始封顶。

### 明确不做
- 不补存量快照;不改上限的默认值(「默认不限、不提醒」那条 roadmap 项不并进本战役,D-160);
- 不改下注时的上限判定(`lottery.ts:315-332` 本身是对的);不改作废 / 结算 / 冲正(T02 / T03);
- 不扫全仓同类(T13 在做);
- 不碰后台页面(T14 在拆页)、玩家接口与 `lotteryRules.ts`(T07 在做);
- 不写 `docs/CHANGELOG.md`(D-169:指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lotteryConfig.ts`(共用 schema)· `src/lib/lottery.ts`(只动 `setDrawOdds`) |
| 2 | 两个后台彩票接口改引用共用 schema |
| 3 | 守卫(C 两条)+ 单测 |
| 4 | `scripts/e2e-lottery-http.ts`(新)+ `scripts/test-rewards.mjs` 一行 |
| 5 | `docs/handover-deployment.md` §3 一节 |
| 6 | 证伪留档 `docs/campaigns/2026-09-11-六合彩修复/verify/task-01/*.log`,≥4 份,末行 `EXIT=1`(**不 `git add -f`**;进 git 的是同目录 `证伪摘要.md`:命令、退出码、报错点名的那一项、sha256 —— `docs/review-protocol.md` §10) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema |
| 新增 / 改业务流程或账本副作用 | ❌ | 流程与账本不变,修的是接口把字段丢了 |
| 新增模块 / 新文件落点 | ❌ | 不新增 `src/` 文件(新脚本在 `scripts/`) |
| 新增功能 / 阶段推进 | ❌ | `product-architecture.md` 早就声称「建期快照冻结」,修完才名副其实,状态不变 |
| 已实现功能 → 功能清单 | ❌ | 没有新功能 |
| 玩家侧口径 → 知识库 | ❌ | 玩家端文案不变(上限报错文案本来就有) |
| **一次性运维动作** | ✅ | `docs/handover-deployment.md` §3(见 2-E) |
| 新 npm 脚本 / 常驻进程 / env | ❌ | 只在聚合器里加一行 |
| 新增 / 改后台页面 | ❌ | 不碰页面 |
| CHANGELOG | ❌(不归你) | D-169 |

### 取证(master `e318ae14`,2026-09-11,指挥官逐条核过)

```
① 期次接口的校验没有 maxOptionCents;配置接口有
$ sed -n 24,29p 'src/app/api/admin/lottery/draws/[id]/route.ts'
  plays: z.record(z.object({
    enabled: z.boolean(),
    odds: z.record(z.number().int().min(0)),
    minCents: z.number().int().min(0),
    maxCents: z.number().int().min(0),
  })).optional(),
$ sed -n 104,105p src/app/api/admin/lottery/route.ts
    maxCents: z.number().int().min(0),
    maxOptionCents: z.number().int().min(0).optional(),
$ grep -n "configSchema" src/app/api/admin/lottery/route.ts
98:const configSchema = z.object({
123:    const parsed = configSchema.safeParse(await req.json());
$ grep -n "setDrawOdds(\|action === 'publish'\|action === 'setOdds'" 'src/app/api/admin/lottery/draws/[id]/route.ts'
50:    if (action === 'setOdds') {
52:      await setDrawOdds(tid, params.id, plays);
57:    if (action === 'publish') {
58:      if (plays) await setDrawOdds(tid, params.id, plays);

② 类型与服务层
$ sed -n 14,20p src/lib/lotteryConfig.ts
export interface PlayConfig {
  enabled: boolean;
  odds: Record<string, number>; // optionKey/oddsKey → 毫值
  minCents: number;
  maxCents: number;
  maxOptionCents: number; // 单选项接单上限(每期每选项全租户累计注额,庄家单边敞口封顶);0=不限
}
$ sed -n 111,117p src/lib/lottery.ts
export async function setDrawOdds(tenantId: string, drawId: string, plays: unknown): Promise<void> {
  const res = await prisma.lotteryDraw.updateMany({
    where: { id: drawId, tenantId, status: { in: [...ODDS_EDITABLE] } },
    data: { plays: plays as Prisma.InputJsonValue },
  });
  if (res.count === 0) throw new LotteryError('仅草稿/待开盘/投注中的期次可改赔率(已封盘不可改)');
}
$ grep -n "maxOptionCents" src/lib/lottery.ts
315:      // 单选项接单上限(庄家单边敞口封顶):每 (期,玩法,选项) 已接受注额(非撤单/作废)+ 本次 ≤ maxOptionCents。
316:      // 用本期快照的 maxOptionCents(建期冻结,0=不限)。
317:      const maxOptionCents = BigInt(Math.max(0, Math.floor(Number(rcfg.plays[args.play]?.maxOptionCents ?? 0))));
318:      if (maxOptionCents > 0n) {
331:          if ((already.get(p.option) ?? 0n) + p.amountCents > maxOptionCents) {
332:            throw new LotteryError(`「${p.option}」本期接单已达上限($${Number(maxOptionCents) / 100})`);

③ 后台页面其实把字段发了(丢在接口)
$ grep -n "maxOptionCents" src/app/admin/lottery/LotteryClient.tsx
17:type PlayConfig = { enabled: boolean; odds: Record<string, number>; minCents: number; maxCents: number; maxOptionCents?: number };
459:    const plays = Object.fromEntries(… maxOptionCents: c.maxOptionCents ?? 0 }]));        (配置页保存)
486:            { title: '单选项接单上限($,0=不限)', … }
$ sed -n 134,142p src/app/admin/lottery/LotteryClient.tsx        (本期赔率编辑器的初值 = 模板 ← 本期快照覆盖)
function mergedDrawPlays(d: Draw, cfg: Config | null): Record<string, PlayConfig> {
  const base = cfg?.plays ?? {};
  …
    out[p] = { ...base[p], ...(dp ?? {}), odds: { ...base[p].odds, ...(dp?.odds ?? {}) } };
$ grep -n "'publish'\|'setOdds'" src/app/admin/lottery/LotteryClient.tsx
158:    const j = await post(oddsForId!, { action: 'setOdds', plays });
164:    const j = await post(oddsForId!, { action: 'publish', plays });
   (注意:T14 拆页后这些行会搬到期次管理页的文件里;内容不变)

④ 盘点里的库内实证(盘点原件 #1)
本机 betting 库:走过开盘的 088 / 090 / 091 / 092 期快照都没有 maxOptionCents,唯一没开过盘的 089 有。

⑤ lotteryConfig.ts 被客户端组件引用
$ grep -rln "lib/lotteryConfig'" src/app src/components
src/app/admin/lottery-bets/LotteryBetsClient.tsx
src/app/admin/lottery/LotteryClient.tsx
src/app/api/lottery/draws/route.ts
src/app/api/admin/lottery/route.ts

⑥ CI 不跑 HTTP 层
$ grep -n "SKIP_HTTP" .gitea/workflows/deploy.yml
38:  # **这里仍然不跑 HTTP 层的 6 条**(`SKIP_HTTP=1`):…
172:          SKIP_HTTP: '1'

⑦ HTTP 用例的两种会话怎么签
$ sed -n 21,22p scripts/e2e-admin-promo-rules.ts; sed -n 79p scripts/e2e-admin-promo-rules.ts
const BASE = process.env.BASE_URL ?? 'http://localhost:3001';
const COOKIE = 'bs_admin_session';
  if (!/betting_test/.test(process.env.DATABASE_URL ?? '')) throw new Error('拒绝运行:必须指向 betting_test 库');
$ grep -n "SESSION_COOKIE\|bs_session\|session.create\|createSession" scripts/e2e-track.ts
20:const COOKIE = 'bs_session';
90:  await prisma.session.create({ data: { userId: alice.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });

⑧ 聚合器的 HTTP 段
$ grep -n "const httpSteps\|e2e-admin-promo-rules" scripts/test-rewards.mjs
11:// `e2e-admin-promo-rules` / `e2e-admin-reward-budgets` 要一个真的在跑的服务实例,
263:const httpSteps = [
264:  ['后台营销活动 HTTP E2E', 'scripts/e2e-admin-promo-rules.ts'],
```

## 4. 完成判据

### 行为
- [ ] 经 HTTP 建期、开盘后,玩家押同一选项:上限内成功、累计超上限被拒,报错说出选项与上限。
- [ ] 开盘后再 `setOdds` 一次,上限仍在(再押仍被拒)。
- [ ] 请求里某个玩法缺 `maxOptionCents` → 本期快照沿用原值,不变成 0(单测或 E2E 各一条,写你选哪种)。
- [ ] 配置页保存照常(`PUT /api/admin/lottery` 行为不变,只是引用了共用 schema)。
- [ ] `scripts/e2e-lottery.ts`(服务层)仍全绿。

### 守卫与证伪(守卫**两个方向都要断**,报错必须点名被拆的那一项,≥4 份)
- [ ] F1 给 `PlayConfig` 加一个键、schema 不加 → 键集守卫红;F2 反过来(schema 多一个键)→ 红;
- [ ] F3 在期次路由里改回手写 `plays` 校验 → 「期次路由引用共用 schema」那条红(配置路由那条必须仍绿 —— 两条各管各的);
- [ ] F4 把期次路由的校验恢复成缺 `maxOptionCents` 的旧样子 → HTTP 用例红在「超上限应被拒」那一步;
- [ ] 证伪在独立 worktree 做,备份用 `cp`、恢复命令里不许出现 `git`,恢复后 `cmp`。

### HTTP 用例的测量工具要先证明是对的
- [ ] 跑 HTTP 用例的实例必须是**你这个分支**起的、连的是 `betting_test` —— 端口上有人应答不等于应答的是你(纪律 ①′)。回报写实例端口、`NEXT_DIST_DIR`、起实例时的提交哈希。
  实例用隔离的 `NEXT_DIST_DIR` 与探过的空闲端口(`next dev` 即可);**不许在共享的 `.next` 上 `npm run build`**。

### 收尾(判绿只认退出码)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(若 master 上有别的会话留下的红,逐名列出并证明与本单无关);`npm run docs:check` → `EXIT=0`。
- [ ] `scripts/e2e-lottery-http.ts` 本地 `EXIT=0`;`SKIP_HTTP=1 npm run test:rewards` 仍绿。

## 5. 文件触碰面

```
src/lib/lotteryConfig.ts
src/lib/lottery.ts                                   (只动 setDrawOdds)
src/app/api/admin/lottery/route.ts
src/app/api/admin/lottery/draws/[id]/route.ts
test/(新守卫 / 单测)
scripts/e2e-lottery-http.ts(新)· scripts/test-rewards.mjs(一行)
docs/handover-deployment.md                          (§3 一节)
docs/campaigns/2026-09-11-六合彩修复/verify/task-01/   (新)
```
**不碰** `src/app/admin/`(T14 在拆页)、`src/app/api/lottery/`(T07)、`src/lib/lotteryRules.ts`(T07)、`prisma/`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报。
  **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**(本单只写 `docs/handover-deployment.md`),在途就把要写的内容写进回报第 ④ 段退回收口单(D-169)。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里。
- 不合并、不推远端、不动 master;**不跑共享 `.next` 的 `npm run build`、不跑 `prisma generate` / `db push`**(本单不改 schema)。
- 端到端**只连 `betting_test`**。**本机 `betting` 库 `test1` 的 2026-090 期是 PO 指定样本,任何写操作都不许碰它。**
- 编辑 `src/lib/` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`:本单不碰账本、不碰金额运算;金额一律 BigInt 最小单位。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;可能为 0 的 `grep -c` 写 `|| true`;HTTP 用例的收尾挂在 `trap` 上。

### 提交
```
T01 六合彩单选项上限:两个接口共用一份玩法配置校验,开盘 / 改本期赔率不再丢上限;补 HTTP 端到端(盘点 #1)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 检出你的提交跑 typecheck / 单测 / docs:check;证伪逐份 `EXIT=1` 且点名被拆项;`git show --stat` 不出 §5;第 4 节逐条对到实现上。
- **包 A(T01–T03)全部合入后触发关卡验收**(干净会话独立判卷,考纲在 plan §5)。
- **回报固定五段**:① 做了什么(文件级;缺键兜底怎么做的)② 物证(`EXIT=`;证伪摘要路径;HTTP 实例的端口 / 提交哈希)③ 停下来的问题(没有写「无」)④ 未做的与原因(含退回收口单的文档内容)⑤ 自曝(没有写「这轮没有」)。
  回报第一句声明档位(C)与理由。遇到范围 / 归属 / 口径 / 与既有冲突 / 真金停下来问。
