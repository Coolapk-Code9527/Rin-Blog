import React from "react";
import {useEffect, useRef} from "react";
import {setCookie} from "typescript-cookie";
import {useLocation, useSearch} from "wouter";
import { PageContainer } from "../components/container";
import { MacOSLoadingSpinner } from "../components/loading";
import { useTranslation } from "react-i18next";

export function CallbackPage() {
    const { t } = useTranslation();
    const searchParams = new URLSearchParams(useSearch());
    const [, setLocation] = useLocation();
    const exchanged = useRef(false);
    useEffect(() => {
        if (exchanged.current) return;
        exchanged.current = true;
        const finish = (token: string) => {
            setCookie('token', token, { expires: 7, path: '/', sameSite: 'Lax' })
            setLocation("/");
        };
        const code = searchParams.get('code');
        // 旧后端回滚兼容：新后端只回一次性 code，不再回 token
        const legacyToken = searchParams.get('token');
        if (legacyToken) {
            finish(legacyToken);
            return;
        }
        if (!code) {
            setLocation("/");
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
                    setLocation("/");
                }
            } catch {
                setLocation("/");
            }
        })();
    }, [searchParams, setLocation]);
    return (<>
        <PageContainer>
            <div className="w-screen h-screen flex justify-center items-center">
                <div className="text-center">
                    <MacOSLoadingSpinner />
                    <p className="text-gray-600 dark:text-gray-400 mt-4 text-lg">
                        {t('oauth.processing', { defaultValue: '正在处理登录...' })}
                    </p>
                </div>
            </div>
        </PageContainer>
    </>)
}
