import assert from 'node:assert/strict'
import test from 'node:test'

import { AdminApiError } from '../src/lib/admin/api-client.js'
import { loadLocalDraft, saveLocalDraft } from '../src/lib/admin/editor-drafts.js'
import {
  createInitialEditorState,
  editorReducer,
  getEditorDraftSnapshot,
  saveEditorPost,
  validatePostForPublish,
} from '../src/lib/admin/editor-state.js'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    },
  }
}

const DRAFT_POST = {
  id: 'draft-essay.mdx',
  slug: 'draft-essay',
  sha: 'sha-draft-1',
  status: 'draft',
  title: 'Editorial Draft',
  description: 'A thoughtful Uzbek literary essay.',
  date: '2026-12-07',
  lang: 'uz',
  tags: ['adabiyot'],
  authors: ['enscribe'],
  frontmatter: {
    title: 'Editorial Draft',
    description: 'A thoughtful Uzbek literary essay.',
    date: '2026-12-07',
    lang: 'uz',
    tags: ['adabiyot'],
    authors: ['enscribe'],
    draft: true,
    customEditorialKey: 'preserve-me',
  },
  body: '# Editorial Draft\n\nComplete body paragraph.',
}

const PUBLISHED_POST = {
  ...DRAFT_POST,
  id: 'published-essay.mdx',
  slug: 'published-essay',
  sha: 'sha-pub-1',
  status: 'published',
  frontmatter: {
    title: 'Editorial Draft',
    description: 'A thoughtful Uzbek literary essay.',
    date: '2026-12-07',
    lang: 'uz',
    tags: ['adabiyot'],
    authors: ['enscribe'],
    customEditorialKey: 'preserve-me',
  },
}

const ARCHIVED_POST = {
  ...DRAFT_POST,
  id: 'archived-essay.mdx',
  slug: 'archived-essay',
  sha: 'sha-arch-1',
  status: 'archived',
  frontmatter: {
    ...DRAFT_POST.frontmatter,
    archived: true,
  },
}

test('validatePostForPublish validates valid posts, preserves unknown frontmatter, and catches metadata, body, size, and MDX diagnostic errors', () => {
  // 1. Valid post with unknown frontmatter field passes without mutating state
  const validState = createInitialEditorState(DRAFT_POST)
  const snapshotBefore = JSON.stringify(validState)
  const validRes = validatePostForPublish(validState)
  assert.equal(validRes.ok, true)
  assert.deepEqual(validRes.errors, [])
  assert.equal(JSON.stringify(validState), snapshotBefore)

  // 2. Missing title & invalid date & unsupported language
  const badMetaState = createInitialEditorState({
    ...DRAFT_POST,
    title: '',
    frontmatter: {
      ...DRAFT_POST.frontmatter,
      title: '   ',
      date: '2026-02-30',
      lang: 'fr',
    },
  })
  const badMetaRes = validatePostForPublish(badMetaState)
  assert.equal(badMetaRes.ok, false)
  assert.equal(badMetaRes.errors.some((e) => e.field === 'title'), true)
  assert.equal(badMetaRes.errors.some((e) => e.field === 'date'), true)
  assert.equal(badMetaRes.errors.some((e) => e.field === 'lang'), true)

  // 3. Empty body
  const emptyBodyState = editorReducer(validState, { type: 'UPDATE_SOURCE_TEXT', text: '   \n\n  ' })
  const emptyBodyRes = validatePostForPublish(emptyBodyState)
  assert.equal(emptyBodyRes.ok, false)
  assert.equal(emptyBodyRes.errors.some((e) => e.field === 'body'), true)

  // 4. Body size limit (> 200,000 chars)
  const hugeBodyState = editorReducer(validState, {
    type: 'UPDATE_SOURCE_TEXT',
    text: 'a'.repeat(200_005),
  })
  const hugeRes = validatePostForPublish(hugeBodyState)
  assert.equal(hugeRes.ok, false)
  assert.equal(hugeRes.errors.some((e) => e.code === 'PAYLOAD_TOO_LARGE'), true)

  // 5. Structural MDX diagnostics (unclosed code fence & unclosed JSX)
  const unclosedFenceState = editorReducer(validState, {
    type: 'UPDATE_SOURCE_TEXT',
    text: '# Title\n\n```js\nconst a = 1',
  })
  const fenceRes = validatePostForPublish(unclosedFenceState)
  assert.equal(fenceRes.ok, false)
  assert.equal(fenceRes.diagnostics.length > 0, true)
  assert.equal(fenceRes.errors.some((e) => e.field === 'body'), true)
})

test('successful Publish and Unpublish send atomic payloads, update status/SHA only after confirmation, and record deploymentPending/commitUrl', async () => {
  const storage = createMemoryStorage()
  let state = createInitialEditorState(DRAFT_POST)
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  dispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Ready to Publish\n\nFinal copy.' })
  saveLocalDraft(getEditorDraftSnapshot(state), { storage })

  const calls = []
  let resolvePublish
  const publishPromise = saveEditorPost(
    {
      updatePost: (id, payload) => {
        calls.push({ id, payload })
        return new Promise((resolve) => {
          resolvePublish = resolve
        })
      },
    },
    dispatch,
    state,
    { action: 'publish', storage, getLatestState: () => state },
  )

  // Before server confirmation, status must NOT yet be 'published'
  assert.equal(state.isSaving, true)
  assert.equal(state.pendingAction, 'publish')
  assert.equal(state.post.status, 'draft')
  assert.equal(state.post.sha, 'sha-draft-1')

  resolvePublish({
    ok: true,
    post: {
      ...DRAFT_POST,
      sha: 'sha-pub-2',
      status: 'published',
      frontmatter: {
        ...DRAFT_POST.frontmatter,
        draft: undefined,
      },
    },
    commitUrl: 'https://github.com/mahmudjanovr/snaxlab/commit/abc123',
    deploymentPending: true,
  })
  const pubRes = await publishPromise
  assert.equal(pubRes.ok, true)
  assert.equal(pubRes.draftDeleted, true)
  assert.equal(pubRes.deploymentPending, true)
  assert.equal(pubRes.commitUrl, 'https://github.com/mahmudjanovr/snaxlab/commit/abc123')

  // Verify exact atomic payload
  assert.deepEqual(calls[0], {
    id: DRAFT_POST.id,
    payload: {
      sha: 'sha-draft-1',
      body: '# Ready to Publish\n\nFinal copy.',
      action: 'publish',
    },
  })
  assert.equal(state.isSaving, false)
  assert.equal(state.pendingAction, null)
  assert.equal(state.post.status, 'published')
  assert.equal(state.post.sha, 'sha-pub-2')
  assert.equal(state.post.frontmatter.customEditorialKey, 'preserve-me')
  assert.equal(state.deploymentPending, true)
  assert.equal(state.commitUrl, 'https://github.com/mahmudjanovr/snaxlab/commit/abc123')
  assert.match(state.notice, /Published to GitHub.*deployment is pending/i)
  assert.equal(loadLocalDraft(DRAFT_POST.id, { storage }).draft, null)

  // Now edit and Unpublish
  dispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Revised While Unpublishing\n\nDraft again.' })
  const unpubCalls = []
  const unpubRes = await saveEditorPost(
    {
      updatePost: async (id, payload) => {
        unpubCalls.push({ id, payload })
        return {
          ok: true,
          post: {
            ...state.post,
            sha: 'sha-draft-3',
            status: 'draft',
            frontmatter: { ...state.post.frontmatter, draft: true },
          },
          commitUrl: 'https://github.com/mahmudjanovr/snaxlab/commit/def456',
          deploymentPending: true,
        }
      },
    },
    dispatch,
    state,
    { action: 'unpublish', storage, getLatestState: () => state },
  )
  assert.equal(unpubRes.ok, true)
  assert.deepEqual(unpubCalls[0], {
    id: DRAFT_POST.id,
    payload: {
      sha: 'sha-pub-2',
      body: '# Revised While Unpublishing\n\nDraft again.',
      action: 'unpublish',
    },
  })
  assert.equal(state.post.status, 'draft')
  assert.equal(state.post.sha, 'sha-draft-3')
  assert.equal(state.post.frontmatter.customEditorialKey, 'preserve-me')
  assert.match(state.notice, /Unpublished to draft on GitHub/i)
})

test('invalid lifecycle transitions, validation failures, stale-base SHA, and concurrent requests are blocked safely', async () => {
  const storage = createMemoryStorage()
  let apiCalls = 0
  const spyApi = {
    updatePost: async () => {
      apiCalls += 1
      return { ok: true }
    },
  }

  // Already published -> cannot publish redundantly
  let pubState = createInitialEditorState(PUBLISHED_POST)
  const pubDispatch = (a) => {
    pubState = editorReducer(pubState, a)
  }
  const dupPub = await saveEditorPost(spyApi, pubDispatch, pubState, { action: 'publish', storage })
  assert.equal(dupPub.ok, false)
  assert.equal(dupPub.invalidTransition, true)

  // Already draft -> cannot unpublish redundantly
  let draftState = createInitialEditorState(DRAFT_POST)
  const draftDispatch = (a) => {
    draftState = editorReducer(draftState, a)
  }
  const dupUnpub = await saveEditorPost(spyApi, draftDispatch, draftState, { action: 'unpublish', storage })
  assert.equal(dupUnpub.ok, false)
  assert.equal(dupUnpub.invalidTransition, true)

  // Archived post -> cannot publish or unpublish directly
  let archState = createInitialEditorState(ARCHIVED_POST)
  const archDispatch = (a) => {
    archState = editorReducer(archState, a)
  }
  const archPub = await saveEditorPost(spyApi, archDispatch, archState, { action: 'publish', storage })
  assert.equal(archPub.ok, false)
  assert.equal(archPub.invalidTransition, true)

  // Unsupported lifecycle action
  const badAct = await saveEditorPost(spyApi, draftDispatch, draftState, { action: 'delete', storage })
  assert.equal(badAct.ok, false)
  assert.equal(badAct.invalidAction, true)

  // Validation failure blocks Publish before API call and preserves draft
  draftState = editorReducer(draftState, { type: 'UPDATE_SOURCE_TEXT', text: '   ' })
  saveLocalDraft(getEditorDraftSnapshot(draftState), { storage })
  const invalidPub = await saveEditorPost(spyApi, draftDispatch, draftState, { action: 'publish', storage })
  assert.equal(invalidPub.ok, false)
  assert.equal(invalidPub.validationFailed, true)
  assert.equal(draftState.publishValidationErrors.length > 0, true)
  assert.ok(loadLocalDraft(DRAFT_POST.id, { storage }).draft)

  // Stale-base SHA blocks Publish and Unpublish
  let staleState = createInitialEditorState(DRAFT_POST)
  staleState = editorReducer(staleState, {
    type: 'RECOVER_DRAFT',
    draft: {
      version: 1,
      postId: DRAFT_POST.id,
      baseSha: 'sha-OLD',
      savedAt: '2026-12-07T08:00:00.000Z',
      mode: 'blocks',
      selectedBlockId: null,
      frontmatter: DRAFT_POST.frontmatter,
      body: '# Valid Body\n\nStale base.',
    },
  })
  const staleRes = await saveEditorPost(spyApi, () => {}, staleState, { action: 'publish', storage })
  assert.equal(staleRes.ok, false)
  assert.equal(staleRes.staleBase, true)

  // Concurrent request blocked when isSaving is true
  const busyState = editorReducer(createInitialEditorState(DRAFT_POST), {
    type: 'SAVE_START',
    pendingAction: 'publish',
  })
  const concurrentRes = await saveEditorPost(spyApi, () => {}, busyState, { action: 'save', storage })
  assert.equal(concurrentRes.ok, false)
  assert.equal(concurrentRes.busy, true)

  assert.equal(apiCalls, 0)
})

test('401, 409, and network failures during Publish/Unpublish preserve local drafts and dirty state', async () => {
  const storage = createMemoryStorage()
  let state = createInitialEditorState(DRAFT_POST)
  const dispatch = (a) => {
    state = editorReducer(state, a)
  }

  dispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Draft edit to preserve' })
  saveLocalDraft(getEditorDraftSnapshot(state), { storage })

  // 401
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
      action: 'publish',
      storage,
      getLatestState: () => state,
      onSessionExpired: () => {
        expired = true
      },
    },
  )
  assert.equal(res401.unauthorized, true)
  assert.equal(expired, true)
  assert.equal(state.isDirty, true)
  assert.ok(loadLocalDraft(DRAFT_POST.id, { storage }).draft)

  // Reset isSaving (401 intentionally hands off to session-expired view)
  state = editorReducer(state, { type: 'SAVE_ERROR', error: 'Expired' })

  // 409
  const res409 = await saveEditorPost(
    {
      updatePost: async () => {
        throw new AdminApiError(409, 'GITHUB_CONFLICT', 'Modified elsewhere', { latestSha: 'sha-remote' })
      },
    },
    dispatch,
    state,
    { action: 'publish', storage, getLatestState: () => state },
  )
  assert.equal(res409.conflict, true)
  assert.equal(state.conflict.latestSha, 'sha-remote')
  assert.equal(state.isDirty, true)
  assert.ok(loadLocalDraft(DRAFT_POST.id, { storage }).draft)

  // Network error
  const resNet = await saveEditorPost(
    {
      updatePost: async () => {
        throw new AdminApiError(0, 'NETWORK_ERROR', 'Offline')
      },
    },
    dispatch,
    state,
    { action: 'publish', storage, getLatestState: () => state },
  )
  assert.equal(resNet.ok, false)
  assert.equal(state.isDirty, true)
  assert.ok(loadLocalDraft(DRAFT_POST.id, { storage }).draft)
})

test('newer edits during in-flight Publish and Unpublish remain dirty, update stored baseSha, and post switching cancels stale updates', async () => {
  const storage = createMemoryStorage()
  const clock = () => '2026-12-07T14:00:00.000Z'

  // 1. Newer edits during Publish
  let pubState = createInitialEditorState(DRAFT_POST)
  const pubDispatch = (a) => {
    pubState = editorReducer(pubState, a)
  }
  pubDispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Snapshot P1' })

  let resolvePub
  const pubPromise = saveEditorPost(
    {
      updatePost: () =>
        new Promise((resolve) => {
          resolvePub = resolve
        }),
    },
    pubDispatch,
    pubState,
    { action: 'publish', storage, clock, getLatestState: () => pubState },
  )

  pubDispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Snapshot P2\n\nEdited during publish.' })
  saveLocalDraft(getEditorDraftSnapshot(pubState), { storage, clock })

  resolvePub({
    ok: true,
    post: { ...DRAFT_POST, sha: 'sha-pub-confirmed', status: 'published' },
    deploymentPending: true,
  })
  const pubRes = await pubPromise
  assert.equal(pubRes.hasNewerEdits, true)
  assert.equal(pubRes.draftDeleted, false)
  assert.equal(pubState.isDirty, true)
  assert.equal(pubState.post.status, 'published')
  assert.equal(pubState.post.sha, 'sha-pub-confirmed')
  const storedPubDraft = loadLocalDraft(DRAFT_POST.id, { storage }).draft
  assert.equal(storedPubDraft.body, '# Snapshot P2\n\nEdited during publish.')
  assert.equal(storedPubDraft.baseSha, 'sha-pub-confirmed')

  // 2. Newer edits during Unpublish
  let unpubState = createInitialEditorState(PUBLISHED_POST)
  const unpubDispatch = (a) => {
    unpubState = editorReducer(unpubState, a)
  }
  unpubDispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Snapshot U1' })

  let resolveUnpub
  const unpubPromise = saveEditorPost(
    {
      updatePost: () =>
        new Promise((resolve) => {
          resolveUnpub = resolve
        }),
    },
    unpubDispatch,
    unpubState,
    { action: 'unpublish', storage, clock, getLatestState: () => unpubState },
  )

  unpubDispatch({ type: 'UPDATE_SOURCE_TEXT', text: '# Snapshot U2\n\nEdited during unpublish.' })
  saveLocalDraft(getEditorDraftSnapshot(unpubState), { storage, clock })

  resolveUnpub({
    ok: true,
    post: { ...PUBLISHED_POST, sha: 'sha-unpub-confirmed', status: 'draft' },
    deploymentPending: true,
  })
  const unpubRes = await unpubPromise
  assert.equal(unpubRes.hasNewerEdits, true)
  assert.equal(unpubRes.draftDeleted, false)
  assert.equal(unpubState.isDirty, true)
  assert.equal(unpubState.post.status, 'draft')
  const storedUnpubDraft = loadLocalDraft(PUBLISHED_POST.id, { storage }).draft
  assert.equal(storedUnpubDraft.body, '# Snapshot U2\n\nEdited during unpublish.')
  assert.equal(storedUnpubDraft.baseSha, 'sha-unpub-confirmed')

  // 3. Post switch during in-flight Publish cancels stale state mutation
  let activeId = DRAFT_POST.id
  let switchedState = createInitialEditorState(DRAFT_POST)
  const switchDispatch = (a) => {
    switchedState = editorReducer(switchedState, a)
  }
  let resolveSwitched
  const switchPromise = saveEditorPost(
    {
      updatePost: () =>
        new Promise((resolve) => {
          resolveSwitched = resolve
        }),
    },
    switchDispatch,
    switchedState,
    {
      action: 'publish',
      storage,
      getLatestState: () => switchedState,
      isCancelled: () => activeId !== DRAFT_POST.id,
    },
  )
  activeId = PUBLISHED_POST.id
  switchedState = createInitialEditorState(PUBLISHED_POST)
  const beforeResolve = JSON.stringify(switchedState)

  resolveSwitched({
    ok: true,
    post: { ...DRAFT_POST, sha: 'sha-stale-pub', status: 'published' },
  })
  const cancelledRes = await switchPromise
  assert.equal(cancelledRes.ok, false)
  assert.equal(cancelledRes.cancelled, true)
  assert.equal(JSON.stringify(switchedState), beforeResolve)

  // 4. Normal Save remains backward-compatible and never sends an action key
  let normalState = createInitialEditorState(DRAFT_POST)
  const normalPayloads = []
  const normalRes = await saveEditorPost(
    {
      updatePost: async (id, payload) => {
        normalPayloads.push(payload)
        return { ok: true, post: { ...DRAFT_POST, sha: 'sha-normal-2' }, deploymentPending: true }
      },
    },
    (a) => {
      normalState = editorReducer(normalState, a)
    },
    normalState,
    { storage },
  )
  assert.equal(normalRes.ok, true)
  assert.equal('action' in normalPayloads[0], false)
  assert.equal(normalState.post.status, 'draft')
})
