import { MEDIA_KEY_PREFIX, validateMediaKey } from './media.js'
import { HttpError } from './response.js'

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'

export async function putMediaObject(
  bucket,
  { key, body, contentType, metadata = {}, overwrite = false },
) {
  const validKey = validateMediaKey(key)

  try {
    if (!overwrite) {
      const existing = await bucket.head(validKey)
      if (existing) {
        throw new HttpError(409, 'MEDIA_ALREADY_EXISTS', 'Media object already exists.')
      }
    }

    const putOptions = {
      httpMetadata: {
        contentType,
        cacheControl: IMMUTABLE_CACHE_CONTROL,
      },
      customMetadata: metadata,
      ...(overwrite ? {} : { onlyIf: { etagDoesNotMatch: '*' } }),
    }

    const result = await bucket.put(validKey, body, putOptions)
    if (!result) {
      throw new HttpError(409, 'MEDIA_ALREADY_EXISTS', 'Media object already exists.')
    }

    return {
      key: result.key || validKey,
      size: result.size,
      etag: result.etag || null,
      httpMetadata: result.httpMetadata || putOptions.httpMetadata,
      customMetadata: result.customMetadata || metadata,
    }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(502, 'R2_STORAGE_ERROR', 'Failed to store media object.')
  }
}

export async function getMediaObject(bucket, key) {
  const validKey = validateMediaKey(key)
  try {
    return (await bucket.get(validKey)) || null
  } catch {
    throw new HttpError(502, 'R2_STORAGE_ERROR', 'Failed to read media object.')
  }
}

export async function headMediaObject(bucket, key) {
  const validKey = validateMediaKey(key)
  try {
    return (await bucket.head(validKey)) || null
  } catch {
    throw new HttpError(502, 'R2_STORAGE_ERROR', 'Failed to inspect media object.')
  }
}

export async function listMediaObjects(
  bucket,
  { prefix = MEDIA_KEY_PREFIX, cursor = undefined, limit = 24 } = {},
) {
  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 24))
  try {
    const result = await bucket.list({
      prefix,
      cursor,
      limit: safeLimit,
      include: ['httpMetadata', 'customMetadata'],
    })
    return {
      objects: Array.isArray(result?.objects) ? result.objects : [],
      truncated: Boolean(result?.truncated),
      cursor: result?.cursor || null,
    }
  } catch {
    throw new HttpError(502, 'R2_STORAGE_ERROR', 'Failed to list media objects.')
  }
}

export async function deleteMediaObject(bucket, key) {
  const validKey = validateMediaKey(key)
  try {
    await bucket.delete(validKey)
    return { deleted: validKey }
  } catch {
    throw new HttpError(502, 'R2_STORAGE_ERROR', 'Failed to delete media object.')
  }
}
