// 评论限流（2026-12-18 防灾批）：匿名/登录非管理员评论按 IP+feed 与 IP 全站
// 双桶滑动窗限流，防刷评论烧 D1 写与 webhook/AI 额度。
// - IP 取 Cloudflare 的 cf-connecting-ip（经 CF 必有且不可伪造）；不取
//   x-forwarded-for（可伪造轮换绕限）。无该头时（本地开发）归入 "unknown"
//   共享桶 fail-closed，生产经 CF 不受影响。
// - 状态为 isolate 内存（与 PublicCache 同口径）：跨 isolate 不共享，
//   分布式刷量只能被单 isolate 视角限住；这是第一道闸，强限流需
//   Cloudflare Rate Limiting 规则在边缘做（部署侧事项，不在代码内）。
// - 管理员豁免（调用方判定），主人自己回复不受限。

export const COMMENT_FEED_LIMIT = 5; // 同 IP 同文章
export const COMMENT_FEED_WINDOW_MS = 10 * 60 * 1000;
export const COMMENT_IP_LIMIT = 15; // 同 IP 全站（防轮换文章刷）
export const COMMENT_IP_WINDOW_MS = 60 * 60 * 1000;
const MAX_KEYS = 10000; // 内存上限：超限先清过期桶，仍超则淘汰最旧桶

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number; // allowed 时为 0
}

export function commentClientIp(
  headers: Record<string, string | undefined>,
): string {
  const ip = headers["cf-connecting-ip"]?.trim();
  return ip || "unknown";
}

export class CommentRateLimiter {
  private buckets = new Map<string, number[]>();

  constructor(
    private feedLimit = COMMENT_FEED_LIMIT,
    private feedWindowMs = COMMENT_FEED_WINDOW_MS,
    private ipLimit = COMMENT_IP_LIMIT,
    private ipWindowMs = COMMENT_IP_WINDOW_MS,
  ) {}

  private prune(key: string, now: number, windowMs: number): number[] {
    const hits = (this.buckets.get(key) || []).filter(
      (t) => now - t < windowMs,
    );
    if (hits.length) this.buckets.set(key, hits);
    else this.buckets.delete(key);
    return hits;
  }

  private evictIfNeeded(now: number) {
    if (this.buckets.size <= MAX_KEYS) return;
    for (const [key, hits] of this.buckets) {
      if (!hits.length || now - hits[hits.length - 1] >= this.ipWindowMs) {
        this.buckets.delete(key);
      }
    }
    while (this.buckets.size > MAX_KEYS) {
      const oldest = this.buckets.keys().next().value as string;
      this.buckets.delete(oldest);
    }
  }

  /** 检查并记录一次评论尝试；被限时不记录（不延长封禁窗）。 */
  check(ip: string, feedId: number, now: number = Date.now()): RateLimitResult {
    const feedKey = `f:${ip}:${feedId}`;
    const ipKey = `i:${ip}`;
    const feedHits = this.prune(feedKey, now, this.feedWindowMs);
    const ipHits = this.prune(ipKey, now, this.ipWindowMs);
    if (feedHits.length >= this.feedLimit) {
      return {
        allowed: false,
        retryAfterSec: Math.max(
          1,
          Math.ceil((feedHits[0] + this.feedWindowMs - now) / 1000),
        ),
      };
    }
    if (ipHits.length >= this.ipLimit) {
      return {
        allowed: false,
        retryAfterSec: Math.max(
          1,
          Math.ceil((ipHits[0] + this.ipWindowMs - now) / 1000),
        ),
      };
    }
    feedHits.push(now);
    ipHits.push(now);
    this.buckets.set(feedKey, feedHits);
    this.buckets.set(ipKey, ipHits);
    this.evictIfNeeded(now);
    return { allowed: true, retryAfterSec: 0 };
  }
}

// 进程内单例（isolate 级）
export const commentRateLimiter = new CommentRateLimiter();
