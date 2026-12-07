import {
  EditorBlockError,
  insertEditorBlock,
  moveEditorBlock,
  parseEditorBlocks,
  removeEditorBlock,
  serializeEditorBlocks,
  updateEditorBlock,
} from './editor-blocks.js'
import {
  deleteLocalDraft,
  hasDraftChanges,
  loadLocalDraft,
  saveLocalDraft,
} from './editor-drafts.js'
import { validateMdxMetadata } from '../mdx/validate.js'

export const BLOCK_INSERT_TYPES = [
  { type: 'heading', label: 'Heading' },
  { type: 'paragraph', label: 'Paragraph' },
  { type: 'list', label: 'List' },
  { type: 'blockquote', label: 'Blockquote' },
  { type: 'table', label: 'Table' },
  { type: 'code', label: 'Code Block' },
  { type: 'image', label: 'Image' },
  { type: 'thematicBreak', label: 'Divider' },
]

export const BLOCK_TYPE_LABELS = {
  heading: 'Heading',
  paragraph: 'Paragraph',
  list: 'List',
  blockquote: 'Blockquote',
  table: 'Table',
  code: 'Code Block',
  image: 'Image',
  thematicBreak: 'Divider',
  jsx: 'Protected JSX',
  html: 'Protected HTML',
  esm: 'Protected ESM',
  expression: 'Protected Expression',
  raw: 'Protected Raw MDX',
  unknown: 'Unsupported Block',
}

export function createDefaultBlock(type) {
  switch (type) {
    case 'heading':
      return { type: 'heading', level: 2, text: 'New Heading' }
    case 'paragraph':
      return { type: 'paragraph', text: '' }
    case 'list':
      return { type: 'list', ordered: false, items: ['List item'] }
    case 'blockquote':
      return { type: 'blockquote', text: 'Quote text' }
    case 'table':
      return {
        type: 'table',
        headers: ['Column 1', 'Column 2'],
        alignments: ['left', 'left'],
        rows: [['Value 1', 'Value 2']],
      }
    case 'code':
      return { type: 'code', lang: 'js', code: '' }
    case 'image':
      return { type: 'image', src: '', alt: '', title: '' }
    case 'thematicBreak':
      return { type: 'thematicBreak' }
    default:
      return { type: 'paragraph', text: '' }
  }
}

export function createInitialEditorState(post = null) {
  if (post && typeof post === 'object') {
    const body = typeof post.body === 'string' ? post.body : ''
    const doc = parseEditorBlocks(body)
    const firstStructured = doc.blocks.find((b) => !b.opaque) || doc.blocks[0] || null
    return {
      status: 'ready',
      post: {
        ...post,
        frontmatter: post.frontmatter && typeof post.frontmatter === 'object' ? { ...post.frontmatter } : {},
      },
      doc,
      sourceText: serializeEditorBlocks(doc),
      mode: 'blocks',
      mobileView: 'editor',
      selectedBlockId: firstStructured ? firstStructured.id : null,
      isDirty: false,
      isSaving: false,
      pendingAction: null,
      commitUrl: null,
      deploymentPending: false,
      publishValidationErrors: [],
      editRevision: 0,
      draftBaseSha: typeof post.sha === 'string' ? post.sha : '',
      staleBaseSha: false,
      autosaveStatus: 'idle',
      lastSavedAt: null,
      autosaveError: null,
      recoveryDraft: null,
      recoveryConflict: false,
      error: null,
      notice: null,
      conflict: null,
      pickerOpen: false,
      pickerInsertIndex: null,
      pickerTargetBlockId: null,
    }
  }

  const emptyDoc = parseEditorBlocks('')
  return {
    status: 'loading',
    post: null,
    doc: emptyDoc,
    sourceText: '',
    mode: 'blocks',
    mobileView: 'editor',
    selectedBlockId: null,
    isDirty: false,
    isSaving: false,
    pendingAction: null,
    commitUrl: null,
    deploymentPending: false,
    publishValidationErrors: [],
    editRevision: 0,
    draftBaseSha: '',
    staleBaseSha: false,
    autosaveStatus: 'idle',
    lastSavedAt: null,
    autosaveError: null,
    recoveryDraft: null,
    recoveryConflict: false,
    error: null,
    notice: null,
    conflict: null,
    pickerOpen: false,
    pickerInsertIndex: null,
    pickerTargetBlockId: null,
  }
}

function getSelectedIndex(blocks, selectedBlockId) {
  if (!selectedBlockId) return -1
  return blocks.findIndex((b) => b.id === selectedBlockId)
}

export function editorReducer(state, action) {
  switch (action.type) {
    case 'LOAD_START':
      return {
        ...createInitialEditorState(null),
        status: 'loading',
      }

    case 'LOAD_SUCCESS': {
      const post = action.post
      const body = typeof post?.body === 'string' ? post.body : ''
      const doc = parseEditorBlocks(body)
      const firstStructured = doc.blocks.find((b) => !b.opaque) || doc.blocks[0] || null
      return {
        ...state,
        status: 'ready',
        post: {
          ...post,
          frontmatter:
            post?.frontmatter && typeof post.frontmatter === 'object' ? { ...post.frontmatter } : {},
        },
        doc,
        sourceText: serializeEditorBlocks(doc),
        mode: 'blocks',
        selectedBlockId: firstStructured ? firstStructured.id : null,
        isDirty: false,
        isSaving: false,
        pendingAction: null,
        commitUrl: null,
        deploymentPending: false,
        publishValidationErrors: [],
        editRevision: 0,
        draftBaseSha: typeof post?.sha === 'string' ? post.sha : '',
        staleBaseSha: false,
        autosaveStatus: 'idle',
        lastSavedAt: null,
        autosaveError: null,
        recoveryDraft: null,
        recoveryConflict: false,
        error: null,
        notice: null,
        conflict: null,
      }
    }

    case 'LOAD_ERROR':
      return {
        ...state,
        status: 'error',
        error: action.error || 'Failed to load post for editing.',
      }

    case 'SELECT_BLOCK':
      return {
        ...state,
        selectedBlockId: action.blockId ?? null,
        error: null,
      }

    case 'SET_MOBILE_VIEW': {
      const mobileView = action.view === 'preview' ? 'preview' : 'editor'
      return {
        ...state,
        mobileView,
      }
    }

    case 'SET_MODE': {
      const nextMode = action.mode === 'source' ? 'source' : 'blocks'
      if (nextMode === state.mode) return state

      if (nextMode === 'source') {
        const synced = serializeEditorBlocks(state.doc)
        return {
          ...state,
          mode: 'source',
          sourceText: synced,
          error: null,
        }
      }

      const reparsed = parseEditorBlocks(state.sourceText)
      const stillExists = reparsed.blocks.some((b) => b.id === state.selectedBlockId)
      const fallback = reparsed.blocks.find((b) => !b.opaque) || reparsed.blocks[0] || null
      return {
        ...state,
        mode: 'blocks',
        doc: reparsed,
        selectedBlockId: stillExists ? state.selectedBlockId : fallback ? fallback.id : null,
        error: null,
      }
    }

    case 'UPDATE_SOURCE_TEXT': {
      const nextText = typeof action.text === 'string' ? action.text : ''
      const nextDoc = parseEditorBlocks(nextText)
      return {
        ...state,
        sourceText: nextText,
        doc: nextDoc,
        isDirty: true,
        editRevision: state.editRevision + 1,
        recoveryDraft: null,
        recoveryConflict: state.staleBaseSha,
        error: null,
        notice: null,
      }
    }

    case 'ADD_BLOCK': {
      try {
        const blocks = state.doc.blocks
        const selectedIdx = getSelectedIndex(blocks, state.selectedBlockId)
        const insertIndex =
          Number.isInteger(action.index)
            ? Math.max(0, Math.min(blocks.length, action.index))
            : selectedIdx >= 0
              ? selectedIdx + 1
              : blocks.length

        const blockInput = action.block || createDefaultBlock(action.blockType || 'paragraph')
        const nextDoc = insertEditorBlock(state.doc, insertIndex, blockInput)
        const insertedBlock = nextDoc.blocks[insertIndex] || null
        return {
          ...state,
          doc: nextDoc,
          sourceText: serializeEditorBlocks(nextDoc),
          selectedBlockId: insertedBlock ? insertedBlock.id : state.selectedBlockId,
          isDirty: true,
          editRevision: state.editRevision + 1,
          recoveryDraft: null,
          recoveryConflict: state.staleBaseSha,
          error: null,
          notice: null,
        }
      } catch (error) {
        return {
          ...state,
          error: error instanceof EditorBlockError ? error.message : 'Unable to add block.',
        }
      }
    }

    case 'UPDATE_BLOCK': {
      try {
        const nextDoc = updateEditorBlock(state.doc, action.blockId, action.changes)
        return {
          ...state,
          doc: nextDoc,
          sourceText: serializeEditorBlocks(nextDoc),
          isDirty: true,
          editRevision: state.editRevision + 1,
          recoveryDraft: null,
          recoveryConflict: state.staleBaseSha,
          error: null,
          notice: null,
        }
      } catch (error) {
        return {
          ...state,
          error: error instanceof EditorBlockError ? error.message : 'Unable to update block.',
        }
      }
    }

    case 'MOVE_BLOCK': {
      try {
        const nextDoc = moveEditorBlock(state.doc, action.fromIndex, action.toIndex)
        return {
          ...state,
          doc: nextDoc,
          sourceText: serializeEditorBlocks(nextDoc),
          isDirty: true,
          editRevision: state.editRevision + 1,
          recoveryDraft: null,
          recoveryConflict: state.staleBaseSha,
          error: null,
          notice: null,
        }
      } catch (error) {
        return {
          ...state,
          error: error instanceof EditorBlockError ? error.message : 'Unable to move block.',
        }
      }
    }

    case 'DELETE_BLOCK': {
      const targetIndex = state.doc.blocks.findIndex((b) => b.id === action.blockId)
      if (targetIndex === -1) return state

      const target = state.doc.blocks[targetIndex]
      if (target.opaque) {
        return {
          ...state,
          error: `Protected ${target.type} blocks cannot be deleted in Block mode. Switch to Source mode to inspect or modify them.`,
        }
      }

      try {
        const nextDoc = removeEditorBlock(state.doc, action.blockId)
        let nextSelectedId = state.selectedBlockId
        if (state.selectedBlockId === action.blockId) {
          const fallback = nextDoc.blocks[targetIndex] || nextDoc.blocks[targetIndex - 1] || null
          nextSelectedId = fallback ? fallback.id : null
        }
        return {
          ...state,
          doc: nextDoc,
          sourceText: serializeEditorBlocks(nextDoc),
          selectedBlockId: nextSelectedId,
          isDirty: true,
          editRevision: state.editRevision + 1,
          recoveryDraft: null,
          recoveryConflict: state.staleBaseSha,
          error: null,
          notice: null,
        }
      } catch (error) {
        return {
          ...state,
          error: error instanceof EditorBlockError ? error.message : 'Unable to delete block.',
        }
      }
    }

    case 'OPEN_MEDIA_PICKER': {
      const blocks = state.doc.blocks
      const selectedIdx = getSelectedIndex(blocks, state.selectedBlockId)
      const insertIndex =
        Number.isInteger(action.insertIndex)
          ? Math.max(0, Math.min(blocks.length, action.insertIndex))
          : selectedIdx >= 0
            ? selectedIdx + 1
            : blocks.length
      return {
        ...state,
        pickerOpen: true,
        pickerInsertIndex: insertIndex,
        pickerTargetBlockId: action.targetBlockId || null,
      }
    }

    case 'CLOSE_MEDIA_PICKER':
      return {
        ...state,
        pickerOpen: false,
        pickerInsertIndex: null,
        pickerTargetBlockId: null,
      }

    case 'INSERT_MEDIA_IMAGE': {
      const media = action.media
      if (!media || typeof media.url !== 'string' || !media.url.trim()) {
        return {
          ...state,
          pickerOpen: false,
          pickerInsertIndex: null,
          pickerTargetBlockId: null,
          error: 'Selected media item is missing a valid URL.',
        }
      }

      const src = media.url.trim()
      const alt =
        String(media.alt ?? '').trim() ||
        String(media.originalName ?? '').trim() ||
        String(media.filename ?? '').trim() ||
        'Image'
      const title = String(media.caption || '').trim()

      try {
        if (state.pickerTargetBlockId) {
          const existing = state.doc.blocks.find((b) => b.id === state.pickerTargetBlockId)
          if (existing && existing.type === 'image' && !existing.opaque) {
            const nextDoc = updateEditorBlock(state.doc, existing.id, { src, alt, title })
            return {
              ...state,
              doc: nextDoc,
              sourceText: serializeEditorBlocks(nextDoc),
              selectedBlockId: existing.id,
              isDirty: true,
              editRevision: state.editRevision + 1,
              recoveryDraft: null,
              recoveryConflict: state.staleBaseSha,
              pickerOpen: false,
              pickerInsertIndex: null,
              pickerTargetBlockId: null,
              error: null,
              notice: null,
            }
          }
        }

        const blocks = state.doc.blocks
        const insertIndex =
          Number.isInteger(state.pickerInsertIndex)
            ? Math.max(0, Math.min(blocks.length, state.pickerInsertIndex))
            : blocks.length

        const nextDoc = insertEditorBlock(state.doc, insertIndex, {
          type: 'image',
          src,
          alt,
          title,
        })
        const inserted = nextDoc.blocks[insertIndex] || null
        return {
          ...state,
          doc: nextDoc,
          sourceText: serializeEditorBlocks(nextDoc),
          selectedBlockId: inserted ? inserted.id : state.selectedBlockId,
          isDirty: true,
          editRevision: state.editRevision + 1,
          recoveryDraft: null,
          recoveryConflict: state.staleBaseSha,
          pickerOpen: false,
          pickerInsertIndex: null,
          pickerTargetBlockId: null,
          error: null,
          notice: null,
        }
      } catch (error) {
        return {
          ...state,
          pickerOpen: false,
          pickerInsertIndex: null,
          pickerTargetBlockId: null,
          error: error instanceof EditorBlockError ? error.message : 'Unable to insert image block.',
        }
      }
    }

    case 'AUTOSAVE_SAVING':
      return {
        ...state,
        autosaveStatus: state.staleBaseSha ? 'server_conflict' : 'saving',
        autosaveError: null,
      }

    case 'AUTOSAVE_SAVED':
      return {
        ...state,
        autosaveStatus: state.staleBaseSha ? 'server_conflict' : 'saved',
        lastSavedAt: action.savedAt || state.lastSavedAt,
        autosaveError: null,
      }

    case 'AUTOSAVE_ERROR':
      return {
        ...state,
        autosaveStatus: 'error',
        autosaveError: action.error || 'Local autosave failed. Your edits remain in memory.',
      }

    case 'SET_RECOVERY_DRAFT': {
      const draft = action.draft
      if (!draft || typeof draft !== 'object') {
        return {
          ...state,
          recoveryDraft: null,
          recoveryConflict: state.staleBaseSha,
          autosaveStatus: state.staleBaseSha ? 'server_conflict' : 'idle',
        }
      }
      const serverSha = typeof state.post?.sha === 'string' ? state.post.sha : ''
      const draftSha = typeof draft.baseSha === 'string' ? draft.baseSha : ''
      const isConflict = Boolean(draftSha && serverSha && draftSha !== serverSha)
      return {
        ...state,
        recoveryDraft: {
          ...draft,
          frontmatter:
            draft.frontmatter && typeof draft.frontmatter === 'object'
              ? { ...draft.frontmatter }
              : {},
        },
        recoveryConflict: isConflict,
        autosaveStatus: isConflict ? 'server_conflict' : 'recovery_available',
        lastSavedAt: draft.savedAt || state.lastSavedAt,
      }
    }

    case 'RECOVER_DRAFT': {
      const draft = action.draft || state.recoveryDraft
      if (!draft || typeof draft !== 'object') {
        return state
      }

      const recoveredBody = typeof draft.body === 'string' ? draft.body : ''
      const recoveredDoc = parseEditorBlocks(recoveredBody)
      const nextMode = draft.mode === 'source' ? 'source' : 'blocks'
      const hasSelected =
        typeof draft.selectedBlockId === 'string' &&
        recoveredDoc.blocks.some((b) => b.id === draft.selectedBlockId)
      const fallbackBlock =
        recoveredDoc.blocks.find((b) => !b.opaque) || recoveredDoc.blocks[0] || null

      const serverSha = typeof state.post?.sha === 'string' ? state.post.sha : ''
      const originalBaseSha = typeof draft.baseSha === 'string' ? draft.baseSha : ''
      const isStaleBase = Boolean(originalBaseSha && serverSha && originalBaseSha !== serverSha)

      const nextFrontmatter =
        draft.frontmatter && typeof draft.frontmatter === 'object'
          ? { ...(state.post?.frontmatter || {}), ...draft.frontmatter }
          : state.post?.frontmatter || {}

      return {
        ...state,
        post: state.post
          ? {
              ...state.post,
              frontmatter: nextFrontmatter,
            }
          : state.post,
        doc: recoveredDoc,
        sourceText: recoveredBody,
        mode: nextMode,
        selectedBlockId: hasSelected
          ? draft.selectedBlockId
          : fallbackBlock
            ? fallbackBlock.id
            : null,
        isDirty: true,
        editRevision: state.editRevision + 1,
        draftBaseSha: originalBaseSha || serverSha,
        staleBaseSha: isStaleBase,
        recoveryDraft: null,
        recoveryConflict: isStaleBase,
        autosaveStatus: isStaleBase ? 'server_conflict' : 'saved',
        lastSavedAt: draft.savedAt || state.lastSavedAt,
        autosaveError: null,
        error: null,
        notice: isStaleBase
          ? null
          : 'Recovered local draft. Save Changes when you are ready to update GitHub.',
      }
    }

    case 'DISCARD_DRAFT':
      return {
        ...state,
        recoveryDraft: null,
        recoveryConflict: state.staleBaseSha,
        autosaveStatus: state.staleBaseSha ? 'server_conflict' : 'idle',
        lastSavedAt: null,
        autosaveError: null,
      }

    case 'SAVE_START':
      return {
        ...state,
        isSaving: true,
        pendingAction: action.pendingAction || 'save',
        publishValidationErrors: [],
        error: null,
        notice: null,
        conflict: null,
      }

    case 'SAVE_SUCCESS': {
      const updatedPost = action.post
      const editedDuringSave = Boolean(
        action.hasNewerEdits ||
          (typeof action.savedRevision === 'number' && state.editRevision !== action.savedRevision),
      )
      const nextServerSha =
        typeof updatedPost?.sha === 'string' && updatedPost.sha
          ? updatedPost.sha
          : state.post?.sha || ''

      return {
        ...state,
        isSaving: false,
        pendingAction: null,
        commitUrl: typeof action.commitUrl === 'string' && action.commitUrl ? action.commitUrl : null,
        deploymentPending: Boolean(action.deploymentPending),
        publishValidationErrors: [],
        isDirty: editedDuringSave,
        draftBaseSha: nextServerSha,
        staleBaseSha: false,
        recoveryConflict: false,
        autosaveStatus: editedDuringSave ? state.autosaveStatus : 'idle',
        lastSavedAt: editedDuringSave ? state.lastSavedAt : null,
        post: updatedPost
          ? {
              ...state.post,
              ...updatedPost,
              frontmatter:
                updatedPost.frontmatter && typeof updatedPost.frontmatter === 'object'
                  ? { ...updatedPost.frontmatter }
                  : state.post?.frontmatter || {},
            }
          : state.post,
        notice: editedDuringSave
          ? action.action === 'publish'
            ? 'Published previous snapshot to GitHub. Your newer local edits remain unsaved.'
            : action.action === 'unpublish'
              ? 'Unpublished previous snapshot to draft on GitHub. Your newer local edits remain unsaved.'
              : 'Previous snapshot saved to GitHub. Your newer local edits remain unsaved.'
          : action.message || 'Changes saved to GitHub.',
        error: null,
        conflict: null,
      }
    }

    case 'SAVE_ERROR':
      return {
        ...state,
        isSaving: false,
        pendingAction: null,
        publishValidationErrors: Array.isArray(action.validationErrors)
          ? action.validationErrors
          : state.publishValidationErrors,
        error: action.error || 'Failed to save post.',
        conflict: action.conflict || null,
      }

    case 'CLEAR_ERROR':
      return { ...state, error: null, publishValidationErrors: [] }

    case 'CLEAR_NOTICE':
      return { ...state, notice: null, commitUrl: null, deploymentPending: false }

    default:
      return state
  }
}

export function getEditorSerializedBody(state) {
  if (!state) return ''
  if (state.mode === 'source') {
    return typeof state.sourceText === 'string' ? state.sourceText : ''
  }
  return serializeEditorBlocks(state.doc)
}

export function getEditorDraftSnapshot(state) {
  if (!state?.post?.id) return null
  return {
    postId: state.post.id,
    baseSha: state.draftBaseSha || state.post.sha || '',
    mode: state.mode === 'source' ? 'source' : 'blocks',
    selectedBlockId: state.selectedBlockId ?? null,
    frontmatter:
      state.post.frontmatter && typeof state.post.frontmatter === 'object'
        ? { ...state.post.frontmatter }
        : {},
    body: getEditorSerializedBody(state),
  }
}

export function isEditorSaveBlockedByStaleBase(state) {
  if (!state?.post) return false
  if (state.staleBaseSha) return true
  const serverSha = typeof state.post.sha === 'string' ? state.post.sha : ''
  const draftSha = typeof state.draftBaseSha === 'string' ? state.draftBaseSha : ''
  return Boolean(draftSha && serverSha && draftSha !== serverSha)
}

export function discardEditorDraft(postId, dispatch, options = {}) {
  const result = deleteLocalDraft(postId, options)
  dispatch({ type: 'DISCARD_DRAFT' })
  return result
}

export async function loadPostForEditor(
  api,
  dispatch,
  postId,
  { onSessionExpired, isStale = () => false, storage } = {},
) {
  dispatch({ type: 'LOAD_START' })
  const draftOptions = storage !== undefined ? { storage } : {}
  try {
    const payload = await api.getPost(postId)
    if (isStale()) return { ok: false, stale: true }
    if (!payload?.post) {
      throw new Error('Post details were not returned by the server.')
    }
    dispatch({ type: 'LOAD_SUCCESS', post: payload.post })

    const draftResult = loadLocalDraft(payload.post.id, draftOptions)
    if (draftResult.ok && draftResult.draft) {
      if (hasDraftChanges(draftResult.draft, payload.post)) {
        dispatch({ type: 'SET_RECOVERY_DRAFT', draft: draftResult.draft })
      } else if (draftResult.draft.baseSha === payload.post.sha) {
        deleteLocalDraft(payload.post.id, draftOptions)
      }
    } else if (
      !draftResult.ok &&
      (draftResult.code === 'CORRUPTED_DRAFT' || draftResult.code === 'INVALID_DRAFT_SCHEMA')
    ) {
      dispatch({ type: 'AUTOSAVE_ERROR', error: draftResult.error })
    }

    return { ok: true, post: payload.post, draftResult }
  } catch (error) {
    if (isStale()) return { ok: false, stale: true }
    if (error?.status === 401) {
      onSessionExpired?.('Your session has expired. Please sign in again.')
      return { ok: false, unauthorized: true }
    }
    dispatch({
      type: 'LOAD_ERROR',
      error: error?.message || 'Unable to load post.',
    })
    return { ok: false, error }
  }
}

export function getRecoveredDraftBaseline(state, draftOverride = null) {
  const draft = draftOverride || state?.recoveryDraft
  if (!draft || typeof draft !== 'object') return null

  const recoveredBody = typeof draft.body === 'string' ? draft.body : ''
  const recoveredDoc = parseEditorBlocks(recoveredBody)
  const nextMode = draft.mode === 'source' ? 'source' : 'blocks'
  const hasSelected =
    typeof draft.selectedBlockId === 'string' &&
    recoveredDoc.blocks.some((b) => b.id === draft.selectedBlockId)
  const fallbackBlock =
    recoveredDoc.blocks.find((b) => !b.opaque) || recoveredDoc.blocks[0] || null
  const serverSha = typeof state?.post?.sha === 'string' ? state.post.sha : ''
  const originalBaseSha = typeof draft.baseSha === 'string' ? draft.baseSha : ''
  const nextFrontmatter =
    draft.frontmatter && typeof draft.frontmatter === 'object'
      ? { ...(state?.post?.frontmatter || {}), ...draft.frontmatter }
      : state?.post?.frontmatter || {}

  return {
    postId: draft.postId || state?.post?.id || '',
    baseSha: originalBaseSha || serverSha,
    mode: nextMode,
    selectedBlockId: hasSelected
      ? draft.selectedBlockId
      : fallbackBlock
        ? fallbackBlock.id
        : null,
    frontmatter: nextFrontmatter,
    body: recoveredBody,
  }
}

const SUPPORTED_EDITOR_LIFECYCLE_ACTIONS = new Set(['publish', 'unpublish'])

function resolvePostStatus(post) {
  if (!post || typeof post !== 'object') return 'draft'
  if (post.status === 'published' || post.status === 'draft' || post.status === 'archived') {
    return post.status
  }
  const fm = post.frontmatter && typeof post.frontmatter === 'object' ? post.frontmatter : {}
  if (fm.archived === true) return 'archived'
  if (fm.draft === true) return 'draft'
  return 'published'
}

export function validatePostForPublish(state) {
  if (!state?.post || typeof state.post !== 'object') {
    return {
      ok: false,
      errors: [
        {
          field: 'post',
          code: 'MISSING_POST',
          message: 'Post metadata is missing. Reload the post before publishing.',
        },
      ],
      diagnostics: [],
    }
  }

  const fm =
    state.post.frontmatter && typeof state.post.frontmatter === 'object'
      ? state.post.frontmatter
      : {}
  const body = getEditorSerializedBody(state)

  const metadataInput = {
    ...fm,
    title: fm.title !== undefined ? fm.title : state.post.title,
    description: fm.description !== undefined ? fm.description : state.post.description,
    date: fm.date !== undefined ? fm.date : state.post.date,
    lang: fm.lang !== undefined ? fm.lang : state.post.lang,
    tags: fm.tags !== undefined ? fm.tags : state.post.tags,
    authors: fm.authors !== undefined ? fm.authors : state.post.authors,
    body,
  }

  const mdxResult = validateMdxMetadata(metadataInput, { isNew: false })
  const errors = [...mdxResult.errors]
  const diagnostics = [...(mdxResult.diagnostics || [])]

  // Check structural MDX diagnostics from the actual serialized body
  const parsedDoc = parseEditorBlocks(body)
  const blockDiagnostics = Array.isArray(parsedDoc.diagnostics) ? parsedDoc.diagnostics : []
  const seenDiagKeys = new Set(diagnostics.map((d) => `${d.code}:${d.message}`))

  for (const diag of blockDiagnostics) {
    const key = `${diag.code}:${diag.message}`
    if (!seenDiagKeys.has(key)) {
      seenDiagKeys.add(key)
      diagnostics.push(diag)
    }
    errors.push({
      field: 'body',
      code: diag.code || 'UNSAFE_MDX_STRUCTURE',
      message: diag.message || 'Unbalanced or incomplete MDX structure detected.',
    })
  }

  // Also ensure any unclosed code fence diagnostic blocks publishing
  for (const diag of mdxResult.diagnostics || []) {
    if (
      diag.code === 'UNCLOSED_CODE_FENCE' &&
      !errors.some((err) => err.code === 'UNCLOSED_CODE_FENCE')
    ) {
      errors.push({
        field: diag.field || 'body',
        code: diag.code,
        message: diag.message,
      })
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    diagnostics,
  }
}

export async function saveEditorPost(
  api,
  dispatch,
  state,
  { action, onSessionExpired, isCancelled = () => false, getLatestState, storage, clock } = {},
) {
  if (state?.isSaving) {
    return { ok: false, busy: true }
  }

  if (!state?.post?.id || !state?.post?.sha) {
    dispatch({
      type: 'SAVE_ERROR',
      error: 'Post metadata or SHA is missing. Reload the post before saving.',
    })
    return { ok: false }
  }

  const hasLifecycleAction = action !== undefined && action !== null && action !== ''
  const normalizedAction = hasLifecycleAction ? String(action).trim().toLowerCase() : null

  if (normalizedAction && !SUPPORTED_EDITOR_LIFECYCLE_ACTIONS.has(normalizedAction)) {
    dispatch({
      type: 'SAVE_ERROR',
      error: `Unsupported lifecycle action "${normalizedAction}".`,
    })
    return { ok: false, invalidAction: true }
  }

  if (isEditorSaveBlockedByStaleBase(state)) {
    dispatch({
      type: 'SAVE_ERROR',
      error:
        'Server changes detected since this local draft was created. Ordinary Save is blocked to prevent overwriting newer GitHub content.',
      conflict: {
        expectedSha: state.draftBaseSha || null,
        latestSha: state.post.sha,
      },
    })
    return { ok: false, staleBase: true, conflict: true }
  }

  if (normalizedAction) {
    const currentStatus = resolvePostStatus(state.post)
    if (normalizedAction === 'publish') {
      if (currentStatus === 'published') {
        dispatch({
          type: 'SAVE_ERROR',
          error: 'This post is already published.',
        })
        return { ok: false, invalidTransition: true }
      }
      if (currentStatus === 'archived') {
        dispatch({
          type: 'SAVE_ERROR',
          error: 'Archived posts must be restored to draft before publishing.',
        })
        return { ok: false, invalidTransition: true }
      }

      const validation = validatePostForPublish(state)
      if (!validation.ok) {
        dispatch({
          type: 'SAVE_ERROR',
          error: validation.errors[0]?.message || 'Post cannot be published due to validation errors.',
          validationErrors: validation.errors,
        })
        return {
          ok: false,
          validationFailed: true,
          errors: validation.errors,
          diagnostics: validation.diagnostics,
        }
      }
    } else if (normalizedAction === 'unpublish') {
      if (currentStatus !== 'published') {
        dispatch({
          type: 'SAVE_ERROR',
          error:
            currentStatus === 'archived'
              ? 'Archived posts cannot be unpublished.'
              : 'This post is already a draft.',
        })
        return { ok: false, invalidTransition: true }
      }
    }
  }

  dispatch({ type: 'SAVE_START', pendingAction: normalizedAction || 'save' })
  const savedRevision = state.editRevision
  const body = getEditorSerializedBody(state)
  const savedSnapshot = {
    body,
    frontmatter:
      state.post.frontmatter && typeof state.post.frontmatter === 'object'
        ? { ...state.post.frontmatter }
        : {},
  }
  const draftOptions = storage !== undefined ? { storage, clock } : { clock }

  const payload = normalizedAction
    ? { sha: state.post.sha, body, action: normalizedAction }
    : { sha: state.post.sha, body }

  try {
    const result = await api.updatePost(state.post.id, payload)
    if (isCancelled()) return { ok: false, cancelled: true }

    const latestState = typeof getLatestState === 'function' ? getLatestState() : state
    const sameActivePost = Boolean(latestState?.post?.id === state.post.id)
    const inMemoryChanged =
      sameActivePost &&
      (latestState.editRevision !== savedRevision ||
        hasDraftChanges(
          {
            body: getEditorSerializedBody(latestState),
            frontmatter: latestState.post?.frontmatter,
          },
          savedSnapshot,
        ))

    const storedDraftRes = loadLocalDraft(state.post.id, draftOptions)
    const storedDraftChanged = Boolean(
      storedDraftRes.ok &&
        storedDraftRes.draft &&
        hasDraftChanges(storedDraftRes.draft, savedSnapshot),
    )

    const hasNewerEdits = Boolean(inMemoryChanged || storedDraftChanged)
    const nextServerSha =
      typeof result?.post?.sha === 'string' && result.post.sha
        ? result.post.sha
        : state.post.sha

    let draftDeleted = false
    if (!hasNewerEdits) {
      const delRes = deleteLocalDraft(state.post.id, draftOptions)
      draftDeleted = Boolean(delRes.ok)
    } else if (nextServerSha) {
      // Preserve the newest unsynchronized content while updating its baseSha to the confirmed server SHA
      const newestSnapshot = inMemoryChanged
        ? getEditorDraftSnapshot(latestState)
        : storedDraftRes.ok && storedDraftRes.draft
          ? storedDraftRes.draft
          : null

      if (newestSnapshot && newestSnapshot.postId === state.post.id) {
        saveLocalDraft(
          {
            ...newestSnapshot,
            baseSha: nextServerSha,
          },
          draftOptions,
        )
      }
    }

    const deploymentPending = Boolean(result?.deploymentPending)
    const commitUrl =
      typeof result?.commitUrl === 'string' && result.commitUrl ? result.commitUrl : null

    const message =
      normalizedAction === 'publish'
        ? deploymentPending
          ? 'Published to GitHub. Cloudflare deployment is pending.'
          : 'Published to GitHub.'
        : normalizedAction === 'unpublish'
          ? deploymentPending
            ? 'Unpublished to draft on GitHub. Cloudflare deployment is pending.'
            : 'Unpublished to draft on GitHub.'
          : deploymentPending
            ? 'Changes saved. Deployment is pending.'
            : 'Changes saved successfully.'

    dispatch({
      type: 'SAVE_SUCCESS',
      post: result?.post || null,
      savedRevision,
      hasNewerEdits,
      action: normalizedAction || 'save',
      commitUrl,
      deploymentPending,
      message,
    })
    return {
      ok: true,
      post: result?.post || null,
      draftDeleted,
      hasNewerEdits,
      commitUrl,
      deploymentPending,
    }
  } catch (error) {
    if (isCancelled()) return { ok: false, cancelled: true }
    if (error?.status === 401) {
      const msg = 'Your session has expired. Please sign in again.'
      dispatch({ type: 'SAVE_ERROR', error: msg })
      onSessionExpired?.(msg)
      return { ok: false, unauthorized: true }
    }
    if (error?.status === 409) {
      dispatch({
        type: 'SAVE_ERROR',
        error: error.message || 'This post was modified elsewhere. Reload before saving.',
        conflict: {
          expectedSha: state.post.sha,
          latestSha: error?.details?.latestSha || null,
        },
      })
      return { ok: false, conflict: true }
    }
    dispatch({
      type: 'SAVE_ERROR',
      error: error?.message || 'Unable to save post changes.',
    })
    return { ok: false, error }
  }
}
