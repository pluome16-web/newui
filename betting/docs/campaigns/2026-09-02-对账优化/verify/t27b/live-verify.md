# T27 第②段 · 实机验收

## 环境

- 一次性夹具租户(`t27bfx-` 前缀,`scripts/adminLiveFixture.ts up`),操作员 `t27bfx-a@fixture.test`(平台超管权限),不借用现成租户。
- 指向 `betting_test` 的独立开发实例:`PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3411`。
- 会话注入:内置浏览器面板的 `document.cookie` 对 `bs_admin_session` 这个 httpOnly cookie 写入被浏览器静默拦截(该 cookie 已存在且带 httpOnly,同名覆盖被拒)——按 `docs/operations.md`「后台页面的实机验收」的既定退路,改用本机 Chrome headless + CDP(`Network.setCookie`)注入,不走密码。
- 夹具业务数据(临时脚本,验收完即删,未提交):
  - 待打款单:`payoutStatus=QUEUED`,`payoutFirstClaimedAt` 回拨到 22 分钟前,`payoutClaimedAt` 设成刚刚(模拟"首次领取超过 15 分钟、刚被重新领取")。
  - 充值单:`status=CONFIRMING`,`confirmations=1`(不够),`updatedAt` 回拨到 35 分钟前。

## 结果

- 页面「异常明细」实际显示:
  - `待打款 26min(自首次领取) · $50.00 · ARBITRUM_SEPOLIA 地址 · cmuikkqyt0`
  - `充值确认中 39min · ARBITRUM_SEPOLIA tx`
  - 26 / 39 分钟比种子写入的 22 / 35 分钟多,是种子写入到截图之间经过的等待时间(起实例编译 + 等页面数据请求完成),不是缺陷。
- **待打款行带着「(自首次领取)」标签**,证实计时锚确实按 `payoutFirstClaimedAt` 显示(若仍是旧口径,`payoutClaimedAt` 刚被设成"刚刚",`minutes` 会显示接近 0 而不是 26)。
- 截图:`shots2/reconciliation.png`(整页)、`shots2/reconciliation-anomalies.png`(异常区聚焦,已核对无溢出/无折行)、`page-text.txt`(渲染文本)——均已核对完存于本机验证过程,未随本次提交入库(按惯例只入库结论,原始截图不进仓库)。
- 控制台:`console.json` 记录两条噪音,均与本单无关:① antd `Input.addonBefore` 弃用告警(已在 `test/adminAntdDeprecations.test.ts` 的 `ACCEPTED` 登记表接受,存量已知项);② `favicon.ico` 404(所有后台页在这套开发实例下的通用现象,与站点图标未配置有关,与本单改动无关)。**零新增报错**。
- 列宽/横滚/行高:本单改动是「异常明细」列表(`<ul><li>`)里新增一段行内 `<Text type="secondary">` 文案,**不是** `<AdminTable>` 的列,未改任何列宽/`scroll.x`/行高——已用截图核对该行未换行、未溢出、未压住右侧内容。**未改**。

## 读者

- **租户财务 / 运营**:这两条报警此前在单子真卡住时反而报不出来,现在能准确报警,尤其是「卡在待打款」——那是已经从玩家余额扣掉、还没打到链上的钱。
- **中心托管**:租户看到的是平台统一部署的这一份代码,本次修复随下次平台发布自动生效,运营不需要做任何配置动作。
- **自托管**:租户需要自己拉取并重新部署这次改动之后,资金监控页才会显示修好后的判断结果;部署之前仍是旧的(会漏报的)行为。

## 收尾

- `node scripts/withTestEnv.mjs -- node_modules/.bin/tsx scripts/adminLiveFixture.ts down --prefix t27bfx-` → 清理后残留全 0。
- 额外用一次性脚本直接查库确认:`tenantFound: false`、`usersLeft: 0`(手工插入的待打款单 / 充值单跟着租户下的「任何带 tenantId 列的表」扫描一起被清掉)。
- 开发实例已停(`pkill`),`.next` 已删除,临时验收脚本(`scripts/_t27b-live-*`)已删除、未提交,本机 Chrome 临时 profile 目录已删除。
