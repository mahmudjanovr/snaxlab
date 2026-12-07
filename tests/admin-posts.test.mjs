import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

import { AdminApiError } from '../src/lib/admin/api-client.js'
import {
  POSTS_PAGE_LIMIT,
  buildPostsQueryParams,
  confirmDeletePost,
  createInitialPostsState,
  loadPosts,
  normalizePostsPayload,
  postsReducer,
  runPostLifecycleAction,
} from '../src/lib/admin/posts-state.js'

function createStore() {
  let state = createInitialPostsState()
  const dispatch = (action) => {
    state = postsReducer(state, action)
  }
  return { getState: () => state, dispatch }
}

async function importPostsView(tempDir) {
  const editorStub = path.join(tempDir, 'PostEditorView.mjs')
  await writeFile(editorStub, 'export default function PostEditorView() { return null }\n', 'utf8')

  const absPath = new URL('../src/components/admin/PostsView.jsx', import.meta.url)
  const source = await readFile(absPath, 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: 'PostsView.jsx',
  })
  const rewritten = transpiled.outputText.replace(
    /from\s+['"](\.[^'"]+)['"]/g,
    (full, relSpecifier) =>
      relSpecifier === './PostEditorView.jsx'
        ? `from './PostEditorView.mjs'`
        : `from '${new URL(relSpecifier, absPath).href}'`,
  )
  const outFile = path.join(tempDir, 'PostsView.mjs')
  await writeFile(outFile, rewritten, 'utf8')
  return import(pathToFileURL(outFile).href)
}

test('posts-state initializes cleanly, builds query params, and resets page on filter/search/sort changes', () => {
  const store = createStore()
  const initial = store.getState()
  assert.equal(initial.status, 'loading')
  assert.equal(initial.query.page, 1)
  assert.equal(initial.query.limit, POSTS_PAGE_LIMIT)
  assert.equal(initial.query.status, 'all')
  assert.equal(initial.query.sort, 'date_desc')

  store.dispatch({ type: 'SET_PAGE', page: 3 })
  assert.equal(store.getState().query.page, 3)

  store.dispatch({ type: 'SET_STATUS_FILTER', status: 'draft' })
  assert.equal(store.getState().query.status, 'draft')
  assert.equal(store.getState().query.page, 1)

  store.dispatch({ type: 'SET_PAGE', page: 2 })
  store.dispatch({ type: 'SET_SEARCH_QUERY', q: '  dante  ' })
  assert.equal(store.getState().query.q, 'dante')
  assert.equal(store.getState().query.page, 1)

  store.dispatch({ type: 'SET_PAGE', page: 4 })
  store.dispatch({ type: 'SET_SORT', sort: 'title_asc' })
  assert.equal(store.getState().query.sort, 'title_asc')
  assert.equal(store.getState().query.page, 1)

  assert.deepEqual(buildPostsQueryParams(store.getState().query), {
    page: 1,
    limit: POSTS_PAGE_LIMIT,
    status: 'draft',
    sort: 'title_asc',
    q: 'dante',
  })
})

test('loadPosts normalizes response, handles empty/error/401 states, and ignores stale responses', async () => {
  const store = createStore()
  const calls = []

  const okRes = await loadPosts(
    {
      listPosts: async (params) => {
        calls.push(params)
        return {
          ok: true,
          counts: { all: 12, published: 8, draft: 3, archived: 1 },
          pagination: { page: 1, limit: 10, total: 12, totalPages: 2 },
          items: [
            {
              id: 'faust-uzb.mdx',
              slug: 'faust-uzb',
              sha: 'sha-1',
              title: 'Faust',
              date: '2026-12-01',
              lang: 'uz',
              tags: ['adabiyot'],
              status: 'published',
            },
          ],
        }
      },
    },
    store.dispatch,
    store.getState().query,
  )

  assert.equal(okRes.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(store.getState().status, 'success')
  assert.equal(store.getState().items[0].sha, 'sha-1')
  assert.equal(store.getState().pagination.totalPages, 2)

  // Stale response must not overwrite state
  const staleRes = await loadPosts(
    {
      listPosts: async () => ({
        ok: true,
        counts: { all: 0, published: 0, draft: 0, archived: 0 },
        pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
        items: [],
      }),
    },
    store.dispatch,
    store.getState().query,
    { isStale: () => true },
  )
  assert.equal(staleRes.stale, true)
  assert.equal(store.getState().status, 'success')
  assert.equal(store.getState().items.length, 1)

  // Empty response
  await loadPosts(
    {
      listPosts: async () => ({
        ok: true,
        counts: { all: 0, published: 0, draft: 0, archived: 0 },
        pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
        items: [],
      }),
    },
    store.dispatch,
    store.getState().query,
  )
  assert.equal(store.getState().status, 'empty')

  // Error response
  await loadPosts(
    {
      listPosts: async () => {
        throw new AdminApiError(502, 'GITHUB_ERROR', 'GitHub upstream failed.')
      },
    },
    store.dispatch,
    store.getState().query,
  )
  assert.equal(store.getState().status, 'error')
  assert.equal(store.getState().error, 'GitHub upstream failed.')

  // 401 invokes onSessionExpired
  let expiredMsg = null
  const unauthRes = await loadPosts(
    {
      listPosts: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    store.dispatch,
    store.getState().query,
    {
      onSessionExpired: (msg) => {
        expiredMsg = msg
      },
    },
  )
  assert.equal(unauthRes.unauthorized, true)
  assert.equal(expiredMsg, 'Your session has expired. Please sign in again.')

  // Malformed payload
  assert.throws(() => normalizePostsPayload({ ok: true, items: 'not-array', counts: {} }))
})

test('runPostLifecycleAction sends SHA + action, refreshes list, and handles 409 conflict & 401', async () => {
  const store = createStore()
  const updateCalls = []
  let listCalls = 0
  const post = { id: 'draft-uz.mdx', title: 'Draft Post', sha: 'sha-old' }

  const api = {
    updatePost: async (id, body) => {
      updateCalls.push({ id, body })
      return { ok: true, deploymentPending: true }
    },
    listPosts: async () => {
      listCalls += 1
      return {
        ok: true,
        counts: { all: 1, published: 1, draft: 0, archived: 0 },
        pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
        items: [{ id: 'draft-uz.mdx', slug: 'draft-uz', title: 'Draft Post', sha: 'sha-new', status: 'published' }],
      }
    },
  }

  const res = await runPostLifecycleAction(api, store.dispatch, {
    post,
    action: 'publish',
    query: store.getState().query,
  })
  assert.equal(res.ok, true)
  assert.deepEqual(updateCalls[0], { id: 'draft-uz.mdx', body: { sha: 'sha-old', action: 'publish' } })
  assert.equal(listCalls, 1)
  assert.equal(store.getState().notice.deploymentPending, true)
  assert.match(store.getState().notice.message, /Post published/)
  assert.equal(store.getState().busyPostIds['draft-uz.mdx'], undefined)

  // 409 conflict preserves latestSha and does not overwrite
  const conflictRes = await runPostLifecycleAction(
    {
      updatePost: async () => {
        throw new AdminApiError(409, 'GITHUB_CONFLICT', 'Modified elsewhere.', {
          latestSha: 'sha-remote-999',
        })
      },
    },
    store.dispatch,
    { post, action: 'archive', query: store.getState().query },
  )
  assert.equal(conflictRes.conflict, true)
  assert.equal(store.getState().conflict.id, 'draft-uz.mdx')
  assert.equal(store.getState().conflict.latestSha, 'sha-remote-999')
  assert.equal(store.getState().busyPostIds['draft-uz.mdx'], undefined)

  // 401 session expiration
  let expired = false
  const res401 = await runPostLifecycleAction(
    {
      updatePost: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    store.dispatch,
    {
      post,
      action: 'unpublish',
      query: store.getState().query,
      onSessionExpired: () => {
        expired = true
      },
    },
  )
  assert.equal(res401.unauthorized, true)
  assert.equal(expired, true)
})

test('confirmDeletePost sends confirm: true + sha, refreshes list, steps back from empty page, and handles 409', async () => {
  const store = createStore()
  store.dispatch({ type: 'SET_PAGE', page: 2 })
  store.dispatch({
    type: 'OPEN_DELETE_DIALOG',
    post: { id: 'old-uz.mdx', title: 'Old Post', sha: 'sha-del-1' },
  })

  const deleteCalls = []
  const listPages = []
  const res = await confirmDeletePost(
    {
      deletePost: async (id, body) => {
        deleteCalls.push({ id, body })
        return {
          ok: true,
          deleted: true,
          backupPath: '.cms-trash/blog/2026-12-06-old-uz.mdx',
          deploymentPending: true,
        }
      },
      listPosts: async (params) => {
        listPages.push(params.page)
        if (params.page === 2) {
          return {
            ok: true,
            counts: { all: 10, published: 10, draft: 0, archived: 0 },
            pagination: { page: 2, limit: 10, total: 10, totalPages: 1 },
            items: [],
          }
        }
        return {
          ok: true,
          counts: { all: 10, published: 10, draft: 0, archived: 0 },
          pagination: { page: 1, limit: 10, total: 10, totalPages: 1 },
          items: [{ id: 'p1-uz.mdx', slug: 'p1-uz', title: 'Page 1 Post', sha: 's1', status: 'published' }],
        }
      },
    },
    store.dispatch,
    {
      post: store.getState().deleteTarget,
      query: store.getState().query,
    },
  )

  assert.equal(res.ok, true)
  assert.deepEqual(deleteCalls[0], {
    id: 'old-uz.mdx',
    body: { sha: 'sha-del-1', confirm: true },
  })
  assert.deepEqual(listPages, [2, 1])
  assert.equal(store.getState().deleteTarget, null)
  assert.equal(store.getState().query.page, 1)
  assert.equal(store.getState().notice.backupPath, '.cms-trash/blog/2026-12-06-old-uz.mdx')

  // 409 on delete
  store.dispatch({
    type: 'OPEN_DELETE_DIALOG',
    post: { id: 'old-uz.mdx', title: 'Old Post', sha: 'stale' },
  })
  const conflictDel = await confirmDeletePost(
    {
      deletePost: async () => {
        throw new AdminApiError(409, 'GITHUB_CONFLICT', 'Changed elsewhere', {
          latestSha: 'fresh-sha',
        })
      },
    },
    store.dispatch,
    {
      post: store.getState().deleteTarget,
      query: store.getState().query,
    },
  )
  assert.equal(conflictDel.conflict, true)
  assert.equal(store.getState().conflict.latestSha, 'fresh-sha')
  assert.equal(store.getState().deleteTarget, null)
})

test('PostsView renders loading, empty, conflict, delete dialog, and populated states with Phase 2F notice and duplicate locks', async () => {
  const testsDir = path.dirname(new URL(import.meta.url).pathname)
  const tempDir = await mkdtemp(path.join(testsDir, '.tmp-posts-ui-'))
  try {
    const { default: PostsView, PostsContent } = await importPostsView(tempDir)

    // Loading state
    const loadingHtml = renderToStaticMarkup(
      React.createElement(PostsView, {
        api: { listPosts: async () => ({ ok: true, items: [], counts: { all: 0 } }) },
      }),
    )
    assert.match(loadingHtml, /role="status"/)
    assert.match(loadingHtml, /Loading posts/)
    assert.match(loadingHtml, /New Post — available in Phase 2F/)
    assert.match(loadingHtml, /aria-disabled="true"/)

    // Populated + notice + conflict + delete modal
    const baseState = createInitialPostsState()
    const populatedHtml = renderToStaticMarkup(
      React.createElement(PostsContent, {
        state: {
          ...baseState,
          status: 'success',
          isRefreshing: false,
          counts: { all: 3, published: 1, draft: 1, archived: 1 },
          pagination: { page: 1, limit: 10, total: 3, totalPages: 1 },
          items: [
            { id: 'pub-uz.mdx', slug: 'pub-uz', title: 'Published Post', date: '2026-12-05', lang: 'uz', tags: ['essay'], status: 'published', sha: 's1' },
            { id: 'drf-uz.mdx', slug: 'drf-uz', title: 'Draft Post', date: '2026-12-04', lang: 'uz', tags: [], status: 'draft', sha: 's2' },
            { id: 'arc-uz.mdx', slug: 'arc-uz', title: 'Archived Post', date: '2026-12-03', lang: 'uz', tags: [], status: 'archived', sha: 's3' },
          ],
          notice: { message: 'Post published: "Published Post".', deploymentPending: true },
          conflict: { id: 'drf-uz.mdx', message: 'Modified elsewhere.', latestSha: 'new-sha-2' },
          deleteTarget: { id: 'arc-uz.mdx', title: 'Archived Post', sha: 's3' },
        },
        searchInput: '',
        onSearchInputChange: () => {},
        onSearchSubmit: (e) => e.preventDefault(),
        onClearSearch: () => {},
        onStatusChange: () => {},
        onSortChange: () => {},
        onPageChange: () => {},
        onRefresh: () => {},
        onResetFilters: () => {},
        onLifecycleAction: () => {},
        onRequestDelete: () => {},
        onConfirmDelete: () => {},
        onCancelDelete: () => {},
        onDismissNotice: () => {},
        onDismissConflict: () => {},
      }),
    )

    assert.match(populatedHtml, /Published Post/)
    assert.match(populatedHtml, /Draft Post/)
    assert.match(populatedHtml, /Archived Post/)
    assert.match(populatedHtml, /Unpublish/)
    assert.match(populatedHtml, /Publish/)
    assert.match(populatedHtml, /Archive/)
    assert.match(populatedHtml, /Restore/)
    assert.match(populatedHtml, /Site deployment is pending/)
    assert.match(populatedHtml, /Version conflict on/)
    assert.match(populatedHtml, /new-sha-2/)
    assert.match(populatedHtml, /role="dialog"/)
    assert.match(populatedHtml, /\.cms-trash\/blog\//)
    assert.match(populatedHtml, /Confirm Delete/)

    // Verify per-post & delete ref locks and absence of dangerouslySetInnerHTML
    const viewSource = await readFile(
      new URL('../src/components/admin/PostsView.jsx', import.meta.url),
      'utf8',
    )
    assert.match(viewSource, /busyIdsRef\.current\.has\(post\.id\)/)
    assert.match(viewSource, /deleteLockRef\.current/)
    assert.doesNotMatch(viewSource, /dangerouslySetInnerHTML/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('DeleteConfirmDialog focus trap cycles Tab and Shift+Tab, skips disabled controls, and handles empty containers', async () => {
  const testsDir = path.dirname(new URL(import.meta.url).pathname)
  const tempDir = await mkdtemp(path.join(testsDir, '.tmp-posts-trap-'))
  try {
    const { getFocusableElements, handleDialogTabKey } = await importPostsView(tempDir)

    const makeBtn = (name, { disabled = false, hidden = false } = {}) => {
      let focused = 0
      return {
        name,
        disabled,
        hidden,
        tabIndex: 0,
        getAttribute: () => null,
        focus() {
          focused += 1
        },
        get focusCount() {
          return focused
        },
      }
    }

    const closeBtn = makeBtn('close')
    const disabledBtn = makeBtn('disabled', { disabled: true })
    const hiddenBtn = makeBtn('hidden', { hidden: true })
    const cancelBtn = makeBtn('cancel')
    const confirmBtn = makeBtn('confirm')

    const container = {
      querySelectorAll: () => [closeBtn, disabledBtn, hiddenBtn, cancelBtn, confirmBtn],
    }

    const focusable = getFocusableElements(container)
    assert.deepEqual(
      focusable.map((b) => b.name),
      ['close', 'cancel', 'confirm'],
    )

    // Tab on last focusable wraps to first
    let prevented = false
    const wrappedForward = handleDialogTabKey(
      container,
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault() {
          prevented = true
        },
      },
      confirmBtn,
    )
    assert.equal(wrappedForward, true)
    assert.equal(prevented, true)
    assert.equal(closeBtn.focusCount, 1)

    // Shift+Tab on first focusable wraps to last
    prevented = false
    const wrappedBackward = handleDialogTabKey(
      container,
      {
        key: 'Tab',
        shiftKey: true,
        preventDefault() {
          prevented = true
        },
      },
      closeBtn,
    )
    assert.equal(wrappedBackward, true)
    assert.equal(prevented, true)
    assert.equal(confirmBtn.focusCount, 1)

    // Tab on middle element does not intercept
    prevented = false
    const middle = handleDialogTabKey(
      container,
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault() {
          prevented = true
        },
      },
      cancelBtn,
    )
    assert.equal(middle, false)
    assert.equal(prevented, false)

    // Empty container prevents default safely without throwing
    prevented = false
    const emptyRes = handleDialogTabKey(
      { querySelectorAll: () => [disabledBtn] },
      {
        key: 'Tab',
        shiftKey: false,
        preventDefault() {
          prevented = true
        },
      },
      null,
    )
    assert.equal(emptyRes, false)
    assert.equal(prevented, true)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('mutation refresh uses latest active query, prevents stale overwrite, and respects cancellation', async () => {
  const store = createStore()
  let activeQuery = { page: 1, limit: 10, status: 'all', sort: 'date_desc', q: '' }
  const refreshedQueries = []

  const api = {
    updatePost: async () => {
      // Simulate user changing filter while mutation is in flight
      activeQuery = { page: 1, limit: 10, status: 'draft', sort: 'date_desc', q: '' }
      return { ok: true, deploymentPending: true }
    },
    listPosts: async (params) => {
      refreshedQueries.push(params)
      return {
        ok: true,
        counts: { all: 5, published: 3, draft: 2, archived: 0 },
        pagination: { page: 1, limit: 10, total: 2, totalPages: 1 },
        items: [{ id: 'd1-uz.mdx', slug: 'd1-uz', title: 'Draft 1', sha: 's2', status: 'draft' }],
      }
    },
  }

  let reqCounter = 0
  const staleSafeRefresh = async (q) => {
    const id = ++reqCounter
    return loadPosts(api, store.dispatch, q, {
      isStale: () => id !== reqCounter,
    })
  }

  await runPostLifecycleAction(api, store.dispatch, {
    post: { id: 'p1-uz.mdx', title: 'Post 1', sha: 's1' },
    action: 'unpublish',
    getQuery: () => activeQuery,
    refreshPosts: staleSafeRefresh,
  })

  // Refresh used the latest active query ('draft'), not the obsolete 'all' query
  assert.equal(refreshedQueries.length, 1)
  assert.equal(refreshedQueries[0].status, 'draft')
  assert.equal(store.getState().items[0].id, 'd1-uz.mdx')

  // Cancelled mutation mid-flight does not dispatch MUTATION_SUCCESS or refresh
  const beforeNotice = store.getState().notice
  const cancelledRes = await runPostLifecycleAction(
    {
      updatePost: async () => ({ ok: true }),
      listPosts: async () => {
        throw new Error('should not refresh when cancelled')
      },
    },
    store.dispatch,
    {
      post: { id: 'p2-uz.mdx', title: 'Post 2', sha: 's2' },
      action: 'publish',
      getQuery: () => activeQuery,
      isCancelled: () => true,
    },
  )
  assert.equal(cancelledRes.stale, true)
  assert.equal(store.getState().notice, beforeNotice)
})
