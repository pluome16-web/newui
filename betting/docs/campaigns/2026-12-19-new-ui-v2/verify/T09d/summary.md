# T09d 留档摘要 · 后台「站点基础」即时保存动作冲掉未保存输入

派单 `f61884d` · 档位 A · T1 · 实机 `next dev`(:3690,betting_test,夹具前缀 `t09dfx-`,1440 桌面,Chrome headless + CDP 真实键入)。
原始日志(`*.log`)被 git 忽略,只在本目录本地;这里只放摘要。

## 修前实测(复现脚本 `repro-*.log`)

| 场景 | 输入方式 | 动作 | 动作后品牌名 | 日志 |
|---|---|---|---|---|
| 开关 关→开 | CDP 真实键入 | 切「启用新版玩家前端」 | **保住**(未保存值仍在) | `repro-before.log` |
| 开关 开→关 | CDP 真实键入 | 同上 | **保住** | `repro-before2.log` |
| 开关 开→关 | 原生 setter + `input` 事件(Playwright `fill` 同款) | 同上 | **保住** | `repro-fill.log` |
| 开关 关→开 | **只改 DOM `value`、不发事件** | 同上 | **被换回旧值** | `repro-dom.log` |
| 上传方形 Logo | CDP 真实键入 | 上传 | **被换回旧值** ← 真缺陷 | `repro-logo-before.log` |

结论:卡上那条「切开关冲掉品牌名」在修前代码上用真实键入**复现不了**(开关成功路径只 `setV2On`,不换 `tenant`);
只有输入没被 React 收到(只改 DOM)时才出现 —— 走查截图那一幕最可能是这个原因(推断,未与走查脚本核对)。
同文件另一个即时保存动作(**Logo 上传 / 清除 → `load` → 整表回填**)是真缺陷,已修。

## 修后实测

| 场景 | 动作后品牌名 | 保存并刷新后 | 控制台 error/warning | 日志 |
|---|---|---|---|---|
| 开关 关→开(真实键入) | 保住 | 新值 · 开关=开 | 0 | `repro-after.log` |
| 上传方形 Logo(真实键入) | 保住(Logo 预览同步出现) | 新值 · 开关=关 | 0 | `repro-logo-after.log` |

修前控制台读数 1 条(每组修前日志末尾原文):`[antd: message] Static function can not consume context like dynamic theme`
—— 来自「保存设置」成功提示用的静态 message;同文件一并改为传本页 `App.useApp()` 实例,修后 0。

布局三项(修前修后各组读数一致,见各 `repro-*.log` 第 2 行):站点基础卡片宽 1174 px · `scrollWidth`=`clientWidth`=1430(无横向滚动)·
开关那一行 101 px、上一行(大奖倍率)101 px、下一行(结算时区)60 px。

## 截图(1400 宽 · 128 色)

`before-1440-toggle.png` · `before-1440-toggle-dom-only-input.png` · `before-1440-logo-upload.png` ·
`after-1440-toggle.png` · `after-1440-logo-upload.png` · `after-1440-save-reload.png` · `f1b-1440-toggle-injected-hydrate.png`

## 证伪(字节级备份 `.tmp-T09d/SettingsForm.fixed.bak.log` → 拆 → 跑 → `cp` 恢复 → `cmp`)

| | 拆法 | 新守卫 | 日志 |
|---|---|---|---|
| F1a | 整个文件换回修前字节 | ②③④ 红(Logo 走 `load`;`refreshTenant` / `adopt` 锚点不存在),① 绿 —— 修前开关路径本来就没问题 | `F1a.log` |
| F1b | 开关成功路径插 `hydrate(json.data)` | ① 红,报错点名「开关路径(toggleV2)」;同一份代码实机切开关 → 品牌名被换回旧值 | `F1b.log` |
| F1c | `adopt` 里也置 `refillWanted` | ④ 红「adopt 也要求回填了」 | `F1c.log` |

三次恢复后 `cmp` 均一致(各日志内)。

## 收尾

`typecheck.log` EXIT=0 · `test.log` EXIT=1:`# tests 9721`,`not ok` 17 条 = 已知 15 条 `# TODO PO 2026-09-24` + 2 条「反方向」· `docs-check.log` EXIT=0。
基线 9717 + 新增 4 = 9721。

## 别的页同形(只列,未改)

`src/app/admin/config/MailForm.tsx` 的「发送测试邮件」成功后 `await load()` → 回填 effect 依赖 `view` 重跑 → 邮件服务表单里未保存的修改会被换回旧值(读源码推断,未实机)。
