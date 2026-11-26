/**
 * code-block.ts — 打印版代码块按「逻辑行」切块，修掉横向过长导致的折行崩坏
 *
 * 症状（线上实测，blog.csdn.net/pbrlovejava/article/details/82659702）：
 * 该文正文是一个 739 行的 application.properties 大全，单行最长 185 字符，
 * 且大量用 TAB 把「配置键  TAB...  ＃注释」排成双栏。交给 Chrome 打印时，
 * 只有 CSS 能用的折行手段是 pre-wrap + word-break: break-all，结果两处崩：
 *   1. break-all 在任意字符处断开，把标识符劈成两半；（实测 5/646 个键被打断）
 *   2. 折出来的续行从第 0 列开始，和后一个逻辑行长得一模一样——
 *      注释碎片（“oker的URL，默认自动生成.”）看起来像新起的一行配置。
 * 两者叠加，整块代码在 PDF 里失去行结构，无法对读。
 *
 * 做法：把 <pre> 内部按换行切成逻辑行，每行包一层 <span class="cl">。
 * 有了行级元素，CSS 的悬挂缩进（padding-left + text-indent）才落得下去：
 * 首行贴左，自动折出的续行缩进一格，逻辑行与续行一眼可分。
 * 配合 word-break: normal + overflow-wrap: break-word，标识符只在万不得已时断。
 * Prism 的 token span 按行闭合、按行重开，高亮配色不受影响。
 */

/** 这些标签没有闭合标签，遇到即原样保留（不压栈） */
const VOID_TAGS = new Set([
  'br', 'wbr', 'img', 'hr', 'input', 'area', 'base', 'col',
  'embed', 'link', 'meta', 'source', 'track',
]);

/** 需要换行的空元素：<br> 在 pre 里就是硬换行 */
const BREAK_TAGS = new Set(['br']);

interface Tag {
  name: string;
  /** 原始起始标签串（含属性），重开时原样吐回去 */
  raw: string;
}

interface Seg {
  /** 该文本片段所处的开放标签栈（顺序 = 由外到内） */
  stack: Tag[];
  /** 已解码为真字符的文本 */
  text?: string;
  /** 原样保留的内联 HTML（void 元素，如 <img>） */
  raw?: string;
}

/**
 * 实体解码：CSDN 正文把中文标点、`#`、`=` 都写成 &#xff03; &#61; 这类实体，
 * 这里还原成真字符，重组完再统一转义一次，避免二次转义（否则 PDF 里会印出
 * 字面量 “&#xff03;”）。
 */
function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => codePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => codePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&');
}

/** 非法码点回退成 U+FFFD，不让畸形实体把整块代码打断 */
function codePoint(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n > 0x10ffff) return '\ufffd';
  try {
    return String.fromCodePoint(n);
  } catch {
    return '\ufffd';
  }
}

function escapeText(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] as string));
}

/**
 * 把 pre 的 innerHTML 切成「逻辑行 × 片段」。
 * 文本节点按 CRLF / LF / 裸 CR 断行（CSDN 编辑器混用两种，只认 \n 会
 * 让 \r 留在行尾、在 PDF 里多出一截空白）；标签只压栈/出栈，注释丢弃。
 */
function parseLines(inner: string): Seg[][] {
  const lines: Seg[][] = [];
  let cur: Seg[] = [];
  const stack: Tag[] = [];

  const flush = (): void => {
    lines.push(cur);
    cur = [];
  };

  const pushText = (rawText: string): void => {
    const parts = decodeEntities(rawText).split(/\r\n|\r|\n/);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) flush();
      if (parts[i]) cur.push({ stack: stack.slice(), text: parts[i] });
    }
  };

  // 依次匹配：注释 | 起止标签 | 文本
  const tokenRe = /<!--[\s\S]*?-->|<\/\s*([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(inner)) !== null) {
    if (m[4] !== undefined) {
      pushText(m[4]);
      continue;
    }
    if (m[1] !== undefined) {
      // 闭合标签：弹出到最近一个同名标签（容忍不闭合的畸形片段）
      const name = m[1].toLowerCase();
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === name) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    if (m[2] === undefined) continue; // 注释：丢弃
    const name = m[2].toLowerCase();
    const raw = m[0];
    if (BREAK_TAGS.has(name)) {
      flush();
      continue;
    }
    if (VOID_TAGS.has(name)) {
      cur.push({ stack: stack.slice(), raw });
      continue;
    }
    stack.push({ name, raw });
  }
  flush();
  return lines;
}

/** 把一行的片段渲染成 HTML：标签只在需要处闭合/重开，收尾一律补齐 */
function renderLine(segs: Seg[]): string {
  let html = '';
  let open: Tag[] = [];
  for (const seg of segs) {
    if (seg.raw !== undefined) {
      html += seg.raw;
      continue;
    }
    if (seg.text === undefined) continue;
    if (open.length !== seg.stack.length || open.some((t, i) => t.raw !== seg.stack[i].raw)) {
      // 各层收口，再按需重开
      for (let i = open.length - 1; i >= 0; i--) html += `</${open[i].name}>`;
      for (const tag of seg.stack) html += tag.raw;
      open = seg.stack;
    }
    html += escapeText(seg.text);
  }
  for (let i = open.length - 1; i >= 0; i--) html += `</${open[i].name}>`;
  return `<span class="cl">${html}</span>`;
}

/**
 * 对一份打印用 body HTML 做代码块行级切分。
 * 只动 <pre>…</pre>，其余标签原样透传；没有 pre 时原样返回。
 *
 * <code> 是结构容器而非高亮标记：它被提到行 span 外层只输出一次，
 * 否则每个文本片段都要重开一次 <code>，输出会膨胀成几倍。
 */
export function splitCodeBlockLines(html: string): string {
  if (!html.includes('<pre')) return html;
  return html.replace(
    /<pre(\s[^>]*)?>([\s\S]*?)<\/pre>/gi,
    (_whole: string, attrs: string | undefined, inner: string) => {
      const preOpen = `<pre${attrs ?? ''}>`;
      if (!inner.trim()) return `${preOpen}</pre>`;

      // 剥掉最外层的 <code …>…</code> 容器：它只该出现一次
      const wrapper = inner.match(/^\s*<code(\s[^>]*)?>([\s\S]*)<\/code>\s*$/i);
      const codeAttrs = wrapper?.[1] ?? '';
      const body = wrapper ? wrapper[2] : inner;

      const lines = parseLines(body);
      // 源码末尾的换行会多切出一个空行，去掉它免得代码块底下多一条空白
      if (lines.length > 1) {
        const last = lines[lines.length - 1];
        if (last.length === 0) lines.pop();
      }
      // 需要重开的标签栈只保留 <code> 以内的部分（<code> 本身已提到外层）
      const rendered = lines.map(renderLine).join('');
      const codeOpen = wrapper ? `<code${codeAttrs}>` : '';
      const codeClose = wrapper ? '</code>' : '';
      return `${preOpen}${codeOpen}${rendered}${codeClose}</pre>`;
    },
  );
}
