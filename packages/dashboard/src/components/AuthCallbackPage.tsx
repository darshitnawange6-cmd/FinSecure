import { useState, useEffect, type FormEvent } from 'react'
import {
  Shield, CheckCircle2, AlertCircle, Clock, Loader2,
  ArrowRight, ArrowLeft, Mail, Send,
} from 'lucide-react'
import type { EmailOtpType } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { getEmailConfirmedAt } from '../hooks/useAuth'

interface Props {
  onResendVerification: (email: string) => Promise<void>
  onVerifiedContinue: (hasSession: boolean, email?: string) => Promise<void>
  onBackToLogin: () => void
}

type CallbackStatus = 'verifying' | 'success' | 'expired' | 'invalid'

const VALID_OTP_TYPES = new Set<EmailOtpType>(['signup', 'email', 'recovery', 'invite', 'email_change'])

export function AuthCallbackPage({
  onResendVerification,
  onVerifiedContinue,
  onBackToLogin,
}: Props) {
  const [status, setStatus] = useState<CallbackStatus>('verifying')
  const [message, setMessage] = useState('Confirming your email verification link...')
  const [verifiedEmail, setVerifiedEmail] = useState<string>('')
  const [hasSession, setHasSession] = useState(false)

  const [resendEmail, setResendEmail] = useState('')
  const [resending, setResending] = useState(false)
  const [resendMessage, setResendMessage] = useState<string | null>(null)
  const [resendError, setResendError] = useState<string | null>(null)
  const [continuing, setContinuing] = useState(false)

  useEffect(() => {
    let active = true

    async function processCallback() {
      const searchParams = new URLSearchParams(window.location.search)
      const hashRaw = window.location.hash.startsWith('#')
        ? window.location.hash.slice(1)
        : window.location.hash
      const hashParams = new URLSearchParams(hashRaw)

      const errCode = searchParams.get('error_code') || hashParams.get('error_code') || ''
      const errName = searchParams.get('error') || hashParams.get('error') || ''
      const errDesc =
        searchParams.get('error_description') || hashParams.get('error_description') || ''

      if (errCode || errName || errDesc) {
        // Supabase may complete verification, then redirect with an error (for
        // example, when the confirmation link is opened a second time). Prefer
        // the confirmed session state over the stale URL error in that case.
        try {
          const { data: existing, error: sessionErr } = await supabase.auth.getSession()
          if (sessionErr) throw sessionErr
          const existingUser = existing.session?.user
          if (existingUser && getEmailConfirmedAt(existingUser)) {
            if (!active) return
            setVerifiedEmail(existingUser.email ?? '')
            setHasSession(true)
            setStatus('success')
            setMessage('Your email is verified. You can return to FinSecure.')
            return
          }
        } catch {
          // Continue with the link's original error when no confirmed session exists.
        }
        if (!active) return
        const combined = `${errCode} ${errName} ${errDesc}`.toLowerCase()
        if (combined.includes('expired') || errCode === 'otp_expired') {
          setStatus('expired')
          setMessage(
            errDesc
              ? decodeURIComponent(errDesc.replace(/\+/g, ' '))
              : 'This verification link has expired. Request a new confirmation email below.',
          )
        } else {
          setStatus('invalid')
          setMessage(
            errDesc
              ? decodeURIComponent(errDesc.replace(/\+/g, ' '))
              : 'This verification link is invalid or has already been used.',
          )
        }
        return
      }

      const code = searchParams.get('code')
      const tokenHash = searchParams.get('token_hash')
      const rawType = searchParams.get('type') as EmailOtpType | null
      const accessToken = hashParams.get('access_token')
      const refreshToken = hashParams.get('refresh_token')

      try {
        if (code) {
          const { data, error } = await supabase.auth.exchangeCodeForSession(code)
          if (error) throw error
          if (!active) return
          const user = data.user ?? data.session?.user
          if (!user || !getEmailConfirmedAt(user)) {
            setStatus('invalid')
            setMessage('Verification could not be completed for this account.')
            return
          }
          setVerifiedEmail(user.email ?? '')
          setHasSession(Boolean(data.session))
          setStatus('success')
          setMessage('Your email is verified. You can return to FinSecure.')
          return
        }

        if (tokenHash && rawType && VALID_OTP_TYPES.has(rawType)) {
          const { data, error } = await supabase.auth.verifyOtp({
            token_hash: tokenHash,
            type: rawType,
          })
          if (error) throw error
          if (!active) return
          const user = data.user ?? data.session?.user
          if (!user || !getEmailConfirmedAt(user)) {
            setStatus('invalid')
            setMessage('Verification token was processed, but email confirmation is incomplete.')
            return
          }
          setVerifiedEmail(user.email ?? '')
          setHasSession(Boolean(data.session))
          setStatus('success')
          setMessage('Your email is verified. You can return to FinSecure.')
          return
        }

        if (accessToken && refreshToken) {
          const { data, error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          })
          if (error) throw error
          if (!active) return
          const user = data.user ?? data.session?.user
          if (!user || !getEmailConfirmedAt(user)) {
            setStatus('invalid')
            setMessage('Invalid verification session.')
            return
          }
          setVerifiedEmail(user.email ?? '')
          setHasSession(Boolean(data.session))
          setStatus('success')
          setMessage('Your email is verified. You can return to FinSecure.')
          return
        }

        // Check if Supabase's detectSessionInUrl already processed the URL hash
        const { data: existing, error: sessionErr } = await supabase.auth.getSession()
        if (sessionErr) throw sessionErr
        if (!active) return

        const existingUser = existing.session?.user
        if (existingUser && getEmailConfirmedAt(existingUser)) {
          setVerifiedEmail(existingUser.email ?? '')
          setHasSession(true)
          setStatus('success')
          setMessage('Your email is verified. You can return to FinSecure.')
          return
        }

        setStatus('invalid')
        setMessage('Missing or invalid verification token. Please request a new confirmation email.')
      } catch (err: unknown) {
        if (!active) return
        const msg = err instanceof Error ? err.message : 'Verification failed'
        const lower = msg.toLowerCase()
        if (lower.includes('expired')) {
          setStatus('expired')
          setMessage('This verification link has expired. Request a new confirmation email below.')
        } else {
          setStatus('invalid')
          setMessage(msg || 'Invalid verification link.')
        }
      }
    }

    void processCallback()
    return () => {
      active = false
    }
  }, [])

  const handleResend = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setResendError(null)
    setResendMessage(null)

    const target = resendEmail.trim()
    if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setResendError('Enter a valid email address to resend verification')
      return
    }

    setResending(true)
    try {
      await onResendVerification(target)
      setResendMessage(`Verification email sent to ${target}. Check your inbox.`)
    } catch (err: unknown) {
      setResendError(err instanceof Error ? err.message : 'Failed to resend verification email')
    } finally {
      setResending(false)
    }
  }

  const handleContinue = async () => {
    setContinuing(true)
    try {
      await onVerifiedContinue(hasSession, verifiedEmail || undefined)
    } finally {
      setContinuing(false)
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b-2 border-slate-200">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-orange-600 rounded-xl p-2.5 shadow-sm">
              <Shield className="w-6 h-6 text-white" strokeWidth={2.5} />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight leading-none">
                FinSecure
              </h1>
              <p className="text-xs text-slate-500 font-medium mt-1">
                Intelligent Financial Security · Email Verification
              </p>
            </div>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-md bg-white border-2 border-slate-200 rounded-2xl p-8 shadow-sm animate-fade-in-up">
          {status === 'verifying' && (
            <div className="text-center space-y-4">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-orange-50 border border-orange-200 flex items-center justify-center">
                <Loader2 className="w-6 h-6 text-orange-600 animate-spin" />
              </div>
              <h2 className="text-xl font-extrabold text-slate-900">Verifying your email...</h2>
              <p className="text-sm text-slate-600">{message}</p>
            </div>
          )}

          {status === 'success' && (
            <div className="space-y-5">
              <div className="flex items-start gap-3 rounded-xl border-2 border-emerald-200 bg-emerald-50 p-5">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-lg font-extrabold text-emerald-900">
                    Account Verified
                  </h2>
                  <p className="text-sm text-emerald-800 mt-1">{message}</p>
                  {verifiedEmail && (
                    <p className="text-xs font-mono font-semibold text-emerald-700 mt-2">
                      {verifiedEmail}
                    </p>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleContinue()}
                disabled={continuing}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-60 text-white font-semibold text-sm shadow-sm cursor-pointer"
              >
                {continuing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Loading...
                  </>
                ) : hasSession ? (
                  <>
                    Continue to Dashboard
                    <ArrowRight className="w-4 h-4" />
                  </>
                ) : (
                  <>
                    Continue to Sign In
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          )}

          {(status === 'expired' || status === 'invalid') && (
            <div className="space-y-5">
              <div
                role="alert"
                className={`flex items-start gap-3 rounded-xl border-2 p-5 ${
                  status === 'expired'
                    ? 'border-amber-200 bg-amber-50 text-amber-900'
                    : 'border-red-200 bg-red-50 text-red-900'
                }`}
              >
                {status === 'expired' ? (
                  <Clock className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" />
                )}
                <div>
                  <h2 className="text-lg font-extrabold">
                    {status === 'expired' ? 'Verification Link Expired' : 'Invalid Verification Link'}
                  </h2>
                  <p className="text-sm mt-1">{message}</p>
                </div>
              </div>

              <form onSubmit={handleResend} noValidate className="space-y-3 pt-2 border-t border-slate-200">
                <label htmlFor="callback-resend-email" className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Resend verification email
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="callback-resend-email"
                    type="email"
                    value={resendEmail}
                    onChange={(e) => setResendEmail(e.target.value)}
                    placeholder="Enter your registered email"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border-2 border-slate-200 focus:border-orange-500 text-sm text-slate-900 outline-none"
                  />
                </div>
                {resendError && (
                  <p className="text-xs font-medium text-red-600">{resendError}</p>
                )}
                {resendMessage && (
                  <p className="text-xs font-semibold text-emerald-700">{resendMessage}</p>
                )}
                <button
                  type="submit"
                  disabled={resending}
                  className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-60 text-white font-semibold text-sm cursor-pointer"
                >
                  {resending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Sending...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      Resend Verification Email
                    </>
                  )}
                </button>
              </form>

              <button
                type="button"
                onClick={onBackToLogin}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border-2 border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-sm cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                Back to Sign In
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
