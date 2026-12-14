import React, { useMemo } from "react"
import { Helmet } from 'react-helmet-async'
import { Link, useLocation, useSearch } from "wouter"
import { FeedCard } from "../components/feed_card"
import { Waiting } from "../components/loading"
import { Pagination } from "../components/pagination"
import { ProfileContext } from "../state/profile"
import { siteName } from "../utils/constants"
import { tryInt } from "../utils/int"
import { useTranslation } from "react-i18next";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect"
import { useViewMode } from "../components/view_toggle"
import { useContext } from "react"
import { ArticleListLayout } from "../components/layout"
import { ArticleManagementTabs, type ListState, type SortType } from '../components/ArticleManagementTabs';
import { Button } from "../components/button";
import { ClientConfigContext } from "../state/config"
import { getSidebarConfig } from "../utils/sidebarConfig"
import { useSmartGrid } from "../hooks/useSmartGrid"
import { useFeedsCache, FeedType } from "../hooks/useQueries"
import { getCookie } from "typescript-cookie"

import { generateGradient } from '../utils/placeholderUtils';
import { ErrorBoundary } from "../components/ErrorBoundary"
import { ErrorState } from "../components/states"
import { errorToMessage } from "../utils/error"

// FeedsData类型由useFeedsCache Hook提供
// FeedType统一使用useFeedsCache中的定义

// FeedsMap类型不再需要，因为使用缓存Hook



// 懒加载Feed卡片组件的props类型 - 继承FeedCard的props并添加viewMode
interface LazyFeedCardProps {
    id: string;
    title: string;
    summary: string;
    hashtags: { id: number; name: string }[];
    createdAt: Date;
    updatedAt: Date;
    viewMode?: 'grid' | 'list';
    avatar?: string;
    draft?: number;
    listed?: number;
    top?: number;
    pv?: number;
    uv?: number;
}

// 懒加载Feed卡片组件
function LazyFeedCardComponent({ id, viewMode, ...props }: LazyFeedCardProps) {
    const { t } = useTranslation(); // 添加翻译函数
    const [isVisible, setIsVisible] = React.useState(false);
    const [isIntersecting, setIsIntersecting] = React.useState(false); // 新增状态跟踪元素是否在视口内
    const cardRef = React.useRef<HTMLDivElement>(null);


    // 使用统一的毛玻璃效果
    const glassClass = useGlassEffect(GLASS_LAYERS.CARD);

    // 使用统一的动态彩色占位符系统
    const gradientConfig = useMemo(() => generateGradient(id, props.title || ''), [id, props.title]);

    React.useEffect(() => {
        let timer: NodeJS.Timeout | null = null;
        let observer: IntersectionObserver | null = null;
        let isMounted = true;

        try {
            observer = new IntersectionObserver(
                ([entry]) => {
                    // 检查组件是否仍然挂载
                    if (!isMounted) return;

                    setIsIntersecting(entry.isIntersecting);
                    if (entry.isIntersecting) {
                        timer = setTimeout(() => {
                            if (isMounted) {
                                setIsVisible(true);
                                // 一旦显示就断开观察器，避免不必要的监听
                                if (observer) {
                                    observer.disconnect();
                                    observer = null;
                                }
                            }
                        }, 150);
                    }
                },
                { threshold: 0.1, rootMargin: '50px 0px' } // 减少预加载范围，避免过度渲染
            );

            if (cardRef.current && observer) {
                observer.observe(cardRef.current);
            }
        } catch (error) {
            console.warn('Failed to create IntersectionObserver:', error);
            // 降级：直接显示内容
            setIsVisible(true);
        }

        return () => {
            isMounted = false;

            // 清理定时器
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }

            // 清理观察器
            if (observer) {
                observer.disconnect();
                observer = null;
            }
        };
    }, []);

    return (
        <div ref={cardRef} className="w-full h-full" onFocus={() => setIsVisible(true)}>
            {isVisible ? (
                <FeedCard id={id} viewMode={viewMode} {...props} />
            ) : (
                <Link
                    href={`/feed/${id}`}
                    aria-label={props.title}
                    className={`block w-full rounded-2xl ${glassClass} h-full overflow-hidden border border-neutral-300/60 dark:border-neutral-600/60 shadow-enhanced transition-opacity duration-300 focus:outline-none focus:ring-2 focus:ring-theme/40 ${isIntersecting ? 'opacity-100' : 'opacity-40'} ${viewMode === 'list' ? 'flex flex-row h-[160px] sm:h-[180px] md:h-[200px]' : 'flex flex-col h-[380px] sm:h-[400px] md:h-[420px]'}`}
                >
                    {/* 骨架屏图片区域 - 使用彩色背景 */}
                    <div
                        className={viewMode === 'list'
                            ? `w-[140px] sm:w-[160px] md:w-[200px] h-full overflow-hidden rounded-l-xl relative animate-pulse flex-shrink-0`
                            : `w-full h-44 xs:h-48 sm:h-52 md:h-56 overflow-hidden rounded-t-xl relative animate-pulse`
                        }
                        style={{
                            background: `linear-gradient(${gradientConfig.angle}deg, ${gradientConfig.colors.join(', ')})`
                        }}>
                    </div>
                    
                    {/* 骨架屏内容区域 - 与普通骨架屏保持一致 */}
                    <div className={viewMode === 'list'
                        ? "p-3 sm:p-4 flex-1 flex flex-col justify-between min-h-0 overflow-hidden"
                        : "p-3 sm:p-4 flex-1 flex flex-col justify-between min-h-0 overflow-hidden"
                    }>
                        {/* 标题占位 - 匹配智能截断逻辑 */}
                        <div className={viewMode === 'list'
                            ? "h-4 sm:h-5 bg-gray-200 dark:bg-gray-700 rounded-md w-3/4 mb-1 animate-pulse"
                            : "h-6 sm:h-7 bg-gray-200 dark:bg-gray-700 rounded-md w-3/4 mb-1 sm:mb-1.5 animate-pulse"
                        }></div>
                        {/* 第二行标题占位 - 与普通骨架屏保持一致 */}
                        <div className={viewMode === 'list'
                            ? "h-3 sm:h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/2 mb-2 animate-pulse hidden sm:block"
                            : "h-4 sm:h-5 bg-gray-200 dark:bg-gray-700 rounded-md w-1/2 mb-2 sm:mb-3 animate-pulse"
                        }></div>
                        {/* 第三行标题占位 - 仅网格视图桌面端显示 */}
                        {viewMode === 'grid' && (
                            <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/3 mb-2 animate-pulse hidden sm:block"></div>
                        )}

                        {/* 日期和状态占位 */}
                        <div className="flex justify-between mb-2">
                            <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/4 animate-pulse"></div>
                            <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/5 animate-pulse"></div>
                        </div>

                        {/* 摘要占位 */}
                        <div className={viewMode === 'list' ? "space-y-1.5 mb-2" : "space-y-1.5 mb-3"}>
                            <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-full animate-pulse"></div>
                            <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-full animate-pulse"></div>
                            <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-4/5 animate-pulse"></div>
                        </div>

                        {/* 标签占位 */}
                        <div className={viewMode === 'list'
                            ? "mt-auto pt-1 border-t border-gray-100 dark:border-gray-700/30 flex-shrink-0"
                            : "mt-auto pt-2 border-t border-gray-100 dark:border-gray-700/30"
                        }>
                            <div className="flex gap-2">
                                <div className="h-6 w-16 bg-gray-200 dark:bg-gray-700 rounded-full animate-pulse"></div>
                                <div className="h-6 w-10 bg-gray-200 dark:bg-gray-700 rounded-full animate-pulse"></div>
                            </div>
                        </div>
                    </div>
                </Link>
            )}
        </div>
    );
}

// 使用React.memo优化LazyFeedCard组件，避免不必要的重新渲染
const LazyFeedCard: React.ComponentType<LazyFeedCardProps> = React.memo(LazyFeedCardComponent);

export function FeedsPage() {
    const { t } = useTranslation()
    const profile = React.useContext(ProfileContext);
    const config = React.useContext(ClientConfigContext);

    // 获取侧边栏配置
    const sidebarConfig = getSidebarConfig(config);

    // 智能响应式网格配置
    const { gridCols, showButtonText } = useSmartGrid(sidebarConfig.enabled);

    // 安全的localStorage读取函数
    const getStoredListState = (): FeedType => {
        try {
            const saved = localStorage.getItem('feeds-list-state');
            if (saved && (saved === 'normal' || saved === 'draft' || saved === 'unlisted')) {
                return saved as FeedType;
            }
        } catch (error) {
            console.warn('Failed to get list state from localStorage:', error);
        }
        return 'normal';
    };

    const getStoredSortType = (): SortType => {
        try {
            const saved = localStorage.getItem('feeds-sort-type');
            if (saved && (saved === 'latest' || saved === 'oldest' || saved === 'popular')) {
                return saved as SortType;
            }
        } catch (error) {
            console.warn('Failed to get sort type from localStorage:', error);
        }
        return 'latest';
    };

    // 从localStorage读取用户偏好，提供默认值
    const [listState, _setListState] = React.useState<FeedType>(getStoredListState)
    const [sortType, setSortType] = React.useState<SortType>(getStoredSortType)

    // 非管理员（含退出登录、profile 尚未加载）一律按 normal 请求/渲染，
    // 避免管理员在草稿箱退出后首页仍请求草稿且无入口切回
    const isAdmin = !!profile?.permission;
    const effectiveListState: FeedType = isAdmin ? listState : 'normal';


    // 页码进 URL（?page=N）：可分享/刷新保持/浏览器前进后退
    const search = useSearch();
    const [, setLocation] = useLocation();
    const page = Math.max(1, tryInt(1, new URLSearchParams(search).get('page')) || 1);
    const setPage = React.useCallback((next: number) => {
        const target = Math.max(1, Math.floor(next) || 1);
        setLocation(target > 1 ? `/?page=${target}` : '/');
    }, [setLocation]);
    const limit = Math.max(1, Math.min(50, tryInt(10, null, process.env.PAGE_SIZE) || 10)) // 服务端分页每页数量，钳制 1..50

    // 已确认非管理员（无 token，或 profile 已加载且无权限）时清理持久化的草稿/未列出状态；
    // 有 token 但 profile 未加载完时只靠 effective 兜底，不误删管理员偏好
    React.useEffect(() => {
        const confirmedNonAdmin = !getCookie('token') || (!!profile && !profile.permission);
        if (confirmedNonAdmin && listState !== 'normal') {
            _setListState('normal');
            setPage(1);
            try {
                localStorage.removeItem('feeds-list-state');
            } catch (error) {
                console.warn('Failed to clear list state from localStorage:', error);
            }
        }
    }, [profile, listState]);

    // 服务端分页：只请求当前页（排序 latest/oldest/popular 均由服务端完成，置顶始终优先），
    // 不再 limit=9999 一次拉全量后前端排序分页
    const {
        data: feedsData,
        loading,
        error,
        invalidate: refetchFeeds
    } = useFeedsCache({
        type: effectiveListState,
        page,
        limit,
        sort: sortType,
        enabled: true
    })

    // TanStack Query 自动处理缓存失效，不需要手动处理

    // 保存用户偏好到localStorage
    React.useEffect(() => {
        // 非管理员的草稿/未列出状态不落盘，防止退出登录后锁死
        if (!isAdmin && listState !== 'normal') return;
        try {
            localStorage.setItem('feeds-list-state', listState);
        } catch (error) {
            console.warn('Failed to save list state to localStorage:', error);
        }
    }, [listState, isAdmin]);

    React.useEffect(() => {
        try {
            localStorage.setItem('feeds-sort-type', sortType);
        } catch (error) {
            console.warn('Failed to save sort type to localStorage:', error);
        }
    }, [sortType]);

    // 缓存失效已在useEnhancedCacheInvalidation中处理

    // 配置不再阻塞首屏：先用缓存/默认配置渲染壳与列表，配置到达后自动刷新
    // （原先 Waiting+工具栏都等 configLoaded，配置请求慢时整页长时间只有转圈）

    // 视图模式状态管理
    const { viewMode, setViewMode } = useViewMode();

    // 使用智能毛玻璃效果
    const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
    const tagGlassClass = useGlassEffect('tag-enhanced');

    // 排序处理函数
    const handleSortChange = React.useCallback((newSort: SortType) => {
        setSortType(newSort);
        // 切换排序时重置到第一页
        setPage(1);
    }, [setPage]);

    // 列表状态切换处理函数
    const handleListStateChange = React.useCallback((newState: ListState) => {
        // 非管理员只能看 normal
        if (!isAdmin && newState !== 'normal') return;
        // 验证状态值的有效性
        if (newState === 'normal' || newState === 'draft' || newState === 'unlisted') {
            _setListState(newState as FeedType);
            // 切换状态时重置到第一页
            setPage(1);
        } else {
            console.warn('Invalid list state:', newState);
        }
    }, [setPage, isAdmin]);

    // 服务端已按 sortType 排序并分页，当前页数据直接渲染
    const paginatedFeeds = feedsData?.data || [];

    // 总页数以服务端总数为准
    const totalPages = Math.max(1, Math.ceil((feedsData?.size || 0) / limit));

    // 页码超出范围时（如删除后总数变少）钳回最后一页，避免空页
    React.useEffect(() => {
        if (!loading && feedsData && feedsData.size > 0 && page > totalPages) {
            setPage(totalPages);
        }
    }, [loading, feedsData, page, totalPages]);

    // 移除URL参数读取逻辑，改为使用本地状态管理

    // 单独处理页面变化，不重新获取数据
    React.useEffect(() => {
        // 页面变化时，只需要滚动到顶部
        if (page > 1) {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    }, [page])
    
    return (
        <ErrorBoundary
            fallback={
                <div className="flex flex-col items-center justify-center p-8 text-center">
                    <div className="bg-red-50 border border-red-200 rounded-lg p-6 max-w-md">
                        <h2 className="text-lg font-semibold text-red-800 mb-2">
                            Article List Loading Error
                        </h2>
                        <p className="text-red-600 mb-4">
                            The page encountered a problem, please refresh the page and try again.
                        </p>
                        <Button variant="danger" onClick={() => window.location.reload()} className="!rounded">
                            Refresh Page
                        </Button>
                    </div>
                </div>
            }
        >
            <Helmet>
                <title>{`${t('article.title')} - ${process.env.NAME}`}</title>
                <meta property="og:site_name" content={siteName} />
                <meta property="og:title" content={t('article.title')} />
                <meta property="og:image" content={process.env.AVATAR} />
                <meta property="og:type" content="article" />
                <meta property="og:url" content={document.URL} />
            </Helmet>

            {/* 页面标题和工具栏区域 - 移到Waiting外面避免布局跳动 */}
            <div className={`${sidebarConfig.enabled ? 'max-w-7xl' : 'max-w-6xl'} mx-auto w-full px-4 sm:px-6 md:px-8 mb-0 transition-all duration-300`}>
                    <div className="flex flex-col space-y-4 mb-0 min-w-0">
                        {/* 标题行 */}
                        <div className="flex flex-row items-center gap-2 sm:gap-3 py-2">
                            <h1 className="text-2xl font-bold text-gray-800 dark:text-white relative group flex-shrink-0">
                                {effectiveListState === 'draft' ? t('draft_bin') : effectiveListState === 'normal' ? t('article.title') : t('unlisted')}
                                <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-theme group-hover:w-full transition-all duration-300"></span>
                            </h1>
                            <div className={`py-1.5 px-2.5 sm:px-3 ${tagGlassClass} rounded-lg text-xs sm:text-sm text-neutral-600 dark:text-neutral-400 flex items-center font-medium border border-line-subtle/60 flex-shrink-0`}>
                                <i className="ri-article-line text-brand-text text-xs sm:text-sm"></i>
                                <span className="ml-1 sm:ml-1.5">
                                    {t('article.total$count', { count: feedsData?.size || 0 })}
                                    {effectiveListState === 'draft' && t('error.draft_only_visible')}
                                    {effectiveListState === 'unlisted' && t('error.unlisted_link_access')}
                                </span>
                            </div>
                        </div>

                        {/* 文章管理标签页 - 立即显示，不等配置请求 */}
                        <>
                                <div className="w-full min-w-0 max-w-full">
                                    <ArticleManagementTabs
                                        listState={effectiveListState as ListState}
                                        viewMode={viewMode}
                                        sortType={sortType}
                                        onListStateChange={handleListStateChange}
                                        onViewModeChange={setViewMode}
                                        onSortTypeChange={handleSortChange}
                                        hasPermission={!!profile?.permission}
                                        showButtonText={showButtonText}
                                    />
                                </div>

                                {/* 上方渐变分割线 - 增加粗细 */}
                                <div className="w-full mb-2">
                                    <hr className="h-0.5 border-0 bg-gradient-to-r from-transparent via-theme/40 dark:via-theme/30 to-transparent" />
                                </div>
                        </>

                        <div className="flex justify-between items-center mt-0">
                            <div className="flex space-x-2">
                                {/* 预留位置，可添加其他控件 */}
                            </div>
                        </div>
                    </div>
                </div>

            {/* 错误处理：错误态+重试，不再无限骨架 */}
            {error && !feedsData && (
                <div className="max-w-6xl mx-auto w-full px-4 sm:px-6 md:px-8">
                    <ErrorState
                        className="mb-4"
                        title={t('error.load_feeds_failed', { defaultValue: '文章列表加载失败' })}
                        description={errorToMessage(error) || t('error.network', { defaultValue: '网络错误，请重试' })}
                        onRetry={() => refetchFeeds()}
                        retryLabel={t('retry', { defaultValue: '重试' })}
                    />
                </div>
            )}

            {/* 只等文章数据；加载中由下方骨架屏占位，不再整屏转圈 */}
            <Waiting for={true}>
                {/* 主内容布局 - 文章列表与侧边栏 */}
                <ArticleListLayout>
                    {/* 文章列表内容 */}
                    {error && !feedsData ? null : paginatedFeeds.length > 0 && feedsData ? (
                        <>
                            <div className={viewMode === 'list'
                                ? "flex flex-col gap-3 sm:gap-4 w-full view-transition-container"
                                : `grid ${gridCols} gap-4 sm:gap-5 md:gap-6 w-full view-transition-container`
                            }>
                                {paginatedFeeds.map((feed) => (
                                    <LazyFeedCard key={feed.id} viewMode={viewMode} {...feed} />
                                ))}
                            </div>
                        </>
                    ) : (loading && !error) ? (
                        // 加载状态显示骨架屏
                        <div className={viewMode === 'list'
                            ? "flex flex-col gap-3 sm:gap-4 w-full"
                            : `grid ${gridCols} gap-4 sm:gap-5 w-full`
                        }>
                            {Array(6).fill(0).map((_, i) => (
                                <div
                                    key={`skeleton-${i}`}
                                    className={`block w-full rounded-2xl ${glassClass} h-full overflow-hidden border border-neutral-300/60 dark:border-neutral-600/60 shadow-enhanced ${viewMode === 'list' ? 'flex flex-row h-[160px] sm:h-[180px] md:h-[200px]' : 'flex flex-col h-[380px] sm:h-[400px] md:h-[420px]'}`}
                                    aria-hidden="true"
                                    aria-label={t('error.article_list_loading')}
                                >
                                    {/* 骨架屏图片区域 - 使用彩色背景 */}
                                    <div
                                        className={viewMode === 'list'
                                            ? `w-[140px] sm:w-[160px] md:w-[200px] h-full overflow-hidden rounded-l-xl relative animate-pulse flex-shrink-0`
                                            : `w-full h-44 xs:h-48 sm:h-52 md:h-56 overflow-hidden rounded-t-xl relative animate-pulse`
                                        }
                                        style={{
                                            background: `linear-gradient(${135 + (i * 30) % 360}deg, #667eea 0%, #764ba2 100%)`
                                        }}>
                                    </div>

                                    {/* 骨架屏内容区域 */}
                                    <div className={viewMode === 'list'
                                        ? "p-3 sm:p-4 flex-1 flex flex-col justify-between min-h-0 overflow-hidden"
                                        : "p-3 sm:p-4 flex-1 flex flex-col justify-between min-h-0 overflow-hidden"
                                    }>
                                        {/* 标题占位 - 匹配智能截断逻辑 */}
                                        <div className={viewMode === 'list'
                                            ? "h-4 sm:h-5 bg-gray-200 dark:bg-gray-700 rounded-md w-3/4 mb-1 animate-pulse"
                                            : "h-6 sm:h-7 bg-gray-200 dark:bg-gray-700 rounded-md w-3/4 mb-1 sm:mb-1.5 animate-pulse"
                                        }></div>
                                        {/* 第二行标题占位 - 列表视图在桌面端显示，网格视图始终显示 */}
                                        <div className={viewMode === 'list'
                                            ? "h-3 sm:h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/2 mb-2 animate-pulse hidden sm:block"
                                            : "h-4 sm:h-5 bg-gray-200 dark:bg-gray-700 rounded-md w-1/2 mb-2 sm:mb-3 animate-pulse"
                                        }></div>
                                        {/* 第三行标题占位 - 仅网格视图桌面端显示 */}
                                        {viewMode === 'grid' && (
                                            <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/3 mb-2 animate-pulse hidden sm:block"></div>
                                        )}
                                        
                                        {/* 日期和状态占位 */}
                                        <div className="flex justify-between mb-2">
                                            <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/4 animate-pulse"></div>
                                            <div className="h-4 bg-gray-200 dark:bg-gray-700 rounded-md w-1/5 animate-pulse"></div>
                                        </div>
                                        
                                        {/* 摘要占位 */}
                                        <div className={viewMode === 'list' ? "space-y-1.5 mb-2" : "space-y-1.5 mb-3"}>
                                            <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-full animate-pulse"></div>
                                            <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-full animate-pulse"></div>
                                            <div className="h-3 bg-gray-200 dark:bg-gray-700 rounded w-4/5 animate-pulse"></div>
                                        </div>

                                        {/* 标签占位 */}
                                        <div className={viewMode === 'list'
                                            ? "mt-auto pt-1 border-t border-gray-100 dark:border-gray-700/30 flex-shrink-0"
                                            : "mt-auto pt-2 border-t border-gray-100 dark:border-gray-700/30"
                                        }>
                                            <div className="flex gap-2">
                                                <div className="h-6 w-16 bg-gray-200 dark:bg-gray-700 rounded-full animate-pulse"></div>
                                                <div className="h-6 w-10 bg-gray-200 dark:bg-gray-700 rounded-full animate-pulse"></div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        // 空状态 - 添加创建文章按钮，使用毛玻璃效果
                        <div className={`w-full py-14 sm:py-20 flex flex-col items-center justify-center text-center space-y-5 border-2 border-dashed border-line-subtle rounded-2xl ${glassClass} shadow-enhanced`}>
                            <div className="text-6xl text-gray-300 dark:text-gray-600">
                                <i className="ri-inbox-2-line"></i>
                            </div>
                            <div className="max-w-md px-4">
                                <h3 className="text-2xl font-bold text-gray-600 dark:text-gray-300 mb-2">{t('empty_list')}</h3>
                                <p className="text-base text-gray-500 dark:text-gray-400">
                                    {effectiveListState === 'draft'
                                        ? t('empty_draft_description')
                                        : effectiveListState === 'unlisted'
                                            ? t('empty_unlisted_description')
                                            : t('empty_article_description')
                                    }
                                </p>
                            </div>
                            {profile?.permission && (
                                <Link href="/writing/new" className="mt-4 px-6 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 ease-out flex items-center justify-center shadow-enhanced bg-theme text-white hover:bg-theme-hover active:bg-theme-active hover:-translate-y-0.5 active:translate-y-0 hover:shadow-enhanced-lg">
                                    <i className="ri-add-line"></i>
                                    <span className="ml-2">{t('create_now')}</span>
                                </Link>
                            )}
                        </div>
                    )}
                </ArticleListLayout>
            </Waiting>

            {/* 分页控制 - 移到ArticleListLayout外部，与侧边栏分离 */}
            {totalPages > 1 && (
                <div className={`${sidebarConfig.enabled ? 'max-w-7xl' : 'max-w-6xl'} mx-auto w-full px-2 sm:px-6 md:px-8 transition-all duration-300`}>
                    <div className="w-full max-w-full overflow-x-auto pb-1">
                        <div className="w-max min-w-full">
                            <Pagination
                                currentPage={page}
                                totalPages={totalPages}
                                onPageChange={setPage}
                                className="gap-1.5 sm:gap-2"
                            />
                        </div>
                    </div>
                </div>
            )}
        </ErrorBoundary>
    )
}
