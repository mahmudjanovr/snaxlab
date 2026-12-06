import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { onRequestPost as loginPost } from '../functions/api/admin/auth/login.js'
import { onRequestPost as logoutPost } from '../functions/api/admin/auth/logout.js'
import { onRequestGet as sessionGet } from '../functions/api/admin/auth/session.js'
import { requireAdmin } from '../functions/_lib/auth-middleware.js'
import { createGitHubClient } from '../functions/_lib/github.js'
import {
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifySessionToken,
} from '../functions/_lib/security.js'

const TEST_ENV = {
  ADMIN_PASSWORD: 'correct-horse-battery-staple',
  SESSION_SECRET: 'super-secret-session-signing-key-32bytes',
  GITHUB_TOKEN: 'ghp_test_token_value',
  GITHUB_OWNER: 'mahmudjanovr',
  GITHUB_REPO: 'snaxlab',
  GITHUB_BRANCH: 'main',
}

function makeRequest(url, { method = 'GET', headers = {}, body } = {}) {
  return new Request(url, {
    method,
    headers,
    body,
  })
}

function extractCookieValue(setCookieHeader, name) {
  assert.ok(setCookieHeader, 'Expected Set-Cookie header')
  const firstSegment = setCookieHeader.split(';')[0]
  const [cookieName, ...rest] = firstSegment.split('=')
  assert.equal(cookieName, name)
  return rest.join('=')
}

test('valid login creates signed HttpOnly Secure SameSite=Strict cookie', async () => {
  const req = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  })

  const res = await loginPost({ request: req, env: TEST_ENV })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('Cache-Control'), 'no-store')

  const data = await res.json()
  assert.equal(data.ok, true)
  assert.equal(data.authenticated, true)
  assert.equal(typeof data.expiresAt, 'number')

  const setCookie = res.headers.get('Set-Cookie')
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Strict/)
  assert.match(setCookie, /Secure/)
  assert.match(setCookie, /Path=\//)

  const token = extractCookieValue(setCookie, SESSION_COOKIE_NAME)
  const verified = await verifySessionToken(token, TEST_ENV.SESSION_SECRET)
  assert.equal(verified.valid, true)
  assert.equal(verified.payload.sub, 'admin')
})

test('invalid login returns 401 and sets no cookie', async () => {
  const req = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: 'wrong-password' }),
  })

  const res = await loginPost({ request: req, env: TEST_ENV })
  assert.equal(res.status, 401)
  assert.equal(res.headers.get('Set-Cookie'), null)

  const data = await res.json()
  assert.equal(data.ok, false)
  assert.equal(data.error.code, 'INVALID_CREDENTIALS')
})

test('session endpoint verifies valid cookie and rejects unauthorized requests', async () => {
  const { token } = await signSessionToken(TEST_ENV.SESSION_SECRET)

  const okReq = makeRequest('https://snaxlab.blog/api/admin/auth/session', {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}` },
  })
  const okRes = await sessionGet({ request: okReq, env: TEST_ENV })
  assert.equal(okRes.status, 200)
  const okData = await okRes.json()
  assert.equal(okData.authenticated, true)

  const missingReq = makeRequest('https://snaxlab.blog/api/admin/auth/session')
  const missingRes = await sessionGet({ request: missingReq, env: TEST_ENV })
  assert.equal(missingRes.status, 401)

  const tamperedReq = makeRequest('https://snaxlab.blog/api/admin/auth/session', {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=${token}tampered` },
  })
  const tamperedRes = await sessionGet({ request: tamperedReq, env: TEST_ENV })
  assert.equal(tamperedRes.status, 401)
})

test('session expiration rejects expired tokens', async () => {
  const now = 1_700_000_000
  const { token } = await signSessionToken(TEST_ENV.SESSION_SECRET, {
    ttlSeconds: 60,
    nowSeconds: now,
  })

  const validAtNow = await verifySessionToken(token, TEST_ENV.SESSION_SECRET, {
    nowSeconds: now + 30,
  })
  assert.equal(validAtNow.valid, true)

  const expiredLater = await verifySessionToken(token, TEST_ENV.SESSION_SECRET, {
    nowSeconds: now + 61,
  })
  assert.equal(expiredLater.valid, false)
  assert.equal(expiredLater.reason, 'TOKEN_EXPIRED')
})

test('logout clears session cookie with Max-Age=0', async () => {
  const req = makeRequest('https://snaxlab.blog/api/admin/auth/logout', {
    method: 'POST',
    headers: {
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
  })

  const res = await logoutPost({ request: req, env: TEST_ENV })
  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.ok, true)
  assert.equal(data.authenticated, false)

  const setCookie = res.headers.get('Set-Cookie')
  assert.match(setCookie, new RegExp(`^${SESSION_COOKIE_NAME}=;`))
  assert.match(setCookie, /Max-Age=0/)
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /SameSite=Strict/)
  assert.match(setCookie, /Secure/)
})

test('invalid Origin and missing CSRF header are rejected with 403', async () => {
  const badOriginReq = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil.example',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  })
  const badOriginRes = await loginPost({ request: badOriginReq, env: TEST_ENV })
  assert.equal(badOriginRes.status, 403)
  assert.equal((await badOriginRes.json()).error.code, 'INVALID_ORIGIN')

  const missingCsrfReq = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
    },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  })
  const missingCsrfRes = await loginPost({ request: missingCsrfReq, env: TEST_ENV })
  assert.equal(missingCsrfRes.status, 403)
  assert.equal((await missingCsrfRes.json()).error.code, 'CSRF_VALIDATION_FAILED')

  const { token } = await signSessionToken(TEST_ENV.SESSION_SECRET)
  const protectedMutateReq = makeRequest('https://snaxlab.blog/api/admin/post', {
    method: 'PUT',
    headers: {
      Origin: 'https://snaxlab.blog',
      Cookie: `${SESSION_COOKIE_NAME}=${token}`,
    },
  })
  await assert.rejects(
    () => requireAdmin({ request: protectedMutateReq, env: TEST_ENV }),
    (err) => err.status === 403 && err.code === 'CSRF_VALIDATION_FAILED',
  )
})

test('invalid request bodies return 400/415', async () => {
  const wrongContentType = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: 'password=123',
  })
  assert.equal((await loginPost({ request: wrongContentType, env: TEST_ENV })).status, 415)

  const invalidJson = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: '{bad json',
  })
  assert.equal((await loginPost({ request: invalidJson, env: TEST_ENV })).status, 400)

  const missingPassword = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({}),
  })
  const missingPasswordRes = await loginPost({ request: missingPassword, env: TEST_ENV })
  assert.equal(missingPasswordRes.status, 400)
  assert.equal((await missingPasswordRes.json()).error.code, 'MISSING_PASSWORD')
})

test('missing environment variables return 500 SERVER_MISCONFIGURED', async () => {
  const req = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: 'abc' }),
  })
  const res = await loginPost({ request: req, env: {} })
  assert.equal(res.status, 500)
  const data = await res.json()
  assert.equal(data.error.code, 'SERVER_MISCONFIGURED')

  assert.throws(
    () => createGitHubClient({}),
    (err) => err.status === 500 && err.code === 'SERVER_MISCONFIGURED',
  )
})

test('GitHub client reads files, SHA, directories, preserves snaxlab-admin User-Agent, and maps errors', async () => {
  let capturedHeaders
  const mockFetch = async (_url, init) => {
    capturedHeaders = init.headers
    return new Response(
      JSON.stringify({
        type: 'file',
        path: 'src/content/blog/test.mdx',
        sha: 'abc123sha',
        size: 12,
        html_url: 'https://github.com/mahmudjanovr/snaxlab/blob/main/src/content/blog/test.mdx',
        content: btoa('Hello world!'),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const client = createGitHubClient(TEST_ENV, { fetchImpl: mockFetch })
  const file = await client.getFile('src/content/blog/test.mdx')
  assert.equal(file.sha, 'abc123sha')
  assert.equal(file.content, 'Hello world!')
  assert.equal(capturedHeaders['User-Agent'], 'snaxlab-admin')

  const notFoundClient = createGitHubClient(TEST_ENV, {
    fetchImpl: async () => new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
  })
  assert.equal(await notFoundClient.getFileSha('missing.mdx'), null)

  const conflictClient = createGitHubClient(TEST_ENV, {
    fetchImpl: async () => new Response(JSON.stringify({ message: 'Conflict' }), { status: 409 }),
  })
  await assert.rejects(
    () => conflictClient.getFile('conflict.mdx'),
    (err) => err.status === 409 && err.code === 'GITHUB_CONFLICT',
  )

  const timeoutClient = createGitHubClient(TEST_ENV, {
    timeoutMs: 10,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const abortErr = new Error('Aborted')
          abortErr.name = 'AbortError'
          reject(abortErr)
        })
      }),
  })
  await assert.rejects(
    () => timeoutClient.getFile('slow.mdx'),
    (err) => err.status === 504 && err.code === 'GITHUB_TIMEOUT',
  )
})

test('functions/ contains zero Node-only APIs for Cloudflare Pages Workers compatibility', () => {
  function walk(dir) {
    const entries = readdirSync(dir)
    let files = []
    for (const entry of entries) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) {
        files = files.concat(walk(full))
      } else if (full.endsWith('.js') || full.endsWith('.mjs')) {
        files.push(full)
      }
    }
    return files
  }

  const functionFiles = walk(join(process.cwd(), 'functions'))
  assert.ok(functionFiles.length >= 8)

  for (const filePath of functionFiles) {
    const source = readFileSync(filePath, 'utf8')
    assert.doesNotMatch(source, /['"]node:/, `Node built-in import found in ${filePath}`)
    assert.doesNotMatch(source, /\bBuffer\b/, `Node Buffer found in ${filePath}`)
    assert.doesNotMatch(source, /\bprocess\.env\b/, `process.env found in ${filePath}`)
  }
})

test('SESSION_SECRET strength rejects missing, empty, and short (<32 char) secrets without leaking value', async () => {
  for (const badSecret of [undefined, '', '   ', 'too-short-secret-31-chars-12345']) {
    const env = {
      ADMIN_PASSWORD: TEST_ENV.ADMIN_PASSWORD,
      ...(badSecret !== undefined ? { SESSION_SECRET: badSecret } : {}),
    }

    const loginReq = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://snaxlab.blog',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
    })
    const loginRes = await loginPost({ request: loginReq, env })
    assert.equal(loginRes.status, 500)
    const loginBody = await loginRes.json()
    assert.equal(loginBody.error.code, 'SERVER_MISCONFIGURED')
    if (badSecret && badSecret.trim()) {
      assert.ok(!loginBody.error.message.includes(badSecret))
    }

    const sessionReq = makeRequest('https://snaxlab.blog/api/admin/auth/session', {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=anything.here` },
    })
    const sessionRes = await sessionGet({ request: sessionReq, env })
    assert.equal(sessionRes.status, 500)
    assert.equal((await sessionRes.json()).error.code, 'SERVER_MISCONFIGURED')
  }

  const exact32 = 'a'.repeat(32)
  const { token } = await signSessionToken(exact32)
  const verified = await verifySessionToken(token, exact32)
  assert.equal(verified.valid, true)
})

test('cookie Secure flag is set on HTTPS and omitted on local HTTP', async () => {
  const httpsReq = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  })
  const httpsRes = await loginPost({ request: httpsReq, env: TEST_ENV })
  assert.equal(httpsRes.status, 200)
  assert.match(httpsRes.headers.get('Set-Cookie'), /; Secure/)

  const httpReq = makeRequest('http://localhost:8788/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:8788',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  })
  const httpRes = await loginPost({ request: httpReq, env: TEST_ENV })
  assert.equal(httpRes.status, 200)
  const httpCookie = httpRes.headers.get('Set-Cookie')
  assert.match(httpCookie, /HttpOnly/)
  assert.match(httpCookie, /SameSite=Strict/)
  assert.doesNotMatch(httpCookie, /Secure/)
})

test('ALLOWED_ORIGINS allowlist permits configured secondary origin', async () => {
  const envWithAllowlist = {
    ...TEST_ENV,
    ALLOWED_ORIGINS: 'https://snaxlab.pages.dev, https://preview.snaxlab.pages.dev',
  }

  const allowedReq = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.pages.dev',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  })
  const allowedRes = await loginPost({ request: allowedReq, env: envWithAllowlist })
  assert.equal(allowedRes.status, 200)

  const disallowedReq = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://other.pages.dev',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ password: TEST_ENV.ADMIN_PASSWORD }),
  })
  const disallowedRes = await loginPost({ request: disallowedReq, env: envWithAllowlist })
  assert.equal(disallowedRes.status, 403)
  assert.equal((await disallowedRes.json()).error.code, 'INVALID_ORIGIN')
})

test('oversized request returns 413 and non-object JSON payloads return 400', async () => {
  const oversizedBody = JSON.stringify({ password: 'x'.repeat(9000) })
  const oversizedReq = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://snaxlab.blog',
      'X-Requested-With': 'fetch',
    },
    body: oversizedBody,
  })
  const oversizedRes = await loginPost({ request: oversizedReq, env: TEST_ENV })
  assert.equal(oversizedRes.status, 413)
  assert.equal((await oversizedRes.json()).error.code, 'PAYLOAD_TOO_LARGE')

  for (const nonObjectBody of ['[]', '["pw"]', '"string"', '123', 'null']) {
    const req = makeRequest('https://snaxlab.blog/api/admin/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://snaxlab.blog',
        'X-Requested-With': 'fetch',
      },
      body: nonObjectBody,
    })
    const res = await loginPost({ request: req, env: TEST_ENV })
    assert.equal(res.status, 400)
    assert.equal((await res.json()).error.code, 'INVALID_JSON')
  }
})

test('GitHub client listDirectory and 401/403/422 error mappings', async () => {
  const listClient = createGitHubClient(TEST_ENV, {
    fetchImpl: async () =>
      new Response(
        JSON.stringify([
          { name: 'post-a.mdx', path: 'src/content/blog/post-a.mdx', sha: 's1', type: 'file', size: 100 },
          { name: 'sub', path: 'src/content/blog/sub', sha: 's2', type: 'dir', size: 0 },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  })
  const entries = await listClient.listDirectory('src/content/blog')
  assert.equal(entries.length, 2)
  assert.equal(entries[0].name, 'post-a.mdx')
  assert.equal(entries[1].type, 'dir')

  for (const [status, expectedCode] of [
    [401, 'GITHUB_AUTH_ERROR'],
    [403, 'GITHUB_AUTH_ERROR'],
    [422, 'GITHUB_VALIDATION_ERROR'],
  ]) {
    const errClient = createGitHubClient(TEST_ENV, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: `Err ${status}` }), { status }),
    })
    await assert.rejects(
      () => errClient.getFile('src/content/blog/post-a.mdx'),
      (err) => err.code === expectedCode,
    )
  }
})
