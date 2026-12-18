// 六合彩 · 玩法规则的 **markdown 渲染配置 —— 全仓唯一一份**
// (2026-09-13 战役「六合彩修复」T16,PRD 2026-09-11-lottery-history-and-rules §3.2.1 / §3.2.3)。
//
// 后台「玩法规则」页签的实时预览与玩家六合彩页的规则弹层**都渲染这个组件**,只是外层样式不同
// (后台 antd `Typography` + `.admin-md`,玩家 `.au-prose`)。两处各配一份的话,运营预览看到的
// 和玩家看到的迟早不一样 —— 守卫 `test/lotteryRuleDocReaders.test.ts` 钉着「`react-markdown` 只许在本文件被引」。
//
// 规则是**租户写、玩家看**的,原文就是注入面。四条安全口径(守卫 `test/lotteryRuleMarkdown.test.ts` 两个方向都断):
//  ① **不渲染原始 HTML**:不引 `rehype-raw`。react-markdown 默认把 HTML 节点换成**文字节点** ——
//     写 `<script>` 会原样显示成字,而不是被执行,也不是被悄悄吞掉(运营在预览里看得见自己写了什么);
//  ② **不渲染图片**:允许清单里没有 `img`(没有图片上传通道,外链图片还会把玩家的访问泄露给第三方);
//  ③ **链接只放行 `http` / `https` / `mailto`**,其余(含 `javascript:`、相对地址、`#锚点`)丢掉链接只留文字;
//     放行的链接新窗口打开,带 `rel="noopener noreferrer"`;
//  ④ 支持:标题、段落、粗体 / 斜体、有序 / 无序列表、表格(`remark-gfm`)、引用、分隔线、链接、行内代码。
//     清单外的元素**拆壳留字**(`unwrapDisallowed`),例如删除线、代码块外壳 —— 字不会丢。
//
// 另一条排版口径:**markdown 标题整体降两级**(`#` → h3 … 超出的一律 h6)。
// 玩家页只许有一个 h1(「香港六合彩」),弹层标题是 h2;租户写的 `#` 若原样渲染成 h1,页面就有两个主标题。
//
// 用 `createElement` 而不写 JSX:本文件要被 `tsx --test` 直接 import 来渲染恶意样例,
// 而仓库的 tsconfig 是 `jsx: preserve`。

import { createElement, type ComponentPropsWithoutRef } from 'react';
import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/** 允许渲染的元素(hast 标签名,降级之前)。**不许加 `img`**。 */
export const RULE_ALLOWED_ELEMENTS: readonly string[] = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'br', 'strong', 'em',
  'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'blockquote', 'hr', 'a', 'code',
];

/** 放行的链接协议。 */
const SAFE_LINK = /^(?:https?|mailto):/i;

/** 链接处理:只放行 http / https / mailto,其余一律变成空串(随后 `a` 渲染成纯文字)。 */
export function ruleUrlTransform(url: string): string {
  const v = url.trim();
  return SAFE_LINK.test(v) ? v : '';
}

type Tag = 'h3' | 'h4' | 'h5' | 'h6';
type WithNode<T> = T & { node?: unknown };

const heading = (tag: Tag) => ({ node: _node, ...rest }: WithNode<ComponentPropsWithoutRef<'h1'>>) => createElement(tag, rest);

const components: Components = {
  h1: heading('h3'),
  h2: heading('h4'),
  h3: heading('h5'),
  h4: heading('h6'),
  h5: heading('h6'),
  h6: heading('h6'),
  a: ({ node: _node, href, children }: WithNode<ComponentPropsWithoutRef<'a'>>) => (href && SAFE_LINK.test(href)
    ? createElement('a', { href, target: '_blank', rel: 'noopener noreferrer' }, children)
    : createElement('span', null, children)),
  // 表格外面套一层可横滑的壳:窄屏上表格放不下时在壳里滑,不把整页撑宽。
  table: ({ node: _node, ...rest }: WithNode<ComponentPropsWithoutRef<'table'>>) => createElement('div', { 'data-md-table': '' }, createElement('table', rest)),
};

/** 传给 react-markdown 的完整配置。**没有 `rehypePlugins`** —— 加 `rehype-raw` 就是放开原始 HTML。 */
export const RULE_MARKDOWN_OPTIONS: Readonly<Omit<Options, 'children'>> = {
  remarkPlugins: [remarkGfm],
  allowedElements: RULE_ALLOWED_ELEMENTS,
  unwrapDisallowed: true,
  skipHtml: false,
  urlTransform: ruleUrlTransform,
  components,
};

/** 玩法规则渲染组件。`className` 是外层样式(玩家 `au-prose` / 后台 `admin-md`),渲染配置两边完全相同。 */
export function LotteryRuleMarkdown({ source, className }: { source: string; className?: string }) {
  return createElement('div', { className }, createElement(Markdown, { ...RULE_MARKDOWN_OPTIONS, children: source }));
}
