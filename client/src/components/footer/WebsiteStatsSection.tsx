import { useTranslation } from 'react-i18next';
import { useWebsiteStats } from '../../hooks/useQueries';

/**
 * 网站统计小字行：总 PV/UV、今日 PV/UV、运行天数。
 * 旧版五枚彩色大标签与页脚其它标签抢视觉且窄屏换行拥挤，收敛为一行小字。
 * 加载中/失败直接不渲染，避免页脚高度跳动（CLS）与报错占位。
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

  const items = [
    `${t('footer.stats.siteRunning', { defaultValue: '运行' })} ${running}`,
    `${t('footer.stats.totalViews', { defaultValue: '总访问' })} ${stats.totalViews.toLocaleString()}`,
    `${t('footer.stats.totalVisitors', { defaultValue: '总访客' })} ${stats.totalVisitors.toLocaleString()}`,
    `${t('footer.stats.todayViews', { defaultValue: '今日访问' })} ${stats.todayViews.toLocaleString()}`,
    `${t('footer.stats.todayVisitors', { defaultValue: '今日访客' })} ${stats.todayVisitors.toLocaleString()}`,
  ];

  return (
    <p className="text-xs text-ink-3 tabular-nums text-center leading-relaxed">
      {items.map((item, i) => (
        <span key={item}>
          {i > 0 && <span className="mx-1.5 opacity-50" aria-hidden="true">·</span>}
          <span className="whitespace-nowrap">{item}</span>
        </span>
      ))}
    </p>
  );
}
