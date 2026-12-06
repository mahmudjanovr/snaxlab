import { getGitHubEnv } from './env.js'
import { HttpError } from './response.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function encodeBase64Utf8(text) {
  const bytes = encoder.encode(String(text ?? ''))
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function decodeBase64Utf8(base64Str) {
  const cleaned = String(base64Str || '').replace(/\s+/g, '')
  const binary = atob(cleaned)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return decoder.decode(bytes)
}

function encodeRepoPath(repoPath) {
  return String(repoPath || '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}

function mapGitHubError(status, githubMessage, details = undefined) {
  const safeMessage =
    typeof githubMessage === 'string' && githubMessage.trim()
      ? githubMessage.trim()
      : 'GitHub API request failed.'

  if (status === 401 || status === 403) {
    return new HttpError(502, 'GITHUB_AUTH_ERROR', `GitHub authorization failed: ${safeMessage}`)
  }
  if (status === 404) {
    return new HttpError(404, 'GITHUB_NOT_FOUND', `GitHub resource not found: ${safeMessage}`)
  }
  if (status === 409) {
    return new HttpError(409, 'GITHUB_CONFLICT', `GitHub SHA conflict: ${safeMessage}`, details)
  }
  if (status === 422) {
    return new HttpError(422, 'GITHUB_VALIDATION_ERROR', `GitHub validation error: ${safeMessage}`)
  }
  return new HttpError(502, 'GITHUB_API_ERROR', safeMessage)
}

export function createGitHubClient(
  env,
  { fetchImpl = fetch, timeoutMs = 10000 } = {},
) {
  const { token, owner, repo, branch } = getGitHubEnv(env)
  const baseUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents`

  async function requestContents(
    repoPath,
    { method = 'GET', ref = branch, body = undefined } = {},
  ) {
    const encodedPath = encodeRepoPath(repoPath)
    const url =
      method === 'GET'
        ? `${baseUrl}/${encodedPath}?ref=${encodeURIComponent(ref)}`
        : `${baseUrl}/${encodedPath}`

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    let response
    try {
      const headers = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'snaxlab-admin',
      }
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json'
      }

      response = await fetchImpl(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      })
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new HttpError(504, 'GITHUB_TIMEOUT', 'GitHub API request timed out.')
      }
      throw new HttpError(502, 'GITHUB_NETWORK_ERROR', 'Unable to reach GitHub API.')
    } finally {
      clearTimeout(timer)
    }

    const data = await response
      .json()
      .catch(() => ({ message: 'GitHub returned an invalid JSON response.' }))

    if (!response.ok) {
      throw mapGitHubError(response.status, data?.message)
    }

    return data
  }

  return {
    async getFile(repoPath, options = {}) {
      const data = await requestContents(repoPath, options)
      if (Array.isArray(data) || data.type !== 'file') {
        throw new HttpError(400, 'GITHUB_NOT_A_FILE', `Target path is not a file: ${repoPath}`)
      }

      return {
        path: data.path,
        sha: data.sha,
        size: data.size,
        htmlUrl: data.html_url || null,
        content: decodeBase64Utf8(data.content),
      }
    },

    async getFileSha(repoPath, options = {}) {
      try {
        const data = await requestContents(repoPath, options)
        if (Array.isArray(data) || !data.sha) {
          throw new HttpError(400, 'GITHUB_NOT_A_FILE', `Target path is not a file: ${repoPath}`)
        }
        return data.sha
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) {
          return null
        }
        throw error
      }
    },

    async listDirectory(repoPath, options = {}) {
      const data = await requestContents(repoPath, options)
      if (!Array.isArray(data)) {
        throw new HttpError(400, 'GITHUB_NOT_A_DIRECTORY', `Target path is not a directory: ${repoPath}`)
      }
      return data.map((entry) => ({
        name: entry.name,
        path: entry.path,
        sha: entry.sha,
        type: entry.type,
        size: entry.size,
      }))
    },

    async putFile(repoPath, { content, message, sha = undefined, ref = branch } = {}) {
      const payload = {
        message: message || `Update ${repoPath}`,
        content: encodeBase64Utf8(content),
        branch: ref,
        ...(sha ? { sha } : {}),
      }

      try {
        const data = await requestContents(repoPath, {
          method: 'PUT',
          ref,
          body: payload,
        })
        return {
          path: data.content?.path || repoPath,
          sha: data.content?.sha || null,
          commitSha: data.commit?.sha || null,
          commitUrl: data.commit?.html_url || null,
        }
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) {
          const latestSha = await this.getFileSha(repoPath, { ref }).catch(() => null)
          throw new HttpError(
            409,
            'GITHUB_CONFLICT',
            error.message,
            { path: repoPath, latestSha },
          )
        }
        throw error
      }
    },

    async deleteFile(repoPath, { sha, message, ref = branch } = {}) {
      if (!sha) {
        throw new HttpError(400, 'MISSING_SHA', 'File SHA is required for deletion.')
      }

      try {
        const data = await requestContents(repoPath, {
          method: 'DELETE',
          ref,
          body: {
            message: message || `Delete ${repoPath}`,
            sha,
            branch: ref,
          },
        })
        return {
          deleted: repoPath,
          commitSha: data.commit?.sha || null,
          commitUrl: data.commit?.html_url || null,
        }
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) {
          const latestSha = await this.getFileSha(repoPath, { ref }).catch(() => null)
          throw new HttpError(
            409,
            'GITHUB_CONFLICT',
            error.message,
            { path: repoPath, latestSha },
          )
        }
        throw error
      }
    },
  }
}
