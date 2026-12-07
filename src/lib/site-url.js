export const PRODUCTION_SITE_URL = 'https://snaxlab.blog'

const PREVIEW_HOST_SUFFIXES = ['.pages.dev', '.netlify.app', '.vercel.app']

function normalizeHttpUrl(rawValue) {
  if (typeof rawValue !== 'string') return null
  const trimmed = rawValue.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return trimmed.replace(/\/+$/, '')
  } catch {
    return null
  }
}

function isPreviewHostname(urlString) {
  try {
    const host = new URL(urlString).hostname.toLowerCase()
    return PREVIEW_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  } catch {
    return false
  }
}

function isExplicitProductionEnv(env) {
  const cfBranch = typeof env?.CF_PAGES_BRANCH === 'string' ? env.CF_PAGES_BRANCH.trim() : ''
  const context = typeof env?.CONTEXT === 'string' ? env.CONTEXT.trim().toLowerCase() : ''
  const environment =
    typeof env?.ENVIRONMENT === 'string' ? env.ENVIRONMENT.trim().toLowerCase() : ''
  const vercelEnv =
    typeof env?.VERCEL_ENV === 'string' ? env.VERCEL_ENV.trim().toLowerCase() : ''

  return (
    cfBranch === 'main' ||
    context === 'production' ||
    environment === 'production' ||
    vercelEnv === 'production'
  )
}

export function resolveSiteUrl(env = process.env) {
  const source = env && typeof env === 'object' ? env : {}

  // 1. Explicit SITE_URL always has highest priority
  const explicitSiteUrl = normalizeHttpUrl(source.SITE_URL)
  if (explicitSiteUrl) {
    return explicitSiteUrl
  }

  const explicitProduction = isExplicitProductionEnv(source)

  // 2. Cloudflare Pages deployment URL (never override production canonical with a preview host)
  const cfPagesUrl = normalizeHttpUrl(source.CF_PAGES_URL)
  if (cfPagesUrl && (!explicitProduction || !isPreviewHostname(cfPagesUrl))) {
    return cfPagesUrl
  }

  // 3. Generic URL compatibility (never override production canonical with a preview host)
  const genericUrl = normalizeHttpUrl(source.URL)
  if (genericUrl && (!explicitProduction || !isPreviewHostname(genericUrl))) {
    return genericUrl
  }

  // 4. Canonical production fallback
  return PRODUCTION_SITE_URL
}
