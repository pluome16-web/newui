# P1 · /v2 登录与注册页(C 档 · T2)

> 战役「新玩家前端 /v2 接入」页面批第 1 张,与 P2 ‖ P3 并行(D-660,PO 已明示)。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(D-661 · D-670 · D-672 · D-673 · D-674)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批)。上游:T02 / T02b 已合(`63b6e34` / `16ab7ac`)。

## 1. 背景

/v2 外壳已经在线(开关开的租户能打开 `/v2`,侧栏、顶栏、底栏都在),但里面没有任何能用的页面。本单做第一块:**玩家能在 /v2 用真实账号登录、注册新账号**(PO 验收清单 A3 / A4 / A6 的登录部分)。其余页面单(首页 P2、大厅 P3、优惠与我的 P4)都要靠「未登录 → 去 `/v2/login?next=…` → 登录后回来」这条路,所以登录页是它们的共同前提。

PO 2026-12-19 的答复里有两条落在本单(D-673):⑥ 底栏「充值」**未登录点击时提示先登录**;⑨ 手机输入框**渲染 16px**。另有一条全局要求:**一切按中文显示的标准,手机端尤其注意字体和字号**。

## 2. 范围 + 明确不做

做:
1. **`/v2/login`**:照 `templates/view-login.html`(空)/ `view-filled.html`(已填)/ `view-error.html`(出错)三态。提交走 `v2Login`(`src/lib/v2/api.ts`,即现有 `POST /api/auth/login`)。
   - 出错显示**接口返回的 message 原文**(账号或密码错误 / 账户已被停用 / 限流 / 锁定 …),设计稿那一句固定文案不采(data-map §2.2)。
   - **两步验证**:接口回 428 时在同一页补出动态码输入框,再提交同一接口;动态码与备用恢复码**两个字段分开**(`token` / `recoveryCode`),不靠输入形状猜。设计稿没有这一步的画面 → 用设计稿登录卡现有的输入行类名拼出来,写进 `closing-diff-P1.md`。
   - 登录成功:`router.refresh()` 让外壳重取会话,再跳 `safeV2Next(next)`(`src/lib/v2/nextPath.ts`;只认 `/v2` 开头,不许放宽)。已登录的人打开 `/v2/login` → 服务端直接重定向到 `safeV2Next(next)`。
   - 「忘记密码」「联系客服」等入口按模板里的 `data-action="info/…"` 原样保留(外壳弹「暂未开放」)。
2. **`/v2/register`**:照 `templates/view-register.html`。提交走 `v2Register`(现有 `POST /api/auth/register`)。
   - 账号 / 密码规则**以接口 zod 为准**(设计稿「至少 6 位」不采,提示文案照接口规则写成中文)。
   - **验证码必须加**(接口必填,不加注册必失败):图走 `V2_CAPTCHA_URL`,点击换一张;输入行复用设计稿输入行样式。
   - **选填邮箱**:PO 定「按设计稿,有就放,没有就不放」(D-673 ⑤)→ 先核设计稿原件(`app.html` 与 `pc-h5.html` 两份都核)有没有邮箱框:**没有就不放**,有就放并照搬旧注册页的提示句。核的结论(含 grep 关键行)写进回报。
   - 邀请码:页面服务端读 `?ref=`(与旧注册页同一口径),提交带 `ref` + `refPrefilled`;设计稿写死的演示邀请码不搬。
   - 注册成功后的去向与旧注册页一致(接口已建会话则 `router.refresh()` + 跳 `safeV2Next(next)`,否则去 `/v2/login`);先读旧注册页确认,写进回报。
3. **宽屏(≥1024px)**:设计稿 PC 版的登录 / 注册是弹层(`#auth-layer`),外壳已经给了挂载点 `V2AuthLayer`(`src/components/v2/common/V2Surfaces.tsx`)。宽屏时把同一张表单渲染进 `V2AuthLayer`,手机时渲染在 `#stage` —— **只按外壳给的 `wide` 分岔**,页面不许自己读 `innerWidth` / `matchMedia`。宽屏的背景页按设计稿 `pc-h5.html` 演示脚本里登录态的做法定(读它的演示脚本,照做,差异写进 `closing-diff-P1.md`)。
4. **底栏「充值」的未登录提示(D-673 ⑥ + c,破例划给本单)**:改 `src/lib/v2/actions.ts` 里 `deposit` / `wallet-deposit` 那一行 —— **未登录**时弹提示,标题「充值」、正文「请先登录」(沿用现有 `comingSoon` 那一种弹层,不新增弹层类型、不改 `V2Surfaces.tsx`);**已登录**仍弹「暂未开放」(充值页留到最后一次性做)。`test/v2Engine.test.ts` 里钉 `v2ActionTarget` 的用例同步改,两个方向各一条断言(未登录 = 请先登录 · 已登录 = 暂未开放)。
5. **手机输入框渲染 16px(D-673 ⑨,PO 选 B)**:在 `src/components/v2/shell/shell.css` **基础拨回那一节末尾**追加一条,让 `.w2` 里的 `input` / `textarea` / `select` 在手机缩放下**渲染**为 16px(按 750 宽设计稿写 32px,要压过旧站 `globals.css` 的 `font-size:16px !important`,所以同样用 `!important`;选择器写法与 T02b 的元素级拨回一致)。宽屏不缩放,渲染值也须是 16px —— 两个宽度各量一次贴出来。`test/v2Engine.test.ts` 加一条守卫钉住这条声明。
6. 写 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P1.md`(见第 6 节「差异留档」)。

明确不做:找回密码 / 忘记密码流程(首批「暂未开放」)· 充值页本身与它的跳转链接(PO:留到最后一次性做)· Telegram 登录 / 第三方登录 · 改任何 `/api/auth/*` 接口 · 旧站登录页与旧站任何文件 · 其余公共件(`V2Surfaces.tsx` / `Dock.tsx` / `PcFrame.tsx` / `nextPath.ts` / `api.ts` / `comingSoon.ts`)—— 要动就**停下回报** · `.claude/` 规则。

## 3. 交付物

- 新:`src/app/v2/(auth)/login/page.tsx` · `src/app/v2/(auth)/register/page.tsx`(如需 `(auth)/layout.tsx`,第一句同样 `await requirePlayerUiV2()`)· `src/components/v2/pages/auth/*` · `test/v2Auth*.test.ts` · `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P1.md`
- 改(D-673 破例):`src/lib/v2/actions.ts`(只改充值那一行)· `src/components/v2/shell/shell.css`(只在基础拨回节末尾追加输入框字号一条)· `test/v2Engine.test.ts`(只改 / 加上面两条对应的断言)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 见第 4 节,与设计稿原件并排 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增 lib;`src/lib/v2/` 在 modules.md 的盲区由 T10 收口(D-670 ⑦) |
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | `.w2` 是例外区,例外句由 T10 写、PO 过目 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 登录 / 注册规则沿用旧站接口,不改口径 |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 C · T2**(理由:跨页面 / 公共件 / 样式三处,碰认证入口;不碰资金与接口。T2:实机 + 2 份证伪 + 指挥官核验)。
**基线 `# tests` = 9557**(指挥官在 `68c60a8` 主树全量实测)。**已知红(17 条)**:15 条 `# TODO PO 2026-09-24` +「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(两条都是规则 `paths:` 两行,PO 定到 T10 收口再改,D-673 ②,**本单不许碰 `.claude/`**)。收尾 `not ok` 清单(去编号)逐条贴,须与这 17 条相同;`test/falsifyScript.test.ts`「跑到一半被 SIGINT…」若偶发红(L-218),单独重跑该文件三次贴结果,不改它。

- **实机(玩家页 · 手机 375 与桌面 1440)**,一律**与设计稿原件同尺寸并排**(L-220):设计稿按第 6 节取回到 `.tmp-P1/design-source/`,`file://` 打开对应画面(手机 `app.html` / 桌面 `pc-h5.html`),/v2 用自建租户 + 程序化玩家会话(做法照 `scripts/e2e-v2-switch.ts`),两边同视口截图拼成一张,逐项量几何(主要块的 x / y / 宽 / 高)与计算样式,差异逐条判「设计稿演示数据 / 有意偏离(说理由)/ 缺陷(当场修)」。只凭单边截图判「看起来对」不算实机。
- 渲染最小字号 ≥ 12px(按 `currentCSSZoom` 乘出来量,贴最小的三个元素及其渲染值)· 输入框渲染 16px · 中文文字的实际字体落在中文字体上(`document.fonts` 或计算样式贴一条)· 水合报错 0(在 `next dev` 上看,属性类水合错误生产构建不报)· 拉宽拉窄(375 → 1440 → 375)不掉登录 · 开关关的租户本页 404。

先证明测量工具是对的:
- 并排量几何 / 计算样式的脚本对**设计稿与 /v2 用同一个函数**取值;正式量之前,先拿一个已知必然不同的东西跑一次(例如在 `.tmp-P1/` 的设计稿副本里把某个块的宽度改掉),确认脚本报得出这条差异,再去量真的。量字号的脚本同理:先喂一个已知 < 12px 的元素,确认它会被报出来。

证伪(T2 上限 2 份,字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错点名被拆项;备份文件名以 `.log` 结尾):
- **F1** 把登录成功后的跳转从 `safeV2Next(next)` 换成直接用 `next` → 本单新测试红,并点名「站外 / 非 /v2 地址」那一条(先确认测试真的喂了 `//evil.example` 与 `/admin` 这类地址)。
- **F2** 删掉 `shell.css` 里输入框 16px 那条 → 新守卫红并点名它。

行为(各贴关键行原文):
1. 真实账号登录成功,外壳顶栏(宽屏)显示用户名与余额;错密码、停用账号、连续错到锁定三种情况各看到接口原文;开了两步验证的账号能输码完成登录,输错码看到接口原文。
2. 注册新账号成功(含验证码、带 `?ref=` 的邀请码落库 —— 查库贴一行,只贴字段名与是否非空,不贴值);账号 / 密码不合规时看到中文提示。
3. 未登录打开 `/v2/me` → 去 `/v2/login?next=%2Fv2%2Fme` → 登录后回到 `/v2/me`(P4 未合入前那一页是 404,看到地址栏回到 `/v2/me` 即可);`next=//evil.example` 登录后落在 `/v2`。
4. 底栏「充值」:未登录弹「请先登录」,已登录弹「暂未开放」。

收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/(auth)/` · `src/components/v2/pages/auth/` · `test/v2Auth*.test.ts` · `src/lib/v2/actions.ts`(仅充值一行)· `src/components/v2/shell/shell.css`(仅追加一条)· `test/v2Engine.test.ts`(仅对应断言)· `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P1.md`
- 只读:`docs/campaigns/2026-12-19-new-ui-v2/templates/` · `data-map.md` · `v2-page-pattern.md` · `src/app/api/auth/` · `src/app/api/captcha/` · 旧登录 / 注册页 · `src/lib/v2/` 其余文件 · `scripts/e2e-v2-switch.ts`
- **不碰** 旧站任何文件 · `src/app/api/` · `src/app/v2/page.tsx`(P2)· `src/app/v2/games/`(P3)· `src/components/v2/common/` · `src/components/v2/shell/` 下除 `shell.css` 外的文件 · `public/v2/` · `.claude/` · `prisma/`
- **敏感目录**:无(`src/lib/v2/` 不在 `src/lib/CLAUDE.md` 管的资金 / 认证文件里,但本单碰认证入口,读一遍 `src/lib/CLAUDE.md`)
- 端口:**3550–3559**。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`)。**本批 P1 ‖ P2 ‖ P3 并行**(D-660,PO 已明示),第 5 节写面互不相交 —— 碰到别人的写面就停下报。
- **`git commit` 之前先 `git diff --cached --stat`**;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。临时目录 `.tmp-P1/` 不入库(它不被忽略,别 add);证伪备份文件名以 `.log` 结尾。
- **`src/app/v2/**` 下每个 `layout.tsx` / `page.tsx` 的第一句必须是 `await requirePlayerUiV2()`**(D-668;`test/playerUiV2Config.test.ts` 钉着)。
- 照 `docs/campaigns/2026-12-19-new-ui-v2/v2-page-pattern.md` 写页面:类名原样保留、`data-action` 接公共件、素材 `/v2/assets/…`、演示文字与演示账号一律不搬、**设计稿模板末尾的 `.bottom-nav` 删掉不搬**、公共件(第 5 节那张表)不许自己写。参考模板在 `docs/campaigns/2026-12-19-new-ui-v2/templates/view-<名>.html`。
- **旧站撞名**:页面里要用 `pc-empty` / `pc-footer` 之类在旧站全局样式里也有的类名前,先看 `v2-page-pattern.md` §1 第 8 条;`test/v2Engine.test.ts` 的撞名清单会拦。
- **中文显示规范(PO 2026-12-19 明示)**:一切按中文显示标准做,手机端尤其注意 ——
  - 字体栈照设计稿(`PingFang SC, Microsoft YaHei, Noto Sans CJK SC` 等中文字体在前);中文文字不许落到只有拉丁字形的字体上;
  - **渲染字号 ≥ 12px**(设计稿按 750 宽画、手机整页缩放 0.5,源码 24px 才渲染 12px;用 `currentCSSZoom` 乘出来量,别只看声明值);
  - **输入框渲染 16px**(D-673 ⑨,PO 选 B);
  - 界面上不许出现英文占位文案、英文报错或未翻译的接口字段名;金额、日期按中文习惯显示(金额 `$` 前缀走 `money.ts`)。
- 金额只用 BigInt 最小单位,展示走 `src/lib/money.ts`,不许 `number` / `parseFloat` 参与。
- 读 `.claude/rules/frontend-aurora.md`(首渲染不取浏览器值、弹窗 `createPortal`、文案不指方位)与 `.claude/rules/multi-tenant-isolation.md`(取数只信会话或 Host 的租户)。
- 设计稿原件已移出工作树(D-673 ①):要并排对照时按 `docs/campaigns/2026-12-19-new-ui-v2/design-source/README.txt` 的命令 `git show 7e8edf1:…` 取到 `.tmp-P1/design-source/`,用 Playwright 以 `file://` 打开、所有 http/https 请求 abort。
- **差异留档(D-673 ⑦)**:凡实现时与设计稿不一样的地方(取了 PRD / 接口口径而没照设计稿的、设计稿没有而接口必需补的),逐条写进本单自己的 `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P1.md`(表格:视图 · 设计稿怎样 · 实现怎样 · 为什么 · 需不需要 PO 收口拍板),T10 汇总给 PO。不许写进 `design-diff.md`(三张单并行会撞)。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份,恢复命令里不许出现 `git`(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 端口只用本卡给的那一段;判端口读 `/proc/net/tcp`;起站 `node scripts/withTestEnv.mjs -- npx next dev -p <端口>`,只杀自己的 PID,收尾确认端口空。**5432 不通就停下报,不许启动或停止任何 Postgres 簇**(L-219)。只连 `betting_test`;夹具自建租户 + 独有域名(照 `scripts/e2e-v2-switch.ts`),跑完清并回查为 0。
- 回报里把实机关键行、并排截图路径、证伪关键行原文贴进来 —— 工作区合入后会删(L-221)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2:读 diff + 逐条对第 4 节 + 复证 1 份证伪 + 合并树全量重跑),并亲自看并排截图(L-220)。合入后 P4 才派(两张都动 `actions.ts`)。
