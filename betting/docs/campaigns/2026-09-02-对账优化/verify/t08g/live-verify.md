# T8g 实机验收(后台「资金追踪 → 报漏单」弹窗)

- 环境:本工作区 `next dev` @ :3189,库 = betting_test,夹具租户由 `scripts/adminLiveFixture.ts up` 自建;链上节点 = 本进程 JSON-RPC 桩 :3191(`/ARB` 按哈希返回,别的哈希/链查不到)。
- dev 进程里平台链上节点与第三方取数变量指向死端口 `http://127.0.0.1:9`:TRONGRID_URL、TRONGRID_URL_TRON、TRONGRID_URL_NILE、RPC_URL_ETH、RPC_URL_ARB、RPC_URL_ARBSEPOLIA、ALCHEMY_URL_ETH、ALCHEMY_URL_ARB、ALCHEMY_URL_ARBSEPOLIA、INFURA_URL_ETH、INFURA_URL_ARB、INFURA_URL_ARBSEPOLIA、TRONSCAN_API_BASE、TRONSCAN_API_BASE_NILE、ETHERSCAN_API_BASE;置空:TRONSCAN_API_KEY、ETHERSCAN_API_KEY、TRONGRID_API_KEY、PLATFORM_ADMIN_HOST(值未打印)。
- 操作:租户运营登录 → 资金追踪 → 报漏单,填夹具玩家 + Arbitrum Sepolia + 清单外代币那笔哈希 → 提交。

| 看什么 | 实际 |
|---|---|
| 接口 | `POST /api/admin/reconciliation/trace/report 200 in 3642ms`(dev 日志) |
| 结果行 | 「这笔转的币本平台不收,没有建单」,Alert 为 warning 样式 |
| 「对玩家说」 | 「这笔转的币本平台不收,无法入账,也无法找回」 |
| 差错单一栏 | 「不建单」,无单号元素 |
| 库里 | `adminLiveFixture check`:租户下 ReconException 0 张 |
| 版面 1350 / 1440 / 1920 | 弹窗宽 640;五行标签 96 / 内容 494、行高 37;「对玩家说」高 24;文档、弹窗 body、结果区均无横滚;无表格(scroll.x 不适用) |
| 控制台 | 0 报错 |
| 清理 | 限频计数 删前 1 → 删后 0;`adminLiveFixture down` 后回查全 0(含 --tenant-id 指定回查);dev、桩进程已退出,`.next` 已删 |
