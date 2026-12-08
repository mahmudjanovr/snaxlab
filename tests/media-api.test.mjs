import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  MAX_MEDIA_BYTES,
  buildMediaMetadata,
  buildMediaUrl,
  computeSha256Hex,
  detectImageSignature,
  generateMediaKey,
  getMediaEnv,
  sanitizeMetadataText,
  sanitizeOriginalFilename,
  validateImageFile,
  validateMediaKey,
} from '../functions/_lib/media.js'
import {
  deleteMediaObject,
  getMediaObject,
  headMediaObject,
  listMediaObjects,
  putMediaObject,
} from '../functions/_lib/r2.js'
import { HttpError } from '../functions/_lib/response.js'
import { SESSION_COOKIE_NAME, signSessionToken } from '../functions/_lib/security.js'
import { onRequestDelete as mediaDelete } from '../functions/api/admin/media/[[key]].js'
import {
  onRequestGet as mediaListGet,
  onRequestPost as mediaUploadPost,
} from '../functions/api/admin/media/index.js'

function createMockR2Bucket() {
  const store = new Map()
  return {
    store,
    async put(key, body, options = {}) {
      if (options.onlyIf?.etagDoesNotMatch === '*' && store.has(key)) {
        return null
      }
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(body)
      const record = {
        key,
        body: bytes,
        size: bytes.byteLength,
        etag: `etag-${store.size + 1}`,
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
        uploaded: new Date(),
      }
      store.set(key, record)
      return record
    },
    async get(key) {
      return store.get(key) || null
    },
    async head(key) {
      const rec = store.get(key)
      if (!rec) return null
      return {
        key: rec.key,
        size: rec.size,
        etag: rec.etag,
        httpMetadata: rec.httpMetadata,
        customMetadata: rec.customMetadata,
      }
    },
    async list({ prefix = '', cursor = undefined, limit = 24 } = {}) {
      const objects = []
      for (const rec of store.values()) {
        if (rec.key.startsWith(prefix)) {
          objects.push({
            key: rec.key,
            size: rec.size,
            etag: rec.etag,
            httpMetadata: rec.httpMetadata,
            customMetadata: rec.customMetadata,
            uploaded: rec.uploaded,
          })
        }
      }
      const start = cursor ? Number(cursor) : 0
      const page = objects.slice(start, start + limit)
      const hasMore = start + limit < objects.length
      return {
        objects: page,
        truncated: hasMore,
        cursor: hasMore ? String(start + limit) : null,
      }
    },
    async delete(key) {
      store.delete(key)
    },
  }
}

function makeAvifBytes({ major = 'avif', compat = [] } = {}) {
  const boxSize = 16 + compat.length * 4
  const buf = new Uint8Array(boxSize)
  buf[0] = (boxSize >>> 24) & 0xff
  buf[1] = (boxSize >>> 16) & 0xff
  buf[2] = (boxSize >>> 8) & 0xff
  buf[3] = boxSize & 0xff
  buf.set(new TextEncoder().encode('ftyp'), 4)
  buf.set(new TextEncoder().encode(major), 8)
  compat.forEach((brand, idx) => {
    buf.set(new TextEncoder().encode(brand), 16 + idx * 4)
  })
  return buf
}

test('getMediaEnv validates MEDIA_BUCKET and normalizes R2_PUBLIC_URL', () => {
  const bucket = createMockR2Bucket()

  const valid = getMediaEnv({
    MEDIA_BUCKET: bucket,
    R2_PUBLIC_URL: 'https://media.snaxlab.blog///',
  })
  assert.equal(valid.bucket, bucket)
  assert.equal(valid.publicUrl, 'https://media.snaxlab.blog')

  assert.throws(
    () => getMediaEnv({ R2_PUBLIC_URL: 'https://media.snaxlab.blog' }),
    (err) => err.status === 500 && err.code === 'SERVER_MISCONFIGURED',
  )

  for (const badUrl of [
    undefined,
    '',
    'not-a-url',
    'http://media.snaxlab.blog',
    'https://user:pass@media.snaxlab.blog',
    'https://media.snaxlab.blog?foo=bar',
    'https://media.snaxlab.blog#frag',
  ]) {
    assert.throws(
      () => getMediaEnv({ MEDIA_BUCKET: bucket, R2_PUBLIC_URL: badUrl }),
      (err) => err.status === 500 && err.code === 'SERVER_MISCONFIGURED',
    )
  }
})

test('detectImageSignature accepts JPEG, PNG, WebP, GIF, and AVIF signatures', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])
  assert.deepEqual(detectImageSignature(jpeg), { mimeType: 'image/jpeg', extension: 'jpg' })

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  assert.deepEqual(detectImageSignature(png), { mimeType: 'image/png', extension: 'png' })

  const gif = new TextEncoder().encode('GIF89a\x01\x00\x01\x00')
  assert.deepEqual(detectImageSignature(gif), { mimeType: 'image/gif', extension: 'gif' })

  const webp = new Uint8Array(16)
  webp.set(new TextEncoder().encode('RIFF'), 0)
  webp.set(new TextEncoder().encode('WEBP'), 8)
  assert.deepEqual(detectImageSignature(webp), { mimeType: 'image/webp', extension: 'webp' })

  assert.deepEqual(detectImageSignature(makeAvifBytes({ major: 'avif' })), {
    mimeType: 'image/avif',
    extension: 'avif',
  })
  assert.deepEqual(detectImageSignature(makeAvifBytes({ major: 'mif1', compat: ['heic', 'avif'] })), {
    mimeType: 'image/avif',
    extension: 'avif',
  })
})

test('validateImageFile rejects SVG, HTML, executables, spoofed headers, empty, and oversized files', () => {
  assert.throws(
    () => validateImageFile(new Uint8Array(0)),
    (err) => err.status === 400 && err.code === 'EMPTY_FILE',
  )

  const oversized = new Uint8Array(MAX_MEDIA_BYTES + 1)
  oversized.set([0xff, 0xd8, 0xff], 0)
  assert.throws(
    () => validateImageFile(oversized),
    (err) => err.status === 413 && err.code === 'PAYLOAD_TOO_LARGE',
  )

  const badPayloads = [
    new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    new TextEncoder().encode('<html><body>xss</body></html>'),
    new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]), // ELF binary
    new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), // PE/MZ executable
    new TextEncoder().encode('RIFF\x00\x00\x00\x00WAVEfmt '), // WAV, not WebP
    makeAvifBytes({ major: 'isom', compat: ['iso2', 'mp41'] }), // MP4, not AVIF
  ]

  for (const payload of badPayloads) {
    assert.throws(
      () => validateImageFile(payload),
      (err) => err.status === 415 && err.code === 'UNSUPPORTED_MEDIA_TYPE',
    )
  }
})

test('object key generation uses UTC YYYY/MM and UUID, and rejects traversal/invalid keys', () => {
  const uuid = '123e4567-e89b-12d3-a456-426614174000'
  const key = generateMediaKey('webp', {
    now: new Date('2026-01-05T00:10:00.000Z'),
    uuid,
  })
  assert.equal(key, 'uploads/2026/01/123e4567-e89b-12d3-a456-426614174000.webp')
  assert.equal(
    buildMediaUrl('https://media.snaxlab.blog', key),
    'https://media.snaxlab.blog/uploads/2026/01/123e4567-e89b-12d3-a456-426614174000.webp',
  )

  for (const badKey of [
    '',
    null,
    '../etc/passwd',
    'uploads/2026/01/../../secret.png',
    'uploads\\2026\\01\\123e4567-e89b-12d3-a456-426614174000.png',
    'uploads/2026/01/123e4567-e89b-12d3-a456-426614174000.png\0',
    'other/2026/01/123e4567-e89b-12d3-a456-426614174000.png',
    'uploads/2026/13/123e4567-e89b-12d3-a456-426614174000.png',
    'uploads/2026/01/not-a-uuid.png',
    'uploads/2026/01/123e4567-e89b-12d3-a456-426614174000.svg',
  ]) {
    assert.throws(
      () => validateMediaKey(badKey),
      (err) => err.status === 400 && err.code === 'INVALID_MEDIA_KEY',
    )
  }
})

test('filename/metadata sanitization and SHA-256 calculation work as expected', async () => {
  assert.equal(sanitizeOriginalFilename('../../evil/<script>pic 1.png'), 'pic-1.png')
  assert.equal(sanitizeMetadataText('<b>Hello</b>   world\n\x00!'), 'Hello world !')

  const sha = await computeSha256Hex(new TextEncoder().encode('abc'))
  assert.equal(sha, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

  const meta = buildMediaMetadata({
    originalName: 'C:\\fakepath\\hero image.jpg',
    alt: '<img src=x>Cover',
    caption: 'Photo   caption',
    sha256: sha,
  })
  assert.equal(meta.originalName, 'hero-image.jpg')
  assert.equal(meta.alt, 'Cover')
  assert.equal(meta.caption, 'Photo caption')
  assert.equal(meta.sha256, sha)
})

test('R2 adapter stores, prevents accidental overwrite, reads, lists, deletes, and wraps errors', async () => {
  const bucket = createMockR2Bucket()
  const key = generateMediaKey('png', {
    now: new Date('2026-12-06T06:00:00Z'),
    uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  })
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])

  const stored = await putMediaObject(bucket, {
    key,
    body: pngBytes,
    contentType: 'image/png',
    metadata: { alt: 'Test' },
  })
  assert.equal(stored.key, key)
  assert.equal(stored.httpMetadata.contentType, 'image/png')
  assert.match(stored.httpMetadata.cacheControl, /immutable/)

  // Overwrite protection
  await assert.rejects(
    () => putMediaObject(bucket, { key, body: pngBytes, contentType: 'image/png' }),
    (err) => err.status === 409 && err.code === 'MEDIA_ALREADY_EXISTS',
  )

  const head = await headMediaObject(bucket, key)
  assert.equal(head.size, pngBytes.length)

  const obj = await getMediaObject(bucket, key)
  assert.equal(obj.key, key)

  const list = await listMediaObjects(bucket)
  assert.equal(list.objects.length, 1)

  await deleteMediaObject(bucket, key)
  assert.equal(await headMediaObject(bucket, key), null)

  const brokenBucket = {
    ...bucket,
    head: async () => {
      throw new Error('R2 network failure')
    },
  }
  await assert.rejects(
    () => headMediaObject(brokenBucket, key),
    (err) => err.status === 502 && err.code === 'R2_STORAGE_ERROR',
  )
})

const MEDIA_ENV_BASE = {
  ADMIN_PASSWORD: 'correct-horse-battery-staple',
  SESSION_SECRET: 'super-secret-session-signing-key-32bytes',
  R2_PUBLIC_URL: 'https://media.snaxlab.blog',
  GITHUB_TOKEN: 'ghp_test',
  GITHUB_OWNER: 'mahmudjanovr',
  GITHUB_REPO: 'snaxlab',
}

async function mediaAuthHeaders(extra = {}) {
  const { token } = await signSessionToken(MEDIA_ENV_BASE.SESSION_SECRET)
  return {
    Cookie: `${SESSION_COOKIE_NAME}=${token}`,
    Origin: 'https://snaxlab.blog',
    'X-Requested-With': 'fetch',
    ...extra,
  }
}

function makeMultipartRequest(url, formData, headers = {}) {
  const req = new Request(url, {
    method: 'POST',
    headers,
    body: formData,
  })
  return req
}

test('media endpoints reject unauthenticated, invalid Origin, CSRF, and missing R2 env', async () => {
  const bucket = createMockR2Bucket()
  const env = { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket }

  assert.equal(
    (await mediaListGet({ request: new Request('https://snaxlab.blog/api/admin/media'), env })).status,
    401,
  )
  assert.equal(
    (
      await mediaUploadPost({
        request: new Request('https://snaxlab.blog/api/admin/media', {
          method: 'POST',
          headers: { Origin: 'https://snaxlab.blog', 'X-Requested-With': 'fetch' },
        }),
        env,
      })
    ).status,
    401,
  )
  assert.equal(
    (
      await mediaDelete({
        request: new Request('https://snaxlab.blog/api/admin/media/uploads/2026/12/a.png', {
          method: 'DELETE',
          headers: { Origin: 'https://snaxlab.blog', 'X-Requested-With': 'fetch' },
        }),
        params: { key: ['uploads', '2026', '12', '123e4567-e89b-12d3-a456-426614174000.png'] },
        env,
      })
    ).status,
    401,
  )

  const badOriginHeaders = await mediaAuthHeaders({ Origin: 'https://evil.example' })
  assert.equal(
    (
      await mediaUploadPost({
        request: new Request('https://snaxlab.blog/api/admin/media', {
          method: 'POST',
          headers: badOriginHeaders,
        }),
        env,
      })
    ).status,
    403,
  )

  const { token } = await signSessionToken(MEDIA_ENV_BASE.SESSION_SECRET)
  assert.equal(
    (
      await mediaUploadPost({
        request: new Request('https://snaxlab.blog/api/admin/media', {
          method: 'POST',
          headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}`, Origin: 'https://snaxlab.blog' },
        }),
        env,
      })
    ).status,
    403,
  )

  const okHeaders = await mediaAuthHeaders()
  assert.equal(
    (
      await mediaListGet({
        request: new Request('https://snaxlab.blog/api/admin/media', { headers: okHeaders }),
        env: { ...MEDIA_ENV_BASE },
      })
    ).status,
    500,
  )
  assert.equal(
    (
      await mediaListGet({
        request: new Request('https://snaxlab.blog/api/admin/media', { headers: okHeaders }),
        env: { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket, R2_PUBLIC_URL: 'http://insecure.example' },
      })
    ).status,
    500,
  )
})

test('GET /api/admin/media supports listing, cursor pagination, search, and rejects invalid query', async () => {
  const bucket = createMockR2Bucket()
  const env = { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket }
  const headers = await mediaAuthHeaders()

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  await putMediaObject(bucket, {
    key: 'uploads/2026/12/11111111-1111-1111-1111-111111111111.png',
    body: png,
    contentType: 'image/png',
    metadata: { originalName: 'cover.png', alt: 'Book cover', caption: '', uploadedAt: '2026-12-06T00:00:00Z' },
  })
  await putMediaObject(bucket, {
    key: 'uploads/2026/12/22222222-2222-2222-2222-222222222222.png',
    body: png,
    contentType: 'image/png',
    metadata: { originalName: 'diagram.png', alt: 'Architecture', caption: '', uploadedAt: '2026-12-06T00:01:00Z' },
  })

  const page1Res = await mediaListGet({
    request: new Request('https://snaxlab.blog/api/admin/media?limit=1', { headers }),
    env,
  })
  assert.equal(page1Res.status, 200)
  const page1 = await page1Res.json()
  assert.equal(page1.ok, true)
  assert.equal(page1.items.length, 1)
  assert.equal(page1.truncated, true)
  assert.equal(page1.cursor, '1')

  const page2Res = await mediaListGet({
    request: new Request(`https://snaxlab.blog/api/admin/media?limit=1&cursor=${page1.cursor}`, { headers }),
    env,
  })
  const page2 = await page2Res.json()
  assert.equal(page2.items.length, 1)
  assert.equal(page2.truncated, false)
  assert.equal(page2.cursor, null)

  const searchRes = await mediaListGet({
    request: new Request('https://snaxlab.blog/api/admin/media?q=architecture', { headers }),
    env,
  })
  const searchData = await searchRes.json()
  assert.equal(searchData.items.length, 1)
  assert.equal(searchData.items[0].originalName, 'diagram.png')

  for (const badQuery of ['limit=0', 'limit=51', 'limit=abc', `cursor=${'x'.repeat(513)}`]) {
    const res = await mediaListGet({
      request: new Request(`https://snaxlab.blog/api/admin/media?${badQuery}`, { headers }),
      env,
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, 'INVALID_QUERY')
  }
})

test('POST /api/admin/media uploads all 5 valid formats and rejects invalid/spoofed/oversized/malformed requests', async () => {
  const bucket = createMockR2Bucket()
  const env = { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket }
  const headers = await mediaAuthHeaders()

  const validSamples = [
    ['photo.jpg', 'image/jpeg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])],
    ['pic.png', 'image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])],
    ['anim.gif', 'image/gif', new TextEncoder().encode('GIF89a\x01\x00\x01\x00')],
    ['modern.webp', 'image/webp', (() => { const b = new Uint8Array(16); b.set(new TextEncoder().encode('RIFF'), 0); b.set(new TextEncoder().encode('WEBP'), 8); return b })()],
    ['next.avif', 'image/avif', makeAvifBytes({ major: 'avif' })],
  ]

  for (const [name, expectedMime, bytes] of validSamples) {
    const fd = new FormData()
    fd.append('file', new File([bytes], name, { type: 'application/octet-stream' })) // client MIME ignored
    fd.append('alt', '<b>Alt</b> text')
    fd.append('caption', 'My caption')

    const res = await mediaUploadPost({
      request: makeMultipartRequest('https://snaxlab.blog/api/admin/media', fd, headers),
      env,
    })
    assert.equal(res.status, 201)
    const data = await res.json()
    assert.equal(data.ok, true)
    assert.equal(data.media.mimeType, expectedMime)
    assert.equal(data.media.alt, 'Alt text')
    assert.equal(data.media.caption, 'My caption')
    assert.match(data.media.url, /^https:\/\/media\.snaxlab\.blog\/uploads\/\d{4}\/\d{2}\//)
    assert.ok(await bucket.head(data.media.key))
  }

  // Empty upload
  const emptyFd = new FormData()
  emptyFd.append('file', new File([new Uint8Array(0)], 'empty.png', { type: 'image/png' }))
  assert.equal(
    (await mediaUploadPost({ request: makeMultipartRequest('https://snaxlab.blog/api/admin/media', emptyFd, headers), env })).status,
    400,
  )

  // Missing file field
  const noFileFd = new FormData()
  noFileFd.append('alt', 'only alt')
  const noFileRes = await mediaUploadPost({
    request: makeMultipartRequest('https://snaxlab.blog/api/admin/media', noFileFd, headers),
    env,
  })
  assert.equal(noFileRes.status, 400)
  assert.equal((await noFileRes.json()).error.code, 'MISSING_FILE')

  // Spoofed SVG & executable
  for (const badBytes of [
    new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]),
  ]) {
    const fd = new FormData()
    fd.append('file', new File([badBytes], 'fake.png', { type: 'image/png' }))
    const res = await mediaUploadPost({
      request: makeMultipartRequest('https://snaxlab.blog/api/admin/media', fd, headers),
      env,
    })
    assert.equal(res.status, 415)
  }

  // Excessive Content-Length rejected before parsing
  const bigHeaderRes = await mediaUploadPost({
    request: new Request('https://snaxlab.blog/api/admin/media', {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'multipart/form-data; boundary=----abc',
        'Content-Length': String(MAX_MEDIA_BYTES + 512 * 1024),
      },
      body: 'ignored',
    }),
    env,
  })
  assert.equal(bigHeaderRes.status, 413)

  // Malformed multipart body
  const malformedRes = await mediaUploadPost({
    request: new Request('https://snaxlab.blog/api/admin/media', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'multipart/form-data; boundary=----abc' },
      body: 'not-valid-multipart',
    }),
    env,
  })
  assert.equal(malformedRes.status, 400)

  // R2 storage failure
  const failingEnv = {
    ...MEDIA_ENV_BASE,
    MEDIA_BUCKET: {
      ...bucket,
      put: async () => {
        throw new Error('R2 down')
      },
    },
  }
  const okFd = new FormData()
  okFd.append('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'a.jpg', { type: 'image/jpeg' }))
  assert.equal(
    (await mediaUploadPost({ request: makeMultipartRequest('https://snaxlab.blog/api/admin/media', okFd, headers), env: failingEnv })).status,
    502,
  )
})

test('DELETE /api/admin/media/[[key]] validates keys, checks references, fails closed, and deletes safely', async () => {
  const bucket = createMockR2Bucket()
  const env = { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket }
  const headers = await mediaAuthHeaders({ 'Content-Type': 'application/json' })

  const usedKey = 'uploads/2026/12/11111111-1111-1111-1111-111111111111.png'
  const unusedKey = 'uploads/2026/12/22222222-2222-2222-2222-222222222222.png'
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  await putMediaObject(bucket, { key: usedKey, body: png, contentType: 'image/png' })
  await putMediaObject(bucket, { key: unusedKey, body: png, contentType: 'image/png' })

  // Invalid / traversal / encoded keys
  for (const badSegments of [
    ['uploads', '..', 'secret.png'],
    ['uploads', '%2e%2e', 'secret.png'],
    ['uploads', '%E0%A4%A'],
    ['other', '2026', '12', '11111111-1111-1111-1111-111111111111.png'],
  ]) {
    const res = await mediaDelete({
      request: new Request('https://snaxlab.blog/api/admin/media/bad', {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: { key: badSegments },
      env,
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, 'INVALID_MEDIA_KEY')
  }

  // Missing confirmation
  const noConfirmRes = await mediaDelete({
    request: new Request(`https://snaxlab.blog/api/admin/media/${unusedKey}`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({}),
    }),
    params: { key: unusedKey.split('/') },
    env,
  })
  assert.equal(noConfirmRes.status, 400)
  assert.equal((await noConfirmRes.json()).error.code, 'CONFIRMATION_REQUIRED')

  // Referenced media blocked with 409 MEDIA_IN_USE
  const refGitHub = {
    listDirectory: async (dir) =>
      dir === 'src/content/blog'
        ? [{ name: 'post.mdx', path: 'src/content/blog/post.mdx', type: 'file' }]
        : [],
    getFile: async () => ({
      path: 'src/content/blog/post.mdx',
      content: `![](https://media.snaxlab.blog/${usedKey})`,
    }),
  }
  const inUseRes = await mediaDelete(
    {
      request: new Request(`https://snaxlab.blog/api/admin/media/${usedKey}`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: { key: usedKey.split('/') },
      env,
    },
    { githubClient: refGitHub },
  )
  assert.equal(inUseRes.status, 409)
  const inUseData = await inUseRes.json()
  assert.equal(inUseData.error.code, 'MEDIA_IN_USE')
  assert.deepEqual(inUseData.error.details.references, ['src/content/blog/post.mdx'])
  assert.ok(await bucket.head(usedKey))

  // GitHub API failure fails closed (object NOT deleted)
  const failingGitHub = {
    listDirectory: async () => {
      throw new HttpError(502, 'GITHUB_API_ERROR', 'GitHub unavailable')
    },
  }
  const failClosedRes = await mediaDelete(
    {
      request: new Request(`https://snaxlab.blog/api/admin/media/${unusedKey}`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: { key: unusedKey.split('/') },
      env,
    },
    { githubClient: failingGitHub },
  )
  assert.equal(failClosedRes.status, 502)
  assert.ok(await bucket.head(unusedKey))

  // Unreferenced media deletes cleanly
  const cleanGitHub = {
    listDirectory: async () => [],
    getFile: async () => ({ path: '', content: '' }),
  }
  const delRes = await mediaDelete(
    {
      request: new Request(`https://snaxlab.blog/api/admin/media/${unusedKey}`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: { key: unusedKey.split('/') },
      env,
    },
    { githubClient: cleanGitHub },
  )
  assert.equal(delRes.status, 200)
  assert.equal((await delRes.json()).deleted, unusedKey)
  assert.equal(await bucket.head(unusedKey), null)
})

test('streamed POST without Content-Length exceeding 10 MiB + 128 KiB triggers TransformStream 413 and stores nothing', async () => {
  const bucket = createMockR2Bucket()
  const env = { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket }
  const headers = await mediaAuthHeaders({
    'Content-Type': 'multipart/form-data; boundary=----streamtest',
  })

  const chunkSize = 1024 * 1024 // 1 MiB
  const totalChunks = 11 // 11 MiB > 10 MiB + 128 KiB
  let sent = 0
  const stream = new ReadableStream({
    pull(controller) {
      if (sent === 0) {
        controller.enqueue(
          new TextEncoder().encode(
            '------streamtest\r\nContent-Disposition: form-data; name="file"; filename="big.png"\r\nContent-Type: image/png\r\n\r\n',
          ),
        )
      }
      if (sent < totalChunks) {
        controller.enqueue(new Uint8Array(chunkSize))
        sent += 1
      } else {
        controller.enqueue(new TextEncoder().encode('\r\n------streamtest--\r\n'))
        controller.close()
      }
    },
  })

  const req = new Request('https://snaxlab.blog/api/admin/media', {
    method: 'POST',
    headers,
    body: stream,
    duplex: 'half',
  })
  assert.equal(req.headers.get('Content-Length'), null)

  const res = await mediaUploadPost({ request: req, env })
  assert.equal(res.status, 413)
  assert.equal((await res.json()).error.code, 'PAYLOAD_TOO_LARGE')
  assert.equal(bucket.store.size, 0)
})

test('DELETE blocks when referenced in nested blog subpost or bookshelf, and aborts if recursion depth exceeded', async () => {
  const bucket = createMockR2Bucket()
  const env = { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket }
  const headers = await mediaAuthHeaders({ 'Content-Type': 'application/json' })

  const key = 'uploads/2026/12/33333333-3333-3333-3333-333333333333.png'
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
  await putMediaObject(bucket, { key, body: png, contentType: 'image/png' })

  // 1. Nested subpost reference: src/content/blog/series/part-1.mdx
  const nestedBlogGitHub = {
    listDirectory: async (dir) => {
      if (dir === 'src/content/blog') {
        return [{ name: 'series', path: 'src/content/blog/series', type: 'dir' }]
      }
      if (dir === 'src/content/blog/series') {
        return [{ name: 'part-1.mdx', path: 'src/content/blog/series/part-1.mdx', type: 'file' }]
      }
      return []
    },
    getFile: async (path) => ({
      path,
      content: `![Part 1](https://media.snaxlab.blog/${key})`,
    }),
  }
  const nestedRes = await mediaDelete(
    {
      request: new Request(`https://snaxlab.blog/api/admin/media/${key}`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: { key: key.split('/') },
      env,
    },
    { githubClient: nestedBlogGitHub },
  )
  assert.equal(nestedRes.status, 409)
  assert.deepEqual((await nestedRes.json()).error.details.references, [
    'src/content/blog/series/part-1.mdx',
  ])
  assert.ok(await bucket.head(key))

  // 2. Bookshelf reference: src/content/bookshelf/book.mdx
  const bookshelfGitHub = {
    listDirectory: async (dir) => {
      if (dir === 'src/content/bookshelf') {
        return [{ name: 'book.mdx', path: 'src/content/bookshelf/book.mdx', type: 'file' }]
      }
      return []
    },
    getFile: async (path) => ({
      path,
      content: `cover: "https://media.snaxlab.blog/${key}"`,
    }),
  }
  const bookRes = await mediaDelete(
    {
      request: new Request(`https://snaxlab.blog/api/admin/media/${key}`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: { key: key.split('/') },
      env,
    },
    { githubClient: bookshelfGitHub },
  )
  assert.equal(bookRes.status, 409)
  assert.deepEqual((await bookRes.json()).error.details.references, [
    'src/content/bookshelf/book.mdx',
  ])
  assert.ok(await bucket.head(key))

  // 3. Recursion depth limit exceeded fails closed and aborts deletion
  const deepGitHub = {
    listDirectory: async (dir) => [{ name: 'sub', path: `${dir}/sub`, type: 'dir' }],
    getFile: async () => ({ path: '', content: '' }),
  }
  const deepRes = await mediaDelete(
    {
      request: new Request(`https://snaxlab.blog/api/admin/media/${key}`, {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: { key: key.split('/') },
      env,
    },
    { githubClient: deepGitHub },
  )
  assert.equal(deepRes.status, 502)
  assert.equal((await deepRes.json()).error.code, 'REFERENCE_SCAN_INCOMPLETE')
  assert.ok(await bucket.head(key))
})

test('Cloudflare Pages Functions routes use valid [name]/[[name]] parameters and DELETE handles empty catch-all params', async () => {
  const functionsRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../functions')
  const routeSegments = []

  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '_lib') continue
      const fullPath = path.join(dir, entry.name)
      const base = entry.isFile() ? entry.name.replace(/\.[^.]+$/, '') : entry.name
      routeSegments.push({ relPath: path.relative(functionsRoot, fullPath), base })
      if (entry.isDirectory()) {
        walk(fullPath)
      }
    }
  }
  walk(functionsRoot)

  const bracketed = routeSegments.filter((seg) => seg.base.includes('[') || seg.base.includes(']'))
  assert.ok(bracketed.length >= 2, 'Expected dynamic routes in functions/ directory')
  for (const seg of bracketed) {
    assert.match(
      seg.base,
      /^(\[[A-Za-z0-9_]+\]|\[\[[A-Za-z0-9_]+\]\])$/,
      `Invalid Cloudflare Pages Functions route parameter "${seg.base}" in functions/${seg.relPath}`,
    )
  }

  // Verify DELETE /api/admin/media/[[key]] rejects missing/empty catch-all params safely
  const bucket = createMockR2Bucket()
  const env = { ...MEDIA_ENV_BASE, MEDIA_BUCKET: bucket }
  const headers = await mediaAuthHeaders({ 'Content-Type': 'application/json' })

  for (const emptyParams of [{}, { key: [] }, { key: '' }]) {
    const res = await mediaDelete({
      request: new Request('https://snaxlab.blog/api/admin/media', {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true }),
      }),
      params: emptyParams,
      env,
    })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, 'INVALID_MEDIA_KEY')
  }
})
