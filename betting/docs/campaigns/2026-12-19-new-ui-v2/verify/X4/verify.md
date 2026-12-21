# X4 · 验证摘要(原始输出在同目录 `*.log`,已被 git 忽略,不入库)

基于派单提交 `3f30371`。实例:`NEXT_DIST_DIR=.next-x4 node scripts/withTestEnv.mjs -- npx next dev -p 3710`(betting_test;跑完已停、`.next-x4` 已删、`tsconfig.json` 用字节级备份恢复并 `cmp` 通过)。

## E2E `scripts/e2e-admin-bonus-list-placeholder.ts`

| 场次 | 末行 | 结果 | 日志 |
|---|---|---|---|
| 修前(路由临时还原为 `3f30371` 版本,字节级备份 → 跑 → 恢复 → `cmp`) | `EXIT=1` | 红 3 条:① 下钻占位行在列表、② 独立页占位行在列表(文案「占位行出现在逐笔记录里」)、④′ 按规则名搜出占位行;①′ ②′ ③a–d ④ ⑤a–c 真值表两条全绿 | `e2e-prefix.log` |
| 修后第 1 遍 | `EXIT=0` | 全部通过,回查残留 0 | `e2e-fixed-run1.log` |
| 修后第 2 遍 | `EXIT=0` | 全部通过,回查残留 0 | `e2e-fixed-run2.log` |
| F1 只从总数拿掉片段 | `EXIT=1` | 红 ①′ ②′(总数 ≠ 列表条数)+ ④′(总数 1 · 命中 0) | `F1-falsify.log` |
| F2 Prisma 片段漏「ruleId 为空」 | `EXIT=1` | 红 ③c(旧时代那行)+ ④ + 真值表(`cashback × ruleId=null` 分叉) | `F2-falsify.log` |
| F3 Prisma 片段漏「sourceType 为空」 | `EXIT=1` | 红 ③b(sourceType 为空的锁定奖金)+ ③d + 真值表(`null × ruleId=非空` 分叉) | `F3-falsify.log` |

## 实机(两页修前修后,同一份夹具数据:`adminLiveFixture` 前缀 `xfourlive-` + 同形种数)

截图:`before-standalone.png` / `after-standalone.png`(独立「奖金发放记录」页)· `before-drawer.png` / `after-drawer.png`(「X4 亏损返现 · 现金 7%」的数据抽屉)。量值来自 CDP `getBoundingClientRect`(`shots-before.log` / `shots-after.log`):

- **列宽与表头**:独立页 163/204/112/194/112/102/153/92 px,抽屉 160/200/110/190/110/100/150/90 px;表头高 45 px、每列 1 行(不折行,中文不竖排);修前修后相同。
- **scroll.x**:两处 `table` 宽 `1110px` = `sumColumnWidths`(160+200+110+190+110+100+150+90);900 px 窄窗下独立页 `scrollWidth 1110 / clientWidth 762`、抽屉 `1110 / 681`,`overflow-x: auto`,设 `scrollLeft=200` 读回 200(能横向滚动)。
- **行高**:独立页修前 4 行各 65 px、修后 3 行各 65 px;抽屉修前 1 行 65 px,修后 0 行(空态占位 215 px,表头仍 45 px)。
- 控制台:修前修后同样两条既有告警(输入框 `value` 为 null · antd `Card bodyStyle` 弃用,来自抽屉 `RuleStatsDrawer.tsx:238`),本单未引入新报错。

## 收尾三绿

| 命令 | 末行 | 结果 | 日志 |
|---|---|---|---|
| `npm run typecheck` | `EXIT=0` | 绿 | `typecheck.log` |
| `npm test` | `EXIT=1` | `# tests 9728`(基线 9717 + 新增 11 = 9728:`test/adminBonusListPlaceholder.test.ts` 9 条 + `testDbGate` 按脚本展开 2 条);`# fail 2` + `# todo 15` = 已知 17 条,逐条与基线一致 | `npm-test.log` |
| `npm run docs:check` | `EXIT=0` | 绿 | `docs-check.log` |
