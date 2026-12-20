# T08a · 手机首页「近期获奖」空态竖排修复 · 实机证据

> 开发实例 `next dev -p 3640`(经 `scripts/withTestEnv.mjs`,库 `betting_test`)。夹具 `scripts/adminLiveFixture.ts up --prefix t8ae- / t8aw-`
> 两家租户:`t8ae-` 无获奖数据(空态),`t8aw-` 3 条大奖局(有数据);补种(域名 `t8ae.localhost` / `t8aw.localhost`、`playerUiV2` 开关、
> 一个玩家 + 程序化会话)用本地不入库脚本。跑完 `down` + 按租户 id `check` 全 0。原始日志是同目录 `.log`(被忽略,不入库)。

## 读数(`fontSize` × `zoom` = 实际像素)

| 场景 | 读数 | 来源 |
|---|---|---|
| 修前 375 访客 空态 | `{"cls":"f48","parent":"f44","fontSize":"16px","zoom":0.5,"rendered":8,"box":[14,217,8,66]}` | measure-pre.log |
| 修前 375 已登录 空态 | `parent f44 · 16px × 0.5 = 8 · box [14,237,8,66]` | measure-pre.log |
| 修前 375 有数据(量具对照) | 游戏名 `parent f46 · 28px × 0.5 = 14`;玩家 / 金额 `24px × 0.5 = 12` | measure-pre.log |
| 修后 375 访客 空态 | `{"cls":"f48","parent":"f43 horizontal awards","fontSize":"28px","zoom":0.5,"rendered":14,"box":[14,217,347,119]}` | measure-post.log |
| 修后 375 已登录 空态 | `parent awards · 28px × 0.5 = 14 · box [14,237,347,119]`(与轨道同宽 347、同高 119) | measure-post.log |
| 修后 375 有数据 访客 / 已登录 | 游戏名 14、玩家 / 金额 12,与修前一致 | measure-post-awards.log |
| 修后 1440 空态 `.pc-win` | `fontSize 14px · zoom 1 = 14 · box [296,812,1120,81]`,单行 | measure-post.log |

## 图

- `pair-375-empty-before-after.png`:左 = T08 原图 `verify/T08/pair-375-home.png`(修前);右两列 = 修后 访客 / 已登录。
- `pair-375-empty-same-fixture.png`:同一夹具上修前 访客 / 已登录(8px 竖排复现)与修后 访客 / 已登录。
- `awards-375-with-data.png`:有获奖数据时 修前访客 / 修后访客 / 修后已登录,卡片未变。修前那列金额 `$0.00` 是补种时局金额太小,之后把局金额 ×10000 再截修后两列,与修复无关。
- `wide-1440-empty.png`:1440 宽屏 `.pc-win` 空态,14px 单行,未改。
