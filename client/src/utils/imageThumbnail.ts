/**
 * 客户端图片缩略图生成（canvas），替代服务端 wasm 处理。
 * 免费 Workers 10ms CPU 下服务端解码原图必超限，缩略图在浏览器生成后
 * 经 /files/upload-thumbnail 上传并 PATCH 关联主文件。
 */
/** 量测图片原始宽高随上传落库（files.width/height），前端预留比例防 CLS；失败返回空不阻断上传 */
export async function measureImageSize(file: File): Promise<{ width: number; height: number } | undefined> {
  if (!isImageFile(file)) return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size.width > 0 && size.height > 0 ? size : undefined;
  } catch {
    return undefined;
  }
}

export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') && file.type !== 'image/svg+xml';
}

export async function generateImageThumbnail(
  file: File,
  maxSize = 400,
  quality = 0.8
): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('canvas 2d context unavailable');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', quality)
    );
    if (blob && blob.type === 'image/webp') return blob;
    const jpeg = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality)
    );
    if (!jpeg) throw new Error('thumbnail encode failed');
    return jpeg;
  } finally {
    bitmap.close();
  }
}
