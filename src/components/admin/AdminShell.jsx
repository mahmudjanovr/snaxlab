import { useEffect, useRef, useState } from 'react'
import {
  ExternalLink,
  FileText,
  Image as ImageIcon,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  X,
} from 'lucide-react'
import { ADMIN_SECTIONS, buildAdminUrl } from '../../lib/admin/auth-state.js'

const SECTION_ICONS = {
  dashboard: LayoutDashboard,
  posts: FileText,
  media: ImageIcon,
}

const SECTION_META = {
  dashboard: {
    title: 'Dashboard',
    description: 'Editorial overview and publishing status.',
    placeholder: 'Dashboard statistics and recent activity will appear here in Step 3.',
  },
  posts: {
    title: 'Posts',
    description: 'Manage articles, drafts, and archived entries.',
    placeholder: 'Posts management table and lifecycle actions will appear here in Step 3.',
  },
  media: {
    title: 'Media Library',
    description: 'Upload and organize Cloudflare R2 image assets.',
    placeholder: 'Media Library browser and R2 uploader will appear here in Step 4.',
  },
}

function SidebarNav({
  activeSection,
  onNavigate,
  onLogout,
  isLoggingOut,
  onCloseMobile,
  closeButtonRef,
}) {
  return (
    <div className="flex h-full flex-col justify-between bg-[var(--admin-surface)] px-4 py-6">
      <div>
        <div className="mb-8 flex items-center justify-between px-2">
          <div>
            <div className="flex items-center gap-2">
              <span
                className="h-2 w-2 rounded-full bg-[var(--admin-gold)]"
                aria-hidden="true"
              />
              <span className="text-xs font-medium tracking-[0.14em] text-[var(--admin-gold)] uppercase">
                Admin CMS
              </span>
            </div>
            <p className="mt-1 text-base font-semibold tracking-tight text-[var(--admin-text)]">
              Mahmudjonov formati
            </p>
          </div>
          {onCloseMobile ? (
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="rounded-md p-1.5 text-[var(--admin-text-muted)] transition-colors hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] lg:hidden"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <nav aria-label="Admin sections" className="space-y-1.5">
          {ADMIN_SECTIONS.map((item) => {
            const Icon = SECTION_ICONS[item.id] || LayoutDashboard
            const isActive = activeSection === item.id

            return (
              <a
                key={item.id}
                href={buildAdminUrl(item.id)}
                aria-current={isActive ? 'page' : undefined}
                onClick={(event) => {
                  event.preventDefault()
                  onNavigate(item.id)
                  if (onCloseMobile) onCloseMobile()
                }}
                className={[
                  'flex items-center gap-3 rounded-lg border px-3 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]',
                  isActive
                    ? 'border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] text-[var(--admin-gold)]'
                    : 'border-transparent text-[var(--admin-text-muted)] hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)]',
                ].join(' ')}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </a>
            )
          })}
        </nav>
      </div>

      <div className="border-t border-[var(--admin-border)] pt-4 space-y-2">
        <a
          href="/"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium text-[var(--admin-text-muted)] transition-colors hover:bg-[var(--admin-surface-hover)] hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
        >
          <span>View Public Site</span>
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        </a>

        <button
          type="button"
          onClick={onLogout}
          disabled={isLoggingOut}
          className="admin-btn-secondary w-full justify-start px-3 py-2 text-sm"
        >
          {isLoggingOut ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Signing out…</span>
            </>
          ) : (
            <>
              <LogOut className="h-4 w-4 text-[var(--admin-text-muted)]" aria-hidden="true" />
              <span>Sign Out</span>
            </>
          )}
        </button>
      </div>
    </div>
  )
}

export default function AdminShell({
  activeSection = 'dashboard',
  onNavigate,
  onLogout,
  isLoggingOut = false,
  children,
}) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const menuButtonRef = useRef(null)
  const closeButtonRef = useRef(null)

  const sectionInfo = SECTION_META[activeSection] || SECTION_META.dashboard

  useEffect(() => {
    if (!mobileMenuOpen) return

    closeButtonRef.current?.focus()

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false)
        menuButtonRef.current?.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [mobileMenuOpen])

  const closeMobileMenu = () => {
    setMobileMenuOpen(false)
    menuButtonRef.current?.focus()
  }

  return (
    <div className="min-h-screen bg-[var(--admin-bg)] text-[var(--admin-text)]">
      {/* Desktop sidebar (240px) */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-60 lg:flex-col lg:border-r lg:border-[var(--admin-border)]">
        <SidebarNav
          activeSection={activeSection}
          onNavigate={onNavigate}
          onLogout={onLogout}
          isLoggingOut={isLoggingOut}
        />
      </aside>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-[var(--admin-border)] bg-[var(--admin-surface)] px-4 py-3 lg:hidden">
        <div className="flex items-center gap-3">
          <button
            ref={menuButtonRef}
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
            aria-expanded={mobileMenuOpen}
            aria-controls="admin-mobile-drawer"
            className="rounded-md border border-[var(--admin-border)] bg-[var(--admin-surface-elevated)] p-2 text-[var(--admin-text)] transition-colors hover:bg-[var(--admin-surface-hover)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)]"
          >
            <Menu className="h-4 w-4" aria-hidden="true" />
          </button>
          <div>
            <p className="text-sm font-semibold tracking-tight text-[var(--admin-text)]">
              Mahmudjonov formati
            </p>
            <p className="text-xs text-[var(--admin-text-muted)]">{sectionInfo.title}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={onLogout}
          disabled={isLoggingOut}
          aria-label="Sign out"
          className="admin-btn-secondary px-2.5 py-1.5 text-xs"
        >
          <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Sign Out</span>
        </button>
      </header>

      {/* Mobile slide-over drawer */}
      {mobileMenuOpen ? (
        <div
          id="admin-mobile-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation"
          className="fixed inset-0 z-50 flex lg:hidden"
        >
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={closeMobileMenu}
            aria-hidden="true"
          />
          <div className="relative z-10 flex w-64 max-w-[80vw] flex-col border-r border-[var(--admin-border)] bg-[var(--admin-surface)] shadow-2xl">
            <SidebarNav
              activeSection={activeSection}
              onNavigate={onNavigate}
              onLogout={onLogout}
              isLoggingOut={isLoggingOut}
              onCloseMobile={closeMobileMenu}
              closeButtonRef={closeButtonRef}
            />
          </div>
        </div>
      ) : null}

      {/* Main content area */}
      <div className="lg:pl-60">
        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
          <div className="mb-6 border-b border-[var(--admin-border)] pb-5">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--admin-text)] sm:text-2xl">
              {sectionInfo.title}
            </h1>
            <p className="mt-1 text-sm text-[var(--admin-text-muted)]">
              {sectionInfo.description}
            </p>
          </div>

          {children || (
            <section className="admin-surface p-6 sm:p-8">
              <p className="text-sm text-[var(--admin-text-muted)]">{sectionInfo.placeholder}</p>
            </section>
          )}
        </main>
      </div>
    </div>
  )
}
