# T05 · 风控与提现三处小界面:处理弹窗说真话、已处理不可再处理、提现看得到全部原因与「曾标记、由谁放行」;风控告警页列宽合规

> 战役「风控与审计整改」批 0。派单模式:自动。档位 **B**(接口 + 后台页两层)。
> 依据:盘点 #13 · #17 · #26;D-310 ①(告警页列宽进本单);T03 实机量出的列宽问题(`docs/campaigns/2026-09-18-风控与审计整改/verify/t03/live-verify.md` 第三节)。

## 1. 背景

四件小事,都在运营每天用的两页上:① 风控告警「处理」弹窗写着「处置结论(可选)」,服务端却必填 —— 运营第一次点「确认处理」大概率吃一个报错;而且已处理的标记还能再处理一次、覆盖上次结论。② 提现详情抽屉只显示最后写入的那一个转人工原因,而队列悬停能看到全部 —— 一笔同时命中大额与活动稽核的单子,抽屉里只看得到一个。③ 放行过的提现在列表上看不出它曾被风控标记(放行时标记清成「否」,列表只在「是」时显示),谁顶着风控放行的只能去审计日志翻。④ 风控告警页 `scroll.x` 写的是 `'max-content'`、「时间」列没写宽度,1920 下吞掉 687px(违反 admin-design 两条)。

## 2. 范围 + 明确不做

### 做
1. **处理弹窗**:文案改成必填(去掉「可选」),前端空着不许提交、按钮说明原因;**服务端「已处理不可再处理」**:处理那一步只对状态为「待处理」的标记生效(条件更新,改到 0 行即回「该告警已被处理」的 `DomainError` 类拒绝,带 409 或 400,你按既有先例定),两个人同时点也只有一个成功。
2. **提现详情抽屉**的「风控标记」一格读 `reviewReasons`(全部原因),与列表悬停同一个函数 `riskReasonText`(`WithdrawalsManager.tsx:69`)—— 口径只许一份。
3. **列表区分两态**:「需审核」(待审)与「曾标记 · 由 某人 放行」(已放行)。列表读侧 `src/lib/adminWithdrawalList.ts` 把 `riskClearedBy`(`src/lib/withdrawals.ts:344` 放行时写入)与「曾有原因」带出来;「风控」列两态各一个固定形态的标签,没有值时占「—」(admin-design:一格元素数不许随数据变)。
4. **风控告警页列宽**:每列写 width(取 `src/lib/adminColumnWidths.ts` 档位)、`scroll.x` = 列宽之和。

### 明确不做
- 告警详情格的渲染(中文键名、金额按美元、关键字段展开)—— 批 2 T24(D-310 ①)。
- 风控接口收成租户专属 —— 批 4 T43(本单不改权限)。
- 审批页的列宽 / 行高问题 —— 批 4 T42。

## 3. 交付物与取证

- `src/app/admin/risk/RiskClient.tsx` · `src/app/api/admin/risk/route.ts`(仅 POST 处理那一支)· `src/app/admin/withdrawals/WithdrawalsManager.tsx` · `src/lib/adminWithdrawalList.ts` · `test/` 守卫 · 实机与证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t05/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 本单不新增模型,不加字段(`riskClearedBy` 已在提现元数据里) |
| 业务流程 → `docs/flows.md` | ✅ | 风控处置段补一句「已处理的告警不可再处理」(先 grep 找到那一段) |
| 新模块 / features / handover / knowledge-base | ❌ | 无新文件、无新功能、玩家不可见 |
| 功能状态 → `docs/product-architecture.md` | ✅ | 「风控页就地处置」那一行(`:530` 附近)补「结论必填、已处理不可再处理」;提现审核那一处补「曾标记、由谁放行」 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `f3012066`,2026-09-18,指挥官核过)

```
$ grep -n "可选\|scroll=\|max-content\|title: '时间'" src/app/admin/risk/RiskClient.tsx
302: scroll={{ x: 'max-content' }} · 242: title: '时间'(无 width)· 349: placeholder="处置结论(可选)…"
$ sed -n 48,56p src/app/api/admin/risk/route.ts
  if (!(resolution ?? '').trim()) return jsonError('请填写处置结论 …', 400);   ← 服务端已必填
  await prisma.riskFlag.update({ where: { id: flag.id }, data: { status: 'RESOLVED', … } });   ← 无状态条件,已处理可再处理
$ sed -n 652,655p src/app/admin/withdrawals/WithdrawalsManager.tsx   ← 抽屉「风控标记」只读 detailRow.riskType
$ sed -n 428,440p src/app/admin/withdrawals/WithdrawalsManager.tsx   ← 列表「风控」列只在 riskReview 为真时渲染
$ grep -n "riskClearedBy" src/lib/withdrawals.ts src/lib/adminWithdrawalList.ts
src/lib/withdrawals.ts:344(放行时写入)· adminWithdrawalList.ts 无(列表读侧没带出来)
$ grep -n "function riskReasonText" src/app/admin/withdrawals/WithdrawalsManager.tsx
69: function riskReasonText(...)
```

## 4. 完成判据

### 先证明测量工具是对的
- 新守卫两个方向都要断(拆掉修复必红、正常形状必绿);回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. 处理弹窗:结论为空时前端拦住并说明原因;服务端对已处理的标记再处理 → 拒绝、原结论不变(E2E 或接口级用例);两个请求并发处理同一条 → 只有一个成功。
2. 提现抽屉:一笔同时命中两类的提现,抽屉里两个原因都在,与列表悬停文字一致(同一个函数,守卫钉「只有一份」)。
3. 列表:待审显示「需审核」;已放行且曾有原因的显示「曾标记 · 由 X 放行」;从未标记的显示「—」。
4. 风控告警页每列有 width、`scroll.x` 等于列宽之和(守卫可照 `test/adminDesign.test.ts` 既有写法钉)。

### 实机(后台页;自己的实例、`betting_test` 数据)
- 风控告警页与提现审核页,**1350 与 1920 两种宽度各记一份:各列实测宽度、`scroll.x` 数值、行高是否逐行一致**;处理弹窗空结论的提示;已处理再处理的报错文案;抽屉两个原因;列表两态标签。控制台零报错(在 `next dev` 上看)。

### 证伪(≥ 3 份,末行 `EXIT=1`,报错点名被拆项)
- 去掉服务端状态条件 · 抽屉改回只读 `riskType` · 「风控」列改回只看 `riskReview`。恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:`src/app/admin/risk/RiskClient.tsx` · `src/app/api/admin/risk/route.ts`(仅 POST 处理那一支)· `src/app/admin/withdrawals/WithdrawalsManager.tsx` · `src/lib/adminWithdrawalList.ts` · `test/` 守卫 · `docs/flows.md`(一句)· `docs/product-architecture.md`(两处)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t05/`
- **不碰** `src/app/admin/AdminShell.tsx` 与 `src/app/api/admin/risk/open-count/`(T04)· `src/lib/risk.ts` · `src/lib/serviceHealth.ts`(T07)· `src/lib/withdrawals.ts`(只读)· `prisma/` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ;隔离环境拒绝长命令时可改用 `git commit --only <路径>`,提交后 `git show --stat` 核数)。
- 后台页动手前读 `.claude/rules/admin-design.md`(列表页标准形态 · 每列写 width、`scroll.x` = 列宽之和 · 状态用 `StatusTag` · 点不动的按钮要说出为什么 · 顶栏待办「加一项 = 三处同批」)。
- 告警与提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`);业务拒绝抛 `DomainError` 子类。
- **共享库**:`betting_test` 是共用的,造的数据用完删掉,清理挂在「跑完」上;不许清空任何全局表。实机起实例用自己的端口(不要 3000,那是 PO 的实例),先探端口。
- 原始日志一律存成 `.log`(已被忽略),`docs/` 里只放摘要。跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(第 7 条实机证据),第 8 条逐条对本单第 4 节。
- 收口前 PO 走查带上这两页。
