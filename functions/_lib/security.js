import { HttpError } from './response.js'

export const SESSION_COOKIE_NAME = 'snaxlab_admin_session'
export const DEFAULT_SESSION_TTL_SECONDS = 60 * 60 * 12 // 12 hours

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function toBase64Url(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

function fromBase64Url(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) {
    throw new Error('Invalid base64url string')
  }
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    usages,
  )
}

export async function constantTimeEqual(a, b) {
  const strA = String(a ?? '')
  const strB = String(b ?? '')
  if (strA.length === 0 || strB.length === 0) {
    return false
  }

  // Hash both inputs with an ephemeral random key so lengths are never leaked by timing
  const ephemeralKey = await crypto.subtle.generateKey(
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )

  const [sigA, sigB] = await Promise.all([
    crypto.subtle.sign('HMAC', ephemeralKey, encoder.encode(strA)),
    crypto.subtle.sign('HMAC', ephemeralKey, encoder.encode(strB)),
  ])

  const bytesA = new Uint8Array(sigA)
  const bytesB = new Uint8Array(sigB)
  let diff = 0
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i]
  }
  return diff === 0
}

export async function signSessionToken(
  secret,
  { ttlSeconds = DEFAULT_SESSION_TTL_SECONDS, nowSeconds = Math.floor(Date.now() / 1000) } = {},
) {
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      'SESSION_SECRET must be at least 32 characters long.',
    )
  }

  const randomBytes = new Uint8Array(16)
  crypto.getRandomValues(randomBytes)

  const payload = {
    sub: 'admin',
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
    jti: toBase64Url(randomBytes),
  }

  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)))
  const key = await importHmacKey(secret, ['sign'])
  const sigBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64))
  const sigB64 = toBase64Url(new Uint8Array(sigBuffer))

  return {
    token: `${payloadB64}.${sigB64}`,
    payload,
  }
}

export async function verifySessionToken(
  token,
  secret,
  { nowSeconds = Math.floor(Date.now() / 1000) } = {},
) {
  if (typeof secret !== 'string' || secret.trim().length < 32) {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      'SESSION_SECRET must be at least 32 characters long.',
    )
  }

  if (typeof token !== 'string' || !token.includes('.')) {
    return { valid: false, reason: 'MALFORMED_TOKEN' }
  }

  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reason: 'MALFORMED_TOKEN' }
  }

  const [payloadB64, sigB64] = parts

  let sigBytes
  try {
    sigBytes = fromBase64Url(sigB64)
  } catch {
    return { valid: false, reason: 'INVALID_ENCODING' }
  }

  const key = await importHmacKey(secret, ['verify'])
  const signatureValid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    encoder.encode(payloadB64),
  )

  if (!signatureValid) {
    return { valid: false, reason: 'INVALID_SIGNATURE' }
  }

  let payload
  try {
    payload = JSON.parse(decoder.decode(fromBase64Url(payloadB64)))
  } catch {
    return { valid: false, reason: 'INVALID_PAYLOAD' }
  }

  if (!payload || payload.sub !== 'admin' || typeof payload.exp !== 'number') {
    return { valid: false, reason: 'INVALID_CLAIMS' }
  }

  if (payload.exp <= nowSeconds) {
    return { valid: false, reason: 'TOKEN_EXPIRED' }
  }

  return { valid: true, payload }
}

export function parseCookies(cookieHeader) {
  const cookies = {}
  if (typeof cookieHeader !== 'string' || !cookieHeader) {
    return cookies
  }

  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=')
    if (eqIndex === -1) continue
    const name = part.slice(0, eqIndex).trim()
    const value = part.slice(eqIndex + 1).trim()
    if (name) {
      cookies[name] = value
    }
  }

  return cookies
}

export function buildSessionCookie(token, request, maxAgeSeconds = DEFAULT_SESSION_TTL_SECONDS) {
  const isHttps = new URL(request.url).protocol === 'https:'
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ]

  if (isHttps) {
    parts.push('Secure')
  }

  return parts.join('; ')
}

export function clearSessionCookie(request) {
  const isHttps = new URL(request.url).protocol === 'https:'
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
  ]

  if (isHttps) {
    parts.push('Secure')
  }

  return parts.join('; ')
}

export function validateOrigin(request, allowedOrigins = []) {
  const expectedOrigin = new URL(request.url).origin
  const originHeader = request.headers.get('Origin')

  if (!originHeader) {
    throw new HttpError(403, 'INVALID_ORIGIN', 'Missing Origin header.')
  }

  const permitted = new Set([expectedOrigin, ...allowedOrigins])
  if (!permitted.has(originHeader)) {
    throw new HttpError(403, 'INVALID_ORIGIN', 'Request origin is not allowed.')
  }
}

export function validateCsrfHeader(request) {
  const csrfHeader = request.headers.get('X-Requested-With')
  if (csrfHeader !== 'fetch') {
    throw new HttpError(403, 'CSRF_VALIDATION_FAILED', 'Missing or invalid CSRF header.')
  }
}

export async function parseJsonBody(request, maxBytes = 65536) {
  const contentType = request.headers.get('Content-Type') || ''
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.')
  }

  const rawText = await request.text()
  if (encoder.encode(rawText).length > maxBytes) {
    throw new HttpError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds maximum allowed size.')
  }

  try {
    const parsed = JSON.parse(rawText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Body must be a JSON object')
    }
    return parsed
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Invalid JSON request body.')
  }
}
