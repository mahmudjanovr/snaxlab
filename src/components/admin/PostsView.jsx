import { useCallback, useEffect, useId, useReducer, useRef, useState } from 'react'
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Trash2,
  X,
} from 'lucide-react'
import { adminApi } from '../../lib/admin/api-client.js'
import {
  POST_SORT_OPTIONS,
  POST_STATUS_FILTERS,
  confirmDeletePost,
  createInitialPostsState,
  loadPosts,
  postsReducer,
  runPostLifecycleAction,
} from '../../lib/admin/posts-state.js'
import PostEditorView from './PostEditorView.jsx'

const STATUS_LABELS = {
  published: 'Published',
  draft: 'Draft',
  archived: 'Archived',
}

const STATUS_BADGE_CLASS = {
  published: 'admin-badge admin-badge-published',
  draft: 'admin-badge admin-badge-draft',
  archived: 'admin-badge admin-badge-archived',
}

function PostActions({ post, busyAction, onEditPost, onLifecycleAction, onRequestDelete }) {
  const isBusy = Boolean(busyAction)

  return (
    <div className="flex flex-wrap items-center gap-2">
      {onEditPost ? (
        <button
          type="button"
          onClick={() => onEditPost(post)}
          disabled={isBusy}
          aria-label={`Edit ${post.title}`}
          className="admin-btn-secondary px-2.5 py-1.5 text-xs"
        >
          <Pencil className="h-3.5 w-3.5 text-[var(--admin-gold)]" aria-hidden="true" />
          <span>Edit</span>
        </button>
      ) : null}

      {post.status === 'draft' ? (
        <button
          type="button"
          onClick={() => onLifecycleAction(post, 'publish')}
          disabled={isBusy}
          className="admin-btn-primary px-2.5 py-1.5 text-xs"
        >
          {busyAction === 'publish' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>Publish</span>
        </button>
      ) : null}

      {post.status === 'published' ? (
        <button
          type="button"
          onClick={() => onLifecycleAction(post, 'unpublish')}
          disabled={isBusy}
          className="admin-btn-secondary px-2.5 py-1.5 text-xs"
        >
          {busyAction === 'unpublish' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>Unpublish</span>
        </button>
      ) : null}

      {post.status === 'published' || post.status === 'draft' ? (
        <button
          type="button"
          onClick={() => onLifecycleAction(post, 'archive')}
          disabled={isBusy}
          className="admin-btn-secondary px-2.5 py-1.5 text-xs"
        >
          {busyAction === 'archive' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Archive className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>Archive</span>
        </button>
      ) : null}

      {post.status === 'archived' ? (
        <button
          type="button"
          onClick={() => onLifecycleAction(post, 'restore')}
          disabled={isBusy}
          className="admin-btn-secondary px-2.5 py-1.5 text-xs"
        >
          {busyAction === 'restore' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          <span>Restore</span>
        </button>
      ) : null}

      <button
        type="button"
        onClick={(event) => onRequestDelete(post, event.currentTarget)}
        disabled={isBusy}
        aria-label={`Delete ${post.title}`}
        className="admin-btn-danger px-2.5 py-1.5 text-xs"
      >
        {busyAction === 'delete' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        )}
        <span>Delete</span>
      </button>
    </div>
  )
}

function PostsLoadingSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading posts" className="admin-surface p-5 sm:p-6 space-y-4">
      <span className="sr-only">Loading posts…</span>
      {[0, 1, 2, 3, 4].map((idx) => (
        <div
          key={idx}
          className="flex flex-col gap-3 border-t border-[var(--admin-border)] pt-4 first:border-t-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="space-y-2">
            <div className="admin-skeleton h-4 w-56 max-w-full" />
            <div className="admin-skeleton h-3 w-36" />
          </div>
          <div className="flex items-center gap-2">
            <div className="admin-skeleton h-6 w-16 rounded-full" />
            <div className="admin-skeleton h-8 w-20" />
            <div className="admin-skeleton h-8 w-16" />
          </div>
        </div>
      ))}
    </div>
  )
}

export function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') {
    return []
  }

  const candidates = container.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
  )

  return Array.from(candidates).filter((el) => {
    if (!el || el.disabled) return false
    if (el.getAttribute?.('aria-disabled') === 'true') return false
    if (el.getAttribute?.('tabindex') === '-1' || el.tabIndex === -1) return false
    if (el.hidden) return false
    if (
      typeof window !== 'undefined' &&
      el.offsetParent === null &&
      window.getComputedStyle?.(el)?.position !== 'fixed'
    ) {
      return false
    }
    return true
  })
}

export function handleDialogTabKey(container, event, activeElementOverride) {
  if (!event || event.key !== 'Tab') return false

  const focusable = getFocusableElements(container)
  if (focusable.length === 0) {
    event.preventDefault()
    return false
  }

  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active =
    activeElementOverride !== undefined
      ? activeElementOverride
      : typeof document !== 'undefined'
        ? document.activeElement
        : null

  if (event.shiftKey) {
    if (active === first || !focusable.includes(active)) {
      event.preventDefault()
      last.focus()
      return true
    }
  } else if (active === last || !focusable.includes(active)) {
    event.preventDefault()
    first.focus()
    return true
  }

  return false
}

function DeleteConfirmDialog({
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
                Delete Post
              </h3>
              <p className="mt-1 text-xs text-[var(--admin-text-muted)] admin-mono">
                {target.id}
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
          Are you sure you want to delete{' '}
          <span className="font-medium text-[var(--admin-text)]">“{target.title}”</span>? This
          removes the post from <span className="admin-mono">src/content/blog</span>. A recoverable
          backup will be written to <span className="admin-mono">.cms-trash/blog/</span> before
          deletion.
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

export function PostsContent({
  state,
  searchInput,
  onSearchInputChange,
  onSearchSubmit,
  onClearSearch,
  onStatusChange,
  onSortChange,
  onPageChange,
  onRefresh,
  onResetFilters,
  onEditPost,
  onLifecycleAction,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
  onDismissNotice,
  onDismissConflict,
  cancelDeleteRef,
  dialogRef,
}) {
  const {
    status,
    query,
    items,
    counts,
    pagination,
    busyPostIds,
    deleteTarget,
    isDeleting,
    conflict,
    notice,
    error,
    isRefreshing,
  } = state

  const searchId = useId()
  const sortId = useId()
  const hasActiveFilters = Boolean(query.q) || query.status !== 'all'

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-medium text-[var(--admin-text)]">Posts</h2>
          <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">
            {counts.all} {counts.all === 1 ? 'post' : 'posts'} in{' '}
            <span className="admin-mono">src/content/blog</span> — manage lifecycle states and
            safely archive or delete entries.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled
            aria-disabled="true"
            title="New Post — available in Phase 2F"
            className="admin-btn-primary"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Post — available in Phase 2F</span>
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="admin-btn-secondary"
          >
            <RefreshCw
              className={`h-4 w-4 text-[var(--admin-text-muted)] ${isRefreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Status & Feedback Banners */}
      {notice ? (
        <div
          role="status"
          aria-live="polite"
          className="admin-surface flex items-start justify-between gap-4 border-[rgba(111,196,138,0.35)] bg-[var(--admin-success-soft)] px-4 py-3 text-sm"
        >
          <div className="flex items-start gap-2.5">
            <CheckCircle2
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--admin-success)]"
              aria-hidden="true"
            />
            <div className="space-y-0.5">
              <p className="font-medium text-[var(--admin-text)]">{notice.message}</p>
              {notice.backupPath ? (
                <p className="text-xs text-[var(--admin-text-muted)]">
                  Backup saved to <span className="admin-mono">{notice.backupPath}</span>
                </p>
              ) : null}
              {notice.deploymentPending ? (
                <p className="text-xs text-[var(--admin-text-muted)]">
                  Committed to GitHub. Site deployment is pending.
                </p>
              ) : null}
            </div>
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

      {conflict ? (
        <div
          role="alert"
          aria-live="assertive"
          className="admin-surface flex flex-col gap-3 border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] px-4 py-3.5 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--admin-gold)]"
              aria-hidden="true"
            />
            <div>
              <p className="font-medium text-[var(--admin-text)]">
                Version conflict on <span className="admin-mono">{conflict.id}</span>
              </p>
              <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">{conflict.message}</p>
              {conflict.latestSha ? (
                <p className="mt-1 text-xs text-[var(--admin-text-muted)]">
                  Latest SHA: <span className="admin-mono">{conflict.latestSha}</span>
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              className="admin-btn-primary px-3 py-1.5 text-xs"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Reload Posts</span>
            </button>
            <button
              type="button"
              onClick={onDismissConflict}
              aria-label="Dismiss conflict notice"
              className="rounded p-1 text-[var(--admin-text-muted)] hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          aria-live="assertive"
          className="admin-surface flex flex-col gap-3 border-[rgba(226,109,117,0.35)] bg-[var(--admin-danger-soft)] px-4 py-3.5 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--admin-danger)]"
              aria-hidden="true"
            />
            <p className="text-[var(--admin-danger)]">{error}</p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            className="admin-btn-secondary shrink-0 px-3 py-1.5 text-xs"
          >
            Retry
          </button>
        </div>
      ) : null}

      {/* Filter Tabs + Search & Sort */}
      <div className="admin-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
          {POST_STATUS_FILTERS.map((filter) => {
            const isActive = query.status === filter.id
            const countValue = counts[filter.id] ?? 0
            return (
              <button
                key={filter.id}
                type="button"
                aria-pressed={isActive}
                onClick={() => onStatusChange(filter.id)}
                className={`admin-filter-tab ${isActive ? 'admin-filter-tab-active' : ''}`}
              >
                <span>{filter.label}</span>
                <span className="admin-mono text-xs opacity-80">{countValue}</span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <form onSubmit={onSearchSubmit} className="flex flex-1 items-center gap-2 max-w-lg">
            <label htmlFor={searchId} className="sr-only">
              Search posts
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
                placeholder="Search title, slug, description, or tags…"
                className="admin-input pl-9"
              />
            </div>
            <button type="submit" className="admin-btn-secondary shrink-0">
              Search
            </button>
            {query.q || searchInput ? (
              <button
                type="button"
                onClick={onClearSearch}
                className="admin-btn-secondary shrink-0 px-3"
              >
                Clear
              </button>
            ) : null}
          </form>

          <div className="flex items-center gap-2">
            <label htmlFor={sortId} className="text-xs font-medium text-[var(--admin-text-muted)]">
              Sort
            </label>
            <select
              id={sortId}
              value={query.sort}
              onChange={(e) => onSortChange(e.target.value)}
              className="admin-input w-auto min-w-[10rem]"
            >
              {POST_SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Content States */}
      {status === 'loading' ? <PostsLoadingSkeleton /> : null}

      {status === 'empty' ? (
        <section className="admin-surface p-8 text-center">
          <FileText
            className="mx-auto h-8 w-8 text-[var(--admin-text-subtle)]"
            aria-hidden="true"
          />
          <h3 className="mt-3 text-base font-medium text-[var(--admin-text)]">
            {hasActiveFilters ? 'No matching posts' : 'No posts yet'}
          </h3>
          <p className="mt-1 text-sm text-[var(--admin-text-muted)]">
            {hasActiveFilters
              ? 'No posts matched your current search or status filter.'
              : 'There are currently no blog posts in the repository.'}
          </p>
          {hasActiveFilters ? (
            <div className="mt-5 flex justify-center">
              <button type="button" onClick={onResetFilters} className="admin-btn-secondary">
                Reset Filters
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {status === 'success' ? (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block admin-surface overflow-x-auto">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Post</th>
                  <th scope="col">Status</th>
                  <th scope="col">Date</th>
                  <th scope="col">Tags</th>
                  <th scope="col" className="text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((post) => {
                  const busyAction = busyPostIds[post.id]
                  return (
                    <tr key={post.id}>
                      <td className="max-w-xs">
                        <p className="truncate text-sm font-medium text-[var(--admin-text)]">
                          {post.title}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-[var(--admin-text-muted)] admin-mono">
                          {post.slug} · {post.lang.toUpperCase()}
                        </p>
                      </td>
                      <td>
                        <span className={STATUS_BADGE_CLASS[post.status] || STATUS_BADGE_CLASS.draft}>
                          {STATUS_LABELS[post.status] || post.status}
                        </span>
                      </td>
                      <td className="whitespace-nowrap text-xs text-[var(--admin-text-muted)] admin-mono">
                        {post.date || '—'}
                      </td>
                      <td className="max-w-[14rem]">
                        {post.tags.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {post.tags.slice(0, 3).map((tag) => (
                              <span
                                key={tag}
                                className="rounded bg-[var(--admin-surface-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--admin-text-muted)]"
                              >
                                {tag}
                              </span>
                            ))}
                            {post.tags.length > 3 ? (
                              <span className="text-[11px] text-[var(--admin-text-subtle)]">
                                +{post.tags.length - 3}
                              </span>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-xs text-[var(--admin-text-subtle)]">—</span>
                        )}
                      </td>
                      <td>
                        <div className="flex justify-end">
                          <PostActions
                            post={post}
                            busyAction={busyAction}
                            onEditPost={onEditPost}
                            onLifecycleAction={onLifecycleAction}
                            onRequestDelete={onRequestDelete}
                          />
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <ul className="space-y-3 md:hidden">
            {items.map((post) => {
              const busyAction = busyPostIds[post.id]
              return (
                <li key={post.id} className="admin-surface p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-[var(--admin-text)]">
                        {post.title}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-[var(--admin-text-muted)] admin-mono">
                        {post.slug} · {post.lang.toUpperCase()}
                      </p>
                    </div>
                    <span className={STATUS_BADGE_CLASS[post.status] || STATUS_BADGE_CLASS.draft}>
                      {STATUS_LABELS[post.status] || post.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--admin-text-muted)]">
                    <span className="admin-mono">{post.date || '—'}</span>
                    {post.tags.slice(0, 3).map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-[var(--admin-surface-elevated)] px-1.5 py-0.5 text-[11px]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>

                  <div className="border-t border-[var(--admin-border)] pt-3">
                    <PostActions
                      post={post}
                      busyAction={busyAction}
                      onEditPost={onEditPost}
                      onLifecycleAction={onLifecycleAction}
                      onRequestDelete={onRequestDelete}
                    />
                  </div>
                </li>
              )
            })}
          </ul>

          {/* Pagination */}
          <nav
            aria-label="Posts pagination"
            className="admin-surface flex items-center justify-between px-4 py-3 text-xs text-[var(--admin-text-muted)]"
          >
            <span>
              Page <strong className="text-[var(--admin-text)]">{pagination.page}</strong> of{' '}
              <strong className="text-[var(--admin-text)]">{pagination.totalPages}</strong> (
              {pagination.total} total)
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onPageChange(pagination.page - 1)}
                disabled={pagination.page <= 1 || isRefreshing}
                className="admin-btn-secondary px-2.5 py-1.5 text-xs"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                onClick={() => onPageChange(pagination.page + 1)}
                disabled={pagination.page >= pagination.totalPages || isRefreshing}
                className="admin-btn-secondary px-2.5 py-1.5 text-xs"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </nav>
        </>
      ) : null}

      <DeleteConfirmDialog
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

export default function PostsView({ api = adminApi, onSessionExpired }) {
  const [state, dispatch] = useReducer(postsReducer, undefined, createInitialPostsState)
  const [searchInput, setSearchInput] = useState('')
  const [editingPostId, setEditingPostId] = useState(null)

  const mountedRef = useRef(true)
  const requestIdRef = useRef(0)
  const queryRef = useRef(state.query)
  queryRef.current = state.query
  const busyIdsRef = useRef(new Set())
  const deleteLockRef = useRef(false)
  const cancelDeleteRef = useRef(null)
  const dialogRef = useRef(null)
  const lastDeleteTriggerRef = useRef(null)

  const executeLoad = useCallback(
    async (queryToLoad) => {
      const reqId = ++requestIdRef.current
      return loadPosts(api, dispatch, queryToLoad, {
        onSessionExpired,
        isStale: () => !mountedRef.current || reqId !== requestIdRef.current,
      })
    },
    [api, onSessionExpired],
  )

  useEffect(() => {
    mountedRef.current = true
    executeLoad(state.query)

    return () => {
      mountedRef.current = false
      requestIdRef.current += 1
      busyIdsRef.current.clear()
      deleteLockRef.current = false
    }
  }, [
    executeLoad,
    state.query.page,
    state.query.limit,
    state.query.q,
    state.query.status,
    state.query.sort,
  ])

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

  const handleStatusChange = useCallback((nextStatus) => {
    dispatch({ type: 'SET_STATUS_FILTER', status: nextStatus })
  }, [])

  const handleSortChange = useCallback((nextSort) => {
    dispatch({ type: 'SET_SORT', sort: nextSort })
  }, [])

  const handlePageChange = useCallback((nextPage) => {
    dispatch({ type: 'SET_PAGE', page: nextPage })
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

  const handleResetFilters = useCallback(() => {
    setSearchInput('')
    dispatch({ type: 'SET_SEARCH_QUERY', q: '' })
    dispatch({ type: 'SET_STATUS_FILTER', status: 'all' })
  }, [])

  const handleRefresh = useCallback(() => {
    if (state.isRefreshing) return
    executeLoad(queryRef.current)
  }, [executeLoad, state.isRefreshing])

  const handleLifecycleAction = useCallback(
    async (post, action) => {
      if (!post?.id || busyIdsRef.current.has(post.id)) return
      busyIdsRef.current.add(post.id)
      try {
        await runPostLifecycleAction(api, dispatch, {
          post,
          action,
          getQuery: () => queryRef.current,
          refreshPosts: executeLoad,
          onSessionExpired,
          isCancelled: () => !mountedRef.current,
        })
      } finally {
        busyIdsRef.current.delete(post.id)
      }
    },
    [api, executeLoad, onSessionExpired],
  )

  const handleRequestDelete = useCallback((post, triggerElement) => {
    lastDeleteTriggerRef.current = triggerElement || null
    dispatch({ type: 'OPEN_DELETE_DIALOG', post })
  }, [])

  const handleCancelDelete = useCallback(() => {
    if (deleteLockRef.current || state.isDeleting) return
    dispatch({ type: 'CLOSE_DELETE_DIALOG' })
    lastDeleteTriggerRef.current?.focus()
  }, [state.isDeleting])

  const handleConfirmDelete = useCallback(async () => {
    const target = state.deleteTarget
    if (!target || deleteLockRef.current || busyIdsRef.current.has(target.id)) return
    deleteLockRef.current = true
    busyIdsRef.current.add(target.id)
    try {
      await confirmDeletePost(api, dispatch, {
        post: target,
        getQuery: () => queryRef.current,
        refreshPosts: executeLoad,
        onSessionExpired,
        isCancelled: () => !mountedRef.current,
      })
    } finally {
      deleteLockRef.current = false
      busyIdsRef.current.delete(target.id)
    }
  }, [api, executeLoad, state.deleteTarget, onSessionExpired])

  if (editingPostId) {
    return (
      <PostEditorView
        postId={editingPostId}
        api={api}
        onBack={() => setEditingPostId(null)}
        onSaved={() => executeLoad(queryRef.current)}
        onSessionExpired={onSessionExpired}
      />
    )
  }

  return (
    <PostsContent
      state={state}
      searchInput={searchInput}
      onSearchInputChange={setSearchInput}
      onSearchSubmit={handleSearchSubmit}
      onClearSearch={handleClearSearch}
      onStatusChange={handleStatusChange}
      onSortChange={handleSortChange}
      onPageChange={handlePageChange}
      onRefresh={handleRefresh}
      onResetFilters={handleResetFilters}
      onEditPost={(post) => setEditingPostId(post.id)}
      onLifecycleAction={handleLifecycleAction}
      onRequestDelete={handleRequestDelete}
      onConfirmDelete={handleConfirmDelete}
      onCancelDelete={handleCancelDelete}
      onDismissNotice={() => dispatch({ type: 'CLEAR_NOTICE' })}
      onDismissConflict={() => dispatch({ type: 'CLEAR_CONFLICT' })}
      cancelDeleteRef={cancelDeleteRef}
      dialogRef={dialogRef}
    />
  )
}
