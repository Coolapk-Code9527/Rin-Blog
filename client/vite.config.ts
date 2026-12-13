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
    // 注意：不要用 manualChunks 强拆 vendor-react/vendor-i18n，
    // 实测两包互相 import 形成循环依赖，线上首屏 JS 初始化失败卡骨架屏。
    // 分包只靠路由 lazy 自然拆分。
    plugins: [
      react(),
      // 仅 analyze 模式生成包分析，避免每次构建弹窗/产出 stats
      ...(mode === 'analyze' ? [visualizer({ open: true })] : []),
    ],
  }
})