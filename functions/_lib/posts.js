import { HttpError } from './response.js'

export const BLOG_DIR = 'src/content/blog'
export const TRASH_DIR = '.cms-trash/blog'
export const ALLOWED_LANGUAGES = new Set(['uz'])
export const ALLOWED_STATUSES = new Set(['all', 'published', 'draft', 'archived'])
export const MAX_BODY_LENGTH = 200_000

const NEW_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const EXISTING_FILENAME_REGEX = /^[^/\\<>:"|?*\x00-\x1f]+\.(?:md|mdx)$/
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/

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

export function parseMdx(rawText) {
  const source = String(rawText ?? '').replace(/\r\n/g, '\n')
  const match = source.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  if (!match) {
    return { frontmatter: {}, body: source }
  }

  const yamlBlock = match[1]
  const body = match[2] || ''
  const frontmatter = {}
  const lines = yamlBlock.split('\n')

  let currentArrayKey = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    if (currentArrayKey && /^\s*-\s+/.test(line)) {
      const itemValue = parseScalar(line.replace(/^\s*-\s+/, ''))
      frontmatter[currentArrayKey].push(itemValue)
      continue
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (!kvMatch) {
      currentArrayKey = null
      continue
    }

    const key = kvMatch[1]
    const rawVal = kvMatch[2]
    if (rawVal.trim() === '') {
      frontmatter[key] = []
      currentArrayKey = key
    } else {
      currentArrayKey = null
      frontmatter[key] = parseScalar(rawVal)
    }
  }

  return { frontmatter, body }
}

export function serializeMdx(frontmatter, body) {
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

  const normalizedBody = String(body ?? '').replace(/^\n+/, '').trimEnd()
  return `---\n${lines.join('\n')}\n---\n\n${normalizedBody}\n`
}

export function computePostStatus(frontmatter = {}) {
  if (frontmatter.archived === true) return 'archived'
  if (frontmatter.draft === true) return 'draft'
  return 'published'
}

export function validateNewSlug(rawSlug) {
  const slug = String(rawSlug ?? '').trim().toLowerCase()
  if (!slug || slug.length > 100 || !NEW_SLUG_REGEX.test(slug)) {
    throw new HttpError(
      400,
      'INVALID_SLUG',
      'Slug must contain only lowercase letters, numbers, and hyphens (e.g. my-post).',
    )
  }
  return slug
}

export function validateExistingId(rawId) {
  const id = decodeURIComponent(String(rawId ?? '').trim())
  if (
    !id ||
    id.includes('..') ||
    id.includes('/') ||
    id.includes('\\') ||
    !EXISTING_FILENAME_REGEX.test(id)
  ) {
    throw new HttpError(400, 'INVALID_POST_ID', 'Invalid post identifier.')
  }
  return id
}

export function validateLanguage(rawLang = 'uz') {
  const lang = String(rawLang ?? 'uz').trim().toLowerCase()
  if (!ALLOWED_LANGUAGES.has(lang)) {
    throw new HttpError(
      400,
      'INVALID_LANGUAGE',
      `Unsupported language "${lang}". Allowed languages: ${Array.from(ALLOWED_LANGUAGES).join(', ')}.`,
    )
  }
  return lang
}

export function cleanStringList(value, { maxItems, fieldName, fallback = undefined }) {
  if (value === undefined) return fallback

  let list
  if (Array.isArray(value)) {
    list = value.map((item) => String(item ?? '').trim()).filter(Boolean)
  } else if (typeof value === 'string') {
    list = value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  } else {
    throw new HttpError(400, 'INVALID_FRONTMATTER', `${fieldName} must be an array or comma-separated string.`)
  }

  if (list.length > maxItems) {
    throw new HttpError(
      400,
      'INVALID_FRONTMATTER',
      `${fieldName} cannot exceed ${maxItems} items.`,
    )
  }

  return list
}

export function validatePostInput(input, { isNew = false } = {}) {
  const title = String(input.title ?? '').trim()
  if (!title || title.length > 120) {
    throw new HttpError(
      400,
      'INVALID_FRONTMATTER',
      'Title is required and must be at most 120 characters.',
    )
  }

  const description = String(input.description ?? '').trim()
  if (description.length > 240) {
    throw new HttpError(
      400,
      'INVALID_FRONTMATTER',
      'Description must be at most 240 characters.',
    )
  }

  const body = String(input.body ?? '').trim()
  if (!body) {
    throw new HttpError(400, 'INVALID_FRONTMATTER', 'Article body is required.')
  }
  if (body.length > MAX_BODY_LENGTH) {
    throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Article body exceeds 200,000 characters.')
  }

  const lang = validateLanguage(input.lang ?? 'uz')

  const date = input.date
    ? String(input.date).trim()
    : new Date().toISOString().slice(0, 10)
  if (!ISO_DATE_REGEX.test(date) || Number.isNaN(Date.parse(date))) {
    throw new HttpError(400, 'INVALID_FRONTMATTER', 'Date must be a valid YYYY-MM-DD string.')
  }

  const tags = cleanStringList(input.tags, {
    maxItems: 12,
    fieldName: 'tags',
    fallback: [],
  })

  const authors = cleanStringList(input.authors, {
    maxItems: 6,
    fieldName: 'authors',
    fallback: ['enscribe'],
  })

  const draft = input.draft !== undefined ? Boolean(input.draft) : isNew
  const archived = Boolean(input.archived)

  const slug = isNew ? validateNewSlug(input.slug) : undefined

  return {
    slug,
    frontmatter: {
      title,
      description,
      date,
      lang,
      ...(tags.length > 0 ? { tags } : {}),
      ...(authors.length > 0 ? { authors } : {}),
      ...(draft || archived ? { draft: true } : {}),
      ...(archived ? { archived: true } : {}),
    },
    body,
  }
}

export function toPostSummary({ name, path, sha, size, frontmatter }) {
  const status = computePostStatus(frontmatter)
  const slug = name.replace(/\.(md|mdx)$/i, '')

  return {
    id: name,
    slug,
    path,
    sha,
    size,
    title: String(frontmatter.title || slug),
    description: String(frontmatter.description || ''),
    date: String(frontmatter.date || ''),
    lang: String(frontmatter.lang || 'uz'),
    tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
    authors: Array.isArray(frontmatter.authors) ? frontmatter.authors : [],
    draft: status !== 'published',
    archived: status === 'archived',
    status,
  }
}
