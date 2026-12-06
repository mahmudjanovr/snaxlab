import assert from 'node:assert/strict'
import test from 'node:test'

import { AdminApiError, createAdminApiClient } from '../src/lib/admin/api-client.js'

test('api-client builds URLs and query parameters correctly and sends same-origin credentials', async () => {
  const calls = []
  const client = createAdminApiClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ ok: true, items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    },
  })

  await client.listPosts({ page: 2, limit: 10, q: 'gyote', status: 'draft', sort: 'date_desc' })
  assert.equal(calls[0].url, '/api/admin/posts?page=2&limit=10&q=gyote&status=draft&sort=date_desc')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(calls[0].init.headers['X-Requested-With'], undefined)

  await client.listMedia({ limit: 24, cursor: 'abc', q: '' })
  assert.equal(calls[1].url, '/api/admin/media?limit=24&cursor=abc')

  await client.getPost("dante-do'zoh.mdx")
  assert.equal(calls[2].url, "/api/admin/posts/dante-do'zoh.mdx")

  await client.deleteMedia('uploads/2026/12/123e4567-e89b-12d3-a456-426614174000.png')
  assert.equal(
    calls[3].url,
    '/api/admin/media/uploads/2026/12/123e4567-e89b-12d3-a456-426614174000.png',
  )
  assert.equal(calls[3].init.method, 'DELETE')
  assert.equal(calls[3].init.headers['X-Requested-With'], 'fetch')
  assert.equal(calls[3].init.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[3].init.body), { confirm: true })
})

test('api-client sends X-Requested-With and JSON payload on mutations', async () => {
  const calls = []
  const client = createAdminApiClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ ok: true, authenticated: true }), { status: 200 })
    },
  })

  await client.login('secret-pw')
  assert.equal(calls[0].url, '/api/admin/auth/login')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.credentials, 'same-origin')
  assert.equal(calls[0].init.headers['X-Requested-With'], 'fetch')
  assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].init.body), { password: 'secret-pw' })

  await client.updatePost('a.mdx', { sha: 's1', action: 'publish' })
  assert.equal(calls[1].url, '/api/admin/posts/a.mdx')
  assert.equal(calls[1].init.method, 'PUT')
  assert.equal(calls[1].init.headers['X-Requested-With'], 'fetch')

  await client.logout()
  assert.equal(calls[2].url, '/api/admin/auth/logout')
  assert.equal(calls[2].init.method, 'POST')
  assert.equal(calls[2].init.headers['X-Requested-With'], 'fetch')
})

test('api-client normalizes 401, 409 details, 413, invalid JSON, and network errors', async () => {
  const client401 = createAdminApiClient({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Login required.' } }),
        { status: 401 },
      ),
  })
  await assert.rejects(
    () => client401.getSession(),
    (err) => err instanceof AdminApiError && err.status === 401 && err.code === 'UNAUTHORIZED',
  )

  const client409 = createAdminApiClient({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          ok: false,
          error: {
            code: 'GITHUB_CONFLICT',
            message: 'Modified elsewhere.',
            details: { latestSha: 'new-sha-123' },
          },
        }),
        { status: 409 },
      ),
  })
  await assert.rejects(
    () => client409.updatePost('a.mdx', { sha: 'old', action: 'publish' }),
    (err) =>
      err instanceof AdminApiError &&
      err.status === 409 &&
      err.code === 'GITHUB_CONFLICT' &&
      err.details?.latestSha === 'new-sha-123',
  )

  const client413 = createAdminApiClient({
    fetchImpl: async () => new Response('Too Large', { status: 413 }),
  })
  await assert.rejects(
    () => client413.createPost({ title: 'x' }),
    (err) => err instanceof AdminApiError && err.status === 413 && err.code === 'PAYLOAD_TOO_LARGE',
  )

  const networkClient = createAdminApiClient({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch')
    },
  })
  await assert.rejects(
    () => networkClient.getSession(),
    (err) => err instanceof AdminApiError && err.status === 0 && err.code === 'NETWORK_ERROR',
  )
})

test('uploadMedia sends multipart FormData via XHR with progress, credentials, and error normalization', async () => {
  const progressEvents = []
  let captured

  const client = createAdminApiClient({
    xhrFactory: () => {
      const xhr = {
        upload: {},
        headers: {},
        open(method, url, asyncFlag) {
          captured = { method, url, asyncFlag, headers: this.headers }
        },
        setRequestHeader(k, v) {
          this.headers[k] = v
        },
        send(body) {
          captured.withCredentials = this.withCredentials
          captured.body = body
          this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 })
          this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 })
          this.status = 201
          this.responseText = JSON.stringify({
            ok: true,
            media: { key: 'uploads/2026/12/uuid.png', url: 'https://media.snaxlab.blog/uploads/2026/12/uuid.png' },
          })
          this.onload?.()
        },
      }
      return xhr
    },
  })

  const file = new File([new Uint8Array([1, 2, 3])], 'test.png', { type: 'image/png' })
  const res = await client.uploadMedia({
    file,
    alt: 'Alt text',
    caption: 'Caption text',
    onProgress: (p) => progressEvents.push(p),
  })

  assert.equal(captured.method, 'POST')
  assert.equal(captured.url, '/api/admin/media')
  assert.equal(captured.withCredentials, true)
  assert.equal(captured.headers['X-Requested-With'], 'fetch')
  assert.ok(captured.body instanceof FormData)
  assert.equal(captured.body.get('alt'), 'Alt text')
  assert.equal(captured.body.get('caption'), 'Caption text')
  assert.deepEqual(
    progressEvents.map((p) => p.percent),
    [50, 100],
  )
  assert.equal(res.media.key, 'uploads/2026/12/uuid.png')

  // XHR failure normalization (e.g., 413)
  const failClient = createAdminApiClient({
    xhrFactory: () => ({
      upload: {},
      open() {},
      setRequestHeader() {},
      send() {
        this.status = 413
        this.responseText = JSON.stringify({
          ok: false,
          error: { code: 'PAYLOAD_TOO_LARGE', message: 'Too large' },
        })
        this.onload?.()
      },
    }),
  })
  await assert.rejects(
    () => failClient.uploadMedia({ file }),
    (err) => err instanceof AdminApiError && err.status === 413 && err.code === 'PAYLOAD_TOO_LARGE',
  )
})

test('api-client covers createPost, deletePost, null/undefined queries, media key encoding, and 2xx/5xx edge cases', async () => {
  const calls = []
  const client = createAdminApiClient({
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    },
  })

  await client.listPosts({ page: 1, q: undefined, status: null, sort: '' })
  assert.equal(calls[0].url, '/api/admin/posts?page=1')

  await client.createPost({ title: 'Hello', slug: 'hello', lang: 'uz', date: '2026-12-06', body: 'Body' })
  assert.equal(calls[1].url, '/api/admin/posts')
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(calls[1].init.headers['X-Requested-With'], 'fetch')
  assert.equal(calls[1].init.headers['Content-Type'], 'application/json')

  await client.deletePost('hello-uz.mdx', { sha: 'abc123' })
  assert.equal(calls[2].url, '/api/admin/posts/hello-uz.mdx')
  assert.equal(calls[2].init.method, 'DELETE')
  assert.deepEqual(JSON.parse(calls[2].init.body), { sha: 'abc123', confirm: true })

  await client.deleteMedia('/uploads/2026/12/my image.png/')
  assert.equal(calls[3].url, '/api/admin/media/uploads/2026/12/my%20image.png')

  const invalidJson200 = createAdminApiClient({
    fetchImpl: async () => new Response('not-json', { status: 200 }),
  })
  await assert.rejects(
    () => invalidJson200.getSession(),
    (err) => err instanceof AdminApiError && err.status === 200 && err.code === 'INVALID_RESPONSE',
  )

  const okFalse200 = createAdminApiClient({
    fetchImpl: async () =>
      new Response(JSON.stringify({ ok: false, error: { code: 'CUSTOM_FAIL', message: 'Failed' } }), {
        status: 200,
      }),
  })
  await assert.rejects(
    () => okFalse200.getSession(),
    (err) => err instanceof AdminApiError && err.status === 200 && err.code === 'CUSTOM_FAIL',
  )

  const html502 = createAdminApiClient({
    fetchImpl: async () => new Response('<html>Bad Gateway</html>', { status: 502 }),
  })
  await assert.rejects(
    () => html502.getSession(),
    (err) => err instanceof AdminApiError && err.status === 502 && err.code === 'HTTP_ERROR',
  )
})

test('uploadMedia handles timeout, AbortSignal cancellation, listener cleanup, and empty/malformed XHR responses', async () => {
  const file = new File([new Uint8Array([1, 2, 3])], 'test.png', { type: 'image/png' })

  // 1. Already-aborted signal should reject immediately without creating XHR
  let xhrCreated = false
  const abortedController = new AbortController()
  abortedController.abort()
  const preAbortedClient = createAdminApiClient({
    xhrFactory: () => {
      xhrCreated = true
      return {}
    },
  })
  await assert.rejects(
    () => preAbortedClient.uploadMedia({ file, signal: abortedController.signal }),
    (err) => err instanceof AdminApiError && err.status === 0 && err.code === 'UPLOAD_ABORTED',
  )
  assert.equal(xhrCreated, false)

  // 2. In-flight AbortSignal aborts XHR, settles once, and removes listener
  const controller = new AbortController()
  let abortCalled = 0
  const abortClient = createAdminApiClient({
    xhrFactory: () => ({
      upload: {},
      open() {},
      setRequestHeader() {},
      abort() {
        abortCalled += 1
        this.onabort?.()
      },
      send() {
        controller.abort()
        // Subsequent onload after abort must not reject/resolve again
        this.status = 201
        this.responseText = JSON.stringify({ ok: true })
        this.onload?.()
      },
    }),
  })
  await assert.rejects(
    () => abortClient.uploadMedia({ file, signal: controller.signal }),
    (err) => err instanceof AdminApiError && err.status === 0 && err.code === 'UPLOAD_ABORTED',
  )
  assert.equal(abortCalled, 1)

  // 3. Completion removes abort listener from signal
  const removedEvents = []
  const fakeSignal = {
    aborted: false,
    addEventListener() {},
    removeEventListener(type) {
      removedEvents.push(type)
    },
  }
  const progressEvents = []
  const okClient = createAdminApiClient({
    xhrFactory: () => ({
      upload: {},
      open() {},
      setRequestHeader() {},
      send() {
        this.upload.onprogress?.({ lengthComputable: false, loaded: 10, total: 0 })
        this.status = 201
        this.responseText = JSON.stringify({ ok: true, media: { key: 'uploads/a.png' } })
        this.onload?.()
      },
    }),
  })
  const okRes = await okClient.uploadMedia({
    file,
    signal: fakeSignal,
    onProgress: (p) => progressEvents.push(p),
  })
  assert.equal(okRes.media.key, 'uploads/a.png')
  assert.deepEqual(removedEvents, ['abort'])
  assert.equal(progressEvents[0].percent, null)
  assert.equal(progressEvents[0].lengthComputable, false)

  // 4. Timeout handling
  const timeoutClient = createAdminApiClient({
    xhrFactory: () => ({
      upload: {},
      open() {},
      setRequestHeader() {},
      send() {
        this.ontimeout?.()
      },
    }),
  })
  await assert.rejects(
    () => timeoutClient.uploadMedia({ file }),
    (err) => err instanceof AdminApiError && err.status === 0 && err.code === 'UPLOAD_TIMEOUT',
  )

  // 5. Network error handling
  const networkClient = createAdminApiClient({
    xhrFactory: () => ({
      upload: {},
      open() {},
      setRequestHeader() {},
      send() {
        this.onerror?.()
      },
    }),
  })
  await assert.rejects(
    () => networkClient.uploadMedia({ file }),
    (err) => err instanceof AdminApiError && err.status === 0 && err.code === 'NETWORK_ERROR',
  )

  // 6. Empty and malformed 2xx responses reject with INVALID_RESPONSE; 502 HTML rejects with HTTP_ERROR
  for (const responseText of ['', 'not-json']) {
    const bad200Client = createAdminApiClient({
      xhrFactory: () => ({
        upload: {},
        open() {},
        setRequestHeader() {},
        send() {
          this.status = 200
          this.responseText = responseText
          this.onload?.()
        },
      }),
    })
    await assert.rejects(
      () => bad200Client.uploadMedia({ file }),
      (err) => err instanceof AdminApiError && err.status === 200 && err.code === 'INVALID_RESPONSE',
    )
  }

  const bad502Client = createAdminApiClient({
    xhrFactory: () => ({
      upload: {},
      open() {},
      setRequestHeader() {},
      send() {
        this.status = 502
        this.responseText = '<html>Bad Gateway</html>'
        this.onload?.()
      },
    }),
  })
  await assert.rejects(
    () => bad502Client.uploadMedia({ file }),
    (err) => err instanceof AdminApiError && err.status === 502 && err.code === 'HTTP_ERROR',
  )
})

test('admin.css sets dark color-scheme, accessible button focus-visible, and stays isolated', async () => {
  const { readFile } = await import('node:fs/promises')
  const css = await readFile(new URL('../src/styles/admin.css', import.meta.url), 'utf8')

  assert.match(css, /\.admin-root\s*\{[\s\S]*color-scheme:\s*dark;/)
  assert.match(css, /\.admin-btn-primary:focus-visible/)
  assert.match(css, /\.admin-btn-secondary:focus-visible/)
  assert.doesNotMatch(css, /(^|\n)\s*(html|body|a|button|input|textarea|select)\b/)
})
