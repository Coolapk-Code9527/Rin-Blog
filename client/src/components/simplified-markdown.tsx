import { useMemo } from "react";
import i18n from "i18next";
import ReactMarkdown from "react-markdown";
import gfm from "remark-gfm";
import remarkBreaks from "remark-breaks";

// 摘要用轻量 Markdown（从 markdown.tsx 抽出：首页卡片只需它，
// 不应把 katex/高亮/lightbox 等整套重依赖拉进首屏主包）
export function SimplifiedMarkdown({ content }: { content: string }) {
  // 预处理内容，替换所有Markdown图片语法，包括更多复杂格式
  const processedContent = useMemo(() => {
    if (!content) return '';
    
    // 严格匹配图片语法 ![alt](url) 及其变体，不显示任何占位符
    let processed = content.replace(/!\[([^\]]*?)\]\(([^)]*?)\)/g, '');
    
    // 替换链接中的图片语法 [![alt](url)](link) 为普通链接文本
    processed = processed.replace(/\[!\[[^\]]*?\]\([^)]*?\)\]\(([^)]*?)\)/g, '');
    
    // 替换行内代码块 `code` 为简化版本
    processed = processed.replace(/`([^`]+)`/g, '`…`');
    
    // 替换复杂的多行代码块为简单提示
    processed = processed.replace(/```[\s\S]*?```/g, i18n.t('markdown.code_block_placeholder'));
    
    return processed;
  }, [content]);
  
  // 使用基本的Markdown渲染，没有图片查看器和复杂插件
  return (
    <ReactMarkdown
      className="summary-markdown"
      remarkPlugins={[gfm, remarkBreaks]}
      children={processedContent}
      components={{
        // 修复：使用span避免p标签嵌套问题，保持内联显示
        p({ children }) {
          return <span className="text-inherit block">{children}</span>;
        },
        a({ children, href }) {
          return (
            <span className="text-brand-text">
              {children}
            </span>
          );
        },
        img() {
          // 摘要中不显示图片，也不显示占位符
          return null;
        },
        code({ children }) {
          // 简化的代码显示
          return (
            <span className="font-mono text-inherit">
              {children}
            </span>
          );
        },
        // 保持块级元素结构，使用span避免p标签嵌套
        h1: ({ children }) => <span className="font-medium block">{children}</span>,
        h2: ({ children }) => <span className="font-medium block">{children}</span>,
        h3: ({ children }) => <span className="font-medium block">{children}</span>,
        h4: ({ children }) => <span className="font-medium block">{children}</span>,
        h5: ({ children }) => <span className="font-medium block">{children}</span>,
        h6: ({ children }) => <span className="font-medium block">{children}</span>,

        // 其他块级元素保持块级结构
        blockquote({ children }) {
          return <span className="italic block">{children}</span>;
        },
        strong({ children }) {
          return <span className="font-medium">{children}</span>;
        },
        em({ children }) {
          return <span className="italic">{children}</span>;
        },
        ul({ children }) {
          return <div>{children}</div>;
        },
        ol({ children }) {
          return <div>{children}</div>;
        },
        li({ children }) {
          return <span className="block">• {children}</span>;
        },
        hr() {
          return <span className="block"> ... </span>;
        },
        table() {
          return <span className="block">{i18n.t('markdown.table_placeholder')} </span>;
        },
        // 其他元素使用默认渲染
      }}
    />
  );
}
