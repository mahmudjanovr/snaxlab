import { useCallback, useEffect, useReducer, useRef } from 'react'
import {
  AlertCircle,
  Archive,
  ArrowRight,
  CheckCircle2,
  FileEdit,
  FileText,
  Image as ImageIcon,
  Plus,
  RefreshCw,
} from 'lucide-react'
import { adminApi } from '../../lib/admin/api-client.js'
import {
  createInitialDashboardState,
  dashboardReducer,
  loadDashboardOverview,
} from '../../lib/admin/dashboard-state.js'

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

function StatCard({ label, value, icon: Icon, accentClass = 'text-[var(--admin-text-muted)]' }) {
  return (
    <div className="admin-stat-card min-w-0">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium tracking-wide text-[var(--admin-text-muted)] uppercase">
          {label}
        </span>
        <Icon className={`h-4 w-4 shrink-0 ${accentClass}`} aria-hidden="true" />
      </div>
      <p className="mt-3 text-2xl font-semibold tracking-tight text-[var(--admin-text)] sm:text-3xl">
        {value}
      </p>
    </div>
  )
}

function DashboardLoadingSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading dashboard overview" className="space-y-6">
      <span className="sr-only">Loading dashboard overview…</span>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="admin-stat-card space-y-3">
            <div className="admin-skeleton h-3.5 w-20" />
            <div className="admin-skeleton h-8 w-14" />
          </div>
        ))}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="admin-surface p-6 lg:col-span-2 space-y-4">
          <div className="admin-skeleton h-4 w-32" />
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="flex items-center justify-between border-t border-[var(--admin-border)] pt-4"
            >
              <div className="space-y-2">
                <div className="admin-skeleton h-4 w-48" />
                <div className="admin-skeleton h-3 w-28" />
              </div>
              <div className="admin-skeleton h-5 w-16 rounded-full" />
            </div>
          ))}
        </div>

        <div className="admin-surface p-6 space-y-4">
          <div className="admin-skeleton h-4 w-36" />
          <div className="admin-skeleton h-3 w-full" />
          <div className="admin-skeleton h-3 w-4/5" />
          <div className="admin-skeleton h-3 w-3/5" />
        </div>
      </div>
    </div>
  )
}

export function DashboardContent({ state, onRefresh, onNavigate }) {
  const { status, counts, recentPosts, breakdown, error, isRefreshing } = state

  return (
    <div className="space-y-6">
      {/* Editorial Header & Quick Actions */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-medium text-[var(--admin-text)]">
            Editorial Overview
          </h2>
          <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">
            Collection status and latest entries from <span className="admin-mono">src/content/blog</span>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate?.('posts')}
            className="admin-btn-primary"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>New Post</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate?.('posts')}
            className="admin-btn-secondary"
          >
            <FileText className="h-4 w-4 text-[var(--admin-text-muted)]" aria-hidden="true" />
            <span>Manage Posts</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate?.('media')}
            className="admin-btn-secondary"
          >
            <ImageIcon className="h-4 w-4 text-[var(--admin-text-muted)]" aria-hidden="true" />
            <span>Media Library</span>
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            aria-label="Refresh dashboard"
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

      {status === 'loading' ? <DashboardLoadingSkeleton /> : null}

      {status === 'error' ? (
        <section
          role="alert"
          aria-live="assertive"
          className="admin-surface border-[rgba(226,109,117,0.32)] p-6 sm:p-8"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertCircle
                className="mt-0.5 h-5 w-5 shrink-0 text-[var(--admin-danger)]"
                aria-hidden="true"
              />
              <div>
                <h3 className="text-sm font-medium text-[var(--admin-text)]">
                  Unable to load dashboard
                </h3>
                <p className="mt-1 text-sm text-[var(--admin-danger)]">{error}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={onRefresh}
              disabled={isRefreshing}
              className="admin-btn-secondary shrink-0"
            >
              <RefreshCw
                className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>Retry</span>
            </button>
          </div>
        </section>
      ) : null}

      {status === 'empty' ? (
        <section className="admin-surface p-8 text-center">
          <FileText
            className="mx-auto h-8 w-8 text-[var(--admin-text-subtle)]"
            aria-hidden="true"
          />
          <h3 className="mt-3 text-base font-medium text-[var(--admin-text)]">No posts yet</h3>
          <p className="mt-1 text-sm text-[var(--admin-text-muted)]">
            Your blog collection has no entries. Open Posts to create your first article.
          </p>
          <div className="mt-5 flex justify-center">
            <button
              type="button"
              onClick={() => onNavigate?.('posts')}
              className="admin-btn-primary"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Open Posts</span>
            </button>
          </div>
        </section>
      ) : null}

      {status === 'success' ? (
        <>
          {/* Statistics Cards */}
          <section aria-label="Post statistics" className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatCard
              label="Total Posts"
              value={counts.all}
              icon={FileText}
              accentClass="text-[var(--admin-text-muted)]"
            />
            <StatCard
              label="Published"
              value={counts.published}
              icon={CheckCircle2}
              accentClass="text-[var(--admin-success)]"
            />
            <StatCard
              label="Drafts"
              value={counts.draft}
              icon={FileEdit}
              accentClass="text-[var(--admin-gold)]"
            />
            <StatCard
              label="Archived"
              value={counts.archived}
              icon={Archive}
              accentClass="text-[var(--admin-text-subtle)]"
            />
          </section>

          {/* Recent Posts + Content Breakdown */}
          <div className="grid gap-6 lg:grid-cols-3">
            <section
              aria-label="Recent posts"
              className="admin-surface min-w-0 p-5 sm:p-6 lg:col-span-2"
            >
              <div className="mb-4 flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--admin-text)]">Recent Posts</h3>
                  <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">
                    Latest entries ordered by publication date.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => onNavigate?.('posts')}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--admin-gold)] transition-colors hover:text-[var(--admin-gold-hover)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] rounded"
                >
                  <span>View all posts</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>

              {recentPosts.length === 0 ? (
                <p className="py-6 text-sm text-[var(--admin-text-muted)]">
                  No recent posts returned.
                </p>
              ) : (
                <ul className="divide-y divide-[var(--admin-border)]">
                  {recentPosts.map((post) => (
                    <li key={post.id} className="py-3 first:pt-1 last:pb-1">
                      <button
                        type="button"
                        onClick={() => onNavigate?.('posts')}
                        className="group flex w-full items-start justify-between gap-4 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--admin-surface-hover)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-[var(--admin-text)] group-hover:text-[var(--admin-gold)]">
                            {post.title}
                          </p>
                          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--admin-text-muted)]">
                            <span className="admin-mono uppercase">{post.lang}</span>
                            {post.date ? (
                              <span className="admin-mono" title="Frontmatter date">
                                {post.date}
                              </span>
                            ) : null}
                          </div>
                        </div>

                        <span className={STATUS_BADGE_CLASS[post.status] || STATUS_BADGE_CLASS.draft}>
                          {STATUS_LABELS[post.status] || post.status}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label="Content breakdown" className="admin-surface min-w-0 p-5 sm:p-6">
              <h3 className="text-sm font-semibold text-[var(--admin-text)]">Content Breakdown</h3>
              <p className="mt-0.5 text-xs text-[var(--admin-text-muted)]">
                Status distribution across {breakdown.total}{' '}
                {breakdown.total === 1 ? 'post' : 'posts'}.
              </p>

              <div className="mt-5 space-y-4">
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-[var(--admin-text)]">Published</span>
                    <span className="admin-mono text-[var(--admin-text-muted)]">
                      {counts.published} ({breakdown.publishedPercent}%)
                    </span>
                  </div>
                  <div className="admin-progress-track">
                    <div
                      className="admin-progress-fill-published"
                      style={{ width: `${breakdown.publishedPercent}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-[var(--admin-text)]">Drafts</span>
                    <span className="admin-mono text-[var(--admin-text-muted)]">
                      {counts.draft} ({breakdown.draftPercent}%)
                    </span>
                  </div>
                  <div className="admin-progress-track">
                    <div
                      className="admin-progress-fill-draft"
                      style={{ width: `${breakdown.draftPercent}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="text-[var(--admin-text)]">Archived</span>
                    <span className="admin-mono text-[var(--admin-text-muted)]">
                      {counts.archived} ({breakdown.archivedPercent}%)
                    </span>
                  </div>
                  <div className="admin-progress-track">
                    <div
                      className="admin-progress-fill-archived"
                      style={{ width: `${breakdown.archivedPercent}%` }}
                    />
                  </div>
                </div>
              </div>
            </section>
          </div>
        </>
      ) : null}
    </div>
  )
}

export default function DashboardView({ api = adminApi, onNavigate, onSessionExpired }) {
  const [state, dispatch] = useReducer(dashboardReducer, undefined, createInitialDashboardState)
  const inFlightRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    let cancelled = false
    inFlightRef.current = true

    loadDashboardOverview(api, dispatch, {
      onSessionExpired,
      isCancelled: () => cancelled || !mountedRef.current,
    }).finally(() => {
      if (!cancelled) {
        inFlightRef.current = false
      }
    })

    return () => {
      cancelled = true
      mountedRef.current = false
      inFlightRef.current = false
    }
  }, [api, onSessionExpired])

  const handleRefresh = useCallback(async () => {
    if (inFlightRef.current || state.isRefreshing) {
      return
    }
    inFlightRef.current = true
    try {
      await loadDashboardOverview(api, dispatch, {
        onSessionExpired,
        isCancelled: () => !mountedRef.current,
      })
    } finally {
      if (mountedRef.current) {
        inFlightRef.current = false
      }
    }
  }, [api, onSessionExpired, state.isRefreshing])

  return <DashboardContent state={state} onRefresh={handleRefresh} onNavigate={onNavigate} />
}
