# T02 · 四个调用点接线 + 删死参数与那四次多余查库

> 战役 plan:`docs/campaigns/2026-09-09-打码实时读配置/plan.md` · **考纲 = PRD(定稿冻结)**:`docs/prd/2026-09-09-wagering-live-config.md`,读完 **§3.1 / §3.3d / §3.3e / §5**。
> 前置 **T01 `ea536cd` 已核实完成**(纯层就绪,四个调用点暂传 `undefined`)。

## 1. 背景 —— 🔴 **本单是上线前置**

T01 只改纯层。现在四个调用点传的是 `undefined`,而那一档的语义是「配置取不到 → **按 100%**」。

**所以此刻的状态是:所有「跟随配置」的在途奖金全按 100% 推进 —— 奖金比应有的更容易打完,钱往外的方向。** 每笔注会打一条 `[wagering] ⚠️ 拿不到租户打码配置` 的日志。

**T01 与本单必须一起上线。** 已在 plan §6 登记为 PO 持有。

## 2. 范围 + 明确不做

### 做
1. **四个调用点传当前配置**(必填属性,T01 已用 `@ts-expect-error` 钉住漏传编译不过)。
2. **删 `recordWagering` 的 `keys` 死参数**(T01 在签名上写着「T02 删」)。
3. **删四处 `planeKeys` 计算** —— 连带消掉 roadmap 第 103 行那个 N+1。

### 明确不做
- **不碰玩家端展示与改名**(T03,可能与你并行)。
- **不碰文档回写 / roadmap**(T04)。
- 🔴 **不许删 `gamePlaneKeys` 这个函数本身** —— 它还有三个活消费方:`api/admin/game-plane/effective/route.ts:72`(生效值总览的归属原因)· `scripts/materialize-venues.ts:232`(存量物化)· 若干 E2E。**只删下注路径上那四次调用。**

## 3. 交付物

### 3.1 四个调用点(⚠️ **这是指挥官 grep 的,而我在这份 PRD 上两次数漏过三方那条路**)

```
src/games/engine.ts:182                      自研游戏引擎
src/lib/lottery.ts:576                       六合彩结算
src/integrations/cryptogame/wallet.ts:287    三方 · cryptogame
src/integrations/elitehubz/wallet.ts:384     三方 · elitehubz
```

**四处都已有 `tenant` 对象**(它们在用它算经验),取配置零额外查询。

🔴 **配置必须在打开下注事务之前解析好** —— `recordWagering` 的硬约束是「除奖金行不发任何查询」,理由是「一次查库失败绝不能回滚一笔真实下注」。**不许**在事务内取。

### 3.2 删四处 `planeKeys` 计算 —— **顺带消 N+1**

四处都是这个形状:
```
let planeKeys: PlaneKeys | undefined;
try { planeKeys = await gamePlaneKeys(...); } catch { planeKeys = undefined; }
```
**实测:它只喂 `recordWagering`,别的什么都不喂。** `keys` 一删,这四段整体没有消费方。

🎁 **其中 `src/lib/lottery.ts:572` 那一句在逐用户循环里** —— 正是 **roadmap 第 103 行**登记的「六合彩结算循环里 `gamePlaneKeys` 仍是逐 (用户 × 玩法) 查库」。**删掉它 = 那个 N+1 消失。** 在回报里点名(T04 负责去划掉那条待办)。

### 3.3 `PlaneKeys` 类型能不能一起删 —— **你自己查,别信我**

`keys` 与四处计算删完之后 `PlaneKeys` 可能变成死类型,**也可能不是**(它是 `gamePlaneKeys` 的返回类型,而那个函数要留)。
**跑一次 `grep -rn "PlaneKeys" src scripts test` 再决定**,并把输出贴进回报。

## 4. 完成判据

- [ ] **四处都传真实配置**;`grep` 全仓不再有传 `undefined` 的下注路径(测试夹具除外)。
- [ ] **`[wagering] ⚠️ 拿不到租户打码配置` 那条告警在正常下注时不再出现**(实测,不是推理)。
- [ ] **配置在事务外解析**(贴代码位置);`recordWagering` 内**仍然零查询**。
- [ ] `keys` 参数已删;**四处 `planeKeys` 计算已删**;`gamePlaneKeys` **仍在**且三个活消费方各自还能用(各钉一条)。
- [ ] **证伪**:把任一调用点改回传 `undefined` → 必须红(**四处各一条,不许合并**)。
- [ ] **E2E 真跑**:`e2e-wager-venue` · `e2e-refund-wagering`,并**新增/改一条**验「改配置 → 在途奖金下一笔按新值」。
- [ ] `npm run typecheck` · `npm test` · `npm run docs:check` 全绿,**`; echo "EXIT=$?"` 收尾,不许接 `head`**。已知别条战役有 2 条红、主树绿 —— **那不是你的**。

## 5. 文件触碰面
```
src/lib/bonus.ts(删 keys)· src/lib/gamePlane.ts(可能删 PlaneKeys)
src/games/engine.ts · src/lib/lottery.ts
src/integrations/{cryptogame,elitehubz}/wallet.ts
test/ · scripts/e2e-*(签名变的那些)
```
⚠️ **这是我 grep 的,不是全部。** T01 查出我漏列了 5 个文件(教训 L-60:**列「改动点」不等于列「被删符号的消费方」**)。**删任何符号前自己单独 grep 一次,差异当场说。**

## 6. 规矩摘要
① 只 `git add` 自己动过的路径,禁 `-A` / `.`;**add 与 commit 同一条命令**;commit 前 `git diff --cached --stat` 逐条确认。
② 证伪在**独立 worktree**;主树别人的在途文件一个不许动,**含 `git stash`**;清理只用 `git worktree remove --force`。
③ 恢复**只用改动前那一刻 `cp` 的字节级备份**,命令里**不许出现 `git`**。
④ **不要跑 `npm run build`**;`next dev` 会往 `tsconfig.json` 加一行,收尾只摘自己那一行(那里已有别人的残留,别顺手清)。
⑤ E2E 只跑 **`betting_test`**,**绝不对 `betting` 写入**。⚠️ 实机第一步拿需要鉴权的接口探状态码(cookie 不按端口隔离,L-55)。
⑥ **T03 可能在并行**(玩家端展示 + 改名),不认识的路径不碰。
⑦ 开工与收尾各跑一次 `ls node_modules | wc -l`。

## 7. 验收方式
指挥官对**提交**跑判据 + 复核证伪 + 确认那条告警真的消失。条款就是第 4 节。

## 回报请写清
1. 逐条自评;2. **四条证伪各自的记录**;3. `PlaneKeys` 你查出来能不能删、grep 原始输出;4. N+1 消掉的代码位置;5. 触碰面差异;6. 依赖目录两次计数;7. **自曝**。
