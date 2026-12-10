import { supabase } from './supabase'

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

export function normalizeApiBaseUrl(rawUrl: string | undefined): string {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return ''

  let withProtocol = trimmed
  if (!/^https?:\/\//i.test(withProtocol)) {
    const hostPart = withProtocol.split('/')[0]?.split(':')[0]?.toLowerCase() ?? ''
    const scheme = LOCALHOST_HOSTNAMES.has(hostPart) ? 'http://' : 'https://'
    withProtocol = `${scheme}${withProtocol}`
  }

  return withProtocol.replace(/\/+$/, '').replace(/\/api$/i, '')
}

export const API = normalizeApiBaseUrl(import.meta.env.VITE_API_URL)

function isLocalBrowserHost(): boolean {
  if (typeof window === 'undefined') return false
  return LOCALHOST_HOSTNAMES.has(window.location.hostname)
}

export const API_CONFIG_ERROR: string | null =
  import.meta.env.PROD && !API && !isLocalBrowserHost()
    ? 'VITE_API_URL is not configured in Vercel environment variables. Set VITE_API_URL to your Render API URL and redeploy.'
    : null

export class ApiRequestError extends Error {
  status?: number
  retryable: boolean
  isConfigError: boolean

  constructor(
    message: string,
    options: { status?: number; retryable?: boolean; isConfigError?: boolean } = {},
  ) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = options.status
    this.retryable = options.retryable ?? true
    this.isConfigError = options.isConfigError ?? false
  }
}

export async function extractApiErrorMessage(res: Response, fallback = 'API request failed'): Promise<string> {
  const contentType = res.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    try {
      const body = (await res.json()) as { error?: string; message?: string }
      const detail = body.error || body.message
      if (detail) return `HTTP ${res.status}: ${detail}`
    } catch {
      // Fall through to status-based message below.
    }
  }

  if (res.status === 404) {
    return `HTTP 404 Not Found (${API || 'same origin'}) — check VITE_API_URL and backend routes`
  }
  return `HTTP ${res.status} ${res.statusText || fallback}`.trim()
}

type UnauthorizedListener = () => void
let unauthorizedListener: UnauthorizedListener | null = null

export function setUnauthorizedListener(listener: UnauthorizedListener | null): void {
  unauthorizedListener = listener
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (API_CONFIG_ERROR) {
    throw new ApiRequestError(API_CONFIG_ERROR, { retryable: false, isConfigError: true })
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const { data } = await supabase.auth.getSession()
  const accessToken = data.session?.access_token

  const headers = new Headers(init.headers)
  if (accessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${accessToken}`)
  }

  let res: Response
  try {
    res = await fetch(`${API}${normalizedPath}`, {
      ...init,
      headers,
    })
  } catch (err: unknown) {
    const target = API || (typeof window !== 'undefined' ? window.location.origin : 'API server')
    const detail = err instanceof Error ? err.message : 'Network failure'
    throw new ApiRequestError(`Unable to connect to ${target} (${detail})`, { retryable: true })
  }

  if (res.status === 401 || res.status === 403) {
    unauthorizedListener?.()
  }

  return res
}
