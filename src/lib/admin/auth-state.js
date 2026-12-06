export const ADMIN_BASE_PATH = '/admin'
export const ADMIN_LOGIN_PATH = '/admin/login'

export function normalizeAdminPath(pathname = '/') {
  const normalized = String(pathname || '/').replace(/\/+$/, '')
  return normalized || '/'
}

export const ADMIN_SECTIONS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'posts', label: 'Posts' },
  { id: 'media', label: 'Media Library' },
]

const VALID_SECTIONS = new Set(ADMIN_SECTIONS.map((item) => item.id))

export function resolveAdminSection(search = '') {
  const params = new URLSearchParams(search || '')
  const section = (params.get('section') || '').trim().toLowerCase()
  return VALID_SECTIONS.has(section) ? section : 'dashboard'
}

export function buildAdminUrl(section = 'dashboard') {
  if (!VALID_SECTIONS.has(section) || section === 'dashboard') {
    return ADMIN_BASE_PATH
  }
  return `${ADMIN_BASE_PATH}?section=${encodeURIComponent(section)}`
}

export function createInitialAuthState() {
  return {
    status: 'loading',
    expiresAt: null,
    isSubmitting: false,
    isLoggingOut: false,
    error: null,
    sessionMessage: null,
  }
}

export function authReducer(state, action) {
  switch (action.type) {
    case 'SESSION_CHECK_START':
      return {
        ...state,
        status: 'loading',
        error: null,
      }

    case 'SESSION_AUTHENTICATED':
      return {
        ...state,
        status: 'authenticated',
        expiresAt: action.expiresAt ?? null,
        isSubmitting: false,
        isLoggingOut: false,
        error: null,
        sessionMessage: null,
      }

    case 'SESSION_UNAUTHENTICATED':
      return {
        ...state,
        status: 'unauthenticated',
        expiresAt: null,
        isSubmitting: false,
        isLoggingOut: false,
        error: action.error ?? null,
      }

    case 'SESSION_EXPIRED':
      return {
        ...state,
        status: 'unauthenticated',
        expiresAt: null,
        isSubmitting: false,
        isLoggingOut: false,
        error: null,
        sessionMessage: action.message || 'Your session has expired. Please sign in again.',
      }

    case 'LOGIN_START':
      return {
        ...state,
        isSubmitting: true,
        error: null,
        sessionMessage: null,
      }

    case 'LOGIN_ERROR':
      return {
        ...state,
        status: 'unauthenticated',
        isSubmitting: false,
        error: action.error || 'Sign-in failed. Please try again.',
      }

    case 'LOGOUT_START':
      return {
        ...state,
        isLoggingOut: true,
      }

    case 'LOGOUT_COMPLETE':
      return {
        ...state,
        status: 'unauthenticated',
        expiresAt: null,
        isSubmitting: false,
        isLoggingOut: false,
        error: null,
        sessionMessage: null,
      }

    case 'CLEAR_ERROR':
      return {
        ...state,
        error: null,
      }

    default:
      return state
  }
}

export async function checkSession(api, dispatch) {
  dispatch({ type: 'SESSION_CHECK_START' })
  try {
    const result = await api.getSession()
    if (result && result.authenticated) {
      dispatch({
        type: 'SESSION_AUTHENTICATED',
        expiresAt: result.expiresAt ?? null,
      })
      return true
    }
    dispatch({ type: 'SESSION_UNAUTHENTICATED' })
    return false
  } catch (error) {
    if (error && error.status === 401) {
      dispatch({ type: 'SESSION_UNAUTHENTICATED' })
      return false
    }
    dispatch({
      type: 'SESSION_UNAUTHENTICATED',
      error: error?.message || 'Unable to verify your session.',
    })
    return false
  }
}

export async function submitLogin(api, dispatch, password, { isSubmitting = false } = {}) {
  if (isSubmitting) {
    return { ok: false, ignored: true }
  }

  if (typeof password !== 'string' || password.length === 0) {
    const message = 'Password is required.'
    dispatch({ type: 'LOGIN_ERROR', error: message })
    return { ok: false, error: message }
  }

  dispatch({ type: 'LOGIN_START' })
  try {
    const result = await api.login(password)
    dispatch({
      type: 'SESSION_AUTHENTICATED',
      expiresAt: result?.expiresAt ?? null,
    })
    return { ok: true, result }
  } catch (error) {
    const message =
      error?.status === 401
        ? error.message || 'Invalid admin password.'
        : error?.message || 'Sign-in failed. Please try again.'
    dispatch({ type: 'LOGIN_ERROR', error: message })
    return { ok: false, error: message }
  }
}

export async function submitLogout(api, dispatch, { isLoggingOut = false } = {}) {
  if (isLoggingOut) {
    return { ok: false, ignored: true }
  }

  dispatch({ type: 'LOGOUT_START' })
  try {
    await api.logout()
  } catch {
    // Always clear client auth view even if session already expired (e.g. 401)
  } finally {
    dispatch({ type: 'LOGOUT_COMPLETE' })
  }
  return { ok: true }
}

export function handleUnauthorized(dispatch, message = 'Your session has expired. Please sign in again.') {
  dispatch({ type: 'SESSION_EXPIRED', message })
}
