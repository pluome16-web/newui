# T28 物证摘要 · 告警与提示文案去 markdown + 全仓守卫

> 原始输出都在同目录 `*.log`(被 `.gitignore` 挡在 git 外,只提交本摘要)。
> 起点 master `7b4198bd`;执行位置 worktree `affectionate-tesla-7c4f6d`;库只写 `betting_test`。

## 1. 开工前核实的三件事

| # | 问题 | 结论 | 链路 / 证据 |
|---|---|---|---|
| ⑤ | 玩家站内信页渲不渲染 markdown | **不渲染,是缺陷** | `src/app/(member)/notifications/NotificationsClient.tsx:146` 用 `<p className="whitespace-pre-wrap">{n.body}</p>` 原样输出;全仓 `src/` 无任何 markdown 渲染库。玩家 AI 客服知识库 `docs/knowledge-base-player.md` 里没有这句告知信,无需回写 |
| ⑥ | 游戏上架页提示是否原样显示 | **原样显示** | `src/app/admin/games/GamesClient.tsx:115/121/1973` 把 `vendorCurrency*Hint()` 直接交给 antd `Tooltip title` |
| ⑦ | 画像指标说明是否原样显示 | **原样显示** | `src/app/admin/user-profile/UserProfileConfig.tsx:407` 在「口径说明」抽屉里用 antd `<Text>` 输出 `METRIC_META[k].desc` |
| ⑧a | `promoSubscribers.ts:54` 报错能否走到页面 / 告警 | **走不到** | 抛出 → `promoDispatch.ts:122` 写进 `EventDispatch.lastError`;`src/app` 里没有任何页面读这一列,`cron-degraded` 的 `promo-dispatch` 判据只报失败条数、不带错误原文。仍改掉:全仓守卫只接受「消费方读 markdown」这一种豁免 |
| ⑧b | `secretBox.ts:55` 报错能否走到页面 | **能** | `CUSTODY_ENC_KEY` 缺失时 `decryptSecret`(v2 密文)→ `encKey()` 抛出这句 → `providerIntegration.ts:151-153` `resolveRow` 把 `messageOf(e)` 拼进 `readError` → `/platform/providers` 卡片「读取失败:…」(`ProvidersClient.tsx:321`)与供应商控制台「没有出站:…」(`providerConsole.ts:195`) |

补一条派单没问到、但查链路时发现的:②③ 的告警出站格式里 `slack` / `discord` 两种是会渲染 markdown 的(`opsAlertSpec.formatAlertBody`),`feishu` / `json` 不渲染,服务状况页也不渲染。去掉记号在四种格式下都读得通,反过来留着记号在两种格式下是字面星号 —— 所以结论不变。

## 2. 修前命中清单(守卫先在修前代码上跑)

扫描面 `src/**/*.ts(x)` 922 个文件。修前命中 **132 处**,分三类(逐条原文在 `prefix-scan2.log`,各类数字对那份日志 `grep -c` 得出,不是手数的):

| 类 | 处数 | 处理 |
|---|---|---|
| 喂给大模型的提示词 / 知识卡 / 重写要求(`llm/prompts/specDraft.ts` `profileSummary.ts`、`promoSpecDraft.ts`) | 82 | **登记豁免**(消费方读 markdown),6 条登记,每条写消费方文件 + 代码原文 |
| 首页静态稿脚本 `home.script.ts` 里的 `/* 注释 */` | 1 | **登记豁免**(generated,逐字节复刻,浏览器不显示)—— 见回报「停下来的问题」|
| 其余 | 49 | **全部去掉记号**,见下表 |

49 处逐文件(派单 §2 列的 ①~⑧ 全部在内,多出的逐条判了进不进页面):

| 文件 | 处 | 派单编号 | 进不进页面 / 告警 |
|---|---|---|---|
| `secretHealthSpec.ts` | 2 | ① | 进:平台服务状况页运行期提醒 + 密文看门狗告警 |
| `negativeBalanceSpec.ts` | 2 | ② | 进:负余额告警 |
| `unanchoredCredit.ts` | 1 | ③ | 进:无锚入账 critical 告警 |
| `risk.ts` | 3 | ④ | 进:租户运营「风控告警」站内信 |
| `agentReset.ts` | 1 | ⑤ | 进:玩家站内信 |
| `providerVendorSpec.ts` | 2 | ⑥ | 进:游戏上架页 Tooltip |
| `profileMetricDefs.ts` | 1 | ⑦ | 进:画像配置页「口径说明」抽屉 |
| `promoSubscribers.ts` | 1 | ⑧a | 不进(见 §1) |
| `secretBox.ts` | 1 | ⑧b | 进(见 §1) |
| `solvencySpec.ts` | 1 | ⑨ | T27 已核:只在「未核实」档,告警只在资不抵债时发 |
| `elitehubzHealth.ts` | 1 | ⑨ | T27 已核:只进日志 |
| `providerIntegrationSpec.ts` | 7 | 多出 | 4 处 `hint` 进 `/platform/providers` 表单字段提示(`ProvidersClient.tsx:364`);3 处 `OUTBOUND_CLASS.why` 由调度器 / `cronSpec` 读,未追到页面 |
| `deploymentConfig.ts` | 3 | 多出 | 进:`/admin/deployment-guide`「不配会怎样」列(antd `Text` 原样);同时生成 `docs/deployment-config.md`,已重生成(3 行) |
| `cryptogame/client.ts` | 1 | 多出 | 不进:`LAUNCH_DIAG` 只进服务端 `console.error`,玩家侧报错是另一句 |
| `elitehubz/betdata.ts` | 1 | 多出 | 翻页超限时抛出的错误原文;未逐层追到页面 |
| `eventTypes.ts` | 1 | 多出 | 事件注册表 `description`,只被注册表完整性测试读,未发现页面消费 |
| `crossTenantSweeps.ts` | 12 | 多出 | 不进:跨租户登记表理由,只被 `tenantScopeGuard` 测试读 |
| `docFacts.ts` | 8 | 多出 | 不进:文档事实登记表理由,只进守卫报错 |

修前守卫结果(`guard-prefix.log`):26 条里 11 红 —— 派单 ①~⑦ 与 ⑧ 两句所在的 9 个文件**各自一条点名红**,全仓那条列出 49 处 `文件:行 [声明名] 原句`;另 1 条红是扫描面下限(见 §5)。

## 3. 改了什么

- 49 处只删 `**` 与反引号,强调的那半句原文保留;反引号包的命令 / 标识符保留本身(`deploymentConfig` 那条 `` `v1:` `` 写成「v1 旧密文」)。
- ③④ 为了能喂输入真跑,把句子**原样搬进纯函数**:`unanchoredCreditSpec.unanchoredCreditAlertText` · `risk.bonusLeakNote` · `risk.voidedRoundCreditNote`,调用点改成调它们。判定、阈值、发送时机、收件人、消息结构都没动(`alerts-pre.log` 与 `alerts-post.log` 的告警出站正文逐字对照,只差记号)。
- 新增 `test/markdownLiteralScan.ts`(用 TypeScript 语法树取字面量)· `test/noMarkdownLiterals.test.ts`(全仓守卫 + 登记表自清洁)· `test/alertTextNoMarkdown.test.ts`(①~④ 真实产出 + 接线)。

## 4. 证伪(`falsify.md` 为摘要,`falsify.log` 为每条原始输出)

独立 worktree 里跑,每条各自备份、改完跑、恢复后逐字节比对。**20/20 按预期**,每条红都核了报错原文点名被拆的那一项:

| 方向 | 条 | 结果 |
|---|---|---|
| 基线(未改) | 2 | 绿 |
| 放回 `**` / 反引号(agentReset · providerVendorSpec · 非目标文件 crossTenantSweeps) | 3 | 红,点名 `文件:行` |
| 注释里写 markdown(行注释 + 文档注释) | 1 | 绿 |
| 登记自清洁:文件不存在 / 那一处已无 markdown / 消费方原文找不到 / 原文只剩在注释里 | 4 | 红,点名那条登记 |
| 扫描面去掉 `src/lib` | 1 | 红,「src/lib/ 只有 0 个文件」 |
| ①~④ 放回 markdown | 4 | 红,点名那个函数的产出 |
| ①~④ 删掉关键半句 | 4 | 红,「没说出『…』」 |
| 接线:`raiseBonusLeakFlag` 不用文案函数 | 1 | 红 |

## 5. 三绿

| 项 | 基线(master) | 本单 |
|---|---|---|
| `npx tsc --noEmit` | EXIT=0 | EXIT=0 |
| `npm test` | 5352 / 5352 | **5388 / 5388**(+36 = 本单两份测试) |
| `npm run docs:check` | — | EXIT=0 |

扫描面下限是我拍的数,第一次跑就在两处定高了(`src/integrations` 实有 15、`src/app/api` 实有 196),改成 12 / 180。这两次红都是「下限不对」,不是扫描面塌了 —— 证伪第 11 条确认了下限在真塌时会红。

## 6. 实机

**做法**:`betting_test` 上自建租户 `t28md-mu02r7l3`(一条造出来的坏密文 + 6 个玩家 + 租户超管 + 平台超管,会话程序化签发、不涉及密码);
**修前代码(master worktree)与修后代码各跑一遍真实函数**(`raiseBonusLeakFlag` ×2 · `raiseVoidedRoundCreditFlag` · `executeAgentReset` · `raiseNegativeBalanceFlag` · `noteUnanchoredCredit`),
于是同一个库里同时有修前写的与修后写的站内信;两个 `next dev` 同时起(修前 :3129 / 修后 :3128),本机无头 Chrome 走 CDP 逐页量。
原始数据:`cdp-main.log` · `cdp-services-secret.log` · `cdp-user-profile-drawer.log` · `cdp-remeasure-1350.log` · `compare.log`。

| 落点 | 宽度 | 修前 | 修后 | 布局(修前 = 修后?) |
|---|---|---|---|---|
| ① 平台服务状况页 · 密文提醒(折叠,点开量) | 1350 / 1920 | 2 个 `**` + 2 个反引号 | 0 / 0,「这些值已经废了…」与命令都在 | ✅ 标题行 40 · 正文 65 · 提醒框收起 216 / 展开 281;页上 4 张表列宽 / 横滚 / 行高逐项相同 |
| ② 负余额告警出站正文(拦截 fetch 捕获,飞书格式) | — | 2 处 `**` | 0,两处关键半句都在 | —(`alerts-pre.log` / `alerts-post.log`) |
| ③ 无锚入账告警出站正文 | — | 1 处 `**` | 0,「钱已照常入账」在 | — |
| ④ 后台站内信(风控告警 3 条) | 1350 / 1920 | 修前代码写的 3 条共 6 个 `**` | 修后代码写的 3 条 0 个 | ✅ 同一页里修前条与修后条逐条高宽相同(1350 均 41×1037;1920 为 20 / 20 / 41 ×1607),两个实例量出一致 |
| ⑤ 玩家站内信(客服协助重置告知信) | 375 / 1440 | 2 个 `**` | 0 | ✅ 卡片 375 下 228×317、1440 下 137×1064,修前修后相同;页面不能左右拖 |
| ⑥ 游戏上架页 | 1350 / 1920 | — | — | ✅ 11 列列宽、横滚(1350:1448/1037;1920:1607/1607)、12 行 142 逐项相同。**提示文字本身没看到**,见下 |
| ⑦ 画像配置页「口径说明」抽屉 · 市场分层 | 1350 / 1920 | 2 个 `**` | 0,「按玩家注册地所在国家给分」在 | ✅ 那一条 82×405、抽屉内容高 1139,相同 |

- **控制台**:四份量尺脚本共 36 次访问,抓到 8 条,**8 条全是** `favicon.ico` 404(每份脚本开一个全新浏览器配置,第一次访问各报一次,修前修后各半、一模一样),非 favicon 的 0 条 —— 数字由脚本对四份原始数据计数得出;两个 dev 服务端日志里没有 error / warn 行。
- **⑥ 为什么没看到提示文字**:币种标签只在「受厂牌币种闸管的来源」上出现,前提是 EliteHubz 接入配了结算币种。只读查 `betting_test`:EliteHubz 目录游戏 2359 款,但接入**没配币种**、厂牌表 0 行 → 闸不生效、标签不渲染。要看到它得改多个会话共用的接入配置,按规矩不动。这一处由全仓守卫(`providerVendorSpec.ts` 零命中)兜底,未实机。
- **第一次量时两处没等到数据**(修后 1350 的站内信列表与游戏页行,dev 首次编译接口慢),等待加长后补量,见 `cdp-remeasure-1350.log`。
- **夹具清理**:`fixture-cleanup.log`,按租户 id 精确删 11 类行,回数残留全 0。setup / run 两段都带异常出口(失败即清)。坏密文在库里存在的约 40 分钟内,别的会话若打开 `betting_test` 的服务状况页会多看到一条「有 1 条加密配置读不出来(t28md-…)」。

截图(裁到那一块,均 < 30 KiB):`pre|post-services-secret-1350.jpg` · `pre|post-user-profile-geoTier-1350.jpg`。
