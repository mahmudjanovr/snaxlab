import { requireAdmin } from '../../../_lib/auth-middleware.js'
import { createGitHubClient } from '../../../_lib/github.js'
import {
  buildMediaUrl,
  getMediaEnv,
  validateMediaKey,
} from '../../../_lib/media.js'
import { deleteMediaObject, headMediaObject } from '../../../_lib/r2.js'
import { HttpError, handleApiError, jsonResponse } from '../../../_lib/response.js'
import { parseJsonBody } from '../../../_lib/security.js'

const CONTENT_DIRS = ['src/content/blog', 'src/content/bookshelf']
const MAX_SCAN_DEPTH = 5

function resolveMediaKey(context) {
  const rawParam = context?.params?.key
  const segments = Array.isArray(rawParam) ? rawParam : [String(rawParam ?? '')]
  if (segments.length === 0 || (segments.length === 1 && !segments[0])) {
    throw new HttpError(400, 'INVALID_MEDIA_KEY', 'Media key is required.')
  }

  let decoded
  try {
    decoded = segments.map((seg) => decodeURIComponent(String(seg))).join('/')
  } catch {
    throw new HttpError(400, 'INVALID_MEDIA_KEY', 'Invalid media object key.')
  }

  return validateMediaKey(decoded)
}

async function collectContentFiles(github, dir, depth = 0) {
  let entries
  try {
    entries = await github.listDirectory(dir)
  } catch (error) {
    if (depth === 0 && error instanceof HttpError && error.status === 404) {
      return []
    }
    throw error
  }

  const filePaths = []
  for (const entry of entries) {
    if (entry.type === 'file' && /\.(md|mdx)$/i.test(entry.name)) {
      filePaths.push(entry.path)
    } else if (entry.type === 'dir') {
      if (depth >= MAX_SCAN_DEPTH) {
        throw new HttpError(
          502,
          'REFERENCE_SCAN_INCOMPLETE',
          'Content directory nesting exceeds maximum safe scan depth.',
        )
      }
      const nested = await collectContentFiles(github, entry.path, depth + 1)
      filePaths.push(...nested)
    }
  }

  return filePaths
}

async function findMediaReferences(github, key, mediaUrl) {
  const references = []

  for (const dir of CONTENT_DIRS) {
    const filePaths = await collectContentFiles(github, dir, 0)

    for (let i = 0; i < filePaths.length; i += 8) {
      const batch = filePaths.slice(i, i + 8)
      const files = await Promise.all(batch.map((path) => github.getFile(path)))
      for (const file of files) {
        if (file.content.includes(key) || file.content.includes(mediaUrl)) {
          references.push(file.path)
        }
      }
    }
  }

  return references
}

export async function onRequestDelete(context, { githubClient } = {}) {
  try {
    const { env } = await requireAdmin(context)
    const { bucket, publicUrl } = getMediaEnv(env)
    const key = resolveMediaKey(context)

    const input = await parseJsonBody(context.request, 8192)
    if (input.confirm !== true) {
      throw new HttpError(
        400,
        'CONFIRMATION_REQUIRED',
        'Explicit confirmation (confirm: true) is required to delete media.',
      )
    }

    const existing = await headMediaObject(bucket, key)
    if (!existing) {
      throw new HttpError(404, 'MEDIA_NOT_FOUND', 'Media object not found.')
    }

    const github = githubClient || createGitHubClient(env)
    const mediaUrl = buildMediaUrl(publicUrl, key)
    const references = await findMediaReferences(github, key, mediaUrl)

    if (references.length > 0) {
      throw new HttpError(
        409,
        'MEDIA_IN_USE',
        'Media is referenced by existing content and cannot be deleted.',
        { key, references },
      )
    }

    await deleteMediaObject(bucket, key)

    const stillPresent = await headMediaObject(bucket, key)
    if (stillPresent) {
      throw new HttpError(502, 'R2_STORAGE_ERROR', 'Media deletion could not be verified.')
    }

    return jsonResponse(200, {
      ok: true,
      deleted: key,
    })
  } catch (error) {
    return handleApiError(error)
  }
}
