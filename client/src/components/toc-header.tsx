import * as React from "react";
import { useTranslation } from "react-i18next";
import { AppModal } from "./modal";
import { IconButton } from "./button";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect";
import { MODAL_Z_INDEX } from "../utils/modal-config";

// 文章目录移动端入口（从 page/feed 抽出，避免 App 为它静态拉入整页重依赖）
export function TOCHeader({ TOC }: { TOC: (props?: { onNavigate?: () => void }) => JSX.Element }) {
  const [isOpened, setIsOpened] = React.useState(false);
  const { t } = useTranslation();

  // 使用智能毛玻璃效果
  const glassClass = useGlassEffect(GLASS_LAYERS.STRONG);

  return (
    <div className="lg:hidden">
      <IconButton
        icon="ri-menu-2-fill"
        onClick={() => setIsOpened(true)}
        title={t("toc.show", { defaultValue: "显示目录" })}
        variant="secondary"
        size="medium"
      />
      <AppModal
        isOpen={isOpened}
        style={{
          content: {
            // 全局 .ReactModal__Overlay 已 flex 居中、.ReactModal__Content
            // 已 position:static；再加 top/left 50% + translate(-50%,-50%)
            // 会双重偏移半个容器（弹窗右下角落在屏幕中心）。只保留尺寸。
            padding: "0",
            border: "none",
            borderRadius: "16px",
            display: "flex",
            flexDirection: "column",
            background: "none",
            width: "min(92vw, 26rem)",
            maxHeight: "82dvh",
          },
          overlay: {
            backgroundColor: "rgba(0, 0, 0, 0.5)",
            zIndex: MODAL_Z_INDEX.MODAL,
          },
        }}
        onRequestClose={() => setIsOpened(false)}
      >
        <div className={`w-full min-h-0 flex flex-col overflow-hidden relative t-primary ${glassClass} rounded-2xl p-4 sm:p-5 max-h-[82dvh] shadow-enhanced-xl border border-line-subtle/60`}>
          <div className="flex shrink-0 justify-between items-center mb-2 pb-2 border-b border-line-subtle/60">
            <h3 className="font-medium flex items-center gap-2">
              <i className="ri-list-unordered text-brand-text"></i>
              {t("toc.title", { defaultValue: "目录" })}
            </h3>
            <IconButton
              icon="ri-close-line"
              onClick={() => setIsOpened(false)}
              title={t("toc.close", { defaultValue: "关闭目录" })}
              variant="secondary"
              size="small"
            />
          </div>
          <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain pt-1">
            <TOC onNavigate={() => setIsOpened(false)} />
          </div>
        </div>
      </AppModal>
    </div>
  );
}

