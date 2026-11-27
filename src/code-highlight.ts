/**
 * code-highlight.ts — 代码块语法高亮（阅读页与 PDF 共用同一份标记）
 *
 * ── 症状与根因（实测，不是推测）────────────────────────────────────────
 * 现象：PDF 里代码块是清一色的黑字，一个彩色 token 都没有。
 *
 * 旧实现只认 CSDN 服务端自带的 Prism 标记 `<span class="token xxx">`。但 CSDN
 * 吐不吐 token 取决于文章当年用哪种编辑器写的，实测两类：
 *   - Markdown 新文：`<code class="prism language-c">` 内含完整 token/*，能上色
 *     （blog.csdn.net/aidijava/article/details/130908724，477 个 token span）；
 *   - 老版富文本 / properties 大全这类文：`<pre><code class="language-html">` 里
 *     是纯转义文本，**一个 token span 都没有**
 *     （blog.csdn.net/pbrlovejava/article/details/82659702，739 行 / 0 个 token）。
 * 后者 100% 走不到任何 .token.* 配色，整块退回 pre 的继承色 → 「全是黑色」。
 *
 * ── 做法 ─────────────────────────────────────────────────────────────
 * 不再依赖 CSDN 有没有替我们上色，正文抓回后自己跑一遍 highlight.js：
 *   1. `<code class="language-x">` 声明了语言 → 用声明的语言；
 *   2. 没声明 / 声明 hljs 不认识（vue、matlab…）→ 自动识别；
 *   3. 自动识别置信不足（纯文本、构建日志、中文段落）→ 原样返回，绝不硬涂；
 *   4. 已经有 token/hljs 标记的块（CSDN 的 prism 文）→ 直接跳过，尊重上游结果。
 *
 * 配色不在这里：class 由本模块产出（hljs-*），颜色分别写在 style.css（阅读页）
 * 与 print-doc.ts 的 PRINT_CSS（PDF）里，两边同一套取值，屏幕上和纸上一致。
 *
 * 输入必须是**已净化**的 pre HTML（worker/src/index.ts 的 sanitizePreContent 之后），
 * 本模块只做识别与重新着色，不承担安全过滤职责——所有文本仍经 hljs 转义。
 */

import hljs from 'highlight.js/lib/common';

/** 语言声明写在 <code> 的 class 上：`language-x`（Prism/pandoc）或 `lang-x`（旧编辑器） */
const DECLARED_LANG_RE = /\b(?:language|lang)-([\w+#.-]+)/i;

/**
 * CSDN / 常见编辑器语言名 → highlight.js 语言名。
 *
 * 只覆盖本项目真会遇到、且 hljs 自身不认的别名（hljs 已认得 js/py/yml/sh 这些，
 * 重复映射会掩盖它后续升级）。映射不到的交给 hljs 解析，解析不到再走自动识别。
 */
const LANG_ALIAS: Record<string, string> = {
  // CSDN 的 properties 大全把 properties 标成 html：按 html 解析一个字都不上色，
  // 按 ini 解析才认得出 `key=value` 与 `# 注释`（实测 relevance 4 → 363）。
  properties: 'ini',
  conf: 'ini',
  cfg: 'ini',
  toml: 'ini',
  // C 家族
  'c++': 'cpp',
  cxx: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  'c#': 'csharp',
  cs: 'csharp',
  // 前端：hljs 的 xml 覆盖 html 语法，直接归到 xml 最稳
  html: 'xml',
  htm: 'xml',
  vue: 'xml',
  svg: 'xml',
  // Jupyter / 交互式
  ipython: 'python',
  ipython3: 'python',
  py: 'python',
  'python3': 'python',
  // shell：CSDN 常标 shell/console/powershell，统一交给 bash
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  powershell: 'bash',
  ps1: 'bash',
  bat: 'bash',
  batch: 'bash',
  cmd: 'bash',
  dockerfile: 'bash',
  docker: 'bash',
  make: 'makefile',
  // 数据 / 配置
  yml: 'yaml',
  rs: 'rust',
  golang: 'go',
  rb: 'ruby',
  // 明确表态「别上色」
  text: 'plaintext',
  txt: 'plaintext',
  plaintext: 'plaintext',
  none: 'plaintext',
  output: 'plaintext',
};

/**
 * 自动识别参与打分的语言子集。
 *
 * 取 common 包里语义边界清晰的那批。刻意剔除三类高召回噪音：
 *   - scss / css：把 C 代码里的 `{ }`、`;` 当选择器，能压过真正的 C；
 *   - php-template / swift：中文与日志文本都容易被它刷出高分；
 *   - plaintext：由 hljs 内部固定垫底，不需要列。
 * 收紧子集比事后调阈值更可靠。
 */
const AUTO_SUBSET = [
  'python', 'java', 'c', 'cpp', 'csharp', 'javascript', 'typescript',
  'json', 'bash', 'sql', 'go', 'rust', 'ruby', 'php', 'kotlin',
  'xml', 'yaml', 'ini', 'markdown', 'diff', 'makefile',
];

/**
 * 自动识别的置信下限。
 *
 * 实测：19 行 properties 的 ini 得 9 分，第二名 bash 只有 2 分；
 * pip/npm 安装日志、中文段落任何语言都拿不到 1 分。
 * 3 分是「确实像某种代码」与「只是一堆词」之间的分界。
 */
const AUTO_MIN_RELEVANCE = 3;

/**
 * 自动识别的取样预算（字符数）。
 *
 * 不能简单截前 N 个字符：properties 大全的头部是一段说明性中文，截 4000 字时
 * 最强的信号是 ruby(31)/kotlin(31)，而全文打分是 ini(363) 遥遥领先 —— 只看开头
 * 会把整块 properties 认成 ruby，涂出一片错误的高亮。
 * 所以按行均匀抽样，让整块代码的语法特征都参与打分。
 */
const AUTO_SAMPLE_CHARS = 6000;

/**
 * 声明语言「看起来对上了」的最低覆盖率。
 *
 * 光看 relevance 会误判：properties 大全误标成 html 时 relevance 仍有 4，
 * 而正确解析的 python 短代码块只有 1~2 分 —— 单靠 relevance 阈值必然误杀短块。
 *
 * 换成「被 hljs span 包住的字符占比」就稳得多（实测）：
 *   匹配正确：C 79.7% / ini 12~76% / java 76% / bash 89% / yaml 100% / json 183%
 *   匹配错位：properties 走 html 0.1% / 日志走 bash 0% / 中文走 python 0%
 * 取 5%：正经解析得出东西的语言都在 12% 以上，完全没对上的都在 0.1% 以下。
 */
const MIN_COVERAGE = 0.05;

/** 计算高亮结果里被 hljs span 覆盖的字符占比（忽略空白，避免缩进稀释比例） */
function highlightCoverage(html: string, code: string): number {
  const total = code.replace(/\s/g, '').length;
  if (!total) return 0;
  let covered = 0;
  for (const m of html.matchAll(/<span class="hljs-[^"]*">([\s\S]*?)<\/span>/g)) {
    covered += m[1].replace(/<[^>]*>/g, '').length;
  }
  return covered / total;
}

/** 解析语言名到 hljs 认得的名字；认不得返回 null */
function resolveLanguage(raw: string | undefined): string | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  const mapped = LANG_ALIAS[key] ?? key;
  return hljs.getLanguage(mapped) ? mapped : null;
}

/** 从 `<code ...>` 的属性串里抠出声明的语言名（只取声明，不做别名解析） */
function declaredLanguage(codeAttrs: string): string | undefined {
  return DECLARED_LANG_RE.exec(codeAttrs)?.[1];
}

/**
 * 这块 pre 是否已经有可用的高亮标记。
 *
 * 有 token/* 或 hljs-* 就说明上游已经上过色（CSDN 的 prism 文就是这样），
 * 此时整块跳过：重跑既浪费算力，又会把原作者的高亮结果切词重排。
 *
 * 注意不能用「class 里含 hljs- 就算」这种粗正则：`class="hljs-keyword"` 里
 * `\bhljs-[a-z]\b` 的尾界在 k 与 e 之间根本不存在，正则会漏判（实测漏得干干净净），
 * 于是每次都重新高亮一遍。这里按 class 逐词比对，判得准也判得稳。
 */
function alreadyHighlighted(inner: string): boolean {
  for (const m of inner.matchAll(/<span[^>]*\bclass="([^"]*)"/gi)) {
    for (const cls of m[1].split(/\s+/)) {
      if (cls === 'token' || cls.startsWith('token-')) return true;
      if (cls === 'hljs' || cls.startsWith('hljs-')) return true;
    }
  }
  return false;
}

/**
 * 把已净化的 pre 内部 HTML 还原成纯代码文本。
 * 保留换行与 tab（列对齐全靠它们），实体一律解码成真字符——
 * 之后交给 hljs 重新转义，所以这里解完不会再二次转义。
 */
function plainText(innerBody: string): string {
  return innerBody
    .replace(/<!--[\s\S]*?-->/g, '')       // 注释丢弃（pre 里没有正当用途）
    .replace(/<br\s*\/?>/gi, '\n')         // pre 里的 <br> 是硬换行
    .replace(/<[^>]*>/g, '')               // 其余标签剥壳留文本（含畸形 token span）
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&amp;/g, '&');
}

/** 非法码点回退 U+FFFD，不让畸形实体把整块代码打断 */
function fromCodePoint(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n > 0x10ffff) return '\ufffd';
  try {
    return String.fromCodePoint(n);
  } catch {
    return '\ufffd';
  }
}

/**
 * 按行均匀抽样，把超长代码压到预算内。
 * 采样必须铺满全文而不是截开头：properties 大全的头部是中文说明，
 * 只看头部会把它认成 ruby（实测），抽出全文才有 ini 的压倒性特征。
 */
function sampleForDetection(code: string): string {
  if (code.length <= AUTO_SAMPLE_CHARS) return code;
  const lines = code.split('\n');
  const stride = Math.max(1, Math.floor(lines.length / 80));
  const picked: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length && used < AUTO_SAMPLE_CHARS; i += stride) {
    picked.push(lines[i]);
    used += lines[i].length + 1;
  }
  return picked.join('\n');
}

/** 自动识别：从候选子集里挑分最高的语言，置信不足返回 null */
function detectLanguage(code: string): string | null {
  const sample = sampleForDetection(code);
  let best: string | null = null;
  let bestScore = 0;
  for (const lang of AUTO_SUBSET) {
    if (!hljs.getLanguage(lang)) continue;
    try {
      const { relevance } = hljs.highlight(sample, { language: lang, ignoreIllegals: true });
      if (relevance > bestScore) {
        bestScore = relevance;
        best = lang;
      }
    } catch {
      /* 某语言解析异常只该让它自己出局，不该拖垮整块代码 */
    }
  }
  return bestScore >= AUTO_MIN_RELEVANCE ? best : null;
}

/**
 * 高亮一段代码；认定「这不是代码」时返回 null，由调用方原样保留。
 *
 * 声明的语言即便 hljs 认得也可能与内容不符 —— properties 大全被 CSDN 标成
 * `language-html` 就是活例：html 语法在那一坨 key=value 上只覆盖 0.1% 的字符，
 * 结果就是整块黑字。所以声明只是首选：覆盖率不足时改用自动识别。
 *
 * 但改判必须谨慎，否则会把「声明对、只是代码短」的块改成错误的语言。
 * 因此只在自动识别**明显更好**时才改判（覆盖率至少翻倍且本身达标），
 * 拿不准就沿用声明语言的原结果——它至少是作者写明的那门语言。
 */
function highlightCode(code: string, declared: string | undefined): string | null {
  const known = resolveLanguage(declared);
  if (known === 'plaintext') return null;

  let byDeclared: string | null = null;
  let declaredCoverage = 0;
  if (known) {
    try {
      byDeclared = hljs.highlight(code, { language: known, ignoreIllegals: true }).value;
      declaredCoverage = highlightCoverage(byDeclared, code);
      if (declaredCoverage >= MIN_COVERAGE) return byDeclared;
    } catch {
      byDeclared = null; // 声明语言解析抛错 → 只能靠自动识别
    }
  }

  const detected = detectLanguage(code);
  if (!detected) return byDeclared;
  const byDetected = hljs.highlight(code, { language: detected, ignoreIllegals: true }).value;
  const detectedCoverage = highlightCoverage(byDetected, code);
  // 没有声明结果时直接采用；有的话要求自动识别显著更优才改判
  if (byDeclared === null) return byDetected;
  return detectedCoverage >= MIN_COVERAGE && detectedCoverage > declaredCoverage * 2
    ? byDetected
    : byDeclared;
}

/**
 * 给一份打印/阅读用 body HTML 里的代码块补上 highlight.js 标记。
 *
 * 只动 `<pre>…</pre>`，其余标签原样透传。四种情况保持原样：
 *   1. 已有 token/hljs 标记（尊重上游高亮，避免二次切词）；
 *   2. 内容为空（空代码块不该被塞进 span）；
 *   3. 语言识别不出来且不像是代码（纯文本、日志、中文段落）；
 *   4. 代码块内嵌的是图片等 void 元素而非代码文本。
 *
 * `<pre>` / `<code>` 的 class 原样保留，只在内部换标记——这样 Prism 与 hljs
 * 两套配色规则可以共存于同一份 CSS，谁先命中用谁。
 */
export function highlightCodeBlocks(html: string): string {
  if (!html.includes('<pre')) return html;
  return html.replace(
    /<pre(\s[^>]*)?>([\s\S]*?)<\/pre>/gi,
    (_whole: string, preAttrs: string | undefined, inner: string) => {
      const preOpen = `<pre${preAttrs ?? ''}>`;
      if (alreadyHighlighted(inner)) return `${preOpen}${inner}</pre>`;

      // 剥掉 <code> 容器单独处理：属性（含 language-x）要原样带回
      const wrapper = inner.match(/^\s*<code(\s[^>]*)?>([\s\S]*)<\/code>\s*$/i);
      const codeAttrs = wrapper?.[1] ?? '';
      const body = wrapper ? wrapper[2] : inner;

      // 纯图片块（CSDN 会把截图塞进 pre）没有代码文本可高亮
      if (!body.replace(/<[^>]*>/g, '').trim() && /<img\b/i.test(body)) {
        return `${preOpen}${inner}</pre>`;
      }

      const code = plainText(body);
      if (!code.trim()) return `${preOpen}${inner}</pre>`;

      const highlighted = highlightCode(code, declaredLanguage(codeAttrs));
      if (highlighted === null) return `${preOpen}${inner}</pre>`;

      const codeOpen = wrapper ? `<code${codeAttrs}>` : '';
      const codeClose = wrapper ? '</code>' : '';
      return `${preOpen}${codeOpen}${highlighted}${codeClose}</pre>`;
    },
  );
}
