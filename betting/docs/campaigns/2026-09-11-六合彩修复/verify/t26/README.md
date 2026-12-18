# T26 实机物证 · 提现「链下付款」的付款时间按租户时区保存

- 实例:worktree 里 `next dev -p 3126`(开发构建,库 `betting_test`,`PLATFORM_ADMIN_HOST` 置空,`scripts/runner.mjs` 读主树 `.env`),修前修后同一个实例(改文件后热更新)。起实例时提交 `68ba9842`(master)。
- 夹具:`scripts/session.ts` 在 betting_test **自建租户** `t26-verify-2026-09-13`(`config.timezone = 480` = UTC+8),每个标签一个玩家 `t26-<标签>` + 一笔「打款存疑·待核实」提现 + 租户超管程序化会话(不涉及密码)。
  三轮数据:修前复现 `before-*` → 清 → 修后复现 `repair-*` → 清 → 修后量尺 `remeas-*` → 清。三次清理原文 `raw/clean-before.txt` / `raw/clean-after-repro.txt` / `raw/clean-final.txt`(最后一次之后再跑一次 `--clean` 输出「没有夹具租户」)。脚本异常出口同样清租户。
- 驱动:本机 Chrome headless + CDP(`scripts/cdp-t26.mjs`)。浏览器时区用 `Emulation.setTimezoneOverride` 设;「点选」= 调 antd DatePicker 自己的 onChange,喂浏览器本地时区的 dayjs(与运营在面板上点那一格产出的是同一种值),修前修后同一份脚本。付款方式与凭证号 / 付款方 / 说明不是被测对象,经表单实例 `setFieldsValue` 写入。

## ① 时区复现(修前 `raw/repro-before-*.json` · 详情 `raw/detail-before-*.json` · 库原值 `raw/db-before.json`)

三个浏览器时区在同一个「核实处理 → 标记已付 → 链下付款」弹窗里点选付款时间「2026-09-10 20:30」并提交:

| 浏览器时区 | 输入框显示 | 提交的 paidAt = 库里存的 | 详情抽屉「付款时间」(租户 UTC+8) |
|---|---|---|---|
| Asia/Tokyo(+9) | 2026-09-10 20:30:00 | `2026-09-10T11:30:00.000Z` | **2026-09-10 19:30**(早 1 小时) |
| America/New_York(−4) | 2026-09-10 20:30:00 | `2026-09-11T00:30:00.000Z` | **2026-09-11 08:30**(晚 12 小时,跨日) |
| Asia/Shanghai(+8,对照) | 2026-09-10 20:30:00 | `2026-09-10T12:30:00.000Z` | 2026-09-10 20:30 |

对照组与租户同时区时三者一致 —— 测量工具本身是对的,差异只来自浏览器时区。修前标签「付款时间」,占位「请选择日期」。

## ② 修后同一流程(`raw/repro-after-*.json` · 库 `raw/db-after.json`)

| 浏览器时区 | 输入框显示 | 提交的 paidAt = 库里存的 | 详情抽屉「付款时间」 |
|---|---|---|---|
| Asia/Tokyo | 2026-09-10 20:30:00 | `2026-09-10T12:30:00.000Z` | 2026-09-10 20:30 |
| America/New_York | 2026-09-10 20:30:00 | `2026-09-10T12:30:00.000Z` | 2026-09-10 20:30 |
| Asia/Shanghai | 2026-09-10 20:30:00 | `2026-09-10T12:30:00.000Z` | 2026-09-10 20:30 |

标签改为「付款时间(UTC+8)」,占位「按 UTC+8 选择」。

**「未来不能选」**(调选择器自己的 `disabledDate` / `disabledTime`,喂浏览器本地时区的 dayjs):

| | 明天 | 三天后 | 昨天 | 付款那天(09-10) | 今天晚于此刻的小时 |
|---|---|---|---|---|---|
| 修前 | 禁 | 禁 | 可选 | 可选 | **不禁**(修前没有 disabledTime,今天稍后的时刻点得到,靠服务端「不能晚于现在」拒) |
| 修后 | 禁 | 禁 | 可选 | 可选 | 禁 1 格(跑的时候租户墙钟约 22:31,23 点那一格) |

修前的「明天」按浏览器本地日界算,修后按租户墙钟算(纯函数 `futureWallLimits`,跨日 / 跨年 / 运行时区无关的单测在 `test/adminTenantDateTimeInput.test.ts`)。

## ③ 列表三维(`raw/layout-{before,after}-{1350,1920}.json`)

数据形状修前修后相同(3 笔存疑单;顶部状态分段逐个点开量)。

| 屏宽 | 各列宽(账号 / 风控 / 金额 / 链·到账地址 / 状态 / 时间 / 操作) | 横滚 | 行高 | 空分段占位行 | 修前 = 修后 |
|---|---|---|---|---|---|
| 1350 | 165 / 95 / 128 / 203 / 115 / 163 / 168 | 无(1037 = 1037) | 74 | 215 | 是(五个分段逐项相等) |
| 1920 | 256 / 147 / 198 / 315 / 178 / 253 / 260 | 无(1607 = 1607) | 74 | 215 | 是 |

表格 `scroll` 与列定义本单没动。所有轮次(量尺 4 · 复现 6 · 读详情 3)控制台 error / warning 均 0 条。
⚠️ 修后第一次量尺时「打款中」分段是 0 行 —— 热更新后接口首次编译慢,2.5 秒内数据还没回来;那一份已被覆盖。重建同形状数据、分段等待加到 6 秒重量,即上表。

## ④ 守卫与证伪(`test/adminTenantDateTimeInput.test.ts` · `raw/guard-before.txt` · `raw/falsify-*.txt` · `raw/falsify-summary.jsonl`)

- **修前代码上跑**(临时 worktree 检出 `master`,只拷入新测试与 `tenantWallTime.ts`):9 条红 4 条 —— 组件 disableFuture、付款时间输入框、提交处、全后台守卫(点名 `src/app/admin/withdrawals/WithdrawalsManager.tsx:865`);纯函数 3 条与判定自检、T08 两处不变那条绿。临时 worktree 已删。
- **证伪 13 例**(`scripts/falsify.py`,独立 worktree 里跑;每例当场 cp 新备份,恢复不用 git,恢复后逐字节比对全部一致;脚本逐例断言报错里出现被拆那一项的字样):

| 例 | 拆掉什么 | 预期 | 红的用例 / 报错点名 |
|---|---|---|---|
| F1 | 付款时间换回 `<DatePicker showTime … disabledDate={d.valueOf() > Date.now()}>` | 红 | 付款时间那条 +全后台守卫;「付款时间没用 TenantDateTimePicker disableFuture」「WithdrawalsManager.tsx:867」 |
| F2 | 在营销规则页加一个跨行的 `<DatePicker showTime />` | 红 | 全后台守卫;点名 `PromoBuilder.tsx:<行>` 并指向 `TenantDateTimePicker.tsx` |
| F3 | 同一文件只在 `{/* */}` / `//` / `/* */` 注释里写三种 showTime 选择器 | **不红** | 0 fail |
| F4 | 加一个 `<ProFormDateTimePicker>` | 红 | 全后台守卫;点名 `PromoBuilder.tsx` 与 `ProFormDateTimePicker` |
| F5 | 付款时间去掉 `disableFuture` | 红 | 「付款时间没用 TenantDateTimePicker disableFuture」 |
| F6 | 组件未来判定改回 `d.valueOf() > Date.now()` | 红 | 「「未来的日子不可选」没按租户墙钟判」 |
| F7 | 组件不传 disableFuture 也禁未来 | 红 | 「…或不传 disableFuture 时不再是 undefined」 |
| F8 | T08 建期截止加上 `disableFuture` | 红 | 「建期弹窗被加了「不能选未来」」 |
| F9 | 纯层按 UTC 而不是租户墙钟判此刻 | 红 | 用例「未来判定按租户墙钟」「未来判定跨日」 |
| F10 | 提交处改回 `toISOString()` | 红 | 「付款时间没原样交给接口」 |
| F11 | 付款时间标签去掉时区 | 红 | 「付款时间的标签没带租户时区」 |
| F12 | 扫描面丢掉 `app/admin` | 红 | 「扫描面塌了」 |
| F13 | 守卫不再滤块注释 | 红 | 判定自检「注释里的不算」 |
