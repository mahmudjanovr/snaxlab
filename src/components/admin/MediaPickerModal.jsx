import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import {
  AlertCircle,
  FileImage,
  Image as ImageIcon,
  Loader2,
  Search,
  Upload,
  X,
} from 'lucide-react'
import { adminApi } from '../../lib/admin/api-client.js'
import {
  createInitialMediaState,
  formatBytes,
  loadMediaList,
  mediaReducer,
  uploadMediaFile,
} from '../../lib/admin/media-state.js'
import { handleDialogTabKey } from './PostsView.jsx'

export function MediaPickerContent({
  title = 'Select Media',
  state,
  searchInput,
  onSearchInputChange,
  onSearchSubmit,
  onClearSearch,
  onFileSelected,
  onCancelUpload,
  onLoadMore,
  onSelectItem,
  onClose,
  closeButtonRef,
  dialogRef,
}) {
  const titleId = useId()
  const searchId = useId()
  const fileId = useId()
  const { status, q, items, cursor, truncated, isLoadingMore, upload, error } = state

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-black/75 backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        className="admin-surface-elevated relative z-10 flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[var(--admin-border)] px-5 py-4">
          <h3 id={titleId} className="text-base font-semibold text-[var(--admin-text)]">
            {title}
          </h3>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close media picker"
            className="rounded-md p-1.5 text-[var(--admin-text-muted)] hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Quick Upload */}
          <div className="admin-dropzone flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <Upload className="h-5 w-5 shrink-0 text-[var(--admin-gold)]" aria-hidden="true" />
              <div>
                <p className="text-sm font-medium text-[var(--admin-text)]">
                  Upload new image
                </p>
                <p className="text-xs text-[var(--admin-text-muted)]">
                  Automatically selects the image once upload completes.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <input
                id={fileId}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif,image/avif"
                onChange={onFileSelected}
                disabled={upload.isUploading}
                className="sr-only"
              />
              <label
                htmlFor={fileId}
                className={`admin-btn-primary cursor-pointer px-3 py-1.5 text-xs ${
                  upload.isUploading ? 'pointer-events-none opacity-50' : ''
                }`}
              >
                <span>{upload.isUploading ? 'Uploading…' : 'Upload Image'}</span>
              </label>
            </div>
          </div>

          {upload.isUploading ? (
            <div className="rounded-lg border border-[var(--admin-border)] bg-[var(--admin-surface)] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate text-[var(--admin-text)]">
                  Uploading {upload.fileName}…
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="admin-mono text-[var(--admin-gold)]">
                    {upload.percent !== null ? `${upload.percent}%` : formatBytes(upload.loaded)}
                  </span>
                  <button
                    type="button"
                    onClick={onCancelUpload}
                    className="admin-btn-secondary px-2 py-1 text-xs"
                  >
                    Cancel Upload
                  </button>
                </div>
              </div>
              <div
                role="progressbar"
                aria-label="Picker upload progress"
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
              className="rounded-lg border border-[rgba(226,109,117,0.32)] bg-[var(--admin-danger-soft)] px-3 py-2 text-xs text-[var(--admin-danger)]"
            >
              {upload.error}
            </div>
          ) : null}

          {/* Search */}
          <form onSubmit={onSearchSubmit} className="flex items-center gap-2">
            <label htmlFor={searchId} className="sr-only">
              Search media
            </label>
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--admin-text-subtle)]"
                aria-hidden="true"
              />
              <input
                id={searchId}
                type="search"
                value={searchInput}
                onChange={(e) => onSearchInputChange(e.target.value)}
                placeholder="Search media…"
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

          {error ? (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-[rgba(226,109,117,0.32)] bg-[var(--admin-danger-soft)] px-3.5 py-2.5 text-xs text-[var(--admin-danger)]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          {status === 'loading' ? (
            <div role="status" className="flex items-center justify-center py-10 gap-2 text-sm text-[var(--admin-text-muted)]">
              <Loader2 className="h-4 w-4 animate-spin text-[var(--admin-gold)]" aria-hidden="true" />
              <span>Loading media…</span>
            </div>
          ) : null}

          {status === 'empty' ? (
            <div className="rounded-lg border border-[var(--admin-border)] bg-[var(--admin-surface)] p-8 text-center">
              <ImageIcon className="mx-auto h-7 w-7 text-[var(--admin-text-subtle)]" aria-hidden="true" />
              <p className="mt-2 text-sm text-[var(--admin-text-muted)]">
                {q ? 'No media matched your search.' : 'No media items available yet.'}
              </p>
            </div>
          ) : null}

          {status === 'success' ? (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {items.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    disabled={upload.isUploading}
                    onClick={() => onSelectItem(item)}
                    className="admin-media-card group text-left focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] disabled:opacity-50"
                  >
                    <div className="aspect-[16/10] w-full bg-[var(--admin-bg)] border-b border-[var(--admin-border)] flex items-center justify-center overflow-hidden">
                      {item.isImage && item.url ? (
                        <img
                          src={item.url}
                          alt={item.alt || item.originalName || item.key}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-[1.02]"
                        />
                      ) : (
                        <FileImage className="h-6 w-6 text-[var(--admin-text-subtle)]" aria-hidden="true" />
                      )}
                    </div>
                    <div className="p-2.5">
                      <p className="truncate text-xs font-medium text-[var(--admin-text)] group-hover:text-[var(--admin-gold)]">
                        {item.originalName || item.key}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--admin-text-muted)] admin-mono">
                        {formatBytes(item.size)}
                      </p>
                    </div>
                  </button>
                ))}
              </div>

              {truncated && cursor ? (
                <div className="flex justify-center pt-1">
                  <button
                    type="button"
                    onClick={onLoadMore}
                    disabled={isLoadingMore}
                    className="admin-btn-secondary text-xs"
                  >
                    {isLoadingMore ? 'Loading more…' : 'Load More'}
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default function MediaPickerModal({
  isOpen = false,
  onSelect,
  onClose,
  api = adminApi,
  onSessionExpired,
  returnFocusRef,
  title = 'Select Media',
}) {
  const [state, dispatch] = useReducer(mediaReducer, undefined, createInitialMediaState)
  const [searchInput, setSearchInput] = useState('')

  const mountedRef = useRef(true)
  const isOpenRef = useRef(isOpen)
  isOpenRef.current = isOpen
  const requestIdRef = useRef(0)
  const qRef = useRef(state.q)
  qRef.current = state.q
  const uploadLockRef = useRef(false)
  const uploadAbortRef = useRef(null)
  const loadMoreLockRef = useRef(false)
  const closeButtonRef = useRef(null)
  const dialogRef = useRef(null)
  const previousFocusRef = useRef(null)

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
    return () => {
      mountedRef.current = false
      requestIdRef.current += 1
      uploadAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!isOpen) return

    if (typeof document !== 'undefined') {
      previousFocusRef.current = returnFocusRef?.current || document.activeElement
    }

    return () => {
      uploadAbortRef.current?.abort()
      uploadLockRef.current = false
    }
  }, [isOpen, returnFocusRef])

  useEffect(() => {
    if (!isOpen) return
    executeLoad({ q: state.q, append: false })
  }, [isOpen, executeLoad, state.q])

  const handleClose = useCallback(() => {
    uploadAbortRef.current?.abort()
    uploadLockRef.current = false
    onClose?.()
    const target = returnFocusRef?.current || previousFocusRef.current
    if (target && typeof target.focus === 'function') {
      target.focus()
    }
  }, [onClose, returnFocusRef])

  useEffect(() => {
    if (!isOpen) return
    closeButtonRef.current?.focus()

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        handleClose()
        return
      }
      if (event.key === 'Tab') {
        handleDialogTabKey(dialogRef.current, event)
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isOpen, handleClose])

  const handleSelectItem = useCallback(
    (item) => {
      if (state.upload.isUploading) return
      onSelect?.(item)
      const target = returnFocusRef?.current || previousFocusRef.current
      if (target && typeof target.focus === 'function') {
        target.focus()
      }
    },
    [onSelect, returnFocusRef, state.upload.isUploading],
  )

  const handleFileSelected = useCallback(
    async (event) => {
      const input = event.target
      const file = input?.files?.[0]
      if (!file || uploadLockRef.current || state.upload.isUploading) return
      uploadLockRef.current = true
      const controller = new AbortController()
      uploadAbortRef.current = controller

      try {
        const res = await uploadMediaFile(
          api,
          dispatch,
          { file, signal: controller.signal },
          {
            onSessionExpired,
            isCancelled: () => !mountedRef.current || !isOpenRef.current,
          },
        )
        if (res.ok && mountedRef.current && isOpenRef.current) {
          onSelect?.(res.item)
          const target = returnFocusRef?.current || previousFocusRef.current
          if (target && typeof target.focus === 'function') {
            target.focus()
          }
        }
      } finally {
        uploadLockRef.current = false
        uploadAbortRef.current = null
        if (input) {
          input.value = ''
        }
      }
    },
    [api, onSelect, onSessionExpired, returnFocusRef, state.upload.isUploading],
  )

  const handleLoadMore = useCallback(async () => {
    if (!state.cursor || !state.truncated || loadMoreLockRef.current || state.isLoadingMore) return
    loadMoreLockRef.current = true
    try {
      await executeLoad({ q: qRef.current, cursor: state.cursor, append: true })
    } finally {
      loadMoreLockRef.current = false
    }
  }, [executeLoad, state.cursor, state.isLoadingMore, state.truncated])

  if (!isOpen) return null

  return (
    <MediaPickerContent
      title={title}
      state={state}
      searchInput={searchInput}
      onSearchInputChange={setSearchInput}
      onSearchSubmit={(e) => {
        e.preventDefault()
        dispatch({ type: 'SET_SEARCH_QUERY', q: searchInput })
      }}
      onClearSearch={() => {
        setSearchInput('')
        dispatch({ type: 'SET_SEARCH_QUERY', q: '' })
      }}
      onFileSelected={handleFileSelected}
      onCancelUpload={() => uploadAbortRef.current?.abort()}
      onLoadMore={handleLoadMore}
      onSelectItem={handleSelectItem}
      onClose={handleClose}
      closeButtonRef={closeButtonRef}
      dialogRef={dialogRef}
    />
  )
}
