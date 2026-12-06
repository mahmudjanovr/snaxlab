import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  FileImage,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { adminApi } from '../../lib/admin/api-client.js'
import {
  confirmDeleteMedia,
  createInitialMediaState,
  formatBytes,
  loadMediaList,
  mediaReducer,
  uploadMediaFile,
} from '../../lib/admin/media-state.js'
import { handleDialogTabKey } from './PostsView.jsx'

function formatDateLabel(isoString) {
  if (!isoString) return ''
  return String(isoString).slice(0, 10)
}

function MediaLoadingSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading media library"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
    >
      <span className="sr-only">Loading media library…</span>
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="admin-media-card p-3 space-y-3">
          <div className="admin-skeleton h-40 w-full" />
          <div className="admin-skeleton h-4 w-3/4" />
          <div className="admin-skeleton h-3 w-1/2" />
        </div>
      ))}
    </div>
  )
}

function DeleteMediaDialog({
  target,
  isDeleting,
  onConfirm,
  onCancel,
  cancelButtonRef,
  dialogRef,
}) {
  const titleId = useId()
  const descId = useId()

  if (!target) return null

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
        onClick={isDeleting ? undefined : onCancel}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        className="admin-surface-elevated relative z-10 w-full max-w-md p-6 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="rounded-lg border border-[rgba(226,109,117,0.32)] bg-[var(--admin-danger-soft)] p-2 text-[var(--admin-danger)]">
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h3 id={titleId} className="text-base font-semibold text-[var(--admin-text)]">
                Delete Media
              </h3>
              <p className="mt-1 truncate text-xs text-[var(--admin-text-muted)] admin-mono max-w-[16rem]">
                {target.originalName || target.key}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onCancel}
            disabled={isDeleting}
            aria-label="Close delete confirmation"
            className="rounded-md p-1 text-[var(--admin-text-muted)] hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p id={descId} className="mt-4 text-sm leading-relaxed text-[var(--admin-text-muted)]">
          This permanently removes <span className="admin-mono text-[var(--admin-text)]">{target.key}</span>{' '}
          from Cloudflare R2. Deletion is blocked if the file is still referenced by any blog or
          bookshelf entry.
        </p>

        <div className="mt-6 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={onCancel}
            disabled={isDeleting}
            className="admin-btn-secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={isDeleting}
            className="admin-btn-danger px-4 py-2 text-sm"
          >
            {isDeleting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Deleting…</span>
              </>
            ) : (
              <>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
                <span>Confirm Delete</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

export function MediaContent({
  state,
  searchInput,
  altInput,
  captionInput,
  copiedKey,
  isDragging,
  onSearchInputChange,
  onSearchSubmit,
  onClearSearch,
  onAltInputChange,
  onCaptionInputChange,
  onFileSelected,
  onDragOver,
  onDragLeave,
  onDrop,
  onCancelUpload,
  onRefresh,
  onLoadMore,
  onCopyUrl,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
  onDismissNotice,
  onDismissConflict,
  onDismissError,
  fileInputRef,
  cancelDeleteRef,
  dialogRef,
}) {
  const {
    status,
    q,
    items,
    cursor,
    truncated,
    isLoadingMore,
    isRefreshing,
    upload,
    deleteTarget,
    isDeleting,
    inUseConflict,
    notice,
    error,
  } = state

  const searchId = useId()
  const altId = useId()
  const captionId = useId()
  const fileId = useId()

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-medium text-[var(--admin-text)]">Media Library</h2>
          <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">
            {items.length} {items.length === 1 ? 'item' : 'items'} loaded from Cloudflare R2
            {truncated ? ' (more available)' : ''}.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing}
          className="admin-btn-secondary self-start sm:self-auto"
        >
          <RefreshCw
            className={`h-4 w-4 text-[var(--admin-text-muted)] ${isRefreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </div>

      {/* Banners */}
      {notice ? (
        <div
          role="status"
          aria-live="polite"
          className="admin-surface flex items-center justify-between gap-4 border-[rgba(111,196,138,0.35)] bg-[var(--admin-success-soft)] px-4 py-3 text-sm"
        >
          <div className="flex items-center gap-2.5">
            <CheckCircle2
              className="h-4 w-4 shrink-0 text-[var(--admin-success)]"
              aria-hidden="true"
            />
            <p className="text-[var(--admin-text)]">{notice}</p>
          </div>
          <button
            type="button"
            onClick={onDismissNotice}
            aria-label="Dismiss notification"
            className="rounded p-1 text-[var(--admin-text-muted)] hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {inUseConflict ? (
        <div
          role="alert"
          aria-live="assertive"
          className="admin-surface flex items-start justify-between gap-4 border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] px-4 py-3.5 text-sm"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--admin-gold)]"
              aria-hidden="true"
            />
            <div>
              <p className="font-medium text-[var(--admin-text)]">
                Cannot delete referenced media
              </p>
              <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">
                {inUseConflict.message}
              </p>
              {inUseConflict.references.length > 0 ? (
                <ul className="mt-2 list-disc pl-4 text-xs text-[var(--admin-text-muted)] admin-mono space-y-0.5">
                  {inUseConflict.references.map((refPath) => (
                    <li key={refPath}>{refPath}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissConflict}
            aria-label="Dismiss conflict notice"
            className="rounded p-1 text-[var(--admin-text-muted)] hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          aria-live="assertive"
          className="admin-surface flex items-center justify-between gap-4 border-[rgba(226,109,117,0.35)] bg-[var(--admin-danger-soft)] px-4 py-3 text-sm"
        >
          <div className="flex items-center gap-2.5">
            <AlertCircle
              className="h-4 w-4 shrink-0 text-[var(--admin-danger)]"
              aria-hidden="true"
            />
            <p className="text-[var(--admin-danger)]">{error}</p>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss error"
            className="rounded p-1 text-[var(--admin-text-muted)] hover:text-[var(--admin-text)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {/* Upload Area */}
      <section aria-label="Upload media" className="admin-surface p-5 space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor={altId}
              className="mb-1.5 block text-xs font-medium text-[var(--admin-text-muted)]"
            >
              Default Alt Text (optional)
            </label>
            <input
              id={altId}
              type="text"
              value={altInput}
              onChange={(e) => onAltInputChange(e.target.value)}
              disabled={upload.isUploading}
              placeholder="Describe the image for accessibility"
              className="admin-input"
            />
          </div>
          <div>
            <label
              htmlFor={captionId}
              className="mb-1.5 block text-xs font-medium text-[var(--admin-text-muted)]"
            >
              Caption (optional)
            </label>
            <input
              id={captionId}
              type="text"
              value={captionInput}
              onChange={(e) => onCaptionInputChange(e.target.value)}
              disabled={upload.isUploading}
              placeholder="Optional caption metadata"
              className="admin-input"
            />
          </div>
        </div>

        <div
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          className={`admin-dropzone flex flex-col items-center justify-center gap-3 px-4 py-6 text-center ${
            isDragging ? 'admin-dropzone-active' : ''
          }`}
        >
          <Upload className="h-6 w-6 text-[var(--admin-gold)]" aria-hidden="true" />
          <div>
            <p className="text-sm font-medium text-[var(--admin-text)]">
              Drag and drop an image here, or choose a file
            </p>
            <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">
              JPEG, PNG, WebP, GIF, or AVIF — up to 10 MiB.
            </p>
          </div>

          <input
            ref={fileInputRef}
            id={fileId}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
            onChange={onFileSelected}
            disabled={upload.isUploading}
            className="sr-only"
          />
          <label
            htmlFor={fileId}
            className={`admin-btn-primary cursor-pointer ${
              upload.isUploading ? 'pointer-events-none opacity-50' : ''
            }`}
          >
            <span>{upload.isUploading ? 'Uploading…' : 'Choose Image'}</span>
          </label>
        </div>

        {upload.isUploading ? (
          <div className="rounded-lg border border-[var(--admin-border)] bg-[var(--admin-surface-elevated)] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="truncate font-medium text-[var(--admin-text)]">
                Uploading {upload.fileName}…
              </span>
              <div className="flex items-center gap-3 shrink-0">
                <span className="admin-mono text-[var(--admin-gold)]">
                  {upload.percent !== null ? `${upload.percent}%` : formatBytes(upload.loaded)}
                </span>
                <button
                  type="button"
                  onClick={onCancelUpload}
                  className="admin-btn-secondary px-2.5 py-1 text-xs"
                >
                  Cancel Upload
                </button>
              </div>
            </div>
            <div
              role="progressbar"
              aria-label="Upload progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={upload.percent ?? 0}
              className="admin-progress-track"
            >
              <div
                className="admin-progress-fill-gold"
                style={{ width: `${upload.percent ?? 15}%` }}
              />
            </div>
          </div>
        ) : null}

        {upload.error ? (
          <div
            role="alert"
            className="rounded-lg border border-[rgba(226,109,117,0.32)] bg-[var(--admin-danger-soft)] px-3.5 py-2.5 text-xs text-[var(--admin-danger)]"
          >
            {upload.error}
          </div>
        ) : null}
      </section>

      {/* Search */}
      <div className="admin-surface p-4">
        <form onSubmit={onSearchSubmit} className="flex flex-wrap items-center gap-2">
          <label htmlFor={searchId} className="sr-only">
            Search media
          </label>
          <div className="relative flex-1 min-w-[12rem]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--admin-text-subtle)]"
              aria-hidden="true"
            />
            <input
              id={searchId}
              type="search"
              value={searchInput}
              onChange={(e) => onSearchInputChange(e.target.value)}
              placeholder="Search filename, alt text, caption, or key…"
              className="admin-input pl-9"
            />
          </div>
          <button type="submit" className="admin-btn-secondary">
            Search
          </button>
          {q || searchInput ? (
            <button type="button" onClick={onClearSearch} className="admin-btn-secondary">
              Clear
            </button>
          ) : null}
        </form>
      </div>

      {/* Content */}
      {status === 'loading' ? <MediaLoadingSkeleton /> : null}

      {status === 'empty' ? (
        <section className="admin-surface p-8 text-center">
          <ImageIcon
            className="mx-auto h-8 w-8 text-[var(--admin-text-subtle)]"
            aria-hidden="true"
          />
          <h3 className="mt-3 text-base font-medium text-[var(--admin-text)]">
            {q ? 'No matching media' : 'No media uploaded yet'}
          </h3>
          <p className="mt-1 text-sm text-[var(--admin-text-muted)]">
            {q
              ? 'Try another search query or clear the filter.'
              : 'Upload your first image above to store it in Cloudflare R2.'}
          </p>
        </section>
      ) : null}

      {status === 'success' ? (
        <>
          <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {items.map((item) => {
              const isCopied = copiedKey === item.key
              return (
                <li key={item.key} className="admin-media-card flex flex-col justify-between">
                  <div>
                    <div className="aspect-[16/10] w-full bg-[var(--admin-bg)] border-b border-[var(--admin-border)] flex items-center justify-center overflow-hidden">
                      {item.isImage && item.url ? (
                        <img
                          src={item.url}
                          alt={item.alt || item.originalName || item.key}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1.5 px-3 text-center text-[var(--admin-text-subtle)]">
                          <FileImage className="h-7 w-7" aria-hidden="true" />
                          <span className="admin-mono text-[11px]">
                            {item.mimeType || 'Unsupported preview'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="p-3.5 space-y-1.5">
                      <p
                        className="truncate text-sm font-medium text-[var(--admin-text)]"
                        title={item.originalName || item.key}
                      >
                        {item.originalName || item.key}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--admin-text-muted)] admin-mono">
                        <span>{formatBytes(item.size)}</span>
                        {item.mimeType ? <span>{item.mimeType}</span> : null}
                        {item.uploadedAt ? <span>{formatDateLabel(item.uploadedAt)}</span> : null}
                      </div>
                      {item.alt ? (
                        <p className="truncate text-xs text-[var(--admin-text-subtle)]">
                          Alt: {item.alt}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-[var(--admin-border)] px-3.5 py-2.5">
                    <button
                      type="button"
                      onClick={() => onCopyUrl(item)}
                      className="admin-btn-secondary px-2.5 py-1.5 text-xs"
                    >
                      {isCopied ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-[var(--admin-success)]" aria-hidden="true" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Copy URL</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => onRequestDelete(item, e.currentTarget)}
                      aria-label={`Delete ${item.originalName || item.key}`}
                      className="admin-btn-danger px-2.5 py-1.5 text-xs"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>

          {truncated && cursor ? (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={isLoadingMore}
                className="admin-btn-secondary"
              >
                {isLoadingMore ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Loading more…</span>
                  </>
                ) : (
                  <span>Load More</span>
                )}
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      <DeleteMediaDialog
        target={deleteTarget}
        isDeleting={isDeleting}
        onConfirm={onConfirmDelete}
        onCancel={onCancelDelete}
        cancelButtonRef={cancelDeleteRef}
        dialogRef={dialogRef}
      />
    </div>
  )
}

export default function MediaView({ api = adminApi, onSessionExpired }) {
  const [state, dispatch] = useReducer(mediaReducer, undefined, createInitialMediaState)
  const [searchInput, setSearchInput] = useState('')
  const [altInput, setAltInput] = useState('')
  const [captionInput, setCaptionInput] = useState('')
  const [copiedKey, setCopiedKey] = useState(null)
  const [isDragging, setIsDragging] = useState(false)

  const mountedRef = useRef(true)
  const requestIdRef = useRef(0)
  const qRef = useRef(state.q)
  qRef.current = state.q
  const uploadLockRef = useRef(false)
  const uploadAbortRef = useRef(null)
  const deleteLockRef = useRef(false)
  const loadMoreLockRef = useRef(false)
  const fileInputRef = useRef(null)
  const cancelDeleteRef = useRef(null)
  const dialogRef = useRef(null)
  const lastDeleteTriggerRef = useRef(null)
  const copyTimerRef = useRef(null)

  const executeLoad = useCallback(
    async ({ q = qRef.current, cursor = null, append = false } = {}) => {
      const reqId = ++requestIdRef.current
      return loadMediaList(
        api,
        dispatch,
        { q, cursor, append },
        {
          onSessionExpired,
          isStale: () => !mountedRef.current || reqId !== requestIdRef.current,
        },
      )
    },
    [api, onSessionExpired],
  )

  useEffect(() => {
    mountedRef.current = true
    executeLoad({ q: state.q, append: false })

    return () => {
      mountedRef.current = false
      requestIdRef.current += 1
      uploadAbortRef.current?.abort()
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
      uploadLockRef.current = false
      deleteLockRef.current = false
      loadMoreLockRef.current = false
    }
  }, [executeLoad, state.q])

  useEffect(() => {
    if (!state.deleteTarget) return
    cancelDeleteRef.current?.focus()
  }, [state.deleteTarget])

  useEffect(() => {
    if (!state.deleteTarget) return

    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !state.isDeleting) {
        dispatch({ type: 'CLOSE_DELETE_DIALOG' })
        lastDeleteTriggerRef.current?.focus()
        return
      }
      if (event.key === 'Tab') {
        handleDialogTabKey(dialogRef.current, event)
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [state.deleteTarget, state.isDeleting])

  const startUpload = useCallback(
    async (file) => {
      if (!file || uploadLockRef.current || state.upload.isUploading) return
      uploadLockRef.current = true
      const controller = new AbortController()
      uploadAbortRef.current = controller

      try {
        const res = await uploadMediaFile(
          api,
          dispatch,
          {
            file,
            alt: altInput,
            caption: captionInput,
            signal: controller.signal,
          },
          {
            onSessionExpired,
            isCancelled: () => !mountedRef.current,
          },
        )
        if (res.ok && mountedRef.current) {
          setAltInput('')
          setCaptionInput('')
        }
      } finally {
        uploadLockRef.current = false
        uploadAbortRef.current = null
        if (fileInputRef.current) {
          fileInputRef.current.value = ''
        }
      }
    },
    [api, altInput, captionInput, onSessionExpired, state.upload.isUploading],
  )

  const handleFileSelected = useCallback(
    (event) => {
      const file = event.target?.files?.[0]
      if (file) startUpload(file)
    },
    [startUpload],
  )

  const handleDrop = useCallback(
    (event) => {
      event.preventDefault()
      setIsDragging(false)
      const file = event.dataTransfer?.files?.[0]
      if (file) startUpload(file)
    },
    [startUpload],
  )

  const handleCancelUpload = useCallback(() => {
    uploadAbortRef.current?.abort()
  }, [])

  const handleSearchSubmit = useCallback(
    (event) => {
      event.preventDefault()
      dispatch({ type: 'SET_SEARCH_QUERY', q: searchInput })
    },
    [searchInput],
  )

  const handleClearSearch = useCallback(() => {
    setSearchInput('')
    dispatch({ type: 'SET_SEARCH_QUERY', q: '' })
  }, [])

  const handleRefresh = useCallback(() => {
    if (state.isRefreshing) return
    executeLoad({ q: qRef.current, append: false })
  }, [executeLoad, state.isRefreshing])

  const handleLoadMore = useCallback(async () => {
    if (!state.cursor || !state.truncated || loadMoreLockRef.current || state.isLoadingMore) return
    loadMoreLockRef.current = true
    try {
      await executeLoad({ q: qRef.current, cursor: state.cursor, append: true })
    } finally {
      loadMoreLockRef.current = false
    }
  }, [executeLoad, state.cursor, state.isLoadingMore, state.truncated])

  const handleCopyUrl = useCallback(async (item) => {
    if (!item?.url) return
    try {
      await navigator.clipboard?.writeText(item.url)
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current)
      }
      setCopiedKey(item.key)
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null
        if (mountedRef.current) setCopiedKey(null)
      }, 2000)
    } catch {
      dispatch({ type: 'SET_NOTICE', message: `Media URL: ${item.url}` })
    }
  }, [])

  const handleRequestDelete = useCallback((item, triggerEl) => {
    lastDeleteTriggerRef.current = triggerEl || null
    dispatch({ type: 'OPEN_DELETE_DIALOG', item })
  }, [])

  const handleCancelDelete = useCallback(() => {
    if (deleteLockRef.current || state.isDeleting) return
    dispatch({ type: 'CLOSE_DELETE_DIALOG' })
    lastDeleteTriggerRef.current?.focus()
  }, [state.isDeleting])

  const handleConfirmDelete = useCallback(async () => {
    const target = state.deleteTarget
    if (!target || deleteLockRef.current) return
    deleteLockRef.current = true
    try {
      await confirmDeleteMedia(
        api,
        dispatch,
        { item: target },
        {
          onSessionExpired,
          isCancelled: () => !mountedRef.current,
        },
      )
    } finally {
      deleteLockRef.current = false
    }
  }, [api, state.deleteTarget, onSessionExpired])

  return (
    <MediaContent
      state={state}
      searchInput={searchInput}
      altInput={altInput}
      captionInput={captionInput}
      copiedKey={copiedKey}
      isDragging={isDragging}
      onSearchInputChange={setSearchInput}
      onSearchSubmit={handleSearchSubmit}
      onClearSearch={handleClearSearch}
      onAltInputChange={setAltInput}
      onCaptionInputChange={setCaptionInput}
      onFileSelected={handleFileSelected}
      onDragOver={(e) => {
        e.preventDefault()
        setIsDragging(true)
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      onCancelUpload={handleCancelUpload}
      onRefresh={handleRefresh}
      onLoadMore={handleLoadMore}
      onCopyUrl={handleCopyUrl}
      onRequestDelete={handleRequestDelete}
      onConfirmDelete={handleConfirmDelete}
      onCancelDelete={handleCancelDelete}
      onDismissNotice={() => dispatch({ type: 'CLEAR_NOTICE' })}
      onDismissConflict={() => dispatch({ type: 'CLEAR_CONFLICT' })}
      onDismissError={() => dispatch({ type: 'CLEAR_ERROR' })}
      fileInputRef={fileInputRef}
      cancelDeleteRef={cancelDeleteRef}
      dialogRef={dialogRef}
    />
  )
}
