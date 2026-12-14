import { useTranslation } from 'react-i18next';
import { Link } from 'wouter';
import { useGlassEffect, GLASS_LAYERS } from '../../hooks/useGlassEffect';
import { useTags } from '../../hooks/useQueries';

interface TagCloudProps {
  className?: string;
  maxTags?: number;
}

export function TagCloud({ className = '', maxTags = 10 }: TagCloudProps) {
  const { t } = useTranslation();
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);

  // 使用TanStack Query获取标签数据
  const { data: tags, isLoading: loading, error } = useTags();

  // 计算标签字体大小（基于文章数量，但范围更小）- 移动端优化
  const getTagSize = (feedCount: number, maxCount: number) => {
    if (maxCount === 0) return 'text-xs sm:text-sm font-medium px-2 sm:px-3 py-1 sm:py-1.5 [@media(pointer:coarse)]:min-h-[40px]';

    const ratio = feedCount / maxCount;
    if (ratio >= 0.8) return 'text-xs sm:text-sm font-semibold px-2 sm:px-3 py-1 sm:py-2 [@media(pointer:coarse)]:min-h-[40px]';
    if (ratio >= 0.6) return 'text-xs sm:text-sm font-medium px-2 sm:px-3 py-1 sm:py-1.5 [@media(pointer:coarse)]:min-h-[40px]';
    return 'text-xs sm:text-sm font-medium px-2 sm:px-2.5 py-1 sm:py-1.5 [@media(pointer:coarse)]:min-h-[40px]';
  };

  // 生成标签颜色（更鲜艳的颜色）
  const getTagColor = (index: number) => {
    const colors = [
      'bg-red-700 text-white hover:bg-red-800 border-red-700',
      'bg-emerald-700 text-white hover:bg-emerald-800 border-emerald-700',
      'bg-yellow-700 text-white hover:bg-yellow-800 border-yellow-700',
      'bg-blue-700 text-white hover:bg-blue-800 border-blue-700',
      'bg-purple-700 text-white hover:bg-purple-800 border-purple-700',
      'bg-pink-700 text-white hover:bg-pink-800 border-pink-700',
      'bg-indigo-700 text-white hover:bg-indigo-800 border-indigo-700',
      'bg-teal-700 text-white hover:bg-teal-800 border-teal-700',
      'bg-orange-700 text-white hover:bg-orange-800 border-orange-700',
      'bg-cyan-700 text-white hover:bg-cyan-800 border-cyan-700',
    ];
    return colors[index % colors.length];
  };

  if (loading) {
    return <TagCloudSkeleton className={className} />;
  }

  if (error) {
    return (
      <div className={`rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden ${className}`}>
        <div className="px-4 py-3 border-b border-line-subtle/60">
          <h3 className="text-lg font-bold flex items-center gap-2 mt-0 mb-0">
            <i className="ri-price-tag-3-line text-brand-text"></i>
            {t('tagCloud.title', { defaultValue: '热门标签' })}
          </h3>
        </div>
        <div className="p-4 text-center">
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            {t('tagCloud.error', { defaultValue: '加载标签失败' })}
          </p>
        </div>
      </div>
    );
  }

  if (tags.length === 0) {
    return (
      <div className={`rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden ${className}`}>
        <div className="px-4 py-3 border-b border-line-subtle/60">
          <h3 className="text-lg font-bold flex items-center gap-2 mt-0 mb-0">
            <i className="ri-price-tag-3-line text-brand-text"></i>
            {t('tagCloud.title', { defaultValue: '热门标签' })}
          </h3>
        </div>
        <div className="p-4 text-center">
          <p className="text-sm text-neutral-500 dark:text-neutral-400">
            {t('tagCloud.empty', { defaultValue: '暂无标签' })}
          </p>
        </div>
      </div>
    );
  }

  const maxFeedCount = Math.max(...tags.map(tag => tag.feeds));

  return (
    <div className={`rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden flex flex-col h-full ${className}`}>
      {/* 头部 */}
      <div className="px-4 py-3 border-b border-line-subtle/60">
        <h3 className="text-lg font-bold flex items-center gap-2 mt-0 mb-0">
          <i className="ri-price-tag-3-line text-brand-text"></i>
          {t('tagCloud.title', { defaultValue: '热门标签' })}
        </h3>
      </div>

      {/* 标签云内容 - 自适应高度滚动 */}
      <div className="p-4 flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        <div className="flex flex-wrap gap-2 justify-start pr-1">
          {tags.map((tag, index) => (
            <Link
              key={tag.id}
              href={`/hashtag/${encodeURIComponent(tag.name)}`}
              className={`
                inline-flex items-center gap-1 sm:gap-1.5 rounded-lg
                transition-all duration-200 hover:scale-105 shadow-sm hover:shadow-md
                ${getTagSize(tag.feeds, maxFeedCount)}
                ${getTagColor(index)}
              `}
            >
              <i className="ri-price-tag-3-line text-xs opacity-80"></i>
              <span>{tag.name}</span>
              <span className="text-xs opacity-80">
                {tag.feeds}
              </span>
            </Link>
          ))}
        </div>
        
        {/* 查看更多链接 */}
        <div className="mt-4 pt-3 border-t border-line-subtle/60">
          <Link
            href="/hashtags"
            className="text-sm text-brand-text hover:text-theme-dark transition-colors duration-200 flex items-center gap-1"
          >
            <span>{t('tagCloud.viewAll', { defaultValue: '查看全部标签' })}</span>
            <i className="ri-arrow-right-s-line text-xs"></i>
          </Link>
        </div>
      </div>
    </div>
  );
}

// 标签云骨架屏
function TagCloudSkeleton({ className = '' }: { className?: string }) {
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
  
  return (
    <div className={`rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden animate-pulse ${className}`}>
      <div className="px-4 py-3 border-b border-line-subtle/60">
        <div className="h-6 bg-neutral-200 dark:bg-neutral-700 rounded w-24"></div>
      </div>
      <div className="p-4">
        <div className="flex flex-wrap gap-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-6 bg-neutral-200 dark:bg-neutral-700 rounded"
              style={{ width: `${Math.random() * 40 + 40}px` }}
            ></div>
          ))}
        </div>
      </div>
    </div>
  );
}
