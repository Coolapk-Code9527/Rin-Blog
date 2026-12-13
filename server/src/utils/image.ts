import { CACHED_REGEX } from './regex-cache';

// 缩略图已改客户端 canvas 生成（见 client/src/utils/imageThumbnail.ts），
// 服务端不再引入 wasm-image-optimization（原占 bundle 约 4.9MB 且免费 CPU 必超限）。

const imageCache = new Map<string, string | undefined>();

export function extractImage(content: string) {
    if (!content) return undefined;
    const searchContent = content.length > 1000 ? content.slice(0, 1000) : content;
    const cacheKey = searchContent.slice(0, 100);
    if (imageCache.has(cacheKey)) {
        return imageCache.get(cacheKey);
    }
    const img_match = CACHED_REGEX.IMAGE_EXTRACT.exec(searchContent);
    const avatar = img_match ? img_match[1] : undefined;
    if (imageCache.size > 100) {
        const firstKey = imageCache.keys().next().value;
        if (firstKey) imageCache.delete(firstKey);
    }
    imageCache.set(cacheKey, avatar);
    return avatar;
}
