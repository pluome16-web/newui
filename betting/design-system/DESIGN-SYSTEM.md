# FGG 设计系统 · 单一权威规范（DESIGN-SYSTEM）

> 这是把 FGG 设计风格迁移到**任意网站**的唯一权威依据。配套三个运行时文件即为「设计依赖」：
> `base-tokens.css`（变量层）· `base-components.css`（组件层）· `base-engine.js`（交互层）。
> **代码是权威来源**；本文档解释与约束。数值若与代码冲突，以 CSS 为准并回改本文。
> 全部数值与两例（`examples/FGG-横向电影式首页.html`、`examples/FGG-安全中心.html`）1:1。

---

## 0. 三条铁律

1. **只用变量，不写死值**：颜色、间距、圆角、阴影一律 `var(--…)`；禁止硬编码十六进制或魔法数字。
2. **主题走属性开关**：`<html data-mode="night|day" data-scheme="nebula|ember|jade" data-axis="x|y">`；组件零硬编码色。
3. **交付即自包含**：任何要单独打开/分享的页面，把三个 base 文件**内联**进单文件（见 §9）；多页维护时才外链。

---

## 1. 设计语言

深色玻璃 × 电影分幕。深色为底、玻璃拟态承载信息、渐变光雾造氛围、大字标题、克制的高级微交互。
关键词：沉浸 · 流动 · 通透 · 精密 · 单一焦点。忌：廉价霓虹、堆砌特效、信息拥挤、纯黑硬投影、超细中文正文。

五原则：① 深色玻璃优先（半透明面板+细边+背景模糊，非实心块）② 一屏一焦点（其余降透明/缩放让位）③ 渐变只用于强调（按钮/标题高亮/关键数字/激活态）④ 动效为信息服务（空间关系/状态变化/可点性；尊重 reduced-motion）⑤ 华语区可读性（导航 16px 起，标题 800 字重，数字 tabular-nums）。

---

## 2. 颜色 Token

### 2.1 三套皮肤（`data-scheme`）— 每套仅 3 个变量

| scheme | `--g1` 主 | `--g2` 辅 | `--g3` 点缀 | 性格 |
|---|---|---|---|---|
| `nebula`（默认） | `#5B7CFF` | `#22D3EE` | `#C084FC` | 科技·冷静·最百搭 |
| `ember` | `#FF7A45` | `#FF3D71` | `#FFC24B` | 热烈·活力·促转化 |
| `jade` | `#10B981` | `#34E0C4` | `#D9C15A` | 清新·高端·财富感 |

强调渐变统一写法：`linear-gradient(120deg,var(--g1),var(--g2))`（控件）/ `linear-gradient(100deg,var(--g1),var(--g2),var(--g3))`（标题裁字）。半透明派生一律 `color-mix(in srgb,var(--gX) N%,transparent)`。

### 2.2 中性 + 语义（`data-mode`）

| Token | 夜 night | 日 day | 用途 |
|---|---|---|---|
| `--bg` | `#06070C` | `#EEF1F8` | 页面底 |
| `--bg2` | `#0B0D15` | `#FBFCFE` | 卡片实底/弹窗 |
| `--ink` | `#EEF1FA` | `#0B1024` | 正文/标题 |
| `--mut` | `#8B93AC` | `#5B6480` | 弱化文字 |
| `--panel` | `rgba(255,255,255,.045)` | `rgba(255,255,255,.72)` | 玻璃面板底 |
| `--panel2` | `rgba(255,255,255,.08)` | `#FFFFFF` | 高一级玻璃/输入聚焦底 |
| `--bd` | `rgba(255,255,255,.10)` | `rgba(16,22,50,.10)` | 常规描边 |
| `--bd2` | `rgba(255,255,255,.18)` | `rgba(16,22,50,.20)` | 强描边/分隔 |
| `--shadow` | `0 40px 90px -30px rgba(0,0,0,.8)` | `0 40px 90px -34px rgba(30,45,110,.35)` | 悬浮/弹窗 |
| `--card-shadow` | `0 16px 40px -22px rgba(0,0,0,.5)` | `0 16px 40px -24px rgba(30,45,110,.22)` | 卡片 |

跨主题固定语义色：`--ok #2EE6A6` · `--warn #FFAB3D` · `--danger #FF5F5F` · `--live #FF5D5D` · `--hot1 #FF5F4D` / `--hot2 #FF9D3F`（HOT 渐变）。密码强度：弱`#ff5f5f` 中`#ffab3d` 强`#3ad29f` 极强`#2ee6a6`。
光雾专用：`--canvas-blend`（夜 screen/日 multiply）· `--canvas-a`（.9/.5）· `--grain`（.04/.015）。

---

## 3. 字体字号

字族：`"Space Grotesk",-apple-system,BlinkMacSystemFont,"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",system-ui,sans-serif`。数字统一 `.num`（`tabular-nums`）。字重集合 **600 / 700 / 800**（不用 <400 承载中文正文）。

| 角色 | 字号 | 字重 | 行高 |
|---|---|---|---|
| Hero 主标题 | `clamp(46,7vw,104)`px | 800 | .98 |
| 幕/区块标题 `.sec-t` | `clamp(30,3.6vw,50)`px | 800 | 1.05 |
| 页面标题 `.page-head h1` | `clamp(28,4vw,44)`px | 800 | 1.1 |
| 弹窗/卡片 H2/H3 | 16–23 | 700–800 | — |
| 导航 `.topnav a` | **16**（序号 11） | 600 | — |
| 正文/副文 | 15–16 | 400 | 1.8 |
| 按钮 | 14.5–15.5 | 700–800 | — |
| 输入 | 14.5 | 400 | — |
| 标签/小字 | 11–13 | 600–700 | — |
| Kicker 眉标 `.sec-k` | 11 | 800 | 字距 5，`--g2` |
| 关键数字 | 26–38 | 800 | tabular-nums，渐变裁字 |

字距：中文标题 .5–3；英文眉标/副标 3–5。

---

## 4. 间距 / 圆角 / 阴影 / 层级 / 动效

**间距**（4px 基准，已定义变量 `--s1..--s10` = 4/8/12/16/20/24/32/40）。卡片内边距标准 20–24；区块间距 24–40；幕内边距桌面 `96 clamp(24,6vw,90) 118`。

**圆角**（变量 `--r-xs..--r-pill`）：图标块/徽章 8–10 · 输入/按钮 12 · 小卡 14–16 · 卡片/面板 18–20 · 弹窗/特写 22–24 · 胶囊 40–60。

**阴影**：卡片 `--card-shadow`；悬浮/弹窗/控制台 `--shadow`。**模糊**：玻璃 16–18px；遮罩 8–9px；光雾 58–90px。禁纯黑硬投影。

**Z 层级**：0 光雾 · 1 噪点/暗角 · 2–6 组件内叠层 · 10 舞台 · 50 固定UI(nav/dock/hud) · 60 CTA · 70 客服FAB · 1000 弹窗 · 1100 Toast · 9000 预加载。

**动效**：时长 微 .2–.25s / 标准 .3–.45s / 进场 .6–.9s / 环境循环 5–44s。缓动 标准 `cubic-bezier(.2,.8,.2,1)` · 弹性 `cubic-bezier(.34,1.3,.5,1)`/`(.34,1.56,.64,1)` · 线性（轨道/跑马灯/扫光）。滚动引擎 lerp `0.09`。关键帧（已定义，复用）：`blink rise fadein floaty spin afin shake pulse sheenmove spring hotring`。全局尊重 `prefers-reduced-motion`。

**断点**：`>1180` 大桌面 · `900–1180` 小桌面/横屏平板 · `≤900` 移动/H5（导航折叠、控制台缩放、CTA 变底部条、栅格降列）· 窄档 560/440/420/320 微调。

---

## 5. 组件目录（类名 · 用法 · 状态）

> 玻璃面板范式（所有承载类组件的基底）：`background:var(--panel);border:1px solid var(--bd);border-radius:var(--r-lg);backdrop-filter:blur(16px);box-shadow:var(--card-shadow)`。悬停升起：`translateY(-6px)` + 边框转主色 + 阴影升 `--shadow`。工具类：`.glass`。

**布局/结构**
- `#mesh #grain .vignette` — 背景三件（光雾/噪点/暗角），固定层。
- `#ui`（固定 UI 容器，`pointer-events:none`，子元素 auto）。
- `.top .brand .bmark .btext .topnav .top-cta` — 顶栏导航（高 78，透明底；`.topnav a` 16px，激活 `.on` 底部渐变下划线）。
- `.dock`（右侧主题控制台）：`.sw`（皮肤圆点，选中 `.on`）· `.db`（`#modeBtn` 日夜 / `#axisBtn` 横纵，激活 `.axon`）。
- `.page .page-head`（内容页骨架 + 页头）· `.site-foot`（页脚）· `.wrap`（容器 min(1200,92vw)）。
- `.member .mside .mgrp .mitem`（会员页：左侧栏 + 分组菜单，激活 `.mitem.on`，退出 `.mitem.out`，角标 `.bdg`）。

**动作/输入**
- `.btn` + `.btn-p`（主，渐变+掠光）/`.btn-g`（幽灵）/`.btn-sm`（小）；磁吸加 `.mag`（整宽按钮不加）。
- 表单：`.field>label`、`.inp`（含 `.pre` 前置图标、`.eye` 显隐）、`.pw-str.lv1–4`（密码强度）、`.pw-hint`、`.frow`、`.check`+`.box`（自绘勾选）、`.agree`（同意条，可挂条款链接）、`.link`、`.opt`（可选徽章）。
- `.seg`（分段 Tab，`.ind` 滑块）。

**展示**
- `.card`（通用卡，含 `.ic` 图标块、`.stat-n` 大数字）· `.grid-2/3/4`（自带降列）。
- `.sec-card .srow .pill(.ok/.muted/.warn)` — 设置行卡片（图标+标题+描述+状态药丸+操作）。
- `.log .dev .meta .tags .tag(.here) .revoke` — 列表行（会话/登录历史/记录）。
- 徽章：`.badge`(HOT)/`.badge.new`/`.badge.up` · `.opt` · `.ad`（广告位虚线标注，`b` 内标尺寸）。
- 眉标 `.sec-k` · 大标题 `.sec-t`（`<em>` 渐变裁字）· 副标 `.sec-s` · `.eyebrow`（药丸眉标带呼吸点）· `.grad-text`（渐变裁字工具）。

**浮层/反馈**
- `#cta`（底部固定引导，`.cta-go` 主按钮 + `.cta-x` 收起，流光描边；`.hide` 隐藏）。
- `.quick .qbtn` + `.qbtn-hot`（右上快捷入口；`-hot` 为重点凸显：渐变+流光+`.qflag` 角标+`.qring` 脉冲；`[data-badge]` 未读数）。
- `.qa .qa-i`（Hero/页面快捷入口按钮，点击直达）。
- `#support`/`.fab`（24H 客服悬浮球：`.sp-ic` 图标 + `.sp-ring/.sp-ring2` 脉冲 + `.sp-dot` 在线点 + `.sp-tip` 悬停提示）。
- `.auth-card`（弹窗卡，可配 `.modal`+`.mask` 通用外壳；`.auth-tabs` 登录/注册滑块，`.af` 表单切换，`.af.shake` 校验抖动）。
- `.toast`/`.auth-toast`（全局轻提示，`.show` 显示；JS `window.fggToast('…')`）。
- `#pre`（预加载开场，计数 + 进度条，`.done` 上掀）。

**状态 / 常用原子（v2–v3）**
- 骨架屏 `.skel`（`.skel-line.w40/60/80`、`.skel-circle`，微光加载占位）。
- 空态 `.empty`（`.ei` 图标 + 标题 + 描述 + 操作按钮）。
- 加载 `.spinner`；按钮加载态 `.btn.loading`（自带转圈、禁点）。
- 开关 `.switch`（`input`+`.track`；选中渐变）。
- 进度条 `.prog`（`i` 宽度即进度）。
- 分页 `.pager`（`.on` 当前页，`disabled` 禁用）。
- 面包屑 `.crumb`（`a` / `.sepc` 分隔 / `b` 当前）。
- 头像 `.avatar.sm/.md/.lg`（文字或 `<img>`）。
- 手风琴 `.faq`（`.item.open` 展开；容器加 `data-multi` 允许多开；引擎自动接管）。
- 表格 `.tbl`（`th`/`td`，`td.num` 数字列）。
- 通知条 `.notice.info/.ok/.warn/.danger`（`.ni` 图标）。
- 下拉菜单 `.menu-wrap`+`.menu`（触发元素 `data-menu="菜单id"`，`.menu.open`；引擎接管开合与外部点击关闭）。
- 筛选 `.chip`（`.on` 选中）。
- 通知项 `.noti`（`.unread` 未读点、`.nic` 图标、`.nb` 正文、`.nt` 时间）。
- 搜索框 `.search`（`.si` 前置图标 + `input`）。

**首页叙事（可选，bespoke）**：横向/纵向分幕引擎 `#stage>#track>.act>.act-in` + `#spacer`；`.hero-* .orbit .gallery/.gp .gauge .spark .hud .constel .hint`。这些偏首页专用，改造普通站可不用（详见 §7）。

---

## 6. 交互（base-engine.js 自动接管）

存在性守卫：页面有什么元素就启用什么。普通页零脚本即得：
- **主题切换**：`.sw`（皮肤）/`#modeBtn`（日夜）。
- **光雾**：有 `#mesh` 即绘制（固定 5 团 + 顶部 118px 遮罩护航；切主题重着色）。
- **进场**：`.reveal`（+`style="--d:.1s"` 错峰）进视口淡入。
- **计数**：`data-c="128000" data-suf="+" data-dec="1"` 进视口滚动。
- **磁吸**：`.mag`（桌面）。
- **弹窗**：任意元素 `data-auth="login|reg"` 唤起 `#auth`；`Esc`/遮罩/`✕` 关闭。
- **Toast**：`window.fggToast('文案')`。
- **分幕引擎**：存在 `#stage+#track` 时启用横/纵位移、聚焦虚化、视差、`data-go` 跳转、`#axisBtn` 轴切换。

---

## 7. 用本系统改造其他网站（方法）

1. 目标站**信息架构照旧**（导航项、页面、字段不动），只换皮。
2. 根节点加 `data-mode/data-scheme`，引入三个 base 文件。
3. 逐屏**映射**：把目标站的容器/控件映射到本系统的类——
   顶栏→`.top/.topnav`，主按钮→`.btn-p`，卡片→`.card/.glass`，表单→`.field/.inp`，设置项→`.srow`，列表→`.log`，弹窗→`.auth-card`/`.modal`，标签→`.badge/.pill`，页头→`.page-head`，会员页→`.member`。
4. 用不到分幕叙事的信息型页面：走常规纵向布局（`.page`+`.wrap`+`.grid-*`+卡片），保留光雾/进场/磁吸/主题即可统一气质。
5. 文案与数据为占位；不写死色值；每页交付**自包含单文件**。
6. 收尾：多主题（日夜×三色）截图核对 + 矮屏/H5 断点核对（≥44px 触控热区、无横向溢出、安全区）。

---

## 8. 响应式 / H5 要点

≤900 自动降级（竖排、导航折叠、CTA 底部条、控制台缩放）。H5 增强清单：底部 TabBar/抽屉导航 · `100dvh` 修正地址栏抖动 · 触控热区 ≥44×44 · `env(safe-area-inset-*)` 安全区 · hover→`:active` 等价反馈 · 输入 `type/inputmode` 且字号≥16 防 iOS 缩放 · 小屏降 canvas DPR。

---

## 9. 自包含打包（脱离目录分享）

把 `base-tokens.css`、`base-components.css` 内容分别放进两个 `<style>`，`base-engine.js` 放进 `<script>`，替换页面里的三处外链即可。示例两页均为已打包的自包含单文件，可直接参考其 `<head>` 结构。
