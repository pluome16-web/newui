# T8h-2 实机:资金追踪页「代玩家建单」—— 对一张清单外误报单再报一次

日期 2026-09-29 · 实例 `next dev -p 3198`(本工作区代码,库 `betting_test`,经 `scripts/withTestEnv.mjs`)· 内置浏览器面板。

## 起实例前改指向的环境变量(值不打印)

指向本机死端口 `http://127.0.0.1:9`:
`RPC_URL_TRON` `RPC_URL_ETH` `RPC_URL_ARB` `RPC_URL_ARBSEPOLIA` `RPC_URL_NILE` ·
`ALCHEMY_URL_ETH` `ALCHEMY_URL_ARB` `ALCHEMY_URL_ARBSEPOLIA` · `INFURA_URL_ETH` `INFURA_URL_ARB` `INFURA_URL_ARBSEPOLIA` ·
`TRONGRID_URL` `TRONGRID_URL_TRON` `TRONGRID_URL_NILE` · `TRONSCAN_API_BASE` `TRONSCAN_API_BASE_NILE` `ETHERSCAN_API_BASE` ·
`LLM_BASE_URL_CLAUDE` `LLM_BASE_URL_OPENAI` `LLM_BASE_URL_OPENROUTER` · `CENTER_URL`。
置空:三个平台第三方 key(TronGrid / TronScan / Etherscan)。`PLATFORM_ADMIN_HOST` 置空。起前、关后都 `rm -rf .next`。

## 夹具(临时脚本,不入库)

自建租户 `e2e-t8h2-live-<时刻>`(TRON Nile 节点也指向死端口)· 预置「客服」模板 + `recon.view` 的操作员(自签会话;token 只在内存,
经 `127.0.0.1:3200` 一次性交给浏览器写 Cookie,没有出现在任何输出里)· 一名玩家 + TRON 充值地址 · 一张系统 D01「我方漏单」旧单
(快照无序号、合约是随机的清单外 TRC20、符号写 `USDT` —— 即 T8g 之前会建出来的那种误报单),`chainRef` = 那笔哈希。
夹具建了两次(第一次核对输出被我用 `tail` 截掉了,见下),两次用例相同。

## 操作与看到的

资金追踪页 → 「代玩家建单」→ 类型加密 · 玩家 · 链「Tron Nile (测试网)」· 哈希(大写贴进去)→「点查并建单」。弹窗结果:

| 行 | 内容 |
|---|---|
| 对玩家说(黄色提示) | 这笔转的币本平台不收,无法入账,也无法找回 |
| 结果 | 这笔转的币本平台不收,没有建单 |
| 点查结论 | 同一笔已有未关闭的差错单,单上记着的币种本平台不收(没有点查,不建单) |
| 说明 | 同一笔上已有未关闭的差错单,单上记着的币种不是本平台在这条链上收的币:不并入、不关那张单,也不另建 |
| 差错单 | 不建单 |

第一次看的时候「点查结论」行借的是结论表那句「查到了,打到了该玩家的充值地址……」—— 可这条路径根本没点查,当场改成上表那句
(`NOT_ACCEPTED_EXISTING_LABEL`);弹窗顶部说明同时补了一句「那张单记着的币种本平台不收时不追加,直接告诉你「不收」;该玩家这笔已入账时直接告诉你已入账」。
改后重开页面核对过说明原文。

## 量测(`window.innerWidth` 实测)

| 宽 | 弹窗 left / width / right | 在视口内 | 页面横向滚动 | 话术与「不建单」 |
|---|---|---|---|---|
| 1350 | 350 / 640 / 990 | 是 | 无 | 在 |
| 1440 | 395 / 640 / 1035 | 是 | 无 | 在 |
| 1920 | 635 / 640 / 1275 | 是 | 无 | 在 |

控制台:三档宽度提交后 `read_console_messages(onlyErrors)` 均为「No console logs」。第二个夹具换会话时出现 1 条
`GET /api/admin/notifications?countOnly=1 → 401` —— 发生在第一个夹具租户已删、新 Cookie 还没写进去的那一刻(旧会话失效的轮询),
网络面板里前后同一接口都是 200,与本卡功能无关。

## 库里核对(提交后,第二个夹具)

`{"status":"OPEN","version":0,"notes":1,"ticketsInTenant":1,"ticketsOnHash":1,"supportAudits":0}`
—— 旧单仍待处理、版本没动、笔记仍只有建单那 1 条、租户里没有新单、没有「代建 / 并进」审计。

## 夹具删净

两个夹具租户都按租户删:`{"leftovers":[],"tenantLeft":0}`(两次各一行)。一次性会话端口 3200 已无监听。
