import { parseTags, normalizeTagString, formatTags } from '../utils/tags';
import { errorToMessage } from '../utils/error';
import i18n from 'i18next';
import _ from 'lodash';
import { monaco, setMonacoInstance, type MonacoEditor } from '../utils/monaco';
// 发布时间用原生 datetime-local，移除 primereact 全量 CSS（writing CSS 大头）
import Editor, { loader as monacoLoader } from '@monaco-editor/react';
import React, {useCallback, useContext, useEffect, useRef, useState, useMemo} from "react";
import {Helmet} from "react-helmet-async";
import {useTranslation} from "react-i18next";

import { ToolbarButton } from '../components/button';
import { useGlobalDialog } from '../components/dialog';
import {Markdown} from "../components/markdown";
import { MacOSLoadingSpinner } from '../components/loading';
import {client, endpoint} from "../main";
import {headersWithAuth} from "../utils/auth";
import { useFeed, usePublishFeed } from "../hooks/useQueries";
import {Cache, useCache} from '../utils/cache';

import {siteName} from "../utils/constants";
import {useColorMode} from "../utils/darkModeUtils";
import { useGlassEffect, GLASS_LAYERS } from "../hooks/useGlassEffect";
import { ProfileContext } from "../state/profile";
import UnauthorizedAccess from "../components/UnauthorizedAccess";

import { HistoryDialog } from "../components/history_dialog";
import { useEditorHistory, HistoryItem } from "../utils/history";
import {DraftDialog} from "../components/draft_dialog";
import {useDraftManager, Draft} from "../utils/draft";
import type { Feed } from '../types/api';  // 根据实际路径调整

import { FileSelectorDialog } from '../components/file_manager/FileSelectorDialog';
import type { FileItem } from '../types/api';
import { generateVideoThumbnail, isVideoFile } from '../utils/videoThumbnail';
import { generateImageThumbnail, isImageFile, measureImageSize } from '../utils/imageThumbnail';
import { uploadThumbnailBlob } from '../utils/fileUpload';
import { PageContainer } from '../components/container';
import { AiWritingDrawer, type AiWritingAction, type AiWritingRequest } from '../components/ai-writing';
import { AiImageModal } from '../components/ai-image';
import { aiEntryVisible, refreshAiStatus, useAiStatus } from '../hooks/useAiStatus';
import { makeUploadToken, uploadPlaceholder, findUploadPlaceholder, processUploadQueue, SaveTracker, shouldWarnBeforeUnload, planFeedHydration, replaceUploadPlaceholder, removeUploadPlaceholder, type FeedField } from '../utils/writingEditor';
import { isPlausibleUploadUrl } from '../utils/uploadResult';
import { TOKENS } from '../lib/tokens';

// 处理process.env问题
declare const process: {
  env: {
    NAME?: string;
    AVATAR?: string;
    [key: string]: string | undefined;
  }
};

// 全局变量，使用明确的类型断言
const NAME = (process.env.NAME || '博客') as string;
const AVATAR = (process.env.AVATAR || '') as string;



// 添加自定义滚动条样式
const scrollbarStyles = `
  /* 自定义滚动条样式 */
  .custom-scrollbar::-webkit-scrollbar {
    width: 8px;
    height: 8px;
  }
  
  .custom-scrollbar::-webkit-scrollbar-track {
    background: transparent;
  }
  
  .custom-scrollbar::-webkit-scrollbar-thumb {
    background-color: rgba(155, 155, 155, 0.5);
    border-radius: 20px;
    border: none;
  }
  
  .custom-scrollbar::-webkit-scrollbar-thumb:hover {
    background-color: rgba(155, 155, 155, 0.7);
  }
  
  /* 暗色模式下的滚动条 */
  .dark .custom-scrollbar::-webkit-scrollbar-thumb {
    background-color: rgba(100, 100, 100, 0.5);
  }
  
  .dark .custom-scrollbar::-webkit-scrollbar-thumb:hover {
    background-color: rgba(100, 100, 100, 0.7);
  }
  
  /* 针对编辑器滚动条的特殊处理 */
  .monaco-editor .scrollbar .slider {
    background-color: rgba(155, 155, 155, 0.5) !important;
    border-radius: 20px !important;
  }

  .dark .monaco-editor .scrollbar .slider {
    background-color: rgba(100, 100, 100, 0.5) !important;
  }

  /* Monaco编辑器透明背景 - 全面覆盖 */
  .monaco-editor {
    background-color: transparent !important;
  }

  .monaco-editor .monaco-editor-background {
    background-color: transparent !important;
  }

  .monaco-editor .editor-widget {
    background-color: transparent !important;
  }

  .monaco-editor .view-overlays {
    background-color: transparent !important;
  }

  .monaco-editor .margin {
    background-color: transparent !important;
  }

  .monaco-editor .monaco-scrollable-element {
    background-color: transparent !important;
  }

  .monaco-editor .view-lines {
    background-color: transparent !important;
  }

  .monaco-editor .view-line {
    background-color: transparent !important;
  }

  .monaco-editor .decorationsOverviewRuler {
    background-color: transparent !important;
  }

  /* 移除可能影响光标显示的CSS规则 */
  /* .monaco-editor .monaco-mouse-cursor-text {
    background-color: transparent !important;
  } */

  /* 确保光标在所有情况下都可见 */
  .monaco-editor .cursor {
    opacity: 1 !important;
    visibility: visible !important;
  }

  .monaco-editor .cursors-layer .cursor {
    opacity: 1 !important;
    visibility: visible !important;
  }

  /* 浅色模式下的蓝色光标 */
  .monaco-editor[data-theme="transparent-light"] .cursor {
    background-color: ${TOKENS.brand} !important;
    border-color: ${TOKENS.brand} !important;
  }

  /* 深色模式下的蓝色光标 */
  .monaco-editor[data-theme="transparent-dark"] .cursor {
    background-color: ${TOKENS.brand} !important;
    border-color: ${TOKENS.brand} !important;
  }



  .monaco-editor .current-line {
    background-color: transparent !important;
  }

  .monaco-editor .selected-text {
    background-color: rgba(0, 111, 206, 0.2) !important;
  }

  /* Monaco编辑器Minimap强制透明 - 最高优先级 */
  .monaco-editor .minimap,
  .monaco-editor .minimap-background,
  .monaco-editor .minimap > div,
  .monaco-editor .minimap canvas {
    background: transparent !important;
    background-color: transparent !important;
    background-image: none !important;
    opacity: 1 !important; /* 保持内容清晰 */
  }

  /* 强制覆盖所有可能的Minimap背景样式 */
  .monaco-editor .minimap * {
    background: transparent !important;
    background-color: transparent !important;
  }

  .monaco-editor .minimap .minimap-slider {
    background-color: rgba(0, 111, 206, 0.1) !important; /* 滑块稍微可见 */
  }

  .monaco-editor .minimap .minimap-slider:hover {
    background-color: rgba(0, 111, 206, 0.2) !important; /* 悬停时更明显 */
  }

  .monaco-editor .minimap-shadow-visible {
    background-color: transparent !important;
  }

  .monaco-editor .minimap-shadow-hidden {
    background-color: transparent !important;
  }

  /* Minimap内容保持清晰可见 */
  .monaco-editor .minimap-decorations-layer {
    opacity: 1 !important; /* 文字内容完全清晰 */
  }

  /* Minimap文字内容清晰显示 */
  .monaco-editor .minimap .minimap-char {
    opacity: 1 !important;
  }

  /* 移除所有可能的边框和焦点样式 */
  .monaco-editor {
    border: none !important;
    outline: none !important;
    box-shadow: none !important;
  }

  .monaco-editor:focus,
  .monaco-editor:focus-within {
    border: none !important;
    outline: none !important;
    box-shadow: none !important;
  }

  .monaco-editor .monaco-editor-background {
    border: none !important;
    outline: none !important;
  }

  .monaco-editor .view-overlays {
    border: none !important;
  }

  .monaco-editor .inputarea {
    border: none !important;
    outline: none !important;
  }

  /* 保持编辑器容器的阴影，只移除边框 */
  .editor-container {
    border: none !important;
    outline: none !important;
  }

  /* 焦点时保持阴影效果，只移除边框 */
  .editor-container:focus,
  .editor-container:focus-within {
    border: none !important;
    outline: none !important;
  }
  
  /* 动画效果 */
  @keyframes slideUp {
    from {
      transform: translateY(100%);
      opacity: 0;
    }
    to {
      transform: translateY(0);
      opacity: 1;
    }
  }
  
  .animate-slide-up {
    animation: slideUp 0.3s ease-out forwards;
  }
  
  /* 针对不同屏幕尺寸的编辑器容器高度调整 */
  @media (max-width: 1024px) {
    /* 移动端和平板端布局调整 */
    .writing-layout {
      flex-direction: column !important;
      gap: 1rem !important;
    }

    .writing-main-area {
      width: 100% !important;
      flex: none !important;
    }

    .writing-sidebar {
      width: 100% !important;
      flex-shrink: 1 !important;
    }
  }

  @media (max-width: 640px) {
    .editor-container {
      height: calc(100dvh - 144px) !important; /* 顶栏64+底部操作栏约64+间距，正文尽量占满首屏 */
    }

    /* 移动端功能面板优化 */
    .mobile-function-panel {
      position: relative !important;
      height: auto !important;
      min-height: 300px !important;
      max-height: none !important;
    }

    /* 移动端工具按钮优化 */
    .mobile-tool-grid {
      grid-template-columns: repeat(3, 1fr) !important; /* 3列布局更适合移动端 */
      gap: 0.75rem !important;
    }

    .mobile-tool-button {
      min-height: 44px !important; /* 符合移动端触控标准 */
      padding: 0.75rem !important;
      font-size: 0.75rem !important;
    }

    /* 移动端发布设置优化 */
    .mobile-publish-settings {
      padding: 1rem !important;
      gap: 1rem !important;
    }

    .mobile-publish-input {
      min-height: 44px !important;
      padding: 0.75rem !important;
      font-size: 1rem !important;
    }

    .mobile-publish-button {
      min-height: 48px !important;
      padding: 0.75rem 1rem !important;
      font-size: 1rem !important;
    }

    /* 移动端顶部工具栏优化 - 超紧凑设计，完全遵循PageContainer间距 */
    .mobile-top-toolbar {
      padding-top: 0.5rem !important;
      padding-bottom: 0.5rem !important;
      padding-left: 0 !important; /* 让PageContainer控制间距 */
      padding-right: 0 !important; /* 让PageContainer控制间距 */
      gap: 0.25rem !important;
    }

    /* 移动端写作页面内容区域宽度限制 - 遵循PageContainer标准 */
    .writing-content-wrapper {
      width: 100% !important;
    }

    /* 移动端编辑器卡片宽度统一 */
    .mobile-editor-card {
      width: 100% !important;
      margin: 0 !important;
    }
  }

  /* 桌面端左右面板高度对齐 */
  @media (min-width: 1024px) {
    .writing-layout {
      align-items: stretch !important; /* 确保子元素高度一致 */
    }

    .writing-main-area,
    .writing-sidebar {
      min-height: min(600px, calc(100dvh - 96px)) !important;
    }

    /* 编辑器与功能面板同高：顶栏64+上下间距32，容器贴近页脚分隔线不留大空白 */
    .editor-container {
      height: calc(100dvh - 96px) !important;
      max-height: none !important;
    }

    .mobile-function-panel {
      height: calc(100dvh - 96px) !important;
      max-height: none !important;
    }

    .mobile-preview-buttons {
      gap: 0.125rem !important;
    }

    .mobile-preview-button {
      min-height: 32px !important;
      padding: 0.375rem 0.5rem !important;
      font-size: 0.6875rem !important;
      touch-action: manipulation;
      border-radius: 0.375rem !important;
    }

    .mobile-stats-info {
      gap: 0.25rem !important;
    }

    .mobile-stats-compact {
      display: flex !important;
      align-items: center !important;
      gap: 0.5rem !important;
      font-size: 0.625rem !important;
    }

    .mobile-focus-button {
      min-height: 32px !important;
      padding: 0.375rem 0.5rem !important;
      font-size: 0.6875rem !important;
      border-radius: 0.375rem !important;
    }

    /* 移动端工具栏隐藏优化 */
    .focus-mode-hidden {
      display: none !important;
      visibility: hidden !important;
      opacity: 0 !important;
      height: 0 !important;
      padding: 0 !important;
      margin: 0 !important;
      overflow: hidden !important;
      transition: all 0.3s ease !important;
    }
  }

  @media (min-width: 641px) and (max-width: 768px) {
    .editor-container {
      height: calc(100dvh - 112px) !important; /* 与右侧面板统一高度 */
    }

    .mobile-function-panel {
      height: calc(100dvh - 112px) !important; /* 与左侧编辑器统一高度 */
    }

    /* 专注模式工具栏隐藏 */
    .focus-mode-hidden {
      display: none !important;
      visibility: hidden !important;
      opacity: 0 !important;
      height: 0 !important;
      padding: 0 !important;
      margin: 0 !important;
      overflow: hidden !important;
      transition: all 0.3s ease !important;
    }
  }

  @media (min-width: 769px) and (max-width: 1024px) {
    .editor-container {
      height: calc(100dvh - 112px) !important; /* 与右侧面板统一高度 */
    }

    .mobile-function-panel {
      height: calc(100dvh - 112px) !important; /* 与左侧编辑器统一高度 */
    }

    /* 专注模式工具栏隐藏 */
    .focus-mode-hidden {
      display: none !important;
      visibility: hidden !important;
      opacity: 0 !important;
      height: 0 !important;
      padding: 0 !important;
      margin: 0 !important;
      overflow: hidden !important;
      transition: all 0.3s ease !important;
    }
  }

  @media (min-width: 1025px) {
    .editor-container {
      height: calc(100dvh - 96px) !important; /* 与右侧面板统一高度 */
    }

    .mobile-function-panel {
      height: calc(100dvh - 96px) !important; /* 与左侧编辑器统一高度 */
    }

    /* 专注模式工具栏隐藏 */
    .focus-mode-hidden {
      display: none !important;
      visibility: hidden !important;
      opacity: 0 !important;
      height: 0 !important;
      padding: 0 !important;
      margin: 0 !important;
      overflow: hidden !important;
      transition: all 0.3s ease !important;
    }
  }
`;

// 专注模式全局样式
const focusStyles = `
  /* 专注模式工具栏隐藏 - 全局样式，适用于所有屏幕尺寸 */
  .focus-mode-hidden {
    display: none !important;
    visibility: hidden !important;
    opacity: 0 !important;
    height: 0 !important;
    padding: 0 !important;
    margin: 0 !important;
    overflow: hidden !important;
    transition: all 0.3s ease !important;
  }
`;

// 扩展Feed类型以包含我们需要的属性
interface ExtendedFeed extends Feed {
  alias?: string;
  listed?: number;
  draft?: number;
}

// 优化的文章信息编辑器 - 移到组件外部避免重新创建
function ArticleInfoEditor({ title, setTitle, summary, setSummary, content, onAiSummary, cover, onCoverChange }: {
  title: string;
  setTitle: (title: string) => void;
  summary: string;
  setSummary: (summary: string) => void;
  content: string;
  onAiSummary: (summary: string) => void;
  cover: string;
  onCoverChange: (cover: string, source: string) => void;
}): JSX.Element {
  const [aiImageOpen, setAiImageOpen] = useState(false);
  const { t } = useTranslation();
  // AI 入口随开关隐藏（体感批）：封面生图/摘要生成分别按分功能开关
  const aiStatus = useAiStatus(true);
  const showAiImage = aiEntryVisible(aiStatus, 'image');
  const showAiSummary = aiEntryVisible(aiStatus, 'summary');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  // AI 摘要预览（小修批）：生成结果先进预览区，主人点「采用」才填入摘要框；
  // 空结果报错且绝不清空已有（人工）摘要，放弃则原摘要原样保留。
  const [aiPreview, setAiPreview] = useState<string | null>(null);
  const generateAiSummary = useCallback(async () => {
    if (!content.trim() || aiBusy) return;
    setAiBusy(true); setAiError('');
    try {
      const resp = await fetch(`${endpoint}/ai/summary/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headersWithAuth() },
        body: JSON.stringify({ title, content }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
      const generated = typeof data.summary === 'string' ? data.summary.trim() : '';
      if (!generated) throw new Error(t('ai.summary_empty', { defaultValue: 'AI 摘要为空，已保留原摘要' }));
      setAiPreview(generated);
      refreshAiStatus();
    } catch (e) {
      setAiError(e instanceof Error ? e.message : String(e));
    } finally { setAiBusy(false); }
  }, [content, title, aiBusy, t]);
  const handleTitleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setTitle(e.target.value);
  }, [setTitle]);
  const handleSummaryChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    setSummary(e.target.value);
  }, [setSummary]);

  return (
    <div className="w-full">
      {/* 标题区域 - 减小高度和内边距 */}
      <div className="relative border border-line-subtle rounded-lg px-2 py-0.5">
        <input
          type="text"
          value={title}
          onChange={handleTitleChange}
          placeholder={t('writing.title_placeholder')}
          className="w-full min-h-touch text-lg font-bold bg-transparent border-none outline-none placeholder:text-ink-disabled text-ink focus:ring-0 py-1"
        />
      </div>
      {/* 封面区（第3期 AI 生图）：显式封面保存后不被正文首图覆盖，清除则回到首图 */}
      <div className="flex flex-col sm:flex-row gap-1.5 mt-1.5">
      <div className="relative border border-line-subtle rounded-lg px-2 py-1 flex items-center gap-2 sm:w-[42%] shrink-0 min-w-0">
        {cover
          ? <img src={cover} alt="" className="w-16 h-10 object-cover rounded-md border border-line-subtle shrink-0" />
          : <span className="w-16 h-10 rounded-md border border-dashed border-line-subtle inline-flex items-center justify-center text-ink-disabled shrink-0"><i className="ri-image-line" aria-hidden="true"></i></span>}
        <span className="text-xs text-ink-3 min-w-0 truncate">{cover || t('ai.cover_auto', { defaultValue: '封面：自动取正文首图' })}</span>
        {showAiImage && (
        <button type="button" onClick={() => setAiImageOpen(true)}
          className="ml-auto min-h-touch px-2 rounded-md text-xs font-medium text-brand-text inline-flex items-center gap-1 shrink-0">
          <i className="ri-sparkling-line" aria-hidden="true"></i>
          {t('ai.image_cover', { defaultValue: 'AI 生成封面' })}
        </button>
        )}
        {cover && (
          <button type="button" onClick={() => onCoverChange('', 'excerpt')}
            className="min-h-touch px-2 rounded-md text-xs text-ink-3 shrink-0">
            {t('ai.cover_clear', { defaultValue: '清除' })}
          </button>
        )}
        <AiImageModal open={aiImageOpen} initialPrompt={title} parentPath="/ai-images"
          onClose={() => setAiImageOpen(false)}
          onSaved={(file) => onCoverChange(file.url, 'ai')} />
      </div>
      {/* 摘要编辑入口：summary 一直参与发布/草稿，但此前无任何输入框，
          只能被服务器值填充、无法修改（P1 摘要无入口） */}
      <div className="relative border border-line-subtle rounded-lg px-2 py-1 flex-1 min-w-0">
        <label className="flex items-center gap-1.5 text-xs text-ink-3" htmlFor="writing-summary">
          <i className="ri-file-text-line" aria-hidden="true"></i>
          {t('summary', { defaultValue: '摘要' })}
          <span className="ml-auto tabular-nums">{summary.length}</span>
          {showAiSummary && (
          <button type="button" onClick={generateAiSummary} disabled={aiBusy || !content.trim()}
            className="min-h-touch px-2 rounded-md text-xs font-medium text-brand-text disabled:opacity-50 inline-flex items-center gap-1">
            <i className="ri-sparkling-line" aria-hidden="true"></i>
            {aiBusy ? t('ai.generating', { defaultValue: '生成中…' }) : t('ai.generate_summary', { defaultValue: 'AI 生成' })}
          </button>
          )}
        </label>
        {aiError && <p className="text-xs text-error py-0.5" role="alert">{aiError}</p>}
        <textarea
          id="writing-summary"
          value={summary}
          onChange={handleSummaryChange}
          rows={1}
          placeholder={t('writing.summary_placeholder', { defaultValue: '文章摘要（留空则自动截取正文）' })}
          className="w-full text-sm bg-transparent border-none outline-none resize-y placeholder:text-ink-disabled text-ink focus:ring-0 py-0.5"
        />
        {aiPreview !== null && (
          <div className="border-t border-line-subtle mt-1 pt-1.5" role="group"
            aria-label={t('ai.summary_preview', { defaultValue: 'AI 摘要预览' })}>
            <p className="text-xs text-ink-3">
              {t('ai.summary_preview_hint', { defaultValue: 'AI 摘要预览（采用才替换当前摘要）' })}
            </p>
            <textarea value={aiPreview} rows={2}
              onChange={(e) => setAiPreview(e.target.value)}
              aria-label={t('ai.summary_preview', { defaultValue: 'AI 摘要预览' })}
              className="w-full text-sm bg-surface-secondary/60 rounded-md px-2 py-1 border border-line-subtle outline-none resize-y text-ink focus:border-brand mt-1" />
            <div className="flex gap-2 justify-end mt-1">
              <button type="button" onClick={() => setAiPreview(null)}
                className="min-h-touch px-3 rounded-md text-xs border border-line-subtle text-ink-2">
                {t('ai.writing_discard', { defaultValue: '放弃' })}
              </button>
              <button type="button" disabled={!aiPreview.trim()}
                onClick={() => { onAiSummary(aiPreview.trim()); setAiPreview(null); }}
                className="min-h-touch px-3 rounded-md text-xs font-medium bg-brand text-white disabled:opacity-50">
                {t('ai.summary_apply', { defaultValue: '采用此摘要' })}
              </button>
            </div>
          </div>
        )}
      </div>
      </div>
    </div>
  );
}



// 优化的标签管理组件 - 移到组件外部
function TagManager({ tags, setTags }: {
  tags: string;
  setTags: (tags: string) => void;
}): JSX.Element {
  const { t } = useTranslation();
  const [tagInput, setTagInput] = useState('');
  const [showTagInput, setShowTagInput] = useState(false);

  // 解析标签字符串为数组
  const tagArray = useMemo(() => parseTags(tags), [tags]);

  // 标签颜色走语义 token（原 10 色彩虹硬编码与设计系统脱节）：
  // brand/success/warning/info/error 填充配白字均为 AA，按标签 hash 分配
  const tagColors = useMemo(() => [
    'bg-brand text-white border-brand',
    'bg-success text-white border-success',
    'bg-warning text-white border-warning',
    'bg-info text-white border-info',
    'bg-error text-white border-error',
  ], []);

  // 根据标签内容生成颜色索引
  const getTagColor = useCallback((tag: string) => {
    const hash = tag.split('').reduce((a, b) => {
      a = ((a << 5) - a) + b.charCodeAt(0);
      return a & a;
    }, 0);
    return tagColors[Math.abs(hash) % tagColors.length];
  }, [tagColors]);

  // 添加标签
  const addTag = useCallback(() => {
    // 输入框可一次输入多个标签：逗号分隔为主，兼容旧 # 格式
    const incoming = parseTags(tagInput);
    if (incoming.length > 0) {
      const newTags = [...tagArray, ...incoming.filter(tag => !tagArray.includes(tag))];
      setTags(newTags.join(', '));
      setTagInput('');
      setShowTagInput(false);
    }
  }, [tagInput, tagArray, setTags]);

  // 删除标签
  const removeTag = useCallback((tagToRemove: string) => {
    const newTags = tagArray.filter(tag => tag !== tagToRemove);
    setTags(newTags.join(', '));
  }, [tagArray, setTags]);

  return (
    <div className="flex items-center flex-wrap gap-2 flex-1 py-2">
      {tagArray.map((tag, index) => (
        <span
          key={index}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium shadow-sm hover:shadow-md transition-all duration-200 max-w-full break-words ${getTagColor(tag)}`}
        >
          <i className="ri-price-tag-3-line text-xs opacity-80"></i>
          {tag}
          <button
            onClick={() => removeTag(tag)}
            className="relative ml-1 hover:bg-white/20 rounded-full p-0.5 transition-colors after:absolute after:-inset-3 after:content-['']"
          >
            <i className="ri-close-line text-xs"></i>
          </button>
        </span>
      ))}

      {/* 添加标签按钮或输入框 */}
      {showTagInput ? (
        <div className="flex items-center gap-2 min-h-touch w-full min-w-0 sm:w-auto">
          <input
            type="text"
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) addTag(); }}
            onBlur={() => {
              if (!tagInput.trim()) {
                setShowTagInput(false);
              }
            }}
            placeholder={t('writing.tag_name_placeholder')}
            className="px-3 py-2 text-xs border border-line rounded-lg bg-surface/80 text-ink placeholder:text-ink-disabled focus:ring-2 focus:ring-brand/30 focus:border-brand flex-1 min-w-0 sm:w-28 sm:flex-none backdrop-blur-sm shadow-sm min-h-touch"
            autoFocus
          />
          <button
            onClick={addTag}
            className="min-w-touch min-h-touch flex items-center justify-center text-brand-text hover:text-brand-text-hover text-sm hover:bg-brand/10 rounded-full transition-colors"
          >
            <i className="ri-check-line"></i>
          </button>
          <button
            onClick={() => {
              setShowTagInput(false);
              setTagInput('');
            }}
            className="min-w-touch min-h-touch flex items-center justify-center text-ink-3 hover:text-ink text-sm hover:bg-brand/10 rounded-full transition-colors"
          >
            <i className="ri-close-line"></i>
          </button>
        </div>
      ) : (
        <button
          onClick={() => setShowTagInput(true)}
          className="inline-flex items-center px-3 py-2 rounded-lg text-xs border border-dashed border-line text-brand-text hover:border-brand hover:bg-brand/5 transition-all shadow-sm min-h-touch font-medium hover:shadow-md"
        >
          <i className="ri-add-line mr-1.5 text-xs"></i>
          {t('writing.add_tag')}
        </button>
      )}
    </div>
  );
}

// 改进的Markdown工具栏组件 - 支持多行处理和更多工具
function MarkdownToolbar({
  editor, onAiAction
}: {
  editor?: MonacoEditor;
  onAiAction?: (action: AiWritingAction) => void;
}) {
  const { t } = useTranslation();
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);

  // 溢出菜单：点击外部 / Esc 关闭
  useEffect(() => {
    if (!overflowOpen && !aiMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(e.target as Node)) {
        setOverflowOpen(false);
        setAiMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setOverflowOpen(false); setAiMenuOpen(false); }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [overflowOpen, aiMenuOpen]);

  // 逐行包裹格式化（用于加粗、斜体、删除线等）
  const wrapEachLine = useCallback((before: string, after: string, defaultText: string = '') => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    const model = editor.getModel();
    if (!model) return;

    const startLine = selection.startLineNumber;
    const endLine = selection.endLineNumber;

    // 性能限制：最多处理500行
    const maxLines = 500;
    const actualEndLine = Math.min(endLine, startLine + maxLines - 1);
    if (endLine > actualEndLine) {
      const totalLines = endLine - startLine + 1;
      console.warn(t('toolbar.multiline.warning', { count: totalLines, limit: maxLines }));
    }

    // 如果是单行选择，使用原有的简单逻辑
    if (startLine === endLine) {
      const selectedText = model.getValueInRange(selection) || defaultText;
      editor.executeEdits('', [{
        range: selection,
        text: before + selectedText + after
      }]);
      return;
    }

    // 多行处理：逐行包裹
    const edits = [];
    for (let i = startLine; i <= actualEndLine; i++) {
      const lineContent = model.getLineContent(i);
      const trimmedContent = lineContent.trim();

      // 处理所有行，包括空行
      const textToWrap = trimmedContent || (i === startLine ? defaultText : '');
      const newContent = before + textToWrap + after;

      edits.push({
        range: new monaco.Range(i, 1, i, lineContent.length + 1),
        text: newContent
      });
    }

    if (edits.length > 0) {
      editor.executeEdits('', edits);
    }
  }, [editor, t]);

  // 逐行前缀格式化（用于标题等）
  const prefixEachLine = useCallback((prefix: string, defaultText: string = '') => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    const model = editor.getModel();
    if (!model) return;

    const startLine = selection.startLineNumber;
    const endLine = selection.endLineNumber;

    // 性能限制：最多处理500行
    const maxLines = 500;
    const actualEndLine = Math.min(endLine, startLine + maxLines - 1);
    if (endLine > actualEndLine) {
      const totalLines = endLine - startLine + 1;
      console.warn(t('toolbar.multiline.warning', { count: totalLines, limit: maxLines }));
    }

    // 如果是单行且没有选中文本，直接插入前缀
    const isEmptySelection = selection.startLineNumber === selection.endLineNumber &&
                            selection.startColumn === selection.endColumn;
    if (startLine === endLine && isEmptySelection) {
      editor.executeEdits('', [{
        range: selection,
        text: prefix + defaultText
      }]);
      return;
    }

    // 多行处理：逐行添加前缀
    const edits = [];
    for (let i = startLine; i <= actualEndLine; i++) {
      edits.push({
        range: new monaco.Range(i, 1, i, 1),
        text: prefix
      });
    }

    if (edits.length > 0) {
      editor.executeEdits('', edits);
    }
  }, [editor, t]);

  // 基础文本插入函数（保留用于不需要多行处理的工具）
  const insertText = useCallback((before: string, after: string = '', defaultText: string = '') => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;
    const selectedText = editor.getModel()?.getValueInRange(selection) || defaultText;
    editor.executeEdits('', [{
      range: selection,
      text: before + selectedText + after
    }]);
  }, [editor]);

  // 多行列表处理函数
  const insertMultiLineList = useCallback((listType: 'ordered' | 'unordered') => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    const model = editor.getModel();
    if (!model) return;

    const startLine = selection.startLineNumber;
    const endLine = selection.endLineNumber;

    // 如果是单行且没有选中文本，直接插入列表标记
    const isEmptySelection = selection.startLineNumber === selection.endLineNumber &&
                            selection.startColumn === selection.endColumn;
    if (startLine === endLine && isEmptySelection) {
      const prefix = listType === 'ordered' ? '1. ' : '- ';
      insertText(prefix);
      return;
    }

    // 多行处理
    const edits = [];
    for (let i = startLine; i <= endLine; i++) {
      const lineContent = model.getLineContent(i);
      const trimmedContent = lineContent.trim();

      // 跳过空行
      if (trimmedContent === '') continue;

      const prefix = listType === 'ordered' ? `${i - startLine + 1}. ` : '- ';

      // 检查是否已经是列表项
      const isAlreadyList = /^(\s*)([-+*]|\d+\.)\s/.test(lineContent);

      if (isAlreadyList) {
        // 如果已经是列表，替换列表标记
        const newContent = lineContent.replace(/^(\s*)([-+*]|\d+\.)\s/, `$1${prefix}`);
        edits.push({
          range: new monaco.Range(i, 1, i, lineContent.length + 1),
          text: newContent
        });
      } else {
        // 如果不是列表，在行首添加列表标记
        edits.push({
          range: new monaco.Range(i, 1, i, 1),
          text: prefix
        });
      }
    }

    if (edits.length > 0) {
      editor.executeEdits('', edits);
    }
  }, [editor]);

  // 多行引用处理函数
  const insertMultiLineQuote = useCallback(() => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    const model = editor.getModel();
    if (!model) return;

    const startLine = selection.startLineNumber;
    const endLine = selection.endLineNumber;

    // 如果是单行且没有选中文本，直接插入引用标记
    const isEmptySelection = selection.startLineNumber === selection.endLineNumber &&
                            selection.startColumn === selection.endColumn;
    if (startLine === endLine && isEmptySelection) {
      insertText('> ');
      return;
    }

    // 多行处理
    const edits = [];
    for (let i = startLine; i <= endLine; i++) {
      const lineContent = model.getLineContent(i);

      // 检查是否已经是引用
      const isAlreadyQuote = /^(\s*)>\s/.test(lineContent);

      if (isAlreadyQuote) {
        // 如果已经是引用，移除引用标记
        const newContent = lineContent.replace(/^(\s*)>\s/, '$1');
        edits.push({
          range: new monaco.Range(i, 1, i, lineContent.length + 1),
          text: newContent
        });
      } else {
        // 如果不是引用，在行首添加引用标记
        edits.push({
          range: new monaco.Range(i, 1, i, 1),
          text: '> '
        });
      }
    }

    if (edits.length > 0) {
      editor.executeEdits('', edits);
    }
  }, [editor]);

  // 插入当前时间
  const insertCurrentTime = useCallback(() => {
    const now = new Date();
    const timeString = now.toLocaleString(i18n.language, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
    insertText(timeString);
  }, [insertText]);

  // 撤销操作
  const handleUndo = useCallback(() => {
    if (!editor) return;
    editor.trigger(undefined, 'undo', undefined);
  }, [editor]);

  // 重做操作
  const handleRedo = useCallback(() => {
    if (!editor) return;
    editor.trigger(undefined, 'redo', undefined);
  }, [editor]);

  // 清除格式功能
  const clearFormatting = useCallback(() => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    const model = editor.getModel();
    if (!model) return;

    const selectedText = model.getValueInRange(selection);
    if (!selectedText) return;

    // 清除所有Markdown格式的正则表达式
    let cleanText = selectedText
      // 清除加粗 **text** 或 __text__
      .replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/__(.*?)__/g, '$1')
      // 清除斜体 *text* 或 _text_
      .replace(/\*(.*?)\*/g, '$1')
      .replace(/_(.*?)_/g, '$1')
      // 清除删除线 ~~text~~
      .replace(/~~(.*?)~~/g, '$1')
      // 清除高亮 ==text==
      .replace(/==(.*?)==/g, '$1')
      // 清除内联代码 `text`
      .replace(/`(.*?)`/g, '$1')
      // 清除下划线 <u>text</u>
      .replace(/<u>(.*?)<\/u>/g, '$1')
      // 清除标题标记 # ## ### 等
      .replace(/^#{1,6}\s+/gm, '')
      // 清除列表标记 - * + 1. 等
      .replace(/^[\s]*[-*+]\s+/gm, '')
      .replace(/^[\s]*\d+\.\s+/gm, '')
      // 清除任务列表 - [ ] - [x]
      .replace(/^[\s]*-\s+\[[ x]\]\s+/gm, '')
      // 清除引用标记 >
      .replace(/^>\s*/gm, '')
      // 清除链接 [text](url)
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      // 清除图片 ![alt](url)
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
      // 清除HTML标签
      .replace(/<[^>]+>/g, '')
      // 清除表情符号前缀
      .replace(/^[⭐💡🔥📌]\s+/gm, '')
      // 清除HTML注释
      .replace(/<!--.*?-->/g, '')
      // 清除键盘标记 <kbd>text</kbd>
      .replace(/<kbd>(.*?)<\/kbd>/g, '$1');

    // 执行替换
    editor.executeEdits('clear-formatting', [{
      range: selection,
      text: cleanText
    }]);
  }, [editor]);



  // 智能链接插入
  const insertSmartLink = useCallback(() => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    const selectedText = editor.getModel()?.getValueInRange(selection) || '';

    // 如果选中的文本看起来像URL，将其作为链接地址
    const urlRegex = /^https?:\/\/.+/;
    if (urlRegex.test(selectedText.trim())) {
      editor.executeEdits('', [{
        range: selection,
        text: `[链接文本](${selectedText.trim()})`
      }]);
    } else {
      // 否则将选中文本作为链接文本
      const linkText = selectedText || '链接文本';
      editor.executeEdits('', [{
        range: selection,
        text: `[${linkText}](url)`
      }]);
    }
  }, [editor]);

  // 智能图片插入
  const insertSmartImage = useCallback(() => {
    if (!editor) return;
    const selection = editor.getSelection();
    if (!selection) return;

    const selectedText = editor.getModel()?.getValueInRange(selection) || '';

    // 如果选中的文本看起来像图片URL，将其作为图片地址
    const imageUrlRegex = /^https?:\/\/.+\.(jpg|jpeg|png|gif|webp|svg)$/i;
    if (imageUrlRegex.test(selectedText.trim())) {
      editor.executeEdits('', [{
        range: selection,
        text: `![图片描述](${selectedText.trim()})`
      }]);
    } else {
      // 否则将选中文本作为图片描述
      const altText = selectedText || '图片描述';
      editor.executeEdits('', [{
        range: selection,
        text: `![${altText}](图片链接)`
      }]);
    }
  }, [editor]);

  // 工具栏收敛（P1：44 个按钮平铺换行占满窄屏）：常用项常显，
  // 其余按组收进「更多」溢出菜单，功能一个不少。
  type ToolbarAction = { icon: string; title: string; onClick: () => void; group: string; primary?: boolean };
  const actions: ToolbarAction[] = [
    { icon: 'ri-arrow-go-back-line', title: t('toolbar.undo.title'), onClick: handleUndo, group: 'edit', primary: true },
    { icon: 'ri-arrow-go-forward-line', title: t('toolbar.redo.title'), onClick: handleRedo, group: 'edit', primary: true },
    { icon: 'ri-format-clear', title: t('toolbar.clearFormat.title'), onClick: clearFormatting, group: 'edit' },
    { icon: 'ri-bold', title: t('toolbar.bold.title'), onClick: () => wrapEachLine('**', '**', t('toolbar.bold.defaultText')), group: 'format', primary: true },
    { icon: 'ri-italic', title: t('toolbar.italic.title'), onClick: () => wrapEachLine('*', '*', t('toolbar.italic.defaultText')), group: 'format', primary: true },
    { icon: 'ri-strikethrough', title: t('toolbar.strikethrough.title'), onClick: () => wrapEachLine('~~', '~~', t('toolbar.strikethrough.defaultText')), group: 'format', primary: true },
    { icon: 'ri-mark-pen-line', title: t('toolbar.highlight.title'), onClick: () => wrapEachLine('==', '==', t('toolbar.highlight.defaultText')), group: 'format' },
    { icon: 'ri-underline', title: t('toolbar.underline.title'), onClick: () => wrapEachLine('<u>', '</u>', t('toolbar.underline.defaultText')), group: 'format' },
    { icon: 'ri-h-1', title: t('toolbar.heading.h1.title'), onClick: () => prefixEachLine('# ', t('toolbar.heading.h1.defaultText')), group: 'heading', primary: true },
    { icon: 'ri-h-2', title: t('toolbar.heading.h2.title'), onClick: () => prefixEachLine('## ', t('toolbar.heading.h2.defaultText')), group: 'heading', primary: true },
    { icon: 'ri-h-3', title: t('toolbar.heading.h3.title'), onClick: () => prefixEachLine('### ', t('toolbar.heading.h3.defaultText')), group: 'heading' },
    { icon: 'ri-list-unordered', title: '无序列表 (支持多行)', onClick: () => insertMultiLineList('unordered'), group: 'list', primary: true },
    { icon: 'ri-list-ordered', title: '有序列表 (支持多行)', onClick: () => insertMultiLineList('ordered'), group: 'list', primary: true },
    { icon: 'ri-list-check-2', title: t('toolbar.list.task.title'), onClick: () => prefixEachLine('- [ ] ', t('toolbar.list.task.defaultText')), group: 'list' },
    { icon: 'ri-checkbox-line', title: t('toolbar.list.completed.title'), onClick: () => prefixEachLine('- [x] ', t('toolbar.list.completed.defaultText')), group: 'list' },
    { icon: 'ri-double-quotes-l', title: '引用 (支持多行)', onClick: insertMultiLineQuote, group: 'list', primary: true },
    { icon: 'ri-link', title: '智能插入链接 (自动识别URL)', onClick: insertSmartLink, group: 'insert', primary: true },
    { icon: 'ri-image-line', title: '智能插入图片 (自动识别图片URL)', onClick: insertSmartImage, group: 'insert', primary: true },
    { icon: 'ri-video-line', title: t('toolbar.video.title'), onClick: () => insertText('<video controls>\n  <source src="视频链接" type="video/mp4">\n</video>', '', ''), group: 'insert' },
    { icon: 'ri-music-line', title: t('toolbar.audio.title'), onClick: () => insertText('<audio controls>\n  <source src="音频链接" type="audio/mp3">\n</audio>', '', ''), group: 'insert' },
    { icon: 'ri-code-line', title: t('toolbar.code.inline.title'), onClick: () => wrapEachLine('`', '`', t('toolbar.code.inline.defaultText')), group: 'code', primary: true },
    { icon: 'ri-code-s-slash-line', title: t('toolbar.code.block.title'), onClick: () => insertText('```\n', '\n```', t('toolbar.code.block.defaultText')), group: 'code', primary: true },
    { icon: 'ri-functions', title: t('toolbar.math.title'), onClick: () => insertText('$$\n', '\n$$', 'LaTeX公式'), group: 'code' },
    { icon: 'ri-table-line', title: t('toolbar.table.title'), onClick: () => insertText('| 表头1 | 表头2 | 表头3 |\n| --- | --- | --- |\n| 内容1 | 内容2 | 内容3 |\n'), group: 'structure' },
    { icon: 'ri-separator', title: t('toolbar.separator.title'), onClick: () => insertText('---\n'), group: 'structure' },
    { icon: 'ri-layout-grid-line', title: t('toolbar.details.title'), onClick: () => insertText('<details>\n<summary>点击展开</summary>\n\n隐藏内容\n\n</details>', '', ''), group: 'structure' },
    { icon: 'ri-text-spacing', title: t('toolbar.style.center.title'), onClick: () => wrapEachLine('<center>', '</center>', t('toolbar.style.center.defaultText')), group: 'style' },
    { icon: 'ri-palette-line', title: t('toolbar.style.color.title'), onClick: () => wrapEachLine('<span style="color: red;">', '</span>', t('toolbar.style.color.defaultText')), group: 'style' },
    { icon: 'ri-star-line', title: t('toolbar.mark.star.title'), onClick: () => prefixEachLine('⭐ ', t('toolbar.mark.star.defaultText')), group: 'mark' },
    { icon: 'ri-lightbulb-line', title: t('toolbar.mark.tip.title'), onClick: () => prefixEachLine('💡 ', t('toolbar.mark.tip.defaultText')), group: 'mark' },
    { icon: 'ri-fire-line', title: t('toolbar.mark.hot.title'), onClick: () => prefixEachLine('🔥 ', t('toolbar.mark.hot.defaultText')), group: 'mark' },
    { icon: 'ri-bookmark-line', title: t('toolbar.mark.bookmark.title'), onClick: () => prefixEachLine('📌 ', t('toolbar.mark.bookmark.defaultText')), group: 'mark' },
    { icon: 'ri-information-line', title: t('toolbar.note.title'), onClick: () => insertText('> [!NOTE]\n> ', '', '注意事项'), group: 'callout' },
    { icon: 'ri-alert-line', title: t('toolbar.warning.title'), onClick: () => insertText('> [!WARNING]\n> ', '', '警告信息'), group: 'callout' },
    { icon: 'ri-file-text-line', title: t('toolbar.comment.title'), onClick: () => wrapEachLine('<!-- ', ' -->', t('toolbar.comment.defaultText')), group: 'callout' },
    { icon: 'ri-time-line', title: t('toolbar.time.title'), onClick: insertCurrentTime, group: 'quick' },
    { icon: 'ri-calendar-2-line', title: t('toolbar.date.title'), onClick: () => insertText(new Date().toLocaleDateString(i18n.language)), group: 'quick' },
    { icon: 'ri-user-line', title: t('toolbar.mention.title'), onClick: () => insertText('@', '', '用户名'), group: 'quick' },
    { icon: 'ri-hashtag', title: t('toolbar.hashtag.title'), onClick: () => insertText('#', '', '标签'), group: 'quick' },
    { icon: 'ri-external-link-line', title: t('toolbar.external_link.title'), onClick: () => insertText('[外部链接](https://)', '', ''), group: 'quick' },
    { icon: 'ri-download-line', title: t('toolbar.download.title'), onClick: () => insertText('[下载文件](文件链接)', '', ''), group: 'quick' },
    { icon: 'ri-keyboard-line', title: t('toolbar.keyboard.title'), onClick: () => wrapEachLine('<kbd>', '</kbd>', t('toolbar.keyboard.defaultText')), group: 'quick' },
    { icon: 'ri-text-wrap', title: t('toolbar.linebreak.title'), onClick: () => insertText('<br>', '', ''), group: 'quick' },
  ];
  const groupLabels: Record<string, string> = {
    edit: t('writing.toolbar_group.edit', { defaultValue: '编辑' }),
    format: t('writing.toolbar_group.format', { defaultValue: '格式' }),
    heading: t('writing.toolbar_group.heading', { defaultValue: '标题' }),
    list: t('writing.toolbar_group.list', { defaultValue: '列表' }),
    insert: t('writing.toolbar_group.insert', { defaultValue: '插入' }),
    code: t('writing.toolbar_group.code', { defaultValue: '代码' }),
    structure: t('writing.toolbar_group.structure', { defaultValue: '结构' }),
    style: t('writing.toolbar_group.style', { defaultValue: '样式' }),
    mark: t('writing.toolbar_group.mark', { defaultValue: '标记' }),
    callout: t('writing.toolbar_group.callout', { defaultValue: '提示' }),
    quick: t('writing.toolbar_group.quick', { defaultValue: '快速插入' }),
  };
  const primaryActions = actions.filter((a) => a.primary);
  const overflowGroups = Object.keys(groupLabels)
    .map((group) => ({ group, items: actions.filter((a) => !a.primary && a.group === group) }))
    .filter((g) => g.items.length > 0);

  return (
    <div ref={toolbarRef} className="relative flex items-center space-x-0.5 flex-wrap gap-y-1">
      {primaryActions.map((action) => (
        <span key={action.icon + action.title} className="contents">
          <ToolbarButton icon={action.icon} onClick={action.onClick} title={action.title} variant="ghost" className="[@media(pointer:coarse)]:min-w-touch [@media(pointer:coarse)]:min-h-touch" />
        </span>
      ))}
      {onAiAction && (
        <span className="relative contents">
          <button
            type="button"
            onClick={() => { setAiMenuOpen((v) => !v); setOverflowOpen(false); }}
            aria-haspopup="menu"
            aria-expanded={aiMenuOpen}
            title={t('ai.writing_menu', { defaultValue: 'AI 写作优化' })}
            className="h-8 [@media(pointer:coarse)]:min-h-touch px-2 inline-flex items-center gap-1 rounded-lg text-sm font-medium text-brand-text hover:bg-brand/10 transition-colors"
          >
            <i className="ri-sparkling-line" aria-hidden="true"></i>
            <span>AI</span>
            <i className={`ri-arrow-down-s-line transition-transform ${aiMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true"></i>
          </button>
          {aiMenuOpen && (
            <div role="menu" aria-label={t('ai.writing_menu', { defaultValue: 'AI 写作优化' })}
              className="absolute right-0 top-full z-30 mt-1 w-[min(92vw,260px)] rounded-xl glass-dropdown shadow-enhanced-lg p-1.5">
              {([
                ['polish', 'ri-magic-line', t('ai.writing_polish', { defaultValue: 'AI 润色（选区/全文）' })],
                ['expand', 'ri-expand-up-down-line', t('ai.writing_expand', { defaultValue: 'AI 扩写选区' })],
                ['shorten', 'ri-contract-up-down-line', t('ai.writing_shorten', { defaultValue: 'AI 缩写选区' })],
                ['title', 'ri-heading', t('ai.writing_title', { defaultValue: 'AI 标题建议' })],
                ['tags', 'ri-price-tag-3-line', t('ai.writing_tags', { defaultValue: 'AI 标签建议' })],
              ] as [AiWritingAction, string, string][]).map(([action, icon, label]) => (
                <button key={action} type="button" role="menuitem"
                  onClick={() => { setAiMenuOpen(false); onAiAction(action); }}
                  className="w-full min-h-touch flex items-center gap-2 px-2.5 rounded-lg text-left text-sm text-ink-2 hover:bg-brand/10 hover:text-brand-text transition-colors">
                  <i className={`${icon} shrink-0`} aria-hidden="true"></i>
                  <span className="truncate">{label}</span>
                </button>
              ))}
            </div>
          )}
        </span>
      )}
      <button
        type="button"
        onClick={() => { setOverflowOpen((v) => !v); setAiMenuOpen(false); }}
        aria-haspopup="menu"
        aria-expanded={overflowOpen}
        title={t('writing.toolbar_more', { defaultValue: '更多工具' })}
        className="h-8 [@media(pointer:coarse)]:min-h-touch px-2 inline-flex items-center gap-1 rounded-lg text-sm text-ink-2 hover:bg-brand/10 hover:text-brand-text transition-colors"
      >
        <i className="ri-more-2-line" aria-hidden="true"></i>
        <span className="hidden sm:inline">{t('writing.toolbar_more', { defaultValue: '更多' })}</span>
        <i className={`ri-arrow-down-s-line transition-transform ${overflowOpen ? 'rotate-180' : ''}`} aria-hidden="true"></i>
      </button>
      {overflowOpen && (
        <div
          role="menu"
          aria-label={t('writing.toolbar_more', { defaultValue: '更多工具' })}
          className="absolute left-0 top-full z-30 mt-1 w-[min(92vw,430px)] max-h-[min(60dvh,480px)] overflow-y-auto custom-scrollbar rounded-xl glass-dropdown shadow-enhanced-lg p-2"
        >
          {overflowGroups.map(({ group, items }) => (
            <div key={group} className="mb-1.5 last:mb-0">
              <div className="px-1.5 py-1 text-xs font-medium text-ink-3">{groupLabels[group]}</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1">
                {items.map((action) => (
                  <button
                    key={action.icon + action.title}
                    type="button"
                    role="menuitem"
                    title={action.title}
                    onClick={() => { action.onClick(); setOverflowOpen(false); }}
                    className="min-h-touch flex items-center gap-1.5 px-2 rounded-lg text-left text-sm text-ink-2 hover:bg-brand/10 hover:text-brand-text transition-colors"
                  >
                    <i className={`${action.icon} shrink-0`} aria-hidden="true"></i>
                    <span className="truncate">{action.title}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// 带标记的上传错误：catch 里识别已包装错误，避免重复加前缀（与语言无关）
function uploadError(message: string): Error {
  const e = new Error(message) as Error & { isUploadError?: boolean };
  e.isUploadError = true;
  return e;
}

// 在编辑器当前文档中按 token 定位占位符并替换/移除（replacement=null 为移除）。
// 按 token 找而非文件名/整行：同名文件不串位，用户上传期间的编辑不被整行覆盖；
// 占位符已被用户删掉则尊重删除、不再插入。
function settleUploadPlaceholder(editor: MonacoEditor, token: string, replacement: string | null): boolean {
  const model = editor.getModel();
  if (!model) return false;
  const span = findUploadPlaceholder(model.getValue(), token);
  if (!span) return false;
  const start = model.getPositionAt(span.index);
  const end = model.getPositionAt(span.index + span.length);
  editor.executeEdits(undefined, [{
    range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
    text: replacement ?? '',
  }]);
  return true;
}

// 增强的编辑器拖放上传功能
const useEditorDragDrop = (editorRef: React.RefObject<MonacoEditor>, showAlert: (msg: string) => void) => {
  const [isDragging, setIsDragging] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadingFiles, setUploadingFiles] = useState<File[]>([]);
  const activeBatchesRef = useRef(0);
  const { t } = useTranslation();

  const handleFileUpload = useCallback(async (fileList: FileList) => {
    const editor = editorRef.current;
    if (!editor || fileList.length === 0) return;
    const selection = editor.getSelection();
    if (!selection) return;

    // 快照文件列表（FileList 是活对象），并为每个文件先插入唯一占位符：
    // 顺序/位置在插入时就固定，后续逐个替换占位符，不再共用同一 selection
    // range 互相覆盖/逆序，用户上传期间继续编辑也不会被覆盖。
    const files = Array.from(fileList);
    const jobs = files.map((file) => ({ file, token: makeUploadToken() }));
    editor.executeEdits(undefined, [{
      range: selection,
      text: jobs.map(({ file, token }) => uploadPlaceholder(file.name, token, t('uploading'))).join(''),
    }]);

    activeBatchesRef.current += 1;
    setIsUploading(true);
    setUploadingFiles(files);
    setUploadProgress(0);
    try {
      // 单个失败只移除自己的占位符并提示，继续其余文件；队列必定结束。
      await processUploadQueue(jobs, async ({ file, token }) => {
        try {
          let insertText: string;
          if (isVideoFile(file)) {
            const { url, thumbnailUrl } = await uploadFileWithThumbnail(file);
            insertText = thumbnailUrl
              ? `<video src="${url}" poster="${thumbnailUrl}" controls></video>\n`
              : `<video src="${url}" controls></video>\n`;
          } else {
            const url = await uploadImage(file);
            if (file.type.startsWith('image/')) insertText = `![${file.name}](${url})\n`;
            else if (file.type.startsWith('audio/')) insertText = `<audio src="${url}" controls></audio>\n`;
            else insertText = `[${file.name}](${url})\n`;
          }
          settleUploadPlaceholder(editor, token, insertText);
        } catch (error) {
          settleUploadPlaceholder(editor, token, null);
          showAlert(errorToMessage(error));
          throw error;
        }
      }, (done, total) => setUploadProgress(Math.round((done / total) * 100)));
    } finally {
      activeBatchesRef.current -= 1;
      if (activeBatchesRef.current <= 0) {
        activeBatchesRef.current = 0;
        setIsUploading(false);
        setUploadProgress(0);
        setUploadingFiles([]);
      }
    }
  }, [editorRef, showAlert, t]);

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleDrop = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    if (e.dataTransfer?.files) {
      handleFileUpload(e.dataTransfer.files);
    }
  }, [handleFileUpload]);

  return {
    isDragging,
    isUploading,
    uploadProgress,
    uploadingFiles,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleFileUpload
  };
};

// 粘贴图片上传：占位符标记（不含 base64）→ 上传 → 按 token 替换/移除。
// 注意不要 editor.trigger('undo')：preventDefault 已阻止默认粘贴，
// 再 undo 只会撤销用户粘贴前的上一次编辑。
async function handlePaste(event: React.ClipboardEvent<HTMLDivElement>, editorRef: React.RefObject<MonacoEditor>, setUploading: (value: boolean) => void, showAlert: (msg: string) => void) {
  const t = i18n.t;
  const editor = editorRef.current;
  const imageFiles = Array.from(event.clipboardData.files).filter((f) => f.type.startsWith('image/'));
  if (!editor || imageFiles.length === 0) return; // 非图片粘贴走 Monaco 默认行为

  event.preventDefault();

  const jobs: { file: File; token: string }[] = [];
  for (const file of imageFiles) {
    if (file.size > 20 * 1024000) {
      showAlert(t("upload.failed$size", { size: 20 }));
      continue;
    }
    jobs.push({ file, token: makeUploadToken() });
  }
  if (jobs.length === 0) return;

  // 同步捕获粘贴位置并插入占位符，异步上传期间用户移动光标/继续编辑不受影响
  const selection = editor.getSelection();
  if (!selection) return;
  editor.executeEdits(undefined, [{
    range: selection,
    text: jobs.map(({ file, token }) => uploadPlaceholder(file.name, token, t('uploading'))).join(''),
  }]);

  setUploading(true);
  try {
    await processUploadQueue(jobs, async ({ file, token }) => {
      try {
        const url = await uploadImage(file);
        settleUploadPlaceholder(editor, token, `![${file.name}](${url})\n`);
      } catch (error) {
        // 失败移除占位符，不留标记（更不会留整图 base64）
        settleUploadPlaceholder(editor, token, null);
        showAlert(errorToMessage(error));
        throw error;
      }
    });
  } finally {
    setUploading(false);
  }
}

// 上传文件并为视频生成缩略图
async function uploadFileWithThumbnail(file: File): Promise<{ url: string; thumbnailUrl?: string }> {
  const t = i18n.t;
  try {
    const config = JSON.parse(sessionStorage.getItem('config') || '{}');
    const S3_FOLDER = config.S3_FOLDER || 'images';

    // 上传主文件
    const imageSize = await measureImageSize(file);
    const response = await client.files.index.post(
      {
        file,
        name: file.name,
        parentPath: '/' + S3_FOLDER,
        ...(imageSize ?? {}),
      },
      {
        headers: headersWithAuth(),
      }
    );

    if (response.error) {
      const errMsg = typeof response.error.value === 'object'
        ? JSON.stringify(response.error.value)
        : response.error.value;
      throw uploadError(t("upload.failed", { error: errMsg }));
    }

    let fileUrl = '';
    if (response.data && typeof response.data === 'object') {
      fileUrl = response.data.url || response.data.path || '';
    }
    if (!fileUrl && typeof response.data === 'string') {
      fileUrl = response.data;
    }

    if (!isPlausibleUploadUrl(fileUrl)) {
      throw uploadError(t("upload.failed", { error: 'No url returned' }));
    }

    // 如果是视频文件，生成缩略图
    let thumbnailUrl: string | undefined;
    if (isVideoFile(file)) {
      try {
        console.log('开始为视频生成缩略图:', file.name);
        // 生成视频缩略图
        const thumbnailBlob = await generateVideoThumbnail(file, 1, 400, 300, 0.8);
        console.log('缩略图生成成功，大小:', thumbnailBlob.size, 'bytes');

        // 计算缩略图hash（统一逻辑）
        const thumbnailBuffer = await thumbnailBlob.arrayBuffer();
        const thumbnailHashArray = await crypto.subtle.digest('SHA-1', thumbnailBuffer);
        const thumbnailHash = Array.from(new Uint8Array(thumbnailHashArray))
          .map(b => b.toString(16).padStart(2, '0'))
          .join('');

        // key 由服务端按内容哈希生成，前端只传父目录提示
        const thumbnailKey = `${S3_FOLDER}/thumb_${thumbnailHash}`;

        // 直接上传缩略图到R2（统一逻辑）
        try {
          const { endpoint } = await import('../main');
          const uploadResponse = await fetch(`${endpoint}/files/upload-thumbnail`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/octet-stream',
              'X-Thumbnail-Parent': '/' + S3_FOLDER,
              ...headersWithAuth()
            },
            body: thumbnailBuffer
          });

          if (uploadResponse.ok) {
            console.log('缩略图上传成功:', thumbnailKey);

            // 关联缩略图到主文件
            const mainFileId = (response.data as any).id;
            if (mainFileId) {
              const linkResponse = await fetch(`${endpoint}/files/${mainFileId}/thumbnail`, {
                method: 'PATCH',
                headers: {
                  'Content-Type': 'application/json',
                  ...headersWithAuth()
                },
                body: JSON.stringify({ thumbnailHash })
              });

              if (linkResponse.ok) {
                console.log('缩略图关联成功');
                // 构造缩略图URL
                thumbnailUrl = `${endpoint.replace('/api', '')}/${thumbnailKey}`;
              } else {
                console.warn('缩略图关联失败:', await linkResponse.text());
              }
            }
          } else {
            console.warn('缩略图上传失败:', await uploadResponse.text());
          }
        } catch (error) {
          console.error('缩略图处理失败:', error);
        }

        console.log('最终缩略图URL:', thumbnailUrl);
      } catch (error) {
        console.error('视频缩略图生成失败:', error);
        // 缩略图生成失败不影响主流程
      }
    }

    // 图片缩略图客户端生成（服务端已移除 wasm 处理）
    if (!thumbnailUrl && isImageFile(file)) {
      try {
        const blob = await generateImageThumbnail(file, 400, 0.8);
        await uploadThumbnailBlob(blob, '/' + S3_FOLDER, (response.data as any).id);
      } catch { /* 缩略图失败不影响主流程 */ }
    }

    // 上传成功后刷新文件管理（如有）
    if (window.dispatchEvent) {
      window.dispatchEvent(new CustomEvent('file-upload-success'));
    }
    return { url: fileUrl, thumbnailUrl };
  } catch (e: any) {
    console.error(e);
    // 已是带翻译前缀的 Error 直接抛，避免重复包装；其余统一包装。
    // 抛错而非回调，保证调用方 Promise 在所有路径上必定结束。
    if ((e as any)?.isUploadError) throw e;
    throw uploadError(t("upload.failed", { error: errorToMessage(e) || 'Server error' }));
  }
}

// 上传图片/文件，成功返回 URL，失败抛错（调用方负责提示与清理占位符）。
// 旧回调式签名在失败路径只调 showAlert、不通知调用方，导致占位符残留、
// 上传状态卡死；改 Promise 后所有路径必定 resolve/reject。
async function uploadImage(file: File): Promise<string> {
  const t = i18n.t;
  try {
    const config = JSON.parse(sessionStorage.getItem('config') || '{}');
    const S3_FOLDER = config.S3_FOLDER || 'images';
    const imageSize = await measureImageSize(file);
    const response = await client.files.index.post(
      {
        file,
        name: file.name,
        parentPath: '/' + S3_FOLDER,
        ...(imageSize ?? {}),
      },
      {
        headers: headersWithAuth(),
      }
    );
    if (response.error) {
      const errMsg = typeof response.error.value === 'object'
        ? JSON.stringify(response.error.value)
        : response.error.value;
      throw uploadError(t("upload.failed", { error: errMsg }));
    }
    let imageUrl = '';
    if (response.data && typeof response.data === 'object') {
      imageUrl = response.data.url || response.data.path || '';
    }
    if (!imageUrl && typeof response.data === 'string') {
      imageUrl = response.data;
    }
    if (!isPlausibleUploadUrl(imageUrl)) {
      throw uploadError(t("upload.failed", { error: 'No url returned' }));
    }
    // 图片缩略图客户端生成并关联（失败不影响插入）
    if (isImageFile(file)) {
      generateImageThumbnail(file, 400, 0.8)
        .then(blob => uploadThumbnailBlob(blob, '/' + S3_FOLDER, (response.data as any).id))
        .catch(() => {});
    }
    if (window.dispatchEvent) {
      window.dispatchEvent(new CustomEvent('file-upload-success'));
    }
    return imageUrl;
  } catch (e: any) {
    console.error(e);
    if ((e as any)?.isUploadError) throw e;
    throw uploadError(t("upload.failed", { error: errorToMessage(e) || 'Server error' }));
  }
}

// Monaco编辑器实例初始化和自定义快捷键配置
function configureEditorKeybindings(editor: MonacoEditor, autoSave: () => boolean, setSaveStatus: (status: string) => void) {
  const t = i18n.t;

  // 创建多行处理函数实例
  const createMultiLineFormatting = () => {
    // 逐行包裹格式化（用于加粗、斜体、删除线等）
    const wrapEachLine = (before: string, after: string, defaultText: string = '') => {
      if (!editor) return;
      const selection = editor.getSelection();
      if (!selection) return;

      const model = editor.getModel();
      if (!model) return;

      const startLine = selection.startLineNumber;
      const endLine = selection.endLineNumber;

      // 如果是单行选择，使用原有的简单逻辑
      if (startLine === endLine) {
        const selectedText = model.getValueInRange(selection) || defaultText;
        editor.executeEdits('', [{
          range: selection,
          text: before + selectedText + after
        }]);

        // 定位光标到格式化文本后（仅在没有选中文本时）
        if (!selectedText || selectedText === defaultText) {
          const newPosition = new monaco.Position(
            selection.startLineNumber,
            selection.startColumn + before.length
          );
          editor.setPosition(newPosition);
        }
        return;
      }

      // 多行处理：逐行包裹
      const edits = [];
      for (let i = startLine; i <= endLine; i++) {
        const lineContent = model.getLineContent(i);
        const trimmedContent = lineContent.trim();

        // 处理所有行，包括空行
        const textToWrap = trimmedContent || (i === startLine ? defaultText : '');
        const newContent = before + textToWrap + after;

        edits.push({
          range: new monaco.Range(i, 1, i, lineContent.length + 1),
          text: newContent
        });
      }

      if (edits.length > 0) {
        editor.executeEdits('', edits);
      }
    };

    return { wrapEachLine };
  };

  const { wrapEachLine } = createMultiLineFormatting();

  // Ctrl+B: 加粗 - 支持多行处理
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyB, () => {
    wrapEachLine('**', '**', t('toolbar.bold.defaultText'));
  });

  // Ctrl+I: 斜体 - 支持多行处理
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyI, () => {
    wrapEachLine('*', '*', t('toolbar.italic.defaultText'));
  });
  
  // Ctrl+K: 链接
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, () => {
    const selection = editor.getSelection();
    if (!selection) return;
    const selectedText = editor.getModel()?.getValueInRange(selection) || '链接文本';
    
    editor.executeEdits('', [{
      range: selection,
      text: `[${selectedText}](url)`
    }]);
    
    // 如果没有选择文本，则选中"链接文本"让用户修改
    if (selectedText === '链接文本') {
      const newSelection = new monaco.Selection(
        selection.startLineNumber,
        selection.startColumn + 1,
        selection.startLineNumber,
        selection.startColumn + 5
      );
      editor.setSelection(newSelection);
    }
  });
  
  // Ctrl+`: 代码 - 支持多行处理
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Backquote, () => {
    wrapEachLine('`', '`', t('toolbar.code.inline.defaultText'));
  });

  // Ctrl+Shift+`: 代码块 - 保持原有逻辑（整体处理）
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Backquote, () => {
    const selection = editor.getSelection();
    if (!selection) return;
    const selectedText = editor.getModel()?.getValueInRange(selection) || '';

    editor.executeEdits('', [{
      range: selection,
      text: '```\n' + selectedText + '\n```'
    }]);
  });
  
  // Tab键处理 - 支持缩进和列表项目自动延续
  editor.addCommand(monaco.KeyCode.Tab, () => {
    const selection = editor.getSelection();
    if (!selection) return;
    
    // 检查是否为多行选择
    if (selection.startLineNumber !== selection.endLineNumber) {
      // 多行选择 - 缩进所有行
      const startLine = selection.startLineNumber;
      const endLine = selection.endLineNumber;
      
      const edits = [];
      for (let i = startLine; i <= endLine; i++) {
        edits.push({
          range: new monaco.Range(i, 1, i, 1),
          text: '  '
        });
      }
      
      editor.executeEdits('', edits);
      return;
    }
    
    // 单行处理 - 检查是否在列表项目中
    const lineContent = editor.getModel()?.getLineContent(selection.startLineNumber) || '';
    const listItemRegex = /^(\s*)([-+*]|\d+\.)\s/;
    const match = lineContent.match(listItemRegex);
    
    if (match && selection.startColumn > match[0].length) {
      // 在列表项目中 - 插入缩进
      editor.executeEdits('', [{
        range: new monaco.Range(selection.startLineNumber, 1, selection.startLineNumber, 1),
        text: '  '
      }]);
    } else {
      // 普通情况 - 插入两个空格
      editor.executeEdits('', [{
        range: selection,
        text: '  '
      }]);
    }
  });
  
  // Shift+Tab - 减少缩进
  editor.addCommand(monaco.KeyMod.Shift | monaco.KeyCode.Tab, () => {
    const selection = editor.getSelection();
    if (!selection) return;
    
    const startLine = selection.startLineNumber;
    const endLine = selection.endLineNumber;
    
    const edits = [];
    for (let i = startLine; i <= endLine; i++) {
      const lineContent = editor.getModel()?.getLineContent(i) || '';
      if (lineContent.startsWith('  ')) {
        // 如果行以两个空格开始，删除它们
        edits.push({
          range: new monaco.Range(i, 1, i, 3),
          text: ''
        });
      } else if (lineContent.startsWith(' ')) {
        // 如果行以一个空格开始，删除它
        edits.push({
          range: new monaco.Range(i, 1, i, 2),
          text: ''
        });
      }
    }
    
    if (edits.length > 0) {
      editor.executeEdits('', edits);
    }
  });
  
  // Ctrl+S: 保存
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    if (autoSave()) setSaveStatus(t('save'));
    });
}

// 写作页面
export function WritingPage({ id }: { id?: number }) {
  const { t } = useTranslation();
  const colorMode = useColorMode();
  const profile = useContext(ProfileContext);
  const cache = Cache.with(id);
  const editorRef = useRef<MonacoEditor | undefined>(undefined);
  const previewRef = useRef<HTMLDivElement>(null);

  // 使用TanStack Query的发布/更新mutation
  const publishFeedMutation = usePublishFeed();

  // 使用智能毛玻璃效果
  const editorGlassClass = useGlassEffect(GLASS_LAYERS.CARD);
  const sidebarGlassClass = useGlassEffect(GLASS_LAYERS.CARD);
  const [title, setTitle] = cache.useCache("title", "");
  const [summary, setSummary] = cache.useCache("summary", "");
  const [summarySource, setSummarySource] = useState<string>("manual");
  const [cover, setCover] = useState<string>("");
  const [coverSource, setCoverSource] = useState<string>("excerpt");
  const [coverTouched, setCoverTouched] = useState(false);
  const [tags, setTags] = cache.useCache("tags", "");
  const [alias, setAlias] = cache.useCache("alias", "");
  const [draft, setDraft] = useState(false);
  const [listed, setListed] = useState(true);
  const [content, setContent] = cache.useCache("content", "");
  const [createdAt, setCreatedAt] = useState<Date | undefined>(new Date());
  const [preview, setPreview] = useCache<'edit' | 'preview' | 'comparison'>("preview", 'edit');
  const [publishing, setPublishing] = useState(false)
  const [saveStatus, setSaveStatus] = useState('Save');

  // 初始化保存状态的翻译
  React.useEffect(() => {
    setSaveStatus(t('save'));
  }, [t]);
  const [editorScrolling, setEditorScrolling] = useState(false);
  const [previewScrolling, setPreviewScrolling] = useState(false);
  const { showAlert } = useGlobalDialog();

  // 使用新的拖放功能
  const dragDropHandlers = useEditorDragDrop(editorRef, showAlert);
  
  // 历史记录状态
  const [historyDialogOpen, setHistoryDialogOpen] = useState(false);
  const { 
    history, 
    saveHistory, 
    deleteHistoryItem, 
    clearHistory 
  } = useEditorHistory(id);
  
  // 草稿管理状态
  const [draftDialogOpen, setDraftDialogOpen] = useState(false);
  const {
    drafts,
    saveDraft,
    deleteDraft,
    clearAllDrafts
  } = useDraftManager();

  // 添加一个发布状态标记
  const [isPublishing, setIsPublishing] = useState(false);

  // 保存基线独立于 localStorage 缓存维护：useCache 的 setter 每次编辑都
  // 同步写缓存，拿 cache.get("content") 当已保存基线永远与当前内容相等，
  // 自动保存/历史/离开提醒会整体失效。基线只在保存成功/加载原文时推进。
  const saveTrackerRef = useRef<SaveTracker | null>(null);
  if (saveTrackerRef.current === null) saveTrackerRef.current = new SaveTracker(content);
  // 最新值镜像：编辑器快捷键在 onMount 时注册一次，闭包会捕获首帧的
  // content/title；所有保存动作改读 ref，永远用最新值。
  const latestRef = useRef({ content, title, summary, tags, alias });
  const isPublishingRef = useRef(false);
  useEffect(() => {
    latestRef.current = { content, title, summary, tags, alias };
    isPublishingRef.current = isPublishing;
  });

  // 文件选择弹窗状态
  const [fileSelectorOpen, setFileSelectorOpen] = useState(false);
  // 记录选择的文件（后续插入用）
  const [selectedFiles, setSelectedFiles] = useState<FileItem | FileItem[] | null>(null);



  // 专注写作模式状态
  const [focusMode, setFocusMode] = useState(false);

  // 编辑器加载状态
  const [editorLoaded, setEditorLoaded] = useState(false);
  // Monaco CDN 加载失败/超时降级（P1）：切 textarea 兜底，不白屏卡死
  const [editorLoadFailed, setEditorLoadFailed] = useState(false);
  const [editorAttempt, setEditorAttempt] = useState(0);
  const fallbackTextareaRef = useRef<HTMLTextAreaElement>(null);
  // 脏状态保护（P1：后台刷新覆盖编辑）：记录用户已触碰字段与已水合文章，
  // 服务器数据只在首次水合时填入未触碰字段，之后 refetch 一律不动本地编辑
  const touchedFieldsRef = useRef<Set<FeedField>>(new Set());
  const hydratedForRef = useRef<number | null>(null);
  const markTouched = useCallback((...fields: FeedField[]) => {
    fields.forEach((field) => touchedFieldsRef.current.add(field));
  }, []);

  // 移除复杂的高度计算，使用CSS Grid来解决布局问题

  // 写作目标和进度
  const [wordTarget] = useState(0);

  // 模板功能状态
  const [showTemplateDialog, setShowTemplateDialog] = useState(false);
  const [customTemplates, setCustomTemplates] = useState<{name: string, content: string}[]>([]);
  const [showSaveTemplateForm, setShowSaveTemplateForm] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState('');

  // Monaco 从 CDN 加载：失败或 12 秒未就绪即降级 textarea（可重试）
  useEffect(() => {
    if (editorLoaded || editorLoadFailed) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setEditorLoadFailed(true);
    }, 12000);
    (monacoLoader as unknown as { init: () => Promise<unknown> }).init().catch(() => {
      if (!cancelled) setEditorLoadFailed(true);
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [editorLoaded, editorLoadFailed, editorAttempt]);

  // 优化的写作统计计算 - 使用 useMemo 避免重复计算
  const writingStats = useMemo(() => {
    const wordCount = content.split(/\s+/).filter(word => word.length > 0).length;
    const charCount = content.length;
    const lineCount = content.split('\n').length;
    const progress = wordTarget > 0 ? Math.min((wordCount / wordTarget) * 100, 100) : 0;
    const readingTime = Math.ceil(wordCount / 200);

    return { wordCount, charCount, lineCount, progress, readingTime };
  }, [content, wordTarget]);

  const { wordCount } = writingStats;

  // 专注模式快捷键支持
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // F11 或 Ctrl/Cmd + Shift + F 切换专注模式
      if (e.key === 'F11' || (e.key === 'F' && (e.ctrlKey || e.metaKey) && e.shiftKey)) {
        e.preventDefault();
        setFocusMode(!focusMode);
      }
      // Escape 退出专注模式
      if (e.key === 'Escape' && focusMode) {
        setFocusMode(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [focusMode]);

  const autoSave = useCallback(() => {
    const { content: current, title: currentTitleRaw } = latestRef.current;
    const tracker = saveTrackerRef.current!;
    if (!tracker.isDirty(current)) return true;
    const ok = saveHistory(current, currentTitleRaw || i18n.t('history.untitled'), i18n.t('history.auto_save'));
    if (ok) {
      tracker.markSaved(current);
      setSaveStatus(i18n.t('save'));
    }
    return ok;
    // 保存失败（如 localStorage 配额）不推进基线，下轮重试且离开仍提醒
  }, [saveHistory]);

  const handleContentChange = useCallback((data: string | undefined) => {
    markTouched('content');
    const newContent = data ?? "";
    latestRef.current = { ...latestRef.current, content: newContent };
    setContent(newContent);
    setSaveStatus(saveTrackerRef.current!.isDirty(newContent) ? i18n.t('editing') : i18n.t('save'));
  }, [setContent, markTouched]);
  
  // AI 写作优化（第2期）：抽屉预览、接受才替换。快照记录选区 range 与
  // 原文，接受时校验原文未被改动，防生成期间编辑被覆盖。
  const [aiRequest, setAiRequest] = useState<AiWritingRequest | null>(null);
  const aiStatus = useAiStatus(true);
  const showAiWriting = aiEntryVisible(aiStatus, 'writing');
  const [hasSelection, setHasSelection] = useState(false);
  const aiSnapshotRef = useRef<
    | { kind: 'monaco'; range: any; original: string }
    | { kind: 'textarea'; start: number; end: number; original: string }
    | { kind: 'full'; original: string }
    | null
  >(null);

  const startAiWriting = useCallback((action: AiWritingAction) => {
    const { content: curContent, title: curTitle } = latestRef.current;
    if (action === 'title' || action === 'tags') {
      if (!curContent.trim()) { showAlert(t('ai.writing_need_content', { defaultValue: '先写点正文再用 AI' })); return; }
      aiSnapshotRef.current = null;
      setAiRequest({ action, text: curContent, title: curTitle, scope: 'article' });
      return;
    }
    // 选区优先：Monaco 选区 → textarea 兜底选区 → 润色可全文
    const editor = editorRef.current;
    const selection = editor?.getSelection?.();
    const selText = selection && !selection.isEmpty()
      ? (editor.getModel()?.getValueInRange(selection) || '') : '';
    if (selText.trim()) {
      aiSnapshotRef.current = { kind: 'monaco', range: selection, original: selText };
      setAiRequest({ action, text: selText, title: curTitle, scope: 'selection' });
      return;
    }
    const ta = fallbackTextareaRef.current;
    if (ta && ta.selectionEnd > ta.selectionStart) {
      const text = curContent.slice(ta.selectionStart, ta.selectionEnd);
      if (text.trim()) {
        aiSnapshotRef.current = { kind: 'textarea', start: ta.selectionStart, end: ta.selectionEnd, original: text };
        setAiRequest({ action, text, title: curTitle, scope: 'selection' });
        return;
      }
    }
    if (action !== 'polish') {
      showAlert(t('ai.writing_need_selection', { defaultValue: '先选中一段文本再扩写/缩写' }));
      return;
    }
    if (!curContent.trim()) { showAlert(t('ai.writing_need_content', { defaultValue: '先写点正文再用 AI' })); return; }
    aiSnapshotRef.current = { kind: 'full', original: curContent };
    setAiRequest({ action, text: curContent, title: curTitle, scope: 'full' });
  }, [showAlert, t]);

  const applyAiResult = useCallback((result: string, mode: 'replace' | 'insert'): string | null => {
    const snap = aiSnapshotRef.current;
    const changed = t('ai.writing_changed', { defaultValue: '原文在生成期间已被改动，未覆盖，请重新生成' });
    if (!snap) return changed;
    if (snap.kind === 'monaco') {
      const editor = editorRef.current;
      const model = editor?.getModel?.();
      if (!editor || !model || model.getValueInRange(snap.range) !== snap.original) return changed;
      const range = mode === 'insert'
        ? new monaco.Range(snap.range.endLineNumber, snap.range.endColumn, snap.range.endLineNumber, snap.range.endColumn)
        : snap.range;
      editor.executeEdits('ai-writing', [{ range, text: mode === 'insert' ? `\n\n${result}` : result }]);
      markTouched('content');
      return null;
    }
    const cur = latestRef.current.content;
    if (snap.kind === 'textarea') {
      if (cur.slice(snap.start, snap.end) !== snap.original) return changed;
      const next = mode === 'insert'
        ? cur.slice(0, snap.end) + `\n\n${result}` + cur.slice(snap.end)
        : cur.slice(0, snap.start) + result + cur.slice(snap.end);
      markTouched('content');
      handleContentChange(next);
      return null;
    }
    if (cur !== snap.original) return changed;
    markTouched('content');
    if (editorRef.current) editorRef.current.setValue(result);
    handleContentChange(result);
    return null;
  }, [markTouched, t]);

  // 通用文本插入（模板/文件选择共用）：Monaco 未加载或已降级时
  // 插到 textarea 光标处，功能不因 CDN 失败而失效
  const insertEditorText = useCallback((text: string) => {
    markTouched('content');
    const editor = editorRef.current;
    if (editor) {
      const selection = editor.getSelection();
      if (selection) {
        editor.executeEdits('', [{ range: selection, text }]);
        editor.focus();
        return;
      }
    }
    const textarea = fallbackTextareaRef.current;
    const current = latestRef.current.content;
    const start = textarea?.selectionStart ?? current.length;
    const end = textarea?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + text + current.slice(end);
    latestRef.current = { ...latestRef.current, content: next };
    setContent(next);
    requestAnimationFrame(() => {
      const el = fallbackTextareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(start + text.length, start + text.length);
      }
    });
  }, [markTouched, setContent]);

  // 恢复历史记录
  const restoreHistory = useCallback((historyItem: HistoryItem) => {
    markTouched('content');
    setContent(historyItem.content);
    
    // 如果编辑器实例存在，更新其内容
    if (editorRef.current) {
      editorRef.current.setValue(historyItem.content);
    }
    
    // 关闭历史记录对话框
    setHistoryDialogOpen(false);
    
    // 恢复的内容尚未保存：不推进基线，自动保存会落历史、离开会提醒
    latestRef.current = { ...latestRef.current, content: historyItem.content };
    setSaveStatus(t('history.restored'));
    
    // 显示提示
    showAlert(t('history.restore_success'));
  }, [showAlert, t]);
  
  // 手动保存历史记录 - 优化依赖项
  const manualSaveHistory = useCallback(() => {
    const { content: current, title: currentTitleRaw } = latestRef.current;
    const ok = saveHistory(current, currentTitleRaw || i18n.t('history.untitled'), i18n.t('history.manual_save'));
    if (ok) {
      saveTrackerRef.current!.markSaved(current);
      setSaveStatus(i18n.t('save'));
      showAlert(i18n.t('history.save_success'));
    } else {
      showAlert(i18n.t('announcements.saveFailed'));
    }
  }, [saveHistory, showAlert]);
  
  // 保存当前内容为草稿 - 优化依赖项
  const saveCurrentAsDraft = useCallback(() => {
    const latest = latestRef.current;
    try {
      saveDraft({
        title: latest.title || i18n.t('drafts.untitled'),
        content: latest.content,
        summary: latest.summary,
        tags: normalizeTagString(latest.tags),
        alias: latest.alias
      });
    } catch {
      showAlert(i18n.t('announcements.saveFailed'));
      return;
    }
    showAlert(i18n.t('drafts.save_success'));
    setDraftDialogOpen(false);
  }, [saveDraft, showAlert]);
  
  // 加载草稿
  const loadDraftContent = useCallback((draft: Draft) => {
    markTouched('content', 'title', 'summary', 'tags', 'alias');
    // 更新编辑器内容
    setContent(draft.content);
    setTitle(draft.title);
    setSummary(draft.summary);
    setTags(normalizeTagString(draft.tags));
    setAlias(draft.alias);
    
    latestRef.current = { content: draft.content, title: draft.title, summary: draft.summary, tags: normalizeTagString(draft.tags), alias: draft.alias };
    // 如果编辑器实例存在，更新其内容
    if (editorRef.current) {
      editorRef.current.setValue(draft.content);
    }
    
    // 关闭草稿对话框
    setDraftDialogOpen(false);
    
    // 显示提示
    showAlert(t('drafts.load_success'));
  }, [setContent, setTitle, setSummary, setTags, setAlias, showAlert, t]);

  // 处理编辑器滚动事件
  const handleEditorScroll = useCallback(() => {
    if (previewScrolling || !editorRef.current || !previewRef.current) return;
    
    setEditorScrolling(true);
    
    const editorInfo = editorRef.current.getScrollInfo ? editorRef.current.getScrollInfo() : {
      scrollTop: editorRef.current.getScrollTop(),
      scrollHeight: editorRef.current.getScrollHeight(),
      // @ts-ignore - 忽略类型错误
      clientHeight: editorRef.current.getLayoutInfo().height
    };
    
    const previewElement = previewRef.current;
    // @ts-ignore - 忽略clientHeight类型错误
    const editorScrollRatio = editorInfo.scrollTop / (editorInfo.scrollHeight - editorInfo.clientHeight);
    
    const previewScrollMax = previewElement.scrollHeight - previewElement.clientHeight;
    previewElement.scrollTop = editorScrollRatio * previewScrollMax;
    
    setTimeout(() => setEditorScrolling(false), 50);
  }, [previewScrolling]);
  
  // 处理预览区域滚动事件
  const handlePreviewScroll = useCallback(() => {
    if (editorScrolling || !editorRef.current || !previewRef.current) return;
    
    setPreviewScrolling(true);
    
    const previewElement = previewRef.current;
    const previewScrollRatio = previewElement.scrollTop / (previewElement.scrollHeight - previewElement.clientHeight);
    
    const editorInfo = editorRef.current.getScrollInfo ? editorRef.current.getScrollInfo() : {
      scrollHeight: editorRef.current.getScrollHeight(),
      // @ts-ignore - 忽略类型错误
      clientHeight: editorRef.current.getLayoutInfo().height
    };
    
    // @ts-ignore - 忽略clientHeight类型错误
    const editorScrollMax = editorInfo.scrollHeight - editorInfo.clientHeight;
    editorRef.current.setScrollTop(previewScrollRatio * editorScrollMax);
    
    setTimeout(() => setPreviewScrolling(false), 50);
  }, [editorScrolling]);
  
  // 设置编辑器滚动事件监听
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    
    const onScrollDisposable = editor.onDidScrollChange(() => {
      handleEditorScroll();
    });
    
    return () => {
      onScrollDisposable.dispose();
    };
  }, [handleEditorScroll]);

  // 在应用工具栏(MarkdownToolbar)中添加历史记录按钮
  const configureEditorWithHistory = useCallback((editor: MonacoEditor) => {
    // 原有的编辑器配置
    configureEditorKeybindings(editor, autoSave, setSaveStatus);
    
    // 添加手动保存到历史记录的快捷键 (Ctrl+Shift+S)
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyS, () => {
      manualSaveHistory();
    });
    
    // 添加快速保存草稿的快捷键 (Ctrl+Alt+S)
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyS, () => {
      saveCurrentAsDraft();
    });
  }, [autoSave, setSaveStatus, manualSaveHistory, saveCurrentAsDraft]);

  // 定时器只注册一次：旧版依赖随每次按键变化的 autoSave，持续编辑时
  // 30 秒计时不断重置、永远触发不了。
  useEffect(() => {
    const timer = setInterval(autoSave, 30000);
    return () => clearInterval(timer);
  }, [autoSave]);

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (shouldWarnBeforeUnload({
        dirty: saveTrackerRef.current!.isDirty(latestRef.current.content),
        isPublishing: isPublishingRef.current,
        pathname: window.location.pathname,
      })) {
        e.preventDefault();
        e.returnValue = '';
        return '';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, []);

  function publishButton() {
    // 防止重复提交
    if (publishing || publishFeedMutation.isPending) return;

    const tagsplit = parseTags(tags);

    // 验证必填字段
    if (!title) {
      showAlert(t("title_empty"))
      return;
    }
    if (!content) {
      showAlert(t("content.empty"))
      return;
    }

    setPublishing(true)
    setIsPublishing(true); // 设置发布状态为true

    // 使用TanStack Query mutation
    publishFeedMutation.mutate({
      id: typeof id === 'number' && id > 0 ? id : undefined,
      title,
      content,
      summary,
      summarySource,
      ...(coverTouched ? { cover, coverSource } : {}),
      alias,
      tags: tagsplit,
      draft,
      listed,
      createdAt,
    }, {
      onSuccess: (data) => {
        // 获取文章ID - 类型安全的方式
        const feedId = typeof id === 'number' && id > 0
          ? id
          : (data && typeof data === 'object' && 'insertedId' in data)
            ? (data as { insertedId: number }).insertedId
            : null;

        if (!feedId) {
          setPublishing(false)
          setIsPublishing(false); // 重置发布状态
          showAlert(t("notification.save_failed"));
          return;
        }

        // 清理编辑缓存并跳转：当前文章命名空间（cache，含编辑已有文章的 id/<key>）
        // 与新文章命名空间都要清，否则旧版缓存会在下次打开时复活覆盖已发布内容。
        // 不重置 isPublishing，跳转时 beforeunload 仍被抑制，不弹离开提醒。
        saveTrackerRef.current!.markSaved(latestRef.current.content);
        cache.clear();
        Cache.with().clear();

        // 跳转到文章页面
        window.location.replace("/feed/" + feedId);
      },
      onError: (error: any) => {
        setPublishing(false)
        setIsPublishing(false); // 重置发布状态
        showAlert(errorToMessage(error) || t("notification.save_failed"));
      }
    });
  }

  // 降级 textarea 粘贴图片（Monaco 不可用时粘贴上传不失效）
  const handleFallbackPaste = useCallback((event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const imageFiles = Array.from(event.clipboardData.files).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const jobs = imageFiles
      .filter((file) => {
        if (file.size > 20 * 1024000) {
          showAlert(t("upload.failed$size", { size: 20 }));
          return false;
        }
        return true;
      })
      .map((file) => ({ file, token: makeUploadToken() }));
    if (jobs.length === 0) return;
    insertEditorText(jobs.map(({ file, token }) => uploadPlaceholder(file.name, token, t('uploading'))).join(''));
    void processUploadQueue(jobs, async ({ file, token }) => {
      try {
        const url = await uploadImage(file);
        const next = replaceUploadPlaceholder(latestRef.current.content, token, `![${file.name}](${url})\n`).content;
        latestRef.current = { ...latestRef.current, content: next };
        setContent(next);
      } catch (error) {
        const next = removeUploadPlaceholder(latestRef.current.content, token);
        latestRef.current = { ...latestRef.current, content: next };
        setContent(next);
        showAlert(errorToMessage(error));
        throw error;
      }
    });
  }, [insertEditorText, setContent, showAlert, t]);

  // 优化的粘贴处理函数
  const handlePasteProxy = useCallback((event: React.ClipboardEvent<HTMLDivElement>) => {
    handlePaste(event, editorRef, () => {}, showAlert).catch((e) => showAlert(errorToMessage(e)));
  }, [showAlert]);

  // 使用TanStack Query获取文章数据（仅编辑模式，id > 0时才启用）
  const { data: feedData } = useFeed(id && id > 0 ? String(id) : "");

  useEffect(() => {
    // 只有当id存在且大于0时才从缓存或服务器加载文章内容
    // 这确保新文章页面不会被覆盖。同一篇文章只水合一次：
    // 后台 refetch（窗口聚焦等）不再回写任何字段，用户编辑不被覆盖；
    // 首次水合也跳过用户已触碰字段（见 planFeedHydration）。
    if (!id || id <= 0 || !feedData) return;
    if (hydratedForRef.current === id) return;
    const extendedFeedData = feedData as unknown as ExtendedFeed;
    const plan = planFeedHydration({
      hydrated: false,
      touched: touchedFieldsRef.current,
      cached: {
        title: cache.get("title") || "",
        tags: cache.get("tags") || "",
        alias: cache.get("alias") || "",
        content: cache.get("content") || "",
        summary: cache.get("summary") || "",
      },
      server: {
        title: extendedFeedData.title ?? undefined,
        tags: extendedFeedData.hashtags
          ? formatTags(extendedFeedData.hashtags.map(({ name }) => name))
          : undefined,
        alias: extendedFeedData.alias,
        content: extendedFeedData.content,
        summary: extendedFeedData.summary || "",
        listed: extendedFeedData.listed === 1,
        draft: extendedFeedData.draft === 1,
        createdAt: extendedFeedData.createdAt,
      },
    });
    if (plan.title !== undefined) setTitle(plan.title);
    if (plan.tags !== undefined) setTags(plan.tags);
    if (plan.alias !== undefined) setAlias(plan.alias);
    if (plan.summary !== undefined) setSummary(plan.summary);
    const ext = extendedFeedData as any;
    if (!coverTouched && (ext.coverSource === 'ai' || ext.coverSource === 'manual') && ext.cover) {
      setCover(ext.cover); setCoverSource(ext.coverSource);
    }
    if (plan.content !== undefined) {
      setContent(plan.content);
      latestRef.current = { ...latestRef.current, content: plan.content };
      saveTrackerRef.current!.resetBaseline(plan.content);
    }
    if (plan.listed !== undefined) setListed(plan.listed);
    if (plan.draft !== undefined) setDraft(plan.draft);
    if (plan.createdAt !== undefined) setCreatedAt(new Date(plan.createdAt));
    hydratedForRef.current = id;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, feedData]);

  // 加载自定义模板
  useEffect(() => {
    const savedTemplates = localStorage.getItem('custom_templates');
    if (savedTemplates) {
      try {
        setCustomTemplates(JSON.parse(savedTemplates));
      } catch (e) {
        console.error('Failed to parse saved templates', e);
      }
    }
  }, []);

  // 保存自定义模板
  const saveCustomTemplate = useCallback(() => {
    if (!newTemplateName.trim() || !editorRef.current) return;

    const selection = editorRef.current.getSelection();
    if (!selection) {
      showAlert(t('templates.select_text_first'));
      return;
    }

    const selectedText = editorRef.current.getModel()?.getValueInRange(selection) || '';
    if (!selectedText.trim()) {
      showAlert(t('templates.select_text_first'));
      return;
    }

    const newTemplate = {
      name: newTemplateName.trim(),
      content: selectedText
    };

    const updatedTemplates = [...customTemplates, newTemplate];
    setCustomTemplates(updatedTemplates);
    localStorage.setItem('custom_templates', JSON.stringify(updatedTemplates));

    setNewTemplateName('');
    setShowSaveTemplateForm(false);
    showAlert(t('templates.save_success'));
  }, [newTemplateName, customTemplates, showAlert]);

  // 删除自定义模板
  const deleteCustomTemplate = useCallback((index: number) => {
    const updatedTemplates = customTemplates.filter((_, i) => i !== index);
    setCustomTemplates(updatedTemplates);
    localStorage.setItem('custom_templates', JSON.stringify(updatedTemplates));
    showAlert('模板删除成功！');
  }, [customTemplates, showAlert]);

  // 文件插入逻辑
  useEffect(() => {
    if (!selectedFiles) return;
    const files = Array.isArray(selectedFiles) ? selectedFiles : [selectedFiles];
    let insertText = '';
    files.forEach((file, idx) => {
      if (!file.url) return;
      // 每个文件引用前后都加一个空行，避免多文件插入时换行混乱
      let block = '';
      if (file.mimeType.startsWith('image/')) {
        block = `![${file.name}](${file.url})`;
      } else if (file.mimeType.startsWith('audio/')) {
        block = `<audio src=\"${file.url}\" controls></audio>`;
      } else if (file.mimeType.startsWith('video/')) {
        // 对于文件选择器插入的视频，暂时不添加poster属性
        // 因为我们无法确定缩略图是否存在
        // TODO: 后续可以通过API查询缩略图信息
        block = `<video src=\"${file.url}\" controls></video>`;
      } else {
        block = `[${file.name}](${file.url})`;
      }
      // 保证首尾都有空行，且多文件插入时不会产生多余空行
      if (idx === 0) {
        insertText += `\n${block}\n\n`;
      } else {
        insertText += `${block}\n\n`;
      }
    });
    // 合并多余空行
    insertText = insertText.replace(/\n{3,}/g, '\n\n');
    if (insertText) {
      insertEditorText(insertText);
    }
    setSelectedFiles(null);
  }, [selectedFiles, insertEditorText]);



  // 移除内部组件定义，将在组件外部定义

  // 移除内部组件定义，使用外部定义的组件



  // 权限检查：检查是否有token，如果有token但profile为空，说明还在加载中
  const hasToken = useMemo(() => document.cookie.includes('token='), []);

  // 如果有token但profile还没加载，显示加载状态
  if (hasToken && !profile) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <MacOSLoadingSpinner />
          <p className="text-ink-2 mt-4">{t('loading', { defaultValue: '加载中...' })}</p>
        </div>
      </div>
    );
  }

  // 如果用户未登录或不是管理员，显示未授权页面
  if (!profile || !profile.permission) {
    return (
      <UnauthorizedAccess
        title={t('writing.unauthorized.title', { defaultValue: '写作权限受限' })}
        description={t('writing.unauthorized.description', {
          defaultValue: '写作功能仅限管理员使用。请使用管理员账户登录后再试。'
        })}
        showLoginButton={!profile} // 只有未登录时显示登录按钮
      />
    );
  }

  return (
    <>
      <Helmet>
        <title>{`${t('writing.title')} - ${NAME}`}</title>
        <meta property="og:site_name" content={siteName} />
        <meta property="og:title" content={t('writing.title')} />
        <meta property="og:image" content={AVATAR} />
        <meta property="og:type" content="article" />
        <meta property="og:url" content={document.URL} />
        <style>{scrollbarStyles}</style>
        <style>{focusStyles}</style>
      </Helmet>

      {/* 使用标准的PageContainer，与其他页面保持一致 */}
      <PageContainer>
        <div className="writing-content-wrapper">
          {/* 响应式布局：移动端单列，桌面端左右分栏 */}
          <div className="flex flex-col lg:flex-row gap-6 writing-layout">

            {/* 主编辑器区域 - 与其他页面卡片样式统一 */}
            <div className="flex-1 lg:flex-[3] writing-main-area">
              {/* 编辑器卡片 - 统一卡片样式，高度与右侧面板对齐 */}
              <div
                className={`${editorGlassClass} rounded-2xl shadow-enhanced overflow-hidden editor-container mobile-editor-card h-[calc(100dvh-144px)] lg:h-[calc(100dvh-96px)]`}
                style={{
                  minHeight: 'min(480px, calc(100dvh - 144px))',
                  display: 'grid',
                  gridTemplateRows: 'auto auto auto auto 1fr', // 前4行自适应，最后一行占剩余空间
                  gridTemplateColumns: '1fr'
                }}
              >

                {/* 区域1：顶部状态栏 - Grid第1行 */}
                <div className="px-4 py-1.5" style={{ gridRow: '1' }}>

                  {/* 超紧凑顶部状态栏 - 移动端优化，遵循PageContainer间距 */}
                  <div className="flex items-center justify-between py-1 border-b border-line-subtle/60 mobile-top-toolbar">
                    {/* 左侧：预览模式切换 - 统一按钮样式 */}
                    <div className="flex items-center space-x-0.5 mobile-preview-buttons">
                      <button
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all duration-200 mobile-preview-button min-h-touch min-w-touch touch-manipulation ${
                          preview === 'edit'
                            ? 'bg-brand/10 text-brand-text'
                            : 'text-ink-2 hover:bg-brand/10 hover:text-brand-text'
                        }`}
                        onClick={() => setPreview('edit')}
                        title={t('writing.preview_modes.edit.title')}
                      >
                        <i className="ri-edit-line text-sm"></i>
                        <span className="ml-1 hidden sm:inline text-xs">{t('writing.preview_modes.edit.label')}</span>
                      </button>
                      <button
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all duration-200 mobile-preview-button min-h-touch min-w-touch touch-manipulation ${
                          preview === 'preview'
                            ? 'bg-success/10 text-success-text'
                            : 'text-ink-2 hover:bg-brand/10 hover:text-brand-text'
                        }`}
                        onClick={() => setPreview('preview')}
                        title={t('writing.preview_modes.preview.title')}
                      >
                        <i className="ri-eye-line text-sm"></i>
                        <span className="ml-1 hidden sm:inline text-xs">{t('writing.preview_modes.preview.label')}</span>
                      </button>
                      <button
                        className={`px-2.5 py-1 rounded-md text-xs font-medium transition-all duration-200 mobile-preview-button min-h-touch min-w-touch touch-manipulation ${
                          preview === 'comparison'
                            ? 'bg-info/10 text-info-text'
                            : 'text-ink-2 hover:bg-brand/10 hover:text-brand-text'
                        }`}
                        onClick={() => setPreview('comparison')}
                        title={t('writing.preview_modes.comparison.title')}
                      >
                        <i className="ri-layout-column-line text-sm"></i>
                        <span className="ml-1 hidden sm:inline text-xs">{t('writing.preview_modes.comparison.label')}</span>
                      </button>
                    </div>

                    {/* 右侧：紧凑状态信息 */}
                    <div className="flex items-center space-x-2 text-xs text-ink-2 mobile-stats-info">
                      {/* 紧凑统计信息 */}
                      <div className="flex items-center space-x-1.5 mobile-stats-compact">
                        <span className="flex items-center">
                          <i className="ri-character-recognition-line text-xs mr-0.5"></i>
                          <span className="font-medium text-xs">{wordCount}</span>
                        </span>
                        <span className="text-line">•</span>
                        <span className="flex items-center">
                          <i className="ri-time-line text-xs mr-0.5"></i>
                          <span className="font-medium text-xs">{writingStats.readingTime}min</span>
                        </span>
                        <span className="text-line">•</span>
                        {/* 保存状态图标 */}
                        <div className={`flex items-center ${
                          saveStatus === t('save')
                            ? 'text-success-text'
                            : 'text-warning-text'
                        }`}>
                          <i className={`text-xs ${saveStatus === t('save') ? 'ri-checkbox-circle-line' : 'ri-edit-line'}`}></i>
                        </div>
                      </div>

                      {/* 专注模式按钮 - 正常样式 */}
                      <button
                        onClick={(e: React.MouseEvent) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setFocusMode(!focusMode);
                        }}
                        className={`px-2.5 py-1 rounded-md transition-all duration-200 mobile-focus-button min-h-touch min-w-touch touch-manipulation relative z-10 ${focusMode
                          ? 'bg-info/10 text-info-text'
                          : 'text-ink-2 hover:bg-brand/10 hover:text-brand-text'
                        }`}
                        title={focusMode ? '退出专注模式' : '进入专注模式'}
                        type="button"
                        style={{ pointerEvents: 'auto' }}
                      >
                        <i className="ri-focus-3-line text-sm"></i>
                      </button>
                    </div>
                  </div>

                </div>

                {/* 区域2：工具栏 - Grid第2行，专注模式可隐藏，减小间距 */}
                <div
                  className={`px-4 py-0 transition-all duration-300 ${focusMode ? 'focus-mode-hidden' : 'opacity-100'}`}
                  style={{
                    gridRow: '2',
                    display: focusMode ? 'none' : 'block'
                  }}
                >
                  <div className="pb-0 border-b border-line-subtle/60 relative z-30">
                    {editorLoaded && editorRef.current ? (
                      <MarkdownToolbar editor={editorRef.current} onAiAction={showAiWriting ? startAiWriting : undefined} />
                    ) : editorLoadFailed ? (
                      <div className="min-h-touch py-1 flex flex-wrap items-center justify-center gap-2 text-warning-text text-sm" role="alert">
                        <span>{t('writing.editor_fallback', { defaultValue: '编辑器加载失败，已切换到纯文本编辑（内容不受影响）' })}</span>
                        <button
                          type="button"
                          className="min-h-touch px-3 rounded-md border border-warning/50 hover:bg-warning/10 transition-colors"
                          onClick={() => { setEditorLoadFailed(false); setEditorAttempt((a) => a + 1); }}
                        >
                          {t('retry', { defaultValue: '重试' })}
                        </button>
                        {showAiWriting && (
                        <button
                          type="button"
                          className="min-h-touch px-3 rounded-md border border-brand/50 text-brand-text hover:bg-brand/10 transition-colors inline-flex items-center gap-1"
                          onClick={() => startAiWriting('polish')}
                        >
                          <i className="ri-sparkling-line" aria-hidden="true"></i>
                          {t('ai.writing_polish', { defaultValue: 'AI 润色（选区/全文）' })}
                        </button>
                        )}
                      </div>
                    ) : (
                      <div className="min-h-touch flex items-center justify-center text-ink-3 text-sm">
                        {t('writing.editor_loading')}
                      </div>
                    )}
                  </div>
                </div>

                {/* 区域3：标签区域 - Grid第3行，减小高度和间距 */}
                <div className="px-4 py-0" style={{ gridRow: '3' }}>
                  <div className="flex items-center gap-1 sm:gap-2 pb-0 border-b border-line-subtle/60 min-h-[32px]">
                    <TagManager tags={tags} setTags={(v) => { markTouched('tags'); setTags(v); }} />
                  </div>
                </div>

                {/* 区域4：标题区域 - Grid第4行，减小高度和间距 */}
                <div className="px-4 py-0" style={{ gridRow: '4' }}>
                  <div className="min-h-[28px] flex items-center">
                    <ArticleInfoEditor title={title} setTitle={(v) => { markTouched('title'); setTitle(v); }} summary={summary} content={content}
                    setSummary={(v) => { markTouched('summary'); setSummarySource('manual'); setSummary(v); }}
                    onAiSummary={(v) => { markTouched('summary'); setSummarySource('ai'); setSummary(v); }}
                    cover={cover}
                    onCoverChange={(v, src) => { setCover(v); setCoverSource(src); setCoverTouched(true); }} />
                  </div>
                </div>

                {/* 编辑器和预览区域 - Grid第5行，占据剩余空间 */}
                <div
                  className={`${preview === 'comparison' ? "flex flex-col lg:flex-row" : ""} relative overflow-hidden`}
                  style={{
                    gridRow: '5',
                    minHeight: '0' // 重要：允许Grid子项收缩
                  }}
                >
                  {/* 编辑器区域 */}
                  <div
                    className={`${preview === 'preview' ? "hidden" : ""} ${preview === 'comparison' ? "w-full h-1/2 lg:w-1/2 lg:h-full" : "w-full h-full"} relative overflow-hidden`}
                    onDragOver={dragDropHandlers.handleDragOver}
                    onDragLeave={dragDropHandlers.handleDragLeave}
                    onDrop={dragDropHandlers.handleDrop}
                    onPaste={handlePasteProxy}
                  >
                    {/* 拖放提示 - 不影响布局 */}
                    {dragDropHandlers.isDragging && (
                      <div className="absolute inset-0 z-50 flex items-center justify-center bg-brand/10 backdrop-blur-sm border-2 border-dashed border-brand/60 rounded-lg pointer-events-none">
                        <div className="text-center">
                          <i className="ri-upload-cloud-2-line text-4xl text-brand-text mb-2"></i>
                          <p className="text-brand-text font-medium">{t('upload.drop_files_here')}</p>
                        </div>
                      </div>
                    )}

                    {showAiWriting && hasSelection && !aiRequest && preview !== 'preview' && (
                      <button
                        type="button"
                        onClick={() => startAiWriting('polish')}
                        className="absolute bottom-4 right-4 z-40 min-h-touch px-3.5 rounded-full bg-brand text-white text-sm font-medium shadow-enhanced-lg inline-flex items-center gap-1.5 hover:bg-brand-hover transition-colors"
                      >
                        <i className="ri-sparkling-line" aria-hidden="true"></i>
                        {t('ai.writing_polish_short', { defaultValue: 'AI 润色' })}
                      </button>
                    )}
                    <div key={editorAttempt} className="w-full h-full">
                      {editorLoadFailed ? (
                        <textarea
                          ref={fallbackTextareaRef}
                          value={content}
                          onChange={(e) => handleContentChange(e.target.value)}
                          onPaste={handleFallbackPaste}
                          placeholder={t('content.writing_placeholder', { defaultValue: '开始写作…' })}
                          aria-label={t('writing.title', { defaultValue: '写作' })}
                          className="w-full h-full resize-none bg-transparent p-4 font-mono text-sm leading-relaxed text-ink outline-none"
                        />
                      ) : (
                      <Editor
                        onMount={(editor, monaco) => {
                          setMonacoInstance(monaco);
                          editorRef.current = editor;
                          setEditorLoaded(true);
                          (editor as any).onDidChangeCursorSelection((e: any) => {
                            setHasSelection(!!e?.selection && !e.selection.isEmpty());
                          });
                          configureEditorWithHistory(editor);

                          // 定义透明主题
                          monaco.editor.defineTheme('transparent-light', {
                            base: 'vs',
                            inherit: true,
                            rules: [],
                            colors: {
                              'editor.background': '#00000000',
                              'editor.lineHighlightBackground': '#00000000',
                              'editorLineNumber.foreground': TOKENS.textDisabled,
                              'editorLineNumber.activeForeground': TOKENS.text3,
                              'editorGutter.background': '#00000000',
                              'editorWidget.background': '#00000000',
                              'editorWidget.border': '#00000000',
                              'editorHoverWidget.background': TOKENS.surface,
                              'editorSuggestWidget.background': TOKENS.surface,
                              // 移除焦点边框 - 关键设置
                              'focusBorder': '#00000000',
                              // 光标配置 - 使用醒目的蓝色
                              'editorCursor.foreground': TOKENS.brand,
                              'editorCursor.background': TOKENS.surface,
                              // Minimap透明配置
                              'minimap.background': '#00000000',
                              'minimapSlider.background': 'rgba(0, 111, 206, 0.1)',
                              'minimapSlider.hoverBackground': 'rgba(0, 111, 206, 0.2)',
                              'minimapSlider.activeBackground': 'rgba(0, 111, 206, 0.3)',
                            }
                          });

                          monaco.editor.defineTheme('transparent-dark', {
                            base: 'vs-dark',
                            inherit: true,
                            rules: [],
                            colors: {
                              'editor.background': '#00000000',
                              'editor.lineHighlightBackground': '#00000000',
                              'editorLineNumber.foreground': TOKENS.text3,
                              'editorLineNumber.activeForeground': TOKENS.textDisabled,
                              'editorGutter.background': '#00000000',
                              'editorWidget.background': '#00000000',
                              'editorWidget.border': '#00000000',
                              'editorHoverWidget.background': TOKENS.surfaceElevatedDark,
                              'editorSuggestWidget.background': TOKENS.surfaceElevatedDark,
                              // 移除焦点边框 - 关键设置
                              'focusBorder': '#00000000',
                              // 光标配置 - 使用醒目的蓝色
                              'editorCursor.foreground': TOKENS.brand,
                              'editorCursor.background': TOKENS.ink,
                              // Minimap透明配置
                              'minimap.background': '#00000000',
                              'minimapSlider.background': 'rgba(0, 111, 206, 0.1)',
                              'minimapSlider.hoverBackground': 'rgba(0, 111, 206, 0.2)',
                              'minimapSlider.activeBackground': 'rgba(0, 111, 206, 0.3)',
                            }
                          });

                          // 应用透明主题
                          const theme = colorMode === "dark" ? "transparent-dark" : "transparent-light";
                          monaco.editor.setTheme(theme);

                          // 动态设置编辑器容器样式
                          setTimeout(() => {
                            const editorElement = document.querySelector('.monaco-editor');
                            if (editorElement) {
                              (editorElement as HTMLElement).style.backgroundColor = 'transparent';
                              // 查找并设置所有相关元素为透明
                              const backgrounds = editorElement.querySelectorAll('.monaco-editor-background, .view-overlays, .margin, .monaco-scrollable-element, .view-lines');
                              backgrounds.forEach((el: Element) => {
                                (el as HTMLElement).style.backgroundColor = 'transparent';
                              });

                              // 强制设置Minimap背景透明
                              const minimapElements = editorElement.querySelectorAll('.minimap, .minimap-background');
                              minimapElements.forEach((el: Element) => {
                                (el as HTMLElement).style.backgroundColor = 'transparent !important';
                                (el as HTMLElement).style.background = 'transparent !important';
                              });
                            }
                          }, 100);
                        }}
                        height="100%"
                        width="100%"
                        defaultLanguage="markdown"
                        value={content}
                        onChange={(data, _) => handleContentChange(data)}
                        theme={colorMode === "dark" ? "transparent-dark" : "transparent-light"}
                        options={{
                          wordWrap: "on",
                          fontSize: focusMode ? 16 : 14,
                          lineNumbers: focusMode ? "off" : "on",
                          lineNumbersMinChars: 3,
                          minimap: { enabled: !focusMode },
                          scrollBeyondLastLine: false,
                          automaticLayout: true,
                          overviewRulerLanes: 0,
                          hideCursorInOverviewRuler: true,
                          overviewRulerBorder: false,
                          // 光标配置 - 确保光标可见和闪烁
                          cursorStyle: 'line',
                          cursorWidth: 2,
                          cursorBlinking: 'blink',
                          cursorSmoothCaretAnimation: true,
                          scrollbar: {
                            verticalScrollbarSize: 8,
                            horizontalScrollbarSize: 8,
                            alwaysConsumeMouseWheel: false
                          },
                          padding: {
                            top: focusMode ? 30 : 15,
                            bottom: 0, // 完全移除底部padding
                            left: focusMode ? 20 : 10,
                            right: focusMode ? 20 : 10
                          },
                        }}
                      />
                      )}
                    </div>
                  </div>

                  {/* 预览区域 */}
                  {preview !== 'edit' && (
                    <div className={`${preview === 'comparison' ? "w-full h-1/2 border-t lg:w-1/2 lg:h-full lg:border-t-0 lg:border-l border-line-subtle/60" : "w-full h-full"}`}>
                      <div
                        ref={previewRef}
                        onScroll={handlePreviewScroll}
                        className="h-full overflow-auto p-4 [&_a]:break-all [&_a]:max-w-full"
                      >
                        <Markdown content={content ? content : `> ${t('content.writing_placeholder')}`} />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* 右侧功能面板 - 与其他页面侧边栏样式统一 */}
            <div className="w-full lg:w-[280px] lg:flex-shrink-0 writing-sidebar">
              <div className={`${sidebarGlassClass} rounded-2xl shadow-enhanced border border-line-subtle/60 overflow-hidden flex flex-col mobile-function-panel`}
                style={{
                  height: 'calc(100dvh - 96px)', // 与左侧编辑器完全相同的高度（窄屏由 CSS 改 auto）
                  minHeight: 'min(480px, calc(100dvh - 96px))',
                }}
              >
                {/* 高级工具区域 - 移除背景颜色 */}
                <div className="p-2.5 sm:p-3 flex-shrink-0 border-b border-line-subtle/60">
                  <div className="flex items-center mb-2 sm:mb-3">
                    <div className="w-5 h-5 bg-brand/10 rounded-lg flex items-center justify-center mr-1.5 shadow-sm">
                      <i className="ri-tools-fill text-xs text-brand-text"></i>
                    </div>
                    <h3 className="font-medium text-ink text-xs sm:text-sm">{t('writing.advanced_tools.title')}</h3>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-2 gap-1.5 sm:gap-2 mobile-tool-grid">
                    <button
                      onClick={() => setDraftDialogOpen(true)}
                      className="flex flex-col items-center justify-center p-1.5 sm:p-2 bg-surface-secondary/70 backdrop-blur-sm rounded-lg hover:bg-brand/10 transition-all duration-200 border border-line-subtle/60 hover:border-brand/40 mobile-tool-button min-h-touch touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                    >
                      <i className="ri-draft-fill text-sm sm:text-base text-brand-text mb-0.5"></i>
                      <span className="text-xs text-ink-2 font-medium">{t('writing.advanced_tools.draft')}</span>
                    </button>

                    <button
                      onClick={() => setHistoryDialogOpen(true)}
                      className="flex flex-col items-center justify-center p-1.5 sm:p-2 bg-surface-secondary/70 backdrop-blur-sm rounded-lg hover:bg-brand/10 transition-all duration-200 border border-line-subtle/60 hover:border-brand/40 mobile-tool-button min-h-touch touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                    >
                      <i className="ri-history-fill text-sm sm:text-base text-brand-text mb-0.5"></i>
                      <span className="text-xs text-ink-2 font-medium">{t('writing.advanced_tools.history')}</span>
                    </button>

                    <button
                      onClick={manualSaveHistory}
                      className="flex flex-col items-center justify-center p-1.5 sm:p-2 bg-surface-secondary/70 backdrop-blur-sm rounded-lg hover:bg-brand/10 transition-all duration-200 border border-line-subtle/60 hover:border-brand/40 mobile-tool-button min-h-touch touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                    >
                      <i className="ri-save-fill text-sm sm:text-base text-brand-text mb-0.5"></i>
                      <span className="text-xs text-ink-2 font-medium">{t('writing.advanced_tools.snapshot')}</span>
                    </button>

                    <button
                      onClick={() => setFileSelectorOpen(true)}
                      className="flex flex-col items-center justify-center p-1.5 sm:p-2 bg-surface-secondary/70 backdrop-blur-sm rounded-lg hover:bg-brand/10 transition-all duration-200 border border-line-subtle/60 hover:border-brand/40 mobile-tool-button min-h-touch touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                    >
                      <i className="ri-file-add-fill text-sm sm:text-base text-brand-text mb-0.5"></i>
                      <span className="text-xs text-ink-2 font-medium">{t('writing.advanced_tools.files')}</span>
                    </button>

                    <button
                      onClick={() => setShowTemplateDialog(true)}
                      className="flex flex-col items-center justify-center p-1.5 sm:p-2 bg-surface-secondary/70 backdrop-blur-sm rounded-lg hover:bg-brand/10 transition-all duration-200 border border-line-subtle/60 hover:border-brand/40 mobile-tool-button min-h-touch touch-manipulation focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                    >
                      <i className="ri-layout-fill text-sm sm:text-base text-brand-text mb-0.5"></i>
                      <span className="text-xs text-ink-2 font-medium">{t('writing.advanced_tools.templates')}</span>
                    </button>

                  </div>
                </div>

                {/* 发布设置区域 - 移除背景颜色 */}
                <div className="p-2.5 sm:p-3 flex-1 flex flex-col mobile-publish-settings overflow-y-auto">
                  <div className="flex items-center mb-2 sm:mb-3">
                    <div className="w-5 h-5 bg-brand/10 rounded-lg flex items-center justify-center mr-1.5 shadow-sm">
                      <i className="ri-settings-3-fill text-xs text-brand-text"></i>
                    </div>
                    <h3 className="font-medium text-ink text-xs sm:text-sm">{t('writing.publish_settings.title')}</h3>
                  </div>

                  {/* 均匀分布的设置区域 */}
                  <div className="flex-1 flex flex-col space-y-2.5">
                    {/* 别名设置卡片 */}
                    <div className="bg-surface-secondary/70 rounded-lg p-2.5 shadow-sm flex-1 min-h-0 flex flex-col justify-center">
                      <label className="text-xs font-medium text-ink-2 flex items-center mb-1.5">
                        <i className="ri-link mr-1.5 text-brand-text"></i>
                        <span className="hidden sm:inline">{t('writing.publish_settings.alias')}</span>
                        <span className="sm:hidden">{t('writing.publish_settings.alias_short')}</span>
                      </label>
                      <input
                        type="text"
                        value={alias}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => { markTouched('alias'); setAlias(e.target.value); }}
                        placeholder="about"
                        className="w-full px-2.5 py-1.5 sm:py-2 text-sm sm:text-base border border-line rounded-lg bg-surface text-ink placeholder:text-ink-disabled focus:ring-2 focus:ring-brand/30 focus:border-brand mobile-publish-input min-h-touch touch-manipulation"
                      />
                    </div>

                    {/* 可见性设置卡片 */}
                    <div className="bg-surface-secondary/70 rounded-lg p-2.5 shadow-sm flex-1 min-h-0 flex flex-col justify-center">
                      <div className="space-y-1">
                        <label className="flex items-center justify-between min-h-touch cursor-pointer">
                          <span className="text-xs text-ink-2 flex items-center">
                            <i className="ri-eye-close-line mr-1.5 text-brand-text text-sm"></i>
                            <span className="hidden sm:inline">{t('writing.publish_settings.private')}</span>
                            <span className="sm:hidden">{t('writing.publish_settings.private_short')}</span>
                          </span>
                          <input
                            type="checkbox"
                            checked={draft}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) => { markTouched('draft'); setDraft(e.target.checked); }}
                            className="w-5 h-5 shrink-0 rounded border-line accent-brand focus:ring-2 focus:ring-brand/50"
                          />
                        </label>

                        <label className="flex items-center justify-between min-h-touch cursor-pointer">
                          <span className="text-xs text-ink-2 flex items-center">
                            <i className="ri-list-settings-line mr-1.5 text-brand-text text-sm"></i>
                            <span className="hidden sm:inline">{t('writing.publish_settings.listed')}</span>
                            <span className="sm:hidden">{t('writing.publish_settings.listed_short')}</span>
                          </span>
                          <input
                            type="checkbox"
                            checked={listed}
                            onChange={(e: React.ChangeEvent<HTMLInputElement>) => { markTouched('listed'); setListed(e.target.checked); }}
                            className="w-5 h-5 shrink-0 rounded border-line accent-brand focus:ring-2 focus:ring-brand/50"
                          />
                        </label>
                      </div>
                    </div>

                    {/* 发布时间卡片 */}
                    <div className="bg-surface-secondary/70 rounded-lg p-2.5 shadow-sm flex-1 min-h-0 flex flex-col justify-center">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-xs font-medium text-ink-2 flex items-center">
                          <i className="ri-calendar-fill mr-1.5 text-brand-text text-sm"></i>
                          <span className="hidden sm:inline">{t('publish_time')}</span>
                          <span className="sm:hidden">{t('time.label')}</span>
                        </span>
                      </div>
                      <input
                        type="datetime-local"
                        value={createdAt ? new Date(createdAt.getTime() - createdAt.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) => { markTouched('createdAt'); setCreatedAt(e.target.value ? new Date(e.target.value) : undefined); }}
                        className="w-full min-h-touch px-2.5 py-1.5 text-xs border border-line rounded-lg bg-surface text-ink text-left focus:ring-2 focus:ring-brand/30 focus:border-brand"
                      />
                    </div>

                    {/* 操作按钮卡片 - brand 主操作 */}
                    <div className="bg-brand/5 rounded-lg p-2.5 shadow-sm flex-1 min-h-0">
                      <div className="h-full flex flex-col justify-center">
                        <button
                          onClick={publishButton}
                          disabled={publishing}
                          className="w-full bg-brand hover:bg-brand-hover active:bg-brand-active disabled:bg-ink-disabled text-white py-2.5 sm:py-3 rounded-lg font-medium transition-all duration-200 flex items-center justify-center space-x-2 text-sm sm:text-base mobile-publish-button min-h-[48px] touch-manipulation shadow-sm hover:shadow-md"
                        >
                          {publishing ? (
                            <>
                              <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                              <span>发布中...</span>
                            </>
                          ) : (
                            <>
                              <i className="ri-send-plane-fill text-sm sm:text-base"></i>
                              <span>{t('writing.publish_settings.publish_button')}</span>
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 窄屏固定操作栏（P1：发布区屏外）：编辑器占满首屏时发布按钮
              原本在右侧面板底部、要滚过整个编辑器才够得着；窄屏 sticky
              底栏常驻保存状态/私密切换/发布，桌面端隐藏（面板内已有）。 */}
          <div className="sticky bottom-2 z-40 mt-3 lg:hidden">
            <div className={`${sidebarGlassClass} rounded-2xl shadow-enhanced-lg border border-line-subtle/60 px-3 py-2 flex items-center gap-3`} style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
              <span className="text-xs text-ink-3 shrink-0" aria-live="polite">{saveStatus}</span>
              <label className="flex items-center gap-1.5 text-xs text-ink-2 shrink-0 min-h-touch cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => { markTouched('draft'); setDraft(e.target.checked); }}
                  className="w-5 h-5 rounded border-line accent-brand"
                />
                {t('writing.publish_settings.private_short', { defaultValue: '私密' })}
              </label>
              <button
                onClick={publishButton}
                disabled={publishing}
                className="flex-1 bg-brand hover:bg-brand-hover active:bg-brand-active disabled:bg-ink-disabled text-white py-2.5 rounded-lg font-medium transition-all duration-200 flex items-center justify-center space-x-2 text-sm min-h-[48px] touch-manipulation shadow-sm"
              >
                {publishing ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    <span>发布中...</span>
                  </>
                ) : (
                  <>
                    <i className="ri-send-plane-fill text-sm"></i>
                    <span>{t('writing.publish_settings.publish_button')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </PageContainer>

      {/* 对话框组件 */}
      {/* AI 写作优化抽屉：预览接受才替换 */}
      <AiWritingDrawer
        request={aiRequest}
        onClose={() => setAiRequest(null)}
        onAccept={(result) => applyAiResult(result, 'replace')}
        onInsert={(result) => applyAiResult(result, 'insert')}
        onApplyTitle={(v) => { markTouched('title'); setTitle(v); }}
        onApplyTags={(picked) => {
          markTouched('tags');
          const merged = [...parseTags(latestRef.current.tags), ...picked.filter((x) => !parseTags(latestRef.current.tags).includes(x))];
          setTags(merged.join(', '));
        }}
      />

      {/* 历史记录对话框 */}
      <HistoryDialog
        isOpen={historyDialogOpen}
        onClose={() => setHistoryDialogOpen(false)}
        history={history}
        onRestore={restoreHistory}
        onDelete={deleteHistoryItem}
        onClear={clearHistory}
      />

      {/* 草稿管理对话框 */}
      <DraftDialog
        isOpen={draftDialogOpen}
        onClose={() => setDraftDialogOpen(false)}
        drafts={drafts}
        onLoad={loadDraftContent}
        onDelete={deleteDraft}
        onClear={clearAllDrafts}
        onSaveCurrent={saveCurrentAsDraft}
      />

      {/* 文件选择弹窗 */}
      <FileSelectorDialog
        isOpen={fileSelectorOpen}
        onClose={() => setFileSelectorOpen(false)}
        onSelect={(files) => setSelectedFiles(files)}
        multiple
        allowedTypes={undefined} // 后续可根据需要传递类型
        title={t('files.select_title')}
      />

      {/* 模板对话框 - 重新设计 */}
      {showTemplateDialog && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-modal">
          <div className="glass-layer-3 rounded-2xl shadow-enhanced-2xl p-4 max-w-5xl w-full mx-4 max-h-[80vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-semibold text-ink">{t('templates.select_title')}</h3>
              <div className="flex items-center space-x-3">
                <button
                  onClick={() => setShowSaveTemplateForm(!showSaveTemplateForm)}
                  className="min-h-touch px-3 py-1.5 text-sm bg-brand text-white rounded-lg hover:bg-brand-hover active:bg-brand-active transition-colors"
                >
                  <i className="ri-add-line mr-1"></i>
                  保存模板
                </button>
                <button
                  onClick={() => setShowTemplateDialog(false)}
                  className="min-w-touch min-h-touch flex items-center justify-center rounded-lg text-ink-3 hover:text-ink hover:bg-brand/10 transition-colors" aria-label={t('close', { defaultValue: '关闭' })}
                >
                  <i className="ri-close-line text-xl"></i>
                </button>
              </div>
            </div>

            {/* 保存自定义模板表单 */}
            {showSaveTemplateForm && (
              <div className="mb-6 p-4 bg-brand/5 rounded-lg border border-brand/20">
                <h4 className="text-sm font-medium text-ink mb-3">{t('writing.save_template_title')}</h4>
                <div className="flex items-center space-x-3">
                  <input
                    type="text"
                    value={newTemplateName}
                    onChange={(e) => setNewTemplateName(e.target.value)}
                    placeholder={t('writing.template_name_placeholder')}
                    className="flex-1 min-w-0 min-h-touch px-3 py-2 text-sm border border-line rounded-lg bg-surface text-ink placeholder:text-ink-disabled focus:ring-2 focus:ring-brand/30 focus:border-brand"
                  />
                  <button
                    onClick={saveCustomTemplate}
                    disabled={!newTemplateName.trim()}
                    className="min-h-touch px-4 py-2 text-sm bg-brand text-white rounded-lg hover:bg-brand-hover active:bg-brand-active disabled:bg-ink-disabled disabled:cursor-not-allowed transition-colors"
                  >
                    保存
                  </button>
                  <button
                    onClick={() => {
                      setShowSaveTemplateForm(false);
                      setNewTemplateName('');
                    }}
                    className="min-h-touch px-4 py-2 text-sm bg-surface-secondary text-ink-2 border border-line-subtle rounded-lg hover:bg-brand/10 hover:text-brand-text transition-colors"
                  >
                    取消
                  </button>
                </div>
                <p className="text-xs text-ink-3 mt-2">
                  请先在编辑器中选择要保存为模板的文本，然后输入模板名称并保存
                </p>
              </div>
            )}

            {/* 自定义模板区域 */}
            {customTemplates.length > 0 && (
              <div className="mb-6">
                <h4 className="text-sm font-medium text-ink mb-3 flex items-center">
                  <i className="ri-star-line mr-2 text-warning-text"></i>
                  我的模板
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {customTemplates.map((template, index) => (
                    <div
                      key={index}
                      className="group relative p-4 border border-line-subtle rounded-lg hover:border-brand/50 hover:bg-brand/5 cursor-pointer transition-all"
                      onClick={() => {
                        insertEditorText(template.content);
                        setShowTemplateDialog(false);
                      }}
                    >
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center">
                          <i className="ri-file-text-line text-xl text-brand-text mr-2"></i>
                          <h5 className="font-medium text-ink text-sm">{template.name}</h5>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteCustomTemplate(index);
                          }}
                          className="min-w-touch min-h-touch -my-2 -mr-2 flex items-center justify-center rounded-lg opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100 text-danger-text hover:bg-danger/10 transition-opacity"
                          title={t('templates.delete_title')}
                        >
                          <i className="ri-delete-bin-line text-sm"></i>
                        </button>
                      </div>
                      <p className="text-sm text-ink-3 line-clamp-2">
                        {template.content.substring(0, 60)}...
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 预设模板区域 */}
            <div>
              <h4 className="text-sm font-medium text-ink mb-3 flex items-center">
                <i className="ri-layout-grid-line mr-2 text-brand-text"></i>
                {t('templates.preset')}
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {/* 文章模板 */}
              <div
                onClick={() => {
                  const template = `# ${t('templates.article.template_title')}

## ${t('templates.article.introduction')}
${t('templates.article.introduction_content')}

## ${t('templates.article.main_content')}

### ${t('templates.article.first_part')}
${t('templates.article.content_description')}

### ${t('templates.article.second_part')}
${t('templates.article.content_description')}

## ${t('templates.article.summary')}
${t('templates.article.summary_content')}
`;
                  insertEditorText(template);
                  setShowTemplateDialog(false);
                }}
                className="p-4 border border-line-subtle rounded-lg hover:border-brand/50 hover:bg-brand/5 cursor-pointer transition-all"
              >
                <div className="flex items-center mb-3">
                  <i className="ri-article-line text-2xl text-brand-text mr-3"></i>
                  <h4 className="font-medium text-ink">{t('templates.article.title')}</h4>
                </div>
                <p className="text-sm text-ink-3">{t('templates.article.description')}</p>
              </div>

              {/* 技术文档模板 */}
              <div
                onClick={() => {
                  const template = `# ${t('templates.technical.template_title')}

## ${t('templates.technical.overview')}
${t('templates.technical.overview_content')}

## ${t('templates.technical.requirements')}
${t('templates.technical.requirements_content')}

## ${t('templates.technical.installation')}
\`\`\`bash
${t('templates.technical.installation_content')}
\`\`\`

## ${t('templates.technical.usage')}
\`\`\`javascript
${t('templates.technical.usage_comment')}
${t('templates.technical.usage_function')}
\`\`\`

## ${t('templates.technical.api_docs')}
### ${t('templates.technical.method_name')}
- ${t('templates.technical.parameters')}
- ${t('templates.technical.returns')}

## ${t('templates.technical.faq')}
${t('templates.technical.question')}
${t('templates.technical.answer')}
`;
                  insertEditorText(template);
                  setShowTemplateDialog(false);
                }}
                className="p-4 border border-line-subtle rounded-lg hover:border-brand/50 hover:bg-brand/5 cursor-pointer transition-all"
              >
                <div className="flex items-center mb-3">
                  <i className="ri-code-line text-2xl text-brand-text mr-3"></i>
                  <h4 className="font-medium text-ink">{t('templates.technical.title')}</h4>
                </div>
                <p className="text-sm text-ink-3">{t('templates.technical.description')}</p>
              </div>

              {/* 日记模板 */}
              <div
                onClick={() => {
                  const today = new Date().toLocaleDateString(i18n.language);
                  const template = `# ${today} ${t('templates.diary.template_title')}

## ${t('templates.diary.weather')}
${t('templates.diary.weather_content')}

## ${t('templates.diary.mood')}
${t('templates.diary.mood_content')}

## ${t('templates.diary.events')}
${t('templates.diary.events_content')}

## ${t('templates.diary.thoughts')}
${t('templates.diary.thoughts_content')}

## ${t('templates.diary.plans')}
${t('templates.diary.plans_content')}
`;
                  insertEditorText(template);
                  setShowTemplateDialog(false);
                }}
                className="p-4 border border-line-subtle rounded-lg hover:border-brand/50 hover:bg-brand/5 cursor-pointer transition-all"
              >
                <div className="flex items-center mb-3">
                  <i className="ri-calendar-line text-2xl text-brand-text mr-3"></i>
                  <h4 className="font-medium text-ink">{t('templates.diary.title')}</h4>
                </div>
                <p className="text-sm text-ink-3">{t('templates.diary.description')}</p>
              </div>

              {/* 会议记录模板 */}
              <div
                onClick={() => {
                  const today = new Date().toLocaleDateString(i18n.language);
                  const template = `# ${t('templates.meeting.template_title')} - ${today}

## ${t('templates.meeting.info')}
- **${t('templates.meeting.time')}**：${today}
- **${t('templates.meeting.location')}**：
- **${t('templates.meeting.host')}**：
- **${t('templates.meeting.attendees')}**：

## ${t('templates.meeting.agenda')}
1. ${t('templates.meeting.agenda_item1')}
2. ${t('templates.meeting.agenda_item2')}

## ${t('templates.meeting.discussion')}
### ${t('templates.meeting.agenda_item1')}
${t('templates.meeting.discussion_content')}

### ${t('templates.meeting.agenda_item2')}
${t('templates.meeting.discussion_content')}

## ${t('templates.meeting.decisions')}
${t('templates.meeting.decisions_content')}

## ${t('templates.meeting.action_items')}
${t('templates.meeting.action_items_content')}

## ${t('templates.meeting.next_meeting')}
${t('templates.meeting.next_meeting_content')}
`;
                  insertEditorText(template);
                  setShowTemplateDialog(false);
                }}
                className="p-4 border border-line-subtle rounded-lg hover:border-brand/50 hover:bg-brand/5 cursor-pointer transition-all"
              >
                <div className="flex items-center mb-3">
                  <i className="ri-team-line text-2xl text-brand-text mr-3"></i>
                  <h4 className="font-medium text-ink">{t('templates.meeting.title')}</h4>
                </div>
                <p className="text-sm text-ink-3">{t('templates.meeting.description')}</p>
              </div>

              {/* 表格模板 */}
              <div
                onClick={() => {
                  const template = `| 表头1 | 表头2 | 表头3 |
| --- | --- | --- |
| 内容1 | 内容2 | 内容3 |
| 内容4 | 内容5 | 内容6 |
`;
                  insertEditorText(template);
                  setShowTemplateDialog(false);
                }}
                className="p-4 border border-line-subtle rounded-lg hover:border-brand/50 hover:bg-brand/5 cursor-pointer transition-all"
              >
                <div className="flex items-center mb-3">
                  <i className="ri-table-line text-2xl text-brand-text mr-3"></i>
                  <h4 className="font-medium text-ink">{t('templates.table_template')}</h4>
                </div>
                <p className="text-sm text-ink-3">标准表格结构，3列示例</p>
              </div>

              {/* 代码块模板 */}
              <div
                onClick={() => {
                  const template = `\`\`\`javascript
// 代码示例
function hello() {
  console.log("Hello World!");
}

// 调用函数
hello();
\`\`\`
`;
                  insertEditorText(template);
                  setShowTemplateDialog(false);
                }}
                className="p-4 border border-line-subtle rounded-lg hover:border-brand/50 hover:bg-brand/5 cursor-pointer transition-all"
              >
                <div className="flex items-center mb-3">
                  <i className="ri-code-s-slash-line text-2xl text-brand-text mr-3"></i>
                  <h4 className="font-medium text-ink">{t('templates.code_template')}</h4>
                </div>
                <p className="text-sm text-ink-3">代码示例模板，支持语法高亮</p>
              </div>
            </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// 添加CSS动画样式
if (typeof document !== 'undefined') {
  const style = document.createElement('style');
  style.textContent = `
    @keyframes fade-in {
      from { opacity: 0; transform: translateY(-10px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .animate-fade-in {
      animation: fade-in 0.3s ease-out;
    }
  `;
  if (!document.head.querySelector('style[data-writing-animations]')) {
    style.setAttribute('data-writing-animations', 'true');
    document.head.appendChild(style);
  }
}

