import { eq, sql } from "drizzle-orm";
import Container, { Service } from "typedi";
import type { DB } from "../_worker";
import { info } from "../db/schema";
import type { Env } from "../db/db";
import { getDB, getEnv } from "./di";

/**
 * 缓存与站点配置（P0 私有化后）：
 * - server.config / client.config：持久化到 D1 `info` 表（key=config:server / config:client，
 *   value 为整份 JSON）。不再写公开 R2，也不再无鉴权 fetch 公开 JSON。
 *   旧的 cache/*.config.json 公开对象需在部署时删除并轮换其中暴露的值。
 * - cache（公共缓存）：纯 isolate 内存 + 每条 TTL，可丢弃、不持久化。
 *   跨 isolate 不共享，失效只影响当前 isolate；条目最长存活 ENTRY_TTL 后自动过期，
 *   避免旧实现整份 JSON 覆盖、删除复活、无限陈旧的问题。
 * - 防清空（2026-12-18 防灾批）：配置 load 失败（D1 瞬时错误/整包 JSON 损坏）
 *   时标记 loadFailed 并保留旧内存副本供读；此状态下 set/delete/clear/save
 *   一律抛 ConfigLoadError 拒绝写入，绝不把残缺/空副本整包覆盖回 D1。
 *   load 成功（无行=首次运行的空配置也算成功）后才解除。
 */
export class ConfigLoadError extends Error {
    constructor(type: string, cause?: string) {
        super(
            `Config "${type}" failed to load${cause ? ` (${cause})` : ""}; ` +
            `refusing to save to avoid wiping stored config. Retry later.`,
        );
        this.name = "ConfigLoadError";
    }
}
@Service()
export class CacheImpl {
    cache: Map<string, any> = new Map<string, any>();
    private expiresAt: Map<string, number> = new Map();
    db: DB;
    env: Env;
    type: string;
    loaded: boolean = false;
    loadFailed: boolean = false;
    private loadError: string | undefined;
    lastLoadTime: number = 0;

    private static readonly ENTRY_TTL = 5 * 60 * 1000; // 公共缓存条目存活
    private static readonly CONFIG_RELOAD_TTL = 30 * 1000; // 配置跨 isolate 刷新
    private static readonly CONFIG_RETRY_TTL = 5 * 1000; // load 失败后重试间隔（不锤 D1，也不用等满刷新 TTL）
    private static readonly MAX_ENTRIES = 500;

    constructor(type: string = "cache") {
        this.type = type;
        this.db = getDB();
        this.env = getEnv();
    }

    private get persistent() {
        return this.type === "server.config" || this.type === "client.config";
    }

    private get infoKey() {
        return `config:${this.type === "server.config" ? "server" : "client"}`;
    }

    private async ensureInfoTable() {
        await this.db.run(sql`CREATE TABLE IF NOT EXISTS info (key TEXT NOT NULL UNIQUE, value TEXT NOT NULL)`);
    }

    async load() {
        if (!this.persistent) {
            this.loaded = true;
            this.lastLoadTime = Date.now();
            return;
        }
        try {
            await this.ensureInfoTable();
            const row = await this.db.query.info.findFirst({ where: eq(info.key, this.infoKey) });
            // 无行=首次运行，空配置合法；有行但 JSON 损坏/非对象=数据异常，
            // 按 load 失败处理，拒绝后续 save 把坏行洗成空配置
            const data = row ? JSON.parse(row.value) : {};
            if (!data || typeof data !== "object" || Array.isArray(data)) {
                throw new Error(`stored config ${this.infoKey} is not a JSON object`);
            }
            this.cache = new Map(Object.entries(data));
            if (this.env.S3_ACCESS_HOST) this.cache.set("S3_ACCESS_HOST", this.env.S3_ACCESS_HOST);
            this.loaded = true;
            this.loadFailed = false;
            this.loadError = undefined;
            this.lastLoadTime = Date.now();
        } catch (e: any) {
            console.error("Config load failed:", e?.message);
            // 保留旧内存副本供读（首次失败则为空），只标记失败拒绝写入；
            // loaded 仍置 true 避免每次读都重试 D1，重试节奏由 ensureLoaded 控制
            if (this.env.S3_ACCESS_HOST) this.cache.set("S3_ACCESS_HOST", this.env.S3_ACCESS_HOST);
            this.loaded = true;
            this.loadFailed = true;
            this.loadError = e?.message;
            this.lastLoadTime = Date.now();
        }
    }

    private async ensureLoaded() {
        const now = Date.now();
        const ttl = this.loadFailed ? CacheImpl.CONFIG_RETRY_TTL : CacheImpl.CONFIG_RELOAD_TTL;
        if (!this.loaded || (this.persistent && now - this.lastLoadTime > ttl)) {
            await this.load();
        }
    }

    // 持久化配置写入前闸门：load 失败/从未成功加载时拒绝，防整包清空
    private assertWritable() {
        if (this.persistent && this.loadFailed) {
            throw new ConfigLoadError(this.type, this.loadError);
        }
    }

    private pruneExpired() {
        if (this.persistent) return;
        const now = Date.now();
        for (const [key, exp] of this.expiresAt) {
            if (exp <= now) {
                this.expiresAt.delete(key);
                this.cache.delete(key);
            }
        }
    }

    async all() {
        await this.ensureLoaded();
        this.pruneExpired();
        return this.cache;
    }

    async get(key: string) {
        await this.ensureLoaded();
        this.pruneExpired();
        return this.cache.get(key);
    }

    async getByPrefix(prefix: string): Promise<any[]> {
        await this.ensureLoaded();
        this.pruneExpired();
        const result: any[] = [];
        for (const [key, value] of this.cache) if (key.startsWith(prefix)) result.push(value);
        return result;
    }

    async getBySuffix(suffix: string): Promise<any[]> {
        await this.ensureLoaded();
        this.pruneExpired();
        const result: any[] = [];
        for (const [key, value] of this.cache) if (key.endsWith(suffix)) result.push(value);
        return result;
    }

    async getOrSet<T>(key: string, value: () => Promise<T>) {
        const cached = await this.get(key);
        if (cached !== undefined) return cached as T;
        const newValue = await value();
        await this.set(key, newValue);
        return newValue;
    }

    async getOrDefault<T>(key: string, defaultValue: T) {
        const cached = await this.get(key);
        return cached !== undefined ? (cached as T) : defaultValue;
    }

    async set(key: string, value: any, save: boolean = true) {
        await this.ensureLoaded();
        this.assertWritable();
        this.cache.set(key, value);
        if (!this.persistent) {
            this.expiresAt.set(key, Date.now() + CacheImpl.ENTRY_TTL);
            while (this.cache.size > CacheImpl.MAX_ENTRIES) {
                const oldest = this.cache.keys().next().value as string;
                this.cache.delete(oldest);
                this.expiresAt.delete(oldest);
            }
        }
        if (save) await this.save();
    }

    async delete(key: string, save: boolean = true) {
        await this.ensureLoaded();
        this.assertWritable();
        this.cache.delete(key);
        this.expiresAt.delete(key);
        if (save) await this.save();
    }

    async deletePrefix(prefix: string) {
        await this.ensureLoaded();
        this.assertWritable();
        let changed = false;
        for (const key of [...this.cache.keys()]) {
            if (key.startsWith(prefix)) {
                this.cache.delete(key);
                this.expiresAt.delete(key);
                changed = true;
            }
        }
        if (changed) await this.save();
    }

    async deleteSuffix(suffix: string) {
        await this.ensureLoaded();
        this.assertWritable();
        let changed = false;
        for (const key of [...this.cache.keys()]) {
            if (key.endsWith(suffix)) {
                this.cache.delete(key);
                this.expiresAt.delete(key);
                changed = true;
            }
        }
        if (changed) await this.save();
    }

    async clear() {
        await this.ensureLoaded();
        this.assertWritable();
        this.cache.clear();
        this.expiresAt.clear();
        if (this.persistent && this.env.S3_ACCESS_HOST) {
            this.cache.set("S3_ACCESS_HOST", this.env.S3_ACCESS_HOST);
        }
        await this.save();
    }

    async save() {
        if (!this.persistent) return; // 公共缓存不持久化
        // 从未加载就 save 会把空副本整包写回：先 load（只在未加载时，
        // 不走 TTL 刷新，避免冲掉 set(save=false) 已暂存的改动）
        if (!this.loaded) await this.load();
        this.assertWritable();
        await this.ensureInfoTable();
        const data = Object.fromEntries(this.cache);
        delete data["S3_ACCESS_HOST"]; // 注入值不落库
        const value = JSON.stringify(data);
        await this.db
            .insert(info)
            .values({ key: this.infoKey, value })
            .onConflictDoUpdate({ target: info.key, set: { value } });
        this.lastLoadTime = Date.now();
    }
}

export const PublicCache = () => Container.get<CacheImpl>("cache");
export const ServerConfig = () => Container.get<CacheImpl>("server.config");
export const ClientConfig = () => Container.get<CacheImpl>("client.config");

/**
 * HTTP缓存控制工具
 * 
 * 提供HTTP缓存控制头生成和ETag处理功能
 * 用于解决跨用户/跨浏览器的缓存一致性问题
 */
export class HttpCacheControl {
  /**
   * 生成ETag
   * 
   * @param data 要生成ETag的数据
   * @returns ETag字符串
   */
  static async generateETag(data: any): Promise<string> {
    try {
      // 优化的ETag生成逻辑，减少计算量
      
      // 对于数组，只使用关键字段计算
      if (Array.isArray(data)) {
        // 优化: 对于列表只使用ID、更新时间和数量计算哈希值
        // 这样可以减少长列表的处理时间
        const optimizedData = {
          ids: data.map(item => item.id || '').join(','),
          count: data.length,
          lastUpdated: this.getLatestTimestamp(data)
        };
        
        return this.computeETag(optimizedData);
      }
      
      // 对于单个对象，使用ID和更新时间
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        // 检查对象是否有ID和更新时间
        if (data.id && (data.updatedAt || data.modifiedAt || data.createdAt)) {
          const timestamp = data.updatedAt || data.modifiedAt || data.createdAt;
          const optimizedData = {
            id: data.id,
            timestamp: new Date(timestamp).getTime()
          };
          
          return this.computeETag(optimizedData);
        }
      }
      
      // 对于其他类型，使用完整数据
      return this.computeETag(data);
    } catch (error) {
      console.warn('Failed to generate ETag:', error);
      return `"etag-${Date.now()}"`;
    }
  }
  
  /**
   * 获取数据中最新的时间戳
   */
  private static getLatestTimestamp(items: any[]): number {
    let latest = 0;
    
    for (const item of items) {
      if (!item) continue;
      
      // 尝试获取时间戳，优先使用updatedAt
      let timestamp: number | null = null;
      
      if (item.updatedAt) {
        timestamp = new Date(item.updatedAt).getTime();
      } else if (item.modifiedAt) {
        timestamp = new Date(item.modifiedAt).getTime();
      } else if (item.createdAt) {
        timestamp = new Date(item.createdAt).getTime();
      }
      
      if (timestamp && timestamp > latest) {
        latest = timestamp;
      }
    }
    
    return latest || Date.now();
  }
  
  /**
   * 计算数据的ETag值
   */
  private static async computeETag(data: any): Promise<string> {
    // 序列化数据
    let serializeValue: string;
    
    if (typeof data === 'string') {
      serializeValue = data;
    } else {
      try {
        serializeValue = JSON.stringify(data);
      } catch (e) {
        serializeValue = String(data);
      }
    }
    
    // 对大型数据截断，避免过高的计算成本
    const MAX_LENGTH = 10000;
    if (serializeValue.length > MAX_LENGTH) {
      serializeValue = serializeValue.substring(0, MAX_LENGTH);
    }
    
    // 生成哈希值
    try {
      const encoder = new TextEncoder();
      const data_buffer = encoder.encode(serializeValue);
      const hashBuffer = await crypto.subtle.digest('SHA-1', data_buffer);
      
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hashHex = hashArray
        .map(byte => byte.toString(16).padStart(2, '0'))
        .join('');
      
      return `"${hashHex}"`;
    } catch (e) {
      // 浏览器可能不支持crypto.subtle
      // 降级方案：使用简单哈希算法
      const simpleHash = this.simpleHash(serializeValue);
      return `"${simpleHash}"`;
    }
  }
  
  /**
   * 简单的哈希算法，用于降级
   */
  private static simpleHash(str: string): string {
    let hash = 0;
    if (str.length === 0) return hash.toString(16);
    
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash &= hash; // Convert to 32bit integer
    }
    
    return Math.abs(hash).toString(16);
  }
  
  /**
   * 生成缓存控制头
   * 
   * @param maxAge 最大缓存时间（秒）
   * @param isPublic 是否可以被CDN等缓存
   * @returns 缓存控制头
   */
  static getCacheControlHeader(maxAge: number, isPublic: boolean = false): string {
    // 根据资源类型选择合适的缓存策略
    const publicity = isPublic ? 'public' : 'private';
    return `${publicity}, max-age=${maxAge}, must-revalidate`;
  }
  
  /**
   * 验证请求中的ETag与资源当前ETag是否匹配
   * 
   * @param requestHeaders 请求头（支持Headers对象或普通对象）
   * @param currentETag 当前资源的ETag
   * @returns 如果匹配返回true，否则返回false
   */
  static isETagMatched(requestHeaders: Headers | Record<string, any>, currentETag: string): boolean {
    let ifNoneMatch: string | null = null;
    
    if (typeof requestHeaders.get === 'function') {
      // 标准Headers对象
      ifNoneMatch = requestHeaders.get('If-None-Match');
    } else {
      // 普通JavaScript对象
      const headers = requestHeaders as Record<string, any>;
      ifNoneMatch = headers['if-none-match'] || null;
    }
    
    return ifNoneMatch === currentETag;
  }
  
  /**
   * 兼容性方法: 生成缓存控制头（旧API）
   * 
   * @deprecated 使用getCacheControlHeader代替
   * @param maxAgeSeconds 最大缓存时间（秒）
   * @param isPublic 是否可以被CDN等缓存
   * @returns 缓存控制头对象
   */
  static getCacheControlHeaders(maxAgeSeconds: number, isPublic: boolean = false): Record<string, string> {
    return {
      'Cache-Control': this.getCacheControlHeader(maxAgeSeconds, isPublic),
      'Vary': 'Accept-Encoding'
    };
  }
  
  /**
   * 兼容性方法: 验证请求的If-None-Match头与ETag是否匹配
   * 
   * @deprecated 使用isETagMatched代替
   * @param request 请求对象
   * @param etag ETag值
   * @returns 如果匹配返回true
   */
  static isNotModified(request: Request, etag: string): boolean {
    const ifNoneMatch = request.headers.get('If-None-Match');
    return !!ifNoneMatch && ifNoneMatch === etag;
  }
  
  /**
   * 兼容性方法: 生成完整的HTTP缓存头（包括ETag）
   * 
   * @deprecated 使用单独的方法生成ETag和缓存控制头
   * @param data 要生成ETag的数据
   * @param maxAgeSeconds 最大缓存时间（秒）
   * @param isPublic 是否可以被CDN等缓存
   * @returns 包含ETag和缓存控制头的对象
   */
  static async getFullCacheHeaders(data: any, maxAgeSeconds: number, isPublic: boolean = false): Promise<Record<string, string>> {
    const etag = await this.generateETag(data);
    return {
      ...this.getCacheControlHeaders(maxAgeSeconds, isPublic),
      'ETag': etag
    };
  }
}