import { requireAdmin } from '../../../_lib/auth-middleware.js'
import { createGitHubClient } from '../../../_lib/github.js'
import {
  BLOG_DIR,
  TRASH_DIR,
  parseMdx,
  serializeMdx,
  toPostSummary,
  validateExistingId,
  validatePostInput,
} from '../../../_lib/posts.js'
import { HttpError, handleApiError, jsonResponse } from '../../../_lib/response.js'
import { parseJsonBody } from '../../../_lib/security.js'

const MAX_UPDATE_BODY_BYTES = 256 * 1024
const LIFECYCLE_ACTIONS = new Set(['publish', 'unpublish', 'archive', 'restore'])

function resolvePostId(context) {
  const rawId = context?.params?.id
  return validateExistingId(rawId)
}

export async function onRequestGet(context, { githubClient } = {}) {
  try {
    const { env } = await requireAdmin(context, {
      checkOrigin: false,
      checkCsrf: false,
    })

    const id = resolvePostId(context)
    const filePath = `${BLOG_DIR}/${id}`
    const github = githubClient || createGitHubClient(env)
    const file = await github.getFile(filePath)
    const { frontmatter, body } = parseMdx(file.content)

    return jsonResponse(200, {
      ok: true,
      post: {
        ...toPostSummary({
          name: id,
          path: file.path,
          sha: file.sha,
          size: file.size,
          frontmatter,
        }),
        frontmatter,
        body,
        htmlUrl: file.htmlUrl,
      },
    })
  } catch (error) {
    return handleApiError(error)
  }
}

export async function onRequestPut(context, { githubClient } = {}) {
  try {
    const { env } = await requireAdmin(context)
    const id = resolvePostId(context)
    const filePath = `${BLOG_DIR}/${id}`
    const input = await parseJsonBody(context.request, MAX_UPDATE_BODY_BYTES)

    const sha = typeof input.sha === 'string' ? input.sha.trim() : ''
    if (!sha) {
      throw new HttpError(400, 'MISSING_SHA', 'The latest file SHA is required to update a post.')
    }

    const action =
      typeof input.action === 'string' ? input.action.trim().toLowerCase() : undefined
    if (action !== undefined && !LIFECYCLE_ACTIONS.has(action)) {
      throw new HttpError(400, 'INVALID_ACTION', `Unsupported lifecycle action "${action}".`)
    }

    const github = githubClient || createGitHubClient(env)
    const currentFile = await github.getFile(filePath)

    if (currentFile.sha !== sha) {
      throw new HttpError(
        409,
        'GITHUB_CONFLICT',
        'This post was modified elsewhere. Reload the latest version before saving.',
        {
          path: filePath,
          expectedSha: sha,
          latestSha: currentFile.sha,
        },
      )
    }

    const existing = parseMdx(currentFile.content)

    if (action === 'publish' && existing.frontmatter?.archived === true) {
      throw new HttpError(
        409,
        'POST_ARCHIVED',
        'Archived posts cannot be published directly. Restore the post to draft first.',
        {
          path: filePath,
          status: 'archived',
        },
      )
    }

    let nextFrontmatter
    let nextBody

    if (action && input.title === undefined && input.body === undefined) {
      // Pure lifecycle transition preserving existing content & metadata
      nextFrontmatter = { ...existing.frontmatter }
      nextBody = existing.body
    } else {
      const mergedInput = {
        title: input.title ?? existing.frontmatter.title,
        description: input.description ?? existing.frontmatter.description ?? '',
        date: input.date ?? existing.frontmatter.date,
        lang: input.lang ?? existing.frontmatter.lang ?? 'uz',
        tags: input.tags ?? existing.frontmatter.tags,
        authors: input.authors ?? existing.frontmatter.authors,
        draft: input.draft ?? existing.frontmatter.draft,
        archived: input.archived ?? existing.frontmatter.archived,
        body: input.body ?? existing.body,
      }
      const validated = validatePostInput(mergedInput, { isNew: false })
      nextFrontmatter = {
        ...existing.frontmatter,
        ...validated.frontmatter,
      }
      if (!validated.frontmatter.tags) delete nextFrontmatter.tags
      if (!validated.frontmatter.authors) delete nextFrontmatter.authors
      if (!validated.frontmatter.draft) delete nextFrontmatter.draft
      if (!validated.frontmatter.archived) delete nextFrontmatter.archived
      nextBody = validated.body
    }

    if (action === 'publish') {
      delete nextFrontmatter.draft
      delete nextFrontmatter.archived
    } else if (action === 'unpublish') {
      nextFrontmatter.draft = true
    } else if (action === 'archive') {
      nextFrontmatter.archived = true
      nextFrontmatter.draft = true
    } else if (action === 'restore') {
      delete nextFrontmatter.archived
      // Always restore as draft; never auto-publish
      nextFrontmatter.draft = true
    }

    const mdxContent = serializeMdx(nextFrontmatter, nextBody)
    const commitVerb =
      action === 'publish'
        ? 'Publish'
        : action === 'unpublish'
          ? 'Unpublish'
          : action === 'archive'
            ? 'Archive'
            : action === 'restore'
              ? 'Restore'
              : 'Update'

    const result = await github.putFile(filePath, {
      content: mdxContent,
      sha,
      message: `${commitVerb} blog post: ${nextFrontmatter.title || id}`,
    })

    return jsonResponse(200, {
      ok: true,
      post: {
        ...toPostSummary({
          name: id,
          path: result.path,
          sha: result.sha,
          size: mdxContent.length,
          frontmatter: nextFrontmatter,
        }),
        frontmatter: nextFrontmatter,
        body: nextBody,
      },
      commitUrl: result.commitUrl,
      deploymentPending: true,
    })
  } catch (error) {
    return handleApiError(error)
  }
}

export async function onRequestDelete(context, { githubClient } = {}) {
  try {
    const { env } = await requireAdmin(context)
    const id = resolvePostId(context)
    const filePath = `${BLOG_DIR}/${id}`
    const input = await parseJsonBody(context.request, 8192)

    if (input.confirm !== true) {
      throw new HttpError(
        400,
        'CONFIRMATION_REQUIRED',
        'Explicit confirmation (confirm: true) is required to permanently delete a post.',
      )
    }

    const sha = typeof input.sha === 'string' ? input.sha.trim() : ''
    if (!sha) {
      throw new HttpError(400, 'MISSING_SHA', 'The latest file SHA is required to delete a post.')
    }

    const github = githubClient || createGitHubClient(env)
    const currentFile = await github.getFile(filePath)

    if (currentFile.sha !== sha) {
      throw new HttpError(
        409,
        'GITHUB_CONFLICT',
        'This post was modified elsewhere. Reload the latest version before deleting.',
        {
          path: filePath,
          expectedSha: sha,
          latestSha: currentFile.sha,
        },
      )
    }

    // Write recoverable backup outside src/content/blog before permanent deletion
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backupPath = `${TRASH_DIR}/${timestamp}-${id}`
    const backupResult = await github.putFile(backupPath, {
      content: currentFile.content,
      message: `Backup blog post before delete: ${id}`,
    })

    const deleteResult = await github.deleteFile(filePath, {
      sha,
      message: `Delete blog post: ${id}`,
    })

    return jsonResponse(200, {
      ok: true,
      deleted: deleteResult.deleted,
      backupPath: backupResult.path,
      commitUrl: deleteResult.commitUrl,
      deploymentPending: true,
    })
  } catch (error) {
    return handleApiError(error)
  }
}
