import * as React from "react";
import { ClientConfigContext } from "../state/config";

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
        if (e.currentTarget.naturalWidth === 0) setIndex((i) => i + 1);
      }}
    />
  );
}
