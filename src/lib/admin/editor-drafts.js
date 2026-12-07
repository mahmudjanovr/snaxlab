export const DRAFT_SCHEMA_VERSION = 1
export const DRAFT_KEY_PREFIX = 'snaxlab:admin:draft:v1:'
export const DEFAULT_AUTOSAVE_DELAY_MS = 1200

const VALID_MODES = new Set(['blocks', 'source'])

function resolveStorage(options) {
  if (options && 'storage' in options) {
    return options.storage || null
  }
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

function resolveNowIso(options) {
  const clock = options?.clock
  if (typeof clock === 'function') {
    const val = clock()
    return typeof val === 'string' ? val : new Date(val).toISOString()
  }
  if (clock && typeof clock.now === 'function') {
    return new Date(clock.now()).toISOString()
  }
  return new Date().toISOString()
}

function cloneFrontmatter(frontmatter) {
  if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
    return {}
  }
  const result = {}
  for (const [key, value] of Object.entries(frontmatter)) {
    if (Array.isArray(value)) {
      result[key] = value.map((item) =>
        item && typeof item === 'object' ? JSON.parse(JSON.stringify(item)) : item,
      )
    } else if (value !== null && typeof value === 'object') {
      result[key] = JSON.parse(JSON.stringify(value))
    } else if (value !== undefined) {
      result[key] = value
    }
  }
  return result
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const keys = Object.keys(value).sort()
  return `{${keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
    .join(',')}}`
}

function classifyStorageError(error) {
  const name = error?.name || ''
  const code = error?.code
  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    code === 22 ||
    code === 1014
  ) {
    return {
      code: 'STORAGE_QUOTA_EXCEEDED',
      message: 'Local storage quota exceeded. Your edits remain in memory.',
    }
  }
  if (name === 'SecurityError') {
    return {
      code: 'STORAGE_SECURITY_ERROR',
      message: 'Local storage is blocked by browser privacy settings. Your edits remain in memory.',
    }
  }
  return {
    code: 'STORAGE_ERROR',
    message: error?.message || 'Unable to access local draft storage.',
  }
}

export function buildDraftKey(postId) {
  if (typeof postId !== 'string' || !postId.trim()) {
    throw new Error('A non-empty postId is required to build a draft key.')
  }
  return `${DRAFT_KEY_PREFIX}${encodeURIComponent(postId.trim())}`
}

export function validateDraftRecord(record, expectedPostId = null) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { valid: false, reason: 'Draft record must be a plain object.' }
  }
  if (record.version !== DRAFT_SCHEMA_VERSION) {
    return { valid: false, reason: `Unsupported draft schema version "${record.version}".` }
  }
  if (typeof record.postId !== 'string' || !record.postId.trim()) {
    return { valid: false, reason: 'Draft record is missing a valid postId.' }
  }
  if (expectedPostId && record.postId !== expectedPostId) {
    return { valid: false, reason: 'Draft postId does not match requested post.' }
  }
  if (typeof record.body !== 'string') {
    return { valid: false, reason: 'Draft record is missing body text.' }
  }
  if (record.baseSha !== null && typeof record.baseSha !== 'string') {
    return { valid: false, reason: 'Draft record has invalid baseSha.' }
  }
  if (typeof record.savedAt !== 'string' || !record.savedAt) {
    return { valid: false, reason: 'Draft record is missing savedAt timestamp.' }
  }
  if (!VALID_MODES.has(record.mode)) {
    return { valid: false, reason: 'Draft record has invalid editor mode.' }
  }
  if (record.selectedBlockId !== null && typeof record.selectedBlockId !== 'string') {
    return { valid: false, reason: 'Draft record has invalid selectedBlockId.' }
  }
  if (
    record.frontmatter !== undefined &&
    (record.frontmatter === null ||
      typeof record.frontmatter !== 'object' ||
      Array.isArray(record.frontmatter))
  ) {
    return { valid: false, reason: 'Draft record has invalid frontmatter.' }
  }

  return {
    valid: true,
    draft: {
      version: DRAFT_SCHEMA_VERSION,
      postId: record.postId,
      baseSha: record.baseSha ?? '',
      savedAt: record.savedAt,
      mode: record.mode,
      selectedBlockId: record.selectedBlockId ?? null,
      frontmatter: cloneFrontmatter(record.frontmatter),
      body: record.body,
    },
  }
}

export function hasDraftChanges(current, baseline) {
  const currentBody = typeof current?.body === 'string' ? current.body : ''
  const baselineBody = typeof baseline?.body === 'string' ? baseline.body : ''
  if (currentBody !== baselineBody) {
    return true
  }

  const currentFm = stableStringify(cloneFrontmatter(current?.frontmatter))
  const baselineFm = stableStringify(cloneFrontmatter(baseline?.frontmatter))
  if (currentFm !== baselineFm) {
    return true
  }

  return false
}

export function loadLocalDraft(postId, options = {}) {
  if (typeof postId !== 'string' || !postId.trim()) {
    return { ok: false, draft: null, code: 'INVALID_POST_ID', error: 'Invalid post ID.' }
  }

  const storage = resolveStorage(options)
  if (!storage || typeof storage.getItem !== 'function') {
    return {
      ok: false,
      draft: null,
      code: 'STORAGE_UNAVAILABLE',
      error: 'Local storage is unavailable in this environment.',
    }
  }

  const key = buildDraftKey(postId)
  let raw
  try {
    raw = storage.getItem(key)
  } catch (error) {
    const classified = classifyStorageError(error)
    return { ok: false, draft: null, code: classified.code, error: classified.message }
  }

  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, draft: null }
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      draft: null,
      code: 'CORRUPTED_DRAFT',
      error: 'Stored local draft contains invalid JSON and could not be recovered.',
    }
  }

  const validation = validateDraftRecord(parsed, postId.trim())
  if (!validation.valid) {
    return {
      ok: false,
      draft: null,
      code: 'INVALID_DRAFT_SCHEMA',
      error: validation.reason,
    }
  }

  return { ok: true, draft: validation.draft }
}

export function saveLocalDraft(draftInput, options = {}) {
  if (!draftInput || typeof draftInput !== 'object') {
    return { ok: false, saved: false, code: 'INVALID_DRAFT', error: 'Draft payload is required.' }
  }

  const postId = typeof draftInput.postId === 'string' ? draftInput.postId.trim() : ''
  if (!postId) {
    return { ok: false, saved: false, code: 'INVALID_POST_ID', error: 'Draft postId is required.' }
  }

  const storage = resolveStorage(options)
  if (!storage || typeof storage.setItem !== 'function') {
    return {
      ok: false,
      saved: false,
      code: 'STORAGE_UNAVAILABLE',
      error: 'Local storage is unavailable. Your edits remain in memory.',
    }
  }

  const normalized = {
    version: DRAFT_SCHEMA_VERSION,
    postId,
    baseSha: typeof draftInput.baseSha === 'string' ? draftInput.baseSha : '',
    savedAt: resolveNowIso(options),
    mode: VALID_MODES.has(draftInput.mode) ? draftInput.mode : 'blocks',
    selectedBlockId:
      typeof draftInput.selectedBlockId === 'string' && draftInput.selectedBlockId
        ? draftInput.selectedBlockId
        : null,
    frontmatter: cloneFrontmatter(draftInput.frontmatter),
    body: typeof draftInput.body === 'string' ? draftInput.body : '',
  }

  if (options.previousSnapshot && !hasDraftChanges(normalized, options.previousSnapshot)) {
    const sameMeta =
      normalized.mode === options.previousSnapshot.mode &&
      normalized.selectedBlockId === (options.previousSnapshot.selectedBlockId ?? null) &&
      normalized.baseSha === (options.previousSnapshot.baseSha ?? '')
    if (sameMeta) {
      return { ok: true, saved: false, draft: normalized }
    }
  }

  const key = buildDraftKey(postId)
  try {
    storage.setItem(key, JSON.stringify(normalized))
    return { ok: true, saved: true, draft: normalized }
  } catch (error) {
    const classified = classifyStorageError(error)
    return { ok: false, saved: false, code: classified.code, error: classified.message }
  }
}

export function deleteLocalDraft(postId, options = {}) {
  if (typeof postId !== 'string' || !postId.trim()) {
    return { ok: false, deleted: false, code: 'INVALID_POST_ID', error: 'Invalid post ID.' }
  }

  const storage = resolveStorage(options)
  if (!storage || typeof storage.removeItem !== 'function') {
    return {
      ok: false,
      deleted: false,
      code: 'STORAGE_UNAVAILABLE',
      error: 'Local storage is unavailable.',
    }
  }

  const key = buildDraftKey(postId)
  try {
    storage.removeItem(key)
    return { ok: true, deleted: true }
  } catch (error) {
    const classified = classifyStorageError(error)
    return { ok: false, deleted: false, code: classified.code, error: classified.message }
  }
}

export function createDebouncedAutosave({
  delayMs = DEFAULT_AUTOSAVE_DELAY_MS,
  storage,
  clock,
  setTimer = (...args) => globalThis.setTimeout(...args),
  clearTimer = (...args) => globalThis.clearTimeout(...args),
  onSaving,
  onSaved,
  onError,
} = {}) {
  let timerId = null
  let pendingSnapshot = null
  const lastPersistedByPost = new Map()
  const storageOptions = storage !== undefined ? { storage, clock } : { clock }

  function snapshotEquals(a, b) {
    if (!a || !b) return false
    return (
      a.postId === b.postId &&
      a.baseSha === b.baseSha &&
      a.mode === b.mode &&
      (a.selectedBlockId ?? null) === (b.selectedBlockId ?? null) &&
      !hasDraftChanges(a, b)
    )
  }

  function clearActiveTimer() {
    if (timerId !== null) {
      clearTimer(timerId)
      timerId = null
    }
  }

  function persistSnapshot(snapshot) {
    if (!snapshot || !snapshot.postId) {
      return { ok: true, saved: false }
    }

    const previous = lastPersistedByPost.get(snapshot.postId)
    if (previous && snapshotEquals(snapshot, previous)) {
      return { ok: true, saved: false, draft: previous }
    }

    const result = saveLocalDraft(snapshot, {
      ...storageOptions,
      previousSnapshot: previous,
    })

    if (result.ok) {
      if (result.saved) {
        lastPersistedByPost.set(snapshot.postId, result.draft)
        onSaved?.(result.draft)
      }
    } else {
      onError?.(result)
    }

    return result
  }

  function schedule(snapshot) {
    if (!snapshot || typeof snapshot.postId !== 'string' || !snapshot.postId.trim()) {
      return false
    }

    const immutableSnapshot = {
      postId: snapshot.postId.trim(),
      baseSha: typeof snapshot.baseSha === 'string' ? snapshot.baseSha : '',
      mode: VALID_MODES.has(snapshot.mode) ? snapshot.mode : 'blocks',
      selectedBlockId: snapshot.selectedBlockId ?? null,
      frontmatter: cloneFrontmatter(snapshot.frontmatter),
      body: typeof snapshot.body === 'string' ? snapshot.body : '',
    }

    // If switching posts while an older post timer is pending, discard the stale timer
    if (pendingSnapshot && pendingSnapshot.postId !== immutableSnapshot.postId) {
      clearActiveTimer()
      pendingSnapshot = null
    }

    const previous = lastPersistedByPost.get(immutableSnapshot.postId)
    if (previous && snapshotEquals(immutableSnapshot, previous)) {
      clearActiveTimer()
      pendingSnapshot = null
      return false
    }

    pendingSnapshot = immutableSnapshot
    clearActiveTimer()
    onSaving?.(immutableSnapshot)

    timerId = setTimer(() => {
      timerId = null
      const toWrite = pendingSnapshot
      pendingSnapshot = null
      if (toWrite) {
        persistSnapshot(toWrite)
      }
    }, delayMs)

    return true
  }

  function flush(expectedPostId = null) {
    clearActiveTimer()
    const toWrite = pendingSnapshot
    pendingSnapshot = null
    if (!toWrite) {
      return { ok: true, saved: false }
    }
    if (expectedPostId && toWrite.postId !== expectedPostId) {
      return { ok: true, saved: false, skippedStale: true }
    }
    return persistSnapshot(toWrite)
  }

  function cancel(postId = null) {
    if (postId && pendingSnapshot && pendingSnapshot.postId !== postId) {
      return
    }
    clearActiveTimer()
    pendingSnapshot = null
  }

  function markBaseline(postId, snapshot) {
    if (!postId) return
    if (!snapshot) {
      lastPersistedByPost.delete(postId)
      return
    }
    lastPersistedByPost.set(postId, {
      postId,
      baseSha: typeof snapshot.baseSha === 'string' ? snapshot.baseSha : '',
      mode: VALID_MODES.has(snapshot.mode) ? snapshot.mode : 'blocks',
      selectedBlockId: snapshot.selectedBlockId ?? null,
      frontmatter: cloneFrontmatter(snapshot.frontmatter),
      body: typeof snapshot.body === 'string' ? snapshot.body : '',
    })
  }

  function reset() {
    clearActiveTimer()
    pendingSnapshot = null
    lastPersistedByPost.clear()
  }

  function hasPending() {
    return pendingSnapshot !== null
  }

  return {
    schedule,
    flush,
    cancel,
    markBaseline,
    reset,
    hasPending,
  }
}

export function attachAutosaveLifecycleListeners({
  autosave,
  getActivePostId,
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  if (!autosave || typeof autosave.flush !== 'function') {
    return () => {}
  }

  const handleVisibilityChange = () => {
    if (doc && doc.visibilityState === 'hidden') {
      const postId = typeof getActivePostId === 'function' ? getActivePostId() : null
      autosave.flush(postId)
    }
  }

  const handlePageHide = () => {
    const postId = typeof getActivePostId === 'function' ? getActivePostId() : null
    autosave.flush(postId)
  }

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', handleVisibilityChange)
  }
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('pagehide', handlePageHide)
  }

  return () => {
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', handleVisibilityChange)
    }
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('pagehide', handlePageHide)
    }
  }
}
