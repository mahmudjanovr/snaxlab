import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { adminApi } from '../../lib/admin/api-client.js'
import {
  ADMIN_LOGIN_PATH,
  authReducer,
  buildAdminUrl,
  checkSession,
  createInitialAuthState,
  handleUnauthorized,
  normalizeAdminPath,
  resolveAdminSection,
  submitLogin,
  submitLogout,
} from '../../lib/admin/auth-state.js'
import AdminShell from './AdminShell.jsx'
import DashboardView from './DashboardView.jsx'
import LoginView from './LoginView.jsx'
import MediaView from './MediaView.jsx'
import PostsView from './PostsView.jsx'

function syncBrowserUrl(targetUrl, { replace = true } = {}) {
  if (typeof window === 'undefined' || !window.history) return
  const current = `${normalizeAdminPath(window.location.pathname)}${window.location.search}`
  if (current === targetUrl) return
  if (replace) {
    window.history.replaceState({}, '', targetUrl)
  } else {
    window.history.pushState({}, '', targetUrl)
  }
}

export default function AdminApp({ api = adminApi, initialPath = '/admin' }) {
  const [state, dispatch] = useReducer(authReducer, undefined, createInitialAuthState)
  const [activeSection, setActiveSection] = useState(() =>
    typeof window !== 'undefined' ? resolveAdminSection(window.location.search) : 'dashboard',
  )
  const submittingRef = useRef(false)
  const loggingOutRef = useRef(false)

  useEffect(() => {
    let active = true
    checkSession(api, (action) => {
      if (active) dispatch(action)
    })
    return () => {
      active = false
    }
  }, [api])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onPopState = () => {
      setActiveSection(resolveAdminSection(window.location.search))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const pathname = normalizeAdminPath(window.location.pathname || initialPath)

    if (state.status === 'authenticated' && pathname === ADMIN_LOGIN_PATH) {
      syncBrowserUrl(buildAdminUrl(activeSection), { replace: true })
    } else if (state.status === 'unauthenticated' && pathname !== ADMIN_LOGIN_PATH) {
      syncBrowserUrl(ADMIN_LOGIN_PATH, { replace: true })
    }
  }, [state.status, activeSection, initialPath])

  const handleLogin = useCallback(
    async (password) => {
      if (submittingRef.current || state.isSubmitting) {
        return { ok: false, ignored: true }
      }
      submittingRef.current = true
      try {
        return await submitLogin(api, dispatch, password, { isSubmitting: false })
      } finally {
        submittingRef.current = false
      }
    },
    [api, state.isSubmitting],
  )

  const handleLogout = useCallback(async () => {
    if (loggingOutRef.current || state.isLoggingOut) {
      return { ok: false, ignored: true }
    }
    loggingOutRef.current = true
    try {
      return await submitLogout(api, dispatch, { isLoggingOut: false })
    } finally {
      loggingOutRef.current = false
    }
  }, [api, state.isLoggingOut])

  const handleNavigate = useCallback((section) => {
    setActiveSection(section)
    syncBrowserUrl(buildAdminUrl(section), { replace: false })
  }, [])

  const handleClearError = useCallback(() => {
    dispatch({ type: 'CLEAR_ERROR' })
  }, [])

  const onSessionExpired = useCallback((message) => {
    handleUnauthorized(dispatch, message)
  }, [])

  if (state.status === 'loading') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-screen flex-col items-center justify-center gap-3 px-4 text-center"
      >
        <Loader2 className="h-6 w-6 animate-spin text-[var(--admin-gold)]" aria-hidden="true" />
        <p className="text-sm text-[var(--admin-text-muted)]">Verifying admin session…</p>
      </div>
    )
  }

  if (state.status === 'unauthenticated') {
    return (
      <LoginView
        onSubmit={handleLogin}
        isSubmitting={state.isSubmitting}
        error={state.error}
        sessionMessage={state.sessionMessage}
        onClearError={handleClearError}
      />
    )
  }

  return (
    <AdminShell
      activeSection={activeSection}
      onNavigate={handleNavigate}
      onLogout={handleLogout}
      isLoggingOut={state.isLoggingOut}
      onSessionExpired={onSessionExpired}
    >
      {activeSection === 'dashboard' ? (
        <DashboardView
          api={api}
          onNavigate={handleNavigate}
          onSessionExpired={onSessionExpired}
        />
      ) : activeSection === 'posts' ? (
        <PostsView api={api} onSessionExpired={onSessionExpired} />
      ) : activeSection === 'media' ? (
        <MediaView api={api} onSessionExpired={onSessionExpired} />
      ) : null}
    </AdminShell>
  )
}
