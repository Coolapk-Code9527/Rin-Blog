import { treaty } from '@elysiajs/eden'
import i18next from "i18next"
import React from 'react'
import ReactDOM from 'react-dom/client'
import { HelmetProvider } from 'react-helmet-async'
import Backend from 'i18next-http-backend';
import { initReactI18next, useTranslation } from "react-i18next"
import Modal from 'react-modal'
import App from './App'
import './index.css'
import { listenSystemMode, initializeTheme } from './utils/darkModeUtils'
import LanguageDetector from 'i18next-browser-languagedetector';
import { ApiClient } from './types/api';
import { ErrorBoundary, setupGlobalErrorHandlers } from './components/ErrorBoundary';
import { configUpdateManager } from './utils/ConfigUpdateManager';
import { headersWithAuth } from './utils/auth';

// 模拟API服务器类型，临时替代 'rin-server/src/server' 模块
// 在实际使用中，应该导入正确的服务器类型
type ServerType = any;

// 根据环境动态选择API端点
const isDev = import.meta.env.DEV;

// Cloudflare Pages环境变量访问
// 在开发环境使用本地服务器
// 在生产环境从Cloudflare Pages环境变量中读取API_URL
// 注意: Cloudflare Pages环境变量可以直接通过全局变量process.env访问
export const endpoint = isDev 
  ? 'http://localhost:11498' 
  : (process.env.API_URL || '');

// 如果在生产环境中没有设置API_URL，在控制台发出警告
if (!isDev && !endpoint) {
  console.error('Warning: API_URL environment variable not set in production, API requests may not work properly');
}

// OAuth URL同样从API端点派生，确保endpoint不为空
export const oauth_url = endpoint ? endpoint + '/user/github' : '/user/github';
// GET 请求 15 秒超时：此前无超时，网络抖动/回源慢时请求可挂几十秒，
// 列表表现为无限骨架屏/加载失败；超时后走 queryClient 重试。写操作不限制。
const fetcherWithTimeout: typeof fetch = (input, init) => {
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (method !== 'GET' || init?.signal) return fetch(input, init);
  const signal = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal
    ? AbortSignal.timeout(15000)
    : undefined;
  return fetch(input, { ...init, signal });
};
export const client = treaty<ServerType>(endpoint, { fetcher: fetcherWithTimeout }) as unknown as ApiClient;

// 注入配置更新传输层（ConfigUpdateManager 不再反向 import main，断循环导入）
configUpdateManager.configure({
  postConfig: async (type, updates) => {
    const response = await client.config({ type }).post(updates, {
      headers: headersWithAuth(),
    });
    if (response.error) {
      throw new Error(String(response.error.value));
    }
  },
});

// 立即初始化主题，确保在React渲染前应用正确的主题
initializeTheme();

// 初始化i18n
// 使用变量中转来避免类型问题
const i18n = i18next;
(i18n as any)
  .use(Backend)
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    backend: {
      loadPath: '/locales/{{lng}}/{{ns}}.json',
    },
    // 只有 en/zh-CN/zh-TW/ja 四个目录。
    // 注意：不能开 nonExplicitSupportedLngs——它会把 zh-CN/zh-TW 折叠成
    // 基础码 zh（不在 supportedLngs 里），resolvedLanguage 落到 fallback en，
    // 表现为中文切换失效（实测 i18next 25.2）。
    supportedLngs: ['en', 'zh-CN', 'zh-TW', 'ja'],
    // 只加载当前语言本身，不再连带请求 zh 等基础码目录（SPA 回退 HTML 解析失败）
    load: 'currentOnly',
    detection: {
      // 浏览器/旧缓存报 zh、zh-Hans 等时映射到实际存在的目录
      convertDetectedLanguage: (lng: string) => {
        if (/^zh-(TW|HK|MO|Hant)/i.test(lng)) return 'zh-TW';
        if (/^zh/i.test(lng)) return 'zh-CN';
        if (/^ja/i.test(lng)) return 'ja';
        if (/^en/i.test(lng)) return 'en';
        return lng;
      },
    },
    fallbackLng: "en",
    react: {
      // 翻译文件加载慢/失败时不要 Suspense 挂起整站，先渲染后补文案
      useSuspense: false,
    },
    interpolation: {
      escapeValue: false
    }
  });

// html lang 随界面语言更新（体感批）：此前 index.html 写死 lang="en"，
// 中文界面读屏/浏览器翻译/字体选择全按英文走。初始化与切换时同步。
const syncHtmlLang = (lng?: string) => {
  const lang = lng || (i18n as any).resolvedLanguage || (i18n as any).language;
  if (lang) document.documentElement.lang = lang;
};
(i18n as any).on('languageChanged', syncHtmlLang);
(i18n as any).on('initialized', () => syncHtmlLang());
syncHtmlLang();

const helmetContext = {};

// React 19版本的StrictMode存在类型兼容性问题，暂时移除
// 在React 19类型定义修复后可以重新启用
const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element not found. Please ensure there is a div with id="root" in your HTML.');
}
const root = ReactDOM.createRoot(rootElement);

function RootErrorFallback() {
  const { t } = useTranslation();
  return (
    <div role="alert" style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24, textAlign: 'center', fontFamily: 'system-ui, sans-serif' }}>
      <p style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>{t('error.app_crashed')}</p>
      <p style={{ fontSize: 14, opacity: 0.7, margin: 0 }}>{t('error.app_crashed_hint')}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        style={{ minHeight: 44, padding: '8px 20px', borderRadius: 10, border: 'none', background: '#2563eb', color: '#fff', fontSize: 14, cursor: 'pointer' }}
      >
        {t('error.refresh_page')}
      </button>
    </div>
  );
}

root.render(
  <HelmetProvider context={helmetContext}>
    {/* 根错误边界：任一全局组件（顶栏/侧边栏/播放器等）渲染抛错时
        给出刷新兜底，而不是整站白屏 */}
    <ErrorBoundary fallback={<RootErrorFallback />}>
      <App />
    </ErrorBoundary>
  </HelmetProvider>
)
Modal.setAppElement('#root');

// 初始化系统主题监听
listenSystemMode();

// 设置全局错误处理器
setupGlobalErrorHandlers();



// 开发环境下挂载stagewise工具栏
if (isDev) {
  const toolbarConfig = { plugins: [] };
  let toolbarRoot = document.getElementById('stagewise-toolbar-root');
  if (!toolbarRoot) {
    toolbarRoot = document.createElement('div');
    toolbarRoot.id = 'stagewise-toolbar-root';
    document.body.appendChild(toolbarRoot);
  }
  // 动态导入，开发工具栏不进生产主包
  import('@stagewise/toolbar-react').then(({ StagewiseToolbar }) => {
    ReactDOM.createRoot(toolbarRoot).render(
      <StagewiseToolbar config={toolbarConfig} />
    );
  });
}