# T29 资金监控页 · 实机验收记录

实例:`node scripts/withTestEnv.mjs -- npx next dev -p 3201`(指向 `betting_test`,`PLATFORM_ADMIN_HOST=` 已置空;未跑 `npm run build`/`prisma generate`,遵守任务卡「本工作树不许 build/generate」的约束)。
夹具:`scripts/adminLiveFixture.ts up --prefix t29lv-`(一个带 `recon.manage` 的操作员)+ 一次性种子脚本(落在 scratchpad,不进仓库)造三张卡单、NILE 燃料夹具(1 笔待打款 + 21 条近 7 日归集)。收尾 `adminLiveFixture.ts down --prefix t29lv-`,回查五张表清理后残留 `{"operators":0,"roles":0,"sessions":0,"tenants":0,"rateWindows":0,"notificationReads":0}`。

## 新页 `/admin/reconciliation/monitor`(三宽度:1350 / 1440 / 1920)

三个宽度下均:菜单「资金监控」正确出现在「对账」分组下(与「对账管理」「差错台」同级),侧栏图标已登记(`EyeOutlined`);页面标题 + 一句话说明;「需要关注」告警条列出全部 7 类命中项(watcher 陈旧、卡单三线各一条、燃料黄/红一条、签名器未配置一条);三个统计块(外部资金净头寸 / 扫链心跳 / 签名器心跳)正确渲染;燃料水位表格 5 列(链/水位/待打款/日均笔数/金库原生币余额)`colgroup` 实测宽度 `190/120/90/90/130`(= `COL` 档位常量之和 620),表格 `scrollWidth === clientWidth`(1350px 下 1042、1920px 下更宽,按容器拉伸,无横向滚动条,无溢出压列);状态标签 `充足`(绿)/`紧急`(红)渲染正确;「各链扫描状态」「异常明细」两处按原页面同样的纯列表渲染(不是 antd `<Table>`,不在扫描面内,也未挂横向滚动)。

实测数据(真实调用测试网 RPC,未桩):Tron Nile 金库有登记地址、真实余额 539987.663526 → 绿(充足);Arbitrum Sepolia 金库地址真实余额 0 → 红(紧急)。这证明生产取数路径(`defaultNativeBalanceFetcher`)在真实网络条件下也能跑通红/绿两态;「核不了」态已在 E2E 里用桩直接证过(见 `e2e-recon-monitor.log`),两处覆盖不重叠但互补。

刷新模型:进页自动取一次(React dev StrictMode 下双发一次,生产构建下只发一次,不影响判定);点「刷新」按钮手动再取一次(异常明细的「XX 分钟前」数字从 23min 变成 24min,证实真的重新取数);点击后静置 8 秒,`read_network_requests` 确认没有新增请求 —— **没有自动轮询**,符合任务卡§1第7点要求。

控制台:三个宽度下 `onlyErrors` 均为空(零报错、零 antd 弃用告警、零水合警告)。

## 旧页 `/admin/reconciliation`(1920px 抽查)

卡片标题已改为「偿付与账本」(原「资金对账与监控」);新增蓝色提示条「实时监控已搬到「资金监控」页」+ 可点击链接(`href="/admin/reconciliation/monitor"`,已点击验证可达);偿付统计(应收/账面净资产/账面权益)、充值/提现/结算三个饼状统计块、结算导入表单、对账批次表(T11 territory,空态)全部原样保留。控制台仅一条 `Input addonBefore` 弃用告警 —— 经核对是结算导入表单里本来就有的既有告警(该文件已登记在 `test/adminAntdDeprecations.test.ts` 的 `ACCEPTED` 表,行号 `356/357`,与本次改动无关),不是本次新增。

## 结论

新旧两页在三个常见宽度下布局、文案、交互、控制台均符合预期;新页手动刷新语义验证通过;table 列宽/scroll.x 符合 `admin-design.md` 判据。
