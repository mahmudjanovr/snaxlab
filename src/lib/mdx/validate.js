import { MdxParseError, parseMdxDocument } from './codec.js'

export const ALLOWED_LANGUAGES = new Set(['uz'])
export const MAX_BODY_LENGTH = 200_000
export const NEW_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/

export function isValidIsoCalendarDate(date) {
  if (typeof date !== 'string' || !ISO_DATE_REGEX.test(date)) {
    return false
  }
  const parsed = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

export function parseCodeFenceLine(line) {
  const match = String(line ?? '').match(/^[ \t]{0,3}(```+|~~~+)(.*)$/)
  if (!match) return null
  const marker = match[1]
  return {
    char: marker[0],
    length: marker.length,
    info: match[2].trim(),
  }
}

export function isClosingFence(fence, openFence) {
  return (
    Boolean(fence && openFence) &&
    fence.char === openFence.char &&
    fence.length >= openFence.length &&
    fence.info === ''
  )
}

export function checkStringList(value, { maxItems, fieldName, fallback = undefined }) {
  if (value === undefined) return { ok: true, value: fallback }

  let list
  if (Array.isArray(value)) {
    list = value.map((item) => String(item ?? '').trim()).filter(Boolean)
  } else if (typeof value === 'string') {
    list = value
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  } else {
    return {
      ok: false,
      error: {
        field: fieldName,
        code: 'INVALID_FRONTMATTER',
        message: `${fieldName} must be an array or comma-separated string.`,
      },
    }
  }

  if (list.length > maxItems) {
    return {
      ok: false,
      error: {
        field: fieldName,
        code: 'INVALID_FRONTMATTER',
        message: `${fieldName} cannot exceed ${maxItems} items.`,
      },
    }
  }

  return { ok: true, value: list }
}

export function validateMdxBody(rawBody) {
  const errors = []
  const diagnostics = []
  const normalized = String(rawBody ?? '').replace(/\r\n/g, '\n')
  const trimmed = normalized.trim()

  if (!trimmed) {
    errors.push({
      field: 'body',
      code: 'INVALID_FRONTMATTER',
      message: 'Article body is required.',
    })
  } else if (trimmed.length > MAX_BODY_LENGTH) {
    errors.push({
      field: 'body',
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Article body exceeds 200,000 characters.',
    })
  }

  // Non-blocking diagnostic check for unclosed fenced code blocks
  let openFence = null
  for (const line of normalized.split('\n')) {
    const fence = parseCodeFenceLine(line)
    if (!fence) continue
    if (!openFence) {
      openFence = fence
    } else if (isClosingFence(fence, openFence)) {
      openFence = null
    }
  }
  if (openFence) {
    diagnostics.push({
      field: 'body',
      code: 'UNCLOSED_CODE_FENCE',
      severity: 'warning',
      message: 'A fenced code block appears to be unclosed.',
    })
  }

  return {
    ok: errors.length === 0,
    errors,
    diagnostics,
    body: trimmed,
  }
}

export function validateMdxMetadata(input = {}, { isNew = false } = {}) {
  const errors = []

  const title = String(input.title ?? '').trim()
  if (!title || title.length > 120) {
    errors.push({
      field: 'title',
      code: 'INVALID_FRONTMATTER',
      message: 'Title is required and must be at most 120 characters.',
    })
  }

  const description = String(input.description ?? '').trim()
  if (description.length > 240) {
    errors.push({
      field: 'description',
      code: 'INVALID_FRONTMATTER',
      message: 'Description must be at most 240 characters.',
    })
  }

  const lang = String(input.lang ?? 'uz').trim().toLowerCase()
  if (!ALLOWED_LANGUAGES.has(lang)) {
    errors.push({
      field: 'lang',
      code: 'INVALID_LANGUAGE',
      message: `Unsupported language "${lang}". Allowed languages: ${Array.from(ALLOWED_LANGUAGES).join(', ')}.`,
    })
  }

  const date = input.date
    ? String(input.date).trim()
    : new Date().toISOString().slice(0, 10)
  if (!isValidIsoCalendarDate(date)) {
    errors.push({
      field: 'date',
      code: 'INVALID_FRONTMATTER',
      message: 'Date must be a valid YYYY-MM-DD string.',
    })
  }

  const tagsResult = checkStringList(input.tags, {
    maxItems: 12,
    fieldName: 'tags',
    fallback: [],
  })
  if (!tagsResult.ok) errors.push(tagsResult.error)

  const authorsResult = checkStringList(input.authors, {
    maxItems: 6,
    fieldName: 'authors',
    fallback: ['enscribe'],
  })
  if (!authorsResult.ok) errors.push(authorsResult.error)

  let slug
  if (isNew) {
    slug = String(input.slug ?? '').trim().toLowerCase()
    if (!slug || slug.length > 100 || !NEW_SLUG_REGEX.test(slug)) {
      errors.push({
        field: 'slug',
        code: 'INVALID_SLUG',
        message:
          'Slug must contain only lowercase letters, numbers, and hyphens (e.g. my-post).',
      })
    }
  }

  const bodyResult = validateMdxBody(input.body)
  errors.push(...bodyResult.errors)

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      diagnostics: bodyResult.diagnostics,
      data: null,
    }
  }

  const draft = input.draft !== undefined ? Boolean(input.draft) : isNew
  const archived = Boolean(input.archived)
  const tags = tagsResult.value
  const authors = authorsResult.value

  return {
    ok: true,
    errors: [],
    diagnostics: bodyResult.diagnostics,
    data: {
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
      body: bodyResult.body,
    },
  }
}

export function validateMdxDocument(rawText, { isNew = false, slug } = {}) {
  let parsed
  try {
    parsed = parseMdxDocument(rawText)
  } catch (error) {
    const code = error instanceof MdxParseError ? error.code : 'INVALID_FRONTMATTER'
    return {
      ok: false,
      errors: [{ field: 'frontmatter', code, message: error.message }],
      diagnostics: [],
      data: null,
    }
  }

  return validateMdxMetadata(
    {
      ...parsed.frontmatter,
      ...(slug !== undefined ? { slug } : {}),
      body: parsed.body,
    },
    { isNew },
  )
}
