/** @type {import('tailwindcss').Config} */
/**
 * 设计 Token 单一事实源 = src/index.css 的 CSS 变量（RGB 通道）。
 * 本文件只引用变量，不写色值；深色模式只改变量值，类名不变。
 * 命名：brand/success/warning/error(=danger)/info 含 -hover/-active/-light/-dark/-text；
 * surface/ink/line 为表面/文字/边框语义名；theme* 为旧名兼容别名（指向 brand）。
 * 新代码请用语义名：bg-brand、text-brand-text、border-line-subtle、text-ink-2 等。
 */
const v = (name: string) => `rgb(var(--${name}-rgb) / <alpha-value>)`;

export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: ['selector', '[data-color-mode="dark"]'],
  theme: {
    extend: {
      // xs 断点（大屏手机/小平板竖屏）：此前未定义，xs: 类被 Tailwind 静默丢弃
      screens: {
        xs: '480px',
      },
      colors: {
        // 品牌色（填充色配白字 AA；text 版随深浅切换）
        brand: v('brand'),
        'brand-hover': v('brand-hover'),
        'brand-active': v('brand-active'),
        'brand-light': v('brand-light'),
        'brand-dark': v('brand-dark'),
        'brand-text': v('brand-text'),
        'brand-text-hover': v('brand-text-hover'),
        // 旧名别名（存量 bg-theme/border-theme/ring-theme 等继续可用）
        theme: v('brand'),
        'theme-hover': v('brand-hover'),
        'theme-active': v('brand-active'),
        'theme-light': v('brand-light'),
        'theme-dark': v('brand-dark'),

        // 语义色（含 hover/active，补此前未定义的 bg-*-hover/active 静默失效）
        success: v('success'),
        'success-hover': v('success-hover'),
        'success-active': v('success-active'),
        'success-light': v('success-light'),
        'success-dark': v('success-dark'),
        'success-text': v('success-text'),
        warning: v('warning'),
        'warning-hover': v('warning-hover'),
        'warning-active': v('warning-active'),
        'warning-light': v('warning-light'),
        'warning-dark': v('warning-dark'),
        'warning-text': v('warning-text'),
        error: v('error'),
        'error-hover': v('error-hover'),
        'error-active': v('error-active'),
        'error-light': v('error-light'),
        'error-dark': v('error-dark'),
        'error-text': v('error-text'),
        // danger 为 error 别名（新代码可用 bg-danger）
        danger: v('error'),
        'danger-hover': v('error-hover'),
        'danger-active': v('error-active'),
        'danger-light': v('error-light'),
        'danger-dark': v('error-dark'),
        'danger-text': v('error-text'),
        info: v('info'),
        'info-hover': v('info-hover'),
        'info-active': v('info-active'),
        'info-light': v('info-light'),
        'info-dark': v('info-dark'),
        'info-text': v('info-text'),

        // 表面 / 文字 / 边框（深色只改变量，免 dark: 双写）
        surface: v('surface'),
        'surface-secondary': v('surface-secondary'),
        'surface-elevated': v('surface-elevated'),
        'surface-overlay': v('surface-overlay'),
        ink: v('text-1'),
        'ink-2': v('text-2'),
        'ink-3': v('text-3'),
        'ink-disabled': v('text-disabled'),
        // border-line-subtle/60 收编原 border-neutral-200/60 dark:border-neutral-700/60
        line: v('line'),
        'line-subtle': v('line-subtle'),
        'border-subtle': v('line-subtle'),
        // 玻璃拟态底色（配合 /alpha 使用，如 bg-glass/60）
        glass: v('glass'),
        control: v('control'),
        'control-hover': v('control-hover'),
        'control-placeholder': v('control-placeholder'),

        // 旧背景名别名
        background: {
          light: v('surface'),
          dark: v('surface'),
          'secondary-light': v('surface-secondary'),
          'secondary-dark': v('surface-secondary'),
          'tertiary-light': v('surface-elevated'),
          'tertiary-dark': v('surface-elevated'),
        },
        dark: '#1F2937',
        neutral: {
          50: '#F9FAFB',
          100: '#F3F4F6',
          200: '#E5E7EB',
          300: '#D1D5DB',
          400: '#9CA3AF',
          500: '#6B7280',
          600: '#4B5563',
          700: '#374151',
          800: '#1F2937',
          900: '#111827',
        },
      },
      borderRadius: {
        control: 'var(--radius-control)', // 8px 按钮/输入
        card: 'var(--radius-card)',       // 12px 卡片
        modal: 'var(--radius-modal)',     // 16px 弹窗
        pill: 'var(--radius-pill)',
      },
      boxShadow: {
        // 四档 enhanced（变量随深浅切换；含此前未定义的 enhanced-2xl）
        enhanced: 'var(--shadow-enhanced)',
        'enhanced-lg': 'var(--shadow-enhanced-lg)',
        'enhanced-xl': 'var(--shadow-enhanced-xl)',
        'enhanced-2xl': 'var(--shadow-enhanced-2xl)',
      },
      zIndex: {
        raised: 'var(--z-raised)',
        sticky: 'var(--z-sticky)',
        header: 'var(--z-header)',
        toast: 'var(--z-toast)',
        dropdown: 'var(--z-dropdown)',
        modal: 'var(--z-modal)',
        dialog: 'var(--z-dialog)',
        'nested-dialog': 'var(--z-nested-dialog)',
        preview: 'var(--z-preview)',
        'mobile-menu': 'var(--z-mobile-menu)',
        'mobile-menu-panel': 'var(--z-mobile-menu-panel)',
        drawer: 'var(--z-drawer)',
        lightbox: 'var(--z-lightbox)',
        loading: 'var(--z-loading)',
        critical: 'var(--z-critical)',
      },
      spacing: {
        page: 'var(--space-page)',
        card: 'var(--space-card)',
        'control-x': 'var(--space-control-x)',
        'control-y': 'var(--space-control-y)',
        touch: 'var(--touch-min)', // 44px 最小触控目标
      },
      minWidth: { touch: 'var(--touch-min)' },
      minHeight: { touch: 'var(--touch-min)' },
      fontSize: {
        caption: ['10px', { lineHeight: '14px' }],
      },
      transitionDuration: {
        fast: 'var(--duration-fast)',
        base: 'var(--duration-base)',
        slow: 'var(--duration-slow)',
      },
      transitionProperty: {
        height: 'height',
        width: 'width',
        spacing: 'margin, padding',
      },
      animation: {
        'gradient-x': 'gradient-x 10s ease infinite',
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
      keyframes: {
        'gradient-x': {
          '0%, 100%': {
            'background-size': '200% 200%',
            'background-position': 'left center',
          },
          '50%': {
            'background-size': '200% 200%',
            'background-position': 'right center',
          },
        },
      },
    },
  },
  safelist: [
    // 动态拼接/旧代码依赖的主题类，确保生成
    'bg-theme/10',
    'bg-theme/20',
    'bg-brand/10',
    'bg-brand/20',
    'text-theme',
    'text-brand-text',
    'border-theme/30',
    'border-theme/25',
    'border-line-subtle/60',
    'hover:text-theme',
    'hover:text-brand-text',
    'dark:hover:text-theme',
    'hover:bg-theme/10',
    'dark:bg-theme/20',
    'dark:border-theme/25',
    'shadow-enhanced',
    'shadow-enhanced-lg',
    'shadow-enhanced-xl',
    'shadow-enhanced-2xl',
    'hover:shadow-enhanced-lg',
  ],
  plugins: [
    require('@tailwindcss/typography'),
  ],
};
