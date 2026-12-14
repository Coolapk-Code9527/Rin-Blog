/**
 * 设计 Token 的 JS 镜像 —— 仅供无法使用 CSS 变量的场景
 * （canvas fillStyle、SVG fill 属性、Monaco/react-select 等第三方主题对象）。
 * 单一事实源仍是 src/index.css 的 CSS 变量；改色时两处同步。
 * 普通组件请用 Tailwind 语义类（bg-brand / text-brand-text / border-line-subtle）。
 */
export const TOKENS = {
  /** 品牌填充色（白字对比度 5.04，AA） */
  brand: '#006FCE',
  brandHover: '#005FB0',
  brandActive: '#005092',
  /** 仅装饰/渐变，勿配白字 */
  brandLight: '#339FFF',
  /** 深色模式品牌文字色（深底对比度 7.21） */
  brandTextDark: '#4DA3FF',
  /** 品牌浅色调（react-select primary75/50/25 等第三方主题的阶梯色） */
  brandTint75: '#4D9BE0',
  brandTint50: '#99C7EE',
  brandTint25: '#E0EEFA',
  success: '#1E7A34',
  warning: '#B25E00',
  error: '#D70015',
  info: '#5856D6',

  /** 表面 / 文字 / 边框（与 index.css --surface-rgb 等对应） */
  surface: '#FFFFFF',
  surfaceSecondary: '#F2F2F7',
  surfaceDark: '#0D1117',
  surfaceElevatedDark: '#1C2128',
  ink: '#000000',
  inkDark: '#F0F6FC',
  /** 次级文字（--text-3-rgb / 深色值） */
  text3: '#6B7280',
  text3Dark: '#8B949E',
  textDisabled: '#9CA3AF',
  /** 边框（--line-subtle-rgb / --line-rgb 及深色值） */
  lineSubtle: '#E5E7EB',
  lineSubtleDark: '#374151',
  line: '#D1D5DB',
  lineDark: '#4B5563',

  /** 中性色阶（与 index.css --neutral-* / tailwind neutral 对应，供第三方主题 neutral0-90） */
  neutral50: '#F9FAFB',
  neutral100: '#F3F4F6',
  neutral200: '#E5E7EB',
  neutral300: '#D1D5DB',
  neutral400: '#9CA3AF',
  neutral500: '#6B7280',
  neutral600: '#4B5563',
  neutral700: '#374151',
  neutral800: '#1F2937',
  neutral900: '#111827',

  /** 代码块底色（markdown 代码容器，浅/深） */
  codeBgLight: '#F3F4F6',
  codeBgDark: '#23272F',
  codeBgDarkAlt: '#2D3748',
} as const;
