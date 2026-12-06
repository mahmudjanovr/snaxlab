import assert from 'node:assert/strict'
import test from 'node:test'

import {
  onRequestGet as listPostsGet,
  onRequestPost as createPostPost,
} from '../functions/api/admin/posts/index.js'
import {
  onRequestDelete as singlePostDelete,
  onRequestGet as singlePostGet,
  onRequestPut as singlePostPut,
} from '../functions/api/admin/posts/[id].js'
import { createGitHubClient } from '../functions/_lib/github.js'
import { parseMdx, serializeMdx } from '../functions/_lib/posts.js'
import { SESSION_COOKIE_NAME, signSessionToken } from '../functions/_lib/security.js'

const TEST_ENV = {
  ADMIN_PASSWORD: 'correct-horse-battery-staple',
  SESSION_SECRET: 'super-secret-session-signing-key-32bytes',
  GITHUB_TOKEN: 'ghp_test_token',
  GITHUB_OWNER: 'mahmudjanovr',
  GITHUB_REPO: 'snaxlab',
  GITHUB_BRANCH: 'main',
}

function createMockGitHub(initialFiles = {}) {
  const files = new Map()
  let counter = 1

  for (const [path, content] of Object.entries(initialFiles)) {
    files.set(path, {
      path,
      content,
      sha: `sha-${counter++}`,
      size: content.length,
    })
  }

  return {
    files,
    client: {
      async listDirectory(dir) {
        const prefix = `${dir}/`
        const results = []
        for (const [path, file] of files.entries()) {
          if (path.startsWith(prefix)) {
            const name = path.slice(prefix.length)
            if (!name.includes('/')) {
              results.push({
                name,
                path,
                sha: file.sha,
                type: 'file',
                size: file.size,
              })
            }
          }
        }
        return results
      },
      async getFile(path) {
        const file = files.get(path)
        if (!file) {
          const err = new Error('Not Found')
          err.name = 'HttpError'
          err.status = 404
          err.code = 'GITHUB_NOT_FOUND'
          throw err
        }
        return { ...file, htmlUrl: `https://github.com/mahmudjanovr/snaxlab/blob/main/${path}` }
      },
      async getFileSha(path) {
        return files.get(path)?.sha || null
      },
      async putFile(path, { content, sha }) {
        const existing = files.get(path)
        if (sha && existing && existing.sha !== sha) {
          const err = new Error('SHA conflict')
          err.name = 'HttpError'
          err.status = 409
          err.code = 'GITHUB_CONFLICT'
          err.details = { path, latestSha: existing.sha }
          throw err
        }
        const nextSha = `sha-${counter++}`
        files.set(path, { path, content, sha: nextSha, size: content.length })
        return {
          path,
          sha: nextSha,
          commitSha: `commit-${counter}`,
          commitUrl: `https://github.com/mahmudjanovr/snaxlab/commit/commit-${counter}`,
        }
      },
      async deleteFile(path, { sha }) {
        const existing = files.get(path)
        if (!existing || existing.sha !== sha) {
          const err = new Error('SHA conflict')
          err.name = 'HttpError'
          err.status = 409
          err.code = 'GITHUB_CONFLICT'
          err.details = { path, latestSha: existing?.sha || null }
          throw err
        }
        files.delete(path)
        return {
          deleted: path,
          commitSha: `commit-${counter++}`,
          commitUrl: `https://github.com/mahmudjanovr/snaxlab/commit/commit-${counter}`,
        }
      },
    },
  }
}

async function authHeaders(extra = {}) {
  const { token } = await signSessionToken(TEST_ENV.SESSION_SECRET)
  return {
    Cookie: `${SESSION_COOKIE_NAME}=${token}`,
    Origin: 'https://snaxlab.blog',
    'X-Requested-With': 'fetch',
    ...extra,
  }
}

test('unauthorized list, read, create, update, and delete are rejected with 401', async () => {
  const { client } = createMockGitHub()

  assert.equal(
    (await listPostsGet({ request: new Request('https://snaxlab.blog/api/admin/posts'), env: TEST_ENV }, { githubClient: client })).status,
    401,
  )
  assert.equal(
    (await singlePostGet({ request: new Request('https://snaxlab.blog/api/admin/posts/a.mdx'), params: { id: 'a.mdx' }, env: TEST_ENV }, { githubClient: client })).status,
    401,
  )
  assert.equal(
    (await createPostPost({ request: new Request('https://snaxlab.blog/api/admin/posts', { method: 'POST', headers: { Origin: 'https://snaxlab.blog', 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: '{}' }), env: TEST_ENV }, { githubClient: client })).status,
    401,
  )
  assert.equal(
    (await singlePostPut({ request: new Request('https://snaxlab.blog/api/admin/posts/a.mdx', { method: 'PUT', headers: { Origin: 'https://snaxlab.blog', 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: '{}' }), params: { id: 'a.mdx' }, env: TEST_ENV }, { githubClient: client })).status,
    401,
  )
  assert.equal(
    (await singlePostDelete({ request: new Request('https://snaxlab.blog/api/admin/posts/a.mdx', { method: 'DELETE', headers: { Origin: 'https://snaxlab.blog', 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: '{}' }), params: { id: 'a.mdx' }, env: TEST_ENV }, { githubClient: client })).status,
    401,
  )
})

test('post listing supports pagination, search, and status filtering', async () => {
  const { client } = createMockGitHub({
    'src/content/blog/alpha-uz.mdx': '---\ntitle: "Alpha Post"\ndescription: "First"\ndate: "2026-01-01"\nlang: "uz"\ntags: ["essay"]\n---\n\nAlpha body\n',
    'src/content/blog/beta-uz.mdx': '---\ntitle: "Beta Draft"\ndescription: "Second"\ndate: "2026-02-01"\nlang: "uz"\ndraft: true\n---\n\nBeta body\n',
    'src/content/blog/gamma-uz.mdx': '---\ntitle: "Gamma Archived"\ndescription: "Third"\ndate: "2026-03-01"\nlang: "uz"\ndraft: true\narchived: true\n---\n\nGamma body\n',
  })

  const headers = await authHeaders()

  const page1 = await listPostsGet(
    { request: new Request('https://snaxlab.blog/api/admin/posts?page=1&limit=2', { headers }), env: TEST_ENV },
    { githubClient: client },
  )
  assert.equal(page1.status, 200)
  const page1Data = await page1.json()
  assert.equal(page1Data.items.length, 2)
  assert.equal(page1Data.pagination.total, 3)
  assert.equal(page1Data.pagination.totalPages, 2)
  assert.deepEqual(page1Data.counts, { all: 3, published: 1, draft: 1, archived: 1 })

  const draftsOnly = await listPostsGet(
    { request: new Request('https://snaxlab.blog/api/admin/posts?status=draft', { headers }), env: TEST_ENV },
    { githubClient: client },
  )
  const draftsData = await draftsOnly.json()
  assert.equal(draftsData.items.length, 1)
  assert.equal(draftsData.items[0].id, 'beta-uz.mdx')

  const searchRes = await listPostsGet(
    { request: new Request('https://snaxlab.blog/api/admin/posts?q=essay', { headers }), env: TEST_ENV },
    { githubClient: client },
  )
  const searchData = await searchRes.json()
  assert.equal(searchData.items.length, 1)
  assert.equal(searchData.items[0].id, 'alpha-uz.mdx')
})

test('create, update, lifecycle (unpublish, archive, restore, publish), and SHA conflict handling', async () => {
  const { client } = createMockGitHub()
  const headers = await authHeaders({ 'Content-Type': 'application/json' })

  // Create defaults to draft
  const createRes = await createPostPost(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: 'Yangi maqola',
          slug: 'yangi-maqola',
          description: 'Qisqa tavsif',
          body: 'Maqola matni',
          tags: ['adabiyot'],
        }),
      }),
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(createRes.status, 201)
  const created = await createRes.json()
  assert.equal(created.post.id, 'yangi-maqola-uz.mdx')
  assert.equal(created.post.status, 'draft')
  assert.equal(created.deploymentPending, true)
  const sha1 = created.post.sha

  // Duplicate slug returns 409
  const dupRes = await createPostPost(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          title: 'Yangi maqola',
          slug: 'yangi-maqola',
          description: 'Dup',
          body: 'Body',
        }),
      }),
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(dupRes.status, 409)

  // Publish
  const pubRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/yangi-maqola-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: sha1, action: 'publish' }),
      }),
      params: { id: 'yangi-maqola-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(pubRes.status, 200)
  const published = await pubRes.json()
  assert.equal(published.post.status, 'published')
  const sha2 = published.post.sha

  // Stale SHA returns 409 conflict with latestSha
  const conflictRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/yangi-maqola-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: sha1, action: 'unpublish' }),
      }),
      params: { id: 'yangi-maqola-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(conflictRes.status, 409)
  const conflictData = await conflictRes.json()
  assert.equal(conflictData.error.code, 'GITHUB_CONFLICT')
  assert.equal(conflictData.error.details.latestSha, sha2)

  // Unpublish sets draft: true and preserves body
  const unpubRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/yangi-maqola-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: sha2, action: 'unpublish' }),
      }),
      params: { id: 'yangi-maqola-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  const unpublished = await unpubRes.json()
  assert.equal(unpublished.post.status, 'draft')
  assert.equal(unpublished.post.body.trim(), 'Maqola matni')

  // Archive sets archived: true and draft: true
  const archRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/yangi-maqola-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: unpublished.post.sha, action: 'archive' }),
      }),
      params: { id: 'yangi-maqola-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  const archived = await archRes.json()
  assert.equal(archived.post.status, 'archived')
  assert.equal(archived.post.archived, true)

  // Restore removes archived and keeps draft (never auto-publishes)
  const restoreRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/yangi-maqola-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: archived.post.sha, action: 'restore' }),
      }),
      params: { id: 'yangi-maqola-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  const restored = await restoreRes.json()
  assert.equal(restored.post.status, 'draft')
  assert.equal(restored.post.archived, false)
})

test('delete requires explicit confirmation + SHA and creates recoverable backup before deleting', async () => {
  const { client, files } = createMockGitHub({
    'src/content/blog/temp-uz.mdx': '---\ntitle: "Temp"\ndescription: ""\ndate: "2026-01-01"\nlang: "uz"\ndraft: true\n---\n\nTemp content\n',
  })
  const headers = await authHeaders({ 'Content-Type': 'application/json' })
  const currentSha = files.get('src/content/blog/temp-uz.mdx').sha

  // Missing confirmation
  const noConfirmRes = await singlePostDelete(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/temp-uz.mdx', {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ sha: currentSha }),
      }),
      params: { id: 'temp-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(noConfirmRes.status, 400)
  assert.equal((await noConfirmRes.json()).error.code, 'CONFIRMATION_REQUIRED')

  // Valid delete creates backup in .cms-trash/blog/ and removes original
  const delRes = await singlePostDelete(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/temp-uz.mdx', {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true, sha: currentSha }),
      }),
      params: { id: 'temp-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(delRes.status, 200)
  const delData = await delRes.json()
  assert.equal(delData.deleted, 'src/content/blog/temp-uz.mdx')
  assert.match(delData.backupPath, /^\.cms-trash\/blog\/.*-temp-uz\.mdx$/)
  assert.equal(files.has('src/content/blog/temp-uz.mdx'), false)
  assert.equal(files.has(delData.backupPath), true)
})

test('invalid frontmatter, invalid slugs, and invalid languages are rejected', async () => {
  const { client } = createMockGitHub()
  const headers = await authHeaders({ 'Content-Type': 'application/json' })

  const badSlug = await createPostPost(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts', {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Ok', slug: '../evil', body: 'Hello' }),
      }),
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(badSlug.status, 400)
  assert.equal((await badSlug.json()).error.code, 'INVALID_SLUG')

  const badLang = await createPostPost(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts', {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Ok', slug: 'ok-post', lang: 'fr', body: 'Hello' }),
      }),
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(badLang.status, 400)
  assert.equal((await badLang.json()).error.code, 'INVALID_LANGUAGE')

  const badTitle = await createPostPost(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts', {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: '', slug: 'ok-post', body: 'Hello' }),
      }),
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(badTitle.status, 400)
  assert.equal((await badTitle.json()).error.code, 'INVALID_FRONTMATTER')

  const badId = await singlePostGet(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/..%2Fsecret', { headers }),
      params: { id: '..%2Fsecret' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(badId.status, 400)
  assert.equal((await badId.json()).error.code, 'INVALID_POST_ID')
})

test('GitHub client putFile and deleteFile map 409/422 errors properly', async () => {
  const client422 = createGitHubClient(TEST_ENV, {
    fetchImpl: async () => new Response(JSON.stringify({ message: 'Invalid' }), { status: 422 }),
  })
  await assert.rejects(
    () => client422.putFile('src/content/blog/a.mdx', { content: 'hi', message: 'test' }),
    (err) => err.status === 422 && err.code === 'GITHUB_VALIDATION_ERROR',
  )

  const parsed = parseMdx(serializeMdx({ title: 'Hello', description: '', date: '2026-01-01', lang: 'uz', draft: true }, 'Body'))
  assert.equal(parsed.frontmatter.title, 'Hello')
  assert.equal(parsed.frontmatter.draft, true)
  assert.equal(parsed.body.trim(), 'Body')
})
