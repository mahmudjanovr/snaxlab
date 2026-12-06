import { HttpError } from './response.js'

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024 // 10 MiB
export const MEDIA_KEY_PREFIX = 'uploads/'

export const EXTENSION_BY_MIME = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
})

const ALLOWED_EXTENSIONS = new Set(Object.values(EXTENSION_BY_MIME))
const MEDIA_KEY_REGEX =
  /^uploads\/\d{4}\/(0[1-9]|1[0-2])\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|avif)$/

const asciiDecoder = new TextDecoder('ascii')

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input
  if (input instanceof ArrayBuffer) return new Uint8Array(input)
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  }
  throw new HttpError(400, 'INVALID_FILE', 'File data must be binary bytes.')
}

function matchBytes(bytes, offset, expected) {
  if (bytes.length < offset + expected.length) return false
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected[i]) return false
  }
  return true
}

function readAscii(bytes, offset, length) {
  if (bytes.length < offset + length) return ''
  return asciiDecoder.decode(bytes.subarray(offset, offset + length))
}

function readUint32BE(bytes, offset) {
  if (bytes.length < offset + 4) return 0
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  )
}

function isAvifSignature(bytes) {
  if (bytes.length < 16) return false
  if (readAscii(bytes, 4, 4) !== 'ftyp') return false

  const boxSize = readUint32BE(bytes, 0)
  if (boxSize !== 0 && boxSize < 16) return false

  const limit = boxSize === 0 ? bytes.length : Math.min(boxSize, bytes.length)
  const majorBrand = readAscii(bytes, 8, 4)
  if (majorBrand === 'avif' || majorBrand === 'avis') {
    return true
  }

  for (let offset = 16; offset + 4 <= limit; offset += 4) {
    const brand = readAscii(bytes, offset, 4)
    if (brand === 'avif' || brand === 'avis') {
      return true
    }
  }

  return false
}

export function getMediaEnv(env) {
  const source = env && typeof env === 'object' ? env : {}
  const bucket = source.MEDIA_BUCKET

  const hasValidBucket =
    bucket &&
    typeof bucket === 'object' &&
    typeof bucket.put === 'function' &&
    typeof bucket.get === 'function' &&
    typeof bucket.head === 'function' &&
    typeof bucket.list === 'function' &&
    typeof bucket.delete === 'function'

  if (!hasValidBucket) {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      'MEDIA_BUCKET binding is not configured.',
    )
  }

  const rawUrl = source.R2_PUBLIC_URL
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      'Missing required environment variable: R2_PUBLIC_URL',
    )
  }

  let parsed
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      'R2_PUBLIC_URL must be a valid HTTPS URL.',
    )
  }

  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      'R2_PUBLIC_URL must be an HTTPS URL without credentials, query string, or fragment.',
    )
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '')
  const publicUrl = `${parsed.origin}${normalizedPath}`

  return {
    bucket,
    publicUrl,
  }
}

export function detectImageSignature(input) {
  const bytes = toUint8Array(input)

  if (bytes.length === 0) {
    throw new HttpError(400, 'EMPTY_FILE', 'Uploaded file is empty.')
  }

  if (bytes.length > MAX_MEDIA_BYTES) {
    throw new HttpError(
      413,
      'PAYLOAD_TOO_LARGE',
      'Uploaded file exceeds the 10 MiB size limit.',
    )
  }

  // JPEG: FF D8 FF
  if (matchBytes(bytes, 0, [0xff, 0xd8, 0xff])) {
    return { mimeType: 'image/jpeg', extension: 'jpg' }
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (matchBytes(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { mimeType: 'image/png', extension: 'png' }
  }

  // GIF: GIF87a or GIF89a
  const gifHeader = readAscii(bytes, 0, 6)
  if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') {
    return { mimeType: 'image/gif', extension: 'gif' }
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 4) === 'WEBP'
  ) {
    return { mimeType: 'image/webp', extension: 'webp' }
  }

  // AVIF: ISO-BMFF ftyp box with avif/avis brand
  if (isAvifSignature(bytes)) {
    return { mimeType: 'image/avif', extension: 'avif' }
  }

  throw new HttpError(
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Unsupported or invalid image format. Allowed formats: JPEG, PNG, WebP, GIF, AVIF.',
  )
}

export function validateImageFile(input) {
  const bytes = toUint8Array(input)
  const { mimeType, extension } = detectImageSignature(bytes)
  return {
    bytes,
    size: bytes.length,
    mimeType,
    extension,
  }
}

export function generateMediaKey(
  extension,
  { now = new Date(), uuid = crypto.randomUUID() } = {},
) {
  const ext = String(extension ?? '').trim().toLowerCase()
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new HttpError(400, 'UNSUPPORTED_MEDIA_TYPE', `Unsupported extension: ${ext}`)
  }

  const year = String(now.getUTCFullYear())
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const normalizedUuid = String(uuid).trim().toLowerCase()
  const key = `${MEDIA_KEY_PREFIX}${year}/${month}/${normalizedUuid}.${ext}`

  return validateMediaKey(key)
}

export function validateMediaKey(rawKey) {
  if (typeof rawKey !== 'string') {
    throw new HttpError(400, 'INVALID_MEDIA_KEY', 'Invalid media object key.')
  }

  const key = rawKey.trim().toLowerCase()
  if (
    !key ||
    key.includes('\0') ||
    key.includes('\\') ||
    key.includes('..') ||
    !MEDIA_KEY_REGEX.test(key)
  ) {
    throw new HttpError(400, 'INVALID_MEDIA_KEY', 'Invalid media object key.')
  }

  return key
}

export function buildMediaUrl(publicUrl, key) {
  const validKey = validateMediaKey(key)
  const base = String(publicUrl ?? '').replace(/\/+$/, '')
  return `${base}/${validKey}`
}

export function sanitizeMetadataText(value, { maxLength = 240 } = {}) {
  return String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function sanitizeOriginalFilename(filename, { maxLength = 120 } = {}) {
  const withoutTags = String(filename ?? '').replace(/<[^>]*>/g, '')
  const base = withoutTags.split(/[/\\]/).pop()
  const cleaned = String(base ?? '')
    .replace(/[\x00-\x1f\x7f<>:"'|?*]/g, '')
    .replace(/\s+/g, '-')
    .trim()
    .slice(0, maxLength)
  return cleaned || 'upload'
}

export async function computeSha256Hex(input) {
  const bytes = toUint8Array(input)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hashBytes = new Uint8Array(digest)
  let hex = ''
  for (let i = 0; i < hashBytes.length; i += 1) {
    hex += hashBytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

export function buildMediaMetadata({
  originalName = 'upload',
  alt = '',
  caption = '',
  sha256 = '',
  uploadedAt = new Date().toISOString(),
} = {}) {
  return {
    originalName: sanitizeOriginalFilename(originalName),
    alt: sanitizeMetadataText(alt, { maxLength: 240 }),
    caption: sanitizeMetadataText(caption, { maxLength: 500 }),
    sha256: String(sha256 || '').trim().toLowerCase().slice(0, 64),
    uploadedAt: String(uploadedAt),
  }
}
