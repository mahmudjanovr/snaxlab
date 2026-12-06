/**
 * Pure, browser- and Workers-compatible MDX frontmatter & document codec.
 *
 * Supported YAML frontmatter subset:
 * - Single-line scalars (unquoted, single-quoted with '' escape, double-quoted with \" escape)
 * - Booleans (true/false) and numbers
 * - Inline JSON-style arrays ([...]) and YAML block arrays (- item)
 * - Multiline block scalars (|, >, |-, >-)
 * - Top-level # comments
 * - Preserves unknown top-level frontmatter keys
 *
 * Nested YAML mappings are explicitly rejected with MdxParseError('INVALID_FRONTMATTER')
 * rather than silently flattened or discarded.
 */

export class MdxParseError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'MdxParseError'
    this.code = code
  }
}

function parseScalar(raw) {
  const value = raw.trim()
  if (!value) return ''

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    if (value.startsWith('"')) {
      try {
        return JSON.parse(value)
      } catch {
        return value.slice(1, -1)
      }
    }
    return value.slice(1, -1).replace(/''/g, "'")
  }

  if (value === 'true') return true
  if (value === 'false') return false
  if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value)

  if (value.startsWith('[') && value.endsWith(']')) {
    try {
      const parsed = JSON.parse(value)
      if (Array.isArray(parsed)) return parsed
    } catch {
      const inner = value.slice(1, -1).trim()
      if (!inner) return []
      return inner
        .split(',')
        .map((item) => parseScalar(item))
        .filter((item) => item !== '')
    }
  }

  return value
}

export function splitFrontmatter(rawText) {
  const source = String(rawText ?? '').replace(/\r\n/g, '\n')
  if (!source.startsWith('---\n')) {
    return { hasFrontmatter: false, yamlBlock: '', body: source }
  }

  const lines = source.split('\n')
  let inSingle = false
  let inDouble = false
  let blockIndent = null

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]

    if (blockIndent !== null) {
      if (line.trim() === '' || /^\s+/.test(line)) {
        continue
      }
      blockIndent = null
    }

    if (!inSingle && !inDouble && line.trim() === '---') {
      return {
        hasFrontmatter: true,
        yamlBlock: lines.slice(1, i).join('\n'),
        body: lines.slice(i + 1).join('\n'),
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
      blockIndent = 0
    }
  }

  throw new MdxParseError(
    'UNCLOSED_FRONTMATTER',
    'Frontmatter block starts with "---" but is missing a closing "---" delimiter.',
  )
}

export function parseMdxDocument(rawText) {
  const { hasFrontmatter, yamlBlock, body } = splitFrontmatter(rawText)
  if (!hasFrontmatter) {
    return { frontmatter: {}, body, hasFrontmatter: false }
  }

  const frontmatter = {}
  const lines = yamlBlock.split('\n')

  let currentArrayKey = null
  let blockScalar = null

  const flushBlockScalar = () => {
    if (!blockScalar) return
    const { key, style, lines: scalarLines } = blockScalar
    const nonEmptyIndents = scalarLines
      .filter((l) => l.trim().length > 0)
      .map((l) => l.match(/^(\s*)/)[1].length)
    const minIndent = nonEmptyIndents.length ? Math.min(...nonEmptyIndents) : 0
    const stripped = scalarLines.map((l) => (l.length >= minIndent ? l.slice(minIndent) : ''))
    frontmatter[key] =
      style === '>'
        ? stripped.join(' ').replace(/\s+/g, ' ').trim()
        : stripped.join('\n').trimEnd()
    blockScalar = null
  }

  for (const line of lines) {
    if (blockScalar) {
      if (line.trim() === '' || /^\s+/.test(line)) {
        blockScalar.lines.push(line)
        continue
      }
      flushBlockScalar()
    }

    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    if (currentArrayKey && /^\s*-\s+/.test(line)) {
      const rawItem = line.replace(/^\s*-\s+/, '')
      if (/^[A-Za-z0-9_-]+\s*:(\s|$)/.test(rawItem)) {
        throw new MdxParseError(
          'INVALID_FRONTMATTER',
          'Nested YAML mappings in frontmatter are not supported.',
        )
      }
      const itemValue = parseScalar(rawItem)
      frontmatter[currentArrayKey].push(itemValue)
      continue
    }

    if (/^\s+/.test(line)) {
      throw new MdxParseError(
        'INVALID_FRONTMATTER',
        'Nested YAML mappings or unsupported indented frontmatter structures are not supported.',
      )
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (!kvMatch) {
      throw new MdxParseError('INVALID_FRONTMATTER', 'Malformed YAML frontmatter line.')
    }

    const key = kvMatch[1]
    const rawVal = kvMatch[2]
    const trimmedVal = rawVal.trim()

    if (trimmedVal === '|' || trimmedVal === '>' || trimmedVal === '|-' || trimmedVal === '>-') {
      currentArrayKey = null
      blockScalar = { key, style: trimmedVal[0], lines: [] }
    } else if (trimmedVal === '') {
      frontmatter[key] = []
      currentArrayKey = key
    } else {
      currentArrayKey = null
      frontmatter[key] = parseScalar(rawVal)
    }
  }

  flushBlockScalar()

  return { frontmatter, body, hasFrontmatter: true }
}

export function serializeMdxDocument({ frontmatter = {}, body = '' }) {
  const fm = { ...frontmatter }
  const orderedKeys = [
    'title',
    'description',
    'date',
    'lang',
    'tags',
    'authors',
    'order',
    'image',
    'draft',
    'archived',
  ]

  const lines = []
  const emitted = new Set()

  const emitKey = (key, value) => {
    if (value === undefined || value === null) return
    if (key === 'draft' && value !== true) return
    if (key === 'archived' && value !== true) return
    if (Array.isArray(value)) {
      if (value.length === 0) return
      lines.push(`${key}: ${JSON.stringify(value)}`)
      return
    }
    if (typeof value === 'boolean' || typeof value === 'number') {
      lines.push(`${key}: ${value}`)
      return
    }
    lines.push(`${key}: ${JSON.stringify(String(value))}`)
  }

  for (const key of orderedKeys) {
    if (Object.prototype.hasOwnProperty.call(fm, key)) {
      emitKey(key, fm[key])
      emitted.add(key)
    }
  }

  for (const [key, value] of Object.entries(fm)) {
    if (!emitted.has(key)) {
      emitKey(key, value)
    }
  }

  const normalizedBody = String(body ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/^\n+/, '')
    .trimEnd()
  return `---\n${lines.join('\n')}\n---\n\n${normalizedBody}\n`
}
