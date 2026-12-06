import { getAuthEnv } from '../../../_lib/env.js'
import { handleApiError, jsonResponse } from '../../../_lib/response.js'
import {
  clearSessionCookie,
  validateCsrfHeader,
  validateOrigin,
} from '../../../_lib/security.js'

export async function onRequestPost(context) {
  try {
    const { request, env } = context
    const { allowedOrigins } = getAuthEnv(env)

    validateOrigin(request, allowedOrigins)
    validateCsrfHeader(request)

    return jsonResponse(
      200,
      {
        ok: true,
        authenticated: false,
      },
      {
        'Set-Cookie': clearSessionCookie(request),
      },
    )
  } catch (error) {
    return handleApiError(error)
  }
}
