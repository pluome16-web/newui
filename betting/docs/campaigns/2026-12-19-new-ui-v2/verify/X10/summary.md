# X10 · 物证摘要(后台「保存一块冲掉同页草稿」三处 · 画像文案停下来报)

> 原始日志都在本目录的 `*.log`(被 git 忽略,末行 `EXIT=`);这里只放摘要。实机:`next dev` :3770 · `betting_test` · 夹具前缀 `xtenfx-`(三次 up/down,三个租户 id 回查残留均 0,见 `fixture-check-*.log`)。浏览器:本机 Chrome headless + CDP,真实鼠标点击 + 键入。

## 1. 修前复现(三处都复现出来了)

| 场景 | 操作 | 修前结果 | 日志 / 截图 |
|---|---|---|---|
| S1 托管 `put` 覆盖草稿(`:113`) | 归集阈值填 4321 不存 → 充值 Tab 保存最小充值 7 | 阈值 `4321` → `""` | `before-custody.log` · `before-custody-s1-sweep-tab.png` |
| S1b 托管 `put` 覆盖草稿(`:111`) | 最小充值填 9 不存 → 保存归集阈值 5000 | 最小充值 `9` → `7` | `before-custody-b.log` · `before-custody-s1b-after-save.png` |
| S2 托管转审批 `load()`(`:119`) | 开审批闸 → 打款方式点人工、勾 Tron 提现网络,都不存 → 调低最小充值 7→2(转审批) | 打款方式 `MANUAL` → `AUTO`;提现网络 `[✓,…]` → 全空 | `before-custody.log` · `before-custody-s2-typed.png` / `before-custody-s2-after-save.png` |
| S3 营销预算整表重建(`:87`) | 签到行填 11.00、推广返佣行填 22.00 → 只存签到行 | 推广返佣 `22.00` → `""` | `before-budget.log` · `before-budget-typed.png` / `before-budget-after-save.png` |

`:110`「启用网络」勾选:夹具租户未校验 xpub,勾选框全是 disabled(日志「S1 第一条链勾选框 disabled: true」),**没能实机点**;它与 `:111/:113` 是同一段代码、同一处修改,守卫 ③ 逐个分区钉着。

## 2. 修后(同一操作,草稿全保住)

| 场景 | 修后结果 | 日志 / 截图 |
|---|---|---|
| S1 | 阈值仍 `4321` | `after-custody.log` · `after-custody-s1-sweep-tab.png` |
| S1b | 最小充值仍 `9` | `after-custody-b.log` · `after-custody-s1b-after-save.png` |
| S2 | 打款方式仍 `MANUAL`、提现网络仍勾着;被转审批的最小充值显示服务端值 `7`(批准前仍是旧值) | `after-custody.log` · `after-custody-s2-after-save.png` |
| S3 | 推广返佣仍 `22.00`;签到行回显 `$11.00` | `after-budget.log` · `after-budget-after-save.png` |

控制台:修前修后同样两条 —— `favicon.ico 404` 与 antd `InputNumber addonAfter is deprecated`(后者在 `test/adminAntdDeprecations.test.ts` 的 `ACCEPTED` 里登记过)。**新增 0 条**。

## 3. 营销预算表实测(`after-budget.log`)

- `scroll.x` = 990px(`table.style.width`)= 列宽之和 320+130+130+150+260。
- 1440 宽:表头五列 366/149/149/172/297px,每个表头 1 行(不折行);容器 clientWidth = scrollWidth = 1132,不横滚。
- 900 宽:表头 320/130/130/150/260px,均 1 行;容器 clientWidth 762 < scrollWidth 990,`overflow-x: auto`,滚到底 scrollLeft = 228(可横滚)· `after-budget-narrow-900.png`。
- 行高:被保存那一行(签到)90.3px,相邻行(推广返佣)90.3px,一致。「后台调整余额」行 132px 是它的说明文字三行,修前修后同(本单不动渲染)。
- 资金托管页没有表格(本单改动不涉及表格渲染)。

## 4. 守卫与证伪(`test/adminDraftRefillScoped.test.ts`,4 条)

- 修前代码上跑(字节级备份 → 还原修前 → 跑 → `cp -p` 恢复 → `cmp` 一致):4 条全红,各点名页与块 · `guard-on-prefix.log`。
- F1 托管保存壳加回 `await load();` → 守卫 ① 红(「资金托管页 put 的成功路径里出现了 load…」)· `F1-guard.log`;同一改动实机:最小充值 `9` → `7` 被换回 · `F1-live.log` · `F1-custody-s1b-after-save.png`。
- F2 预算行保存后重建全部行草稿 → 守卫 ④ 红(「营销预算页保存某一行后重建了全部行的草稿…」)· `F2-guard.log`。
- F3(画像,裁定 A 之后补):见第 6 节。

## 5. 画像「奖金健康」「无数据」→「样本不足」:先停下来报(下为当时依据),指挥官裁定 A 后已补,见第 6 节

代码里本来就是两种状态:
- 真没数据:`src/lib/profileMetrics.ts:167-169` —— 没有锁定奖金(`!g || g.total === 0`)→ 三项 `{ noData: true }`;
- 样本太少:`src/lib/profileMetrics.ts:172-174` —— 终态 < 3 笔 → 三项 `{ insufficient: true }`(轴状态 `insufficient`,`src/lib/profileEngine.ts:145`;真没数据的轴状态 `noData` 在 `:146`)。
- `formatRaw` 已经分开写(`src/lib/profileEngine.ts:84-85`:`noData` → `—`,`insufficient` → `样本不足`),但抽屉因子明细只看 `f.noData`(两种都为真),一律写「无数据」(`src/app/admin/users/Profile360Drawer.tsx:1299`);轴那一格写的是「数据不足」(`Profile360Drawer.tsx:42`)。
- `src/lib/scoringSpec.ts` 的「样本不足」(`MIN_REFERENCE_SAMPLE = 30`,`:84`)是参考分布的样本量,与奖金健康的「≥3 笔终态」不是同一判据。

## 6. 画像补做(指挥官裁定 A · 依据 D-706)

- 改法:抽屉因子明细在 `f.noData` 时改走 `factorUnavailableText(a.state, f)`(`src/app/admin/users/profileFactorText.ts`):所在轴是 `insufficient` 且 `raw` 不是 `formatRaw` 的无数据记号 `—` 时原样用 `raw`(即 formatRaw 那份「样本不足」),否则「无数据」。轴标签「数据不足」、判据一行不动。
- 断言 `test/profileFactorInsufficientText.test.ts`(2 条):输入走真的 `scoreDimension(bonusHealth)`,`{insufficient:true}` → 三项「样本不足」、`{noData:true}` → 三项「无数据」;抽屉必须经该函数出字、抽屉与 helper 不许另写「样本不足」。
- 修前跑红:抽屉还原 ac07488 且 helper 移走 → 整个文件红(`Cannot find module …profileFactorText`)· `F3-prefix-nohelper.log`;抽屉还原 ac07488、helper 在 → 第 2 条红「画像抽屉「奖金健康」因子明细没走 factorUnavailableText …」· `F3-prefix.log`。
- F3a 抽屉改回 `f.noData ? '无数据'` → 第 2 条红(同上文案)· `F3a-guard.log`;F3b helper 改成一律「无数据」→ 第 1 条红「画像抽屉「奖金健康」样本不足的玩家因子明细没写「样本不足」…」· `F3b-guard.log`;每次 `cp -p` 恢复、`cmp` 一致。
- 实机(夹具租户造两个玩家:two = 2 笔终态锁定奖金,none = 0 笔):two 轴「数据不足」、因子三项「样本不足」· none 轴「无数据」、因子三项「无数据」· `after-profile360.log` · `after-profile360-two.png` / `after-profile360-none.png`。夹具 down 后按租户 id 回查残留 0(`fixture-check-cmxxisjqo0000p62cr1j4hnn0.log`)。

## 7. 三绿(补做后重跑)

`final-typecheck.log` · `final-test.log` · `final-docs-check.log`,数字见回报。
