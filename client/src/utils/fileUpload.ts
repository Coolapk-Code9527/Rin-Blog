/**
 * 通用文件上传工具，支持视频缩略图生成
 */

import { client } from '../main';
import { headersWithAuth } from './auth';
import { generateVideoThumbnail, isVideoFile } from './videoThumbnail';
import { generateImageThumbnail, isImageFile, measureImageSize } from './imageThumbnail';
import { assertUploadData } from './uploadResult';

export interface UploadOptions {
  parentPath?: string;
  onProgress?: (progress: number) => void;
  generateThumbnail?: boolean; // 是否生成缩略图，默认true
}

export interface UploadResult {
  id: number;
  url: string;
  thumbnailUrl?: string;
  hash: string;
  name: string;
  size: number;
  mimeType: string;
  // 错误处理字段
  success?: boolean;
  error?: string;
  fileName?: string;
}


/** 上传缩略图 blob 并关联主文件，返回 hash（失败返回 undefined，不影响主流程） */
export async function uploadThumbnailBlob(
  blob: Blob,
  parentPath: string,
  mainFileId?: number
): Promise<string | undefined> {
  const buffer = await blob.arrayBuffer();
  const hashArray = await crypto.subtle.digest('SHA-1', buffer);
  const thumbnailHash = Array.from(new Uint8Array(hashArray))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
  const { endpoint } = await import('../main');
  const uploadResponse = await fetch(`${endpoint}/files/upload-thumbnail`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Thumbnail-Parent': parentPath,
      ...headersWithAuth()
    },
    body: buffer
  });
  if (!uploadResponse.ok) return undefined;
  if (mainFileId) {
    const linkResponse = await fetch(`${endpoint}/files/${mainFileId}/thumbnail`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...headersWithAuth() },
      body: JSON.stringify({ thumbnailHash })
    });
    if (!linkResponse.ok) return undefined;
  }
  return thumbnailHash;
}

/**
 * 上传单个文件，支持图片/视频缩略图生成（客户端 canvas）
 */
export async function uploadFile(
  file: File,
  options: UploadOptions = {}
): Promise<UploadResult> {
  const { 
    parentPath = '/', 
    onProgress, 
    generateThumbnail = true 
  } = options;

  try {
    // 上传主文件
    onProgress?.(10);
    const imageSize = await measureImageSize(file);
    const response = await client.files.index.post(
      {
        file,
        name: file.name,
        parentPath,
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
      throw new Error(errMsg);
    }

    const fileData = response.data as any;
    // 真实结果校验：缺 id/url 的响应按失败处理，不假成功
    const verified = assertUploadData(fileData);

    onProgress?.(50);

    let thumbnailUrl: string | undefined;

    // 图片/视频缩略图均在客户端生成（服务端已移除 wasm 处理）
    if (generateThumbnail && (isVideoFile(file) || isImageFile(file))) {
      try {
        const thumbnailBlob = isVideoFile(file)
          ? await generateVideoThumbnail(file, 1, 400, 300, 0.8)
          : await generateImageThumbnail(file, 400, 0.8);
        onProgress?.(70);
        const thumbnailHash = await uploadThumbnailBlob(thumbnailBlob, parentPath, fileData.id);
        if (thumbnailHash) {
          const thumbnailKey = parentPath === '/'
            ? `thumb_${thumbnailHash}`
            : `${parentPath.replace(/^\//, '')}/thumb_${thumbnailHash}`;
          const { endpoint } = await import('../main');
          thumbnailUrl = `${endpoint.replace('/api', '')}/${thumbnailKey}`;
        }
        onProgress?.(85);
      } catch (error) {
        console.error('缩略图生成失败:', error);
        // 缩略图生成失败不影响主流程
      }
    }

    onProgress?.(100);

    return {
      id: verified.id,
      url: verified.url,
      thumbnailUrl,
      hash: fileData.hash,
      name: fileData.name || file.name,
      size: fileData.size || file.size,
      mimeType: fileData.mimeType || file.type
    };

  } catch (error: any) {
    console.error('文件上传失败:', error);
    throw new Error(error.message || '文件上传失败');
  }
}

/**
 * 批量上传文件
 */
export async function uploadFiles(
  files: File[], 
  options: UploadOptions = {},
  onFileProgress?: (fileIndex: number, progress: number) => void,
  onOverallProgress?: (progress: number) => void
): Promise<UploadResult[]> {
  const results: UploadResult[] = [];
  
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    
    try {
      const result = await uploadFile(file, {
        ...options,
        onProgress: (progress) => {
          onFileProgress?.(i, progress);
          // 计算总体进度
          const overallProgress = ((i / files.length) * 100) + (progress / files.length);
          onOverallProgress?.(Math.round(overallProgress));
        }
      });
      
      results.push(result);
    } catch (error) {
      console.error(`文件 ${file.name} 上传失败:`, error);
      // 将错误信息添加到结果中，让用户知道哪些文件上传失败
      results.push({
        id: -1, // 错误标识
        url: '',
        hash: '',
        name: file.name,
        size: file.size,
        mimeType: file.type,
        success: false,
        error: error instanceof Error ? error.message : '上传失败',
        fileName: file.name
      });
      // 继续上传其他文件
    }
  }
  
  return results;
}

/**
 * 检查文件类型是否支持缩略图
 */
export function supportsThumbnail(file: File): boolean {
  return file.type.startsWith('image/') || file.type.startsWith('video/');
}
