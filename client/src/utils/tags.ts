// 标签统一格式：逗号分隔（如 "技术, 生活"）。
// 兼容旧格式输入/缓存："#技术 #生活"、"#技术,#生活"、"#技术#生活"，剥离 # 后拆分；
// 无 # 的多词标签（如 "hello world, 技术"）按逗号拆分，内部空格保留。
export function parseTags(raw: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const segment of raw.split(/[,，、]/)) {
    const parts = segment.includes('#') ? segment.split('#') : [segment];
    for (const part of parts) {
      const tag = part.trim().replace(/^#+/, '').trim();
      if (tag && !seen.has(tag)) {
        seen.add(tag);
        result.push(tag);
      }
    }
  }
  return result;
}

export function normalizeTagString(raw: string): string {
  return parseTags(raw).join(', ');
}

export function formatTags(tags: string[]): string {
  return parseTags(tags.join(', ')).join(', ');
}
