import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react-swc'
import { visualizer } from "rollup-plugin-visualizer";

// https://vitejs.dev/config/
// 仅白名单公开变量注入前端包，禁止全量 env（防密钥误入公开 JS）
const PUBLIC_ENV_KEYS = [
  'API_URL',
  'NAME',
  'DESCRIPTION',
  'AVATAR',
  'PAGE_SIZE',
  'REACT_APP_DEBUG_PERFORMANCE',
  'REACT_APP_DEBUG_TRUNCATION',
] as const;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const publicEnv: Record<string, string> = { NODE_ENV: mode };
  for (const key of PUBLIC_ENV_KEYS) {
    if (env[key] !== undefined) publicEnv[key] = env[key];
  }
  return {
    define: {
      'process.env': JSON.stringify(publicEnv)
    },
    build: {
      rollupOptions: {
        output: {
          // 首屏必需的框架层单独成包（长缓存）；页面重依赖靠路由 lazy 自然分包，
          // 不在此强行归组，避免把 lazy 页面的依赖拉回首屏
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (/node_modules\/(react|react-dom|scheduler|wouter)\//.test(id)) return 'vendor-react';
            if (id.includes('@tanstack/react-query')) return 'vendor-query';
            if (/node_modules\/(i18next|react-i18next|i18next-browser-languagedetector|i18next-http-backend)\//.test(id)) return 'vendor-i18n';
            return undefined;
          },
        },
      },
    },
    plugins: [
      react(),
      // 仅 analyze 模式生成包分析，避免每次构建弹窗/产出 stats
      ...(mode === 'analyze' ? [visualizer({ open: true })] : []),
    ],
  }
})