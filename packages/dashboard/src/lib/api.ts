import { supabase } from './supabase'

export const API = import.meta.env.VITE_API_URL || ''

type UnauthorizedListener = () => void
let unauthorizedListener: UnauthorizedListener | null = null

export function setUnauthorizedListener(listener: UnauthorizedListener | null): void {
  unauthorizedListener = listener
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { data } = await supabase.auth.getSession()
  const accessToken = data.session?.access_token

  const headers = new Headers(init.headers)
  if (accessToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${accessToken}`)
  }

  const res = await fetch(`${API}${path}`, {
    ...init,
    headers,
  })

  if (res.status === 401 || res.status === 403) {
    unauthorizedListener?.()
  }

  return res
}
