import React from 'react';
import { useTranslation } from 'react-i18next';
import { useGlassEffect, GLASS_LAYERS } from '../../hooks/useGlassEffect';
import { ClientConfigContext } from '../../state/config';
import { getMusicConfig } from '../../utils/sidebarConfig';
import { useMusic } from '../../context/MusicContext';

interface MusicPlayerProps {
  className?: string;
}

/**
 * 侧边栏音乐卡片：纯 UI，播放状态/进度/音量全部走 MusicContext 的
 * 唯一全局 <audio>。此前这里自带第二个 audio + 自动播放，与全局播放器
 * （及个人资料卡按钮）同时出声双重播放；全局空格快捷键还会劫持
 * 页面滚动与按钮/输入框的空格操作，一并移除——播放按钮本身可聚焦，
 * 空格/回车走原生按钮激活即可。
 */
export function MusicPlayer({ className = '' }: MusicPlayerProps) {
  const { t } = useTranslation();
  const config = React.useContext(ClientConfigContext);
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
  const {
    isPlaying, loading, currentTime, duration, volume, error,
    togglePlay, seek, setVolume,
  } = useMusic();

  const musicConfig = getMusicConfig(config);

  // Hooks 已全部无条件调用，早退安全
  if (!musicConfig.enabled || !musicConfig.url) {
    return null;
  }

  const formatTime = (seconds: number) => {
    if (!isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  if (error) {
    return (
      <div className={`rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden ${className}`}>
        <div className="px-4 py-3 border-b border-line-subtle/60">
          <h3 className="text-lg font-bold flex items-center gap-2 mt-0 mb-0">
            <i className="ri-music-2-line text-brand-text"></i>
            {t('musicPlayer.title', { defaultValue: '音乐播放器' })}
          </h3>
        </div>
        <div className="p-4 text-center">
          <p className="text-sm text-red-500 dark:text-red-400">
            {error === 'play'
              ? t('musicPlayer.playError', { defaultValue: '播放失败' })
              : t('musicPlayer.loadError', { defaultValue: '音频加载失败' })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden ${className}`}>
      {/* 头部 */}
      <div className="px-4 py-3 border-b border-line-subtle/60">
        <h3 className="text-lg font-bold flex items-center gap-2 mt-0 mb-0">
          <i className="ri-music-2-line text-brand-text"></i>
          {t('musicPlayer.title', { defaultValue: '音乐播放器' })}
        </h3>
      </div>

      {/* 播放器内容 */}
      <div className="p-4">
        {/* 音乐信息 */}
        <div className="text-center mb-4">
          <h4 className="text-sm font-semibold t-primary line-clamp-1">
            {musicConfig.title || t('musicPlayer.defaultTitle', { defaultValue: '背景音乐' })}
          </h4>
          {musicConfig.artist && (
            <p className="text-xs text-neutral-500 dark:text-neutral-400 line-clamp-1 mt-1">
              {musicConfig.artist}
            </p>
          )}
        </div>

        {/* 进度条 */}
        <div className="mb-4">
          <div className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400 mb-2">
            <span className="min-w-[35px]">{formatTime(currentTime)}</span>
            <div className="flex-1 relative">
              <div className="h-1 bg-neutral-200 dark:bg-neutral-700 rounded-full overflow-hidden">
                <div
                  className="h-full bg-theme transition-all duration-100"
                  style={{ width: duration > 0 ? `${(currentTime / duration) * 100}%` : '0%' }}
                />
              </div>
              <input
                type="range"
                min="0"
                max={duration || 0}
                value={currentTime}
                onChange={(e) => seek(Number(e.target.value))}
                aria-label={t('musicPlayer.progress', { defaultValue: '播放进度' })}
                className="absolute inset-0 w-full h-1 bg-transparent appearance-none cursor-pointer opacity-0"
              />
            </div>
            <span className="min-w-[35px]">{formatTime(duration)}</span>
          </div>
        </div>

        {/* 控制按钮 */}
        <div className="flex items-center justify-center gap-4 mb-4">
          <button
            onClick={togglePlay}
            disabled={loading}
            className="flex items-center justify-center w-10 h-10 rounded-full bg-theme text-white hover:bg-theme-dark transition-colors duration-200 disabled:opacity-50"
            aria-label={isPlaying ? t('musicPlayer.pause') : t('musicPlayer.play')}
          >
            {loading ? (
              <i className="ri-loader-4-line animate-spin text-lg"></i>
            ) : isPlaying ? (
              <i className="ri-pause-fill text-lg"></i>
            ) : (
              <i className="ri-play-fill text-lg ml-0.5"></i>
            )}
          </button>
        </div>

        {/* 音量控制 */}
        <div className="flex items-center gap-2">
          <i className="ri-volume-down-line text-sm text-neutral-500 dark:text-neutral-400 flex-shrink-0"></i>
          <div className="flex-1 relative">
            <div className="h-1 bg-neutral-200 dark:bg-neutral-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-theme transition-all duration-100"
                style={{ width: `${volume * 100}%` }}
              />
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              aria-label={t('musicPlayer.volume', { defaultValue: '音量' })}
              className="absolute inset-0 w-full h-1 bg-transparent appearance-none cursor-pointer opacity-0"
            />
          </div>
          <i className="ri-volume-up-line text-sm text-neutral-500 dark:text-neutral-400 flex-shrink-0"></i>
          <span className="text-xs text-neutral-500 dark:text-neutral-400 min-w-[30px] text-right">
            {Math.round(volume * 100)}%
          </span>
        </div>
      </div>
    </div>
  );
}
