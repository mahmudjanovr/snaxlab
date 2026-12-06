export const POSTS_PAGE_LIMIT = 10

export const POST_STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'published', label: 'Published' },
  { id: 'draft', label: 'Drafts' },
  { id: 'archived', label: 'Archived' },
]

export const POST_SORT_OPTIONS = [
  { value: 'date_desc', label: 'Newest first' },
  { value: 'date_asc', label: 'Oldest first' },
  { value: 'title_asc', label: 'Title A–Z' },
  { value: 'title_desc', label: 'Title Z–A' },
]

const VALID_STATUS_FILTERS = new Set(POST_STATUS_FILTERS.map((f) => f.id))
const VALID_SORT_VALUES = new Set(POST_SORT_OPTIONS.map((s) => s.value))

function toNonNegativeInt(value, fallback = 0) {
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return fallback
  return Math.trunc(num)
}

export function normalizePostSummary(rawItem, index = 0) {
  const record = rawItem && typeof rawItem === 'object' ? rawItem : {}
  const id = typeof record.id === 'string' && record.id ? record.id : `post-${index}`
  const slug = typeof record.slug === 'string' && record.slug ? record.slug : id
  const title = typeof record.title === 'string' && record.title ? record.title : slug
  const description = typeof record.description === 'string' ? record.description : ''
  const date = typeof record.date === 'string' ? record.date : ''
  const lang = typeof record.lang === 'string' && record.lang ? record.lang : 'uz'
  const sha = typeof record.sha === 'string' ? record.sha : ''
  const tags = Array.isArray(record.tags)
    ? record.tags.map((t) => String(t ?? '').trim()).filter(Boolean)
    : []
  const authors = Array.isArray(record.authors)
    ? record.authors.map((a) => String(a ?? '').trim()).filter(Boolean)
    : []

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
    description,
    date,
    lang,
    sha,
    tags,
    authors,
    status,
  }
}

export function normalizePostsPayload(payload) {
  if (!payload || typeof payload !== 'object' || payload.ok === false) {
    throw new Error('Received an invalid posts response.')
  }
  if (!Array.isArray(payload.items)) {
    throw new Error('Posts response is missing items.')
  }
  if (!payload.counts || typeof payload.counts !== 'object') {
    throw new Error('Posts response is missing counts.')
  }

  const published = toNonNegativeInt(payload.counts.published)
  const draft = toNonNegativeInt(payload.counts.draft)
  const archived = toNonNegativeInt(payload.counts.archived)
  const rawAll = toNonNegativeInt(payload.counts.all)
  const counts = {
    all: rawAll > 0 ? rawAll : published + draft + archived,
    published,
    draft,
    archived,
  }

  const rawPagination =
    payload.pagination && typeof payload.pagination === 'object' ? payload.pagination : {}
  const limit = Math.max(1, toNonNegativeInt(rawPagination.limit, POSTS_PAGE_LIMIT))
  const total = toNonNegativeInt(rawPagination.total, payload.items.length)
  const totalPages = Math.max(1, toNonNegativeInt(rawPagination.totalPages, Math.ceil(total / limit)))
  const page = Math.min(totalPages, Math.max(1, toNonNegativeInt(rawPagination.page, 1)))

  return {
    items: payload.items.map((item, idx) => normalizePostSummary(item, idx)),
    counts,
    pagination: { page, limit, total, totalPages },
  }
}

export function buildPostsQueryParams(query = {}) {
  const page = Math.max(1, toNonNegativeInt(query.page, 1))
  const limit = Math.min(50, Math.max(1, toNonNegativeInt(query.limit, POSTS_PAGE_LIMIT)))
  const status = VALID_STATUS_FILTERS.has(query.status) ? query.status : 'all'
  const sort = VALID_SORT_VALUES.has(query.sort) ? query.sort : 'date_desc'
  const q = typeof query.q === 'string' ? query.q.trim() : ''

  return {
    page,
    limit,
    status,
    sort,
    ...(q ? { q } : {}),
  }
}

export function createInitialPostsState() {
  return {
    status: 'loading',
    query: {
      page: 1,
      limit: POSTS_PAGE_LIMIT,
      q: '',
      status: 'all',
      sort: 'date_desc',
    },
    items: [],
    counts: { all: 0, published: 0, draft: 0, archived: 0 },
    pagination: { page: 1, limit: POSTS_PAGE_LIMIT, total: 0, totalPages: 1 },
    busyPostIds: {},
    deleteTarget: null,
    isDeleting: false,
    conflict: null,
    notice: null,
    error: null,
    isRefreshing: false,
  }
}

function omitKey(obj, key) {
  const next = { ...obj }
  delete next[key]
  return next
}

export function postsReducer(state, action) {
  switch (action.type) {
    case 'SET_STATUS_FILTER': {
      const nextStatus = VALID_STATUS_FILTERS.has(action.status) ? action.status : 'all'
      return {
        ...state,
        query: { ...state.query, status: nextStatus, page: 1 },
        error: null,
      }
    }

    case 'SET_SEARCH_QUERY':
      return {
        ...state,
        query: { ...state.query, q: String(action.q ?? '').trim(), page: 1 },
        error: null,
      }

    case 'SET_SORT': {
      const nextSort = VALID_SORT_VALUES.has(action.sort) ? action.sort : 'date_desc'
      return {
        ...state,
        query: { ...state.query, sort: nextSort, page: 1 },
        error: null,
      }
    }

    case 'SET_PAGE':
      return {
        ...state,
        query: { ...state.query, page: Math.max(1, toNonNegativeInt(action.page, 1)) },
        error: null,
      }

    case 'LOAD_START':
      return {
        ...state,
        status: state.status === 'success' || state.status === 'empty' ? state.status : 'loading',
        isRefreshing: true,
        error: null,
      }

    case 'LOAD_SUCCESS': {
      const { items, counts, pagination } = action.payload
      return {
        ...state,
        status: items.length === 0 ? 'empty' : 'success',
        items,
        counts,
        pagination,
        query: { ...state.query, page: pagination.page },
        isRefreshing: false,
        error: null,
        conflict: null,
      }
    }

    case 'LOAD_ERROR':
      return {
        ...state,
        status: 'error',
        error: action.error || 'Unable to load posts.',
        isRefreshing: false,
      }

    case 'MUTATION_START':
      return {
        ...state,
        busyPostIds: { ...state.busyPostIds, [action.id]: action.actionName },
        error: null,
        conflict: null,
      }

    case 'MUTATION_END':
      return {
        ...state,
        busyPostIds: omitKey(state.busyPostIds, action.id),
      }

    case 'MUTATION_SUCCESS':
      return {
        ...state,
        busyPostIds: omitKey(state.busyPostIds, action.id),
        notice: {
          message: action.message,
          deploymentPending: Boolean(action.deploymentPending),
          backupPath: action.backupPath || null,
        },
        conflict: null,
      }

    case 'MUTATION_CONFLICT':
      return {
        ...state,
        busyPostIds: omitKey(state.busyPostIds, action.id),
        deleteTarget: null,
        isDeleting: false,
        conflict: {
          id: action.id,
          message:
            action.message ||
            'This post was modified elsewhere. Reload the latest version before trying again.',
          latestSha: action.latestSha || null,
        },
      }

    case 'MUTATION_ERROR':
      return {
        ...state,
        busyPostIds: omitKey(state.busyPostIds, action.id),
        isDeleting: false,
        error: action.error || 'Post action failed.',
      }

    case 'OPEN_DELETE_DIALOG':
      return {
        ...state,
        deleteTarget: action.post,
        isDeleting: false,
        error: null,
        conflict: null,
      }

    case 'CLOSE_DELETE_DIALOG':
      return {
        ...state,
        deleteTarget: null,
        isDeleting: false,
      }

    case 'DELETE_START':
      return {
        ...state,
        isDeleting: true,
        busyPostIds: { ...state.busyPostIds, [action.id]: 'delete' },
        error: null,
        conflict: null,
      }

    case 'DELETE_SUCCESS':
      return {
        ...state,
        deleteTarget: null,
        isDeleting: false,
        busyPostIds: omitKey(state.busyPostIds, action.id),
        notice: {
          message: action.message,
          deploymentPending: Boolean(action.deploymentPending),
          backupPath: action.backupPath || null,
        },
      }

    case 'CLEAR_NOTICE':
      return {
        ...state,
        notice: null,
      }

    case 'CLEAR_CONFLICT':
      return {
        ...state,
        conflict: null,
      }

    default:
      return state
  }
}

const ACTION_SUCCESS_LABELS = {
  publish: 'Post published',
  unpublish: 'Post unpublished to draft',
  archive: 'Post archived',
  restore: 'Post restored as draft',
}

export async function loadPosts(api, dispatch, query, { onSessionExpired, isStale } = {}) {
  dispatch({ type: 'LOAD_START' })
  const params = buildPostsQueryParams(query)

  try {
    const response = await api.listPosts(params)
    if (isStale?.()) return { ok: false, stale: true }

    const normalized = normalizePostsPayload(response)
    dispatch({ type: 'LOAD_SUCCESS', payload: normalized })
    return { ok: true, data: normalized }
  } catch (error) {
    if (isStale?.()) return { ok: false, stale: true }

    if (error && error.status === 401) {
      onSessionExpired?.('Your session has expired. Please sign in again.')
      return { ok: false, unauthorized: true }
    }

    const message = error?.message || 'Unable to load posts.'
    dispatch({ type: 'LOAD_ERROR', error: message })
    return { ok: false, error: message }
  }
}

export async function runPostLifecycleAction(
  api,
  dispatch,
  { post, action, query, getQuery, refreshPosts, onSessionExpired, isCancelled } = {},
) {
  if (!post?.id || !post?.sha) {
    dispatch({
      type: 'MUTATION_ERROR',
      id: post?.id || '',
      error: 'Post SHA is missing. Reload posts and try again.',
    })
    return { ok: false }
  }

  dispatch({ type: 'MUTATION_START', id: post.id, actionName: action })

  try {
    const result = await api.updatePost(post.id, { sha: post.sha, action })
    if (isCancelled?.()) return { ok: false, stale: true }

    const label = ACTION_SUCCESS_LABELS[action] || 'Post updated'
    dispatch({
      type: 'MUTATION_SUCCESS',
      id: post.id,
      message: `${label}: "${post.title}".`,
      deploymentPending: Boolean(result?.deploymentPending),
    })

    const activeQuery = typeof getQuery === 'function' ? getQuery() : query
    if (typeof refreshPosts === 'function') {
      await refreshPosts(activeQuery)
    } else {
      await loadPosts(api, dispatch, activeQuery, { onSessionExpired, isStale: isCancelled })
    }
    return { ok: true, result }
  } catch (error) {
    if (isCancelled?.()) return { ok: false, stale: true }

    if (error && error.status === 401) {
      dispatch({ type: 'MUTATION_END', id: post.id })
      onSessionExpired?.('Your session has expired. Please sign in again.')
      return { ok: false, unauthorized: true }
    }

    if (error && error.status === 409) {
      dispatch({
        type: 'MUTATION_CONFLICT',
        id: post.id,
        message: error.message,
        latestSha: error.details?.latestSha ?? null,
      })
      return { ok: false, conflict: true }
    }

    const message = error?.message || 'Unable to update post.'
    dispatch({ type: 'MUTATION_ERROR', id: post.id, error: message })
    return { ok: false, error: message }
  }
}

export async function confirmDeletePost(
  api,
  dispatch,
  { post, query, getQuery, refreshPosts, onSessionExpired, isCancelled } = {},
) {
  if (!post?.id || !post?.sha) {
    dispatch({
      type: 'MUTATION_ERROR',
      id: post?.id || '',
      error: 'Post SHA is missing. Reload posts and try again.',
    })
    return { ok: false }
  }

  dispatch({ type: 'DELETE_START', id: post.id })

  try {
    const result = await api.deletePost(post.id, { sha: post.sha, confirm: true })
    if (isCancelled?.()) return { ok: false, stale: true }

    dispatch({
      type: 'DELETE_SUCCESS',
      id: post.id,
      message: `Deleted "${post.title}".`,
      backupPath: result?.backupPath || null,
      deploymentPending: Boolean(result?.deploymentPending),
    })

    const activeQuery = typeof getQuery === 'function' ? getQuery() : query
    const runRefresh = (targetQuery) =>
      typeof refreshPosts === 'function'
        ? refreshPosts(targetQuery)
        : loadPosts(api, dispatch, targetQuery, { onSessionExpired, isStale: isCancelled })

    const loadRes = await runRefresh(activeQuery)

    // If deleting the last item on a later page left an empty page while posts remain, step back
    if (
      loadRes.ok &&
      loadRes.data.items.length === 0 &&
      activeQuery.page > 1 &&
      loadRes.data.pagination.total > 0
    ) {
      const targetPage = Math.max(1, loadRes.data.pagination.totalPages)
      dispatch({ type: 'SET_PAGE', page: targetPage })
      await runRefresh({ ...activeQuery, page: targetPage })
    }

    return { ok: true, result }
  } catch (error) {
    if (isCancelled?.()) return { ok: false, stale: true }

    if (error && error.status === 401) {
      dispatch({ type: 'CLOSE_DELETE_DIALOG' })
      dispatch({ type: 'MUTATION_END', id: post.id })
      onSessionExpired?.('Your session has expired. Please sign in again.')
      return { ok: false, unauthorized: true }
    }

    if (error && error.status === 409) {
      dispatch({
        type: 'MUTATION_CONFLICT',
        id: post.id,
        message: error.message,
        latestSha: error.details?.latestSha ?? null,
      })
      return { ok: false, conflict: true }
    }

    const message = error?.message || 'Unable to delete post.'
    dispatch({ type: 'MUTATION_ERROR', id: post.id, error: message })
    return { ok: false, error: message }
  }
}
