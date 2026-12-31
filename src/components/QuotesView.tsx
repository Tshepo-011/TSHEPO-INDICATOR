import { useMemo, useState } from 'react';
import { Search, TrendingDown, TrendingUp, AlertTriangle } from 'lucide-react';
import {
  CATEGORIES,
  formatPrice,
  type MarketCategory,
  type QuoteData,
} from '../shared/markets.ts';

interface QuotesViewProps {
  quotes: QuoteData[];
  loading: boolean;
  connectionStatus: 'CONNECTED' | 'DISCONNECTED' | 'CONNECTING';
  lastUpdated: string | null;
  provider: string;
  onRefresh: () => void;
  onSelectPair: (symbol: string) => void;
  onAnalyzePair: (symbol: string) => void;
}

export function QuotesView({
  quotes,
  loading,
  connectionStatus,
  lastUpdated,
  provider,
  onRefresh,
  onSelectPair,
  onAnalyzePair,
}: QuotesViewProps) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<MarketCategory>('ALL');

  const filteredQuotes = useMemo(() => {
    const q = search.trim().toUpperCase();
    return quotes.filter((item) => {
      const catOk = category === 'ALL' || item.category === category;
      const searchOk =
        !q ||
        item.symbol.toUpperCase().includes(q) ||
        item.name.toUpperCase().includes(q) ||
        item.category.toUpperCase().includes(q);
      return catOk && searchOk;
    });
  }, [quotes, search, category]);

  const liveCount = useMemo(
    () => quotes.filter((q) => q.status === 'LIVE' || q.status === 'DELAYED').length,
    [quotes]
  );

  const formattedTime = lastUpdated
    ? new Date(lastUpdated).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '—';

  return (
    <div className="space-y-4">
      {/* Page Title Bar */}
      <div
        className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b pb-4"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="space-y-1">
          <div className="flex items-center gap-3 flex-wrap">
            <h1
              className="text-2xl sm:text-3xl font-bold tracking-tight accent-text-glow"
              style={{ color: 'var(--accent)' }}
            >
              MARKET WATCH
            </h1>
            {connectionStatus === 'CONNECTED' ? (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] font-bold tracking-[0.12em] whitespace-nowrap border"
                style={{
                  borderColor: 'var(--accent)',
                  color: 'var(--accent)',
                  backgroundColor: 'var(--card)',
                }}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full animate-pulse"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
                LIVE
              </span>
            ) : connectionStatus === 'CONNECTING' ? (
              <span
                className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold tracking-[0.12em] border"
                style={{
                  borderColor: 'var(--border)',
                  color: 'var(--text-muted)',
                  backgroundColor: 'var(--card)',
                }}
              >
                SYNCING
              </span>
            ) : (
              <span
                className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold tracking-[0.12em] border"
                style={{
                  borderColor: 'var(--negative)',
                  color: 'var(--negative)',
                  backgroundColor: 'rgba(255, 51, 79, 0.1)',
                }}
              >
                DATA UNAVAILABLE
              </span>
            )}
          </div>
          <p className="hidden text-xs tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {provider || 'Real market feed'} · {liveCount}/{quotes.length || 18} active · Updated {formattedTime}
          </p>
        </div>

      </div>

      {/* Search Bar */}
      <div className="relative">
        <Search
          className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
          style={{ color: 'var(--text-muted)' }}
          aria-hidden="true"
        />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search pairs (EURUSD, XAUUSD, BTCUSD, ZAR...)"
          aria-label="Search trading pairs"
          className="theme-input w-full h-11 pl-10 pr-4 text-sm"
        />
      </div>

      {/* Category Filters */}
      <div
        className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1"
        role="tablist"
        aria-label="Instrument categories"
      >
        {CATEGORIES.map((cat) => {
          const active = category === cat;
          return (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setCategory(cat)}
              className={`px-3.5 py-2 min-h-[38px] text-[11px] font-bold tracking-[0.08em] whitespace-nowrap shrink-0 cursor-pointer ${
                active ? 'app-btn-primary' : 'app-btn-ghost'
              }`}
            >
              {cat}
            </button>
          );
        })}
      </div>

      {/* Pair Rows List */}
      {loading && quotes.length === 0 ? (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 9 }).map((_, idx) => (
            <div
              key={idx}
              className="terminal-card px-4 py-3 h-[58px] animate-pulse flex items-center justify-between gap-3"
            >
              <div className="space-y-1.5">
                <div className="h-3.5 w-20 rounded" style={{ backgroundColor: 'var(--border)' }} />
                <div className="h-2.5 w-36 rounded" style={{ backgroundColor: 'var(--card-hover)' }} />
              </div>
              <div className="h-4 w-20 rounded" style={{ backgroundColor: 'var(--border)' }} />
            </div>
          ))}
        </div>
      ) : filteredQuotes.length === 0 ? (
        <div className="terminal-card p-8 text-center space-y-3">
          <p className="text-sm font-semibold" style={{ color: 'var(--text-bright)' }}>
            No instruments match &ldquo;{search}&rdquo;
          </p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setCategory('ALL');
            }}
            className="app-btn-primary px-4 py-2 text-xs font-bold tracking-wider cursor-pointer"
          >
            SHOW ALL PAIRS
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {filteredQuotes.map((item) => {
            const isUnavailable = item.status === 'DATA UNAVAILABLE' || item.price === null;
            const isPositive = (item.changePercent ?? 0) > 0;
            const isNegative = (item.changePercent ?? 0) < 0;

            return (
              <div
                key={item.symbol}
                role="button"
                tabIndex={0}
                onClick={() => onSelectPair(item.symbol)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectPair(item.symbol);
                  }
                }}
                className="terminal-card terminal-card-interactive px-3.5 py-2.5 sm:px-4 sm:py-3 flex items-center justify-between gap-3 text-left cursor-pointer"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className="text-sm sm:text-base font-bold tracking-wide whitespace-nowrap"
                      style={{ color: 'var(--accent)' }}
                    >
                      {item.symbol}
                    </span>
                    <span
                      className="hidden sm:inline text-[10px] tracking-wider whitespace-nowrap"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {item.category}
                    </span>
                  </div>
                  <p
                    className="text-[11px] sm:text-xs font-sans truncate"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {item.name}
                  </p>
                </div>

                <div className="text-right shrink-0 min-w-[76px]">
                  {isUnavailable ? (
                    <div
                      className="inline-flex items-center justify-end gap-1 text-[11px] font-bold"
                      style={{ color: 'var(--negative)' }}
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      N/A
                    </div>
                  ) : (
                    <div
                      className="text-sm sm:text-base font-bold tracking-tight tabular-nums leading-tight"
                      style={{ color: 'var(--text-bright)' }}
                    >
                      {formatPrice(item.price, item.decimals)}
                    </div>
                  )}
                  <div
                    className="inline-flex items-center justify-end gap-1 text-[11px] font-semibold tabular-nums"
                    style={{
                      color: isUnavailable
                        ? 'var(--text-muted)'
                        : isPositive
                          ? 'var(--accent)'
                          : isNegative
                            ? 'var(--negative)'
                            : 'var(--text-muted)',
                    }}
                  >
                    {!isUnavailable && isPositive && <TrendingUp className="w-3 h-3" />}
                    {!isUnavailable && isNegative && <TrendingDown className="w-3 h-3" />}
                    {isUnavailable
                      ? 'UNAVAILABLE'
                      : item.changePercent !== null
                        ? `${isPositive ? '+' : ''}${item.changePercent.toFixed(2)}%`
                        : '0.00%'}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
