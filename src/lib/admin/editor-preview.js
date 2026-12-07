import React from 'react'
import { parseEditorBlocks } from './editor-blocks.js'

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

export function sanitizePreviewUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null

  // Reject ASCII control characters or literal backslashes (prevents /\evil.com confusion)
  if (/[\x00-\x1f\x7f]/.test(trimmed) || trimmed.includes('\\')) return null

  // Allow safe relative paths (/foo, ./foo, ../foo, #anchor) but reject protocol-relative //evil.com
  if (trimmed.startsWith('#')) {
    return trimmed
  }
  if (
    (trimmed.startsWith('/') && !trimmed.startsWith('//')) ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return trimmed
  }

  // Reject anything with a scheme-like prefix that fails URL parsing or is not http/https
  try {
    const parsed = new URL(trimmed)
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null
    }
    if (parsed.username || parsed.password) {
      return null
    }
    return trimmed
  } catch {
    return null
  }
}

export function renderInlineNodes(text, keyPrefix = 'inl') {
  const input = String(text ?? '')
  if (!input) return []

  const nodes = []
  let cursor = 0
  let tokenIdx = 0

  // Ordered pattern: inline code > escaped delimiter > image > link > bold > strikethrough > italic
  const pattern =
    /(`[^`]+`)|(\\[\\`*_{}[\]()#+\-.!~])|(!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\))|(\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\))|(\*\*([^*]+)\*\*|__([^_]+)__)|(~~([^~]+)~~)|(\*([^*\n]+)\*|_([^_\n]+)_)/g

  for (const match of input.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > cursor) {
      nodes.push(input.slice(cursor, start))
    }

    const key = `${keyPrefix}-${tokenIdx++}`

    if (match[1]) {
      // Inline code
      nodes.push(
        React.createElement(
          'code',
          {
            key,
            className: 'admin-mono rounded bg-[var(--admin-surface-elevated)] px-1.5 py-0.5 text-[0.85em] text-[var(--admin-gold)]',
          },
          match[1].slice(1, -1),
        ),
      )
    } else if (match[2]) {
      // Escaped Markdown delimiter
      nodes.push(match[2].slice(1))
    } else if (match[3]) {
      // Inline image
      const alt = match[4] || ''
      const rawSrc = match[5] || ''
      const title = match[6] || undefined
      const safeSrc = sanitizePreviewUrl(rawSrc)

      if (safeSrc) {
        nodes.push(
          React.createElement('img', {
            key,
            src: safeSrc,
            alt,
            title,
            loading: 'lazy',
            className: 'my-2 inline-block max-h-64 rounded-lg border border-[var(--admin-border)]',
          }),
        )
      } else {
        nodes.push(
          React.createElement(
            'span',
            {
              key,
              className: 'admin-mono rounded bg-[var(--admin-danger-soft)] px-1.5 py-0.5 text-xs text-[var(--admin-danger)]',
            },
            `[Unsafe image URL blocked: ${alt || rawSrc}]`,
          ),
        )
      }
    } else if (match[7]) {
      // Link
      const label = match[8] || ''
      const rawHref = match[9] || ''
      const title = match[10] || undefined
      const safeHref = sanitizePreviewUrl(rawHref)

      if (safeHref) {
        nodes.push(
          React.createElement(
            'a',
            {
              key,
              href: safeHref,
              title,
              target: safeHref.startsWith('#') ? undefined : '_blank',
              rel: safeHref.startsWith('#') ? undefined : 'noopener noreferrer',
              className: 'text-[var(--admin-gold)] underline underline-offset-2 hover:text-[var(--admin-gold-hover)]',
            },
            label,
          ),
        )
      } else {
        nodes.push(
          React.createElement(
            'span',
            {
              key,
              title: 'Unsafe URL blocked',
              className: 'text-[var(--admin-text-muted)] line-through',
            },
            label,
          ),
        )
      }
    } else if (match[11]) {
      // Bold
      const content = match[12] ?? match[13] ?? ''
      nodes.push(
        React.createElement(
          'strong',
          { key, className: 'font-semibold text-[var(--admin-text)]' },
          content,
        ),
      )
    } else if (match[14]) {
      // Strikethrough
      nodes.push(
        React.createElement(
          'del',
          { key, className: 'text-[var(--admin-text-muted)]' },
          match[15] || '',
        ),
      )
    } else if (match[16]) {
      // Italic
      const content = match[17] ?? match[18] ?? ''
      nodes.push(React.createElement('em', { key, className: 'italic' }, content))
    }

    cursor = start + match[0].length
  }

  if (cursor < input.length) {
    nodes.push(input.slice(cursor))
  }

  return nodes
}

function parseListTree(items = [], defaultOrdered = false) {
  const root = { ordered: defaultOrdered, items: [], indent: -1 }
  const stack = [root]

  for (const rawLine of items) {
    const line = String(rawLine ?? '')
    const markerMatch = line.match(/^([ \t]*)(?:(\d{1,9})[.)]|([*+-]))[ \t]+(.*)$/)

    if (!markerMatch) {
      // Continuation line: append to latest item in current list
      const currentList = stack[stack.length - 1]
      const lastItem = currentList.items[currentList.items.length - 1]
      if (lastItem) {
        lastItem.textLines.push(line.trim())
      } else {
        currentList.items.push({ textLines: [line.trim()], children: [] })
      }
      continue
    }

    const indent = markerMatch[1].replace(/\t/g, '  ').length
    const ordered = Boolean(markerMatch[2])
    const text = markerMatch[4] || ''

    while (stack.length > 1 && indent < stack[stack.length - 1].indent) {
      stack.pop()
    }

    const top = stack[stack.length - 1]
    if (indent > top.indent && top.items.length > 0 && stack.length > 0 && top.indent >= 0) {
      const parentItem = top.items[top.items.length - 1]
      const childList = { ordered, items: [{ textLines: [text], children: [] }], indent }
      parentItem.children.push(childList)
      stack.push(childList)
    } else {
      if (top.indent === -1) {
        top.indent = indent
        top.ordered = ordered
      }
      top.items.push({ textLines: [text], children: [] })
    }
  }

  return root
}

function renderListNode(listNode, keyPrefix) {
  const Tag = listNode.ordered ? 'ol' : 'ul'
  const listClass = listNode.ordered
    ? 'my-3 list-decimal space-y-1.5 pl-6 text-sm leading-relaxed text-[var(--admin-text)]'
    : 'my-3 list-disc space-y-1.5 pl-6 text-sm leading-relaxed text-[var(--admin-text)]'

  return React.createElement(
    Tag,
    { key: keyPrefix, className: listClass },
    listNode.items.map((item, idx) =>
      React.createElement(
        'li',
        { key: `${keyPrefix}-li-${idx}` },
        renderInlineNodes(item.textLines.join(' '), `${keyPrefix}-li-${idx}`),
        item.children.map((child, cIdx) =>
          renderListNode(child, `${keyPrefix}-li-${idx}-sub-${cIdx}`),
        ),
      ),
    ),
  )
}

const OPAQUE_LABELS = {
  jsx: 'JSX Component',
  html: 'HTML Block',
  esm: 'ESM Import / Export',
  expression: 'MDX Expression',
  raw: 'Raw / Unparsed MDX',
  unknown: 'Unsupported Block',
}

function renderOpaquePlaceholder(block, key) {
  const raw = String(block.raw ?? '')
  const excerpt = raw.length > 260 ? `${raw.slice(0, 260)}…` : raw
  const label = OPAQUE_LABELS[block.type] || OPAQUE_LABELS.unknown
  const title = block.tagName ? `${label}: <${block.tagName}>` : label

  return React.createElement(
    'div',
    {
      key,
      'data-preview-opaque': block.type,
      className:
        'my-4 rounded-lg border border-[var(--admin-border)] bg-[var(--admin-surface-elevated)] p-3.5 text-xs',
    },
    React.createElement(
      'div',
      { className: 'mb-2 flex flex-wrap items-center justify-between gap-2' },
      React.createElement(
        'span',
        { className: 'font-medium text-[var(--admin-gold)]' },
        title,
      ),
      React.createElement(
        'span',
        { className: 'text-[11px] text-[var(--admin-text-subtle)]' },
        'Non-executable preview placeholder',
      ),
    ),
    block.diagnostic
      ? React.createElement(
          'p',
          { className: 'mb-2 text-[var(--admin-danger)]' },
          block.diagnostic,
        )
      : null,
    React.createElement(
      'pre',
      {
        className:
          'admin-mono overflow-x-auto whitespace-pre-wrap break-words rounded bg-[var(--admin-bg)] p-2.5 text-[11px] text-[var(--admin-text-muted)]',
      },
      excerpt,
    ),
  )
}

export function renderBlockPreview(block, index = 0) {
  if (!block || typeof block !== 'object') return null
  const key = block.id || `preview-blk-${index}`

  switch (block.type) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(block.level) || 1))
      const sizeClasses = {
        1: 'mt-6 mb-3 text-2xl font-semibold tracking-tight text-[var(--admin-text)]',
        2: 'mt-5 mb-2.5 text-xl font-semibold tracking-tight text-[var(--admin-text)]',
        3: 'mt-4 mb-2 text-lg font-semibold text-[var(--admin-text)]',
        4: 'mt-4 mb-1.5 text-base font-semibold text-[var(--admin-text)]',
        5: 'mt-3 mb-1.5 text-sm font-semibold text-[var(--admin-text)]',
        6: 'mt-3 mb-1 text-xs font-semibold tracking-wide uppercase text-[var(--admin-text-muted)]',
      }
      return React.createElement(
        `h${level}`,
        { key, className: sizeClasses[level] },
        renderInlineNodes(block.text || '', key),
      )
    }

    case 'paragraph':
      return React.createElement(
        'p',
        { key, className: 'my-3 text-sm leading-relaxed text-[var(--admin-text)]' },
        renderInlineNodes(block.text || '', key),
      )

    case 'blockquote':
      return React.createElement(
        'blockquote',
        {
          key,
          className:
            'my-4 border-l-2 border-[var(--admin-gold-border)] pl-4 text-sm italic leading-relaxed text-[var(--admin-text-muted)]',
        },
        String(block.text || '')
          .split(/\r?\n/)
          .map((line, lineIdx) =>
            React.createElement(
              'p',
              { key: `${key}-q-${lineIdx}`, className: 'my-1' },
              renderInlineNodes(line, `${key}-q-${lineIdx}`),
            ),
          ),
      )

    case 'list': {
      const tree = parseListTree(block.items || [], Boolean(block.ordered))
      return renderListNode(tree, key)
    }

    case 'table': {
      const headers = Array.isArray(block.headers) ? block.headers : []
      const alignments = Array.isArray(block.alignments) ? block.alignments : []
      const rows = Array.isArray(block.rows) ? block.rows : []
      const alignClass = (idx) => {
        const a = alignments[idx]
        if (a === 'center') return 'text-center'
        if (a === 'right') return 'text-right'
        return 'text-left'
      }

      return React.createElement(
        'div',
        { key, className: 'my-4 overflow-x-auto rounded-lg border border-[var(--admin-border)]' },
        React.createElement(
          'table',
          { className: 'admin-table text-sm' },
          React.createElement(
            'thead',
            null,
            React.createElement(
              'tr',
              null,
              headers.map((header, hIdx) =>
                React.createElement(
                  'th',
                  { key: `${key}-h-${hIdx}`, scope: 'col', className: alignClass(hIdx) },
                  renderInlineNodes(header, `${key}-h-${hIdx}`),
                ),
              ),
            ),
          ),
          React.createElement(
            'tbody',
            null,
            rows.map((row, rIdx) =>
              React.createElement(
                'tr',
                { key: `${key}-r-${rIdx}` },
                headers.map((_, cIdx) =>
                  React.createElement(
                    'td',
                    { key: `${key}-r-${rIdx}-c-${cIdx}`, className: alignClass(cIdx) },
                    renderInlineNodes(row?.[cIdx] ?? '', `${key}-r-${rIdx}-c-${cIdx}`),
                  ),
                ),
              ),
            ),
          ),
        ),
      )
    }

    case 'code':
      return React.createElement(
        'div',
        {
          key,
          className: 'my-4 overflow-hidden rounded-lg border border-[var(--admin-border)] bg-[var(--admin-bg)]',
        },
        block.lang
          ? React.createElement(
              'div',
              {
                className:
                  'admin-mono border-b border-[var(--admin-border)] bg-[var(--admin-surface-elevated)] px-3 py-1.5 text-[11px] text-[var(--admin-text-muted)]',
              },
              block.lang,
            )
          : null,
        React.createElement(
          'pre',
          { className: 'admin-mono overflow-x-auto p-3.5 text-xs leading-relaxed text-[var(--admin-text)]' },
          React.createElement('code', null, String(block.code ?? '')),
        ),
      )

    case 'image': {
      const safeSrc = sanitizePreviewUrl(block.src || '')
      if (!safeSrc) {
        return React.createElement(
          'div',
          {
            key,
            className:
              'my-4 rounded-lg border border-[rgba(226,109,117,0.32)] bg-[var(--admin-danger-soft)] p-3 text-xs text-[var(--admin-danger)]',
          },
          `Blocked unsafe image URL: ${String(block.src || '')}`,
        )
      }
      return React.createElement(
        'figure',
        { key, className: 'my-4 space-y-1.5' },
        React.createElement('img', {
          src: safeSrc,
          alt: String(block.alt ?? ''),
          title: block.title ? String(block.title) : undefined,
          loading: 'lazy',
          className: 'max-h-96 rounded-lg border border-[var(--admin-border)] object-contain',
        }),
        block.title || block.alt
          ? React.createElement(
              'figcaption',
              { className: 'text-xs text-[var(--admin-text-muted)]' },
              String(block.title || block.alt),
            )
          : null,
      )
    }

    case 'thematicBreak':
      return React.createElement('hr', {
        key,
        className: 'my-6 border-0 border-t border-[var(--admin-border-strong)]',
      })

    case 'jsx':
    case 'html':
    case 'esm':
    case 'expression':
    case 'raw':
    case 'unknown':
    default:
      return renderOpaquePlaceholder(block, key)
  }
}

export function renderEditorPreview(
  input,
  { emptyMessage = 'Nothing to preview yet.' } = {},
) {
  let blocks = []
  let diagnostics = []

  if (typeof input === 'string') {
    const parsed = parseEditorBlocks(input)
    blocks = parsed.blocks
    diagnostics = parsed.diagnostics || []
  } else if (Array.isArray(input)) {
    blocks = input
  } else if (input && typeof input === 'object' && Array.isArray(input.blocks)) {
    blocks = input.blocks
    diagnostics = Array.isArray(input.diagnostics) ? input.diagnostics : []
  }

  if (blocks.length === 0) {
    return React.createElement(
      'div',
      { className: 'admin-preview py-6 text-sm text-[var(--admin-text-subtle)]' },
      React.createElement('p', null, emptyMessage),
    )
  }

  return React.createElement(
    'div',
    { className: 'admin-preview space-y-1' },
    diagnostics.length > 0
      ? React.createElement(
          'div',
          {
            role: 'status',
            className:
              'mb-4 rounded-lg border border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] px-3 py-2 text-xs text-[var(--admin-gold)]',
          },
          diagnostics.map((d, idx) =>
            React.createElement('p', { key: `diag-${idx}` }, d.message || d.code),
          ),
        )
      : null,
    blocks.map((block, idx) => renderBlockPreview(block, idx)),
  )
}
