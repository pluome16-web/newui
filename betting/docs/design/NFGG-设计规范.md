# NFGG · 新风格规范

> 一套独立于 FGG 的**通用前端设计语言**。可切换：**7 主色 ×（明/暗）· 4 种气质 · 4 套华文字体**，全部由根节点 `data-*` 属性驱动，实时切换互不影响。
> 配套演示页：`NFGG-风格演示.html`（自包含单文件，右下角「演示」按钮集中切换全部维度）。**代码是权威来源**；本文档负责解释与约束。

---

## 0 · 给 AI 的执行说明（先读这段）

- 目标：按本规范为 H5 与 Web 端产出界面。**只用 token 与组件类，禁止硬编码颜色/尺寸**。
- 根节点挂四个开关：`<html data-theme="1..7" data-mode="light|dark" data-mood="clean|glass|soft|sharp" data-font="sans|noto|serif|round">`。任意组合都必须成立（7×2×4×4）。
- 新页面：复制演示页的 `<head>`（含全部 token 与组件 CSS）→ 在 `<body>` 里用组件类拼页面 → 保留右下角「演示」切换器（交付评审用，正式上线可移除）。
- 交付**自包含单文件**：CSS/JS 内联进页面，脱离目录也不掉样式。
- 数据/文案为占位；每页产出后按「六维抽查」自检（见 §7）。

---

## 1 · 可切换的四个维度

| 维度 | 属性 | 取值 | 说明 |
|---|---|---|---|
| 主色 | `data-theme` | `1`曜蓝 `2`青碧 `3`品紫 `4`玫红 `5`琥珀 `6`翠绿 `7`朱赤 | 每套只定义 `--p`（主色）+`--on-p`（主色上文字）；深浅由 `color-mix` 自动派生 |
| 明暗 | `data-mode` | `light` / `dark` | 切换中性阶（背景/面/文字/描边/阴影） |
| 气质 | `data-mood` | `clean`简约 / `glass`玻璃 / `soft`柔和 / `sharp`硬朗 | 改圆角、描边强度、面板质感、模糊、阴影、标题字重 |
| 字体 | `data-font` | `sans`系统黑体 / `noto`思源黑 / `serif`思源宋 / `round`站酷快乐 | 均以华文优先，拉丁回落 Inter/Georgia |

「演示」面板一处集齐以上全部切换（主色 7 圆点 + 明暗 + 气质 + 字体），供人眼比选。

---

## 2 · 颜色 Token

**主色（7 套，仅两个变量）**：`--p`、`--on-p`。派生（明暗通用）：
`--p-soft`（14% 浅底）· `--p-softer`（8%）· `--p-strong`（加深，hover）· `--p-tint`（描边）。
七色基准：`#2F6BFF / #0891B2 / #6D4AFF / #E5397A / #F59E0B / #059669 / #E5484D`（琥珀 `--on-p` 为深色，其余白）。

**语义色（跨主色固定）**：`--ok #16A34A` · `--warn #F59E0B` · `--danger #E5484D` · `--info #2F6BFF`。

**中性阶（随 `data-mode`）**：
| Token | light | dark |
|---|---|---|
| `--bg` | `#F5F7FB` | `#0B0D14` |
| `--surface` / `--surface-2` | `#FFFFFF` / `#EEF1F7` | `#141824` / `#1C2130` |
| `--text` / `--text-2` / `--text-3` | `#141824` / `#5B6577` / `#8A93A6` | `#EDF0F7` / `#98A2B8` / `#6B7488` |
| `--border` / `--border-2` | 10% / 20% 深色 | 10% / 18% 白 |

半透明派生一律用 `color-mix(in srgb, …, transparent)`，不写死 rgba。

---

## 3 · 字体与排版

**字族（随 `data-font`）**，均华文优先：
- `sans`：`Inter, -apple-system, PingFang SC, HarmonyOS Sans SC, Microsoft YaHei`
- `noto`：`Noto Sans SC`（Google Fonts）+ Inter
- `serif`：`Noto Serif SC` + Georgia（编辑/权威感）
- `round`：`ZCOOL KuaiLe` + Noto Sans SC（活泼/圆趣）

> 网络字体从 Google Fonts 加载；`sans` 为纯系统栈（零下载、最快），建议作默认，其余作可选皮肤。

**字号阶梯**：Display `clamp(34–54)` / H1 `clamp(26–34)` / H2 `24` / H3 `19` / H4 `16` / 正文 `15` / 小字 `13` / 辅助 `12`。行高 1.6。数字统一 `.num`（`tabular-nums`）。**标题字重随气质**（`--hw`：简约/玻璃/柔和 700，硬朗 800）。渐变裁字 `.grad`。

---

## 4 · 间距 / 圆角 / 阴影（随气质变化）

间距基准 4px（4/8/12/16/20/24/32/40）。**圆角与质感由 `data-mood` 决定**：

| 气质 | 圆角 `--r` | 描边 `--bw`/`--bd` | 面板 `--panel`/`--blur` | 阴影 |
|---|---|---|---|---|
| 简约 clean | 12 | 1px / 常规 | 实底 / 0 | 轻柔小阴影 |
| 玻璃 glass | 14 | 1px / 常规 | 半透明 60% / 18px 模糊 | 大而通透 |
| 柔和 soft | 18 | 1px / 更淡 | 实底 / 0 | 大而柔 |
| 硬朗 sharp | 5 | 1.5px / 加强 | 实底 / 0 | 紧脆小阴影 |

组件一律引用 `--r/--r-sm/--r-lg/--r-xl/--r-pill`、`--bw/--bd`、`--panel/--blur`、`--elev-1/--elev-2`、`--hw`——改气质即全站跟随。

---

## 5 · 组件清单（类名 · 用途）

**布局/导航**：`.nav`（顶栏）· `.app/.app-side/.app-main`（Web 侧栏布局）· `.phone/.scr/.h5-top/.h5-body/.h5-tab`（H5 手机框）· `.wrap`（容器）· `.tabs/.tab`（分段）· `.crumb`（面包屑）· `.steps/.step`（步骤条）· `.pager`（分页）。

**动作/输入**：`.btn` +`.btn-p/.btn-sec/.btn-out/.btn-ghost/.btn-danger` × `.btn-lg/.btn-sm` × `.disabled/.loading`；表单 `.field/.inp`（`textarea/select` 同类）、`.inp.err`+`.err-msg`（校验态）、`.search`、`.switch`、`.check`、`.radio`。

**展示**：`.card`(+`.hoverable`)、`.card-ic`、`.stat-n`、`.grid.g2/g3/g4`、`.tbl`（表格）、`.row`（列表行）、`.avatar.sm/md/lg`、`.prog`（进度）、`.badge`(+`.g/.w/.d`)、`.tag`、`.chip`(+`.on`)。

**反馈/浮层/状态**：`.notice.info/.ok/.warn/.danger`（提示条）、`.toast`（`toast('文案')`）、`.modal/.mask/.box/.x`（`openModal/closeModal`）、`.empty`（空态）、`.skel`(+`.line`)（骨架屏）、`.spinner`（加载）。

**演示切换器**：`.demo-btn` + `.demo-panel`（主色圆点 + 明暗/气质/字体分段）。

> 需要新组件时：先按现有 token 与「玻璃面板范式」（`--panel` + `--bw solid --bd` + `--elev-1`）造，命名语义短横线，状态用独立类（`.on/.open/.err/.loading`）。

---

## 6 · H5 与 Web 双端规则

- **同源响应式**：一套页面靠断点自适应。断点 `900`（≤900 移动：侧栏收起、多列降两列、导航折叠）、`560`（≤560 单列）。
- **H5**：顶栏 + 内容滚动区 + 底部 TabBar（`.phone` 展示形态）；触控热区 ≥44px；输入 `type/inputmode` 正确、字号 ≥16 防 iOS 缩放；高度用 `100dvh` 防地址栏抖动；底部留 `env(safe-area-inset-bottom)`。
- **Web**：侧栏 + 内容区（`.app`）；表格、批量操作、多列栅格为主。
- 悬停态仅桌面；触控端用 `:active` 等价反馈。`prefers-reduced-motion` 下动画自动降级。

---

## 7 · 弹窗 / 反馈 / 状态 规约

- **弹窗** `.modal`：遮罩模糊 + 居中卡片，`Esc`/点遮罩/`✕` 关闭，进出场淡入 + 轻微位移缩放。
- **Toast** 底部居中，约 1.9s 自动消失，`toast(msg)` 调用。
- **三态齐全**：任何数据区都要给 **数据态 / 空态 `.empty` / 加载态 `.skel`+`.spinner`**；表单要给 **校验错误态** `.inp.err`。

**六维抽查（每页交付前）**：① 无硬编码色值/尺寸 ② 明×暗都成立 ③ 至少 3 套主色抽查无违和 ④ 4 气质切换不塌 ⑤ 矮屏/H5 断点无横向溢出、热区达标 ⑥ 弹窗/空态/加载/校验四类状态齐全。

---

## 8 · 交付约定

- 每页**自包含单文件**（token+组件 CSS 内联、JS 内联）。
- 改全局风格只改 `<head>` 里的 token 段（主色/中性/气质/字体），组件不动。
- 文件命名：`NFGG-<页面名>.html`；与演示页放同一目录，风格保持一致。
