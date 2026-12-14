import React, { useState, useRef, useEffect, useContext, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { client, endpoint } from '../../main';
import { headersWithAuth } from '../../utils/auth';
import { useFilesCache } from '../../hooks/useQueries';
import { MacOSSpinner } from "../loading";
import JSZip from 'jszip';
import { saveAs } from 'file-saver';
import { Pagination } from '../pagination';
import { useToast } from '../../hooks/useToast';
import { useGlobalDialog } from '../dialog';
import { AppModal } from '../modal';
import { macOSModalStyles, MODAL_CONTAINER_CLASSES, useModalKeyboard, useModalBodyLock } from '../../utils/modal-config';
import { useNotification } from '../../hooks/useNotification';
import { ClientConfigContext } from '../../state/config';
import { ProfileContext } from '../../state/profile';
import { FilePreview } from './FilePreview';
import { FileTypeSvgIcon } from './FileTypeSvgIcon';
import { useGlassEffect, GLASS_LAYERS } from '../../hooks/useGlassEffect';
import { UnifiedContainer } from '../UnifiedContainer';

// 导入FileItem类型
import type { FileItem } from '../../types/api';
import { uploadFiles } from '../../utils/fileUpload';
import { summarizeUploadResults } from '../../utils/uploadResult';
import { toggleFileSelection, singleFileSelection, trimSelectionForSingle, countOffPageSelection } from '../../utils/fileSelection';
import {
  normalizeParentPath,
  validateParentPathInput,
  validateRenameInput,
  planBatchMove,
  type MovePrecheck,
  type TargetEntry,
} from '../../utils/fileMove';
// 移除SimpleCacheManager依赖

// 文件大小格式化工具
function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// 使用macOS风格的Loading组件
const Loading = ({ size = "medium" }: { size?: "small" | "medium" | "large" }) => (
  <MacOSSpinner size={size} />
);

// 使用统一的Button组件
import { Button, IconButton } from '../button';

// 判断文件是否可预览（与FilePreview类型保持一致）
function isPreviewable(file: FileItem): boolean {
  if (file.isFolder) return false;
  if (!file.mimeType && !file.name) return false;
  const mime = file.mimeType || '';
  const name = file.name || '';
  return (
    mime.startsWith('image/') ||
    mime.startsWith('video/') ||
    mime.startsWith('audio/') ||
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/markdown' ||
    /\.(md|markdown|yaml|yml|toml|ini|conf|txt)$/i.test(name) ||
    // Excel
    /^(application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|application\/vnd\.ms-excel|text\/csv|text\/tsv)$/.test(mime) || /\.(xlsx|xls|csv|tsv)$/i.test(name) ||
    // Word
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || mime === 'application/msword' || /\.(docx|doc)$/i.test(name) ||
    // PowerPoint
    mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation' || mime === 'application/vnd.ms-powerpoint' || /\.(pptx|ppt)$/i.test(name) ||
    // EPUB
    mime === 'application/epub+zip' || /\.epub$/i.test(name) ||
    // 代码/文本
    (mime.startsWith('text/') || /\.(md|markdown|yaml|yml|toml|ini|conf|js|ts|tsx|jsx|py|java|c|cpp|go|sh|json|css|scss|html)$/i.test(name)) && /\.(js|ts|tsx|jsx|py|java|c|cpp|go|sh|json|css|scss|html|md|yaml|yml|toml|ini|conf)$/i.test(name) ||
    mime === 'text/html' || /\.html?$/i.test(name) ||
    // zip
    mime === 'application/zip' || /\.zip$/i.test(name)
  );
}

// 文件管理器组件
export function FileManager({
  onSelect,
  allowedTypes,
  showSelector = true,
  multiple = true
}: {
  onSelect?: (files: FileItem | FileItem[]) => void;
  allowedTypes?: string[];
  showSelector?: boolean;
  multiple?: boolean;
}) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { showConfirm } = useGlobalDialog();
  const notification = useNotification();
  const config = useContext(ClientConfigContext);
  const profile = useContext(ProfileContext);
  const S3_FOLDER = config?.get<string>('S3_FOLDER') || 'images';
  const S3_CACHE_FOLDER = config?.get<string>('S3_CACHE_FOLDER') || 'cache';
  


  // 使用智能Hook系统，按照文档迁移指南使用GLASS_LAYERS.CARD
  const glassClass = useGlassEffect(GLASS_LAYERS.CARD);
  
  // 状态定义
  const [currentPath, setCurrentPath] = useState<string>('/');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('grid');
  const [search, setSearch] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [sortBy, setSortBy] = useState<string>('name');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [isPageChanging, setIsPageChanging] = useState<boolean>(false);
  // 每页数量（必须在查询前声明，查询 limit 与分页 UI 共用同一值）
  const [itemsPerPage, setItemsPerPage] = useState<number>(15);
  // 类型过滤：mime 前缀（image/video/audio/text/application），空为全部；
  // allowedTypes 只给一种类型时默认按该类型过滤（文件夹仍保留以便导航）
  const [typeFilter, setTypeFilter] = useState<string>(
    allowedTypes && allowedTypes.length === 1 ? allowedTypes[0] : ''
  );
  // 管理员全部文件切换（暂无 UI 入口，默认只看自己的文件）
  const [showAll, setShowAll] = useState(false);

  // 权限检查：只有管理员可以使用文件管理器
  // 注意：这里只算布尔值，early return 必须放在全部 hooks 之后（见 return 前）
  const isAdmin = profile?.permission === true;

  // 目录/搜索/排序/每页条数/类型过滤全部传给查询，任一变化都会重新请求
  const { data: filesData, loading: isLoading, error: cacheError, invalidate: invalidateFilesCache } = useFilesCache({
    page: currentPage,
    limit: itemsPerPage,
    path: currentPath,
    search: debouncedSearch.trim() || undefined,
    sort: sortBy,
    order: sortOrder,
    type: typeFilter || undefined,
    all: showAll,
    enabled: isAdmin
  });

  const files = filesData?.files || [];
  const totalItems = filesData?.total || 0;

  // 清除文件相关缓存的函数
  const clearFilesCaches = useCallback((targetPath?: string) => {
    // 清除指定路径的所有文件缓存
    const pathToClean = targetPath || currentPath;
    const encodedPath = encodeURIComponent(pathToClean);

    // TanStack Query自动处理缓存失效
    console.log(`路径变更，自动刷新缓存: ${pathToClean}`);
  }, [currentPath]);

  // 刷新文件列表的函数（替代loadFiles）
  const refreshFiles = useCallback((reload = false, targetPath?: string) => {
    if (reload) {
      window.location.reload();
    } else {
      // 清除相关路径的所有文件缓存
      clearFilesCaches(targetPath);
      // 然后失效当前缓存以触发重新获取
      invalidateFilesCache();
    }
  }, [invalidateFilesCache, clearFilesCaches]);
  const [selectedFiles, setSelectedFiles] = useState<FileItem[]>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<{name: string, path: string}[]>([{ name: t('files.root'), path: '/' }]);
  
  // 引用
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const folderNameInputRef = useRef<HTMLInputElement>(null);
  const cleanupTimersRef = useRef<NodeJS.Timeout[]>([]);
  const [showNewFolderDialog, setShowNewFolderDialog] = useState<boolean>(false);
  const [isUploading] = useState<boolean>(false);
  
  // 使用缓存Hook的错误状态，不再需要手动管理
  const errorMessage = cacheError ? String(cacheError) : null;

  // 添加请求取消处理
  const abortControllerRef = useRef<AbortController | null>(null);

  // 新增同步状态
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<string | null>(null);

  // 新增同步详情弹窗状态
  const [syncDetailOpen, setSyncDetailOpen] = useState(false);
  const [syncDetailList, setSyncDetailList] = useState<any[]>([]);

  // 新增引用详情弹窗状态
  const [refDialogOpen, setRefDialogOpen] = useState(false);
  const [refDialogFile, setRefDialogFile] = useState<FileItem | null>(null);
  const [refDialogLoading, setRefDialogLoading] = useState(false);
  const [refDialogRefs, setRefDialogRefs] = useState<{id:number,title:string,type:string}[]>([]);
  const [refDialogError, setRefDialogError] = useState<string|null>(null);

  // 选择模式语义（P1）：选择器（showSelector）恒为选择模式，点文件只选中、
  // 点确认才回调关闭（单选也不再即点即关）；管理页默认浏览模式（点文件
  // 预览），经工具栏按钮进入多选模式做批量操作，退出时清空选中集。
  const [multipleState, setMultiple] = useState(multiple);
  useEffect(() => { setMultiple(multiple); }, [multiple]);
  const [selectionMode, setSelectionMode] = useState(showSelector);
  const selecting = showSelector || selectionMode;
  const effectiveMultiple = showSelector ? multipleState : true;

  // 新增同步菜单状态
  const [showSyncMenu, setShowSyncMenu] = useState(false);

  // 搜索防抖效果
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 300); // 300ms防抖延迟

    return () => clearTimeout(timer);
  }, [search]);

  // 当防抖搜索改变时重置页码
  useEffect(() => {
    if (debouncedSearch !== search) return; // 只有当防抖完成时才执行
    setCurrentPage(1);
  }, [debouncedSearch]);

  // 组件卸载时清理所有定时器，防止内存泄漏
  useEffect(() => {
    return () => {
      // 清理所有定时器
      if (cleanupTimersRef.current) {
        cleanupTimersRef.current.forEach(timer => clearTimeout(timer));
        cleanupTimersRef.current = [];
      }
      // 取消正在进行的请求
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  // 新增拖拽上传状态
  const [dragActive, setDragActive] = useState(false);

  // 上传进度条优化
  const [uploadingFiles, setUploadingFiles] = useState<File[]>([]);
  const [uploadingIndex, setUploadingIndex] = useState(0);
  const [uploadingPercent, setUploadingPercent] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // 新增重命名弹窗状态
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FileItem | null>(null);
  const [renameValue, setRenameValue] = useState('');

  // 新增图片预览状态
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState(0);

  // 获取当前目录下所有可预览文件（类型与isPreviewable保持一致）
  // memo：此前每渲染 filter 出新数组，FilePreview 的 [files] effect
  // 随之反复重置索引/重拉内容（P1 预览重渲染重置）
  const previewableFiles = React.useMemo(() => files.filter(isPreviewable), [files]);

  // 处理可预览文件点击
  const handlePreviewClick = (file: FileItem) => {
    const idx = previewableFiles.findIndex(f => f.id === file.id);
    if (idx !== -1) {
      setPreviewIndex(idx);
      setPreviewOpen(true);
    }
  };

  // 修改图片点击、文件点击逻辑
  const handleFileClick = (file: FileItem) => {
    if (isLoading) return;
    if (file.isFolder) {
      setCurrentPath(file.path);
      setCurrentPage(1);
      // 选中集跨页/跨目录保留，批量栏会提示含其他页个数，不静默清空
    } else if (!selecting && isPreviewable(file)) {
      // 浏览模式（管理页默认）下，点击直接预览
      handlePreviewClick(file);
    } else if (selecting) {
      // 选择模式下，点击只做选择；确认统一走批量栏确认按钮，
      // 单选也不再点选即回调关闭（P1 文件选择器单选即关）
      if (effectiveMultiple) {
        setSelectedFiles(prev => toggleFileSelection(prev, file));
      } else {
        setSelectedFiles(singleFileSelection(file));
      }
    }
  };

  // 移除loadFiles函数，现在由useFilesCache Hook处理数据获取

  // 错误弹窗（P1：逼刷新）：关闭只关弹窗（记住已忽略的错误文案，
  // 同一错误不反复弹），重试只失效缓存重新拉取，均不整页 reload
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const visibleError = errorMessage && errorMessage !== dismissedError ? errorMessage : null;
  const closeErrorDialog = () => {
    setDismissedError(errorMessage);
  };
  const retryAfterError = () => {
    setDismissedError(null);
    refreshFiles();
  };

  // 移除loadFiles相关的useEffect，现在由useFilesCache Hook自动处理数据获取

  // 首次进入时显示同步提示
  useEffect(() => {
    if (!isAdmin) return;
    const hasShownSyncTip = sessionStorage.getItem('file-manager-sync-tip');
    if (!hasShownSyncTip) {
      // 延迟显示提示，避免与加载状态冲突
      const timer = setTimeout(() => {
        notification.info(t('files.performance_tip'), {
          duration: 5000,
          action: {
            label: t('files.got_it'),
            onClick: () => {
              sessionStorage.setItem('file-manager-sync-tip', 'true');
            }
          }
        });
        sessionStorage.setItem('file-manager-sync-tip', 'true');
      }, 1000);

      return () => clearTimeout(timer);
    }
  }, [isAdmin]); // 管理员身份确认后首次显示

  // 更新面包屑
  useEffect(() => {
    const pathParts = currentPath.split('/').filter(Boolean);
    const crumbs = [{ name: t('files.root'), path: '/' }];
    
    let currentPathBuilder = '';
    pathParts.forEach(part => {
      currentPathBuilder += '/' + part;
      crumbs.push({
        name: part,
        path: currentPathBuilder
      });
    });
    
    setBreadcrumbs(crumbs);
  }, [currentPath, t]);

  // 处理确认选择
  const handleConfirmSelection = () => {
    if (selectedFiles.length === 0) {
      showToast(t('files.no_selection'), 'info');
      return;
    }

    if (effectiveMultiple) {
      onSelect?.(selectedFiles);
    } else {
      onSelect?.(selectedFiles[0]);
    }
  };

  // 新建文件夹处理
  const handleCreateFolder = async () => {
    const folderName = folderNameInputRef.current?.value;
    if (!folderName || folderName.trim() === '') {
      showToast(t('files.folder_name_required'), 'error');
      return;
    }
    // 判断当前目录是否为虚拟一级目录
    const virtualFolders = ["/" + S3_FOLDER, "/" + S3_CACHE_FOLDER];
    let createPath = currentPath;
    if (virtualFolders.includes(currentPath)) {
      createPath = currentPath;
    }
    try {
      const response = await client.files.folder.post({
        name: folderName.trim(),
        parentPath: createPath
      }, {
        headers: headersWithAuth()
      });
      if (response.error) {
        showToast(t('files.folder_create_error', { error: response.error.value }), 'error');
      } else {
        setShowNewFolderDialog(false);
        refreshFiles();
      }
    } catch (error: any) {
      showToast(t('files.folder_create_error', { error: error.message }), 'error');
    }
  };

  // 处理文件上传 - 使用新的上传工具支持视频缩略图
  const handleFileUpload = async (event: any) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const fileArray = Array.from(files) as File[];
    setUploadingFiles(fileArray);
    setUploadingIndex(0);
    setUploadingPercent(0);
    setUploading(true);
    setUploadError(null);

    // 显示上传进度通知
    let uploadToastId: number | null = null;

    try {
      // 使用新的上传工具；返回值必须校验（单文件失败被吞进结果数组，
      // 忽略返回值无条件报成功即假成功，P1）
      const uploadResults = await uploadFiles(
        fileArray,
        {
          parentPath: currentPath || '/',
          generateThumbnail: true
        },
        (fileIndex, progress) => {
          setUploadingIndex(fileIndex + 1);
          const currentFile = fileArray[fileIndex];
          if (currentFile) {
            // 更新单个文件的进度通知
            uploadToastId = notification.uploadProgress(
              currentFile.name,
              progress,
              () => {
                // 取消上传逻辑（如果需要）
                console.log(t('files.upload_cancelled'));
              }
            );
          }
        },
        (overallProgress) => {
          setUploadingPercent(overallProgress);
          // 更新总体进度通知
          if (fileArray.length > 1) {
            notification.batchProgress(
              t('files.batch_upload'),
              Math.floor((overallProgress / 100) * fileArray.length),
              fileArray.length
            );
          }
        }
      );

      const summary = summarizeUploadResults(uploadResults);
      if (summary.allSucceeded) {
        notification.success(t('files.upload_success'));
      } else {
        const failedNames = summary.failed.map(f => f.name).join('、');
        setUploadError(failedNames);
        notification.error(t('files.upload_partial_failed', {
          success: summary.succeeded.length,
          failed: summary.failed.length,
          names: failedNames,
          defaultValue: `上传完成：成功 ${summary.succeeded.length} 个，失败 ${summary.failed.length} 个（${failedNames}）`,
        }));
      }
      if (summary.succeeded.length > 0) {
        refreshFiles(); // 刷新文件列表
        if (window.dispatchEvent) {
          window.dispatchEvent(new CustomEvent('file-upload-success'));
        }
      }
    } catch (error: any) {
      console.error('文件上传失败:', error);
      setUploadError(error.message);
      notification.error(t('files.upload_failed', { error: error.message }), {
        action: {
          label: '重试',
          onClick: () => handleFileUpload(event)
        }
      });
    }

    setUploadingPercent(100);
    setUploading(false);

    // 使用ref来跟踪定时器，确保组件卸载时能够清理
    const cleanupTimer = setTimeout(() => {
      // 检查组件是否仍然挂载（通过检查ref是否存在）
      if (uploadInputRef.current) {
        setUploadingFiles([]);
        setUploadingIndex(0);
        setUploadingPercent(0);
        setUploadError(null);
        // 清理进度通知
        if (uploadToastId) {
          notification.removeToast(uploadToastId);
        }
      }
    }, 1200);

    // 将定时器ID存储到ref中，以便在组件卸载时清理
    if (!cleanupTimersRef.current) {
      cleanupTimersRef.current = [];
    }
    cleanupTimersRef.current.push(cleanupTimer);

    if (uploadInputRef.current) {
      uploadInputRef.current.value = '';
    }
  };

  // 删除文件处理
  const handleDeleteFile = async (file: FileItem) => {
    // 禁止删除虚拟一级目录
    const virtualFolders = ["/" + S3_FOLDER, "/" + S3_CACHE_FOLDER];
    if (virtualFolders.includes(file.path)) {
      showToast(t('delete_error', { error: t('files.delete_error') + ' (' + t('files.cannot_delete_system_dir', { defaultValue: '不能删除系统目录' }) + ')' }), 'error');
      return;
    }
    showConfirm(
      t('files.confirm_delete', { name: file.name }),
      '',
      async () => {
        try {
          const res = await fetch(`${endpoint}/files/${file.id}`, {
            method: 'DELETE',
            headers: headersWithAuth(),
          });
          const data = await res.json();
          if (res.status === 409 && data.reason === 'folder_not_empty') {
            // 非空文件夹禁删，force 也不例外：只提示先清空，不给强制删除入口
            showToast(t('files.folder_not_empty', { count: data.childCount ?? 0 }), 'error');
          } else if (res.status === 409 && data.error) {
            // 引用冲突：附引用详情后二次确认，确认才带 force=true
            let refDetail = '';
            const refs = data.references || [];
            if (refs.length > 0) {
              refDetail = '\n' + t('files.ref_detail') + '\n' + refs.map((r:any) => `${r.title || t('files.ref_no_title')}`).join('\n');
            }
            showConfirm(
              t('files.delete_error', { error: data.error }) + refDetail + '\n' + t('files.force_delete_confirm'),
              '',
              async () => {
                // 真正强制删除：带 force=true，服务端跳过引用检查并解除 feed_files 关联
                const forceRes = await fetch(`${endpoint}/files/${file.id}?force=true`, {
                  method: 'DELETE',
                  headers: headersWithAuth(),
                });
                const forceData = await forceRes.json().catch(() => ({}));
                if (!forceRes.ok || forceData.error) {
                  showToast(t('files.delete_error', { error: forceData.error || forceRes.status }), 'error');
                } else {
                  setSelectedFiles(prev => prev.filter(f => f.id !== file.id));
                  showToast(t('files.delete_success'), 'info');
                  refreshFiles();
                }
              }
            );
          } else if (!res.ok || data.error) {
            showToast(t('files.delete_error', { error: data.error || res.status }), 'error');
          } else {
            setSelectedFiles(prev => prev.filter(f => f.id !== file.id));
            showToast(t('files.delete_success'), 'info');
            refreshFiles();
          }
        } catch (error: any) {
          showToast(t('files.delete_failed', { error: error.message }), 'error');
        }
      }
    );
  };

  // 处理排序变化
  const handleSortChange = (newSortBy: string) => {
    if (sortBy === newSortBy) {
      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(newSortBy);
      setSortOrder('asc');
    }
    setCurrentPage(1);
  };

  // 同步处理函数
  const handleSyncFiles = async () => {
    if (!window.confirm(t('files.sync_confirm'))) return;

    setIsSyncing(true);
    setSyncResult(null);
    setSyncDetailList([]);

    // 显示同步进度通知
    const syncToastId = notification.loading('正在同步文件...');

    try {
      const res = await fetch(`${endpoint}/files/sync`, {
        method: 'POST',
        headers: headersWithAuth(),
      });
      const data = await res.json();

      // 移除加载通知
      notification.removeToast(syncToastId);

      if (res.ok) {
        const successMessage = t('files.sync_success', { total: data.total, success: data.success, failed: data.failed });
        setSyncResult(successMessage);

        if (data.failed > 0) {
          notification.warning(successMessage, {
            action: {
              label: t('files.view_details'),
              onClick: () => setSyncDetailOpen(true)
            }
          });
        } else {
          notification.success(successMessage);
        }

        if (data.failedDetails && data.failedDetails.length > 0) {
          setSyncDetailList(data.failedDetails);
          setSyncDetailOpen(true);
        } else {
          setSyncDetailOpen(true);
        }
        refreshFiles(); // 同步后只失效列表缓存刷新，不整页 reload，结果弹窗保留可看
      } else {
        const errorMessage = t('files.sync_failed', { error: data.error || res.status });
        setSyncResult(errorMessage);
        setSyncDetailOpen(true);
        notification.error(errorMessage);
      }
    } catch (e: any) {
      // 移除加载通知
      notification.removeToast(syncToastId);

      const errorMessage = t('files.sync_failed', { error: e.message });
      setSyncResult(errorMessage);
      setSyncDetailOpen(true);
      notification.networkError(errorMessage);
    }
    setIsSyncing(false);
  };

  // 打开引用详情弹窗
  const handleShowReferences = async (file: FileItem) => {
    setRefDialogFile(file);
    setRefDialogOpen(true);
    setRefDialogLoading(true);
    setRefDialogError(null);
    setRefDialogRefs([]);
    try {
      const res = await fetch(`${endpoint}/files/${file.id}`, { headers: headersWithAuth() });
      const data = await res.json();
      if (res.ok && data.references) {
        setRefDialogRefs(data.references);
      } else {
        setRefDialogError(data.error || t('files.ref_load_error'));
      }
    } catch (e: any) {
      setRefDialogError(e.message);
    }
    setRefDialogLoading(false);
  };

  // 新增重命名逻辑
  const handleRenameFile = (file: FileItem) => {
    setRenameTarget(file);
    setRenameValue(file.name);
    setShowRenameDialog(true);
  };

  const confirmRename = async () => {
    if (!renameTarget) {
      setShowRenameDialog(false);
      return;
    }
    // trim 后拒纯空格/非法字符，中文提示且不关弹窗（与后端校验同口径）
    const checked = validateRenameInput(renameValue);
    if (!checked.ok) {
      showToast(
        checked.error === 'required' ? t('files.rename_empty') : t('files.rename_invalid'),
        'error'
      );
      return;
    }
    if (checked.name === renameTarget.name) {
      setShowRenameDialog(false);
      setRenameTarget(null);
      setRenameValue('');
      return;
    }
    try {
      const res = await fetch(`${endpoint}/files/${renameTarget.id}`, {
        method: 'PATCH',
        headers: { ...headersWithAuth(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: checked.name })
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        if (data.warnings && data.warnings.length > 0) {
          showToast(t('files.op_warnings', { warnings: data.warnings.join('; ') }), 'error');
        } else {
          showToast(t('files.rename_success'), 'info');
        }
        refreshFiles();
        setShowRenameDialog(false);
        setRenameTarget(null);
        setRenameValue('');
      } else {
        const data = await res.json().catch(() => ({}));
        showToast(t('files.rename_failed', { error: data.error || res.status }), 'error');
        // 失败保留弹窗与输入，便于改名重试
      }
    } catch (e: any) {
      showToast(t('files.rename_failed', { error: e.message }), 'error');
    }
  };

  // 1. 单文件下载
  const handleDownloadFile = async (file: FileItem) => {
    if (file.isFolder) {
      showToast(t('files.download_folder_not_supported', { defaultValue: '暂不支持直接下载整个文件夹' }), 'info');
      return;
    }
    try {
      const url = file.url || '';
      const response = await fetch(url, { headers: headersWithAuth() });
      if (!response.ok) throw new Error(t('files.download_failed', { error: response.statusText }));
      const blob = await response.blob();
      saveAs(blob, file.name);
    } catch (e: any) {
      showToast(t('files.download_failed', { error: e.message }), 'error');
    }
  };

  // 2. 批量下载
  const handleBatchDownload = async () => {
    if (selectedFiles.length === 0) return;
    const zip = new JSZip();
    let count = 0;
    for (const file of selectedFiles) {
      if (file.isFolder) continue; // 文件夹暂不支持
      try {
        const url = file.url || '';
        const response = await fetch(url, { headers: headersWithAuth() });
        if (!response.ok) continue;
        const blob = await response.blob();
        zip.file(file.name, blob);
        count++;
      } catch {}
    }
    if (count === 0) {
      showToast(t('files.download_failed', { error: t('files.no_selection') }), 'error');
      return;
    }
    const content = await zip.generateAsync({ type: 'blob' });
    saveAs(content, `files_${Date.now()}.zip`);
  };

  // 3. 批量删除（服务端先预检：被引用/非空文件夹整批拒绝并返回清单，确认后带 force 重发）
  const handleBatchDelete = async () => {
    if (selectedFiles.length === 0) return;
    const ids = selectedFiles.map(f => f.id);
    const doBatchDelete = async (force: boolean) => {
      const res = await fetch(`${endpoint}/files/batch`, {
        method: 'DELETE',
        headers: { ...headersWithAuth(), 'Content-Type': 'application/json' },
        body: JSON.stringify(force ? { ids, force: true } : { ids })
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && Array.isArray(data.blocked)) {
        const lines = data.blocked.map((b: any) => b.reason === 'folder_not_empty'
          ? t('files.blocked_folder_not_empty', { name: b.name, count: b.childCount ?? 0 })
          : t('files.blocked_referenced', { name: b.name, count: b.referenceCount ?? 0 })
            + ((b.references || []).length > 0
              ? '（' + b.references.map((r: any) => r.title || t('files.ref_no_title')).join('、') + '）'
              : ''));
        const detail = t('files.batch_delete_blocked') + '\n' + lines.join('\n');
        if (data.forceable) {
          // 全部阻断都是被引用：二次确认后才带 force 删除
          showConfirm(detail + '\n' + t('files.force_delete_confirm'), '', async () => {
            try { await doBatchDelete(true); }
            catch (error: any) { showToast(t('files.delete_failed', { error: error.message }), 'error'); }
          });
        } else {
          // 含非空文件夹：force 也删不了，必须先清空/取消选择
          showToast(detail, 'error');
        }
        return;
      }
      if (!res.ok || data.error) {
        showToast(t('files.delete_failed', { error: data.error || res.status }), 'error');
        return;
      }
      let msg = '';
      if (data.deleted > 0) msg += t('files.delete_success_batch', { count: data.deleted });
      if (data.skipped > 0) msg += (msg ? '，' : '') + t('files.delete_skipped_batch', { count: data.skipped });
      if (data.errors && data.errors.length > 0) {
        msg += (msg ? '，' : '') + t('files.delete_failed_batch', { count: data.errors.length })
          + '（' + data.errors.map((e: any) => e.name || e.id).join('、') + '）';
      }
      if (!msg) msg = t('files.delete_none');
      showToast(msg, data.deleted > 0 ? 'info' : 'error');
      setSelectedFiles([]);
      refreshFiles();
    };
    showConfirm(
      t('files.confirm_delete', { name: t('files.selected', { count: selectedFiles.length }) }),
      '',
      async () => {
        try { await doBatchDelete(false); }
        catch (error: any) { showToast(t('files.delete_failed', { error: error.message }), 'error'); }
      }
    );
  };

  // 4. 批量移动/移动文件夹：文件夹选择器（可手输）-> 预检汇总确认 -> 串行执行
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [moveTargetPath, setMoveTargetPath] = useState<string>('');
  const [moving, setMoving] = useState(false);
  const [moveFolders, setMoveFolders] = useState<string[] | null>(null);
  const [moveFoldersLoading, setMoveFoldersLoading] = useState(false);
  const [moveFoldersError, setMoveFoldersError] = useState(false);
  const [moveFoldersTruncated, setMoveFoldersTruncated] = useState(false);
  const [movePrecheck, setMovePrecheck] = useState<MovePrecheck | null>(null);
  const [movePrechecking, setMovePrechecking] = useState(false);
  const [moveTargetNote, setMoveTargetNote] = useState<string | null>(null);

  // 拉取某个目录的全部条目（分页 limit=100，最多 10 页防失控）
  const fetchDirItems = async (path: string): Promise<FileItem[]> => {
    const items: FileItem[] = [];
    for (let page = 1; page <= 10; page++) {
      const res = await fetch(
        `${endpoint}/files?path=${encodeURIComponent(path)}&page=${page}&limit=100&sort=name&order=asc`,
        { headers: headersWithAuth() }
      );
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json();
      const batch: FileItem[] = Array.isArray(data.files) ? data.files : [];
      items.push(...batch);
      if (batch.length === 0 || items.length >= (data.total ?? items.length)) break;
    }
    return items;
  };

  // BFS 枚举现有文件夹供选择；虚拟文件夹（id<0，无 DB 记录、后端移动目标校验必拒）
  // 不作为可选项，但仍进入其子目录发现真实子文件夹。目录数/文件夹数设上限防请求风暴。
  const loadMoveFolders = async () => {
    setMoveFoldersLoading(true);
    setMoveFoldersError(false);
    setMoveFoldersTruncated(false);
    const MAX_DIRS = 60;
    const MAX_FOLDERS = 300;
    try {
      const found: string[] = [];
      const visited = new Set<string>(['/']);
      const queue: string[] = ['/'];
      let dirsVisited = 0;
      let truncated = false;
      while (queue.length > 0) {
        if (dirsVisited >= MAX_DIRS || found.length >= MAX_FOLDERS) {
          truncated = true;
          break;
        }
        const dir = queue.shift()!;
        dirsVisited++;
        const items = await fetchDirItems(dir);
        for (const item of items) {
          if (!item.isFolder) continue;
          const folderPath = normalizeParentPath(item.path);
          if (item.id > 0) found.push(folderPath);
          if (!visited.has(folderPath)) {
            visited.add(folderPath);
            queue.push(folderPath);
          }
        }
      }
      found.sort((a, b) => a.localeCompare(b));
      setMoveFolders(found.slice(0, MAX_FOLDERS));
      setMoveFoldersTruncated(truncated || found.length > MAX_FOLDERS);
    } catch {
      setMoveFolders(null);
      setMoveFoldersError(true);
    }
    setMoveFoldersLoading(false);
  };

  const openMoveDialog = () => {
    setMoveTargetPath('');
    setMovePrecheck(null);
    setMoveTargetNote(null);
    setShowMoveDialog(true);
    void loadMoveFolders();
  };

  const handleBatchMove = () => {
    openMoveDialog();
  };

  // 预检：规范化+校验目标，核对目标目录现有条目，一次性汇总引用/冲突/父子同选/同目录跳过
  const runMovePrecheck = async () => {
    const checked = validateParentPathInput(moveTargetPath);
    if (!checked.ok) {
      showToast(
        checked.error === 'required'
          ? t('files.move_target_required')
          : t('files.move_path_invalid'),
        'error'
      );
      return;
    }
    const target = checked.path;
    setMoveTargetPath(target);
    // 文件夹列表完整加载时，手输了不存在的目标直接中文拦截，不发请求
    const folderListComplete = moveFolders !== null && !moveFoldersTruncated && !moveFoldersError;
    if (folderListComplete && target !== '/' && !moveFolders!.includes(target)) {
      showToast(t('files.move_target_not_exist'), 'error');
      return;
    }
    setMovePrechecking(true);
    let targetEntries: TargetEntry[] | null = null;
    let note: string | null = null;
    if (!folderListComplete && target !== '/' && moveFolders !== null && !moveFolders.includes(target)) {
      note = t('files.move_target_unverified');
    }
    try {
      const items = await fetchDirItems(target);
      targetEntries = items.map((i) => ({ name: i.name, path: i.path, isFolder: !!i.isFolder }));
    } catch {
      note = t('files.move_target_check_failed');
    }
    setMoveTargetNote(note);
    setMovePrecheck(planBatchMove(selectedFiles, target, targetEntries));
    setMovePrechecking(false);
  };

  // 确认后串行执行可移动项；失败不再逐个弹 toast，汇总一次报告，失败项保留选中便于重试
  const executeBatchMove = async () => {
    if (!movePrecheck || movePrecheck.executable.length === 0) return;
    const target = movePrecheck.target;
    setMoving(true);
    const failures: { file: FileItem; error: string }[] = [];
    const moveWarnings: string[] = [];
    let successCount = 0;
    for (const file of movePrecheck.executable) {
      try {
        const res = await fetch(`${endpoint}/files/${file.id}`, {
          method: 'PATCH',
          headers: { ...headersWithAuth(), 'Content-Type': 'application/json' },
          // 只传 parentPath 不带 name：避免未移动时误走改名分支、原名特殊字符阻断移动
          body: JSON.stringify({ parentPath: target })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          failures.push({ file: file as FileItem, error: data.error || String(res.status) });
        } else {
          successCount++;
          if (data.warnings && data.warnings.length > 0) moveWarnings.push(...data.warnings);
        }
      } catch (e) {
        failures.push({
          file: file as FileItem,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    setMoving(false);
    setShowMoveDialog(false);
    setMovePrecheck(null);
    setSelectedFiles(failures.map((f) => f.file));
    clearFilesCaches(currentPath);
    clearFilesCaches(target);
    refreshFiles();

    if (successCount > 0) {
      showToast(t('files.move_result_success', { count: successCount }), 'success');
    }
    if (failures.length > 0) {
      showToast(
        t('files.move_result_failed', {
          count: failures.length,
          detail: failures.map((f) => `${f.file.name}：${f.error}`).join('；'),
        }),
        'error'
      );
    }
    if (moveWarnings.length > 0) {
      showToast(t('files.op_warnings', { warnings: moveWarnings.join('; ') }), 'error');
    }
  };

  // 移除重复的useModalBodyLock调用，统一在后面处理

  // 拖拽上传事件处理 - 优化拖拽体验
  const [dragCounter, setDragCounter] = useState(0);

  const handleDragEnter = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    setDragCounter(prev => prev + 1);
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setDragActive(true);
    }
  };

  const handleDragOver = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    // 设置拖拽效果
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDragLeave = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    setDragCounter(prev => {
      const newCounter = prev - 1;
      if (newCounter === 0) {
        setDragActive(false);
      }
      return newCounter;
    });
  };

  const handleDrop = async (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    setDragCounter(0);

    const files = e.dataTransfer.files;
    if (!files || files.length === 0) return;

    // 复用上传逻辑
    const fakeEvent = { target: { files } } as any;
    await handleFileUpload(fakeEvent);
  };

  // 新增：R2容量状态
  const [r2Usage, setR2Usage] = useState<number | null>(null);
  useEffect(() => {
    // 仅管理员请求
    if (!isAdmin) return;
    fetch(`${endpoint}/files/stat`, {
      headers: headersWithAuth(),
    })
      .then(res => res.json())
      .then((data: any) => {
        if (data && data.r2 && typeof data.r2.used === 'number') setR2Usage(data.r2.used);
      });
  }, [isAdmin]);

  // 弹窗键盘事件和body锁定 - 统一管理所有弹窗状态
  const hasAnyModalOpen = showNewFolderDialog || !!visibleError || refDialogOpen || showMoveDialog || showRenameDialog || syncDetailOpen;

  useModalKeyboard(showNewFolderDialog, () => setShowNewFolderDialog(false));
  useModalKeyboard(!!visibleError, closeErrorDialog);
  useModalKeyboard(refDialogOpen, () => setRefDialogOpen(false));
  useModalKeyboard(showMoveDialog, () => setShowMoveDialog(false));
  useModalKeyboard(showRenameDialog, () => setShowRenameDialog(false));
  useModalKeyboard(syncDetailOpen, () => setSyncDetailOpen(false));

  useModalBodyLock(hasAnyModalOpen);

  // 卡片/列表共用操作按钮：常显（触控无 hover）、40px 触控区、中性色，
  // 仅删除用危险色，避免每个图标一种颜色抢主次
  const fileActionClass =
    'w-full min-w-0 h-10 flex items-center justify-center rounded-control text-ink-2 hover:text-brand-text hover:bg-brand/10 transition-colors duration-base focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50';
  const fileDangerActionClass =
    'w-full min-w-0 h-10 flex items-center justify-center border-l border-line-subtle/60 rounded-r-control text-danger-text hover:bg-danger/10 transition-colors duration-base focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50';
  const refPillClass = (active: boolean) =>
    `h-6 px-2 shrink-0 inline-flex items-center justify-center gap-1 rounded-control text-xs font-medium transition-colors duration-base focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${active ? 'text-info-text bg-info/10 hover:bg-info/20 cursor-pointer' : 'text-ink-3 bg-surface-secondary cursor-default'}`;

  // 骨架屏组件（与新卡片同构：头行图标+信息、底行操作，避免加载完成跳版）
  const FileSkeleton = () => (
    <div className="p-3 sm:p-4">
      <div className="grid gap-3 items-start grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: itemsPerPage }, (_, i) => (
          <div
            key={i}
            className="flex flex-col gap-3 p-3 rounded-card border border-line-subtle/60 shadow-enhanced animate-pulse"
            aria-hidden="true"
          >
            <div className="flex gap-3">
              <div className="w-14 h-14 shrink-0 bg-ink/10 rounded-control"></div>
              <div className="flex-1 min-w-0">
                <div className="h-4 bg-ink/10 rounded-control w-3/4 mb-2"></div>
                <div className="h-3 bg-ink/10 rounded-control w-1/2"></div>
              </div>
            </div>
            <div className="grid grid-flow-col auto-cols-fr gap-1 border-t border-line-subtle/60 pt-2">
              <div className="h-10 bg-ink/10 rounded-control"></div>
              <div className="h-10 bg-ink/10 rounded-control"></div>
              <div className="h-10 bg-ink/10 rounded-control"></div>
              <div className="h-10 bg-ink/10 rounded-control"></div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  // 渲染网格视图 - 卡片：图标/文件名/元信息为信息层，底行统一操作层
  const renderGridView = () => {
    // 文件夹优先，文件后面
    const folders = files.filter(file => file.isFolder);
    const normalFiles = files.filter(file => !file.isFolder);
    const displayFiles = [...folders, ...normalFiles];

    return (
      <div className="p-3 sm:p-4">
        {/* 列数收敛（xl 4 列）：保证 40px 操作按钮一行放下、不挤压文件名 */}
        <div className="grid gap-3 items-start grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {displayFiles.map(file => {
            const isSelected = selectedFiles.some(f => f.id === file.id);
            return (
            <div
              key={file.id}
              className={`
                group relative flex flex-col gap-3
                p-3 rounded-card bg-surface
                border shadow-enhanced transition-all duration-base cursor-pointer
                hover:shadow-enhanced-lg hover:border-brand/70
                focus-within:ring-2 focus-within:ring-brand/30
                ${isSelected
                  ? 'border-brand ring-2 ring-brand/25 bg-brand/5'
                  : 'border-line-subtle/60'
                }
              `}
              onClick={() => handleFileClick(file)}
            >
              {/* 多选模式显式复选框（与列表一致），选中态不只靠边框颜色 */}
              {selecting && (
                <label
                  className="absolute top-1 right-1 z-10 w-10 h-10 flex items-center justify-center rounded-control cursor-pointer"
                  onClick={(e: React.MouseEvent) => e.stopPropagation()}
                >
                  <input
                    type="checkbox"
                    aria-label={file.name}
                    checked={isSelected}
                    onChange={() => {
                      setSelectedFiles(prev => effectiveMultiple
                        ? toggleFileSelection(prev, file)
                        : (prev.some(f => f.id === file.id) ? [] : singleFileSelection(file)));
                    }}
                    className="w-5 h-5 rounded-control border-line accent-brand focus:ring-brand cursor-pointer"
                  />
                </label>
              )}

              {/* 信息层：缩略图/图标 + 文件名 + 大小/日期 */}
              <div className="flex gap-3 min-w-0">
                <div
                  className="w-14 h-14 shrink-0 relative flex items-center justify-center rounded-control overflow-hidden bg-surface-secondary"
                  onClick={isPreviewable(file) ? (e: React.MouseEvent) => { e.stopPropagation(); handlePreviewClick(file); } : undefined}
                  style={{ cursor: isPreviewable(file) ? 'pointer' : 'default' }}
                >
                  {file.thumbnailHash && !file.isFolder && file.thumbUrl ? (
                    <img
                      src={file.thumbUrl}
                      alt={file.name}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover rounded-control border border-line-subtle/60 bg-surface transition-all duration-base"
                      onLoad={(e) => {
                        const img = e.target as HTMLImageElement;
                        img.style.opacity = '1';
                      }}
                      onError={(e) => {
                        const img = e.target as HTMLImageElement;
                        img.style.display = 'none';
                      }}
                      style={{ opacity: 0 }}
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center p-1.5">
                      <FileTypeSvgIcon type={file.mimeType || file.name} className="w-full h-full" />
                    </div>
                  )}
                  {isPreviewable(file) && (
                    <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-all duration-base rounded-control flex items-center justify-center">
                      <i className="ri-eye-line text-white opacity-0 group-hover:opacity-100 transition-opacity duration-base text-sm" aria-hidden="true"></i>
                    </div>
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <h3
                    className={`text-sm font-medium text-ink leading-snug line-clamp-2 break-all ${selecting ? 'pr-9' : ''}`}
                    title={file.name}
                  >
                    {file.name && !/^[a-f0-9]{32,}$/.test(file.name)
                      ? file.name
                      : (/^[a-f0-9]{32,}$/.test(file.name) ? (file.name + '（' + t('files.no_original_name', { defaultValue: '无原始名' }) + '）') : file.name)}
                  </h3>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-3 mt-0.5">
                    <span>{file.isFolder ? t('files.folder', { defaultValue: '文件夹' }) : formatFileSize(file.size)}</span>
                    {file.modifiedAt ? (
                      <>
                        <span aria-hidden="true">•</span>
                        <span>{new Date(file.modifiedAt * 1000).toLocaleDateString()}</span>
                      </>
                    ) : null}
                    {!file.isFolder && (
                      <button
                        type="button"
                        disabled={!(file.referencesCount > 0)}
                        className={refPillClass(file.referencesCount > 0)}
                        title={file.referencesCount > 0 ? t('files.references') : t('files.ref_none')}
                        aria-label={file.referencesCount > 0 ? t('files.references') : t('files.ref_none')}
                        onClick={file.referencesCount > 0 ? (e: React.MouseEvent) => { e.stopPropagation(); handleShowReferences(file); } : undefined}
                      >
                        <i className={file.referencesCount > 0 ? 'ri-link' : 'ri-link-unlink'} aria-hidden="true" />
                        {file.referencesCount > 0 && file.referencesCount}
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* 操作层：与列表同序（下载/移动/重命名/引用/删除），删除以分隔线隔离在最右 */}
              <div className="grid grid-flow-col auto-cols-fr items-center gap-0.5 border-t border-line-subtle/60 pt-2">
                {!file.isFolder && (
                  <button
                    type="button"
                    className={fileActionClass}
                    title={t('files.download')}
                    aria-label={t('files.download')}
                    onClick={(e: React.MouseEvent) => {e.stopPropagation(); handleDownloadFile(file);}}
                  >
                    <i className="ri-download-2-line text-base" aria-hidden="true"></i>
                  </button>
                )}
                <button
                  type="button"
                  className={fileActionClass}
                  title={t('files.move')}
                  aria-label={t('files.move')}
                  onClick={(e: React.MouseEvent) => {e.stopPropagation(); setSelectedFiles([file]); openMoveDialog();}}
                >
                  <i className="ri-folder-transfer-line text-base" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  className={fileActionClass}
                  title={t('edit')}
                  aria-label={t('edit')}
                  onClick={(e: React.MouseEvent) => {e.stopPropagation(); handleRenameFile(file);}}
                >
                  <i className="ri-edit-2-line text-base" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  className={fileDangerActionClass}
                  onClick={(e: React.MouseEvent) => { e.stopPropagation(); handleDeleteFile(file); }}
                  title={t('files.delete')}
                  aria-label={t('files.delete')}
                >
                  <i className="ri-delete-bin-line text-base" aria-hidden="true"></i>
                </button>
              </div>
            </div>
            );
          })}

          {/* 空状态 */}
          {displayFiles.length === 0 && !isLoading && (
            <div className="col-span-full flex flex-col items-center justify-center py-16 px-4 rounded-card border border-dashed border-line">
              <div className="w-16 h-16 rounded-pill bg-surface-secondary flex items-center justify-center mb-4">
                <i className="ri-inbox-line text-2xl text-ink-3" aria-hidden="true"></i>
              </div>
              <p className="text-ink-3 text-sm">{t('files.empty')}</p>
            </div>
          )}
        </div>
      </div>
    );
  };

  // 渲染列表视图（与网格同信息、同操作顺序；操作列 sticky 右固定，窄屏横滚不丢操作）
  const renderListView = () => {
    const folders = files.filter(file => file.isFolder);
    const normalFiles = files.filter(file => !file.isFolder);
    const displayFiles = [...folders, ...normalFiles];
    const sortHeader = (key: string, label: string) => (
      <th
        scope="col"
        aria-sort={sortBy === key ? (sortOrder === 'asc' ? 'ascending' : 'descending') : undefined}
        className={`px-3 sm:px-4 py-1 text-left text-xs font-medium text-ink-3 uppercase tracking-wider ${key === 'date' ? 'hidden md:table-cell' : ''}`}
      >
        <button
          type="button"
          onClick={() => handleSortChange(key)}
          aria-label={`${t('sort.label')}: ${label}`}
          className="h-10 px-2 -mx-2 flex items-center gap-1 rounded-control hover:text-brand-text transition-colors duration-base focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
        >
          {label}
          {sortBy === key && (
            <i className={`ri-${sortOrder === 'asc' ? 'arrow-up' : 'arrow-down'}-s-line text-brand-text`} aria-hidden="true"></i>
          )}
        </button>
      </th>
    );
    return (
      <div className="overflow-x-auto w-full">
        <table className="min-w-[560px] w-full divide-y divide-line-subtle">
          <thead className="border-b border-line">
            <tr>
              {selecting && (
                <th scope="col" className="px-2 py-3 w-12"></th>
              )}
              {sortHeader('name', t('files.columns.name'))}
              {sortHeader('size', t('files.columns.size'))}
              {sortHeader('date', t('files.columns.date'))}
              <th scope="col" className="sticky right-0 z-10 bg-surface px-2 py-3 w-[248px] border-l border-line-subtle/60"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {displayFiles.map(file => {
              const isSelected = selectedFiles.some(f => f.id === file.id);
              return (
              <tr
                key={file.id}
                className={`${isSelected ? 'bg-brand/10' : 'hover:bg-brand/5'} cursor-pointer transition-colors duration-base`}
                onClick={() => handleFileClick(file)}
              >
                {selecting && (
                  <td className="px-2 py-1 w-12">
                    <label
                      className="w-10 h-10 flex items-center justify-center rounded-control cursor-pointer"
                      onClick={(e: React.MouseEvent) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        aria-label={file.name}
                        checked={isSelected}
                        onChange={() => {
                          setSelectedFiles(prev => effectiveMultiple
                            ? toggleFileSelection(prev, file)
                            : (prev.some(f => f.id === file.id) ? [] : singleFileSelection(file)));
                        }}
                        className="w-5 h-5 rounded-control border-line accent-brand focus:ring-brand cursor-pointer"
                      />
                    </label>
                  </td>
                )}
                <td className="px-3 sm:px-4 py-3 max-w-[220px] sm:max-w-none"
                  onClick={isPreviewable(file) ? (e) => { e.stopPropagation(); handlePreviewClick(file); } : undefined}
                  style={{ cursor: isPreviewable(file) ? 'pointer' : 'default' }}
                >
                  <div className="flex items-center min-w-0">
                    <span className="w-9 h-9 mr-2.5 shrink-0 flex items-center justify-center rounded-control bg-surface-secondary p-1">
                      <FileTypeSvgIcon type={file.mimeType || file.name} className="w-full h-full" />
                    </span>
                    <span className="truncate text-sm font-medium text-ink" title={file.name}>
                      {file.name && !/^[a-f0-9]{32,}$/.test(file.name)
                        ? file.name
                        : (/^[a-f0-9]{32,}$/.test(file.name) ? (file.name + '（' + t('files.no_original_name', { defaultValue: '无原始名' }) + '）') : file.name)}
                    </span>
                    {isPreviewable(file) && (
                      <i className="ri-eye-line ml-2 shrink-0 text-ink-3" aria-hidden="true"></i>
                    )}
                  </div>
                </td>
                <td className="px-3 sm:px-4 py-3 text-sm text-ink-3 whitespace-nowrap">
                  {file.isFolder ? t('files.folder', { defaultValue: '文件夹' }) : formatFileSize(file.size)}
                </td>
                <td className="hidden md:table-cell px-3 sm:px-4 py-3 text-sm text-ink-3 whitespace-nowrap">
                  {file.modifiedAt ? new Date(file.modifiedAt * 1000).toLocaleDateString() : '-'}
                </td>
                <td className="sticky right-0 z-10 bg-surface px-2 py-1 border-l border-line-subtle/60">
                  <div className="flex gap-0.5 items-center justify-end">
                    {!file.isFolder && (
                      <button
                        type="button"
                        className={fileActionClass}
                        title={t('files.download')}
                        aria-label={t('files.download')}
                        onClick={e => {e.stopPropagation(); handleDownloadFile(file);}}
                      >
                        <i className="ri-download-2-line text-base" aria-hidden="true"></i>
                      </button>
                    )}
                    <button
                      type="button"
                      className={fileActionClass}
                      title={t('files.move')}
                      aria-label={t('files.move')}
                      onClick={e => {e.stopPropagation(); setSelectedFiles([file]); openMoveDialog();}}
                    >
                      <i className="ri-folder-transfer-line text-base" aria-hidden="true"></i>
                    </button>
                    <button
                      type="button"
                      className={fileActionClass}
                      title={t('edit')}
                      aria-label={t('edit')}
                      onClick={e => {e.stopPropagation(); handleRenameFile(file);}}
                    >
                      <i className="ri-edit-2-line text-base" aria-hidden="true"></i>
                    </button>
                    {!file.isFolder && (
                      <button
                        type="button"
                        disabled={!(file.referencesCount > 0)}
                        className={refPillClass(file.referencesCount > 0)}
                        title={file.referencesCount > 0 ? t('files.references') : t('files.ref_none')}
                        aria-label={file.referencesCount > 0 ? t('files.references') : t('files.ref_none')}
                        onClick={file.referencesCount > 0 ? (e) => { e.stopPropagation(); handleShowReferences(file); } : undefined}
                      >
                        <i className={file.referencesCount > 0 ? 'ri-link' : 'ri-link-unlink'} aria-hidden="true" />
                        {file.referencesCount > 0 && file.referencesCount}
                      </button>
                    )}
                    <span className="w-px h-6 bg-line mx-1" aria-hidden="true"></span>
                    <button
                      type="button"
                      className={fileDangerActionClass}
                      onClick={(e) => { e.stopPropagation(); handleDeleteFile(file); }}
                      title={t('files.delete')}
                      aria-label={t('files.delete')}
                    >
                      <i className="ri-delete-bin-line text-base" aria-hidden="true"></i>
                    </button>
                  </div>
                </td>
              </tr>
              );
            })}
            {displayFiles.length === 0 && !isLoading && (
              <tr>
                <td colSpan={selecting ? 5 : 4} className="py-16 px-4 text-center">
                  <div className="flex flex-col items-center justify-center">
                    <div className="w-16 h-16 rounded-pill bg-surface-secondary flex items-center justify-center mb-4">
                      <i className="ri-inbox-line text-2xl text-ink-3" aria-hidden="true"></i>
                    </div>
                    <p className="text-ink-3 text-sm">{t('files.empty')}</p>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    );
  };

  // 渲染面包屑 - 移动端优化
  const renderBreadcrumbs = () => {
    return (
      <nav aria-label={t('files.root')} className="flex items-center w-full max-w-full text-sm mb-0 min-h-10 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {breadcrumbs.map((crumb, index) => (
          <div key={crumb.path} className="flex items-center flex-shrink-0">
            {index > 0 && <i className="ri-arrow-right-s-line mx-0.5 text-ink-3 text-sm" aria-hidden="true"></i>}
            <button
              type="button"
              aria-current={index === breadcrumbs.length - 1 ? 'page' : undefined}
              onClick={() => {
                setCurrentPath(crumb.path);
                setCurrentPage(1);
              }}
              className={`h-10 px-2.5 rounded-control transition-all duration-base whitespace-nowrap ${
                index === breadcrumbs.length - 1
                  ? 'font-medium text-brand-text bg-brand/10'
                  : 'text-ink-2 hover:bg-brand/10 hover:text-brand-text'
              } text-sm flex items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50`}
            >
              {index === 0 ? <i className="ri-home-line mr-1 text-base" aria-hidden="true"></i> : null}
              <span className="truncate max-w-[96px] sm:max-w-[160px]">{crumb.name}</span>
            </button>
          </div>
        ))}
      </nav>
    );
  };

  // 移除重复的modal-open类管理，由useModalBodyLock统一处理
  // useEffect(() => {
  //   const hasModal = showNewFolderDialog || errorMessage || refDialogOpen || showMoveDialog;
  //   if (hasModal) {
  //     document.body.classList.add('modal-open');
  //     window.dispatchEvent(new Event('modal-toggle'));
  //   } else {
  //     document.body.classList.remove('modal-open');
  //     window.dispatchEvent(new Event('modal-toggle'));
  //   }
  //   return () => {
  //     document.body.classList.remove('modal-open');
  //     window.dispatchEvent(new Event('modal-toggle'));
  //   };
  // }, [showNewFolderDialog, errorMessage, refDialogOpen, showMoveDialog]);

  // 移除file-upload-success事件监听器，因为FileManager组件自己处理文件上传后的缓存更新
  // 其他组件（如writing.tsx）的文件上传会触发此事件，但FileManager不需要监听自己的上传事件

  // 权限检查的 early return 放在全部 hooks 之后，避免 hooks 顺序随权限变化
  if (!isAdmin) {
    return null;
  }

  return (
    <UnifiedContainer
      heightType="auto"
      layoutType="with-footer"
      className={
        `file-manager-container transition-all duration-300 w-full` +
        (dragActive ? " ring-4 ring-brand/60 ring-inset" : "")
      }
      enableScroll={false}
      disablePadding={true}
      footer={
        // 极简分页区域 - 最小高度，完全透明
        totalItems > itemsPerPage ? (
          <div className="flex justify-center max-w-full overflow-x-auto py-3 px-3 border-t border-line-subtle/60">
            <Pagination
              currentPage={currentPage}
              totalPages={Math.ceil(totalItems / itemsPerPage)}
              onPageChange={page => {
                setIsPageChanging(true);
                setCurrentPage(page);
                window.scrollTo({ top: 0, behavior: 'smooth' });
                // 页面切换动画延迟，使用ref跟踪定时器
                const pageChangeTimer = setTimeout(() => {
                  // 检查组件是否仍然挂载
                  if (uploadInputRef.current) {
                    setIsPageChanging(false);
                  }
                }, 300);
                // 将定时器添加到清理列表
                cleanupTimersRef.current.push(pageChangeTimer);
              }}
              className="items-center"
            />
          </div>
        ) : null
      }
    >
      <div
        className="relative flex flex-col"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        style={{ transition: 'box-shadow 0.2s, border-color 0.2s' }}
      >
      {/* 上传进度条 */}
      {uploading && (
        <div role="status" aria-live="polite" className="fixed top-0 left-0 w-full z-[12001] flex flex-col items-center px-4 pointer-events-none select-none">
          {/* 品牌色进度条 */}
          <div className="w-full h-1.5 bg-surface-secondary rounded-pill shadow-enhanced overflow-hidden mt-2 mx-auto max-w-2xl">
            <div
              role="progressbar"
              aria-valuenow={uploadingPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={t('files.upload', { defaultValue: '上传' })}
              className="h-1.5 rounded-pill bg-brand transition-all duration-500 shadow-enhanced"
              style={{ width: `${uploadingPercent}%` }}
            ></div>
          </div>
          {/* 卡片式进度信息 */}
          <div className="mt-3 px-4 py-2 rounded-card shadow-enhanced-lg border border-line-subtle/60 bg-surface/90 flex flex-row flex-wrap justify-center items-center gap-x-2 gap-y-1 text-xs text-ink-2 font-medium animate-fadeIn w-[calc(100vw-2rem)] max-w-[360px]">
            <i className="ri-upload-cloud-2-line text-brand-text text-base" aria-hidden="true"></i>
            <span className="text-brand-text font-semibold">{t('files.upload', { defaultValue: '上传' })}</span>
            {uploadingFiles.length > 1 && (
              <span className="text-ink-3">{uploadingIndex}/{uploadingFiles.length}</span>
            )}
            {uploadingFiles[uploadingIndex - 1]?.name && (
              <span className="truncate max-w-[120px] text-ink-2">{uploadingFiles[uploadingIndex - 1].name}</span>
            )}
            <span className="text-brand-text font-bold">{uploadingPercent}%</span>
            {uploadError && <span className="text-danger-text">{t('files.upload_failed', { error: uploadError })}</span>}
          </div>
        </div>
      )}
      {/* 简化拖拽上传覆盖层 - 减少层级嵌套 */}
      {dragActive && (
        <div className="absolute inset-0 z-[12000] pointer-events-none select-none bg-brand/10 backdrop-blur-sm rounded-card animate-in fade-in duration-300">
          {/* 拖拽指示区域 */}
          <div className="absolute inset-3 sm:inset-4 border-2 border-dashed border-brand/60 rounded-modal flex items-center justify-center px-4">
            <div className="text-center space-y-4">
              {/* 上传图标 */}
              <div className="w-16 h-16 mx-auto rounded-pill bg-brand/20 flex items-center justify-center animate-bounce">
                <i className="ri-upload-cloud-2-line text-3xl text-brand-text" aria-hidden="true"></i>
              </div>

              {/* 提示文字 */}
              <div className="space-y-2">
                <h3 className="text-xl font-semibold text-brand-text">
                  {t('files.drag_to_upload', { defaultValue: '松开上传文件' })}
                </h3>
                <p className="text-sm text-ink-2 max-w-xs mx-auto">
                  支持多文件同时上传，自动生成缩略图
                </p>
              </div>

              {/* 装饰性元素 */}
              <div className="flex justify-center space-x-2">
                <div className="w-2 h-2 bg-brand/60 rounded-pill animate-pulse"></div>
                <div className="w-2 h-2 bg-brand/60 rounded-pill animate-pulse" style={{ animationDelay: '0.2s' }}></div>
                <div className="w-2 h-2 bg-brand/60 rounded-pill animate-pulse" style={{ animationDelay: '0.4s' }}></div>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* 工具栏分区：①导航+操作（上传唯一主按钮）②查找（搜索+类型）/视图（排序+每页+网格列表）
          窄屏靠 flex-wrap 自然换行：操作组右对齐整组落到下一行，不逐个挤压溢出 */}
      <div className="border-b border-line-subtle/60 px-3 py-3 sm:px-4 flex flex-col gap-2">
        {/* ① 导航 + 操作 */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex-1 min-w-0 basis-[180px]">
            {renderBreadcrumbs()}
          </div>
          <div className="flex items-center gap-2 ml-auto shrink-0" role="group" aria-label={t('files.title')}>
            <IconButton
              icon={`ri-checkbox-${selecting ? 'multiple' : 'blank'}-line`}
              onClick={() => {
                if (showSelector) {
                  // 选择器：单/多选切换，切单选时收敛选中集
                  setMultiple(m => {
                    if (m) setSelectedFiles(prev => trimSelectionForSingle(prev));
                    return !m;
                  });
                } else {
                  // 管理页：进/出选择模式，退出清空选中集
                  setSelectionMode(v => {
                    if (v) setSelectedFiles([]);
                    return !v;
                  });
                }
              }}
              title={showSelector
                ? (multipleState ? t('files.single_select') : t('files.multi_select'))
                : (selectionMode ? t('files.exit_select_mode', { defaultValue: '退出选择模式' }) : t('files.enter_select_mode', { defaultValue: '选择模式（批量操作）' }))}
              variant="secondary"
              size="medium"
              selected={selecting}
            />
            <Button
              onClick={() => setShowNewFolderDialog(true)}
              variant="secondary"
              ariaLabel={t('files.new_folder')}
            >
              <i className="ri-folder-add-line text-base" aria-hidden="true"></i>
              <span className="hidden md:inline">{t('files.new_folder')}</span>
            </Button>
            <IconButton
              icon={isSyncing ? 'ri-refresh-line animate-spin' : 'ri-refresh-line'}
            onClick={async () => {
              showConfirm(
                t('files.r2sync_confirm') || '确定要全量同步R2存储桶所有文件到数据库吗？',
                '',
                async () => {
                  setIsSyncing(true);
                  setSyncResult(null);
                  setSyncDetailList([]);
                  try {
                    // 全量同步：循环 cursor 分页直到服务端 nextCursor=null，逐页累加结果
                    const PAGE_LIMIT = 20;
                    let cursor: number | null = 0;
                    let total = 0, inserted = 0, skipped = 0, failed = 0;
                    const failedList: any[] = [];
                    let pages = 0;
                    while (cursor !== null) {
                      if (++pages > 1000) throw new Error('r2sync: too many pages');
                      const res = await fetch(`${endpoint}/files/r2sync?limit=${PAGE_LIMIT}&cursor=${cursor}`, {
                        method: 'POST',
                        headers: headersWithAuth(),
                      });
                      const data = await res.json().catch(() => ({}));
                      if (!res.ok || data.error) {
                        throw new Error(data.error || String(res.status));
                      }
                      total = data.total ?? total;
                      inserted += data.inserted || 0;
                      skipped += data.skipped || 0;
                      failed += data.failed || 0;
                      if (Array.isArray(data.failedList)) failedList.push(...data.failedList);
                      const next: number | null = data.nextCursor ?? null;
                      if (next !== null && next <= cursor) throw new Error('r2sync: cursor not advancing');
                      cursor = next;
                      if (cursor !== null) {
                        setSyncResult(t('files.r2sync_progress', { processed: cursor, total }));
                      }
                    }
                    setSyncResult(t('files.r2sync_success', { total, inserted, skipped, failed }));
                    if (failedList.length > 0) setSyncDetailList(failedList);
                    setSyncDetailOpen(true);
                    refreshFiles(); // 不整页刷新，保留同步结果
                  } catch (e: any) {
                    setSyncResult(t('files.r2sync_failed', { error: e.message }));
                    setSyncDetailOpen(true);
                  }
                  setIsSyncing(false);
                }
              );
            }}
            title={t('files.r2sync')}
              variant="secondary"
              size="medium"
              disabled={isSyncing}
            />
            {/* 唯一主按钮：上传（带文字、品牌填充、最右位置稳定） */}
            <div className="relative">
              <Button
                onClick={() => uploadInputRef.current?.click()}
                variant="primary"
                disabled={isUploading}
                ariaLabel={t('files.upload')}
              >
                <i className="ri-upload-2-line text-base" aria-hidden="true"></i>
                <span>{t('files.upload')}</span>
              </Button>
              <input
                ref={uploadInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleFileUpload}
                accept={allowedTypes ? allowedTypes.map(type => type + '/*').join(',') : undefined}
              />
            </div>
          </div>
        </div>

        {/* ② 查找 + 视图 */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[160px] basis-[220px] sm:max-w-md">
            <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
              <i aria-hidden="true" className={`transition-all duration-base ${
                search !== debouncedSearch
                  ? 'ri-loader-4-line animate-spin text-brand-text'
                  : 'ri-search-line text-ink-3'
              }`}></i>
            </div>
            <input
              type="text"
              value={search}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearch(e.target.value)}
              placeholder={t('files.search_placeholder')}
              aria-label={t('files.search_placeholder')}
              className="block w-full h-10 pl-10 pr-10 border border-line-subtle rounded-control control-surface text-ink placeholder:text-control-placeholder focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-all duration-base text-sm"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-0 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-control text-ink-3 hover:text-brand-text hover:bg-brand/10 transition-colors duration-base focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                title={t('cancel')}
                aria-label={t('cancel')}
              >
                <i className="ri-close-line" aria-hidden="true"></i>
              </button>
            )}
          </div>

          {/* 类型筛选 */}
          <div className="relative shrink-0">
            <select
              value={typeFilter}
              onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                setTypeFilter(e.target.value);
                setCurrentPage(1);
              }}
              className="h-10 pl-3 pr-8 border border-line-subtle rounded-control control-surface text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-all duration-base text-sm max-w-full appearance-none cursor-pointer min-w-[104px]"
              title={t('files.type_filter', { defaultValue: '类型过滤' })}
              aria-label={t('files.type_filter', { defaultValue: '类型过滤' })}
            >
              <option value="" className="bg-surface text-ink">{t('files.type_all', { defaultValue: '全部类型' })}</option>
              <option value="image" className="bg-surface text-ink">{t('files.type_image', { defaultValue: '图片' })}</option>
              <option value="video" className="bg-surface text-ink">{t('files.type_video', { defaultValue: '视频' })}</option>
              <option value="audio" className="bg-surface text-ink">{t('files.type_audio', { defaultValue: '音频' })}</option>
              <option value="text" className="bg-surface text-ink">{t('files.type_text', { defaultValue: '文本' })}</option>
              <option value="application" className="bg-surface text-ink">{t('files.type_document', { defaultValue: '文档/其他' })}</option>
            </select>
            <i className="ri-arrow-down-s-line absolute right-2 top-1/2 transform -translate-y-1/2 text-ink-3 pointer-events-none text-sm" aria-hidden="true"></i>
          </div>

          {(debouncedSearch.trim() || typeFilter) && (
            <span className="text-xs text-ink-3 shrink-0" aria-live="polite">
              {t('files.filtered_count', {
                count: totalItems,
                defaultValue: `筛选结果：${totalItems} 项`,
              })}
            </span>
          )}

          {/* 视图组：排序（网格此前无入口，现与列表表头共用同一状态）+ 每页 + 网格/列表 */}
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <div className="relative shrink-0">
              <select
                value={sortBy}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                  if (e.target.value !== sortBy) handleSortChange(e.target.value);
                }}
                className="h-10 pl-3 pr-8 border border-line-subtle rounded-control control-surface text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-all duration-base text-sm max-w-full appearance-none cursor-pointer min-w-[88px]"
                title={t('sort.label')}
                aria-label={t('sort.label')}
              >
                <option value="name" className="bg-surface text-ink">{t('files.columns.name')}</option>
                <option value="size" className="bg-surface text-ink">{t('files.columns.size')}</option>
                <option value="date" className="bg-surface text-ink">{t('files.columns.date')}</option>
              </select>
              <i className="ri-arrow-down-s-line absolute right-2 top-1/2 transform -translate-y-1/2 text-ink-3 pointer-events-none text-sm" aria-hidden="true"></i>
            </div>
            <IconButton
              icon={sortOrder === 'asc' ? 'ri-arrow-up-line' : 'ri-arrow-down-line'}
              onClick={() => handleSortChange(sortBy)}
              title={`${t('sort.label')}: ${sortOrder === 'asc' ? '↑' : '↓'}`}
              variant="secondary"
              size="medium"
              selected={sortOrder === 'desc'}
            />
            <div className="relative shrink-0">
              <select
                value={itemsPerPage}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) => {
                  setItemsPerPage(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="h-10 pl-3 pr-8 border border-line-subtle rounded-control control-surface text-ink focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand transition-all duration-base text-sm max-w-full appearance-none cursor-pointer min-w-[88px]"
                title={t('files.page_size') || '每页数量'}
                aria-label={t('files.page_size') || '每页数量'}
              >
                {[10, 15, 20, 30].map(opt => (
                  <option key={opt} value={opt} className="bg-surface text-ink">{opt}{t('files.per_page', { defaultValue: '/页' })}</option>
                ))}
              </select>
              <i className="ri-arrow-down-s-line absolute right-2 top-1/2 transform -translate-y-1/2 text-ink-3 pointer-events-none text-sm" aria-hidden="true"></i>
            </div>
            <div className="flex rounded-control border border-line-subtle/60 control-surface overflow-hidden shrink-0" role="group">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                aria-pressed={viewMode === 'grid'}
                className={`w-10 h-10 transition-all duration-base flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50 ${viewMode === 'grid' ? 'bg-brand text-white' : 'hover:bg-brand/10 hover:text-brand-text text-ink-2'}`}
                title={t('files.grid_view')}
                aria-label={t('files.grid_view')}
              >
                <i className="ri-grid-line text-lg" aria-hidden="true"></i>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                aria-pressed={viewMode === 'list'}
                className={`w-10 h-10 border-l border-line-subtle/60 transition-all duration-base flex items-center justify-center focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand/50 ${viewMode === 'list' ? 'bg-brand text-white' : 'hover:bg-brand/10 hover:text-brand-text text-ink-2'}`}
                title={t('files.list_view')}
                aria-label={t('files.list_view')}
              >
                <i className="ri-list-check text-lg" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </div>
      </div>

        {/* 文件列表主体 - 使用统一容器高度 */}
        <div>
          {isLoading ? (
            viewMode === 'grid' ? (
              <FileSkeleton />
            ) : (
              <div className="flex items-center justify-center h-64">
                <Loading size="large" />
              </div>
            )
          ) : (
            <div className={`transition-opacity duration-300 ${isPageChanging ? 'opacity-50' : 'opacity-100'}`}>
              {viewMode === 'grid' ? renderGridView() : renderListView()}
            </div>
          )}
        </div>
      
      {/* 批量操作栏（P1：底部遮挡）：sticky 粘在滚动容器底部，在流内占位
          不遮挡最后一行/分页，选择器弹窗内也不必滚到底才够得着确认。
          顺序稳定：计数 | 下载/移动（次级）| 删除（危险填充）| 确认选择（主色，最右） */}
      {selecting && selectedFiles.length > 0 && (
        <div className="sticky bottom-3 z-20 mx-3 sm:mx-auto sm:w-fit max-w-full rounded-card border border-line-subtle/60 bg-surface shadow-enhanced-lg px-3 py-2">
          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className="inline-flex items-center gap-1.5 h-10 px-2 text-sm font-medium text-ink-2" aria-live="polite">
              <i className="ri-checkbox-multiple-line text-brand-text" aria-hidden="true"></i>
              {t('files.selected', { count: selectedFiles.length })}
              {countOffPageSelection(selectedFiles, files) > 0 && (
                <span className="text-xs text-ink-3">
                  {t('files.selected_off_page', {
                    count: countOffPageSelection(selectedFiles, files),
                    defaultValue: `（含其他页 ${countOffPageSelection(selectedFiles, files)} 个）`,
                  })}
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={() => setSelectedFiles([])}
              className="w-10 h-10 flex items-center justify-center rounded-control text-ink-3 hover:text-brand-text hover:bg-brand/10 transition-colors duration-base focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              title={t('cancel')}
              aria-label={t('cancel')}
            >
              <i className="ri-close-line" aria-hidden="true"></i>
            </button>
            <span className="w-px h-6 bg-line" aria-hidden="true"></span>
            <button
              type="button"
              onClick={handleBatchDownload}
              className="h-10 px-3 inline-flex items-center gap-1.5 text-sm border border-line-subtle/60 text-ink-2 rounded-control transition-colors duration-base hover:border-brand hover:text-brand-text hover:bg-brand/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              title={t('files.download')}
              aria-label={t('files.download')}
            >
              <i className="ri-download-2-line" aria-hidden="true"></i>
              <span className="hidden sm:inline">{t('files.download')}</span>
            </button>
            <button
              type="button"
              onClick={handleBatchMove}
              className="h-10 px-3 inline-flex items-center gap-1.5 text-sm border border-line-subtle/60 text-ink-2 rounded-control transition-colors duration-base hover:border-brand hover:text-brand-text hover:bg-brand/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              title={t('files.move')}
              aria-label={t('files.move')}
            >
              <i className="ri-folder-transfer-line" aria-hidden="true"></i>
              <span className="hidden sm:inline">{t('files.move')}</span>
            </button>
            <button
              type="button"
              onClick={handleBatchDelete}
              className="h-10 px-3 inline-flex items-center gap-1.5 text-sm font-medium bg-danger text-white border border-danger rounded-control shadow-enhanced transition-colors duration-base hover:bg-danger-hover active:bg-danger-active focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              title={t('files.delete')}
              aria-label={t('files.delete')}
            >
              <i className="ri-delete-bin-line" aria-hidden="true"></i>
              <span className="hidden sm:inline">{t('files.delete')}</span>
            </button>
            {onSelect && (
            <button
              type="button"
              onClick={handleConfirmSelection}
              className="h-10 px-4 inline-flex items-center gap-1.5 text-sm font-medium bg-brand text-white border border-brand rounded-control shadow-enhanced transition-colors duration-base hover:bg-brand-hover active:bg-brand-active focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
              title={t('files.confirm_selection')}
              aria-label={t('files.confirm_selection')}
            >
              <i className="ri-check-line" aria-hidden="true"></i>
              <span className="hidden sm:inline">{t('confirm')}</span>
            </button>
            )}
          </div>
        </div>
      )}

      {/* 新建文件夹对话框 */}
      {showNewFolderDialog && (
        <AppModal
          isOpen={showNewFolderDialog}
          onRequestClose={() => setShowNewFolderDialog(false)}
          style={macOSModalStyles}
          ariaHideApp={false}
        >
          <div className={`${MODAL_CONTAINER_CLASSES.standard} max-w-md w-full`}>
            <h3 className="text-base font-semibold text-ink mb-4">{t('files.create_folder', { defaultValue: '新建文件夹' })}</h3>
            <input
              ref={folderNameInputRef}
              type="text"
              className="w-full h-10 px-3 border border-line-subtle rounded-control control-surface text-ink placeholder:text-control-placeholder focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
              placeholder={t('files.folder_name')}
              aria-label={t('files.folder_name')}
              autoFocus
            />
            <div className="flex flex-wrap justify-end gap-2 mt-5 pt-4 border-t border-line-subtle/60">
              <Button onClick={() => setShowNewFolderDialog(false)} title={t('cancel')} secondary className="min-w-[88px]" />
              <Button onClick={handleCreateFolder} title={typeof t('create_action.title') === 'string' ? t('create_action.title') : '创建'} className="min-w-[88px]" />
            </div>
          </div>
        </AppModal>
      )}
      
      {/* 错误信息对话框（P1：可关闭重试，不逼整页刷新） */}
      {visibleError && (
        <AppModal
          isOpen={!!visibleError}
          onRequestClose={closeErrorDialog}
          style={macOSModalStyles}
          ariaHideApp={false}
        >
          <div className={`${MODAL_CONTAINER_CLASSES.standard} max-w-md w-full`}>
            <h3 className="text-base font-semibold text-danger-text mb-4">{t('alert')}</h3>
            <p className="mb-6 text-ink-2 break-words">{t('files.load_error', { error: visibleError })}</p>
            <div className="flex flex-wrap justify-end gap-2 mt-5 pt-4 border-t border-line-subtle/60">
              <Button onClick={closeErrorDialog} title={t('close')} secondary className="min-w-[88px]" />
              <Button onClick={retryAfterError} title={t('retry', { defaultValue: '重试' })} className="min-w-[88px]" />
            </div>
          </div>
        </AppModal>
      )}

      {/* 引用详情弹窗 */}
      {refDialogOpen && (
        <AppModal
          isOpen={refDialogOpen}
          onRequestClose={() => setRefDialogOpen(false)}
          style={macOSModalStyles}
          ariaHideApp={false}
        >
          <div className={`${MODAL_CONTAINER_CLASSES.standard} max-w-md w-full`}>
            <h3 className="text-base font-semibold text-ink mb-4">{t('files.ref_detail')}</h3>
            {refDialogLoading ? (
              <div className="text-center text-ink-3">{t('loading')}</div>
            ) : refDialogError ? (
              <div className="text-danger-text break-words">{refDialogError}</div>
            ) : refDialogRefs.length === 0 ? (
              <div className="text-ink-3">{t('files.ref_none')}</div>
            ) : (
              <ul className="space-y-2">
                {refDialogRefs.map(ref => (
                  <li key={ref.id}>
                    <a href={`/feed/${ref.id}`} target="_blank" rel="noopener" className="text-brand-text hover:underline break-words">
                      {ref.title || t('files.ref_no_title')}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap justify-end gap-2 mt-5 pt-4 border-t border-line-subtle/60">
              <Button onClick={() => setRefDialogOpen(false)} title={t('close')} secondary className="min-w-[88px]" />
            </div>
          </div>
        </AppModal>
      )}

      {/* 移动弹窗：第一步选/输目标文件夹，第二步预检汇总确认 */}
      {showMoveDialog && (
        <AppModal
          isOpen={showMoveDialog}
          onRequestClose={() => setShowMoveDialog(false)}
          style={macOSModalStyles}
          ariaHideApp={false}
        >
          <div className={`${MODAL_CONTAINER_CLASSES.standard} max-w-md w-full`}>
            <h3 className="text-base font-semibold text-ink mb-4">
              {movePrecheck ? t('files.move_precheck_title') : t('files.move_to')}
            </h3>
            {!movePrecheck ? (
              <>
                <div className="text-sm text-ink-2 mb-2">{t('files.move_pick_folder')}</div>
                <div
                  className="max-h-48 overflow-y-auto border border-line-subtle rounded-control control-surface p-1 mb-1"
                  role="listbox"
                  aria-label={t('files.move_pick_folder')}
                >
                  {['/', ...(moveFolders ?? [])].map((folderPath) => {
                    const normalizedInput = moveTargetPath.trim()
                      ? normalizeParentPath(moveTargetPath)
                      : '';
                    const isSelected = normalizedInput === folderPath;
                    // 选中了文件夹时，其自身/子目录不可作为目标
                    const isDisabled = selectedFiles.some(
                      (f) => f.isFolder
                        && (folderPath === normalizeParentPath(f.path)
                          || folderPath.startsWith(normalizeParentPath(f.path) + '/'))
                    );
                    return (
                      <button
                        key={folderPath}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={isDisabled}
                        title={isDisabled ? t('files.move_folder_disabled_self') : folderPath}
                        onClick={() => setMoveTargetPath(folderPath)}
                        className={`w-full min-h-10 px-3 py-2 text-left text-sm rounded-control break-all transition-colors duration-base focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${
                          isSelected
                            ? 'bg-brand/10 text-brand-text font-medium'
                            : 'text-ink hover:bg-surface-secondary'
                        } ${isDisabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
                      >
                        {folderPath === '/' ? `${t('files.root')} (/)` : folderPath}
                        {isDisabled ? ` ${t('files.move_folder_disabled_self')}` : ''}
                      </button>
                    );
                  })}
                  {moveFoldersLoading && (
                    <div className="px-3 py-2 text-sm text-ink-3">{t('files.move_folders_loading')}</div>
                  )}
                </div>
                {moveFoldersError && (
                  <div className="text-sm text-danger-text mb-2">{t('files.move_folders_load_failed')}</div>
                )}
                {moveFoldersTruncated && moveFolders && (
                  <div className="text-sm text-ink-3 mb-2">
                    {t('files.move_folders_truncated', { count: moveFolders.length })}
                  </div>
                )}
                <div className="text-sm text-ink-2 mt-3 mb-2">{t('files.move_or_type')}</div>
                <input
                  type="text"
                  className="w-full h-10 px-3 border border-line-subtle rounded-control control-surface text-ink placeholder:text-control-placeholder focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
                  placeholder={t('files.target_folder')}
                  aria-label={t('files.target_folder')}
                  value={moveTargetPath}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setMoveTargetPath(e.target.value)}
                  autoFocus
                />
                {moveTargetPath.trim() !== '' && (() => {
                  const checked = validateParentPathInput(moveTargetPath);
                  return checked.ok ? (
                    <div className="text-sm text-ink-3 mt-2 break-all">
                      {t('files.move_normalized_target', { path: checked.path })}
                    </div>
                  ) : (
                    <div className="text-sm text-danger-text mt-2">{t('files.move_path_invalid')}</div>
                  );
                })()}
                <div className="flex flex-wrap justify-end gap-2 mt-5 pt-4 border-t border-line-subtle/60">
                  <Button onClick={() => setShowMoveDialog(false)} title={t('cancel')} secondary className="min-w-[88px]" />
                  <Button
                    onClick={runMovePrecheck}
                    title={movePrechecking ? t('files.moving') : t('files.move_precheck_button')}
                    disabled={movePrechecking}
                    className="min-w-[88px]"
                  />
                </div>
              </>
            ) : (
              <>
                <div className="space-y-2 text-sm text-ink-2 break-words">
                  <div className="text-ink font-medium">
                    {t('files.move_will_move', {
                      count: movePrecheck.executable.length,
                      path: movePrecheck.target,
                    })}
                  </div>
                  {movePrecheck.executable.length > 0 && (
                    <div>{movePrecheck.executable.map((f) => f.name).join(', ')}</div>
                  )}
                  {movePrecheck.skippedSameDir.length > 0 && (
                    <div>
                      {t('files.move_skipped_same_dir', {
                        names: movePrecheck.skippedSameDir.map((f) => f.name).join(', '),
                      })}
                    </div>
                  )}
                  {movePrecheck.carriedByParent.length > 0 && (
                    <div>
                      {t('files.move_carried_by_parent', {
                        names: movePrecheck.carriedByParent.map((c) => c.item.name).join(', '),
                      })}
                    </div>
                  )}
                  {(['referenced', 'self_or_subfolder', 'target_exists', 'duplicate_in_selection'] as const).map(
                    (reason) => {
                      const items = movePrecheck.blocked.filter((b) => b.reason === reason);
                      if (items.length === 0) return null;
                      const names = items
                        .map((b) => (b.detail ? `${b.item.name}（${b.detail}）` : b.item.name))
                        .join(', ');
                      return (
                        <div key={reason} className="text-danger-text">
                          {t(`files.move_blocked_${reason}`, { names })}
                        </div>
                      );
                    }
                  )}
                  {movePrecheck.sameNameWarnings.length > 0 && (
                    <div>
                      {t('files.move_warn_same_name', {
                        names: movePrecheck.sameNameWarnings.map((f) => f.name).join(', '),
                      })}
                    </div>
                  )}
                  {moveTargetNote && <div>{moveTargetNote}</div>}
                  {movePrecheck.executable.length === 0 && (
                    <div className="text-danger-text">{t('files.move_none_executable')}</div>
                  )}
                </div>
                <div className="flex flex-wrap justify-end gap-2 mt-5 pt-4 border-t border-line-subtle/60">
                  <Button
                    onClick={() => setMovePrecheck(null)}
                    title={t('files.move_back')}
                    secondary
                    disabled={moving}
                    className="min-w-[88px]"
                  />
                  <Button
                    onClick={executeBatchMove}
                    title={moving ? t('files.moving') : t('files.move_confirm_execute')}
                    disabled={moving || movePrecheck.executable.length === 0}
                    className="min-w-[88px]"
                  />
                </div>
              </>
            )}
          </div>
        </AppModal>
      )}

      {/* 重命名弹窗 */}
      {showRenameDialog && (
        <AppModal
          isOpen={showRenameDialog}
          onRequestClose={() => setShowRenameDialog(false)}
          style={macOSModalStyles}
          ariaHideApp={false}
        >
          <div className={`${MODAL_CONTAINER_CLASSES.standard} max-w-md w-full`}>
            <h3 className="text-base font-semibold text-ink mb-4">{t('files.rename_prompt') || '请输入新文件名'}</h3>
            <input
              type="text"
              className="w-full h-10 px-3 border border-line-subtle rounded-control control-surface text-ink placeholder:text-control-placeholder focus:outline-none focus:ring-2 focus:ring-brand/30 focus:border-brand"
              value={renameValue}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setRenameValue(e.target.value)}
              aria-label={t('files.rename_prompt')}
              autoFocus
            />
            {renameValue !== '' && (() => {
              const checked = validateRenameInput(renameValue);
              if (checked.ok) return null;
              return (
                <div className="text-sm text-danger-text mt-2">
                  {checked.error === 'required' ? t('files.rename_empty') : t('files.rename_invalid')}
                </div>
              );
            })()}
            <div className="flex flex-wrap justify-end gap-2 mt-5 pt-4 border-t border-line-subtle/60">
              <Button onClick={() => setShowRenameDialog(false)} title={t('cancel')} secondary className="min-w-[88px]" />
              <Button onClick={confirmRename} title={t('confirm')} className="min-w-[88px]" />
            </div>
          </div>
        </AppModal>
      )}

      {/* R2同步结果弹窗 */}
      {syncDetailOpen && (
        <AppModal
          isOpen={syncDetailOpen}
          onRequestClose={() => setSyncDetailOpen(false)}
          style={macOSModalStyles}
          ariaHideApp={false}
        >
          <div className={`${MODAL_CONTAINER_CLASSES.standard} max-w-md w-full`}>
            <h3 className="text-base font-semibold text-ink mb-4">{t('files.r2sync_result', { defaultValue: 'R2同步结果' })}</h3>
            <div className="mb-4 text-ink-2 whitespace-pre-line break-all">
              {syncResult}
            </div>
            {syncDetailList && syncDetailList.length > 0 && (
              <div className="mb-4 max-h-40 overflow-y-auto bg-surface-secondary rounded-control p-2 text-xs text-ink-2">
                <ul className="list-disc pl-5">
                  {syncDetailList.map((item, idx) => (
                    <li key={idx}>{typeof item === 'string' ? item : JSON.stringify(item)}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2 mt-5 pt-4 border-t border-line-subtle/60">
              <Button onClick={() => setSyncDetailOpen(false)} title={t('close')} secondary className="min-w-[88px]" />
            </div>
          </div>
        </AppModal>
      )}

      {/* 图片预览弹窗 */}
      {previewOpen && createPortal(
        <FilePreview files={previewableFiles} current={previewIndex} onClose={() => setPreviewOpen(false)} />,
        document.body
      )}
      </div>
    </UnifiedContainer>
  );
}