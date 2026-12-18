# T01 · 有效投注系数:纯层改成「场馆行价 + 逐游戏例外」

> 战役:`docs/campaigns/2026-09-09-系数按场馆定价/plan.md` · **考纲 = PRD**(定稿冻结):
> `docs/prd/2026-09-08-turnover-coef-by-venue.md` —— **动手前整份读完 §3.1 / §3.2 / §3.3**。
> 这是战役第一张单,**后面三张都等它**。

## 1. 背景

有效投注系数决定「这笔注算多少流水」,返水 · 奖金打码 · VIP 经验**三方共读**。它现在只能**逐款游戏**配。

真正要修的不是「配不动」,是:聚合商每批带进来几百款新游戏,一律拿默认 100%,而**同场馆的老游戏是 50%** —— 同一批游戏算法不一致,**而没有任何东西会响**。

本单只改**纯层**(无 IO、能真跑单测的那一层),不碰 UI、不碰接口、不接线。

## 2. 范围 + 明确不做

### 做
1. `src/lib/turnoverCoef.ts` 改成两层解析(PRD §3.1 / §3.2 / §3.3)。
2. `coefExceptionCount` 改写。
3. 单测扩到覆盖 PRD §8「单测」那一节的每一条。
4. **机械改调用点让 typecheck 绿** —— 每处传 `venueKey: undefined` 并留 `// TODO(T02/T03/T04)` 注释。

### 明确不做
- **不接真实的场馆解析**(那是 T02 / T03 / T04 各自的活)。
- **不碰任何 UI、接口、脚本的业务逻辑**,只做上面第 4 条那种机械改签名。
- **不改 `effectiveTurnoverCents`**(金额乘法与向下取整方向)、**不改六合彩归并**(`venueGameKey`)。
- 不做数据迁移 —— PRD §3.1 明写本需求**零迁移**。

## 3. 交付物

### 3.1 存储形状(PRD D-1)

```
Tenant.config.turnoverCoef = { byVenue: { [venueKey]: bps }, byGame: { [gameCode]: bps } }
```

**判别式靠形状,不靠版本号**:旧平表的值**全是数字**,所以 `byVenue` / `byGame` 在旧数据里要么不存在、要么是数字,**永远不可能是对象**。

```
新形状 ⟺ typeof raw.byVenue === 'object' || typeof raw.byGame === 'object'
```

旧平表**原样读成 `{ byGame: <平表> }`**(语义等价:旧数据本来就全是逐游戏例外)。

⚠️ **不许用 `v: 2` 这类版本键判别** —— 平表里一个叫 `v` 的游戏码会让判定当场歧义。

> 🔴 **这条兼容读是本战役最承重的一行**。丢掉它 = 存量租户配过的系数**全部静默回落 100%**,而后台看着一切正常。**必须有一条单测钉住它,并且证伪(把兼容读拆掉)时必须红。**

### 3.2 解析顺序(PRD D-2)

① `byGame[venueGameKey(gameCode)]` 逐游戏例外 → ② `byVenue[venueKey]` 行价 → ③ **100%** 默认。

两条既有容错口径**原样保留,两层各判一次**:是数但越界 → 夹进 `[0,10000]`;**压根不是数 → 当作没配、继续往下**(不是当成 0)。

### 3.3 三态(PRD D-3,**本单最容易写错的一行**)

| `venueKey` | 取什么 |
|---|---|
| `string` | 走 3.2 |
| `null`(**已解析,归不到任何场馆**) | **0** |
| `undefined`(**没解析出来 / 查库失败**) | **100%** |

**一句 `if (!venueKey) return 0` 就能把后两档合并掉,而合并之后测试多半还是绿的**(正常路径不受影响)。代价:一次数据库抖动让那段时间的经验**永久不涨**、流水已过退不回来、后台零信号。

**照 `wagerVenueSpec.resolveWagerBpsFromScope` 抄这三态的写法,别自己发明** —— 那里已经把同样三档分开处理过,注释写着为什么。

### 3.4 签名:用**必填属性**,不用可选参数

漏传的形态是那一处静默按「没有场馆」算(恒 100%)且**不报错**。用必填属性(值可以是 `undefined`)让 typecheck 挡住。

### 3.5 `coefExceptionCount`

现在 `Object.keys(map)` 遍历平表;新形状下会把 `byVenue` / `byGame` 两个键**当成游戏码数进去**。后台那句「例外 M 款」由它算,数错了运营会去找一款不存在的例外。

## 4. 完成判据

- [ ] **旧平表兼容**:一份真实形状的旧配置,逐款与改造前的期望值**逐位相同**;**拆掉兼容读 → 必须红**(写明证伪记录)。
- [ ] **判别式**:旧数据里恰好有个叫 `byVenue` 的游戏码(值是数字)时,**仍按旧平表读**。
- [ ] **三态各一条断言,不许合并**;**再加一条证伪**:把实现改成 `if (!venueKey) return 0` → `undefined` 那条必须红。
- [ ] 解析顺序:例外 > 行价 > 默认,三档各一条。
- [ ] 容错:越界夹住;**非数值继续往下(断言它不等于 0)**;两层各验一次。
- [ ] 六合彩:`hk6:tema` 的**行价与例外都走 `hk6`**。
- [ ] `coefExceptionCount` 不再把结构键当游戏码。
- [ ] `npm run typecheck` 绿(机械改完调用点之后)· `npm test` 绿 · `npm run docs:check` 绿。
      **`; echo "EXIT=$?"` 收尾,不许接 `head`。**
- [ ] 每个 `// TODO(T02/T03/T04)` 都写清**那一处将来该从哪拿 venueKey**,回报里列全。

## 5. 文件触碰面

```
src/lib/turnoverCoef.ts          ← 主体
test/turnoverCoef.test.ts        ← 单测
以及这些调用点(只做机械改签名 + TODO 注释,不接线):
  src/lib/gamePlane.ts:133 · src/lib/vipView.ts:55 · src/lib/wagerVenueSpec.ts:173
  src/lib/rebateAccrual.ts:80,215
  src/app/api/admin/game-plane/effective/route.ts:87
  src/app/api/admin/turnover-coef/route.ts:40,78
  scripts/venueMaterializeSpec.ts · scripts/materialize-venues.ts:386
```

⚠️ **这是指挥官查的,不是全部。差异当场说,以你查出来的为准** —— 本指挥官在上一个战役的触碰面清单漏过四次,每次都是执行会话接住的;这个 PRD 四轮审查也是每轮都还在出新的。

## 6. 规矩摘要

① 只 `git add` 自己动过的路径,**禁 `-A` / `.`**;**`git add` 与 `git commit` 写在同一条命令里**(拆两步会被并行会话卷走,实撞过);commit 前 `git diff --cached --stat` 逐条确认。
② 证伪在**独立 worktree**(`git worktree add --detach` + 软链 node_modules);主树里别人的在途文件一个不许动,**含 `git stash`**;清理只用 `git worktree remove --force`。
③ 证伪恢复**只用改动前那一刻 `cp` 的字节级备份**,恢复命令里**不许出现 `git`**,备份不跨证伪复用。
④ **不要跑 `npm run build`**(第一步 `prisma generate` 会重写共享的 Prisma 客户端,可能弄死本机跑着的实例)。
⑤ 开工与收尾各跑一次 `ls node_modules | wc -l`,两个数写进回报;不一致立刻停手上报。
⑥ 已知:别条战役的台账守卫在**已提交状态**上可能有红、主树是绿的 —— **那不是你的**。

## 7. 验收方式
指挥官在独立 worktree 里对着**提交**跑三项判据 + 复核证伪记录。条款就是第 4 节。

## 回报请写清
1. 逐条自评;2. **证伪记录**(兼容读、三态合并,各一条,写明红在哪);3. 每个 TODO 该从哪拿 venueKey;4. 触碰面差异;5. 依赖目录两次计数;6. **自曝**,没有就明写「这轮没有」。
