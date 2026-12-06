import { validateSessionSecret } from './env.js'
import { HttpError } from './response.js'
import {
  SESSION_COOKIE_NAME,
  parseCookies,
  validateCsrfHeader,
  validateOrigin,
  verifySessionToken,
} from './security.js'

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export async function requireAdmin(
  context,
  {
    checkOrigin = true,
    checkCsrf = true,
    nowSeconds = Math.floor(Date.now() / 1000),
  } = {},
) {
  const { request, env } = context
  validateSessionSecret(env)

  if (STATE_CHANGING_METHODS.has(request.method.toUpperCase())) {
    if (checkOrigin) {
      const allowedOrigins =
        typeof env.ALLOWED_ORIGINS === 'string' && env.ALLOWED_ORIGINS.trim()
          ? env.ALLOWED_ORIGINS.split(',')
              .map((item) => item.trim())
              .filter(Boolean)
          : []
      validateOrigin(request, allowedOrigins)
    }
    if (checkCsrf) {
      validateCsrfHeader(request)
    }
  }

  const cookies = parseCookies(request.headers.get('Cookie') || '')
  const token = cookies[SESSION_COOKIE_NAME]
  if (!token) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required.')
  }

  const verification = await verifySessionToken(token, env.SESSION_SECRET, {
    nowSeconds,
  })
  if (!verification.valid) {
    throw new HttpError(401, 'UNAUTHORIZED', 'Session is invalid or expired.')
  }

  return {
    session: verification.payload,
    env,
  }
}
