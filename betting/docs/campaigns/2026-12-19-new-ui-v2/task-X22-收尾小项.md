# X22 · 收尾小项(B 档 · T1)

> 战役收口前攒下的五条小尾巴,一单清完。派单依据 D-742(PO 授权按推荐做到收尾)、D-745。派单模式:自动(协议 §8)。

## 1. 背景

各单核验时记下、当时不改的小项。都不碰钱、不改判定;其中只有第 1 条改行为(审计记录里的文字)。

## 2. 范围 + 明确不做

**做:**
1. **活动改动记录里的起止日显示成日期**:`src/lib/promoBlocks.ts` `diffGraphs`(约 :1700–1733)现在写「改了「结束时间」:2026-12-31T16:00:00.000Z → …」。改成按租户时区的日期,只经 `windowDays`(X21 的同一个函数,不另写切日);参数 `tzOffsetMin` 必填,调用方 `src/app/api/admin/promo-rules/[id]/route.ts` `blockChanges` 传本租户时区(从已有会话 / 租户取,不信传参)。是否「改了」仍按原始时刻比;两个时刻不同但落在同一天时(旧草稿 23:59:59.999 → 次日 00:00),不许输出「12-31 → 12-31」这种看不出改了什么的话,补一句说明。时刻解析不出 → 原样显示。
2. **注释归位**:`src/lib/promoSpecDraft.ts` 里 `buildSpecKnowledgeCard` 的说明注释被 `cardExampleSpec` 隔开,落到了后者头上。挪回去,不改代码。
3. **过期说法**:`src/lib/playerUiV2Config.ts:15` 与 `src/app/admin/settings/SettingsForm.tsx:429` 的「唯一读取方是 `/v2` 的路由布局」不再成立(实际经 `src/app/v2/gate.ts`,每个 layout / page 都调;后台设置页也读)。grep 出全部读取方后改成事实。
4. **`closing-diff-P1.md` 第 9 行**(及同文件里引用它的句子):与 X12 合入后的代码逐句核,过期的句子按「勘误留痕」改;核完没有过期的就在回报写明,不硬改。
5. **补一次实机**:X16 留下「签到后点刷新,「我的」两列拿到新数」只有单测。实机走一遍 `/v2/me`:记下两列数 → 夹具玩家签到(走真实接口)→ 点页面上的刷新 → 两列变成新数,与库里逐分对上。**发现不对就停下来报,不在本单修。**

**不做 / 遇到即停:**
- 不改任何发钱判定、不改 schema、不加开关。
- 不改 `V2Member.username` 字段名、不给单词命名的素材加守卫(指挥官定:只是命名 / 防护面,现在没有出错的实例,不值得动)。

## 3. 交付物

代码与注释改动 · 单测 · `verify/X22/summary.md`(逐条勾选、证伪、实机读数与截图)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| `docs/CHANGELOG.md` | ✅ | 一条(含合入清单六条) |
| 新增 / 改后台页面 → 实机 | ✅ | 见 §4 |
| `docs/flows.md` / `modules.md` / `data-model.md` | ❌ | 无流程、文件落点、schema 改动 |
| `docs/knowledge-base-player.md` | ❌ | 玩家口径没变 |

## 4. 完成判据

**档位 B(lib + 接口两层,不碰资金)· T1**。**基线 `# tests` = 9942**,已知红 15 条(全是 `# TODO PO 2026-09-24`),`npm test` 退出码 0;收尾 `not ok` 去编号与已知同一集合。

先证明测量工具是对的,两个方向都要断:新断言在改代码前先跑一次应红(输出原始时刻串),改后转绿;「没改起止」的反方向用例改前改后都不产生改动记录。第 5 条实机先确认签到前两列与库一致,再签到看它变。

- 单测:`diffGraphs` 在 +480、0、−300 三种偏移下输出运营所选日期;同一天不同时刻那一档;坏时刻原样显示。
- 证伪(字节级备份 → 拆 → 跑 → 恢复 → `cmp`,恢复命令里不许出现 `git`,报错要点名):F1 切日改回原始串 → 红;F2 接口那处偏移写死 0 → 接线断言红。
- 实机(`betting_test`,端口 **3910–3919**,`scripts/adminLiveFixture.ts` 自建夹具租户):
  - 后台:积木台改一次结束日保存,到显示活动改动记录的页面(审计日志)看那一行是日期;1440 截图,核对**列宽**够、**scroll.x** 生效不竖排、**行高**不被长文案撑乱。
  - 玩家 `/v2/me`:第 5 条签到前后,**375px 与桌面 1440px 各一份**截图。
  - 页面报错为空;夹具跑完删(含 `AnalyticsEvent` / `BonusGrant` 等无外键表),回查残留 0。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,日志末行 `EXIT=`。

## 5. 文件触碰面

- 写:`src/lib/{promoBlocks.ts,promoSpecDraft.ts(只挪注释),playerUiV2Config.ts(只改注释)}` · `src/app/api/admin/promo-rules/[id]/route.ts` · `src/app/admin/settings/SettingsForm.tsx`(只改注释)· `test/promoBlocks.test.ts` 及必要的接线测试 · `docs/CHANGELOG.md` · `docs/campaigns/2026-12-19-new-ui-v2/{closing-diff-P1.md,verify/X22/}`
- 只读:全仓
- **不碰**:发放 / 账本 / 判定各文件 · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:X21 独立验收(另一台机器,不冲突)。

## 6. 规矩摘要

- 数据库:只用 `betting_test`;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值;不跑 `prisma db push` / `generate` / `npm run build`。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):读 diff · 复证一份证伪 · 合并树全量重跑 · 看截图。不另开独立验收(不碰资金,D-742 口径)。
