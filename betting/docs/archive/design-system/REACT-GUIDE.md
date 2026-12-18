> ⛔️ **已归档(2026-08-27)。本文推荐的 React Hooks 封装路线本仓库未采用** ——
> 实际做法是 `scripts/fgg-split.mjs` 机械拆 CSS + 首页 `home.markup.ts` 逐字节静态复刻
> (守卫 `test/homeReplicaGuards.test.ts`)。仓库里**不存在** FGG 的 React 封装层,别照本文找。

# REACT-GUIDE.md — 在 React / Next / Vite 工程里套用 FGG 设计系统

> 面向框架项目的落地清单。目标：把本设计系统一键套进 React 工程，**视觉与两例 1:1**。
> 配合 `DESIGN-SYSTEM.md`（规范）与 `base-*`（源码）使用。本文是"怎么在 React 里用"的部分。

## 结论 / 推荐路线（先看这段）

**不要把样式重写成 Tailwind 工具类或 CSS-in-JS。** 最省事且零漂移的做法：

1. 把 `base-tokens.css` + `base-components.css` 作为**全局 CSS**在根部 import 一次（它们用 CSS 变量 + `color-mix`，与框架无关）。
2. 把 `base-engine.js` 的能力改写成**少量 React Hooks**（主题/进场/计数/磁吸/Toast/弹窗）。
3. 写一批**极薄的封装组件**：组件只负责渲染既有 class + 管状态，**不重写样式**。

这样：类名不变、token 不变、六主题不变；升级设计只改 `base-*` 全局 CSS，所有组件自动跟随。

---

## 三步接入

**① 全局引入样式**（一次）
```tsx
// app/layout.tsx (Next App Router) 或 src/main.tsx (Vite)
import './design-system/base-tokens.css'
import './design-system/base-components.css'
```

**② 根节点挂主题属性**（用 <html> 或最外层容器）
```tsx
// Next: app/layout.tsx
export default function RootLayout({ children }) {
  return <html lang="zh-CN" data-mode="night" data-scheme="nebula">{children}</html>
}
```

**③ 用封装组件**（见下方清单）。交互能力用 Hooks，不用引 `base-engine.js`（那份是给原生页用的；React 里用等价 Hook）。

---

## 组件封装清单（React 组件 → 渲染的 base 类 / props / 状态）

| React 组件 | 渲染的 class | 关键 props | 状态/说明 |
|---|---|---|---|
| `<Button>` | `.btn .btn-p/.btn-g .btn-sm/.btn-xs .mag` | `variant='primary'\|'ghost'`, `size='md'\|'sm'\|'xs'`, `magnetic?` | `disabled` |
| `<Card>` | `.card` / `.glass` | `as`, `hoverable?` | 悬停升起自带 |
| `<StatCard>` | `.card .ic .stat-n` | `icon`, `value`, `suffix`, `dec`, `label`, `badge` | 数字用 `useCountUp` |
| `<Field>` | `.field .inp .pre .eye` | `label`, `icon`, `type`, `optional?`, `showToggle?` | 密码显隐本地 state |
| `<PwStrength>` | `.pw-str.lv1–4` | `value` | 依长度/字母数字/符号计分 |
| `<Check>` / `<Agree>` | `.check .box` / `.agree` | `checked`, `onChange`, `children` | `<Agree>` 为多行同意条，可挂条款链接 |
| `<Seg>` | `.seg .ind` | `items`, `value`, `onChange` | 指示器随激活项移动 |
| `<Badge>` / `<Pill>` | `.badge(.new/.up)` / `.pill(.ok/.muted/.warn)` | `tone` | — |
| `<Nav>` / `<TopBar>` | `.top .topnav .top-cta` | `items`, `active`, `right` | 激活 `.on` |
| `<ThemeDock>` | `.dock .sw .db` | — | 用 `useTheme` |
| `<QuickEntry>` | `.quick .qbtn .qbtn-hot` | `hot?`, `icon`, `label`, `badge` | 重点项 `hot` |
| `<QuickAccess>` | `.qa .qa-i` | `items` | 点击跳转/回调 |
| `<SupportFab>` | `#support`/`.fab .sp-*` | `onClick`, `online?` | 常驻右下 |
| `<Cta>` | `#cta .cta-go .cta-x` | `text`, `points[]`, `onAction`, `dismissible?` | `hide` 状态 |
| `<Modal>` | `.modal .mask .auth-card` | `open`, `onClose`, `title` | `useModal`；`Esc`/遮罩关闭 |
| `<AuthModal>` | `.auth-tabs .af …` | `tab`, `onTab` | 登录/注册滑块 |
| `<MemberLayout>` | `.member .mside .mgrp .mitem` | `user`, `groups`, `active` | 侧栏 + 内容 |
| `<SettingRow>` | `.sec-card .srow .pill` | `icon`, `title`, `desc`, `status`, `action` | — |
| `<LogRow>` | `.log .dev .meta .tag` | `icon`, `title`, `meta`, `tags[]` | — |
| `<PageHead>` | `.page-head` | `kicker`, `title`, `sub` | — |
| `<Reveal>` | `.reveal(.in)` | `delay?` | 用 `useReveal` |
| `<Toast>` | `.toast` | 全局 | `useToast()` |

> 规则：组件**只**渲染 class + 管状态，禁止内联写死颜色/尺寸；一切走既有 class 与 CSS 变量。

---

## 交互 → Hooks 映射（等价替换 base-engine.js）

**useTheme** — 主题切换（写 `data-*` 到 `<html>`）
```tsx
export function useTheme() {
  const set = (k: 'mode'|'scheme', v: string) => document.documentElement.setAttribute(`data-${k}`, v)
  const toggleMode = () =>
    set('mode', document.documentElement.dataset.mode === 'night' ? 'day' : 'night')
  return { set, toggleMode }
}
```

**useReveal** — 进场（IntersectionObserver）
```tsx
export function useReveal<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current; if (!el) return
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { el.classList.add('in'); io.disconnect() }
    }, { threshold: .14 })
    io.observe(el); return () => io.disconnect()
  }, [])
  return ref  // 用在 className="reveal" 的元素上
}
```

**useCountUp** — 数字滚动（等价 `data-c`）
```tsx
export function useCountUp(end: number, { dec = 0, ms = 1500 } = {}) {
  const [v, setV] = useState(0)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = ref.current; if (!el) return
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return; io.disconnect()
      const t0 = performance.now()
      const step = (t: number) => {
        const p = Math.min((t - t0) / ms, 1), k = 1 - Math.pow(1 - p, 3)
        setV(end * k); if (p < 1) requestAnimationFrame(step)
      }; requestAnimationFrame(step)
    }, { threshold: .6 })
    io.observe(el); return () => io.disconnect()
  }, [end, ms])
  const text = dec ? v.toFixed(dec) : Math.round(v).toLocaleString('en-US')
  return { ref, text }
}
```

**useMagnetic** — 磁吸（桌面）
```tsx
export function useMagnetic<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current; if (!el || !matchMedia('(hover:hover)').matches) return
    const mv = (e: MouseEvent) => { const r = el.getBoundingClientRect()
      el.style.transform = `translate(${(e.clientX-r.left-r.width/2)*.25}px,${(e.clientY-r.top-r.height/2)*.35}px)` }
    const lv = () => el.style.transform = ''
    el.addEventListener('mousemove', mv); el.addEventListener('mouseleave', lv)
    return () => { el.removeEventListener('mousemove', mv); el.removeEventListener('mouseleave', lv) }
  }, [])
  return ref
}
```

**useModal** — 弹窗开关（`open` 类 + Esc + 锁滚动）
```tsx
export function useModal(open: boolean, onClose: () => void) {
  useEffect(() => {
    document.body.style.overflow = open ? 'hidden' : ''
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => { removeEventListener('keydown', onKey); document.body.style.overflow = '' }
  }, [open, onClose])
}
```

**useToast** — 全局提示（Context + 一个 `.toast` 节点）
```tsx
// 简版：一个 provider 持有 msg/show，渲染 <div className={`toast ${show?'show':''}`}>{msg}</div>
// 组件里：const toast = useToast(); toast('✓ 已保存')
```

**光雾 `#mesh`**：把 `base-engine.js` 里的 canvas 绘制逻辑原样放进一个 `<MeshBackground/>` 组件的 `useEffect`（固定 5 团 + 顶部遮罩由 CSS 承担），切主题时重读 `--g1/2/3`。逻辑不变，仅换成 effect 生命周期。

---

## 代表封装示例

```tsx
// Button.tsx
type Props = { variant?: 'primary'|'ghost'; size?: 'md'|'sm'|'xs'; magnetic?: boolean }
  & React.ButtonHTMLAttributes<HTMLButtonElement>
export function Button({ variant='primary', size='md', magnetic, className='', ...p }: Props) {
  const ref = magnetic ? useMagnetic<HTMLButtonElement>() : undefined
  const cx = ['btn', variant==='primary'?'btn-p':'btn-g',
    size==='sm'?'btn-sm':size==='xs'?'btn-xs':'', magnetic?'mag':'', className].filter(Boolean).join(' ')
  return <button ref={ref} className={cx} {...p} />
}
```
```tsx
// ThemeDock.tsx
export function ThemeDock() {
  const { set, toggleMode } = useTheme()
  const [scheme, setScheme] = useState('nebula')
  const pick = (s: string) => { setScheme(s); set('scheme', s) }
  return (
    <div className="dock">
      <span className="lab">主题</span>
      {['nebula','ember','jade'].map(s =>
        <button key={s} className={`sw sw-${s} ${scheme===s?'on':''}`} onClick={() => pick(s)} />)}
      <span className="dv" /><button className="db" onClick={toggleMode}>🌙</button>
    </div>
  )
}
```

---

## Tailwind 工程怎么办

- **可以共存**：直接照上面的方式引入两份 base CSS，Tailwind 照常用于业务排版；本系统的组件类走 base CSS。**不要**把本系统重写成 Tailwind 工具类（会丢失 `color-mix`/玻璃/动效细节且难维护）。
- 若一定要在 Tailwind 里引用本系统色：在 `tailwind.config` 里把颜色指到 CSS 变量，例：`colors: { g1: 'var(--g1)', ink: 'var(--ink)', panel: 'var(--panel)' }`，这样 `text-ink`/`bg-panel` 等仍随主题变。但组件层建议仍用 base 类。

## Next / SSR 注意

- **防闪烁**：`<html data-mode>` 的初值在服务端就写死（如默认 `night`）；用户切换在客户端改属性。若做"跟随系统/记忆偏好"，用一段内联脚本在 `<head>` 首屏设置属性（避免水合闪烁）——注意本项目约定不使用持久化存储，若产品需要记忆偏好由业务侧决定。
- `'use client'`：带交互的封装组件（ThemeDock/Modal/Seg/带 Hook 的组件）标记为客户端组件；纯展示组件可留服务端。

## 落地自检

- [ ] 两份 base CSS 全局引入；`<html>` 有 `data-mode/data-scheme`
- [ ] 封装组件只渲染既有 class，无写死颜色/尺寸
- [ ] 交互用 Hooks（reveal/countup/magnetic/modal/toast/theme）
- [ ] 六主题（日夜×三色）都成立；`prefers-reduced-motion` 由 CSS 自动降级
- [ ] 升级设计只改 `base-*` 全局 CSS，组件不动

---

> 一句话：**样式全局引一次、类名照旧、交互换成 Hooks、组件做薄封装**。这样 React 工程与原生两例视觉完全一致，且改一处全站生效。
