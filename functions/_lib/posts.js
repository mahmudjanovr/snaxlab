import {
  ALLOWED_LANGUAGES,
  MAX_BODY_LENGTH,
  MdxParseError,
  NEW_SLUG_REGEX,
  checkStringList,
  parseMdxDocument,
  serializeMdxDocument,
  validateMdxMetadata,
} from '../../src/lib/mdx/index.js'
import { HttpError } from './response.js'

export { ALLOWED_LANGUAGES, MAX_BODY_LENGTH }

export const BLOG_DIR = 'src/content/blog'
export const TRASH_DIR = '.cms-trash/blog'
export const ALLOWED_STATUSES = new Set(['all', 'published', 'draft', 'archived'])

const EXISTING_FILENAME_REGEX = /^[^/\\<>:"|?*\x00-\x1f]+\.(?:md|mdx)$/

export function parseMdx(rawText) {
  try {
    const { frontmatter, body } = parseMdxDocument(rawText)
    return { frontmatter, body }
  } catch (error) {
    if (error instanceof MdxParseError) {
      throw new HttpError(400, 'INVALID_FRONTMATTER', error.message)
    }
    throw error
  }
}

export function serializeMdx(frontmatter, body) {
  return serializeMdxDocument({ frontmatter, body })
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
  let id
  try {
    id = decodeURIComponent(String(rawId ?? '').trim())
  } catch {
    throw new HttpError(400, 'INVALID_POST_ID', 'Invalid post identifier.')
  }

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
  const result = checkStringList(value, { maxItems, fieldName, fallback })
  if (!result.ok) {
    throw new HttpError(400, result.error.code, result.error.message)
  }
  return result.value
}

export function validatePostInput(input, { isNew = false } = {}) {
  const result = validateMdxMetadata(input, { isNew })
  if (!result.ok) {
    // Preserve exact HTTP status & priority order for server API errors
    const priorityOrder = ['title', 'description', 'body', 'lang', 'date', 'tags', 'authors', 'slug']
    let firstError = result.errors[0]
    for (const field of priorityOrder) {
      const found = result.errors.find((err) => err.field === field)
      if (found) {
        firstError = found
        break
      }
    }
    const status = firstError.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400
    throw new HttpError(status, firstError.code, firstError.message)
  }
  return result.data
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
