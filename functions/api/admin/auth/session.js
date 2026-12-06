import { requireAdmin } from '../../../_lib/auth-middleware.js'
import { handleApiError, jsonResponse } from '../../../_lib/response.js'

export async function onRequestGet(context) {
  try {
    const { session } = await requireAdmin(context, {
      checkOrigin: false,
      checkCsrf: false,
    })

    return jsonResponse(200, {
      ok: true,
      authenticated: true,
      expiresAt: session.exp,
    })
  } catch (error) {
    return handleApiError(error)
  }
}
