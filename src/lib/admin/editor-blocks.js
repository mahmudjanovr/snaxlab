import { isClosingFence, parseCodeFenceLine } from '../mdx/validate.js'

export class EditorBlockError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'EditorBlockError'
    this.code = code
  }
}

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const STRUCTURED_TYPES = new Set([
  'heading',
  'paragraph',
  'blockquote',
  'list',
  'table',
  'code',
  'image',
  'thematicBreak',
])

function detectNewline(text) {
  return String(text ?? '').includes('\r\n') ? '\r\n' : '\n'
}

function splitLinesWithOffsets(text) {
  const lines = []
  let index = 0
  let lineIndex = 0

  while (index < text.length) {
    const lfIdx = text.indexOf('\n', index)
    if (lfIdx === -1) {
      lines.push({
        index: lineIndex,
        text: text.slice(index),
        lineEnding: '',
        start: index,
        end: text.length,
        rawEnd: text.length,
      })
      break
    }

    const hasCr = lfIdx > index && text[lfIdx - 1] === '\r'
    const end = hasCr ? lfIdx - 1 : lfIdx
    const lineEnding = hasCr ? '\r\n' : '\n'
    const rawEnd = lfIdx + 1

    lines.push({
      index: lineIndex,
      text: text.slice(index, end),
      lineEnding,
      start: index,
      end,
      rawEnd,
    })

    index = rawEnd
    lineIndex += 1
  }

  return lines
}

function splitFrontmatterPreservingRaw(source) {
  if (!source.startsWith('---\n') && !source.startsWith('---\r\n')) {
    return { hasFrontmatter: false, frontmatterRaw: '', bodyRaw: source }
  }

  const lines = splitLinesWithOffsets(source)
  let inSingle = false
  let inDouble = false
  let blockScalarActive = false

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].text

    if (blockScalarActive) {
      if (line.trim() === '' || /^\s+/.test(line)) {
        continue
      }
      blockScalarActive = false
    }

    if (!inSingle && !inDouble && line.trim() === '---') {
      const splitOffset = lines[i].rawEnd
      return {
        hasFrontmatter: true,
        frontmatterRaw: source.slice(0, splitOffset),
        bodyRaw: source.slice(splitOffset),
      }
    }

    for (let j = 0; j < line.length; j += 1) {
      const ch = line[j]
      if (ch === '\\' && inDouble) {
        j += 1
        continue
      }
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle
      } else if (ch === '"' && !inSingle) {
        inDouble = !inDouble
      }
    }

    if (!inSingle && !inDouble && /^[A-Za-z0-9_-]+\s*:\s*[|>][+-]?\s*$/.test(line)) {
      blockScalarActive = true
    }
  }

  return {
    hasFrontmatter: false,
    frontmatterRaw: '',
    bodyRaw: source,
    frontmatterDiagnostic: 'Frontmatter block starts with "---" without a closing "---" delimiter.',
  }
}

function scanBalancedJsxOrHtml(bodyRaw, startOffset) {
  let pos = startOffset
  const len = bodyRaw.length

  while (pos < len && (bodyRaw[pos] === ' ' || bodyRaw[pos] === '\t')) {
    pos += 1
  }

  if (bodyRaw[pos] !== '<') return null

  // HTML comment <!-- ... -->
  if (bodyRaw.startsWith('<!--', pos)) {
    const closeIdx = bodyRaw.indexOf('-->', pos + 4)
    if (closeIdx === -1) {
      return { ok: false, end: len, tagName: '!--', diagnostic: 'Unclosed HTML comment.' }
    }
    return { ok: true, end: closeIdx + 3, tagName: '!--', isHtml: true }
  }

  let depth = 0
  let rootTag = null
  let isHtml = false

  const skipQuotedOrBrace = (idx) => {
    const ch = bodyRaw[idx]
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      let p = idx + 1
      while (p < len) {
        if (bodyRaw[p] === '\\') {
          p += 2
          continue
        }
        if (bodyRaw[p] === quote) return p + 1
        p += 1
      }
      return -1
    }
    if (ch === '{') {
      let braceDepth = 1
      let p = idx + 1
      while (p < len && braceDepth > 0) {
        const c = bodyRaw[p]
        if (c === '"' || c === "'" || c === '`') {
          p = skipQuotedOrBrace(p)
          if (p === -1) return -1
          continue
        }
        if (c === '/' && bodyRaw[p + 1] === '*') {
          const endComment = bodyRaw.indexOf('*/', p + 2)
          if (endComment === -1) return -1
          p = endComment + 2
          continue
        }
        if (c === '{') braceDepth += 1
        else if (c === '}') braceDepth -= 1
        p += 1
      }
      return braceDepth === 0 ? p : -1
    }
    return idx + 1
  }

  while (pos < len) {
    if (bodyRaw[pos] !== '<') {
      if (bodyRaw[pos] === '{') {
        const nextPos = skipQuotedOrBrace(pos)
        if (nextPos === -1) {
          return {
            ok: false,
            end: len,
            tagName: rootTag || 'jsx',
            diagnostic: 'Unclosed JSX expression inside element.',
          }
        }
        pos = nextPos
        continue
      }
      pos += 1
      continue
    }

    if (bodyRaw.startsWith('<!--', pos)) {
      const closeComment = bodyRaw.indexOf('-->', pos + 4)
      if (closeComment === -1) {
        return {
          ok: false,
          end: len,
          tagName: rootTag || '!--',
          diagnostic: 'Unclosed HTML comment inside element.',
        }
      }
      pos = closeComment + 3
      continue
    }

    const isClosing = bodyRaw[pos + 1] === '/'
    let nameStart = isClosing ? pos + 2 : pos + 1
    let nameEnd = nameStart
    while (nameEnd < len && /[A-Za-z0-9_.:-]/.test(bodyRaw[nameEnd])) {
      nameEnd += 1
    }

    const tagName = bodyRaw.slice(nameStart, nameEnd)
    const isFragment = tagName === '' && (bodyRaw[nameStart] === '>' || isClosing)

    if (!tagName && !isFragment) {
      pos += 1
      continue
    }

    const effectiveName = isFragment ? 'Fragment' : tagName
    if (!rootTag) {
      rootTag = effectiveName
      isHtml = !isFragment && /^[a-z][a-z0-9-]*$/.test(effectiveName)
    }

    // Scan until '>' of this tag, respecting strings and { ... }
    let tagCursor = nameEnd
    let selfClosing = false
    while (tagCursor < len) {
      const c = bodyRaw[tagCursor]
      if (c === '"' || c === "'" || c === '`' || c === '{') {
        const nextCursor = skipQuotedOrBrace(tagCursor)
        if (nextCursor === -1) {
          return {
            ok: false,
            end: len,
            tagName: rootTag,
            diagnostic: `Unclosed attribute or expression in <${effectiveName}>.`,
          }
        }
        tagCursor = nextCursor
        continue
      }
      if (c === '/' && bodyRaw[tagCursor + 1] === '>') {
        selfClosing = true
        tagCursor += 2
        break
      }
      if (c === '>') {
        tagCursor += 1
        break
      }
      tagCursor += 1
    }

    if (tagCursor > len || (bodyRaw[tagCursor - 1] !== '>' && !selfClosing)) {
      return {
        ok: false,
        end: len,
        tagName: rootTag,
        diagnostic: `Unclosed <${effectiveName}> tag.`,
      }
    }

    if (isClosing) {
      depth -= 1
      if (depth <= 0) {
        return { ok: true, end: tagCursor, tagName: rootTag, isHtml }
      }
    } else if (!selfClosing && !VOID_HTML_TAGS.has(effectiveName.toLowerCase())) {
      depth += 1
    } else if (depth === 0) {
      return { ok: true, end: tagCursor, tagName: rootTag, isHtml }
    }

    pos = tagCursor
  }

  return {
    ok: false,
    end: len,
    tagName: rootTag || 'jsx',
    diagnostic: `Unclosed <${rootTag || 'jsx'}> element.`,
  }
}

function scanBalancedExpression(bodyRaw, startOffset) {
  const len = bodyRaw.length
  let pos = startOffset
  while (pos < len && (bodyRaw[pos] === ' ' || bodyRaw[pos] === '\t')) {
    pos += 1
  }
  if (bodyRaw[pos] !== '{') return null

  let depth = 0
  while (pos < len) {
    const ch = bodyRaw[pos]
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      pos += 1
      while (pos < len) {
        if (bodyRaw[pos] === '\\') {
          pos += 2
          continue
        }
        if (bodyRaw[pos] === quote) {
          pos += 1
          break
        }
        pos += 1
      }
      continue
    }
    if (ch === '/' && bodyRaw[pos + 1] === '*') {
      const endComment = bodyRaw.indexOf('*/', pos + 2)
      if (endComment === -1) {
        return { ok: false, end: len, diagnostic: 'Unclosed block comment in MDX expression.' }
      }
      pos = endComment + 2
      continue
    }
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        return { ok: true, end: pos + 1 }
      }
    }
    pos += 1
  }

  return { ok: false, end: len, diagnostic: 'Unclosed MDX expression.' }
}

function isThematicBreakLine(line) {
  return /^[ \t]{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/.test(line)
}

function matchAtxHeading(line) {
  const match = line.match(/^[ \t]{0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/)
  if (!match) return null
  return {
    level: match[1].length,
    text: (match[2] || '').trim(),
  }
}

function matchSetextHeading(lines, idx) {
  if (idx + 1 >= lines.length) return null
  const first = lines[idx].text
  if (!first.trim()) return null
  // Only treat plain text lines (not other block starters) as Setext heading text
  if (
    parseCodeFenceLine(first) ||
    /^[ \t]*(import|export)\s+/.test(first) ||
    /^[ \t]*<[A-Za-z>/!]/.test(first) ||
    /^[ \t]*\{/.test(first) ||
    isThematicBreakLine(first) ||
    matchAtxHeading(first) ||
    /^[ \t]{0,3}>/.test(first) ||
    matchListStart(first) ||
    isTableStart(lines, idx)
  ) {
    return null
  }
  const underline = lines[idx + 1].text.match(/^[ \t]{0,3}(=+|-+)[ \t]*$/)
  if (!underline) return null
  return {
    level: underline[1][0] === '=' ? 1 : 2,
    text: first.trim(),
  }
}

function matchStandaloneImage(line) {
  const match = line.match(/^[ \t]*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)[ \t]*$/)
  if (!match) return null
  return {
    alt: match[1],
    src: match[2],
    title: match[3] || '',
  }
}

function matchListStart(line) {
  const ordered = line.match(/^[ \t]{0,3}(\d{1,9})[.)][ \t]+(.*)$/)
  if (ordered) {
    return { ordered: true, marker: ordered[1], text: ordered[2] }
  }
  const unordered = line.match(/^[ \t]{0,3}([*+-])[ \t]+(.*)$/)
  if (unordered) {
    return { ordered: false, marker: unordered[1], text: unordered[2] }
  }
  return null
}

function isTableStart(lines, idx) {
  if (idx + 1 >= lines.length) return false
  const header = lines[idx].text.trim()
  const separator = lines[idx + 1].text.trim()
  return /^\|.*\|$/.test(header) && /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(separator)
}

function parseTableLines(tableLines) {
  const parseCells = (line) =>
    line
      .trim()
      .slice(1, -1)
      .split('|')
      .map((cell) => cell.trim())

  const headers = parseCells(tableLines[0])
  const alignments = parseCells(tableLines[1]).map((sep) => {
    const left = sep.startsWith(':')
    const right = sep.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return 'none'
  })
  const rows = tableLines.slice(2).map(parseCells)
  return { headers, alignments, rows }
}

function isBlockStartLine(lines, idx) {
  const line = lines[idx].text
  if (!line.trim()) return true
  if (parseCodeFenceLine(line)) return true
  if (/^[ \t]*(import|export)\s+/.test(line)) return true
  if (/^[ \t]*<[A-Za-z>/!]/.test(line)) return true
  if (/^[ \t]*\{/.test(line)) return true
  if (isThematicBreakLine(line)) return true
  if (matchAtxHeading(line)) return true
  if (/^[ \t]{0,3}>/.test(line)) return true
  if (matchListStart(line)) return true
  if (isTableStart(lines, idx)) return true
  return false
}

function createBlock(counter, { type, raw, start, end, opaque = false, diagnostic = null, ...meta }) {
  return {
    id: `blk_${counter}`,
    type,
    raw,
    start,
    end,
    separatorAfter: '',
    opaque,
    ...(diagnostic ? { diagnostic } : {}),
    ...meta,
  }
}

export function parseEditorBlocks(rawSource) {
  const source = String(rawSource ?? '')
  const newline = detectNewline(source)
  const { hasFrontmatter, frontmatterRaw, bodyRaw, frontmatterDiagnostic } =
    splitFrontmatterPreservingRaw(source)

  const diagnostics = []
  if (frontmatterDiagnostic) {
    diagnostics.push({ code: 'UNCLOSED_FRONTMATTER', message: frontmatterDiagnostic })
  }

  const lines = splitLinesWithOffsets(bodyRaw)
  const blocks = []
  let blockCounter = 0
  let i = 0

  while (i < lines.length) {
    if (lines[i].text.trim() === '') {
      i += 1
      continue
    }

    const startLine = lines[i]
    const lineText = startLine.text

    // 1. Fenced code block
    const openFence = parseCodeFenceLine(lineText)
    if (openFence) {
      let closeIdx = -1
      for (let j = i + 1; j < lines.length; j += 1) {
        const candidate = parseCodeFenceLine(lines[j].text)
        if (candidate && isClosingFence(candidate, openFence)) {
          closeIdx = j
          break
        }
      }

      if (closeIdx === -1) {
        const endOffset = bodyRaw.length
        const msg = 'Unclosed fenced code block.'
        diagnostics.push({ code: 'UNCLOSED_CODE_FENCE', message: msg })
        blockCounter += 1
        blocks.push(
          createBlock(blockCounter, {
            type: 'raw',
            raw: bodyRaw.slice(startLine.start, endOffset),
            start: startLine.start,
            end: endOffset,
            opaque: true,
            diagnostic: msg,
          }),
        )
        break
      }

      const endOffset = lines[closeIdx].end
      const inner = lines
        .slice(i + 1, closeIdx)
        .map((l) => l.text)
        .join(newline)

      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'code',
          raw: bodyRaw.slice(startLine.start, endOffset),
          start: startLine.start,
          end: endOffset,
          lang: openFence.info,
          fenceChar: openFence.char,
          fenceLength: openFence.length,
          code: inner,
        }),
      )
      i = closeIdx + 1
      continue
    }

    // 2. ESM import / export
    if (/^[ \t]*(import|export)\s+/.test(lineText)) {
      let endLineIdx = i
      let braceDepth = 0
      let parenDepth = 0
      let bracketDepth = 0

      for (let j = i; j < lines.length; j += 1) {
        const t = lines[j].text
        for (let k = 0; k < t.length; k += 1) {
          const ch = t[k]
          if (ch === '"' || ch === "'" || ch === '`') {
            const q = ch
            k += 1
            while (k < t.length) {
              if (t[k] === '\\') {
                k += 2
                continue
              }
              if (t[k] === q) break
              k += 1
            }
            continue
          }
          if (ch === '{') braceDepth += 1
          else if (ch === '}') braceDepth -= 1
          else if (ch === '(') parenDepth += 1
          else if (ch === ')') parenDepth -= 1
          else if (ch === '[') bracketDepth += 1
          else if (ch === ']') bracketDepth -= 1
        }
        endLineIdx = j
        if (braceDepth <= 0 && parenDepth <= 0 && bracketDepth <= 0) {
          break
        }
      }

      const unbalanced = braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0
      const endOffset = unbalanced ? bodyRaw.length : lines[endLineIdx].end
      const msg = unbalanced ? 'Unbalanced ESM import/export statement.' : null
      if (msg) diagnostics.push({ code: 'UNBALANCED_ESM', message: msg })

      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: unbalanced ? 'raw' : 'esm',
          raw: bodyRaw.slice(startLine.start, endOffset),
          start: startLine.start,
          end: endOffset,
          opaque: true,
          diagnostic: msg,
        }),
      )
      if (unbalanced) break
      i = endLineIdx + 1
      continue
    }

    // 3. JSX / HTML element
    if (/^[ \t]*<[A-Za-z>/!]/.test(lineText)) {
      const scan = scanBalancedJsxOrHtml(bodyRaw, startLine.start)
      if (scan) {
        const endOffset = scan.end
        if (!scan.ok && scan.diagnostic) {
          diagnostics.push({ code: 'UNCLOSED_JSX', message: scan.diagnostic })
        }

        blockCounter += 1
        blocks.push(
          createBlock(blockCounter, {
            type: !scan.ok ? 'raw' : scan.isHtml ? 'html' : 'jsx',
            raw: bodyRaw.slice(startLine.start, endOffset),
            start: startLine.start,
            end: endOffset,
            opaque: true,
            tagName: scan.tagName,
            diagnostic: scan.diagnostic || null,
          }),
        )

        // Advance line index past endOffset
        while (i < lines.length && lines[i].rawEnd <= endOffset) {
          i += 1
        }
        if (i < lines.length && lines[i].start < endOffset && lines[i].end >= endOffset) {
          i += 1
        }
        continue
      }
    }

    // 4. MDX expression { ... }
    if (/^[ \t]*\{/.test(lineText)) {
      const expr = scanBalancedExpression(bodyRaw, startLine.start)
      if (expr) {
        const endOffset = expr.end
        if (!expr.ok && expr.diagnostic) {
          diagnostics.push({ code: 'UNCLOSED_EXPRESSION', message: expr.diagnostic })
        }
        blockCounter += 1
        blocks.push(
          createBlock(blockCounter, {
            type: expr.ok ? 'expression' : 'raw',
            raw: bodyRaw.slice(startLine.start, endOffset),
            start: startLine.start,
            end: endOffset,
            opaque: true,
            diagnostic: expr.diagnostic || null,
          }),
        )
        while (i < lines.length && lines[i].rawEnd <= endOffset) {
          i += 1
        }
        if (i < lines.length && lines[i].start < endOffset && lines[i].end >= endOffset) {
          i += 1
        }
        continue
      }
    }

    // 5. Setext Heading (Heading\n=== or Heading\n---)
    const setext = matchSetextHeading(lines, i)
    if (setext) {
      const endOffset = lines[i + 1].end
      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'heading',
          raw: bodyRaw.slice(startLine.start, endOffset),
          start: startLine.start,
          end: endOffset,
          level: setext.level,
          text: setext.text,
          setext: true,
        }),
      )
      i += 2
      continue
    }

    // 6. Thematic break
    if (isThematicBreakLine(lineText)) {
      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'thematicBreak',
          raw: bodyRaw.slice(startLine.start, startLine.end),
          start: startLine.start,
          end: startLine.end,
        }),
      )
      i += 1
      continue
    }

    // 6. ATX Heading
    const heading = matchAtxHeading(lineText)
    if (heading) {
      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'heading',
          raw: bodyRaw.slice(startLine.start, startLine.end),
          start: startLine.start,
          end: startLine.end,
          level: heading.level,
          text: heading.text,
        }),
      )
      i += 1
      continue
    }

    // 7. GFM Table
    if (isTableStart(lines, i)) {
      let endIdx = i + 1
      while (endIdx + 1 < lines.length && /^\|.*\|$/.test(lines[endIdx + 1].text.trim())) {
        endIdx += 1
      }
      const tableMeta = parseTableLines(lines.slice(i, endIdx + 1).map((l) => l.text))
      const endOffset = lines[endIdx].end

      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'table',
          raw: bodyRaw.slice(startLine.start, endOffset),
          start: startLine.start,
          end: endOffset,
          ...tableMeta,
        }),
      )
      i = endIdx + 1
      continue
    }

    // 8. Blockquote
    if (/^[ \t]{0,3}>/.test(lineText)) {
      let endIdx = i
      while (endIdx + 1 < lines.length && /^[ \t]{0,3}>/.test(lines[endIdx + 1].text)) {
        endIdx += 1
      }
      const text = lines
        .slice(i, endIdx + 1)
        .map((l) => l.text.replace(/^[ \t]{0,3}>[ \t]?/, ''))
        .join(newline)
      const endOffset = lines[endIdx].end

      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'blockquote',
          raw: bodyRaw.slice(startLine.start, endOffset),
          start: startLine.start,
          end: endOffset,
          text,
        }),
      )
      i = endIdx + 1
      continue
    }

    // 9. List (ordered or unordered, preserving nested items & indented continuations)
    const listStart = matchListStart(lineText)
    if (listStart) {
      let endIdx = i
      let j = i + 1
      while (j < lines.length) {
        const nextText = lines[j].text
        if (nextText.trim() === '') {
          // Blank line continues list only if followed by an indented line or same-kind list item
          const nextNonBlank = j + 1 < lines.length ? matchListStart(lines[j + 1].text) : null
          if (
            j + 1 < lines.length &&
            (/^[ \t]{2,}\S/.test(lines[j + 1].text) ||
              (nextNonBlank && nextNonBlank.ordered === listStart.ordered))
          ) {
            j += 1
            continue
          }
          break
        }
        if (matchListStart(nextText) || /^[ \t]{2,}\S/.test(nextText)) {
          endIdx = j
          j += 1
          continue
        }
        break
      }

      const items = lines
        .slice(i, endIdx + 1)
        .map((l) => l.text)
        .filter((t) => t.trim() !== '')
      const endOffset = lines[endIdx].end

      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'list',
          raw: bodyRaw.slice(startLine.start, endOffset),
          start: startLine.start,
          end: endOffset,
          ordered: listStart.ordered,
          items,
        }),
      )
      i = endIdx + 1
      continue
    }

    // 10. Standalone image
    const img = matchStandaloneImage(lineText)
    if (img && (i + 1 >= lines.length || isBlockStartLine(lines, i + 1))) {
      blockCounter += 1
      blocks.push(
        createBlock(blockCounter, {
          type: 'image',
          raw: bodyRaw.slice(startLine.start, startLine.end),
          start: startLine.start,
          end: startLine.end,
          ...img,
        }),
      )
      i += 1
      continue
    }

    // 11. Paragraph
    let endIdx = i
    while (endIdx + 1 < lines.length && !isBlockStartLine(lines, endIdx + 1)) {
      endIdx += 1
    }
    const endOffset = lines[endIdx].end
    blockCounter += 1
    blocks.push(
      createBlock(blockCounter, {
        type: 'paragraph',
        raw: bodyRaw.slice(startLine.start, endOffset),
        start: startLine.start,
        end: endOffset,
        text: bodyRaw.slice(startLine.start, endOffset),
      }),
    )
    i = endIdx + 1
  }

  // Compute exact leadingTrivia and per-block separatorAfter from offsets
  const leadingTrivia =
    blocks.length > 0 ? bodyRaw.slice(0, blocks[0].start) : bodyRaw

  for (let b = 0; b < blocks.length; b += 1) {
    const nextStart = b + 1 < blocks.length ? blocks[b + 1].start : bodyRaw.length
    blocks[b].separatorAfter = bodyRaw.slice(blocks[b].end, nextStart)
  }

  return {
    source,
    newline,
    hasFrontmatter,
    frontmatterRaw,
    leadingTrivia,
    blocks,
    diagnostics,
    edited: false,
  }
}

export function formatBlockRaw(block, newline = '\n') {
  if (!block || typeof block !== 'object') {
    throw new EditorBlockError('INVALID_BLOCK', 'Block must be an object.')
  }

  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(block.level) || 1))
      const text = String(block.text ?? '').trim()
      return `${'#'.repeat(level)} ${text}`
    }

    case 'paragraph':
      return String(block.text ?? '')

    case 'blockquote':
      return String(block.text ?? '')
        .split(/\r?\n/)
        .map((line) => (line ? `> ${line}` : '>'))
        .join(newline)

    case 'list': {
      const ordered = Boolean(block.ordered)
      const items = Array.isArray(block.items) ? block.items : []
      let markerIndex = 0
      return items
        .map((item) => {
          const text = String(item ?? '')
          if (/^[ \t]*(?:[*+-]|\d+[.)])[ \t]+/.test(text) || /^[ \t]{2,}/.test(text)) {
            if (/^[ \t]{0,1}\d+[.)][ \t]+/.test(text)) {
              markerIndex += 1
            }
            return text
          }
          markerIndex += 1
          return ordered ? `${markerIndex}. ${text}` : `- ${text}`
        })
        .join(newline)
    }

    case 'table': {
      const headers = Array.isArray(block.headers) && block.headers.length > 0 ? block.headers : ['Column 1', 'Column 2']
      const alignments = Array.isArray(block.alignments) ? block.alignments : []
      const rows = Array.isArray(block.rows) ? block.rows : []
      const sep = headers.map((_, idx) => {
        const align = alignments[idx] || 'none'
        if (align === 'center') return ':---:'
        if (align === 'right') return '---:'
        if (align === 'left') return ':---'
        return '---'
      })
      const formatRow = (cells) => `| ${cells.map((c) => String(c ?? '')).join(' | ')} |`
      return [formatRow(headers), formatRow(sep), ...rows.map(formatRow)].join(newline)
    }

    case 'code': {
      const fenceChar = block.fenceChar === '~' ? '~' : '`'
      const fenceLength = Math.max(3, Number(block.fenceLength) || 3)
      const fence = fenceChar.repeat(fenceLength)
      const lang = String(block.lang ?? '').trim()
      const code = String(block.code ?? '')
      return `${fence}${lang}${newline}${code}${newline}${fence}`
    }

    case 'image': {
      const alt = String(block.alt ?? '')
      const src = String(block.src ?? '').trim()
      const title = String(block.title ?? '').trim()
      return title ? `![${alt}](${src} "${title}")` : `![${alt}](${src})`
    }

    case 'thematicBreak':
      return '---'

    case 'jsx':
    case 'html':
    case 'esm':
    case 'expression':
    case 'raw':
    case 'unknown':
      return String(block.raw ?? '')

    default:
      throw new EditorBlockError('UNSUPPORTED_BLOCK_TYPE', `Unsupported block type "${block.type}".`)
  }
}

function isDocumentResult(input) {
  return Boolean(input && typeof input === 'object' && !Array.isArray(input) && Array.isArray(input.blocks))
}

function ensureSafeStructuralMutation(blocks) {
  const hasDiagnosticRaw = blocks.some((b) => b.type === 'raw' && b.diagnostic)
  if (hasDiagnosticRaw) {
    throw new EditorBlockError(
      'UNSAFE_MDX_STRUCTURE',
      'Cannot reorder or structurally edit blocks while the document contains unclosed or unbalanced MDX syntax.',
    )
  }
}

export function serializeEditorBlocks(docOrBlocks) {
  if (Array.isArray(docOrBlocks)) {
    return docOrBlocks.map((b) => b.raw).join('\n\n')
  }

  if (!isDocumentResult(docOrBlocks)) {
    throw new EditorBlockError('INVALID_DOCUMENT', 'Expected a parsed editor document or blocks array.')
  }

  if (!docOrBlocks.edited && typeof docOrBlocks.source === 'string') {
    return docOrBlocks.source
  }

  const { frontmatterRaw = '', leadingTrivia = '', blocks } = docOrBlocks
  const body =
    blocks.length === 0
      ? leadingTrivia
      : `${leadingTrivia}${blocks.map((b) => `${b.raw}${b.separatorAfter ?? ''}`).join('')}`

  return `${frontmatterRaw}${body}`
}

export function updateEditorBlock(docOrBlocks, blockId, changes) {
  const isDoc = isDocumentResult(docOrBlocks)
  const blocks = isDoc ? docOrBlocks.blocks : docOrBlocks
  if (!Array.isArray(blocks)) {
    throw new EditorBlockError('INVALID_DOCUMENT', 'Expected a parsed editor document or blocks array.')
  }

  const index = blocks.findIndex((b) => b.id === blockId)
  if (index === -1) {
    throw new EditorBlockError('BLOCK_NOT_FOUND', `Block "${blockId}" was not found.`)
  }

  const target = blocks[index]
  if (target.opaque || !STRUCTURED_TYPES.has(target.type)) {
    throw new EditorBlockError(
      'OPAQUE_BLOCK_EDIT',
      `Opaque ${target.type} blocks must be edited in Source mode.`,
    )
  }

  const newline = isDoc ? docOrBlocks.newline : '\n'
  const updatedBlock = {
    ...target,
    ...(changes && typeof changes === 'object' ? changes : {}),
  }
  updatedBlock.raw = formatBlockRaw(updatedBlock, newline)

  const nextBlocks = blocks.map((b, idx) => (idx === index ? updatedBlock : { ...b }))
  return isDoc ? { ...docOrBlocks, blocks: nextBlocks, edited: true } : nextBlocks
}

export function moveEditorBlock(docOrBlocks, fromIndex, toIndex) {
  const isDoc = isDocumentResult(docOrBlocks)
  const blocks = isDoc ? docOrBlocks.blocks : docOrBlocks
  if (!Array.isArray(blocks)) {
    throw new EditorBlockError('INVALID_DOCUMENT', 'Expected a parsed editor document or blocks array.')
  }

  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= blocks.length ||
    toIndex >= blocks.length
  ) {
    throw new EditorBlockError('INVALID_INDEX', 'Block move index is out of bounds.')
  }

  ensureSafeStructuralMutation(blocks)

  if (fromIndex === toIndex) {
    return isDoc ? { ...docOrBlocks, blocks: blocks.map((b) => ({ ...b })) } : blocks.map((b) => ({ ...b }))
  }

  const newline = isDoc ? docOrBlocks.newline : '\n'
  const defaultSep = `${newline}${newline}`
  const trailingTrivia = blocks[blocks.length - 1]?.separatorAfter ?? ''

  const nextBlocks = blocks.map((b) => ({ ...b }))
  const [moved] = nextBlocks.splice(fromIndex, 1)
  nextBlocks.splice(toIndex, 0, moved)

  for (let i = 0; i < nextBlocks.length; i += 1) {
    if (i === nextBlocks.length - 1) {
      nextBlocks[i].separatorAfter = trailingTrivia
    } else if (!/\r?\n[ \t]*\r?\n/.test(nextBlocks[i].separatorAfter || '')) {
      nextBlocks[i].separatorAfter = defaultSep
    }
  }

  return isDoc ? { ...docOrBlocks, blocks: nextBlocks, edited: true } : nextBlocks
}

export function insertEditorBlock(docOrBlocks, index, blockInput) {
  const isDoc = isDocumentResult(docOrBlocks)
  const blocks = isDoc ? docOrBlocks.blocks : docOrBlocks
  if (!Array.isArray(blocks)) {
    throw new EditorBlockError('INVALID_DOCUMENT', 'Expected a parsed editor document or blocks array.')
  }

  if (!Number.isInteger(index) || index < 0 || index > blocks.length) {
    throw new EditorBlockError('INVALID_INDEX', 'Block insert index is out of bounds.')
  }

  ensureSafeStructuralMutation(blocks)

  const newline = isDoc ? docOrBlocks.newline : '\n'
  const defaultSep = `${newline}${newline}`
  const raw =
    typeof blockInput?.raw === 'string' && blockInput.opaque
      ? blockInput.raw
      : formatBlockRaw(blockInput, newline)

  let uniqueId
  if (
    typeof blockInput?.id === 'string' &&
    blockInput.id &&
    !blocks.some((b) => b.id === blockInput.id)
  ) {
    uniqueId = blockInput.id
  } else {
    let suffix = blocks.length + 1
    const stamp = Date.now().toString(36)
    do {
      uniqueId = `blk_ins_${stamp}_${suffix}`
      suffix += 1
    } while (blocks.some((b) => b.id === uniqueId))
  }

  const newBlock = {
    ...blockInput,
    id: uniqueId,
    raw,
    opaque: Boolean(blockInput?.opaque),
    separatorAfter: index < blocks.length ? defaultSep : blocks[blocks.length - 1]?.separatorAfter ?? '',
  }

  const nextBlocks = blocks.map((b) => ({ ...b }))
  if (index === nextBlocks.length && nextBlocks.length > 0) {
    nextBlocks[nextBlocks.length - 1].separatorAfter = defaultSep
  }
  nextBlocks.splice(index, 0, newBlock)

  return isDoc ? { ...docOrBlocks, blocks: nextBlocks, edited: true } : nextBlocks
}

export function removeEditorBlock(docOrBlocks, blockId) {
  const isDoc = isDocumentResult(docOrBlocks)
  const blocks = isDoc ? docOrBlocks.blocks : docOrBlocks
  if (!Array.isArray(blocks)) {
    throw new EditorBlockError('INVALID_DOCUMENT', 'Expected a parsed editor document or blocks array.')
  }

  const index = blocks.findIndex((b) => b.id === blockId)
  if (index === -1) {
    throw new EditorBlockError('BLOCK_NOT_FOUND', `Block "${blockId}" was not found.`)
  }

  ensureSafeStructuralMutation(blocks)

  const nextBlocks = blocks.filter((_, idx) => idx !== index).map((b) => ({ ...b }))
  if (index === blocks.length - 1 && nextBlocks.length > 0) {
    nextBlocks[nextBlocks.length - 1].separatorAfter = blocks[index].separatorAfter ?? ''
  }

  return isDoc ? { ...docOrBlocks, blocks: nextBlocks, edited: true } : nextBlocks
}
