import type { Plugin } from 'unified';
import type { Content, Root } from 'mdast';

function processNode(child: Content, index: number, siblings: Content[]) {
  if (child.type !== 'code') {
    if ('children' in child) {
      child.children.forEach(processNode);
    }
    return;
  }
  const { lang, value } = child;
  if (lang !== 'mermaid') return;
  // 转义后再嵌入 HTML，否则图内 < > & 会被当标签解析、切主题后成源码碎片
  const escaped = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  siblings[index] = {
    type: 'html',
    value: `
    <pre class="mermaid_default dark:hidden">${escaped}</pre>
    <pre class="mermaid_dark dark:block hidden">${escaped}</pre>
    `
  }
}

const remarkMermaid: Plugin<[], Root> = () => (root: Root) => {
  root.children.forEach(processNode)
};

export default remarkMermaid;
