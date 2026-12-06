export class HttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.details = details
  }
}

const SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
}

export function jsonResponse(status, body, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  })
}

export function errorResponse(status, code, message, extraHeaders = {}, details = undefined) {
  return jsonResponse(
    status,
    {
      ok: false,
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
    },
    extraHeaders,
  )
}

export function handleApiError(error) {
  if (error instanceof HttpError) {
    return errorResponse(error.status, error.code, error.message, {}, error.details)
  }

  return errorResponse(500, 'INTERNAL_ERROR', 'An unexpected server error occurred.')
}
