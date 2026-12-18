# EliteHubz 接入 · 交接文档(给下一位接手的同事)

> 2026-08-18 交接。**先读这一页,再按第四节的顺序读其余文档。**
> 代码已合入 master(合并提交 `102630a`,发布 `6d93a39`);
> 分支 `claude/game-provider-doc-import-299d6c` 也在远端,保留了完整批次历史。

## 一、现在处于什么状态(一句话)

**我方侧"演示可玩"全部就绪并验证过;唯一断点在对方 —— `/start` 接口对任何合法请求返回
HTTP 500 空响应,排查报告已发对方,等他们修。** 对方修好当天即可联调。

## 二、已完成(能力清单,均有测试或实机验证)

| 块 | 状态 |
|---|---|
| 签名协议 | 实测命中对方文档样例 + staging 真调 200;算法固化为回归用例(`test/elitehubz.test.ts` 顶部向量) |
| 游戏目录 | 2342 款/13 厂商真拉入库;每日同步任务 `elitehubz-catalog-sync`(失败/未知类型会黄灯) |
| 封面 | 98.8% 镜像进自托管图库(余 29 张对方源头缺图);共享拉图层已带 UA(JDB CDN 无 UA 一律 403) |
| 批量上架 | 后台「游戏上架」按筛选整批操作;与列表同一份筛选判定 |
| 玩家浏览 | 厂商分厅 · 桌游/捕鱼/加密指数一级分类 · 厅内厂商×分类交叉胶囊 |
| 无缝钱包 | 五动词(auth/balance/deduct/win/complete)+ 验签/IP 白名单/留痕;函数级 E2E 10 项全过 |
| 未实现动词 | refund(Adjust/Unsettle/Reopen)/promowin/wallet/reopenround/refreshtoken/批量 —— **逐个 906 拒绝 + 告警,不静默**;上生产前必补(PRD §2 非目标表) |

## 三、你接手后的跑道(按顺序)

**A. 激活演示环境(不依赖对方,现在就能做):**
1. `fly secrets set` 配七个 `ELITEHUBZ_*`(值见开户文件
   `~/Documents/project/baowang/游戏对接/IG-ELITEHUBZ-GMOPUS-EH479-测试环境/`;
   含义见 `.env.example` 注释;staging 币种 `MYR`)
2. 目录同步跑一次(每日任务,或临时脚本触发)→ 2342 款 + 封面入库
3. 租户后台「游戏上架」→ 批量上架 → 玩家可见
4. `fly machine egress-ip allocate` 分配固定出站 IP → 报给对方加 API 白名单
   (当前白名单里只有开发者家宽 `112.1.60.81`,动态 IP,会变)

**B. 等对方(已催,有排查报告):**
- `/start` 500:报告 `docs/prd/notes/2026-08-18-elitehubz-start-500-report.md`(参数逐字段自查、
  13 厂商遍历全 500、907/905/500 三层分界证明异常在对方校验之后);
  头号嫌疑 = **Callback URL 未登记**(已提供 `http://137.66.5.186/api/integrations/elitehubz/wallet`,
  注意**必须带完整路径** —— 对方在配置的地址后直接拼 `/auth` 等动词)
- 32 条确认清单:`docs/prd/correspondence/2026-08-17-elitehubz-questions-zh.md`(资金语义类第 7/9/12–14 条
  联调前必须有书面答复);第 1 条(生产 USD 厂商覆盖)**决定这家的商业价值**
- QAT 检查清单(过 QAT 才给生产账号;生产才开 USD)

**C. 对方修好 `/start` 之后:**
1. 复测(现成脚本:scratchpad 的 `probe-start.py`,或按 500 报告里的报文手发)
2. 玩家真机走通:启动 → 对方回调 `/auth` → 下注/派彩(回调端点已在演示站待命)
3. 联调确认「重复回调返回形态」后,把 `ELITEHUBZ_DUP_RETURNS_502` 开关收敛成一支、删另一支
4. 把函数级 E2E 收编进回归聚合器(`test/regressionCoverage.test.ts` 会逼着做)

## 四、文档地图(按读的顺序)

1. `docs/CHANGELOG.md` 顶部七条 EliteHubz 条目 —— 每批做了什么、接受了什么风险
2. `docs/prd/2026-08-17-elitehubz-integration.md` —— PRD(范围/改动点/影响面/验收)
3. `docs/prd/notes/2026-08-17-elitehubz-internal-notes.md` —— 内部判断:保守假设(幂等键超集
   **落库后不回改**)、被验证按住的维度(QAT 用 MYR 而生产 USD、厂商集合可能被换)
4. `docs/prd/correspondence/2026-08-17-elitehubz-questions-zh.md` —— 发对方的 32 条(附录 A 是已自答部分)
5. `docs/flows.md`「三方游戏(EliteHubz)」节 —— 钱包五动词的账本副作用与口径
6. 对方原始文档:`~/Downloads/EliteHubz - Merchant Integration Document v1.19.4.docx.md`
   (内容实为 v1.20;**文档与实际的已知不符**见清单第 24 条:`AddedTimestamp` 有名无实、
   `Tags` 有实无名)

## 五、坑与纪律(前人踩过的,别再踩)

- **对方全套按 IP 白名单管**(BO/API 分开配);错误码 907 的 Message 恒为空,
  签名错/站点错/时戳过期同码 —— 排障先查这三样
- **出站请求必带常规 User-Agent**(API 走 Cloudflare、JDB 图片 CDN,无 UA 一律 403/1010,
  且对方日志里什么都没有);守卫钉着
- **验签必须在原文上、zod 之前**(对方报文含参数表没有的字段如 `IsTest`,剥键必败);
  对方验签则相反 —— 只认文档字段,**请求 body 里多一个字段都会 907**
- 币种是配置项(staging `MYR` = 生产 `USD` 同一套代码),适配器目录禁写死币种(守卫钉着)
- 幂等键 `{厂商}:{局号}:{交易号}:{类型}` 是保守超集,**对方答复"全局唯一"也不回改**
- 开发者家宽访问对方域名走 Surge 直连模块(`~/Downloads/elitehubz-direct.sgmodule`),
  家宽 IP 变更要重报对方白名单

## 六、账号与凭据(都不在仓库里)

| 项 | 在哪 |
|---|---|
| 对方 staging 凭据(SiteCode/API Key/BO 账号) | 开户文件(见 §三 A1)+ 开发机 worktree `.env` |
| 演示站测试玩家 | `ehdemo / Demo1234!`(租户 test1,本地 dev 库;演示站 Neon 库需自建) |
| 对方对接人 | Telegram「Raven (对接号)」+ 公告频道 t.me/ELITEHUBANNOUNCEMENT |
