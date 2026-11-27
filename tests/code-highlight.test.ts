/**
 * code-highlight 回归测试：npm test
 *
 * 这个模块修的是「PDF 里代码块全是黑字」——根因是旧实现只认 CSDN 服务端自带的
 * Prism token 标记，而大量文章（老版富文本、properties 大全）根本拿不到 token。
 * 所以这里断言的重点是三条产品级约定：
 *   1. 没 token 的代码块必须被重新上色（这是修复本身）；
 *   2. 纯文本 / 安装日志 / 中文段落不得被强行涂色（宁可不涂，不许乱涂）；
 *   3. 已有的上游高亮与代码字面内容一律不得破坏（不二次切词、不丢字符）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightCodeBlocks } from '../src/code-highlight';

/** 取出 hljs 高亮标记覆盖的文字（用于核对「字面内容一个字符都没少」） */
function textOf(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

const spanCount = (html: string): number => (html.match(/class="hljs-/g) ?? []).length;

test('没 token 标记的代码块会被重新上色（修复的核心）', () => {
  const src = '<pre><code class="language-c">int main() { return 0; }</code></pre>';
  const out = highlightCodeBlocks(src);
  assert.ok(spanCount(out) > 0, '纯文本代码块必须产出 hljs 标记');
  assert.ok(out.includes('language-c'), 'code 的语言声明必须保留');
});

test('被标成 html 的 properties 内容改用 ini 上色', () => {
  // CSDN 的 properties 大全把 properties 标成 language-html：
  // 按 html 解析几乎不上色（覆盖率 0.1%），必须识别出真实语法
  const src =
    '<pre><code class="language-html">' +
    'spring.datasource.url=jdbc:mysql://localhost/db\n' +
    'server.port=8080\n' +
    'logging.level.root=INFO\n' +
    '# 注释行\n' +
    'spring.datasource.username=root</code></pre>';
  const out = highlightCodeBlocks(src);
  assert.ok(spanCount(out) > 0, 'properties 内容必须上色，不能整块黑字');
  assert.ok(out.includes('hljs-attr'), 'properties 的键应被识别为 attr');
});

test('纯文本与安装日志不被强行涂色', () => {
  const plain = '<pre><code>这是纯文本输出\n第二行：没有代码</code></pre>';
  assert.equal(highlightCodeBlocks(plain), plain, '中文段落不该被上色');

  const log = '<pre><code>Successfully installed a-1.0\nDownloading x.whl (318 kB)</code></pre>';
  assert.equal(highlightCodeBlocks(log), log, '安装日志不该被上色');
});

test('显式声明 plaintext 时保持原样', () => {
  const src = '<pre><code class="language-text">just some words</code></pre>';
  assert.equal(highlightCodeBlocks(src), src);
});

test('已有 token 标记的块原样跳过，不二次切词', () => {
  const src =
    '<pre><code class="prism language-c"><span class="token keyword">int</span> x;</code></pre>';
  assert.equal(highlightCodeBlocks(src), src, '上游高亮必须原样保留');
});

test('已有 hljs 标记的块同样跳过（幂等）', () => {
  const once = highlightCodeBlocks('<pre><code class="language-python">import os</code></pre>');
  const twice = highlightCodeBlocks(once);
  assert.equal(twice, once, '重复调用不得叠加标记');
});

test('hljs-* class 能被正确识别为「已高亮」（不能被词界正则漏判）', () => {
  // 回归：曾用 /\bhljs-[a-z]\b/ 判重，而 hljs-keyword 的尾界在 k 与 e 之间不存在，
  // 导致每次调用都重新高亮一遍、标记层层套嵌
  const src = '<pre><code><span class="hljs-keyword">if</span> x</code></pre>';
  assert.equal(highlightCodeBlocks(src), src, '单层 hljs 标记必须原样识别');

  const twice = highlightCodeBlocks(highlightCodeBlocks('<pre><code class="language-c">int x;</code></pre>'));
  assert.equal((twice.match(/class="hljs-/g) ?? []).length, 1, '标记不得层层套嵌');
});

test('高亮不丢字符：字面内容与原文一致', () => {
  const src = '<pre><code class="language-c">if (a &lt; b &amp;&amp; c) return 1;</code></pre>';
  const out = highlightCodeBlocks(src);
  // 原文的 &lt; &amp; 经解码再转义后应还原成同样的实体
  assert.ok(out.includes('&lt;'), '小于号必须转义后留在输出里');
  assert.ok(out.includes('&amp;&amp;'), '逻辑与必须转义后留在输出里');
  assert.ok(!out.includes('&amp;amp;'), '不得二次转义');
  assert.equal(textOf(out), textOf(src), '高亮前后文字必须逐字一致');
});

test('实体解码：&#xff03; / &#61; 还原成真字符', () => {
  const out = highlightCodeBlocks('<pre><code class="language-ini">&#xff03;c\nkey&#61;v</code></pre>');
  assert.ok(!out.includes('&#xff03;'), '原始实体串不得留在输出');
  assert.ok(!out.includes('&amp;#'), '不得二次转义');
  assert.ok(out.includes('＃c'), '全角井号应还原');
});

test('tab 与连续空格原样保留（列对齐依赖它们）', () => {
  const out = highlightCodeBlocks('<pre><code class="language-ini">a\t\tb</code></pre>');
  assert.ok(out.includes('\t\t'), '制表符不得被压成空格');
});

test('<br> 在高亮前被视为硬换行', () => {
  const out = highlightCodeBlocks('<pre><code class="language-python">import os<br>print(1)</code></pre>');
  assert.ok(out.includes('import'), '换行前的语句要保留');
  assert.ok(out.includes('\n'), '<br> 应转成换行而不是被吞掉');
});

test('空代码块与纯图片块保持原样', () => {
  assert.equal(highlightCodeBlocks('<pre></pre>'), '<pre></pre>');
  const img = '<pre><img src="x.png"></pre>';
  assert.equal(highlightCodeBlocks(img), img, 'CSDN 塞在 pre 里的截图不该被当代码处理');
});

test('无 code 包裹的 pre 也能上色', () => {
  const out = highlightCodeBlocks('<pre>int main() { return 0; }</pre>');
  assert.ok(spanCount(out) > 0);
});

test('多块代码各自独立处理', () => {
  const out = highlightCodeBlocks(
    '<pre><code class="language-python">import os</code></pre><p>正文</p>' +
      '<pre><code class="language-bash">echo hi</code></pre>',
  );
  assert.ok(out.includes('正文'), '代码块之间的正文不得被吞');
  assert.equal((out.match(/<pre/g) ?? []).length, 2, '两块 pre 都要保留');
  assert.ok(spanCount(out) >= 2, '两块都该上色');
});

test('hljs 不认识的声明语言退回自动识别，不报错', () => {
  const src =
    '<pre><code class="language-vue">&lt;template&gt;&lt;div&gt;hello&lt;/div&gt;&lt;/template&gt;</code></pre>';
  const out = highlightCodeBlocks(src);
  assert.ok(spanCount(out) > 0, 'vue 声明应退回自动识别并上色');
  assert.ok(out.includes('language-vue'), '原声明不得被改写');
});

test('没有 pre 的正文原样返回', () => {
  const html = '<p>hello</p><table><tr><td>1</td></tr></table>';
  assert.equal(highlightCodeBlocks(html), html);
});

test('畸形 span 不会让代码文本丢失', () => {
  const out = highlightCodeBlocks('<pre><code><span class="token string">a\nb</code></pre>');
  assert.ok(out.includes('a'), '未闭合 span 之前的文本要保留');
  assert.ok(out.includes('b'), '未闭合 span 之后的文本要保留');
});
