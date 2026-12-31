import {
  CandlestickChart,
  Clock,
  Radar,
  Settings,
  TrendingUp,
} from 'lucide-react';

export type NavTab = 'QUOTES' | 'CHART' | 'TRADE' | 'HISTORY' | 'SETTINGS';

interface BottomNavProps {
  activeTab: NavTab;
  onChange: (tab: NavTab) => void;
}

const NAV_ITEMS: { id: NavTab; label: string; icon: typeof TrendingUp }[] = [
  { id: 'QUOTES', label: 'QUOTES', icon: TrendingUp },
  { id: 'CHART', label: 'CHART', icon: CandlestickChart },
  { id: 'TRADE', label: 'SCANNER', icon: Radar },
  { id: 'HISTORY', label: 'HISTORY', icon: Clock },
  { id: 'SETTINGS', label: 'SETTINGS', icon: Settings },
];

export function BottomNav({ activeTab, onChange }: BottomNavProps) {
  return (
    <nav
      aria-label="Primary terminal navigation"
      className="fixed bottom-0 left-0 right-0 z-50 backdrop-blur-md border-t pb-safe"
      style={{
        backgroundColor: 'rgba(0, 0, 0, 0.96)',
        borderColor: 'var(--border)',
      }}
    >
      <div className="max-w-7xl mx-auto grid grid-cols-5 h-16 px-1">
        {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onChange(id)}
              aria-current={active ? 'page' : undefined}
              className="relative flex flex-col items-center justify-center gap-1 min-h-[44px] my-1 mx-0.5 cursor-pointer select-none focus-visible:outline-none app-btn"
              style={
                active
                  ? {
                      backgroundColor: 'var(--accent)',
                      color: '#000000',
                      boxShadow: '0 0 18px var(--glow-color)',
                    }
                  : {
                      backgroundColor: 'transparent',
                      color: 'var(--text-muted)',
                    }
              }
            >
              <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.5 : 1.9} />
              <span
                className={`text-[10px] tracking-[0.07em] whitespace-nowrap leading-none ${
                  active ? 'font-bold' : 'font-medium'
                }`}
              >
                {label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
