import { getCookie } from "typescript-cookie";

export function headersWithAuth() {
    const token = getCookie('token');
    if (!token) return {};
    return {
        'Authorization': `Bearer ${token}`
    }
}

/**
 * 登录态变化事件：OAuth 回调换到 token 写 cookie 后派发，
 * App 监听后重拉 profile（此前 profile 只在挂载时拉一次，
 * 回调 SPA 跳转不刷新页面，登录态要手动刷新才出现）。
 */
export const AUTH_CHANGED_EVENT = 'rin:auth-changed';

export function notifyAuthChanged() {
    window.dispatchEvent(new Event(AUTH_CHANGED_EVENT));
}