import React, { useEffect } from "react"
import {Helmet} from 'react-helmet-async'
import {useLocation} from "wouter"
import {siteName} from "../utils/constants"
import {useTranslation} from "react-i18next";
import { PageContainer } from "../components/container";
import { SimpleTimeline } from "../components/simple-timeline";
import {useGlassEffect} from "../hooks/useGlassEffect";
import { useTimelineCache } from "../hooks/useQueries";
import { ErrorState, LoadingState } from "../components/states";
import { errorToMessage } from "../utils/error";

// Object.groupBy polyfill（如原生不支持则自动挂载）
if (!Object.groupBy) {
    Object.groupBy = function <T, K extends PropertyKey>(array: Iterable<T>, keySelector: (item: T, index: number, array?: Iterable<T>) => K): Partial<Record<K, T[]>> {
        const result: Partial<Record<K, T[]>> = {};
        let idx = 0;
        for (const item of array) {
            const key = keySelector(item, idx++, array);
            (result[key] = result[key] || []).push(item);
        }
        return result;
    } as any;
}



export function TimelinePage() {
    const { t } = useTranslation();

    // 使用智能毛玻璃效果
    const tagGlassClass = useGlassEffect('tag-enhanced');
    const [location] = useLocation();

    // 使用TanStack Query获取时间线数据
    const { data: timelineData, loading, error: cacheError, refetch } = useTimelineCache();

    // 从缓存数据中提取feeds和length
    const feeds = timelineData?.data || [];
    const length = Array.isArray(feeds) ? feeds.length : 0;
    const error = cacheError;

    // 缓存失效已在useEnhancedCacheInvalidation中处理

    // 当路由变化时刷新数据
    useEffect(() => {
        if (refetch) {
            refetch();
        }
    }, [location]); // 移除refetch依赖，避免无限循环

    return (
        <>
            <Helmet>
                <title>{`${t('timeline.title')} - ${process.env.NAME}`}</title>
                <meta property="og:site_name" content={siteName} />
                <meta property="og:title" content={t('timeline.title')} />
                <meta property="og:image" content={process.env.AVATAR} />
                <meta property="og:type" content="article" />
                <meta property="og:url" content={document.URL} />
            </Helmet>
                <main className="w-full flex flex-col justify-center items-center ani-show">
                    <PageContainer>
                        {/* 页面标题区域 - 与文章列表页面保持一致 */}
                        <div className="flex flex-col space-y-3 mb-3">
                            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between py-2 sm:py-3 gap-3 sm:gap-3">
                                {/* 左侧：标题和文章数量 - 优化移动端布局 */}
                                <div className="flex flex-row items-center gap-2 sm:gap-3 w-full sm:w-auto flex-wrap">
                                    <h1 className="text-2xl font-bold text-ink relative group flex-shrink-0">
                                        {t('timeline.title')}
                                        <span className="absolute -bottom-1 left-0 w-0 h-0.5 bg-theme group-hover:w-full transition-all duration-300"></span>
                                    </h1>
                                    <div className={`py-1.5 px-2.5 sm:px-3 ${tagGlassClass} rounded-lg text-xs sm:text-sm text-ink-2 flex items-center font-medium border border-line-subtle/60 flex-shrink-0`}>
                                        <i className="ri-time-line text-brand-text text-xs sm:text-sm"></i>
                                        <span className="ml-1 sm:ml-1.5">{loading && length === 0 ? t('loading', { defaultValue: '加载中' }) : t('article.total$count', { count: length })}</span>
                                    </div>
                                </div>
                            </div>

                            {/* 上方渐变分割线 */}
                            <div className="w-full mb-2">
                                <hr className="h-0.5 border-0 bg-gradient-to-r from-transparent via-theme/40 dark:via-theme/30 to-transparent" />
                            </div>
                        </div>

                        {error && (
                          <ErrorState
                            compact
                            className="mt-2 mb-4"
                            description={errorToMessage(error) || t('error.network', { defaultValue: '网络错误，请重试' })}
                            onRetry={() => refetch()}
                            retryLabel={t('reload', { defaultValue: '重试' })}
                          />
                        )}
                        {loading && length === 0 && !error ? (
                            <LoadingState />
                        ) : error && length === 0 ? null : (
                            <SimpleTimeline feeds={feeds} t={t} />
                        )}


                    </PageContainer>
                </main>
        </>
    );
}

