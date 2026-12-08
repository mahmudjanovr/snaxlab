import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  MdxParseError,
  inspectMdxBody,
  parseMdxDocument,
  serializeMdxDocument,
  validateMdxBody,
  validateMdxDocument,
  validateMdxMetadata,
} from '../src/lib/mdx/index.js'
import { parseMdx, serializeMdx, validatePostInput } from '../functions/_lib/posts.js'

test('all existing blog posts parse and round-trip cleanly without data loss', () => {
  const blogDir = join(process.cwd(), 'src/content/blog')
  const files = readdirSync(blogDir).filter((f) => f.endsWith('.md') || f.endsWith('.mdx'))
  assert.ok(files.length >= 22, `Expected at least 22 blog posts, found ${files.length}`)

  for (const file of files) {
    const raw = readFileSync(join(blogDir, file), 'utf8')
    const parsed1 = parseMdxDocument(raw)
    assert.equal(parsed1.hasFrontmatter, true, `Expected frontmatter in ${file}`)
    assert.ok(parsed1.frontmatter.title, `Expected title in ${file}`)

    const serialized = serializeMdxDocument({
      frontmatter: parsed1.frontmatter,
      body: parsed1.body,
    })
    const parsed2 = parseMdxDocument(serialized)

    assert.deepEqual(parsed2.frontmatter, parsed1.frontmatter, `Frontmatter drift in ${file}`)
    assert.equal(
      parsed2.body.trim(),
      parsed1.body.replace(/^\n+/, '').trimEnd(),
      `Body drift in ${file}`,
    )
  }
})

test('codec preserves Uzbek Unicode, quotes, unknown fields, tables, JSX, and normalizes CRLF', () => {
  const crlfMdx = [
    '---',
    'title: "Oʻzbekiston va gʻoya: \\"Erkinlik\\""',
    "subtitle: 'O''zingni angla'",
    'date: "2026-12-06"',
    'lang: "uz"',
    'customMeta: "keep-intact"',
    '---',
    '',
    '# Sarlavha',
    '',
    '| Ustun 1 | Ustun 2 |',
    '| --- | --- |',
    '| Qiymat | Natija |',
    '',
    '> Iqtibos matni',
    '',
    '<figure style={{ margin: "1rem auto" }}><img src="https://media.snaxlab.blog/uploads/2026/12/a.webp" alt="Rasm" /></figure>',
    '',
    '```js',
    '---',
    '# not a heading',
    '![not an image](https://example.com/fake.png)',
    '```',
  ].join('\r\n')

  const parsed = parseMdxDocument(crlfMdx)
  assert.equal(parsed.frontmatter.title, 'Oʻzbekiston va gʻoya: "Erkinlik"')
  assert.equal(parsed.frontmatter.subtitle, "O'zingni angla")
  assert.equal(parsed.frontmatter.customMeta, 'keep-intact')
  assert.ok(!parsed.body.includes('\r\n'))
  assert.ok(parsed.body.includes('| Ustun 1 | Ustun 2 |'))
  assert.ok(parsed.body.includes('<figure style={{ margin: "1rem auto" }}>'))

  const exported = serializeMdxDocument(parsed)
  const reparsed = parseMdxDocument(exported)
  assert.deepEqual(reparsed.frontmatter, parsed.frontmatter)
  assert.equal(reparsed.body.trim(), parsed.body.trim())
})

test('codec rejects unclosed frontmatter and nested YAML mappings with MdxParseError', () => {
  assert.throws(
    () => parseMdxDocument('---\ntitle: "Unclosed"\n\nBody without closing delimiter'),
    (err) => err instanceof MdxParseError && err.code === 'UNCLOSED_FRONTMATTER',
  )

  assert.throws(
    () => parseMdxDocument('---\ntitle: "Nested"\nmeta:\n  a: 1\n---\n\nBody'),
    (err) => err instanceof MdxParseError && err.code === 'INVALID_FRONTMATTER',
  )
})

test('structured validator collects field-level errors and handles JSX without false positives', () => {
  const invalid = validateMdxMetadata(
    {
      title: '',
      slug: 'Bad Slug!',
      lang: 'fr',
      date: 'not-a-date',
      body: '',
    },
    { isNew: true },
  )
  assert.equal(invalid.ok, false)
  const fields = invalid.errors.map((e) => e.field)
  assert.ok(fields.includes('title'))
  assert.ok(fields.includes('slug'))
  assert.ok(fields.includes('lang'))
  assert.ok(fields.includes('date'))
  assert.ok(fields.includes('body'))

  const validJsx = validateMdxDocument(
    '---\ntitle: "JSX Safe"\ndescription: ""\ndate: "2026-12-06"\nlang: "uz"\n---\n\n<div style={{\n  color: "red"\n}}>\n  Matn\n</div>\n',
  )
  assert.equal(validJsx.ok, true)
  assert.equal(validJsx.errors.length, 0)

  const unclosedFence = validateMdxBody('```js\nconst x = 1\n')
  assert.equal(unclosedFence.ok, true)
  assert.equal(unclosedFence.diagnostics.length, 1)
  assert.equal(unclosedFence.diagnostics[0].code, 'UNCLOSED_CODE_FENCE')
})

test('inspectMdxBody extracts headings, images, links, tables, codeBlocks, jsxBlocks and ignores code fences', () => {
  const body = [
    '# Main Title',
    '',
    'Text with [a link](https://snaxlab.blog) and ![md img](https://media.snaxlab.blog/a.png).',
    '',
    '<Callout variant="tip">Tip</Callout>',
    '<img src="https://media.snaxlab.blog/b.webp" alt="Inline HTML" />',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '| 3 | 4 |',
    '',
    '```markdown',
    '# Fake heading inside code',
    '![fake](https://example.com/fake.png)',
    '[fake link](https://example.com)',
    '```',
  ].join('\n')

  const info = inspectMdxBody(body)
  assert.deepEqual(
    info.headings.map((h) => h.text),
    ['Main Title'],
  )
  assert.equal(info.images.length, 2)
  assert.equal(info.images[0].source, 'markdown')
  assert.equal(info.images[1].source, 'jsx')
  assert.deepEqual(info.links, [{ text: 'a link', href: 'https://snaxlab.blog' }])
  assert.equal(info.codeBlocks.length, 1)
  assert.equal(info.codeBlocks[0].lang, 'markdown')
  assert.equal(info.tables.length, 1)
  assert.equal(info.tables[0].rowCount, 2)
  assert.ok(info.jsxBlocks.some((j) => j.tag === 'Callout'))
  assert.ok(info.wordCount > 0)
  assert.ok(info.readingMinutes >= 1)
})

test('functions/_lib/posts.js preserves exact API compatibility after refactoring to src/lib/mdx', () => {
  const parsed = parseMdx('---\ntitle: "Compat"\ndate: "2026-12-06"\nlang: "uz"\n---\n\nHello\n')
  assert.equal(parsed.frontmatter.title, 'Compat')
  assert.equal(serializeMdx(parsed.frontmatter, 'Hello').includes('title: "Compat"'), true)

  assert.throws(
    () => validatePostInput({ title: 'Ok', slug: 'BAD SLUG!', body: 'Hi' }, { isNew: true }),
    (err) => err.status === 400 && err.code === 'INVALID_SLUG',
  )
})

test('validateMdxMetadata enforces strict UTC calendar dates including leap days', () => {
  for (const validDate of ['2026-12-06', '2024-02-29', '2000-02-29']) {
    const res = validateMdxMetadata({
      title: 'Valid Date',
      date: validDate,
      body: 'Content',
    })
    assert.equal(res.ok, true, `Expected ${validDate} to be valid`)
  }

  for (const invalidDate of ['2026-02-30', '2026-04-31', '2025-02-29', '2100-02-29', '2026-13-01']) {
    const res = validateMdxMetadata({
      title: 'Invalid Date',
      date: invalidDate,
      body: 'Content',
    })
    assert.equal(res.ok, false, `Expected ${invalidDate} to be rejected`)
    assert.ok(res.errors.some((e) => e.field === 'date' && e.code === 'INVALID_FRONTMATTER'))
  }
})

test('nested 4-backtick and 4-tilde code fences do not close on shorter inner fences', () => {
  const nestedBacktick = [
    '# Outside Heading',
    '',
    '````markdown',
    '# Inner Heading',
    '![Inner Image](https://example.com/inner.png)',
    '```js',
    'const a = 1',
    '```',
    '````',
    '',
    'After fence paragraph.',
  ].join('\n')

  const validCheck = validateMdxBody(nestedBacktick)
  assert.equal(validCheck.ok, true)
  assert.equal(validCheck.diagnostics.length, 0)

  const inspected = inspectMdxBody(nestedBacktick)
  assert.deepEqual(
    inspected.headings.map((h) => h.text),
    ['Outside Heading'],
  )
  assert.equal(inspected.images.length, 0)
  assert.equal(inspected.codeBlocks.length, 1)
  assert.equal(inspected.codeBlocks[0].lang, 'markdown')
  assert.ok(inspected.codeBlocks[0].content.includes('```js'))

  // Equivalent tilde fence
  const nestedTilde = [
    '~~~~md',
    '# Inner Tilde Heading',
    '~~~',
    'inside',
    '~~~',
    '~~~~',
  ].join('\n')
  assert.equal(validateMdxBody(nestedTilde).diagnostics.length, 0)
  const tildeInspected = inspectMdxBody(nestedTilde)
  assert.equal(tildeInspected.headings.length, 0)
  assert.equal(tildeInspected.codeBlocks.length, 1)

  // Shorter closing fence or closing fence with info string stays unclosed
  assert.equal(
    validateMdxBody('````js\n```js\n```').diagnostics[0]?.code,
    'UNCLOSED_CODE_FENCE',
  )
  assert.equal(
    validateMdxBody('````js\ncode\n```` extra').diagnostics[0]?.code,
    'UNCLOSED_CODE_FENCE',
  )
})
