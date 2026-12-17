# Rin 博客 - 统一毛玻璃系统

最后更新：2026-12-17（变量驱动统一 + 低端降级 + 对比度校准）
实现：`client/src/index.css` 的 `--glass-*` token 与玻璃类；`client/src/hooks/useGlassEffect.ts`

## 原则

1. **只有三层，不新造第四套。** 所有玻璃类引用同一组 token，仅 alpha/blur 档位不同。
2. **保守可读优先。** 正文/卡片高不透明；背景图默认关，开启时全部玻璃 alpha 统一抬升并叠 scrim。
3. **单层原则。** 父容器玻璃时，子元素用 `bg-surface*` 半实色，不再叠 `backdrop-filter`（双重模糊又贵又糊）。
4. **降级只改 token。** 深浅色、背景图、移动端、无障碍偏好都只改 `--glass-*` 变量值，类名不变。

## 三层与专用档

| 类 | 用途 | alpha 浅/深 | blur | 背景图开 alpha 浅/深 |
|---|---|---|---|---|
| `glass-layer-1` | 按钮、次级面板、设置标签栏 | .80/.84 | 12px | .90/.90 |
| `glass-layer-2` | 侧边栏面板、悬浮操作条 | .84/.88 | 16px | .94/.92 |
| `glass-layer-3` | 弹窗、抽屉、移动菜单 | .88/.90 | 20px | .95/.93 |
| `glass-card` | 文章卡/侧边栏卡/设置卡/详情容器（layer-2 档） | .84/.88 | 16px | .94/.92 |
| `nav-glass` | 顶栏（滚动后） | .86/.90 | 20px | .94/.94 |
| `tag-enhanced` | 标签、计数 pill | .82/.86 | 12px | .90/.90 |
| `glass-dropdown` | 下拉菜单、页脚菜单 | .92/.93 | 28px | .95/.95 |
| `glass-pagination` | 分页 | .86/.88 | 12px | .92/.92 |
| `glass-clear` | 图标按钮等轻透元素 | .55 | 12px | .78 |
| `glass-toast` | Toast（只加模糊，底色由语义色类给） | — | 16px | — |
| `glass-background-*` | 背景图 scrim（无模糊，见下） | .45/.48 | — | — |
| `control-surface` | 输入框/控件底（同 layer-1 blur） | .88 | 12px | — |

`backdrop-blur-sm/md/lg/xl` 工具类被统一重定义为 layer-1/2/3/dropdown 的 blur 档位，
移动端与降级时随 token 一起下调，不要按 Tailwind 默认值估算。

## 背景图适配（background.enabled，默认关）

- `BackgroundManager`：fixed inset-0、z-index -1、pointer-events-none 的照片层。
- `GlassOverlay`：fixed inset-0、z-0、pointer-events-none 的 scrim 层
  （浅色白 .45 / 深色 #0D1117 .48），内容层 relative z-10，永不挡点击。
  scrim **不带 backdrop-filter**：全屏模糊 + 每张卡再模糊是双重模糊且滚动重绘最贵；
  卡片自身的 backdrop-filter 直接模糊「照片 + scrim」。
- 图片真加载成功后才在 `<html>` 写 `--background-active: 1`，index.css 据此抬升
  全部 `--glass-alpha-*`；加载失败保持基础档。静态写类名的地方（弹窗容器
  `MODAL_CONTAINER_CLASSES`、友链申请弹窗、顶栏下拉）同样被 CSS 覆盖。
- `useGlassEffect(GLASS_LAYERS.CARD)` 等 hook 在背景激活时把
  card/layer-1/2/3 换成 `-bg` 别名类，alpha 与 CSS 抬升一致，两条路径等效；
  hook 同步派生，无首帧跳变。其余类原样返回，靠 CSS token 适配。
- 顶栏未滚动的 `nav-glass-transparent` 在背景图开启时自动获得 .62 半透玻璃托底，
  避免顶栏文字直接压在照片上。

## 对比度（WCAG AA 正文 4.5:1）

按最差底计算（浅色：纯黑照片 + scrim .45；深色：纯白照片 + scrim .48；
卡片档 alpha .94/.92）：

| 文字 | 浅色最差 | 深色最差 |
|---|---|---|
| text-1（正文/标题） | ≈19.5 | ≈16.0 |
| text-2（次级） | ≈10.2 | ≈11.3 |
| text-3（弱文字/元信息） | ≈4.5（贴线） | ≈5.7 |
| brand-text（链接） | ≈4.7 | ≈6.6 |

text-3 在纯白底上本身只有 4.83，浅色纯黑照片区域是理论下限；典型照片中调下均 >4.5。
弹窗 layer-3 另有 rgba(0,0,0,.4) 遮罩托底，对比度高于上表。

## 低端 / 无障碍降级

- **移动端（≤767px）**：blur 档位下调为 8/10/12/16px（layer-1/2/3/dropdown）。
- **prefers-reduced-transparency: reduce / prefers-contrast: more**：
  全部 alpha 抬到 .97、scrim .72、去掉 backdrop-filter，玻璃退为近实色。
- **@supports not backdrop-filter**：alpha 抬到 .97、scrim .72，避免半透明底透出照片。
- **prefers-reduced-motion: reduce**：玻璃 hover 过渡、侧边栏容器宽度过渡关闭；
  侧边栏入场为 motion-safe fadeIn（不再用抽屉版 slideInRight 的 translateX(100%)）。

## 侧边栏（sidebar.enabled，默认关）

- 仅文章列表页（`ArticleListLayout`）：≥1024px 桌面显示 260px 侧栏
  （容器 max-w-7xl、sticky top-[5.5rem]、自身纵向滚动），<1024px 不渲染侧栏、
  容器回 max-w-6xl，主内容单列不被挤压。
- 侧栏卡（Profile/公告/音乐/标签云）统一 `glass-card`，背景图开启自动走 -bg 档。
- 默认值在 `client/src/state/config.tsx`：`sidebar.enabled: false`、
  `background.enabled: false`，开启与否由主人在设置页决定，代码不改默认。

## 页面覆盖（2026-12-17 审计后）

- 首页：文章卡（Card/glass-card）、骨架/空态、计数 pill（tag）、分页。
- 详情：正文容器、作者卡、评论区/评论框、相邻文章、TOC 浮层均为玻璃；
  作者卡内统计格、compact 评论为半实色内层（单层原则）。
- 文件管理：整页 UnifiedContainer 玻璃；选择器弹窗内父层已是 layer-3，
  内层关玻璃防双重模糊；粘性表头保持实色（滚动遮挡需要）；底部操作条/上传卡 layer-2。
- 设置：各设置卡 glass-card、标签栏 layer-1、导入结果弹窗 layer-3。
- 标签/时间轴/友链/搜索：容器与 pill 统一 tag/玻璃档；友链卡 Card、申请弹窗 layer-3。
- 悬浮层：顶栏 nav 档、下拉 glass-dropdown、移动菜单 layer-3、AI 助手抽屉 layer-3、
  Toast glass-toast、草稿弹窗 layer-3 + 实色遮罩。
- 写作：编辑器/侧栏 glass-card、下拉 glass-dropdown、预览弹窗 layer-3。

## 注意事项

- index.css 未分层，玻璃类的 `background`/`border` 胜过 Tailwind layered 工具类：
  同一元素不要再写 `bg-*` 期望覆盖玻璃底（草稿遮罩曾因此被浅色洗掉）；
  确需覆盖边框色用 `!border-*`（置顶卡 highlight、顶栏、AI 抽屉已如此）。
- 新增玻璃用法：先选三层/专用档，没有合适档位先改 token，不要新造类。
- backdrop-filter 面积越大越贵：全屏层禁止加模糊，滚动容器内的玻璃元素控制数量。
