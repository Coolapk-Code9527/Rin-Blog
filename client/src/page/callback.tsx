import React from "react";
import {useEffect, useRef, useState} from "react";
import {setCookie} from "typescript-cookie";
import {useLocation, useSearch} from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { PageContainer } from "../components/container";
import { MacOSLoadingSpinner } from "../components/loading";
import { useTranslation } from "react-i18next";
import { notifyAuthChanged } from "../utils/auth";

export function CallbackPage() {
    const { t } = useTranslation();
    const searchParams = new URLSearchParams(useSearch());
    const [, setLocation] = useLocation();
    const queryClient = useQueryClient();
    const exchanged = useRef(false);
    // 兑换失败不再静默跳首页让用户一头雾水：停在本页给出原因与下一步
    const [failed, setFailed] = useState(false);
    useEffect(() => {
        if (exchanged.current) return;
        exchanged.current = true;
        // 一次性 code / legacy token 用完即从地址栏与历史记录中抹掉，
        // 避免 token 留在 URL 里被复制、截图或 Referer 带出
        const scrubUrl = () => {
            try {
                window.history.replaceState(null, '', window.location.pathname);
            } catch { /* 历史 API 不可用时忽略，跳转本身也会离开本页 */ }
        };
        const finish = (token: string) => {
            setCookie('token', token, { expires: 7, path: '/', sameSite: 'Lax' })
            scrubUrl();
            // 登录态刷新：通知 App 重拉 profile，并失效全部查询
            // （文章可见性/友链申请/文件等都随登录态变化），
            // 否则 SPA 跳回首页后仍是未登录态，要手动刷新才恢复
            notifyAuthChanged();
            void queryClient.invalidateQueries();
            setLocation("/");
        };
        const fail = () => {
            scrubUrl();
            setFailed(true);
        };
        const code = searchParams.get('code');
        // 旧后端回滚兼容：新后端只回一次性 code，不再回 token
        const legacyToken = searchParams.get('token');
        if (legacyToken) {
            finish(legacyToken);
            return;
        }
        if (!code) {
            fail();
            return;
        }
        (async () => {
            try {
                const { endpoint } = await import('../main');
                const res = await fetch(`${endpoint}/user/exchange`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ code }),
                });
                const data = await res.json().catch(() => null);
                if (res.ok && data?.token) {
                    finish(data.token);
                } else {
                    fail();
                }
            } catch {
                fail();
            }
        })();
    }, [searchParams, setLocation, queryClient]);
    return (<>
        <PageContainer>
            {/* w-full 而非 w-screen：PageContainer 自带内边距，
                w-screen/h-screen 会横向溢出并撑出滚动条 */}
            <div className="w-full min-h-[50dvh] flex justify-center items-center px-4">
                <div className="text-center max-w-sm">
                    {failed ? (
                        <>
                            <i className="ri-error-warning-line text-4xl text-red-500" aria-hidden="true"></i>
                            <p className="text-gray-700 dark:text-gray-300 mt-4 text-lg" role="alert">
                                {t('oauth.failed', { defaultValue: '登录失败，链接可能已过期，请重新登录。' })}
                            </p>
                            <button
                                type="button"
                                onClick={() => setLocation("/")}
                                className="mt-5 px-4 py-2 rounded-control bg-brand text-white text-sm font-medium hover:bg-brand-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                            >
                                {t('oauth.back_home', { defaultValue: '返回首页' })}
                            </button>
                        </>
                    ) : (
                        <>
                            <MacOSLoadingSpinner />
                            <p className="text-gray-600 dark:text-gray-400 mt-4 text-lg">
                                {t('oauth.processing', { defaultValue: '正在处理登录...' })}
                            </p>
                        </>
                    )}
                </div>
            </div>
        </PageContainer>
    </>)
}
