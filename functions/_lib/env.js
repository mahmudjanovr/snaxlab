import { HttpError } from './response.js'

export function requireEnv(env, keys) {
  const source = env && typeof env === 'object' ? env : {}
  const missing = keys.filter((key) => {
    const value = source[key]
    return typeof value !== 'string' || value.trim().length === 0
  })

  if (missing.length > 0) {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      `Missing required environment variables: ${missing.join(', ')}`,
    )
  }
}

export const MIN_SESSION_SECRET_LENGTH = 32

export function validateSessionSecret(env) {
  requireEnv(env, ['SESSION_SECRET'])

  if (env.SESSION_SECRET.trim().length < MIN_SESSION_SECRET_LENGTH) {
    throw new HttpError(
      500,
      'SERVER_MISCONFIGURED',
      `SESSION_SECRET must be at least ${MIN_SESSION_SECRET_LENGTH} characters long.`,
    )
  }
}

export function getAuthEnv(env) {
  requireEnv(env, ['ADMIN_PASSWORD'])
  validateSessionSecret(env)

  const allowedOrigins =
    typeof env.ALLOWED_ORIGINS === 'string' && env.ALLOWED_ORIGINS.trim()
      ? env.ALLOWED_ORIGINS.split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : []

  return {
    adminPassword: env.ADMIN_PASSWORD,
    sessionSecret: env.SESSION_SECRET,
    allowedOrigins,
  }
}

export function getGitHubEnv(env) {
  requireEnv(env, ['GITHUB_TOKEN', 'GITHUB_OWNER', 'GITHUB_REPO'])

  return {
    token: env.GITHUB_TOKEN.trim(),
    owner: env.GITHUB_OWNER.trim(),
    repo: env.GITHUB_REPO.trim(),
    branch:
      typeof env.GITHUB_BRANCH === 'string' && env.GITHUB_BRANCH.trim()
        ? env.GITHUB_BRANCH.trim()
        : 'main',
  }
}
