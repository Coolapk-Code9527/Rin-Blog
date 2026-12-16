// AI 助手设置参数白名单注册表（C1+C2，评估第十章）：唯一事实源。
// 模型只能从注册表菜单里选键（工具参数 key 枚举由此生成），值经
// 类型强校验（布尔必须是真布尔，字符串 "false" 直接拒——JS 里是
// 真值，关变开）；未注册键一律拒绝。L3 永不注册：footer（裸 HTML
// 注入页脚=脚本注入等价物）、全部 ai.*（防自我扩权/提示注入调预算，
// 主人拍板永久排除）、WEBHOOK_URL、S3_ACCESS_HOST、site.createdAt、
// friend_apply_auto_accept、friend_ua、clickEffect 数值调参、
// music.enabled/music.volume（前者无消费方死键、后者数值调参）。
// L1 展示类普通确认；L2 功能开关/外链 danger=high 二次确认。
// URL 类（background.url/music.url/author.avatar）守来源规则：只接受
// 主人对话原样给的、文件管理已有的（路径或其公开 URL）、当前值、
// 或空串清空；模型自创 URL 在 ai-actions propose 层拒绝建卡。
import { eq } from "drizzle-orm";
import { info } from "../db/schema";
import { isHttpUrl } from "./validation";
import { ClientConfig, ServerConfig } from "./cache";

export type SettingScope = "client" | "server";
export type SettingType = "boolean" | "enum" | "string" | "url" | "social" | "order" | "announcements";
export interface SettingDef {
    key: string;
    scope: SettingScope;
    type: SettingType;
    label: string;      // 人话标签（卡片 diff 用）
    effect: string;     // 影响说明（防模型语义误解、主人确认时核对）
    danger: "normal" | "high";
    defaultValue: unknown;
    options?: string[]; // enum 可选值
    maxLength?: number; // string/social/url 上限
}

const bool = (
    key: string, label: string, effect: string,
    danger: "normal" | "high", defaultValue: boolean, scope: SettingScope = "client",
): SettingDef => ({ key, scope, type: "boolean", label, effect, danger, defaultValue });
const text = (
    key: string, label: string, effect: string, maxLength: number,
    defaultValue = "", type: SettingType = "string",
    danger: "normal" | "high" = "normal",
): SettingDef => ({ key, scope: "client", type, label, effect, danger, defaultValue, maxLength });

export const SETTINGS_REGISTRY: SettingDef[] = [
    // ---- L1 展示类（普通确认）----
    bool("background.enabled", "全站背景图开关", "开启后全站显示背景图（需同时有 background.url），关闭恢复纯色背景", "normal", false),
    bool("sidebar.enabled", "侧边栏总开关", "开启后桌面首页显示右侧边栏（资料/公告/标签云/音乐组件），关闭整栏消失", "normal", false),
    bool("sidebar.components.profile", "侧边栏·个人资料组件", "侧边栏内作者资料卡显隐（侧边栏总开关关闭时不生效）", "normal", true),
    bool("sidebar.components.music", "侧边栏·音乐组件", "侧边栏内音乐卡显隐（与悬浮音乐播放器是两回事）", "normal", false),
    bool("sidebar.components.announcements", "侧边栏·公告组件", "侧边栏内公告区显隐（与 announcements.enabled 公告系统开关是两回事）", "normal", true),
    bool("sidebar.components.tagCloud", "侧边栏·标签云组件", "侧边栏内标签云显隐", "normal", true),
    bool("clickEffect.enabled", "鼠标点击特效", "开启后点击页面出现粒子特效", "normal", false),
    bool("clickEffect.enableOnMobile", "点击特效·移动端", "点击特效在移动端是否生效（总开关关闭时不生效）", "normal", true),
    {
        key: "ui.defaultViewMode", scope: "client", type: "enum",
        label: "首页默认视图", effect: "文章列表默认 grid 网格 / list 列表视图",
        danger: "normal", defaultValue: "grid", options: ["grid", "list"],
    },
    bool("announcements.enabled", "公告系统开关", "关闭后公告不再展示（公告内容保留）", "normal", true),
    text("author.name", "作者名", "侧边栏资料卡与文章作者卡显示的名字", 50, "博主"),
    text("author.bio", "作者简介", "侧边栏资料卡与文章作者卡显示的简介", 200, "热爱分享技术与生活的博主。"),
    text("music.title", "背景音乐·曲名", "悬浮音乐播放器显示的曲名", 100),
    text("music.artist", "背景音乐·艺人", "悬浮音乐播放器显示的艺人", 100),
    bool("music.autoplay", "背景音乐·自动播放", "开启后进站尝试自动播放背景音乐（浏览器可能拦截）", "normal", false),
    // ---- L2 功能开关（二次确认）----
    bool("comment.enabled", "评论功能", "关闭后访客无法查看/发表评论（已有评论保留）", "high", true),
    bool("counter.enabled", "文章浏览计数", "关闭后文章页不显示 PV/UV 计数", "high", true),
    bool("rss", "RSS 订阅", "关闭后 RSS/Atom 输出停更、页脚 RSS 入口隐藏", "high", true),
    bool("friend_apply_enable", "友链申请入口", "关闭后访客不能提交友链申请（已有友链保留）", "high", true),
    bool("login.enabled", "登录按钮显示", "关闭后顶栏/抽屉不显示登录按钮，只剩页脚「Powered by Rin」连点三次唤起登录——关错主人自己也找不到入口", "high", true),
    bool("friend_crontab", "友链健康检查（定时）", "关闭后不再定时检查友链存活状态", "high", true, "server"),
    // ---- L2 外链（二次确认 + URL 来源规则/格式校验 + 卡内预览）----
    text("background.url", "全站背景图 URL", "背景图图片地址（background.enabled 开启时生效）；空串=清除", 500, "", "url", "high"),
    text("music.url", "背景音乐 URL", "悬浮播放器音频地址，有值才出现播放器；空串=清除（播放器消失）", 500, "", "url", "high"),
    text("author.avatar", "作者头像 URL", "作者头像图片地址；空串=清除回落站点头像/首字母", 500, "", "url", "high"),
    // 社交链接：值可为用户名或完整链接（前端按平台拼装），冒充/钓鱼
    // 风险故 L2；格式校验拒危险协议，卡片 diff 明示新值供主人核对。
    ...["github", "email", "wechat", "twitter", "telegram", "qq", "bilibili",
        "youtube", "weibo", "instagram", "linkedin", "discord"].map((p) =>
        text(`author.social.${p}`, `社交链接·${p}`, `作者资料卡 ${p} 链接（用户名或完整链接，空串=隐藏该图标）`, 200, "", "social", "high")),
    {
        key: "sidebar.order", scope: "client", type: "order",
        label: "侧边栏组件顺序", effect: "逗号分隔的组件排列，仅 profile/announcements/tagCloud/music，不可重复",
        danger: "high", defaultValue: "profile,announcements,tagCloud,music",
    },
    {
        key: "announcements.data", scope: "client", type: "announcements",
        label: "公告内容", effect: "公告列表（结构化数组，服务端拼装校验后落库；空数组=清空公告）",
        danger: "high", defaultValue: "[]",
    },
];

export const SETTING_KEYS = SETTINGS_REGISTRY.map((d) => d.key);
const BY_KEY = new Map(SETTINGS_REGISTRY.map((d) => [d.key, d]));
export const settingDef = (key: string): SettingDef | undefined => BY_KEY.get(key);
export const MAX_SETTING_CHANGES = 5;
export const SIDEBAR_COMPONENTS = ["profile", "announcements", "tagCloud", "music"];

// L3 明示拒绝理由（模型问起/误提时回填纠正，而非笼统未知键）
export function forbiddenSettingReason(key: string): string | null {
    if (key === "footer") return "footer 是裸 HTML 注入，永不开放给助手，只能在设置页手改";
    if (key.startsWith("ai.")) return "ai.* 设置永久排除在助手工具外（防自我扩权），只能在设置页 AI 标签手改";
    if (key === "WEBHOOK_URL" || key.toLowerCase().includes("webhook"))
        return "webhook 永不开放给助手，只能在设置页手改";
    if (key === "S3_ACCESS_HOST") return "S3_ACCESS_HOST 是环境注入值，改了不落库";
    if (key === "site.createdAt") return "site.createdAt 决定运行天数统计，不开放给助手";
    if (key === "friend_apply_auto_accept") return "友链自动通过不开放给助手（垃圾链接入口），只能设置页手改";
    return null;
}

export interface AnnouncementItem { id?: string; title: string; content: string; priority?: string }

// 值强校验（纯函数）：返回归一化值或错误。绝不做宽松类型转换。
export function validateSettingValue(
    def: SettingDef, value: unknown,
): { ok: true; value: unknown } | { ok: false; error: string } {
    const err = (error: string) => ({ ok: false as const, error: `${def.key}（${def.label}）：${error}` });
    switch (def.type) {
        case "boolean":
            if (typeof value !== "boolean")
                return err(`必须是布尔值 true/false，收到 ${JSON.stringify(value)}（字符串 "false" 不接受）`);
            return { ok: true, value };
        case "enum":
            if (typeof value !== "string" || !def.options!.includes(value))
                return err(`必须是 ${def.options!.join(" / ")} 之一`);
            return { ok: true, value };
        case "string": {
            if (typeof value !== "string") return err("必须是字符串");
            const v = value.trim();
            if (v.length > (def.maxLength ?? 200)) return err(`超长（≤${def.maxLength} 字）`);
            if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v)) return err("含控制字符");
            return { ok: true, value: v };
        }
        case "url": {
            if (typeof value !== "string") return err("必须是字符串 URL（空串=清除）");
            const v = value.trim();
            if (!v) return { ok: true, value: "" };
            if (v.length > (def.maxLength ?? 500)) return err(`URL 超长（≤${def.maxLength} 字）`);
            if (!isHttpUrl(v)) return err("必须是 http/https URL");
            return { ok: true, value: v };
        }
        case "social": {
            if (typeof value !== "string") return err("必须是字符串（用户名或完整链接，空串=隐藏）");
            const v = value.trim();
            if (!v) return { ok: true, value: "" };
            if (v.length > (def.maxLength ?? 200)) return err(`超长（≤${def.maxLength} 字）`);
            if (/[\s\u0000-\u001f\u007f]/.test(v)) return err("不能含空白/控制字符");
            // 带协议只许 https（email 另许 mailto:），拒 javascript:/data: 等
            const scheme = v.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
            if (scheme && scheme !== "https" && !(def.key === "author.social.email" && scheme === "mailto"))
                return err(`协议 ${scheme}: 不允许（只许 https 链接或裸用户名）`);
            if (scheme === "https" && !isHttpUrl(v)) return err("https 链接不合法");
            return { ok: true, value: v };
        }
        case "order": {
            if (typeof value !== "string") return err("必须是逗号分隔字符串");
            const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
            if (!parts.length || parts.length > SIDEBAR_COMPONENTS.length)
                return err(`须为 1–${SIDEBAR_COMPONENTS.length} 个组件的排列`);
            if (parts.some((p) => !SIDEBAR_COMPONENTS.includes(p)))
                return err(`组件只能是 ${SIDEBAR_COMPONENTS.join("/")}`);
            if (new Set(parts).size !== parts.length) return err("组件不能重复");
            return { ok: true, value: parts.join(",") };
        }
        case "announcements": {
            if (!Array.isArray(value)) return err("必须是公告数组 [{title,content,priority?}]，不要传整段 JSON 字符串");
            if (value.length > 10) return err("公告最多 10 条");
            const items: AnnouncementItem[] = [];
            for (const raw of value) {
                if (!raw || typeof raw !== "object") return err("每条公告必须是 {title,content} 对象");
                const title = typeof raw.title === "string" ? raw.title.trim() : "";
                const content = typeof raw.content === "string" ? raw.content.trim() : "";
                if (!title || title.length > 100) return err("公告 title 必填且 ≤100 字");
                if (!content || content.length > 500) return err("公告 content 必填且 ≤500 字");
                const priority = raw.priority === undefined ? "normal" : raw.priority;
                if (priority !== "normal" && priority !== "important")
                    return err("公告 priority 只能 normal/important");
                const id = typeof raw.id === "string" && /^[\w-]{1,64}$/.test(raw.id) ? raw.id : undefined;
                items.push({ ...(id ? { id } : {}), title, content, priority });
            }
            return { ok: true, value: items };
        }
    }
}

// 公告结构化拼装：保留同 id 旧公告的 createdAt，新公告生成 id/时间，
// 落库形态与设置页一致（JSON 字符串）。
export function assembleAnnouncements(
    items: AnnouncementItem[], currentRaw: unknown, now = Date.now(),
): string {
    let current: any[] = [];
    try {
        const parsed = typeof currentRaw === "string" ? JSON.parse(currentRaw) : currentRaw;
        if (Array.isArray(parsed)) current = parsed;
    } catch { current = []; }
    const byId = new Map(current.filter((c) => c?.id).map((c) => [c.id, c]));
    return JSON.stringify(items.map((item, i) => ({
        id: item.id ?? `announcement_${now}_${i}`,
        title: item.title, content: item.content,
        priority: item.priority ?? "normal",
        createdAt: (item.id && byId.get(item.id)?.createdAt) || new Date(now).toISOString(),
    })));
}

// 人话展示值（卡片 diff/摘要）：布尔开/关、空串明示、公告摘要化
export function formatSettingValue(def: SettingDef, value: unknown): string {
    if (value === undefined || value === null) return "（未设置，用默认值）";
    if (def.type === "boolean") return value ? "开" : "关";
    if (def.type === "announcements") {
        let arr: any[] = [];
        try { arr = typeof value === "string" ? JSON.parse(value) : value; } catch { /* 坏数据原样 */ }
        if (!Array.isArray(arr)) return String(value).slice(0, 120);
        return arr.length
            ? `${arr.length} 条：${arr.map((a) => `《${String(a?.title ?? "").slice(0, 30)}》`).join("、")}`
            : "（无公告）";
    }
    const s = String(value);
    return s === "" ? "（空）" : s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

export const sameSettingValue = (a: unknown, b: unknown) =>
    JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// ---- 配置原始读写（绕开 CacheImpl 30s 内存副本：执行/撤销必须重读
// 最新整包、只合并白名单键，避免把主人刚在设置页改的冲掉；写后刷新
// 本 isolate 缓存副本。S3_ACCESS_HOST 注入值不落库，与 CacheImpl.save
// 同口径。）----
const infoKeyOf = (scope: SettingScope) => `config:${scope}`;
export async function readRawConfig(db: any, scope: SettingScope): Promise<Record<string, unknown>> {
    const row = await db.query.info.findFirst({ where: eq(info.key, infoKeyOf(scope)) });
    if (!row) return {};
    const data = JSON.parse(row.value);
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}
export async function writeRawConfig(
    db: any, scope: SettingScope, data: Record<string, unknown>,
): Promise<void> {
    const out = { ...data };
    delete out["S3_ACCESS_HOST"];
    const value = JSON.stringify(out);
    await db.insert(info).values({ key: infoKeyOf(scope), value })
        .onConflictDoUpdate({ target: info.key, set: { value } });
    // 刷新本 isolate 配置副本，后续请求立即读到新值（跨 isolate 靠 30s TTL）
    try { await (scope === "server" ? ServerConfig() : ClientConfig()).load(); }
    catch { /* 缓存刷新失败靠 TTL 收敛，不回滚已落库写 */ }
}
// 生效值：存储值优先（含空串/false 的明确设置），键缺失用注册表默认值
export function effectiveSettingValue(
    def: SettingDef, raw: Record<string, unknown>,
): { exists: boolean; stored: unknown; effective: unknown } {
    const exists = Object.prototype.hasOwnProperty.call(raw, def.key)
        && raw[def.key] !== undefined && raw[def.key] !== null;
    return {
        exists, stored: exists ? raw[def.key] : undefined,
        effective: exists ? raw[def.key] : def.defaultValue,
    };
}
