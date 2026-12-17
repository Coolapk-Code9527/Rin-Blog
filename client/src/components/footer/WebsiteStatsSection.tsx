import { useTranslation } from 'react-i18next';
import { useWebsiteStats } from '../../hooks/useQueries';
import { formatNumber } from '../../utils/date';

/**
 * 统计标签组件 - 采用彩色标签样式
 */
interface StatTagProps {
  icon: string;
  label: string;
  value: string | number;
  bgColor: string;
  textColor?: string;
}

function StatTag({ icon, label, value, bgColor, textColor = 'text-white' }: StatTagProps) {
  const { i18n } = useTranslation();
  const displayValue = typeof value === 'number' ? formatNumber(value, i18n.language) : value;

  return (
    <div className={`inline-flex items-center gap-0.5 xs:gap-1 sm:gap-1.5 px-1.5 xs:px-2 sm:px-3 py-0.5 xs:py-1 sm:py-1.5 ${bgColor} ${textColor} text-xs font-medium rounded-md shadow-sm whitespace-nowrap min-w-0 tabular-nums`}>
      <i className={`${icon} text-xs sm:text-sm flex-shrink-0`}></i>
      <span className="hidden sm:inline flex-shrink-0 truncate">{label}</span>
      <span className="font-semibold text-xs sm:text-xs flex-shrink-0 truncate">{displayValue}</span>
    </div>
  );
}

/**
 * 网站统计信息展示组件
 *
 * 显示网站运行统计数据，包括访问量、访客数等信息。
 * 数据仍由 TanStack Query 管理；加载中/失败直接不渲染，避免页脚跳动与报错占位。
 */
export function WebsiteStatsSection() {
  const { t } = useTranslation();
  const { data: stats, isLoading, error } = useWebsiteStats();

  if (isLoading || error || !stats) return null;

  const years = Math.floor(stats.runningDays / 365);
  const remainingDays = stats.runningDays % 365;
  const running = years > 0
    ? t('footer.stats.runningTime.withYears', { years, days: remainingDays, defaultValue: `${years}年${remainingDays}天` })
    : t('footer.stats.runningTime.daysOnly', { days: stats.runningDays, defaultValue: `${stats.runningDays}天` });

  return (
    <div className="mb-2 sm:mb-3">
      {/* 统计标签 - 采用彩色标签样式，移动端优化 */}
      <div className="flex flex-wrap justify-center items-center gap-1.5 sm:gap-2 md:gap-3 max-w-full overflow-hidden">
        {/* 运行时间标签 */}
        <StatTag
          icon="ri-calendar-line"
          label={t('footer.stats.siteRunning', { defaultValue: '运行' })}
          value={running}
          bgColor="bg-blue-500"
        />

        {/* 总访问量标签 */}
        <StatTag
          icon="ri-eye-line"
          label={t('footer.stats.totalViews', { defaultValue: '总访问' })}
          value={stats.totalViews}
          bgColor="bg-indigo-500"
        />

        {/* 总访客数标签 */}
        <StatTag
          icon="ri-user-3-line"
          label={t('footer.stats.totalVisitors', { defaultValue: '总访客' })}
          value={stats.totalVisitors}
          bgColor="bg-teal-500"
        />

        {/* 今日访问标签 */}
        <StatTag
          icon="ri-eye-line"
          label={t('footer.stats.todayViews', { defaultValue: '今日访问' })}
          value={stats.todayViews}
          bgColor="bg-red-500"
        />

        {/* 今日访客标签 */}
        <StatTag
          icon="ri-user-3-line"
          label={t('footer.stats.todayVisitors', { defaultValue: '今日访客' })}
          value={stats.todayVisitors}
          bgColor="bg-pink-500"
        />
      </div>
    </div>
  );
}
