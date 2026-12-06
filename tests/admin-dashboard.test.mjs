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
  DASHBOARD_RECENT_LIMIT,
  computeBreakdown,
  createInitialDashboardState,
  dashboardReducer,
  loadDashboardOverview,
  normalizeDashboardPayload,
} from '../src/lib/admin/dashboard-state.js'

function createStore() {
  let state = createInitialDashboardState()
  const dispatch = (action) => {
    state = dashboardReducer(state, action)
  }
  return { getState: () => state, dispatch }
}

async function importDashboardView(tempDir) {
  const absPath = new URL('../src/components/admin/DashboardView.jsx', import.meta.url)
  const source = await readFile(absPath, 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: 'DashboardView.jsx',
  })
  const rewritten = transpiled.outputText.replace(
    /from\s+['"](\.[^'"]+)['"]/g,
    (full, relSpecifier) => {
      const targetUrl = new URL(relSpecifier, absPath).href
      return `from '${targetUrl}'`
    },
  )
  const outFile = path.join(tempDir, 'DashboardView.mjs')
  await writeFile(outFile, rewritten, 'utf8')
  return import(pathToFileURL(outFile).href)
}

test('loadDashboardOverview issues exactly one listPosts request, maps counts, and preserves recent order without mutating input', async () => {
  const store = createStore()
  const calls = []
  const rawPayload = Object.freeze({
    ok: true,
    counts: Object.freeze({ all: 21, published: 15, draft: 4, archived: 2 }),
    items: Object.freeze([
      { id: 'b-uz.mdx', slug: 'b', title: 'Second Post', date: '2026-12-05', lang: 'uz', status: 'published' },
      { id: 'a-en.mdx', slug: 'a', title: 'First Draft', date: '2026-12-01', lang: 'en', status: 'draft' },
    ]),
  })

  const api = {
    listPosts: async (params) => {
      calls.push(params)
      return rawPayload
    },
  }

  const res = await loadDashboardOverview(api, store.dispatch)
  assert.equal(res.ok, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], { page: 1, limit: DASHBOARD_RECENT_LIMIT, sort: 'date_desc' })

  const state = store.getState()
  assert.equal(state.status, 'success')
  assert.equal(state.isRefreshing, false)
  assert.deepEqual(state.counts, { all: 21, published: 15, draft: 4, archived: 2 })
  assert.deepEqual(
    state.recentPosts.map((p) => p.title),
    ['Second Post', 'First Draft'],
  )
  assert.deepEqual(state.breakdown, {
    total: 21,
    publishedPercent: 71,
    draftPercent: 19,
    archivedPercent: 10,
  })
})

test('dashboard-state handles empty collection and zero-count breakdown without division errors', async () => {
  const store = createStore()
  const api = {
    listPosts: async () => ({
      ok: true,
      counts: { all: 0, published: 0, draft: 0, archived: 0 },
      items: [],
    }),
  }

  await loadDashboardOverview(api, store.dispatch)
  const state = store.getState()
  assert.equal(state.status, 'empty')
  assert.deepEqual(state.breakdown, {
    total: 0,
    publishedPercent: 0,
    draftPercent: 0,
    archivedPercent: 0,
  })
  assert.deepEqual(computeBreakdown({ all: 0, published: 0, draft: 0, archived: 0 }), {
    total: 0,
    publishedPercent: 0,
    draftPercent: 0,
    archivedPercent: 0,
  })
})

test('loadDashboardOverview handles 500, network errors, retry, and malformed payloads safely', async () => {
  const store = createStore()

  // HTTP 500
  const err500 = await loadDashboardOverview(
    {
      listPosts: async () => {
        throw new AdminApiError(500, 'INTERNAL_ERROR', 'GitHub API unavailable.')
      },
    },
    store.dispatch,
  )
  assert.equal(err500.ok, false)
  assert.equal(store.getState().status, 'error')
  assert.equal(store.getState().error, 'GitHub API unavailable.')

  // Network error
  await loadDashboardOverview(
    {
      listPosts: async () => {
        throw new AdminApiError(0, 'NETWORK_ERROR', 'Network request failed.')
      },
    },
    store.dispatch,
  )
  assert.equal(store.getState().status, 'error')
  assert.equal(store.getState().error, 'Network request failed.')

  // Retry succeeds
  await loadDashboardOverview(
    {
      listPosts: async () => ({
        ok: true,
        counts: { all: 1, published: 1, draft: 0, archived: 0 },
        items: [{ id: 'x-uz.mdx', slug: 'x', title: 'Recovered', date: '2026-12-06', lang: 'uz', status: 'published' }],
      }),
    },
    store.dispatch,
  )
  assert.equal(store.getState().status, 'success')
  assert.equal(store.getState().error, null)
  assert.equal(store.getState().recentPosts[0].title, 'Recovered')

  // Malformed payloads
  for (const badPayload of [null, { ok: false }, { ok: true }, { ok: true, counts: {}, items: 'bad' }]) {
    assert.throws(() => normalizeDashboardPayload(badPayload))
  }

  await loadDashboardOverview({ listPosts: async () => ({ ok: true }) }, store.dispatch)
  assert.equal(store.getState().status, 'error')
  assert.equal(store.getState().error, 'Dashboard response is missing post counts.')
})

test('loadDashboardOverview invokes onSessionExpired on 401 and respects cancellation', async () => {
  const store = createStore()
  let expiredMessage = null

  const res401 = await loadDashboardOverview(
    {
      listPosts: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Login required.')
      },
    },
    store.dispatch,
    {
      onSessionExpired: (msg) => {
        expiredMessage = msg
      },
    },
  )
  assert.equal(res401.unauthorized, true)
  assert.equal(expiredMessage, 'Your session has expired. Please sign in again.')

  // Cancelled request must not overwrite state
  const store2 = createStore()
  const cancelledRes = await loadDashboardOverview(
    {
      listPosts: async () => ({
        ok: true,
        counts: { all: 3, published: 3, draft: 0, archived: 0 },
        items: [],
      }),
    },
    store2.dispatch,
    { isCancelled: () => true },
  )
  assert.equal(cancelledRes.cancelled, true)
  assert.equal(store2.getState().status, 'loading')
})

test('DashboardView renders loading, empty, error, and populated states with accessible markup and no fabricated metrics', async () => {
  const testsDir = path.dirname(new URL(import.meta.url).pathname)
  const tempDir = await mkdtemp(path.join(testsDir, '.tmp-dashboard-ui-'))
  try {
    const { default: DashboardView, DashboardContent } = await importDashboardView(tempDir)

    // Loading state (DashboardView initial SSR render)
    const loadingHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        api: { listPosts: async () => ({ ok: true, counts: { all: 0 }, items: [] }) },
        onNavigate: () => {},
        onSessionExpired: () => {},
      }),
    )
    assert.match(loadingHtml, /role="status"/)
    assert.match(loadingHtml, /Loading dashboard overview/)
    assert.match(loadingHtml, /New Post/)
    assert.match(loadingHtml, /Manage Posts/)
    assert.match(loadingHtml, /Media Library/)

    // Empty state
    const emptyHtml = renderToStaticMarkup(
      React.createElement(DashboardContent, {
        state: {
          ...createInitialDashboardState(),
          status: 'empty',
          isRefreshing: false,
        },
        onRefresh: () => {},
        onNavigate: () => {},
      }),
    )
    assert.match(emptyHtml, /No posts yet/)
    assert.match(emptyHtml, /Open Posts/)

    // Error state
    const errorHtml = renderToStaticMarkup(
      React.createElement(DashboardContent, {
        state: {
          ...createInitialDashboardState(),
          status: 'error',
          error: 'GitHub timeout',
          isRefreshing: false,
        },
        onRefresh: () => {},
        onNavigate: () => {},
      }),
    )
    assert.match(errorHtml, /role="alert"/)
    assert.match(errorHtml, /GitHub timeout/)
    assert.match(errorHtml, /Retry/)

    // Populated state
    const successHtml = renderToStaticMarkup(
      React.createElement(DashboardContent, {
        state: {
          status: 'success',
          counts: { all: 21, published: 15, draft: 4, archived: 2 },
          recentPosts: [
            { id: '1984-uzb.mdx', slug: '1984-uzb', title: '1984 Taqrizi', date: '2026-12-05', lang: 'uz', status: 'published' },
            { id: 'draft-en.mdx', slug: 'draft-en', title: 'Draft Essay', date: '2026-12-01', lang: 'en', status: 'draft' },
          ],
          breakdown: { total: 21, publishedPercent: 71, draftPercent: 19, archivedPercent: 10 },
          error: null,
          isRefreshing: false,
        },
        onRefresh: () => {},
        onNavigate: () => {},
      }),
    )
    assert.match(successHtml, /Total Posts/)
    assert.match(successHtml, /21/)
    assert.match(successHtml, /15/)
    assert.match(successHtml, /1984 Taqrizi/)
    assert.match(successHtml, /2026-12-05/)
    assert.match(successHtml, /View all posts/)
    assert.doesNotMatch(successHtml, /Last edited|Recently updated|Page views|Unique visitors/i)

    // Verify duplicate retry guard and quick-action navigation wiring in DashboardView source
    const viewSource = await readFile(
      new URL('../src/components/admin/DashboardView.jsx', import.meta.url),
      'utf8',
    )
    assert.match(viewSource, /if\s*\(inFlightRef\.current\s*\|\|\s*state\.isRefreshing\)/)
    assert.match(viewSource, /onNavigate\?\.\('posts'\)/)
    assert.match(viewSource, /onNavigate\?\.\('media'\)/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})
