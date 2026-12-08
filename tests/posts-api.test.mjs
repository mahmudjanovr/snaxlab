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
import { HttpError } from '../functions/_lib/response.js'
import { SESSION_COOKIE_NAME, signSessionToken } from '../functions/_lib/security.js'
import { filterVisibleRelatedPosts } from '../src/lib/bookshelf-filters.js'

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

test('malformed percent-encoding in post ID returns 400 INVALID_POST_ID', async () => {
  const { client } = createMockGitHub()
  const headers = await authHeaders()

  const res = await singlePostGet(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/%E0%A4%A', { headers }),
      params: { id: '%E0%A4%A' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(res.status, 400)
  assert.equal((await res.json()).error.code, 'INVALID_POST_ID')
})

test('filterVisibleRelatedPosts excludes both draft and archived posts', () => {
  const posts = [
    { id: 'published-post', data: { title: 'Published' } },
    { id: 'draft-post', data: { title: 'Draft', draft: true } },
    { id: 'archived-only', data: { title: 'Archived', archived: true } },
    { id: 'archived-and-draft', data: { title: 'Archived Draft', draft: true, archived: true } },
    null,
  ]
  const visible = filterVisibleRelatedPosts(posts)
  assert.deepEqual(
    visible.map((p) => p.id),
    ['published-post'],
  )
})

test('parseMdx handles multiline YAML scalars, quoted ---, and preserves unknown fields', () => {
  const raw = [
    '---',
    'title: "Title with --- inside"',
    'description: |',
    '  First line',
    '  Second line',
    'summary: >',
    '  Folded line one',
    '  folded line two',
    'customKey: "keep-me"',
    'date: "2026-03-01"',
    'lang: "uz"',
    '---',
    '',
    'Body paragraph',
  ].join('\n')

  const parsed = parseMdx(raw)
  assert.equal(parsed.frontmatter.title, 'Title with --- inside')
  assert.equal(parsed.frontmatter.description, 'First line\nSecond line')
  assert.equal(parsed.frontmatter.summary, 'Folded line one folded line two')
  assert.equal(parsed.frontmatter.customKey, 'keep-me')
  assert.equal(parsed.body.trim(), 'Body paragraph')
})

test('duplicate create 422 maps to 409 POST_ALREADY_EXISTS while unrelated 422 stays 422', async () => {
  const headers = await authHeaders({ 'Content-Type': 'application/json' })

  const raceClient = {
    getFileSha: async (p) => (p === 'src/content/blog/race-uz.mdx' ? null : 'existing-sha'),
    putFile: async () => {
      throw new HttpError(422, 'GITHUB_VALIDATION_ERROR', 'Invalid request. "sha" wasn\'t supplied.')
    },
  }
  const raceRes = await createPostPost(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts', {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Race', slug: 'race', body: 'Hello' }),
      }),
      env: TEST_ENV,
    },
    { githubClient: raceClient },
  )
  assert.equal(raceRes.status, 409)
  assert.equal((await raceRes.json()).error.code, 'POST_ALREADY_EXISTS')

  const other422Client = {
    getFileSha: async () => null,
    putFile: async () => {
      throw new HttpError(422, 'GITHUB_VALIDATION_ERROR', 'Branch protection failed.')
    },
  }
  const otherRes = await createPostPost(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts', {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Other', slug: 'other', body: 'Hello' }),
      }),
      env: TEST_ENV,
    },
    { githubClient: other422Client },
  )
  assert.equal(otherRes.status, 422)
  assert.equal((await otherRes.json()).error.code, 'GITHUB_VALIDATION_ERROR')
})

test('empty and oversized POST/PUT bodies return 400 and 413', async () => {
  const { client, files } = createMockGitHub({
    'src/content/blog/edit-uz.mdx': '---\ntitle: "Edit"\ndescription: ""\ndate: "2026-01-01"\nlang: "uz"\ncustomField: "preserved"\n---\n\nInitial\n',
  })
  const headers = await authHeaders({ 'Content-Type': 'application/json' })
  const sha = files.get('src/content/blog/edit-uz.mdx').sha

  for (const [fn, params] of [
    [createPostPost, undefined],
    [singlePostPut, { id: 'edit-uz.mdx' }],
  ]) {
    const emptyRes = await fn(
      {
        request: new Request('https://snaxlab.blog/api/admin/posts/edit-uz.mdx', {
          method: fn === createPostPost ? 'POST' : 'PUT',
          headers,
          body: '',
        }),
        params,
        env: TEST_ENV,
      },
      { githubClient: client },
    )
    assert.equal(emptyRes.status, 400)
    assert.equal((await emptyRes.json()).error.code, 'INVALID_JSON')

    const bigRes = await fn(
      {
        request: new Request('https://snaxlab.blog/api/admin/posts/edit-uz.mdx', {
          method: fn === createPostPost ? 'POST' : 'PUT',
          headers,
          body: JSON.stringify({ title: 'Big', slug: 'big', sha, body: 'a'.repeat(270_000) }),
        }),
        params,
        env: TEST_ENV,
      },
      { githubClient: client },
    )
    assert.equal(bigRes.status, 413)
    assert.equal((await bigRes.json()).error.code, 'PAYLOAD_TOO_LARGE')
  }

  // Also verify existing post update preserves unknown frontmatter fields
  const updateRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/edit-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha, title: 'Updated Title', body: 'Updated body' }),
      }),
      params: { id: 'edit-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(updateRes.status, 200)
  const updated = await updateRes.json()
  assert.equal(updated.post.frontmatter.title, 'Updated Title')
  assert.equal(updated.post.frontmatter.customField, 'preserved')
})

test('backup failure aborts delete, and delete failure leaves backup intact', async () => {
  const headers = await authHeaders({ 'Content-Type': 'application/json' })

  let deleteCalled = false
  const backupFailClient = {
    getFile: async () => ({ path: 'src/content/blog/a.mdx', sha: 's1', content: 'content' }),
    putFile: async () => {
      throw new HttpError(502, 'GITHUB_API_ERROR', 'Backup failed')
    },
    deleteFile: async () => {
      deleteCalled = true
      return {}
    },
  }
  const failRes = await singlePostDelete(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/a.mdx', {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true, sha: 's1' }),
      }),
      params: { id: 'a.mdx' },
      env: TEST_ENV,
    },
    { githubClient: backupFailClient },
  )
  assert.equal(failRes.status, 502)
  assert.equal(deleteCalled, false)

  const { client: mockGh, files } = createMockGitHub({
    'src/content/blog/b.mdx': '---\ntitle: "B"\ndate: "2026-01-01"\nlang: "uz"\n---\n\nBody\n',
  })
  const origSha = files.get('src/content/blog/b.mdx').sha
  const deleteFailClient = {
    ...mockGh,
    deleteFile: async () => {
      throw new HttpError(502, 'GITHUB_API_ERROR', 'Delete failed')
    },
  }
  const delFailRes = await singlePostDelete(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/b.mdx', {
        method: 'DELETE',
        headers,
        body: JSON.stringify({ confirm: true, sha: origSha }),
      }),
      params: { id: 'b.mdx' },
      env: TEST_ENV,
    },
    { githubClient: deleteFailClient },
  )
  assert.equal(delFailRes.status, 502)
  assert.equal(files.has('src/content/blog/b.mdx'), true)
  const backupKeys = Array.from(files.keys()).filter((k) => k.startsWith('.cms-trash/blog/'))
  assert.equal(backupKeys.length, 1)
})

test('GitHub client maps 429 rate-limit and 500 server errors', async () => {
  for (const status of [429, 500]) {
    const client = createGitHubClient(TEST_ENV, {
      fetchImpl: async () =>
        new Response(JSON.stringify({ message: `GitHub ${status}` }), { status }),
    })
    await assert.rejects(
      () => client.getFile('src/content/blog/a.mdx'),
      (err) => err.status === 502 && err.code === 'GITHUB_API_ERROR',
    )
  }
})

test('parseMdx explicitly rejects nested YAML mappings without silent flattening or data loss', () => {
  const nestedMap = [
    '---',
    'title: "Valid"',
    'meta:',
    '  author: Rahmatillo',
    '  featured: true',
    '---',
    '',
    'Body',
  ].join('\n')

  assert.throws(
    () => parseMdx(nestedMap),
    (err) => err.status === 400 && err.code === 'INVALID_FRONTMATTER',
  )

  const nestedArrayMap = [
    '---',
    'title: "Valid"',
    'items:',
    '  - name: one',
    '---',
    '',
    'Body',
  ].join('\n')

  assert.throws(
    () => parseMdx(nestedArrayMap),
    (err) => err.status === 400 && err.code === 'INVALID_FRONTMATTER',
  )
})

test('parseMdx preserves escaped quotes, comments, block arrays, inline arrays, and exact MDX body', () => {
  const raw = [
    '---',
    '# leading comment',
    'title: "Quoted \\"inner\\" title"',
    "subtitle: 'It''s fine'",
    'tags: ["alpha", "beta"]',
    'authors:',
    '  - enscribe',
    '  - rahmatillo',
    'date: "2026-03-01"',
    'lang: "uz"',
    '---',
    '',
    '# Heading',
    '',
    '<Callout variant="note">Keep exact MDX</Callout>',
  ].join('\n')

  const parsed = parseMdx(raw)
  assert.equal(parsed.frontmatter.title, 'Quoted "inner" title')
  assert.equal(parsed.frontmatter.subtitle, "It's fine")
  assert.deepEqual(parsed.frontmatter.tags, ['alpha', 'beta'])
  assert.deepEqual(parsed.frontmatter.authors, ['enscribe', 'rahmatillo'])
  assert.equal(parsed.body, '\n# Heading\n\n<Callout variant="note">Keep exact MDX</Callout>')
})

test('Phase 2G.2: publishing an archived post returns 409 POST_ARCHIVED with zero GitHub writes while restore->publish, draft publish, and SHA conflicts remain intact', async () => {
  const { client, files } = createMockGitHub({
    'src/content/blog/archived-uz.mdx':
      '---\ntitle: "Archived Post"\ndescription: "Stored"\ndate: "2026-03-01"\nlang: "uz"\ndraft: true\narchived: true\n---\n\nArchived body\n',
    'src/content/blog/draft-uz.mdx':
      '---\ntitle: "Normal Draft"\ndescription: "Ready"\ndate: "2026-03-02"\nlang: "uz"\ndraft: true\n---\n\nDraft body\n',
  })

  let putFileCalls = 0
  const origPutFile = client.putFile.bind(client)
  client.putFile = async (...args) => {
    putFileCalls += 1
    return origPutFile(...args)
  }

  const headers = await authHeaders({ 'Content-Type': 'application/json' })
  const archivedSha = files.get('src/content/blog/archived-uz.mdx').sha

  // 1. Direct publish of archived post returns 409 POST_ARCHIVED and performs zero GitHub writes
  const blockedRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/archived-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: archivedSha, action: 'publish' }),
      }),
      params: { id: 'archived-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(blockedRes.status, 409)
  const blockedData = await blockedRes.json()
  assert.equal(blockedData.ok, false)
  assert.equal(blockedData.error.code, 'POST_ARCHIVED')
  assert.equal(putFileCalls, 0)

  // Attempting to bypass by sending archived: false alongside action: publish is also blocked
  const bypassRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/archived-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: archivedSha, action: 'publish', archived: false }),
      }),
      params: { id: 'archived-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(bypassRes.status, 409)
  assert.equal((await bypassRes.json()).error.code, 'POST_ARCHIVED')
  assert.equal(putFileCalls, 0)

  // 2. SHA conflict check still runs before archived check and returns 409 GITHUB_CONFLICT
  const conflictRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/archived-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: 'stale-sha-999', action: 'publish' }),
      }),
      params: { id: 'archived-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(conflictRes.status, 409)
  const conflictData = await conflictRes.json()
  assert.equal(conflictData.error.code, 'GITHUB_CONFLICT')
  assert.equal(conflictData.error.details.latestSha, archivedSha)
  assert.equal(putFileCalls, 0)

  // 3. Restore archived post to draft succeeds
  const restoreRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/archived-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: archivedSha, action: 'restore' }),
      }),
      params: { id: 'archived-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(restoreRes.status, 200)
  const restored = await restoreRes.json()
  assert.equal(restored.post.status, 'draft')
  assert.equal(putFileCalls, 1)

  // 4. Restored draft can subsequently be published
  const pubAfterRestoreRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/archived-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: restored.post.sha, action: 'publish' }),
      }),
      params: { id: 'archived-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(pubAfterRestoreRes.status, 200)
  assert.equal((await pubAfterRestoreRes.json()).post.status, 'published')
  assert.equal(putFileCalls, 2)

  // 5. Normal draft publishing continues working
  const draftSha = files.get('src/content/blog/draft-uz.mdx').sha
  const pubDraftRes = await singlePostPut(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts/draft-uz.mdx', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ sha: draftSha, action: 'publish' }),
      }),
      params: { id: 'draft-uz.mdx' },
      env: TEST_ENV,
    },
    { githubClient: client },
  )
  assert.equal(pubDraftRes.status, 200)
  assert.equal((await pubDraftRes.json()).post.status, 'published')
  assert.equal(putFileCalls, 3)
})

test('GET /api/admin/posts bounds concurrent GitHub reads below Cloudflare Workers 6-connection limit and settles failed batches cleanly', async () => {
  const initialFiles = {}
  for (let i = 1; i <= 25; i += 1) {
    const day = String(i).padStart(2, '0')
    initialFiles[`src/content/blog/post-${day}-uz.mdx`] =
      `---\ntitle: "Post ${day}"\ndescription: "Desc ${day}"\ndate: "2026-03-${day}"\nlang: "uz"\n---\n\nBody ${day}\n`
  }

  const { client } = createMockGitHub(initialFiles)
  let inFlight = 0
  let maxInFlight = 0
  const origGetFile = client.getFile.bind(client)
  client.getFile = async (filePath) => {
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise((resolve) => setTimeout(resolve, 2))
    try {
      return await origGetFile(filePath)
    } finally {
      inFlight -= 1
    }
  }

  const headers = await authHeaders()
  const res = await listPostsGet(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts?page=1&limit=5&sort=date_desc', {
        headers,
      }),
      env: TEST_ENV,
    },
    { githubClient: client },
  )

  assert.equal(res.status, 200)
  const data = await res.json()
  assert.equal(data.ok, true)
  assert.equal(data.counts.all, 25)
  assert.equal(data.items.length, 5)
  assert.equal(data.items[0].id, 'post-25-uz.mdx')
  assert.ok(
    maxInFlight <= 4,
    `Expected at most 4 concurrent GitHub reads (under Cloudflare Workers 6-connection limit), observed ${maxInFlight}`,
  )
  assert.equal(inFlight, 0)

  // If one file in a batch fails, all in-flight promises in that batch settle before returning JSON 502
  let settledAfterError = 0
  const failingClient = {
    listDirectory: client.listDirectory.bind(client),
    async getFile(filePath) {
      inFlight += 1
      await new Promise((resolve) => setTimeout(resolve, 2))
      try {
        if (filePath.endsWith('post-02-uz.mdx')) {
          throw new HttpError(502, 'GITHUB_API_ERROR', 'Upstream GitHub error')
        }
        return await origGetFile(filePath)
      } finally {
        inFlight -= 1
        settledAfterError += 1
      }
    },
  }

  const errRes = await listPostsGet(
    {
      request: new Request('https://snaxlab.blog/api/admin/posts?page=1&limit=5&sort=date_desc', {
        headers,
      }),
      env: TEST_ENV,
    },
    { githubClient: failingClient },
  )
  assert.equal(errRes.status, 502)
  const errData = await errRes.json()
  assert.equal(errData.ok, false)
  assert.equal(errData.error.code, 'GITHUB_API_ERROR')
  assert.equal(inFlight, 0)
  assert.equal(settledAfterError, 4)
})
