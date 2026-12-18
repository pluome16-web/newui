import type { Config } from 'tailwindcss';

// Player-facing theme = Nova iGaming Design System.
// Electric Teal primary accent, Royal Gold for VIP/third-party, near-black
// surface ladder. Numerics use JetBrains Mono; body uses DM Sans; display
// headings use Rajdhani.
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#16E0C4', // Nova accent-primary (Electric Teal)
          dark: '#0FC3AB',    // accent-primary-press
        },
        gold: {
          DEFAULT: '#F5B130',
          dark: '#D8920F',
        },
        // Surface ladder
        ink: '#0B0E17',       // bg-base
        sunken: '#070A12',    // bg-sunken
        panel: '#121829',     // surface-1
        panel2: '#1A2236',    // surface-2
        panel3: '#222C45',    // surface-3
        // Text ramp
        nova: {
          primary: '#F3F6FC',
          secondary: '#8A92A6',
          tertiary: '#596079',
        },
        // Semantic
        success: '#3DDC84',
        danger: '#FF4D5E',
        warning: '#F5B130',
        info: '#5B9DFF',
      },
      // 圆角档位读换肤层的形状令牌(`globals.css` 换肤层,PRD 2026-09-19-player-skin-switcher)。
      // **兜底值必须等于 Tailwind 原值**:后台与没挂 `data-mood` 的地方靠它保持原样。
      // `full` / `md` / `sm` / 默认 `rounded` 不映射 —— 胶囊、头像、圆点四档气质都不变。
      borderRadius: {
        lg: 'var(--au-r-lg, 0.5rem)',
        xl: 'var(--au-r-xl, 0.75rem)',
        '2xl': 'var(--au-r-2xl, 1rem)',
        '3xl': 'var(--au-r-3xl, 1.5rem)',
        // 胶囊(顶栏 / 按钮 / 分段 / 标签):硬朗档收成 6px。正圆(头像 / 圆点 / 进度条)继续用 rounded-full。
        pill: 'var(--au-r-pill, 9999px)',
      },
      // 描边粗细:`border` 类读 `--au-bw`(硬朗档 1.5px),兜底 1px = Tailwind 原值。
      borderWidth: {
        DEFAULT: 'var(--au-bw, 1px)',
      },
      fontFamily: {
        // 首项读正文字体变量(换肤的字体维度覆盖它),其后的回退与原来一致。
        sans: ['var(--font-body)', 'DM Sans', 'ui-sans-serif', 'system-ui', 'PingFang SC', 'Microsoft YaHei', 'sans-serif'],
        display: ['Rajdhani', 'DM Sans', 'sans-serif'],
        mono: ['JetBrains Mono', 'ui-monospace', 'monospace'],
      },
    },
  },
  plugins: [],
};

export default config;
