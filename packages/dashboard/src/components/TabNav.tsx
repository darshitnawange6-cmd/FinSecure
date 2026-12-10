export type Tab =
  | 'UPI Monitoring'
  | 'Wallet Security'
  | 'Agent Management'
  | 'Audit Logs'
  | 'Architecture'
  | 'EIP-7702'

interface TabItem {
  id: Tab
  label: string
  badge?: string
  badgeClass?: string
}

const TABS: TabItem[] = [
  {
    id: 'UPI Monitoring',
    label: 'UPI Monitoring',
    badge: 'Synthetic Demo',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
  },
  {
    id: 'Wallet Security',
    label: 'Wallet Security',
    badge: 'Polygon Amoy',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
  },
  {
    id: 'Agent Management',
    label: 'Agent Management',
    badge: 'Freeze & Caps',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  {
    id: 'Audit Logs',
    label: 'Audit Logs',
    badge: 'IST',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
  },
  { id: 'Architecture', label: 'Architecture' },
  { id: 'EIP-7702', label: 'EIP-7702' },
]

interface Props {
  active: Tab
  onChange: (tab: Tab) => void
}

export function TabNav({ active, onChange }: Props) {
  return (
    <nav aria-label="Dashboard sections" className="bg-white border-b-2 border-slate-200">
      <div className="max-w-7xl mx-auto px-2 sm:px-6 flex overflow-x-auto">
        {TABS.map(tab => {
          const isActive = active === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onChange(tab.id)}
              className={`shrink-0 lg:flex-1 px-3.5 sm:px-4 py-3 text-xs sm:text-sm font-semibold border-b-[3px] transition-colors outline-none whitespace-nowrap flex items-center justify-center gap-1.5 cursor-pointer ${
                isActive
                  ? 'text-orange-600 border-orange-500 bg-orange-50/50'
                  : 'text-slate-500 border-transparent hover:text-slate-800 hover:bg-slate-50'
              }`}
            >
              <span>{tab.label}</span>
              {tab.badge && (
                <span className={`hidden sm:inline-block text-[10px] font-mono font-bold px-1.5 py-0.5 rounded border ${tab.badgeClass}`}>
                  {tab.badge}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </nav>
  )
}
