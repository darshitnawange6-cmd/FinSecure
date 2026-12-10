import { useState, useEffect, type FormEvent } from 'react'
import {
  Shield, Mail, Lock, Eye, EyeOff, AlertCircle, CheckCircle2,
  ArrowRight, Loader2, ShieldCheck, KeyRound, Activity, Send,
} from 'lucide-react'
import { AuthFlowError } from '../hooks/useAuth'

interface Props {
  onLogin: (email: string, password: string) => Promise<unknown>
  onResendVerification: (email: string) => Promise<void>
  onGoToRegister: () => void
  initialEmail?: string
  verifiedBanner?: string | null
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function LoginPage({
  onLogin,
  onResendVerification,
  onGoToRegister,
  initialEmail = '',
  verifiedBanner = null,
}: Props) {
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [needsVerification, setNeedsVerification] = useState(false)
  const [resending, setResending] = useState(false)
  const [resendSuccess, setResendSuccess] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (initialEmail) {
      setEmail(initialEmail)
    }
  }, [initialEmail])

  const validate = (): boolean => {
    let valid = true
    const trimmedEmail = email.trim()

    if (!trimmedEmail) {
      setEmailError('Email address is required')
      valid = false
    } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setEmailError('Enter a valid email address')
      valid = false
    } else {
      setEmailError(null)
    }

    if (!password) {
      setPasswordError('Password is required')
      valid = false
    } else {
      setPasswordError(null)
    }

    return valid
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setSubmitError(null)
    setResendSuccess(null)
    setNeedsVerification(false)

    if (!validate()) return

    setSubmitting(true)
    try {
      await onLogin(email.trim(), password)
    } catch (err: unknown) {
      if (err instanceof AuthFlowError && err.code === 'EMAIL_NOT_CONFIRMED') {
        setNeedsVerification(true)
      }
      setSubmitError(err instanceof Error ? err.message : 'Unable to sign in')
    } finally {
      setSubmitting(false)
    }
  }

  const handleResend = async () => {
    const trimmed = email.trim()
    if (!trimmed || !EMAIL_PATTERN.test(trimmed)) {
      setEmailError('Enter a valid email address first')
      return
    }

    setResending(true)
    setResendSuccess(null)
    try {
      await onResendVerification(trimmed)
      setResendSuccess(`Verification email resent to ${trimmed}. Check your inbox.`)
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to resend verification email')
    } finally {
      setResending(false)
    }
  }

  const busy = submitting || resending

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="bg-white border-b-2 border-slate-200">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="bg-orange-600 rounded-xl p-2.5 shadow-sm">
              <Shield className="w-6 h-6 text-white" strokeWidth={2.5} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-extrabold text-slate-900 tracking-tight leading-none">
                  FinSecure
                </h1>
                <span className="text-[11px] font-mono font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-orange-50 text-orange-700 border border-orange-200">
                  Command Console
                </span>
              </div>
              <p className="text-xs text-slate-500 font-medium mt-1">
                Intelligent Financial Security · Every Transaction. Every Wallet.
              </p>
            </div>
          </div>

          <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg border-2 border-slate-200 bg-slate-50">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span className="text-xs font-semibold text-slate-700">Supabase Verified Auth</span>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <section className="lg:col-span-5 bg-white border-2 border-slate-200 rounded-2xl p-8 flex flex-col justify-between shadow-sm">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-orange-50 border border-orange-200 text-orange-700 text-xs font-semibold mb-5">
                <ShieldCheck className="w-4 h-4" />
                Operator Access Control
              </div>
              <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight leading-snug">
                Policy-enforced AI wallet governance, protected at every layer.
              </h2>
              <p className="text-sm text-slate-600 mt-3 leading-relaxed">
                Sign in with your verified account to monitor agent spending, run policy simulations, inspect audit trails, and trigger emergency freezes.
              </p>

              <div className="mt-8 space-y-4">
                <div className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="p-2 rounded-lg bg-orange-100 text-orange-700 shrink-0">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900">Verified Token Auth</p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Email-confirmed Supabase Auth sessions verified server-side via Bearer JWTs on every API call.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="p-2 rounded-lg bg-emerald-100 text-emerald-700 shrink-0">
                    <Activity className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900">19-Rule Guardrails + EIP-7702</p>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Full access to UPI Monitoring (Demo), Wallet Security (Polygon Amoy), Agent Management, and Audit Logs.
                    </p>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-8 pt-5 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500 font-mono">
              <span>FinSecure · Auth</span>
              <span>Polygon Amoy + WDK</span>
            </div>
          </section>

          <section className="lg:col-span-7 bg-white border-2 border-slate-200 rounded-2xl p-8 shadow-sm animate-fade-in-up">
            <div className="mb-6">
              <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">
                Sign in to FinSecure
              </h2>
              <p className="text-sm text-slate-500 mt-1">
                Enter your verified email and password to access the policy dashboard.
              </p>
            </div>

            {verifiedBanner && (
              <div
                role="status"
                className="mb-5 flex items-start gap-2.5 rounded-xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
              >
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">{verifiedBanner}</p>
                  <p className="text-xs text-emerald-700 mt-0.5">
                    Sign in below with your verified credentials.
                  </p>
                </div>
              </div>
            )}

            {resendSuccess && (
              <div
                role="status"
                className="mb-5 flex items-start gap-2.5 rounded-xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
              >
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <span className="font-medium">{resendSuccess}</span>
              </div>
            )}

            {submitError && (
              <div
                role="alert"
                className="mb-5 rounded-xl border-2 border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 space-y-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  <span className="font-medium">{submitError}</span>
                </div>
                {needsVerification && (
                  <div className="pl-7">
                    <button
                      type="button"
                      onClick={() => void handleResend()}
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-300 bg-white hover:bg-red-100 disabled:opacity-60 text-xs font-bold text-red-800 cursor-pointer"
                    >
                      {resending ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          Sending verification email...
                        </>
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5" />
                          Resend verification email
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate className="space-y-5">
              <div>
                <label htmlFor="login-email" className="block text-sm font-semibold text-slate-700 mb-1.5">
                  Email address
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      if (emailError) setEmailError(null)
                    }}
                    disabled={busy}
                    placeholder="operator@company.in"
                    aria-invalid={Boolean(emailError)}
                    className={`w-full pl-10 pr-4 py-2.5 rounded-xl border-2 bg-white text-sm text-slate-900 placeholder:text-slate-400 outline-none ${
                      emailError
                        ? 'border-red-300 focus:border-red-500'
                        : 'border-slate-200 focus:border-orange-500'
                    }`}
                  />
                </div>
                {emailError && (
                  <p className="mt-1.5 text-xs font-medium text-red-600">{emailError}</p>
                )}
              </div>

              <div>
                <label htmlFor="login-password" className="block text-sm font-semibold text-slate-700 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      if (passwordError) setPasswordError(null)
                    }}
                    disabled={busy}
                    placeholder="Enter your password"
                    aria-invalid={Boolean(passwordError)}
                    className={`w-full pl-10 pr-11 py-2.5 rounded-xl border-2 bg-white text-sm text-slate-900 placeholder:text-slate-400 outline-none ${
                      passwordError
                        ? 'border-red-300 focus:border-red-500'
                        : 'border-slate-200 focus:border-orange-500'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {passwordError && (
                  <p className="mt-1.5 text-xs font-medium text-red-600">{passwordError}</p>
                )}
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm shadow-sm cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Signing in...
                  </>
                ) : (
                  <>
                    Sign In
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-sm text-slate-600">
                New to FinSecure?{' '}
                <button
                  type="button"
                  onClick={onGoToRegister}
                  disabled={busy}
                  className="font-semibold text-orange-600 hover:text-orange-700 underline underline-offset-2 cursor-pointer"
                >
                  Create an account
                </button>
              </p>
            </div>
          </section>
        </div>
      </main>
    </div>
  )
}
