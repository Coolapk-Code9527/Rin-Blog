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
        // 传 className/overlayClassName 后 react-modal 不再注入默认内联样式
        // （content 的 absolute + inset:40px、overlay 的 fixed inset:0），
        // 定位完全由 index.css 的 .toc-modal-* 专用规则自带，不再依赖
        // 全局 .ReactModal__* 的 flex 居中与 static 覆盖互相配合——
        // 那套组合只要任一层没生效（旧缓存 CSS/JS 混搭、动画 transform
        // 残留），弹窗就会向左上偏移半个容器。
        className="toc-modal-content"
        overlayClassName="toc-modal-overlay"
        style={{
          overlay: {
            zIndex: MODAL_Z_INDEX.MODAL,
          },
        }}
        onRequestClose={() => setIsOpened(false)}
      >
        <div className={`w-full min-h-0 flex flex-col overflow-hidden relative t-primary ${glassClass} rounded-2xl p-4 sm:p-5 max-h-[min(82dvh,calc(100dvh-2rem))] shadow-enhanced-xl border border-line-subtle/60`}>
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

