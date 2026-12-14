import * as React from "react";
import { errorToMessage } from '../utils/error';
import {Helmet} from "react-helmet-async";
import {useTranslation} from "react-i18next";
import { InlineSpinner, MacOSSpinner } from "../components/loading";
import { formatDistance } from "date-fns";
import { zhCN, zhTW, ja, enUS } from "date-fns/locale";
import ReactModal from "react-modal";
import Popup from "reactjs-popup";
import {Link, useLocation} from "wouter";
import {useGlobalDialog} from "../components/dialog";
import {HashTag} from "../components/hashtag";
import {AvatarWithFallback} from "../components/avatar";
import {Waiting} from "../components/loading";
import {Markdown} from "../components/markdown";
import {ClientConfigContext} from "../state/config";
import {ProfileContext} from "../state/profile";
import {siteName} from "../utils/constants";
import {timeago} from "../utils/timeago";
import {Button, IconButton} from "../components/button";
import {Tips} from "../components/tips";
import {useLoginModal} from "../hooks/useLoginModal";
import {AdjacentSection} from "../components/adjacent_feed.tsx";

import { Pagination } from "../components/pagination";
import { RecentPosts } from "../components/recent_posts";
import { PageContainer } from "../components/container";
import useTableOfContents from "../hooks/useTableOfContents";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect";
import { useFeedCache, useCommentsCache, useDeleteFeed, usePublishComment, useDeleteComment, useTopFeed } from "../hooks/useQueries";
import { NotFoundPage } from './not-found';
// 移除CacheEventManager依赖，TanStack Query自动处理缓存失效


type Feed = {
  id: number;
  title: string | null;
  content: string;
  uid: number;
  createdAt: Date;
  updatedAt: Date;
  hashtags: {
    id: number;
    name: string;
  }[];
  user: {
    avatar: string | null;
    id: number;
    username: string;
    // 作者本人权限/注册时间（服务端详情接口下发；旧缓存可能缺失）
    permission?: number | null;
    createdAt?: string | Date | null;
  };
  pv: number;
  uv: number;
  top?: number;
};



export function FeedPage({ id, TOC, setContentReady }: { id: string, TOC: () => JSX.Element, setContentReady?: (ready: boolean) => void }) {
  const { t } = useTranslation();
  const profile = React.useContext(ProfileContext);

  // 使用缓存Hook替代直接API调用
  const { data: feed, loading, error, invalidate: invalidateFeedCache } = useFeedCache(id, !!id);

  const [headImage, setHeadImage] = React.useState<string>();
  // 关于页是 alias=about 的文章：只保留标题/正文/标签/作者卡，
  // 不挂统计、分享、上下篇、评论等整套文章部件
  const isAbout = id === 'about';

  // 注意：移除了CustomEvent监听器，因为现在使用TanStack Query的自动缓存失效机制

  // 使用智能毛玻璃效果
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
  const ref = React.useRef("");
  const [, setLocation] = useLocation();
  const { showAlert, showConfirm } = useGlobalDialog();
  const [top, setTop] = React.useState<number>(0);
  const config = React.useContext(ClientConfigContext);
  const counterEnabled = config.get<boolean>('counter.enabled');
  const [contentReady, setContentReadyState] = React.useState<boolean>(false);
  // 使用TanStack Query的删除mutation
  const deleteMutation = useDeleteFeed();

  // 使用TanStack Query的置顶mutation
  const topMutation = useTopFeed();

  function deleteFeed() {
    // 防止重复提交
    if (deleteMutation.isPending) return;

    // Confirm
    showConfirm(
      t("article.delete.title"),
      t("article.delete.confirm"),
      () => {
        if (!feed) return;

        deleteMutation.mutate(feed.id.toString(), {
          onSuccess: () => {
            // 显示成功消息，等待用户确认后再跳转，确保缓存失效完成
            showAlert(t("delete.success"), () => {
              // 用户关闭弹窗后再跳转，避免时序竞争问题
              window.location.replace("/");
            });
          },
          onError: (error: any) => {
            showAlert(errorToMessage(error) || t("delete.error"));
          }
        });
      })
  }
  function topFeed() {
    // 防止重复提交
    if (topMutation.isPending) return;

    const willTop = !(top > 0)
    const topNew = willTop ? 1 : 0;
    // Confirm
    showConfirm(
      willTop ? t("article.top.title") : t("article.untop.title"),
      willTop ? t("article.top.confirm") : t("article.untop.confirm"),
      () => {
        if (!feed) return;

        topMutation.mutate({
          feedId: feed.id,
          top: topNew
        }, {
          onSuccess: () => {
            showAlert(willTop ? t("article.top.success") : t("article.untop.success"));
            setTop(topNew);
          },
          onError: (error: any) => {
            showAlert(errorToMessage(error) || t("notification.operation_failed", { defaultValue: "操作失败" }));
          }
        });
      })
  }
  // 分享：复制反馈 + 系统分享可用性（挂载后判定，避免 SSR/首帧不一致）
  const [linkCopied, setLinkCopied] = React.useState(false);
  const [canSystemShare, setCanSystemShare] = React.useState(false);
  const copiedTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => {
    setCanSystemShare(typeof navigator !== 'undefined' && !!navigator.share);
    return () => clearTimeout(copiedTimer.current);
  }, []);
  const openShareWindow = (shareUrl: string) => {
    window.open(shareUrl, '_blank', 'noopener,noreferrer');
  };
  const copyArticleLink = async () => {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // 非安全上下文/剪贴板被拒时降级到 execCommand
      const ta = document.createElement('textarea');
      ta.value = url;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) { showAlert(t('share.copyFailed')); return; }
    }
    setLinkCopied(true);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setLinkCopied(false), 2000);
  };

  // 处理头图提取和内容就绪状态
  React.useEffect(() => {
    if (feed) {
      // Extract head image
      const img_reg = /!\[.*?\]\((.*?)\)/;
      const img_match = img_reg.exec(feed.content);
      if (img_match) {
        setHeadImage(img_match[1]);
      }

      // 置顶状态以服务端数据为准初始化/同步，否则已置顶文章会被误判为未置顶、无法取消
      setTop((feed as Feed).top ? 1 : 0);

      // 标记内容已加载完成
      setContentReadyState(true);
      if (setContentReady) {
        setContentReady(true);
      }
    } else {
      // 重置状态
      setHeadImage(undefined);
      setContentReadyState(false);
      if (setContentReady) {
        setContentReady(false);
      }
    }
  }, [feed, setContentReady]);

  return (
    <Waiting for={feed || error}>
      {feed && (
        <Helmet>
          <title>{`${feed.title ?? t('unnamed')} - ${process.env.NAME}`}</title>
          <meta property="og:site_name" content={siteName} />
          <meta property="og:title" content={feed.title ?? t('unnamed')} />
          <meta property="og:image" content={headImage ?? process.env.AVATAR} />
          <meta property="og:type" content="article" />
          <meta property="og:url" content={document.URL} />
          <meta
            name="og:description"
            content={
              feed.content.length > 200
                ? feed.content.substring(0, 200)
                : feed.content
            }
          />
          <meta name="author" content={feed.user.username} />
          <meta
            name="keywords"
            content={feed.hashtags.map(({ name }) => name).join(", ")}
          />
          <meta
            name="description"
            content={
              feed.content.length > 200
                ? feed.content.substring(0, 200)
                : feed.content
            }
          />
        </Helmet>
      )}
      <PageContainer className="flex flex-col lg:flex-row justify-center ani-show lg:gap-5">
        {error && (
          <>
            {error?.message === "Not found" ? (
              // 404页面：全宽布局，不显示侧边栏
              <div className="w-full">
                <NotFoundPage />
              </div>
            ) : (
              <div className="flex flex-col wauto rounded-2xl bg-w m-2 p-6 items-center justify-center space-y-2">
                <h1 className="text-xl font-bold t-primary mt-0 break-words max-w-full">{errorToMessage(error)}</h1>
                <Button
                  title={t("index.back")}
                  onClick={() => {
                    window.history.back();
                  }}
                />
              </div>
            )}
          </>
        )}
        {feed && !error && (
          <main className="w-full mt-5">
            <article
              className={`w-full rounded-2xl ${glassClass} pt-5 sm:pt-6 pb-5 sm:pb-6 px-4 sm:px-6 md:px-8 shadow-enhanced hover:shadow-enhanced-lg transition-all duration-300 border border-line-subtle/60`}
              aria-label={feed.title ?? "Unnamed"}
            >
              <div className="relative mb-3">
                <h1 className="text-center text-2xl sm:text-3xl font-bold t-primary break-all leading-tight mx-auto max-w-3xl mt-0">
                  {feed.title}
                </h1>
                {/* 桌面端按钮组，绝对定位右上角 */}
                {profile?.permission && (
                  <div className="absolute right-0 top-1 gap-2 hidden sm:flex article-action-group">
                    <div className="group relative">
                      <IconButton
                        icon="ri-skip-up-line"
                        title={top > 0 ? t("untop.title") : t("top.title")}
                        onClick={topFeed}
                        variant="ghost"
                        selected={top > 0}
                        className={`!w-9 !h-9 !rounded-xl !text-lg hover:scale-110 active:scale-95
                          ${top > 0
                            ? "!bg-transparent !text-blue-500 hover:!text-blue-600 hover:!bg-blue-50/50 dark:hover:!bg-blue-900/20 !border-transparent !shadow-none !ring-transparent focus-visible:!ring-brand/50"
                            : "!text-gray-400 hover:!text-gray-600 dark:!text-gray-500 dark:hover:!text-gray-300 hover:!bg-gray-50/50 dark:hover:!bg-gray-800/30"}`}
                      />
                      <span className="opacity-0 group-hover:opacity-100 transition pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 bg-gray-800 text-white text-xs rounded px-2 py-1 z-10 whitespace-nowrap">
                        {top > 0 ? t("untop.title") : t("top.title")}
                      </span>
                    </div>
                    <div className="group relative">
                      <Link
                        aria-label={t("edit")}
                        href={`/writing/${feed.id}`}
                        className="w-9 h-9 rounded-xl text-lg flex items-center justify-center text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300 hover:bg-gray-50/50 dark:hover:bg-gray-800/30 hover:scale-110 active:scale-95 transition-all duration-200"
                      >
                        <i className="ri-edit-2-line text-lg"></i>
                      </Link>
                      <span className="opacity-0 group-hover:opacity-100 transition pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 bg-gray-800 text-white text-xs rounded px-2 py-1 z-10 whitespace-nowrap">
                        {t("edit")}
                      </span>
                    </div>
                    <div className="group relative">
                      <IconButton
                        icon="ri-delete-bin-7-line"
                        title={t("delete.title")}
                        onClick={deleteFeed}
                        variant="ghost"
                        className="!w-9 !h-9 !rounded-xl !text-lg !text-red-400 hover:!text-red-500 hover:!bg-red-50/50 dark:hover:!bg-red-900/20 hover:scale-110 active:scale-95"
                      />
                      <span className="opacity-0 group-hover:opacity-100 transition pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 bg-gray-800 text-white text-xs rounded px-2 py-1 z-10 whitespace-nowrap">
                        {t("delete.title")}
                      </span>
                    </div>
                  </div>
                )}
                {/* 移动端按钮组，标题下方横排居中显示 */}
                {profile?.permission && (
                  <div className="flex sm:hidden justify-center mt-3 gap-4 article-action-group">
                    <div className="group relative">
                      <IconButton
                        icon="ri-skip-up-line"
                        title={top > 0 ? t("untop.title") : t("top.title")}
                        onClick={topFeed}
                        variant="ghost"
                        size="small"
                        selected={top > 0}
                        className={`!rounded-lg !text-base hover:scale-110 active:scale-95
                          ${top > 0
                            ? "!bg-transparent !text-blue-500 hover:!text-blue-600 hover:!bg-blue-50/50 dark:hover:!bg-blue-900/20 !border-transparent !shadow-none !ring-transparent focus-visible:!ring-brand/50"
                            : "!text-gray-400 hover:!text-gray-600 dark:!text-gray-500 dark:hover:!text-gray-300 hover:!bg-gray-50/50 dark:hover:!bg-gray-800/30"}`}
                      />
                      <span className="opacity-0 group-hover:opacity-100 transition pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 bg-gray-800 text-white text-xs rounded px-2 py-1 z-10 whitespace-nowrap">
                        {top > 0 ? t("untop.title") : t("top.title")}
                      </span>
                    </div>
                    <div className="group relative">
                      <Link
                        aria-label={t("edit")}
                        href={`/writing/${feed.id}`}
                        className="w-8 h-8 rounded-lg text-base flex items-center justify-center text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300 hover:bg-gray-50/50 dark:hover:bg-gray-800/30 hover:scale-110 active:scale-95 transition-all duration-200"
                      >
                        <i className="ri-edit-2-line"></i>
                      </Link>
                      <span className="opacity-0 group-hover:opacity-100 transition pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 bg-gray-800 text-white text-xs rounded px-2 py-1 z-10 whitespace-nowrap">
                        {t("edit")}
                      </span>
                    </div>
                    <div className="group relative">
                      <IconButton
                        icon="ri-delete-bin-7-line"
                        title={t("delete.title")}
                        onClick={deleteFeed}
                        variant="ghost"
                        size="small"
                        className="!rounded-lg !text-base !text-red-400 hover:!text-red-500 hover:!bg-red-50/50 dark:hover:!bg-red-900/20 hover:scale-110 active:scale-95"
                      />
                      <span className="opacity-0 group-hover:opacity-100 transition pointer-events-none absolute -top-8 left-1/2 -translate-x-1/2 bg-gray-800 text-white text-xs rounded px-2 py-1 z-10 whitespace-nowrap">
                        {t("delete.title")}
                      </span>
                    </div>
                  </div>
                )}
              </div>
              <hr className="my-4 h-1 border-0 rounded-full bg-gradient-to-r from-transparent via-blue-400 to-transparent opacity-70 animate-fadeIn" />
              <div className="mt-6 [&_a]:break-all [&_a]:max-w-full">
                <Markdown
                  content={feed.content}
                  onReady={() => {
                    setTimeout(() => {
                      if (setContentReady) {
                        setContentReady(true);
                      }
                    }, 100);
                  }}
                />
              </div>
              <div className="mt-8 pt-6 border-t border-gray-100 dark:border-gray-700/30 flex flex-col gap-6">
                {/* 标签区域 */}
                {feed.hashtags.length > 0 && (
                  <div className="flex flex-row flex-wrap gap-x-2 gap-y-1.5">
                    {feed.hashtags.map(({ name }, index) => (
                      <span key={`hashtag-${index}`}>
                        <HashTag name={name} />
                      </span>
                    ))}
                  </div>
                )}

                {/* 文章统计信息（关于页不显示） */}
                {!isAbout && (<div className={`grid gap-2 sm:gap-4 py-3 sm:py-4 px-3 sm:px-6 bg-surface-secondary/60 rounded-card border border-line-subtle/60 tabular-nums ${counterEnabled ? 'grid-cols-4' : 'grid-cols-2'}`}>
                  <div className="text-center min-w-0">
                    <div className="flex items-center justify-center gap-0.5 sm:gap-1 mb-0.5 sm:mb-1">
                      <i className="ri-calendar-line text-brand-text text-caption sm:text-sm" aria-hidden="true"></i>
                      <div className="text-xs sm:text-base font-bold text-ink truncate">{new Date(feed.createdAt).toLocaleDateString()}</div>
                    </div>
                    <div className="text-caption sm:text-xs text-ink-3">{t('feedDetail.publishDate')}</div>
                  </div>
                  <div className="text-center min-w-0">
                    <div className="flex items-center justify-center gap-0.5 sm:gap-1 mb-0.5 sm:mb-1">
                      <i className="ri-history-line text-info-text text-caption sm:text-sm" aria-hidden="true"></i>
                      <div className="text-xs sm:text-base font-bold text-ink truncate">{new Date(feed.updatedAt).toLocaleDateString()}</div>
                    </div>
                    <div className="text-caption sm:text-xs text-ink-3">{t('feedDetail.updateDate')}</div>
                  </div>
                  {counterEnabled && (
                    <>
                      <div className="text-center min-w-0">
                        <div className="flex items-center justify-center gap-0.5 sm:gap-1 mb-0.5 sm:mb-1">
                          <i className="ri-eye-line text-success-text text-caption sm:text-sm" aria-hidden="true"></i>
                          <div className="text-xs sm:text-base font-bold text-ink truncate">{feed.pv.toLocaleString()}</div>
                        </div>
                        <div className="text-caption sm:text-xs text-ink-3">{t('feedDetail.pageViews')}</div>
                      </div>
                      <div className="text-center min-w-0">
                        <div className="flex items-center justify-center gap-0.5 sm:gap-1 mb-0.5 sm:mb-1">
                          <i className="ri-user-3-line text-warning-text text-caption sm:text-sm" aria-hidden="true"></i>
                          <div className="text-xs sm:text-base font-bold text-ink truncate">{feed.uv.toLocaleString()}</div>
                        </div>
                        <div className="text-caption sm:text-xs text-ink-3">{t('feedDetail.uniqueVisitors')}</div>
                      </div>
                    </>
                  )}
                </div>)}

                {/* 作者信息卡片：徽标/加入年份取作者本人数据，不再借访客权限与文章年份 */}
                <div className="flex flex-col sm:flex-row items-center gap-4 py-5 px-4 sm:px-6 bg-surface-secondary/60 rounded-card border border-line-subtle/60">
                  <div className="relative flex-shrink-0">
                    <AvatarWithFallback
                      src={feed.user.avatar}
                      name={feed.user.username}
                      className="w-20 h-20 rounded-full border-2 border-surface shadow-enhanced transition-shadow duration-base hover:shadow-enhanced-lg"
                    />
                    {feed.user.permission === 1 && (
                      <div className="absolute -top-1 -right-1 bg-brand text-white rounded-full w-7 h-7 flex items-center justify-center shadow-enhanced" aria-hidden="true">
                        <i className="ri-verified-badge-fill text-sm"></i>
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0 text-center sm:text-left">
                    <h3 className="text-lg font-bold text-ink mb-1 truncate">
                      {feed.user.username}
                    </h3>
                    {config?.get<string>('author.bio') && (
                      <p className="text-sm text-ink-2 mb-3 line-clamp-3 break-words">
                        {config.get<string>('author.bio')}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-3 gap-y-1">
                      {feed.user.createdAt && !Number.isNaN(new Date(feed.user.createdAt).getTime()) && (
                        <span className="text-caption sm:text-xs text-ink-3 flex items-center gap-1 tabular-nums">
                          <i className="ri-calendar-line" aria-hidden="true"></i>
                          {t('feedDetail.joinedIn')} {new Date(feed.user.createdAt).getFullYear()}
                        </span>
                      )}
                      <span className="text-caption sm:text-xs text-ink-3 flex items-center gap-1">
                        <i className="ri-article-line" aria-hidden="true"></i>
                        {t('feedDetail.articleAuthor')}
                      </span>
                    </div>
                  </div>
                </div>

                {/* 社交分享区域（关于页不显示）：统一 Button variant，不再 !important 硬编码品牌色；
                    微信原走第三方二维码服务外泄文章 URL，已移除，系统分享/复制链接覆盖该场景 */}
                {!isAbout && (<div className="flex flex-col sm:flex-row items-center justify-between gap-4 py-4 px-4 sm:px-6 bg-surface-secondary/60 rounded-card border border-line-subtle/60">
                  <div className="flex items-center gap-3">
                    <i className="ri-share-line text-brand-text text-lg" aria-hidden="true"></i>
                    <span className="text-sm font-medium text-ink-2">{t('share.title')}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {canSystemShare && (
                      <Button variant="primary"
                        onClick={() => {
                          navigator.share({ title: feed.title ?? undefined, text: `${feed.title} - ${siteName}`, url: window.location.href })
                            .catch(() => { /* 用户取消系统分享不报错 */ });
                        }} ariaLabel={t('share.system')}>
                        <i className="ri-share-forward-line" aria-hidden="true"></i>
                        <span>{t('share.system')}</span>
                      </Button>
                    )}
                    <Button variant="info"
                      onClick={() => {
                        const url = window.location.href;
                        const text = `${feed.title} - ${siteName}`;
                        openShareWindow(`https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`);
                      }} ariaLabel={t('share.twitter')}>
                      <i className="ri-twitter-x-line" aria-hidden="true"></i>
                      <span>Twitter</span>
                    </Button>
                    <Button variant="info"
                      onClick={() => {
                        const url = window.location.href;
                        const text = `${feed.title} - ${siteName}`;
                        openShareWindow(`https://connect.qq.com/widget/shareqq/index.html?url=${encodeURIComponent(url)}&title=${encodeURIComponent(text)}`);
                      }} ariaLabel={t('share.qq')}>
                      <i className="ri-qq-line" aria-hidden="true"></i>
                      <span>QQ</span>
                    </Button>
                    <Button variant="info"
                      onClick={() => {
                        const url = window.location.href;
                        const text = `${feed.title} - ${siteName}`;
                        openShareWindow(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
                      }} ariaLabel={t('share.telegram')}>
                      <i className="ri-telegram-line" aria-hidden="true"></i>
                      <span>Telegram</span>
                    </Button>
                    <Button variant="secondary"
                      onClick={copyArticleLink} ariaLabel={t('share.copyLink')}>
                      <i className={linkCopied ? "ri-check-line text-success-text" : "ri-link"} aria-hidden="true"></i>
                      <span aria-live="polite">{linkCopied ? t('share.copied') : t('share.copyLink')}</span>
                    </Button>
                  </div>
                </div>)}
              </div>
            </article>
            {!isAbout && <AdjacentSection id={id} setError={() => {}} />}
            {feed && !isAbout && <Comments id={`${feed.id}`} />}
          </main>
        )}
        {/* 侧边栏，仅大屏显示，且不是404页面时才显示 */}
        {!error && (
          <aside className="hidden lg:flex flex-col w-[260px] flex-shrink-0 gap-6 mt-5">
            <section className="sticky top-[5.5rem] max-h-[calc(100vh-5.5rem)] flex flex-col overflow-hidden">
              <div className={`flex-shrink-0 mb-6 rounded-2xl ${glassClass} shadow-enhanced border border-line-subtle/60 overflow-hidden`}>
                <div className="px-4 py-3 border-b border-line-subtle/60">
                  <h3 className="text-lg font-bold flex items-center gap-2 mt-0 mb-0">
                    <i className="ri-list-unordered text-brand-text"></i>
                    {t('toc.title', { defaultValue: '目录' })}
                  </h3>
                </div>
                <div className="p-4">
                  <div className="custom-scrollbar max-h-[50vh] overflow-y-auto pr-1">
                    <TOC />
                  </div>
                </div>
              </div>
              {!isAbout && (
              <div className="flex-1 min-h-0">
                <RecentPosts />
              </div>)}
            </section>
          </aside>
        )}
      </PageContainer>
    </Waiting>
  );
}

export { TOCHeader } from "../components/toc-header";
function CommentInput({
  id,
  onRefresh,
  parentId,
  replyTo,
  onCancel,
  compact = false,
}: {
  id: string;
  onRefresh: () => void;
  parentId?: number;
  replyTo?: string;
  onCancel?: () => void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const [content, setContent] = React.useState("");
  const [nickname, setNickname] = React.useState("");
  const nicknameId = `comment-nickname-${id}-${parentId ?? 'root'}`;
  const [isAnonymous, setIsAnonymous] = React.useState(false);
  const [error, setError] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const { showAlert, showConfirm } = useGlobalDialog();
  const profile = React.useContext(ProfileContext);
  const { LoginModal, setIsOpened } = useLoginModal();

  // 使用TanStack Query的评论发布mutation
  const publishCommentMutation = usePublishComment();

  // 使用智能毛玻璃效果
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
  

  function errorHumanize(error: string) {
    if (error === "Unauthorized") return t("login.required");
    else if (error === "Content is required") return t("comment.empty_content");
    else if (error === "Nickname is required for anonymous comments") return t("comment.anonymous.nickname_empty");
    return error;
  }
  
  function submit() {
    // 防止重复提交
    if (submitting || publishCommentMutation.isPending) return;

    if (!profile && !isAnonymous) {
      setIsOpened(true)
      return;
    }

    if (isAnonymous && !nickname.trim()) {
      setError(t("comment.anonymous.nickname_empty"));
      return;
    }

    if (!content.trim()) {
      setError(t("comment.empty_content"));
      return;
    }

    setSubmitting(true);
    setError("");

    publishCommentMutation.mutate({
      feedId: id,
      content,
      isAnonymous,
      nickname: isAnonymous ? nickname : undefined,
      email: undefined, // 邮箱不再收集/落库
      parentId: parentId ? parentId.toString() : undefined
    }, {
      onSuccess: () => {
        setSubmitting(false);
        setContent("");
        if (isAnonymous) setNickname("");
        setError("");
        showAlert(t("comment.success"), () => {
          onCancel?.();
          onRefresh();
        });
      },
      onError: (error: any) => {
        setSubmitting(false);
        setError(errorHumanize(errorToMessage(error) || "Unknown error"));
      }
    });
  }
  
  return (
    <div className={`w-full ${compact ? 'bg-surface-secondary/60 rounded-lg border border-line-subtle/60' : `${glassClass} rounded-2xl shadow-enhanced hover:shadow-enhanced-lg border border-line-subtle/60`} transition-all duration-300 overflow-hidden`}>
      {!compact && (
        <div className="px-5 py-3.5 border-b border-line-subtle/60 flex justify-between items-center">
        <h3 className="text-base font-medium flex items-center gap-2">
          <i className={`${parentId ? "ri-reply-line" : "ri-chat-new-line"} text-brand-text`}></i>
          {parentId ? t("comment.reply_to", { name: replyTo ?? '' }) : (isAnonymous ? t("comment.anonymous.title") : t("comment.title"))}
        </h3>
        
        <div className="flex items-center gap-3">
          {parentId && onCancel && (
            <Button
              variant="ghost"
              onClick={onCancel}
              className="hover:!translate-y-0"
            >
              <i className="ri-close-line" aria-hidden="true"></i>
              {t("cancel")}
            </Button>
          )}
          <span className="text-xs text-ink-3 mr-2">{t("comment.anonymous.switch")}</span>
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              aria-label={t("comment.anonymous.switch")}
              className="sr-only peer"
              checked={isAnonymous}
              onChange={() => {
                setIsAnonymous(!isAnonymous);
                setError("");
              }}
            />
            <div className="w-9 h-5 bg-line-subtle rounded-full peer peer-focus:ring-2 peer-focus:ring-brand/50 peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:start-[2px] after:bg-white after:border-line after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-brand"></div>
          </label>
        </div>
      </div>
      )}

      {/* 紧凑模式的匿名切换 */}
      {compact && (
        <div className="px-3 py-2 border-b border-line-subtle/60 flex justify-between items-center">
          <span className="text-xs text-ink-3">{t("comment.anonymous.switch")}</span>
          <label className="relative inline-flex items-center cursor-pointer">
            <input
              type="checkbox"
              aria-label={t("comment.anonymous.switch")}
              className="sr-only peer"
              checked={isAnonymous}
              onChange={() => {
                setIsAnonymous(!isAnonymous);
                setError("");
              }}
            />
            <div className="w-8 h-4 bg-line-subtle rounded-full peer peer-focus:ring-1 peer-focus:ring-brand/50 peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[1px] after:start-[1px] after:bg-white after:border-line after:border after:rounded-full after:h-3 after:w-3 after:transition-all peer-checked:bg-brand"></div>
          </label>
        </div>
      )}

      {isAnonymous && (
        <div className="px-4 py-3 border-b border-line-subtle/60 flex flex-wrap gap-3">
          <div className="w-full sm:w-[48%]">
            <label htmlFor={nicknameId} className="block text-xs font-medium text-ink-3 mb-1">{t("comment.anonymous.nickname")} *</label>
          <div className="relative">
            <div className="absolute inset-y-0 start-0 flex items-center ps-3 pointer-events-none">
              <i className="ri-user-smile-line text-ink-3" aria-hidden="true"></i>
            </div>
            <input
                id={nicknameId}
              type="text"
                className={`${glassClass} border border-line text-ink text-sm rounded-lg block w-full ps-10 p-2.5 focus:ring-brand focus:border-brand focus:outline-none`}
              placeholder={t("comment.anonymous.nickname_placeholder")}
              maxLength={50}
              autoComplete="off"
              value={nickname}
              onChange={(e) => {
                setNickname(e.target.value);
                setError("");
              }}
            />
            </div>
          </div>
          
        </div>
      )}
      
      {(profile || isAnonymous) ? (
        <div className="px-4 py-4">
          <textarea
            aria-label={t("comment.placeholder.title")}
            placeholder={t("comment.placeholder.title")}
            className={`w-full min-h-24 p-3 ${glassClass} border border-line rounded-lg focus:ring-brand focus:border-brand focus:outline-none resize-y text-xs sm:text-sm text-ink`}
            value={content}
            maxLength={500}
            onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
              setContent(e.target.value);
              setError("");
            }}
          />
          
          <div className="flex justify-between items-center mt-3">
            {error && (
              <div role="alert" className="text-error-text text-xs bg-error/10 px-3 py-1.5 rounded-full flex items-center">
                <i className="ri-error-warning-line mr-1"></i>
                {error}
              </div>
            )}

            {/* 字数统计 */}
            <div className={`text-xs tabular-nums ${content.length >= 480 ? 'text-warning-text font-medium' : 'text-ink-3'}`} aria-live="polite">
              {content.length}/500
            </div>

            <Button
              title={submitting ? t("publishing") : t("comment.submit")}
              onClick={submit}
              disabled={submitting}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-10 px-4">
          <div className="mb-4 text-center">
            <i className="ri-user-follow-line text-5xl text-line mb-3 block" aria-hidden="true"></i>
            <p className="text-ink-3 text-sm">{t("login.required")}</p>
          </div>
          <Button
            title={t("login.title")}
            onClick={() => setIsOpened(true)}
          />
        </div>
      )}
    </div>
  );
}

type Comment = {
  id: number;
  content: string;
  createdAt: Date;
  updatedAt: Date;
  userId?: number;
  parentId?: number;
  nickname?: string;
  user?: {
    id: number;
    username: string;
    avatar: string | null;
    permission: number | null;
  };
  replies?: Comment[];
};

function Comments({ id }: { id: string }) {
  const config = React.useContext(ClientConfigContext);
  const { t } = useTranslation();
  const [currentPage, setCurrentPage] = React.useState(1);
  const commentsPerPage = 5; // 每页5条根评论（服务端分页，>200 条可达）

  const { data: comments = [], size: rootTotal, total: totalAll, loading, error, invalidate: invalidateComments } = useCommentsCache(id, !!id, currentPage, commentsPerPage);

  // 使用智能毛玻璃效果
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);

  // 总数以服务端为准：size=根评论数（分页口径），total=含回复总数
  const totalComments = totalAll || rootTotal || comments.length;
  React.useEffect(() => {
    if (rootTotal > 0 && currentPage > Math.ceil(rootTotal / commentsPerPage)) {
      setCurrentPage(Math.ceil(rootTotal / commentsPerPage));
    }
  }, [rootTotal, currentPage, commentsPerPage]);

  // 提供给CommentInput的刷新函数
  const loadComments = React.useCallback(() => {
    invalidateComments();
  }, [invalidateComments]);

  const currentComments = comments; // 服务端已分页
  const totalPages = Math.max(1, Math.ceil((rootTotal || comments.length) / commentsPerPage));

  // 页码变化处理函数
  const handlePageChange = (page: number) => {
    setCurrentPage(page);
    document.getElementById('comments-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  
  return (
    <>
      {config.get<boolean>('comment.enabled') && (
        <div id="comments-section" className="w-full flex flex-col justify-center items-center space-y-5">
          
          <CommentInput id={id} onRefresh={loadComments} />
          
          {loading ? (
            <div className={`w-full ${glassClass} rounded-2xl p-8 flex justify-center shadow-enhanced hover:shadow-enhanced-lg transition-all duration-300 border border-line-subtle/60`}>
              <div className="flex items-center space-x-3">
                <MacOSSpinner size="small" />
                <p className="text-ink-3 text-sm">{t("loading")}</p>
              </div>
            </div>
          ) : error ? (
            <div className={`w-full rounded-2xl ${glassClass} p-6 shadow-enhanced hover:shadow-enhanced-lg transition-all duration-300 border border-line-subtle/60`}>
              <div className="flex flex-col items-center">
                <div className="w-12 h-12 bg-error/10 rounded-full flex items-center justify-center mb-3">
                  <i className="ri-error-warning-line text-xl text-error-text"></i>
                </div>
                <h3 className="text-base font-medium text-ink mb-2 break-words max-w-full">{errorToMessage(error)}</h3>
                <Button
                  variant="primary"
                  onClick={loadComments}
                  className="mt-2 !gap-1 !rounded-2xl !shadow-none hover:!shadow-none hover:!translate-y-0"
                >
                  <i className="ri-refresh-line" aria-hidden="true"></i>
                  {t("reload")}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {comments.length > 0 ? (
                <div className="w-full space-y-4">
                  <div className={`w-full ${glassClass} rounded-2xl shadow-enhanced transition-shadow duration-base overflow-hidden border border-line-subtle/60`}>
                    <div className="px-6 py-4 border-b border-line-subtle/60">
                      <div className="flex justify-between items-center">
                        <h3 className="text-lg font-semibold flex items-center gap-2 text-ink">
                          <i className="ri-chat-3-line text-brand-text" aria-hidden="true"></i>
                          {t('comment.list.title', { count: totalComments })}
                        </h3>
                        <Button
                          variant="ghost"
                          onClick={loadComments}
                          className="hover:!translate-y-0"
                        >
                          <i className="ri-refresh-line" aria-hidden="true"></i>
                          {t("reload")}
                        </Button>
                      </div>
                    </div>
                  
                    <div className="p-6 space-y-3">
                      {currentComments.map((comment, idx) => (
                        <div key={comment.id != null ? comment.id : idx}>
                          <CommentItem
                            comment={comment}
                            onRefresh={loadComments}
                            feedId={id}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                  
                  {totalPages > 1 && (
                    <div className="mt-6 flex justify-center">
                    <Pagination
                      currentPage={currentPage}
                      totalPages={totalPages}
                      onPageChange={handlePageChange}
                      siblingCount={1}
                      className=""
                      aria-label={t("comment.pagination.title", { defaultValue: "评论分页" })}
                    />
                    </div>
                  )}
                </div>
              ) : (
                <div className={`w-full ${glassClass} rounded-2xl p-8 shadow-enhanced transition-shadow duration-base border border-line-subtle/60`}>
                  <div className="flex flex-col items-center">
                    <div className="w-12 h-12 bg-surface-secondary rounded-full flex items-center justify-center mb-3">
                      <i className="ri-chat-1-line text-xl text-ink-3"></i>
                    </div>
                    <h3 className="text-base font-medium text-ink mb-2">{t("comment.empty_list")}</h3>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

function CommentItem({
  comment,
  onRefresh,
  feedId,
  depth = 0
}: {
  comment: Comment;
  onRefresh: () => void;
  feedId: string;
  depth?: number;
}) {
  const { showAlert, showConfirm } = useGlobalDialog();
  const { t, i18n } = useTranslation();
  const profile = React.useContext(ProfileContext);
  const [showReplyForm, setShowReplyForm] = React.useState(false);
  const [isHovered, setIsHovered] = React.useState(false);
  const [showAllReplies, setShowAllReplies] = React.useState(false);

  // 使用TanStack Query的评论删除mutation
  const deleteCommentMutation = useDeleteComment();

  // 使用智能毛玻璃效果
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);

  // 健壮的折叠策略 - 统一逻辑
  const INITIAL_REPLIES_COUNT = 3; // 所有层级统一先显示3条回复
  const repliesArray = Array.isArray(comment.replies) ? comment.replies : [];
  const hasMoreReplies = repliesArray.length > INITIAL_REPLIES_COUNT;

  // 修复：统一回复排序逻辑，与后端保持一致
  const getSortedReplies = (replies: any[]) => {
    if (!replies) return [];

    // 修复：回复按时间正序排序（旧的在前），保持对话的连续性
    // 这与后端的排序逻辑保持一致，确保回复显示在正确位置
    const sorted = [...replies].sort((a, b) =>
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );

    return sorted;
  };

  const sortedReplies = getSortedReplies(repliesArray);
  const displayedReplies = showAllReplies
    ? sortedReplies
    : sortedReplies.slice(0, INITIAL_REPLIES_COUNT);

  // 优化展开/收起处理函数
  const handleToggleReplies = React.useCallback(() => {
    setShowAllReplies(prev => !prev);
  }, []);


  
  function deleteComment() {
    // 防止重复提交
    if (deleteCommentMutation.isPending) return;

    showConfirm(
      t("delete.comment.title"),
      t("delete.comment.confirm"),
      () => {
        deleteCommentMutation.mutate({
          commentId: comment.id,
          feedId: feedId
        }, {
          onSuccess: () => {
            showAlert(t("delete.success"), () => {
              onRefresh();
            });
          },
          onError: (error: any) => {
            showAlert(errorToMessage(error) || t("notification.delete_failed"));
          }
        });
      }
    );
  }

  // 判断是否是匿名评论 - 修复逻辑：没有user但有nickname的是匿名评论
  const isAnonymous = !comment.user && !!comment.nickname;

  // 匿名昵称（服务端已剥离历史 nickname|email 中的邮箱段）
  const displayName = (comment.nickname || '').split('|')[0];

  // 匿名头像统一品牌渐变（token），不再用彩虹色表
  const anonymousAvatarClass = 'from-brand to-info';

  // 新的层级设计策略 - 限制3层嵌套，使用@提及系统
  const maxNestingDepth = 3; // 最多3层嵌套
  const maxPhysicalDepth = 2; // 最多2层物理缩进
  const effectiveDepth = Math.min(depth, maxPhysicalDepth);
  const isDeepReply = depth > maxPhysicalDepth; // 是否为深层回复
  const canReply = depth < maxNestingDepth; // 是否可以继续回复
  
  // 判断是否有删除权限 - 修改逻辑，使用permission替代admin
  const canDelete = profile && 
    (profile.permission || (!isAnonymous && comment.user && profile.id === comment.user.id));

  // 计算缩进和样式 - 响应式优化
  const getCommentStyles = () => {
    if (depth === 0) {
      return {
        container: `${glassClass} rounded-xl border border-line-subtle/60 shadow-enhanced hover:shadow-enhanced-lg hover:border-brand/30 transition-all duration-300`,
        indent: '',
        padding: 'p-4 sm:p-6'
      };
    }

    // 优化的缩进系统：移动端友好，避免过度挤压
    const indentClass = effectiveDepth === 0 ? '' :
                       effectiveDepth === 1 ? 'ml-3 sm:ml-6 pl-2 sm:pl-4' :
                       'ml-4 sm:ml-8 pl-2 sm:pl-4'; // 第2层及以上固定缩进，移动端更紧凑

    // 响应式层级样式配置 - 移动端友好
    const styleConfigs = [
      {
        border: 'border-l-2 sm:border-l-4 border-brand/60',
        bg: `${glassClass}`,
        accent: 'blue'
      }, // 第1层
      {
        border: 'border-l-2 sm:border-l-4 border-success/60',
        bg: `${glassClass}`,
        accent: 'green'
      }, // 第2层
      {
        border: 'border-l-2 sm:border-l-4 border-info/60',
        bg: `${glassClass}`,
        accent: 'purple'
      } // 第3层及以上
    ];

    const config = styleConfigs[Math.min(depth - 1, styleConfigs.length - 1)];

    // 为深层回复添加微妙的视觉区分
    const containerClass = isDeepReply
      ? `${glassClass} rounded-lg border-l-2 border-line-subtle bg-surface-secondary/40`
      : `${config.bg} rounded-lg ${config.border}`;

    return {
      container: containerClass,
      indent: indentClass,
      padding: depth > 1 ? 'p-3 sm:p-4' : 'p-4 sm:p-5', // 优化移动端内边距，确保可读性
      accent: config.accent
    };
  };

  const styles = getCommentStyles();

  return (
    <div
      className={`group relative transition-all duration-200 ease-out ${styles.container} ${styles.indent} ${
        isHovered ? 'shadow-enhanced-lg border-brand/40' : 'shadow-enhanced hover:shadow-enhanced-lg'
      } ${depth === 0 ? 'mb-6' : depth === 1 ? 'mb-4' : 'mb-3'}`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div className={styles.padding}>
        {/* 用户信息头部 */}
        <div className="flex items-start justify-between mb-3">
          <div className="flex items-start space-x-2 sm:space-x-3 flex-1 min-w-0">
            {/* 头像 - 根据深度调整大小 */}
            <div className="flex-shrink-0">
              {!isAnonymous && comment.user ? (
                <div className="relative">
                  <AvatarWithFallback
                    src={comment.user.avatar}
                    name={comment.user.username}
                    className={`${depth === 0 ? 'w-8 h-8 sm:w-10 sm:h-10' : depth === 1 ? 'w-7 h-7 sm:w-9 sm:h-9' : 'w-6 h-6 sm:w-8 sm:h-8'} rounded-full ring-1 sm:ring-2 ring-line-subtle transition-all duration-300 hover:scale-110 hover:ring-brand/50`}
                  />
                  {comment.user.permission === 1 && (
                    <div className={`absolute -top-1 -right-1 bg-brand text-white rounded-full ${depth === 0 ? 'w-4 h-4' : 'w-3 h-3'} flex items-center justify-center`}>
                      <i className={`ri-verified-badge-fill ${depth === 0 ? 'text-[10px]' : 'text-[8px]'}`}></i>
                    </div>
                  )}
                </div>
              ) : (
                <div className={`${depth === 0 ? 'w-8 h-8 sm:w-10 sm:h-10' : depth === 1 ? 'w-7 h-7 sm:w-9 sm:h-9' : 'w-6 h-6 sm:w-8 sm:h-8'} rounded-full bg-gradient-to-br ${anonymousAvatarClass} flex items-center justify-center shadow-lg ring-2 ring-surface transition-all duration-300 hover:scale-110`}>
                  <i className={`ri-user-line text-white ${depth === 0 ? 'text-sm sm:text-lg' : depth === 1 ? 'text-xs sm:text-base' : 'text-xs sm:text-sm'} drop-shadow-sm`}></i>
                </div>
              )}
            </div>

            {/* 用户信息 */}
            <div className="flex-1 min-w-0 overflow-hidden">
              <div className="flex items-center space-x-1 sm:space-x-2 mb-1 flex-wrap">
                <h4 className="text-sm font-semibold text-ink truncate">
                  {!isAnonymous && comment.user ? comment.user.username : displayName}
                </h4>

                {/* 深层回复的@提及信息 */}
                {isDeepReply && comment.parentId && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-surface-secondary text-ink-2 flex-shrink-0">
                    <i className="ri-at-line mr-1"></i>
                    <span>{t('comment.reply_to_deep')}</span>
                  </span>
                )}

                {isAnonymous && (
                  <span className="inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-full text-xs font-medium bg-brand/10 text-brand-text flex-shrink-0">
                    <i className="ri-user-line mr-0.5 sm:mr-1"></i>
                    <span>{t("comment.anonymous.tag")}</span>
                  </span>
                )}
              </div>

              {/* 回复路径和时间 - 移动端优化 */}
              <div className="flex items-center space-x-1 sm:space-x-3 text-xs text-ink-3 overflow-hidden">
                {depth > 0 && (
                  <div className="flex items-center space-x-1 flex-shrink-0">
                    <div className={`px-1.5 sm:px-2 py-0.5 rounded-full text-[10px] font-medium ${
                      depth === 1 ? 'bg-brand/10 text-brand-text' :
                      depth === 2 ? 'bg-success/10 text-success-text' :
                      'bg-info/10 text-info-text'
                    }`}>
                      <i className="ri-reply-line mr-0.5 sm:mr-1"></i>
                      L{depth}
                    </div>
                  </div>
                )}
                <time dateTime={new Date(comment.createdAt).toISOString()} title={new Date(comment.createdAt).toLocaleString()} className="flex items-center min-w-0 truncate text-ink-3">
                  {depth > 0 && <span className="text-line mr-1 sm:mr-2 hidden sm:inline">•</span>}
                  <i className="ri-time-line mr-0.5 sm:mr-1 flex-shrink-0 opacity-70"></i>
                  <span className="truncate font-medium">
                    {formatDistance(new Date(comment.createdAt), new Date(), {
                      addSuffix: true,
                      locale: i18n.language === 'zh-CN' ? zhCN :
                             i18n.language === 'zh-TW' ? zhTW :
                             i18n.language === 'ja' ? ja : enUS
                    })}
                  </span>
                </time>
              </div>
            </div>
          </div>

          {/* 操作按钮 - 移动端友好优化 */}
          <div className={`flex items-center space-x-0.5 sm:space-x-1 transition-all duration-300 flex-shrink-0 ${
            isHovered ? 'opacity-100' : 'opacity-70 sm:opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          }`}>
            {/* 回复按钮 - 限制3层嵌套 */}
            {canReply && (
              <IconButton
                icon={`ri-reply-line transition-transform duration-300 ${showReplyForm ? 'rotate-180' : 'rotate-0'}`}
                title={t('comment.reply_to', { name: isAnonymous ? displayName : comment.user?.username || 'Unknown' })}
                onClick={() => setShowReplyForm(!showReplyForm)}
                variant="ghost"
                selected={showReplyForm}
                className={showReplyForm ? '!bg-brand/10 !text-brand-text' : ''}
              />
            )}



            {canDelete && (
              <IconButton
                icon="ri-delete-bin-line"
                title={t("delete.title")}
                onClick={deleteComment}
                variant="danger"
                className="!bg-transparent !border-transparent !shadow-none !text-ink-3 hover:!bg-error/10 hover:!text-error-text"
              />
            )}
          </div>
        </div>

        {/* 评论内容 - 修复链接溢出问题 */}
        <div className="prose prose-sm sm:prose-base dark:prose-invert max-w-none text-ink-2 leading-relaxed sm:leading-loose [&_a]:break-all [&_a]:max-w-full">
          <Markdown content={comment.content} toc={false} />
        </div>
      </div>

      {/* 简洁的回复表单 - 重新设计 */}
      {showReplyForm && (
        <div className="mt-4 px-4 sm:px-6 pb-4 animate-in slide-in-from-top-2 duration-300">
          {/* 简洁的回复提示 */}
          <div className="flex items-center justify-between mb-3 px-1">
            <div className="flex items-center text-xs text-ink-3">
              <i className="ri-corner-down-right-line mr-1"></i>
              <span>{t('comment.reply_to_prefix')} @{isAnonymous ? displayName : comment.user?.username}</span>
            </div>
            <IconButton
              icon="ri-close-line"
              title={t('comment.close_reply')}
              onClick={() => setShowReplyForm(false)}
              variant="ghost"
              size="small"
            />
          </div>

          {/* 直接嵌入简化的评论输入 */}
          <CommentInput
            id={feedId}
            onRefresh={onRefresh}
            parentId={comment.id}
            replyTo={isAnonymous ? displayName : comment.user?.username}
            onCancel={() => setShowReplyForm(false)}
            compact={true}
          />
        </div>
      )}

      {/* 回复列表 */}
      {repliesArray.length > 0 && (
        <div className="mt-4 mx-4 sm:mx-6 border-t border-line-subtle/60 pt-4 pb-4">
          {/* macOS风格回复统计信息 */}
          <div className="flex items-center justify-between text-sm mb-3 py-3 px-4 bg-surface-secondary/60 rounded-xl border border-line-subtle/60 backdrop-blur-sm">
            <div className="flex items-center space-x-2">
              <i className={`ri-chat-3-line ${
                depth === 0 ? 'text-brand-text' :
                depth === 1 ? 'text-success-text' :
                'text-info-text'
              }`}></i>
              <span className="font-medium text-ink">
                {t('comment.replies_count', { count: repliesArray.length })}
              </span>
              {repliesArray.length > 5 && (
                <span className="px-2 py-0.5 bg-warning/10 text-warning-text rounded-full text-xs">
                  {t('comment.popular')}
                </span>
              )}
            </div>

            {/* 统一的展开/折叠按钮 */}
            {hasMoreReplies && (
              <Button
                variant="secondary"
                selected={showAllReplies}
                onClick={handleToggleReplies}
                className="hover:!translate-y-0"
              >
                <span>{showAllReplies ? t('comment.collapse_replies') : t('comment.expand_replies', { count: Math.max(0, repliesArray.length - INITIAL_REPLIES_COUNT) })}</span>
                <i className={`ri-arrow-${showAllReplies ? 'up' : 'down'}-s-line transition-transform duration-300 ${showAllReplies ? 'rotate-180' : 'rotate-0'}`} aria-hidden="true"></i>
              </Button>
            )}
          </div>

          {/* 回复列表 */}
          <div className={depth === 0 ? 'space-y-4' : 'space-y-3'}>
            {displayedReplies?.map((reply, index) => (
              <div key={reply.id} className="relative">
                {/* 简化的连接线系统 - 避免视觉干扰 */}
                {index < displayedReplies.length - 1 && effectiveDepth > 0 && (
                  <div className={`absolute left-2 sm:left-3 top-8 sm:top-10 w-px h-full opacity-20 ${
                    effectiveDepth === 1 ? 'bg-brand/40' : 'bg-line'
                  }`}></div>
                )}

                {/* 简化的连接点 - 仅在有层级时显示 */}
                {effectiveDepth > 0 && (
                  <div className={`absolute left-1.5 sm:left-2.5 top-4 sm:top-5 w-1 h-1 rounded-full ${
                    effectiveDepth === 1 ? 'bg-brand/60' : 'bg-ink-3/60'
                  }`}></div>
                )}

                <div className="ml-4 sm:ml-6">
                  <CommentItem
                    comment={reply}
                    onRefresh={onRefresh}
                    feedId={feedId}
                    depth={depth + 1}
                  />
                </div>
              </div>
            ))}
          </div>


        </div>
      )}
    </div>
  );
}
