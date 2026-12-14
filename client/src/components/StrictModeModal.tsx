import React from "react";
import { AppModal } from "./modal";

interface StrictModeModalProps {
  isOpen: boolean;
  onRequestClose?: () => void;
  shouldCloseOnOverlayClick?: boolean;
  shouldCloseOnEsc?: boolean;
  style?: any;
  contentLabel?: string;
  ariaHideApp?: boolean;
  children: React.ReactNode;
}

/**
 * 兼容层：原 StrictMode 延迟打开行为已收敛进 AppModal 的 deferOpen。
 * 存量调用（dialog / friends）API 不变；新代码请直接用 AppModal。
 */
export function StrictModeModal(props: StrictModeModalProps) {
  return <AppModal deferOpen {...props} />;
}
