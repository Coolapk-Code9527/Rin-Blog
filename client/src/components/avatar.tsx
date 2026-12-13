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
          [src, config.get<string>("author.avatar"), process.env.AVATAR].filter(
            (s): s is string => !!s
          )
        )
      ),
    [src, config]
  );
  const [index, setIndex] = React.useState(0);
  React.useEffect(() => {
    setIndex(0);
  }, [src]);

  const current = candidates[index];
  if (!current) {
    return (
      <div
        className={`${className} flex items-center justify-center bg-theme/15 text-theme font-bold select-none`}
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
    />
  );
}
