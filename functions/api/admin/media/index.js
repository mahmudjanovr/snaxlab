import { requireAdmin } from '../../../_lib/auth-middleware.js'
import {
  MAX_MEDIA_BYTES,
  MEDIA_KEY_PREFIX,
  buildMediaMetadata,
  buildMediaUrl,
  computeSha256Hex,
  generateMediaKey,
  getMediaEnv,
  validateImageFile,
} from '../../../_lib/media.js'
import { listMediaObjects, putMediaObject } from '../../../_lib/r2.js'
import { HttpError, handleApiError, jsonResponse } from '../../../_lib/response.js'

const MAX_MULTIPART_OVERHEAD_BYTES = 128 * 1024
const MAX_MULTIPART_REQUEST_BYTES = MAX_MEDIA_BYTES + MAX_MULTIPART_OVERHEAD_BYTES

async function parseBoundedMultipart(request, maxBytes) {
  const contentType = request.headers.get('Content-Type') || ''
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be multipart/form-data.')
  }

  const contentLengthHeader = request.headers.get('Content-Length')
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader)
    if (!Number.isFinite(contentLength) || contentLength < 0) {
      throw new HttpError(400, 'INVALID_CONTENT_LENGTH', 'Invalid Content-Length header.')
    }
    if (contentLength > maxBytes) {
      throw new HttpError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Multipart upload exceeds the maximum allowed request size.',
      )
    }
  }

  if (!request.body) {
    throw new HttpError(400, 'INVALID_MULTIPART', 'Missing multipart request body.')
  }

  let totalBytes = 0
  const limiter = new TransformStream({
    transform(chunk, controller) {
      totalBytes += chunk.byteLength
      if (totalBytes > maxBytes) {
        controller.error(
          new HttpError(
            413,
            'PAYLOAD_TOO_LARGE',
            'Multipart upload exceeds the maximum allowed request size.',
          ),
        )
        return
      }
      controller.enqueue(chunk)
    },
  })

  const boundedStream = request.body.pipeThrough(limiter)

  try {
    return await new Response(boundedStream, {
      headers: { 'Content-Type': contentType },
    }).formData()
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (error?.cause instanceof HttpError) throw error.cause
    throw new HttpError(400, 'INVALID_MULTIPART', 'Malformed multipart/form-data request.')
  }
}

export async function onRequestGet(context) {
  try {
    const { env } = await requireAdmin(context, {
      checkOrigin: false,
      checkCsrf: false,
    })

    const { bucket, publicUrl } = getMediaEnv(env)
    const url = new URL(context.request.url)

    const limitParam = url.searchParams.get('limit')
    const limit = limitParam === null ? 24 : Number(limitParam)
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new HttpError(400, 'INVALID_QUERY', 'limit must be an integer between 1 and 50.')
    }

    const cursorParam = url.searchParams.get('cursor')
    let cursor
    if (cursorParam !== null && cursorParam !== '') {
      if (cursorParam.length > 512 || /[\x00-\x1f\x7f]/.test(cursorParam)) {
        throw new HttpError(400, 'INVALID_QUERY', 'Invalid pagination cursor.')
      }
      cursor = cursorParam
    }

    const q = (url.searchParams.get('q') || '').trim().toLowerCase()

    const result = await listMediaObjects(bucket, {
      prefix: MEDIA_KEY_PREFIX,
      cursor,
      limit,
    })

    let items = result.objects.map((obj) => ({
      key: obj.key,
      url: buildMediaUrl(publicUrl, obj.key),
      size: obj.size,
      mimeType: obj.httpMetadata?.contentType || null,
      uploadedAt:
        obj.customMetadata?.uploadedAt ||
        (obj.uploaded instanceof Date ? obj.uploaded.toISOString() : null),
      alt: obj.customMetadata?.alt || '',
      caption: obj.customMetadata?.caption || '',
      originalName: obj.customMetadata?.originalName || '',
    }))

    if (q) {
      items = items.filter((item) => {
        const haystack = [item.key, item.originalName, item.alt, item.caption]
          .join(' ')
          .toLowerCase()
        return haystack.includes(q)
      })
    }

    return jsonResponse(200, {
      ok: true,
      items,
      cursor: result.cursor,
      truncated: result.truncated,
    })
  } catch (error) {
    return handleApiError(error)
  }
}

export async function onRequestPost(context) {
  try {
    const { env } = await requireAdmin(context)
    const { bucket, publicUrl } = getMediaEnv(env)

    const formData = await parseBoundedMultipart(
      context.request,
      MAX_MULTIPART_REQUEST_BYTES,
    )

    const file = formData.get('file')
    if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
      throw new HttpError(400, 'MISSING_FILE', 'A file field is required.')
    }

    if (typeof file.size === 'number') {
      if (file.size === 0) {
        throw new HttpError(400, 'EMPTY_FILE', 'Uploaded file is empty.')
      }
      if (file.size > MAX_MEDIA_BYTES) {
        throw new HttpError(
          413,
          'PAYLOAD_TOO_LARGE',
          'Uploaded file exceeds the 10 MiB size limit.',
        )
      }
    }

    const arrayBuffer = await file.arrayBuffer()
    const { bytes, size, mimeType, extension } = validateImageFile(arrayBuffer)
    const sha256 = await computeSha256Hex(bytes)
    const key = generateMediaKey(extension)

    const alt = formData.get('alt')
    const caption = formData.get('caption')
    const metadata = buildMediaMetadata({
      originalName: typeof file.name === 'string' ? file.name : 'upload',
      alt: typeof alt === 'string' ? alt : '',
      caption: typeof caption === 'string' ? caption : '',
      sha256,
    })

    await putMediaObject(bucket, {
      key,
      body: bytes,
      contentType: mimeType,
      metadata,
      overwrite: false,
    })

    return jsonResponse(201, {
      ok: true,
      media: {
        key,
        url: buildMediaUrl(publicUrl, key),
        size,
        mimeType,
        ...metadata,
      },
    })
  } catch (error) {
    return handleApiError(error)
  }
}
