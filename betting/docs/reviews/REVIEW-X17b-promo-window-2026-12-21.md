# 验收报告 · X17b 申请制活动按「被申请的那一期」判活动时间窗(C 档 · 资金)

- 验收对象:PR https://github.com/pluome16-web/newui/pull/2 · 区间 `db7fa75..ab8dd27`(终点写死 `ab8dd27`)
- 验收方:独立、只读的云端验收会话(未参与任何开发决策)· 日期 2026-12-21
- 物证摘要:`docs/reviews/evidence-2026-12-21-X17b-review/evidence.md`(下称 **E**,节号 E1–E9)+ 同目录 4 张截图
- **结论:🟢 通过**(依据见 §7;另有 2 条不阻塞、需 PO 知会的观察 O-1 / O-2,1 条验收方自曝 S-1 请 PO 过目)

---

## 1. 开工能力自检(六项,均为实测)

| 项 | 结果 | 实测命令与输出 |
|---|---|---|
| 读文件 | **实测通过** | `ls docs/ && head -5 CLAUDE.md`(review worktree 的 `betting/`)→ 列出 `CHANGELOG.md architecture.md …`,CLAUDE.md 首行 `# CLAUDE.md · Betting SaaS`;`READ EXIT=0` |
| 执行命令 | **实测通过** | `npm run typecheck; echo EXIT=$?` → `EXIT=0` |
| 跑测试 | **实测通过** | `npm test` → `# tests 9915` · `# pass 9898` · `# fail 0` · `# skipped 2` · `# todo 15` · `EXIT=0`(开发方 / 指挥官报 9915 / 0 / todo 15,**对得上**) |
| 连测试库 | **实测通过** | `psql "$betting_test" -tAc 'select current_database(), current_setting($$TimeZone$$), (select count(*) from "Tenant")'` → `betting_test\|UTC\|1` |
| 开浏览器 | **实测通过** | `node -e "…chromium.launch()…setContent('<title>ok</title>')…"` → `title=ok ver=159.0.8154.112`,`EXIT=0` |
| 写文件 | **实测通过** | `echo t > docs/reviews/.probe && ls … && rm …` → `WRITE OK`,随后 `git status --porcelain` 为空 |

环境(B):本地 PG 16 簇 `initdb` 到仓库外 `/home/user/pgdata`,只建 `betting` / `betting_test` 两库并设 UTC;Debian 默认簇 `16/main` 未启动。`.env` 由 `.env.example` 复制、三把密钥 `openssl rand -hex 32` 现生成,**只放在 review worktree**(被 `.gitignore:18` 忽略;主树一字未动),键数 28,值未打印。两库各 `prisma db push --skip-generate` + `npm run seed`(各 `Tenant` = 1)。—— 其中对 `betting` 的这一步见自曝 **S-1**。

## 2. 开工 HEAD / 收工 HEAD

| | 开工 | 收工 |
|---|---|---|
| 主工作树 `main` HEAD | `90a9806` | `90a9806` |
| `origin/claude/x17b-promo-window`(FETCH_HEAD) | `ab8dd27` | `ab8dd27` |
| 只读 review worktree | `/home/user/wt/review` @ `ab8dd27`(detached) | 同,`git status --porcelain` 空 |

一致,不影响判定。`db7fa75` 是 `main` 的祖先(`git merge-base --is-ancestor` 通过)。所有判定基于 `ab8dd27` 已提交内容(detached worktree,等价于 `git archive ab8dd27` 快照;改前对照用 `db7fa75` 的 detached worktree)。

## 3. 验收区间与输入包清单

区间 `db7fa75..ab8dd27`:2 个提交(`233f82c` 实现 · `ab8dd27` 合并),19 个文件,+733 / −47。

| 输入 | 在 `ab8dd27` 里 | 备注 |
|---|---|---|
| PRD `betting/docs/prd/2026-12-21-promo-application-window.md`(§-1 PO 答复 · §4 · 附录 A) | ✅ | 不在本区间 diff 内(之前已合),内容按快照读 |
| 附录 A SQL `verify/X17/prod-check.sql` | ✅ | 区间内未改 |
| 任务卡 `task-X17b-申请制活动按时间窗拒绝实现.md` | ✅ | |
| `CLAUDE.md` 合入清单 | ✅ | 在 `betting/CLAUDE.md`(仓库根没有 `CLAUDE.md`,不算缺项) |
| 开发方核验 `verify/X17b/`(summary.md、commander-merge-check.txt、evidence-excerpts.txt、5 张截图) | ✅ | 只当线索。summary 引用的 `.log`(`guard-before-red.log`、`e2e-sweep-run*.log`、`live.log`、`test.log` 等)**均不在库里**(按 `*.log` 忽略策略),无法复核 —— 相关声称一律由验收方重跑取证 |
| X17 一次性库复现脚本(PRD §4「修后复跑复现」所指) | ❌ 不在库 | `verify/X17/` 只有 summary / sql / 摘录;以验收方同形夹具代替(E2),见 §6 |

输入包足以开工(唯一缺项可用等价实测替代)。

## 4. 逐条判定表

物证列的 E 节号指 `evidence.md`;「重跑」均为验收方本机实跑。

### 4.1 PRD §4 验收逐条(口径以 §-1 PO 答复为准:Q3a=B · Q1(a)(b) 都加 · Q3d 玩家 A / 运营 A · Q5 fail-closed)

| # | 条款 | 判定 | 物证命令(摘要) | 处置 |
|---|---|---|---|---|
| 1 | 窗口外:报价 0 + 玩家文案;申请被拒且不落单;提交审批被拒且仍 PENDING;执行被拒、零 RewardGrant、零分录,申请单 / 审批单 FAILED,原因为运营文案 | **满足** | E2:两租户(tz 480 / 0)× 三种窗口外(截止早 1ms / 截止 3 天前 / 起点晚 1ms)真库全链路:申请 `refused: 活动已结束,不能再申请`、落单 0;提交 `refused: 活动已于 … 结束,这一期(…)不在活动时间内,不发放`、仍 PENDING、审批单 0;执行 `FAILED`、`RewardGrantΔ 0 · JournalEntryΔ 0 · 余额 0 -> 0`、申请单与审批单同句原因、提交人通知 +1。报价 0:单测 ① 绿(`npm test` #5573)+ 代码 `promoApplications.ts:174-179` 在取数前 return | — |
| 2 | 窗口内:四处照常放行,金额与改前逐分相同 | **满足** | E1:同一夹具、同一 `NOW`,改前 `db7fa75` 与改后 `ab8dd27` 各报价 81 次(3 时区 × 日 / 周 / 月 × 10% / 7% 封顶 / 截止恰为终点),`diff` 退出码 0、两份 sha256 相同(`483dbe44…`),42 次非零。E2 `IN`:申请 5000 → 提交 → 批准 → `APPROVED`,RewardGrant +1、余额 0 → 5000 | 开发方对此条的证据是「E2E 断言 5000 = 10% 公式」,并非改前改后对比 —— 本报告 E1 补上 |
| 3 | 截止那一毫秒(`endsAt == T`)算期内,过一毫秒算期外 | **满足** | E2 `END_EQ` 照发 5000 / `END_M1` 全拒零发放(两种时区);E3 `end+0 IN` / `end-1 OUT` 四种时区;起点一侧 `start+0 IN` / `start+1 OUT` | 起点一侧的后果见观察 O-1 |
| 4 | Q3a=B:定时结算与申请这条路逐期一致(对拍) | **满足** | E3:4 种租户时区(480 / 0 / −300 / 330)× 14 条规则(截止、起点各在 T 的 −1d…+1d 七档),真库 `applySelf` vs 真库 `runSweepExecutorForTenant` 是否代建:`PARITY_MISMATCH=0`(56/56)。改前代码同一探针 `PARITY_MISMATCH=24`(证明探针看得见差异) | — |
| 5 | 隔离:只用本租户活动与申请单;反解时区取本租户 | **满足** | E4:A 租户 id 提交 B 的申请单 → `申请不存在`;A 租户玩家申请 B 的活动 → `活动不存在`;B(tz=0)截止 = 其周期终点 −1ms 的单子,提交 / 申请均按 tz=0 拒,而同一判定喂 480 会放行(`pure(tz=480)=null`)—— 时区确实取自本租户 | — |
| 6 | 资金:修后复跑复现,A 零入账、B 对照入账且分录相抵 | **满足** | E2:窗口外各档零 RewardGrant / 零分录 / 余额不变,窗口内各 5000,两租户 `postingsSum = 0`;`e2e-promo-sweep-executor.ts` ⑦ 直跑 `EXIT=0`(「零发放、分录相抵」「p2 零入账」) | 原 X17 复现脚本不在库,用同形夹具(金额 5000 而非 10000),见 §6 |
| 7 | 附录 A SQL 修后:① 档 0 条 | **满足** | E5:`psql -f prod-check.sql` 于修后库(含 E2 全部数据)→ ① 0 行、② 0 行,只有 2 行「③ 期内、截止后才批」(= `END_EQ`,口径 B 下合法);`ROLLBACK`,`EXIT=0`;SQL 区间内未改 | — |

### 4.2 任务卡完成判据

| 判据 | 判定 | 物证 | 处置 |
|---|---|---|---|
| 五个 lib 文件按 PRD §5 改;`windowEnded` 不改;定时结算只改 116-119 且行为不变 | **满足** | `git diff db7fa75..ab8dd27 -- betting/src`(5 文件);`windowEnded` 函数体未动;定时结算改前改后 56 档结论逐行相同(E3 `SWEEP_DIFF_EXIT=0`);`npm run test:rewards` 里「SWEEP 真发执行器 E2E ✓」 | — |
| 不碰清单(approvals / approvalActions / promoGrantCore / ledger / src/app / src/components / prisma / .claude / CLAUDE.md / .env*) | **满足** | `git diff --name-only … \| grep -cE '<清单>'` → `0`;`.log` / tsconfig 触碰 → `0` | — |
| `promoApplicationExec.ts` 不许 import 审批闸 | **满足** | `grep -n '^import' src/lib/promoApplicationExec.ts`:无 `approvals` / `approvalActions` | — |
| 文案:玩家「活动已结束,不能再申请」;运营「活动已于 {结束日,租户时区} 结束,这一期({周期})不在活动时间内,不发放」 | **满足** | E2 / E7 原文逐字一致;结束日按租户时区(tz480 下 `…T23:13Z` 显示为次日 `2026-12-19`,tz0 显示 `2026-12-18`) | 开始一侧玩家文案见观察 O-2 |
| fail-closed:反解不出 → 拒并写原因 | **满足** | 单测 ⑩ 绿;`periodBoundsOfKey` 认不出返回 null → `applicationWindowRefusal` 返回「周期…无法识别…不发放」 | — |
| 测试:去 `PENDING_STAGE2`、⑥⑦⑧ 转真测试、源码守卫、反解往返 | **满足** | `npm test` 中 #5573–5587、#1198–1202 全 `ok`;验收方证伪 R1–R4 每次都红且红文案点名被拆处(E6) | 开发方 F1–F4 未逐条重跑 —— 由 R1–R4 替代证明守卫有牙,开发方那四次**未产生结论** |
| E2E:真实 `applySelf → submitApplicationApproval → approveRequest`,窗口内 / 外 / 开始前,接进 test:rewards | **满足** | 扩的是已在聚合器里的 `e2e-promo-sweep-executor.ts`(`test-rewards.mjs:123`,故无需加行);直跑 `EXIT=0`,四条 ⑦ 断言 ✓,夹具回查「残留表 0 · 租户行 0」 | — |
| 三绿 + `npm run test:rewards` | **满足** | typecheck `EXIT=0`;`npm test` 9915 / fail 0 / todo 15 `EXIT=0`;`npm run docs:check` → `通过 —(124 模型 / 253 路由 / 634 lib)` `EXIT=0`;`SKIP_HTTP=1 npm run test:rewards`(**未改聚合器**,单测步本轮 fail 0 故未被挡)→ 145 步全 ✓,`✅ 全量回归通过(1291s)` `EXIT=0` | HTTP 层跳过,见 §6 |
| 收尾 `not ok` 去编号与已知相同 | **满足** | 本机 15 条 `not ok` 全为 `# TODO PO 2026-09-24`,排序后与开发方 summary §6 列出的 15 条 TODO `diff` 为空(`SAME_15`) | 15 条 TODO 是豁免:**未产生结论** |
| 实机:玩家 `/promotions` 375 + 1440;直接打申请接口;后台两页原因显示(列宽 / scroll.x / 行高);页面报错 | **满足** | E7(验收方自建夹具、自跑浏览器):两宽度已截止卡不显示、进行中卡在、无横向溢出、`pageerror 0`;接口 `400 {"error":"活动已结束,不能再申请"}`;「活动审核」点「批准发放」→ 提示原文为运营文案、刷新后仍「待处理」;「审批待办」批准 → `已批准,但执行没成功:<运营文案>`;两页原因列 240px、单行省略、`scrollWidth 1600/1590 > 1132`、`overflow-x:auto`、行高 68 / 49px 不被撑高、悬停 tooltip 显示全文 | 截图见 evidence 目录 |
| 文档回写(flows / knowledge-base-player / CHANGELOG) | **满足** | 三份均有新增段;CHANGELOG 条目含合入清单六条 | — |

### 4.3 CLAUDE.md「合入清单」六条

| 条 | 判定 | 物证 | 处置 |
|---|---|---|---|
| ① 钱会不会重复发 | **满足** | 源码 diff 新增 / 删除的库写调用均为 0(`grep -cE 'prisma\.\w+\.(create…|delete…)'` → `0` / `0`);发钱锚未动;窗口内每次批准 RewardGrant 恰 +1(E2) | 并发双击未专门测(写路径无改动),见 §6 |
| ② 换租户会不会串 | **满足** | E4 | — |
| ③ 运营点得到吗 | **满足** | E7:拒绝原因在「活动审核」(提示 + 说明列)与「审批待办」(结果说明列 + 提交人通知) | — |
| ④ 失败有信号吗 | **满足** | E2:申请单 / 审批单同句原因 + 提交人通知;E7 页面可见 | 定时结算按时间窗整条跳过不计数是 PRD §10 已接受的既有静默点(本单未改) |
| ⑤ 字段有人读吗 | **满足** | 无新增配置 / 开关 / schema(`prisma/` 未触碰) | — |
| ⑥ 两套并存 | **满足** | 判定只有 `windowEnded` / `windowNotStarted` 一对;T 有两种取法(报价用 `previousPeriodTz` 正算的 `end`,提交 / 执行用 `periodBoundsOfKey` 反解)—— 等价性由往返单测 + E3 56/56 对拍证明,`flows.md` 已写明 | — |

## 5. 物证

### 5.0 原文位置与 sha256(本机 `/tmp/claude-0/s/197261125793/scratchpad/`,不入库)

| 原文 | 提交 | 三个数 / 结论 | sha256 |
|---|---|---|---|
| `npm-test.log`(`npm test`) | `ab8dd27` | `# tests 9915` · `# pass 9898` · `# fail 0`(todo 15 · skipped 2)· `EXIT=0` | `5cbbb99cec5bad2236bd42e56fca16147ef84f71ff5a5f6cf125d1dd1126e81d` |
| `test-rewards.log`(`SKIP_HTTP=1 npm run test:rewards`,`E2E_DATABASE_URL`→`betting_test`) | `ab8dd27` | 145 步 ✓ · 0 ✗ · `EXIT=0` | `7de5cf6e5da945c096f382c2b94c675a9c7ac7d33ddb21f74f8ad595a1c298d8` |
| `e2e-sweep.log`(直跑 `e2e-promo-sweep-executor.ts`) | `ab8dd27` | 11 组断言 · `EXIT=0` | `fcadfd12a0e01332b6df55a5372630d7ae40531eeb75c3bba07836d760b42106` |
| `typecheck.log` | `ab8dd27` | `EXIT=0` | `e2f32cd574c24bdf8c6557d716e157f83bc241d1ac01f5b31c99e0884b4d2b01` |
| `probe/quote-{base,review}.txt`(E1) | `db7fa75` / `ab8dd27` | 81 / 81 行,`diff` 0 | 两份同为 `483dbe4492d4e8ca9bca8d88382a0de65f64e652313ade61010a7dd96c6dfc80` |
| `probe/money.txt`(E2) | `ab8dd27` | 12 档 | `1ae46fc762d88fbae75c4f474a8dedf9670ee5870c37ca46b42047d48d9058cd` |
| `probe/parity.txt` / `parity-base.txt`(E3) | `ab8dd27` / `db7fa75` | 0 / 24 不一致 | `1d3977c3…c43a5` / `6865d446…fd410` |
| `probe/xtenant.txt`(E4) | `ab8dd27` | — | `789d83bde9f43ff64601c0744e9dfe87c9747c905d9bfa6d4be2528978c9d2ee` |
| `f0.log`、`R1–R4.log`(E6) | `ab8dd27` 拆件 | 35/0 · 35/3 · 35/1 · 35/2 · 35/3 | `435c1774…` · `3c26e93f…` · `2057dfc4…` · `4d7e4065…` · `7b7d9a23…` |
| `probe/browser.log` / `browser-player.log`(E7) | `ab8dd27` | — | `e1063a05…8041` / `e9a85b30…8152` |
| 探针脚本 `probe/{probe.ts,live.ts,browser.js,midstart.ts}` | — | 验收方自写 | `c4554c75…` · `58f0484c…` · `ea901b9c…` · `97b90810…` |

### 5.1 关键命令原文(节选;完整输出见 E1–E9)

```
$ git fetch origin claude/x17b-promo-window && git rev-parse --short FETCH_HEAD
ab8dd27
$ git worktree add --detach /home/user/wt/review ab8dd27
$ npm test > npm-test.log 2>&1; echo EXIT=$?        →  # tests 9915 / # pass 9898 / # fail 0 / # todo 15 / EXIT=0
$ grep '^not ok' npm-test.log | sed 's/^not ok [0-9]* - //' | sort > notok.txt; grep -vc '# TODO' notok.txt   → 0
$ diff notok-dev-todo.txt notok.txt && echo SAME_15   → SAME_15
$ E2E_DATABASE_URL=<betting_test> SKIP_HTTP=1 npm run test:rewards; echo EXIT=$?   → ✅ 全量回归通过(1291s) / EXIT=0
$ npm run docs:check   → docs:check 通过 — 清单与代码一致(124 模型 / 253 路由 / 634 lib)。 EXIT=0
$ diff quote-base.txt quote-review.txt; echo DIFF_EXIT=$?   → DIFF_EXIT=0
$ … probe.ts parity (review) → PARITY_MISMATCH=0 ; (base) → PARITY_MISMATCH=24 ; sweep 列 diff → SWEEP_DIFF_EXIT=0
```

### 5.2 截图(`evidence-2026-12-21-X17b-review/`,验收方自拍,deviceScaleFactor 1)

`shot-promotions-375.png` · `shot-promotions-1440.png`(只有「审验-进行中返现」,已截止那张不显示)· `shot-admin-approvals-history.png`(「历史」页签结果说明列红字运营文案、单行截断)· `shot-admin-promo-applications-all.png`(「全部」里那张「批了但没发出」,说明列为运营文案)。

## 6. 验证局限(必填)

1. **验收条款由开发方整理**(PRD / 任务卡 / 合入清单的选取与排序来自被验方一侧),本报告只按给定条款判;条款之外的发现列为观察项。
2. **开发方原始日志不在库里**(`*.log` 被忽略),summary 里依赖这些日志的声称(改前四条红、两轮 E2E、实机五轮等)无法按原文复核 —— 都由验收方重跑或另行取证代替;复核不到的部分**未产生结论**。
3. **X17 原复现脚本不在库**:PRD §4「修后复跑复现」以同形夹具(E2,金额 5000)代替,不是逐字原脚本。
4. **HTTP 层 E2E 未跑**(`SKIP_HTTP=1`:需先 build;本单不改路由)。两条后台拒绝路径与玩家申请接口只在浏览器里经真 HTTP 走过各一次。HTTP 层鉴权 / zod / 审计三层本轮**未产生结论**。
5. **周 / 月周期**只验了报价金额改前改后一致(E1)与单测往返;真库资金链路、对拍探针只用了日周期。
6. **并发 / 重复点击**未专门测(写路径与幂等锚无改动,按 diff 推定不变 —— 属读代码推断,非实测)。
7. **开发方证伪 F1–F4 未逐条重跑**(以验收方 R1–R4 代替证明守卫会红);15 条 `# TODO` 守卫是豁免,**未产生结论**。
8. 浏览器只用 Chromium、只看 375 / 1440 两宽;积木台在不同浏览器时区下实际存什么(Q3b 范围)未测。
9. 生产数据未知(从未部署、附录 A 未在生产跑);PO 已定不追回、在途不一次性处理,本报告不评。
10. 单测以替身 prisma 跑,真钱结论只以真库探针(E2/E3/E4)与 E2E 为准。

## 7. 结论档位与依据

**🟢 通过。** §4 三张表共 7 + 11 + 6 条,每条都有验收方自取的可复现物证且满足;最静默的几处均已实测:窗口外审批执行零 RewardGrant / 零分录 / 余额不变且原因写回两处并通知提交人(E2);窗口内金额与改前逐分相同(E1,81 次报价字节级一致);截止与起点那一毫秒两侧(E2/E3);申请路与定时结算 4 时区 56 档逐期同结论,且定时结算改前改后不变(E3);换租户与租户时区(E4);渲染层在两宽度与后台两页实看(E7)。

### 不阻塞的观察项(需 PO 知会 / 定)

- **O-1 开始一侧的「那一期终点」口径会把「整期在活动开始之前」的那一期算进来。** 积木台把开始日存成当天 0 点(`PromoBuilder.tsx:933` `startOf('day')`),于是开始日前一天那一期的终点恰等于 `startsAt`,`windowNotStarted(spec, T)` 为假 → 照发(E2 `START_EQ` 两种时区都 `APPROVED`、+5000);期中开始的活动,那一期开始前的亏损也整期计入。这与 PO 批的 §3.1 公式一致、与定时结算一致(改前就如此,本单未使其变坏,改前申请路连开始一侧都不判),所以**不判不满足**;但 PRD §-1 Q1(b) 给 PO 的描述是「上一期在开始之前也判」,而这一后果没有像结束一侧那样单列给 PO(结束一侧对应的是 Q3b)。**建议并入 Q3b 那张单一起定。**
- **O-2 开始一侧的玩家文案在主要出现场景里说错了。** 玩家卡片按「此刻」判开始(`promoPlayer.ts:394`),活动一开始卡片就是「可申请」;此时对上一期申请被拒,玩家看到的是「活动尚未开始,不能申请」—— 而活动已经开始了(E8 实测)。不涉钱、拒绝本身正确;开发方给运营文案时恰恰为此避开了「尚未开始」(代码注释写明),玩家文案却沿用了任务卡建议的句式。建议改成与运营文案同义的「这一期在活动开始之前,不能申请」类措辞,另开 A 档小单即可。
- O-3(区间外、既有):「活动审核」确认框里金额独占一行、后面跟一个孤立的「。」(`PromoApplications.tsx` 未在本区间改动),仅记录。

### 验收方自曝

- **S-1 建环境时对 `betting` 库跑了 `prisma db push` + `npm run seed`。** 这是按 B 指向的 env-baseline §1/§5「两库各 push、各 seed」做的,发生在能力自检与开工之前、对象是验收方几分钟前自建的空库;但硬约束 4 字面写的是「`betting` 不跑任何写操作或迁移」,两者冲突时我没有先停下来问。之后验收全程零写入:Prisma 客户端 `rootEnvPath: null`(不读 `.env`),所有脚本都显式传库址;`betting` 里 `n_tup_upd = n_tup_del = 0`,最后一条插入 `23:08:14.8` = seed 结束时刻(E9)。**请 PO 判定这是否构成作废**;若作废,上面所有物证可在同一提交上原样重跑。
- S-2 第一次玩家页跑在 `localhost`,解析成了种子租户 —— 是我夹具漏建域名,补 `TenantDomain` 后重跑(E7 注)。
- S-3 浏览器探针里对「进行中」那条打了一次申请接口,在一次性库里多落了一张 PENDING 单(随库一并删除)。
- S-4 git 状态变化仅限:`git fetch` 产生的远端跟踪引用(A 要求)、只读 / 对照 / 证伪 / 报告四个 worktree(对照与证伪已 `worktree remove --force` + `prune`)、本报告分支 `claude/review-x17b-promo-window`。review worktree 里 `next dev` 往 `tsconfig.json` 追加的一行已用 `cp -p` 备份恢复并 `cmp` 一致,`.next-review` 已删。一次性库 `betting_test_review` 已 `drop`,回查库列表只剩 `betting` / `betting_test`;`betting_test` 上本次 E2E 夹具租户回查 0。

---

### 给 PO 的三句话

1. **能合**:过期或尚未开始的那一期,玩家申请、运营提交、批准执行三处都拦住了、一分不发、原因运营看得见;正常活动发的钱与改前一分不差,定时结算行为没变,换租户不串。
2. **不卡合并**,但有两件小事要知道:活动按「当天 0 点」开始时,开始前一天那一期仍会发(与定时结算一样,是老口径,建议并进「最后一期不发」那张单一起定);活动开始当天玩家被拒时看到「活动尚未开始」这句话不准确,建议另开小单改字。
3. **需要 PO 定**:① 上面两件是否各自开单;② 我建环境时按环境基线对空的 `betting` 库做过一次建表和种子数据(之后零写入,有物证),它与「`betting` 不许写」的硬约束字面冲突 —— 请判定本次验收是否因此作废。
