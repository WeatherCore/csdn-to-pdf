/**
 * print-doc.ts — 打印文档构造（学自 ipynb-to-pdf 的 render.ts buildPrintDocument）
 *
 * 把阅读页的正文包成一段自包含、可打印的完整 HTML：
 * - 自带 PRINT_CSS，与云端/本地引擎的 @page 参数严格一致（Letter、2cm 边距）
 * - print-color-adjust: exact 保证代码底色、表格条纹进 PDF
 * - 代码块/表格/图片防劈开，标题不孤悬页底
 * - 永远浅色（打印场景，不受系统深色模式影响）
 * - 代码块按逻辑行切块，长行折不断行结构（splitCodeBlockLines，见 code-block.ts）
 * - 代码块用 highlight.js 自行上色，不依赖 CSDN 有没有给 token（code-highlight.ts）
 */

import { splitCodeBlockLines } from './code-block';
import { highlightCodeBlocks } from './code-highlight';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

/** PDF 文件名清洗：去掉 Windows/浏览器不允许的字符 */
export function sanitizeFilename(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (cleaned || 'csdn-article').slice(0, 80);
}

export const PRINT_CSS = `
@page { size: letter; margin: 2cm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
  margin: 0; color: #222; font-size: 10.5pt; line-height: 1.85;
  font-family: -apple-system, "Segoe UI", "Helvetica Neue", "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif;
  word-wrap: break-word;
}
.article-print { padding: 0 4px; }

/* ---------- 标题：纯文字层级，字号字重区分（对齐参考版裁决） ---------- */
.doc-title { font-size: 1.9em; text-align: center; margin: 0 0 1.2em; line-height: 1.35; }
.article-print h1 { font-size: 1.55em; margin: 1.1em 0 .5em; line-height: 1.35; font-weight: 700; break-after: avoid; }
.article-print h2 { font-size: 1.35em; margin: 1.1em 0 .5em; line-height: 1.35; font-weight: 700; break-after: avoid; }
.article-print h3 { font-size: 1.2em; margin: 1em 0 .4em; font-weight: 700; break-after: avoid; }
.article-print h4, .article-print h5, .article-print h6 { margin: 1em 0 .4em; font-weight: 700; break-after: avoid; }
.article-print p { margin: .5em 0; }
.article-print ul, .article-print ol { margin: .4em 0; padding-left: 2em; }
.article-print li { margin: .18em 0; }
.article-print blockquote {
  margin: .6em 0; padding: .1em 1em; color: #555; border-left: 4px solid #dfe2e5;
}
.article-print hr { border: none; border-top: 1px solid #ddd; margin: 1em 0; }
.article-print a { color: #106ba3; text-decoration: none; }
.article-print code {
  font-family: "JetBrains Mono", Consolas, "Courier New", "PingFang SC", "Microsoft YaHei", monospace;
  font-size: .88em; background: #f5f5f5; border-radius: 3px; padding: .08em .35em;
}

/* ---------- 代码块：浅底色，允许跨页切割（整块避断会把长块推下页、留大片空白） ---------- */
/* 横向适配的三条规则（缺一条就会重现“代码块崩坏”，详见 code-block.ts 顶部说明）：
   1. word-break: normal —— 禁止 break-all 在任意字符处腰斩标识符；
      overflow-wrap: break-word 只在整词确实塞不进一行时才断，这是最后的兜底。
   2. tab-size: 4 —— CSDN 的 properties 大全用 8 宽 TAB 把“键 TAB ＃注释”排成双栏，
      8 宽会让注释列被推到 40+ 字符处、必然折行；收到 4 宽后多数条目能保持一行。
   3. .cl 悬挂缩进 —— 折出来的续行缩进一格，与下一个逻辑行区分开，
      否则注释碎片看着就像新起的一行配置。 */
.article-print pre {
  margin: .6em 0; padding: 8px 12px; overflow-x: hidden;
  background: #f6f8fa; border: 1px solid #d0d7de; border-radius: 4px;
  font-family: "JetBrains Mono", Consolas, "Courier New", monospace;
  font-size: .85em; line-height: 1.55;
  white-space: pre-wrap; word-break: normal; overflow-wrap: break-word;
  tab-size: 4; -moz-tab-size: 4;
  /* 未上色文本的基色：与 .hljs 的 #333 一致，免得同一块代码里
     有色的 token 和无色的标点呈现两种深浅（参考版就是这个口径） */
  color: #333;
}
.article-print pre code { display: block; background: none; padding: 0; font-size: 1em; color: inherit; }
/* 每个逻辑行一层 .cl：首行贴左，自动折出的续行缩进 2.2em */
.article-print pre .cl { display: block; padding-left: 2.2em; text-indent: -2.2em; }
/* 空行（源码里的空行 / 纯空注释行）靠 min-height 保住行高，否则会被压成 0 */
.article-print pre .cl:empty { min-height: 1.55em; }

/* ---------- 表格：原味细线风，允许跨页切割；整行仍不劈开（按行切，不切行中间） ---------- */
.article-print table {
  border-collapse: collapse; margin: .6em 0; max-width: 100%;
  font-size: .95em;
}
.article-print tr { break-inside: avoid; }
.article-print th, .article-print td {
  border: 1px solid #d8d8d8; padding: 4px 9px; text-align: left; vertical-align: top;
}
.article-print th { background: #f4f4f4; font-weight: 700; }
.article-print tr:nth-child(even) td { background: #fafafa; }

/* ---------- 图片：不劈开、不超宽 ---------- */
.article-print img { max-width: 100%; height: auto; break-inside: avoid; }

/* ---------- 代码高亮：经典 Jupyter / CodeMirror 配色
   取值对齐参考项目 ipynb-to-pdf（src/render.ts 的 PRINT_CSS「highlight.js：
   经典 CodeMirror/Jupyter 配色」），那套 PDF 已验收过，纸上对比度与可读性都稳。

   两套标记都要覆盖：
   - .hljs-*  —— 本工具自己用 highlight.js 产出的标记（主力路径，CSDN 没给 token 时也能上色）
   - .token.* —— CSDN 服务端自带 Prism 标记的文章，原样保留其标记并沿用同一套色
   与 style.css 阅读页配色严格一致（共识：两处同色） ---------- */
.hljs { color: #333; background: transparent; }
.hljs-comment, .hljs-quote { color: #998; font-style: italic; }
.hljs-keyword, .hljs-selector-tag, .hljs-subst { color: #333; font-weight: 700; }
.hljs-number, .hljs-literal, .hljs-variable, .hljs-template-variable,
.hljs-tag .hljs-attr { color: #008080; }
.hljs-string, .hljs-doctag { color: #d14; }
.hljs-title, .hljs-section, .hljs-title.class_, .hljs-title.function_ { color: #900; font-weight: 700; }
.hljs-type, .hljs-class .hljs-title { color: #458; font-weight: 700; }
.hljs-attr, .hljs-attribute, .hljs-name { color: #008080; }
.hljs-built_in, .hljs-builtin-name { color: #0086b3; }
.hljs-meta { color: #999; }
.hljs-deletion { color: #b71c1c; }
.hljs-addition { color: #22863a; }
.hljs-emphasis { font-style: italic; }
.hljs-strong { font-weight: 700; }
/* Prism 标记沿用同一套色相（见上：CSDN 自带 token 的文章走这条） */
.token.comment, .token.prolog, .token.cdata { color: #998; font-style: italic; }
.token.punctuation { color: #333; }
.token.keyword, .token.selector-tag, .token.literal { color: #333; font-weight: 700; }
.token.string, .token.char, .token.regexp { color: #d14; }
.token.number, .token.boolean, .token.constant, .token.symbol { color: #008080; }
.token.title, .token.function, .token.selector-id { color: #900; font-weight: 700; }
.token.attr-name, .token.attribute, .token.variable, .token.template-variable { color: #008080; }
.token.section, .token.type, .token.builtin { color: #458; font-weight: 700; }
.token.operator, .token.entity, .token.url { color: #008080; }
.token.macro.property, .token.directive-hash { color: #008080; }
.token.directive { color: #333; font-weight: 700; }
.token.tag { color: #008080; }
.token.deleted { color: #b71c1c; }
.token.addition { color: #22863a; }
.token.italic { font-style: italic; }
.token.bold { font-weight: 700; }
`;

/** 导出/云端发送用的完整文档：与引擎 PDF 参数（Letter、2cm）严格一致 */
export function buildPrintDocument(title: string, bodyHtml: string): string {
  // 先补上 hljs 高亮标记，再按逻辑行切块：
  // 顺序不能反——切行会把 token span 按行闭合重开，先切后高亮会把已有的 span 结构当文本
  const highlighted = highlightCodeBlocks(bodyHtml);
  // 代码块按逻辑行切块：只有拿到行级元素，悬挂缩进才生效（见 code-block.ts）
  const body = splitCodeBlockLines(highlighted);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>${esc(title)}</title>
<style>${PRINT_CSS}</style>
</head>
<body>
<article class="article-print"><h1 class="doc-title">${esc(title)}</h1>${body}</article>
</body>
</html>`;
}
