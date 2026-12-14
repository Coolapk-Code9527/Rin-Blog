import * as React from "react";
import { useTranslation } from "react-i18next";
import { AppModal } from "./modal";
import { IconButton } from "./button";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect";
import { MODAL_Z_INDEX } from "../utils/modal-config";

// 文章目录移动端入口（从 page/feed 抽出，避免 App 为它静态拉入整页重依赖）
export function TOCHeader({ TOC }: { TOC: () => JSX.Element }) {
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
            top: "50%",
            left: "50%",
            right: "auto",
            bottom: "auto",
            marginRight: "-50%",
            transform: "translate(-50%, -50%)",
            padding: "0",
            border: "none",
            borderRadius: "16px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            alignItems: "center",
            background: "none",
            maxHeight: "80vh",
            maxWidth: "90vw",
          },
          overlay: {
            backgroundColor: "rgba(0, 0, 0, 0.5)",
            zIndex: MODAL_Z_INDEX.MODAL,
          },
        }}
        onRequestClose={() => setIsOpened(false)}
      >
        <div className={`w-[85vw] sm:w-[60vw] lg:w-[40vw] overflow-hidden relative t-primary ${glassClass} rounded-2xl p-5 max-h-[70vh] overflow-y-auto shadow-enhanced-xl border border-line-subtle/60`}>
          <div className="flex justify-between items-center mb-2 pb-2 border-b border-gray-100 dark:border-gray-700">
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
          <div className="custom-scrollbar overflow-y-auto max-h-[50vh] pt-1 pl-1">
            <TOC />
          </div>
        </div>
      </AppModal>
    </div>
  );
}

