# T01 诊断记录 · 2026-09-13(方案选定前,停下来上报)

> 本文件只记**修前**的测量与机理。修法未选,代码零改动。

## 实例

| | |
|---|---|
| 起实例时的提交 | `5c920737`(worktree `fix/form-circular-false-positive`,从 `master` 起) |
| 命令 | worktree 内 `npx next dev -p 3917`(**开发构建**;未设 `NEXT_DIST_DIR`,用 worktree 自己的 `.next`) |
| 环境 | 进程内读主树 `.env`,`DATABASE_URL` 换成 `betting_test`,`PLATFORM_ADMIN_HOST=` 置空,`DEFAULT_TENANT_SLUG=test1` |
| 端口身份 | 监听进程 cwd = 本 worktree(`lsof -d cwd` 核过) |
| 会话 | 程序化签发,`test1` 租户超管,全程不涉及密码;**收尾已按 email 精确删除** |
| 浏览器 | 本机 Chrome `--headless=new` + CDP,每页新标签页(rc-util 的告警去重表随页面加载清零) |

## 一、测量工具先自检(证明「零」是真的零)

rc-util 的 `warning` 是 `warningOnce`,**同一次页面加载只打一条**,所以不能靠数控制台。
做法:页面脚本加载**之前**注入,包住 `Set.prototype.has`,调用栈里有 `deepEqual` 且命中对象才计一次
(不去重),并记下被判成「循环」的对象、整个 `refSet` 的内容、左侧 meta 的形状。

在页面**实际加载的那份** `rc-util/es/isEqual.js` 上直接喂两组形状:

| 输入 | 计数 | 控制台 |
|---|---|---|
| 缓存 `(E,E)` → 新 `(E,E)` | +0 | 无 |
| 缓存 `(E,E)` → 新 `([],[])` | **+1** | `Warning: Warning: There may be circular references` |

## 二、10 个带表单回填的后台页,干净加载

`/admin/config` `/admin/support` `/admin/referral-settings` `/admin/limits` `/admin/banners`
`/admin/operators`(含点「编辑」)`/admin/users` `/admin/withdrawals` `/admin/venues` `/admin/lottery-draws`

**circular 告警 0 条 / 误判计数 0。** 通道是通的:同一轮抓到
`[antd: InputNumber] addonAfter is deprecated`(referral-settings,已登记接受)与
`Instance created by useForm is not connected`(operators 点编辑后,另一条已知问题,不在本单范围)。

## 三、复现:`/admin/lottery-draws` 建期弹窗

| 步骤 | 误判计数 | 控制台 |
|---|---|---|
| 打开建期弹窗 | +0 | — |
| 截止投注时间改值(字段自己的 `onChange`)→ `onValuesChange` → `form.setFieldValue('drawDate', …)`,开奖日期自动变 `2026-09-20` | **+1** | `Warning: Warning: There may be circular references` |
| 截止投注时间第二次改值,开奖日期自动变 `2026-10-06` | +0 | — |
| 期号输入 / 清空(必填报错)/ 再输入 / 清空 | +0 | — |
| 点「建期(草稿)」,期号为空前端拦下(不落库) | +0 | — |

> 无头环境里用键盘往 `showTime` 日期框打字**提交不进表单值**(框里有字、校验仍报「请输入截止投注时间」),
> 所以改值走的是字段实例的 `getControlled().onChange(dayjs)`,与用户在面板里选定走同一段代码。

误判样本(原文):

```
circular = array(len=0)
refSet   = [ object{touched,validating,errors,warnings,name,validated,destroy}, array(len=0) ]
左侧 meta = touched:false · validating:false · errors === warnings(同一个空数组)· 被判循环的正是这个数组
栈:deepEqual ← Array.every ← deepEqual ← isEqual
    ← Field.triggerMetaEvent        (rc-field-form/es/Field.js,源文件 :117)
    ← Field.onStoreChange 的 'setField' 分支 (源文件 :195)
    ← FormStore.setFields           (rc-field-form/es/useForm.js)
```

## 四、机理(与派单 §2 ②④ 的出入)

- `useForm.js:657-663`:`setFieldValue(name, value)` = `setFields([{ name, value, errors: [], warnings: [] }])`
  —— **新建两个空数组**。
- `Field.js:188-195`('setField' 分支):`errors = data.errors`、`warnings = data.warnings` → `triggerMetaEvent()`。
- 旧 meta 里 errors 与 warnings 都还是同一个 `EMPTY_ERRORS`(字段从没校验过)。`isEqual` 比 errors:
  `EMPTY_ERRORS !== []` → 把 `EMPTY_ERRORS` 放进 `refSet`,长度都是 0 → 相等;接着比 warnings:
  左边又是 `EMPTY_ERRORS` → `refSet` 命中 → 告警 + `return false`。
- **派单写的触发条件「外部赋值(`setFieldsValue`)且值变了」不成立**:那一支(`Field.js:140-146`)
  把**新** meta 的 errors / warnings 都设成 `EMPTY_ERRORS`;要误判,旧 meta 必须是「errors 与 warnings
  同一个、且不是 `EMPTY_ERRORS`」的数组,而 rc-field-form 自己只会产出 `EMPTY_ERRORS`(两者同一个)、
  校验结果 `nextErrors`/`nextWarnings`(两个新数组)、`setFields` 传入值 —— 本仓库 `setFields` 调用 0 处。
  实测与此一致(第二节 0 条)。

## 五、落点口径与数字(`grep -rnE … src/`,滤掉注释行)

| 口径 | 调用行 | 文件 | 会打这条告警的页面 |
|---|---|---|---|
| `setFieldValue(`(单数) | **1**(`LotteryDrawsClient.tsx:330`) | 1 | **1**:`/admin/lottery-draws` 建期弹窗,截止时间改值且开奖日期未手改过 |
| `setFields(` | 0 | 0 | 0 |
| `setFieldsValue(`(复数) | 18 | 10 | 0(机理上不可达,10 页实测 0) |

派单的「19 行 / 11 个文件」= 上面单数 + 复数之和;「7 处在打」来自 T21 记录里「另有 6 处同形态落点」,
那 6 处是**照源码形态推的,没有实测**,实测为 0。

## 六、多出来的那一次 meta 事件

- 消费方:本仓库 `onMetaChange` / `onFieldsChange` 0 处;唯一消费方是 antd `Form.Item` 自己
  (`antd/es/form/FormItem/index.js:100`,`setMeta` + `noStyle` 时上报父级)。
- 误判那一次,新旧 meta 内容本来相等(errors/warnings 都是空、touched/validating 未变),所以是
  **一次内容相同的 `setMeta`** → 开奖日期那个 `Form.Item` 多渲染一次;它不是 `noStyle`,不上报父级。
- 仓库里两处 `noStyle` 的 Form.Item(`WithdrawalsManager.tsx:857`、`AdminNotificationsClient.tsx:275/279`)
  所在表单不调 `setFieldValue`,不受影响。
- 计数:每个弹窗实例里「开奖日期第一次被自动填」时 +1,之后 +0(旧 meta 已换成两个不同的空数组)。

## 七、上游调研

- 修复:react-component/field-form PR #650「fix: assign distinct initial values to both `errors` and `warnings`
  to prevent `isEqual` from encountering circular references」,2024-12-21 合入 master,只加一个
  `EMPTY_WARNINGS` 并把 warnings 的 5 处赋值换过去 —— https://github.com/react-component/field-form/pull/650
  (对应 issue #649「The `form.setFields` is causing the warning」—— https://github.com/react-component/field-form/issues/649)
- **这个修复只进了新包名 `@rc-component/form`**:1.8.6 的 `es/Field.js:10-11` 已有
  `const EMPTY_ERRORS = []; const EMPTY_WARNINGS = [];`(1.0.0 起就有)。它是 **antd 6** 的依赖(antd 6.6.3 → `@rc-component/form ~1.8.6`)。
- **antd 5 这条线没有修**:antd 5.29.3(5.x 最新)依赖 `rc-field-form ~2.7.1`,而 `rc-field-form` 最新版就是
  2.7.1(2025-10-29 发布,本仓库已装),`es/Field.js:23,63-64` 仍是共用 `EMPTY_ERRORS`。
- `isEqual` 本身两条线都没改:`rc-util` 5.44.4(最新)与 `@rc-component/util` 1.13.0(最新)的 `refSet`
  都是整次比较共用、只加不删。
- 结论:**方案 A 在 antd 5 内无版本可升**,唯一的「升级」是 antd 5 → 6 大版本。

## 基线(开工时实测,worktree @ `5c920737`)

- `npm test`:`# tests 5051` / `# pass 5051` / `# fail 0`,`EXIT=0`
- `npx tsc --noEmit`:`EXIT=0`
- `npm run docs:check`:`EXIT=0`(98 模型 / 194 路由 / 389 lib)
