import * as React from "react";
import { ClientConfigContext } from "../state/config";

// 空白图检测结果缓存（url → 是否近纯白/全透明）。
// 实测：GitHub 默认头像可返回一张纯白 PNG，加载成功、naturalWidth 正常，
// 旧兜底链不触发，页面上就是空白白圈。需采样像素识别后降级。
const blankCache = new Map<string, boolean>();

function probeBlank(url: string, done: (blank: boolean) => void) {
  const cached = blankCache.get(url);
  if (cached !== undefined) return done(cached);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    let blank = false;
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 16;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(img, 0, 0, 16, 16);
        const d = ctx.getImageData(0, 0, 16, 16).data;
        blank = true;
        for (let i = 0; i < d.length; i += 4) {
          // 任一像素不透明且非近白即视为有内容
          if (d[i + 3] > 16 && (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245)) {
            blank = false;
            break;
          }
        }
      }
    } catch {
      blank = false; // 跨域污染等异常时不误杀，正常显示
    }
    blankCache.set(url, blank);
    done(blank);
  };
  img.onerror = () => done(false); // 探测失败不误杀，交给展示 img 的 onError
  img.src = url;
}

/**
 * 带兜底链的头像：传入头像 → 作者头像配置(author.avatar) → 站点头像(process.env.AVATAR)。
 * 任一为空或加载失败自动降级到下一级，全部失败时显示首字母占位，不再出现空白白圈。
 * 与 header 抽屉头像的兜底顺序保持一致。
 */
export function AvatarWithFallback({
  src,
  name,
  className = "",
}: {
  src?: string | null;
  name?: string;
  className?: string;
}) {
  const config = React.useContext(ClientConfigContext);
  const candidates = React.useMemo(
    () =>
      Array.from(
        new Set(
          [src, config.get<string>("author.avatar"), process.env.AVATAR]
            .map((s) => (typeof s === "string" ? s.trim() : s))
            .filter((s): s is string => !!s)
        )
      ),
    [src, config]
  );
  const [index, setIndex] = React.useState(0);
  // 候选链变化就从头试：配置异步加载后 author.avatar 才进来，
  // 若只盯 src，旧 index 可能已越界，头像会一直停在首字母占位（空白感来源之一）
  const candidatesKey = candidates.join("\n");
  React.useEffect(() => {
    setIndex(0);
  }, [candidatesKey]);

  const current = candidates[index];
  if (!current) {
    return (
      <div
        className={`${className} flex items-center justify-center bg-theme/15 text-brand-text font-bold select-none`}
        aria-label={name}
        role="img"
      >
        {(name || "?").trim().charAt(0).toUpperCase() || "?"}
      </div>
    );
  }
  return (
    <img
      src={current}
      alt={name || ""}
      className={`${className} object-cover`}
      onError={() => setIndex((i) => i + 1)}
      onLoad={(e) => {
        // 返回 200 但内容为空/损坏时 onError 不触发，靠 naturalWidth 识别并降级
        if (e.currentTarget.naturalWidth === 0) return setIndex((i) => i + 1);
        // 纯白/全透明空白图同样降级到下一候选或首字母占位
        const url = current;
        probeBlank(url, (blank) => {
          if (blank) setIndex((i) => (candidates[i] === url ? i + 1 : i));
        });
      }}
    />
  );
}
