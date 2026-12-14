/**
 * 外链 URL 协议校验（友链 url/avatar 等用户可填字段）。
 *
 * 只允许 http/https 且带主机名，拒绝 javascript:/data:/vbscript:/file:/
 * blob:、协议相对（//host）、相对路径与无协议裸域名，防止存量恶意
 * 友链渲染成可点击的 javascript: href 做存储型 XSS。
 * 含内嵌凭据（user:pass@host）的 URL 一并拒绝，避免钓鱼式混淆。
 * 服务端同名校验在 server/src/utils/validation.ts，两处口径保持一致，
 * 由 tests/p0-friends-auth-toc.test.ts 对照覆盖。
 */
export function safeHttpUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  // 内部空白/控制字符一律拒绝：URL 解析器会悄悄剥掉 tab/换行，
  // "java\tscript:" 这类混淆不能靠解析后的 protocol 兜底放行或误判。
  if (!trimmed || /[\s\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (!parsed.hostname) return undefined;
  if (parsed.username || parsed.password) return undefined;
  return trimmed;
}

export function isHttpUrl(value: unknown): boolean {
  return safeHttpUrl(value) !== undefined;
}
