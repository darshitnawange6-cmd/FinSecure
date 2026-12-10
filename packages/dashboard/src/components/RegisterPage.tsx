import { useState, type FormEvent } from 'react'
import {
  Shield, User, Mail, Lock, Eye, EyeOff, AlertCircle, CheckCircle2,
  ArrowLeft, ArrowRight, Loader2, Check, MailCheck, Send,
} from 'lucide-react'

interface Props {
  onRegister: (
    fullName: string,
    email: string,
    password: string,
  ) => Promise<{ email: string; requiresVerification: boolean }>
  onResendVerification: (email: string) => Promise<void>
  onGoToLogin: (prefillEmail?: string) => void
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function RegisterPage({ onRegister, onResendVerification, onGoToLogin }: Props) {
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [errors, setErrors] = useState<{
    fullName?: string
    email?: string
    password?: string
    confirmPassword?: string
  }>({})
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [verificationEmail, setVerificationEmail] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resending, setResending] = useState(false)
  const [resendStatus, setResendStatus] = useState<string | null>(null)
  const [resendError, setResendError] = useState<string | null>(null)

  const hasMinLength = password.length >= 8
  const hasLetter = /[A-Za-z]/.test(password)
  const hasNumber = /[0-9]/.test(password)

  const validate = (): boolean => {
    const nextErrors: typeof errors = {}
    const trimmedName = fullName.trim()
    const trimmedEmail = email.trim()

    if (!trimmedName) {
      nextErrors.fullName = 'Full name is required'
    } else if (trimmedName.length < 2) {
      nextErrors.fullName = 'Full name must be at least 2 characters'
    }

    if (!trimmedEmail) {
      nextErrors.email = 'Email address is required'
    } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
      nextErrors.email = 'Enter a valid email address'
      }

    if (!password) {
      nextErrors.password = 'Password is required'
    } else if (!hasMinLength || !hasLetter || !hasNumber) {
      nextErrors.password = 'Password must be at least 8 characters and include a letter and a number'
    }

    if (!confirmPassword) {
      nextErrors.confirmPassword = 'Please confirm your password'
    } else if (confirmPassword !== password) {
      nextErrors.confirmPassword = 'Passwords do not match'
    }

    setErrors(nextErrors)
    return Object.keys(nextErrors).length === 0
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setSubmitError(null)
    setResendStatus(null)
    setResendError(null)

    if (!validate()) return

    setSubmitting(true)
    try {
      const result = await onRegister(fullName.trim(), email.trim(), password)
      setVerificationEmail(result.email)
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to register account')
    } finally {
      setSubmitting(false)
    }
  }

  const handleResend = async () => {
    if (!verificationEmail) return
    setResending(true)
    setResendStatus(null)
    setResendError(null)
    try {
      await onResendVerification(verificationEmail)
      setResendStatus(`A new verification email was sent to ${verificationEmail}.`)
    } catch (err: unknown) {
      setResendError(err instanceof Error ? err.message : 'Unable to resend verification email')
    } finally {
      setResending(false)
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
                Intelligent Financial Security · Every Transaction. Every Wallet.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onGoToLogin(verificationEmail ?? undefined)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border-2 border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Sign In
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-lg bg-white border-2 border-slate-200 rounded-2xl p-8 shadow-sm animate-fade-in-up">
          {verificationEmail ? (
            <div className="space-y-5">
              <div className="mx-auto w-14 h-14 rounded-2xl bg-orange-50 border-2 border-orange-200 flex items-center justify-center">
                <MailCheck className="w-7 h-7 text-orange-600" />
              </div>

              <div className="text-center">
                <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">
                  Check your email to verify your account
                </h2>
                <p className="text-sm text-slate-600 mt-2">
                  We sent a verification link to{' '}
                  <span className="font-mono font-semibold text-slate-900">{verificationEmail}</span>.
                </p>
              </div>

              <div
                role="status"
                className="rounded-xl border-2 border-slate-200 bg-slate-50 p-4 text-xs text-slate-600 space-y-1.5"
              >
                <p className="font-semibold text-slate-800">Next steps:</p>
                <p>1. Open the confirmation email from Supabase Auth in your inbox (or spam folder).</p>
                <p>2. Click the verification link — it will redirect you back to FinSecure to confirm your account.</p>
                <p>3. Unverified accounts cannot access the protected dashboard or APIs.</p>
              </div>

              {resendStatus && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-xl border-2 border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
                >
                  <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  <span className="font-medium">{resendStatus}</span>
                </div>
              )}

              {resendError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border-2 border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
                >
                  <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  <span className="font-medium">{resendError}</span>
                </div>
              )}

              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => void handleResend()}
                  disabled={resending}
                  className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl border-2 border-orange-200 bg-orange-50 hover:bg-orange-100 disabled:opacity-60 text-orange-800 font-semibold text-sm cursor-pointer"
                >
                  {resending ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Resending verification email...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      Resend verification email
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onGoToLogin(verificationEmail)}
                  className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 text-white font-semibold text-sm shadow-sm cursor-pointer"
                >
                  Go to Sign In
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="mb-6">
                <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight">
                  Create your operator account
                </h2>
                <p className="text-sm text-slate-500 mt-1">
                  Register with your email to verify your identity and access FinSecure.
                </p>
              </div>

              {submitError && (
                <div
                  role="alert"
                  className="mb-5 flex items-start gap-2.5 rounded-xl border-2 border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
                >
                  <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                  <span className="font-medium">{submitError}</span>
                </div>
              )}

              <form onSubmit={handleSubmit} noValidate className="space-y-4">
                <div>
                  <label htmlFor="register-name" className="block text-sm font-semibold text-slate-700 mb-1.5">
                    Full name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="register-name"
                      name="fullName"
                      type="text"
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value)
                        if (errors.fullName) setErrors((prev) => ({ ...prev, fullName: undefined }))
                      }}
                      disabled={submitting}
                      placeholder="Priya Sharma"
                      aria-invalid={Boolean(errors.fullName)}
                      className={`w-full pl-10 pr-4 py-2.5 rounded-xl border-2 bg-white text-sm text-slate-900 placeholder:text-slate-400 outline-none ${
                        errors.fullName
                          ? 'border-red-300 focus:border-red-500'
                          : 'border-slate-200 focus:border-orange-500'
                      }`}
                    />
                  </div>
                  {errors.fullName && (
                    <p className="mt-1.5 text-xs font-medium text-red-600">{errors.fullName}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="register-email" className="block text-sm font-semibold text-slate-700 mb-1.5">
                    Email address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="register-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value)
                        if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }))
                      }}
                      disabled={submitting}
                      placeholder="priya@company.in"
                      aria-invalid={Boolean(errors.email)}
                      className={`w-full pl-10 pr-4 py-2.5 rounded-xl border-2 bg-white text-sm text-slate-900 placeholder:text-slate-400 outline-none ${
                        errors.email
                          ? 'border-red-300 focus:border-red-500'
                          : 'border-slate-200 focus:border-orange-500'
                      }`}
                    />
                  </div>
                  {errors.email && (
                    <p className="mt-1.5 text-xs font-medium text-red-600">{errors.email}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="register-password" className="block text-sm font-semibold text-slate-700 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="register-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value)
                        if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }))
                      }}
                      disabled={submitting}
                      placeholder="Create a strong password"
                      aria-invalid={Boolean(errors.password)}
                      className={`w-full pl-10 pr-11 py-2.5 rounded-xl border-2 bg-white text-sm text-slate-900 placeholder:text-slate-400 outline-none ${
                        errors.password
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
                  {errors.password && (
                    <p className="mt-1.5 text-xs font-medium text-red-600">{errors.password}</p>
                  )}

                  <div className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
                    <div className={`flex items-center gap-1 font-medium ${hasMinLength ? 'text-emerald-700' : 'text-slate-500'}`}>
                      <Check className={`w-3.5 h-3.5 ${hasMinLength ? 'opacity-100' : 'opacity-30'}`} />
                      8+ chars
                    </div>
                    <div className={`flex items-center gap-1 font-medium ${hasLetter ? 'text-emerald-700' : 'text-slate-500'}`}>
                      <Check className={`w-3.5 h-3.5 ${hasLetter ? 'opacity-100' : 'opacity-30'}`} />
                      1+ letter
                    </div>
                    <div className={`flex items-center gap-1 font-medium ${hasNumber ? 'text-emerald-700' : 'text-slate-500'}`}>
                      <Check className={`w-3.5 h-3.5 ${hasNumber ? 'opacity-100' : 'opacity-30'}`} />
                      1+ number
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="register-confirm-password" className="block text-sm font-semibold text-slate-700 mb-1.5">
                    Confirm password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="register-confirm-password"
                      name="confirmPassword"
                      type={showConfirmPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => {
                        setConfirmPassword(e.target.value)
                        if (errors.confirmPassword) {
                          setErrors((prev) => ({ ...prev, confirmPassword: undefined }))
                        }
                      }}
                      disabled={submitting}
                      placeholder="Re-enter your password"
                      aria-invalid={Boolean(errors.confirmPassword)}
                      className={`w-full pl-10 pr-11 py-2.5 rounded-xl border-2 bg-white text-sm text-slate-900 placeholder:text-slate-400 outline-none ${
                        errors.confirmPassword
                          ? 'border-red-300 focus:border-red-500'
                          : 'border-slate-200 focus:border-orange-500'
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((prev) => !prev)}
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700"
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {errors.confirmPassword && (
                    <p className="mt-1.5 text-xs font-medium text-red-600">{errors.confirmPassword}</p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full mt-2 flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm shadow-sm cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Creating Account...
                    </>
                  ) : (
                    <>
                      Create Account
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              <div className="mt-6 pt-5 border-t border-slate-200 text-center">
                <p className="text-sm text-slate-600">
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => onGoToLogin()}
                    disabled={submitting}
                    className="font-semibold text-orange-600 hover:text-orange-700 underline underline-offset-2 cursor-pointer"
                  >
                    Sign in
                  </button>
                </p>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  )
}
