/**
 * 配置更新管理器
 *
 * 提供防抖和批量更新机制，解决设置页面频繁保存问题。
 *
 * 回调语义（P0 修复，勿回退）：
 * - addCallbacks 注册持久回调（如设置页的缓存失效），返回清理函数；
 *   任何后续注册都不得清除他人回调——旧 setCallbacks 每次保存先清空
 *   全部回调，导致缓存失效回调被第一个保存动作清掉、且先改的设置项
 *   成功/失败回调被后改的清掉（loading 卡死、失败不回滚、缓存不失效）。
 * - addOneShotCallbacks 注册与某个 type+key 绑定的一次性回调，匹配的
 *   刷新完成（成功或失败）后自动注销；同 key 再次注册时取代未触发的
 *   旧回调（同一设置项连改两次只认最后一次，避免过期闭包回滚）。
 * - setCallbacks 仅为兼容旧调用保留，现为 addCallbacks 的别名，
 *   不再清空任何回调。
 * - 单个回调抛错不影响其余回调与缓存失效。
 *
 * 本模块不 import main（旧版与 main 循环导入且无法单测）：传输层由
 * main.tsx 启动时 configure() 注入；测试可直接 new 并注入假传输。
 */

export type ConfigType = 'client' | 'server';
export type SuccessCallback = (type: ConfigType, updates: Record<string, any>) => void;
export type ErrorCallback = (type: ConfigType, error: string, updates: Record<string, any>) => void;
export type CacheInvalidateCallback = (type: ConfigType) => void;

export interface ConfigUpdateDeps {
  /** 把一批配置更新发往服务端；失败时抛错（message 即错误信息）。 */
  postConfig: (type: ConfigType, updates: Record<string, any>) => Promise<void>;
  /** client 配置保存成功后同步本地存储；默认写 sessionStorage 并广播事件。 */
  updateClientStorage?: (updates: Record<string, any>) => void;
  /** 防抖延迟（毫秒），默认 800；测试可注入 0。 */
  debounceDelay?: number;
}

const MAX_QUEUE_SIZE = 50;

function defaultUpdateClientStorage(updates: Record<string, any>): void {
  try {
    const config = sessionStorage.getItem('config');
    const newConfig = config ? { ...JSON.parse(config), ...updates } : updates;
    sessionStorage.setItem('config', JSON.stringify(newConfig));
    window.dispatchEvent(new Event('configUpdated'));
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'config',
      newValue: JSON.stringify(newConfig),
      oldValue: config,
      storageArea: sessionStorage,
    }));
  } catch (error) {
    console.error('Failed to update client storage:', error);
  }
}

export class ConfigUpdateManager {
  private static instance: ConfigUpdateManager;

  private deps: ConfigUpdateDeps | null = null;
  private readonly queues: Record<ConfigType, Map<string, any>> = {
    client: new Map(),
    server: new Map(),
  };
  private readonly timeouts: Record<ConfigType, ReturnType<typeof setTimeout> | null> = {
    client: null,
    server: null,
  };
  private readonly flushing: Record<ConfigType, Promise<void> | null> = {
    client: null,
    server: null,
  };

  private successCallbacks: SuccessCallback[] = [];
  private errorCallbacks: ErrorCallback[] = [];
  private cacheInvalidateCallbacks: CacheInvalidateCallback[] = [];
  // 未触发的一次性回调清理函数，按 `${type}:${key}` 索引以便同 key 取代
  private oneShotCleanups = new Map<string, () => void>();

  constructor(deps?: ConfigUpdateDeps) {
    if (deps) this.deps = deps;
  }

  static getInstance(): ConfigUpdateManager {
    if (!ConfigUpdateManager.instance) {
      ConfigUpdateManager.instance = new ConfigUpdateManager();
    }
    return ConfigUpdateManager.instance;
  }

  /** 注入传输层（main.tsx 启动时调用一次）。 */
  configure(deps: ConfigUpdateDeps): void {
    this.deps = deps;
  }

  /**
   * 添加持久回调函数，互不清除。
   * @returns 清理函数（幂等），用于移除本次添加的回调
   */
  addCallbacks(
    onSuccess?: SuccessCallback,
    onError?: ErrorCallback,
    onCacheInvalidate?: CacheInvalidateCallback
  ): () => void {
    if (onSuccess) this.successCallbacks.push(onSuccess);
    if (onError) this.errorCallbacks.push(onError);
    if (onCacheInvalidate) this.cacheInvalidateCallbacks.push(onCacheInvalidate);

    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const remove = <T,>(list: T[], cb?: T) => {
        if (!cb) return;
        const index = list.indexOf(cb);
        if (index > -1) list.splice(index, 1);
      };
      remove(this.successCallbacks, onSuccess);
      remove(this.errorCallbacks, onError);
      remove(this.cacheInvalidateCallbacks, onCacheInvalidate);
    };
  }

  /**
   * 与某个 type+key 绑定的一次性回调：该 key 所在的刷新成功或失败后
   * 自动注销；同 type+key 未触发的旧一次性回调会被取代（连改同一设置
   * 项时只认最后一次）。不影响持久回调（如缓存失效）与其他 key。
   * @returns 清理函数（组件卸载时调用，幂等）
   */
  addOneShotCallbacks(
    type: ConfigType,
    key: string,
    onSuccess?: (updates: Record<string, any>) => void,
    onError?: (error: string, updates: Record<string, any>) => void
  ): () => void {
    const slot = `${type}:${key}`;
    this.oneShotCleanups.get(slot)?.();

    let cleanup: () => void = () => {};
    cleanup = this.addCallbacks(
      (updateType, updates) => {
        if (updateType !== type || updates[key] === undefined) return;
        cleanup();
        onSuccess?.(updates);
      },
      (updateType, error, updates) => {
        if (updateType !== type || updates[key] === undefined) return;
        cleanup();
        onError?.(error, updates);
      }
    );
    const wrappedCleanup = () => {
      if (this.oneShotCleanups.get(slot) === wrappedCleanup) {
        this.oneShotCleanups.delete(slot);
      }
      cleanup();
    };
    this.oneShotCleanups.set(slot, wrappedCleanup);
    return wrappedCleanup;
  }

  /**
   * @deprecated 旧 API 曾清空全部回调（互清 bug 根源）；现等同
   * addCallbacks：只追加、不清除，并返回清理函数。新代码请用
   * addCallbacks / addOneShotCallbacks。
   */
  setCallbacks(
    onSuccess?: SuccessCallback,
    onError?: ErrorCallback,
    onCacheInvalidate?: CacheInvalidateCallback
  ): () => void {
    return this.addCallbacks(onSuccess, onError, onCacheInvalidate);
  }

  /**
   * 添加配置更新到队列（同 key 后写覆盖先写，防抖合并为一次请求）。
   * @param immediate 是否立即更新（跳过防抖）
   */
  enqueueUpdate(type: ConfigType, key: string, value: any, immediate: boolean = false): void {
    const queue = this.queues[type];
    if (queue.size >= MAX_QUEUE_SIZE && !queue.has(key)) {
      console.warn(`Config queue for ${type} is full, forcing flush`);
      void this.flushQueue(type);
    }
    queue.set(key, value);
    if (immediate) {
      void this.flushQueue(type);
    } else {
      this.scheduleFlush(type);
    }
  }

  private scheduleFlush(type: ConfigType): void {
    if (this.timeouts[type]) clearTimeout(this.timeouts[type]!);
    this.timeouts[type] = setTimeout(() => {
      this.timeouts[type] = null;
      void this.flushQueue(type);
    }, this.deps?.debounceDelay ?? 800);
  }

  /**
   * 刷新队列。同一 type 已有请求在途时不并发发第二个（防乱序覆盖），
   * 在途期间新入队的更新由同一循环顺带发出；返回的 Promise 在队列
   * 排空后 resolve。
   */
  flushQueue(type: ConfigType): Promise<void> {
    if (this.flushing[type]) return this.flushing[type]!;
    if (this.queues[type].size === 0) return Promise.resolve();
    if (this.timeouts[type]) {
      clearTimeout(this.timeouts[type]!);
      this.timeouts[type] = null;
    }
    const run = (async () => {
      while (this.queues[type].size > 0) {
        const updates = Object.fromEntries(this.queues[type]);
        this.queues[type].clear();
        try {
          if (!this.deps) throw new Error('Config transport not configured');
          await this.deps.postConfig(type, updates);
          if (type === 'client') {
            (this.deps.updateClientStorage ?? defaultUpdateClientStorage)(updates);
          }
          // 先失效缓存再通知成功；快照迭代，一次性回调注销自身不跳过他人；
          // 单个回调抛错隔离，不阻断其余回调。
          this.notify(this.cacheInvalidateCallbacks, (cb) => cb(type));
          this.notify(this.successCallbacks, (cb) => cb(type, updates));
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Unknown error';
          console.error(`Failed to update ${type} config:`, errorMessage);
          this.notify(this.errorCallbacks, (cb) => cb(type, errorMessage, updates));
        }
      }
    })();
    this.flushing[type] = run;
    void run.finally(() => {
      if (this.flushing[type] === run) this.flushing[type] = null;
      // 在途收尾间隙入队且未再调度到的更新，补发一轮防滞留
      if (this.queues[type].size > 0 && !this.timeouts[type]) {
        void this.flushQueue(type);
      }
    });
    return run;
  }

  private notify<T>(callbacks: T[], invoke: (cb: T) => void): void {
    for (const cb of [...callbacks]) {
      try {
        invoke(cb);
      } catch (error) {
        console.error('Config update callback failed:', error);
      }
    }
  }

  /** 立即刷新所有队列（含等待在途请求排空）。 */
  flushAll(): Promise<void[]> {
    return Promise.all([this.flushQueue('client'), this.flushQueue('server')]);
  }

  /** 清空待发队列与防抖定时器（不取消在途请求）。 */
  clearAll(): void {
    (Object.keys(this.queues) as ConfigType[]).forEach((type) => {
      this.queues[type].clear();
      if (this.timeouts[type]) {
        clearTimeout(this.timeouts[type]!);
        this.timeouts[type] = null;
      }
    });
  }

  getQueueStatus(): Record<ConfigType, { size: number; pending: boolean }> {
    return {
      client: { size: this.queues.client.size, pending: this.timeouts.client !== null },
      server: { size: this.queues.server.size, pending: this.timeouts.server !== null },
    };
  }
}

// 导出单例实例（传输层由 main.tsx configure 注入）
export const configUpdateManager = ConfigUpdateManager.getInstance();
