import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'

import {
  renderBlockPreview,
  renderEditorPreview,
  renderInlineNodes,
  sanitizePreviewUrl,
} from '../src/lib/admin/editor-preview.js'

test('sanitizePreviewUrl allows http, https, and safe relative URLs while blocking unsafe protocols', () => {
  assert.equal(sanitizePreviewUrl('https://snaxlab.blog/post'), 'https://snaxlab.blog/post')
  assert.equal(sanitizePreviewUrl('http://localhost:1234/test'), 'http://localhost:1234/test')
  assert.equal(sanitizePreviewUrl('/uploads/2026/12/a.png'), '/uploads/2026/12/a.png')
  assert.equal(sanitizePreviewUrl('./img.png'), './img.png')
  assert.equal(sanitizePreviewUrl('../img.png'), '../img.png')
  assert.equal(sanitizePreviewUrl('#section-1'), '#section-1')

  // Unsafe schemes, protocol-relative, backslash confusion, and embedded credentials
  assert.equal(sanitizePreviewUrl('javascript:alert(1)'), null)
  assert.equal(sanitizePreviewUrl('JAVASCRIPT:alert(1)'), null)
  assert.equal(sanitizePreviewUrl('java\tscript:alert(1)'), null)
  assert.equal(sanitizePreviewUrl('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(sanitizePreviewUrl('vbscript:msgbox(1)'), null)
  assert.equal(sanitizePreviewUrl('//evil.example.com/x.png'), null)
  assert.equal(sanitizePreviewUrl('/\\evil.com'), null)
  assert.equal(sanitizePreviewUrl('/\\\\evil.com'), null)
  assert.equal(sanitizePreviewUrl('https://example.com/\\evil'), null)
  assert.equal(sanitizePreviewUrl('https:\\\\example.com/path'), null)
  assert.equal(sanitizePreviewUrl('https://user:pass@example.com'), null)
  assert.equal(sanitizePreviewUrl('https://user@example.com'), null)
  assert.equal(sanitizePreviewUrl('https://example.com/path?q=1#hash'), 'https://example.com/path?q=1#hash')
  assert.equal(sanitizePreviewUrl('http://example.com/path'), 'http://example.com/path')
  assert.equal(sanitizePreviewUrl(''), null)
  assert.equal(sanitizePreviewUrl(null), null)
})

test('renderEditorPreview renders all heading levels 1-6, paragraphs, blockquotes, and thematic breaks', () => {
  const mdx = [
    '# H1',
    '## H2',
    '### H3',
    '#### H4',
    '##### H5',
    '###### H6',
    '',
    'A paragraph with **bold**, *italic*, `inline code`, ~~strike~~, and [safe link](https://snaxlab.blog).',
    '',
    '> First quote line',
    '> Second quote line',
    '',
    '---',
  ].join('\n')

  const html = renderToStaticMarkup(renderEditorPreview(mdx))
  for (let level = 1; level <= 6; level += 1) {
    assert.match(html, new RegExp(`<h${level}[^>]*>H${level}</h${level}>`))
  }
  assert.match(html, /<strong[^>]*>bold<\/strong>/)
  assert.match(html, /<em[^>]*>italic<\/em>/)
  assert.match(html, /<code[^>]*>inline code<\/code>/)
  assert.match(html, /<del[^>]*>strike<\/del>/)
  assert.match(html, /<a[^>]*href="https:\/\/snaxlab\.blog"[^>]*rel="noopener noreferrer"[^>]*>safe link<\/a>/)
  assert.match(html, /<blockquote[^>]*>[\s\S]*First quote line[\s\S]*Second quote line[\s\S]*<\/blockquote>/)
  assert.match(html, /<hr\b/)
})

test('renderEditorPreview renders ordered, unordered, nested lists, and continuation lines', () => {
  const mdx = [
    '- Bullet one',
    '  continuation text',
    '  - Nested bullet',
    '- Bullet two',
    '',
    '1. First step',
    '   1. Sub step',
    '2. Second step',
  ].join('\n')

  const html = renderToStaticMarkup(renderEditorPreview(mdx))
  assert.match(html, /<ul[^>]*>[\s\S]*Bullet one continuation text[\s\S]*<ul[^>]*>[\s\S]*Nested bullet[\s\S]*<\/ul>/)
  assert.match(html, /<ol[^>]*>[\s\S]*First step[\s\S]*<ol[^>]*>[\s\S]*Sub step[\s\S]*<\/ol>/)
})

test('renderEditorPreview renders tables and fenced code blocks with language labels', () => {
  const mdx = [
    '| Name | Score |',
    '| :--- | ---: |',
    '| **Ali** | 100 |',
    '',
    '```typescript',
    'const x: string = "<script>alert(1)</script>"',
    '```',
  ].join('\n')

  const html = renderToStaticMarkup(renderEditorPreview(mdx))
  assert.match(html, /<table[^>]*>[\s\S]*<th[^>]*>Name<\/th>[\s\S]*<td[^>]*><strong[^>]*>Ali<\/strong><\/td>/)
  assert.match(html, /typescript/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
})

test('renderEditorPreview blocks unsafe links and image URLs and escapes raw HTML/JSX/ESM/expressions', () => {
  const mdx = [
    'Click [bad](javascript:alert(1)) and ![badimg](data:text/html,<svg/onload=alert(1)>).',
    '',
    '![Blocked](vbscript:evil)',
    '',
    '![Allowed](https://media.snaxlab.blog/uploads/2026/12/ok.png "Cover")',
    '',
    'import Evil from "./evil.js"',
    '',
    '<div onclick="alert(1)"><script>alert(2)</script></div>',
    '',
    '{window.location = "https://evil.test"}',
    '',
    'Literal <img src=x onerror=alert(3)> inside paragraph.',
  ].join('\n')

  const html = renderToStaticMarkup(renderEditorPreview(mdx))

  // Unsafe URLs must not appear in href or src attributes
  assert.doesNotMatch(html, /href="javascript:/)
  assert.doesNotMatch(html, /src="data:/)
  assert.doesNotMatch(html, /src="vbscript:/)
  assert.match(html, /Unsafe image URL blocked: badimg/)
  assert.match(html, /Blocked unsafe image URL: vbscript:evil/)
  assert.match(html, /src="https:\/\/media\.snaxlab\.blog\/uploads\/2026\/12\/ok\.png"/)

  // Raw HTML, JSX, ESM, and expressions must remain inert escaped text inside placeholders/paragraphs
  assert.doesNotMatch(html, /<script>/)
  assert.doesNotMatch(html, /<div[^>]*onclick=/)
  assert.doesNotMatch(html, /<img[^>]*onerror=/i)
  assert.match(html, /&lt;img src=x onerror=alert\(3\)&gt;/)
  assert.match(html, /data-preview-opaque="esm"/)
  assert.match(html, /data-preview-opaque="html"/)
  assert.match(html, /data-preview-opaque="expression"/)
  assert.match(html, /Non-executable preview placeholder/)
})

test('renderEditorPreview handles empty, null, malformed, and unknown block inputs safely', () => {
  for (const emptyInput of ['', '   \n\n', null, undefined, []]) {
    const html = renderToStaticMarkup(renderEditorPreview(emptyInput))
    assert.match(html, /Nothing to preview yet\./)
  }

  // Unclosed code fence shows diagnostic notice and inert raw placeholder
  const unclosed = renderToStaticMarkup(renderEditorPreview('```js\nconst a = 1'))
  assert.match(unclosed, /Unclosed fenced code block/)
  assert.match(unclosed, /data-preview-opaque="raw"/)

  // Unknown block type renders safe placeholder
  const unknownHtml = renderToStaticMarkup(
    renderBlockPreview({ id: 'u1', type: 'custom_future', raw: 'raw text <tag>' }),
  )
  assert.match(unknownHtml, /Unsupported Block/)
  assert.match(unknownHtml, /raw text &lt;tag&gt;/)

  // Inline literal fallback for unmatched brackets/asterisks
  const inlineHtml = renderToStaticMarkup(
    renderInlineNodes('Literal *unmatched and [broken](not a valid url')[0],
  )
  assert.match(inlineHtml, /Literal \*unmatched/)
})

test('editor-preview.js contains no eval, new Function, or dangerouslySetInnerHTML', async () => {
  const src = await readFile(new URL('../src/lib/admin/editor-preview.js', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /\beval\s*\(/)
  assert.doesNotMatch(src, /\bnew\s+Function\b/)
  assert.doesNotMatch(src, /dangerouslySetInnerHTML/)
})

test('renderEditorPreview renders rejected backslash/credential URLs inertly and keeps escaped delimiters literal', () => {
  const mdx = [
    'Links: [bs](/\\evil.com), [cred](https://user:pass@example.com), and [user](https://user@example.com).',
    '',
    'Images: ![bsimg](/\\\\evil.com) and ![credimg](https://user:pass@example.com/a.png).',
    '',
    '![bsblock](/\\evil.com)',
    '',
    'Escaped: \\*literal\\* and \\_also\\_.',
  ].join('\n')

  const html = renderToStaticMarkup(renderEditorPreview(mdx))
  assert.doesNotMatch(html, /<a\b/)
  assert.doesNotMatch(html, /<img\b/)
  assert.match(html, /\bbs\b/)
  assert.match(html, /\bcred\b/)
  assert.match(html, /\buser\b/)
  assert.match(html, /Unsafe image URL blocked: bsimg/)
  assert.match(html, /Unsafe image URL blocked: credimg/)
  assert.match(html, /Blocked unsafe image URL: \/\\evil\.com/)
  assert.match(html, /\*literal\*/)
  assert.match(html, /_also_/)
  assert.doesNotMatch(html, /<em>literal<\/em>/)
})
