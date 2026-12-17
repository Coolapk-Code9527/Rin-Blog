import React, { useEffect } from 'react';
import { useBackground } from '../context/BackgroundContext';

/**
 * 背景图层 + scrim 层（默认关，background.enabled 开启且图片加载成功才渲染）
 *
 * 层级与点击：背景层 fixed inset-0 zIndex 0、scrim fixed inset-0 z-0
 * （DOM 在后故压在背景层上），两者 pointer-events-none，内容在 App 里
 * relative z-10、顶栏 z-header，永不挡点击。
 * 背景层绝不能用负 z-index：#root 无独立层叠上下文，负层子元素按
 * CSS 绘制顺序画在 body 不透明底色（--bg-primary）之下，图片加载
 * 成功、opacity 1 也整页纯白（2026-12-17 实机+headless 像素复现）。
 * scrim 只压一层主题色（--glass-scrim-*）托底对比度，不带 backdrop-filter：
 * 全屏模糊 + 每张卡再模糊是双重模糊且滚动重绘最贵，卡片自身模糊足够。
 * --background-active 只在图片真加载后置 1，index.css 据此抬升全部玻璃
 * alpha；图片加载失败时保持 0，玻璃维持基础档、页面不被半成品状态影响。
 */
export const BackgroundManager = () => {
  const { state } = useBackground();

  if (!state.enabled || !state.url) {
    return null;
  }

  return (
    <div
      className="background-layer pointer-events-none"
      style={{
        position: 'fixed',
        inset: 0,
        // URL 里可能含引号/反斜杠，转义后再拼，避免 background-image 失效
        backgroundImage: `url("${state.url.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
        zIndex: 0,
        // 预加载成功才淡入；预加载失败/超时（error 已记录）也放行让 CSS
        // background 自己加载——图床大图慢网下 Image() 预加载可能超时，
        // 若一直 opacity:0，图片其实到了也永远看不见。玻璃抬升/scrim
        // 仍只认 isImageLoaded，失败时维持基础档。
        opacity: state.isImageLoaded || state.error ? 1 : 0,
        transition: 'opacity 0.5s ease-in-out',
      }}
      aria-hidden="true"
    />
  );
};

export const GlassOverlay = () => {
  const { state } = useBackground();
  const active = state.enabled && !!state.url && state.isImageLoaded;

  // 通知 index.css 背景状态（抬升玻璃 alpha）；卸载/关闭时清掉
  useEffect(() => {
    if (active) {
      document.documentElement.style.setProperty('--background-active', '1');
    } else {
      document.documentElement.style.removeProperty('--background-active');
    }
    return () => {
      document.documentElement.style.removeProperty('--background-active');
    };
  }, [active]);

  if (!active) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 pointer-events-none z-0 glass-background-desktop"
      aria-hidden="true"
    />
  );
};
