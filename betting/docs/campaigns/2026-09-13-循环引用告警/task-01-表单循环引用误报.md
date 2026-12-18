# T01 · 后台每页常驻一条「There may be circular references」—— 那是库的误报,而且会多触发一次表单事件

> 独立单(**B 档**,若最终方案是升级依赖且影响全后台则**升 C 档,停下来上报**)。**本单自包含**,新会话零上下文可直接开工。
> PO 2026-09-13 定:开这张单(裁决 D-211)。来源:战役「六合彩修复」T21 执行会话在 `next dev` 实机时抓到,**不是 T21 引入的**,它按三不许没修、没加豁免,原样上报。
> **从当前 master 起分支**(显式写 `master`),在自己的 worktree 里干活。

## 1. 为什么要修:它在吃掉一条收尾判据

`.claude/rules/admin-design.md`「console 噪音」那一节写着:**「零 console 报错」是后台的收尾判据之一,而它会被一条常驻报错整条废掉** —— 控制台里有「已知的老报错」,下一个人的真报错就埋在里面。那一节还记了先例:外壳那条水合告警一修掉,当场冒出被它盖着的第二条。

这条告警就是那种常驻报错:**后台只要有表单被外部赋值,就打一条**。

## 2. 根因(指挥官已在 `node_modules` 里逐行核过,版本 antd 5.29.3 · rc-field-form 2.7.1 · rc-util 5.44.4)

**① 它不是循环引用,是 `rc-util` 的误报。**

```
node_modules/rc-util/es/isEqual.js
  :14  var refSet = new Set();
  :17  var circular = refSet.has(a);
  :18  warning(!circular, 'Warning: There may be circular references');
  :19  if (circular) { return false; }
  :28  refSet.add(a);          ← 记下「比较过的每一个对象」,不管它在不在当前递归路径上
```

`refSet` 是**整次比较共用的**,所以**同一个对象引用在一次比较里第二次出现,就会被当成循环** —— 哪怕它只是在两个兄弟字段里各出现一次。真正的循环引用需要的是「在当前递归路径上再次遇到」。

**② 触发它的是 `rc-field-form` 让两个字段共用同一个空数组实例。**

```
node_modules/rc-field-form/es/Field.js
  :23   var EMPTY_ERRORS = [];
  :63   errors   = EMPTY_ERRORS
  :64   warnings = EMPTY_ERRORS                      ← 同一个实例
  :140  if (info.type === 'valueUpdate' && info.source === 'external' && !isEqual(prevValue, curValue)) {
  :144      _this.errors   = EMPTY_ERRORS;
  :145      _this.warnings = EMPTY_ERRORS;           ← 外部赋值且值变了,又把两个设成同一个实例
  :146      _this.triggerMetaEvent();
  :117  if (!isEqual(_this.metaCache, _meta)) {      ← meta 里 errors 与 warnings 是同一引用 → 比完前者、比后者时 refSet 命中 → 误报
```

**③ ⚠️ 这不只是控制台噪音 —— 它改变行为。** 误报后 `isEqual.js:19-20` 直接 `return false`,于是 `Field.js:117` 判定「meta 变了」,**多触发一次 meta 事件**。通常只是多一次重渲染,但**如果仓库里有地方消费表单的 meta 变化(`onMetaChange` 之类)做副作用,那里就被多调了一次**。本单必须核这一条(§4)。

**④ 逐处改调用修不掉。** 触发条件是「**外部赋值(`setFieldsValue` / `setFieldValue`)且值确实变了**」—— 几乎每一处外部赋值都满足。指挥官粗数:`src/` 下 **19 行调用 / 11 个文件**(`grep -rnE 'setFieldsValue\(|setFieldValue\(' src/`,排除注释行)。上报的执行会话**只见到 7 处在打**,是因为 `rc-util` 的 `warning` **按消息去重、每页只打一次**。⚠️ **这两个数都不许照抄**:你自己按「会不会走到 `Field.js:140` 那个分支」判,并说清数的是「调用行」「文件」还是「会打告警的页面」(本仓库今天已经因为数字没说清口径摔过一次)。

## 3. 范围:先查上游,再二选一上报,不许自行决定装依赖

### 3.1 先查上游有没有修

查 `rc-util` 与 `rc-field-form` 的更新版本(release notes / 源码 / issue):`isEqual` 有没有改成按递归路径判循环、或者 `EMPTY_ERRORS` 有没有拆成两个实例。把**查到的原文与链接**写进回报。

### 3.2 两个修法,选定前停下来上报

| 方案 | 做法 | 代价 |
|---|---|---|
| **A · 升级依赖** | 上游已修的话,升到修复版本 | 影响**全后台所有表单**;涉及「装依赖」这一栏(发布说明会算出来);要全后台回归。**选这条先停下来上报** —— 升依赖的范围是 PO 的决定 |
| **B · 构建期替身** | 上游没修的话,仿本仓库**已有先例**:ProLayout 那个水合不安全的断点 hook,就是用 `next.config.mjs` 的 `NormalModuleReplacementPlugin` 整模块换成 `vendor/pro-layout-breakpoint/useMediaQuery.js`(见 `.claude/rules/admin-design.md`「ProLayout 的断点 hook 被换成了水合安全的替身」) | 要维护一份替身;**上游升级把文件挪走时替换会静默失效** —— 那个先例配了一条守卫专钉「正则此刻匹配得上上游那个绝对路径」(`test/adminShellHydration.test.ts`),**照抄那条** |

⚠️ 替身要改的是**最小面**:要么只把 `EMPTY_ERRORS` 在两处拆成两个实例(`[]` 各一个),要么只让 `isEqual` 按递归路径判循环。**不许顺手改别的行为。**

### 明确不做

- **不许过滤控制台 / 全局关 warning / 用 `ConfigProvider warning={{ strict: false }}`** —— `admin-design.md` 明写那是全局开关、归 PO,而且登记表提供的保护与它等价;
- **不许为了消这条警告去改各页的 `setFieldsValue` 调用**(改回填时机、换赋值方式)—— 那是行为改动,而 `admin-design.md`「配置页表单的回填时机」那节记过:回填写错位置会闪一帧空输入框,在「留空 = 用平台默认」的页面上**说的是反话**;
- 不改任何表单的业务逻辑、校验规则、提交路径;不碰 `src/lib/`、不动 `prisma/`;
- **规矩文本(`.claude/rules/admin-design.md`)要改的原文,写进回报交指挥官转 PO 过目,不许直接提交**(`CLAUDE.md` 流程分档:规矩文本至少 B 档且改动原文要 PO 过目);
- 不写 `docs/CHANGELOG.md`(指挥官在合入时写)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表逐行过,回报里逐行说命中没命中)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| schema / 业务流程 / 新功能 / 玩家口径 | ❌ | 不改业务 |
| **新增 npm 脚本 / 运维动作 / 依赖变更** | ✅(条件:方案 A) | 升依赖会出现在发布说明「装依赖」那一栏(脚本算出来,不许手写);`docs/handover-deployment.md` 看要不要补 |
| 后台页面 | ✅ | 实机(§4) |
| `.claude/rules/admin-design.md`「console 噪音」那节 | ✅ | **写出改法原文交指挥官转 PO 过目**,不直接提交 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:这条告警**只在开发构建里打**(`rc-util` 的 `warning` 是 dev-only;`change-discipline.md` 那条勘误写过「生产构建下属性类水合失败与库告警一个字都不打」)—— 所以**复现与修复必须在同一个 `next dev` 实例上对照**。在生产构建上看到「零告警」**不算数**,那只说明这个通道没打印。修前先复现,记下**是哪几页、各打几条**。
- [ ] **两个方向都要断**:① 修前 `next dev` 下至少两页复现告警 → 修后同页**零告警**;② 把修法拆掉(撤掉替身 / 退回旧版本)→ 守卫必红,且报错点名这一处(纪律 ②ᵉ)。
- [ ] **行为不变,而且要证明**:§2 ③ 那条 —— `grep` 全仓有没有消费表单 meta 变化的地方(`onMetaChange` / `onFieldsChange` / `getFieldsError` 之类),逐处说明修前修后调用次数是否变化;表单回填值、校验、提交结果**不变**(至少各跑一个带回填的页面)。
- [ ] 若选方案 B:照抄那条「上游路径此刻匹配得上」的守卫(防上游升级把文件挪走后替换静默失效)。
- [ ] **实机**(碰到后台页的渲染):`next dev` 下挑两个会打这条告警的后台页,记录修前修后的控制台原文;并量这两页在 **1350 / 1920** 两档的**各列宽度**、**`scroll.x`** 与**行高**,证明修法**没有碰布局**(横滚有无也记下)。记端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′)。
- [ ] 全量验证:`npx tsc --noEmit` / `npm test`(**开工时自己实测基线并报出来**)/ `npm run docs:check` 全 `EXIT=0`;若动了 `next.config.mjs`,**另起独立 worktree 跑一次 `npm run build`**(不许在主工作树 build,会把同机的生产实例弄成没有 BUILD_ID 的半成品)。

## 5. 文件触碰面

```
next.config.mjs                         (条件:方案 B)
vendor/<替身目录>/                       (条件:方案 B,新)
package.json · package-lock.json        (条件:方案 A —— 选这条先停下来上报)
test/                                   (守卫)
src/app/admin/                          (只读 —— 实机与行为核验,不许改调用)
docs/campaigns/2026-09-13-循环引用告警/verify/  (新)
src/app/admin/lottery-draws/LotteryDrawsClient.tsx   (裁决补充 §8:只改 :330 那一行 + 注释)
```
**不碰**:`src/lib/` · `prisma/` · 各页的 `setFieldsValue` 调用 · `.claude/rules/*`(改法交 PO 过目)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- next.config.mjs vendor/ package.json test/` —— 有在途就停下来回报。
- **选定方案前停下来上报**(§3.2);选 A 更要停。
- **只 `git add` 自己动过的路径**,暂存区校验与 `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 不合并、不推远端、不动 master;**不许在主工作树 `npm run build`**;守卫红了三不许一必须(纪律 ②ᵈ);证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 提交
```
后台表单「circular references」误报:<方案 A 升级 / 方案 B 构建期替身>,并钉住上游路径
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交跑三绿(+ 条件 build),读守卫、证伪摘要与 `next dev` 下的修前修后控制台原文。
- **回报固定五段**:① 做了什么(附上游调研原文与链接 · 你的落点口径与数字)② 物证(逐条 `EXIT=`;两个方向的报错文案;meta 事件调用次数修前修后)③ 停下来的问题(方案选定前**必有这一条**)④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**

## 8. 裁决补充(2026-09-13 PO 定「方案戊」· 台账 D-213)—— 覆盖 §3 与 §5 里与之冲突的条目

**背景**:你的修前诊断(分支 `fix/form-circular-false-positive`,`5b0437c9` / `69254785`)推翻了 §2 ④ 的前提 —— 触发的只有**单数** `setFieldValue`(它经 `setFields` 传两个新空数组,而旧 meta 两项共用 `EMPTY_ERRORS`),复数 `setFieldsValue` 结构上走不到;全仓单数只有 1 处。§2 ④ 那句「几乎每一处外部赋值都满足」是指挥官写错的(L-126)。

**PO 选定:方案戊**。甲(613 行构建期替身)/ 乙 / 丙 / 丁均不做。

### 8.1 要做的
1. **§3「明确不做」里「不许改各页的 `setFieldsValue` 调用」这条对下面这一处解禁**,其余调用照旧不许动:
   `src/app/admin/lottery-draws/LotteryDrawsClient.tsx:330` 的 `form.setFieldValue('drawDate', …)` → `form.setFieldsValue({ drawDate: … })`,紧挨着写一行注释说明为什么不用单数(误报 + 多一次 meta 事件,指向本派单)。
2. **守卫**(`test/` 下新文件或并入既有的后台表单守卫):扫 `src/`(`.ts` / `.tsx`,滤注释行)不许出现单数 `.setFieldValue(`;报错文案点名文件与行号,并说明「用 `setFieldsValue({ … })`,理由见本派单」。注意用词边界,别让 `setFieldsValue` 命中。
   **两个方向都要断**:① 把 :330 改回单数 → 必红且点名这个文件;② 构造一个只在注释里写单数的 fixture / 字符串 → 不红。另加扫描面前置断言(扫到的文件数有下限,且 `LotteryDrawsClient.tsx` 在集合里)。
3. **`runner.mjs` 里写死的主树 `.env` 绝对路径**改成可移植写法(参数或相对仓库根),与你修 `circ-session.ts` 同一类。

### 8.2 行为不变,要证明(指挥官已核一半,你补实机那一半)
- 指挥官核过的:两种写法**都清校验**(单数经 `setField` 分支写入 `errors: []`,复数经 `Field.js:140` 分支重设 `EMPTY_ERRORS`);唯一差别是复数把表单 `touched` 置 true,而 `grep -rnE 'isFieldTouched|isFieldsTouched' src` 为 **0**,弹窗「运营改过开奖日期没有」读的是页面自己的 `drawDateTouched` state。**你自己复核一遍,不许照抄。**
- 实机(`next dev`,同一实例修前修后对照,沿用你已证明过的计数探针):
  ① 修前第一次改截止时间误判 +1 → 修后 **0**,控制台无 `circular references`;
  ② 自动带出开奖日期仍然生效(值与修前一致),预览区照常刷新;
  ③ 运营先手改开奖日期、再改截止时间 → **不再被覆盖**;
  ④ 清空截止时间 / 提交空表 → 必填校验照常出现;自动带出后开奖日期上不残留校验错误;
  ⑤ 仍**不点「建期」提交**(不往共享测试库写草稿)。
- 实机三维照 §4:`/admin/lottery-draws` 列表在 1350 / 1920 两档的各列宽度、`scroll.x`、行高修前修后不变(本改动不碰布局,量了记下即可)。

### 8.3 其余
- **`.claude/rules/admin-design.md`「console 噪音」那节**:写一段戊的原文(这条误报的真实机理 · 为什么只禁单数 · 守卫在哪 · 升 antd 6 后可删守卫),**写进回报交指挥官转 PO 过目,不提交**。
- 触碰面缩为:`LotteryDrawsClient.tsx` 一行 + 注释 · `test/` 守卫 · `verify/`。**不碰** `next.config.mjs` / `vendor/` / `package.json`。
- 三绿 `EXIT=0`;不再需要独立 worktree `build`(没动构建配置)。
- 提交说明:`后台表单「circular references」误报:六合彩建期弹窗改用 setFieldsValue,守卫禁单数 setFieldValue(方案戊)`。
- 回报照 §7 五段;第一句声明档位(预期 **B**)。
