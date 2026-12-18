# T104 · 返水规则页:切换定价模式自由,「阶梯 + 实时结算」改在保存时拦(页面 + 接口)

> PO 2026-09-10 拍板 **A+C**,**不加**「全部改为日结」按钮。PRD `docs/prd/2026-09-07-rebate-venue-split.md` §3.3 与验收清单已加勘误(推翻审查 #5「切换时拒绝」)。

## 1. 背景

返水规则页有两种定价模式(按等级矩阵 / 按打码阶梯),全站二选一。**现状已经做到**:切换按钮只改表单、两套数据每次保存都一起提交、
「当前生效」标签读的是已保存配置。**唯一与 PO 要求不符的一处**:矩阵→阶梯时,若有场馆行配着「实时结算」,页面弹窗拒绝切换
(`src/app/admin/rebate-rules/RebateRulesClient.tsx` 的 `switchMode`,约 `:122-143`)。

为什么当初拦:阶梯只能日结(PRD D-5,`rebateVenueSpec.venueSettleMode` 在阶梯模式下**恒返回日结**,存着的「实时」不删也不生效)。
存进一份「阶梯 + 实时行」的配置,那些行的玩家会从「下注即到账」变成「次日到账」,而后台一个字都不说。

为什么拦错了地方:切换不改配置,拦切换等于不让运营看阶梯表;而**真正会改变玩家体验的动作是保存**。
另外接口(`src/app/api/admin/tenant/route.ts` PUT 的 `rebate` 块)**从来没校过这一条**,绕过页面就能存进去。

## 2. 范围 + 明确不做

### 做(A)
1. **切换自由**:`switchMode` 里那段弹窗与拒绝整个去掉,两个方向都直接 `setMode`。
2. **保存时拦(页面)**:`save()` 里若 `mode === 'tiered'` 且 `realtimeVenuesBlockingTiered({ settleMode: settle }, venueKeys)` 非空 → 不发请求,
   弹窗列出那些行(沿用现有文案与 `nameOf`,标题改成「这些场馆还配着实时结算,阶梯模式下不能保存」)。
3. **保存时拦(接口)**:tenant PUT 收到 `rebate.mode === 'tiered'` 时,用**同一个纯函数**对提交的 `settleMode` 判一次,非空 → `jsonError`(400),
   消息里列**场馆名**(不是 key;取 `listVenues(tenantId)` 解析名字,第二个参数也传这一页列得出来的行 —— 不传会把孤儿键当拦截项,2026-09-08 实撞)。
   判定**只能**调 `rebateVenueSpec.realtimeVenuesBlockingTiered`,不许在接口里另写一遍(`rebateRulesFormSpec` 头注 ④ 早写了「页面与接口共用一份」)。
   ⚠️ 接口只有 `mode` 与 `settleMode` **同批提交**时才判得了;页面每次保存都整块提交,所以是成立的。若只提交了 `mode` 没提交 `settleMode`(别的调用方),
   按**合并后的最终配置**判(读锁内旧配置的 `settleMode`),不许放行。

### 做(C)
4. **阶梯视图的结算方式那一格**:现在是一行灰字「日结 · 阶梯只支持日结」、不可改。改成:**下拉仍可编辑**(与矩阵视图同一个 `Select`),
   对当前值是「实时」的行,格内加一个橙色 `Tag`「阶梯不支持实时 · 保存前改成日结」;值是「日结」的行不加任何东西(一格元素数量不随数据变 ——
   用占位保证行高一致,见 `.claude/rules/admin-design.md`「一格里元素的数量不许随数据变」)。
5. 表格上方(现有「当前生效」那一行附近)在 `mode === 'tiered'` 且有实时行时显示一条 `Alert`(warning):「N 行还配着实时结算,阶梯模式下保存会被拒 —— 改成日结再保存」。
   数字从同一个纯函数的返回长度取。

### 明确不做
- **不加「全部改为日结」按钮**(PO 定),也不加逐行的「改成日结」快捷动作。
- 不改 `venueSettleMode` 的兜底(阶梯恒日结那一条留着,它是接口拦截之外的第二道)。
- 不改存储形状、不改计提侧、不碰 `prisma/`。
- 不动「当前生效」标签与 `pricingStatus` 的口径。

## 3. 交付物

| # | 交付物 |
|---|---|
| 1 | `RebateRulesClient.tsx`:切换自由 · 保存拦 · 阶梯视图格子与 Alert |
| 2 | `src/app/api/admin/tenant/route.ts`:PUT 拦「阶梯 + 实时行」 |
| 3 | 守卫(见 §4 第 3 条),**每条当场证伪** |
| 4 | `docs/CHANGELOG.md` 一条;`rebateVenueSpec.realtimeVenuesBlockingTiered` 的注释把「切换前必须拦下」改成「保存前」(它现在说的是过时的位置) |

## 4. 完成判据

1. **切换**:有实时行时矩阵↔阶梯两个方向都能切,无弹窗;切了不保存,「当前生效」仍显示旧模式(既有行为,不许被顺手改坏)。
2. **保存**:阶梯 + 有实时行 → 页面拦(不发请求)并列出行名;**绕过页面直接 PUT** 同样的 body → 400,消息里有行名;把那些行改成日结 → 保存成功,「当前生效」翻成阶梯;切回矩阵 → 原矩阵数据仍在。
3. **守卫,两个方向都要红**(**测量工具先证明是对的**:每条守卫写完当场拆掉它守的东西看红不红):
   - 接口那一半:钉「PUT 的 `rebate` 写入块里调了 `realtimeVenuesBlockingTiered`,且非空时返回错误」。**用 `test/sliceAt.ts` 的 `regionFrom` 切段**,不许裸 `slice(indexOf…)`(纪律 ②ᵃ);
     反方向:把那次调用删掉 → 红。
   - 页面那一半:钉「`switchMode` 函数体内不再出现 `modal.warning` / `realtimeVenuesBlockingTiered`」+「`save` 函数体内出现 `realtimeVenuesBlockingTiered` 且拦截在 `fetch(` 之前」。
     反方向:把拦截挪回 `switchMode` → 红。
   - 纯函数 `realtimeVenuesBlockingTiered` 的既有单测**一条不动**。
   - **接口行为**:若仓库已有覆盖 tenant PUT 的 HTTP E2E(`grep -rln "api/admin/tenant" scripts/e2e-*.ts`),在那里加一组「阶梯 + 实时行 → 400 · 改日结 → 200」;
     没有就在回报里写明「接口只有源码守卫,无行为断言」,**不许写「已覆盖」**。
4. **实机**(`next dev` · `betting_test` · 有实时行的租户):§4 第 1、2 条逐条点一遍,截图或 innerText 原文进回报;控制台**零 error**
   (antd 弃用告警对照 `test/adminAntdDeprecations.test.ts` 的 `ACCEPTED`,表里没有的要当场处理,不许留)。
5. `npm run typecheck` · `npm test` · `npm run docs:check` 三项绿,**在对着你的提交的干净 worktree 里跑**(教训 L-63)。
6. 触碰面不出界(§5)。

## 5. 文件触碰面

- `src/app/admin/rebate-rules/RebateRulesClient.tsx`
- `src/app/api/admin/tenant/route.ts`(只动 `rebate` 那一块及其所需 import)
- `src/lib/rebateVenueSpec.ts`(**只改注释**)
- `test/`(新守卫;既有 `test/rebateVenueSpec.test.ts` 的纯函数用例不动)
- `scripts/e2e-*.ts`(仅当 §4 第 3 条最后一款成立时)
- `docs/CHANGELOG.md`(一条)
- **不许碰**:`prisma/` · `src/lib/rebate*.ts` 的判定逻辑 · `docs/prd/`(勘误已由指挥官写好)· 其他后台页

先 `grep -rl "realtimeVenuesBlockingTiered\|switchMode" test/` 把钉着这两样的既有守卫列进来(L-47:改了有守卫钉住形状的对象,那条守卫必然要一起改)。

## 6. 规矩摘要

① 只 `git add` 自己动过的路径,禁 `-A` / `.`;**add 与校验暂存区与 commit 写在同一条命令里**(纪律 ②ᶠ);.env 绝不 add。
② 证伪在**独立 worktree**;恢复**只用改动前那一刻 `cp` 的字节级备份**,命令里**不许出现 `git`**;每次证伪各备各的,不复用;红了要核对错误文案点没点名被拆的那一项(②ᵉ)。
③ 🔴 **不许跑 `npm run build`**(`prisma generate` 会重写共享 Prisma 客户端,弄死过 `:3000`)。实机用 `NEXT_DIST_DIR=.next-t104-dev npx next dev -p <空闲端口>`,`DATABASE_URL` 指 `betting_test`,`PLATFORM_ADMIN_HOST=` 置空;收尾删目录、`tsconfig.json` 只摘自己那一行。
④ 只连 **`betting_test`**,**绝不对 `betting` 写入**;实机第一步拿需要鉴权的接口探一次状态码(`localhost` cookie 不按端口隔离)。
⑤ **验证命令不接 `head`**,一律 `cmd > 文件 2>&1; echo "EXIT=$?"`。
⑥ 开工与收尾各跑一次 `ls node_modules | wc -l`。
⑦ **守卫/断言红了:三不许一必须**(②ᵈ)。
⑧ 业务拒绝不许抛裸 `Error`(`.claude/rules/admin-design.md`「反馈」);这条路由的先例是 `jsonError(message, 400)`。

## 7. 验收方式

实机配方见 `docs/operations.md`「后台页面的实机验收」(程序化签发会话,不用密码)。夹具租户要**先有几行实时结算**才验得了;
造行只在 `betting_test`,跑完原样放回(共享夹具,别的会话也在用,纪律「共享夹具 = 只有我在用」)。

## 回报请写清

1. 逐条自评(§4);2. **证伪记录**(每条守卫两个方向,贴错误文案原文);3. **实机原文**:切换两个方向 · 阶梯下保存被拒的弹窗文案 · 绕过页面的 PUT 响应体 · 改日结后保存成功 · 切回矩阵数据仍在;
4. 阶梯视图那一格你怎么保证「日结行 / 实时行」行高一致;5. 接口那一半有没有行为断言(有 → 在哪;没有 → 明写);6. 干净 worktree 三项判据原始输出 + 路径 + `git log --oneline -1`;
7. 触碰面差异 · 依赖目录两次计数 · tsconfig 收尾;8. **自曝**。
