import { getAuthEnv } from '../../../_lib/env.js'
import { HttpError, handleApiError, jsonResponse } from '../../../_lib/response.js'
import {
  DEFAULT_SESSION_TTL_SECONDS,
  buildSessionCookie,
  constantTimeEqual,
  parseJsonBody,
  signSessionToken,
  validateCsrfHeader,
  validateOrigin,
} from '../../../_lib/security.js'

export async function onRequestPost(context) {
  try {
    const { request, env } = context
    const { adminPassword, sessionSecret, allowedOrigins } = getAuthEnv(env)

    validateOrigin(request, allowedOrigins)
    validateCsrfHeader(request)

    const body = await parseJsonBody(request, 8192)
    const password = typeof body.password === 'string' ? body.password : ''

    if (!password) {
      throw new HttpError(400, 'MISSING_PASSWORD', 'Password is required.')
    }

    const matched = await constantTimeEqual(password, adminPassword)
    if (!matched) {
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid admin password.')
    }

    const { token, payload } = await signSessionToken(sessionSecret, {
      ttlSeconds: DEFAULT_SESSION_TTL_SECONDS,
    })

    const cookie = buildSessionCookie(token, request, DEFAULT_SESSION_TTL_SECONDS)

    return jsonResponse(
      200,
      {
        ok: true,
        authenticated: true,
        expiresAt: payload.exp,
      },
      {
        'Set-Cookie': cookie,
      },
    )
  } catch (error) {
    return handleApiError(error)
  }
}
