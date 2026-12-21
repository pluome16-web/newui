# X8 · 数同类:「即时动作成功后整页重载 → 回填冲掉未保存输入」

> 范围按任务卡 §2 第 3 项:`src/app/admin/config/` 与 `src/app/admin/settings/` 下的表单页。
> **本单只修 `MailForm`,其余只列不改。** 行号按 X8 提交后的树。
> 「实机」列:只有 MailForm 在本单实机验过(`before-*.log` / `after-*.log`);其余是**读源码推断,未实机**。

## 已修 / 已有修法

| 文件:行号 | 动作 | 会不会冲掉输入 | 实机 |
|---|---|---|---|
| `src/app/admin/config/MailForm.tsx:119` | 「发送自检邮件」**成功** → 修前 `await load()`(翻骨架屏 + 整表回填),修后 `await refreshView()`(只换 `view`,回填 effect 被 `refillWanted` 闸住) | 修前**会**:服务器地址 / 发件人邮箱 / 显示名三项全被换回(`before-ok.log` `"kept": false`);修后不会(`after-ok.log` `"kept": true`) | ✅ 修前修后各一次 |
| `src/app/admin/config/MailForm.tsx:117` | 「发送自检邮件」**失败** → `!j.ok` 处提前 return,不重读 | 修前修后都**不会**(`before-fail.log` / `after-fail.log` 均 `"kept": true`) | ✅ |
| `src/app/admin/config/MailForm.tsx:102` | 「保存」成功 → `load()` → `hydrate` → 整表回填 | 这是**该回填**的那条(保存就是要把服务端规范化后的值写回;`after-save.log` 显示名首尾空格被 trim 回显、密码框清空) | ✅ |
| `src/app/admin/settings/SettingsForm.tsx:371`、`:379` | Logo 上传 / 清除 → `refreshTenant`(T09d 已修) | 不会(T09d) | T09d 已验 |
| `src/app/admin/settings/SettingsForm.tsx:272` | 新版玩家前端开关 → 只 `setV2On` | 不会(T09d) | T09d 已验 |
| `src/app/admin/settings/SettingsForm.tsx:303` | 「保存设置」→ 转审批时 `notifyTenantSave(…, load)` 回读 | 保存路径本身,该回填 | — |

## 同形写法(列出,本单不改)

| 文件:行号 | 动作 | 会不会冲掉输入 | 实机 |
|---|---|---|---|
| `src/app/admin/config/CustodyForm.tsx:110`、`:111`、`:113`(`put`,`:103`) | 「资金托管」页**任何一个**分区的保存按钮(xpub / RPC / Tron·TronScan·Etherscan key / 最小充值 / 出款方式 / 开放提现网络 / signer 密钥 / 国库地址 / 待归集阈值)成功后,`put` 无条件用响应覆盖 `enabled`(启用网络勾选)、`minDep`(最小充值)、`sweepAlert`(待归集阈值)三份本地草稿 | **会(推断)**:例如勾了几条链还没点「保存启用网络」,先去保存一个 RPC → 勾选被换回服务端值;改了最小充值没保存,先保存 xpub → 最小充值输入被换回。无提示 | ❌ 未实机 |
| `src/app/admin/config/CustodyForm.tsx:119` | 同上 `put`,响应带 `pendingApproval`(转审批)时 `notifyTenantSave(…, load)` → `load()`(`:80`,翻 `loading` → 三个 Tab 的 `<Card loading>` 骨架屏)→ 另外覆盖 `payoutNets`(`:88`)、`payoutMode`(`:89`) | **会(推断)**:只在转审批那一支;比上一行多冲掉「开放提现网络」与「出款方式」两份草稿 | ❌ 未实机 |
| `src/app/admin/config/RewardBudgetForm.tsx:87`(`load` 在 `:51`,`setDrafts` 在 `:62`) | 「营销预算」表**某一行**点「保存」→ `await load()` → `setDrafts` 用服务端值重建**所有行**的草稿 | **会(推断)**:改了 A、B 两行预算,只点 A 行保存 → B 行输入被换回旧值,无提示 | ❌ 未实机 |
| `src/app/admin/config/SgpayConfigTab.tsx:89` | 「保存」→ 转审批时 `notifyTenantSave(…, () => load())` → `applyView` 整份覆盖 | 保存路径本身(整份配置一起提交),不算即时动作冲掉别处 | — |
| `src/app/admin/config/SgpayConfigTab.tsx:97` | 「测试连接」→ 只 `setBalance` | **不会**:不重读、不 `applyView` | — |
| `src/app/admin/config/LoginAlertForm.tsx:58` | 「保存」→ 转审批时 `window.location.reload()` | 保存路径本身;本页没有即时动作 | — |

## 判据(怎么数出来的)

1. 列出两个目录下所有 `.tsx`:`ConfigClient` · `CustodyForm` · `LoginAlertForm` · `MailForm` · `RewardBudgetForm` · `SgpayConfigTab` · `page` · `SettingsForm`。
2. 每个文件找「除整页保存以外的成功分支」里出现的 `load()` / 整份 `applyView` / 用响应覆盖**别的分区**本地草稿的 `setX(json.data…)`。
3. 只把「动作 A 的成功会改写动作 B 的未保存输入」记为同形;保存自己那份配置后回读自己,不算。

`CustodyForm` 与 `RewardBudgetForm` 两处都是**本地 state 草稿**而不是 antd `Form` 的 `setFieldsValue`,形状不同、后果相同 —— 修法也不能照搬 `refillWanted`(要按分区拆回填),所以留给单独派单。
