// AI 状态共享 store（体感批）：入口显隐（随开关隐藏）与额度提示共用
// GET /ai/status 一份数据。模块级缓存 + 在途去重，多个入口组件
// （悬浮钮/头像菜单/写作页/文件管理/三弹窗）挂载只发一次请求；
// 设置保存或一次 AI 生成后 refreshAiStatus() 强制刷新。
// 拉取失败时 status 保持 null，入口按「未知」处理：照常显示，
// 服务端仍会拦截关闭状态——不能因一次网络抖动把入口永久藏掉。
import { useEffect, useState } from "react";
import { endpoint } from "../main";
import { headersWithAuth } from "../utils/auth";

export interface AiStatus {
    enabled: boolean;
    assistantEnabled: boolean;
    writingEnabled: boolean;
    imageEnabled: boolean;
    provider: string;
    usage: {
        calls: number;
        dailyLimit: number;
        neurons: number;
        dailyNeurons: number;
    };
}

const TTL_MS = 30_000;
let cached: AiStatus | null = null;
let fetchedAt = 0;
let inflight: Promise<AiStatus | null> | null = null;
const listeners = new Set<(s: AiStatus | null) => void>();

function notify() {
    for (const fn of listeners) fn(cached);
}

async function fetchStatus(force: boolean): Promise<AiStatus | null> {
    if (!force && cached && Date.now() - fetchedAt < TTL_MS) return cached;
    if (inflight) return inflight;
    inflight = (async () => {
        try {
            const resp = await fetch(`${endpoint}/ai/status`, {
                headers: { ...headersWithAuth() },
            });
            if (!resp.ok) return cached;
            const data = await resp.json().catch(() => null);
            if (!data || typeof data.enabled !== "boolean") return cached;
            cached = data as AiStatus;
            fetchedAt = Date.now();
            notify();
            return cached;
        } catch {
            return cached;
        } finally {
            inflight = null;
        }
    })();
    return inflight;
}

/** 设置保存 / AI 生成后调用：下一次读取与所有订阅者拿到最新开关与额度 */
export function refreshAiStatus(): void {
    fetchedAt = 0;
    void fetchStatus(true);
}

/**
 * @param active 仅管理员传 true；访客不发请求（接口 admin-only）
 * @returns status 为 null 表示未知（未拉到/失败），入口应照常显示
 */
export function useAiStatus(active: boolean): AiStatus | null {
    const [status, setStatus] = useState<AiStatus | null>(cached);
    useEffect(() => {
        if (!active) return;
        const fn = (s: AiStatus | null) => setStatus(s);
        listeners.add(fn);
        void fetchStatus(false).then(fn);
        return () => { listeners.delete(fn); };
    }, [active]);
    return active ? status : null;
}

/** 入口门控：未知（null）放行，已知关闭才隐藏 */
export function aiEntryVisible(
    status: AiStatus | null,
    feature: "assistant" | "writing" | "image" | "summary",
): boolean {
    if (!status) return true;
    if (!status.enabled) return false;
    if (feature === "assistant") return status.assistantEnabled;
    if (feature === "writing") return status.writingEnabled;
    if (feature === "image") return status.imageEnabled;
    return true; // summary 手动生成只受总开关
}
