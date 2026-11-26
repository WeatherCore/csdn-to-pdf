/**
 * code-block 行切分回归测试：npm test
 *
 * 这个模块做的是「把 pre 的 HTML 拆成逐逻辑行的 span」——一次纯文本重排。
 * 重排的风险集中在三处，也正是这里的断言重点：
 *   1. 实体二次转义（CSDN 正文的 ＃ / ＝ 全写成 &#xff03; / &#61;）
 *   2. 跨行的 Prism token 没有按行闭合，高亮颜色串到后面的行
 *   3. 文本丢失（换行、tab、空行、字面量尖括号）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCodeBlockLines } from '../src/code-block';

/** 取回渲染后的纯文本（按 .cl 分行，模拟浏览器 textContent 语义） */
function visualLines(html: string): string[] {
  const out: string[] = [];
  const MARK = '<span class="cl">';
  let idx = 0;
  while (true) {
    const start = html.indexOf(MARK, idx);
    if (start < 0) break;
    // 从该行容器起做 span 深度扫描，找出配平的收口位置
    let depth = 0;
    let end = -1;
    const tagRe = /<span\b[^>]*>|<\/span>/g;
    tagRe.lastIndex = start;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(html)) !== null) {
      if (m[0] === '</span>') {
        depth--;
        if (depth === 0) {
          end = m.index;
          break;
        }
      } else {
        depth++;
      }
    }
    if (end < 0) break;
    const inner = html.slice(start + MARK.length, end);
    out.push(
      inner
        .replace(/<[^>]*>/g, '')
        .replace(/&#39;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&'),
    );
    idx = end;
  }
  return out;
}

test('按换行切成逻辑行，空行保留', () => {
  const out = splitCodeBlockLines('<pre><code>a\n\nb</code></pre>');
  assert.deepEqual(visualLines(out), ['a', '', 'b']);
});

test('实体解码后再统一转义：不得出现字面量 &#xff03;', () => {
  const out = splitCodeBlockLines('<pre><code>&#xff03;set x&#61;1</code></pre>');
  assert.deepEqual(visualLines(out), ['＃set x=1']);
  assert.ok(!out.includes('&amp;#'), '不得二次转义');
  assert.ok(!out.includes('&#xff03;'), '原始实体串不得留在输出里');
});

test('字面量尖括号被正确转义（不会变成标签）', () => {
  const out = splitCodeBlockLines('<pre><code>&lt;div&gt;</code></pre>');
  assert.deepEqual(visualLines(out), ['<div>']);
  assert.ok(out.includes('&lt;div&gt;'));
});

test('Prism token span 保留 class，且跨行时按行闭合重开', () => {
  const src =
    '<pre><code class="language-java">' +
    '<span class="token keyword">public</span> class A {\n' +
    '  <span class="token keyword">int</span> x = <span class="token number">1</span>;\n' +
    '}</code></pre>';
  const out = splitCodeBlockLines(src);
  assert.ok(out.includes('class="language-java"'), 'code class 必须保留');
  assert.equal((out.match(/token keyword/g) || []).length, 2);
  assert.equal((out.match(/token number/g) || []).length, 1);
  assert.deepEqual(visualLines(out), ['public class A {', '  int x = 1;', '}']);
  // 标签必须配平
  const open = (out.match(/<span\b/g) || []).length;
  const close = (out.match(/<\/span>/g) || []).length;
  assert.equal(open, close, 'span 开闭必须数量一致');
});

test('一个 token span 横跨多行时，每行独立闭合（颜色不串行）', () => {
  const src = '<pre><code><span class="token comment">line1\nline2</span></code></pre>';
  const out = splitCodeBlockLines(src);
  // 每行容器各自完整：一个 .cl 内必须自带 token span 的开与闭
  const chunks = out.split('<span class="cl">').slice(1);
  assert.equal(chunks.length, 2);
  for (const c of chunks) {
    assert.ok(c.includes('class="token comment"'), '每行都要重开 token span');
    assert.ok(c.includes('</span></span>'), 'token span 与行容器都要闭合在本行内');
  }
  assert.deepEqual(visualLines(out), ['line1', 'line2']);
});

test('<br> 在 pre 内视为硬换行', () => {
  const out = splitCodeBlockLines('<pre><code>a<br>b<br/>c</code></pre>');
  assert.deepEqual(visualLines(out), ['a', 'b', 'c']);
});

test('void 元素原样保留（img 不压栈、不吞后续文本）', () => {
  const out = splitCodeBlockLines('<pre><img src="x.png" alt="">tail</pre>');
  assert.ok(out.includes('<img src="x.png" alt="">'));
  assert.deepEqual(visualLines(out), ['tail']);
});

test('无 code 包裹的 pre 也能工作', () => {
  const out = splitCodeBlockLines('<pre class="has">x\ny</pre>');
  assert.ok(out.includes('<pre class="has">'));
  assert.deepEqual(visualLines(out), ['x', 'y']);
});

test('CRLF 与裸 CR 也当换行处理（CSDN 编辑器混用）', () => {
  assert.deepEqual(visualLines(splitCodeBlockLines('<pre><code>a\r\nb\rc\nd</code></pre>')), [
    'a',
    'b',
    'c',
    'd',
  ]);
  const out = splitCodeBlockLines('<pre><code>a\r\nb</code></pre>');
  assert.ok(!out.includes('\r'), '输出不得残留裸 CR');
});

test('末尾换行不多切一条空行', () => {
  const out = splitCodeBlockLines('<pre><code>a\nb\n</code></pre>');
  assert.deepEqual(visualLines(out), ['a', 'b']);
});

test('tab 与连续空格原样保留（列对齐依赖它们）', () => {
  const out = splitCodeBlockLines('<pre><code>k\t\t＃c</code></pre>');
  assert.ok(visualLines(out)[0].includes('\t\t'), '制表符不得被压成空格');
});

test('没有 pre 的正文原样返回', () => {
  const html = '<p>hello</p><table><tr><td>1</td></tr></table>';
  assert.equal(splitCodeBlockLines(html), html);
});

test('多个 pre 各自独立处理', () => {
  const out = splitCodeBlockLines('<pre><code>a\nb</code></pre><p>x</p><pre><code>c\nd</code></pre>');
  assert.deepEqual(visualLines(out), ['a', 'b', 'c', 'd']);
});

test('畸形不闭合标签不会让后续行丢失内容', () => {
  const out = splitCodeBlockLines('<pre><code><span class="token string">a\nb</code></pre>');
  assert.deepEqual(visualLines(out), ['a', 'b']);
});

test('HTML 注释被丢弃，不留残渣', () => {
  const out = splitCodeBlockLines('<pre><code>a<!-- cut -->b</code></pre>');
  assert.deepEqual(visualLines(out), ['ab']);
  assert.ok(!out.includes('cut'));
});

test('畸形码点实体回退为 U+FFFD，不抛异常', () => {
  const out = splitCodeBlockLines('<pre><code>&#x110000;z</code></pre>');
  assert.deepEqual(visualLines(out), ['\ufffdz']);
});

test('code 容器只输出一次（每行不再重复 code 标签）', () => {
  const out = splitCodeBlockLines('<pre><code class="language-js">a\nb\nc</code></pre>');
  assert.equal((out.match(/<code\b/g) || []).length, 1, 'code 应只出现一次');
  assert.equal((out.match(/<\/code>/g) || []).length, 1);
});
