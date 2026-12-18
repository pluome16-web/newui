# T06 · 实机记录(2026-09-13)

- 实例:本分支 worktree 上 `next dev -p 3017`(`NEXT_DIST_DIR=.next-dev`),库换成 `betting_test`,`PLATFORM_ADMIN_HOST` 置空;
  起服务后核过监听 3017 的进程 cwd 是本 worktree。
- 夹具:用**真的** `DEGRADED_OF` 算出三条降级文案写进 `SystemState`(`cron:lottery-tick` 结算中滞留 · `cron:promo-sweep-settle` 没配预算 ·
  `cron:elitehubz-catalog-sync` 分类标识为空 —— 最后这条就是去掉反引号的那一句),再签一个平台超管会话(程序化,不涉及密码)。
- 页面:`/platform/services`,视口 1350×900。

## 看到的

| 看什么 | 结果 |
|---|---|
| 三条降级行的说明列 | `跑完了但没干成:【平台处理】1 条规则没配预算 → 停发中(上一次在 3 分钟前)`;另两条同样以「【平台处理】」开头 |
| 整页文字里的 `**` | 0 |
| 整页文字里的反引号 | 0(那一句显示为 `先手工跑一次 npx tsx scripts/category-key-backfill.ts 看它报什么`) |
| 控制台 error / warning(dev 构建) | 0 条(只有 React DevTools 提示与 Fast Refresh 日志) |
| 状态列 | 三行都是「没干成」橙色标签,未变 |

内置浏览器面板把 1350 视口裁在约 800px 宽,「说明」列在截图可视区之外;说明列文字取自 DOM(`tr.innerText`)。

## 未改页面,不适用

本单没有改服务状况页的组件、列定义、取数:**列宽 / `scroll.x` / 行高**不适用。
文案开头多了 6 个字的「【平台处理】」,说明列本来就是 `ellipsis` + 悬停看全,不影响行高。

## 收尾

- 夹具清理:`残留算子 0 · 仍是夹具写的行 0 · 恢复了 2 行原值`(`cron:elitehubz-catalog-sync` 原本没有行,已删)。
- 停掉 3017;`next dev` 往 `tsconfig.json` 加的 `.next-dev/types/**/*.ts` 已用开工前的字节备份还原(`cmp` 一致);删掉 `.next-dev`。
