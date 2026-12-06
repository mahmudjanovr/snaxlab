export const MEDIA_PAGE_LIMIT = 24

function toNonNegativeInt(value, fallback = 0) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return fallback
  return Math.trunc(num)
}

export function formatBytes(bytes) {
  const size = toNonNegativeInt(bytes, 0)
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(2)} MB`
}

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
])

export function isImageMediaItem(mimeType, key = '') {
  if (typeof mimeType === 'string' && mimeType.trim()) {
    return ALLOWED_IMAGE_MIME_TYPES.has(mimeType.trim().toLowerCase())
  }
  return /\.(jpg|jpeg|png|webp|gif|avif)$/i.test(String(key || ''))
}

export function normalizeMediaItem(rawItem, index = 0) {
  const record = rawItem && typeof rawItem === 'object' ? rawItem : {}
  const key = typeof record.key === 'string' && record.key ? record.key : `media-${index}`
  const url = typeof record.url === 'string' ? record.url : ''
  const size = toNonNegativeInt(record.size, 0)
  const mimeType = typeof record.mimeType === 'string' && record.mimeType ? record.mimeType : null
  const uploadedAt =
    typeof record.uploadedAt === 'string' && record.uploadedAt ? record.uploadedAt : null
  const alt = typeof record.alt === 'string' ? record.alt : ''
  const caption = typeof record.caption === 'string' ? record.caption : ''
  const originalName = typeof record.originalName === 'string' ? record.originalName : ''

  return {
    key,
    url,
    size,
    mimeType,
    uploadedAt,
    alt,
    caption,
    originalName,
    isImage: isImageMediaItem(mimeType, key),
  }
}

export function normalizeMediaListPayload(payload) {
  if (!payload || typeof payload !== 'object' || payload.ok === false) {
    throw new Error('Received an invalid media response.')
  }
  if (!Array.isArray(payload.items)) {
    throw new Error('Media response is missing items.')
  }

  return {
    items: payload.items.map((item, idx) => normalizeMediaItem(item, idx)),
    cursor: typeof payload.cursor === 'string' && payload.cursor ? payload.cursor : null,
    truncated: Boolean(payload.truncated),
  }
}

export function createInitialUploadState() {
  return {
    isUploading: false,
    percent: null,
    loaded: 0,
    total: 0,
    fileName: '',
    error: null,
  }
}

export function createInitialMediaState() {
  return {
    status: 'loading',
    q: '',
    items: [],
    cursor: null,
    truncated: false,
    isLoadingMore: false,
    isRefreshing: false,
    upload: createInitialUploadState(),
    deleteTarget: null,
    isDeleting: false,
    inUseConflict: null,
    notice: null,
    error: null,
  }
}

function mergeUniqueByKey(existing, incoming, { prepend = false } = {}) {
  const seen = new Set()
  const ordered = prepend ? [...incoming, ...existing] : [...existing, ...incoming]
  const result = []
  for (const item of ordered) {
    if (!item?.key || seen.has(item.key)) continue
    seen.add(item.key)
    result.push(item)
  }
  return result
}

export function mediaReducer(state, action) {
  switch (action.type) {
    case 'SET_SEARCH_QUERY':
      return {
        ...state,
        q: String(action.q ?? '').trim(),
        error: null,
      }

    case 'LOAD_START':
      return {
        ...state,
        status: state.status === 'success' || state.status === 'empty' ? state.status : 'loading',
        isRefreshing: true,
        error: null,
      }

    case 'LOAD_SUCCESS': {
      const { items, cursor, truncated } = action.payload
      return {
        ...state,
        status: items.length === 0 ? 'empty' : 'success',
        items,
        cursor,
        truncated,
        isRefreshing: false,
        isLoadingMore: false,
        error: null,
      }
    }

    case 'LOAD_MORE_START':
      return {
        ...state,
        isLoadingMore: true,
        error: null,
      }

    case 'LOAD_MORE_SUCCESS': {
      const { items, cursor, truncated } = action.payload
      const merged = mergeUniqueByKey(state.items, items)
      return {
        ...state,
        status: merged.length === 0 ? 'empty' : 'success',
        items: merged,
        cursor,
        truncated,
        isLoadingMore: false,
        error: null,
      }
    }

    case 'LOAD_ERROR':
      return {
        ...state,
        status: state.items.length > 0 ? state.status : 'error',
        isRefreshing: false,
        isLoadingMore: false,
        error: action.error || 'Unable to load media.',
      }

    case 'UPLOAD_START':
      return {
        ...state,
        upload: {
          isUploading: true,
          percent: null,
          loaded: 0,
          total: action.total || 0,
          fileName: action.fileName || '',
          error: null,
        },
        error: null,
      }

    case 'UPLOAD_PROGRESS':
      return {
        ...state,
        upload: {
          ...state.upload,
          percent: action.percent === undefined ? state.upload.percent : action.percent,
          loaded: action.loaded ?? state.upload.loaded,
          total: action.total ?? state.upload.total,
        },
      }

    case 'UPLOAD_SUCCESS': {
      const merged = mergeUniqueByKey(state.items, [action.item], { prepend: true })
      return {
        ...state,
        status: 'success',
        items: merged,
        upload: createInitialUploadState(),
        notice: action.message || `Uploaded "${action.item.originalName || action.item.key}".`,
      }
    }

    case 'UPLOAD_ABORTED':
      return {
        ...state,
        upload: createInitialUploadState(),
        notice: 'Upload cancelled.',
      }

    case 'UPLOAD_ERROR':
      return {
        ...state,
        upload: {
          ...createInitialUploadState(),
          error: action.error || 'Media upload failed.',
        },
      }

    case 'OPEN_DELETE_DIALOG':
      return {
        ...state,
        deleteTarget: action.item,
        isDeleting: false,
        inUseConflict: null,
        error: null,
      }

    case 'CLOSE_DELETE_DIALOG':
      return {
        ...state,
        deleteTarget: null,
        isDeleting: false,
      }

    case 'DELETE_START':
      return {
        ...state,
        isDeleting: true,
        inUseConflict: null,
        error: null,
      }

    case 'DELETE_SUCCESS': {
      const remaining = state.items.filter((item) => item.key !== action.key)
      return {
        ...state,
        items: remaining,
        status: remaining.length === 0 && !state.truncated ? 'empty' : state.status,
        deleteTarget: null,
        isDeleting: false,
        inUseConflict: null,
        notice: `Deleted "${action.key}".`,
      }
    }

    case 'DELETE_IN_USE':
      return {
        ...state,
        deleteTarget: null,
        isDeleting: false,
        inUseConflict: {
          key: action.key,
          message:
            action.message || 'Media is referenced by existing content and cannot be deleted.',
          references: Array.isArray(action.references) ? action.references : [],
        },
      }

    case 'DELETE_ERROR':
      return {
        ...state,
        deleteTarget: null,
        isDeleting: false,
        error: action.error || 'Unable to delete media.',
      }

    case 'SET_NOTICE':
      return {
        ...state,
        notice: action.message || null,
      }

    case 'CLEAR_NOTICE':
      return {
        ...state,
        notice: null,
      }

    case 'CLEAR_CONFLICT':
      return {
        ...state,
        inUseConflict: null,
      }

    case 'CLEAR_ERROR':
      return {
        ...state,
        error: null,
      }

    default:
      return state
  }
}

export async function loadMediaList(
  api,
  dispatch,
  { q = '', cursor = null, append = false, limit = MEDIA_PAGE_LIMIT } = {},
  { onSessionExpired, isStale } = {},
) {
  dispatch({ type: append ? 'LOAD_MORE_START' : 'LOAD_START' })

  try {
    const response = await api.listMedia({
      limit,
      cursor: append ? cursor : undefined,
      q: String(q || '').trim() || undefined,
    })

    if (isStale?.()) return { ok: false, stale: true }

    const normalized = normalizeMediaListPayload(response)
    dispatch({
      type: append ? 'LOAD_MORE_SUCCESS' : 'LOAD_SUCCESS',
      payload: normalized,
    })
    return { ok: true, data: normalized }
  } catch (error) {
    if (isStale?.()) return { ok: false, stale: true }

    if (error && error.status === 401) {
      onSessionExpired?.('Your session has expired. Please sign in again.')
      return { ok: false, unauthorized: true }
    }

    const message = error?.message || 'Unable to load media.'
    dispatch({ type: 'LOAD_ERROR', error: message })
    return { ok: false, error: message }
  }
}

export async function uploadMediaFile(
  api,
  dispatch,
  { file, alt = '', caption = '', signal } = {},
  { onSessionExpired, isCancelled } = {},
) {
  if (!file) {
    const message = 'Please choose an image file to upload.'
    dispatch({ type: 'UPLOAD_ERROR', error: message })
    return { ok: false, error: message }
  }

  dispatch({
    type: 'UPLOAD_START',
    fileName: typeof file.name === 'string' ? file.name : 'upload',
    total: typeof file.size === 'number' ? file.size : 0,
  })

  try {
    const result = await api.uploadMedia({
      file,
      alt,
      caption,
      signal,
      onProgress: (progress) => {
        if (isCancelled?.()) return
        dispatch({
          type: 'UPLOAD_PROGRESS',
          percent: progress.percent,
          loaded: progress.loaded,
          total: progress.total,
        })
      },
    })

    if (isCancelled?.()) return { ok: false, cancelled: true }

    if (!result || result.ok === false || !result.media) {
      throw new Error('Server returned an invalid upload response.')
    }

    const item = normalizeMediaItem(result.media)
    dispatch({
      type: 'UPLOAD_SUCCESS',
      item,
      message: `Uploaded "${item.originalName || item.key}".`,
    })
    return { ok: true, item }
  } catch (error) {
    if (isCancelled?.()) return { ok: false, cancelled: true }

    if (error && error.code === 'UPLOAD_ABORTED') {
      dispatch({ type: 'UPLOAD_ABORTED' })
      return { ok: false, aborted: true }
    }

    if (error && error.status === 401) {
      dispatch({ type: 'UPLOAD_ERROR', error: 'Session expired.' })
      onSessionExpired?.('Your session has expired. Please sign in again.')
      return { ok: false, unauthorized: true }
    }

    const message = error?.message || 'Media upload failed.'
    dispatch({ type: 'UPLOAD_ERROR', error: message })
    return { ok: false, error: message }
  }
}

export async function confirmDeleteMedia(
  api,
  dispatch,
  { item } = {},
  { onSessionExpired, isCancelled } = {},
) {
  if (!item?.key) {
    dispatch({ type: 'DELETE_ERROR', error: 'Missing media key.' })
    return { ok: false }
  }

  dispatch({ type: 'DELETE_START' })

  try {
    await api.deleteMedia(item.key, { confirm: true })
    if (isCancelled?.()) return { ok: false, cancelled: true }

    dispatch({ type: 'DELETE_SUCCESS', key: item.key })
    return { ok: true }
  } catch (error) {
    if (isCancelled?.()) return { ok: false, cancelled: true }

    if (error && error.status === 401) {
      dispatch({ type: 'CLOSE_DELETE_DIALOG' })
      onSessionExpired?.('Your session has expired. Please sign in again.')
      return { ok: false, unauthorized: true }
    }

    if (error && (error.status === 409 || error.code === 'MEDIA_IN_USE')) {
      dispatch({
        type: 'DELETE_IN_USE',
        key: item.key,
        message: error.message,
        references: error.details?.references,
      })
      return { ok: false, inUse: true }
    }

    const message = error?.message || 'Unable to delete media.'
    dispatch({ type: 'DELETE_ERROR', error: message })
    return { ok: false, error: message }
  }
}
