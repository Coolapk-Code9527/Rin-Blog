// WordPress 导入预览（P1：设置导入无确认）。
// 选文件后先在本地解析 WXR 概要给用户确认，确认后才真正上传导入，
// 避免误选文件即不可逆地灌入文章。纯字符串解析，不依赖 DOM。

export interface WordPressImportPreview {
  /** 是否像 WXR 导出文件（rss/channel 结构） */
  looksLikeWxr: boolean;
  channelTitle: string;
  itemCount: number;
  /** 前几篇文章标题（最多 5 条） */
  sampleTitles: string[];
}

function decodeXmlText(raw: string): string {
  const cdata = raw.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
  const text = cdata ? cdata[1] : raw;
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

export function parseWordPressImportPreview(xml: string): WordPressImportPreview {
  const looksLikeWxr = /<rss[\s>]/i.test(xml) && /<channel[\s>]/i.test(xml);
  const channelMatch = xml.match(/<channel[\s\S]*?<title>([\s\S]*?)<\/title>/i);
  const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const sampleTitles: string[] = [];
  for (const item of items) {
    if (sampleTitles.length >= 5) break;
    const titleMatch = item.match(/<title>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? decodeXmlText(titleMatch[1]) : '';
    if (title) sampleTitles.push(title);
  }
  return {
    looksLikeWxr,
    channelTitle: channelMatch ? decodeXmlText(channelMatch[1]) : '',
    itemCount: items.length,
    sampleTitles,
  };
}
