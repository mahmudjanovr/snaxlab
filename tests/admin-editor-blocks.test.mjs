import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import {
  EditorBlockError,
  insertEditorBlock,
  moveEditorBlock,
  parseEditorBlocks,
  removeEditorBlock,
  serializeEditorBlocks,
  updateEditorBlock,
} from '../src/lib/admin/editor-blocks.js'

test('parseEditorBlocks and serializeEditorBlocks round-trip empty and whitespace-only content exactly', () => {
  for (const sample of ['', '   ', '\n\n', '\r\n\r\n  \r\n']) {
    const parsed = parseEditorBlocks(sample)
    assert.equal(parsed.blocks.length, 0)
    assert.equal(serializeEditorBlocks(parsed), sample)
  }
})

test('all existing blog MDX files in src/content/blog round-trip byte-for-byte without content drift', async () => {
  const blogDir = new URL('../src/content/blog/', import.meta.url)
  const entries = (await readdir(blogDir)).filter((name) => /\.(md|mdx)$/i.test(name)).sort()
  assert.ok(entries.length >= 21)

  for (const name of entries) {
    const raw = await readFile(new URL(name, blogDir), 'utf8')
    const parsed = parseEditorBlocks(raw)
    assert.equal(parsed.hasFrontmatter, true, `${name} should detect frontmatter`)
    assert.equal(
      serializeEditorBlocks(parsed),
      raw,
      `${name} failed exact lossless round-trip`,
    )
  }
})

test('preserves LF, CRLF, leading/trailing whitespace, unusual blank-line spacing, and Uzbek Unicode', () => {
  const crlfDoc =
    '---\r\ntitle: "Oʻzbekiston va gʻoya"\r\n---\r\n\r\n  \r\n## Sarlavha\r\n\r\n\r\nMatn qismi.\r\n\r\n'
  const parsedCrlf = parseEditorBlocks(crlfDoc)
  assert.equal(parsedCrlf.newline, '\r\n')
  assert.equal(parsedCrlf.blocks.length, 2)
  assert.equal(parsedCrlf.blocks[0].type, 'heading')
  assert.equal(parsedCrlf.blocks[1].type, 'paragraph')
  assert.equal(serializeEditorBlocks(parsedCrlf), crlfDoc)

  const lfDoc = '\n\n# Birinchi\n\n\n\nIkkinchi matn\n   \n'
  const parsedLf = parseEditorBlocks(lfDoc)
  assert.equal(parsedLf.newline, '\n')
  assert.equal(serializeEditorBlocks(parsedLf), lfDoc)
})

test('parses headings, paragraphs, blockquotes, nested lists, tables, images, thematic breaks, and fenced code blocks', () => {
  const doc = [
    '# Title',
    '',
    '> Quote line 1',
    '> Quote line 2',
    '',
    '- Item 1',
    '  - Nested 1a',
    '  continuation line',
    '- Item 2',
    '',
    '1. First',
    '2. Second',
    '',
    '| Name | Role |',
    '| :--- | ---: |',
    '| Ali | Dev |',
    '',
    '![Alt text](https://media.snaxlab.blog/uploads/2026/12/a.png "Title")',
    '',
    '---',
    '',
    '````markdown',
    '```js',
    'const x = 1',
    '```',
    '````',
  ].join('\n')

  const parsed = parseEditorBlocks(doc)
  assert.deepEqual(
    parsed.blocks.map((b) => b.type),
    [
      'heading',
      'blockquote',
      'list',
      'list',
      'table',
      'image',
      'thematicBreak',
      'code',
    ],
  )

  assert.equal(parsed.blocks[0].level, 1)
  assert.equal(parsed.blocks[0].text, 'Title')
  assert.equal(parsed.blocks[2].ordered, false)
  assert.equal(parsed.blocks[2].items.length, 4)
  assert.equal(parsed.blocks[3].ordered, true)
  assert.deepEqual(parsed.blocks[4].headers, ['Name', 'Role'])
  assert.deepEqual(parsed.blocks[4].alignments, ['left', 'right'])
  assert.equal(parsed.blocks[5].src, 'https://media.snaxlab.blog/uploads/2026/12/a.png')
  assert.equal(parsed.blocks[7].fenceChar, '`')
  assert.equal(parsed.blocks[7].fenceLength, 4)
  assert.equal(parsed.blocks[7].lang, 'markdown')
  assert.equal(serializeEditorBlocks(parsed), doc)
})

test('parses parachutes.mdx nested JSX/HTML with quoted strings and brace expressions without splitting', async () => {
  const raw = await readFile(new URL('../src/content/blog/parachutes.mdx', import.meta.url), 'utf8')
  const parsed = parseEditorBlocks(raw)

  assert.equal(parsed.diagnostics.length, 0)
  assert.equal(parsed.blocks[0].type, 'html')
  assert.equal(parsed.blocks[0].tagName, 'figure')
  assert.equal(parsed.blocks[0].opaque, true)

  const divBlocks = parsed.blocks.filter((b) => b.tagName === 'div')
  assert.ok(divBlocks.length >= 2)
  assert.ok(divBlocks.every((b) => b.opaque === true))
  assert.equal(serializeEditorBlocks(parsed), raw)
})

test('handles JSX attributes with quotes/braces, MDX expressions, and ESM imports/exports', () => {
  const doc = [
    "import Callout from '../../components/Callout.astro'",
    '',
    'export const meta = { version: 2 }',
    '',
    '<Callout title="A > B" style={{ color: "gold", count: { n: 1 } }}>',
    '  Inside callout',
    '</Callout>',
    '',
    '{/* MDX comment with } and { */}',
  ].join('\n')

  const parsed = parseEditorBlocks(doc)
  assert.deepEqual(
    parsed.blocks.map((b) => b.type),
    ['esm', 'esm', 'jsx', 'expression'],
  )
  assert.equal(parsed.blocks[2].tagName, 'Callout')
  assert.equal(parsed.diagnostics.length, 0)
  assert.equal(serializeEditorBlocks(parsed), doc)
})

test('unclosed fences, unclosed JSX tags, and unclosed expressions fall back safely to opaque raw blocks with diagnostics', () => {
  const unclosedFence = '# Heading\n\n```js\nconst a = 1\n'
  const parsedFence = parseEditorBlocks(unclosedFence)
  assert.equal(parsedFence.blocks.length, 2)
  assert.equal(parsedFence.blocks[1].type, 'raw')
  assert.ok(parsedFence.diagnostics.some((d) => d.code === 'UNCLOSED_CODE_FENCE'))
  assert.equal(serializeEditorBlocks(parsedFence), unclosedFence)
  assert.throws(() => moveEditorBlock(parsedFence, 0, 1), EditorBlockError)

  const unclosedJsx = '<div className="open">\n  <p>Missing close\n'
  const parsedJsx = parseEditorBlocks(unclosedJsx)
  assert.equal(parsedJsx.blocks.length, 1)
  assert.equal(parsedJsx.blocks[0].type, 'raw')
  assert.ok(parsedJsx.diagnostics.some((d) => d.code === 'UNCLOSED_JSX'))
  assert.equal(serializeEditorBlocks(parsedJsx), unclosedJsx)
})

test('updateEditorBlock updates only the target block while preserving untouched source regions and immutability', () => {
  const original = '---\ntitle: "Test"\n---\n\n# Old Heading\n\n\nUntouched   paragraph.\n\n<div data-x="1">Keep</div>\n'
  const parsed = parseEditorBlocks(original)
  const snapshot = JSON.stringify(parsed)

  const updated = updateEditorBlock(parsed, parsed.blocks[0].id, { level: 2, text: 'New Heading' })
  // Original parsed object was not mutated
  assert.equal(JSON.stringify(parsed), snapshot)

  const out = serializeEditorBlocks(updated)
  assert.equal(
    out,
    '---\ntitle: "Test"\n---\n\n## New Heading\n\n\nUntouched   paragraph.\n\n<div data-x="1">Keep</div>\n',
  )

  // Editing an opaque block is rejected
  assert.throws(
    () => updateEditorBlock(parsed, parsed.blocks[2].id, { text: 'nope' }),
    (err) => err instanceof EditorBlockError && err.code === 'OPAQUE_BLOCK_EDIT',
  )
})

test('moveEditorBlock, insertEditorBlock, and removeEditorBlock preserve separators, IDs, and reject invalid inputs', () => {
  const doc = '# One\n\n<Callout>Opaque</Callout>\n\nParagraph three\n'
  const parsed = parseEditorBlocks(doc)
  const origIds = parsed.blocks.map((b) => b.id)

  const moved = moveEditorBlock(parsed, 0, 2)
  assert.deepEqual(
    moved.blocks.map((b) => b.id),
    [origIds[1], origIds[2], origIds[0]],
  )
  assert.equal(
    serializeEditorBlocks(moved),
    '<Callout>Opaque</Callout>\n\nParagraph three\n\n# One\n',
  )

  const inserted = insertEditorBlock(parsed, 1, { type: 'thematicBreak' })
  assert.equal(inserted.blocks.length, 4)
  assert.equal(
    serializeEditorBlocks(inserted),
    '# One\n\n---\n\n<Callout>Opaque</Callout>\n\nParagraph three\n',
  )

  const removed = removeEditorBlock(inserted, inserted.blocks[1].id)
  assert.equal(removed.blocks.length, 3)
  assert.equal(serializeEditorBlocks(removed), doc)

  // Invalid index & unknown ID checks
  assert.throws(() => moveEditorBlock(parsed, -1, 0), EditorBlockError)
  assert.throws(() => moveEditorBlock(parsed, 0, 99), EditorBlockError)
  assert.throws(() => insertEditorBlock(parsed, 99, { type: 'thematicBreak' }), EditorBlockError)
  assert.throws(() => removeEditorBlock(parsed, 'nonexistent'), EditorBlockError)
  assert.throws(() => updateEditorBlock(parsed, 'nonexistent', { text: 'x' }), EditorBlockError)
})

test('updateEditorBlock preserves indented list continuation lines and nested markers for ordered and unordered lists', () => {
  const doc = [
    '- First item',
    '  indented continuation',
    '  - Nested bullet',
    '',
    '1. Step one',
    '   step one continuation',
    '   1. Nested step',
    '2. Step two',
  ].join('\n')

  const parsed = parseEditorBlocks(doc)
  assert.equal(parsed.blocks.length, 2)

  const updatedUnordered = updateEditorBlock(parsed, parsed.blocks[0].id, {
    items: [...parsed.blocks[0].items, 'Second item'],
  })
  assert.equal(
    updatedUnordered.blocks[0].raw,
    '- First item\n  indented continuation\n  - Nested bullet\n- Second item',
  )

  const updatedOrdered = updateEditorBlock(updatedUnordered, updatedUnordered.blocks[1].id, {
    items: [...updatedUnordered.blocks[1].items, 'Step three'],
  })
  assert.equal(
    updatedOrdered.blocks[1].raw,
    '1. Step one\n   step one continuation\n   1. Nested step\n2. Step two\n3. Step three',
  )
})

test('insertEditorBlock guarantees unique IDs even when blocks are removed and inserted in the same millisecond', () => {
  const originalNow = Date.now
  Date.now = () => 1765000000000
  try {
    let doc = parseEditorBlocks('# Initial')
    doc = insertEditorBlock(doc, 1, { type: 'paragraph', text: 'A' })
    doc = insertEditorBlock(doc, 2, { type: 'paragraph', text: 'B' })
    const secondId = doc.blocks[1].id
    doc = removeEditorBlock(doc, secondId)
    // Re-inserting with same blocks.length + 1 and same Date.now() must not collide with remaining block IDs
    doc = insertEditorBlock(doc, 1, { type: 'paragraph', text: 'C' })

    const ids = doc.blocks.map((b) => b.id)
    assert.equal(new Set(ids).size, ids.length)
  } finally {
    Date.now = originalNow
  }
})

test('parses Setext headings (=== and ---) with exact round-trip preservation', () => {
  const doc = 'Main Title\n==========\n\nSubheading\n----------\n\n---\n'
  const parsed = parseEditorBlocks(doc)

  assert.deepEqual(
    parsed.blocks.map((b) => ({ type: b.type, level: b.level, text: b.text })),
    [
      { type: 'heading', level: 1, text: 'Main Title' },
      { type: 'heading', level: 2, text: 'Subheading' },
      { type: 'thematicBreak', level: undefined, text: undefined },
    ],
  )
  assert.equal(serializeEditorBlocks(parsed), doc)

  const edited = updateEditorBlock(parsed, parsed.blocks[1].id, { text: 'Updated Subheading' })
  assert.equal(serializeEditorBlocks(edited), 'Main Title\n==========\n\n## Updated Subheading\n\n---\n')
})
