import React from 'react';
import { useTranslation } from 'react-i18next';
import { useGlassEffect, GLASS_LAYERS } from '../../hooks/useGlassEffect';
import { ClientConfigContext } from '../../state/config';
import { getAuthorConfig, getMusicConfig } from '../../utils/sidebarConfig';
import { useMusic } from '../../context/MusicContext';
import { AvatarWithFallback } from '../avatar';

interface ProfileCardProps {
  className?: string;
}

export function ProfileCard({ className = '' }: ProfileCardProps) {
  const { t } = useTranslation();
  const config = React.useContext(ClientConfigContext);
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);

  // 获取作者配置信息
  const authorConfig = getAuthorConfig(config);

  // 获取音乐配置信息
  const musicConfig = getMusicConfig(config);

  // 使用全局音乐状态
  const { isPlaying, loading, waitingForInteraction, togglePlay } = useMusic();





  // 如果没有配置作者信息，不显示组件
  if (!authorConfig.name && !authorConfig.bio) {
    return null;
  }

  // 社交媒体图标映射
  const socialIcons = {
    github: 'ri-github-fill',
    email: 'ri-mail-fill',
    wechat: 'ri-wechat-fill',
    twitter: 'ri-twitter-x-fill',
    telegram: 'ri-telegram-fill',
    qq: 'ri-qq-fill',
    bilibili: 'ri-bilibili-fill',
    youtube: 'ri-youtube-fill',
    weibo: 'ri-weibo-fill',
    instagram: 'ri-instagram-fill',
    linkedin: 'ri-linkedin-fill',
    discord: 'ri-discord-fill',
  };

  // 社交媒体链接处理
  const getSocialLink = (platform: string, value: string) => {
    switch (platform) {
      case 'github':
        return value.startsWith('http') ? value : `https://github.com/${value}`;
      case 'email':
        return value.startsWith('mailto:') ? value : `mailto:${value}`;
      case 'twitter':
        return value.startsWith('http') ? value : `https://twitter.com/${value}`;
      case 'telegram':
        return value.startsWith('http') ? value : `https://t.me/${value}`;
      case 'qq':
        return `tencent://message/?uin=${value}`;
      case 'wechat':
        return '#'; // 微信通常显示二维码或复制微信号
      case 'bilibili':
        return value.startsWith('http') ? value : `https://space.bilibili.com/${value}`;
      case 'youtube':
        return value.startsWith('http') ? value : `https://youtube.com/@${value}`;
      case 'weibo':
        return value.startsWith('http') ? value : `https://weibo.com/${value}`;
      case 'instagram':
        return value.startsWith('http') ? value : `https://instagram.com/${value}`;
      case 'linkedin':
        return value.startsWith('http') ? value : `https://linkedin.com/in/${value}`;
      case 'discord':
        return value.startsWith('http') ? value : `https://discord.gg/${value}`;
      default:
        return value;
    }
  };

  return (
    <div className={`rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden ${className}`}>
      {/* 内容区域 - 优化间距 */}
      <div className="p-3">
        {/* 头像和基本信息 */}
        <div className="flex flex-col items-center text-center mb-2">
          {/* 头像 */}
          <div className="relative mb-1.5">
            {/* 统一兜底链：author.avatar → 站点头像(AVATAR) → 首字母，不再因 author.avatar 未配而空白 */}
            <AvatarWithFallback
              src={authorConfig.avatar}
              name={authorConfig.name}
              className="w-20 h-20 rounded-full border-2 border-white/20 shadow-lg text-2xl"
            />
          </div>

          {/* 姓名 */}
          <h4 className="text-lg font-semibold t-primary mb-0.5">
            {authorConfig.name}
          </h4>

          {/* 简介 */}
          {authorConfig.bio && (
            <p className="text-sm text-neutral-600 dark:text-neutral-400 leading-relaxed line-clamp-2">
              {authorConfig.bio}
            </p>
          )}
        </div>

        {/* 社交链接 - 智能适应布局 */}
        {authorConfig.social && Object.keys(authorConfig.social).length > 0 && (() => {
          const socialEntries = Object.entries(authorConfig.social).filter(([_, value]) => value);
          const iconCount = socialEntries.length;

          // 智能布局策略
          const getLayoutConfig = (count: number) => {
            if (count <= 3) {
              return {
                containerClass: "flex justify-center gap-2",
                iconSize: "w-10 h-10",
                iconTextSize: "text-xl",
                maxIcons: count
              };
            } else if (count <= 6) {
              return {
                containerClass: "grid grid-cols-3 gap-1.5 max-w-[120px] mx-auto",
                iconSize: "w-9 h-9",
                iconTextSize: "text-lg",
                maxIcons: count
              };
            } else {
              return {
                containerClass: "grid grid-cols-4 gap-1.5 max-w-[160px] mx-auto",
                iconSize: "w-8 h-8",
                iconTextSize: "text-base",
                // 填了的平台全显示，不再截断到 6 个藏进 +N
                maxIcons: count
              };
            }
          };

          const config = getLayoutConfig(iconCount);
          const displayIcons = socialEntries.slice(0, config.maxIcons);
          const hasMore = iconCount > config.maxIcons;

          return (
            <div className="pt-2">
              <div className={config.containerClass}>
                {displayIcons.map(([platform, value]) => {
                  const iconClass = socialIcons[platform as keyof typeof socialIcons];
                  const link = getSocialLink(platform, value!);

                  return (
                    <a
                      key={platform}
                      href={link}
                      target={platform === 'email' || platform === 'qq' || platform === 'wechat' ? '_self' : '_blank'}
                      rel={platform === 'email' || platform === 'qq' || platform === 'wechat' ? undefined : 'noopener noreferrer'}
                      className={`group flex items-center justify-center ${config.iconSize} rounded-full bg-blue-600 hover:bg-blue-700 text-white transition-all duration-300 shadow-sm hover:shadow-md hover:scale-110 active:scale-95`}
                      title={t(`profile.social.${platform}`, { defaultValue: platform })}
                      aria-label={t(`profile.social.${platform}`, { defaultValue: platform })}
                    >
                      <i className={`${iconClass} ${config.iconTextSize} group-hover:scale-110 transition-transform duration-200`}></i>
                    </a>
                  );
                })}

                {/* 更多图标指示器 */}
                {hasMore && (
                  <div className={`flex items-center justify-center ${config.iconSize} rounded-full bg-gray-400 dark:bg-gray-600 text-white text-xs font-medium`}>
                    +{iconCount - config.maxIcons}
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* 音乐播放器 */}
        {musicConfig.enabled && musicConfig.url && (
          <div className={`border-t border-line-subtle/60 pt-3 ${authorConfig.social && Object.keys(authorConfig.social).length > 0 ? 'mt-3' : ''}`}>
            <div className="flex items-center gap-2">
              {/* 播放按钮 */}
              <button
                onClick={togglePlay}
                disabled={loading}
                className="flex items-center justify-center w-11 h-11 rounded-full bg-blue-600 hover:bg-blue-700 text-white transition-all duration-300 disabled:opacity-50 flex-shrink-0 shadow-sm hover:shadow-md hover:scale-110 active:scale-95"
                aria-label={isPlaying ? t('musicPlayer.pause') : t('musicPlayer.play')}
              >
                {loading ? (
                  <i className="ri-loader-4-line animate-spin text-base"></i>
                ) : isPlaying ? (
                  <i className="ri-pause-fill text-base"></i>
                ) : (
                  <i className="ri-play-fill text-base ml-0.5"></i>
                )}
              </button>

              {/* 音乐信息 */}
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-neutral-800 dark:text-neutral-200 truncate">
                  {musicConfig.title || t('musicPlayer.title')}
                </div>
                {waitingForInteraction ? (
                  <div className="text-xs text-blue-500 dark:text-blue-400 truncate animate-pulse">
                    {t('musicPlayer.click_to_play')}
                  </div>
                ) : musicConfig.artist ? (
                  <div className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
                    {musicConfig.artist}
                  </div>
                ) : null}
              </div>

              {/* 音乐唱片图标 - 优雅高级设计 */}
              <div className={`flex items-center justify-center w-10 h-10 rounded-full bg-gray-800 dark:bg-gray-200 text-white dark:text-gray-800 shadow-sm hover:shadow-md flex-shrink-0 relative overflow-hidden transition-all duration-300 hover:scale-110 active:scale-95 ${isPlaying ? 'animate-vinyl-spin' : ''}`}>
                {/* 唱片纹理 - 简约优雅 */}
                <div className="absolute inset-2 rounded-full border border-white/20 dark:border-gray-800/20"></div>
                {/* 唱片中心点 */}
                <div className="absolute w-1.5 h-1.5 bg-red-500 rounded-full"></div>
                {/* 唱片图标 */}
                <i className="ri-disc-line text-base text-red-500 relative z-10"></i>
              </div>
            </div>


          </div>
        )}


      </div>
    </div>
  );
}
