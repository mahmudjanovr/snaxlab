const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export class AdminApiError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message)
    this.name = 'AdminApiError'
    this.status = status
    this.code = code
    this.details = details
  }
}

function buildUrl(path, query) {
  if (!query || typeof query !== 'object') {
    return path
  }

  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue
    params.set(key, String(value))
  }

  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

function encodeMediaKeyPath(key) {
  return String(key ?? '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function normalizeErrorPayload(status, payload, fallbackMessage) {
  const errObj = payload && typeof payload === 'object' ? payload.error : null
  const code =
    errObj && typeof errObj.code === 'string' && errObj.code
      ? errObj.code
      : status === 401
        ? 'UNAUTHORIZED'
        : status === 409
          ? 'CONFLICT'
          : status === 413
            ? 'PAYLOAD_TOO_LARGE'
            : 'HTTP_ERROR'

  const message =
    errObj && typeof errObj.message === 'string' && errObj.message
      ? errObj.message
      : fallbackMessage || `Request failed with status ${status}.`

  return new AdminApiError(status, code, message, errObj?.details)
}

export function createAdminApiClient({
  fetchImpl = (...args) => globalThis.fetch(...args),
  xhrFactory = () => new globalThis.XMLHttpRequest(),
} = {}) {
  async function request(path, { method = 'GET', query, body, headers = {} } = {}) {
    const upperMethod = method.toUpperCase()
    const url = buildUrl(path, query)
    const requestHeaders = { ...headers }

    if (MUTATING_METHODS.has(upperMethod)) {
      requestHeaders['X-Requested-With'] = 'fetch'
    }

    let requestBody = body
    if (body !== undefined && body !== null && !(body instanceof FormData) && typeof body !== 'string') {
      requestHeaders['Content-Type'] = 'application/json'
      requestBody = JSON.stringify(body)
    }

    let response
    try {
      response = await fetchImpl(url, {
        method: upperMethod,
        credentials: 'same-origin',
        headers: requestHeaders,
        body: upperMethod === 'GET' || upperMethod === 'HEAD' ? undefined : requestBody,
      })
    } catch {
      throw new AdminApiError(0, 'NETWORK_ERROR', 'Network request failed. Check your connection.')
    }

    let payload = null
    try {
      payload = await response.json()
    } catch {
      if (!response.ok) {
        throw normalizeErrorPayload(response.status, null)
      }
      throw new AdminApiError(
        response.status,
        'INVALID_RESPONSE',
        'Server returned an invalid JSON response.',
      )
    }

    if (!response.ok || (payload && payload.ok === false)) {
      throw normalizeErrorPayload(response.status, payload)
    }

    return payload
  }

  function uploadMedia({ file, alt = '', caption = '', onProgress, signal } = {}) {
    if (signal?.aborted) {
      return Promise.reject(new AdminApiError(0, 'UPLOAD_ABORTED', 'Media upload was aborted.'))
    }

    const formData = new FormData()
    formData.append('file', file)
    if (alt) formData.append('alt', String(alt))
    if (caption) formData.append('caption', String(caption))

    return new Promise((resolve, reject) => {
      const xhr = xhrFactory()
      let settled = false

      const onAbortSignal = () => {
        if (settled) return
        if (typeof xhr.abort === 'function') {
          xhr.abort()
        }
        settleReject(new AdminApiError(0, 'UPLOAD_ABORTED', 'Media upload was aborted.'))
      }

      const cleanup = () => {
        if (signal && typeof signal.removeEventListener === 'function') {
          signal.removeEventListener('abort', onAbortSignal)
        }
      }

      const settleResolve = (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      }

      const settleReject = (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }

      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbortSignal, { once: true })
      }

      xhr.open('POST', '/api/admin/media', true)
      xhr.withCredentials = true
      xhr.setRequestHeader('X-Requested-With', 'fetch')

      if (xhr.upload && typeof onProgress === 'function') {
        xhr.upload.onprogress = (event) => {
          const loaded = Number(event?.loaded || 0)
          const total = Number(event?.total || 0)
          const computable = Boolean(event?.lengthComputable && total > 0)
          const percent = computable ? Math.min(100, Math.round((loaded / total) * 100)) : null
          onProgress({ loaded, total, percent, lengthComputable: computable })
        }
      }

      xhr.onload = () => {
        let payload = null
        try {
          payload = JSON.parse(xhr.responseText ?? '')
        } catch {
          settleReject(
            xhr.status >= 200 && xhr.status < 300
              ? new AdminApiError(
                  xhr.status,
                  'INVALID_RESPONSE',
                  'Server returned an invalid JSON response.',
                )
              : normalizeErrorPayload(xhr.status || 500, null),
          )
          return
        }

        if (xhr.status >= 200 && xhr.status < 300 && payload && payload.ok !== false) {
          settleResolve(payload)
        } else {
          settleReject(normalizeErrorPayload(xhr.status || 500, payload))
        }
      }

      xhr.onerror = () => {
        settleReject(
          new AdminApiError(0, 'NETWORK_ERROR', 'Media upload failed due to a network error.'),
        )
      }

      xhr.ontimeout = () => {
        settleReject(new AdminApiError(0, 'UPLOAD_TIMEOUT', 'Media upload timed out.'))
      }

      xhr.onabort = () => {
        settleReject(new AdminApiError(0, 'UPLOAD_ABORTED', 'Media upload was aborted.'))
      }

      xhr.send(formData)
    })
  }

  return {
    request,
    getSession: () => request('/api/admin/auth/session'),
    login: (password) =>
      request('/api/admin/auth/login', {
        method: 'POST',
        body: { password },
      }),
    logout: () =>
      request('/api/admin/auth/logout', {
        method: 'POST',
      }),

    listPosts: ({ page, limit, q, status, sort } = {}) =>
      request('/api/admin/posts', {
        query: { page, limit, q, status, sort },
      }),
    getPost: (id) =>
      request(`/api/admin/posts/${encodeURIComponent(id)}`),
    createPost: (payload) =>
      request('/api/admin/posts', {
        method: 'POST',
        body: payload,
      }),
    updatePost: (id, payload) =>
      request(`/api/admin/posts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: payload,
      }),
    deletePost: (id, { sha, confirm = true } = {}) =>
      request(`/api/admin/posts/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        body: { sha, confirm },
      }),

    listMedia: ({ limit, cursor, q } = {}) =>
      request('/api/admin/media', {
        query: { limit, cursor, q },
      }),
    uploadMedia,
    deleteMedia: (key, { confirm = true } = {}) =>
      request(`/api/admin/media/${encodeMediaKeyPath(key)}`, {
        method: 'DELETE',
        body: { confirm },
      }),
  }
}

export const adminApi = createAdminApiClient()
