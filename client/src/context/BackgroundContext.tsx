import { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { ConfigWrapper, defaultClientConfig } from '../state/config';
import { client } from '../main';

interface BackgroundState {
  enabled: boolean;
  url: string;
  isLoading: boolean;
  isImageLoaded: boolean;
  error?: string; // 添加错误信息
  retryCount?: number; // 添加重试计数
}

interface BackgroundContextType {
  state: BackgroundState;
  updateConfig: (enabled: boolean, url: string) => void;
}

interface BackgroundProviderProps {
  children: ReactNode;
}

const BackgroundContext = createContext<BackgroundContextType | undefined>(undefined);

export const useBackground = () => {
  const context = useContext(BackgroundContext);
  if (!context) {
    throw new Error('useBackground must be used within BackgroundProvider');
  }
  return context;
};

export const BackgroundProvider = ({ children }: BackgroundProviderProps) => {
  const [state, setState] = useState<BackgroundState>({
    enabled: false,
    url: '',
    isLoading: true,
    isImageLoaded: false,
    error: undefined,
    retryCount: 0
  });

  // 预加载图片 - 修复重试机制
  const preloadImage = useCallback((url: string, retryCount = 0): Promise<void> => {
    return new Promise((resolve, reject) => {
      if (!url) {
        resolve();
        return;
      }

      const img = new Image();
      let isResolved = false;

      // 设置超时
      const timeout = setTimeout(() => {
        if (!isResolved) {
          isResolved = true;
          img.onload = null;
          img.onerror = null;

          const maxRetries = 2;
          if (retryCount < maxRetries) {
            // 超时重试
            const delay = (retryCount + 1) * 1500; // 递增延迟
            setTimeout(() => {
              preloadImage(url, retryCount + 1)
                .then(resolve)
                .catch(reject);
            }, delay);
          } else {
            reject(new Error(`Background image load timeout after ${maxRetries + 1} attempts`));
          }
        }
      }, 15000); // 15秒超时：图床壁纸常 1MB+，慢网 8 秒不够

      img.onload = () => {
        if (!isResolved) {
          isResolved = true;
          clearTimeout(timeout);
          resolve();
        }
      };

      img.onerror = () => {
        if (!isResolved) {
          isResolved = true;
          clearTimeout(timeout);

          const maxRetries = 2;
          if (retryCount < maxRetries) {
            // 错误重试，延迟递增
            const delay = (retryCount + 1) * 1000;
            setTimeout(() => {
              preloadImage(url, retryCount + 1)
                .then(resolve)
                .catch(reject);
            }, delay);
          } else {
            reject(new Error(`Failed to load background image after ${maxRetries + 1} attempts`));
          }
        }
      };

      img.src = url;
    });
  }, []);

  const lastConfigRef = useRef<{ enabled: boolean; url: string } | null>(null);

  // 更新背景配置 - 异步预加载优化
  const updateConfig = useCallback((enabled: boolean, url: string) => {
    // 配置事件可能以相同值重复触发（App 拉取后派发、设置保存等），
    // 同值跳过，避免已加载背景被重置 opacity/scrim 闪烁
    const last = lastConfigRef.current;
    if (last && last.enabled === enabled && last.url === url) return;
    lastConfigRef.current = { enabled, url };
    // 立即更新状态，不等待图片加载
    setState({
      enabled,
      url,
      isLoading: false,
      isImageLoaded: false, // 初始设为false，图片加载完成后更新
      error: undefined,
      retryCount: 0
    });

    // 异步预加载图片，不阻塞主流程
    if (enabled && url) {
      preloadImage(url)
        .then(() => {
          // 配置已切换到别的图时，旧图加载完成不能误标新图已加载
          if (lastConfigRef.current?.url !== url) return;
          setState(prev => ({
            ...prev,
            isImageLoaded: true
          }));
        })
        .catch((error) => {
          if (lastConfigRef.current?.url !== url) return;
          console.warn('Background image load failed:', error.message);
          // 图片加载失败，记录错误但不影响用户体验
          setState(prev => ({
            ...prev,
            isImageLoaded: false,
            error: error.message,
            retryCount: (prev.retryCount || 0) + 1
          }));

          // 可选：尝试降级到默认背景
          // 这里可以设置一个默认的背景图片URL作为fallback
        });
    }
  }, [preloadImage]);

  // 从配置加载背景状态 - 异步优化
  const loadFromConfig = useCallback((configWrapper: ConfigWrapper) => {
    const enabled = configWrapper.get<boolean>('background.enabled') === true;
    // background.image_url 是历史/外部写入的同义键，url 为空时兜底读它，
    // 免得配置里明明有图、前端却当没填
    const url = configWrapper.get<string>('background.url')
      || configWrapper.get<string>('background.image_url')
      || '';
    updateConfig(enabled, url); // 不再等待，立即返回
  }, [updateConfig]);

  // 初始化配置加载
  useEffect(() => {
    const loadConfig = async () => {
      const config = sessionStorage.getItem('config');
      if (config) {
        try {
          const configObj = JSON.parse(config);
          if (!('background.enabled' in configObj)) configObj['background.enabled'] = false;
          if (!('background.url' in configObj)) configObj['background.url'] = '';
          const configWrapper = new ConfigWrapper(configObj, defaultClientConfig);
          loadFromConfig(configWrapper);
        } catch (error) {
          console.error('Failed to parse config:', error);
          loadFromServer();
        }
      } else {
        loadFromServer();
      }
    };

    const loadFromServer = async () => {
      try {
        const { data } = await client.config({ type: "client" }).get();
        if (data && typeof data !== 'string') {
          if (!('background.enabled' in data)) data['background.enabled'] = false;
          if (!('background.url' in data)) data['background.url'] = '';
          sessionStorage.setItem('config', JSON.stringify(data));
          const configWrapper = new ConfigWrapper(data, defaultClientConfig);
          loadFromConfig(configWrapper);
        }
      } catch (error) {
        console.error('Failed to load config from server:', error);
        setState(prev => ({ ...prev, isLoading: false }));
      }
    };

    loadConfig();
  }, [loadFromConfig]);

  // 监听配置更新事件
  useEffect(() => {
    const handleConfigUpdate = async () => {
      const config = sessionStorage.getItem('config');
      if (config) {
        try {
          const configObj = JSON.parse(config);
          const configWrapper = new ConfigWrapper(configObj, defaultClientConfig);
          loadFromConfig(configWrapper);
        } catch (error) {
          console.error('Failed to handle config update:', error);
        }
      }
    };

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'config') {
        handleConfigUpdate();
      }
    };

    window.addEventListener('configUpdated', handleConfigUpdate);
    window.addEventListener('storage', handleStorageChange);

    return () => {
      window.removeEventListener('configUpdated', handleConfigUpdate);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [loadFromConfig]);

  const Provider = BackgroundContext.Provider as any;
  return (
    <Provider value={{ state, updateConfig }}>
      {children}
    </Provider>
  );
};
