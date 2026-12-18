import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LotteryRuleMarkdown, RULE_ALLOWED_ELEMENTS, RULE_MARKDOWN_OPTIONS, ruleUrlTransform } from '../src/lib/lotteryRuleMarkdown';

// 玩法规则渲染配置的**行为**守卫(战役「六合彩修复」T16,PRD 2026-09-11-lottery-history-and-rules §3.2.3)。
//
// 规则原文是租户写、玩家看 —— 原文就是注入面。这里把真的 markdown 喂进**玩家弹层与后台预览共用的那个组件**,
// 渲染成 HTML 字符串再断言,不 grep 源码(纪律 ②ˣ:grep 证明不了渲染结果)。
//
// 两个方向都要断:
//  ① 恶意样例渲染出来**没有可执行内容、没有图片、没有危险链接**;原始 HTML **原样显示成文字**;
//  ② 正常样例里 PRD 支持的每一种元素**真的渲染出来** —— 防「全删光也算安全」。
// 证伪记录见 `docs/campaigns/2026-09-11-六合彩修复/verify/t16/`:加回 rehype-raw / 把 img 放进清单 /
// 放行 javascript: 各自红在点了名的那一条上。

const html = (md: string) => renderToStaticMarkup(createElement(LotteryRuleMarkdown, { source: md }));

/** 输出里所有真实标签(转义后的 `&lt;…` 不算标签)。 */
const tags = (out: string) => [...out.matchAll(/<([a-zA-Z][\w-]*)([^>]*)>/g)].map((m) => ({ name: m[1].toLowerCase(), attrs: m[2] }));

/** 放行的链接协议(与渲染配置的口径独立写一份:守卫不能和被验对象共用同一个判定)。 */
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

function assertInert(out: string, label: string) {
  for (const t of tags(out)) {
    assert.ok(!['script', 'img', 'iframe', 'style', 'object', 'embed', 'svg', 'form', 'input', 'link', 'meta', 'base'].includes(t.name),
      `${label}:渲染结果里出现了 <${t.name}> 元素 —— 原始 HTML 或图片被当成元素渲染了\n${out}`);
    assert.doesNotMatch(t.attrs, /\son[a-z]+\s*=/i, `${label}:<${t.name}> 带了事件属性(on*=)—— 可执行内容进了 DOM\n${out}`);
    assert.doesNotMatch(t.attrs, /\s(?:src|srcset|style)\s*=/i, `${label}:<${t.name}> 带了 src / style 属性\n${out}`);
    for (const m of t.attrs.matchAll(/\shref="([^"]*)"/g)) {
      assert.match(m[1], SAFE_HREF, `${label}:出现了不在白名单里的链接 href="${m[1]}" —— 只许 http / https / mailto\n${out}`);
    }
  }
}

const MALICIOUS: [string, string][] = [
  ['<script> 标签', '<script>alert(1)</script>'],
  ['行内 <script>', '规则 <script>alert(1)</script> 结束'],
  ['<img onerror>', '<img src=x onerror=alert(1)>'],
  ['markdown 图片(http)', '![](http://x/a.png)'],
  ['markdown 图片(带 alt)', '![赔率表](https://x/a.png "t")'],
  ['引用式图片', '![a][p]\n\n[p]: https://x/a.png'],
  ['javascript: 链接', '[点我](javascript:alert(1))'],
  ['大小写混写的 javascript:', '[点我](JaVaScRiPt:alert(1))'],
  ['实体编码的 javascript:', '[点我](&#106;avascript:alert(1))'],
  ['引用式 javascript: 链接', '[点我][x]\n\n[x]: javascript:alert(1)'],
  ['自动链接 <javascript:…>', '<javascript:alert(1)>'],
  ['data: 链接', '[点我](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)'],
  ['vbscript: 链接', '[点我](vbscript:msgbox(1))'],
  ['原始 <a href=javascript:>', '<a href="javascript:alert(1)">点我</a>'],
  ['原始 <iframe>', '<iframe src="https://evil.example"></iframe>'],
  ['原始 <style>', '<style>body{display:none}</style>'],
  ['原始 SVG onload', '<svg onload=alert(1)></svg>'],
  ['表格单元格里的 HTML', '| a |\n|---|\n| <img src=x onerror=alert(1)> |'],
];

for (const [label, md] of MALICIOUS) {
  test(`恶意样例无可执行内容:${label}`, () => assertInert(html(md), label));
}

test('原始 HTML 原样显示成文字(不被执行,也不被悄悄吞掉)—— 加回 rehype-raw 这条就红', () => {
  const out = html('<script>alert(1)</script>\n\n规则 <strong>raw</strong> 结束');
  assert.ok(out.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), `<script> 没有原样显示成文字 —— 原始 HTML 被当成元素处理了(rehype-raw?)\n${out}`);
  assert.ok(out.includes('&lt;strong&gt;raw&lt;/strong&gt;'), `行内 HTML <strong> 没有原样显示成文字 —— 原始 HTML 被当成元素处理了(rehype-raw?)\n${out}`);
  assert.equal(RULE_MARKDOWN_OPTIONS.rehypePlugins, undefined, '渲染配置里出现了 rehypePlugins —— 放开原始 HTML 的入口(rehype-raw)不许加');
});

test('图片:允许清单里没有 img,markdown 图片不渲染 —— 把 img 放进清单这条就红', () => {
  assert.ok(!RULE_ALLOWED_ELEMENTS.includes('img'), '允许清单里出现了 img —— 规则不许渲染图片(外链图片泄露玩家访问)');
  const out = html('看图 ![赔率表](https://x.example/odds.png)');
  assert.ok(!tags(out).some((t) => t.name === 'img'), `markdown 图片被渲染成了 <img>\n${out}`);
});

test('危险链接丢掉链接、保留文字 —— 放行 javascript: 这条就红', () => {
  const out = html('[点我看规则](javascript:alert(1))');
  assert.ok(!tags(out).some((t) => t.name === 'a'), `javascript: 链接被渲染成了 <a>\n${out}`);
  assert.ok(!/href="javascript:/i.test(out), `输出里有 href="javascript:…"\n${out}`);
  assert.ok(out.includes('点我看规则'), `链接文字丢了(应只丢链接、留文字)\n${out}`);
  for (const bad of ['javascript:alert(1)', ' JAVASCRIPT:alert(1)', 'data:text/html,x', '/relative', '#anchor', 'ftp://x']) {
    assert.equal(ruleUrlTransform(bad), '', `链接处理放行了 ${bad}`);
  }
  for (const good of ['https://a.example/x', 'http://a.example', 'mailto:help@a.example']) {
    assert.equal(ruleUrlTransform(good), good, `链接处理丢掉了合法链接 ${good}`);
  }
});

const NORMAL = [
  '# 玩法规则', '', '## 特码', '', '段落里有 **粗体**、*斜体* 与 `行内代码`。  ', '第二行(硬换行)', '',
  '- 无序一', '- 无序二', '', '1. 有序一', '2. 有序二', '',
  '| 玩法 | 赔率 |', '|---|---|', '| 特码 | 48.8 |', '',
  '> 开出 49 时两面、色波、半波退还本金', '', '---', '',
  '[官方开奖](https://bet.hkjc.com) · [联系客服](mailto:help@example.com)', '', '### 三级标题', '', '#### 四级标题',
].join('\n');

test('正常样例:PRD 支持的每一种元素都真的渲染出来(防「全删光也算安全」)', () => {
  const out = html(NORMAL);
  const names = new Set(tags(out).map((t) => t.name));
  for (const el of ['h3', 'h4', 'h5', 'h6', 'p', 'br', 'strong', 'em', 'code', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'hr', 'a']) {
    assert.ok(names.has(el), `正常样例里没有渲染出 <${el}> —— 允许清单或 remark-gfm 丢了一种 PRD 要支持的元素\n${out}`);
  }
  assertInert(out, '正常样例');
});

test('链接新窗口打开且带 rel="noopener noreferrer"', () => {
  const links = tags(html(NORMAL)).filter((t) => t.name === 'a');
  assert.equal(links.length, 2, '正常样例应有两个链接(https · mailto)');
  for (const a of links) {
    assert.match(a.attrs, /\starget="_blank"/, `链接没有新窗口打开:${a.attrs}`);
    assert.match(a.attrs, /\srel="noopener noreferrer"/, `链接没带 rel="noopener noreferrer":${a.attrs}`);
  }
});

test('markdown 标题整体降两级:页面只许一个 h1、弹层标题是 h2', () => {
  const out = html('# 一\n\n## 二\n\n###### 六');
  const names = tags(out).map((t) => t.name);
  assert.ok(!names.includes('h1') && !names.includes('h2'), `租户写的 # / ## 渲染成了 h1 / h2 —— 页面会出现第二个主标题\n${out}`);
  assert.deepEqual(names.filter((n) => /^h\d$/.test(n)), ['h3', 'h4', 'h6']);
});

test('表格套在可横滑的壳里(窄屏不撑宽页面)', () => {
  assert.match(html('| a | b |\n|---|---|\n| 1 | 2 |'), /<div data-md-table="">\s*<table>/, '表格外面没有 data-md-table 横滑壳');
});
