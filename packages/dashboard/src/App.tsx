import { useState, useEffect } from 'react'
import { Shield, Loader2 } from 'lucide-react'
import { TopBar } from './components/TopBar'
import { TabNav, type Tab } from './components/TabNav'
import { SimulatorTab } from './components/SimulatorTab'
import { LiveDashboardTab } from './components/LiveDashboardTab'
import { ArchitectureTab } from './components/ArchitectureTab'
import { EIP7702Tab } from './components/EIP7702Tab'
import { AuditLogTab } from './components/AuditLogTab'
import { UPIMonitorTab } from './components/UPIMonitorTab'
import { LoginPage } from './components/LoginPage'
import { RegisterPage } from './components/RegisterPage'
import { AuthCallbackPage } from './components/AuthCallbackPage'
import { useWarden } from './hooks/useWarden'
import { useAuth, type AuthUser } from './hooks/useAuth'
import { formatDateTimeIST } from './lib/formatters'

type AuthRoute = 'login' | 'register' | 'callback'

function getAuthRouteFromPath(): AuthRoute {
  if (window.location.pathname === '/auth/callback') return 'callback'
  if (window.location.pathname === '/register') return 'register'
  return 'login'
}

interface DashboardProps {
  user: AuthUser
  onLogout: () => Promise<void>
  loggingOut: boolean
}

function AuthenticatedDashboard({ user, onLogout, loggingOut }: DashboardProps) {
  const [activeTab, setActiveTab] = useState<Tab>('UPI Monitoring')

  const {
    agents, stats, auditLog, loading, error, lastUpdate,
    walletInfo, contractInfo, apiMode, pollingPaused, retryingInMs,
    simulateTransaction, resolveSimulatedPayment, updatePolicy,
    freezeAgent, unfreezeAgent, retryNow,
  } = useWarden(null, true)

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <TopBar
        connected={!error}
        user={user}
        onLogout={onLogout}
        loggingOut={loggingOut}
        networkName={apiMode?.networkName ?? 'Polygon Amoy'}
        chainId={apiMode?.chainId ?? 80002}
        mode={apiMode?.mode ?? 'simulated'}
      />
      <TabNav active={activeTab} onChange={setActiveTab} />

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {error && (
          <div role="alert" className="mb-6 bg-red-50 border border-red-200 text-red-900 rounded-xl px-4 py-3 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="font-semibold">Unable to reach FinSecure API: {error}</p>
              <p className="text-[11px] sm:text-xs text-red-700">
                {pollingPaused
                  ? 'Automatic retries paused to avoid unnecessary requests. Click Retry once the backend/configuration is ready.'
                  : retryingInMs
                    ? `Retrying with backoff in ${Math.round(retryingInMs / 1000)}s...`
                    : 'Attempting to reconnect...'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void retryNow()}
              className="px-3 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold transition-colors shrink-0"
            >
              Retry Now
            </button>
          </div>
        )}

        {activeTab === 'UPI Monitoring' && (
          <UPIMonitorTab />
        )}

        {activeTab === 'Wallet Security' && (
          <SimulatorTab
            onSimulate={simulateTransaction}
            onResolveApproval={resolveSimulatedPayment}
            auditLog={auditLog}
            agents={agents}
            loading={loading}
          />
        )}

        {activeTab === 'Agent Management' && (
          <LiveDashboardTab
            agents={agents}
            stats={stats}
            auditLog={auditLog}
            loading={loading}
            walletInfo={walletInfo}
            contractInfo={contractInfo}
            onFreeze={freezeAgent}
            onUnfreeze={unfreezeAgent}
            onSimulate={simulateTransaction}
            onUpdatePolicy={updatePolicy}
          />
        )}

        {activeTab === 'Audit Logs' && (
          <AuditLogTab
            auditLog={auditLog}
            loading={loading}
            explorerBaseUrl={apiMode?.explorerUrl ?? 'https://amoy.polygonscan.com'}
          />
        )}

        {activeTab === 'Architecture' && (
          <ArchitectureTab />
        )}

        {activeTab === 'EIP-7702' && (
          <EIP7702Tab />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4">
          <div className="flex flex-col md:flex-row items-center justify-between gap-2 sm:gap-3">
            <div className="text-center md:text-left">
              <p className="text-xs text-slate-500 font-mono">
                FinSecure — Intelligent Financial Security | Every Transaction. Every Wallet. · Polygon Amoy Testnet (Chain ID: {apiMode?.chainId ?? 80002})
              </p>
              <p className="text-xs text-slate-400 mt-0.5 font-mono">
                PolicyDelegate: 0xB408...e8d0 | On-chain USDT &amp; off-chain INR demo kept separate
              </p>
            </div>
            <div className="text-xs text-slate-400 font-mono">
              Last sync: {formatDateTimeIST(lastUpdate)} | {pollingPaused ? 'Polling paused' : retryingInMs ? `Retry in ${Math.round(retryingInMs / 1000)}s` : 'Polling 5s'}
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}

export default function App() {
  const { user, checkingSession, login, register, resendVerification, logout, refreshSession } = useAuth()
  const [authRoute, setAuthRoute] = useState<AuthRoute>(getAuthRouteFromPath)
  const [prefillEmail, setPrefillEmail] = useState('')
  const [verifiedBanner, setVerifiedBanner] = useState<string | null>(null)
  const [loggingOut, setLoggingOut] = useState(false)

  useEffect(() => {
    const onPopState = () => {
      if (window.location.pathname === '/auth/callback') {
        setAuthRoute('callback')
        return
      }
      if (!user) {
        setAuthRoute(getAuthRouteFromPath())
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [user])

  useEffect(() => {
    if (checkingSession || authRoute === 'callback') return
    if (user) {
      if (window.location.pathname === '/login' || window.location.pathname === '/register') {
        window.history.replaceState(null, '', '/')
      }
    } else {
      const targetPath = authRoute === 'register' ? '/register' : '/login'
      if (window.location.pathname !== targetPath) {
        window.history.replaceState(null, '', targetPath)
      }
    }
  }, [user, checkingSession, authRoute])

  const navigateAuth = (route: AuthRoute) => {
    setAuthRoute(route)
    const targetPath = route === 'callback'
      ? '/auth/callback'
      : route === 'register'
        ? '/register'
        : '/login'
    if (window.location.pathname !== targetPath) {
      window.history.pushState(null, '', targetPath)
    }
  }

  const handleLogout = async () => {
    setLoggingOut(true)
    try {
      await logout()
      setVerifiedBanner(null)
      setPrefillEmail('')
      navigateAuth('login')
    } finally {
      setLoggingOut(false)
    }
  }

  if (authRoute === 'callback') {
    return (
      <AuthCallbackPage
        onResendVerification={resendVerification}
        onVerifiedContinue={async (hasSession, verifiedEmail) => {
          if (hasSession) {
            await refreshSession()
            setAuthRoute('login')
            window.history.replaceState(null, '', '/')
            return
          }
          if (verifiedEmail) setPrefillEmail(verifiedEmail)
          setVerifiedBanner('Your email is verified! Please sign in to continue.')
          navigateAuth('login')
        }}
        onBackToLogin={() => {
          setVerifiedBanner(null)
          navigateAuth('login')
        }}
      />
    )
  }

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
        <div className="bg-white border-2 border-slate-200 rounded-2xl p-8 flex flex-col items-center gap-3 shadow-sm">
          <div className="bg-orange-600 rounded-xl p-3 shadow-sm">
            <Shield className="w-7 h-7 text-white" strokeWidth={2.5} />
          </div>
          <div className="flex items-center gap-2 text-slate-700 font-semibold text-sm">
            <Loader2 className="w-4 h-4 animate-spin text-orange-600" />
            Verifying FinSecure session...
          </div>
          <p className="text-[11px] text-slate-400 font-mono">
            Intelligent Financial Security · Every Transaction. Every Wallet.
          </p>
        </div>
      </div>
    )
  }

  if (!user) {
    if (authRoute === 'register') {
      return (
        <RegisterPage
          onRegister={register}
          onResendVerification={resendVerification}
          onGoToLogin={(email) => {
            if (email) setPrefillEmail(email)
            setVerifiedBanner(null)
            navigateAuth('login')
          }}
        />
      )
    }

    return (
      <LoginPage
        onLogin={login}
        onResendVerification={resendVerification}
        onGoToRegister={() => {
          setVerifiedBanner(null)
          navigateAuth('register')
        }}
        initialEmail={prefillEmail}
        verifiedBanner={verifiedBanner}
      />
    )
  }

  return (
    <AuthenticatedDashboard
      user={user}
      onLogout={handleLogout}
      loggingOut={loggingOut}
    />
  )
}
