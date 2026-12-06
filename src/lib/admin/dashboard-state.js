export const DASHBOARD_RECENT_LIMIT = 5

function toNonNegativeInt(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return 0
  return Math.trunc(num)
}

export function normalizeCounts(rawCounts) {
  const source = rawCounts && typeof rawCounts === 'object' ? rawCounts : {}
  const published = toNonNegativeInt(source.published)
  const draft = toNonNegativeInt(source.draft)
  const archived = toNonNegativeInt(source.archived)
  const rawAll = toNonNegativeInt(source.all)
  const all = rawAll > 0 ? rawAll : published + draft + archived

  return {
    all,
    published,
    draft,
    archived,
  }
}

export function computeBreakdown(counts) {
  const total = toNonNegativeInt(counts?.all)
  if (total === 0) {
    return {
      total: 0,
      publishedPercent: 0,
      draftPercent: 0,
      archivedPercent: 0,
    }
  }

  const published = toNonNegativeInt(counts?.published)
  const draft = toNonNegativeInt(counts?.draft)
  const archived = toNonNegativeInt(counts?.archived)

  return {
    total,
    publishedPercent: Math.min(100, Math.round((published / total) * 100)),
    draftPercent: Math.min(100, Math.round((draft / total) * 100)),
    archivedPercent: Math.min(100, Math.round((archived / total) * 100)),
  }
}

export function normalizeRecentPosts(rawItems) {
  if (!Array.isArray(rawItems)) return []

  return rawItems.slice(0, DASHBOARD_RECENT_LIMIT).map((item, index) => {
    const record = item && typeof item === 'object' ? item : {}
    const id = typeof record.id === 'string' && record.id ? record.id : `post-${index}`
    const slug = typeof record.slug === 'string' ? record.slug : id
    const title = typeof record.title === 'string' && record.title ? record.title : slug
    const date = typeof record.date === 'string' ? record.date : ''
    const lang = typeof record.lang === 'string' && record.lang ? record.lang : 'uz'
    const rawStatus = typeof record.status === 'string' ? record.status.toLowerCase() : ''
    const status =
      rawStatus === 'published' || rawStatus === 'draft' || rawStatus === 'archived'
        ? rawStatus
        : record.archived === true
          ? 'archived'
          : record.draft === true
            ? 'draft'
            : 'published'

    return {
      id,
      slug,
      title,
      date,
      lang,
      status,
    }
  })
}

export function normalizeDashboardPayload(payload) {
  if (!payload || typeof payload !== 'object' || payload.ok === false) {
    throw new Error('Received an invalid dashboard response.')
  }

  if (!payload.counts || typeof payload.counts !== 'object') {
    throw new Error('Dashboard response is missing post counts.')
  }

  if (payload.items !== undefined && !Array.isArray(payload.items)) {
    throw new Error('Dashboard response contains an invalid post list.')
  }

  const counts = normalizeCounts(payload.counts)
  const recentPosts = normalizeRecentPosts(payload.items || [])

  return {
    counts,
    recentPosts,
    breakdown: computeBreakdown(counts),
  }
}

export function createInitialDashboardState() {
  return {
    status: 'loading',
    counts: { all: 0, published: 0, draft: 0, archived: 0 },
    recentPosts: [],
    breakdown: {
      total: 0,
      publishedPercent: 0,
      draftPercent: 0,
      archivedPercent: 0,
    },
    error: null,
    isRefreshing: false,
  }
}

export function dashboardReducer(state, action) {
  switch (action.type) {
    case 'LOAD_START':
      return {
        ...state,
        status: state.status === 'success' || state.status === 'empty' ? state.status : 'loading',
        isRefreshing: true,
        error: null,
      }

    case 'LOAD_SUCCESS': {
      const { counts, recentPosts, breakdown } = action.payload
      return {
        ...state,
        status: counts.all === 0 && recentPosts.length === 0 ? 'empty' : 'success',
        counts,
        recentPosts,
        breakdown,
        error: null,
        isRefreshing: false,
      }
    }

    case 'LOAD_ERROR':
      return {
        ...state,
        status: 'error',
        error: action.error || 'Unable to load dashboard overview.',
        isRefreshing: false,
      }

    default:
      return state
  }
}

export async function loadDashboardOverview(
  api,
  dispatch,
  { onSessionExpired, isCancelled } = {},
) {
  dispatch({ type: 'LOAD_START' })

  try {
    const response = await api.listPosts({
      page: 1,
      limit: DASHBOARD_RECENT_LIMIT,
      sort: 'date_desc',
    })

    if (isCancelled?.()) {
      return { ok: false, cancelled: true }
    }

    const normalized = normalizeDashboardPayload(response)
    dispatch({ type: 'LOAD_SUCCESS', payload: normalized })
    return { ok: true, data: normalized }
  } catch (error) {
    if (isCancelled?.()) {
      return { ok: false, cancelled: true }
    }

    if (error && error.status === 401) {
      if (typeof onSessionExpired === 'function') {
        onSessionExpired('Your session has expired. Please sign in again.')
      }
      return { ok: false, unauthorized: true }
    }

    const message = error?.message || 'Unable to load dashboard overview.'
    dispatch({ type: 'LOAD_ERROR', error: message })
    return { ok: false, error: message }
  }
}
