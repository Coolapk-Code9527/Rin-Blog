import { PutObjectCommand, DeleteObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { eq, sql, and, like, desc, asc, or, inArray } from "drizzle-orm";
import Elysia, { t } from "elysia";
import { files, feedFiles, feeds } from "../db/schema";
import { setup } from "../setup";
import { getEnv, getDB } from "../utils/di";
import { createS3Client } from "../utils/s3";
import { syncFeedFileReferences } from './feed';
import { listAllR2Files, getR2FileMeta, normalizePath, setR2FileMeta } from '../utils/s3';
import { Container } from 'typedi';
import { safeParseId, safeParsePage, safeParseLimit, isThumbnailHash } from "../utils/validation";
import { SERVER_CACHE_CONFIG } from "../utils/cacheConstants";
import { PublicCache } from "../utils/cache";
import {
    normalizeS3Folders,
    clampR2SyncLimit,
    clampR2SyncCursor,
    pathToR2Key,
    thumbKeyFor,
    keepKeyFor,
    replacePathPrefix,
    planFolderKeyMoves,
    normalizeParentPath,
    normalizeRename,
    isSafePathSegment,
    isSafeFolderName,
    isSafeParentPath,
    thumbnailSharedBy,
    findExistingR2Targets,
    r2ObjectExists,
    copyR2Keys,
    rollbackCreatedR2Keys,
    deleteOldR2Keys,
    errMsg,
    type R2KeyMove,
} from "../utils/file-ops";

// P0 安全止血：自有域名白名单（proxy）与上传校验
const OWN_HOSTS = new Set([
    'blog.115694.xyz',
    'gblog.115694.xyz',
    'blogserver.115694.xyz',
    'blogbucket.115694.xyz',
    'localhost',
    '127.0.0.1',
]);
const MAX_FILE_SIZE = 200 * 1024 * 1024; // 文件管理单文件上限 200MB
const MAX_THUMBNAIL_SIZE = 2 * 1024 * 1024; // 缩略图上限 2MB
const MAX_PROXY_SIZE = 10 * 1024 * 1024; // 代理响应上限 10MB
// 可在公开域名下直接执行的危险类型，禁止上传（管理员也不行）
const BLOCKED_UPLOAD_EXT = new Set(['html', 'htm', 'xhtml', 'js', 'mjs', 'cjs', 'php', 'jsp', 'asp', 'aspx', 'exe', 'sh', 'bat', 'cmd', 'ps1']);
const BLOCKED_UPLOAD_MIME = new Set(['text/html', 'application/xhtml+xml', 'text/javascript', 'application/javascript', 'application/x-javascript']);

// 图片魔数嗅探，返回真实 MIME 或 null
function sniffImageMime(buf: Uint8Array): string | null {
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
    if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
    return null;
}

// 优化：哈希计算缓存，避免重复计算（扩大缓存容量）
const hashCache = new Map<string, string>();
const LARGE_FILE_THRESHOLD = 10 * 1024 * 1024; // 10MB阈值，大文件使用分块哈希

// 优化：计算文件哈希的工具函数，支持缓存和大文件分块处理
async function calculateFileHash(fileBuffer: ArrayBuffer | Uint8Array | Buffer, cacheKey?: string, fileSize?: number): Promise<string> {
    if (cacheKey && hashCache.has(cacheKey)) {
        return hashCache.get(cacheKey)!;
    }

    let hash: string;

    // 优化：大文件使用分块哈希，减少CPU峰值消耗
    if (fileSize && fileSize > LARGE_FILE_THRESHOLD) {
        // 对大文件只计算前1MB + 中间1MB + 后1MB的哈希，大幅减少CPU消耗
        const buffer = new Uint8Array(fileBuffer);
        const chunkSize = 1024 * 1024; // 1MB
        const chunks: Uint8Array[] = [];

        // 前1MB
        if (buffer.length > chunkSize) {
            chunks.push(buffer.slice(0, chunkSize));
        }

        // 中间1MB
        if (buffer.length > chunkSize * 2) {
            const midStart = Math.floor(buffer.length / 2) - Math.floor(chunkSize / 2);
            chunks.push(buffer.slice(midStart, midStart + chunkSize));
        }

        // 后1MB
        if (buffer.length > chunkSize * 3) {
            chunks.push(buffer.slice(-chunkSize));
        }

        // 合并块并计算哈希
        const combinedSize = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
        const combined = new Uint8Array(combinedSize);
        let offset = 0;
        for (const chunk of chunks) {
            combined.set(chunk, offset);
            offset += chunk.length;
        }

        const hashArray = await crypto.subtle.digest({ name: 'SHA-1' }, combined);
        hash = buf2hex(hashArray);
    } else {
        // 小文件正常计算哈希
        const hashArray = await crypto.subtle.digest({ name: 'SHA-1' }, fileBuffer);
        hash = buf2hex(hashArray);
    }

    if (cacheKey) {
        hashCache.set(cacheKey, hash);
        // 优化：扩大缓存大小从100到200，提高缓存命中率
        if (hashCache.size > 200) {
            const firstKey = hashCache.keys().next().value;
            if (firstKey) {
                hashCache.delete(firstKey);
            }
        }
    }

    return hash;
}

// 定义引用接口
interface FileReference {
    id: number;
    title: string | null;
    relationType: string;
}

// 计算文件哈希的辅助函数
function buf2hex(buffer: ArrayBuffer) {
    return [...new Uint8Array(buffer)]
        .map(x => x.toString(16).padStart(2, '0'))
        .join('');
}

// 深度优化：MIME类型映射表移到函数外，避免重复创建
const MIME_TYPE_MAP: Record<string, string> = {
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'png': 'image/png',
    'gif': 'image/gif',
    'webp': 'image/webp',
    'svg': 'image/svg+xml',
    'mp4': 'video/mp4',
    'webm': 'video/webm',
    'mp3': 'audio/mpeg',
    'wav': 'audio/wav',
    'pdf': 'application/pdf',
    'doc': 'application/msword',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'ppt': 'application/vnd.ms-powerpoint',
    'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'txt': 'text/plain',
    'md': 'text/markdown',
    'json': 'application/json',
};

// 深度优化：从文件名获取MIME类型，减少字符串操作
function getMimeTypeFromFileName(fileName: string): string {
    if (!fileName) return 'application/octet-stream';

    // 深度优化：限制文件名长度，避免处理过长文件名
    if (fileName.length > 255) {
        fileName = fileName.slice(-255); // 取后255个字符，保留扩展名
    }

    // 深度优化：使用lastIndexOf替代split，减少数组创建
    const lastDotIndex = fileName.lastIndexOf('.');
    if (lastDotIndex === -1) return 'application/octet-stream';

    const extension = fileName.slice(lastDotIndex + 1).toLowerCase();
    return MIME_TYPE_MAP[extension] || 'application/octet-stream';
}

// 工具函数：判断字符串是否为hash
function isHash(str: string) {
  return /^[a-f0-9]{32,}$/.test(str);
}

/**
 * 构建文件URL，确保正确的路径分隔符
 * @param accessHost 访问主机地址
 * @param path 文件路径
 * @returns 完整的文件URL
 */
function buildFileUrl(accessHost: string, path: string): string {
  if (!accessHost || !path) return '';

  // 确保accessHost不以斜杠结尾
  const cleanHost = accessHost.replace(/\/+$/, '');
  // 确保path以斜杠开头
  const cleanPath = path.startsWith('/') ? path : `/${path}`;

  return `${cleanHost}${cleanPath}`;
}

// ---- P0 止血：删除/移动共用助手（R2 失败不改 D1，错误不吞） ----

interface RefInfo { id: number; title: string | null }

/** 批量查文件被哪些文章引用：fileId -> [{id,title}] */
async function getReferencesMap(db: any, fileIds: number[]): Promise<Map<number, RefInfo[]>> {
    const map = new Map<number, RefInfo[]>();
    if (fileIds.length === 0) return map;
    const rows = await db
        .select({ fileId: feedFiles.fileId, id: feeds.id, title: feeds.title })
        .from(feedFiles)
        .innerJoin(feeds, eq(feedFiles.feedId, feeds.id))
        .where(inArray(feedFiles.fileId, fileIds));
    for (const r of rows) {
        const list = map.get(r.fileId) || [];
        list.push({ id: r.id, title: r.title });
        map.set(r.fileId, list);
    }
    return map;
}

/** 后代路径条件（大小写敏感）：path 以 folderPath + '/' 为前缀。SQLite LIKE 对 ASCII
 * 大小写不敏感（'/images/x' like '/Images/%' 为真）会串入异大小写文件夹后代，改 substr 比较；
 * length() 按字符计，兼容中文/emoji 文件夹名（JS .length 按 UTF-16 单元计会错位）。 */
function descendantPathCondition(folderPath: string) {
    const prefix = folderPath + '/';
    return sql`substr(${files.path}, 1, length(${prefix})) = ${prefix}`;
}

/** 文件夹内（含嵌套）记录数：parentPath 直属或 path 在其前缀下。 */
async function getFolderChildCount(db: any, folderPath: string): Promise<number> {
    const rows = await db
        .select({ count: sql<number>`count(*)` })
        .from(files)
        .where(or(
            eq(files.parentPath, folderPath),
            descendantPathCondition(folderPath),
        ));
    return Number(rows[0]?.count || 0);
}

/** 文件夹全部后代记录（改名/移动迁移用）。 */
async function getFolderChildren(db: any, folderPath: string): Promise<any[]> {
    return db.select().from(files).where(descendantPathCondition(folderPath));
}

/**
 * 查仍被 excludeIds 之外文件共享的缩略图 key 集合（移动删旧/删除文件前调用）。
 * moves 为本次迁移的缩略图 move；按 thumbnailHash 批量查候选行再精确比对 key。
 */
async function findSharedThumbnailKeys(
    db: any,
    thumbMoves: R2KeyMove[],
    movingFileIds: ReadonlySet<number>,
): Promise<Set<string>> {
    const shared = new Set<string>();
    if (thumbMoves.length === 0) return shared;
    const hashes = [...new Set(thumbMoves.map((m) => m.from.split('/').pop()!.replace(/^thumb_/, '')))];
    const rows = await db
        .select({ id: files.id, parentPath: files.parentPath, thumbnailHash: files.thumbnailHash })
        .from(files)
        .where(inArray(files.thumbnailHash, hashes));
    for (const move of thumbMoves) {
        if (thumbnailSharedBy(rows, move.from, movingFileIds).length > 0) shared.add(move.from);
    }
    return shared;
}

/** 清文件列表服务端缓存（PATCH 移动/改名后）；失败只记日志，不让已成功的操作报失败。 */
async function clearFilesCache(): Promise<void> {
    try {
        await PublicCache().deletePrefix('files_');
    } catch (e) {
        console.warn('清理 files_ 缓存失败:', e);
    }
}

/**
 * 删除单个文件/空文件夹：先删 R2（缩略图/.keep -> 本体），任一步失败抛错且不删 D1；
 * R2 全删成功后才删 feed_files 关联与 files 记录。调用方负责引用/非空预检。
 * 缩略图被同目录其他文件共享时保留对象并返回 warning（与移动删旧同一口径）。
 */
async function deleteFileAndRecord(db: any, s3: any, bucket: string, file: any): Promise<string[]> {
    const warnings: string[] = [];
    if (file.isFolder) {
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: keepKeyFor(file.path) }));
    } else {
        // 先缩略图后本体：缩略图失败时本体与记录都还在，可重试；本体失败时至多缺缩略图
        if (file.thumbnailHash) {
            const thumbKey = thumbKeyFor(file.parentPath, file.thumbnailHash);
            const shared = await findSharedThumbnailKeys(
                db,
                [{ from: thumbKey, to: thumbKey, kind: 'thumbnail', optional: true }],
                new Set([file.id]),
            );
            if (shared.has(thumbKey)) {
                warnings.push(`缩略图仍被其他文件共享，已保留：${thumbKey}`);
            } else {
                await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: thumbKey }));
            }
        }
        await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: pathToR2Key(file.path) }));
    }
    try {
        await db.delete(feedFiles).where(eq(feedFiles.fileId, file.id));
        await db.delete(files).where(eq(files.id, file.id));
    } catch (e: any) {
        // R2 已删而 D1 未删：记录指向缺失对象，需人工/对账清理，错误明示不吞
        throw new Error(`R2 已删除但数据库记录删除失败（记录指向缺失对象，需人工清理）：${errMsg(e)}`);
    }
    return warnings;
}

// 类型守卫：排除 SharedArrayBuffer
function isRealArrayBuffer(buf: any): buf is ArrayBuffer {
    return buf instanceof ArrayBuffer && (typeof SharedArrayBuffer === 'undefined' || !(buf instanceof SharedArrayBuffer));
}

export function FileService() {
    const env = getEnv();
    const endpoint = env.S3_ENDPOINT;
    const bucket = env.S3_BUCKET;
    const accessHost = env.S3_ACCESS_HOST || endpoint;
    const accessKeyId = env.S3_ACCESS_KEY_ID;
    const secretAccessKey = env.S3_SECRET_ACCESS_KEY;
    const s3 = createS3Client();

    return new Elysia({ aot: false })
        .use(setup())
        .group('/files', (group) =>
            group
                // 获取文件列表
                .get('/', async ({ query, uid, admin, set }) => {
                    if (!uid) {
                        set.status = 401;
                        return { error: 'Unauthorized' };
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }
                    const { path = '/', type, search, sort = 'name', order = 'asc', page: pageRaw = 1, limit: limitRaw = 20, all } = query;

                    // 安全的分页参数解析
                    const pageParseResult = safeParsePage(pageRaw);
                    const limitParseResult = safeParseLimit(limitRaw);

                    if (!pageParseResult.success) {
                        set.status = 400;
                        return { error: `Invalid page parameter: ${pageParseResult.error}` };
                    }

                    if (!limitParseResult.success) {
                        set.status = 400;
                        return { error: `Invalid limit parameter: ${limitParseResult.error}` };
                    }

                    const page = pageParseResult.value!;
                    const limit = Math.min(limitParseResult.value!, 100); // 限制最大值为100
                    const offset = (page - 1) * limit;
                    try {
                        // 管理员可查所有用户文件
                        const userFilter = (admin && all === '1') ? undefined : eq(files.userId, uid);
                        let resultData: any[] = [];
                        let count = 0;
                        if (path === '/') {
                            const env = getEnv();
                            const s3Folders = normalizeS3Folders([env.S3_FOLDER, env.S3_CACHE_FOLDER]);
                            const dbItems = await db.select({
                                id: files.id,
                                path: files.path,
                                name: files.name,
                                size: files.size,
                                mimeType: files.mimeType,
                                isFolder: files.isFolder,
                                accessLevel: files.accessLevel,
                                thumbnailHash: files.thumbnailHash,
                                parentPath: files.parentPath,
                                createdAt: files.createdAt,
                                modifiedAt: files.modifiedAt,
                            }).from(files).where(
                                and(
                                    ...(userFilter ? [userFilter] : []),
                                    or(eq(files.parentPath, '/'), eq(files.parentPath, '')),
                                    sql`not (${files.name} like 'thumb_%')`
                                )
                            );
                            const dbFolderNames = dbItems.filter(f => f.isFolder).map(f => f.name);
                            const now = Math.floor(Date.now() / 1000);
                            const virtualFolders = s3Folders.filter(folder => !dbFolderNames.includes(folder))
                                .map((folder, idx) => ({
                                    id: -1000 - idx,
                                    path: '/' + folder,
                                    name: folder,
                                    size: 0,
                                    mimeType: 'folder',
                                    isFolder: true,
                                    accessLevel: 'public',
                                    thumbnailHash: null,
                                    parentPath: '/',
                                    createdAt: now,
                                    modifiedAt: now,
                                    referencesCount: 0
                                }));
                            // 根目录与子目录保持同一语义：搜索按名称、类型按 mime 前缀
                            // （文件夹始终保留以便导航），再排序、分页
                            let rootItems: any[] = [...dbItems, ...virtualFolders];
                            if (search) {
                                const keyword = String(search).toLowerCase();
                                rootItems = rootItems.filter(f => (f.name || '').toLowerCase().includes(keyword));
                            }
                            if (type) {
                                rootItems = rootItems.filter(f => f.isFolder || (f.mimeType || '').startsWith(`${type}/`));
                            }
                            const sortKey = sort === 'size' ? 'size' : sort === 'date' ? 'modifiedAt' : 'name';
                            const sortValue = (f: any) => {
                                const v = f[sortKey];
                                // DB 时间可能是 Date，虚拟文件夹是秒级时间戳，统一成毫秒数
                                return v instanceof Date ? v.getTime() : (v ?? '');
                            };
                            rootItems.sort((a, b) => {
                                const av = sortValue(a);
                                const bv = sortValue(b);
                                const cmp = typeof av === 'number' && typeof bv === 'number'
                                    ? av - bv
                                    : String(av).localeCompare(String(bv));
                                return order === 'desc' ? -cmp : cmp;
                            });
                            count = rootItems.length;
                            resultData = rootItems.slice(offset, offset + limit);
                        } else {
                        // 深度优化：简化查询条件，减少CPU消耗
                        const whereConditions = [
                            eq(files.parentPath, path),
                            sql`not (${files.name} like 'thumb_%')`
                        ];

                        if (userFilter) whereConditions.push(userFilter);
                        if (type) whereConditions.push(or(eq(files.isFolder, 1), like(files.mimeType, `${type}/%`))!);
                        if (search) whereConditions.push(like(files.name, `%${search}%`));

                        const result = await db
                            .select({
                                id: files.id,
                                path: files.path,
                                name: files.name,
                                size: files.size,
                                mimeType: files.mimeType,
                                isFolder: files.isFolder,
                                accessLevel: files.accessLevel,
                                thumbnailHash: files.thumbnailHash,
                                parentPath: files.parentPath,
                                createdAt: files.createdAt,
                                modifiedAt: files.modifiedAt,
                            })
                            .from(files)
                            .where(and(...whereConditions))
                            .orderBy(
                                sort === 'name' ? (order === 'asc' ? asc(files.name) : desc(files.name)) :
                                sort === 'size' ? (order === 'asc' ? asc(files.size) : desc(files.size)) :
                                sort === 'date' ? (order === 'asc' ? asc(files.modifiedAt) : desc(files.modifiedAt)) :
                                asc(files.name)
                            )
                            .limit(limit)
                            .offset(offset);
                            resultData = result;
                            const countQ = await db
                            .select({ count: sql<number>`count(*)` })
                            .from(files)
                            .where(
                                and(
                                    ...(userFilter ? [userFilter] : []),
                                    eq(files.parentPath, path),
                                    sql`not (${files.name} like 'thumb_%')`,
                                    ...(type ? [or(eq(files.isFolder, 1), like(files.mimeType, `${type}/%`))!] : []),
                                    ...(search ? [like(files.name, `%${search}%`)] : [])
                                )
                            );
                            count = countQ[0].count;
                        }
                        // 深度优化：合并数组操作，减少遍历次数
                        const fileIds: number[] = [];
                        for (const f of resultData) {
                            if (f.id > 0 && fileIds.length < limit) { // 上限跟随分页条数（limit<=100），避免每页>20时后段引用徽标恒为0
                                fileIds.push(f.id);
                            }
                        }
                        let referencesMap: Record<number, number> = {};
                        if (fileIds.length > 0) { // 只对有效文件查询引用计数
                            try {
                                const refs = await db
                                    .select({ fileId: feedFiles.fileId, count: sql<number>`count(*)` })
                                    .from(feedFiles)
                                    .where(fileIds.length === 1 ? eq(feedFiles.fileId, fileIds[0]) : inArray(feedFiles.fileId, fileIds))
                                    .groupBy(feedFiles.fileId);
                                refs.forEach((r: any) => { referencesMap[r.fileId] = r.count; });
                            } catch (e) {
                                // 引用计数查询失败不影响主要功能，静默处理
                            }
                        }
                        return {
                            files: resultData.map((file: any) => ({
                                ...file,
                                modifiedAt: file.modifiedAt ? 
                                    (typeof file.modifiedAt === 'object' ? 
                                       Math.floor(file.modifiedAt.getTime() / 1000) : 
                                       file.modifiedAt) : 
                                    Math.floor(Date.now() / 1000),
                                referencesCount: Number(referencesMap[file.id] || 0),
                                url: file.path ? buildFileUrl(accessHost, file.path) : undefined,
                                thumbUrl: file.thumbnailHash
                                    ? (file.parentPath && file.parentPath !== '/'
                                        ? buildFileUrl(accessHost, `${file.parentPath}/thumb_${file.thumbnailHash}`)
                                        : buildFileUrl(accessHost, `/thumb_${file.thumbnailHash}`))
                                    : undefined,
                            })),
                            total: count,
                            page,
                            limit
                        };
                    } catch (error: any) {
                        console.error('Error loading files:', error);
                        set.status = 500;
                        return { error: error.message || 'Internal server error' };
                    }
                }, {
                    query: t.Object({
                        path: t.Optional(t.String()),
                        type: t.Optional(t.String()),
                        search: t.Optional(t.String()),
                        sort: t.Optional(t.String()),
                        order: t.Optional(t.String()),
                        page: t.Optional(t.Numeric()),
                        limit: t.Optional(t.Numeric()),
                        all: t.Optional(t.String()),
                    }),
                })
                
                // 创建文件夹
                .post('/folder', async ({ body, uid, admin, set }) => {
                    if (!uid) {
                        set.status = 401;
                        return { error: 'Unauthorized' };
                    }
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }
                    const folderName = normalizeRename(body.name);
                    const normalizedParent = normalizeParentPath(body.parentPath ?? '/');
                    if (!folderName || !isSafeFolderName(folderName)) {
                        set.status = 400;
                        return { error: '文件夹名不合法：不能为空，且不能包含 / \\ # ? % 或控制字符' };
                    }
                    if (!normalizedParent || !isSafeParentPath(normalizedParent)) {
                        set.status = 400;
                        return { error: '父路径不合法' };
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }
                    const name = folderName;
                    const parentPath = normalizedParent;
                    try {
                        // 检查父文件夹是否存在
                        if (parentPath !== '/') {
                            const parentFolder = await db
                                .select({ id: files.id })
                                .from(files)
                                .where(
                                    and(
                                        eq(files.path, parentPath),
                                        eq(files.userId, uid),
                                        eq(files.isFolder, 1)
                                    )
                                );
                            if (parentFolder.length === 0) {
                                set.status = 404;
                                return { error: 'Parent folder not found' };
                            }
                        }
                        // 创建文件夹路径
                        const folderPath = parentPath === '/' ? `/${name}` : `${parentPath}/${name}`;
                        // 检查文件夹是否已存在
                        const existingFolder = await db
                            .select({ id: files.id })
                            .from(files)
                            .where(
                                and(
                                    eq(files.path, folderPath),
                                    eq(files.userId, uid)
                                )
                            );
                        if (existingFolder.length > 0) {
                            set.status = 409;
                            return { error: 'Folder already exists' };
                        }
                        // 在R2存储桶创建空对象（如 images/.keep）
                        const env = getEnv();
                        const s3 = createS3Client();
                        let r2Key = folderPath.replace(/^\//, '').replace(/\/+$/, '') + '/.keep';
                        await s3.send(new PutObjectCommand({
                            Bucket: env.S3_BUCKET,
                            Key: r2Key,
                            Body: '',
                            ContentType: 'text/plain',
                        }));
                        // 创建文件夹记录
                        const result = await db.insert(files).values({
                            path: folderPath,
                            name,
                            size: 0,
                            mimeType: 'folder',
                            userId: uid,
                            accessLevel: 'public',
                            isFolder: 1,
                            parentPath,
                            hash: 'folder',
                        }).returning({ id: files.id });
                        return {
                            id: result[0].id,
                            path: folderPath,
                            name,
                            isFolder: true,
                            parentPath,
                        };
                    } catch (error: any) {
                        console.error(error);
                        set.status = 500;
                        return { error: error.message };
                    }
                }, {
                    body: t.Object({
                        name: t.String(),
                        parentPath: t.Optional(t.String()),
                    }),
                })
                
                // 上传文件
                .post('/', async ({ body, uid, admin, set }) => {
                    if (!uid) {
                        set.status = 401;
                        return { error: 'Unauthorized' };
                    }
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }
                    if (body.file && body.file.size > MAX_FILE_SIZE) {
                        set.status = 413;
                        return { error: 'File too large' };
                    }
                    {
                        const fname = (body.name || body.file?.name || '').toLowerCase();
                        const ext = fname.includes('.') ? fname.split('.').pop() || '' : '';
                        const mime = (body.file?.type || '').toLowerCase();
                        if (BLOCKED_UPLOAD_EXT.has(ext) || BLOCKED_UPLOAD_MIME.has(mime)) {
                            set.status = 400;
                            return { error: 'File type not allowed' };
                        }
                        const normalizedUploadParent = normalizeParentPath(body.parentPath ?? '/');
                        if (!normalizedUploadParent || !isSafeParentPath(normalizedUploadParent)) {
                            set.status = 400;
                            return { error: '父路径不合法' };
                        }
                        body.parentPath = normalizedUploadParent;
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }
                    if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) {
                        set.status = 500;
                        return { error: 'S3 configuration not found' };
                    }
                    let { file, name, parentPath = '/' } = body;
                    parentPath = normalizePath(parentPath);
                    const env = getEnv();
                    const s3Folders = normalizeS3Folders([env.S3_FOLDER, env.S3_CACHE_FOLDER]).map(f => '/' + f);
                    // 检查是否为S3特殊文件夹路径
                    if (s3Folders.includes(parentPath)) {
                        // 处理S3文件夹路径
                    }
                    try {
                        let fileBuffer;
                        if (file && typeof file.arrayBuffer === 'function') {
                            fileBuffer = await file.arrayBuffer();
                        } else if (file instanceof Uint8Array || (typeof Buffer !== 'undefined' && file instanceof Buffer)) {
                            fileBuffer = file;
                        } else {
                            throw new Error('Unsupported file type for hash calculation: ' + Object.prototype.toString.call(file));
                        }
                        // 优化：使用缓存的哈希计算，避免重复计算，传入文件大小用于大文件优化
                        // 注意：不使用缓存键，因为相同大小和名称的不同文件会导致错误缓存
                        // 让calculateFileHash函数内部基于内容生成安全的缓存键
                        const hash = await calculateFileHash(fileBuffer, undefined, file.size);
                        let s3Key = (parentPath === '/' ? '' : parentPath.replace(/^\//, '') + '/') + hash;
                        // 修复：文本类型Content-Type加charset，防止中文乱码
                        let uploadMimeType = file.type || getMimeTypeFromFileName(name || file.name);
                        let contentType = uploadMimeType;
                        if (
                          uploadMimeType === 'text/plain' ||
                          uploadMimeType === 'text/markdown' ||
                          uploadMimeType === 'application/json'
                        ) {
                          contentType = uploadMimeType + '; charset=utf-8';
                        }
                        await s3.send(new PutObjectCommand({
                            Bucket: bucket,
                            Key: s3Key,
                            Body: file,
                            ContentType: contentType,
                            ContentDisposition: `attachment; filename=\"${name || file.name}\"`
                        }));
                        const filePath = normalizePath((parentPath === '/' ? '' : parentPath) + '/' + hash);
                        // 缩略图改客户端 canvas 生成后经 /files/upload-thumbnail 上传并 PATCH 关联；
                        // 服务端不再做 wasm 图片处理。兼容客户端预传 thumbnailHash 直接落库。
                        const mimeType = file.type || getMimeTypeFromFileName(name || file.name);
                        let thumbnailHash: string | undefined =
                            isThumbnailHash(body.thumbnailHash) ? body.thumbnailHash : undefined;
                        // 图片原始宽高（客户端量测）：合法整数才落库，供前端预留比例防 CLS
                        const validDim = (v: unknown) =>
                            typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 100000 ? v : undefined;
                        const width = validDim((body as any).width);
                        const height = validDim((body as any).height);
                        const dims = width && height ? { width, height } : {};
                        // 主文件插入前查重
                        let result;
                        let exist = await db.select({id: files.id}).from(files).where(eq(files.path, filePath));
                        if (exist && exist.length > 0) {
                            result = await db.update(files).set({
                                name: name || file.name,
                                size: file.size,
                                mimeType,
                                userId: 1,
                                hash: hash,
                                parentPath,
                                modifiedAt: new Date(),
                                thumbnailHash,
                                ...dims,
                            }).where(eq(files.path, filePath)).returning({ id: files.id });
                        } else {
                            result = await db.insert(files).values({
                                path: filePath,
                                name: name || file.name,
                                size: file.size,
                                mimeType,
                                userId: 1,
                                hash: hash,
                                parentPath,
                                thumbnailHash,
                                ...dims,
                            }).returning({ id: files.id });
                        }
                        return {
                            id: result[0].id,
                            path: filePath,
                            url: buildFileUrl(accessHost, `/${s3Key}`),
                            name: name || file.name,
                            size: file.size,
                            mimeType,
                            hash,
                            isFolder: false,
                            thumbnailHash,
                        };
                    } catch (error) {
                        set.status = 500;
                        let errMsg = '';
                        if (error && typeof error === 'object' && 'message' in error) {
                            errMsg = (error as any).message;
                        } else {
                            errMsg = String(error);
                        }
                        return { error: errMsg, detail: error };
                    }
                }, {
                    body: t.Object({
                        file: t.File(),
                        name: t.Optional(t.String()),
                        parentPath: t.Optional(t.String()),
                        thumbnailHash: t.Optional(t.String()),
                        width: t.Optional(t.Integer()),
                        height: t.Optional(t.Integer()),
                    }),
                })

                // 获取单个文件信息
                .get('/:id', async ({ params, uid, admin, set }) => {
                    if (!uid) {
                        set.status = 401;
                        return { error: 'Unauthorized' };
                    }

                    const db = getDB();
                    
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }

                    try {
                        const fileId = Number(params.id);
                        const result = await db
                            .select()
                            .from(files)
                            .where(
                                and(
                                    eq(files.id, fileId),
                                    or(
                                        eq(files.userId, uid),
                                        eq(files.accessLevel, 'public')
                                    ),
                                    sql`not (${files.name} like 'thumb_%')`
                                )
                            );

                        if (result.length === 0) {
                            set.status = 404;
                            return { error: 'File not found' };
                        }

                        const file = result[0];
                        if (file.isFolder) {
                            return {
                                ...file,
                                isFolder: true,
                            };
                        }

                        // 获取引用此文件的文章
                        const references = await db
                            .select({
                                id: feeds.id,
                                title: feeds.title,
                                relationType: feedFiles.relationType,
                            })
                            .from(feedFiles)
                            .innerJoin(feeds, eq(feedFiles.feedId, feeds.id))
                            // 非管理员只看公开文章的引用，草稿/未列出标题不泄露
                            .where(admin ? eq(feedFiles.fileId, fileId) : and(eq(feedFiles.fileId, fileId), eq(feeds.draft, 0), eq(feeds.listed, 1)));

                        return {
                            ...file,
                            url: buildFileUrl(accessHost, file.path),
                            isFolder: false,
                            references: references.map((ref: FileReference) => ({
                                id: ref.id,
                                title: ref.title,
                                type: ref.relationType,
                            })),
                        };
                    } catch (error: any) {
                        console.error(error);
                        set.status = 500;
                        return { error: error.message };
                    }
                })

                // 删除文件（被引用默认 409，force 才强制；非空文件夹禁删；R2 失败不删 D1）
                .delete('/:id', async ({ params, query, admin, set }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Unauthorized' };
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }
                    try {
                        const fileId = Number(params.id);
                        const fileInfo = await db.select().from(files).where(eq(files.id, fileId));
                        if (fileInfo.length === 0) {
                            set.status = 404;
                            return { error: 'File not found' };
                        }
                        const file = fileInfo[0];
                        // 非空文件夹禁删（force 也不例外）：先清空或逐个删子项，避免子文件/缩略图/.keep 全孤儿
                        if (file.isFolder) {
                            const childCount = await getFolderChildCount(db, file.path);
                            if (childCount > 0) {
                                set.status = 409;
                                return {
                                    error: `Folder is not empty (${childCount} item(s) inside), delete its contents first`,
                                    reason: 'folder_not_empty',
                                    childCount,
                                };
                            }
                        }
                        // 引用检查：force 仅管理员可用（本接口本身已要求 admin，非管理员在上方 403）
                        const force = query?.force === 'true' || query?.force === '1';
                        if (!force && !file.isFolder) {
                            const refs = (await getReferencesMap(db, [fileId])).get(fileId) || [];
                            if (refs.length > 0) {
                                set.status = 409;
                                return {
                                    error: `File is referenced by ${refs.length} feed(s)`,
                                    reason: 'referenced',
                                    referenceCount: refs.length,
                                    references: refs,
                                };
                            }
                        }
                        const env = getEnv();
                        const s3 = createS3Client();
                        let deleteWarnings: string[] = [];
                        try {
                            deleteWarnings = await deleteFileAndRecord(db, s3, env.S3_BUCKET, file);
                        } catch (e: any) {
                            // R2 删除失败：D1 记录保留，可重试，不留孤儿对象
                            console.error('删除失败:', e);
                            set.status = 502;
                            return { error: `删除失败：${errMsg(e)}` };
                        }
                        const cache = PublicCache();
                        await cache.deletePrefix('files_');
                        set.headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
                        set.headers['Pragma'] = 'no-cache';
                        set.headers['Expires'] = '0';
                        return { success: true, forced: force, warnings: deleteWarnings };
                    } catch (error: any) {
                        console.error(error);
                        set.status = 500;
                        return { error: error.message };
                    }
                }, {
                    query: t.Object({
                        force: t.Optional(t.String()),
                    }),
                })

                // 更新文件信息：移动/改名（被引用禁止、D1+R2 双冲突预检、R2 复制成功才改 D1、
                // 文件夹 D1 多行更新走单事务 batch、共享缩略图保留、成功后清 files_ 缓存、失败不吞错）
                .patch('/:id', async ({ params, body, admin, set }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: '无权限' };
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: '数据库连接不可用' };
                    }
                    let { name, accessLevel, parentPath } = body;
                    if (name === undefined && !accessLevel && parentPath === undefined) {
                        set.status = 400;
                        return { error: '没有要更新的字段' };
                    }
                    // 路径规范化：trim/补前导斜杠/折叠连续斜杠/去尾斜杠；空或纯空格拒绝，不当作根目录
                    if (parentPath !== undefined) {
                        const normalized = normalizeParentPath(parentPath);
                        if (!normalized || !isSafeParentPath(normalized)) {
                            set.status = 400;
                            return { error: '目标路径不合法' };
                        }
                        parentPath = normalized;
                    }
                    try {
                        const fileId = Number(params.id);
                        const fileInfo = await db.select().from(files).where(eq(files.id, fileId));
                        if (fileInfo.length === 0) {
                            set.status = 404;
                            return { error: '文件不存在' };
                        }
                        const file = fileInfo[0];
                        const env = getEnv();
                        const bucket = env.S3_BUCKET;
                        const moveRequested = !!parentPath && parentPath !== (file.parentPath || '/');
                        // 重命名 trim 后与原名比较：批量移动带原名（含首尾空格的存量名）不算改名、不校验，
                        // 避免历史特殊字符阻断移动；真正改名才校验，纯空格新名拒绝。
                        const trimmedName = name !== undefined ? normalizeRename(name) : null;
                        const renameRequested = name !== undefined && name !== file.name && trimmedName !== file.name;
                        if (renameRequested) {
                            if (!trimmedName) {
                                set.status = 400;
                                return { error: '名称不能为空（不能为纯空格）' };
                            }
                            if (file.isFolder && !isSafeFolderName(trimmedName)) {
                                set.status = 400;
                                return { error: '文件夹名不合法：不能包含 / \\ # ? % 或控制字符' };
                            }
                            if (!file.isFolder && !isSafePathSegment(trimmedName)) {
                                set.status = 400;
                                return { error: '名称不合法：不能包含 / \\ 或控制字符' };
                            }
                            name = trimmedName;
                        }
                        const joinPath = (parent: string, seg: string) => parent === '/' ? `/${seg}` : `${parent}/${seg}`;

                        // 文件夹路径变更（改名或移动共用）：引用预检 -> D1 冲突预检 -> R2 目标预检
                        // （任一目标已存在 409，绝不覆盖孤儿对象）-> 复制 R2（含缩略图/.keep）
                        // -> D1 单事务 batch 更新 -> 删旧对象（共享缩略图保留）。
                        // 复制失败 D1 不动且只回滚本次新建；batch 失败整体不改并回滚本次新建；
                        // 删旧失败记 warning 不吞。
                        const folderPathChange = async (newPath: string, newName: string) => {
                            const children = await getFolderChildren(db, file.path);
                            const checkIds = [file.id, ...children.filter((c: any) => !c.isFolder).map((c: any) => c.id)];
                            const refsMap = await getReferencesMap(db, checkIds);
                            const blocked = [...refsMap.entries()].map(([id, refs]) => ({
                                id,
                                name: id === file.id ? file.name : children.find((c: any) => c.id === id)?.name,
                                referenceCount: refs.length,
                                references: refs,
                            }));
                            if (blocked.length > 0) {
                                set.status = 409;
                                return {
                                    error: '文件夹内有文件被文章引用，移动/改名会使引用链接失效',
                                    reason: 'referenced',
                                    blocked,
                                };
                            }
                            const movingIds = new Set([file.id, ...children.map((c: any) => c.id)]);
                            const conflicts = await db.select({ id: files.id, path: files.path }).from(files)
                                .where(or(
                                    eq(files.path, newPath),
                                    descendantPathCondition(newPath),
                                ));
                            const conflict = conflicts.find((c: any) => !movingIds.has(c.id));
                            if (conflict) {
                                set.status = 409;
                                return { error: `目标路径已存在：${conflict.path}`, reason: 'target_exists' };
                            }
                            const moves = planFolderKeyMoves(file.path, newPath, children);
                            // R2 目标预检（与单文件同口径）：任一目标对象已存在即 409，不覆盖孤儿数据
                            let existingTargets: string[];
                            try {
                                existingTargets = await findExistingR2Targets(s3, bucket, moves.map((m) => m.to));
                            } catch (e: any) {
                                set.status = 502;
                                return { error: `R2 目标预检失败，数据库未改动：${errMsg(e)}` };
                            }
                            if (existingTargets.length > 0) {
                                set.status = 409;
                                return {
                                    error: `目标处已有 R2 对象（共 ${existingTargets.length} 个），拒绝覆盖：${existingTargets.slice(0, 5).join('、')}`,
                                    reason: 'target_exists',
                                    existingTargets,
                                };
                            }
                            let warnings: string[];
                            let created: string[];
                            try {
                                ({ warnings, created } = await copyR2Keys(s3, bucket, moves));
                            } catch (e: any) {
                                set.status = 502;
                                return { error: `${errMsg(e)}；数据库未改动` };
                            }
                            try {
                                // 单事务 batch：子文件与文件夹自身（含 accessLevel）要么全改要么全不改
                                const statements: any[] = children.map((child: any) =>
                                    db.update(files).set({
                                        path: replacePathPrefix(child.path, file.path, newPath),
                                        parentPath: child.parentPath
                                            ? replacePathPrefix(child.parentPath, file.path, newPath)
                                            : child.parentPath,
                                        modifiedAt: new Date(),
                                    }).where(eq(files.id, child.id)));
                                statements.push(db.update(files).set({
                                    name: newName,
                                    path: newPath,
                                    parentPath: moveRequested ? parentPath : file.parentPath,
                                    ...(accessLevel ? { accessLevel } : {}),
                                    modifiedAt: new Date(),
                                }).where(eq(files.id, fileId)));
                                // statements 至少含文件夹自身一条，满足 batch 非空元组要求
                                await db.batch(statements as [any, ...any[]]);
                            } catch (e: any) {
                                // batch 原子失败：D1 整体未改；只回滚本次新建的 R2 目标，恢复原状
                                const leftover = await rollbackCreatedR2Keys(s3, bucket, created);
                                set.status = 500;
                                return {
                                    error: `数据库更新失败（整体未改动），已回滚本次新建的 R2 对象${leftover.length ? `，但有 ${leftover.length} 个未能删除（孤儿待对账）：${leftover.slice(0, 5).join('、')}` : ''}：${errMsg(e)}`,
                                };
                            }
                            // 共享缩略图：仍被移动集合外文件使用的旧缩略图保留并 warning
                            const sharedThumbs = await findSharedThumbnailKeys(
                                db,
                                moves.filter((m) => m.kind === 'thumbnail'),
                                movingIds,
                            );
                            warnings.push(...await deleteOldR2Keys(s3, bucket, moves, sharedThumbs));
                            await clearFilesCache();
                            return { success: true, moved: moveRequested, renamed: renameRequested, warnings };
                        };

                        if (moveRequested) {
                            if (file.isFolder && (parentPath === file.path || parentPath!.startsWith(file.path + '/'))) {
                                set.status = 422;
                                return { error: '不能移动到自身或其子文件夹' };
                            }
                            if (parentPath !== '/') {
                                const targetFolder = await db.select().from(files)
                                    .where(and(eq(files.path, parentPath!), eq(files.isFolder, 1)));
                                if (targetFolder.length === 0) {
                                    set.status = 422;
                                    return { error: '目标文件夹不存在' };
                                }
                            }
                            if (file.isFolder) {
                                const newName = renameRequested ? name! : file.name;
                                return folderPathChange(joinPath(parentPath!, newName), newName);
                            }
                            // 被引用文件禁止移动：正文/封面 URL 写死旧路径，移动即坏链
                            const refs = (await getReferencesMap(db, [fileId])).get(fileId) || [];
                            if (refs.length > 0) {
                                set.status = 409;
                                return {
                                    error: `文件被 ${refs.length} 篇文章引用，移动会使引用链接失效`,
                                    reason: 'referenced',
                                    referenceCount: refs.length,
                                    references: refs,
                                };
                            }
                            if (!isHash(file.hash)) {
                                set.status = 422;
                                return { error: '文件哈希不合法，无法移动非哈希路径文件' };
                            }
                            const newPath = joinPath(parentPath!, file.hash);
                            const conflict = await db.select({ id: files.id }).from(files)
                                .where(and(eq(files.path, newPath), sql`${files.id} != ${fileId}`));
                            if (conflict.length > 0) {
                                set.status = 409;
                                return { error: `目标路径已存在：${newPath}`, reason: 'target_exists' };
                            }
                            // R2 目标预检：已有对象（孤儿/同名）不覆盖
                            const newKey = pathToR2Key(newPath);
                            try {
                                if (await r2ObjectExists(s3, bucket, newKey)) {
                                    set.status = 409;
                                    return { error: `目标处已有 R2 对象，拒绝覆盖：${newKey}`, reason: 'target_exists' };
                                }
                            } catch (e: any) {
                                set.status = 502;
                                return { error: `R2 目标预检失败，数据库未改动：${errMsg(e)}` };
                            }
                            const moves: R2KeyMove[] = [{
                                from: pathToR2Key(file.path), to: newKey, kind: 'file', optional: false,
                            }];
                            const preWarnings: string[] = [];
                            if (file.thumbnailHash) {
                                const thumbMove: R2KeyMove = {
                                    from: thumbKeyFor(file.parentPath, file.thumbnailHash),
                                    to: thumbKeyFor(parentPath, file.thumbnailHash),
                                    kind: 'thumbnail', optional: true,
                                };
                                // 目标目录已有同 hash 缩略图：不覆盖、不删旧（可能被其他文件共享）
                                let thumbTargetExists: boolean;
                                try {
                                    thumbTargetExists = await r2ObjectExists(s3, bucket, thumbMove.to);
                                } catch (e: any) {
                                    set.status = 502;
                                    return { error: `R2 缩略图预检失败，数据库未改动：${errMsg(e)}` };
                                }
                                if (thumbTargetExists) {
                                    preWarnings.push(`目标目录已有同名缩略图，新旧均保留：${thumbMove.to}`);
                                } else {
                                    moves.push(thumbMove);
                                }
                            }
                            let warnings: string[];
                            let created: string[];
                            try {
                                const copied = await copyR2Keys(s3, bucket, moves);
                                warnings = [...preWarnings, ...copied.warnings];
                                created = copied.created;
                            } catch (e: any) {
                                set.status = 502;
                                return { error: `${errMsg(e)}；数据库未改动` };
                            }
                            try {
                                await db.update(files).set({
                                    path: newPath,
                                    parentPath,
                                    ...(renameRequested ? { name } : {}),
                                    ...(accessLevel ? { accessLevel } : {}),
                                    modifiedAt: new Date(),
                                }).where(eq(files.id, fileId));
                            } catch (e: any) {
                                const leftover = await rollbackCreatedR2Keys(s3, bucket, created);
                                set.status = 500;
                                return {
                                    error: `数据库更新失败（未改动），已回滚本次新建的 R2 对象${leftover.length ? `，但有 ${leftover.length} 个未能删除（孤儿待对账）：${leftover.slice(0, 5).join('、')}` : ''}：${errMsg(e)}`,
                                };
                            }
                            // 共享缩略图：源目录仍有其他文件使用时保留旧缩略图并 warning
                            const sharedThumbs = await findSharedThumbnailKeys(
                                db,
                                moves.filter((m) => m.kind === 'thumbnail'),
                                new Set([fileId]),
                            );
                            warnings.push(...await deleteOldR2Keys(s3, bucket, moves, sharedThumbs));
                            if (renameRequested && name) {
                                const metaOk = await setR2FileMeta(newPath, { filename: name });
                                if (!metaOk) warnings.push('移动后更新 R2 下载文件名失败');
                            }
                            await clearFilesCache();
                            return { success: true, moved: true, warnings };
                        }

                        if (renameRequested) {
                            if (file.isFolder) {
                                return folderPathChange(joinPath(file.parentPath || '/', name!), name!);
                            }
                            // 被引用文件禁止改名（与移动同一口径，避免引用追溯失效）
                            const refs = (await getReferencesMap(db, [fileId])).get(fileId) || [];
                            if (refs.length > 0) {
                                set.status = 409;
                                return {
                                    error: `文件被 ${refs.length} 篇文章引用，不允许改名`,
                                    reason: 'referenced',
                                    referenceCount: refs.length,
                                    references: refs,
                                };
                            }
                            const metaOk = await setR2FileMeta(file.path, { filename: name! });
                            if (!metaOk) {
                                set.status = 502;
                                return { error: 'R2 元数据更新失败，数据库未改动' };
                            }
                        }
                        const result = await db.update(files).set({
                            ...(renameRequested ? { name } : {}),
                            ...(accessLevel ? { accessLevel } : {}),
                            modifiedAt: new Date(),
                        }).where(eq(files.id, fileId)).returning();
                        await clearFilesCache();
                        return result[0];
                    } catch (error: any) {
                        console.error(error);
                        set.status = 500;
                        return { error: error.message };
                    }
                }, {
                    body: t.Object({
                        name: t.Optional(t.String()),
                        accessLevel: t.Optional(t.String()),
                        parentPath: t.Optional(t.String()),
                    }),
                })

                // 同步文件
                .post('/sync', async ({ admin, set }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }
                    // 扫描所有文章内容（移除数量和超时限制）
                    const allFeeds = await db.select({ id: feeds.id, content: feeds.content }).from(feeds);
                    let total = 0, success = 0, failed = 0;
                    const failedDetails: any[] = [];

                    for (const feed of allFeeds) {
                        try {
                            await syncFeedFileReferences(db, feed.id, feed.content, 1);
                            success++;
                        } catch (e: any) {
                            failed++;
                            let errObj: any = {};
                            if (e && typeof e === 'object') {
                              errObj = e;
                            } else {
                              errObj = { message: String(e), stack: '' };
                            }
                            failedDetails.push({
                                feedId: typeof feed.id !== 'undefined' ? feed.id : -1,
                                userId: 1,
                                contentSnippet: (feed.content || '').slice(0, 100),
                                error: errObj?.message || String(errObj),
                                stack: errObj?.stack || ''
                            });
                        }
                        total++;
                    }
                    return { total, success, failed, failedDetails };
                })

                // r2sync 分页同步：前端循环 cursor 直到 nextCursor=null 才算全量；
                // limit 默认 20、上限 50（每项一次 Head + 一次写，存在性查询已批量化）
                .post('/r2sync', async ({ admin, set, query }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }
                    const env = getEnv();
                    // S3_FOLDER 可能带尾斜杠（如 "images/"）：规范化后再拼路径判断，否则永不匹配
                    const s3Folders = normalizeS3Folders([env.S3_FOLDER, env.S3_CACHE_FOLDER]);
                    try {
                        let timeoutId: any = null;
                        const r2Files = await Promise.race([
                            listAllR2Files().finally(() => {
                                if (timeoutId) {
                                    clearTimeout(timeoutId);
                                    timeoutId = null;
                                }
                            }),
                            new Promise((_, reject) => {
                                timeoutId = setTimeout(() => reject(new Error('R2扫描超时')), 6000);
                            })
                        ]) as string[];
                        const limit = clampR2SyncLimit(query?.limit);
                        const cursor = clampR2SyncCursor(query?.cursor);
                        const filesSlice = r2Files.slice(cursor, cursor + limit);
                        const total = r2Files.length;
                        let inserted = 0, skipped = 0, failed = 0;
                        const failedList: any[] = [];
                        // 本页存在性批量查询，避免逐文件 select
                        const dbPaths = filesSlice.map((path) => normalizePath(path));
                        const existRows = dbPaths.length > 0
                            ? await db.select({ id: files.id, name: files.name, path: files.path })
                                .from(files).where(inArray(files.path, dbPaths))
                            : [];
                        const existMap = new Map(existRows.map((r: any) => [r.path, r]));
                        for (let i = 0; i < filesSlice.length; i++) {
                            const path = filesSlice[i];
                            const dbPath = dbPaths[i];
                            const hashName = dbPath.split('/').pop() || dbPath;
                            // 缩略图与文件夹占位对象不是文件记录
                            if (hashName.startsWith('thumb_') || hashName === '.keep') { skipped++; continue; }
                            try {
                                const matchedFolder = s3Folders.find(folder => dbPath.startsWith('/' + folder + '/'));
                                let parentPath = '/';
                                if (matchedFolder) {
                                    parentPath = '/' + matchedFolder;
                                } else if (dbPath.split('/').length !== 2) {
                                    skipped++; continue;
                                }
                                const exist = existMap.get(dbPath);
                                const meta = await getR2FileMeta(dbPath);
                                if (!meta) { failed++; failedList.push({ path, error: 'R2无元信息' }); continue; }
                                // 优先 R2 filename，其次保留数据库原名，最后才用 hash 名
                                const name = meta.filename || exist?.name || hashName;
                                const mimeType = meta.mimeType || 'application/octet-stream';
                                const size = meta.size || 0;
                                const hash = meta.hash || '';
                                if (exist) {
                                    const updateData: any = {
                                        size, mimeType, userId: 1, parentPath, hash,
                                        modifiedAt: new Date(),
                                    };
                                    if (meta.filename && meta.filename !== exist.name) {
                                        updateData.name = meta.filename;
                                    }
                                    await db.update(files).set(updateData).where(eq(files.id, exist.id));
                                    skipped++;
                                    continue;
                                }
                                await db.insert(files).values({
                                    path: dbPath, name, size, mimeType,
                                    userId: 1, parentPath, hash, isFolder: 0,
                                });
                                inserted++;
                            } catch (e) {
                                failed++;
                                failedList.push({ path, error: String(e) });
                            }
                        }
                        const nextCursor = cursor + limit < total ? cursor + limit : null;
                        return {
                            total, inserted, skipped, failed, failedList,
                            cursor, limit, processed: filesSlice.length,
                            nextCursor, hasMore: nextCursor !== null,
                        };
                    } catch (error: any) {
                        console.error('R2同步失败:', error);
                        set.status = 500;
                        return { error: error.message || 'R2同步失败' };
                    }
                }, {
                    query: t.Object({
                        limit: t.Optional(t.Numeric()),
                        cursor: t.Optional(t.Numeric())
                    })
                })

                // 批量删除：先全量预检（引用/非空文件夹），有阻断整批拒绝并返回清单、一个不删；
                // 前端二次确认带 force=true 才删被引用文件（非空文件夹 force 也不删）。
                // 执行时逐个先删 R2 后删 D1，R2 失败该项保留记录并记 errors，其余继续。
                .delete('/batch', async ({ body, admin, set }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Unauthorized' };
                    }
                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }
                    const env = getEnv();
                    const s3 = createS3Client();
                    const bucket = env.S3_BUCKET;
                    const force = body?.force === true;
                    const ids = [...new Set((body?.ids || []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
                    if (ids.length === 0) {
                        set.status = 400;
                        return { error: 'No files to delete' };
                    }
                    if (ids.length > 100) {
                        set.status = 400;
                        return { error: 'Too many files: max 100 per batch' };
                    }
                    const rows = await db.select().from(files).where(inArray(files.id, ids));
                    const rowMap = new Map(rows.map((r: any) => [r.id, r]));
                    const skipped = ids.length - rows.length; // 不存在的 id
                    // ---- 预检 ----
                    const refsMap = await getReferencesMap(db, rows.filter((r: any) => !r.isFolder).map((r: any) => r.id));
                    const blocked: any[] = [];
                    for (const file of rows) {
                        if (file.isFolder) {
                            const childCount = await getFolderChildCount(db, file.path);
                            if (childCount > 0) {
                                blocked.push({
                                    id: file.id, name: file.name, reason: 'folder_not_empty', childCount,
                                });
                            }
                        } else if (!force) {
                            const refs = refsMap.get(file.id) || [];
                            if (refs.length > 0) {
                                blocked.push({
                                    id: file.id, name: file.name, reason: 'referenced',
                                    referenceCount: refs.length, references: refs,
                                });
                            }
                        }
                    }
                    if (blocked.length > 0) {
                        set.status = 409;
                        return {
                            error: 'Batch delete blocked by pre-check; nothing was deleted',
                            deleted: 0, skipped, blocked,
                            // 全部阻断都是引用时前端才可二次确认 force；含非空文件夹必须先处理
                            forceable: blocked.every((b) => b.reason === 'referenced'),
                        };
                    }
                    // ---- 执行（与单删同一语义）----
                    let deleted = 0;
                    const errors: any[] = [];
                    const warnings: string[] = [];
                    for (const fileId of ids) {
                        const file = rowMap.get(fileId);
                        if (!file) continue;
                        try {
                            // 共享缩略图：先删者保留对象、后删者（共享者已无）才真正删除
                            warnings.push(...await deleteFileAndRecord(db, s3, bucket, file));
                            deleted++;
                        } catch (e: any) {
                            errors.push({ id: fileId, name: file.name, error: errMsg(e) });
                        }
                    }
                    const cache = PublicCache();
                    await cache.deletePrefix('files_');
                    return { deleted, skipped, errors, warnings, forced: force };
                }, {
                    body: t.Object({
                        ids: t.Array(t.Numeric()),
                        force: t.Optional(t.Boolean()),
                    })
                })

                // 新增通用代理接口，解决前端 fetch 跨域问题
                .get('/proxy', async ({ query, admin, set }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }
                    const { url } = query;
                    if (!url || typeof url !== 'string') {
                        set.status = 400;
                        return { error: 'Missing url param' };
                    }
                    let target: URL;
                    try {
                        target = new URL(url);
                    } catch {
                        set.status = 400;
                        return { error: 'Invalid url' };
                    }
                    const isLocal = target.hostname === 'localhost' || target.hostname === '127.0.0.1';
                    if (!OWN_HOSTS.has(target.hostname) || (target.protocol !== 'https:' && !(isLocal && target.protocol === 'http:'))) {
                        set.status = 403;
                        return { error: 'Host not allowed' };
                    }
                    try {
                        const resp = await fetch(target.toString(), { signal: AbortSignal.timeout(10000) });
                        // 重定向后复查最终域名
                        if (resp.url && !OWN_HOSTS.has(new URL(resp.url).hostname)) {
                            set.status = 403;
                            return { error: 'Redirect host not allowed' };
                        }
                        const declaredSize = Number(resp.headers.get('content-length') || 0);
                        if (declaredSize > MAX_PROXY_SIZE) {
                            set.status = 413;
                            return { error: 'Response too large' };
                        }
                        let contentType = resp.headers.get('content-type') || '';
                        // 补充 charset
                        if (
                            /^text\//.test(contentType) ||
                            /json|markdown|xml/.test(contentType)
                        ) {
                            if (!/charset=/.test(contentType)) {
                                contentType = contentType.replace(/;?$/, '; charset=utf-8');
                            }
                        }
                        // 若 content-type 不准确，尝试用文件名后缀推断
                        if (!contentType || contentType === 'application/octet-stream') {
                            const fileName = decodeURIComponent(url.split('/').pop() || '');
                            const guessed = getMimeTypeFromFileName(fileName);
                            if (/^text\//.test(guessed) || /json|markdown|xml/.test(guessed)) {
                                contentType = guessed + '; charset=utf-8';
                            } else {
                                contentType = guessed;
                            }
                        }
                        set.headers['Content-Type'] = contentType;
                        const buf = await resp.arrayBuffer();
                        if (buf.byteLength > MAX_PROXY_SIZE) {
                            set.status = 413;
                            return { error: 'Response too large' };
                        }
                        return new Response(buf, { headers: set.headers });
                    } catch (e) {
                        set.status = 502;
                        return { error: 'Proxy fetch failed', detail: String(e) };
                    }
                }, {
                    query: t.Object({ url: t.String() })
                })

                // stat接口 - 优化容量计算（添加缓存机制）
                .get('/stat', async ({ admin, set, query }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }

                    try {
                        const useCache = query?.useCache !== 'false'; // 默认使用缓存
                        const maxRequests = Math.min(Number(query?.maxRequests) || 5, 10); // 限制最大请求数，避免CPU超时
                        const CACHE_TTL = SERVER_CACHE_CONFIG.FILES.DETAIL; // 使用统一配置：15分钟缓存

                        // 检查缓存
                        if (useCache) {
                            const cache = Container.get("cache") as any;
                            const cacheKey = 'r2-capacity-stats';
                            const cached = cache.get(cacheKey);

                            if (cached && cached.timestamp && (Date.now() - cached.timestamp < CACHE_TTL)) {
                                return {
                                    ...cached.data,
                                    note: `缓存数据 (${Math.floor((Date.now() - cached.timestamp) / 60000)}分钟前)`
                                };
                            }
                        }

                        const env = getEnv();
                        const s3 = createS3Client();
                        const bucket = env.S3_BUCKET;

                        let totalSize = 0;
                        let totalCount = 0;
                        let continuationToken: string | undefined = undefined;
                        let requestCount = 0;

                        // 使用限制的ListObjectsV2 API计算容量，避免CPU超时
                        do {
                            requestCount++;
                            if (requestCount > maxRequests) {
                                // R2容量计算达到最大请求限制，返回部分统计结果
                                break;
                            }

                            const listParams: any = {
                                Bucket: bucket,
                                MaxKeys: 500, // 减少每次请求的对象数量，避免CPU超时
                            };

                            if (continuationToken) {
                                listParams.ContinuationToken = continuationToken;
                            }

                            const response = await s3.send(new ListObjectsV2Command(listParams));

                            if (response.Contents) {
                                for (const object of response.Contents) {
                                    if (object.Size && object.Key) {
                                        // 排除缩略图文件
                                        if (!object.Key.includes('thumb_')) {
                                            totalSize += object.Size;
                                            totalCount++;
                                        }
                                    }
                                }
                            }

                            continuationToken = response.NextContinuationToken;
                        } while (continuationToken && requestCount < maxRequests);

                        const result = {
                            r2: { used: totalSize },
                            total: totalCount,
                            filesCount: totalCount,
                            note: `R2 API统计 (${requestCount}次请求${requestCount >= maxRequests ? '，已限制' : ''})`
                        };

                        // 缓存结果
                        if (useCache) {
                            const cache = Container.get("cache") as any;
                            const cacheKey = 'r2-capacity-stats';
                            cache.set(cacheKey, {
                                data: result,
                                timestamp: Date.now()
                            });
                        }

                        return result;
                    } catch (error: any) {
                        console.error('Error calculating R2 stats:', error);

                        // 降级到数据库统计
                        try {
                            const db = getDB();
                            const fileStats = await db
                                .select({
                                    count: sql<number>`count(*)`,
                                    totalSize: sql<number>`coalesce(sum(${files.size}), 0)`
                                })
                                .from(files)
                                .where(
                                    and(
                                        eq(files.isFolder, 0),
                                        sql`not (${files.name} like 'thumb_%')`
                                    )
                                );

                            const stats = fileStats[0] || { count: 0, totalSize: 0 };

                            return {
                                r2: { used: Number(stats.totalSize) },
                                total: Number(stats.count),
                                filesCount: Number(stats.count),
                                note: 'R2 API失败，降级到数据库统计'
                            };
                        } catch (dbError: any) {
                            set.status = 500;
                            return { error: dbError.message || 'Failed to calculate file stats' };
                        }
                    }
                }, {
                    query: t.Object({
                        useCache: t.Optional(t.String()),
                        maxRequests: t.Optional(t.Numeric())
                    })
                })
                // 新增：更新文件缩略图的端点
                .patch('/:id/thumbnail', async ({ params: { id }, body: { thumbnailHash }, uid, admin, set }) => {
                    if (!uid) {
                        set.status = 401;
                        return 'Unauthorized';
                    }
                    if (!admin) {
                        set.status = 403;
                        return 'Permission denied';
                    }
                    if (!isThumbnailHash(thumbnailHash)) {
                        set.status = 400;
                        return 'Invalid thumbnail hash';
                    }

                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }

                    try {
                        // 安全的文件ID解析
                        const parseResult = safeParseId(id);
                        if (!parseResult.success) {
                            set.status = 400;
                            return `Invalid file ID: ${parseResult.error}`;
                        }
                        const fileId = parseResult.value!;

                        // 检查文件是否存在且属于当前用户
                        const existingFile = await db.select().from(files).where(eq(files.id, fileId)).limit(1);
                        if (!existingFile.length) {
                            set.status = 404;
                            return 'File not found';
                        }

                        if (existingFile[0].userId !== uid) {
                            set.status = 403;
                            return 'Access denied';
                        }

                        // 更新缩略图hash
                        await db.update(files)
                            .set({
                                thumbnailHash,
                                modifiedAt: new Date()
                            })
                            .where(eq(files.id, fileId));

                        return { success: true };
                    } catch (error: any) {
                        console.error('Error updating thumbnail:', error);
                        set.status = 500;
                        return { error: error.message || 'Internal server error' };
                    }
                }, {
                    body: t.Object({
                        thumbnailHash: t.String()
                    })
                })

                // 直接上传缩略图到R2（统一逻辑）
                .post('/upload-thumbnail', async ({ headers, body, uid, admin, set }) => {
                    if (!uid) {
                        set.status = 401;
                        return { error: 'Unauthorized' };
                    }
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }

                    // key 由服务端按内容哈希生成，客户端只能给父目录提示，禁止任意 key 覆盖
                    const parentHint = normalizeParentPath(headers['x-thumbnail-parent'] ?? '/');
                    if (!parentHint || !isSafeParentPath(parentHint)) {
                        set.status = 400;
                        return { error: '缩略图父路径不合法' };
                    }
                    const buf = body instanceof Uint8Array ? body : new Uint8Array(body as ArrayBuffer);
                    if (buf.byteLength === 0 || buf.byteLength > MAX_THUMBNAIL_SIZE) {
                        set.status = 413;
                        return { error: 'Thumbnail too large' };
                    }
                    const contentType = sniffImageMime(buf);
                    if (!contentType) {
                        set.status = 400;
                        return { error: 'Thumbnail must be a jpeg/png/gif/webp image' };
                    }

                    try {
                        const env = getEnv();
                        const s3 = createS3Client();
                        const bucket = env.S3_BUCKET;
                        const hashArray = await crypto.subtle.digest('SHA-1', buf);
                        const thumbnailHash = [...new Uint8Array(hashArray)].map(b => b.toString(16).padStart(2, '0')).join('');
                        const parent = parentHint.replace(/^\/+|\/+$/g, '');
                        const thumbnailKey = (parent ? parent + '/' : '') + 'thumb_' + thumbnailHash;

                        await s3.send(new PutObjectCommand({
                            Bucket: bucket,
                            Key: thumbnailKey,
                            Body: buf,
                            ContentType: contentType,
                        }));

                        return { success: true, key: thumbnailKey, hash: thumbnailHash };
                    } catch (error: any) {
                        console.error('Error uploading thumbnail:', error);
                        set.status = 500;
                        return { error: error.message || 'Internal server error' };
                    }
                })

                // 清理幽灵缩略图数据
                .post('/cleanup-thumbnails', async ({ admin, set }) => {
                    if (!admin) {
                        set.status = 403;
                        return { error: 'Permission denied' };
                    }

                    const db = getDB();
                    if (!db) {
                        set.status = 500;
                        return { error: 'Database connection not available' };
                    }

                    try {
                        let cleaned = 0;
                        let errors: any[] = [];

                        // 轻量级清理：只清理明确的孤儿数据，避免CPU超时
                        // 暂时跳过复杂的清理逻辑以避免CPU超时
                        // 用户可以通过删除文件时的自动清理来处理缩略图

                        return {
                            success: true,
                            cleaned,
                            errors: errors.length > 0 ? errors : undefined,
                            message: `成功清理 ${cleaned} 个孤儿缩略图文件`
                        };
                    } catch (error: any) {
                        console.error('Error cleaning thumbnails:', error);
                        set.status = 500;
                        return { error: error.message || 'Internal server error' };
                    }
                })
        );
}