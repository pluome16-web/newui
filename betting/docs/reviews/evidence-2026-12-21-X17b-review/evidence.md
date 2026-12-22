# X17b 验收 · 物证摘要(验收方自取,2026-12-21)

> 原文都在验收容器本机 `/tmp/claude-0/s/197261125793/scratchpad/`(容器回收后不可复核,按 review-protocol §10 只留摘要 + sha256)。
> 探针脚本是验收方自写、**不入库**(`docs/` 下的 `.ts` 会被 tsconfig `**/*.ts` 收进 typecheck);sha256 见报告 §5.0。
> 所有真库探针只连一次性库 `betting_test_review`(建于 `betting_test` 模板,跑完已 `drop database` 并回查)。

## E1 窗口内金额:改前(db7fa75)vs 改后(ab8dd27)同一夹具、同一时刻 `NOW` 报价逐行对比
```
$ (base) ROOT=/home/user/wt/base/betting npx tsx probe.ts quote > quote-base.txt ; (review) ROOT=…/review/betting … > quote-review.txt
$ wc -l quote-*.txt ; diff quote-base.txt quote-review.txt; echo DIFF_EXIT=$?
   81 quote-base.txt
   81 quote-review.txt
DIFF_EXIT=0
483dbe44…6dfc80  quote-base.txt
483dbe44…6dfc80  quote-review.txt   (sha256 相同)
$ grep -vc "amount=0 " quote-review.txt   → 42 行非零(其余 39 行为无流水玩家 / 该周期无数据,两边同为 0)
节选(租户 tz=480 / 0 / -300 × DAILY / WEEKLY / MONTHLY × 10% / 7%封顶3000 / 截止恰为那一期终点):
rqha50 DAILY-10       rv-q1 key=D:2026-12-21 basis=50000 amount=5000 block=null
rqha50 DAILY-7cap     rv-q2 key=D:2026-12-21 basis=32222 amount=2255 block=null
rqha50 WEEKLY-10      rv-q1 key=W:2026-12-14~2026-12-20 basis=50000 amount=5000 block=null
rqha50 MONTHLY-10     rv-q1 key=M:2026-11 basis=50000 amount=5000 block=null
c5kkeg DAILY-10       rv-q1 key=D:2026-12-20 basis=50000 amount=5000 block=null
c5kkeg DAILY-7cap     rv-q2 key=D:2026-12-20 basis=32222 amount=2255 block=null
c5kkeg WEEKLY-10      rv-q1 key=W:2026-12-14~2026-12-20 basis=100000 amount=10000 block=null
c5kkeg WEEKLY-7cap    rv-q2 key=W:2026-12-14~2026-12-20 basis=32222 amount=2255 block=null
c5kkeg MONTHLY-10     rv-q1 key=M:2026-11 basis=50000 amount=5000 block=null
9bzws3 DAILY-10       rv-q1 key=D:2026-12-20 basis=50000 amount=5000 block=null
9bzws3 DAILY-7cap     rv-q2 key=D:2026-12-20 basis=32222 amount=2255 block=null
9bzws3 WEEKLY-10      rv-q1 key=W:2026-12-14~2026-12-20 basis=100000 amount=10000 block=null
9bzws3 WEEKLY-7cap    rv-q2 key=W:2026-12-14~2026-12-20 basis=32222 amount=2255 block=null
9bzws3 MONTHLY-10     rv-q1 key=M:2026-11 basis=50000 amount=5000 block=null
```

## E2 资金链路(真库,改后代码):每档一条规则 × 三名玩家(申请 / 已提交存量 / 待审存量)
```
MA(tz=480) IN       周期 D:2026-12-21 终点T=2026-12-21T16:00:00.000Z window=2026-10-22T23:13:27.000Z..2027-01-20T23:13:27.000Z
   玩家申请: ok amount=5000 · 落单 1
   运营提交(存量PENDING): ok · 之后状态 SUBMITTED · 审批单 1
   审批执行(存量SUBMITTED): APPROVED · RewardGrantΔ 1 · JournalEntryΔ 1 · 余额 0 -> 5000
   申请单 APPROVED / 审批单 APPROVED · 原因同句=True · 提交人通知Δ 0
MA(tz=480) END_EQ   周期 D:2026-12-21 终点T=2026-12-21T16:00:00.000Z window=2026-10-22T23:13:27.000Z..2026-12-21T16:00:00.000Z
   玩家申请: ok amount=5000 · 落单 1
   运营提交(存量PENDING): ok · 之后状态 SUBMITTED · 审批单 1
   审批执行(存量SUBMITTED): APPROVED · RewardGrantΔ 1 · JournalEntryΔ 1 · 余额 0 -> 5000
   申请单 APPROVED / 审批单 APPROVED · 原因同句=True · 提交人通知Δ 0
MA(tz=480) END_M1   周期 D:2026-12-21 终点T=2026-12-21T16:00:00.000Z window=2026-10-22T23:13:27.000Z..2026-12-21T15:59:59.999Z
   玩家申请: refused: 活动已结束,不能再申请 · 落单 0
   运营提交(存量PENDING): refused: 活动已于 2026-12-21 结束,这一期(2026-12-21)不在活动时间内,不发放 · 之后状态 PENDING · 审批单 0
   审批执行(存量SUBMITTED): FAILED · RewardGrantΔ 0 · JournalEntryΔ 0 · 余额 0 -> 0
   申请单 FAILED / 审批单 FAILED · 原因同句=True · 提交人通知Δ 1
   通知: 您提交的「批准活动发放」审批执行失败 | 您提交的「批准活动发放」审批执行失败。原因:活动已于 2026-12-21 结束,这一期(2026-12-21)不在活动时间内,不发放。请按上面的原因处理之后重新提交;拿不准的话联系管理员。
MA(tz=480) OUT3D    周期 D:2026-12-21 终点T=2026-12-21T16:00:00.000Z window=2026-10-22T23:13:27.000Z..2026-12-18T23:13:27.000Z
   玩家申请: refused: 活动已结束,不能再申请 · 落单 0
   运营提交(存量PENDING): refused: 活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放 · 之后状态 PENDING · 审批单 0
   审批执行(存量SUBMITTED): FAILED · RewardGrantΔ 0 · JournalEntryΔ 0 · 余额 0 -> 0
   申请单 FAILED / 审批单 FAILED · 原因同句=True · 提交人通知Δ 1
   通知: 您提交的「批准活动发放」审批执行失败 | 您提交的「批准活动发放」审批执行失败。原因:活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放。请按上面的原因处理之后重新提交;拿不准的话联系管理员。
MA(tz=480) START_EQ 周期 D:2026-12-21 终点T=2026-12-21T16:00:00.000Z window=2026-12-21T16:00:00.000Z..2027-01-20T23:13:27.000Z
   玩家申请: ok amount=5000 · 落单 1
   运营提交(存量PENDING): ok · 之后状态 SUBMITTED · 审批单 1
   审批执行(存量SUBMITTED): APPROVED · RewardGrantΔ 1 · JournalEntryΔ 1 · 余额 0 -> 5000
   申请单 APPROVED / 审批单 APPROVED · 原因同句=True · 提交人通知Δ 0
MA(tz=480) START_P1 周期 D:2026-12-21 终点T=2026-12-21T16:00:00.000Z window=2026-12-21T16:00:00.001Z..2027-01-20T23:13:27.000Z
   玩家申请: refused: 活动尚未开始,不能申请 · 落单 0
   运营提交(存量PENDING): refused: 活动于 2026-12-22 开始,这一期(2026-12-21)在活动开始之前,不在活动时间内,不发放 · 之后状态 PENDING · 审批单 0
   审批执行(存量SUBMITTED): FAILED · RewardGrantΔ 0 · JournalEntryΔ 0 · 余额 0 -> 0
   申请单 FAILED / 审批单 FAILED · 原因同句=True · 提交人通知Δ 1
   通知: 您提交的「批准活动发放」审批执行失败 | 您提交的「批准活动发放」审批执行失败。原因:活动于 2026-12-22 开始,这一期(2026-12-21)在活动开始之前,不在活动时间内,不发放。请按上面的原因处理之后重新提交;拿不准的话联系管理员。
MA 全租户分录合计 = 0
MB(tz=0) IN       周期 D:2026-12-20 终点T=2026-12-21T00:00:00.000Z window=2026-10-22T23:13:27.000Z..2027-01-20T23:13:27.000Z
   玩家申请: ok amount=5000 · 落单 1
   运营提交(存量PENDING): ok · 之后状态 SUBMITTED · 审批单 1
   审批执行(存量SUBMITTED): APPROVED · RewardGrantΔ 1 · JournalEntryΔ 1 · 余额 0 -> 5000
   申请单 APPROVED / 审批单 APPROVED · 原因同句=True · 提交人通知Δ 0
MB(tz=0) END_EQ   周期 D:2026-12-20 终点T=2026-12-21T00:00:00.000Z window=2026-10-22T23:13:27.000Z..2026-12-21T00:00:00.000Z
   玩家申请: ok amount=5000 · 落单 1
   运营提交(存量PENDING): ok · 之后状态 SUBMITTED · 审批单 1
   审批执行(存量SUBMITTED): APPROVED · RewardGrantΔ 1 · JournalEntryΔ 1 · 余额 0 -> 5000
   申请单 APPROVED / 审批单 APPROVED · 原因同句=True · 提交人通知Δ 0
MB(tz=0) END_M1   周期 D:2026-12-20 终点T=2026-12-21T00:00:00.000Z window=2026-10-22T23:13:27.000Z..2026-12-20T23:59:59.999Z
   玩家申请: refused: 活动已结束,不能再申请 · 落单 0
   运营提交(存量PENDING): refused: 活动已于 2026-12-20 结束,这一期(2026-12-20)不在活动时间内,不发放 · 之后状态 PENDING · 审批单 0
   审批执行(存量SUBMITTED): FAILED · RewardGrantΔ 0 · JournalEntryΔ 0 · 余额 0 -> 0
   申请单 FAILED / 审批单 FAILED · 原因同句=True · 提交人通知Δ 1
   通知: 您提交的「批准活动发放」审批执行失败 | 您提交的「批准活动发放」审批执行失败。原因:活动已于 2026-12-20 结束,这一期(2026-12-20)不在活动时间内,不发放。请按上面的原因处理之后重新提交;拿不准的话联系管理员。
MB(tz=0) OUT3D    周期 D:2026-12-20 终点T=2026-12-21T00:00:00.000Z window=2026-10-22T23:13:27.000Z..2026-12-18T23:13:27.000Z
   玩家申请: refused: 活动已结束,不能再申请 · 落单 0
   运营提交(存量PENDING): refused: 活动已于 2026-12-18 结束,这一期(2026-12-20)不在活动时间内,不发放 · 之后状态 PENDING · 审批单 0
   审批执行(存量SUBMITTED): FAILED · RewardGrantΔ 0 · JournalEntryΔ 0 · 余额 0 -> 0
   申请单 FAILED / 审批单 FAILED · 原因同句=True · 提交人通知Δ 1
   通知: 您提交的「批准活动发放」审批执行失败 | 您提交的「批准活动发放」审批执行失败。原因:活动已于 2026-12-18 结束,这一期(2026-12-20)不在活动时间内,不发放。请按上面的原因处理之后重新提交;拿不准的话联系管理员。
MB(tz=0) START_EQ 周期 D:2026-12-20 终点T=2026-12-21T00:00:00.000Z window=2026-12-21T00:00:00.000Z..2027-01-20T23:13:27.000Z
   玩家申请: ok amount=5000 · 落单 1
   运营提交(存量PENDING): ok · 之后状态 SUBMITTED · 审批单 1
   审批执行(存量SUBMITTED): APPROVED · RewardGrantΔ 1 · JournalEntryΔ 1 · 余额 0 -> 5000
   申请单 APPROVED / 审批单 APPROVED · 原因同句=True · 提交人通知Δ 0
MB(tz=0) START_P1 周期 D:2026-12-20 终点T=2026-12-21T00:00:00.000Z window=2026-12-21T00:00:00.001Z..2027-01-20T23:13:27.000Z
   玩家申请: refused: 活动尚未开始,不能申请 · 落单 0
   运营提交(存量PENDING): refused: 活动于 2026-12-21 开始,这一期(2026-12-20)在活动开始之前,不在活动时间内,不发放 · 之后状态 PENDING · 审批单 0
   审批执行(存量SUBMITTED): FAILED · RewardGrantΔ 0 · JournalEntryΔ 0 · 余额 0 -> 0
   申请单 FAILED / 审批单 FAILED · 原因同句=True · 提交人通知Δ 1
   通知: 您提交的「批准活动发放」审批执行失败 | 您提交的「批准活动发放」审批执行失败。原因:活动于 2026-12-21 开始,这一期(2026-12-20)在活动开始之前,不在活动时间内,不发放。请按上面的原因处理之后重新提交;拿不准的话联系管理员。
MB 全租户分录合计 = 0
```

## E3 逐期对拍:申请这条路(applySelf)vs 定时结算(runSweepExecutorForTenant 是否代建 SYSTEM 单)
```
$ ROOT=review … probe.ts parity   (每租户 14 条规则:截止 / 起点 = 那一期终点 T 偏移 -1d,-1h,-1ms,0,+1ms,+1h,+1d)
PA(tz=480) end-86400000     apply=OUT       sweep=OUT SAME
PA(tz=480) end-3600000      apply=OUT       sweep=OUT SAME
PA(tz=480) end-1            apply=OUT       sweep=OUT SAME
PA(tz=480) end+0            apply=IN                     sweep=IN SAME
PA(tz=480) end+1            apply=IN                     sweep=IN SAME
PA(tz=480) end+3600000      apply=IN                     sweep=IN SAME
PA(tz=480) end+86400000     apply=IN                     sweep=IN SAME
PA(tz=480) start-86400000   apply=IN                     sweep=IN SAME
PA(tz=480) start-3600000    apply=IN                     sweep=IN SAME
PA(tz=480) start-1          apply=IN                     sweep=IN SAME
PA(tz=480) start+0          apply=IN                     sweep=IN SAME
PA(tz=480) start+1          apply=OUT       sweep=OUT SAME
PA(tz=480) start+3600000    apply=OUT       sweep=OUT SAME
PA(tz=480) start+86400000   apply=OUT       sweep=OUT SAME
PD(tz=330) end-86400000     apply=OUT       sweep=OUT SAME
PD(tz=330) end-3600000      apply=OUT       sweep=OUT SAME
PD(tz=330) end-1            apply=OUT       sweep=OUT SAME
PD(tz=330) end+0            apply=IN                     sweep=IN SAME
PD(tz=330) end+1            apply=IN                     sweep=IN SAME
PD(tz=330) end+3600000      apply=IN                     sweep=IN SAME
PD(tz=330) end+86400000     apply=IN                     sweep=IN SAME
PD(tz=330) start-86400000   apply=IN                     sweep=IN SAME
PD(tz=330) start-3600000    apply=IN                     sweep=IN SAME
PD(tz=330) start-1          apply=IN                     sweep=IN SAME
PD(tz=330) start+0          apply=IN                     sweep=IN SAME
PD(tz=330) start+1          apply=OUT       sweep=OUT SAME
PD(tz=330) start+3600000    apply=OUT       sweep=OUT SAME
PD(tz=330) start+86400000   apply=OUT       sweep=OUT SAME
PARITY_MISMATCH=0
(PB tz=0 / PC tz=-300 两租户 28 行同形,全 SAME;全文 parity.txt sha256 1d3977c3…)
$ ROOT=base … probe.ts parity     (改前代码,同一 NOW)
PARITY_MISMATCH=24
$ diff <(改前 sweep 列) <(改后 sweep 列); echo SWEEP_DIFF_EXIT=$?
SWEEP_DIFF_EXIT=0   (56 行,定时结算结论改前改后逐行相同;改前申请路 56 条全放行 → 24 条与定时结算相反,即被修的缺陷)
```

## E4 隔离与时区来源
```
XA-tenantId submits XB app: refused: 申请不存在
XA-tenantId player applies XB rule: refused: 活动不存在
XB own submit (tz=0 edge, must refuse): refused: 活动已于 2026-12-20 结束,这一期(2026-12-20)不在活动时间内,不发放
XB own player apply (tz=0 edge, must refuse): refused: 活动已结束,不能再申请
pure(tz=0)=活动已于 2026-12-20 结束,这一期(2026-12-20)不在活动时间内,不发放
pure(tz=480, counterfactual)=null
XB app status after = PENDING; approvalRequests for it = 0
```

## E5 附录 A SQL(未改,只读事务)在修后库上(E2 之后)
```
$ psql "$betting_test_review" -X -f docs/campaigns/2026-12-19-new-ui-v2/verify/X17/prod-check.sql ; echo EXIT=$?
第一段(已批准 / 已发放)2 行,均为「③ 期内、截止后才批」(= E2 的 END_EQ,口径 B 下合法);「① 整期在截止后」0 行、「② 跨截止」0 行。
ROLLBACK
EXIT=0
```

## E6 证伪(验收方自选,与开发方 F1–F4、指挥官「提交审批不抛」均不同;独立 worktree,cp -p 备份 → sed 拆 → 只跑两份相关测试文件 → cp -p 恢复 → cmp)
```
f0: # tests 35 # fail 0 
R1: # tests 35 # fail 3 
not ok 31 - ⑦ 口径 3c(随 3a = B):截止后才批 —— 那一期在窗口内就照�
not ok 32 - ⑧ 口径 3b(本单不动):积木台结束日 = 23:59:59.999 → 最后一期
not ok 35 - ⑪ 源码守卫:四个入口与定时结算都调同一对函数(windowEnded 
R2: # tests 35 # fail 1 
not ok 32 - ⑧ 口径 3b(本单不动):积木台结束日 = 23:59:59.999 → 最后一期
R3: # tests 35 # fail 2 
not ok 32 - ⑧ 口径 3b(本单不动):积木台结束日 = 23:59:59.999 → 最后一期
not ok 35 - ⑪ 源码守卫:四个入口与定时结算都调同一对函数(windowEnded 
R4: # tests 35 # fail 3 
not ok 18 - 反解往返 · MONTHLY:previousPeriodTz → 键 → periodBoundsOfKey 得回�
not ok 19 - 反解 · 与 previousPeriodTz 不同源的固定值(防「两边一起错、�
not ok 33 - ⑨ 对拍:申请这条路(周期键反解)与定时结算(那一期终点)逐
R1 拆:执行处时区 offsetMin → 0     红文案:「executeApprovedApplication 没有调 applicationWindowRefusal」+「截止前那一期、截止后才批 → 应照发,却被拦了」
R2 拆:windowNotStarted `>` → `>=`  红文案:「起点 == 那一期终点应算期内」
R3 拆:报价去掉开始一侧判定         红文案:「selfApplyQuote 没有按那一期终点调 windowNotStarted(a.spec, end)」
R4 拆:MONTHLY 反解锚点 +32 天 → +27 天  红文案:「MONTHLY 反解不是逆(2027-01-15T10:00:00Z · 480 · M:2026-12)」
四次恢复后 cmp 均一致(R1-restored … R4-restored),worktree git status 干净后整树移除。
```

## E7 浏览器(next dev @ review worktree,库 betting_test_review,验收方自建夹具 rvwlive*,Chromium 159)
```
[promotions@375] has-ended-card=false has-open-card=true hScroll=false
[apply-api ended] 400 {"ok":false,"error":"活动已结束,不能再申请"}
[promotions@375] pageerror=0 [] consoleErr=1 ["Failed to load resource: the server responded with a status of 400 (Bad Request)"] http>=400=["400 POST /api/promotions/apply"]
[promotions@1440] has-ended-card=false has-open-card=true hScroll=false
[promotions@1440] pageerror=0 [] consoleErr=0 [] http>=400=[]
[admin-queue] rows-for-p2=1
[admin-queue] toast="活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放"
[admin-queue] after-reload p2 row still present=1 text="审验-已截止返现 rvwp27uv2 玩家申请 D:2026-12-21 $50.00 $500.00 待处理 — 07:15:25 批准发放 拒绝"
[admin-promo-applications] pageerror=0 [] consoleErr=1 ["Failed to load resource: the server responded with a status of 400 (Bad Request)"] http>=400=["400 POST /api/admin/promo-applications"]
[approvals] pending rows=0
[approvals] toast="已批准,但执行没成功:活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放"
[approvals-history] [{"ths":["操作类型:180","内容:360","结果说明:240","提交人:180","已批 / 需要:120","处理时间:170","状态:120","操作:230"],"scrollW":1600,"clientW":1132,"overflowX":"auto","rows":[68],"reasonCells":[{"w":240,"h":68,"title":null,"text":"活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放","ws":"nowrap"}]}]
[admin-approvals] pageerror=0 [] consoleErr=0 [] http>=400=[]
[promo-apps-all] {"ths":["活动:180","玩家:180","谁发起的:120","周期:160","发多少:130","本期净亏:130","状态:120","说明:240","提交时间:170","操作:160"],"scrollW":1590,"clientW":1132,"overflowX":"auto","rows":["49|审验-进行中返现 rvwp17uv2 玩家申请 D:2026-12-21 $50.00 $500.00 待处理 — 07:18:06 批准发放 拒绝","49|审验-已截止返现 rvwp17uv2 玩家申请 D:2026-12-21 $50.00 $500.00 批了但没发出 活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放 07:15:25 —","49|审验-已截止返现 rvwp27uv2 玩家申请 D:2026-12-21 $50.00 $500.00 待处理 — 07:15:25 批准发放 拒绝"],"cells":[{"w":240,"h":49,"title":"活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放"}]}
[admin-promo-applications-all] pageerror=0 [] consoleErr=0 [] http>=400=[]
approvals-history 悬停 tooltip: 活动已于 2026-12-19 结束,这一期(2026-12-21)不在活动时间内,不发放
```
注:第一次玩家页跑在 `localhost`,解析到种子租户(LuckyChain),两张卡都不在 —— 是验收方夹具缺域名,不是被验代码;补 `TenantDomain rvw.localhost` 后重跑如上。

## E8 「开始一侧」两条观察的实测
```
# O-1:起点 == 那一期终点(积木台 startOf("day") 存法下的常态)→ 整期在开始之前的那一期照发(见 E2 START_EQ:MA/MB 各 APPROVED、RewardGrant +1、余额 0 -> 5000)
# O-2:活动 1 小时前已开始(期中开始),玩家对上一期申请:
now=2026-12-21T23:21:45.984Z startsAt=2026-12-21T22:21:45.984Z previousPeriod=D:2026-12-21 end=2026-12-21T16:00:00.000Z activityStartedAlready=true
apply: refused: 活动尚未开始,不能申请
# 玩家卡片判定 src/lib/promoPlayer.ts:394 notStarted = now < startsAt → false → 卡片为「可申请」
```

## E9 `betting` 库未被验收过程写入(自曝项的物证)
```
$ grep rootEnvPath node_modules/.prisma/client/index.js   → rootEnvPath": null(Prisma 客户端不读 .env)
$ psql -d betting: pg_stat_user_tables 只有插入、n_tup_upd = n_tup_del = 0;Tenant 1 行 max(createdAt)=2026-12-21 23:08:14.556 · User 1 行 23:08:14.801 · PromoRule 0 · AuditLog 0
  seed 日志 mtime 23:08:14.809 —— 即 betting 里只有建环境那一次 db push + seed,之后零写入。
```
