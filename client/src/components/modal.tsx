import React, { useEffect, useRef, useState } from "react";
import Modal from "react-modal";

/**
 * 统一弹窗底座 —— 全站唯一直接依赖 react-modal 的组件（main.tsx 的
 * setAppElement 初始化除外）。新弹窗一律用 AppModal / ResponsiveModal /
 * useGlobalDialog，不要再直接 import react-modal。
 *
 * 兼容层：StrictModeModal（deferOpen 行为）、ResponsiveModal（响应式外壳）
 * 均建立在本组件之上，旧 API 不变。
 * 样式对象（macOSModalStyles 等）与键盘/滚动锁定 hook 仍在 utils/modal-config。
 */

export interface AppModalProps {
  isOpen: boolean;
  onRequestClose?: () => void;
  shouldCloseOnOverlayClick?: boolean;
  shouldCloseOnEsc?: boolean;
  /** react-modal style 对象（content/overlay），通常传 modal-config 的预设 */
  style?: Modal.Styles;
  contentLabel?: string;
  ariaHideApp?: boolean;
  className?: string;
  overlayClassName?: string;
  /**
   * 延迟一帧打开，规避 React StrictMode 双重挂载下 react-modal 的重复注册。
   * 原 StrictModeModal 的行为；普通弹窗不需要。
   */
  deferOpen?: boolean;
  children: React.ReactNode;
}

export function AppModal({
  isOpen,
  onRequestClose,
  shouldCloseOnOverlayClick = true,
  shouldCloseOnEsc = true,
  style,
  contentLabel,
  ariaHideApp = false,
  className,
  overlayClassName,
  deferOpen = false,
  children,
}: AppModalProps) {
  const [internalIsOpen, setInternalIsOpen] = useState(false);
  const isFirstRender = useRef(true);
  const mountedRef = useRef(false);

  // deferOpen：延迟打开，避免 StrictMode 双重挂载问题（原 StrictModeModal 逻辑）
  useEffect(() => {
    if (!deferOpen) return;
    if (isOpen && !internalIsOpen) {
      const timer = setTimeout(() => {
        if (mountedRef.current) {
          setInternalIsOpen(true);
        }
      }, 0);
      return () => clearTimeout(timer);
    } else if (!isOpen && internalIsOpen) {
      setInternalIsOpen(false);
    }
  }, [deferOpen, isOpen, internalIsOpen]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  if (deferOpen && isFirstRender.current) {
    isFirstRender.current = false;
    if (process.env.NODE_ENV === "development") {
      // 开发环境延迟一帧再渲染
      setTimeout(() => {
        if (mountedRef.current && isOpen) {
          setInternalIsOpen(true);
        }
      }, 16);
      return null;
    }
  }

  const handleRequestClose = () => {
    if (deferOpen) setInternalIsOpen(false);
    onRequestClose?.();
  };

  return (
    <Modal
      isOpen={deferOpen ? internalIsOpen : isOpen}
      onRequestClose={handleRequestClose}
      shouldCloseOnOverlayClick={shouldCloseOnOverlayClick}
      shouldCloseOnEsc={shouldCloseOnEsc}
      style={style}
      contentLabel={contentLabel}
      ariaHideApp={ariaHideApp}
      className={className}
      overlayClassName={overlayClassName}
    >
      {children}
    </Modal>
  );
}

export default AppModal;
