# T7b 第①段 · 实机验收(资金托管页 · TronScan key)

> 载体:`node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3187`(指向 `betting_test`)
> + `scripts/adminLiveFixture.ts`(一次性租户 + 超管操作员 + 程序化会话,cookie 注入)+
> 内置浏览器面板。验收完已 `down` 清理夹具、停服务、`rm -rf .next` 恢复。

## 验的什么

1. **未配置态**:两行事实(TRON、NILE 各一份)初始显示"第三方 key:共用平台"
   (租户没配、走平台 env)、"最近一轮实际数据来源:还没跑过"。
2. **保存流程**:在"TronScan API Key"输入框填入测试值(纯前端交互用的假值,与真实
   `.env` 里的 key 无关)、点保存 → 请求成功 → 输入框清空(写只不读,不回显原文)→
   标签变成"已配置" → 两行事实同步更新为"第三方 key:本租户"。
3. **三个宽度**(1350 / 1440 / 1920px):RPC 节点表单、两行事实文案、TronGrid/TronScan
   两个 key 输入框在三个宽度下都不折行、不溢出,按钮与输入框对齐正常。

## 结果

- 三个宽度截图均正常,`资金托管` 页原有其余内容(充值最小额、xpub、地址回捞校验等)
  布局未受影响。
- 控制台只有一条**与本次改动无关**的既有 antd 弃用告警(`InputNumber addonAfter is
  deprecated`,`Space.Compact` 迁移提醒,页面上其它数值输入框早就有,不是这次引入的),
  没有新增报错。
- 保存后 `TronScan API Key` 一栏正确显示"已配置",两处"第三方 key:xxx"事实行从
  "共用平台"正确切换成"本租户"——证明前端状态与后端 `custodyView()` 返回的
  `tronScanApiKeyOrigin` 真的接上了,不是静态文案。

## 清理

- `node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts down --prefix t7blv1-`
  已执行,回查各表残留为 0。
- 夹具 token 文件(scratchpad 内,从未落进仓库)已删除。
- dev 实例已停止,`.next` 已 `rm -rf` 恢复到验收前状态。

---

# T7b 第②段 · 实机验收(资金托管页 · Etherscan key + EVM 三行)

> 载体:`PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3188`(指向 `betting_test`)
> + `scripts/adminLiveFixture.ts`(一次性租户前缀 `t7b2lv-` + 超管操作员 + 程序化会话,cookie 注入)+ 内置浏览器面板。
> 为演示「最近一轮实际数据源」三态,另给**该夹具租户**写了两行取数结论(以太坊 = 第三方、Arbitrum = 同源)
> 与一行 `ARBITRUM:THIRD_PARTY` 失败来源健康;随夹具 `down` 一并清掉。

## 验的什么 · 结果

1. **保存**:Etherscan 输入框填纯前端假值 → 保存 → 输入框清空、DOM 里查不到这个值 →
   标签变「· 已配置」→ Ethereum / Arbitrum One / Arb Sepolia 三行「第三方 key:本租户」,
   TRON / Nile 两行仍「共用平台」(key 来源按链族取,不串)。
2. **三态**:以太坊行「最近一轮实际数据源:第三方」;Arbitrum 行「同源(第三方失败,地址 0x94eB…(HTTP 500) 未翻完)」;
   其余「还没跑过」。
3. **清除**:输入框留空点保存 → 提示「已保存 Etherscan API Key」→「· 已配置」消失、三行 EVM 回到「共用平台」。
   审计两行:`custody.setEtherscanApiKey` `{set:true}` → `{set:false}`;假值在该租户审计表与租户配置里出现 **0** 次。
4. **量测**(`window.__measure`,改后):

   | 视口 | scrollX | scrollWidth / clientWidth | EVM 行(宽×高) | Etherscan 块 | 输入框 | 按钮 | 溢出元素 |
   |---|---|---|---|---|---|---|---|
   | 1350 | 0 | 1340 / 1340 | 1042×101 | 1042×56 | 944×20 | 58×32 | 0 |
   | 1440 | 0 | 1430 / 1430 | 1132×101 | 1132×56 | 1034×20 | 58×32 | 0 |
   | 1920 | 0 | 1910 / 1910 | 1612×101 | 1612×56 | 1514×20 | 58×32 | 0 |

   五行节点表单行高 1350 宽下全是 101(EVM 三行与已有的 TRON 两行同形;Arbitrum 带长失败原因那行也是 101,不折行)。
5. **改前对照**(1350,DOM 删除 Etherscan 块模拟改前):Etherscan 块与 TronScan 块同父、同高 56;
   页面 scrollHeight 2340 → 2271(新块占 56 + 间距 13),scrollWidth / clientWidth 都保持 1340,无横向变化。
6. **控制台**:只有 3 条既有 antd 弃用告警(`InputNumber addonAfter is deprecated`,最小充值金额那个数值框,不是本次引入),无新增报错。

## 注意到但没改的

- 置空保存的提示也是「已保存 …」,没说「已清除」——与 TronScan / TronGrid 两栏同一写法,保持一致,不在本段改。

## 清理

见回报「收尾」:夹具 `down --prefix t7b2lv-` 后回查 0、token 文件删除、3188 服务停止、`.next` 删除、视口恢复。
