import assert from 'node:assert/strict'
import test from 'node:test'

import { AdminApiError } from '../src/lib/admin/api-client.js'
import {
  DEFAULT_AUTOSAVE_DELAY_MS,
  DRAFT_SCHEMA_VERSION,
  attachAutosaveLifecycleListeners,
  buildDraftKey,
  createDebouncedAutosave,
  deleteLocalDraft,
  hasDraftChanges,
  loadLocalDraft,
  saveLocalDraft,
  validateDraftRecord,
} from '../src/lib/admin/editor-drafts.js'
import {
  createInitialEditorState,
  discardEditorDraft,
  editorReducer,
  getEditorDraftSnapshot,
  getRecoveredDraftBaseline,
  isEditorSaveBlockedByStaleBase,
  loadPostForEditor,
  saveEditorPost,
} from '../src/lib/admin/editor-state.js'

function createMemoryStorage({ throwOnSet = null, throwOnGet = null } = {}) {
  const store = new Map()
  let setCount = 0
  let removeCount = 0
  return {
    getItem(key) {
      if (throwOnGet) throw throwOnGet
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      if (throwOnSet) throw throwOnSet
      setCount += 1
      store.set(key, String(value))
    },
    removeItem(key) {
      removeCount += 1
      store.delete(key)
    },
    _dump: () => new Map(store),
    _stats: () => ({ setCount, removeCount, size: store.size }),
  }
}

function createFakeTimers() {
  let nextId = 1
  const pending = new Map()
  return {
    setTimer(fn, delay) {
      const id = nextId++
      pending.set(id, { fn, delay })
      return id
    },
    clearTimer(id) {
      pending.delete(id)
    },
    runAll() {
      const entries = Array.from(pending.entries())
      pending.clear()
      for (const [, entry] of entries) {
        entry.fn()
      }
    },
    count() {
      return pending.size
    },
    lastDelay() {
      const entries = Array.from(pending.values())
      return entries.length > 0 ? entries[entries.length - 1].delay : null
    },
  }
}

function createFakeEventTarget() {
  const listeners = new Map()
  return {
    visibilityState: 'visible',
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatch(type) {
      for (const fn of listeners.get(type) || []) {
        fn()
      }
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0
    },
  }
}

const POST_A = {
  id: 'post-a.mdx',
  slug: 'post-a',
  sha: 'sha-A-1',
  status: 'draft',
  title: 'Post A',
  frontmatter: {
    title: 'Post A',
    date: '2026-12-06',
    lang: 'uz',
    tags: ['essay'],
    customMeta: 'keep-intact',
  },
  body: '# Heading A\n\n<Callout>Opaque JSX</Callout>\n\nParagraph A.',
}

const POST_B = {
  id: 'post-b.mdx',
  slug: 'post-b',
  sha: 'sha-B-1',
  status: 'published',
  title: 'Post B',
  frontmatter: { title: 'Post B', date: '2026-12-06', lang: 'en' },
  body: '# Heading B\n\nParagraph B.',
}

test('draft serialization, deserialization, schema validation, corrupted JSON, and credential exclusion', () => {
  const storage = createMemoryStorage()
  let now = Date.parse('2026-12-07T10:00:00.000Z')
  const clock = () => new Date(now).toISOString()

  assert.equal(buildDraftKey('dir/post a.mdx'), 'snaxlab:admin:draft:v1:dir%2Fpost%20a.mdx')

  const saveRes = saveLocalDraft(
    {
      postId: POST_A.id,
      baseSha: POST_A.sha,
      mode: 'source',
      selectedBlockId: 'blk_1',
      frontmatter: POST_A.frontmatter,
      body: POST_A.body,
      token: 'secret-token-must-not-be-saved',
      cookie: 'session=abc',
    },
    { storage, clock },
  )
  assert.equal(saveRes.ok, true)
  assert.equal(saveRes.saved, true)
  assert.equal(saveRes.draft.version, DRAFT_SCHEMA_VERSION)
  assert.equal(saveRes.draft.savedAt, '2026-12-07T10:00:00.000Z')

  // Verify no credentials/extra keys were serialized
  const rawStored = storage.getItem(buildDraftKey(POST_A.id))
  assert.doesNotMatch(rawStored, /secret-token/)
  assert.doesNotMatch(rawStored, /session=abc/)

  const loadRes = loadLocalDraft(POST_A.id, { storage })
  assert.equal(loadRes.ok, true)
  assert.equal(loadRes.draft.postId, POST_A.id)
  assert.equal(loadRes.draft.baseSha, POST_A.sha)
  assert.equal(loadRes.draft.mode, 'source')
  assert.equal(loadRes.draft.selectedBlockId, 'blk_1')
  assert.deepEqual(loadRes.draft.frontmatter, POST_A.frontmatter)
  assert.equal(loadRes.draft.body, POST_A.body)

  // Schema validation rejects wrong version and mismatched postId
  assert.equal(validateDraftRecord({ version: 99, postId: 'a.mdx', body: '' }).valid, false)
  assert.equal(
    validateDraftRecord(
      {
        version: 1,
        postId: 'other.mdx',
        baseSha: 'x',
        savedAt: '2026-12-07T10:00:00.000Z',
        mode: 'blocks',
        selectedBlockId: null,
        frontmatter: {},
        body: '',
      },
      'post-a.mdx',
    ).valid,
    false,
  )

  // Corrupted JSON handling
  storage.setItem(buildDraftKey('corrupted.mdx'), '{not valid json')
  const corruptedRes = loadLocalDraft('corrupted.mdx', { storage })
  assert.equal(corruptedRes.ok, false)
  assert.equal(corruptedRes.code, 'CORRUPTED_DRAFT')
  assert.equal(corruptedRes.draft, null)
})

test('debounced autosave coalesces rapid edits, skips no-op writes, isolates posts, and cleans up timers', () => {
  const storage = createMemoryStorage()
  const timers = createFakeTimers()
  const clock = () => '2026-12-07T10:05:00.000Z'
  const events = []

  const autosave = createDebouncedAutosave({
    delayMs: DEFAULT_AUTOSAVE_DELAY_MS,
    storage,
    clock,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onSaving: (snap) => events.push(['saving', snap.postId]),
    onSaved: (draft) => events.push(['saved', draft.postId, draft.body]),
    onError: (err) => events.push(['error', err.code]),
  })

  // Rapid edits coalesce into one storage write
  autosave.schedule({ postId: POST_A.id, baseSha: 'sha-1', mode: 'blocks', frontmatter: POST_A.frontmatter, body: 'v1' })
  autosave.schedule({ postId: POST_A.id, baseSha: 'sha-1', mode: 'blocks', frontmatter: POST_A.frontmatter, body: 'v2' })
  autosave.schedule({ postId: POST_A.id, baseSha: 'sha-1', mode: 'blocks', frontmatter: POST_A.frontmatter, body: 'v3' })
  assert.equal(timers.count(), 1)
  assert.equal(timers.lastDelay(), DEFAULT_AUTOSAVE_DELAY_MS)
  assert.equal(storage._stats().setCount, 0)

  timers.runAll()
  assert.equal(storage._stats().setCount, 1)
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft.body, 'v3')

  // No-op write with identical snapshot is skipped
  const scheduled = autosave.schedule({
    postId: POST_A.id,
    baseSha: 'sha-1',
    mode: 'blocks',
    frontmatter: POST_A.frontmatter,
    body: 'v3',
  })
  assert.equal(scheduled, false)
  assert.equal(timers.count(), 0)
  assert.equal(storage._stats().setCount, 1)

  // Post-specific isolation & rapid post switching cannot overwrite Post B with Post A
  autosave.schedule({ postId: POST_A.id, baseSha: 'sha-1', mode: 'blocks', frontmatter: POST_A.frontmatter, body: 'pending-A' })
  autosave.schedule({ postId: POST_B.id, baseSha: 'sha-B', mode: 'blocks', frontmatter: POST_B.frontmatter, body: 'edit-B' })
  timers.runAll()
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft.body, 'v3')
  assert.equal(loadLocalDraft(POST_B.id, { storage }).draft.body, 'edit-B')

  // Cancel cleans up pending timer
  autosave.schedule({ postId: POST_B.id, baseSha: 'sha-B', mode: 'blocks', frontmatter: POST_B.frontmatter, body: 'edit-B-2' })
  assert.equal(autosave.hasPending(), true)
  autosave.cancel(POST_B.id)
  assert.equal(autosave.hasPending(), false)
  assert.equal(timers.count(), 0)
})

test('visibilitychange and pagehide flush pending draft and clean up listeners', () => {
  const storage = createMemoryStorage()
  const timers = createFakeTimers()
  const doc = createFakeEventTarget()
  const win = createFakeEventTarget()

  const autosave = createDebouncedAutosave({
    storage,
    clock: () => '2026-12-07T10:10:00.000Z',
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })

  let activePostId = POST_A.id
  const detach = attachAutosaveLifecycleListeners({
    autosave,
    getActivePostId: () => activePostId,
    doc,
    win,
  })
  assert.equal(doc.listenerCount('visibilitychange'), 1)
  assert.equal(win.listenerCount('pagehide'), 1)

  // visibilitychange hidden flushes Post A
  autosave.schedule({ postId: POST_A.id, baseSha: 'sha-A-1', mode: 'source', frontmatter: POST_A.frontmatter, body: '```js\nunclosed' })
  doc.visibilityState = 'hidden'
  doc.dispatch('visibilitychange')
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft.body, '```js\nunclosed')
  assert.equal(autosave.hasPending(), false)

  // pagehide flushes Post B, while stale postId guard skips mismatched post
  autosave.schedule({ postId: POST_A.id, baseSha: 'sha-A-1', mode: 'blocks', frontmatter: POST_A.frontmatter, body: 'stale-A' })
  activePostId = POST_B.id
  win.dispatch('pagehide')
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft.body, '```js\nunclosed')

  autosave.schedule({ postId: POST_B.id, baseSha: 'sha-B-1', mode: 'blocks', frontmatter: POST_B.frontmatter, body: 'flush-B' })
  win.dispatch('pagehide')
  assert.equal(loadLocalDraft(POST_B.id, { storage }).draft.body, 'flush-B')

  // Cleanup removes listeners
  detach()
  assert.equal(doc.listenerCount('visibilitychange'), 0)
  assert.equal(win.listenerCount('pagehide'), 0)
})

test('storage quota exceeded and unavailable storage errors do not throw or destroy in-memory state', () => {
  const quotaErr = new Error('Quota exceeded')
  quotaErr.name = 'QuotaExceededError'
  const quotaStorage = createMemoryStorage({ throwOnSet: quotaErr })

  const quotaRes = saveLocalDraft(
    { postId: POST_A.id, baseSha: POST_A.sha, mode: 'blocks', frontmatter: POST_A.frontmatter, body: 'updated' },
    { storage: quotaStorage },
  )
  assert.equal(quotaRes.ok, false)
  assert.equal(quotaRes.code, 'STORAGE_QUOTA_EXCEEDED')

  const unavailSave = saveLocalDraft(
    { postId: POST_A.id, baseSha: POST_A.sha, mode: 'blocks', frontmatter: POST_A.frontmatter, body: 'updated' },
    { storage: null },
  )
  assert.equal(unavailSave.ok, false)
  assert.equal(unavailSave.code, 'STORAGE_UNAVAILABLE')

  const unavailLoad = loadLocalDraft(POST_A.id, { storage: null })
  assert.equal(unavailLoad.ok, false)
  assert.equal(unavailLoad.code, 'STORAGE_UNAVAILABLE')

  // Reducer records error without losing document
  let state = createInitialEditorState(POST_A)
  state = editorReducer(state, { type: 'AUTOSAVE_ERROR', error: quotaRes.error })
  assert.equal(state.autosaveStatus, 'error')
  assert.match(state.autosaveError, /quota/i)
  assert.equal(state.sourceText, POST_A.body)
})

test('recovery detection, acceptance, rejection, frontmatter, opaque MDX, and incomplete source preservation', async () => {
  const storage = createMemoryStorage()
  const incompleteMdx = '# Draft Title\n\n<Callout>Opaque JSX</Callout>\n\n```ts\nconst x = 1'

  saveLocalDraft(
    {
      postId: POST_A.id,
      baseSha: POST_A.sha,
      mode: 'source',
      selectedBlockId: null,
      frontmatter: { ...POST_A.frontmatter, extraKey: 'from-draft' },
      body: incompleteMdx,
    },
    { storage, clock: () => '2026-12-07T11:00:00.000Z' },
  )
  // Also save a draft for Post B to verify Discard only deletes Post A
  saveLocalDraft(
    { postId: POST_B.id, baseSha: POST_B.sha, mode: 'blocks', frontmatter: POST_B.frontmatter, body: 'Draft B' },
    { storage },
  )

  let state = createInitialEditorState(null)
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  const api = { getPost: async () => ({ ok: true, post: POST_A }) }
  await loadPostForEditor(api, dispatch, POST_A.id, { storage })

  // Recovery is detected, server version remains loaded until user decides
  assert.equal(state.autosaveStatus, 'recovery_available')
  assert.equal(state.recoveryConflict, false)
  assert.ok(state.recoveryDraft)
  assert.equal(state.sourceText, POST_A.body)

  // Recovery acceptance restores incomplete source, mode, opaque JSX, and frontmatter
  const recovered = editorReducer(state, { type: 'RECOVER_DRAFT' })
  assert.equal(recovered.sourceText, incompleteMdx)
  assert.equal(recovered.mode, 'source')
  assert.equal(recovered.isDirty, true)
  assert.equal(recovered.post.frontmatter.customMeta, 'keep-intact')
  assert.equal(recovered.post.frontmatter.extraKey, 'from-draft')
  assert.equal(recovered.doc.blocks.some((b) => b.opaque && b.raw.includes('<Callout>')), true)
  assert.equal(recovered.draftBaseSha, POST_A.sha)
  assert.equal(isEditorSaveBlockedByStaleBase(recovered), false)

  // Recovery rejection deletes only Post A draft and preserves server state
  discardEditorDraft(POST_A.id, dispatch, { storage })
  assert.equal(state.recoveryDraft, null)
  assert.equal(state.autosaveStatus, 'idle')
  assert.equal(state.sourceText, POST_A.body)
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft, null)
  assert.equal(loadLocalDraft(POST_B.id, { storage }).draft.body, 'Draft B')
})

test('CRITICAL: stale baseSha recovery detects server changes, preserves original baseSha, and blocks ordinary Save', async () => {
  const storage = createMemoryStorage()
  // Draft created against older server SHA A
  saveLocalDraft(
    {
      postId: POST_A.id,
      baseSha: 'sha-A-OLD',
      mode: 'blocks',
      selectedBlockId: null,
      frontmatter: POST_A.frontmatter,
      body: '# Older Local Edit\n\nWritten against sha-A-OLD.',
    },
    { storage, clock: () => '2026-12-07T09:00:00.000Z' },
  )

  // Server has moved ahead to SHA B
  const newerServerPost = {
    ...POST_A,
    sha: 'sha-B-NEW',
    body: '# Newer Server Version\n\nUpdated on GitHub.',
  }

  let state = createInitialEditorState(null)
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  let updateCalls = 0
  const api = {
    getPost: async () => ({ ok: true, post: newerServerPost }),
    updatePost: async () => {
      updateCalls += 1
      return { ok: true, post: newerServerPost }
    },
  }

  await loadPostForEditor(api, dispatch, POST_A.id, { storage })
  assert.equal(state.recoveryConflict, true)
  assert.equal(state.autosaveStatus, 'server_conflict')

  // User clicks Recover Local Draft
  dispatch({ type: 'RECOVER_DRAFT' })
  assert.equal(state.draftBaseSha, 'sha-A-OLD')
  assert.equal(state.post.sha, 'sha-B-NEW')
  assert.equal(state.staleBaseSha, true)
  assert.equal(state.recoveryConflict, true)
  assert.equal(isEditorSaveBlockedByStaleBase(state), true)

  // Snapshot for local autosave still preserves original sha-A-OLD (never silently rebased to sha-B-NEW)
  assert.equal(getEditorDraftSnapshot(state).baseSha, 'sha-A-OLD')

  // Attempting ordinary Save MUST be blocked without calling updatePost or deleting the draft
  const saveRes = await saveEditorPost(api, dispatch, state, { storage })
  assert.equal(saveRes.ok, false)
  assert.equal(saveRes.staleBase, true)
  assert.equal(updateCalls, 0)
  assert.match(state.error, /Server changes detected/i)
  assert.ok(loadLocalDraft(POST_A.id, { storage }).draft)
})

test('server save cleans up draft only after confirmed sync, preserves draft on 401/409/network errors, and handles in-flight edits safely', async () => {
  const storage = createMemoryStorage()
  let state = createInitialEditorState(POST_A)
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  dispatch({
    type: 'UPDATE_SOURCE_TEXT',
    text: '# Edited Heading\n\nEdited body.',
  })
  saveLocalDraft(getEditorDraftSnapshot(state), { storage })
  assert.ok(loadLocalDraft(POST_A.id, { storage }).draft)

  // 401 preserves local draft
  let expired = false
  const res401 = await saveEditorPost(
    {
      updatePost: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    dispatch,
    state,
    {
      storage,
      getLatestState: () => state,
      onSessionExpired: () => {
        expired = true
      },
    },
  )
  assert.equal(res401.unauthorized, true)
  assert.equal(expired, true)
  assert.ok(loadLocalDraft(POST_A.id, { storage }).draft)

  // 409 preserves local draft
  const res409 = await saveEditorPost(
    {
      updatePost: async () => {
        throw new AdminApiError(409, 'GITHUB_CONFLICT', 'Conflict', { latestSha: 'sha-remote' })
      },
    },
    dispatch,
    state,
    { storage, getLatestState: () => state },
  )
  assert.equal(res409.conflict, true)
  assert.ok(loadLocalDraft(POST_A.id, { storage }).draft)

  // Network error preserves local draft
  const resNet = await saveEditorPost(
    {
      updatePost: async () => {
        throw new AdminApiError(0, 'NETWORK_ERROR', 'Offline')
      },
    },
    dispatch,
    state,
    { storage, getLatestState: () => state },
  )
  assert.equal(resNet.ok, false)
  assert.ok(loadLocalDraft(POST_A.id, { storage }).draft)

  // Race condition: user makes newer edit while server save is in flight
  let resolveInFlight
  const inFlightPromise = saveEditorPost(
    {
      updatePost: () =>
        new Promise((resolve) => {
          resolveInFlight = resolve
        }),
    },
    dispatch,
    state,
    { storage, getLatestState: () => state },
  )

  // User edits again while save is still in flight and autosaves locally
  dispatch({
    type: 'UPDATE_SOURCE_TEXT',
    text: '# Edited Heading\n\nNewer edit made while save was in flight.',
  })
  saveLocalDraft(getEditorDraftSnapshot(state), { storage })

  resolveInFlight({ ok: true, post: { ...POST_A, sha: 'sha-A-2' } })
  const raceRes = await inFlightPromise
  assert.equal(raceRes.ok, true)
  assert.equal(raceRes.hasNewerEdits, true)
  assert.equal(raceRes.draftDeleted, false)
  // Newer edits MUST remain dirty and locally recoverable
  assert.equal(state.isDirty, true)
  assert.equal(state.post.sha, 'sha-A-2')
  assert.equal(
    loadLocalDraft(POST_A.id, { storage }).draft.body,
    '# Edited Heading\n\nNewer edit made while save was in flight.',
  )

  // Confirmed save with no newer edits cleans up local draft
  const cleanRes = await saveEditorPost(
    {
      updatePost: async (id, payload) => {
        assert.equal(payload.sha, 'sha-A-2')
        return { ok: true, post: { ...POST_A, sha: 'sha-A-3' } }
      },
    },
    dispatch,
    state,
    { storage, getLatestState: () => state },
  )
  assert.equal(cleanRes.ok, true)
  assert.equal(cleanRes.hasNewerEdits, false)
  assert.equal(cleanRes.draftDeleted, true)
  assert.equal(state.isDirty, false)
  assert.equal(state.autosaveStatus, 'idle')
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft, null)
})

test('Regression Test A: in-flight save with newer edits updates stored baseSha to confirmed SHA B so reload has no false conflict', async () => {
  const storage = createMemoryStorage()
  const clock = () => '2026-12-07T12:00:00.000Z'
  let state = createInitialEditorState({ ...POST_A, sha: 'sha-A' })
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  // Edit to snapshot A1 and start saving
  dispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Snapshot A1' })
  let resolveSave
  const savePromise = saveEditorPost(
    {
      updatePost: () =>
        new Promise((resolve) => {
          resolveSave = resolve
        }),
    },
    dispatch,
    state,
    { storage, clock, getLatestState: () => state },
  )

  // While save is pending, edit to snapshot A2 and autosave locally with baseSha: 'sha-A'
  dispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Snapshot A2\n\nNewer unsynchronized edit.' })
  saveLocalDraft(getEditorDraftSnapshot(state), { storage, clock })
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft.baseSha, 'sha-A')

  // Resolve server save of A1 with new confirmed SHA B
  resolveSave({ ok: true, post: { ...POST_A, sha: 'sha-B', body: '# Snapshot A1' } })
  const res = await savePromise

  assert.equal(res.ok, true)
  assert.equal(res.hasNewerEdits, true)
  assert.equal(res.draftDeleted, false)
  assert.equal(state.isDirty, true)
  assert.equal(state.post.sha, 'sha-B')

  // Stored draft MUST preserve A2 content AND now have baseSha: 'sha-B'
  const storedAfterSave = loadLocalDraft(POST_A.id, { storage }).draft
  assert.ok(storedAfterSave)
  assert.equal(storedAfterSave.body, '# Snapshot A2\n\nNewer unsynchronized edit.')
  assert.equal(storedAfterSave.baseSha, 'sha-B')

  // Simulate full browser reload loading server version at SHA B
  let reloadedState = createInitialEditorState(null)
  const reloadDispatch = (action) => {
    reloadedState = editorReducer(reloadedState, action)
  }
  await loadPostForEditor(
    { getPost: async () => ({ ok: true, post: { ...POST_A, sha: 'sha-B', body: '# Snapshot A1' } }) },
    reloadDispatch,
    POST_A.id,
    { storage },
  )

  // A2 is recoverable cleanly with NO false stale-SHA conflict, and NOT treated as synchronized
  assert.equal(reloadedState.autosaveStatus, 'recovery_available')
  assert.equal(reloadedState.recoveryConflict, false)
  assert.equal(reloadedState.recoveryDraft.body, '# Snapshot A2\n\nNewer unsynchronized edit.')

  const recovered = editorReducer(reloadedState, { type: 'RECOVER_DRAFT' })
  assert.equal(recovered.isDirty, true)
  assert.equal(recovered.staleBaseSha, false)
  assert.equal(isEditorSaveBlockedByStaleBase(recovered), false)
})

test('Regression Test B: switching from Post A to Post B while save is in flight cancels stale response and leaves Post B untouched', async () => {
  const storage = createMemoryStorage()
  let activePostId = POST_A.id
  let saveRequestId = 0
  let state = createInitialEditorState(POST_A)
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  dispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Post A edited' })
  saveLocalDraft(getEditorDraftSnapshot(state), { storage })

  let resolvePostASave
  const savingPostId = state.post.id
  const thisSaveId = ++saveRequestId
  const isSaveStale = () =>
    activePostId !== savingPostId || saveRequestId !== thisSaveId

  const postASavePromise = saveEditorPost(
    {
      updatePost: () =>
        new Promise((resolve) => {
          resolvePostASave = resolve
        }),
    },
    dispatch,
    state,
    {
      storage,
      getLatestState: () => state,
      isCancelled: isSaveStale,
    },
  )

  // Switch to Post B before Post A's save settles
  activePostId = POST_B.id
  saveRequestId += 1
  await loadPostForEditor(
    { getPost: async () => ({ ok: true, post: POST_B }) },
    dispatch,
    POST_B.id,
    { storage },
  )
  const postBSnapshotBefore = JSON.stringify(state)

  // Resolve Post A's stale server save
  resolvePostASave({ ok: true, post: { ...POST_A, sha: 'sha-A-2' } })
  const staleRes = await postASavePromise

  assert.equal(staleRes.ok, false)
  assert.equal(staleRes.cancelled, true)
  // Post B's state, SHA, dirty status, and content remain completely untouched
  assert.equal(JSON.stringify(state), postBSnapshotBefore)
  assert.equal(state.post.id, POST_B.id)
  assert.equal(state.post.sha, POST_B.sha)
  assert.equal(state.isDirty, false)
  // Post A's local draft was NOT deleted by the stale cancelled response
  assert.equal(loadLocalDraft(POST_A.id, { storage }).draft.body, '# Post A edited')
})

test('Regression Test C: recovering a draft marks baseline so no redundant write is scheduled, while next genuine edit autosaves normally', async () => {
  const storage = createMemoryStorage()
  const timers = createFakeTimers()
  const clock = () => '2026-12-07T12:15:00.000Z'

  saveLocalDraft(
    {
      postId: POST_A.id,
      baseSha: POST_A.sha,
      mode: 'blocks',
      selectedBlockId: null,
      frontmatter: POST_A.frontmatter,
      body: '# Recovered Heading\n\nRecovered paragraph.',
    },
    { storage, clock },
  )
  const setsBeforeLoad = storage._stats().setCount

  let state = createInitialEditorState(null)
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  await loadPostForEditor(
    { getPost: async () => ({ ok: true, post: POST_A }) },
    dispatch,
    POST_A.id,
    { storage },
  )

  const events = []
  const autosave = createDebouncedAutosave({
    storage,
    clock,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
    onSaving: () => events.push('saving'),
    onSaved: () => events.push('saved'),
  })

  // Simulate handleRecoverDraft: markBaseline with getRecoveredDraftBaseline, then dispatch RECOVER_DRAFT
  const baseline = getRecoveredDraftBaseline(state)
  autosave.markBaseline(baseline.postId, baseline)
  dispatch({ type: 'RECOVER_DRAFT' })

  // Scheduling the unchanged recovered snapshot must be a no-op (no timer, no write, no Saving locally…)
  const redundantScheduled = autosave.schedule(getEditorDraftSnapshot(state))
  assert.equal(redundantScheduled, false)
  assert.equal(timers.count(), 0)
  assert.equal(events.length, 0)
  assert.equal(storage._stats().setCount, setsBeforeLoad)

  // Now make a genuine subsequent edit
  dispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Recovered Heading\n\nEdited after recovery.' })
  const genuineScheduled = autosave.schedule(getEditorDraftSnapshot(state))
  assert.equal(genuineScheduled, true)
  assert.equal(timers.count(), 1)
  timers.runAll()
  assert.deepEqual(events, ['saving', 'saved'])
  assert.equal(storage._stats().setCount, setsBeforeLoad + 1)
  assert.equal(
    loadLocalDraft(POST_A.id, { storage }).draft.body,
    '# Recovered Heading\n\nEdited after recovery.',
  )
})
