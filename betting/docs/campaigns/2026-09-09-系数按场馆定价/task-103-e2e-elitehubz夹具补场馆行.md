# T103 · `e2e-elitehubz` 夹具补场馆行:让 ⑭ 及其后 27 组重新跑起来

> 战役「系数按场馆定价」收口后的补单(2026-09-10 派)。方向早已裁定:**D-92**(见战役「打码实时读配置」plan §3)。
> 影响面见那边 plan §7.6;本战役 plan 末尾「收口后补记」写了它是怎么漏的。

## 1. 背景

`scripts/e2e-elitehubz.ts` 扮演第三方游戏商 EliteHubz,按对方的方式调我们的钱包,核账本与每一样副作用。

- 本战役把「**没归属到任何场馆的游戏,有效投注系数按 0**」定为规则(PO 已批,fail-closed)。
- 这个脚本造的测试租户**一行场馆都没有**(`grep -n -i -E 'venue|场馆' scripts/e2e-elitehubz.ts` 零命中)
  → 游戏未归属 → 系数 0 → 下注不涨 VIP 经验 → **⑭ 的前置断言**(约 `:791`「下注真的涨了 VIP 经验」)红,
  T02 当时报的原文是 `0n !== 4000n`。**产品没错,夹具跟不上新规则。**
- 🔴 **真正的代价**:脚本是一个串行的 `main()`,⑭ 一抛,**⑮–㊶ 共 27 组全部不跑** ——
  超额派彩冻住(⑰⑱)· 冻住的钱提不走下不了注(㉔–㉗)· 欠款标记(㉘–㉚)· 换票 / 双密钥验签 / 时钟偏差(㉛–㊲)·
  作废局补发派彩不重付(㊳–㊶)。
- 🔴 **CI 不跑它**:它在聚合器 `scripts/test-rewards.mjs` 的 `httpSteps` 里,而 CI 带 `SKIP_HTTP=1`。
  **这 27 组唯一的覆盖就是本地跑这个脚本**,而现在本地也被 ⑭ 挡住。
- 另一处要顺带验的:注单编号战役 T02(`4033c4a`,已合)改了 `src/lib/pendingRounds.ts` 的 `voidPendingRound`
  (多读 `roundSettleTime`、判定按供应商分)。脚本里用它的是 **㊳ 那段(约 `:1750`)** —— 合进来之后没跑过。

## 2. 范围 + 明确不做

### 做
1. **先复现**:在改任何东西之前把脚本跑一遍,确认 ⑭ 红、红在「涨经验」那条前置上。
2. 给 ⑭ 的测试租户(以及跑下来发现同样缺场馆行的其它租户)**补场馆行**,让游戏真的归属到一行。
3. 在造行之后加一条**前置断言**:「这款游戏此刻已归属到场馆行」—— 夹具不够时报错要说出**是夹具不够**,
   而不是甩一个 `0n !== 4000n` 让人去查计提代码(纪律「前置断言 = 夹具足够」)。
4. **跑通整个脚本到最后一行**,不是跑过 ⑭ 就算。
5. 把 `docs/roadmap.md` 那条「`e2e-elitehubz.ts` 第 ⑭ 组红」按结果改掉(修好就划掉并写明提交;
   它原来的措辞只说了「一组红」,**没说挡住了后面 27 组**,改的时候把这一点写进去)。
6. `docs/CHANGELOG.md` 一条。

### 明确不做
- 🔴 **不许把 ⑭ 的断言改成 0**(D-92)。改成 0 当场就绿,但后面「经验退回到 0」就成了**恒真**(本来就是 0),
  「冲正后四样副作用都回退」这件事等于没验,而且不会有任何东西提醒你少了什么。
- **不改生产代码**。跑通之后若 ⑮–㊶ 里有组真的红了,那是**新发现**:**原样上报,留着红**,不在本单里修
  (见 §6 第 ⑦ 条:三不许)。
- 不改聚合器、不改 CI。

## 3. 交付物

| # | 交付物 |
|---|---|
| 1 | `scripts/e2e-elitehubz.ts`:补场馆行 + 归属前置断言 |
| 2 | 复现、修后全量两次跑的**原始输出**(落文件,见 §7) |
| 3 | 证伪记录(见 §4 第 3 条) |
| 4 | `docs/roadmap.md` 那一条改掉 · `docs/CHANGELOG.md` 一条 |

**造行用现成函数,别手写行**:`src/lib/venues.ts` 有 `createVenue(tenantId, input)`(`:265`)与
`ensureAutoVenues(tenantId)`(`:637`),归属判定 `venueOfGame`(`:164`)。先例:`scripts/e2e-rebate-venues.ts` ·
`scripts/e2e-platform-game-venues.ts` · `scripts/e2e-auto-venues.ts`。
⚠️ 一行场馆只属于**一个一级类别**,规则三种都要过「`row.categoryKey === 游戏的一级类别`」这一关
(`src/lib/venueSpec.ts:117`)—— 类别对不上,行建出来了游戏照样未归属,经验照样是 0。**这正是那条前置断言要抓的。**
选哪个函数、怎么建由你定,在回报里写理由。

## 4. 完成判据

1. **先证明问题存在**:修之前的那一次跑,⑭ 红、红的是「涨经验」前置、数字是 0。**不红就停下来报** ——
   roadmap 那条可能已经过期,别在一个不存在的问题上继续做。
2. **修后整个脚本跑到最后**,末行是成功退出(`EXIT=0`);逐组列出 ⑭–㊶ 的结果,**㊳ 那段单独点名**。
3. **证伪,两个方向都要红**(独立 worktree,§6 ②):
   - 方向一:把你补的场馆行拿掉 → 必须红在**你新加的归属前置断言**上,报错说得出「夹具没归属」;
   - 方向二:把生产侧「冲正时回退 VIP 经验」那一步临时拆掉 → ⑭ 的「② VIP 经验回退到 0」必须红。
     这一条证明 ⑭ **现在真的在验回退** —— 修之前它连走到那一行的机会都没有。
4. `npm run typecheck` · `npm test` · `npm run docs:check` 三项绿,**在对着你的提交的干净 worktree 里跑**
   (`git worktree add --detach`)—— 主工作树常年挂着别人的未提交文件,在那里绿不算数(教训 L-63)。
5. 触碰面不出界(§5)。

## 5. 文件触碰面

- `scripts/e2e-elitehubz.ts`
- `docs/roadmap.md`(只改那一条)· `docs/CHANGELOG.md`(只加一条)
- **不许碰**:`src/`(证伪时的临时改动在独立 worktree 里做、用备份恢复,不进提交)· `prisma/` · `scripts/test-rewards.mjs` · `.gitea/`

⚠️ **并行提醒**:注单编号战役的 **T03**(每笔下注发注单号)会改 `src/integrations/elitehubz/wallet.ts`,尚未派出。
开工时 `git log --oneline -3 -- src/integrations/elitehubz scripts/e2e-elitehubz.ts` 看一眼;
**若有人在你之后动了这两处,停下来报**,别自己合。

## 6. 规矩摘要

① 只 `git add` 自己动过的路径,禁 `-A` / `.`;**add 与 commit 同一条命令**;commit 前 `git diff --cached --stat` 逐条确认。
② 证伪在**独立 worktree**;恢复**只用改动前那一刻 `cp` 的字节级备份**,命令里**不许出现 `git`**;每次证伪各备各的,不复用。
③ 🔴 **不许跑 `npm run build`,也不许跑不带 `SKIP_HTTP=1` 的 `npm run test:rewards`** ——
   前者第一步 `prisma generate` 会重写共享的 `node_modules/.prisma/client`(2026-08-17 就这样弄死过 `:3000`);
   后者只认生产那份 `.next/BUILD_ID`,构建旧了会逼你去重建 `:3000`。怎么跑见 §7。
④ 只连 **`betting_test`**,**绝不对 `betting` 写入**。跑脚本之前 `echo` 一次你给的 `DATABASE_URL`,亲眼看到 `betting_test` 再跑。
⑤ **验证命令不接 `head`**,一律 `cmd > 文件 2>&1; echo "EXIT=$?"`;每轮输出文件名带轮次(别读到上一轮的旧文件)。
⑥ 开工与收尾各跑一次 `ls node_modules | wc -l`;`next dev` 会往 `tsconfig.json` 的 `include` 加一行,**收尾只摘自己那一行**。
⑦ **守卫/断言红了:三不许一必须** —— 不许改判定让它绿 · 不许加豁免让它绿 · 不许改被扫内容让它绿;
   必须先判红得对不对,红对了就原样上报(`.claude/rules/change-discipline.md` ②ᵈ)。

## 7. 验收方式(怎么安全地跑起来)

```bash
# 若在 worktree 里:node_modules 与 .env 软链自主仓库(.env 被 gitignore,绝不 add)
ln -s /Users/luckin/Documents/AI/betting-saas/node_modules node_modules
ln -s /Users/luckin/Documents/AI/betting-saas/.env .env

# 测试库地址:照聚合器的推导法(scripts/test-rewards.mjs:44),把库名换成 betting_test
TEST_URL=$(grep '^DATABASE_URL=' .env | sed -e 's/^DATABASE_URL=//' -e 's/^"//' -e 's/"$//' -e 's#/betting?#/betting_test?#')
echo "$TEST_URL"          # 亲眼确认含 betting_test

# 端口先探:3101 被占就换一个,别去测别人的应用
lsof -nP -iTCP:3101 -sTCP:LISTEN

# 隔离目录起 dev 实例(不 build、不碰 .next、不碰 :3000)
#   后台域名分离照聚合器关掉(scripts/test-rewards.mjs:304 的 ADMIN_HOST_OFF 只有这一个变量)
DATABASE_URL="$TEST_URL" NEXT_DIST_DIR=.next-t103-dev PORT=3101 PLATFORM_ADMIN_HOST= npx next dev -p 3101

# 另一个终端:单独跑这个脚本(脚本头第 25 行的写法)
DATABASE_URL="$TEST_URL" BASE_URL=http://localhost:3101 npx tsx scripts/e2e-elitehubz.ts > run-1-复现.txt 2>&1; echo "EXIT=$?"
```

`next dev` 首次编译路由会慢;脚本里有「实例最长 5 秒后读到」这类等待,真超时先看实例日志再下结论。
跑完关掉实例、删掉 `.next-t103-dev`、摘掉 `tsconfig.json` 里自己那一行。

## 回报请写清

1. 复现那一次的原始输出(红在哪一行、什么数);
2. 你怎么补的场馆行、为什么选那个函数、归属前置断言长什么样;
3. 修后全量跑的结果:**⑭–㊶ 逐组**,㊳ 单独一行;
4. 证伪两个方向各自的红(原文);
5. 若有组在跑通后仍红:原文 + 你判断红得对不对 + **没修**;
6. 干净 worktree 里三项判据的原始输出 + worktree 路径 + `git log --oneline -1`;
7. 触碰面差异 · 依赖目录两次计数 · `tsconfig.json` 收尾状态;
8. **自曝**。
