import type { ReactNode } from "react";
import { InlineSpinner } from "./loading";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect";

/**
 * 按钮规范（token 地基）：
 * - variant: primary（品牌填充）/ secondary（玻璃描边）/ danger / success /
 *   warning / info（语义填充，白字 AA）/ ghost（无底色）
 * - selected: 选中态（切换类按钮）。传入即渲染 aria-pressed，
 *   视觉为品牌填充 + 内描边，未选中保持 variant 原样。
 * - 圆角 rounded-control(8px)，焦点环 ring-brand，触控高度 >=44px（--touch-min）。
 * 旧 API（title + secondary 布尔）保持兼容；新代码可用 children + variant。
 */
export type ButtonVariant =
    | 'primary' | 'secondary' | 'danger' | 'success' | 'warning' | 'info' | 'ghost';

const SELECTED_CLASS =
    'bg-brand text-white border border-brand hover:bg-brand-hover active:bg-brand-active shadow-enhanced ring-2 ring-brand/40 ring-inset';

function variantClass(variant: ButtonVariant, glassClass: string): string {
    switch (variant) {
        case 'primary':
            return 'bg-brand text-white border border-brand hover:bg-brand-hover active:bg-brand-active shadow-enhanced hover:shadow-enhanced-lg';
        case 'danger':
            return 'bg-danger text-white border border-danger hover:bg-danger-hover active:bg-danger-active shadow-enhanced hover:shadow-enhanced-lg';
        case 'success':
            return 'bg-success text-white border border-success hover:bg-success-hover active:bg-success-active shadow-enhanced hover:shadow-enhanced-lg';
        case 'warning':
            return 'bg-warning text-white border border-warning hover:bg-warning-hover active:bg-warning-active shadow-enhanced hover:shadow-enhanced-lg';
        case 'info':
            return 'bg-info text-white border border-info hover:bg-info-hover active:bg-info-active shadow-enhanced hover:shadow-enhanced-lg';
        case 'ghost':
            return 'text-ink-2 border border-transparent hover:text-brand-text hover:bg-brand/10 active:bg-brand/20';
        case 'secondary':
        default:
            return `${glassClass} text-ink-2 border border-line-subtle/60 hover:border-brand hover:text-brand-text hover:bg-brand/10 shadow-enhanced hover:shadow-enhanced-lg`;
    }
}

const BASE_CLASS =
    'text-nowrap rounded-control font-medium transition-all duration-base ease-out ' +
    'hover:-translate-y-0.5 active:translate-y-0 ' +
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 focus-visible:ring-offset-2 ' +
    'dark:focus-visible:ring-offset-gray-900 ' +
    'disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:translate-y-0 ' +
    'flex items-center justify-center gap-2';

export function Button({
    title,
    children,
    onClick,
    secondary = false,
    variant,
    selected,
    disabled = false,
    type = 'button',
    className = '',
    ariaLabel,
}: {
    title?: string;
    children?: ReactNode;
    onClick: () => void;
    secondary?: boolean;
    variant?: ButtonVariant;
    /** 切换类按钮选中态；传入（true/false）即输出 aria-pressed */
    selected?: boolean;
    disabled?: boolean;
    type?: 'button' | 'submit' | 'reset';
    className?: string;
    ariaLabel?: string;
}) {
    const glassClass = useGlassEffect(GLASS_LAYERS.LIGHT);
    const resolved = variant ?? (secondary ? 'secondary' : 'primary');

    return (
        <button
            type={type}
            onClick={onClick}
            disabled={disabled}
            aria-pressed={selected}
            aria-label={ariaLabel}
            className={`${selected ? SELECTED_CLASS : variantClass(resolved, glassClass)} ${BASE_CLASS} px-4 min-h-touch text-sm ${className}`}
        >
            {children ?? title}
        </button>
    );
}

export function ButtonWithLoading({
    title,
    children,
    onClick,
    loading,
    secondary = false,
    variant,
    selected,
    disabled = false,
    className = '',
}: {
    title?: string;
    children?: ReactNode;
    onClick: () => void;
    loading: boolean;
    secondary?: boolean;
    variant?: ButtonVariant;
    selected?: boolean;
    disabled?: boolean;
    className?: string;
}) {
    const glassClass = useGlassEffect(GLASS_LAYERS.LIGHT);
    const resolved = variant ?? (secondary ? 'secondary' : 'primary');
    const filled = selected || (resolved !== 'secondary' && resolved !== 'ghost');

    return (
        <button
            type="button"
            onClick={onClick}
            disabled={loading || disabled}
            aria-pressed={selected}
            aria-busy={loading || undefined}
            className={`${selected ? SELECTED_CLASS : variantClass(resolved, glassClass)} ${BASE_CLASS} px-4 min-h-touch text-sm disabled:opacity-60 ${className}`}
        >
            {loading && <InlineSpinner size="small" className={filled ? "text-white" : "text-current"} />}
            <span>{children ?? title}</span>
        </button>
    );
}

// 统一的图标按钮组件（title 同时作为 aria-label，图标本身对读屏隐藏）
export function IconButton({
    icon,
    onClick,
    title,
    variant = 'secondary',
    size = 'medium',
    selected,
    disabled = false,
    className = '',
}: {
    icon: string;
    onClick: () => void;
    title: string;
    variant?: ButtonVariant;
    size?: 'tiny' | 'small' | 'medium' | 'large';
    selected?: boolean;
    disabled?: boolean;
    className?: string;
}) {
    const glassClass = useGlassEffect('glass-clear');

    const sizeClasses = {
        tiny: 'w-6 h-6 text-xs',
        small: 'w-8 h-8 text-sm',
        medium: 'w-10 h-10 text-base',
        large: 'w-12 h-12 text-lg',
    };

    return (
        <button
            type="button"
            onClick={onClick}
            disabled={disabled}
            title={title}
            aria-label={title}
            aria-pressed={selected}
            className={`${sizeClasses[size]} ${selected ? SELECTED_CLASS : variantClass(variant, glassClass)} ${BASE_CLASS} hover:translate-y-0 [@media(pointer:coarse)]:min-w-touch [@media(pointer:coarse)]:min-h-touch ${className}`}
        >
            <i className={icon} aria-hidden="true"></i>
        </button>
    );
}

// 工具栏按钮组件 - 专用于写作界面工具栏
export function ToolbarButton({
    icon,
    onClick,
    title,
    variant = 'secondary',
    showText = false,
    text,
    selected,
    disabled = false,
    className = '',
}: {
    icon: string;
    onClick: () => void;
    title: string;
    variant?: ButtonVariant | 'purple';
    showText?: boolean;
    text?: string;
    selected?: boolean;
    disabled?: boolean;
    className?: string;
}) {
    const glassClass = useGlassEffect(GLASS_LAYERS.LIGHT);

    // purple 为历史变体（无对应语义 token），保留玻璃描边样式
    const purpleClass =
        `${glassClass} text-purple-700 dark:text-purple-300 hover:bg-purple-100 dark:hover:bg-purple-800/40 border border-purple-300 dark:border-purple-700 shadow-enhanced hover:shadow-enhanced-lg`;
    const variantCls = variant === 'purple' ? purpleClass : variantClass(variant, glassClass);

    return (
        <button
            type="button"
            onClick={onClick}
            title={title}
            aria-label={title}
            aria-pressed={selected}
            disabled={disabled}
            className={`${showText ? 'h-8 px-3' : 'w-8 h-8'} ${selected ? SELECTED_CLASS : variantCls} ${BASE_CLASS} [@media(pointer:coarse)]:min-w-touch [@media(pointer:coarse)]:min-h-touch ${className}`}
        >
            <i className={`${icon} text-base ${showText ? 'mr-1' : ''}`} aria-hidden="true"></i>
            {showText && text && <span className="text-sm hidden sm:inline">{text}</span>}
        </button>
    );
}
