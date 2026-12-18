# T14 账本四类明细进差错台 · 实机验收

> 原始截图/日志留在会话里,不进版本库。本文件是可提交的实机验收记录。

## 环境

- 实例:本机 `next dev -p 3101`,库指向 `betting_test`(经 `scripts/withTestEnv.mjs` 注入,
  同时清空 `PLATFORM_ADMIN_HOST` 以便 `localhost:3101` 能走平台后台;主树 `.env` 用
  `git rev-parse --git-common-dir` 定位,值不落盘不打印)。
- 会话:`scripts/adminLiveFixture.ts` 程序化建两套一次性夹具,不走登录接口:
  - `t14lv` 前缀:租户 + 一个持 `recon.manage` 权限的租户操作员,用于看差错台。
  - `t14pl` 前缀:一个平台操作员(`tenantId=null`,`isPlatform`),用于看
    `platform/provider-settlement`(该页是平台↔游戏方视图,租户操作员进不去)。
- 数据:给 `t14lv` 租户造一个玩家 + 一个账户,裸 SQL 把账户余额 `+88800`(分)造出「缓存余额
  与分录求和不符」,跑一轮 `openLedgerAuditExceptions({ tenantId })` 真实建单(不是摆数据,
  是走生产同一条建单函数)。
- 验收完两套夹具均用 `adminLiveFixture.ts down` 删除,回查 `{operators, roles, sessions,
  tenants, rateWindows, notificationReads}` 六项全 0,dev server 已停、`.next` 已清。

## 差错台:D15 严重单可读(1440px)

- 路径:`/admin/reconciliation/exceptions`,「待认领」列表能看到一条
  `D15 · 缓存余额与分录求和不符 · 严重` 的单子。
- 点「查看」展开抽屉:「差额」显示 `$888.00`(88800 分,折算正确);「我方(oursSnapshot)」
  表格逐字段列出 `type=USER / currency=USD / accountId=... / balanceMinor=88800 /
  postingsSumMinor=0`;「关联对象·账户」栏带该账户 id 链接;时间线显示「建单」事件。
  证明明细查询把账户 id / 差额这类可核对的事实真的写进了单子,不是只有一句文案。
- 控制台:该页从登录到打开抽屉全程 **零报错**(单独开了一个干净标签页复核,排除了另一个
  标签页早前未登录状态遗留的 401/连接噪音)。

## 游戏方结算页:头部说明 + 四张表列宽/scroll.x(1350 / 1440 / 1920px)

- 头部说明可见(`get_page_text` 摘取原文):「平台与游戏方之间的商务结算核对(平台付给
  游戏方的成本分摊),以及玩家的钱卡在对方那儿、迟迟没有下文的那些局。向租户收取的计费
  分成是另一笔账,目前留位未上线。」—— 覆盖任务卡要求的两层意思(这页是谁跟谁核对成本、
  另一笔账还没上线)。
- 用 `.ant-table-wrapper` 逐个量 `scrollWidth` / `clientWidth` 判断是否出现横向滚动条
  (而不是肉眼看有没有错位),三个宽度点各测一遍:

  | 宽度 | CryptoGame `monthlyCols` | CryptoGame `dailyCols` | AllocPanel `cols`(展开月份后) | EliteHubz `dailyCols` |
  |---|---|---|---|---|
  | 1350px | scroll 1768/1058,横向滚动 ✓ | scroll 1438/1058,横向滚动 ✓ | (未展开,该宽度未测) | (未切换,该宽度未测) |
  | 1440px | scroll 1768/1148,横向滚动 ✓ | scroll 1438/1148,横向滚动 ✓ | scroll 1092/1092,**不**横向滚动(自然放得下)✓ | scroll 1368/1148,横向滚动 ✓ |
  | 1920px | scroll 1768/1628,横向滚动 ✓ | scroll 1628/1628,**不**横向滚动(容器变宽后正好放下)✓ | scroll 1572/1572,不横向滚动 ✓ | (未切换,该宽度未测) |

  三个宽度下都没有出现「列错位 / 表格比容器窄却还留白 / 表格比容器宽却不出滚动条」这几种
  典型问题——`scroll.x = sumColumnWidths(...)` 与实际渲染宽度**恰好相等或表格更宽**,
  容器变宽时滚动条按预期消失,没有出现表格「假瘦」（比容器窄却不撑满、露出空白）的形状。
  行高抽样:CryptoGame `monthlyCols` 43px(3 条真实月份数据);EliteHubz `dailyCols`
  40.6px(3 天真实逐日数据);两个空状态表格(dailyCols 无拉取记录 / 尚未展开月份前)
  行高 215px 属 antd 空态占位,非本卡改动范围。
- 控制台:整段操作(切 CryptoGame/EliteHubz 标签、展开月份、三次改视口)全程 **零报错**。

## 部署形态各一句话

- **中心托管(Fly)**:推 master 后 Gitea Actions 先对齐数据库再发代码,运维不用登录服务器、
  不用为这次改动做任何手工操作——`ledgerAuditExceptions.ts` 挂在既有 `ledger-audit`
  定时任务里随进程一起起停,新表字段一个没加(`本卡不改表结构`)。
- **自托管/租户自部署**:同样是随 `scheduler.ts` 的 `ledger-audit` 任务自动生效,无需额外
  开关或迁移步骤;若某租户量级很大导致明细查询变慢,每轮每类每租户的建单上限(默认 500)
  会先兜底,不会把该租户的定时任务拖死。
