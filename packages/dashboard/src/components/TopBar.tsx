import { Shield, ExternalLink, LogOut, UserCheck } from 'lucide-react'
import type { AuthUser } from '../hooks/useAuth'

const POLICY_DELEGATE = '0xB40881D3066134514e9ec4CD0B848C49ba7Fe8d0'
const AMOY_EXPLORER = 'https://amoy.polygonscan.com'

interface Props {
  connected: boolean
  user: AuthUser
  onLogout: () => Promise<void>
  loggingOut?: boolean
  networkName?: string
  chainId?: number
  mode?: 'live' | 'simulated'
}

export function TopBar({
  connected,
  user,
  onLogout,
  loggingOut = false,
  networkName = 'Polygon Amoy',
  chainId = 80002,
  mode = 'simulated',
}: Props) {
  return (
    <header className="bg-white border-b-2 border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          {/* Left: Logo + Name */}
          <div className="flex items-center gap-3">
            <div className="bg-orange-600 rounded-xl p-2 sm:p-2.5 shadow-sm">
              <Shield className="w-6 h-6 sm:w-7 sm:h-7 text-white" strokeWidth={2.5} />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight leading-none">
                FinSecure
              </h1>
              <p className="text-xs text-slate-500 font-medium mt-0.5">
                Intelligent Financial Security <span className="hidden sm:inline">· Every Transaction. Every Wallet.</span>
              </p>
            </div>
          </div>

          {/* Right: Network + Contract + User & Logout */}
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3.5 ml-auto">
            <div className="flex items-center gap-2 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-lg border-2 border-purple-200 bg-purple-50/70">
              {connected ? (
                <span className="relative flex h-2.5 w-2.5 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                </span>
              ) : (
                <span className="h-2.5 w-2.5 rounded-full bg-red-500 shrink-0" />
              )}
              <span className="text-xs sm:text-sm text-purple-950 font-semibold whitespace-nowrap">
                {networkName}
              </span>
              <span className="hidden sm:inline-block text-[10px] font-mono px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 border border-purple-200">
                #{chainId} · {mode.toUpperCase()}
              </span>
            </div>

            <div className="hidden md:block text-right">
              <p className="text-xs text-slate-500 font-mono leading-tight">
                {POLICY_DELEGATE.slice(0, 6)}...{POLICY_DELEGATE.slice(-4)}
              </p>
              <a
                href={`${AMOY_EXPLORER}/address/${POLICY_DELEGATE}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-orange-600 hover:text-orange-700 font-semibold inline-flex items-center gap-1"
              >
                PolygonScan <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            <div className="flex items-center gap-2 pl-2.5 sm:pl-3 border-l-2 border-slate-200">
              <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200">
                <UserCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                <div className="leading-tight">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-slate-800">{user.fullName}</span>
                    <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                      VERIFIED
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">{user.email}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void onLogout()}
                disabled={loggingOut}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-lg border-2 border-slate-200 bg-white hover:bg-red-50 hover:border-red-200 hover:text-red-700 disabled:opacity-60 text-xs font-bold text-slate-700 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                {loggingOut ? 'Signing out...' : 'Logout'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>
  )
}
