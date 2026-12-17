import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
// 本仓 React 类型声明缺 lazy/Suspense 具名导出，走 React 命名空间
const { lazy, Suspense } = React as any
import { Helmet } from 'react-helmet-async'
import { getCookie, removeCookie } from 'typescript-cookie'
import { DefaultParams, PathPattern, Route, Switch, useLocation, useRoute } from 'wouter'
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import Footer from './components/footer'
import { Header } from './components/header'
import { Padding } from './components/padding'
import useTableOfContents from './hooks/useTableOfContents.tsx'
import { client } from './main'
import { BackgroundProvider } from './context/BackgroundContext'
import { BackgroundManager, GlassOverlay } from './components/BackgroundManager'
import { FeedsPage } from './page/feeds'
import { TOCHeader } from './components/toc-header'
// AI 助手抽屉（A期只读）：管理员专属，按需加载不进访客首屏路径
const AiAssistant = lazy(() => import('./components/ai-assistant').then((m) => ({ default: m.AiAssistant })))

// 路由级分包：除首页外页面按需加载（writing 含 monaco、files 含 xlsx/mammoth/epub、
// feed 含 markdown/mermaid 等重依赖不再进首屏主包）
// 懒加载 chunk 失败（部署后旧 hash 失效/网络抖动）曾让 SPA 跳转整页空白：
// 先自动重试一次，仍失败由 RouteMe 的 ErrorBoundary 给出重试/刷新兜底，
// 不再把 rejection 抛到根节点拖垮整页。
// 部署后旧主包缓存指向已删除的旧 hash chunk 时，重试同一 URL 永远 404，
// 唯一解是刷新拿新 index。sessionStorage 记一次自动刷新防死循环：
// 刷新后仍失败（真网络问题）则落到错误兜底手动重试。
function reloadOnceForStaleChunk(): boolean {
  try {
    const key = 'rin-stale-chunk-reload'
    const last = Number(sessionStorage.getItem(key) || 0)
    if (Date.now() - last < 60_000) return false
    sessionStorage.setItem(key, String(Date.now()))
  } catch { /* sessionStorage 不可用时仍刷新一次 */ }
  window.location.reload()
  return true
}
function lazyWithRetry(loader: () => Promise<{ default: React.ComponentType<any> }>) {
  return function LazyRoute(props: Record<string, unknown>) {
    const [attempt, setAttempt] = useState(0)
    const Component = useMemo(() => lazy(async () => {
      try {
        return await loader()
      } catch (firstError) {
        await new Promise(resolve => setTimeout(resolve, 600))
        try {
          return await loader()
        } catch {
          // 两次都失败：多半是旧缓存 chunk 已失效，自动刷新拿新版
          if (attempt === 0 && reloadOnceForStaleChunk()) {
            return new Promise<never>(() => { /* 等刷新，骨架占位 */ })
          }
          throw firstError
        }
      }
    }), [attempt])
    return (
      <ErrorBoundary
        key={attempt}
        fallback={<RouteErrorFallback onRetry={() => setAttempt(a => a + 1)} />}
      >
        <Suspense fallback={<PageFallback />}>
          <Component {...props} />
        </Suspense>
      </ErrorBoundary>
    )
  }
}
function RouteErrorFallback({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <div role="alert" className="w-full max-w-md mx-auto px-4 py-14 text-center">
      <p className="text-base font-semibold text-ink mb-2">
        {t('error.page_load_failed', { defaultValue: '页面加载失败' })}
      </p>
      <p className="text-sm text-ink-3 mb-5">
        {t('error.page_load_failed_hint', { defaultValue: '可能是网络波动或版本更新，请重试。' })}
      </p>
      <div className="flex items-center justify-center gap-3">
        <button type="button" onClick={onRetry}
          className="control-surface px-4 py-2 rounded-control border border-line-subtle text-sm font-medium hover:text-brand-text focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50">
          {t('config.retry', { defaultValue: '重试' })}
        </button>
        <button type="button" onClick={() => window.location.reload()}
          className="px-4 py-2 rounded-control bg-brand text-white text-sm font-medium hover:bg-brand-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50">
          {t('error.refresh_page', { defaultValue: '刷新页面' })}
        </button>
      </div>
    </div>
  )
}
const CallbackPage = lazyWithRetry(() => import('./page/callback').then(m => ({ default: m.CallbackPage })))
const FeedPage = lazyWithRetry(() => import('./page/feed').then(m => ({ default: m.FeedPage })))
const FilesPage = lazyWithRetry(() => import('./page/files').then(m => ({ default: m.FilesPage })))
const FriendsPage = lazyWithRetry(() => import('./page/friends').then(m => ({ default: m.FriendsPage })))
const HashtagPage = lazyWithRetry(() => import('./page/hashtag.tsx').then(m => ({ default: m.HashtagPage })))
const HashtagsPage = lazyWithRetry(() => import('./page/hashtags.tsx').then(m => ({ default: m.HashtagsPage })))
const Settings = lazyWithRetry(() => import('./page/settings.tsx').then(m => ({ default: m.Settings })))
const TimelinePage = lazyWithRetry(() => import('./page/timeline').then(m => ({ default: m.TimelinePage })))
const WritingPage = lazyWithRetry(() => import('./page/writing').then(m => ({ default: m.WritingPage })))
const SearchPage = lazyWithRetry(() => import('./page/search.tsx').then(m => ({ default: m.SearchPage })))
const NotFoundPage = lazyWithRetry(() => import('./page/not-found.tsx').then(m => ({ default: m.NotFoundPage })))

// 页面 chunk 加载兜底：保留页眉页脚，内容区骨架占位，窄屏不白屏不跳版
function PageFallback() {
  return (
    <div className="w-full max-w-3xl mx-auto px-4 py-10 animate-pulse" aria-busy="true" role="status" aria-label="Loading">
      <div className="h-8 w-2/5 rounded-lg bg-surface-secondary mb-6" />
      <div className="h-4 w-full rounded bg-surface-secondary/80 mb-3" />
      <div className="h-4 w-11/12 rounded bg-surface-secondary/80 mb-3" />
      <div className="h-4 w-3/5 rounded bg-surface-secondary/80" />
    </div>
  )
}
import { ClientConfigContext, ConfigWrapper, defaultClientConfig } from './state/config.tsx'
import { Profile, ProfileContext } from './state/profile'
import { AUTH_CHANGED_EVENT, headersWithAuth } from './utils/auth'
import { tryInt } from './utils/int'
import { Tips, TipsPage } from './components/tips.tsx'
import { useTranslation } from 'react-i18next'
import { ToastProvider } from './components/toast/Toast'
import { GlobalDialogProvider } from './components/dialog'
import { GlobalMusicPlayer } from './components/GlobalMusicPlayer'
import { AiAssistantButton } from './components/ai-assistant-button'
import { aiEntryVisible, useAiStatus } from './hooks/useAiStatus'
import { MusicProvider } from './context/MusicContext'
import { ExtendedConfigProvider } from './context/ConfigContext'
import { queryClient } from './lib/queryClient'
import { ErrorBoundary } from './components/ErrorBoundary'

import { SimpleClickEffectCanvas } from './components/effects/ClickEffectCanvas'

// 优化的多用户缓存同步组件
function CacheSyncManager() {
  const queryClient = useQueryClient();

  useEffect(() => {
    let lastInvalidateTime = 0;
    const INVALIDATE_COOLDOWN = 5000; // 增加到5秒冷却时间，减少频繁失效

    const invalidateQueries = () => {
      const now = Date.now();
      if (now - lastInvalidateTime < INVALIDATE_COOLDOWN) {
        return; // 在冷却时间内，跳过失效操作
      }

      lastInvalidateTime = now;
      // 只失效最关键的数据，减少不必要的网络请求
      queryClient.invalidateQueries({
        predicate: (query) => {
          const key = query.queryKey[0];
          // 只失效列表类数据，单篇文章和配置数据变化频率低
          // 移除timeline失效，因为它变化频率较低
          return key === 'feeds' || key === 'tags' || key === 'friends';
        }
      });
    };

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        // 延迟执行，避免页面切换时的性能问题
        setTimeout(invalidateQueries, 1000);
      }
    };

    // 只监听页面可见性变化，移除窗口焦点事件避免重复触发
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [queryClient]);

  return null; // 这是一个逻辑组件，不渲染任何内容
}

// 返回顶部按钮组件
function BackToTop() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  
  useEffect(() => {
    const toggleVisibility = () => {
      if (window.pageYOffset > 500) {
        setVisible(true);
      } else {
        setVisible(false);
      }
    };
    
    window.addEventListener('scroll', toggleVisibility);
    return () => window.removeEventListener('scroll', toggleVisibility);
  }, []);
  
  const scrollToTop = () => {
    window.scrollTo({
      top: 0,
      behavior: 'smooth'
    });
  };
  
  return (
    <>
      {visible && (
        <button
          onClick={scrollToTop}
          className="w-11 h-11 rounded-full bg-theme text-white shadow-lg flex items-center justify-center transition-all duration-300 hover:bg-theme-hover active:bg-theme-active hover:scale-110 focus:outline-none focus:ring-2 focus:ring-theme focus:ring-offset-2 dark:focus:ring-offset-gray-900"
          aria-label={t('back_to_top')}
        >
          <i className="ri-arrow-up-line"></i>
        </button>
      )}
    </>
  );
}

/**
 * 路由滚动恢复：SPA 跳转（push）回顶部，前进/后退（popstate）恢复
 * 离开时的位置。此前两者都不处理——点进文章停在列表的滚动深度，
 * 返回列表也回不到原处。位置按 pathname+search 记在内存 Map。
 */
const scrollPositions = new Map<string, number>();
function ScrollRestoration() {
  const [location] = useLocation();
  const isPopRef = useRef(false);
  const firstRef = useRef(true);

  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      window.history.scrollRestoration = 'manual';
    }
    const onPop = () => { isPopRef.current = true; };
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        scrollPositions.set(window.location.pathname + window.location.search, window.scrollY);
      });
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    const isPop = isPopRef.current;
    isPopRef.current = false;
    const hash = window.location.hash;
    const raf = requestAnimationFrame(() => {
      if (hash) {
        const el = document.getElementById(decodeURIComponent(hash.slice(1)));
        if (el) {
          el.scrollIntoView();
          return;
        }
      }
      const saved = isPop
        ? scrollPositions.get(window.location.pathname + window.location.search)
        : undefined;
      window.scrollTo(0, saved ?? 0);
    });
    return () => cancelAnimationFrame(raf);
  }, [location]);

  return null;
}

function App() {
  const ref = useRef(false)
  const { t } = useTranslation()
  const [profile, setProfile] = useState<Profile | undefined>()
  // profile 加载失败/超时/token 过期：写作/文件/设置页以「有 token 且无 profile」判加载中，
  // 失败若不处置会无限转圈。失败时清掉失效 token 并给出错误态横幅（重试/重新登录）。
  const [profileError, setProfileError] = useState<'expired' | 'failed' | null>(null)
  // AI 入口随开关隐藏（体感批）：助手开关关闭时连抽屉 chunk 都不挂载
  const aiStatus = useAiStatus(!!profile?.permission)
  const [profileRetrying, setProfileRetrying] = useState(false)

  // 立即同步读取sessionStorage配置，避免使用默认配置导致的闪现
  const [config, setConfig] = useState<ConfigWrapper>(() => {
    const savedConfig = sessionStorage.getItem('config');
    if (savedConfig) {
      try {
        const configObj = JSON.parse(savedConfig);
        if (!('S3_ACCESS_HOST' in configObj)) configObj.S3_ACCESS_HOST = '';
        return new ConfigWrapper(configObj, defaultClientConfig);
      } catch (error) {
        console.warn('Failed to parse saved config, using default:', error);
        return new ConfigWrapper({}, defaultClientConfig);
      }
    }
    return new ConfigWrapper({}, defaultClientConfig);
  });

  const [configLoaded, setConfigLoaded] = useState(() => {
    // 如果sessionStorage中有配置，认为已加载
    return !!sessionStorage.getItem('config');
  });

  // 配置加载失败/超时：降级用缓存/默认配置并提示重试，避免骨架屏无限等待
  const [configError, setConfigError] = useState<string | null>(null);
  const [configRetrying, setConfigRetrying] = useState(false);
  const configRequestRef = useRef(0);

  const [contentReady, setContentReady] = useState(false);

  // 初始加载状态 - 用于控制首屏渲染
  const [initialLoading, setInitialLoading] = useState(true);



  // 加载配置的函数
  const loadConfig = (forceFromServer = false) => {
    // 页面初始加载时从服务器获取最新配置
    if (forceFromServer) {
      loadConfigFromServer();
      return;
    }

    const config = sessionStorage.getItem('config')
    if (config) {
      try {
        const configObj = JSON.parse(config)
        if (!('S3_ACCESS_HOST' in configObj)) configObj.S3_ACCESS_HOST = '';
        const configWrapper = new ConfigWrapper(configObj, defaultClientConfig)
        setConfig(configWrapper)
        setConfigLoaded(true) // 标记配置已加载
      } catch (error) {
        loadConfigFromServer();
      }
    } else {
      loadConfigFromServer();
    }
  }

  // 从服务器加载配置（带超时/错误兜底：失败也标记已加载，页面用缓存/默认配置渲染）
  const loadConfigFromServer = (attempt = 0) => {
    const requestId = ++configRequestRef.current;
    const isCurrent = () => configRequestRef.current === requestId;
    let settled = false;

    const fail = (message: string) => {
      if (!isCurrent() || settled) return;
      // 偶发网络抖动自动重试 2 次再亮错误横幅，避免刷新一次就报配置失败
      if (attempt < 2) {
        settled = true;
        setTimeout(() => { if (isCurrent()) loadConfigFromServer(attempt + 1); }, 800 * (attempt + 1));
        return;
      }
      settled = true;
      console.warn('Failed to load client config, using cached/default config:', message);
      setConfigError(message);
      setConfigLoaded(true); // 解除骨架等待，降级渲染
      setConfigRetrying(false);
    };

    // 超时兜底：请求挂起时不再无限等待；迟到的成功响应仍会应用并清除错误态
    const timer = setTimeout(() => fail('timeout'), 8000);

    client.config({ type: "client" }).get().then(({ data, error }) => {
      if (!isCurrent()) return;
      if (data && typeof data !== 'string') {
        clearTimeout(timer);
        settled = true;
        if (!('S3_ACCESS_HOST' in data)) data.S3_ACCESS_HOST = '';
        sessionStorage.setItem('config', JSON.stringify(data))
        // 通知只读 sessionStorage 的订阅方（如 BackgroundProvider 在挂载时
        // 读到的是旧缓存）配置已刷新；否则服务端改的背景开关/URL 要等
        // 下一次整页刷新才生效。App 自身的监听只读缓存，不会循环拉取。
        window.dispatchEvent(new Event('configUpdated'))
        const config = new ConfigWrapper(data, defaultClientConfig)
        setConfig(config)
        setConfigLoaded(true) // 标记配置已加载
        setConfigError(null);
        setConfigRetrying(false);
      } else {
        clearTimeout(timer);
        fail(error ? String((error as any)?.message || error) : 'invalid response');
      }
    }).catch((error) => {
      clearTimeout(timer);
      fail(String(error?.message || error));
    })
  }

  const retryConfig = () => {
    setConfigRetrying(true);
    loadConfigFromServer();
  }

  // 加载登录用户信息：8 秒超时；401/403 视为 token 过期并清除（否则受保护页无限转圈），
  // 网络失败保留 token 给重试机会，但同样亮出错误态而不是静默转圈。
  const loadProfile = useCallback(() => {
    if (!getCookie('token')) return;
    let settled = false;
    const fail = (kind: 'expired' | 'failed') => {
      if (settled) return;
      settled = true;
      if (kind === 'expired') removeCookie('token');
      setProfileError(kind);
      setProfileRetrying(false);
    };
    const timer = setTimeout(() => fail('failed'), 8000);
    client.user.profile.get({
      headers: headersWithAuth()
    }).then(({ data, error }) => {
      clearTimeout(timer);
      if (data && typeof data !== 'string' && (data as any).id !== undefined) {
        settled = true;
        setProfile({
          id: data.id,
          avatar: data.avatar || '',
          permission: data.permission,
          name: data.username
        });
        setProfileError(null);
        setProfileRetrying(false);
      } else {
        const status = (error as any)?.status;
        fail(status === 401 || status === 403 ? 'expired' : 'failed');
      }
    }).catch((error) => {
      clearTimeout(timer);
      console.warn('Failed to load user profile:', error);
      fail('failed');
    });
  }, [])

  const retryProfile = () => {
    // token 已被清（过期）时重试无意义，直接刷新走未登录态（受保护页显示登录入口）
    if (!getCookie('token')) {
      window.location.reload();
      return;
    }
    setProfileRetrying(true);
    loadProfile();
  }

  useEffect(() => {
    if (ref.current) return

    // API调用优先级优化：配置API优先，其他API延迟
    const initializeApp = async () => {
      // 第一优先级：配置API（关键路径）
      loadConfig(true);

      // 延迟100ms后加载用户信息（带超时/错误态，见 loadProfile）
      setTimeout(() => { loadProfile(); }, 100);

      // 过期缓存清理现在由SimpleCacheManager自动处理
    };

    initializeApp();
    ref.current = true;

    // 短暂延迟后隐藏初始loading，允许内容渲染
    const timer = setTimeout(() => {
      setInitialLoading(false);
    }, 300); // 300ms后开始渲染内容

    return () => clearTimeout(timer);
  }, [])

  // 监听配置更新事件
  useEffect(() => {
    const handleConfigUpdate = () => loadConfig()
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'config') loadConfig()
    }

    window.addEventListener('configUpdated', handleConfigUpdate)
    window.addEventListener('storage', handleStorageChange)

    return () => {
      window.removeEventListener('configUpdated', handleConfigUpdate)
      window.removeEventListener('storage', handleStorageChange)
    }
  }, [])

  // OAuth 回调换 token 后（callback.tsx 派发）：清旧 profile 防串号，
  // 立即重拉登录态，免手动刷新；无 token 则回到未登录态
  useEffect(() => {
    const handleAuthChanged = () => {
      setProfile(undefined);
      setProfileError(null);
      if (getCookie('token')) loadProfile();
    }
    window.addEventListener(AUTH_CHANGED_EVENT, handleAuthChanged)
    return () => window.removeEventListener(AUTH_CHANGED_EVENT, handleAuthChanged)
  }, [loadProfile])
  const favicon = `${process.env.API_URL}/favicon`;

  return (
    <QueryClientProvider client={queryClient}>
      <CacheSyncManager />
      <BackgroundProvider>
        <BackgroundManager />
        <div className="min-h-screen">
        <GlobalDialogProvider>
          <ToastProvider>
          {/* @ts-ignore - React Context Provider类型兼容性问题 */}
          <ClientConfigContext.Provider value={config}>
            <ExtendedConfigProvider value={{ config, configLoaded, initialLoading, configError, retryConfig }}>
              <MusicProvider>
              {/* @ts-ignore - React Context Provider类型兼容性问题 */}
              <ProfileContext.Provider value={profile}>
              <Helmet>
                {favicon &&
                  <link rel="icon" href={favicon} />}
                <meta name="viewport" content="width=device-width, initial-scale=1.0" />
                <meta charSet="utf-8" />
                <meta name="description" content={process.env.DESCRIPTION || t('site.default_description')} />
                <meta property="og:site_name" content={process.env.NAME || t('site.default_name')} />
                <meta property="og:type" content="website" />
                <meta property="og:image" content={process.env.AVATAR} />
                <meta name="twitter:card" content="summary" />
                <meta name="twitter:title" content={process.env.NAME || t('site.default_name')} />
                <meta name="twitter:description" content={process.env.DESCRIPTION || t('site.default_description')} />
                <meta name="twitter:image" content={process.env.AVATAR} />
              </Helmet>
              <Switch>
                <RouteMe path="/">
                  <FeedsPage />
                </RouteMe>

                <RouteMe path="/timeline">
                  <TimelinePage />
                </RouteMe>

                <RouteMe path="/files">
                  <FilesPage />
                </RouteMe>

                <RouteMe path="/friends">
                  <FriendsPage />
                </RouteMe>

                <RouteMe path="/hashtags">
                  <HashtagsPage />
                </RouteMe>

                <RouteMe path="/hashtag/:name">
                  {params => {
                    return (<HashtagPage name={params.name || ""} />)
                  }}
                </RouteMe>

                <RouteMe path="/search/:keyword">
                  {params => {
                    return (<SearchPage keyword={params.keyword || ""} />)
                  }}
                </RouteMe>

                <RouteMe path="/settings">
                  <Settings />
                </RouteMe>


                <RouteMe path="/writing">
                  <WritingPage key="new" />
                </RouteMe>

                <RouteMe path="/writing/:id">
                  {({ id }) => {
                    // 按文章 id 加 key 强制重挂，避免 /writing/1 → /writing/2 串内容
                    if (id === "new") {
                      return <WritingPage key="new" />
                    }
                    const id_num = tryInt(0, id)
                    return (
                      <WritingPage key={id_num} id={id_num} />
                    )
                  }}
                </RouteMe>

                <RouteMe path="/callback" >
                  <CallbackPage />
                </RouteMe>

                <RouteWithIndex path="/feed/:id" contentReady={contentReady}>
                  {(params, TOC) => {
                    return (<FeedPage id={params.id || ""} TOC={TOC} setContentReady={setContentReady} />)
                  }}
                </RouteWithIndex>

                <RouteWithIndex path="/:alias" contentReady={contentReady}>
                  {(params, TOC) => {
                    return (
                      <FeedPage id={params.alias || ""} TOC={TOC} setContentReady={setContentReady} />
                    )
                  }}
                </RouteWithIndex>

                <RouteMe path="/user/github">
                  {_ => (
                    <TipsPage>
                      <Tips value={t('error.api_url')} type='error' />
                    </TipsPage>
                  )}
                </RouteMe>

                <RouteMe path="/*/user/github">
                  {_ => (
                    <TipsPage>
                      <Tips value={t('error.api_url_slash')} type='error' />
                    </TipsPage>
                  )}
                </RouteMe>

                <RouteMe path="/user/github/callback">
                  {_ => (
                    <TipsPage>
                      <Tips value={t('error.github_callback')} type='error' />
                    </TipsPage>
                  )}
                </RouteMe>

                {/* Default route in a switch */}
                <RouteMe path="*">
                  <NotFoundPage />
                </RouteMe>
              </Switch>
              <ScrollRestoration />
              {/* 悬浮钮统一堆叠（体感批）：同一容器右对齐、纵向间距一致、
                  安全区只算一次；任一钮隐藏（未滚动/音乐关/AI 关）不留空档，
                  旧版各自 fixed 算 bottom 且 right-4/right-5 不齐。 */}
              <div className="fixed right-4 sm:right-5 bottom-[calc(1.25rem+env(safe-area-inset-bottom))] z-sticky flex flex-col items-end gap-3">
                <AiAssistantButton />
                <GlobalMusicPlayer />
                <BackToTop />
              </div>
              {profileError && (
                <div
                  role="alert"
                  className="fixed left-4 right-20 sm:right-auto sm:max-w-sm bottom-[calc(6.5rem+env(safe-area-inset-bottom))] z-toast flex items-center gap-3 rounded-xl border border-red-300/70 dark:border-red-700/60 bg-red-50/95 dark:bg-red-950/90 px-4 py-3 shadow-enhanced-lg backdrop-blur"
                >
                  <i className="ri-user-unfollow-line text-red-500 text-lg shrink-0" aria-hidden="true"></i>
                  <p className="text-xs text-red-800 dark:text-red-200 flex-1">
                    {profileError === 'expired'
                      ? t('profile.session_expired', { defaultValue: '登录已过期，请重新登录。' })
                      : t('profile.load_failed', { defaultValue: '用户信息加载失败，写作/文件/设置页可能无法打开。' })}
                  </p>
                  <button
                    onClick={retryProfile}
                    disabled={profileRetrying}
                    className="shrink-0 px-3 min-h-[44px] rounded-lg text-xs font-medium bg-theme text-white hover:bg-theme-hover transition-colors duration-200 disabled:opacity-50"
                  >
                    {profileRetrying
                      ? t('config.retrying', { defaultValue: '重试中…' })
                      : profileError === 'expired'
                        ? t('profile.relogin', { defaultValue: '重新登录' })
                        : t('config.retry', { defaultValue: '重试' })}
                  </button>
                  <button
                    onClick={() => setProfileError(null)}
                    aria-label={t('close', { defaultValue: '关闭' })}
                    className="shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-md text-red-600 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors duration-200"
                  >
                    <i className="ri-close-line" aria-hidden="true"></i>
                  </button>
                </div>
              )}
              {configError && (
                <div
                  role="alert"
                  className="fixed left-4 right-20 sm:right-auto sm:max-w-sm bottom-[calc(1rem+env(safe-area-inset-bottom))] z-toast flex items-center gap-3 rounded-xl border border-amber-300/70 dark:border-amber-700/60 bg-amber-50/95 dark:bg-amber-950/90 px-4 py-3 shadow-enhanced-lg backdrop-blur"
                >
                  <i className="ri-error-warning-line text-amber-500 text-lg shrink-0" aria-hidden="true"></i>
                  <p className="text-xs text-amber-800 dark:text-amber-200 flex-1">
                    {t('config.load_failed', { defaultValue: '站点配置加载失败，当前使用本地/默认配置。' })}
                  </p>
                  <button
                    onClick={retryConfig}
                    disabled={configRetrying}
                    className="shrink-0 px-3 min-h-[44px] rounded-lg text-xs font-medium bg-theme text-white hover:bg-theme-hover transition-colors duration-200 disabled:opacity-50"
                  >
                    {configRetrying
                      ? t('config.retrying', { defaultValue: '重试中…' })
                      : t('config.retry', { defaultValue: '重试' })}
                  </button>
                  <button
                    onClick={() => setConfigError(null)}
                    aria-label={t('close', { defaultValue: '关闭' })}
                    className="shrink-0 min-w-[44px] min-h-[44px] flex items-center justify-center rounded-md text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors duration-200"
                  >
                    <i className="ri-close-line" aria-hidden="true"></i>
                  </button>
                </div>
              )}
              <SimpleClickEffectCanvas />
              {profile?.permission && aiEntryVisible(aiStatus, 'assistant') && (
                <Suspense fallback={null}><AiAssistant /></Suspense>
              )}
            </ProfileContext.Provider>
              </MusicProvider>
            </ExtendedConfigProvider>
          </ClientConfigContext.Provider>
        </ToastProvider>
      </GlobalDialogProvider>
      </div>
    </BackgroundProvider>
    </QueryClientProvider>
  )
}

function RouteMe({ path, children, headerComponent, paddingClassName }:
  { path: PathPattern, children: React.ReactNode | ((params: DefaultParams) => React.ReactNode), headerComponent?: React.ReactNode, paddingClassName?: string }) {

  return (
    <Route path={path} >
      {(params: DefaultParams): JSX.Element => {
        return (
          <div className="min-h-screen flex flex-col relative">
            <GlassOverlay />

            <Header>
              {headerComponent}
            </Header>
            {/* flex-1 已撑满剩余高度，不再叠加 min-h-[calc(100vh-240px)]，
                否则短页面在页脚上方多出一大段空白 */}
            <main className="flex-1 relative z-10">
              <Padding className={paddingClassName}>
                <Suspense fallback={<PageFallback />}>
                  {typeof children === 'function' ? children(params) : children}
                </Suspense>
              </Padding>
            </main>

            {/* 页脚分隔线 - 统一在所有页面的页脚上方，减小间距 */}
            <div className="w-full mt-6 mb-4 relative z-10">
              <div className="max-w-6xl mx-auto px-4 sm:px-6 md:px-8">
                <hr className="h-0.5 border-0 bg-gradient-to-r from-transparent via-theme/40 dark:via-theme/30 to-transparent" />
              </div>
            </div>

            <div className="relative z-10">
              <Footer />
            </div>
          </div>
        )
      }}
    </Route>
  )
}


function RouteWithIndex({ path, children, contentReady }:
  { path: PathPattern, children: (params: DefaultParams, TOC: () => JSX.Element) => React.ReactNode, contentReady?: boolean }) {
  const paramsRef = useRef<DefaultParams | null>(null);
  const [routeMatch, params] = useRoute(path);

  // 修复参数缓存逻辑：确保路由跳转时正确识别参数变化
  const currentId = params.id || params.alias || '';
  const previousId = paramsRef.current?.id || paramsRef.current?.alias || '';

  if (routeMatch && currentId !== previousId) {
    paramsRef.current = params;
  }

  // 使用当前路由ID作为依赖，确保路由变化时目录重新初始化
  const { TOC } = useTableOfContents(".toc-content", contentReady, currentId);

  return (<RouteMe path={path} headerComponent={TOCHeader({ TOC: TOC })} paddingClassName=''>
    {(params): React.ReactNode => {
      return children(params, TOC)
    }}
  </RouteMe>)
}

export default App
