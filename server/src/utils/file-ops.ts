// 文件操作纯函数与 R2 助手（P0 止血 + 移动/重命名审查修复）：路径规范化、键推导、
// R2 预检/复制/回滚/删旧。S3 客户端以结构类型注入，可用假客户端单测。
import {
    CopyObjectCommand,
    DeleteObjectCommand,
    HeadObjectCommand,
    PutObjectCommand,
} from "@aws-sdk/client-s3";

/** 结构化的 S3 客户端（真实 S3Client 与测试假客户端都满足）。 */
export interface S3Like {
    send(command: any): Promise<any>;
}

export function errMsg(e: any): string {
    return e?.message || String(e);
}

export function isNoSuchKey(e: any): boolean {
    return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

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

// ---- 路径规范化与名称校验（移动/重命名审查修复） ----

/**
 * 父路径规范化：trim、逐段 trim、折叠连续斜杠、补前导斜杠、去尾斜杠（根目录保留 '/'）。
 * 空/纯空格返回 null（调用方报 400），不擅自当作根目录，避免误移。
 * 例：'a/b'->'/a/b'，'//a//b/'->'/a/b'，' /a '->'/a'，'/'->'/'，'  '->null。
 */
export function normalizeParentPath(raw: string | null | undefined): string | null {
    if (raw == null) return null;
    const segments = raw.split('/').map((s) => s.trim()).filter(Boolean);
    if (segments.length === 0) {
        return /^\/+$/.test(raw.trim()) ? '/' : null;
    }
    return '/' + segments.join('/');
}

/** 重命名规范化：trim 后为空（纯空格）返回 null，调用方拒绝。 */
export function normalizeRename(raw: string | null | undefined): string | null {
    if (raw == null) return null;
    const name = raw.trim();
    return name ? name : null;
}

/** 单段路径名安全校验：非空、非 . / ..、不含斜杠/反斜杠/控制字符。文件显示名用此口径（#?% 允许，不进 URL）。 */
export function isSafePathSegment(seg: string): boolean {
    return !!seg && seg !== '.' && seg !== '..' && !/[\\/\u0000-\u001f]/.test(seg);
}

/**
 * 文件夹名校验：在 isSafePathSegment 基础上拒绝 # ? %。
 * 二选一取「拒绝」而非 URL 编码：buildFileUrl 不做编码，含 # 的文件夹链接会被截断、
 * 含 % 会被二次解码；拒绝新建/改名可从源头堵住。存量含特殊字符的文件夹仍可作为
 * 移动目标/上传目录（isSafeParentPath 不拒），不阻断既有数据操作。
 */
export function isSafeFolderName(seg: string): boolean {
    return isSafePathSegment(seg) && !/[#?%]/.test(seg);
}

/** 父路径（已规范化）逐段校验；段是既有文件夹名，用宽口径兼容存量特殊字符文件夹。 */
export function isSafeParentPath(p: string): boolean {
    if (p === '/' || p === '') return true;
    return p.split('/').filter(Boolean).every(isSafePathSegment);
}

// ---- 共享缩略图判定 ----

export interface ThumbnailUserRow {
    id: number;
    parentPath: string | null;
    thumbnailHash: string | null;
}

/**
 * 缩略图对象是否仍被 excludeIds 之外的文件共享使用。
 * 同目录 + 同 thumbnailHash 的文件共享一个 thumb_<hash> 对象；删旧/删除前必须查，
 * 有共享则保留对象，否则同目录其他文件的缩略图会被误删。
 */
export function thumbnailSharedBy(
    rows: ThumbnailUserRow[],
    thumbKey: string,
    excludeIds: ReadonlySet<number>,
): ThumbnailUserRow[] {
    return rows.filter((r) =>
        !excludeIds.has(r.id)
        && !!r.thumbnailHash
        && thumbKeyFor(r.parentPath, r.thumbnailHash) === thumbKey);
}

// ---- R2 预检 / 复制 / 回滚 / 删旧 ----

/** Head 单个对象：存在 true、不存在 false、其他错误抛错（不把故障误判为不存在）。 */
export async function r2ObjectExists(s3: S3Like, bucket: string, key: string): Promise<boolean> {
    try {
        await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
        return true;
    } catch (e: any) {
        if (isNoSuchKey(e)) return false;
        throw e;
    }
}

/**
 * 目标预检：返回已存在的目标 key 列表（去重）。移动/改名前调用，
 * 任一目标已存在即应 409 中止，绝不覆盖孤儿对象；Head 故障抛错由调用方报 502。
 */
export async function findExistingR2Targets(s3: S3Like, bucket: string, keys: string[]): Promise<string[]> {
    const existing: string[] = [];
    for (const key of [...new Set(keys)]) {
        if (await r2ObjectExists(s3, bucket, key)) existing.push(key);
    }
    return existing;
}

/**
 * R2 对象复制：CopyObjectCommand 服务端复制（R2 S3 兼容支持），不经 Worker 流式转发，
 * 且默认 MetadataDirective=COPY 保留 ContentType/CacheControl/自定义 metadata/Content-Disposition。
 * CopySource 按段 URL 编码（key 可含空格/中文等）。
 * S3 CopyObject 个别错误可能以 200 内嵌错误返回：响应缺 CopyObjectResult 时 Head 目标确认，
 * 确认不到按失败抛错，避免假成功后删旧丢数据。
 */
export async function copyR2Object(s3: S3Like, bucket: string, fromKey: string, toKey: string): Promise<void> {
    const copySource = `${bucket}/${fromKey.split('/').map(encodeURIComponent).join('/')}`;
    const result = await s3.send(new CopyObjectCommand({
        Bucket: bucket,
        Key: toKey,
        CopySource: copySource,
    }));
    if (!result?.CopyObjectResult) {
        const ok = await r2ObjectExists(s3, bucket, toKey).catch(() => false);
        if (!ok) {
            throw new Error(`复制结果无法确认（目标对象不存在）：${fromKey} -> ${toKey}`);
        }
    }
}

export interface CopyR2KeysResult {
    warnings: string[];
    /** 本次新建的目标 key（预检已保证此前不存在）；D1 更新失败时只回滚这些。 */
    created: string[];
}

/** 回滚本次新建的 R2 目标对象（best effort）；返回未能删除的 key 列表。 */
export async function rollbackCreatedR2Keys(s3: S3Like, bucket: string, created: string[]): Promise<string[]> {
    const leftover: string[] = [];
    for (const key of created) {
        try {
            await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
        } catch (e) {
            console.warn('R2 移动回滚清理失败:', key, e);
            leftover.push(key);
        }
    }
    return leftover;
}

/**
 * 批量复制 R2 对象（移动/改名第一阶段，调用前须先 findExistingR2Targets 预检）。
 * 任一必需对象失败：只删除本次已新建的目标、抛错，调用方尚未改 D1，旧路径完好，
 * 目标处原有对象（预检已排除）不会被误删。optional 对象（缩略图/.keep）缺失跳过并记
 * warning；.keep 缺失时在目标处补建空占位，保持文件夹语义。
 */
export async function copyR2Keys(s3: S3Like, bucket: string, moves: R2KeyMove[]): Promise<CopyR2KeysResult> {
    const warnings: string[] = [];
    const created: string[] = [];
    try {
        for (const move of moves) {
            try {
                await copyR2Object(s3, bucket, move.from, move.to);
                created.push(move.to);
            } catch (e: any) {
                if (move.optional && isNoSuchKey(e)) {
                    if (move.kind === 'keep') {
                        await s3.send(new PutObjectCommand({
                            Bucket: bucket, Key: move.to, Body: '', ContentType: 'text/plain',
                        }));
                        created.push(move.to);
                    } else {
                        warnings.push(`缩略图缺失，已跳过：${move.from}`);
                    }
                    continue;
                }
                throw new Error(`R2 复制失败（${move.from} -> ${move.to}）：${errMsg(e)}`);
            }
        }
    } catch (e) {
        await rollbackCreatedR2Keys(s3, bucket, created);
        throw e;
    }
    return { warnings, created };
}

/**
 * 移动/改名末阶段：D1 已指向新路径后删旧对象；失败不回滚 D1，记 warning 返回
 * （旧对象成孤儿待对账）。retainKeys 中的旧对象不删并记 warning
 * （共享缩略图仍被其他文件使用时保留）。
 */
export async function deleteOldR2Keys(
    s3: S3Like,
    bucket: string,
    moves: R2KeyMove[],
    retainKeys?: ReadonlySet<string>,
): Promise<string[]> {
    const warnings: string[] = [];
    for (const move of moves) {
        if (retainKeys?.has(move.from)) {
            warnings.push(`旧缩略图仍被其他文件共享，已保留：${move.from}`);
            continue;
        }
        try {
            await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: move.from }));
        } catch (e: any) {
            warnings.push(`旧 R2 对象删除失败（已成孤儿待对账）：${move.from}：${errMsg(e)}`);
        }
    }
    return warnings;
}
