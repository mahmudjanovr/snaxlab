import { requireAdmin } from '../../../_lib/auth-middleware.js'
import { createGitHubClient } from '../../../_lib/github.js'
import {
  ALLOWED_STATUSES,
  BLOG_DIR,
  parseMdx,
  serializeMdx,
  toPostSummary,
  validatePostInput,
} from '../../../_lib/posts.js'
import { HttpError, handleApiError, jsonResponse } from '../../../_lib/response.js'
import { parseJsonBody } from '../../../_lib/security.js'

const MAX_CREATE_BODY_BYTES = 256 * 1024
export const MAX_CONCURRENT_GITHUB_READS = 4

async function loadPostSummariesBounded(mdxEntries, github, concurrency = MAX_CONCURRENT_GITHUB_READS) {
  const loaded = []
  const batchSize = Math.max(1, Math.min(5, concurrency))

  for (let i = 0; i < mdxEntries.length; i += batchSize) {
    const batch = mdxEntries.slice(i, i + batchSize)
    const settled = await Promise.allSettled(
      batch.map(async (entry) => {
        const file = await github.getFile(entry.path)
        const { frontmatter } = parseMdx(file.content)
        return toPostSummary({
          name: entry.name,
          path: entry.path,
          sha: file.sha,
          size: file.size,
          frontmatter,
        })
      }),
    )

    const firstRejected = settled.find((result) => result.status === 'rejected')
    if (firstRejected) {
      throw firstRejected.reason
    }

    for (const result of settled) {
      loaded.push(result.value)
    }
  }

  return loaded
}

export async function onRequestGet(context, { githubClient } = {}) {
  try {
    const { env } = await requireAdmin(context, {
      checkOrigin: false,
      checkCsrf: false,
    })

    const url = new URL(context.request.url)
    const pageRaw = Number(url.searchParams.get('page') || '1')
    const limitRaw = Number(url.searchParams.get('limit') || '20')
    const q = (url.searchParams.get('q') || '').trim().toLowerCase()
    const status = (url.searchParams.get('status') || 'all').trim().toLowerCase()
    const sort = (url.searchParams.get('sort') || 'date_desc').trim().toLowerCase()

    if (!Number.isInteger(pageRaw) || pageRaw < 1) {
      throw new HttpError(400, 'INVALID_QUERY', 'page must be a positive integer.')
    }
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 50) {
      throw new HttpError(400, 'INVALID_QUERY', 'limit must be an integer between 1 and 50.')
    }
    if (!ALLOWED_STATUSES.has(status)) {
      throw new HttpError(400, 'INVALID_QUERY', 'Invalid status filter.')
    }

    const github = githubClient || createGitHubClient(env)
    const entries = await github.listDirectory(BLOG_DIR)
    const mdxEntries = entries.filter(
      (entry) => entry.type === 'file' && /\.(md|mdx)$/i.test(entry.name),
    )

    const loaded = await loadPostSummariesBounded(mdxEntries, github)

    const counts = {
      all: loaded.length,
      published: loaded.filter((p) => p.status === 'published').length,
      draft: loaded.filter((p) => p.status === 'draft').length,
      archived: loaded.filter((p) => p.status === 'archived').length,
    }

    let filtered = loaded
    if (status !== 'all') {
      filtered = filtered.filter((post) => post.status === status)
    }

    if (q) {
      filtered = filtered.filter((post) => {
        const haystack = [
          post.title,
          post.description,
          post.slug,
          post.id,
          ...post.tags,
        ]
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
    }

    filtered.sort((a, b) => {
      if (sort === 'date_asc') return a.date.localeCompare(b.date)
      if (sort === 'title_asc') return a.title.localeCompare(b.title)
      if (sort === 'title_desc') return b.title.localeCompare(a.title)
      return b.date.localeCompare(a.date)
    })

    const total = filtered.length
    const totalPages = Math.max(1, Math.ceil(total / limitRaw))
    const offset = (pageRaw - 1) * limitRaw
    const items = filtered.slice(offset, offset + limitRaw)

    return jsonResponse(200, {
      ok: true,
      items,
      counts,
      pagination: {
        page: pageRaw,
        limit: limitRaw,
        total,
        totalPages,
      },
    })
  } catch (error) {
    return handleApiError(error)
  }
}

export async function onRequestPost(context, { githubClient } = {}) {
  try {
    const { env } = await requireAdmin(context)
    const input = await parseJsonBody(context.request, MAX_CREATE_BODY_BYTES)
    const { slug, frontmatter, body } = validatePostInput(input, { isNew: true })

    const filename = `${slug}-${frontmatter.lang}.mdx`
    const filePath = `${BLOG_DIR}/${filename}`
    const github = githubClient || createGitHubClient(env)

    const existingSha = await github.getFileSha(filePath)
    if (existingSha) {
      throw new HttpError(409, 'POST_ALREADY_EXISTS', `A post already exists at ${filePath}.`, {
        path: filePath,
        latestSha: existingSha,
      })
    }

    const mdxContent = serializeMdx(frontmatter, body)
    let result
    try {
      result = await github.putFile(filePath, {
        content: mdxContent,
        message: `Create blog post: ${frontmatter.title}`,
      })
    } catch (error) {
      if (
        error instanceof HttpError &&
        error.status === 422 &&
        /(sha|already exists)/i.test(error.message)
      ) {
        const latestSha = await github.getFileSha(filePath).catch(() => null)
        throw new HttpError(409, 'POST_ALREADY_EXISTS', `A post already exists at ${filePath}.`, {
          path: filePath,
          latestSha,
        })
      }
      throw error
    }

    return jsonResponse(201, {
      ok: true,
      post: {
        ...toPostSummary({
          name: filename,
          path: result.path,
          sha: result.sha,
          size: mdxContent.length,
          frontmatter,
        }),
        body,
      },
      commitUrl: result.commitUrl,
      deploymentPending: true,
    })
  } catch (error) {
    return handleApiError(error)
  }
}
