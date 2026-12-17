import { useBackground } from '../context/BackgroundContext';

/**
 * 智能毛玻璃效果Hook（三层规范见 glassmorphism-system.md，类定义在 src/index.css）
 *
 * 背景图片激活时，卡片/分层类切换到不透明度更高的 -bg 变体确保可读性；
 * 其余玻璃类（nav/tag/dropdown/pagination/toast 等）由 index.css 的
 * --glass-alpha-* token 随 --background-active 统一抬升，原样返回即可，
 * 静态写类名的地方（弹窗容器等）同样被 CSS 覆盖，不必逐个套 hook。
 * 同步派生而非 useState+useEffect：避免首帧先渲染低不透明档再跳变。
 */
const BACKGROUND_VARIANTS: Record<string, string> = {
  'glass-card': 'glass-layer-2-bg',
  'glass-layer-1': 'glass-layer-1-bg',
  'glass-layer-2': 'glass-layer-2-bg',
  'glass-layer-3': 'glass-layer-3-bg',
};

export const useGlassEffect = (baseClass: string) => {
  const { state } = useBackground();
  if (state.enabled && state.isImageLoaded) {
    return BACKGROUND_VARIANTS[baseClass] ?? baseClass;
  }
  return baseClass;
};

/**
 * 毛玻璃层级常量（alpha/blur 实际值以 index.css --glass-* token 为准）
 */
export const GLASS_LAYERS = {
  LIGHT: 'glass-layer-1',      // 轻量：按钮/次级面板，blur 12px
  MEDIUM: 'glass-layer-2',     // 中等：侧边栏/面板，blur 16px
  STRONG: 'glass-layer-3',     // 强化：弹窗，blur 20px
  CARD: 'glass-card',          // 卡片：layer-2 档，blur 16px
  NAV: 'nav-glass',            // 导航：blur 20px
  TAG: 'tag-enhanced'          // 标签：blur 12px
} as const;
