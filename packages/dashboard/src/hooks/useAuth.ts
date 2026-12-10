import { useState, useEffect, useCallback } from 'react'
import type { User } from '@supabase/supabase-js'
import { supabase, EMAIL_REDIRECT_TO } from '../lib/supabase'
import { setUnauthorizedListener } from '../lib/api'

export interface AuthUser {
  id: string
  fullName: string
  email: string
  emailConfirmedAt: string
}

export class AuthFlowError extends Error {
  code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'AuthFlowError'
    this.code = code
  }
}

export function getEmailConfirmedAt(user: User | null | undefined): string | null {
  if (!user) return null
  const u = user as User & { confirmed_at?: string | null }
  return user.email_confirmed_at || u.confirmed_at || null
}

export function toVerifiedAuthUser(user: User | null | undefined): AuthUser | null {
  if (!user) return null
  const confirmedAt = getEmailConfirmedAt(user)
  if (!confirmedAt) return null
  const fullName =
    typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()
      ? user.user_metadata.full_name.trim()
      : user.email || 'Operator'
  return {
    id: user.id,
    fullName,
    email: user.email ?? '',
    emailConfirmedAt: confirmedAt,
  }
}

export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [checkingSession, setCheckingSession] = useState(true)

  const syncSession = useCallback(async () => {
    setCheckingSession(true)
    try {
      const { data, error } = await supabase.auth.getSession()
      if (error || !data.session?.user) {
        setUser(null)
        return
      }

      const verified = toVerifiedAuthUser(data.session.user)
      if (!verified) {
        // Never allow unverified sessions into the protected dashboard
        await supabase.auth.signOut()
        setUser(null)
        return
      }

      setUser(verified)
    } catch {
      setUser(null)
    } finally {
      setCheckingSession(false)
    }
  }, [])

  useEffect(() => {
    if (window.location.pathname !== '/auth/callback') {
      void syncSession()
    } else {
      setCheckingSession(false)
    }

    const { data: subscription } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || !session?.user) {
        setUser(null)
        return
      }

      const verified = toVerifiedAuthUser(session.user)
      if (!verified) {
        setUser(null)
        return
      }

      setUser(verified)
    })

    return () => {
      subscription.subscription.unsubscribe()
    }
  }, [syncSession])

  useEffect(() => {
    setUnauthorizedListener(() => {
      void supabase.auth.signOut().finally(() => {
        setUser(null)
      })
    })
    return () => setUnauthorizedListener(null)
  }, [])

  const login = async (email: string, password: string): Promise<AuthUser> => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    })

    if (error) {
      const lower = error.message.toLowerCase()
      if (lower.includes('email not confirmed') || lower.includes('not confirmed')) {
        throw new AuthFlowError(
          'Your email address is not verified yet. Please check your inbox or resend the verification email.',
          'EMAIL_NOT_CONFIRMED',
        )
      }
      if (lower.includes('invalid login credentials')) {
        throw new AuthFlowError('Invalid email or password', 'INVALID_CREDENTIALS')
      }
      throw new AuthFlowError(error.message)
    }

    const verified = toVerifiedAuthUser(data.user)
    if (!verified) {
      await supabase.auth.signOut()
      throw new AuthFlowError(
        'Your email address must be verified before you can access the dashboard.',
        'EMAIL_NOT_CONFIRMED',
      )
    }

    setUser(verified)
    return verified
  }

  const register = async (
    fullName: string,
    email: string,
    password: string,
  ): Promise<{ email: string; requiresVerification: boolean }> => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: EMAIL_REDIRECT_TO,
      },
    })

    if (error) {
      throw new AuthFlowError(error.message)
    }

    // Supabase returns an empty identities array when email already exists and confirm email is enabled
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw new AuthFlowError(
        'An account with this email already exists. Please sign in or resend verification if your email is unconfirmed.',
        'USER_EXISTS',
      )
    }

    const verified = toVerifiedAuthUser(data.user)
    if (data.session && !verified) {
      await supabase.auth.signOut()
    }

    return {
      email,
      requiresVerification: !verified,
    }
  }

  const resendVerification = async (email: string): Promise<void> => {
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email,
      options: {
        emailRedirectTo: EMAIL_REDIRECT_TO,
      },
    })

    if (error) {
      throw new AuthFlowError(error.message)
    }
  }

  const logout = async (): Promise<void> => {
    try {
      await supabase.auth.signOut()
    } finally {
      setUser(null)
    }
  }

  return {
    user,
    checkingSession,
    login,
    register,
    resendVerification,
    logout,
    refreshSession: syncSession,
  }
}
