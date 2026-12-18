# task-02 回报 · 三方游戏里余额不足 → 退全屏 + 弹充值

> 派单:`task-02-三方游戏内余额不足入口.md`(方案 A,我方侧)。执行会话 2026-09-05。
> **提交:`6fbf685`,分支 `claude/task-02-low-balance`(从 `3a5f5bc` 拉出)。未推远端、未合 master。**
> 为什么在分支上而不在主工作树:开工时主工作树有另一会话的**合并在途**(`.git/MERGE_HEAD` 在、`docs/CHANGELOG.md` 冲突态、五个文件已暂存),
> 在那里 `git commit` 会替对方把合并收掉。所以按「验证与证伪一律在独立 worktree」做,整单都在自己的 worktree/分支里。

## 1. 什么变了(业务语言)

- 玩家在 **EliteHubz / cryptogame 的游戏里**下注被钱包拒「余额不足」时,我方页面在 **≤10 秒**内自动**退出全屏并弹出充值弹窗**(原来全屏里零入口)。
- 一分钱不动:钱包只多了「记一下这个人刚被拒了」这一行,记账、幂等锚、给对方的返回码(301 / 1001)全部原样。
- 同一次被拒只弹一次;玩家关掉弹窗后不再弹,除非 60 秒后又被拒一次。进页面时如果 60 秒内曾被拒,不弹(那是进来之前的事)。
- 信号**只给本人本租户**看:同租户别的玩家、别的租户的同名玩家,接口里都是 `null`。
- 信号落库(`SystemState`),不是进程内存:生产多实例下,钱包回调打到哪台、玩家轮询打到哪台不一定同一台,进程内的话会「永远不弹且零报错」。
- 不改自研 / 六合彩那两处弹窗;不动对方 launch 参数、不发函;负余额限玩(T08)要落同一条信号时调 `recordLowBalance()` 即可。

## 2. 完成判据逐条

| 条款 | 结果 |
|---|---|
| 纯层单测:60 秒内重复只算一次 / 61 秒后算新 / 跨玩家互不影响 | ✅ 三条分开写,另加「客户端新信号判定」「坏行解析」两条 |
| 接线守卫:EH 抛 301 前紧邻落信号;cg 同形 | ✅ 各一条,`regionFrom` 取段;并断言在幂等短路**之后**、分支里无记账原语 |
| `inGameTopup` 第三处:`GameWallet` 含 `openWallet('deposit')` 且无 `href="/wallet/deposit"` | ✅ 下限 2(按钮 + 信号路径各一) |
| `/api/wallet` 字段只对本人 | ✅ 单测(内存假件跑真函数:本人 ISO / 同租户他人 null / 他租户 null)+ HTTP 实测(alice 有值、bob `null`,见 §3) |
| **浏览器实机** | ✅ 见 §3,三张图 |
| typecheck / test / docs:check | ✅ `TYPECHECK EXIT=0` · `# tests 3089 / pass 3089 / fail 0 · TEST EXIT=0`(新增 11 条)· `DOCS:CHECK EXIT=0` |

## 3. 实机(betting_test,worktree 自建产物,:3002)

夹具:自建租户 + 两个各 $5 的玩家(alice / bob)+ 一款 EH 目录游戏上架;EliteHubz 接入行临时指到本机假 `/start`(回一个静态页当游戏画面),跑完**原样放回**,租户与会话按 tokenHash 精确删,残留 0;生产 :3000 全程 200。

**HTTP 层**(扮演对方用 `e2e-elitehubz.ts` 同口径签名发 deduct $999 / 余额 $5):
- 返回 `Code 301 insufficient_fund`,余额仍 $5.00;alice 的 `/api/wallet` → `lowBalanceAt: "2026-09-05T15:09:10.927Z"`,**bob → `null`**;
- 60 秒内再拒一次:`lowBalanceAt` **不动**(去重成立)。

**浏览器**(本机 Google Chrome `--headless=new`,CDP 驱动;详见 §5 自曝):
1. 进 `/games/launch/eh:T02EH_MAIN`,余额 $5.00 → 真点 ⛶ → `document.fullscreenElement = #game-stage`,头部按钮不可见 → 截图 **01**;
2. 发一笔超余额 deduct(15:16:42) → **4.5 秒**后 `fullscreenElement === null` 且出现「充值」弹窗;退全屏调用到弹窗出现 **10ms**;→ 截图 **02(昼)** / **03(夜)**;
3. Esc 关弹窗 → 再等 12 秒(信号仍在新鲜期、轮询继续)→ **不再弹**;
4. 控制台零报错。

截图:`docs/campaigns/2026-09-05-游戏接入生产就绪/task-02-实机/01-全屏中.png` · `02-退全屏后弹充值-昼.png` · `03-退全屏后弹充值-夜.png`

## 4. 证伪(五条各红在该红的那条,恢复只用 `cp` 字节级备份)

EH 删落信号行 → 1 红 · cg 删落信号行 → 1 红 · GameWallet 改跳页且不退全屏 → 2 红 · `visibleTo` 不核玩家 → 1 红 · `GET` 接收 request → 1 红。恢复后 13/13。

## 5. 自曝

- **内置浏览器面板做不了这单的实机**:`requestFullscreen()` 直接 `Permissions check failed`;而且面板里 `document.hidden` 恒 `true`,轮询按设计不跑、定时器还被节流 —— 我先在那里等了两轮以为没触发。Claude in Chrome 扩展未连接、`screencapture` 无权限、仓库无 playwright。最后用本机 Chrome headless + CDP 才拿到**真全屏**与 PNG。已记入记忆。
- 第一次 headless 截图把昼模式的图命名成了「夜」,看图才发现,重截了一张真夜色。
- 假游戏页第一版没写 charset,面板截图里是乱码;改后重截。

## 6. 文档:在途未碰的,交给收口单

- `docs/CHANGELOG.md` 在主工作树处于**合并冲突态**(`UU`),按派单「在途的不碰、退回收口单」**没写**。可直接粘贴的条目:

```md
## 2026-09-05(六)· 三方游戏里余额不足:自动退全屏 + 弹充值(T02,方案 A 我方侧)

**什么变了(对玩家)**:在 EliteHubz / cryptogame 游戏里下注被拒「余额不足」时,页面 ≤10 秒内自动退出全屏并弹出充值弹窗;同一次被拒只弹一次,关掉后不再弹,60 秒后再被拒才会再弹。原来全屏里零入口。
**口径**:钱包在判定余额不足、抛错之前落一条信号(幂等短路之后、不动记账、best-effort 绝不把 301 变 500);`/api/wallet` 回 `lowBalanceAt` 只按会话里的租户与玩家读;信号落 `SystemState`(多实例)。判定在 `lowBalanceSignalSpec.ts`。负余额限玩(T08)拒下注时调同一个 `recordLowBalance()`。
**验了什么**:单测 3089 全绿(+11);五条证伪各红;betting_test 实机(headless Chrome 真全屏 → 拒一笔 → 4.5s 退全屏 + 弹窗 → Esc 后一个轮询周期不再弹 → 零 console 报错),截图见 `docs/campaigns/2026-09-05-游戏接入生产就绪/task-02-实机/`。
证据:`src/lib/lowBalanceSignal{Spec,}.ts` · `GameWallet.tsx` · `api/wallet/route.ts` · 两家 `wallet.ts` 各一行 · `test/lowBalanceSignalSpec.test.ts` · `test/inGameTopup.test.ts`。提交 `6fbf685`。
```

- `docs/knowledge-base-player.md`:`grep "余额不足"` 零命中,没有既有口径要改,未动。
- `docs/roadmap.md`(干净)那一行已移出;`docs/modules.md` AUTO 块由 `docs:sync` 重生成;`.claude/rules/frontend-aurora.md` 弹窗例外那句扩到三方页。

## 7. 排队 / 提醒

- **本单须在块 A 的 T06 之前合入**(同碰两家 `wallet.ts`)。
- 合入时 CHANGELOG 条目见 §6。
