import { useEffect, useState } from 'react';
import { useBackground } from '../context/BackgroundContext';

/**
 * 智能毛玻璃效果Hook
 * 背景图片激活时，卡片/分层类切换到不透明度更高的 -bg 变体确保可读性；
 * 其余玻璃类（nav/tag/dropdown/toast 等）CSS 自带背景适配，原样返回。
 * 玻璃类定义见 src/index.css；未在此映射的类名不要新造，先在 index.css 定义。
 */
const BACKGROUND_VARIANTS: Record<string, string> = {
  'glass-card': 'glass-layer-2-bg',
  'glass-layer-1': 'glass-layer-1-bg',
  'glass-layer-2': 'glass-layer-2-bg',
  'glass-layer-3': 'glass-layer-3-bg',
};

export const useGlassEffect = (baseClass: string) => {
  const { state } = useBackground();
  const [glassClass, setGlassClass] = useState(baseClass);

  useEffect(() => {
    if (state.enabled && state.isImageLoaded) {
      setGlassClass(BACKGROUND_VARIANTS[baseClass] ?? baseClass);
    } else {
      setGlassClass(baseClass);
    }
  }, [state.enabled, state.isImageLoaded, baseClass]);

  return glassClass;
};

/**
 * 毛玻璃层级常量
 */
export const GLASS_LAYERS = {
  LIGHT: 'glass-layer-1',      // 轻量级：90% 透明度，12px 模糊
  MEDIUM: 'glass-layer-2',     // 中等级：85% 透明度，16px 模糊
  STRONG: 'glass-layer-3',     // 强化级：80% 透明度，20px 模糊
  CARD: 'glass-card',          // 卡片：85% 透明度，16px 模糊
  NAV: 'nav-glass',            // 导航：80% 透明度，20px 模糊
  TAG: 'tag-enhanced'          // 标签：90% 透明度，12px 模糊
} as const;
