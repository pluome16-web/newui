# PRD · 游戏卡片图片(平台默认 + 租户覆盖)

## 元信息
- 编号/日期:2026-07-09
- 提出人 / 负责人:用户 / Claude
- 状态:已上线(见 `CHANGELOG.md` 2026-07-09 条目)
- 关联模块:游戏目录(`src/lib/games.ts`)、游戏管理后台(`src/app/admin/games`)、玩家端游戏卡片(`src/components/lobby/LobbySections.tsx`)

## 0. 关联与复用
| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `TenantGame`(租户-游戏关系表) | 扩展 | 加 `imageId` 字段承载租户覆盖图,不新起表 |
| `ProviderGame.thumbnailUrl` | 不复用 | 该字段从未被读写(调研确认死字段),且是 URL 字符串不是二进制存储,新方案用独立 `GameImage` 表,保留旧字段不动(不删,避免动到三方目录同步的既有 shape) |
| `catalogMeta()` / `publishedGameMeta()` / `listTenantGames()`(`src/lib/games.ts`) | 扩展 | 现有函数已是游戏元数据的唯一出口,新增 `imageUrl` 字段走同一批函数,不另起接口 |
| `GameTile`(`src/components/lobby/LobbySections.tsx`) | 扩展 | 有图渲染 `<img>`,无图保持现有渐变+emoji,零回归 |
| `adminScope` / `games.manage` / `tenants.manage` 权限 | 复用 | 平台上传默认图走 `tenants.manage`,租户上传覆盖图走 `games.manage`,与现有 `/admin/games` 权限一致 |

## 1. 背景与问题
游戏卡片目前是前端按 code 算哈希生成的渐变色 + emoji,平台/租户都无法自定义视觉。需要支持真实图片,且要有"平台兜底、租户可覆盖"的两级回退。

## 2. 目标与非目标
- 目标:平台可为每个游戏(自研+三方)上传一张默认卡片图;租户可为自己看到的游戏覆盖专属图;都不设置时保持现有渐变+emoji(零回归)。
- **非目标**:不做裁剪/多尺寸生成、不做图床/CDN 迁移、不做批量导入、不改三方游戏目录同步逻辑。

## 3. 功能与规则
- 存储:图片二进制存 Postgres(`GameImage` 表),不落容器本地磁盘(自托管场景下 `web` 服务无持久化卷,写本地磁盘会在容器重建时静默丢失)。
- 三层回退:**租户覆盖图 → 平台默认图 → 现有渐变+emoji**。
- **电脑端游戏厅例外(2026-09-23)**:供应商官方本站镜像封面优先，缺图回退租户上传、平台手动上传、渐变占位；首页与手机端仍按本 PRD 原规则。见 [`2026-09-23-pc-nav-game-art.md`](2026-09-23-pc-nav-game-art.md)。
- 限制:仅 `image/png` `image/jpeg` `image/webp`;单图 ≤ 500KB(卡片缩略图场景无需更大)。
- 替换即新建:每次上传新建一行 `GameImage`,旧行不复用 id → 图片 URL 可安全长期强缓存(`immutable`)。
- 角色视角:
  - 平台(`tenants.manage`):在 `/admin/games`(平台视图,原只读表格)新增"默认图"列,可上传/替换/清除。
  - 租户(`games.manage`):在 `/admin/games`(租户视图)新增"卡片图"列,可上传/替换/**恢复默认**(清除覆盖,回退到平台默认)。
  - 玩家:无操作,只看结果。

## 4. 验收标准
- [x] 平台上传默认图后,所有未设覆盖的租户该游戏卡片显示该图
- [x] 租户上传覆盖图后,只影响该租户,不影响其他租户/平台默认
- [x] 租户"恢复默认"后,卡片回退到平台默认图(若平台也未设,则回退到渐变+emoji)
- [x] 隔离:租户 A 无法覆盖/读取租户 B 的覆盖图(接口按 `operator.tenantId` 限定,不信任请求体)
- [x] 非法文件类型/超限大小被拒绝,报错清晰
- [x] 权限:平台上传接口仅 `isPlatform`;租户上传接口仅 `tenantOnly`

## 5. 影响模块 / 改动点
- [x] 数据模型:新增 `GameImage`、`GameCatalogImage`;`TenantGame` 加 `imageId` → generate + 双库 db push
- [x] 服务 `src/lib/games.ts`:`catalogMeta`/`publishedGameMeta`/`listTenantGames` 补 `imageUrl` 解析(三层回退)
- [x] 接口:`GET /api/games/image/[id]`(读图,强缓存)、`POST/DELETE /api/admin/games/[code]/image`(平台默认图)、`POST/DELETE /api/admin/tenant/games/[code]/image`(租户覆盖图)
- [x] 后台 UI `src/app/admin/games/GamesClient.tsx`:平台/租户两个视图各加图片列(上传/替换/清除)
- [x] 玩家 UI `src/components/lobby/LobbySections.tsx`(`GameTile`):有图渲染 `<img>`
- [x] 文档:`data-model.md`、`modules.md`(AUTO 清单,`npm run docs:sync` 自动)、`product-architecture.md`、`features.gen.py`、`CHANGELOG.md`

## 6. 数据 / 隐私 / 合规
- 上传图片非用户敏感数据(纯运营素材),无 KYC/责任博彩关联。

## 7. 风险与回滚
- 风险:单图 500KB 上限,大量游戏×大量租户上传会增加数据库体积——当前游戏数极少(5 款),风险低;未来若需迁移到对象存储,`/api/games/image/[id]` 这层抽象可直接换底层实现不动前端。
- 回滚:新增表/字段可安全 drop(无历史数据依赖);不影响现有渐变+emoji 展示逻辑。

## 8. 测试要点
- 单测:无新增纯函数逻辑(图片解析是简单三层回退,靠 E2E 覆盖)。
- E2E(`betting_test`):平台上传默认图 → 租户 A/B 卡片均显示 → 租户 A 上传覆盖图 → 只有 A 变 → 租户 A 恢复默认 → 回退平台默认 → 非法文件类型/超限大小被拒。
