# task-04 · 后台「游戏记录」里三方的局不能再只按局号并行:两个玩家同号的局会被并成一行

> 战役 `docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md` 的 T04(块 D4,盘点 #6)。不依赖 PRD,PO 批 plan 即可派。

## 1. 背景

盘点 #6(🟠 bug/规模 C-22):后台「游戏记录」把三方流水**只按 `roundRef` 分组**,不带 provider / 玩家 / 游戏;
cryptogame 的 roundId 是场次号(写侧早已登记「跨游戏撞号」,事件里特意用复合键),读侧没跟上。
后果:两个玩家 / 两款游戏同号的局在记录页并成一行、归到先出现的玩家名下。当前库里玩家少所以看不出来。

派单前取证(**未修**):
```
sed -n 195,215p src/lib/providerGames.ts
```
→ `take: limit * 6` · `const key = t.roundRef ?? t.txRef` · `groups.get(key)`。
写侧的复合键口径在 `src/lib/providerCapabilities.ts`(盘点原文 26-36 行;执行时 `grep -n "roundRef\|复合" src/lib/providerCapabilities.ts` 取当前行号)。
调用方:`grep -rln "listProviderRounds\|adminRoundList" src/app` → `src/app/admin/rounds/page.tsx` · `src/app/api/admin/rounds/route.ts`;
`src/lib/adminRoundList.ts:84` 用 `key: \`provider:${r.id}\`` 当行键 —— **`r.id` 就是这个分组键**,改了它行键跟着变(React key 与详情抽屉的定位都靠它,执行时逐个看)。

## 2. 范围 + 明确不做

**范围**
1. 分组键改为 `provider + userId + (gameCode ?? '') + (roundRef ?? txRef)`,**口径抽成纯函数** `providerRoundKey(t)` 放进 `providerCapabilities.ts` 旁(与写侧同文件,让两边永远一处);
2. `ProviderRoundRow.id` 仍对外给「局号」(展示用),新增 `key` 字段给行键;`adminRoundList.ts` 与页面改用 `key`;
3. 守卫:`test/providerRounds.test.ts`(新):喂两个玩家同 roundRef 的四条流水 → 两行,各自金额只含自己的;同玩家两款游戏同 roundRef → 两行;同玩家同游戏 → 一行(**三条分开**);
4. `docs/CHANGELOG.md` 一条。

**明确不做**
- **不做分页 / 不改 `take: limit * 6`**:盘点里「只取最近 600 行拼 100 局」是同一行的第二半,但它是「规模」类,与本单的「正确性」类不同;而且自研 GameRound 那一侧也是 100 条截断,单改三方一侧会让两侧不对称。**写进 CHANGELOG 作为已知接受项**,指挥官已登记(plan §7 之外另记);
- 不改写侧任何键;
- 不改玩家端余额记录页(它按分录不按局)。

## 3. 交付物

- `src/lib/providerCapabilities.ts`(或紧邻的纯文件)加 `providerRoundKey`
- `src/lib/providerGames.ts`(`listProviderRounds` 用它)· `src/lib/adminRoundList.ts` · `src/app/admin/rounds/page.tsx`(若行键取自 `id`)
- `test/providerRounds.test.ts`(新)
- `docs/CHANGELOG.md`

## 4. 完成判据

- [ ] `grep -n "const key = t.roundRef" src/lib/providerGames.ts` → 0 命中;
- [ ] 三条单测各自证伪过(把键退回 `roundRef` → 第一、二条红,第三条仍绿 —— 回报写明);
- [ ] **浏览器实机(必须)**:`betting_test` 实例租户后台「游戏记录」页,构造两个玩家同 roundRef 的 EH 流水(用 `scripts/e2e-elitehubz.ts` 的签名工具各发一笔 deduct,`GameRoundId` 相同)→ 页面两行、玩家名各归各;截图一张;详情抽屉打开的是点的那一行;
- [ ] `npm run typecheck && npm test` 绿;`npm run docs:check` 绿。

## 5. 文件触碰面

`src/lib/providerCapabilities.ts` · `src/lib/providerGames.ts` · `src/lib/adminRoundList.ts` · `src/app/admin/rounds/page.tsx` · `test/`(新)· `docs/CHANGELOG.md`。
**不碰** `src/integrations/**`、`prisma/`、`promoSubscribers.ts`。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己的路径,禁 `-A`/`.`;证伪在独立 worktree,不动别人在途文件、不 `stash`;不碰 schema;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的 `docs/*.md` **开工前 `git status` 查**,在途的不碰、退回收口单;② **`git commit` 前 `git diff --cached --stat`**。
后台规范(`.claude/rules/admin-design.md`):不改列宽档位、不改 `scroll.x`;隔离(`.claude/rules/multi-tenant-isolation.md`):`listProviderRounds` 的 `where` 来自 `adminScope`,**不许在函数内另拼租户条件**,也不许去掉。
证伪恢复只用字节级备份,命令里不许出现 `git`。

## 7. 验收方式

指挥官核实(对着提交);第 4 节「浏览器实机」单独标出,回报附截图。条款 = 本单第 4 节。
