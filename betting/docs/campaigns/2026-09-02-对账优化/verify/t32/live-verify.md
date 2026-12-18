# T32 实机验收 · `/platform/services`(1440 宽)

- 端口:自建 `npm run withTestEnv -- next dev -p 3117`(betting_test 库);夹具:`scripts/adminLiveFixture.ts up --prefix t32x-`,只建了平台超管操作员 P。
- 浏览器里 `document.cookie` 注入 `bs_admin_session`(不走登录接口),访问 `/platform/services`,视口 1440×960。
- 页面正常渲染:「后台定时任务」表里能找到「备份看门狗」行,当前是**正常态**(worker 从未在这个一次性实例跑过,行显示「停止 / 从未运行」),不是降级态 —— 与任务卡一致,**降级态不在实机造**(L-170,写 `SystemState` 全局单例表被禁止),降级态由 `test/cronSpec.test.ts` 的纯函数测试证明。
- 该行文案未受影响:`备份看门狗 数据维护 停止 每 1 小时 从未运行 从未运行过 —— 需要 worker 进程(npm run worker)在跑`。
- 「列宽 / 横滚 / 行高:未改」量了一次(DOM 量测,因浏览器面板本轮处于隐藏态,截图为黑屏,改用 `javascript_tool` 直接量 DOM,`read_page`/`get_page_text` 同样在隐藏态下可用):
  - 该行行高 48.6015625px,与相邻行完全一致(48.6015625px)。
  - 表格 `scrollWidth === clientWidth`(1148px),无横向滚动条。
- 控制台:`read_console_messages(onlyErrors: true)` 零报错。
- 读者:平台运营(中心托管)。自托管实例的服务状况页是**同一组件、同一判定函数**(`cronStatusLabel` 来自共用的 `src/lib/cronSpec.ts`),不需要单独验一遍。

收尾:`adminLiveFixture.ts down --prefix t32x-` 回查残留全为 0;dev server(端口 3117)已停。
