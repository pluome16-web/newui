# T38 实机验收(2026-09-30)

## 环境

- 自己的实例:工作区里 `node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3204`(`next dev`,弃用告警只在开发构建打印);库 = `betting_test`;`PLATFORM_ADMIN_HOST` 由 withTestEnv 置空。起前 / 收尾各 `rm -rf .next`。
- 起前指向本机死端口 `http://127.0.0.1:9` 的变量(值不打印,L-212):`RPC_URL_ETH` `RPC_URL_ARB` `RPC_URL_ARBSEPOLIA` `RPC_URL_TRON` `RPC_URL_NILE` · `ALCHEMY_URL_ETH` `ALCHEMY_URL_ARB` `ALCHEMY_URL_ARBSEPOLIA` · `INFURA_URL_ETH` `INFURA_URL_ARB` `INFURA_URL_ARBSEPOLIA` · `TRONGRID_URL` `TRONGRID_URL_TRON` `TRONGRID_URL_NILE` · `TRONSCAN_API_BASE` `TRONSCAN_API_BASE_NILE` · `ETHERSCAN_API_BASE` · `CENTER_URL` · `OPS_ALERT_WEBHOOK` · `LLM_BASE_URL_CLAUDE` `LLM_BASE_URL_OPENAI` `LLM_BASE_URL_OPENROUTER` · `CRYPTOGAME_API_BASE` `ELITEHUBZ_API_URL` `ELITEHUBZ_GAME_HOST`。置空:`TRONGRID_API_KEY` `TRONSCAN_API_KEY` `ETHERSCAN_API_KEY` `ELITEHUBZ_API_KEY` `KYC_API_KEY` `CRYPTOGAME_SECRET_KEY`(Next 加载 `.env` 不覆盖已存在的变量)。
- 夹具:`scripts/adminLiveFixture.ts up --prefix t38lv-`(自建租户 `t38lv-probe` + 一名租户超管 + 程序化会话),token 文件放 scratchpad、不打印;验完 `down` + `check --tenant-id` 回查全 0(`live-fixture-down.log`),token 文件已删。
- 浏览器:内置面板被隐藏时真点击送不进页面,改用本机 Chrome `--headless=new` + CDP(真鼠标点 / 真键入;会话 cookie 由脚本从 token 文件读进 `Network.setCookie`,不经任何输出)。视口 1440×900;**每一轮都新开标签页**,「刷新」= 再新开一个标签页重读。点击前用 `elementFromPoint` 核落点。临时脚本放 `.tmp-t38/`,验完已删。
- 读库:只读小脚本打印夹具租户的 `config.recon`,每轮保存后一次。

## A06 · `/admin/limits`「差错复核门槛($)」

日志:改前 `live-before-limits.log`,改后 `live-after-limits.log` + `live-after-limits-keep250.log`(补测「已有 250 时填 0」)+ `live-after-limits-over-max.log`(顺带探查超上限)。

| 输入 | 改前:提示 · 请求体 · 刷新后框内 · 库里 `config.recon` | 改后:提示 · 请求体 · 刷新后框内 · 库里 `config.recon` |
|---|---|---|
| 留空 | 「已保存」· `null` · 空 · `null` | 「已保存」· `null` · 空 · `null`(不变) |
| 0 | 「已保存」· **`0.01`**(框里失焦时被改成 0.01)· `0.01` · **`{"reviewThresholdUsd":0.01}`** | **「差错复核门槛必须大于 0(留空 = 默认 $100)」**(接口 400)· `0` · 空 · `null`(**没保存**) |
| -5 | 「已保存」· **`0.01`** · `0.01` · **`{"reviewThresholdUsd":0.01}`** | **同上一句** · `-5` · 空 · `null`(**没保存**) |
| 250 | 「已保存」· `250` · `250` · `{"reviewThresholdUsd":250}` | 「已保存」· `250` · `250` · `{"reviewThresholdUsd":250}`(不变) |
| 已存 250 时填 0 | —— | 提示同上 · 刷新后仍 `250` · 库里仍 `{"reviewThresholdUsd":250}` |

**「先证明测量工具是对的」**:改前那一轮复现到了「填 0 → 提示『已保存』」;但**库里不是验收报告写的「空」,而是 $0.01** —— 本轮用真键入 + 真点击,点「保存」按下时输入框先失焦,antd `InputNumber` 把越界的 0 夹到下限 0.01 再交上去。报告那次「提交的是空」多半是值没走失焦这一步。两种形态同一根因(`min` 吞掉 / 改掉越界值,页面照样说「已保存」),改法相同。钱的方向:改前填 0 实际存成 $0.01 = 几乎每张判断型关单都要复核,是收紧不是放松。

**提示位置**:全局提示(页面顶部 antd message,红色),文字由接口 zod 给出、前端原样显示 —— 口径只有接口一份,前端没有另写校验。字段旁无错误文字。

**控制台**:改前改后每一轮都有两条与本卡无关的既有项:`favicon.ico` 404(仓库里没有 favicon,全站每页都有)· antd「Static function can not consume context」(本页保存成功提示走的是静态 `message`,`tenantSaveNotice.ts` 文件头已交底「仍在用静态 message 的页面先原样留着」)。改后填 0 / -5 时多一条 `PUT /api/admin/tenant 400` 的资源加载失败 —— 那正是被拒本身。

**同一格的同形问题(未改,报 PO)**:`max={1_000_000}` 同样会夹值 —— 填 2,000,000 → 框里变成 1,000,000、提示「已保存」、库里存 1,000,000(`live-after-limits-over-max.log`,方向是放宽;本夹具租户没开审批闸所以直接生效)。去掉 `max` 的话接口 zod 的 `.max(1_000_000)` 没写中文原因,会回英文报错,而接口不在本卡触碰面。

**列宽 / 横滚 / 行高**:这一页没有表格;表单只改了这一格的属性,布局未改。

## M08 ·「法币对账 → 流水文件核对」页签

日志:改前 `live-before-statement.log`,改后 `live-after-statement.log` · `live-after-statement-type.log`(交互)· `live-after-statement-rows.log`(有一行批次后量行高)。每轮都是**新开标签页、直接开 `?tab=statement` 只开这一页签**。

| | 改前 | 改后 |
|---|---|---|
| 控制台 error/warning | 2 条:`[antd: Input] addonBefore is deprecated. Please use Space.Compact instead.` · favicon 404 | **1 条:favicon 404**(既有,同上);弃用告警 0 |
| 「渠道」一组 | 外框 240×32 · 标签 49×32 · 框 191×32 · 标签底色 `rgba(0,0,0,0.02)` · 圆角 8px | 外框 240×32 · 标签 49×32 · 框 191×32 · 标签底色 `rgba(0,0,0,0.02)` · 圆角 8px |
| 「来源」一组 | 同上,x 509 | 同上,x 509 |
| 两张截图 | 逐像素肉眼对比一致(裁图只在 `.tmp-t38/`,未入库) | |
| 交互 | —— | 两个框各自键入后框内值正确;点「核对」发出的 `POST /api/admin/settlements` 请求体里 `channel` / `source` 就是键入的值 |
| 表格(批次列表) | 未改。`table` 样式宽 1060(= `scroll.x`)· 容器 1132 · 无横滚 · 各列实测 128/192/96/342/96/182/96 | 同左;有一行批次时行高 49 |

⚠️ 第一版改后(只换成 `Space.Compact` + `Space.Addon`,不带样式)实测**外观变了**:标签被输入框挤到折成两行(整组高 42.8)、底色深一档(0.04)、内边距多 1px。按 antd Input 自己算 addon 的两个 token(`paddingSM - lineWidth`、`colorFillAlter`)给 `Space.Addon` 补样式并禁止收缩后,才得到上表的一致结果。

## 收尾

- dev(3204)、cookie 小服务、无头 Chrome 全部已退出,3204–3206 端口 `lsof` 无监听;`.next` 与 `.tmp-t38/` 已删。
- 夹具 `down` 后回查:操作员 / 角色 / 会话 / 租户 / 限流窗 / 已读 全 0,按租户 id 扫所有带 `tenantId` 的表也为 0(`live-fixture-down.log`,末行 `EXIT=0`)。
