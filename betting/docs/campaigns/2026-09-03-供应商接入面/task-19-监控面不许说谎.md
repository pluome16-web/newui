# task-19 · 监控面不许说谎(验收期实撞两条)

> **单任务**(PO 2026-09-05 拍板)。战役已收口,本单是派生的独立执行单,做完直接报 PO。
> 出处:`plan.md` §12(拨测方法错)· §13(不可比的计数)· 教训 **L-11 / L-12**。

## 1. 背景

PO 手工验收「游戏供应商接入」时,两处**数字在说谎** —— 都不挡玩家,但都会让人对着假信号做判断。

### 甲 · EliteHubz 在线拨测从来没成功过一次

`SystemState['elitehubz:health']` = `{"fails":11,"downSince":"2026-09-05T07:41:04Z",
"lastOkAt":null,"lastError":"HTTP 405"}`。服务状况页那张卡一直红着,而**对方好好的**
(PO 当天用「测试连接」测通了,目录同步也在正常跑)。

**根因**:`src/lib/elitehubzHealth.ts:47-48` 用 **POST** 打 `/api/sm/services/providers`,
而那个只读接口**只收 GET**。

**指挥官实测矩阵**(同一套签名 / 同一个 UA / 真凭据,只换方法与路径):

| 方法 | 路径 | 结果 |
|---|---|---|
| POST | `/api/sm/services/providers` | **HTTP 405** ← 拨测现在打的 |
| **GET** | `/api/sm/services/providers` | **HTTP 200 · `Code:0`** ✅ |
| POST | `/api/sm/services/allproviders` | HTTP 405 |
| **GET** | `/api/sm/services/allproviders` | **HTTP 200 · `Code:0`** ✅ |
| POST | `/api/sm/services/games` | 通(目录同步在用) |
| GET | `/api/sm/services/games` | HTTP 405 |

⚠️ `elitehubzHealth.ts:13-14` 的注释写着「2026-08-17 staging 实测这三个只读接口都通」——
那句话**没写方法**,而方法正是错的那一格。

### 乙 · 「对方共 3366 款」邀请了一个不可比的对比

`src/lib/providerConsole.ts:124` 测试连接成功时显示 `目录可读,对方共 ${env.Value?.Total} 款`,
而同一张卡上方写着「在库 3333 款」。运营的第一反应必然是「少了 33 款没同步进来」——
**而一款都没少**。指挥官逐个数清了四个数:

| 数 | 是什么 |
|---|---|
| **3366** | 对方返回的**原始条数**(`Value.Total`) |
| **3336** | 去掉 **27 个重复游戏码**后,对方真正的不同游戏 |
| **3326** | 再去掉我方明确不做的 10 款(体育 Type3 ×2 + `EH_TYPE_SKIP` ×8) |
| **3333** | 我方库里 = **3326 + 7**(7 款今天刚从对方清单消失,标「维护中」) |

`3326 + 7 = 3333`,库内对账严丝合缝。**回答「这家有多少款能给玩家」的数是 3326。**

**顺带查出**:对方返回里有 **27 个重复游戏码**,其中 **25 个两条记录数据不一致**
(差 `Category` 13 vs 99)。我方 `EH_TYPE_SUBCATEGORY` 里这两个键**都没登记**,双双回落到
`EH_TYPE_CATEGORY[1] = 'egame'` —— 所以**今天两条算出同一个分类,谁覆盖谁都一样**。
风险在将来:一旦有人给 `1:13` 或 `1:99` 配了不同分类,同一款落哪个分类就取决于对方返回顺序
(upsert 后写覆盖,静默)。**现在没有任何信号会报出「对方给了重复码」。**

## 2. 范围 + 明确不做

**范围(三件)**
1. **修拨测方法**:`elitehubzHealth.ts` 改 GET,payload 走 query string
   (照 `src/integrations/elitehubz/client.ts` 的 `ehCall` 对 GET 的处理:
   **签名仍按 `ehSortedQuery(payload)` 算**,body 置空)。同批把 13-14 行那句注释
   **补上方法 + 路径 + 日期**。
2. **拨测失败要分两类报**:**4xx(尤其 405/404/400)= 我方请求形状错** ·
   **5xx / 超时 / 连不上 = 对方挂了**。两者**处置人完全不同**,现在都显示成「对方不可用」。
   落到服务状况页那张卡上:我方形状错要说得出「这是我们打错了,不是对方的问题」。
3. **「对方共 N 款」改成可比的数或说清它不可比**(你选一种,在回复里说明理由):
   · 甲:显示**去重且过滤后我方会收的数**(本例 3326),与「在库」可比;
   · 乙:保留原始数但改文案,明写它**不该**和在库数对比、差在哪三层。
   另加:**对方返回重复码时要有信号** —— 同步结果(`EhSyncResult`)里加一个计数,
   `DEGRADED_OF` 里**按你的判断**决定要不要标黄(注意「正常的不许黄」:27 个重复码若是对方常态,
   标黄会让那一行永远黄着 —— 那就只记数、不标黄,并在同步结果里看得到)。

**明确不做**
- 不动目录同步的**周期与触发方式**(那是 task-20)
- 不改我方的分类映射表(`1:13` / `1:99` 现在不登记是**有意的**,别顺手加)
- 不实现任何被拒动词 · 不动开关语义 · 不动 schema

## 3. 完成判据

- [ ] 拨测改 GET;**真跑一次拿到 `Code=0`**(本机已配 EliteHubz 真凭据),
      `SystemState['elitehubz:health']` 的 `lastOkAt` **不再是 null**;贴出前后两次的记录
- [ ] 注释里那句「实测某接口通」已补 **方法 + 路径 + 日期**;
      **守卫**:该文件里凡出现「实测…通」的行必须同时出现 `GET` 或 `POST`(证伪:去掉方法 → 红)
- [ ] 4xx / 5xx 分两类:纯层判定 + **两个方向各一条断言**(4xx → 我方形状错 · 5xx/超时 → 对方不可用);
      证伪各一次
- [ ] 「对方共 N 款」按你选的方案改完;**页面上那句话与「在库 N 款」放在一起不再诱导错误结论**
      (🖥 这一条要开浏览器看一眼那张卡,文案类缺陷只有肉眼看得见)
- [ ] 重复码有信号:`EhSyncResult` 里能看到本轮重复了多少个码;
      **单测喂一份含重复码的假响应**,断言计数正确(不许 grep 源码)
- [ ] `npm run typecheck && npm test` 退出码 0,`# tests` 只涨不掉;`npm run docs:check` 绿
- [ ] `docs/CHANGELOG.md` 最上方独立成段;提交前跑 `npm run check:changelog`

## 4. 文件触碰面

`src/lib/elitehubzHealth.ts` · `src/lib/providerProbeSpec.ts`(4xx/5xx 判定归纯层)·
`src/lib/providerConsole.ts`(测试连接那句话)· `src/integrations/elitehubz/catalog.ts`(重复码计数)·
`src/lib/cronDegraded.ts`(如需)· `src/app/admin/services/ServicesClient.tsx`(如需)· 对应 `test/` · `docs/CHANGELOG.md`

⚠️ **与 task-20 撞 `src/lib/providerConsole.ts`** —— task-20 会在同一个文件加「立即同步」动作。
**本单先做,task-20 等本单合入**。

## 5. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**。
**在途不许碰**(开工时自己再 `git status` 核一遍):玩家端搜索线(`src/app/globals.css` ·
`TopBar.tsx` · `HallBrowser.tsx` · `ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` ·
`tsconfig.json` · `.claude/rules/frontend-aurora.md` · `docs/design-system.md`)·
另一条线未提交的 `src/lib/playerRewardsSpec.ts` / `adminPlayerRewards.ts`(**它们正是当前
`docs:modules` 漂移的来源 —— 不要替它们跑 `docs:sync`**)。
报「推没推」前先 `git fetch`;**合 master / 推远端只等 PO 点头(PO 已说:先别推)**。

**必读 rule**:`.claude/rules/change-discipline.md`(尤其 **②ˣ 判定口径要喂真实数据跑,不能 grep 源码** ·
**②ᵃ 负向断言走 `regionFrom`** · 「正常的不许黄」)· `.claude/rules/admin-design.md`(那张卡的文案与标签)。

**证伪纪律**:`cp` 备份、恢复命令里不许出现 `git`、每次各备一份新的、
**破坏之后先 `grep -c` 确认落地再跑测试**、**改前缀不改后缀**、多步脚本任何一步失败都要阻断后续。
验证命令一律 `cmd > 文件 2>&1; echo "EXIT=$?"`。

**绝不**:碰 `betting` 做写操作以外的实验 —— 拨测本身是只读的,真跑一次拿 `Code=0` 是允许且必须的。

## 6. 验收方式

- **自验**:第 3 节逐条 + 证伪输出;**拨测真跑那条要贴前后两次的 `SystemState` 记录**
- **谁验**:PO(战役已收口,不走战役循环)
- 第 3 节有一条要开浏览器(那张卡的文案)
