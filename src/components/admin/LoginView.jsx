import { useId, useState } from 'react'
import { Eye, EyeOff, Loader2, Lock } from 'lucide-react'

export default function LoginView({
  onSubmit,
  isSubmitting = false,
  error = null,
  sessionMessage = null,
  onClearError,
}) {
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const passwordId = useId()
  const errorId = useId()

  const handleSubmit = async (event) => {
    event.preventDefault()
    if (isSubmitting) return
    const result = await onSubmit(password)
    if (result?.ok) {
      setPassword('')
    }
  }

  const handlePasswordChange = (event) => {
    setPassword(event.target.value)
    if (error && typeof onClearError === 'function') {
      onClearError()
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <div className="mb-3 inline-flex items-center gap-2 rounded-full border border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] px-3 py-1 text-[11px] font-medium tracking-[0.16em] text-[var(--admin-gold)] uppercase">
            <Lock className="h-3 w-3" aria-hidden="true" />
            <span>Editorial CMS</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--admin-text)]">
            Mahmudjonov formati
          </h1>
          <p className="mt-1.5 text-sm text-[var(--admin-text-muted)]">
            Sign in with your administrator password to continue.
          </p>
        </div>

        <div className="admin-surface p-6 sm:p-8 shadow-2xl">
          {sessionMessage ? (
            <div
              role="status"
              aria-live="polite"
              className="mb-5 rounded-lg border border-[var(--admin-gold-border)] bg-[var(--admin-gold-soft)] px-3.5 py-2.5 text-sm text-[var(--admin-gold)]"
            >
              {sessionMessage}
            </div>
          ) : null}

          {error ? (
            <div
              id={errorId}
              role="alert"
              aria-live="assertive"
              className="mb-5 rounded-lg border border-[rgba(226,109,117,0.32)] bg-[var(--admin-danger-soft)] px-3.5 py-2.5 text-sm text-[var(--admin-danger)]"
            >
              {error}
            </div>
          ) : null}

          <form onSubmit={handleSubmit} noValidate className="space-y-5">
            <div>
              <label
                htmlFor={passwordId}
                className="mb-2 block text-xs font-medium tracking-wide text-[var(--admin-text-muted)] uppercase"
              >
                Admin Password
              </label>
              <div className="relative">
                <input
                  id={passwordId}
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  autoFocus
                  required
                  value={password}
                  onChange={handlePasswordChange}
                  disabled={isSubmitting}
                  aria-invalid={error ? 'true' : 'false'}
                  aria-describedby={error ? errorId : undefined}
                  placeholder="Enter administrator password"
                  className="admin-input pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  disabled={isSubmitting}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  className="absolute inset-y-0 right-0 flex items-center px-3 text-[var(--admin-text-muted)] transition-colors hover:text-[var(--admin-text)] focus-visible:outline-2 focus-visible:outline-[var(--admin-gold)] rounded-r-lg"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="admin-btn-primary w-full py-2.5"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Signing in…</span>
                </>
              ) : (
                <span>Sign In</span>
              )}
            </button>
          </form>
        </div>

        <p className="mt-6 text-center text-xs text-[var(--admin-text-subtle)]">
          Protected by HttpOnly session authentication.
        </p>
      </div>
    </div>
  )
}
