import {Link} from "wouter";
import {useTranslation} from "react-i18next";
import {HashTag} from "./hashtag";
import React, { useMemo, useCallback } from "react";
import { useCardClassName } from "./card";
import { TOKENS } from "../lib/tokens";
import { ViewMode } from "./view_toggle";
import { generateGradient, generateGradientCSS } from '../utils/placeholderUtils';
import { formatDate, formatDateTime } from '../utils/date';

// 定义FeedCard组件的props类型
interface FeedCardProps {
    id: string;
    avatar?: string;
    draft?: number;
    listed?: number;
    top?: number;
    title: string;
    summary: string;
    hashtags: { id: number; name: string }[];
    createdAt: Date;
    updatedAt: Date;
    pv?: number;
    uv?: number;
    coverWidth?: number;
    coverHeight?: number;
    viewMode?: ViewMode;
}

function FeedCardComponent({ id, title, avatar, draft, listed, top, summary, hashtags, createdAt, updatedAt, pv, uv, coverWidth, coverHeight, viewMode = 'grid' }: FeedCardProps) {
    const { t, i18n } = useTranslation();
    const [imageLoaded, setImageLoaded] = React.useState(false);
    const [imageError, setImageError] = React.useState(false);

    // 统一 Card 容器（置顶走 highlight 强调态）
    const cardClass = useCardClassName({ radius: '2xl', highlight: top === 1 });

    // 移除复杂的动态截断Hook，使用简单可靠的固定行数



    // 判断是否为"今天"发布的文章
    const isToday = () => {
        const today = new Date();
        const pubDate = new Date(createdAt);
        return today.getDate() === pubDate.getDate() && 
               today.getMonth() === pubDate.getMonth() &&
               today.getFullYear() === pubDate.getFullYear();
    };
    
    // 格式化日期显示：跟随界面语言（体感批），跨年带年份
    const formatCardDate = (date: Date) => {
        const d = new Date(date);
        return formatDate(d, i18n.language, d.getFullYear() === new Date().getFullYear()
            ? { month: 'numeric', day: 'numeric' }
            : { year: 'numeric', month: 'numeric', day: 'numeric' });
    };
    const isUpdated = new Date(updatedAt).getTime() !== new Date(createdAt).getTime();
    // 浏览量紧凑格式，避免大数字撑爆元信息行
    const formatCount = (n?: number) =>
        new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);

    // 预加载文章详情页（当用户悬停卡片时）- 使用useCallback缓存
    const prefetchArticle = useCallback(() => {
        // 去重：反复悬停同一卡片不再往 head 堆重复 prefetch
        if (document.head.querySelector(`link[rel="prefetch"][href="/feed/${id}"]`)) return;
        const link = document.createElement('link');
        link.rel = 'prefetch';
        link.href = `/feed/${id}`;
        document.head.appendChild(link);
    }, [id]);

    // 摘要纯文本化：服务端 summary 已是纯文本，但手写摘要可能带 Markdown/换行；
    // 块级子元素会让 line-clamp 失效溢出，统一压成单行文本再截断
    const plainSummary = useMemo(() => summary
        .replace(/\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/gi, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/[#>*`~_-]{1,}/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(), [summary]);

    // 使用统一的渐变生成工具 - 已经使用useMemo优化
    const gradientConfig = useMemo(() => generateGradient(id, title), [id, title]);

    // CSS变量定义，用于支持渐变遮罩效果
    const cardStyle = {
        '--card-bg': TOKENS.surface,
        '--card-bg-dark': TOKENS.neutral800,
    } as React.CSSProperties;

    // 根据视图模式确定布局类名 - 使用useMemo缓存计算结果
    const layoutClasses = useMemo(() => {
        const baseClasses = `group block w-full overflow-hidden shadow-enhanced hover:shadow-enhanced-lg transition-shadow duration-base ${cardClass} ${top === 1
            ? ''
            : 'hover:border-line'}
            focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 focus-visible:ring-offset-2 focus-visible:ring-offset-surface
            view-transition-container view-transition-fade-in
        `;

        if (viewMode === 'list') {
            return `${baseClasses} list-view-card flex flex-row h-[168px] sm:h-[184px] md:h-[200px]`;
        } else {
            // 网格不再写死高度：同行等高拉伸，内容少时不留大段空白
            return `${baseClasses} grid-view-card flex flex-col h-full`;
        }
    }, [viewMode, top, cardClass]);

    // 嵌套交互修复（体感批）：旧版整卡是 <a>，里面还嵌标签 <button>，
    // 交互元素嵌套对键盘/读屏都是坏结构。改 article + 拉伸链接覆盖层
    // 整卡可点，标签链接浮在覆盖层之上（z-raised），两者互不嵌套。
    return (
            <article
            className={`${layoutClasses} relative`}
            onMouseEnter={prefetchArticle}
            style={cardStyle}
        >
            <Link href={`/feed/${id}`}
                aria-labelledby={`article-title-${id}`}
                className="absolute inset-0 z-[1] rounded-[inherit] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/60"
            />
            {/* 置顶标识 - 优化为紧凑角标设计 */}
            {top === 1 && (
                <div className="absolute top-2 right-2 z-raised flex items-center justify-center pointer-events-none">
                    <div className={`bg-brand text-white font-medium rounded-full shadow-lg flex items-center transition-all duration-200 ${
                        viewMode === 'list'
                            ? 'text-xs px-1.5 py-1 sm:px-2 sm:py-1' // 列表视图更紧凑
                            : 'text-xs px-2 py-1 sm:px-2.5 sm:py-1.5' // 网格视图稍大
                    }`}>
                        <i className="ri-pushpin-line"></i>
                        <span className="ml-1 hidden sm:inline">{t('article.top.title')}</span>
                    </div>
                </div>
            )}

            {/* 图片区域 - 根据视图模式调整布局，优化移动端网格视图图片高度 */}
            <div className={viewMode === 'list'
                ? `w-28 xs:w-32 sm:w-40 md:w-48 h-full overflow-hidden rounded-l-xl relative flex-shrink-0`
                : `w-full h-40 xs:h-44 sm:h-48 md:h-52 overflow-hidden rounded-t-xl relative flex-shrink-0`
            }>
                {/* 动态渐变背景层 - 使用统一工具函数 */}
                <div
                    className="absolute inset-0 w-full h-full z-0"
                    style={{
                        background: `linear-gradient(${gradientConfig.angle}deg, ${gradientConfig.colors.join(', ')})`,
                        opacity: (!avatar || imageError || !imageLoaded) ? 0.8 : 0,
                        transition: 'opacity 0.3s'
                    }}
                />
                {/* 顶部渐变遮罩层 */}
                <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-black/20 to-transparent opacity-50 group-hover:opacity-70 transition-opacity duration-300 z-20"></div>
                {avatar && !imageError && (
                    <>
                        {/* 图片加载状态指示器 */}
                        {!imageLoaded && (
                            <div className="absolute inset-0 flex items-center justify-center z-30">
                                <div className="w-7 h-7 sm:w-8 sm:h-8 border-2 border-white/70 border-t-transparent rounded-full animate-spin"></div>
                            </div>
                        )}
                        <img
                            src={avatar}
                            alt={title}
                            width={coverWidth}
                            height={coverHeight}
                            style={coverWidth && coverHeight ? { aspectRatio: `${coverWidth} / ${coverHeight}` } : undefined}
                            loading="lazy"
                            decoding="async"
                            className={`object-cover w-full h-full group-hover:scale-105 transition-all duration-700 ${imageLoaded ? 'opacity-100' : 'opacity-0'} z-10`}
                            onLoad={() => setImageLoaded(true)}
                            onError={() => {
                                setImageError(true);
                                setImageLoaded(true);
                            }}
                        />
                    </>
                )}
                {/* 无图片或图片加载失败时的占位符（统一风格） */}
                {(!avatar || imageError) && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center z-20 text-white/90 text-center px-2">
                        <i className={`ri-article-line drop-shadow-md ${viewMode === 'list' ? 'text-2xl sm:text-3xl' : 'text-3xl sm:text-4xl'}`}></i>
                    </div>
                )}

                {/* 今日发布标识 */}
                {isToday() && (
                    <div className="absolute top-3 left-3 pointer-events-none bg-success text-white text-xs font-medium px-2 sm:px-2.5 py-1 sm:py-1.5 rounded-full shadow-md z-30 flex items-center justify-center gap-1">
                        <i className="ri-time-line"></i>
                        <span className="hidden xs:inline">{t('today')}</span>
                    </div>
                )}
            </div>
            
            {/* 卡片内容区域 - 根据视图模式调整布局 */}
            <div className={viewMode === 'list'
                ? "p-3 sm:p-4 flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden"
                : "p-3 sm:p-4 flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden"
            }>
                {/* 文章标题 - 智能响应式截断优化 */}
                <h2 id={`article-title-${id}`} className={
                    viewMode === 'list'
                        ? `text-sm sm:text-base font-bold text-ink overflow-hidden mb-1 leading-snug group-hover:text-brand-text transition-colors duration-300 line-clamp-2 ${top === 1 ? 'pr-10 sm:pr-16' : ''}`
                        : `text-base sm:text-lg font-bold text-ink overflow-hidden mb-1 sm:mb-1.5 leading-snug group-hover:text-brand-text transition-colors duration-300 line-clamp-2 ${top === 1 ? 'pr-10 sm:pr-16' : ''}`
                }>
                    {title}
                </h2>
                    
                {/* 日期、浏览量和状态区域 - 根据视图模式优化移动端显示 */}
                <div className="flex flex-nowrap justify-between items-center gap-1.5 mb-2 h-6 shrink-0 overflow-hidden text-caption sm:text-xs text-ink-3">
                    {/* 左侧日期和浏览量显示 - 优化移动端间距 */}
                    <div className="flex items-center min-w-0 overflow-hidden whitespace-nowrap bg-surface-secondary/80 rounded-full px-1.5 sm:px-2 h-6 tabular-nums">
                        {/* 发布日期 */}
                        <div className="flex items-center shrink-0">
                            <i className="ri-calendar-line text-brand-text mr-0.5 sm:mr-1 text-xs sm:text-sm"></i>
                            <span>{formatCardDate(createdAt)}</span>
                        </div>

                        {/* 更新日期 - 列表视图移动端简化显示 */}
                        {isUpdated && (
                            <div className={`${viewMode === 'list' ? 'hidden sm:flex' : 'hidden xs:flex'} items-center shrink-0 ml-1.5 sm:ml-2`} title={formatDateTime(updatedAt, i18n.language)}>
                                <i className="ri-history-line text-info-text mr-0.5 sm:mr-1 text-xs sm:text-sm"></i>
                                <span>{formatCardDate(updatedAt)}</span>
                            </div>
                        )}

                        {/* 浏览量信息 - 优化移动端显示 */}
                        {(pv !== undefined || uv !== undefined) && (
                            <div className="flex items-center shrink-0 ml-1.5 sm:ml-2">
                                <i className="ri-eye-line text-success-text mr-0.5 sm:mr-1 text-xs sm:text-sm"></i>
                                <span>{formatCount(pv)}</span>
                                <span className="hidden min-[420px]:inline-flex items-center">
                                    <i className="ri-user-3-line text-warning-text ml-1.5 sm:ml-2 mr-0.5 sm:mr-1 text-xs sm:text-sm"></i>
                                    <span>{formatCount(uv)}</span>
                                </span>
                            </div>
                        )}
                    </div>

                    {/* 右侧状态显示 - 改进草稿和未列出标签样式 */}
                    <div className="flex flex-nowrap items-center gap-1 shrink-0">
                        {draft === 1 &&
                            <span className="inline-flex items-center px-1.5 h-6 rounded-md text-[11px] whitespace-nowrap font-medium bg-brand/10 text-brand-text border border-brand/30 shadow-sm">
                                <i className="ri-draft-line mr-1" aria-hidden="true"></i>
                                <span>{t("draft")}</span>
                            </span>
                        }
                        {listed === 0 &&
                            <span className="inline-flex items-center px-1.5 h-6 rounded-md text-[11px] whitespace-nowrap font-medium bg-warning/10 text-warning-text border border-warning/30 shadow-sm">
                                <i className="ri-eye-off-line mr-1" aria-hidden="true"></i>
                                <span>{t("unlisted")}</span>
                            </span>
                        }
                    </div>
                </div>
                
                {/* 文章摘要 - 使用固定行数截断，简单可靠 */}
                <div className="flex-1 min-h-0 mb-2 overflow-hidden">
                    <p className={`text-ink-2 text-sm leading-normal transition-colors duration-300 overflow-hidden [overflow-wrap:anywhere] ${viewMode === 'list' ? 'line-clamp-2 sm:line-clamp-3' : 'line-clamp-3'}`}>
                        {plainSummary}
                    </p>
                </div>
                    
                {/* 标签区域 - 统一为没标签时的高度，确保摘要区域一致。
                    高度须含 border(1)+pt(6)+按钮(24)+底部余量(4)=35px：
                    旧 h-[30px] 在 border-box 下内容区只剩 23px，按钮下边缘被裁 1px，
                    shadow/hover scale/focus ring 也被行内 overflow-hidden 切掉 */}
                <div className="relative z-raised mt-auto pt-1.5 border-t border-line-subtle/60 shrink-0 h-[35px]">
                    {hashtags.length > 0 ? (
                        <div className="flex flex-row flex-nowrap overflow-x-clip items-center gap-1 h-6">
                            {/* 网格固定高度：标签单行截断+计数，旧实现 flex-wrap 全量被卡片裁切 */}
                            {hashtags.slice(0, viewMode === 'list' ? 2 : 3).map(({id, name}) => (
                                <div key={id} className="animate-fadeIn min-w-0">
                                    <HashTag name={name} size="sm" />
                                </div>
                            ))}
                            {hashtags.length > (viewMode === 'list' ? 2 : 3) && (
                                <span className="text-xs text-ink-3 flex-shrink-0 tabular-nums">
                                    +{hashtags.length - (viewMode === 'list' ? 2 : 3)}
                                </span>
                            )}
                        </div>
                    ) : (
                        <div aria-hidden="true" className="h-6"></div>
                    )}
                </div>
            </div>
        </article>
    )
}

// 使用React.memo优化组件，避免不必要的重新渲染
export const FeedCard: React.ComponentType<FeedCardProps> = React.memo(FeedCardComponent);