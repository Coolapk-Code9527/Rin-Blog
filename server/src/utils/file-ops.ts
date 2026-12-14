// 文件操作纯函数（P0 止血）：路径/键推导与 r2sync 分页参数，可单测、无副作用。

/** S3_FOLDER / S3_CACHE_FOLDER 规范化：去首尾斜杠与空白，空值返回 ''。 */
export function normalizeS3Folder(folder: string | null | undefined): string {
    if (!folder) return '';
    return folder.trim().replace(/^\/+|\/+$/g, '');
}

/** 规范化并去重一组 S3 特殊文件夹配置。 */
export function normalizeS3Folders(folders: Array<string | null | undefined>): string[] {
    return [...new Set(folders.map(normalizeS3Folder).filter(Boolean))];
}

export const R2SYNC_DEFAULT_LIMIT = 20;
export const R2SYNC_MAX_LIMIT = 50;

/** r2sync 单页条数：非法/缺省回落默认值，夹在 [1, MAX]。 */
export function clampR2SyncLimit(raw: unknown): number {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return R2SYNC_DEFAULT_LIMIT;
    return Math.min(Math.max(Math.floor(n), 1), R2SYNC_MAX_LIMIT);
}

/** r2sync 游标：非法/负数回落 0。 */
export function clampR2SyncCursor(raw: unknown): number {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.floor(n);
}

/** DB 路径（/a/b）转 R2 key（a/b）。 */
export function pathToR2Key(path: string): string {
    return path.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** 缩略图 R2 key：与文件同目录的 thumb_<hash>。 */
export function thumbKeyFor(parentPath: string | null | undefined, thumbnailHash: string): string {
    const dir = parentPath && parentPath !== '/' ? pathToR2Key(parentPath) : '';
    return dir ? `${dir}/thumb_${thumbnailHash}` : `thumb_${thumbnailHash}`;
}

/** 文件夹占位对象 R2 key：<folder>/.keep。 */
export function keepKeyFor(folderPath: string): string {
    const dir = pathToR2Key(folderPath);
    return dir ? `${dir}/.keep` : '.keep';
}

/**
 * 路径前缀替换：path 等于 oldPrefix 或在其下时换成 newPrefix 前缀，否则原样返回。
 * 用 '/' 边界判断，避免 /images2 被 /images 误伤。
 */
export function replacePathPrefix(path: string, oldPrefix: string, newPrefix: string): string {
    if (path === oldPrefix) return newPrefix;
    if (path.startsWith(oldPrefix + '/')) return newPrefix + path.slice(oldPrefix.length);
    return path;
}

export interface FolderChildRow {
    id: number;
    path: string;
    parentPath: string | null;
    isFolder: number;
    thumbnailHash: string | null;
}

export interface R2KeyMove {
    from: string;
    to: string;
    kind: 'file' | 'thumbnail' | 'keep';
    /** 缩略图/.keep 缺失可容忍（旧数据可能没有），主文件缺失必须中止。 */
    optional: boolean;
}

/**
 * 文件夹改名/移动时需要迁移的全部 R2 对象：
 * 子文件本体、子文件缩略图、文件夹自身与子文件夹的 .keep。
 */
export function planFolderKeyMoves(
    oldFolderPath: string,
    newFolderPath: string,
    children: FolderChildRow[],
): R2KeyMove[] {
    const moves: R2KeyMove[] = [];
    const seen = new Set<string>();
    const push = (move: R2KeyMove) => {
        if (move.from === move.to || seen.has(move.from)) return;
        seen.add(move.from);
        moves.push(move);
    };
    // 文件夹自身的 .keep
    push({ from: keepKeyFor(oldFolderPath), to: keepKeyFor(newFolderPath), kind: 'keep', optional: true });
    for (const child of children) {
        const newChildPath = replacePathPrefix(child.path, oldFolderPath, newFolderPath);
        if (child.isFolder) {
            push({ from: keepKeyFor(child.path), to: keepKeyFor(newChildPath), kind: 'keep', optional: true });
        } else {
            push({ from: pathToR2Key(child.path), to: pathToR2Key(newChildPath), kind: 'file', optional: false });
            if (child.thumbnailHash) {
                const newParent = replacePathPrefix(child.parentPath || '/', oldFolderPath, newFolderPath);
                push({
                    from: thumbKeyFor(child.parentPath, child.thumbnailHash),
                    to: thumbKeyFor(newParent, child.thumbnailHash),
                    kind: 'thumbnail',
                    optional: true,
                });
            }
        }
    }
    return moves;
}
