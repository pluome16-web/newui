> ⛔️ **已归档(2026-08-27),别照本任务书执行。**「把任意网站换皮成 FGG」这条路线已于
> 2026-08-16 由用户拍板**整体终止**:本仓库只保留首页 `/` 一份 FGG 静态稿,全站设计系统是
> Aurora Glass。现行规矩见 `.claude/rules/frontend-aurora.md` 与 `docs/design-system.md`。
> 设计包的 CSS 原件(`design-system/base-*.css`、`examples/`)仍是首页的上游,那部分没退役。

# AGENTS.md — 用 FGG 设计系统改造网站（给新会话/模型的说明书）

> 你（AI）接手时先读本文件，再读 `DESIGN-SYSTEM.md`。本包是一套**前端视觉设计系统**（深色玻璃 × 电影分幕），目标是把任意目标网站**换皮**成 FGG 风格，同时保留其信息架构与功能骨架。

## 你的任务定义

给定一个目标网站（页面 / 截图 / 结构描述），**只改视觉与交互样式**，产出用 FGG 系统重做的前端稿。功能字段、导航项、页面清单**照旧**，只把"长相"换成本系统。

## 读取顺序（务必）

1. `AGENTS.md`（本文件）— 怎么做。
2. `DESIGN-SYSTEM.md` — 权威规范：全部 token 与组件、类名、状态、用法。
3. `base-tokens.css` / `base-components.css` / `base-engine.js` — 运行时源码，**权威以代码为准**。
4. `components.html` — 组件画廊，肉眼对照每个组件长什么样、类名是什么。
5. `examples/` — 两个成品参考页（首页 `FGG-横向电影式首页.html` / 会员页 `FGG-安全中心.html`），仿它们的写法。
6. `REACT-GUIDE.md` — **仅当目标是 React/Next/Vite 框架工程时读**：如何把本系统封装成 React 组件 + Hooks、Tailwind 共存、SSR 防闪烁。原生 HTML 项目忽略此文件。

## 三条铁律（违反即返工）

1. **只用变量，不写死值**：色/距/圆角/阴影全走 `var(--…)`；禁止硬编码 hex 或魔法数字。
2. **主题走属性**：根节点 `<html data-mode="night|day" data-scheme="nebula|ember|jade">`；六主题（日夜×三色）都要成立。
3. **交付自包含单文件**：把三个 base 文件内联进 `<style>`/`<script>`（见 `DESIGN-SYSTEM.md` §9），确保脱离目录也不掉样式。

## 标准改造流程

1. **接管骨架**：新建页面 → 引入三件套 → 放背景层 `#mesh #grain .vignette`、固定 `#ui`（`.top` 导航 + `.dock` 控制台）、`<main class="page"><div class="wrap">…`、`.site-foot` 页脚、按需 `#auth` 弹窗与 `.auth-toast`。
2. **逐屏映射**（把目标站元素映射到本系统类）：
   - 顶栏/导航 → `.top` `.topnav`（16px，激活 `.on`）
   - 主/次按钮 → `.btn.btn-p` / `.btn.btn-g`（小 `.btn-sm` / 更小 `.btn-xs`）
   - 卡片/面板 → `.card` / `.glass`；栅格 → `.grid-2/3/4`
   - 页头 → `.page-head`；区块标题 → `.sec-k` + `.sec-t`（`<em>` 渐变）
   - 表单 → `.field` `.inp`（`.pre` 图标 / `.eye` 显隐）`.pw-str` `.check` `.agree`
   - 设置项行 → `.sec-card` `.srow` `.pill`；列表/记录 → `.log` `.tag`
   - 会员/后台侧栏页 → `.member` `.mside` `.mitem`
   - 标签/徽章 → `.badge` `.pill` `.opt`；广告位 → `.ad`
   - 弹窗 → `.auth-card`（配 `.modal`+`.mask` 外壳）；分段切换 → `.seg`
   - 顶部快捷入口 → `.quick` `.qbtn`（重点项 `.qbtn-hot`）；客服 → `#support`/`.fab`；页面入口按钮 → `.qa`
3. **交互免写脚本**：加 `.reveal` 得进场、`data-c` 得计数、`data-auth` 唤起弹窗、`.mag` 得磁吸、`window.fggToast()` 提示——都由 `base-engine.js` 自动接管。
4. **验收**：六主题截图核对 + 矮屏/H5 断点核对（≥44px 触控热区、无横向溢出、`env(safe-area-inset)` 安全区、`100dvh`）。
5. **交付**：自包含单文件；文案/数据用占位；不写死色值。

## 分幕叙事（可选，仅"门户型"首页用）

需要横向/纵向电影分幕时：提供 `#stage>#track>.act>.act-in` + `#spacer`，引擎自动启用（`data-go` 跳转、`#axisBtn` 轴切换、`[data-hud-title]` 供 HUD、`window.__fggActivate(i,el)` 自定义幕激活）。信息型二级页**不要**用分幕，走常规 `.page` 纵向布局即可。参考 `examples/FGG-横向电影式首页.html`。

## 扩展系统的规矩

- 目标站出现本系统没有的组件：**先按玻璃范式和现有 token 造**，命名沿用语义短横线（如 `.order-row`），状态用独立类（`.on/.open/.hide`），**避免与结构类撞名**（教训：`.act` 别兼作激活态，用 `.on`）。
- 新增的通用组件回填到 `base-components.css` 并在 `DESIGN-SYSTEM.md` 登记；改全局风格只改 `base-*`。

## 一分钟自检清单（每页交付前）

- [ ] 根节点有 `data-mode`/`data-scheme`；六主题都成立
- [ ] 无硬编码 hex / 无魔法数字；全 `var(--…)`
- [ ] 三件套已内联为自包含单文件
- [ ] 矮屏/H5：主按钮首屏可见、无横向溢出、触控热区 ≥44
- [ ] 广告位已预留并标注尺寸（如有）
