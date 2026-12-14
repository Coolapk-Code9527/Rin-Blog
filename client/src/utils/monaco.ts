// Monaco 不进本地包：@monaco-editor/loader 从 CDN 按需加载（写作页管理员专用，
// 本地打包 editor.api+markdown 实测仍 3.1MB）。Range/Position/KeyMod 等
// 通过 onMount 注入的实例代理访问，调用都发生在编辑器挂载之后。
import { loader } from '@monaco-editor/react';

loader.config({
  paths: { vs: 'https://cdn.jsdelivr.net/npm/monaco-editor@0.50.0/min/vs' },
});

let instance: any = null;
export function setMonacoInstance(m: any): void {
  instance = m;
}

export const monaco: any = new Proxy(
  {},
  {
    get: (_target, prop) => {
      if (!instance) throw new Error('Monaco not loaded yet');
      return instance[prop];
    },
  },
);

export type MonacoEditor = any;
