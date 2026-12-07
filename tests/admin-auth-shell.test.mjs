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
  ADMIN_SECTIONS,
  authReducer,
  buildAdminUrl,
  checkSession,
  createInitialAuthState,
  handleUnauthorized,
  normalizeAdminPath,
  resolveAdminSection,
  submitLogin,
  submitLogout,
} from '../src/lib/admin/auth-state.js'

function createStore() {
  let state = createInitialAuthState()
  const dispatch = (action) => {
    state = authReducer(state, action)
  }
  return { getState: () => state, dispatch }
}

async function importJsxComponent(relativePath, tempDir, { skipImport = false } = {}) {
  const absPath = new URL(relativePath, import.meta.url)
  const source = await readFile(absPath, 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: path.basename(absPath.pathname),
  })

  // Rewrite relative imports to absolute file:// URLs so temp module resolves cleanly
  const rewritten = transpiled.outputText.replace(
    /from\s+['"](\.[^'"]+)['"]/g,
    (full, relSpecifier) => {
      if (relSpecifier.endsWith('.jsx')) {
        return `from './${path.basename(relSpecifier, '.jsx')}.mjs'`
      }
      const targetUrl = new URL(relSpecifier, absPath).href
      return `from '${targetUrl}'`
    },
  )

  const outFile = path.join(tempDir, `${path.basename(absPath.pathname, '.jsx')}.mjs`)
  await writeFile(outFile, rewritten, 'utf8')
  if (skipImport) return null
  return import(pathToFileURL(outFile).href)
}

test('auth-state checks session and transitions between loading, authenticated, and unauthenticated', async () => {
  const store = createStore()
  assert.equal(store.getState().status, 'loading')

  const okApi = {
    getSession: async () => ({ ok: true, authenticated: true, expiresAt: 1900000000 }),
  }
  const authed = await checkSession(okApi, store.dispatch)
  assert.equal(authed, true)
  assert.equal(store.getState().status, 'authenticated')
  assert.equal(store.getState().expiresAt, 1900000000)
  assert.equal(store.getState().error, null)

  const unauthApi = {
    getSession: async () => {
      throw new AdminApiError(401, 'UNAUTHORIZED', 'Login required.')
    },
  }
  const unauthed = await checkSession(unauthApi, store.dispatch)
  assert.equal(unauthed, false)
  assert.equal(store.getState().status, 'unauthenticated')
  assert.equal(store.getState().error, null)

  const failApi = {
    getSession: async () => {
      throw new AdminApiError(500, 'HTTP_ERROR', 'Server unavailable.')
    },
  }
  await checkSession(failApi, store.dispatch)
  assert.equal(store.getState().status, 'unauthenticated')
  assert.equal(store.getState().error, 'Server unavailable.')
})

test('submitLogin validates input, prevents duplicate submissions, handles 401 failure, and succeeds', async () => {
  const store = createStore()
  let loginCalls = 0

  const api = {
    login: async (password) => {
      loginCalls += 1
      if (password !== 'correct-pass') {
        throw new AdminApiError(401, 'INVALID_CREDENTIALS', 'Invalid admin password.')
      }
      return { ok: true, authenticated: true, expiresAt: 2000000000 }
    },
  }

  // Empty password should fail without calling API
  const emptyRes = await submitLogin(api, store.dispatch, '')
  assert.equal(emptyRes.ok, false)
  assert.equal(loginCalls, 0)
  assert.equal(store.getState().error, 'Password is required.')

  // Duplicate submission while isSubmitting is true should be ignored
  const dupRes = await submitLogin(api, store.dispatch, 'correct-pass', { isSubmitting: true })
  assert.equal(dupRes.ignored, true)
  assert.equal(loginCalls, 0)

  // Invalid credentials (401)
  const badRes = await submitLogin(api, store.dispatch, 'wrong-pass')
  assert.equal(badRes.ok, false)
  assert.equal(loginCalls, 1)
  assert.equal(store.getState().status, 'unauthenticated')
  assert.equal(store.getState().isSubmitting, false)
  assert.equal(store.getState().error, 'Invalid admin password.')

  // Valid credentials
  const okRes = await submitLogin(api, store.dispatch, 'correct-pass')
  assert.equal(okRes.ok, true)
  assert.equal(loginCalls, 2)
  assert.equal(store.getState().status, 'authenticated')
  assert.equal(store.getState().error, null)
  assert.equal(store.getState().expiresAt, 2000000000)
})

test('submitLogout and handleUnauthorized clear authenticated state safely', async () => {
  const store = createStore()
  store.dispatch({ type: 'SESSION_AUTHENTICATED', expiresAt: 2000000000 })

  // Duplicate logout while in flight is ignored
  const ignored = await submitLogout({ logout: async () => {} }, store.dispatch, {
    isLoggingOut: true,
  })
  assert.equal(ignored.ignored, true)

  // Logout still transitions to unauthenticated even if API returns 401
  await submitLogout(
    {
      logout: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    store.dispatch,
  )
  assert.equal(store.getState().status, 'unauthenticated')
  assert.equal(store.getState().expiresAt, null)
  assert.equal(store.getState().isLoggingOut, false)

  // Expired session handler sets sessionMessage
  store.dispatch({ type: 'SESSION_AUTHENTICATED', expiresAt: 2000000000 })
  handleUnauthorized(store.dispatch)
  assert.equal(store.getState().status, 'unauthenticated')
  assert.equal(store.getState().sessionMessage, 'Your session has expired. Please sign in again.')
})

test('resolveAdminSection and buildAdminUrl handle valid, default, and invalid sections', () => {
  assert.deepEqual(
    ADMIN_SECTIONS.map((s) => s.label),
    ['Dashboard', 'Posts', 'Media Library'],
  )
  assert.equal(resolveAdminSection(''), 'dashboard')
  assert.equal(resolveAdminSection('?section=posts'), 'posts')
  assert.equal(resolveAdminSection('?section=media'), 'media')
  assert.equal(resolveAdminSection('?section=unknown'), 'dashboard')

  assert.equal(buildAdminUrl('dashboard'), '/admin')
  assert.equal(buildAdminUrl('posts'), '/admin?section=posts')
  assert.equal(buildAdminUrl('media'), '/admin?section=media')
})

test('LoginView and AdminShell render accessible markup and active navigation states', async () => {
  const testsDir = path.dirname(new URL(import.meta.url).pathname)
  const tempDir = await mkdtemp(path.join(testsDir, '.tmp-admin-ui-'))
  try {
    const { default: LoginView } = await importJsxComponent(
      '../src/components/admin/LoginView.jsx',
      tempDir,
    )
    const { default: AdminShell } = await importJsxComponent(
      '../src/components/admin/AdminShell.jsx',
      tempDir,
    )

    const loginHtml = renderToStaticMarkup(
      React.createElement(LoginView, {
        onSubmit: async () => ({ ok: true }),
        isSubmitting: false,
        error: 'Invalid admin password.',
        sessionMessage: 'Your session has expired. Please sign in again.',
      }),
    )
    assert.match(loginHtml, /Mahmudjonov formati/)
    assert.match(loginHtml, /Admin Password/)
    assert.match(loginHtml, /role="alert"/)
    assert.match(loginHtml, /Invalid admin password\./)
    assert.match(loginHtml, /role="status"/)
    assert.match(loginHtml, /Your session has expired\. Please sign in again\./)
    assert.match(loginHtml, /aria-invalid="true"/)
    assert.match(loginHtml, /Show password/)

    const submittingHtml = renderToStaticMarkup(
      React.createElement(LoginView, {
        onSubmit: async () => ({ ok: true }),
        isSubmitting: true,
      }),
    )
    assert.match(submittingHtml, /Signing in…/)
    assert.match(submittingHtml, /disabled=""/)

    const shellHtml = renderToStaticMarkup(
      React.createElement(AdminShell, {
        activeSection: 'posts',
        onNavigate: () => {},
        onLogout: () => {},
      }),
    )
    assert.match(shellHtml, /Mahmudjonov formati/)
    assert.match(shellHtml, /Dashboard/)
    assert.match(shellHtml, /Posts/)
    assert.match(shellHtml, /Media Library/)
    assert.match(shellHtml, /Sign Out/)
    assert.match(shellHtml, /aria-controls="admin-mobile-drawer"/)
    assert.match(shellHtml, /href="\/admin\?section=posts"[^>]*aria-current="page"/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('normalizeAdminPath strips trailing slashes without breaking root path', () => {
  assert.equal(normalizeAdminPath('/admin/login/'), '/admin/login')
  assert.equal(normalizeAdminPath('/admin/login///'), '/admin/login')
  assert.equal(normalizeAdminPath('/admin/'), '/admin')
  assert.equal(normalizeAdminPath('/admin'), '/admin')
  assert.equal(normalizeAdminPath('/'), '/')
  assert.equal(normalizeAdminPath(''), '/')
})

test('AdminApp renders accessible loading state on initial mount and uses synchronous locks', async () => {
  const testsDir = path.dirname(new URL(import.meta.url).pathname)
  const tempDir = await mkdtemp(path.join(testsDir, '.tmp-admin-app-'))
  try {
    // Transpile LoginView, AdminShell, DashboardView, PostsView, PostEditorView, MediaPickerModal, and MediaView into tempDir too so AdminApp's relative .jsx imports resolve
    await importJsxComponent('../src/components/admin/LoginView.jsx', tempDir, { skipImport: true })
    await importJsxComponent('../src/components/admin/AdminShell.jsx', tempDir, { skipImport: true })
    await importJsxComponent('../src/components/admin/DashboardView.jsx', tempDir, { skipImport: true })
    await importJsxComponent('../src/components/admin/MediaPickerModal.jsx', tempDir, { skipImport: true })
    await importJsxComponent('../src/components/admin/PostEditorView.jsx', tempDir, { skipImport: true })
    await importJsxComponent('../src/components/admin/PostsView.jsx', tempDir, { skipImport: true })
    await importJsxComponent('../src/components/admin/MediaView.jsx', tempDir, { skipImport: true })

    const absPath = new URL('../src/components/admin/AdminApp.jsx', import.meta.url)
    const source = await readFile(absPath, 'utf8')
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        jsx: ts.JsxEmit.ReactJSX,
      },
      fileName: 'AdminApp.jsx',
    })
    const rewritten = transpiled.outputText.replace(
      /from\s+['"](\.[^'"]+)['"]/g,
      (full, relSpecifier) => {
        if (relSpecifier.endsWith('.jsx')) {
          return `from './${path.basename(relSpecifier, '.jsx')}.mjs'`
        }
        return `from '${new URL(relSpecifier, absPath).href}'`
      },
    )
    const appFile = path.join(tempDir, 'AdminApp.mjs')
    await writeFile(appFile, rewritten, 'utf8')
    const { default: AdminApp } = await import(pathToFileURL(appFile).href)

    const loadingHtml = renderToStaticMarkup(
      React.createElement(AdminApp, {
        api: { getSession: async () => ({ authenticated: false }) },
        initialPath: '/admin/login/',
      }),
    )
    assert.match(loadingHtml, /role="status"/)
    assert.match(loadingHtml, /aria-live="polite"/)
    assert.match(loadingHtml, /Verifying admin session…/)

    // Verify synchronous ref locks and finally release in AdminApp
    assert.match(source, /submittingRef\.current\s*=\s*true/)
    assert.match(source, /submittingRef\.current\s*=\s*false/)
    assert.match(source, /loggingOutRef\.current\s*=\s*true/)
    assert.match(source, /loggingOutRef\.current\s*=\s*false/)

    // Verify AdminShell attaches closeButtonRef to the close button and focuses it on open
    const shellSource = await readFile(
      new URL('../src/components/admin/AdminShell.jsx', import.meta.url),
      'utf8',
    )
    assert.match(shellSource, /closeButtonRef\.current\?\.focus\(\)/)
    assert.match(shellSource, /ref=\{closeButtonRef\}[\s\S]*aria-label="Close navigation menu"/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('admin frontend modules never store credentials in localStorage or sessionStorage', async () => {
  const files = [
    '../src/lib/admin/auth-state.js',
    '../src/components/admin/AdminApp.jsx',
    '../src/components/admin/LoginView.jsx',
    '../src/components/admin/AdminShell.jsx',
  ]
  for (const file of files) {
    const content = await readFile(new URL(file, import.meta.url), 'utf8')
    assert.doesNotMatch(content, /\b(localStorage|sessionStorage)\b/)
  }
})
