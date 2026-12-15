import "katex/dist/katex.min.css";
import React, { cloneElement, isValidElement, useEffect, useMemo, useRef, useState, useContext } from "react";
import ReactMarkdown from "react-markdown";
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter";
import {
  oneLight as oneLightStyle,
  oneDark as oneDarkStyle,
} from "react-syntax-highlighter/dist/esm/styles/prism";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";

// Markdown 消毒白名单：默认 GitHub schema + 本站媒体标签；
// iframe 仅 https 且渲染层再做域名白名单+sandbox；embed/object/svg 不放行。
const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames || []),
    "video", "audio", "source", "iframe",
  ],
  attributes: {
    ...defaultSchema.attributes,
    "*": [...((defaultSchema.attributes && defaultSchema.attributes["*"]) || []), "className"],
    video: ["src", "controls", "poster", "preload", "width", "height", "loop", "muted", "playsInline"],
    audio: ["src", "controls", "preload", "loop"],
    source: ["src", "type"],
    iframe: ["src", "width", "height", "title", "allow", "allowFullScreen", "loading", "referrerPolicy"],
    input: [["type", "checkbox"], "checked", "disabled"],
  },
  protocols: {
    ...defaultSchema.protocols,
    src: ["http", "https", "data"],
    poster: ["http", "https", "data"],
  },
};
// iframe 域名白名单（视频/演示嵌入）
const IFRAME_HOSTS = [
  "www.youtube.com", "www.youtube-nocookie.com", "player.vimeo.com",
  "player.bilibili.com", "codepen.io", "codesandbox.io",
];
function isAllowedIframeSrc(src?: string): boolean {
  if (!src) return false;
  try {
    const u = new URL(src);
    return u.protocol === "https:" && IFRAME_HOSTS.includes(u.hostname);
  } catch { return false; }
}
import gfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import remarkMermaid from "../remark/remarkMermaid";
import { remarkAlert } from "remark-github-blockquote-alert";
import remarkMath from "remark-math";
import Lightbox, { SlideImage } from "yet-another-react-lightbox";
import Counter from "yet-another-react-lightbox/plugins/counter";
import Download from "yet-another-react-lightbox/plugins/download";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";
import { useColorMode } from "../utils/darkModeUtils";
import { useTranslation } from "react-i18next";
import i18n from "i18next";
import { MODAL_Z_INDEX } from "../utils/modal-config";
import { MacOSSpinner } from './loading';
import { ClientConfigContext } from "../state/config";
import '../styles/lightbox-fix.css';
import { generateGradient } from '../utils/placeholderUtils';
import { TOKENS } from '../lib/tokens';
import { classifyMarkdownLink, extractMarkdownImageUrls, findFirstH1Offset, headingId, normalizeImageUrl } from '../utils/public-pages';

// 图片加载状态接口
interface ImageState {
  loaded: boolean;
  error: boolean;
}

// 优化的图片组件
const OptimizedImage = React.memo(({
  src,
  alt,
  onClick,
  className,
  style
}: {
  src?: string;
  alt?: string;
  onClick?: () => void;
  className?: string;
  style?: React.CSSProperties;
}) => {
  const [imageState, setImageState] = useState<ImageState>({
    loaded: false,
    error: false
  });
  const imgRef = useRef<HTMLImageElement>(null);

  // 使用图片URL生成动态彩色背景
  const gradientConfig = useMemo(() => {
    const seed = src || alt || 'default';
    return generateGradient(seed, alt);
  }, [src, alt]);
  
  // 图片懒加载
  useEffect(() => {
    if (!src) return;
    
    // 使用Intersection Observer API实现懒加载
    const observer = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const img = entry.target as HTMLImageElement;
          const dataSrc = img.getAttribute('data-src');
          if (dataSrc) {
            img.src = dataSrc;
            img.removeAttribute('data-src');
          }
          observer.unobserve(img);
        }
      });
    }, {
      rootMargin: '50px 0px', // 优化：减少预加载范围，避免过度加载
      threshold: 0.01
    });
    
    if (imgRef.current) {
      observer.observe(imgRef.current);
    }
    
    return () => {
      if (imgRef.current) {
        observer.unobserve(imgRef.current);
      }
    };
  }, [src]);
  
  const handleLoad = () => {
    setImageState({ loaded: true, error: false });
  };
  
  const handleError = () => {
    setImageState({ loaded: true, error: true });
  };
  
  // 生成低质量图像的占位符
  const placeholderSrc = src 
    ? `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 4 3'%3E%3C/svg%3E` 
    : '';
  
  return (
    <div className="relative flex justify-center items-center">
      {!imageState.loaded && (
        <div
          className="absolute inset-0 flex items-center justify-center rounded"
          style={{
            background: `linear-gradient(${gradientConfig.angle}deg, ${gradientConfig.colors.join(', ')})`
          }}
        >
          <MacOSSpinner size="small" />
        </div>
      )}

      {imageState.error && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center rounded p-4"
          style={{
            background: `linear-gradient(${gradientConfig.angle}deg, ${gradientConfig.colors.join(', ')})`
          }}
        >
          <i className="ri-image-line text-2xl text-white/90 mb-2"></i>
          <p className="text-sm text-white/80 text-center">{alt || i18n.t('image_load_error')}</p>
        </div>
      )}
      
      <img
        ref={imgRef}
        src={placeholderSrc}
        data-src={src}
        alt={alt}
        onClick={onClick}
        className={`${className} transition-opacity duration-300 ${imageState.loaded ? 'opacity-100' : 'opacity-0'}`}
        style={style}
        onLoad={handleLoad}
        onError={handleError}
        loading="lazy"
      />
    </div>
  );
});

const countNewlinesBeforeNode = (text: string, offset: number) => {
  let newlinesBefore = 0;
  for (let i = offset - 1; i >= 0; i--) {
    if (text[i] === "\n") {
      newlinesBefore++;
    } else {
      break;
    }
  }
  return newlinesBefore;
};

const isMarkdownImageLinkAtEnd = (text: string) => {
  const trimmed = text.trim();

  // 使用正则表达式检查文本是否以Markdown图片语法结尾
  const match = trimmed.match(/(.*?)(!*\[.*?\]\(.*?\))$/s);

  if (match) {
    const [, beforeImage, _] = match;
    return beforeImage.trim().length === 0 || beforeImage.endsWith("\n");
  }

  // 检查文本是否很短（可能只有图片链接）
  // 如果文本长度小于200字符且包含图片语法，认为它是一个短文本中的图片
  if (trimmed.length < 200 && /!\[.*?\]\(.*?\)/.test(trimmed)) {
    return true;
  }

  return false;
};

// 将text提取逻辑封装，确保只处理字符串和ReactElement
function extractTextFromChildren(children: React.ReactNode): string {
  if (typeof children === 'string') return children;
  if (typeof children === 'number') return children.toString();
  if (Array.isArray(children)) return children.map(extractTextFromChildren).join('');
  if (React.isValidElement(children) && children.props && typeof children.props === 'object' && 'children' in children.props) {
    return extractTextFromChildren(children.props.children as React.ReactNode);
  }
  return '';
}

export function Markdown({ content, onReady, toc = true, imageDims }: { content: string; onReady?: () => void; toc?: boolean; imageDims?: Record<string, { width: number; height: number }> }) {
  const colorMode = useColorMode();
  const config = useContext(ClientConfigContext); // 注入config
  const [index, setIndex] = React.useState(-1);
  const slides = useRef<SlideImage[]>([]);
  const { t } = useTranslation();
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [isReady, setIsReady] = useState(false);


  useEffect(() => {
    slides.current = undefined;
    
    // 预提取全部图片 URL（含 HTML img、<url>、带 title 形式，旧正则漏检致灯箱打不开）
    setImageUrls(extractMarkdownImageUrls(content));
  }, [content]);

  // 当内容渲染完成后触发onReady回调
  useEffect(() => {
    if (!isReady && content) {
      // 给一点延迟确保DOM已经渲染
      const timer = setTimeout(() => {
        setIsReady(true);
        if (onReady) {
          onReady();
        }
      }, 200);
      
      return () => clearTimeout(timer);
    }
  }, [content, isReady, onReady]);

  // 自动渲染 mermaid 图表 - 优化版本，解决DOM时机和坐标计算问题
  useEffect(() => {
    if (!isReady) return;

    // 防抖延迟，确保DOM完全准备好
    const renderTimeout = setTimeout(async () => {
      try {
        // 无 mermaid 图表时不加载 mermaid 重依赖
        if (!document.querySelector('pre.mermaid_default, pre.mermaid_dark')) return;
        const { default: mermaid } = await import('mermaid');
        // 检查并渲染明亮主题图表
        const lightNodes = document.querySelectorAll('pre.mermaid_default');
        if (lightNodes.length > 0) {
          // 确保所有节点都有有效的尺寸
          const validLightNodes = Array.from(lightNodes).filter(node => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });

          if (validLightNodes.length > 0) {
            mermaid.initialize({
              startOnLoad: false,
              theme: 'default',
              // 添加错误处理配置
              errorLevel: 'warn',
              // 确保有合理的默认尺寸
              flowchart: { useMaxWidth: true, htmlLabels: true }
            });

            await mermaid.run({
              suppressErrors: true,
              nodes: validLightNodes as any // 类型转换，mermaid接受Element数组
            });
          }
        }

        // 检查并渲染暗色主题图表
        const darkNodes = document.querySelectorAll('pre.mermaid_dark');
        if (darkNodes.length > 0) {
          // 确保所有节点都有有效的尺寸
          const validDarkNodes = Array.from(darkNodes).filter(node => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          });

          if (validDarkNodes.length > 0) {
            mermaid.initialize({
              startOnLoad: false,
              theme: 'dark',
              // 添加错误处理配置
              errorLevel: 'warn',
              // 确保有合理的默认尺寸
              flowchart: { useMaxWidth: true, htmlLabels: true }
            });

            await mermaid.run({
              suppressErrors: true,
              nodes: validDarkNodes as any // 类型转换，mermaid接受Element数组
            });
          }
        }
      } catch (error) {
        console.warn('Mermaid rendering failed:', error);

        // 尝试清理可能损坏的mermaid元素并重试一次
        try {
          // 清理所有已渲染的mermaid元素
          document.querySelectorAll('.mermaid').forEach(el => {
            if (el.innerHTML.includes('translate(undefined, NaN)')) {
              el.innerHTML = `<div class="text-center text-ink-3 p-4">${t('error.chart_render_failed')}</div>`;
            }
          });
        } catch (cleanupError) {
          console.warn('Mermaid cleanup failed:', cleanupError);
        }
      }
    }, 100); // 100ms延迟确保DOM准备就绪

    return () => clearTimeout(renderTimeout);
  }, [content, isReady, colorMode]); // 切主题后另一套 pre 仍是源码，必须按当前主题重跑渲染

  const [clickedSrc, setClickedSrc] = React.useState<string | null>(null);
  // 生成图片查看器的幻灯片
  const generateSlides = () => {
    if (slides.current && !clickedSrc) return slides.current;
    
    const allUrls = clickedSrc && !imageUrls.includes(clickedSrc) ? [...imageUrls, clickedSrc] : imageUrls;
    const newSlides: SlideImage[] = allUrls.map(url => ({
      src: url,
      alt: url.split('/').pop() || ''
    }));
    
    slides.current = newSlides;
    return newSlides;
  };

  const show = (src: string | undefined) => {
    if (!src) return;
    // 精确/解码后匹配；仍找不到（如 HTML 图、编码差异）就把当前图并入幻灯片，
    // 不能静默无反应（旧实现灯箱失效主因）
    let slideIndex = imageUrls.findIndex(url => url === src || normalizeImageUrl(url) === normalizeImageUrl(src));
    if (slideIndex === -1) {
      setClickedSrc(src);
      slideIndex = imageUrls.length;
    } else {
      setClickedSrc(null);
    }
    setIndex(slideIndex);
  };

  const Content = useMemo(() => (
    <ReactMarkdown
      className={`${toc ? "toc-content " : ""}markdown-body dark:text-gray-200`}
      remarkPlugins={[gfm, remarkBreaks, remarkMermaid, remarkMath, remarkAlert]}
      children={content}
      rehypePlugins={[rehypeRaw, [rehypeSanitize, sanitizeSchema], rehypeKatex]}
      components={{
        img({ node, src, ...props }) {
          // 类型安全修复：安全地获取offset，避免非空断言风险
          const offset = node?.position?.start?.offset ?? 0;
          const previousContent = content.slice(0, offset);
          const newlinesBefore = countNewlinesBeforeNode(
            previousContent,
            offset
          );
          // 判断是否为SVG图片
          const isSVG = src && src.endsWith('.svg');
          // 优化的图片组件
          const ImageComponent = ({
            rounded,
            scale,
          }: {
            rounded: boolean;
            scale: string;
          }) => {
            const [loaded, setLoaded] = React.useState(false);
            return (
              <span className={`mx-auto ${rounded ? "rounded-xl" : ""} relative block`} style={{ zoom: scale }}>
                {!loaded && (
                  <span className="absolute inset-0 flex items-center justify-center bg-gray-100 dark:bg-gray-800 rounded animate-pulse z-10">
                    <span className="w-16 h-16 bg-gray-200 dark:bg-gray-700 rounded-full" />
                  </span>
                )}
              <img
              src={src}
              alt={props.alt}
              width={src ? imageDims?.[src]?.width : undefined}
              height={src ? imageDims?.[src]?.height : undefined}
              role="button"
              tabIndex={0}
              aria-label={props.alt || t('image.view', { defaultValue: '查看大图' })}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(src); } }}
              onClick={() => show(src)}
                  className={
                    `${rounded ? "rounded-xl" : ""} ${isSVG ? "bg-white dark:bg-gray-900 border border-line-subtle p-2 transition-all duration-200 hover:shadow-lg" : ""} transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`
                  }
                style={{ cursor: 'pointer' }}
                  onLoad={() => setLoaded(true)}
            />
            </span>
          );
          };
          if (
            newlinesBefore >= 1 ||
            previousContent.trim().length === 0 ||
            isMarkdownImageLinkAtEnd(previousContent)
          ) {
            return (
              <span className="block w-full text-center my-4">
                <ImageComponent scale="0.75" rounded={true} />
              </span>
            );
          } else {
            return (
              <span className="inline-block align-middle mx-1">
                <ImageComponent scale="0.5" rounded={false} />
              </span>
            );
          }
        },
        // --- 代码块渲染：Mac风格顶部栏、圆角阴影、复制按钮 ---
        code(props) {
          const [copied, setCopied] = React.useState(false);
          const [collapsed, setCollapsed] = React.useState(true);
          const codeRef = React.useRef<HTMLDivElement>(null);
          const { children, className, node, ...rest } = props;
          const match = /language-(\w+)/.exec(className || "");

          const curContent = content.slice(node?.position?.start.offset || 0);
          const isCodeBlock = curContent.trimStart().startsWith("```");

          const codeBlockStyle = {
            fontFamily: 'var(--font-mono)',
            fontSize: "14px",
            fontVariantLigatures: "normal",
            WebkitFontFeatureSettings: '"liga" 1',
            fontFeatureSettings: '"liga" 1',
          };

          const inlineCodeStyle = {
            ...codeBlockStyle,
            fontSize: "13px",
          };

          const language = match ? match[1] : "";

          // 若无语言标记，自动补充 className 以保证高亮
          const codeClassName = className || 'language-plaintext';

          // 折叠逻辑：超高时显示折叠按钮
          const [shouldCollapse, setShouldCollapse] = React.useState(false);
          React.useEffect(() => {
            if (codeRef.current) {
              setShouldCollapse(codeRef.current.scrollHeight > 320);
            }
          }, [children]);

          if (isCodeBlock) {
            return (
              <div className={`my-0 overflow-hidden relative`}
                style={{ background: colorMode === 'dark' ? TOKENS.codeBgDark : TOKENS.codeBgLight }}>
                {/* Mac风格顶部栏 */}
                <div className="flex items-center h-8 px-4 rounded-t-xl bg-gradient-to-r"
                  style={{
                    background: colorMode === 'dark'
                      ? `linear-gradient(to right, ${TOKENS.codeBgDark}, ${TOKENS.codeBgDarkAlt}, ${TOKENS.codeBgDark})`
                      : `linear-gradient(to right, ${TOKENS.codeBgLight}, ${TOKENS.lineSubtle}, ${TOKENS.codeBgLight})`,
                    borderBottom: `1px solid ${colorMode === 'dark' ? TOKENS.lineSubtleDark : TOKENS.lineSubtle}`,
                  }}>
                  <span className="flex space-x-2 mr-3">
                    <span className="w-3 h-3 rounded-full bg-red-500"></span>
                    <span className="w-3 h-3 rounded-full bg-yellow-400"></span>
                    <span className="w-3 h-3 rounded-full bg-green-500"></span>
                  </span>
                  <span className="text-xs text-gray-300 font-mono tracking-widest uppercase">{language || 'CODE'}</span>
                  {!language && (
                    <span className="ml-2 text-xs text-yellow-300 font-mono">{t('markdown.no_language')}</span>
                  )}
                  <button
                    className="code-block-action ml-auto w-11 h-11 flex items-center justify-center text-gray-300 hover:text-white dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100/50 dark:hover:bg-gray-700/30 rounded-md transition-all duration-200 ease-out"
                    onClick={() => {
                      navigator.clipboard.writeText(String(children));
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    }}
                    title={copied ? t('code.copied') : t('code.copy')}
                  >
                    {copied ? (
                      <i className="ri-check-line text-green-500" />
                    ) : (
                      <i className="ri-file-copy-line" />
                    )}
                  </button>
                </div>
                {/* 代码高亮区 */}
                <div
                  ref={codeRef}
                  className="rounded-b-xl overflow-x-auto"
                  style={{
                    background: colorMode === 'dark' ? TOKENS.codeBgDark : TOKENS.codeBgLight,
                    maxHeight: shouldCollapse && collapsed ? 320 : 'none',
                    // 横向始终可滚（窄屏长行不截断）；折叠只裁纵向
                    overflowX: 'auto',
                    overflowY: shouldCollapse && collapsed ? 'hidden' : 'auto',
                    WebkitOverflowScrolling: 'touch',
                    transition: 'max-height 0.3s',
                  }}
                >
                  <SyntaxHighlighter
                    PreTag="div"
                    language={language || 'plaintext'}
                    className={codeClassName}
                    style={colorMode === "dark" ? oneDarkStyle : oneLightStyle}
                    wrapLongLines={false}
                    showLineNumbers={true}
                    lineNumberStyle={{
                      display: 'inline-block',
                      minWidth: '2.5em',
                      paddingRight: '1em',
                      color: colorMode === 'dark' ? TOKENS.text3Dark : TOKENS.text3,
                      textAlign: 'right',
                      userSelect: 'none',
                      verticalAlign: 'top',
                    }}
                    customStyle={{
                      margin: '0', 
                      padding: '0.75em',
                      borderRadius: '0',
                      fontSize: '14px',
                      lineHeight: '1.6',
                      boxShadow: 'none',
                      background: 'transparent',
                      overflow: 'visible',
                      width: 'max-content',
                      minWidth: '100%',
                      maxHeight: 'none',
                    }}
                    codeTagProps={{ 
                      style: {
                        ...codeBlockStyle,
                        fontWeight: 500
                      } 
                    }}
                  >
                    {String(children).replace(/\n$/, "")}
                  </SyntaxHighlighter>
                </div>
                {/* 折叠/展开按钮 */}
                {shouldCollapse && (
                  <div className="flex justify-center border-t py-1"
                    style={{ background: colorMode === 'dark' ? TOKENS.codeBgDark : TOKENS.codeBgLight, borderTop: `1px solid ${colorMode === 'dark' ? TOKENS.lineSubtleDark : TOKENS.lineSubtle}` }}>
                    <button
                      className="w-11 h-11 flex items-center justify-center text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100/50 dark:hover:bg-gray-700/30 rounded-md transition-all duration-200 ease-out"
                      onClick={() => setCollapsed(v => !v)}
                      aria-label={collapsed ? t('code.expand', { defaultValue: '展开全部' }) : t('code.collapse', { defaultValue: '收起' })}
                      title={collapsed ? t('code.expand', { defaultValue: '展开全部' }) : t('code.collapse', { defaultValue: '收起' })}
                    >
                      {collapsed ? (
                        <i className="ri-arrow-down-s-line text-sm" />
                      ) : (
                        <i className="ri-arrow-up-s-line text-sm" />
                      )}
                    </button>
                  </div>
                )}
              </div>
            );
          } else {
            return (
              <code
                {...rest}
                className={`font-mono text-sm px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-pink-600 dark:text-pink-400 border border-line-subtle shadow-md transition-all duration-200 animate-fadeIn ${className || ""}`}
                style={inlineCodeStyle}
              >
                {children}
              </code>
            );
          }
        },
        // --- 表格渲染：横向滚动、圆角阴影、表头加粗 ---
        table({ children, ...props }) {
          return (
            <div className="overflow-x-auto my-6 rounded-xl shadow-md bg-white dark:bg-gray-900">
              <table className="min-w-full text-sm border-collapse">
                {children}
              </table>
            </div>
          );
        },
        thead({ children, ...props }) {
          return (
            <thead className="bg-gray-100 dark:bg-gray-800">
              {children}
            </thead>
          );
        },
        th({ children, ...props }) {
          return (
            <th className="px-4 py-3 font-bold text-gray-700 dark:text-gray-200 border-b border-line-subtle whitespace-nowrap" {...props}>
              {children}
            </th>
          );
        },
        tr({ children, ...props }) {
          return (
            <tr className="even:bg-gray-50 dark:even:bg-gray-800/50" {...props}>
              {children}
            </tr>
          );
        },
        td({ children, ...props }) {
          return (
            <td className="px-4 py-3 whitespace-normal break-words border-b border-line-subtle" {...props}>
              {children}
            </td>
          );
        },
        // --- 引用块、分隔线等细节美化 ---
        blockquote({ children, ...props }) {
          return (
            <blockquote
              className="italic"
              {...props}
            >
              <span className="block">{children}</span>
            </blockquote>
          );
        },
        // 分隔线：---/*** /___ 解析后都是 <hr>，按源码首字符区分样式
        hr({ node }) {
          const offset = node?.position?.start?.offset ?? 0;
          const src = content.slice(offset, offset + 12).trimStart();
          const kind = src.startsWith("*") ? "stars" : src.startsWith("_") ? "underscores" : "dashes";
          return <hr className={`md-hr md-hr-${kind}`} data-hr={kind} />;
        },
        em({ children, ...props }) {
          return (
            <em className="italic text-gray-800 dark:text-gray-200" {...props}>
              {children}
            </em>
          );
        },
        strong({ children, ...props }) {
          return (
            <strong className="font-bold text-gray-900 dark:text-white" {...props}>
              {children}
            </strong>
          );
        },

        ul({ children, className, ...props }) {
          return (
            <ul className={className} {...props}>
              {children}
            </ul>
          );
        },
        ol({ children, className, ...props }) {
          return (
            <ol className={className} {...props}>
              {children}
            </ol>
          );
        },
        li({ children, className, ...props }) {
          return (
            <li className={className} {...props}>
              {children}
            </li>
          );
        },
        a({ children, href = '', ...props }) {
          // 只有本站可下载文件才 download；站内页面链接普通导航（旧实现内链全当下载）
          const linkKind = classifyMarkdownLink(href, {
            siteHost: typeof window !== 'undefined' ? window.location.host : '',
            fileHost: config?.get?.('S3_ACCESS_HOST') || '',
          });
          if (linkKind === 'internal') {
            return (
              <a href={href} className="text-blue-600 dark:text-blue-400 font-medium hover:underline" {...props}>
                {children}
              </a>
            );
          }
          if (linkKind === 'download') {
            return (
              <span className="inline-flex items-center gap-1">
                <a
                  href={href}
                  download
                  className="text-green-600 dark:text-green-400 font-medium hover:underline hover:text-green-800 dark:hover:text-green-300"
                  {...props}
                  aria-label={t('files.download_file', { defaultValue: '下载本站文件' })}
                  title={t('files.download_file', { defaultValue: '下载本站文件' })}
                >
                  {children}
                  <i className="ri-download-2-line ml-1 align-middle" />
                </a>
              </span>
            );
          } else if (/^mailto:/i.test(href)) {
            // 邮箱链接
            return (
              <a
                href={href}
                className="text-blue-600 dark:text-blue-400 font-medium relative hover:text-blue-800 dark:hover:text-blue-300 group"
                {...props}
                aria-label={t('files.email_link', { defaultValue: '邮件链接' })}
                title={t('files.email_link', { defaultValue: '邮件链接' })}
              >
                <i className="ri-mail-line mr-1 align-middle opacity-80 transition-opacity group-hover:opacity-100" />
                {children}
                <span className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 px-2 py-1 rounded bg-white dark:bg-gray-800 text-xs text-gray-700 dark:text-gray-200 shadow-lg opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-10">
                  {href.replace(/^mailto:/i, '')}
                </span>
              </a>
            );
          } else if (/^tel:/i.test(href)) {
            // 电话链接
            return (
              <a
                href={href}
                className="text-blue-600 dark:text-blue-400 font-medium relative hover:text-blue-800 dark:hover:text-blue-300 group"
                {...props}
                aria-label={t('files.phone_link', { defaultValue: '电话链接' })}
                title={t('files.phone_link', { defaultValue: '电话链接' })}
              >
                <i className="ri-phone-line mr-1 align-middle opacity-80 transition-opacity group-hover:opacity-100" />
                {children}
                <span className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 px-2 py-1 rounded bg-white dark:bg-gray-800 text-xs text-gray-700 dark:text-gray-200 shadow-lg opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-10">
                  {href.replace(/^tel:/i, '')}
                </span>
              </a>
            );
          } else if (href.startsWith('#')) {
            // 锚点链接，平滑滚动
            return (
              <a
                href={href}
                className="text-blue-600 dark:text-blue-400 font-medium relative hover:text-blue-800 dark:hover:text-blue-300 anchor-link"
                onClick={e => {
                  e.preventDefault();
                  const target = document.getElementById(href.slice(1));
                  if (target) {
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }
                  window.location.hash = href;
                }}
                {...props}
                aria-label={t('files.anchor_link', { defaultValue: '锚点链接' })}
                title={t('files.anchor_link', { defaultValue: '锚点链接' })}
              >
                {children}
                <i className="ri-link" style={{ opacity: 0.5, marginLeft: 2, fontSize: '0.9em', transition: 'opacity 0.2s' }} />
              </a>
            );
          } else {
            // 外部链接
            return (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 dark:text-blue-400 font-medium relative hover:text-blue-800 dark:hover:text-blue-300 group"
                {...props}
                aria-label={t('files.external_link', { defaultValue: '外部链接' })}
                title={t('files.external_link', { defaultValue: '外部链接' })}
              >
                {children}
                <i className="ri-external-link-line ml-1 align-middle opacity-70 group-hover:opacity-100 transition-opacity duration-200" />
              </a>
            );
          }
        },
        h1({ children, node, ...props }) {
          // 隐藏正文第一个 H1（与主标题重复）：按源码偏移判定，
          // 旧实现用 window 全局 flag，跨文章后首 H1 永不隐藏/误隐藏
          const offset = node?.position?.start?.offset ?? -1;
          if (toc && offset >= 0 && offset === findFirstH1Offset(content)) {
            return null;
          }
          const text = extractTextFromChildren(children);
          const id = toc ? headingId(content, text, offset) : undefined;
          return (
            <h1 id={id} {...props} style={{ position: 'relative', fontSize: '2.25rem', fontWeight: 800, margin: '2.5rem 0 1.5rem 0', display: 'flex', alignItems: 'center' }}>
              <span className="title-bar mr-3" style={{ display: 'inline-block', width: '0.36em', height: '1em', background: 'var(--brand)', borderRadius: '0.5em', verticalAlign: 'middle' }} aria-hidden="true"></span>
              {children}
            </h1>
          );
        },
        h2({ children, node, ...props }) {
          const text = extractTextFromChildren(children);
          const id = toc ? headingId(content, text, node?.position?.start?.offset ?? 0) : undefined;
          return (
            <h2 id={id} {...props} style={{ position: 'relative', fontSize: '1.5rem', fontWeight: 700, margin: '2rem 0 1.2rem 0', display: 'flex', alignItems: 'center' }}>
              <span className="title-bar mr-2" style={{ display: 'inline-block', width: '0.32em', height: '1em', background: '#22c55e', borderRadius: '0.5em', verticalAlign: 'middle' }} aria-hidden="true"></span>
              {children}
            </h2>
          );
        },
        h3({ children, node, ...props }) {
          const text = extractTextFromChildren(children);
          const id = toc ? headingId(content, text, node?.position?.start?.offset ?? 0) : undefined;
          return (
            <h3 id={id} {...props} style={{ position: 'relative', fontSize: '1.25rem', fontWeight: 600, margin: '1.5rem 0 1rem 0', display: 'flex', alignItems: 'center' }}>
              <span className="title-bar mr-2" style={{ display: 'inline-block', width: '0.28em', height: '1em', background: '#a78bfa', borderRadius: '0.5em', verticalAlign: 'middle' }} aria-hidden="true"></span>
              {children}
            </h3>
          );
        },
        h4({ children, node, ...props }) {
          const text = extractTextFromChildren(children);
          const id = toc ? headingId(content, text, node?.position?.start?.offset ?? 0) : undefined;
          return (
            <h4 id={id} {...props} style={{ position: 'relative', fontSize: '1.1rem', fontWeight: 500, margin: '1.2rem 0 0.8rem 0', display: 'flex', alignItems: 'center' }}>
              <span className="title-bar mr-2" style={{ display: 'inline-block', width: '0.24em', height: '1em', background: '#f59e42', borderRadius: '0.5em', verticalAlign: 'middle' }} aria-hidden="true"></span>
              {children}
            </h4>
          );
        },
        h5({ children, node, ...props }) {
          const text = extractTextFromChildren(children);
          const id = toc ? headingId(content, text, node?.position?.start?.offset ?? 0) : undefined;
          return (
            <h5 id={id} {...props} style={{ position: 'relative', fontSize: '1rem', fontWeight: 500, margin: '1rem 0 0.6rem 0', display: 'flex', alignItems: 'center' }}>
              <span className="title-bar mr-2" style={{ display: 'inline-block', width: '0.2em', height: '1em', background: '#f472b6', borderRadius: '0.5em', verticalAlign: 'middle' }} aria-hidden="true"></span>
              {children}
            </h5>
          );
        },
        h6({ children, node, ...props }) {
          const text = extractTextFromChildren(children);
          const id = toc ? headingId(content, text, node?.position?.start?.offset ?? 0) : undefined;
          return (
            <h6 id={id} {...props} style={{ position: 'relative', fontSize: '0.95rem', fontWeight: 400, margin: '0.8rem 0 0.5rem 0', display: 'flex', alignItems: 'center' }}>
              <span className="title-bar mr-2" style={{ display: 'inline-block', width: '0.16em', height: '1em', background: '#fde047', borderRadius: '0.5em', verticalAlign: 'middle' }} aria-hidden="true"></span>
              {children}
            </h6>
          );
        },
        p({ children, ...props }) {
          // 递归检查 children 是否包含块级元素
          function containsBlock(child: any): boolean {
            if (!child) return false;
            if (Array.isArray(child)) return child.some(containsBlock);
            if (React.isValidElement(child)) {
              const type = (child.type as any)?.toString?.() || child.type;
              // 检查所有可能的块级元素
              if (["div", "video", "audio", "iframe", "embed", "object", "svg", "details", "dl", "ul", "ol", "blockquote", "pre", "table"].includes(type)) return true;
              const props = (child as any).props;
              if (props && props.children) {
                return containsBlock(props.children);
              }
            }
            return false;
          }
          if (containsBlock(children)) {
            return <>{children}</>;
          }
          return <p {...props}>{children}</p>;
        },
        sup({ children, ...props }) {
          // 判断是否为脚注引用
          const isFootnote = props.className && props.className.includes('footnote-ref');
          if (isFootnote && props.id && typeof window !== 'undefined') {
            // 获取脚注内容
            const footnoteId = props.id.replace(/^fnref:/, 'fn:');
            let footnoteContent = '';
            const el = document.getElementById(footnoteId);
            if (el) {
              footnoteContent = el.textContent || '';
            }
            return (
              <span className="relative group inline-block align-super">
                <sup className="footnote-ref cursor-pointer" {...props}>{children}</sup>
                <span className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 px-2 py-1 rounded bg-white dark:bg-gray-800 text-xs text-gray-700 dark:text-gray-200 shadow-lg opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-10 min-w-[120px] max-w-xs text-wrap text-center">
                  {footnoteContent}
                </span>
              </span>
            );
          }
          return (
            <sup className={isFootnote ? 'footnote-ref' : undefined} {...props}>{children}</sup>
          );
        },
        sub: ({ children, ...props }) => (
          <sub className="text-xs mr-[4px]" {...props}>
            {children}
          </sub>
        ),
        section({ children, ...props }) {
          if (props.hasOwnProperty("data-footnotes")) {
            props.className = `${props.className || ""} mt-8`.trim();
          }
          const modifiedChildren = React.Children.map(children, (child) => {
            if (isValidElement(child) && child.props.node.tagName === "ol") {
              return cloneElement(child, {
                ...child.props,
                className: "list-decimal px-10 text-sm text-ink-3",
              // @ts-ignore - 正确处理类型转换
              } as any);
            }
            return child;
          });
          return <section {...props}>{modifiedChildren}</section>;
        },
        div({ children, node, ...props }) {
          return <div {...props}>{children}</div>;
        },
        // 新增：自定义 video/audio 渲染，居中自适应
        video({ src, children, ...props }) {
          return (
            <video
              src={src}
              controls
              className="max-w-full md:max-w-2xl w-full h-auto rounded-xl shadow-md bg-black"
              style={{ minWidth: '220px', minHeight: '160px', maxHeight: '60vh', background: '#000', display: 'block', margin: '2rem auto' }}
              {...props}
            >
              {children}
            </video>
          );
        },
        audio({ src, children, ...props }) {
          return (
            <audio
              src={src}
              controls
              className="w-full md:max-w-2xl"
              style={{ minWidth: '220px', display: 'block', margin: '2rem auto' }}
              {...props}
            >
              {children}
            </audio>
          );
        },
        mark({ children, ...props }) {
          return (
            <mark className="rounded px-1 py-0.5 shadow-sm transition-all duration-200 animate-markHighlight" {...props}>{children}</mark>
          );
        },
        kbd({ children, ...props }) {
          return (
            <kbd aria-label={typeof children === 'string' ? children : undefined} {...props}>{children}</kbd>
          );
        },
        ins({ children, ...props }) {
          return (
            <ins aria-label={t('markdown.inserted_text')} {...props}>{children}</ins>
          );
        },
        var({ children, ...props }) {
          return (
            <var aria-label={t('markdown.variable')} {...props}>{children}</var>
          );
        },
        abbr({ children, title, ...props }) {
          return (
            <abbr title={title} aria-label={title} {...props}>{children}</abbr>
          );
        },
        details({ children, ...props }) {
          return (
            <details {...props}>{children}</details>
          );
        },
        summary({ children, ...props }) {
          // 自动去除开头的符号（如▶、▼、►等）
          let content = children;
          if (typeof children === 'string') {
            content = children.replace(/^[\s\u25B6\u25BC\u25BA\u25C0\u25B7\u25B8\u25BE\u25B2\u25B3\u25B4\u25B5\u25B6\u25B7\u25B8\u25B9\u25BA\u25BB\u25BC\u25BD\u25BE\u25BF\u25C0\u25C1\u25C2\u25C3\u25C4\u25C5\u25C6\u25C7\u25C8\u25C9\u25CA\u25CB\u25CC\u25CD\u25CE\u25CF\u25D0\u25D1\u25D2\u25D3\u25D4\u25D5\u25D6\u25D7\u25D8\u25D9\u25DA\u25DB\u25DC\u25DD\u25DE\u25DF\u25E0\u25E1\u25E2\u25E3\u25E4\u25E5\u25E6\u25E7\u25E8\u25E9\u25EA\u25EB\u25EC\u25ED\u25EE\u25EF]+/, '');
          }
          return (
            <summary {...props}>{content}</summary>
          );
        },
        small({ children, ...props }) {
          return (
            <small {...props}>{children}</small>
          );
        },
        del({ children, ...props }) {
          return (
            <del {...props}>{children}</del>
          );
        },
        u({ children, ...props }) {
          return (
            <u {...props}>{children}</u>
          );
        },
        dl({ children, ...props }) {
          return (
            <dl className="my-4" {...props}>{children}</dl>
          );
        },
        dt({ children, ...props }) {
          return (
            <dt className="font-bold text-gray-900 dark:text-white mt-2" {...props}>{children}</dt>
          );
        },
        dd({ children, ...props }) {
          return (
            <dd className="ml-6 text-gray-700 dark:text-gray-300 mb-2" {...props}>{children}</dd>
          );
        },
        // --- 表单元素优化 ---
        input(props: any) {
          const { type, onChange, ...rest } = props;
          if (type === 'checkbox' || type === 'radio') {
            return (
              <input
                type={type}
                className={type === 'checkbox'
                  ? "form-checkbox accent-blue-500 w-4 h-4 align-middle rounded border-gray-300 focus:ring-2 focus:ring-blue-400 focus:outline-none transition-all duration-150 mr-1"
                  : "form-radio accent-blue-500 w-4 h-4 align-middle rounded-full border-gray-300 focus:ring-2 focus:ring-blue-400 focus:outline-none transition-all duration-150 mr-1"}
                onChange={onChange}
                readOnly={onChange == null}
                {...rest}
              />
            );
          }
          // 文本输入框
          return (
            <input
              type={type}
              className="form-input w-40 px-3 py-1.5 rounded-md border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-800 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-400 focus:outline-none transition-all duration-150 mr-2 shadow-sm"
              {...rest}
            />
          );
        },
        button({children, ...props}) {
          return (
            <button
              className="inline-flex items-center px-3 min-h-[44px] rounded-md bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium shadow transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-2 disabled:opacity-60 disabled:cursor-not-allowed mr-2"
              {...props}
            >
              {children}
            </button>
          );
        },
        iframe({ src }) {
          if (!isAllowedIframeSrc(src)) return null;
          return (
            <div className="w-full my-4 rounded-xl overflow-hidden" style={{ position: 'relative', paddingBottom: '56.25%', height: 0 }}>
              <iframe
                src={src}
                title="embedded-content"
                sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
                loading="lazy"
                referrerPolicy="strict-origin-when-cross-origin"
                width="100%"
                height="100%"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  border: 0,
                  borderRadius: '12px',
                  background: '#000'
                }}
                allowFullScreen
              />
            </div>
          );
        },
        // embed/object 不再渲染（消毒层亦不放行），避免插件型 XSS 面
        embed() { return null; },
        object() { return null; },
        svg({ children, ...props }) {
          return (
            <svg {...props} style={{ maxWidth: '100%', height: 'auto', display: 'block', margin: '0 auto' }}>
              {children}
            </svg>
          );
        },
      }}
    />
  ), [content, colorMode, imageUrls, toc, imageDims]);

  return (
    <>
      {Content}
      <div style={{ overflow: 'visible', pointerEvents: 'auto' }}>
        <Lightbox
          open={index >= 0}
          close={() => setIndex(-1)}
          index={index}
          slides={generateSlides()}
          plugins={[Counter, Zoom, Download]}
          controller={{
            closeOnBackdropClick: true,
            closeOnPullDown: true
          }}
          carousel={{
            finite: imageUrls.length <= 1
          }}
          zoom={{
            maxZoomPixelRatio: 5,
            zoomInMultiplier: 2
          }}
          render={{
            buttonPrev: imageUrls.length <= 1 ? () => null : undefined,
            buttonNext: imageUrls.length <= 1 ? () => null : undefined,
          }}
          className="rin-lightbox-fix"
          styles={{ container: { zIndex: MODAL_Z_INDEX.LIGHTBOX, pointerEvents: 'auto' } }}
        />
      </div>
    </>
  );
}

// 摘要轻量版已抽到 simplified-markdown.tsx
export { SimplifiedMarkdown } from "./simplified-markdown";
