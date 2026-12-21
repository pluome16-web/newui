# 验收后续 · 新版玩家前端 /v2:PO 裁定与两张待派修单

> 配套 [`REVIEW-new-ui-v2-2026-12-21.md`](REVIEW-new-ui-v2-2026-12-21.md)(已冻结,不回改)。由验收会话起草,**没有改任何产品代码**。
> 给战役指挥官:裁定请登进 `plan.md` 台账,两张单请搬成 `task-X19-*.md`、`task-X20-*.md`。单号按 `110d1ad` 的 `plan.md` 顺延(X18 已被占),撞号就改。

## 1. PO 裁定(2026-12-21,PO 原话「按你建议来」)

| 事项 | 裁定 |
|---|---|
| N1 首页名字变小写 | 开单(X19)。不挡合并;**给真实玩家打开开关之前必须合入** |
| N2 清单外的 5 个旧文件(`configAudit.ts`、`homePage.ts`、`promoPlayer.ts`、`ConfigClient.tsx`、`config/page.tsx`) | **追认** |
| N3 重复与无引用素材 | 开清理单(X20),不急 |
| 申请制活动过期仍发钱(X17b) | **首次上生产之前必须合入**。项目从未部署过生产(PO 2026-12-21 说明),没有真实活动在发钱,不需要运营先手动处理 |

合并:PO 随后授权验收会话执行,PR #1 已合进 main(`4f9e304`,代码与 `110d1ad` 完全一致)。X17b 不在其中,需另开合并请求、单独验收。

## 2. 对报告的更正

报告把 5 组重复素材写成「新发现」,不准确:它们早已登记在 `scripts/v2-assets.mjs` 的 `KNOWN_DUPLICATES`,并有测试看着。真正的新发现只有「129 个无引用」。审计第 7 条「无重复内容」字面仍不满足,判定与结论档位不变。

报告第 7 节第 2 条、第 8 节最后一行,按「已有生产数据」写了查历史影响、请运营先结束到期活动。PO 说明**项目从未部署过生产**,现有旧数据可能是开发期的模拟数据,所以这两件事都不用做。判定不受影响:全部判定本来就是在测试库上做的。

## 3. X19 · /v2 首页与顶栏按玩家自己的写法显示名字(A 档)

**现象**:注册 `RvBig…`,`/v2` 首页(375)与顶栏(1440)显示 `rvbig…`;`/v2/me` 与旧站显示原样。
**原因**:`src/app/v2/layout.tsx` 的 `currentMember()` 返回 `user.username`(转小写后的登录名)。原样写法在 `displayName`。

- 改:取 `user.displayName || user.username`,与 `src/app/v2/me/page.tsx:83`、`src/app/(member)/layout.tsx:47` 同一写法。`HomeMobile.tsx:187` 与 `PcFrame.tsx:93` 都只拿它来显示,不用改。
- 不改:注册、登录、改名接口;`username` 的小写规则。
- 完成判据:
  1. 新测试在修之前是红的,修后变绿;`displayName` 为空时回落到 `username` 也要断言。
  2. 实机注册一个带大写的账号,375 首页、1440 顶栏、`/v2/me` 三处写法一致。
  3. `npm run typecheck`、`npm test`、`npm run docs:check` 都是 `EXIT=0`。

## 4. X20 · 清理 /v2 无引用素材(A 档,不急)

**现状**:`public/v2/assets` 228 个 6.1 MB,其中 129 个(3,794,965 字节)在 `src` 里没有引用,也没有按编号拼出来的文件名;两种宽度走查时浏览器一次都没请求过。5 组重复的 10 个文件全部在这 129 个里,删完重复也就没了。

- **不能只删文件**:`npm run v2:assets` 会从设计稿重新生成。要同时改 `scripts/v2-assets.mjs` 的 `EXCLUDE`,并清空 `KNOWN_DUPLICATES`。
- **会碰到的测试**(`test/v2Assets.test.ts`):「不少于 200 个」要按删后数量重定;代表性素材里的 `f89d8.svg` 在待删之列,要换一个在用的。其余 `v2*` 测试同步核对。
- **删之前先定**:后续批次还要不要用。`promo*`、`slot*`、`vlive*`、`vfish*`、`vsports*` 是设计稿演示图;其余可能属于还没做的页面。拿不准的留下并写明原因。删掉的可从 git 历史取回。
- **动手时重新算一遍清单**,不要照抄下表:先查文件名,再查不带扩展名的写法(`MePage.tsx` 就是这样引用的,只查前者会误删 31 个在用的)。
- 完成判据:375 与 1440 各页走一遍,素材请求 0 个 404;三条检查命令都是 `EXIT=0`。

<details><summary>129 个文件名(@110d1ad)</summary>

`0137e.svg` `079d4.svg` `08363.svg` `084ed.webp` `0946f.webp` `09556.webp` `11e47.webp` `12547.webp` `21490.webp` `23f1b.svg` `25c44.svg` `25eac.webp` `25ee0.webp` `26995.webp` `29f5e.webp` `32cfe.svg` `35d17.webp` `3972d.webp` `3c9e3.webp` `3d5eb.webp` `3de1a.svg` `44f41.webp` `45952.svg` `45b05.webp` `48448.webp` `520a1.svg` `535a3.svg` `543fe.webp` `566c2.webp` `59b12.svg` `5db7e.svg` `6404b.webp` `64898.svg` `65e1f.webp` `682b3.webp` `70c5a.webp` `70d09.svg` `7482f.svg` `75fd2.webp` `80910.svg` `80c18.webp` `82686.webp` `85c94.svg` `897d1.svg` `89a34.webp` `8ab59.svg` `8c3bf.svg` `8ca49.svg` `8cbaf.webp` `8d965.svg` `910b0.webp` `9209a.svg` `9457d.webp` `99374.webp` `9c6b6.webp` `a6e1f.webp` `b242c.webp` `b3f7f.webp` `b5fde.webp` `b8100.webp` `b9c8a.svg` `bb102.svg` `d2184.svg` `d50b7.svg` `d55fe.svg` `d8523.webp` `d8d93.webp` `d96d2.svg` `ddfaa.webp` `e112e.webp` `e40bf.webp` `e58e2.webp` `e7004.svg` `eb770.svg` `ec993.webp` `f2084.svg` `f2101.svg` `f284d.svg` `f3c92.webp` `f5572.svg` `f6d83.webp` `f89d8.svg` `fb015.webp` `fd838.webp` `promo0.webp` `promo1.webp` `promo2.webp` `promo3.webp` `promo4.webp` `slot10.webp` `slot11.webp` `slot12.webp` `slot13.webp` `slot15.webp` `slot16.webp` `slot17.webp` `slot18.webp` `slot19.webp` `slot20.webp` `slot21.webp` `slot22.webp` `slot23.webp` `slot24.webp` `slot25.webp` `slot26.webp` `slot27.webp` `slot28.webp` `slot29.webp` `slot30.webp` `slot31.webp` `slot32.webp` `slot33.webp` `slot34.webp` `slot35.webp` `slot36.webp` `slot37.webp` `slot38.webp` `slot39.webp` `slot8.webp` `vfish0.webp` `vfish1.webp` `vfish2.webp` `vfishdb0.webp` `vlive0.webp` `vlive1.webp` `vlive2.webp` `vlive3.webp` `vsports0.webp` `vsports1.webp`

</details>

## 5. 首次上生产之前

1. X17b(过期活动不再发钱)与 X19(首页名字)都已合入。
2. 生产用全新的库,不要把开发期的模拟数据带过去。旧数据里的返现、奖金记录可能是修复前的代码算出来的。
3. 不需要跑历史影响核查 SQL。只有将来决定沿用某个旧库时才需要,位置:`docs/campaigns/2026-12-19-new-ui-v2/verify/X17/prod-check.sql`,以及 `docs/prd/2026-12-19-cashback-double-deduct.md` §6.2 ①。
