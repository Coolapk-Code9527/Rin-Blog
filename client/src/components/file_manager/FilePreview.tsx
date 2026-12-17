import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FileItem } from '../../types/api';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneLight, oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
// xlsx/mammoth/epubjs/jszip 按文件类型动态导入（体感依赖批）：
// 此前静态导入让 FileManager 包背 1.3MB，预览图片也要下载表格/
// 电子书解析器。xlsx 为 npm 停更版（0.18.5），隔离在表格预览
// chunk 里，换库/升级不牵连其余预览路径。
import { headersWithAuth } from '../../utils/auth';
import { sanitizePreviewHtml } from '../../utils/sanitizeHtml';
import { PREVIEW_LIMITS, isPreviewTooLarge, truncatePreviewText, capSheetData } from '../../utils/filePreviewLimits';
import {
  MODAL_Z_INDEX,
  useModalKeyboard,
  useModalBodyLock
} from '../../utils/modal-config';

interface FilePreviewProps {
  files: FileItem[];
  current: number;
  onClose: () => void;
}

// HTML/docx 预览清洗：严格白名单重建（见 utils/sanitizeHtml），
// 堵黑名单绕过、mXSS、表单/iframe 与 class/style UI 劫持。
// 顶部信息栏文件大小格式化（纯呈现，无副作用）
function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let size = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && size >= 1024; i++) {
    size /= 1024;
    unit = units[i];
  }
  return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${unit}`;
}

export function FilePreview({ files, current, onClose }: FilePreviewProps) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(current);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  // 使用统一的键盘事件处理和body锁定
  useModalKeyboard(true, onClose);
  useModalBodyLock(true);

  // 统一声明file变量（可能为 undefined：所有 hooks 必须在此之后、早退之前无条件调用，
  // 原先 `if (!file) return` 夹在 hooks 中间，file 有无切换时 hooks 数量变化会直接崩）
  const file = files[index];
  const thumb = file?.thumbUrl || '';
  const orig = file?.url || '';

  // 复制链接相关state和格式
  const [copyMenuOpen, setCopyMenuOpen] = useState(false);
  const [copiedFormat, setCopiedFormat] = useState<string | null>(null);
  const copyFormats = [
    { key: 'url', label: t('files.copy_original_link'), value: orig },
    { key: 'markdown', label: 'Markdown', value: `[${file?.name || ''}](${orig})` },
    { key: 'html', label: 'HTML', value: `<a href="${orig}">${file?.name || ''}</a>` },
    { key: 'bbcode', label: 'BBCode', value: `[url=${orig}]${file?.name || ''}[/url]` },
  ];

  const mime = file?.mimeType || '';
  const fname = file?.name || '';
  const isImage = mime.startsWith('image/');
  const isVideo = mime.startsWith('video/');
  const isAudio = mime.startsWith('audio/');
  const isPDF = mime === 'application/pdf';
  // 支持更多文本/配置/代码类型
  const isText = mime.startsWith('text/') || mime === 'application/json' || mime === 'application/markdown' || /\.(md|markdown|yaml|yml|toml|ini|conf|txt)$/i.test(fname);
  const isExcel = /^(application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|application\/vnd\.ms-excel|text\/csv|text\/tsv)$/.test(mime) || /\.(xlsx|xls|csv|tsv)$/i.test(fname);
  const isDocx = mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || mime === 'application/msword' || /\.(docx|doc)$/i.test(fname);
  const isPPT = mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' || mime === 'application/vnd.ms-powerpoint' || /\.(pptx|ppt)$/i.test(fname);
  const isEPUB = mime === 'application/epub+zip' || /\.epub$/i.test(fname);
  const isCode = (mime.startsWith('text/') || /\.(md|markdown|yaml|yml|toml|ini|conf|js|ts|tsx|jsx|py|java|c|cpp|go|sh|json|css|scss|html)$/i.test(fname)) && /\.(js|ts|tsx|jsx|py|java|c|cpp|go|sh|json|css|scss|html|md|yaml|yml|toml|ini|conf)$/i.test(fname);
  const isHTML = mime === 'text/html' || /\.html?$/i.test(fname);
  const isZip = mime === 'application/zip' || /\.zip$/i.test(fname);

  // 大文件上限/截断提示（P1：大文件冻结）
  const [tooLarge, setTooLarge] = useState(false);
  const [truncationNotice, setTruncationNotice] = useState<string | null>(null);
  const fileId = file?.id;
  const fileUrl = file?.url;
  const fileSize = file?.size;

  // 文本内容状态
  const [textContent, setTextContent] = useState<string>('');
  const [textLoading, setTextLoading] = useState(false);
  const [textError, setTextError] = useState(false);

  // 表格预览（stale 守卫：快速切换时旧文件结果不得盖到新文件上，P1 内容错位）
  const [sheetData, setSheetData] = useState<any[][] | null>(null);
  useEffect(() => {
    setSheetData(null);
    if (!isExcel || !fileUrl) return;
    if (isPreviewTooLarge(fileSize, PREVIEW_LIMITS.sheetBytes)) { setTooLarge(true); return; }
    let cancelled = false;
    Promise.all([fetch(fileUrl).then(r => r.arrayBuffer()), import('xlsx')])
      .then(([buf, XLSX]) => {
        if (cancelled) return;
        const wb = XLSX.read(buf, { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const data = XLSX.utils.sheet_to_json(ws, { header: 1 }) as any[][];
        const capped = capSheetData(data);
        setSheetData(capped.rows);
        if (capped.truncated) {
          setTruncationNotice(t('files.preview_truncated_rows', {
            shown: capped.rows.length, total: capped.totalRows,
            defaultValue: `表格较大，仅显示前 ${capped.rows.length} 行（共 ${capped.totalRows} 行），完整内容请下载查看`,
          }));
        }
      })
      .catch(() => { if (!cancelled) setSheetData(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line
  }, [fileId, fileUrl, isExcel]);

  // docx预览
  const [docxHtml, setDocxHtml] = useState<string>('');
  useEffect(() => {
    setDocxHtml('');
    if (!isDocx || !fileUrl) return;
    if (isPreviewTooLarge(fileSize, PREVIEW_LIMITS.documentBytes)) { setTooLarge(true); return; }
    let cancelled = false;
    Promise.all([fetch(fileUrl).then(r => r.arrayBuffer()), import('mammoth')])
      .then(([buf, mammoth]) => mammoth.default.convertToHtml({ arrayBuffer: buf }))
      .then(res => { if (!cancelled) setDocxHtml(res.value); })
      .catch(() => { if (!cancelled) setDocxHtml(''); });
    return () => { cancelled = true; };
    // eslint-disable-next-line
  }, [fileId, fileUrl, isDocx]);

  // epub预览
  const epubContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isEPUB || !fileUrl || !epubContainerRef.current) return;
    if (isPreviewTooLarge(fileSize, PREVIEW_LIMITS.documentBytes)) { setTooLarge(true); return; }
    epubContainerRef.current.innerHTML = '';
    let book: any = null;
    let cancelled = false;
    // @ts-ignore epubjs 无类型声明
    import('epubjs').then((mod) => {
      if (cancelled || !epubContainerRef.current) return;
      const ePub = mod.default;
      book = ePub(fileUrl);
      book.renderTo(epubContainerRef.current, { width: '100%', height: 500 });
    }).catch(() => { /* 加载失败保留空容器，用户可下载查看 */ });
    return () => { cancelled = true; try { book?.destroy?.(); } catch { /* 已卸载 */ } };
    // eslint-disable-next-line
  }, [fileId, fileUrl, isEPUB]);

  // zip预览：只列条目名，点下载才解压单个文件（旧版全量解压所有条目
  // 成 blob，大包直接冻结/爆内存）
  const [zipEntries, setZipEntries] = useState<{ name: string; entry: any }[] | null>(null);
  useEffect(() => {
    setZipEntries(null);
    if (!isZip || !fileUrl) return;
    if (isPreviewTooLarge(fileSize, PREVIEW_LIMITS.documentBytes)) { setTooLarge(true); return; }
    let cancelled = false;
    Promise.all([fetch(fileUrl).then(r => r.blob()), import('jszip')])
      .then(([blob, JSZip]) => JSZip.default.loadAsync(blob))
      .then(zip => {
        if (cancelled) return;
        const entries = Object.keys(zip.files)
          .filter(name => !zip.files[name].dir)
          .map(name => ({ name, entry: zip.files[name] }));
        if (entries.length > PREVIEW_LIMITS.zipEntries) {
          setTruncationNotice(t('files.preview_truncated_entries', {
            shown: PREVIEW_LIMITS.zipEntries, total: entries.length,
            defaultValue: `压缩包条目较多，仅显示前 ${PREVIEW_LIMITS.zipEntries} 个（共 ${entries.length} 个）`,
          }));
        }
        setZipEntries(entries.slice(0, PREVIEW_LIMITS.zipEntries));
      })
      .catch(() => { if (!cancelled) setZipEntries(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line
  }, [fileId, fileUrl, isZip]);

  // 代码高亮主题
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const codeTheme = prefersDark ? oneDark : oneLight;

  // 索引只随 current（打开时定位）同步：旧版依赖 files 数组引用，
  // 父组件任何重渲染（toast/选中/上传进度）都会把预览重置回首个文件
  const prevCurrentRef = useRef(current);
  useEffect(() => {
    if (prevCurrentRef.current === current) return;
    prevCurrentRef.current = current;
    if (files.length === 0) return;
    let safeIndex = current;
    if (safeIndex >= files.length) safeIndex = files.length - 1;
    if (safeIndex < 0) safeIndex = 0;
    setIndex(safeIndex);
    setLoading(true);
    setError(false);
    // eslint-disable-next-line
  }, [current]);
  // 列表变短时钳制索引，避免越界
  useEffect(() => {
    if (files.length > 0 && index >= files.length) setIndex(files.length - 1);
  }, [files.length, index]);
  // 切换文件时清上限/截断提示（内容状态由各 fetch effect 清理）
  useEffect(() => {
    setTooLarge(false);
    setTruncationNotice(null);
    setCopyMenuOpen(false);
  }, [fileId]);

  // 定义导航函数（useCallback 稳定引用，避免键盘 effect 每渲染重订阅；空列表防 modulo NaN）
  const prev = useCallback(() => {
    if (files.length === 0) return;
    setIndex(i => (i - 1 + files.length) % files.length);
    setLoading(true);
    setError(false);
  }, [files.length]);

  const next = useCallback(() => {
    if (files.length === 0) return;
    setIndex(i => (i + 1) % files.length);
    setLoading(true);
    setError(false);
  }, [files.length]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // 检查是否有弹窗打开，如果有则不处理键盘事件
      if (document.querySelector('.ReactModal__Overlay')) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prev();
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        next();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, prev, next]);

  useEffect(() => {
    // 先清旧内容：切换文件后不得把上一个文件文本挂在新文件名下（错位）
    setTextContent('');
    setTextError(false);
    if (!isText || !fileUrl) { setTextLoading(false); return; }
    if (isPreviewTooLarge(fileSize, PREVIEW_LIMITS.textBytes)) {
      setTooLarge(true);
      setTextLoading(false);
      return;
    }
    let cancelled = false;
    const targetUrl = fileUrl;
    const targetMime = mime;
    setTextLoading(true);
    const applyText = (txt: string) => {
      if (cancelled) return;
      if (targetMime !== 'text/html' && /<!DOCTYPE html>/i.test(txt)) {
        setTextError(true);
        setTextContent(t('files.load_error', { error: 'File not found or permission denied' }));
      } else {
        const truncated = truncatePreviewText(txt);
        setTextContent(truncated.text);
        if (truncated.truncated) {
          setTruncationNotice(t('files.preview_truncated_text', {
            shown: truncated.text.length, total: truncated.totalChars,
            defaultValue: `文件较大，仅显示前 ${truncated.text.length} 字符（共 ${truncated.totalChars} 字符），完整内容请下载查看`,
          }));
        }
      }
      setTextLoading(false);
    };
    fetch(targetUrl)
      .then(async r => {
        if (!r.ok) throw new Error('fetch failed');
        applyText(await r.text());
      })
      .catch(async () => {
        if (cancelled) return;
        // fallback 到后端管理员代理（仅自有域名）
        try {
          const { endpoint } = await import('../../main');
          const proxyUrl = `${endpoint}/files/proxy?url=${encodeURIComponent(targetUrl)}`;
          const r = await fetch(proxyUrl, { headers: headersWithAuth() });
          applyText(await r.text());
        } catch {
          if (!cancelled) { setTextError(true); setTextLoading(false); }
        }
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line
  }, [fileId, fileUrl, isText]);

  // hooks 全部声明完毕后才允许早退
  if (!file) return (
    <div className="fixed inset-0 flex items-center justify-center bg-black/60 animate-fadeIn p-3 sm:p-6" style={{ zIndex: MODAL_Z_INDEX.PREVIEW }} onClick={onClose}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={t('files.load_error', { error: 'File not found or index error' })}
        className="flex w-full max-w-lg flex-col items-center justify-center gap-4 rounded-modal border border-line-subtle bg-surface p-6 text-center text-ink shadow-enhanced-2xl"
        onClick={e => e.stopPropagation()}
      >
        <i className="ri-file-3-line text-6xl text-error-text" aria-hidden="true"></i>
        <div className="font-medium">{t('files.load_error', { error: 'File not found or index error' })}</div>
        <button
          type="button"
          className="inline-flex min-h-touch min-w-touch items-center justify-center rounded-control bg-brand px-4 text-sm font-medium text-white transition-colors hover:bg-brand-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          onClick={onClose}
          aria-label={t('close')}
          title={t('close')}
        >
          {t('close')}
        </button>
      </div>
    </div>
  );

  // 下载原图
  const handleDownload = () => {
    if (!orig) return;
    const a = document.createElement('a');
    a.href = orig;
    a.download = file.name;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
  };

  // 新窗口打开
  const handleOpenNew = () => {
    if (!orig) return;
    window.open(orig, '_blank', 'noopener');
  };

  const handleCopy = async (format: string) => {
    const fmt = copyFormats.find(f => f.key === format);
    if (!fmt) return;
    try {
      await navigator.clipboard.writeText(fmt.value);
      setCopiedFormat(format);
      setTimeout(() => setCopiedFormat(null), 2000);
    } catch {
      setCopiedFormat('error');
      setTimeout(() => setCopiedFormat(null), 2000);
    }
    setCopyMenuOpen(false);
  };

  // ---- 统一预览布局（仅呈现层，功能逻辑不变）----
  // 同一文件只渲染一种主预览：此前 html 同时命中代码/HTML/文本、md/json
  // 同时命中代码/文本、csv 同时命中表格/文本，会多框叠加溢出。
  // 优先级 HTML 富文本 > 代码高亮 > 纯文本；加载中/失败时回落文本框显示状态。
  const sanitizedDocxHtml = useMemo(() => (docxHtml ? sanitizePreviewHtml(docxHtml) : ''), [docxHtml]);
  const sanitizedTextHtml = useMemo(
    () => (isHTML && textContent && !textError ? sanitizePreviewHtml(textContent) : ''),
    [isHTML, textContent, textError],
  );
  const showHTML = isHTML && !!textContent && !textError;
  const showCode = !isHTML && isCode && !!textContent && !textError;
  const showText = isText && !isExcel && !showHTML && !showCode;
  const showFallback = !isImage && !isVideo && !isAudio && !isPDF && !showText
    && !isExcel && !isDocx && !isPPT && !isEPUB && !isZip && !showCode && !showHTML;

  const ext = fname.includes('.') ? fname.split('.').pop()!.toUpperCase() : '';
  const typeLabel = ext || mime || '-';
  const fileIcon = isImage ? 'ri-image-2-line'
    : isVideo ? 'ri-video-line'
    : isAudio ? 'ri-music-2-line'
    : isPDF ? 'ri-file-pdf-2-line'
    : isExcel ? 'ri-file-excel-2-line'
    : isDocx ? 'ri-file-word-2-line'
    : isPPT ? 'ri-file-ppt-2-line'
    : isZip ? 'ri-archive-line'
    : isHTML || isCode ? 'ri-code-s-slash-line'
    : isText ? 'ri-file-text-line'
    : 'ri-file-3-line';

  // 按钮层级：下载=主操作(brand 填充)，打开/复制/关闭=次操作(control 描边)；
  // 本组件无删除入口（props 只有 files/current/onClose），不虚构删除按钮。
  const btnBase = 'inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface';
  const btnPrimary = `${btnBase} bg-brand text-white shadow-enhanced hover:bg-brand-hover active:bg-brand-active`;
  const btnSecondary = `${btnBase} border border-line-subtle bg-control text-ink hover:bg-control-hover`;
  const btnNav = 'absolute top-1/2 z-20 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-line-subtle bg-surface/95 text-xl text-ink shadow-enhanced-lg transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand';
  // 各类型共用同一舞台卡片：满舞台尺寸、token 表面/边框/圆角，深色自动可读
  const stageCard = 'h-full w-full overflow-auto rounded-card border border-line-subtle bg-surface text-ink shadow-enhanced';
  const emptyState = `${stageCard} flex flex-col items-center justify-center gap-4 p-6 text-center`;

  return (
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/60 animate-fadeIn sm:p-4 lg:p-6"
      style={{ zIndex: MODAL_Z_INDEX.PREVIEW }}
      onClick={onClose}
    >
      {/* 窄屏全屏（100dvh、无外边距不挤压），宽屏居中弹窗 */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={file.name}
        className="flex h-[100dvh] w-full flex-col overflow-hidden bg-surface text-ink shadow-enhanced-2xl sm:h-[min(92dvh,880px)] sm:max-w-5xl sm:rounded-modal sm:border sm:border-line-subtle"
        onClick={e => e.stopPropagation()}
      >
        {/* 顶部信息栏 + 操作栏：文件名/大小/类型/序号在左，操作在右，窄屏自动换行 */}
        <header className="relative z-30 order-first shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line-subtle bg-surface px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 flex-1 basis-52 items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-card bg-brand/10 text-xl text-brand-text" aria-hidden="true">
              <i className={fileIcon}></i>
            </span>
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-sm font-semibold text-ink sm:text-base" title={file.name}>{file.name}</h2>
              <p className="truncate text-xs text-ink-3">
                {formatFileSize(file.size)} · {typeLabel} · {index + 1}/{files.length}
              </p>
            </div>
          </div>
          <div className="ml-auto flex shrink-0 flex-nowrap items-center gap-2">
            <button type="button" className={btnPrimary} onClick={handleDownload} aria-label={t('files.download')} title={t('files.download')}>
              <i className="ri-download-2-line" aria-hidden="true"></i>
              <span className="hidden min-[420px]:inline">{t('files.download')}</span>
            </button>
            <button type="button" className={btnSecondary} onClick={handleOpenNew} aria-label={t('files.open_new_window')} title={t('files.open_new_window')}>
              <i className="ri-external-link-line" aria-hidden="true"></i>
              <span className="hidden lg:inline">{t('files.open_new_window')}</span>
            </button>
            <div className="relative shrink-0">
              <button
                type="button"
                className={btnSecondary}
                onClick={() => setCopyMenuOpen(v => !v)}
                aria-label={t('files.copy_link')}
                aria-haspopup="menu"
                aria-expanded={copyMenuOpen}
                title={t('files.copy_link')}
              >
                <i className="ri-file-copy-line" aria-hidden="true"></i>
                <span className="hidden min-[420px]:inline">{t('files.copy_link')}</span>
                <i className="ri-arrow-down-s-line text-ink-3" aria-hidden="true"></i>
              </button>
              {copyMenuOpen && (
                <div role="menu" aria-label={t('files.copy_link')} className="absolute right-0 top-full z-40 mt-2 min-w-[180px] rounded-card border border-line-subtle bg-surface-elevated p-1 text-ink shadow-enhanced-lg">
                  {copyFormats.map(f => (
                    <button
                      key={f.key}
                      type="button"
                      role="menuitem"
                      className="flex min-h-touch w-full items-center rounded-control px-3 text-left text-sm transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      onClick={() => handleCopy(f.key)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}
              {copiedFormat && (
                <div role="status" aria-live="polite" className="absolute right-0 top-full z-40 mt-2 whitespace-nowrap rounded-control bg-success px-3 py-2 text-xs font-medium text-white shadow-enhanced animate-fadeIn">
                  {copiedFormat === 'error' ? '复制失败' : '已复制'}
                </div>
              )}
            </div>
            <span className="mx-0.5 hidden h-6 w-px bg-line-subtle sm:block" aria-hidden="true" />
            <button type="button" className={btnSecondary} onClick={onClose} aria-label={t('close')} title={t('close')}>
              <i className="ri-close-line text-lg" aria-hidden="true"></i>
            </button>
          </div>
        </header>

        {/* 预览舞台：所有类型同一尺寸与内边距，内容在卡片内滚动/缩放 */}
        <div className="relative min-h-0 flex-1 bg-surface-secondary p-2 sm:p-4">
          {files.length > 1 && (
            <>
              <button type="button" className={`${btnNav} left-2 sm:left-4`} onClick={prev} aria-label={t('files.previous')} title={t('files.previous')}>
                <i className="ri-arrow-left-s-line" aria-hidden="true"></i>
              </button>
              <button type="button" className={`${btnNav} right-2 sm:right-4`} onClick={next} aria-label={t('files.next')} title={t('files.next')}>
                <i className="ri-arrow-right-s-line" aria-hidden="true"></i>
              </button>
            </>
          )}
          <div className="relative h-full w-full">
            {truncationNotice && !tooLarge && (
              <div role="status" className="absolute left-2 right-2 top-2 z-20 rounded-control bg-warning/15 px-3 py-2 text-xs font-medium text-warning-text shadow-enhanced">
                {truncationNotice}
              </div>
            )}
            {tooLarge && (
              <div className={emptyState} role="alert">
                <i className="ri-file-warning-line text-6xl text-warning-text" aria-hidden="true"></i>
                <div className="max-w-md text-ink-2">
                  {t('files.preview_too_large', {
                    size: formatFileSize(file.size),
                    defaultValue: `文件较大（${formatFileSize(file.size)}），在线预览可能卡顿，请下载后查看`,
                  })}
                </div>
                <button type="button" className={btnPrimary} onClick={handleDownload} aria-label={t('files.download')} title={t('files.download')}>
                  <i className="ri-download-2-line" aria-hidden="true"></i> {t('files.download')}
                </button>
              </div>
            )}
            {/* 图片 */}
            {isImage && (
              <>
                {loading && thumb && !error && (
                  <img
                    src={thumb}
                    alt={t('files.thumbnail')}
                    className="pointer-events-none absolute inset-0 h-full w-full animate-pulse rounded-card opacity-60 blur-sm"
                    draggable={false}
                    style={{ objectFit: 'contain' }}
                  />
                )}
                {loading && !error && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center rounded-card border border-line-subtle bg-surface/90 text-ink" role="status">
                    <i className="ri-image-2-line mr-3 animate-pulse text-3xl text-brand-text" aria-hidden="true"></i>
                    <span className="font-medium">{t('files.loading_original')}</span>
                  </div>
                )}
                {error && (
                  <div className="absolute inset-0 z-10 flex items-center justify-center rounded-card border border-error/30 bg-error/10 text-error-text" role="alert">
                    <i className="ri-error-warning-line mr-3 text-3xl" aria-hidden="true"></i>
                    <span className="font-medium">{t('files.load_failed')}</span>
                  </div>
                )}
                <img
                  ref={imgRef}
                  src={orig}
                  alt={file.name}
                  className={`h-full w-full rounded-card border border-line-subtle bg-surface shadow-enhanced transition-opacity duration-300 ${loading || error ? 'pointer-events-none opacity-0' : 'opacity-100'}`}
                  onLoad={() => { setLoading(false); }}
                  onError={() => { setError(true); setLoading(false); }}
                  draggable={false}
                  style={{ objectFit: 'contain' }}
                />
              </>
            )}
            {/* 视频 */}
            {isVideo && (
              <video
                src={orig}
                controls
                autoPlay
                aria-label={file.name}
                className="h-full w-full rounded-card border border-line-subtle bg-black shadow-enhanced"
                style={{ objectFit: 'contain' }}
              >
                您的浏览器不支持视频播放。
              </video>
            )}
            {/* 音频 */}
            {isAudio && (
              <div className={`${stageCard} flex flex-col items-center justify-center gap-4 p-6 text-center`}>
                <i className="ri-music-2-line text-6xl text-brand-text" aria-hidden="true"></i>
                <h3 className="max-w-full truncate text-base font-medium text-ink" title={file.name}>{file.name}</h3>
                <audio src={orig} controls autoPlay aria-label={file.name} className="w-full max-w-md">
                  您的浏览器不支持音频播放。
                </audio>
              </div>
            )}
            {/* PDF */}
            {isPDF && (
              <iframe src={orig} title={file.name} className={`${stageCard} block`} />
            )}
            {/* 表格 */}
            {isExcel && !tooLarge && (
              sheetData ? (
                <div className={`${stageCard} p-3 sm:p-4`}>
                  <table className="min-w-full text-xs text-ink">
                    <tbody>
                      {sheetData.map((row, i) => (
                        <tr key={i} className="odd:bg-surface-secondary/60">
                          {row.map((cell, j) => <td key={j} className="whitespace-nowrap border border-line-subtle px-2 py-1.5">{cell as any}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className={emptyState} role="status">
                  <i className="ri-file-excel-2-line animate-pulse text-6xl text-brand-text" aria-hidden="true"></i>
                  <div className="text-ink-2">表格加载中或解析失败</div>
                  <button type="button" className={btnPrimary} onClick={handleDownload} aria-label={t('files.download')} title={t('files.download')}>
                    <i className="ri-download-2-line" aria-hidden="true"></i> {t('files.download')}
                  </button>
                </div>
              )
            )}
            {/* docx/doc（sanitizePreviewHtml 严格白名单清洗） */}
            {isDocx && !tooLarge && (
              docxHtml ? (
                <div className={`${stageCard} prose max-w-none p-4 dark:prose-invert sm:p-6`} dangerouslySetInnerHTML={{ __html: sanitizedDocxHtml }} />
              ) : (
                <div className={emptyState}>
                  <i className="ri-file-word-2-line text-6xl text-brand-text" aria-hidden="true"></i>
                  <div className="max-w-md text-ink-2">Word文档（doc/docx）暂仅支持docx在线预览，doc可下载或用文本方式查看</div>
                  <button type="button" className={btnPrimary} onClick={handleDownload} aria-label={t('files.download')} title={t('files.download')}>
                    <i className="ri-download-2-line" aria-hidden="true"></i> {t('files.download')}
                  </button>
                  {isText && textContent && (
                    <div className="min-h-0 w-full flex-1 overflow-auto rounded-card border border-line-subtle bg-surface-secondary p-4 text-left text-xs text-ink-2">
                      <pre className="whitespace-pre-wrap">{textContent.slice(0, 2000)}{textContent.length > 2000 ? t('files.partial_display') : ''}</pre>
                    </div>
                  )}
                </div>
              )
            )}
            {/* pptx/ppt */}
            {isPPT && (
              <div className={emptyState}>
                <i className="ri-file-ppt-2-line text-6xl text-warning-text" aria-hidden="true"></i>
                <div className="max-w-md text-ink-2">PPT（ppt/pptx）暂不支持在线预览，可下载后用本地软件打开</div>
                <button type="button" className={btnPrimary} onClick={handleDownload} aria-label={t('files.download')} title={t('files.download')}>
                  <i className="ri-download-2-line" aria-hidden="true"></i> {t('files.download')}
                </button>
              </div>
            )}
            {/* epub */}
            {isEPUB && !tooLarge && (
              <div ref={epubContainerRef} className={stageCard} aria-label={file.name} />
            )}
            {/* zip */}
            {isZip && !tooLarge && (
              zipEntries === null ? (
                <div className={emptyState} role="status">
                  <i className="ri-archive-line animate-pulse text-6xl text-warning-text" aria-hidden="true"></i>
                  <div className="text-ink-2">压缩包加载中或解析失败</div>
                </div>
              ) : zipEntries.length === 0 ? (
                <div className={emptyState}>
                  <i className="ri-archive-line text-6xl text-ink-3" aria-hidden="true"></i>
                  <div className="text-ink-2">压缩包内无可预览文件</div>
                </div>
              ) : (
                <div className={`${stageCard} p-3 sm:p-4`}>
                  <div className="mb-3 text-base font-semibold text-ink">压缩包内容</div>
                  <ul className="space-y-2">
                    {zipEntries.map(f => (
                      <li key={f.name} className="flex flex-wrap items-center gap-2 rounded-card border border-line-subtle bg-surface-secondary px-3 py-2">
                        <span className="min-w-0 flex-1 basis-40 truncate font-medium text-ink" title={f.name}>{f.name}</span>
                        <button
                          type="button"
                          className={btnSecondary}
                          aria-label={`${t('files.download')} ${f.name}`}
                          title={t('files.download')}
                          onClick={async () => {
                            // 点下载才解压单个条目
                            const blob = await f.entry.async('blob');
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = f.name;
                            a.click();
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }}
                        >
                          <i className="ri-download-2-line" aria-hidden="true"></i>
                          <span className="hidden min-[420px]:inline">{t('files.download')}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )
            )}
            {/* 代码高亮 */}
            {showCode && !tooLarge && (
              <div className={`${stageCard} text-sm`}>
                <SyntaxHighlighter
                  language={file.name.split('.').pop()}
                  style={codeTheme}
                  showLineNumbers
                  customStyle={{ margin: 0, minHeight: '100%' }}
                >
                  {textContent}
                </SyntaxHighlighter>
              </div>
            )}
            {/* HTML富文本（sanitizePreviewHtml 严格白名单清洗） */}
            {showHTML && !tooLarge && (
              <div className={`${stageCard} prose max-w-none p-4 dark:prose-invert sm:p-6`} dangerouslySetInnerHTML={{ __html: sanitizedTextHtml }} />
            )}
            {/* 文本（含 html/代码加载中与失败状态） */}
            {showText && !tooLarge && (
              <div className={`${stageCard} p-4 font-mono text-sm sm:p-6`}>
                {file.mimeType === 'text/html' && !textLoading && !textError && (
                  <div className="mb-3 inline-block rounded-control bg-warning/10 px-3 py-1.5 font-sans text-xs font-semibold text-warning-text">HTML源码预览</div>
                )}
                {textLoading && <div className="animate-pulse text-ink-3" role="status">加载中...</div>}
                {textError && <div className="whitespace-pre-wrap text-error-text" role="alert">{textContent || '加载失败'}</div>}
                {!textLoading && !textError && <pre className="whitespace-pre-wrap break-words">{textContent}</pre>}
              </div>
            )}
            {/* 其他类型 fallback */}
            {showFallback && (
              <div className={emptyState}>
                <i className="ri-file-3-line text-6xl text-ink-3" aria-hidden="true"></i>
                <div className="text-ink-2">暂不支持预览此类型</div>
                <div className="max-w-full truncate text-xs text-ink-3" title={file.name}>{file.name}</div>
                <button type="button" className={btnPrimary} onClick={handleDownload} aria-label={t('files.download')} title={t('files.download')}>
                  <i className="ri-download-2-line" aria-hidden="true"></i> {t('files.download')}
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
