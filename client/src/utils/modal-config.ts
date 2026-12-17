/**
 * 弹窗系统统一配置
 * 解决层级混乱、定位不一致、样式不统一等问题
 */
import React from 'react';

// 统一的z-index层级管理（与 index.css --z-* 变量 / tailwind zIndex token 同步，改值三处一起改）
export const MODAL_Z_INDEX = {
  // 基础层级
  BASE: 10000,
  HEADER: 10050,          // 全局导航栏

  // 弹窗层级（按优先级递增）
  TOAST: 10100,           // 轻提示
  DROPDOWN: 10200,        // 下拉菜单
  MODAL: 10300,           // 普通弹窗
  DIALOG: 10400,          // 对话框
  MOBILE_MENU: 10450,     // 移动端菜单
  DRAWER: 10500,          // 抽屉/侧边栏（全局遮罩）
  NESTED_DIALOG: 10600,   // 嵌套弹窗（FileManager内部弹窗）
  PREVIEW: 10700,         // 文件预览
  LIGHTBOX: 10800,        // 图片灯箱
  LOADING: 10900,         // 全局加载
  CRITICAL: 11000,        // 关键弹窗（如错误提示）
} as const;

// 定义z-index联合类型
type ZIndexValue = typeof MODAL_Z_INDEX[keyof typeof MODAL_Z_INDEX] | typeof RESPONSIVE_Z_INDEX.MOBILE[keyof typeof RESPONSIVE_Z_INDEX.MOBILE];

// macOS风格弹窗的统一样式配置
export const macOSModalStyles = {
  content: {
    position: 'static' as const, // 使用static，完全依赖flex容器定位
    padding: '0',
    border: 'none',
    borderRadius: '16px',
    background: 'transparent',
    outline: 'none',
    overflow: 'visible',
    maxWidth: '500px',
    width: '90vw',
    minWidth: '320px',
    maxHeight: '90vh',
    // 移除所有可能影响定位的属性，让动画自然进行
    top: 'auto',
    left: 'auto',
    right: 'auto',
    bottom: 'auto',
    marginRight: '0',
    // 不设置transform，让CSS动画控制
  },
  overlay: {
    position: 'fixed' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    // 移除 backdropFilter 避免与内容的毛玻璃效果冲突
    zIndex: MODAL_Z_INDEX.MODAL as ZIndexValue,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    // 确保完全覆盖屏幕
    width: '100vw',
    height: '100vh',
    // 防止滚动
    overflow: 'hidden',
  }
};

// 大尺寸弹窗样式（如文件管理器）
export const macOSLargeModalStyles = {
  ...macOSModalStyles,
  content: {
    ...macOSModalStyles.content,
    maxWidth: '90vw',
    maxHeight: '90vh',
    width: 'auto',
    height: 'auto',
    minWidth: '600px', // 确保文件管理器有足够宽度
  }
};

// 确认对话框样式（使用关键层级，确保在所有模态框之上）
export const macOSDialogStyles = {
  ...macOSModalStyles,
  overlay: {
    ...macOSModalStyles.overlay,
    zIndex: MODAL_Z_INDEX.CRITICAL as ZIndexValue,
  }
};

// 关键提示弹窗样式（超高层级，确保在所有弹窗之上）
export const macOSCriticalStyles = {
  ...macOSModalStyles,
  overlay: {
    ...macOSModalStyles.overlay,
    zIndex: (MODAL_Z_INDEX.CRITICAL + 100) as ZIndexValue,
  }
};

// 文件选择器响应式弹窗样式 - 移动端友好的文件选择
export const fileSelectorResponsiveModalStyles = {
  ...macOSModalStyles,
  content: {
    ...macOSModalStyles.content,
    // 桌面端优化尺寸
    maxWidth: '1000px',
    width: '80vw',
    maxHeight: '70vh',
    height: 'auto',
    minWidth: '320px', // 移除600px限制，使用更小的最小宽度
    minHeight: '400px',
  },
  overlay: {
    ...macOSModalStyles.overlay,
    // 文件选择器使用稍浅的遮罩，突出内容
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
  }
};

// 全屏预览样式（如图片预览）
export const macOSFullscreenModalStyles = {
  content: {
    position: 'static' as const,
    padding: '0',
    border: 'none',
    background: 'transparent',
    outline: 'none',
    overflow: 'visible',
    width: '100vw',
    height: '100vh',
    maxWidth: 'none',
    maxHeight: 'none',
    top: 'auto',
    left: 'auto',
    right: 'auto',
    bottom: 'auto',
    marginRight: '0',
    // 不设置transform，让CSS动画控制
  },
  overlay: {
    position: 'fixed' as const,
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.9)',
    backdropFilter: 'blur(20px)',
    zIndex: MODAL_Z_INDEX.PREVIEW as ZIndexValue,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100vw',
    height: '100vh',
    overflow: 'hidden',
  }
};

// 统一的弹窗容器样式类名
export const MODAL_CONTAINER_CLASSES = {
  // 标准弹窗容器 - 使用统一的毛玻璃系统和自定义动画
  standard: `
    glass-layer-3
    shadow-enhanced-2xl
    rounded-2xl
    p-6
    w-full
    animate-modalEnter
  `,

  // 大尺寸弹窗容器 - 使用统一的毛玻璃系统和自定义动画
  large: `
    glass-layer-3
    rounded-2xl
    shadow-enhanced-2xl
    overflow-hidden
    flex
    flex-col
    animate-modalEnter
  `,

  // 文件选择器专用容器 - 针对插入文件场景优化
  fileSelector: `
    glass-layer-3
    rounded-2xl
    shadow-enhanced-2xl
    overflow-hidden
    flex
    flex-col
    animate-modalEnter
    h-full
    max-h-full
  `,

  // 全屏预览容器
  fullscreen: `
    w-full
    h-full
    flex
    items-center
    justify-center
    animate-fadeIn
  `
};

// 增强的键盘事件处理

// data-focus-skip：全屏遮罩等鼠标专用元素不进 Tab 序/初始焦点
const FOCUSABLE_SELECTOR =
  'button:not([disabled]):not([tabindex="-1"]):not([data-focus-skip]), [href]:not([tabindex="-1"]):not([data-focus-skip]), input:not([disabled]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"]):not([data-focus-skip])';

/**
 * 取最上层（DOM 顺序最后且可见）的弹窗。多个弹窗叠开时
 * querySelector 只会抓到第一个（最底层），焦点陷阱与初始焦点
 * 就会落到被遮住的弹窗上；react-modal 的 portal 按打开顺序追加，
 * 故取最后一个可见的。
 */
export function findTopmostModal(root: ParentNode = document): HTMLElement | null {
  const modals = Array.from(
    root.querySelectorAll<HTMLElement>('.ReactModal__Content, [role="dialog"]')
  ).filter((el) => el.getClientRects().length > 0);
  return modals.length > 0 ? modals[modals.length - 1] : null;
}

/** 焦点是否落在自带 Enter/Space 激活语义的元素上（按钮/链接/表单控件等） */
export function isInteractiveTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY'].includes(target.tagName)) return true;
  const role = target.getAttribute('role');
  return role === 'button' || role === 'link' || role === 'menuitem' || role === 'option' || role === 'tab';
}

// 已打开弹窗的键盘处理栈：只有栈顶（最后打开）处理 Esc/Enter/Tab，
// 叠开时不会一次按键触发多层。回调走 ref，effect 只随 isOpen 变化，
// 避免内联回调每次渲染重注册把自己顶到栈顶、或反复抢初始焦点。
const modalKeyboardStack: object[] = [];

export const useModalKeyboard = (
  isOpen: boolean,
  onClose: () => void,
  onConfirm?: () => void,
  disabled?: boolean,
  options?: {
    enableTabNavigation?: boolean;
    enableArrowNavigation?: boolean;
    trapFocus?: boolean;
  }
) => {
  const {
    enableTabNavigation = true,
    enableArrowNavigation = false,
    trapFocus = true
  } = options || {};

  const tokenRef = React.useRef<object>({});
  const callbacksRef = React.useRef({ onClose, onConfirm, disabled });
  callbacksRef.current = { onClose, onConfirm, disabled };

  React.useEffect(() => {
    if (!isOpen) return;
    const token = tokenRef.current;
    modalKeyboardStack.push(token);
    const isTopmost = () => modalKeyboardStack[modalKeyboardStack.length - 1] === token;
    // 关闭后把焦点还给打开弹窗的元素（体感批）：此前关掉 AI 抽屉/
    // 移动菜单焦点落回 body，键盘用户要从页首重新 Tab。
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isTopmost()) return;
      const { onClose, onConfirm, disabled } = callbacksRef.current;
      if (disabled) return;
      const modal = findTopmostModal();

      switch (event.key) {
        case 'Escape':
          event.preventDefault();
          event.stopPropagation();
          onClose();
          break;

        case 'Enter':
          // 焦点在取消/确认等按钮或表单控件上时不拦截：Enter 应激活
          // 当前聚焦的元素。此前无条件 onConfirm，Tab 到「取消」再按
          // Enter 反而执行确认，取消被绕过。
          if (onConfirm && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
              && !isInteractiveTarget(event.target)) {
            event.preventDefault();
            event.stopPropagation();
            onConfirm();
          }
          break;

        case 'Tab':
          if (enableTabNavigation && trapFocus && modal) {
            const focusableElements = Array.from(
              modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
            ).filter((el) => el.getClientRects().length > 0);
            if (focusableElements.length === 0) {
              event.preventDefault();
              break;
            }
            const firstElement = focusableElements[0];
            const lastElement = focusableElements[focusableElements.length - 1];
            const active = document.activeElement as HTMLElement | null;

            if (!active || !modal.contains(active)) {
              // 焦点已跑到弹窗外（或从未进来）：拉回弹窗内
              event.preventDefault();
              (event.shiftKey ? lastElement : firstElement).focus();
            } else if (event.shiftKey && active === firstElement) {
              event.preventDefault();
              lastElement.focus();
            } else if (!event.shiftKey && active === lastElement) {
              event.preventDefault();
              firstElement.focus();
            }
          }
          break;

        case 'ArrowUp':
        case 'ArrowDown':
          if (enableArrowNavigation && modal) {
            event.preventDefault();
            const focusableElements = Array.from(
              modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
            ).filter((el) => el.getClientRects().length > 0);
            const currentIndex = focusableElements.indexOf(document.activeElement as HTMLElement);
            if (currentIndex !== -1 && focusableElements.length > 0) {
              const nextIndex = event.key === 'ArrowDown'
                ? (currentIndex + 1) % focusableElements.length
                : (currentIndex - 1 + focusableElements.length) % focusableElements.length;
              focusableElements[nextIndex]?.focus();
            }
          }
          break;
      }
    };

    // 使用捕获阶段确保事件被正确处理
    document.addEventListener('keydown', handleKeyDown, true);

    // 设置初始焦点：优先弹窗内标了 data-autofocus 的元素（助手输入框/
    // 生图提示词/关闭钮），否则第一个可聚焦元素；遮罩类元素标
    // data-focus-skip 跳过，避免初始焦点落在全屏遮罩按钮上。
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    if (trapFocus) {
      focusTimer = setTimeout(() => {
        if (!isTopmost()) return;
        const modal = findTopmostModal();
        // 焦点已在该弹窗内（如用户先 Tab）则不抢
        if (modal && !modal.contains(document.activeElement)) {
          const target = modal.querySelector<HTMLElement>('[data-autofocus]')
            ?? Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
              .find((el) => !el.hasAttribute('data-focus-skip') && el.getClientRects().length > 0);
          target?.focus();
        }
      }, 100);
    }

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      if (focusTimer) clearTimeout(focusTimer);
      const idx = modalKeyboardStack.indexOf(token);
      if (idx !== -1) modalKeyboardStack.splice(idx, 1);
      // 恢复焦点：仅当焦点已随弹窗卸载落回 body/已移除元素时才还，
      // 用户已主动点到别处则不抢。叠开弹窗时下层仍在栈中，焦点
      // 还给打开上层的那一层元素同样成立。
      const active = document.activeElement as HTMLElement | null;
      if (previouslyFocused && previouslyFocused !== document.body
          && document.contains(previouslyFocused)
          && (!active || active === document.body || !document.contains(active))) {
        previouslyFocused.focus();
      }
    };
  }, [isOpen, enableTabNavigation, enableArrowNavigation, trapFocus]);
};

// 弹窗打开时的body处理
export const useModalBodyLock = (isOpen: boolean) => {
  React.useEffect(() => {
    if (isOpen) {
      // 防止背景滚动
      const originalStyle = window.getComputedStyle(document.body).overflow;
      document.body.style.overflow = 'hidden';
      document.body.classList.add('modal-open');
      
      return () => {
        document.body.style.overflow = originalStyle;
        document.body.classList.remove('modal-open');
      };
    }
  }, [isOpen]);
};

// macOS风格的弹窗动画配置
export const MODAL_ANIMATIONS = {
  // 标准弹窗动画（从中心缩放）
  MODAL: {
    enter: 'animate-modalEnter',
    exit: 'animate-modalExit'
  },
  // 下拉菜单动画（从上方滑入）
  DROPDOWN: {
    enter: 'animate-slideDown',
    exit: 'animate-slideUp'
  },
  // 侧边栏动画（从侧边滑入）
  DRAWER: {
    enter: 'animate-slideInRight',
    exit: 'animate-slideOutRight'
  },
  // Toast通知动画（从右侧滑入）
  TOAST: {
    enter: 'animate-slideInRight',
    exit: 'animate-slideOutRight'
  },
  // 淡入淡出动画（用于遮罩层）
  FADE: {
    enter: 'animate-fadeIn',
    exit: 'animate-fadeOut'
  },
  // 弹性动画（用于重要提示）
  BOUNCE: {
    enter: 'animate-bounceIn',
    exit: 'animate-bounceOut'
  }
} as const;

// 动画持续时间配置（毫秒）
export const ANIMATION_DURATION = {
  FAST: 150,
  NORMAL: 250,
  SLOW: 350,
  EXTRA_SLOW: 500
} as const;

// 缓动函数配置
export const EASING = {
  // macOS标准缓动
  EASE_OUT: 'cubic-bezier(0.25, 0.46, 0.45, 0.94)',
  EASE_IN_OUT: 'cubic-bezier(0.645, 0.045, 0.355, 1)',
  // 弹性缓动
  SPRING: 'cubic-bezier(0.175, 0.885, 0.32, 1.275)',
  // 快速缓动
  SHARP: 'cubic-bezier(0.4, 0, 0.2, 1)'
} as const;

// 响应式层级管理配置
export const RESPONSIVE_Z_INDEX = {
  // 移动端专用层级（优化性能，使用较低的z-index值）
  MOBILE: {
    HEADER: 1000,           // 移动端导航栏
    DROPDOWN: 1100,         // 移动端下拉菜单
    MOBILE_MENU: 1200,      // 移动端菜单
    DRAWER: 1300,           // 移动端抽屉
    MODAL: 1400,            // 移动端弹窗
    DIALOG: 1420,           // 移动端对话框
    NESTED_DIALOG: 1440,    // 移动端嵌套弹窗
    PREVIEW: 1460,          // 移动端文件预览
    LIGHTBOX: 1480,         // 移动端图片灯箱
    TOAST: 1500,            // 移动端提示
    LOADING: 1600,          // 移动端加载
    CRITICAL: 1700,         // 移动端关键弹窗
  },

  // 桌面端使用标准层级
  DESKTOP: MODAL_Z_INDEX,

  // 响应式断点
  BREAKPOINTS: {
    MOBILE: 768,            // 小于768px使用移动端层级
    TABLET: 1024,           // 768-1024px使用标准层级
    DESKTOP: 1024,          // 大于1024px使用标准层级
  }
} as const;

// 获取当前设备类型的层级配置
export const getCurrentZIndex = (component: keyof typeof MODAL_Z_INDEX) => {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < RESPONSIVE_Z_INDEX.BREAKPOINTS.MOBILE;

  if (isMobile && component in RESPONSIVE_Z_INDEX.MOBILE) {
    return RESPONSIVE_Z_INDEX.MOBILE[component as keyof typeof RESPONSIVE_Z_INDEX.MOBILE];
  }

  return MODAL_Z_INDEX[component];
};

// 响应式层级管理Hook
export const useResponsiveZIndex = (component: keyof typeof MODAL_Z_INDEX) => {
  const [zIndex, setZIndex] = React.useState(() => getCurrentZIndex(component));

  React.useEffect(() => {
    const updateZIndex = () => {
      setZIndex(getCurrentZIndex(component));
    };

    // 监听窗口大小变化
    window.addEventListener('resize', updateZIndex);
    return () => window.removeEventListener('resize', updateZIndex);
  }, [component]);

  return zIndex;
};
