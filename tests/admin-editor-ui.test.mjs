import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

import { AdminApiError } from '../src/lib/admin/api-client.js'
import {
  createInitialEditorState,
  editorReducer,
  getEditorSerializedBody,
  loadPostForEditor,
  saveEditorPost,
} from '../src/lib/admin/editor-state.js'

async function importJsxModule(tempDir, relPathFromRoot, extraJsxMap = {}) {
  const absUrl = new URL(`../${relPathFromRoot}`, import.meta.url)
  const source = await readFile(absUrl, 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: path.basename(relPathFromRoot),
  })

  const rewritten = transpiled.outputText.replace(
    /from\s+['"](\.[^'"]+)['"]/g,
    (full, relSpecifier) => {
      if (extraJsxMap[relSpecifier]) {
        return `from '${extraJsxMap[relSpecifier]}'`
      }
      return `from '${new URL(relSpecifier, absUrl).href}'`
    },
  )

  const outFile = path.join(tempDir, `${path.basename(relPathFromRoot, '.jsx')}.mjs`)
  await writeFile(outFile, rewritten, 'utf8')
  return { outUrl: pathToFileURL(outFile).href, mod: await import(pathToFileURL(outFile).href) }
}

async function loadPostEditorModule(tempDir) {
  // MediaPickerModal imports handleDialogTabKey from ./PostsView.jsx; stub it cleanly for isolated UI SSR tests
  const stubPostsFile = path.join(tempDir, 'PostsView.mjs')
  await writeFile(stubPostsFile, 'export function handleDialogTabKey() { return false }\n', 'utf8')
  const stubPostsUrl = pathToFileURL(stubPostsFile).href

  const { outUrl: pickerUrl } = await importJsxModule(
    tempDir,
    'src/components/admin/MediaPickerModal.jsx',
    { './PostsView.jsx': stubPostsUrl },
  )

  const { mod } = await importJsxModule(
    tempDir,
    'src/components/admin/PostEditorView.jsx',
    { './MediaPickerModal.jsx': pickerUrl, './PostsView.jsx': stubPostsUrl },
  )
  return mod
}

const SAMPLE_POST = {
  id: 'sample-post.mdx',
  slug: 'sample-post',
  sha: 'sha-abc-123',
  status: 'draft',
  title: 'Sample Editorial Post',
  date: '2026-12-06',
  lang: 'uz',
  tags: ['adabiyot', 'essay'],
  frontmatter: {
    title: 'Sample Editorial Post',
    date: '2026-12-06',
    lang: 'uz',
    tags: ['adabiyot', 'essay'],
    customField: 'keep-me',
  },
  body: [
    '# Opening Title',
    '',
    'First **bold** paragraph.',
    '',
    '<Callout type="note">Protected JSX</Callout>',
    '',
    '- Item one',
    '- Item two',
  ].join('\n'),
}

test('editor-state preserves frontmatter, supports add/edit/move/delete, and protects opaque blocks', () => {
  const initial = createInitialEditorState(SAMPLE_POST)
  assert.equal(initial.status, 'ready')
  assert.equal(initial.isDirty, false)
  assert.equal(initial.post.frontmatter.customField, 'keep-me')
  assert.equal(initial.doc.blocks.length, 4)

  const headingId = initial.doc.blocks[0].id
  const jsxBlock = initial.doc.blocks[2]
  assert.equal(jsxBlock.opaque, true)

  // Edit heading
  let state = editorReducer(initial, {
    type: 'UPDATE_BLOCK',
    blockId: headingId,
    changes: { level: 2, text: 'Updated Heading' },
  })
  assert.equal(state.isDirty, true)
  assert.match(state.sourceText, /^## Updated Heading/)

  // Add paragraph after heading
  state = editorReducer(state, {
    type: 'ADD_BLOCK',
    blockType: 'paragraph',
    index: 1,
    block: { type: 'paragraph', text: 'Inserted paragraph.' },
  })
  assert.equal(state.doc.blocks.length, 5)
  assert.equal(state.doc.blocks[1].text, 'Inserted paragraph.')

  // Move inserted paragraph down
  state = editorReducer(state, {
    type: 'MOVE_BLOCK',
    fromIndex: 1,
    toIndex: 2,
  })
  assert.equal(state.doc.blocks[2].text, 'Inserted paragraph.')

  // Opaque block cannot be edited or deleted in Block mode
  const afterOpaqueEdit = editorReducer(state, {
    type: 'UPDATE_BLOCK',
    blockId: jsxBlock.id,
    changes: { text: 'hack' },
  })
  assert.match(afterOpaqueEdit.error, /Source mode/)
  assert.equal(afterOpaqueEdit.doc.blocks.length, 5)

  const afterOpaqueDelete = editorReducer(state, {
    type: 'DELETE_BLOCK',
    blockId: jsxBlock.id,
  })
  assert.match(afterOpaqueDelete.error, /Protected/)
  assert.equal(afterOpaqueDelete.doc.blocks.length, 5)

  // Structured block can be deleted
  const afterDelete = editorReducer(state, {
    type: 'DELETE_BLOCK',
    blockId: state.doc.blocks[2].id,
  })
  assert.equal(afterDelete.doc.blocks.length, 4)
})

test('editor-state integrates MediaPickerModal selection and mobile view switching without losing state', () => {
  let state = createInitialEditorState(SAMPLE_POST)
  const initialSelected = state.selectedBlockId

  // Mobile view switch preserves content, mode, and selectedBlockId
  state = editorReducer(state, { type: 'SET_MOBILE_VIEW', view: 'preview' })
  assert.equal(state.mobileView, 'preview')
  assert.equal(state.selectedBlockId, initialSelected)
  assert.equal(state.mode, 'blocks')

  state = editorReducer(state, { type: 'SET_MOBILE_VIEW', view: 'editor' })
  assert.equal(state.mobileView, 'editor')
  assert.equal(state.selectedBlockId, initialSelected)

  // Open media picker and insert an image block
  state = editorReducer(state, { type: 'OPEN_MEDIA_PICKER', insertIndex: 1 })
  assert.equal(state.pickerOpen, true)

  state = editorReducer(state, {
    type: 'INSERT_MEDIA_IMAGE',
    media: {
      url: 'https://media.snaxlab.blog/uploads/2026/12/cover.png',
      alt: 'Cover photo',
      caption: 'Book cover',
      filename: 'cover.png',
    },
  })
  assert.equal(state.pickerOpen, false)
  assert.equal(state.isDirty, true)
  const insertedImage = state.doc.blocks[1]
  assert.equal(insertedImage.type, 'image')
  assert.equal(insertedImage.src, 'https://media.snaxlab.blog/uploads/2026/12/cover.png')
  assert.equal(insertedImage.alt, 'Cover photo')
  assert.equal(insertedImage.title, 'Book cover')

  // Updating an existing image block via media picker
  state = editorReducer(state, {
    type: 'OPEN_MEDIA_PICKER',
    targetBlockId: insertedImage.id,
  })
  state = editorReducer(state, {
    type: 'INSERT_MEDIA_IMAGE',
    media: {
      url: 'https://media.snaxlab.blog/uploads/2026/12/updated.webp',
      alt: 'Updated alt',
      caption: '',
    },
  })
  assert.equal(state.doc.blocks[1].src, 'https://media.snaxlab.blog/uploads/2026/12/updated.webp')
  assert.equal(state.doc.blocks[1].alt, 'Updated alt')
})

test('loadPostForEditor and saveEditorPost preserve frontmatter and handle 409/401', async () => {
  let state = createInitialEditorState(null)
  const dispatch = (action) => {
    state = editorReducer(state, action)
  }

  const savedPayloads = []
  const api = {
    getPost: async (id) => {
      assert.equal(id, 'sample-post.mdx')
      return { ok: true, post: SAMPLE_POST }
    },
    updatePost: async (id, payload) => {
      savedPayloads.push({ id, payload })
      return {
        ok: true,
        deploymentPending: true,
        post: { ...SAMPLE_POST, sha: 'sha-new-456' },
      }
    },
  }

  const loadRes = await loadPostForEditor(api, dispatch, 'sample-post.mdx')
  assert.equal(loadRes.ok, true)
  assert.equal(state.post.frontmatter.customField, 'keep-me')

  dispatch({
    type: 'UPDATE_BLOCK',
    blockId: state.doc.blocks[0].id,
    changes: { text: 'Saved Title' },
  })

  const saveRes = await saveEditorPost(api, dispatch, state)
  assert.equal(saveRes.ok, true)
  assert.equal(state.isDirty, false)
  assert.equal(state.post.sha, 'sha-new-456')
  assert.equal(savedPayloads.length, 1)
  assert.equal(savedPayloads[0].payload.sha, 'sha-abc-123')
  assert.match(savedPayloads[0].payload.body, /^# Saved Title/)
  assert.equal(savedPayloads[0].payload.title, undefined)

  // 409 conflict
  const conflictRes = await saveEditorPost(
    {
      updatePost: async () => {
        throw new AdminApiError(409, 'GITHUB_CONFLICT', 'Modified elsewhere.', {
          latestSha: 'sha-remote-999',
        })
      },
    },
    dispatch,
    state,
  )
  assert.equal(conflictRes.conflict, true)
  assert.equal(state.conflict.latestSha, 'sha-remote-999')

  // 401 unauthorized
  let expiredMsg = ''
  const unauthRes = await saveEditorPost(
    {
      updatePost: async () => {
        throw new AdminApiError(401, 'UNAUTHORIZED', 'Expired')
      },
    },
    dispatch,
    state,
    {
      onSessionExpired: (msg) => {
        expiredMsg = msg
      },
    },
  )
  assert.equal(unauthRes.unauthorized, true)
  assert.match(expiredMsg, /session has expired/i)
})

test('PostEditorContent renders split view, live preview sync, opaque protection, and mobile tabs without mutating state', async () => {
  const tempDir = await mkdtemp(
    path.join(path.dirname(new URL(import.meta.url).pathname), '.tmp-editor-ui-'),
  )
  try {
    const { PostEditorContent } = await loadPostEditorModule(tempDir)
    const state = createInitialEditorState(SAMPLE_POST)
    const snapshotBefore = JSON.stringify(state)

    const noop = () => {}
    const html = renderToStaticMarkup(
      React.createElement(PostEditorContent, {
        state,
        onBack: noop,
        onReload: noop,
        onSave: noop,
        onSetMode: noop,
        onSetMobileView: noop,
        onSelectBlock: noop,
        onAddBlock: noop,
        onUpdateBlock: noop,
        onMoveBlock: noop,
        onDeleteBlock: noop,
        onUpdateSourceText: noop,
        onOpenMediaPicker: noop,
        onCloseMediaPicker: noop,
        onSelectMediaItem: noop,
        onDismissError: noop,
        onDismissNotice: noop,
      }),
    )

    // Split-view & metadata
    assert.match(html, /Sample Editorial Post/)
    assert.match(html, /Tags: adabiyot, essay/)
    assert.match(html, /lg:grid-cols-2/)
    assert.match(html, /Live Preview/)
    assert.match(html, /<h1[^>]*>Opening Title<\/h1>/)
    assert.match(html, /<strong[^>]*>bold<\/strong>/)

    // Opaque JSX block is protected & inert
    assert.match(html, /Protected JSX/)
    assert.match(html, /Non-executable preview placeholder/)
    assert.doesNotMatch(html, /<Callout/)

    // Mobile tabs
    assert.match(html, /role="tablist"/)
    assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Editor</)
    assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>Preview</)

    // Preview does not mutate source state
    assert.equal(JSON.stringify(state), snapshotBefore)

    // Updating a block synchronizes live preview
    const updatedState = editorReducer(state, {
      type: 'UPDATE_BLOCK',
      blockId: state.doc.blocks[0].id,
      changes: { level: 3, text: 'Synced Preview Heading' },
    })
    const updatedHtml = renderToStaticMarkup(
      React.createElement(PostEditorContent, {
        state: updatedState,
        onBack: noop,
        onReload: noop,
        onSave: noop,
        onSetMode: noop,
        onSetMobileView: noop,
        onSelectBlock: noop,
        onAddBlock: noop,
        onUpdateBlock: noop,
        onMoveBlock: noop,
        onDeleteBlock: noop,
        onUpdateSourceText: noop,
        onOpenMediaPicker: noop,
        onCloseMediaPicker: noop,
        onSelectMediaItem: noop,
        onDismissError: noop,
        onDismissNotice: noop,
      }),
    )
    assert.match(updatedHtml, /<h3[^>]*>Synced Preview Heading<\/h3>/)
    assert.equal(getEditorSerializedBody(updatedState).startsWith('### Synced Preview Heading'), true)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('PostEditorContent renders autosave status badges, recovery banner, and stale-base SHA save blocking', async () => {
  const tempDir = await mkdtemp(
    path.join(path.dirname(new URL(import.meta.url).pathname), '.tmp-editor-ui-drafts-'),
  )
  try {
    const { PostEditorContent } = await loadPostEditorModule(tempDir)
    const noop = () => {}
    const renderWith = (state) =>
      renderToStaticMarkup(
        React.createElement(PostEditorContent, {
          state,
          onBack: noop,
          onReload: noop,
          onSave: noop,
          onSetMode: noop,
          onSetMobileView: noop,
          onSelectBlock: noop,
          onAddBlock: noop,
          onUpdateBlock: noop,
          onMoveBlock: noop,
          onDeleteBlock: noop,
          onUpdateSourceText: noop,
          onOpenMediaPicker: noop,
          onCloseMediaPicker: noop,
          onSelectMediaItem: noop,
          onRecoverDraft: noop,
          onDiscardDraft: noop,
          onDismissError: noop,
          onDismissNotice: noop,
        }),
      )

    const base = createInitialEditorState(SAMPLE_POST)

    // Saving locally… and Saved locally and Save failed
    assert.match(renderWith(editorReducer(base, { type: 'AUTOSAVE_SAVING' })), /Saving locally…/)
    assert.match(
      renderWith(editorReducer(base, { type: 'AUTOSAVE_SAVED', savedAt: '2026-12-07T12:00:00.000Z' })),
      /Saved locally/,
    )
    assert.match(
      renderWith(editorReducer(base, { type: 'AUTOSAVE_ERROR', error: 'Quota exceeded' })),
      /Save failed/,
    )

    // Recovery available (matching base SHA)
    const withRecovery = editorReducer(base, {
      type: 'SET_RECOVERY_DRAFT',
      draft: {
        version: 1,
        postId: SAMPLE_POST.id,
        baseSha: SAMPLE_POST.sha,
        savedAt: '2026-12-07T12:00:00.000Z',
        mode: 'blocks',
        selectedBlockId: null,
        frontmatter: SAMPLE_POST.frontmatter,
        body: '# Recovered',
      },
    })
    const recoveryHtml = renderWith(withRecovery)
    assert.match(recoveryHtml, /Recovery available/)
    assert.match(recoveryHtml, /Recover Local Draft/)
    assert.match(recoveryHtml, /Discard Draft/)
    assert.match(recoveryHtml, /2026-12-07 12:00:00 UTC/)

    // Stale base SHA conflict: shows Server changes detected & disables Save Changes after recovery
    const withConflict = editorReducer(base, {
      type: 'SET_RECOVERY_DRAFT',
      draft: {
        version: 1,
        postId: SAMPLE_POST.id,
        baseSha: 'sha-older-000',
        savedAt: '2026-12-07T11:30:00.000Z',
        mode: 'blocks',
        selectedBlockId: null,
        frontmatter: SAMPLE_POST.frontmatter,
        body: '# Stale Draft',
      },
    })
    const conflictHtml = renderWith(withConflict)
    assert.match(conflictHtml, /Server changes detected/)

    const recoveredStale = editorReducer(withConflict, { type: 'RECOVER_DRAFT' })
    const staleHtml = renderWith(recoveredStale)
    assert.match(staleHtml, /ordinary Save is blocked/)
    assert.match(staleHtml, /sha-older-000/)
    assert.match(staleHtml, /Reload Server Version/)
    assert.match(staleHtml, /<button[^>]*disabled=""[^>]*title="Save blocked: server version changed/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('PostEditorContent publishing UI: context-aware buttons, confirmation dialog, validation summary, deployment feedback, and commitUrl sanitization', async () => {
  const tempDir = await mkdtemp(
    path.join(path.dirname(new URL(import.meta.url).pathname), '.tmp-editor-ui-publish-'),
  )
  try {
    const { PostEditorContent, sanitizeCommitUrl } = await loadPostEditorModule(tempDir)
    const noop = () => {}

    // 1. Strict commitUrl allowlist
    assert.equal(
      sanitizeCommitUrl('https://github.com/mahmudjanovr/snaxlab/commit/abc123'),
      'https://github.com/mahmudjanovr/snaxlab/commit/abc123',
    )
    assert.equal(sanitizeCommitUrl('http://github.com/mahmudjanovr/snaxlab/commit/abc123'), null)
    assert.equal(sanitizeCommitUrl('https://evil.example/mahmudjanovr/snaxlab/commit/abc123'), null)
    assert.equal(sanitizeCommitUrl('javascript:alert(1)'), null)
    assert.equal(sanitizeCommitUrl('//github.com/mahmudjanovr/snaxlab/commit/abc123'), null)
    assert.equal(sanitizeCommitUrl('https://user:pass@github.com/a/b'), null)
    assert.equal(sanitizeCommitUrl('/\\github.com/a/b'), null)
    assert.equal(sanitizeCommitUrl(''), null)
    assert.equal(sanitizeCommitUrl(null), null)

    const renderWith = (state, extraProps = {}) =>
      renderToStaticMarkup(
        React.createElement(PostEditorContent, {
          state,
          onBack: noop,
          onReload: noop,
          onSave: noop,
          onRequestPublish: noop,
          onRequestUnpublish: noop,
          onConfirmLifecycle: noop,
          onCancelLifecycle: noop,
          onSetMode: noop,
          onSetMobileView: noop,
          onSelectBlock: noop,
          onAddBlock: noop,
          onUpdateBlock: noop,
          onMoveBlock: noop,
          onDeleteBlock: noop,
          onUpdateSourceText: noop,
          onOpenMediaPicker: noop,
          onCloseMediaPicker: noop,
          onSelectMediaItem: noop,
          onRecoverDraft: noop,
          onDiscardDraft: noop,
          onDismissError: noop,
          onDismissNotice: noop,
          ...extraProps,
        }),
      )

    // 2. Context-aware controls: Draft -> Publish, Published -> Unpublish, Archived -> neither
    const draftHtml = renderWith(createInitialEditorState({ ...SAMPLE_POST, status: 'draft' }))
    assert.match(draftHtml, />Publish<\/span>/)
    assert.doesNotMatch(draftHtml, />Unpublish<\/span>/)

    const publishedHtml = renderWith(
      createInitialEditorState({ ...SAMPLE_POST, status: 'published' }),
    )
    assert.match(publishedHtml, />Unpublish<\/span>/)
    assert.doesNotMatch(publishedHtml, />Publish<\/span>/)

    const archivedHtml = renderWith(
      createInitialEditorState({ ...SAMPLE_POST, status: 'archived' }),
    )
    assert.doesNotMatch(archivedHtml, />Publish<\/span>/)
    assert.doesNotMatch(archivedHtml, />Unpublish<\/span>/)

    // 3. Accessible Publish & Unpublish confirmation dialogs
    const dirtyDraft = editorReducer(createInitialEditorState(SAMPLE_POST), {
      type: 'UPDATE_SOURCE_TEXT',
      text: '# Updated draft',
    })
    const pubDialogHtml = renderWith(dirtyDraft, { confirmAction: 'publish' })
    assert.match(pubDialogHtml, /role="dialog"/)
    assert.match(pubDialogHtml, /aria-modal="true"/)
    assert.match(pubDialogHtml, /Publish Post to GitHub/)
    assert.match(pubDialogHtml, /save your current unsaved edits and publish/)
    assert.match(pubDialogHtml, />Cancel</)
    assert.match(pubDialogHtml, />Confirm Publish</)

    const unpubDialogHtml = renderWith(
      createInitialEditorState({ ...SAMPLE_POST, status: 'published' }),
      { confirmAction: 'unpublish' },
    )
    assert.match(unpubDialogHtml, /Unpublish Post to Draft/)
    assert.match(unpubDialogHtml, />Confirm Unpublish</)

    // 4. Pending state disables buttons and shows Publishing…
    const pendingState = editorReducer(dirtyDraft, {
      type: 'SAVE_START',
      pendingAction: 'publish',
    })
    const pendingHtml = renderWith(pendingState)
    assert.match(pendingHtml, />Publishing…</)
    assert.match(pendingHtml, /<button[^>]*disabled=""[^>]*>[\s\S]*Publishing…/)

    // 5. Validation error summary renders field-specific accessible errors
    const validationErrState = editorReducer(dirtyDraft, {
      type: 'SAVE_ERROR',
      error: 'Title is required.',
      validationErrors: [
        { field: 'title', code: 'INVALID_FRONTMATTER', message: 'Title is required.' },
        { field: 'body', code: 'UNCLOSED_CODE_FENCE', message: 'Unclosed fenced code block.' },
      ],
    })
    const valHtml = renderWith(validationErrState)
    assert.match(valHtml, /aria-label="Publish validation errors"/)
    assert.match(valHtml, /title/)
    assert.match(valHtml, /Title is required\./)
    assert.match(valHtml, /Unclosed fenced code block\./)

    // 6. Deployment feedback with valid GitHub commitUrl renders safe external link
    const okDeployState = editorReducer(dirtyDraft, {
      type: 'SAVE_SUCCESS',
      post: { ...SAMPLE_POST, status: 'published', sha: 'sha-pub-9' },
      savedRevision: dirtyDraft.editRevision,
      hasNewerEdits: false,
      action: 'publish',
      commitUrl: 'https://github.com/mahmudjanovr/snaxlab/commit/999abc',
      deploymentPending: true,
      message: 'Published to GitHub. Cloudflare deployment is pending.',
    })
    const okDeployHtml = renderWith(okDeployState)
    assert.match(okDeployHtml, /Published to GitHub\. Cloudflare deployment is pending\./)
    assert.match(okDeployHtml, /Cloudflare deployment is pending/)
    assert.match(
      okDeployHtml,
      /<a[^>]*href="https:\/\/github\.com\/mahmudjanovr\/snaxlab\/commit\/999abc"[^>]*rel="noopener noreferrer"/,
    )

    // 7. Unsafe commitUrl NEVER produces a clickable anchor
    const badCommitState = editorReducer(dirtyDraft, {
      type: 'SAVE_SUCCESS',
      post: { ...SAMPLE_POST, status: 'published', sha: 'sha-pub-10' },
      savedRevision: dirtyDraft.editRevision,
      hasNewerEdits: false,
      action: 'publish',
      commitUrl: 'javascript:alert(1)',
      deploymentPending: true,
      message: 'Published to GitHub. Cloudflare deployment is pending.',
    })
    const badCommitHtml = renderWith(badCommitState)
    assert.doesNotMatch(badCommitHtml, /View commit on GitHub/)
    assert.doesNotMatch(badCommitHtml, /javascript:alert/)
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('Phase 2F.2.5.3.2 regressions: focus restoration after status flip and post-switch dialog close race guard', async () => {
  const tempDir = await mkdtemp(
    path.join(path.dirname(new URL(import.meta.url).pathname), '.tmp-editor-ui-focus-'),
  )
  try {
    const {
      restoreLifecycleFocus,
      shouldCloseLifecycleConfirm,
      canDismissLifecycleConfirm,
    } = await loadPostEditorModule(tempDir)

    const makeMockEl = (name, isConnected = true, disabled = false) => {
      let focused = 0
      return {
        name,
        isConnected,
        disabled,
        focus() {
          focused += 1
        },
        get focused() {
          return focused
        },
      }
    }

    // 1. Successful Publish: original Publish button is detached; focus restores to newly mounted Unpublish button
    const detachedPublishBtn = makeMockEl('publish', false)
    const mountedUnpublishBtn = makeMockEl('unpublish', true)
    const backBtn = makeMockEl('back', true)
    const focusedAfterPub = restoreLifecycleFocus({
      triggerEl: detachedPublishBtn,
      lifecycleButtonEl: mountedUnpublishBtn,
      fallbackEl: backBtn,
    })
    assert.equal(focusedAfterPub, mountedUnpublishBtn)
    assert.equal(detachedPublishBtn.focused, 0)
    assert.equal(mountedUnpublishBtn.focused, 1)

    // 2. Successful Unpublish: original Unpublish button is detached; focus restores to newly mounted Publish button
    const detachedUnpublishBtn = makeMockEl('unpublish', false)
    const mountedPublishBtn = makeMockEl('publish', true)
    const focusedAfterUnpub = restoreLifecycleFocus({
      triggerEl: detachedUnpublishBtn,
      lifecycleButtonEl: mountedPublishBtn,
      fallbackEl: backBtn,
    })
    assert.equal(focusedAfterUnpub, mountedPublishBtn)
    assert.equal(detachedUnpublishBtn.focused, 0)
    assert.equal(mountedPublishBtn.focused, 1)

    // 3. Cancel / failed request: original trigger is still mounted; focus restores to original trigger
    const mountedTrigger = makeMockEl('publish', true)
    const focusedOnCancel = restoreLifecycleFocus({
      triggerEl: mountedTrigger,
      lifecycleButtonEl: mountedTrigger,
      fallbackEl: backBtn,
    })
    assert.equal(focusedOnCancel, mountedTrigger)
    assert.equal(mountedTrigger.focused, 1)

    // Fallback when both trigger and lifecycle button are detached (e.g., archived)
    const fallbackEl = makeMockEl('back', true)
    const focusedFallback = restoreLifecycleFocus({
      triggerEl: makeMockEl('old', false),
      lifecycleButtonEl: null,
      fallbackEl,
    })
    assert.equal(focusedFallback, fallbackEl)
    assert.equal(fallbackEl.focused, 1)

    // Phase 2F.2.5.3.4: disabled elements are skipped in favor of the next valid candidate
    const disabledTrigger = makeMockEl('publish-disabled', true, true)
    const enabledLifecycle = makeMockEl('unpublish-enabled', true, false)
    const focusedSkipDisabledTrigger = restoreLifecycleFocus({
      triggerEl: disabledTrigger,
      lifecycleButtonEl: enabledLifecycle,
      fallbackEl: backBtn,
    })
    assert.equal(focusedSkipDisabledTrigger, enabledLifecycle)
    assert.equal(disabledTrigger.focused, 0)
    assert.equal(enabledLifecycle.focused, 1)

    const disabledLifecycle = makeMockEl('unpublish-disabled', true, true)
    const enabledFallback = makeMockEl('back-enabled', true, false)
    const focusedSkipBothDisabled = restoreLifecycleFocus({
      triggerEl: makeMockEl('detached', false, false),
      lifecycleButtonEl: disabledLifecycle,
      fallbackEl: enabledFallback,
    })
    assert.equal(focusedSkipBothDisabled, enabledFallback)
    assert.equal(disabledLifecycle.focused, 0)
    assert.equal(enabledFallback.focused, 1)

    // Returns null if every candidate is disconnected or disabled
    assert.equal(
      restoreLifecycleFocus({
        triggerEl: makeMockEl('detached', false, false),
        lifecycleButtonEl: makeMockEl('disabled-a', true, true),
        fallbackEl: makeMockEl('disabled-b', true, true),
      }),
      null,
    )

    // Phase 2F.2.5.3.4: Escape / Cancel dismiss guard blocks while saveLockRef is true (even before isSaving commits)
    assert.equal(canDismissLifecycleConfirm({ saveLocked: true, isSaving: false }), false)
    assert.equal(canDismissLifecycleConfirm({ saveLocked: false, isSaving: true }), false)
    assert.equal(canDismissLifecycleConfirm({ saveLocked: true, isSaving: true }), false)
    assert.equal(canDismissLifecycleConfirm({ saveLocked: false, isSaving: false }), true)

    // 4. Post A's cancelled request cannot close Post B's newly opened dialog
    assert.equal(
      shouldCloseLifecycleConfirm({
        mounted: true,
        activePostId: 'post-b.mdx',
        confirmingPostId: 'post-a.mdx',
        currentConfirmId: 2,
        confirmId: 1,
        cancelled: true,
      }),
      false,
    )

    // Even if not marked cancelled, mismatched activePostId blocks closing Post B's dialog
    assert.equal(
      shouldCloseLifecycleConfirm({
        mounted: true,
        activePostId: 'post-b.mdx',
        confirmingPostId: 'post-a.mdx',
        currentConfirmId: 1,
        confirmId: 1,
        cancelled: false,
      }),
      false,
    )

    // 5. Stale confirmId on same post or unmounted component cannot alter active dialog
    assert.equal(
      shouldCloseLifecycleConfirm({
        mounted: true,
        activePostId: 'post-a.mdx',
        confirmingPostId: 'post-a.mdx',
        currentConfirmId: 3,
        confirmId: 2,
        cancelled: false,
      }),
      false,
    )
    assert.equal(
      shouldCloseLifecycleConfirm({
        mounted: false,
        activePostId: 'post-a.mdx',
        confirmingPostId: 'post-a.mdx',
        currentConfirmId: 2,
        confirmId: 2,
        cancelled: false,
      }),
      false,
    )

    // Valid matching active confirmation closes cleanly
    assert.equal(
      shouldCloseLifecycleConfirm({
        mounted: true,
        activePostId: 'post-a.mdx',
        confirmingPostId: 'post-a.mdx',
        currentConfirmId: 2,
        confirmId: 2,
        cancelled: false,
      }),
      true,
    )
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }
})

test('Phase 2F.2.7 regression: INSERT_MEDIA_IMAGE alt fallback prefers alt -> originalName -> filename -> Image', () => {
  const insertWith = (media) => {
    let state = createInitialEditorState(SAMPLE_POST)
    state = editorReducer(state, { type: 'OPEN_MEDIA_PICKER', insertIndex: 1 })
    state = editorReducer(state, { type: 'INSERT_MEDIA_IMAGE', media })
    return state.doc.blocks[1]
  }

  // 1. Explicit media.alt takes precedence over all fallback values
  const explicit = insertWith({
    url: 'https://media.snaxlab.blog/uploads/2026/12/a.webp',
    alt: 'Explicit Alt',
    originalName: 'original-name.webp',
    filename: 'legacy-name.webp',
    caption: 'Caption A',
  })
  assert.equal(explicit.alt, 'Explicit Alt')
  assert.equal(explicit.title, 'Caption A')

  // 2. Missing media.alt uses media.originalName (normalized media-state shape)
  const fromOriginalName = insertWith({
    url: 'https://media.snaxlab.blog/uploads/2026/12/b.webp',
    alt: '',
    originalName: 'book-cover.webp',
    filename: 'legacy-name.webp',
    caption: '',
  })
  assert.equal(fromOriginalName.alt, 'book-cover.webp')

  // Whitespace-only media.alt also falls through to originalName
  const fromWhitespaceAlt = insertWith({
    url: 'https://media.snaxlab.blog/uploads/2026/12/b2.webp',
    alt: '   ',
    originalName: 'trimmed-cover.webp',
  })
  assert.equal(fromWhitespaceAlt.alt, 'trimmed-cover.webp')

  // 3. Legacy media.filename remains a fallback if originalName is unavailable
  const fromLegacyFilename = insertWith({
    url: 'https://media.snaxlab.blog/uploads/2026/12/c.webp',
    alt: '',
    originalName: '',
    filename: 'legacy-photo.png',
  })
  assert.equal(fromLegacyFilename.alt, 'legacy-photo.png')

  // 4. Missing all values falls back to 'Image'
  const fromDefault = insertWith({
    url: 'https://media.snaxlab.blog/uploads/2026/12/d.webp',
    alt: '',
    originalName: '',
    filename: '',
  })
  assert.equal(fromDefault.alt, 'Image')
})
