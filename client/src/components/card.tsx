import React from "react";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect";

/**
 * 统一 Card 容器 —— 全站卡片外壳的单一事实源。
 * 负责：毛玻璃底（随背景图自适应）、边框、圆角、阴影、过渡。
 * 不负责：内边距之外的内部布局（flex/尺寸/定位由调用方 className 给）。
 *
 * 用法：
 * - 普通卡片：<Card padding="md">…</Card>
 * - 链接卡片：<Card as="a" href={url} interactive>…</Card>
 * - 路由 Link 等无法换标签的场景：const cls = useCardClassName({ radius: "2xl" })
 *   再拼到 Link 的 className 上（feed_card 即此用法）。
 */

export interface CardStyleOptions {
  /** glass=毛玻璃底（默认）；plain=无底色，仅边框/圆角/阴影 */
  variant?: "glass" | "plain";
  /** xl=12px（--radius-card，默认）；2xl=16px（大卡片/弹窗级） */
  radius?: "xl" | "2xl";
  /** none=不加内边距（默认，内部自管）；md=p-4 */
  padding?: "none" | "md";
  /** hover 时阴影升一档 */
  interactive?: boolean;
  /** 强调态（如置顶）：品牌色边框 + ring + 大阴影，替代默认边框/阴影 */
  highlight?: boolean;
}

const RADIUS_CLASSES = {
  xl: "rounded-xl",
  "2xl": "rounded-2xl",
} as const;

const PADDING_CLASSES = {
  none: "",
  md: "p-4",
} as const;

/** 纯函数版：已持有 glassClass 时拼类名（供 useCardClassName 与 Card 共用） */
export function cardClassName(
  glassClass: string,
  { variant = "glass", radius = "xl", padding = "none", interactive = false, highlight = false }: CardStyleOptions = {},
): string {
  return [
    variant === "glass" ? glassClass : "",
    RADIUS_CLASSES[radius],
    PADDING_CLASSES[padding],
    "border",
    highlight
      ? "!border-theme/40 dark:!border-theme/30 shadow-enhanced-lg ring-2 ring-theme/15"
      : "border-line-subtle/60 shadow-enhanced",
    interactive && !highlight ? "hover:shadow-enhanced-lg" : "",
    "transition-all duration-300",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Hook 版：自带毛玻璃自适应，供 Link 等非 Card 标签的容器使用 */
export function useCardClassName(options: CardStyleOptions = {}): string {
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
  return cardClassName(glassClass, options);
}

export interface CardProps extends CardStyleOptions {
  as?: "div" | "a" | "article" | "section";
  href?: string;
  target?: string;
  rel?: string;
  title?: string;
  id?: string;
  className?: string;
  style?: React.CSSProperties;
  onClick?: (e: any) => void;
  children?: React.ReactNode;
}

export function Card({
  as: Tag = "div",
  variant,
  radius,
  padding,
  interactive,
  highlight,
  className = "",
  children,
  ...rest
}: CardProps) {
  const base = useCardClassName({ variant, radius, padding, interactive, highlight });
  return (
    <Tag className={`${base} ${className}`.trim()} {...rest}>
      {children}
    </Tag>
  );
}
