import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  Clock,
  Code2,
  ExternalLink,
  Eye,
  FileCode2,
  Heading,
  Image as ImageIcon,
  List,
  Loader2,
  Lock,
  Minus,
  Pilcrow,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Table2,
  Trash2,
  X,
} from 'lucide-react'
import { adminApi } from '../../lib/admin/api-client.js'
import {
  DEFAULT_AUTOSAVE_DELAY_MS,
  attachAutosaveLifecycleListeners,
  createDebouncedAutosave,
} from '../../lib/admin/editor-drafts.js'
import { renderEditorPreview, sanitizePreviewUrl } from '../../lib/admin/editor-preview.js'
import {
  BLOCK_INSERT_TYPES,
  BLOCK_TYPE_LABELS,
  createInitialEditorState,
  discardEditorDraft,
  editorReducer,
  getEditorDraftSnapshot,
  getRecoveredDraftBaseline,
  isEditorSaveBlockedByStaleBase,
  loadPostForEditor,
  saveEditorPost,
} from '../../lib/admin/editor-state.js'
import MediaPickerModal from './MediaPickerModal.jsx'
import { handleDialogTabKey } from './PostsView.jsx'

const BLOCK_ICONS = {
  heading: Heading,
  paragraph: Pilcrow,
  list: List,
  blockquote: Quote,
  table: Table2,
  code: Code2,
  image: ImageIcon,
  thematicBreak: Minus,
}

const STATUS_BADGE_CLASS = {
  published: 'admin-badge admin-badge-published',
  draft: 'admin-badge admin-badge-draft',
  archived: 'admin-badge admin-badge-archived',
}

function TableBlockEditor({ block, onUpdateBlock }) {
  const headers = Array.isArray(block.headers) ? block.headers : ['Column 1']
  const alignments = Array.isArray(block.alignments) ? block.alignments : headers.map(() => 'left')
  const rows = Array.isArray(block.rows) ? block.rows : []

  const updateHeader = (colIdx, value) => {
    const nextHeaders = headers.map((h, i) => (i === colIdx ? value : h))
    onUpdateBlock(block.id, { headers: nextHeaders })
  }

  const updateAlignment = (colIdx, value) => {
    const nextAlignments = headers.map((_, i) => (i === colIdx ? value : alignments[i] || 'left'))
    onUpdateBlock(block.id, { alignments: nextAlignments })
  }

  const updateCell = (rowIdx, colIdx, value) => {
    const nextRows = rows.map((row, r) =>
      r === rowIdx ? headers.map((_, c) => (c === colIdx ? value : row?.[c] ?? '')) : row,
    )
    onUpdateBlock(block.id, { rows: nextRows })
  }

  const addRow = () => {
    onUpdateBlock(block.id, { rows: [...rows, headers.map(() => '')] })
  }

  const removeRow = (rowIdx) => {
    onUpdateBlock(block.id, { rows: rows.filter((_, r) => r !== rowIdx) })
  }

  const addColumn = () => {
    onUpdateBlock(block.id, {
      headers: [...headers, `Column ${headers.length + 1}`],
      alignments: [...alignments, 'left'],
      rows: rows.map((row) => [...row, '']),
    })
  }

  const removeColumn = (colIdx) => {
    if (headers.length <= 1) return
    onUpdateBlock(block.id, {
      headers: headers.filter((_, c) => c !== colIdx),
      alignments: alignments.filter((_, c) => c !== colIdx),
      rows: rows.map((row) => row.filter((_, c) => c !== colIdx)),
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--admin-text-muted)]">
          Table ({headers.length} cols × {rows.length} rows)
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={addColumn}
            className="admin-btn-secondary px-2 py-1 text-xs"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            <span>Add Column</span>
          </button>
          <button
            type="button"
            onClick={addRow}
            className="admin-btn-secondary px-2 py-1 text-xs"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            <span>Add Row</span>
          </button>
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-[var(--admin-border)]">
        <table className="admin-table text-xs">
          <thead>
            <tr>
              {headers.map((header, colIdx) => (
                <th key={`th-${colIdx}`} className="min-w-[140px] space-y-1.5 align-top">
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={header}
                      aria-label={`Column ${colIdx + 1} header`}
                      onChange={(e) => updateHeader(colIdx, e.target.value)}
                      className="admin-input py-1 text-xs"
                    />
                    {headers.length > 1 ? (
                      <button
                        type="button"
                        onClick={() => removeColumn(colIdx)}
                        aria-label={`Remove column ${colIdx + 1}`}
                        className="rounded p-1 text-[var(--admin-text-muted)] hover:bg-[var(--admin-danger-soft)] hover:text-[var(--admin-danger)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <select
                    value={alignments[colIdx] || 'left'}
                    aria-label={`Column ${colIdx + 1} alignment`}
                    onChange={(e) => updateAlignment(colIdx, e.target.value)}
                    className="admin-input py-1 text-[11px]"
                  >
                    <option value="left">Align Left</option>
                    <option value="center">Align Center</option>
                    <option value="right">Align Right</option>
                  </select>
                </th>
              ))}
              <th className="w-10" aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIdx) => (
              <tr key={`tr-${rowIdx}`}>
                {headers.map((_, colIdx) => (
                  <td key={`td-${rowIdx}-${colIdx}`}>
                    <input
                      type="text"
                      value={row?.[colIdx] ?? ''}
                      aria-label={`Row ${rowIdx + 1} column ${colIdx + 1}`}
                      onChange={(e) => updateCell(rowIdx, colIdx, e.target.value)}
                      className="admin-input py-1 text-xs"
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    onClick={() => removeRow(rowIdx)}
                    aria-label={`Remove row ${rowIdx + 1}`}
                    className="rounded p-1 text-[var(--admin-text-muted)] hover:bg-[var(--admin-danger-soft)] hover:text-[var(--admin-danger)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function StructuredBlockFields({ block, onUpdateBlock, onOpenMediaPicker }) {
  const baseId = useId()

  switch (block.type) {
    case 'heading':
      return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[110px_1fr]">
          <div>
            <label htmlFor={`${baseId}-level`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
              Level
            </label>
            <select
              id={`${baseId}-level`}
              value={block.level || 2}
              onChange={(e) => onUpdateBlock(block.id, { level: Number(e.target.value) })}
              className="admin-input text-xs"
            >
              {[1, 2, 3, 4, 5, 6].map((lvl) => (
                <option key={lvl} value={lvl}>
                  H{lvl}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${baseId}-text`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
              Heading text
            </label>
            <input
              id={`${baseId}-text`}
              type="text"
              value={block.text ?? ''}
              onChange={(e) => onUpdateBlock(block.id, { text: e.target.value })}
              className="admin-input text-sm"
            />
          </div>
        </div>
      )

    case 'paragraph':
      return (
        <div>
          <label htmlFor={`${baseId}-para`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
            Paragraph content
          </label>
          <textarea
            id={`${baseId}-para`}
            rows={4}
            value={block.text ?? ''}
            onChange={(e) => onUpdateBlock(block.id, { text: e.target.value })}
            className="admin-input text-sm leading-relaxed"
          />
        </div>
      )

    case 'blockquote':
      return (
        <div>
          <label htmlFor={`${baseId}-quote`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
            Blockquote lines
          </label>
          <textarea
            id={`${baseId}-quote`}
            rows={3}
            value={block.text ?? ''}
            onChange={(e) => onUpdateBlock(block.id, { text: e.target.value })}
            className="admin-input text-sm leading-relaxed"
          />
        </div>
      )

    case 'list': {
      const itemsText = Array.isArray(block.items) ? block.items.join('\n') : ''
      return (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-[var(--admin-text-muted)]">List style:</span>
            <button
              type="button"
              aria-pressed={!block.ordered}
              onClick={() => onUpdateBlock(block.id, { ordered: false })}
              className={`admin-filter-tab py-1 text-xs ${
                !block.ordered ? 'admin-filter-tab-active' : ''
              }`}
            >
              Unordered
            </button>
            <button
              type="button"
              aria-pressed={Boolean(block.ordered)}
              onClick={() => onUpdateBlock(block.id, { ordered: true })}
              className={`admin-filter-tab py-1 text-xs ${
                block.ordered ? 'admin-filter-tab-active' : ''
              }`}
            >
              Ordered
            </button>
          </div>
          <div>
            <label htmlFor={`${baseId}-list`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
              List items (one line per item; preserve indentation for nested items or continuations)
            </label>
            <textarea
              id={`${baseId}-list`}
              rows={5}
              value={itemsText}
              onChange={(e) =>
                onUpdateBlock(block.id, {
                  items: e.target.value.split(/\r?\n/),
                })
              }
              className="admin-input admin-mono text-xs leading-relaxed"
            />
          </div>
        </div>
      )
    }

    case 'table':
      return <TableBlockEditor block={block} onUpdateBlock={onUpdateBlock} />

    case 'code':
      return (
        <div className="space-y-3">
          <div>
            <label htmlFor={`${baseId}-lang`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
              Language
            </label>
            <input
              id={`${baseId}-lang`}
              type="text"
              placeholder="e.g. js, ts, bash"
              value={block.lang ?? ''}
              onChange={(e) => onUpdateBlock(block.id, { lang: e.target.value })}
              className="admin-input admin-mono text-xs"
            />
          </div>
          <div>
            <label htmlFor={`${baseId}-code`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
              Code
            </label>
            <textarea
              id={`${baseId}-code`}
              rows={6}
              value={block.code ?? ''}
              onChange={(e) => onUpdateBlock(block.id, { code: e.target.value })}
              className="admin-input admin-mono text-xs leading-relaxed"
            />
          </div>
        </div>
      )

    case 'image':
      return (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-[var(--admin-text-muted)]">Image properties</span>
            <button
              type="button"
              onClick={() => onOpenMediaPicker({ targetBlockId: block.id })}
              className="admin-btn-secondary px-2.5 py-1.5 text-xs"
            >
              <ImageIcon className="h-3.5 w-3.5 text-[var(--admin-gold)]" aria-hidden="true" />
              <span>Choose from Media Library</span>
            </button>
          </div>
          <div>
            <label htmlFor={`${baseId}-src`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
              Image URL
            </label>
            <input
              id={`${baseId}-src`}
              type="text"
              placeholder="https://..."
              value={block.src ?? ''}
              onChange={(e) => onUpdateBlock(block.id, { src: e.target.value })}
              className="admin-input admin-mono text-xs"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`${baseId}-alt`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
                Alt text
              </label>
              <input
                id={`${baseId}-alt`}
                type="text"
                value={block.alt ?? ''}
                onChange={(e) => onUpdateBlock(block.id, { alt: e.target.value })}
                className="admin-input text-xs"
              />
            </div>
            <div>
              <label htmlFor={`${baseId}-title`} className="mb-1 block text-xs text-[var(--admin-text-muted)]">
                Caption / Title
              </label>
              <input
                id={`${baseId}-title`}
                type="text"
                value={block.title ?? ''}
                onChange={(e) => onUpdateBlock(block.id, { title: e.target.value })}
                className="admin-input text-xs"
              />
            </div>
          </div>
        </div>
      )

    case 'thematicBreak':
      return (
        <p className="text-xs text-[var(--admin-text-muted)]">
          Horizontal section divider (<code className="admin-mono">---</code>).
        </p>
      )

    default:
      return null
  }
}

function formatDraftTimestamp(isoString) {
  if (!isoString || typeof isoString !== 'string') return ''
  try {
    const parsed = new Date(isoString)
    if (Number.isNaN(parsed.getTime())) return isoString
    return parsed.toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
  } catch {
    return isoString
  }
}

function AutosaveStatusBadge({ status, lastSavedAt, hasServerConflict }) {
  const effectiveStatus = hasServerConflict ? 'server_conflict' : status
  if (!effectiveStatus || effectiveStatus === 'idle') return null

  const config = {
    saving: {
      label: 'Saving locally…',
      className:
        'border-[var(--admin-border-strong)] bg-[var(--admin-surface-elevated)] text-[var(--admin-text-muted)]',
    },
    saved: {
      label: 'Saved locally',
      className:
        'border-[rgba(111,196,138,0.3)] bg-[var(--admin-success-soft)] text-[var(--admin-success)]',
    },
    recovery_available: {
      label: 'Recovery available',
      className:
        'border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] text-[var(--admin-gold)]',
    },
    error: {
      label: 'Save failed',
      className:
        'border-[rgba(226,109,117,0.35)] bg-[var(--admin-danger-soft)] text-[var(--admin-danger)]',
    },
    server_conflict: {
      label: 'Server changes detected',
      className:
        'border-[rgba(226,109,117,0.35)] bg-[var(--admin-danger-soft)] text-[var(--admin-danger)]',
    },
  }[effectiveStatus]

  if (!config) return null

  return (
    <span
      role="status"
      aria-live="polite"
      title={lastSavedAt ? `Last local save: ${formatDraftTimestamp(lastSavedAt)}` : undefined}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${config.className}`}
    >
      <Clock className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span>{config.label}</span>
    </span>
  )
}

export function sanitizeCommitUrl(rawUrl) {
  const safe = sanitizePreviewUrl(rawUrl)
  if (!safe) return null
  try {
    const parsed = new URL(safe)
    if (parsed.protocol !== 'https:') return null
    if (parsed.hostname.toLowerCase() !== 'github.com') return null
    if (parsed.username || parsed.password) return null
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (segments.length < 2) return null
    return parsed.href
  } catch {
    return null
  }
}

export function restoreLifecycleFocus({ triggerEl, lifecycleButtonEl, fallbackEl } = {}) {
  const candidates = [triggerEl, lifecycleButtonEl, fallbackEl]
  for (const el of candidates) {
    if (el && el.isConnected !== false && !el.disabled && typeof el.focus === 'function') {
      el.focus()
      return el
    }
  }
  return null
}

export function canDismissLifecycleConfirm({ saveLocked, isSaving } = {}) {
  return !saveLocked && !isSaving
}

export function shouldCloseLifecycleConfirm({
  mounted,
  activePostId,
  confirmingPostId,
  currentConfirmId,
  confirmId,
  cancelled,
} = {}) {
  return Boolean(
    mounted &&
      !cancelled &&
      confirmingPostId &&
      activePostId === confirmingPostId &&
      currentConfirmId === confirmId,
  )
}

function LifecycleConfirmDialog({
  action,
  post,
  isDirty,
  isSubmitting,
  onConfirm,
  onCancel,
  cancelButtonRef,
  dialogRef,
}) {
  const titleId = useId()
  const descId = useId()

  if (action !== 'publish' && action !== 'unpublish') return null

  const isPublish = action === 'publish'
  const title = isPublish ? 'Publish Post to GitHub' : 'Unpublish Post to Draft'

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-black/75 backdrop-blur-xs"
        onClick={isSubmitting ? undefined : onCancel}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        className="admin-surface-elevated relative z-10 w-full max-w-md space-y-4 p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg border border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] p-2 text-[var(--admin-gold)]">
              {isPublish ? (
                <Send className="h-4 w-4" aria-hidden="true" />
              ) : (
                <RotateCcw className="h-4 w-4" aria-hidden="true" />
              )}
            </div>
            <div>
              <h3 id={titleId} className="text-base font-semibold text-[var(--admin-text)]">
                {title}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--admin-text-muted)] admin-mono">
                {post?.id || ''}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            aria-label="Close confirmation dialog"
            className="rounded-md p-1 text-[var(--admin-text-muted)] hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)] disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p id={descId} className="text-xs leading-relaxed text-[var(--admin-text-muted)]">
          {isPublish
            ? isDirty
              ? 'This will save your current unsaved edits and publish the post to GitHub in one commit. Cloudflare Pages will rebuild and deploy the live site asynchronously.'
              : 'This will mark the post as published on GitHub. Cloudflare Pages will rebuild and deploy the live site asynchronously.'
            : isDirty
              ? 'This will save your current unsaved edits and return the post to draft status on GitHub without losing its content or metadata.'
              : 'This will return the post to draft status on GitHub without losing its content or metadata.'}
        </p>

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={onCancel}
            disabled={isSubmitting}
            className="admin-btn-secondary px-3 py-1.5 text-xs"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isSubmitting}
            className="admin-btn-primary px-3.5 py-1.5 text-xs"
          >
            {isSubmitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : isPublish ? (
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>
              {isSubmitting
                ? isPublish
                  ? 'Publishing…'
                  : 'Unpublishing…'
                : isPublish
                  ? 'Confirm Publish'
                  : 'Confirm Unpublish'}
            </span>
          </button>
        </div>
      </div>
    </div>
  )
}

export function PostEditorContent({
  state,
  onBack,
  onReload,
  onSave,
  onRequestPublish,
  onRequestUnpublish,
  confirmAction = null,
  onConfirmLifecycle,
  onCancelLifecycle,
  confirmCancelRef,
  confirmDialogRef,
  lifecycleButtonRef,
  backButtonRef,
  onSetMode,
  onSetMobileView,
  onSelectBlock,
  onAddBlock,
  onUpdateBlock,
  onMoveBlock,
  onDeleteBlock,
  onUpdateSourceText,
  onOpenMediaPicker,
  onCloseMediaPicker,
  onSelectMediaItem,
  onRecoverDraft,
  onDiscardDraft,
  onDismissError,
  onDismissNotice,
  api = adminApi,
  onSessionExpired,
}) {
  const sourceTextareaId = useId()

  if (state.status === 'loading') {
    return (
      <div role="status" aria-live="polite" className="admin-surface p-6 space-y-4">
        <div className="flex items-center gap-3">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--admin-gold)]" aria-hidden="true" />
          <span className="text-sm text-[var(--admin-text-muted)]">Loading post into editor…</span>
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="admin-skeleton h-64 w-full" />
          <div className="admin-skeleton h-64 w-full" />
        </div>
      </div>
    )
  }

  if (state.status === 'error' && !state.post) {
    return (
      <div role="alert" className="admin-surface p-6 space-y-4">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--admin-danger)]" aria-hidden="true" />
          <div>
            <p className="text-sm font-medium text-[var(--admin-text)]">Unable to open post editor</p>
            <p className="mt-1 text-xs text-[var(--admin-text-muted)]">{state.error}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onBack} className="admin-btn-secondary text-xs">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to Posts</span>
          </button>
          <button type="button" onClick={onReload} className="admin-btn-primary text-xs">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      </div>
    )
  }

  const post = state.post || {}
  const postStatus =
    post.status ||
    (post.frontmatter?.archived ? 'archived' : post.frontmatter?.draft ? 'draft' : 'published')
  const blocks = state.doc?.blocks || []
  const diagnostics = state.doc?.diagnostics || []
  const hasUnsafeStructure = blocks.some((b) => b.type === 'raw' && b.diagnostic)
  const saveBlockedByStaleBase = isEditorSaveBlockedByStaleBase(state)
  const safeCommitUrl = sanitizeCommitUrl(state.commitUrl)
  const validationErrors = Array.isArray(state.publishValidationErrors)
    ? state.publishValidationErrors
    : []

  return (
    <div className="space-y-4">
      {/* Editor Top Bar */}
      <div className="admin-surface p-4 sm:p-5 space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <button
                ref={backButtonRef}
                type="button"
                onClick={onBack}
                className="admin-btn-secondary px-2.5 py-1.5 text-xs"
              >
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Back to Posts</span>
              </button>
              <span className={STATUS_BADGE_CLASS[postStatus] || STATUS_BADGE_CLASS.draft}>
                {postStatus}
              </span>
              {state.isDirty ? (
                <span className="rounded-full border border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--admin-gold)]">
                  Unsaved changes
                </span>
              ) : null}
              <AutosaveStatusBadge
                status={state.autosaveStatus}
                lastSavedAt={state.lastSavedAt}
                hasServerConflict={Boolean(state.recoveryConflict || saveBlockedByStaleBase)}
              />
            </div>
            <h2 className="truncate text-lg font-semibold text-[var(--admin-text)]">
              {post.title || post.slug || 'Untitled Post'}
            </h2>
            <p className="truncate text-xs text-[var(--admin-text-muted)] admin-mono">
              {post.id} · {(post.lang || 'uz').toUpperCase()}
              {post.date ? ` · ${post.date}` : ''}
              {Array.isArray(post.tags) && post.tags.length > 0
                ? ` · Tags: ${post.tags.join(', ')}`
                : ''}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switch */}
            <div
              role="group"
              aria-label="Editor mode"
              className="inline-flex rounded-lg border border-[var(--admin-border)] bg-[var(--admin-bg)] p-0.5"
            >
              <button
                type="button"
                aria-pressed={state.mode === 'blocks'}
                onClick={() => onSetMode('blocks')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] ${
                  state.mode === 'blocks'
                    ? 'bg-[var(--admin-gold-soft)] text-[var(--admin-gold)]'
                    : 'text-[var(--admin-text-muted)] hover:text-[var(--admin-text)]'
                }`}
              >
                <Pilcrow className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Blocks</span>
              </button>
              <button
                type="button"
                aria-pressed={state.mode === 'source'}
                onClick={() => onSetMode('source')}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] ${
                  state.mode === 'source'
                    ? 'bg-[var(--admin-gold-soft)] text-[var(--admin-gold)]'
                    : 'text-[var(--admin-text-muted)] hover:text-[var(--admin-text)]'
                }`}
              >
                <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Source MDX</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onSave}
              disabled={!state.isDirty || state.isSaving || saveBlockedByStaleBase}
              title={
                saveBlockedByStaleBase
                  ? 'Save blocked: server version changed since this local draft was created'
                  : undefined
              }
              className="admin-btn-secondary px-3 py-1.5 text-xs"
            >
              {state.isSaving && state.pendingAction === 'save' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {state.isSaving && state.pendingAction === 'save' ? 'Saving…' : 'Save Changes'}
              </span>
            </button>

            {postStatus === 'draft' && onRequestPublish ? (
              <button
                ref={lifecycleButtonRef}
                type="button"
                onClick={(event) => onRequestPublish(event.currentTarget)}
                disabled={state.isSaving || saveBlockedByStaleBase || hasUnsafeStructure}
                title={
                  saveBlockedByStaleBase
                    ? 'Publish blocked: server version changed since this local draft was created'
                    : hasUnsafeStructure
                      ? 'Publish blocked: fix unbalanced MDX syntax first'
                      : undefined
                }
                className="admin-btn-primary px-3.5 py-1.5 text-xs"
              >
                {state.isSaving && state.pendingAction === 'publish' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {state.isSaving && state.pendingAction === 'publish' ? 'Publishing…' : 'Publish'}
                </span>
              </button>
            ) : null}

            {postStatus === 'published' && onRequestUnpublish ? (
              <button
                ref={lifecycleButtonRef}
                type="button"
                onClick={(event) => onRequestUnpublish(event.currentTarget)}
                disabled={state.isSaving || saveBlockedByStaleBase}
                title={
                  saveBlockedByStaleBase
                    ? 'Unpublish blocked: server version changed since this local draft was created'
                    : undefined
                }
                className="admin-btn-secondary px-3 py-1.5 text-xs"
              >
                {state.isSaving && state.pendingAction === 'unpublish' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {state.isSaving && state.pendingAction === 'unpublish'
                    ? 'Unpublishing…'
                    : 'Unpublish'}
                </span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Recovery Prompt Banner */}
        {state.recoveryDraft ? (
          <div
            role="region"
            aria-label="Local draft recovery"
            className={`flex flex-col gap-3 rounded-lg border px-3.5 py-3 text-xs sm:flex-row sm:items-center sm:justify-between ${
              state.recoveryConflict
                ? 'border-[rgba(226,109,117,0.4)] bg-[var(--admin-danger-soft)] text-[var(--admin-text)]'
                : 'border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] text-[var(--admin-text)]'
            }`}
          >
            <div className="space-y-1">
              <p className="font-medium">
                {state.recoveryConflict
                  ? 'Server changes detected — local draft is based on an older version'
                  : 'Unsaved local draft available for recovery'}
              </p>
              <p className="text-[var(--admin-text-muted)]">
                Saved locally at{' '}
                <span className="admin-mono">{formatDraftTimestamp(state.recoveryDraft.savedAt)}</span>.
                {state.recoveryConflict
                  ? ' Recovering this draft preserves its original base SHA and keeps server Save blocked so newer GitHub changes cannot be overwritten.'
                  : ' You can recover your local edits or discard the draft to keep the current server version.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onRecoverDraft}
                className="admin-btn-primary px-3 py-1.5 text-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Recover Local Draft</span>
              </button>
              <button
                type="button"
                onClick={onDiscardDraft}
                className="admin-btn-secondary px-3 py-1.5 text-xs"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Discard Draft</span>
              </button>
            </div>
          </div>
        ) : null}

        {/* Active Stale Base SHA Warning (after recovering a stale draft) */}
        {!state.recoveryDraft && saveBlockedByStaleBase ? (
          <div
            role="alert"
            className="flex flex-col gap-3 rounded-lg border border-[rgba(226,109,117,0.4)] bg-[var(--admin-danger-soft)] px-3.5 py-3 text-xs text-[var(--admin-danger)] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="space-y-1">
              <p className="font-medium">
                Server changes detected — ordinary Save is blocked
              </p>
              <p className="text-[var(--admin-text-muted)]">
                This recovered draft was based on SHA{' '}
                <span className="admin-mono">{state.draftBaseSha || 'unknown'}</span>, while GitHub
                is now at <span className="admin-mono">{post.sha}</span>. Copy any edits you need or
                reload the latest server version before saving.
              </p>
            </div>
            <button
              type="button"
              onClick={onReload}
              className="admin-btn-secondary px-3 py-1.5 text-xs shrink-0"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Reload Server Version</span>
            </button>
          </div>
        ) : null}

        {/* Local Autosave Storage Warning */}
        {state.autosaveError ? (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-[rgba(226,109,117,0.35)] bg-[var(--admin-danger-soft)] px-3 py-2 text-xs text-[var(--admin-danger)]"
          >
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{state.autosaveError}</span>
          </div>
        ) : null}

        {/* Notices / Deployment Feedback */}
        {state.notice ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-col gap-2 rounded-lg border border-[rgba(111,196,138,0.3)] bg-[var(--admin-success-soft)] px-3 py-2.5 text-xs text-[var(--admin-success)] sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{state.notice}</span>
              </div>
              {state.deploymentPending || safeCommitUrl ? (
                <div className="flex flex-wrap items-center gap-3 pl-6 text-[11px] text-[var(--admin-text-muted)]">
                  {state.deploymentPending ? (
                    <span>Cloudflare deployment is pending — live site updates after build completes.</span>
                  ) : null}
                  {safeCommitUrl ? (
                    <a
                      href={safeCommitUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[var(--admin-gold)] underline underline-offset-2 hover:text-[var(--admin-gold-hover)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
                    >
                      <span>View commit on GitHub</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onDismissNotice}
              className="self-start rounded px-1 underline hover:opacity-80 focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] sm:self-center"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {/* Publish Validation Error Summary */}
        {validationErrors.length > 0 ? (
          <div
            role="alert"
            aria-label="Publish validation errors"
            className="space-y-2 rounded-lg border border-[rgba(226,109,117,0.4)] bg-[var(--admin-danger-soft)] px-3.5 py-3 text-xs text-[var(--admin-danger)]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Fix the following issues before publishing:</span>
              </div>
              <button
                type="button"
                onClick={onDismissError}
                className="rounded px-1 underline hover:opacity-80 focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
              >
                Dismiss
              </button>
            </div>
            <ul className="list-disc space-y-1 pl-6 text-[var(--admin-text)]">
              {validationErrors.map((err, idx) => (
                <li key={`${err.field || 'field'}-${err.code || idx}-${idx}`}>
                  <strong className="admin-mono text-[var(--admin-danger)]">
                    {err.field || 'post'}
                  </strong>
                  : {err.message}
                </li>
              ))}
            </ul>
          </div>
        ) : state.error ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-[rgba(226,109,117,0.35)] bg-[var(--admin-danger-soft)] px-3 py-2 text-xs text-[var(--admin-danger)]"
          >
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{state.error}</span>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="rounded px-1 underline hover:opacity-80 focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
            >
              Dismiss
            </button>
          </div>
        ) : null}

        {diagnostics.length > 0 ? (
          <div
            role="status"
            className="rounded-lg border border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] px-3 py-2 text-xs text-[var(--admin-gold)]"
          >
            {diagnostics[0].message || 'Unbalanced MDX syntax detected. Structural block edits are locked; fix in Source MDX mode.'}
          </div>
        ) : null}
      </div>

      {/* Mobile Editor / Preview Switch */}
      <div
        role="tablist"
        aria-label="Mobile editor view"
        className="flex rounded-lg border border-[var(--admin-border)] bg-[var(--admin-surface)] p-1 lg:hidden"
      >
        <button
          type="button"
          role="tab"
          aria-selected={state.mobileView === 'editor'}
          onClick={() => onSetMobileView('editor')}
          className={`flex-1 rounded-md px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] ${
            state.mobileView === 'editor'
              ? 'bg-[var(--admin-gold-soft)] text-[var(--admin-gold)]'
              : 'text-[var(--admin-text-muted)]'
          }`}
        >
          Editor
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={state.mobileView === 'preview'}
          onClick={() => onSetMobileView('preview')}
          className={`flex-1 rounded-md px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] ${
            state.mobileView === 'preview'
              ? 'bg-[var(--admin-gold-soft)] text-[var(--admin-gold)]'
              : 'text-[var(--admin-text-muted)]'
          }`}
        >
          Preview
        </button>
      </div>

      {/* Split View: Left Editor / Right Live Preview */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 lg:items-start">
        {/* Editor Pane */}
        <section
          aria-label="MDX Editor"
          className={`admin-surface p-4 sm:p-5 space-y-4 ${
            state.mobileView === 'preview' ? 'hidden lg:block' : 'block'
          }`}
        >
          {state.mode === 'blocks' ? (
            <>
              {/* Add Block Toolbar */}
              <div className="space-y-2 border-b border-[var(--admin-border)] pb-3">
                <p className="text-xs font-medium text-[var(--admin-text-muted)]">Add block</p>
                <div className="flex flex-wrap gap-1.5">
                  {BLOCK_INSERT_TYPES.map((item) => {
                    const Icon = BLOCK_ICONS[item.type] || Plus
                    const isImage = item.type === 'image'
                    return (
                      <button
                        key={item.type}
                        type="button"
                        disabled={hasUnsafeStructure}
                        onClick={() =>
                          isImage
                            ? onOpenMediaPicker({ insertIndex: blocks.length })
                            : onAddBlock(item.type)
                        }
                        className="admin-btn-secondary px-2.5 py-1.5 text-xs"
                      >
                        <Icon className="h-3.5 w-3.5 text-[var(--admin-gold)]" aria-hidden="true" />
                        <span>{item.label}</span>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Block List */}
              {blocks.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[var(--admin-border-strong)] p-6 text-center text-xs text-[var(--admin-text-muted)]">
                  This post body is currently empty. Add a block above to start writing.
                </div>
              ) : (
                <ul className="space-y-3" aria-label="Document blocks">
                  {blocks.map((block, index) => {
                    const isSelected = state.selectedBlockId === block.id
                    const isOpaque = Boolean(block.opaque)
                    const label = BLOCK_TYPE_LABELS[block.type] || BLOCK_TYPE_LABELS.unknown
                    const Icon = BLOCK_ICONS[block.type] || Lock

                    return (
                      <li
                        key={block.id}
                        className={`rounded-lg border p-3.5 transition-colors ${
                          isOpaque
                            ? 'border-[var(--admin-gold-border)] bg-[var(--admin-bg)]'
                            : isSelected
                              ? 'border-[var(--admin-gold-border)] bg-[var(--admin-surface-elevated)]'
                              : 'border-[var(--admin-border)] bg-[var(--admin-surface-elevated)]/60 hover:border-[var(--admin-border-strong)]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectBlock(block.id)}
                            aria-expanded={isSelected}
                            className="flex min-w-0 items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
                          >
                            <Icon
                              className={`h-3.5 w-3.5 shrink-0 ${
                                isOpaque ? 'text-[var(--admin-gold)]' : 'text-[var(--admin-text-muted)]'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="text-xs font-medium text-[var(--admin-text)]">
                              {label}
                            </span>
                            {isOpaque ? (
                              <span className="rounded bg-[var(--admin-gold-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--admin-gold)]">
                                Protected
                              </span>
                            ) : null}
                          </button>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => onMoveBlock(index, index - 1)}
                              disabled={index === 0 || hasUnsafeStructure}
                              aria-label={`Move ${label} block up`}
                              className="rounded p-1.5 text-[var(--admin-text-muted)] hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
                            >
                              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onMoveBlock(index, index + 1)}
                              disabled={index === blocks.length - 1 || hasUnsafeStructure}
                              aria-label={`Move ${label} block down`}
                              className="rounded p-1.5 text-[var(--admin-text-muted)] hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
                            >
                              <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteBlock(block.id)}
                              disabled={isOpaque || hasUnsafeStructure}
                              aria-label={
                                isOpaque
                                  ? `Protected ${label} block cannot be deleted in Block mode`
                                  : `Delete ${label} block`
                              }
                              title={
                                isOpaque
                                  ? 'Protected opaque block cannot be deleted in Block mode'
                                  : 'Delete block'
                              }
                              className="rounded p-1.5 text-[var(--admin-text-muted)] hover:bg-[var(--admin-danger-soft)] hover:text-[var(--admin-danger)] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-[var(--admin-danger)]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>

                        {isSelected ? (
                          <div className="mt-3 border-t border-[var(--admin-border)] pt-3">
                            {isOpaque ? (
                              <div className="space-y-2 text-xs text-[var(--admin-text-muted)]">
                                <p>
                                  This <strong className="text-[var(--admin-gold)]">{label}</strong>{' '}
                                  block is protected in Block mode to preserve exact MDX syntax.
                                  Switch to <strong>Source MDX</strong> mode to inspect or edit it.
                                </p>
                                <pre className="admin-mono max-h-40 overflow-auto rounded bg-[var(--admin-surface)] p-2.5 text-[11px] text-[var(--admin-text-muted)]">
                                  {block.raw}
                                </pre>
                              </div>
                            ) : (
                              <StructuredBlockFields
                                block={block}
                                onUpdateBlock={onUpdateBlock}
                                onOpenMediaPicker={onOpenMediaPicker}
                              />
                            )}
                          </div>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              )}
            </>
          ) : (
            <div className="space-y-2">
              <label
                htmlFor={sourceTextareaId}
                className="block text-xs font-medium text-[var(--admin-text-muted)]"
              >
                Raw MDX Body (frontmatter is preserved automatically)
              </label>
              <textarea
                id={sourceTextareaId}
                rows={22}
                value={state.sourceText}
                onChange={(e) => onUpdateSourceText(e.target.value)}
                spellCheck={false}
                className="admin-input admin-mono min-h-[420px] text-xs leading-relaxed"
              />
            </div>
          )}
        </section>

        {/* Live Preview Pane */}
        <section
          aria-label="Safe Live Preview"
          className={`admin-surface p-4 sm:p-5 space-y-3 ${
            state.mobileView === 'editor' ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="flex items-center justify-between border-b border-[var(--admin-border)] pb-2.5">
            <div className="flex items-center gap-2">
              <Eye className="h-4 w-4 text-[var(--admin-gold)]" aria-hidden="true" />
              <h3 className="text-xs font-semibold tracking-wide text-[var(--admin-text)] uppercase">
                Live Preview
              </h3>
            </div>
            <span className="text-[11px] text-[var(--admin-text-subtle)]">
              Safe non-executable render
            </span>
          </div>

          <div className="min-h-[320px]">
            {renderEditorPreview(state.mode === 'source' ? state.sourceText : state.doc)}
          </div>
        </section>
      </div>

      <MediaPickerModal
        isOpen={state.pickerOpen}
        title="Insert Image from Media Library"
        onClose={onCloseMediaPicker}
        onSelect={onSelectMediaItem}
        api={api}
        onSessionExpired={onSessionExpired}
      />

      <LifecycleConfirmDialog
        action={confirmAction}
        post={post}
        isDirty={state.isDirty}
        isSubmitting={Boolean(state.isSaving && (state.pendingAction === 'publish' || state.pendingAction === 'unpublish'))}
        onConfirm={onConfirmLifecycle}
        onCancel={onCancelLifecycle}
        cancelButtonRef={confirmCancelRef}
        dialogRef={confirmDialogRef}
      />
    </div>
  )
}

export default function PostEditorView({
  postId,
  api = adminApi,
  onBack,
  onSaved,
  onSessionExpired,
  storage,
}) {
  const [state, dispatch] = useReducer(editorReducer, undefined, () => createInitialEditorState(null))
  const [confirmAction, setConfirmAction] = useState(null)
  const mountedRef = useRef(true)
  const requestIdRef = useRef(0)
  const saveRequestIdRef = useRef(0)
  const saveLockRef = useRef(false)
  const activePostIdRef = useRef(postId)
  const stateRef = useRef(state)
  stateRef.current = state

  const confirmCancelRef = useRef(null)
  const confirmDialogRef = useRef(null)
  const lastLifecycleTriggerRef = useRef(null)
  const lifecycleButtonRef = useRef(null)
  const backButtonRef = useRef(null)
  const confirmSessionIdRef = useRef(0)
  const pendingFocusRestoreRef = useRef(false)

  const autosaveRef = useRef(null)
  if (!autosaveRef.current) {
    autosaveRef.current = createDebouncedAutosave({
      delayMs: DEFAULT_AUTOSAVE_DELAY_MS,
      storage,
      onSaving: (snapshot) => {
        if (!mountedRef.current || snapshot.postId !== activePostIdRef.current) return
        dispatch({ type: 'AUTOSAVE_SAVING' })
      },
      onSaved: (draft) => {
        if (!mountedRef.current || draft.postId !== activePostIdRef.current) return
        dispatch({ type: 'AUTOSAVE_SAVED', savedAt: draft.savedAt })
      },
      onError: (result) => {
        if (!mountedRef.current) return
        dispatch({ type: 'AUTOSAVE_ERROR', error: result.error })
      },
    })
  }

  const executeLoad = useCallback(async () => {
    const reqId = ++requestIdRef.current
    const result = await loadPostForEditor(api, dispatch, postId, {
      onSessionExpired,
      storage,
      isStale: () => !mountedRef.current || reqId !== requestIdRef.current,
    })
    if (result?.ok && result.post && mountedRef.current && reqId === requestIdRef.current) {
      autosaveRef.current?.markBaseline(result.post.id, {
        postId: result.post.id,
        baseSha: result.post.sha || '',
        mode: 'blocks',
        selectedBlockId: null,
        frontmatter: result.post.frontmatter || {},
        body: typeof result.post.body === 'string' ? result.post.body : '',
      })
    }
    return result
  }, [api, postId, onSessionExpired, storage])

  useEffect(() => {
    const previousPostId = activePostIdRef.current
    if (previousPostId && previousPostId !== postId) {
      autosaveRef.current?.flush(previousPostId)
      autosaveRef.current?.cancel(previousPostId)
      saveRequestIdRef.current += 1
      confirmSessionIdRef.current += 1
      pendingFocusRestoreRef.current = false
      saveLockRef.current = false
      setConfirmAction(null)
    }
    activePostIdRef.current = postId
    mountedRef.current = true
    executeLoad()

    const detachLifecycle = attachAutosaveLifecycleListeners({
      autosave: autosaveRef.current,
      getActivePostId: () => activePostIdRef.current,
    })

    return () => {
      detachLifecycle()
      autosaveRef.current?.flush(postId)
      autosaveRef.current?.cancel()
      mountedRef.current = false
      requestIdRef.current += 1
      saveRequestIdRef.current += 1
      confirmSessionIdRef.current += 1
      pendingFocusRestoreRef.current = false
      saveLockRef.current = false
    }
  }, [executeLoad, postId])

  useEffect(() => {
    if (confirmAction) {
      confirmCancelRef.current?.focus()
      return
    }
    if (!pendingFocusRestoreRef.current) return
    pendingFocusRestoreRef.current = false
    restoreLifecycleFocus({
      triggerEl: lastLifecycleTriggerRef.current,
      lifecycleButtonEl: lifecycleButtonRef.current,
      fallbackEl: backButtonRef.current,
    })
  }, [confirmAction])

  useEffect(() => {
    if (!confirmAction) return

    const onKeyDown = (event) => {
      if (
        event.key === 'Escape' &&
        canDismissLifecycleConfirm({
          saveLocked: saveLockRef.current,
          isSaving: stateRef.current?.isSaving,
        })
      ) {
        confirmSessionIdRef.current += 1
        pendingFocusRestoreRef.current = true
        setConfirmAction(null)
        return
      }
      if (event.key === 'Tab') {
        handleDialogTabKey(confirmDialogRef.current, event)
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [confirmAction])

  useEffect(() => {
    if (
      state.status !== 'ready' ||
      !state.isDirty ||
      state.recoveryDraft ||
      !state.post?.id ||
      state.post.id !== postId
    ) {
      return
    }

    const snapshot = getEditorDraftSnapshot(state)
    if (snapshot) {
      autosaveRef.current?.schedule(snapshot)
    }
  }, [
    postId,
    state.status,
    state.isDirty,
    state.recoveryDraft,
    state.post?.id,
    state.draftBaseSha,
    state.editRevision,
    state.mode,
    state.selectedBlockId,
  ])

  const executeSaveOrLifecycle = useCallback(
    async (action = null) => {
      const currentState = stateRef.current
      const savingPostId = currentState?.post?.id
      if (
        saveLockRef.current ||
        !savingPostId ||
        isEditorSaveBlockedByStaleBase(currentState) ||
        (!action && !currentState.isDirty)
      ) {
        return { ok: false, skipped: true }
      }
      const saveReqId = ++saveRequestIdRef.current
      saveLockRef.current = true
      const isSaveStale = () =>
        !mountedRef.current ||
        activePostIdRef.current !== savingPostId ||
        saveRequestIdRef.current !== saveReqId

      try {
        const result = await saveEditorPost(api, dispatch, currentState, {
          action,
          onSessionExpired,
          storage,
          getLatestState: () => stateRef.current,
          isCancelled: isSaveStale,
        })
        if (isSaveStale()) return result
        if (result.ok) {
          if (!result.hasNewerEdits) {
            autosaveRef.current?.cancel(savingPostId)
            const latestSnapshot = getEditorDraftSnapshot(stateRef.current)
            if (latestSnapshot && latestSnapshot.postId === savingPostId) {
              autosaveRef.current?.markBaseline(latestSnapshot.postId, {
                ...latestSnapshot,
                baseSha: result.post?.sha || latestSnapshot.baseSha,
              })
            }
          }
          if (onSaved) {
            onSaved(result.post)
          }
        }
        return result
      } finally {
        if (saveRequestIdRef.current === saveReqId) {
          saveLockRef.current = false
        }
      }
    },
    [api, onSessionExpired, onSaved, storage],
  )

  const handleSave = useCallback(() => executeSaveOrLifecycle(null), [executeSaveOrLifecycle])

  const handleRequestPublish = useCallback((triggerEl) => {
    if (saveLockRef.current || stateRef.current?.isSaving) return
    confirmSessionIdRef.current += 1
    pendingFocusRestoreRef.current = false
    lastLifecycleTriggerRef.current = triggerEl || null
    setConfirmAction('publish')
  }, [])

  const handleRequestUnpublish = useCallback((triggerEl) => {
    if (saveLockRef.current || stateRef.current?.isSaving) return
    confirmSessionIdRef.current += 1
    pendingFocusRestoreRef.current = false
    lastLifecycleTriggerRef.current = triggerEl || null
    setConfirmAction('unpublish')
  }, [])

  const handleCancelLifecycle = useCallback(() => {
    if (
      !canDismissLifecycleConfirm({
        saveLocked: saveLockRef.current,
        isSaving: stateRef.current?.isSaving,
      })
    ) {
      return
    }
    confirmSessionIdRef.current += 1
    pendingFocusRestoreRef.current = true
    setConfirmAction(null)
  }, [])

  const handleConfirmLifecycle = useCallback(async () => {
    const actionToRun = confirmAction
    if (!actionToRun || saveLockRef.current) return
    const confirmingPostId = activePostIdRef.current
    const confirmId = confirmSessionIdRef.current
    const result = await executeSaveOrLifecycle(actionToRun)
    if (
      shouldCloseLifecycleConfirm({
        mounted: mountedRef.current,
        activePostId: activePostIdRef.current,
        confirmingPostId,
        currentConfirmId: confirmSessionIdRef.current,
        confirmId,
        cancelled: Boolean(result?.cancelled),
      })
    ) {
      pendingFocusRestoreRef.current = true
      setConfirmAction(null)
    }
  }, [confirmAction, executeSaveOrLifecycle])

  const handleRecoverDraft = useCallback(() => {
    const baseline = getRecoveredDraftBaseline(stateRef.current)
    if (baseline && baseline.postId) {
      autosaveRef.current?.markBaseline(baseline.postId, baseline)
    }
    dispatch({ type: 'RECOVER_DRAFT' })
  }, [])

  const handleDiscardDraft = useCallback(() => {
    const targetId = stateRef.current?.post?.id || postId
    autosaveRef.current?.cancel(targetId)
    discardEditorDraft(targetId, dispatch, storage !== undefined ? { storage } : {})
  }, [postId, storage])

  return (
    <PostEditorContent
      state={state}
      api={api}
      onSessionExpired={onSessionExpired}
      onBack={onBack}
      onReload={executeLoad}
      onSave={handleSave}
      onRequestPublish={handleRequestPublish}
      onRequestUnpublish={handleRequestUnpublish}
      confirmAction={confirmAction}
      onConfirmLifecycle={handleConfirmLifecycle}
      onCancelLifecycle={handleCancelLifecycle}
      confirmCancelRef={confirmCancelRef}
      confirmDialogRef={confirmDialogRef}
      lifecycleButtonRef={lifecycleButtonRef}
      backButtonRef={backButtonRef}
      onSetMode={(mode) => dispatch({ type: 'SET_MODE', mode })}
      onSetMobileView={(view) => dispatch({ type: 'SET_MOBILE_VIEW', view })}
      onSelectBlock={(blockId) => dispatch({ type: 'SELECT_BLOCK', blockId })}
      onAddBlock={(blockType) => dispatch({ type: 'ADD_BLOCK', blockType })}
      onUpdateBlock={(blockId, changes) => dispatch({ type: 'UPDATE_BLOCK', blockId, changes })}
      onMoveBlock={(fromIndex, toIndex) => dispatch({ type: 'MOVE_BLOCK', fromIndex, toIndex })}
      onDeleteBlock={(blockId) => dispatch({ type: 'DELETE_BLOCK', blockId })}
      onUpdateSourceText={(text) => dispatch({ type: 'UPDATE_SOURCE_TEXT', text })}
      onOpenMediaPicker={(opts = {}) => dispatch({ type: 'OPEN_MEDIA_PICKER', ...opts })}
      onCloseMediaPicker={() => dispatch({ type: 'CLOSE_MEDIA_PICKER' })}
      onSelectMediaItem={(media) => dispatch({ type: 'INSERT_MEDIA_IMAGE', media })}
      onRecoverDraft={handleRecoverDraft}
      onDiscardDraft={handleDiscardDraft}
      onDismissError={() => dispatch({ type: 'CLEAR_ERROR' })}
      onDismissNotice={() => dispatch({ type: 'CLEAR_NOTICE' })}
    />
  )
}
