import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { MacOSSpinner } from "./loading";
import { Button } from "./button";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect";

/**
 * 加载 / 空 / 错误三态统一组件（token 地基）。
 * 用法：列表或区块请求时按状态三选一渲染，禁止再手拼转圈/“暂无”/报错：
 *   if (isLoading) return <LoadingState />;
 *   if (error) return <ErrorState error={error} onRetry={refetch} />;
 *   if (!data?.length) return <EmptyState title="暂无文章" />;
 * 错误对象只提取 message 展示，绝不直渲染 Error 对象（会整页崩）。
 */

function StateShell({
    children,
    className = '',
    compact = false,
    role,
}: {
    children: ReactNode;
    className?: string;
    compact?: boolean;
    role?: 'status' | 'alert';
}) {
    const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
    return (
        <div
            role={role}
            aria-live={role === 'status' ? 'polite' : undefined}
            className={`${glassClass} border border-line-subtle/60 rounded-card shadow-enhanced ` +
                `flex flex-col items-center justify-center text-center gap-3 ` +
                `${compact ? 'py-6 px-4' : 'py-12 px-6'} ${className}`}
        >
            {children}
        </div>
    );
}

export function LoadingState({
    label,
    className,
    compact,
}: {
    label?: string;
    className?: string;
    compact?: boolean;
}) {
    const { t } = useTranslation();
    return (
        <StateShell className={className} compact={compact} role="status">
            <MacOSSpinner size={compact ? 'small' : 'medium'} />
            <p className="text-sm text-ink-3">{label ?? t('loading', { defaultValue: '加载中' })}</p>
        </StateShell>
    );
}

export function EmptyState({
    title,
    description,
    icon = 'ri-inbox-line',
    action,
    className,
    compact,
}: {
    title?: string;
    description?: string;
    /** remixicon 类名 */
    icon?: string;
    action?: ReactNode;
    className?: string;
    compact?: boolean;
}) {
    const { t } = useTranslation();
    return (
        <StateShell className={className} compact={compact}>
            <i className={`${icon} text-3xl text-ink-3`} aria-hidden="true" />
            <p className="text-base font-medium text-ink">
                {title ?? t('states.empty', { defaultValue: '暂无内容' })}
            </p>
            {description && <p className="text-sm text-ink-3 max-w-sm">{description}</p>}
            {action}
        </StateShell>
    );
}

/** 安全提取错误文案：Error 取 message，字符串直用，其余给通用文案 */
export function errorMessage(error: unknown, fallback: string): string {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === 'string' && error) return error;
    return fallback;
}

export function ErrorState({
    error,
    title,
    description,
    onRetry,
    retryLabel,
    className,
    compact,
}: {
    error?: unknown;
    title?: string;
    description?: string;
    onRetry?: () => void;
    retryLabel?: string;
    className?: string;
    compact?: boolean;
}) {
    const { t } = useTranslation();
    const message = description
        ?? errorMessage(error, t('error.network', { defaultValue: '网络错误，请重试' }));
    return (
        <StateShell className={className} compact={compact} role="alert">
            <i className="ri-error-warning-line text-3xl text-error-text" aria-hidden="true" />
            <p className="text-base font-medium text-ink">
                {title ?? t('states.error', { defaultValue: '加载失败' })}
            </p>
            <p className="text-sm text-ink-3 max-w-sm break-words">{message}</p>
            {onRetry && (
                <Button onClick={onRetry} variant="secondary">
                    <i className="ri-refresh-line" aria-hidden="true" />
                    {retryLabel ?? t('reload', { defaultValue: '重试' })}
                </Button>
            )}
        </StateShell>
    );
}
