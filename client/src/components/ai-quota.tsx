// 额度提示（体感批）：此前今日用量只在设置页看得到，助手/写作/生图
// 里撞上限才知道。统一小字提示挂在三处 AI 界面，接近上限变警示色，
// 已达上限明确说明。数据来自 useAiStatus 共享 store，生成后刷新。
import { useTranslation } from "react-i18next";
import { useAiStatus } from "../hooks/useAiStatus";

export function AiQuotaHint({ className = "" }: { className?: string }) {
    const { t, i18n } = useTranslation();
    const status = useAiStatus(true);
    if (!status) return null;
    const { calls, dailyLimit, neurons, dailyNeurons } = status.usage;
    const fmt = (n: number) => n.toLocaleString(i18n.language);
    const callRatio = dailyLimit > 0 ? calls / dailyLimit : 0;
    const neuronRatio = status.provider === "workers-ai" && dailyNeurons > 0
        ? neurons / dailyNeurons : 0;
    const ratio = Math.max(callRatio, neuronRatio);
    const exhausted = ratio >= 1;
    const nearLimit = ratio >= 0.8;
    return (
        <p
            className={`text-xs tabular-nums ${exhausted
                ? "text-error"
                : nearLimit ? "text-warning-text" : "text-ink-3"} ${className}`}
            role={exhausted ? "alert" : undefined}
        >
            {exhausted
                ? t("ai.quota_exhausted", {
                    defaultValue: "今日 AI 额度已用完（调用 {{calls}}/{{limit}}），明日恢复",
                    calls: fmt(calls), limit: fmt(dailyLimit),
                })
                : status.provider === "workers-ai"
                    ? t("ai.quota_hint", {
                        defaultValue: "今日 AI 调用 {{calls}}/{{limit}} · Neurons 估算 {{neurons}}/{{neuronLimit}}",
                        calls: fmt(calls), limit: fmt(dailyLimit),
                        neurons: fmt(neurons), neuronLimit: fmt(dailyNeurons),
                    })
                    : t("ai.quota_hint_calls", {
                        defaultValue: "今日 AI 调用 {{calls}}/{{limit}}",
                        calls: fmt(calls), limit: fmt(dailyLimit),
                    })}
        </p>
    );
}
