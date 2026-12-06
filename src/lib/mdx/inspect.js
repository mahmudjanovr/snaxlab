/**
 * Lightweight, non-destructive MDX body inspector for editor summaries & diagnostics.
 *
 * Limitations:
 * - Uses line/regex scanning rather than a full remark/MDX AST parser.
 * - Ignores Markdown-like syntax inside fenced code blocks (``` / ~~~).
 * - Intended for UI outlines, media previews, and word counts, not compiler validation.
 */

import { isClosingFence, parseCodeFenceLine } from './validate.js'

export function inspectMdxBody(rawBody) {
  const source = String(rawBody ?? '').replace(/\r\n/g, '\n')
  const lines = source.split('\n')

  const headings = []
  const images = []
  const links = []
  const codeBlocks = []
  const tables = []
  const jsxBlocks = []
  const proseLines = []

  let activeFence = null
  let fenceLines = []

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineNumber = i + 1

    const fence = parseCodeFenceLine(line)
    if (fence) {
      if (!activeFence) {
        activeFence = fence
        fenceLines = []
        continue
      }
      if (isClosingFence(fence, activeFence)) {
        codeBlocks.push({
          lang: activeFence.info,
          lineCount: fenceLines.length,
          content: fenceLines.join('\n'),
        })
        activeFence = null
        fenceLines = []
        continue
      }
    }

    if (activeFence) {
      fenceLines.push(line)
      continue
    }

    proseLines.push(line)

    const headingMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (headingMatch) {
      headings.push({
        level: headingMatch[1].length,
        text: headingMatch[2].trim(),
        line: lineNumber,
      })
    }

    const jsxMatch = line.match(/^\s*<([A-Za-z][A-Za-z0-9.-]*)(?:\s|>|$)/)
    if (jsxMatch) {
      jsxBlocks.push({
        tag: jsxMatch[1],
        line: lineNumber,
      })
    }

    for (const imgMatch of line.matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      images.push({
        alt: imgMatch[1],
        src: imgMatch[2],
        source: 'markdown',
      })
    }

    for (const htmlImg of line.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
      const altMatch = htmlImg[0].match(/\balt=["']([^"']*)["']/i)
      images.push({
        alt: altMatch ? altMatch[1] : '',
        src: htmlImg[1],
        source: 'jsx',
      })
    }

    for (const linkMatch of line.matchAll(/(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      links.push({
        text: linkMatch[1],
        href: linkMatch[2],
      })
    }

    if (
      i + 1 < lines.length &&
      /^\|.*\|$/.test(line.trim()) &&
      /^\|(?:\s*:?-{3,}:?\s*\|)+$/.test(lines[i + 1].trim())
    ) {
      const headers = line
        .trim()
        .slice(1, -1)
        .split('|')
        .map((h) => h.trim())
      let rowCount = 0
      let r = i + 2
      while (r < lines.length && /^\|.*\|$/.test(lines[r].trim())) {
        rowCount += 1
        r += 1
      }
      tables.push({
        startLine: lineNumber,
        headers,
        rowCount,
      })
    }
  }

  const plainText = proseLines
    .join(' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[`*_~#>\[\]()!|]/g, ' ')
    .trim()

  const words = plainText ? plainText.split(/\s+/).filter(Boolean) : []
  const wordCount = words.length
  const readingMinutes = wordCount === 0 ? 0 : Math.max(1, Math.ceil(wordCount / 200))

  return {
    headings,
    images,
    links,
    codeBlocks,
    tables,
    jsxBlocks,
    wordCount,
    readingMinutes,
  }
}
