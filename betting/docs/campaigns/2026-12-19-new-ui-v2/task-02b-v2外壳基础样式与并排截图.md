# T02b · /v2 外壳基础样式拨回 + 给 PO 的并排截图(B 档 · T2)

> 战役「新玩家前端 /v2 接入」补丁单,串行(T00d 之后、P 批之前)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-670 ⑤ · L-220 · L-221)。上游:T02 已合(`63b6e34`)。

## 1. 背景

旧站的全局样式对整站生效,`/v2` 也逃不掉。T02 已经查出并护住了一类(旧站裸类名 `.pc-side` / `.pc-logo` 与设计稿撞名,侧栏被涂黑撑宽 —— 指挥官并排对设计稿才认出,L-220)。T02 子代理返修时又量出**第二类**:不是撞名,而是旧站给 `html` / `body` / `img` 等元素设的基础样式被 `/v2` 继承了,和设计稿原件的计算值不同(T02 回报原文):

- `line-height`:/v2 里是 24px / 21px,设计稿是 `normal`;
- `img`:/v2 里 `max-width:100%`、`vertical-align:middle`,设计稿是 `none` / `baseline`;
- `tab-size`、按钮的 `appearance:button`、点按高亮颜色。

它们**今天不改变外壳几何**,但后面四张页面单的内容(文字行高、图片对齐)全部会继承它们 —— 留到页面单里再修,就是四张单各修一遍、各自猜一遍。外壳是 T02 独占面(D-660),所以单开这一张。

顺带一件:PO 要在停点 HS2 看外壳长什么样,而 T02 的截图随工作区删除没了(L-221)。本单把「设计稿 vs /v2」的并排截图**存进仓库**给 PO 看。

## 2. 范围 + 明确不做

做:
1. **先量,再改**:写一个实机脚本(`.tmp-T02b/`,不入库),用 Playwright 在**同一视口**下分别打开设计稿原件(`file://…/design-source/pc-h5.html#/home`,所有 http/https 请求一律 abort)与 `/v2`(开关开的自建租户 + 程序化玩家会话,做法照 `scripts/e2e-v2-switch.ts` 建租户、跑完清),对外壳里的元素逐个取计算样式(至少:`html` · `body` · `.w2` 根 · `#app` · `#stage` · `.pc-side` · `.pc-head` · `.pc-logo` · 底栏 `#dock` 及其一个按钮 · 外壳里任一 `img`),列出**所有**与设计稿不同的属性。375 与 1440 各一遍。
2. 把第 1 项列出的差异逐条判:**旧站全局样式漏进来的**(来源能指到 `src/app/globals.css` 或 `src/styles/**` 的某条规则)→ 在 `src/components/v2/shell/shell.css` 里用 `.w2` 作用域拨回设计稿值(与 T02 撞名护栏同一写法,两个类以上,不依赖加载顺序);**设计稿自己的、或字号兜底这种有意偏离** → 不动,写进回报。**不许改旧站任何文件**。
3. 一条会红的守卫,放进 `test/v2Engine.test.ts`:拨回规则里必须含第 2 项改的每一条关键声明(断言粒度到每一条,不合并)。
4. **给 PO 的并排截图**:存到 `docs/campaigns/2026-12-19-new-ui-v2/verify/T02b/`,PNG,**每张 ≤ 250 KiB**(`docs/` 有 300 KiB 体积守卫,超了就压缩或缩小,不许加白名单):
   - `pair-1440.png`:左设计稿、右 /v2(已登录),1440×900;
   - `pair-375.png`:同上,375×812;
   - 再加一份 `README.md`(≤ 40 行,业务语言):每张图看什么、左右哪里一样、哪里不同以及为什么(页面内容为空是因为 P 批还没做;字号兜底等有意偏离逐条点名)。
   - 截图里**不许出现**任何密钥、会话 token、真实用户数据;用户名用夹具名。

明确不做:任何页面内容(P1–P4 的);`src/app/v2/page.tsx` 占位页(P2 替换,它 375 下 8px 那条不归本单);`w2.css` 里页面级的 `cqw` 字号(P 单各自守 12px);旧站文件;`.claude/` 规则(HS3-2 等 PO)。

## 3. 交付物

- 改:`src/components/v2/shell/shell.css` · `test/v2Engine.test.ts`
- 新:`docs/campaigns/2026-12-19-new-ui-v2/verify/T02b/pair-1440.png` · `pair-375.png` · `README.md`

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 见第 4 节;并排截图入库给 PO |
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | `.w2` 是例外区;例外句由 T10 写、PO 过目 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 lib |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 B · T2**(理由:只动外壳样式一份文件 + 测试,不跨层、不碰资金与隔离;改的是全 `/v2` 继承的基础样式,要实机与证伪)。**基线 `# tests` = 9544**(指挥官在 `79f2095` 合并树上全量实测)。

**已知红(19 条)**:15 条 `# TODO PO 2026-09-24` +「主判据:docs/ 下不许出现白名单以外、超过 300 KiB 的文件」·「版本库里没有构建产物(被跟踪 = .gitignore 救不了)」·「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」。收尾 `not ok` 清单(去编号)逐条贴,须与这 19 条相同;`test/falsifyScript.test.ts`「跑到一半被 SIGINT…」若偶发红(L-218),单独重跑该文件三次贴结果,不改它。

先证明测量工具是对的:
- 量样式的脚本对**设计稿与 /v2 用同一个函数**取值;先拿一个已知必然不同的属性(T02 已护住之前的 `.pc-side` 背景,可以在一份临时副本里去掉护栏)跑一次,确认脚本报得出差异。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错点名被拆项;备份文件名以 `.log` 结尾):
- **F1** 删掉拨回规则里 `line-height` 那条 → 新守卫红并点名 `line-height`。
- **F2** 同一处删掉后重跑实机脚本 → 差异清单里重新出现 `line-height`(证明实机量具也接得住,而不只是文本守卫)。

行为:
1. 实机(玩家页 · 手机 375 与桌面 1440):改后 375 与 1440 的差异清单只剩第 2 项判为「有意偏离 / 设计稿自己的」那几条,逐条贴;外壳几何(侧栏 20→272、标志 x=296、底色透明)不回退;外壳最小字号 ≥ 12px(不含 `#stage` 里的占位页);水合报错 0;开关关的租户 `/v2` 仍 404。
2. 并排截图两张 + README 入库,`ls -la` 贴字节数。
3. 收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/components/v2/shell/shell.css` · `test/v2Engine.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/verify/T02b/`
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/design-source/` · `src/app/globals.css` · `src/styles/` · `scripts/e2e-v2-switch.ts`
- **不碰** 旧站任何文件 · `src/app/` · `src/lib/` · `src/components/v2/` 下除 `shell/shell.css` 外的文件 · `public/v2/` · `.claude/` · `prisma/`
- **敏感目录**:无

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。本单串行。
- **`git commit` 之前先 `git diff --cached --stat`**;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-T02b/` 不入库(它不被忽略,别 add)。
- `/v2` 下每个 layout / page 第一句必须 `await requirePlayerUiV2()`(D-668;本单不新建页面,仅提醒别动)。
- 读 `.claude/rules/frontend-aurora.md`(字号下限 12px、首渲染不取浏览器值)。
- 端口用 3540–3549;判端口读 `/proc/net/tcp`;起站只用 `next dev`,只杀自己的 PID。**5432 不通就停下报,不许启动或停止任何 Postgres 簇**(L-219)。只连 `betting_test`,自建夹具跑完清并回查为 0。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 回报里把差异清单(改前 / 改后)与证伪关键行原文贴进来 —— 工作区合入后会删(L-221)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪 + 合并树全量重跑),并亲自打开两张并排截图对一遍(L-220)。PO 在 HS2 看 `verify/T02b/` 的两张图与 README。
