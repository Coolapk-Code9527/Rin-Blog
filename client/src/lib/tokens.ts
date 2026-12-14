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
  success: '#1E7A34',
  warning: '#B25E00',
  error: '#D70015',
  info: '#5856D6',
} as const;
