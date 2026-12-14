// 文件移动/重命名前端纯函数：路径规范化、输入校验、批量移动预检分类。
// 规范化口径与后端一致：trim、补前导斜杠、折叠连续斜杠、去尾斜杠（根目录保留 '/'）。

/** 规范化父目录路径：' a//b/ ' -> '/a/b'，'' -> '/'，'/' -> '/'。 */
export function normalizeParentPath(raw: string): string {
  const collapsed = raw.trim().replace(/\/{2,}/g, '/');
  if (collapsed === '' || collapsed === '/') return '/';
  const withLeading = collapsed.startsWith('/') ? collapsed : '/' + collapsed;
  return withLeading.replace(/\/+$/, '');
}

/** 单个路径段是否合法（与后端 isSafePathSegment 同口径：拒空、.、..、反斜杠与控制字符）。 */
export function isSafePathSegment(seg: string): boolean {
  // eslint-disable-next-line no-control-regex -- 与后端同口径，拒绝控制字符
  return !!seg && seg !== '.' && seg !== '..' && !/[\\\u0000-\u001f]/.test(seg);
}

// 注：client tsconfig 关闭了 strictNullChecks，布尔判别式联合无法收窄，
// 故给另一分支补可选 undefined 字段，保证 .error/.path 可直接访问。
export type ParentPathInputResult =
  | { ok: true; path: string; error?: undefined }
  | { ok: false; path?: undefined; error: 'required' | 'invalid_segment' };

/** 校验手输目标目录：纯空格报错，合法则返回规范化路径。 */
export function validateParentPathInput(raw: string): ParentPathInputResult {
  if (raw.trim() === '') return { ok: false, error: 'required' };
  const path = normalizeParentPath(raw);
  const segments = path.split('/').filter(Boolean);
  if (!segments.every(isSafePathSegment)) return { ok: false, error: 'invalid_segment' };
  return { ok: true, path };
}

export type RenameInputResult =
  | { ok: true; name: string; error?: undefined }
  | { ok: false; name?: undefined; error: 'required' | 'invalid_segment' };

/** 校验重命名输入：trim 后拒纯空格，拒含 / \ 的名称（与后端同口径）。 */
export function validateRenameInput(raw: string): RenameInputResult {
  const name = raw.trim();
  if (name === '') return { ok: false, error: 'required' };
  if (name.includes('/') || !isSafePathSegment(name)) return { ok: false, error: 'invalid_segment' };
  return { ok: true, name };
}

export interface MoveCandidate {
  id: number;
  name: string;
  path: string;
  parentPath: string;
  isFolder: boolean;
  referencesCount?: number;
}

export interface TargetEntry {
  name: string;
  path: string;
  isFolder: boolean;
}

export type MoveBlockReason =
  | 'referenced'
  | 'self_or_subfolder'
  | 'target_exists'
  | 'duplicate_in_selection';

export interface MoveBlockedItem {
  item: MoveCandidate;
  reason: MoveBlockReason;
  /** referenced 且因后代被引用而阻断父文件夹时，记录后代名称。 */
  detail?: string;
}

export interface MovePrecheck {
  target: string;
  /** 实际逐个发 PATCH 的项。 */
  executable: MoveCandidate[];
  /** 已在目标目录，跳过（规范化后比较）。 */
  skippedSameDir: MoveCandidate[];
  /** 同时选中了祖先文件夹，随祖先一并移动、不单独处理。 */
  carriedByParent: { item: MoveCandidate; ancestor: MoveCandidate }[];
  /** 预检即判定不能移动的项（不发请求）。 */
  blocked: MoveBlockedItem[];
  /** 不阻断的提示：目标已有同名文件，移动后会出现重名。 */
  sameNameWarnings: MoveCandidate[];
}

function pathBasename(path: string): string {
  const parts = normalizeParentPath(path).split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

/**
 * 批量移动预检分类（纯函数，不发请求）。
 * targetEntries 为目标目录现有条目；为 null 表示未能核对（跳过冲突检查，靠服务端判定）。
 * 判定顺序：同目录跳过 -> 移入自身/子目录 -> 被引用 -> 目标冲突/同名提示 ->
 * 选择内重名 -> 父子同选（后代随祖先移动）。祖先被阻断时后代恢复独立判定；
 * 后代被引用时祖先文件夹同样会被服务端拒绝，预检一并标为被引用阻断。
 */
export function planBatchMove(
  selected: MoveCandidate[],
  target: string,
  targetEntries: TargetEntry[] | null,
): MovePrecheck {
  const normalizedTarget = normalizeParentPath(target);
  const skippedSameDir: MoveCandidate[] = [];
  const blocked: MoveBlockedItem[] = [];
  const blockedIds = new Set<number>();

  const block = (item: MoveCandidate, reason: MoveBlockReason, detail?: string) => {
    if (blockedIds.has(item.id)) return;
    blockedIds.add(item.id);
    blocked.push({ item, reason, detail });
  };

  let candidates: MoveCandidate[] = [];
  for (const item of selected) {
    if (normalizeParentPath(item.parentPath || '/') === normalizedTarget) {
      skippedSameDir.push(item);
    } else {
      candidates.push(item);
    }
  }

  // 移入自身或子目录（仅文件夹）
  candidates = candidates.filter((item) => {
    if (!item.isFolder) return true;
    const own = normalizeParentPath(item.path);
    if (normalizedTarget === own || normalizedTarget.startsWith(own + '/')) {
      block(item, 'self_or_subfolder');
      return false;
    }
    return true;
  });

  // 被引用（列表数据已知计数；文件夹子文件引用前端不可见，执行失败时汇总）
  candidates = candidates.filter((item) => {
    if ((item.referencesCount ?? 0) > 0) {
      block(item, 'referenced');
      return false;
    }
    return true;
  });

  // 迭代判定：父子同选的后代随祖先移动、不落入目标根目录，不参与目标冲突/重名检查；
  // 祖先一旦被阻断，其后代恢复独立判定并重新参与检查，直到稳定。
  let executable: MoveCandidate[] = [];
  let carriedByParent: { item: MoveCandidate; ancestor: MoveCandidate }[] = [];
  let sameNameWarnings: MoveCandidate[] = [];
  for (let round = 0; round <= selected.length + 1; round++) {
    const folders = candidates.filter((c) => c.isFolder);
    executable = [];
    carriedByParent = [];
    for (const item of candidates) {
      const itemPath = normalizeParentPath(item.path);
      const ancestor = folders
        .filter((f) => f.id !== item.id && itemPath.startsWith(normalizeParentPath(f.path) + '/'))
        // 取最外层祖先：它移动时整棵子树一起走
        .sort((a, b) => normalizeParentPath(a.path).length - normalizeParentPath(b.path).length)[0];
      if (ancestor) carriedByParent.push({ item, ancestor });
      else executable.push(item);
    }

    let changed = false;
    const newlyBlocked = new Set<number>();

    // 目标冲突与同名提示（仅实际落入目标目录的项）
    sameNameWarnings = [];
    if (targetEntries) {
      const targetNames = new Set(targetEntries.map((e) => e.name));
      const targetBasenames = new Set(targetEntries.map((e) => pathBasename(e.path)));
      for (const item of executable) {
        if (item.isFolder) {
          // 文件夹落点为 target/name，目标已有同名条目即路径冲突
          if (targetNames.has(item.name)) {
            block(item, 'target_exists');
            newlyBlocked.add(item.id);
          }
        } else {
          // 文件落点为 target/hash，同 hash 已存在才冲突；同名仅提示会出现重名
          if (targetBasenames.has(pathBasename(item.path))) {
            block(item, 'target_exists');
            newlyBlocked.add(item.id);
          } else if (targetNames.has(item.name)) {
            sameNameWarnings.push(item);
          }
        }
      }
    }

    // 选择内重名：两个文件夹同名、或两个文件同 hash，第二个落点必然冲突
    const seenFolderNames = new Set<string>();
    const seenFileBasenames = new Set<string>();
    for (const item of executable) {
      if (newlyBlocked.has(item.id)) continue;
      if (item.isFolder) {
        if (seenFolderNames.has(item.name)) {
          block(item, 'duplicate_in_selection');
          newlyBlocked.add(item.id);
        } else {
          seenFolderNames.add(item.name);
        }
      } else {
        const base = pathBasename(item.path);
        if (seenFileBasenames.has(base)) {
          block(item, 'duplicate_in_selection');
          newlyBlocked.add(item.id);
        } else {
          seenFileBasenames.add(base);
        }
      }
    }

    // 被引用项位于可执行祖先文件夹内时，祖先移动也会被服务端拒绝，一并阻断
    for (const b of blocked.filter((x) => x.reason === 'referenced')) {
      const blockedPath = normalizeParentPath(b.item.path);
      const ancestor = executable.find(
        (f) => f.isFolder && !newlyBlocked.has(f.id)
          && blockedPath.startsWith(normalizeParentPath(f.path) + '/'),
      );
      if (ancestor) {
        block(ancestor, 'referenced', b.item.name);
        newlyBlocked.add(ancestor.id);
      }
    }

    if (newlyBlocked.size > 0) {
      candidates = candidates.filter((c) => !newlyBlocked.has(c.id));
      changed = true;
    }
    if (!changed) break;
  }

  const executableIds = new Set(executable.map((e) => e.id));
  return {
    target: normalizedTarget,
    executable,
    skippedSameDir,
    carriedByParent,
    blocked,
    sameNameWarnings: sameNameWarnings.filter((w) => executableIds.has(w.id)),
  };
}
