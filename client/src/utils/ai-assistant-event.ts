// AI 助手唤起事件：header 只引这个小模块，抽屉本体在 App 里懒加载，
// 访客首屏不背助手代码。
export const OPEN_AI_ASSISTANT_EVENT = "open-ai-assistant";
export const openAiAssistant = () => window.dispatchEvent(new Event(OPEN_AI_ASSISTANT_EVENT));
