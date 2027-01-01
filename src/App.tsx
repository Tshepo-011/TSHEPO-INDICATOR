import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  auth,
  signOutUser,
  testFirestoreConnection,
} from './lib/firebase.ts';
import {
  DEFAULT_PREFERENCES,
  deleteSavedSignal,
  fetchUserSignals,
  loadTerminalPreferences,
  saveSignalToHistory,
  saveTerminalPreferences,
  updateSignalStatus,
  type SavedSignal,
  type TerminalPreferences,
} from './lib/firestoreService.ts';
import {
  INSTRUMENTS,
  type QuoteData,
  type SignalStatus,
  type Timeframe,
  type TradeAnalysisResult,
} from './shared/markets.ts';
import { applyThemeAndShape, type TradingStyle } from './shared/themes.ts';
import { TopHeader } from './components/TopHeader.tsx';
import { BottomNav, type NavTab } from './components/BottomNav.tsx';
import { QuotesView } from './components/QuotesView.tsx';
import { ChartView } from './components/ChartView.tsx';
import { TradeView } from './components/TradeView.tsx';
import { HistoryView } from './components/HistoryView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { FundamentalsView } from './components/FundamentalsView.tsx';
import { AuthModal } from './components/AuthModal.tsx';
import { registerPushServiceWorker } from './lib/pushNotifications.ts';

const PREFS_CACHE_KEY = 'tshepo_indicator_prefs_v3';

function readCachedPrefs(): TerminalPreferences {
  try {
    const raw = window.localStorage.getItem(PREFS_CACHE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw);
    const merged = { ...DEFAULT_PREFERENCES, ...parsed };
    if (!Array.isArray(merged.selectedStrategies) || merged.selectedStrategies.length === 0) {
      merged.selectedStrategies = ['AI Strategy'];
    }
    return merged;
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function buildInitialQuotes(): QuoteData[] {
  const nowIso = new Date().toISOString();
  return INSTRUMENTS.map((inst) => ({
    symbol: inst.symbol,
    name: inst.name,
    category: inst.category,
    decimals: inst.decimals,
    price: null,
    bid: null,
    ask: null,
    previousClose: null,
    change: null,
    changePercent: null,
    high24h: null,
    low24h: null,
    volume: null,
    source: 'Syncing...',
    status: 'DATA UNAVAILABLE',
    updatedAt: nowIso,
  }));
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'fundamentals' ? 'SETTINGS' : 'QUOTES';
  });
  const [showFundamentals, setShowFundamentals] = useState<boolean>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view') === 'fundamentals';
  });
  const [prefs, setPrefs] = useState<TerminalPreferences>(readCachedPrefs);
  const [selectedSymbol, setSelectedSymbol] = useState<string>(() => readCachedPrefs().defaultPair);
  const [selectedTimeframe, setSelectedTimeframe] = useState<Timeframe>(
    () => readCachedPrefs().defaultTimeframe
  );

  const [quotes, setQuotes] = useState<QuoteData[]>(buildInitialQuotes);
  const [quotesLoading, setQuotesLoading] = useState<boolean>(true);
  const [connectionStatus, setConnectionStatus] = useState<
    'CONNECTED' | 'DISCONNECTED' | 'CONNECTING'
  >('CONNECTING');
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [provider, setProvider] = useState<string>('Yahoo Finance / Coinbase Exchange');

  const [analysis, setAnalysis] = useState<TradeAnalysisResult | null>(null);
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [autoTriggerTrade, setAutoTriggerTrade] = useState<boolean>(false);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [authModalReason, setAuthModalReason] = useState<string | undefined>(undefined);
  const [signals, setSignals] = useState<SavedSignal[]>([]);
  const [signalsLoading, setSignalsLoading] = useState<boolean>(false);

  const [toast, setToast] = useState<{ text: string; tone: 'green' | 'red' } | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((text: string, tone: 'green' | 'red' = 'green') => {
    setToast({ text, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  // Apply active theme & global button shape across the entire app
  useEffect(() => {
    applyThemeAndShape(prefs.theme, prefs.buttonShape);
    try {
      window.localStorage.setItem(PREFS_CACHE_KEY, JSON.stringify(prefs));
    } catch {
      // Ignore storage quota issues
    }
  }, [prefs]);

  useEffect(() => {
    registerPushServiceWorker().catch(() => {
      // Ignore if push/SW unavailable in restricted browser context
    });

    const params = new URLSearchParams(window.location.search);
    if (params.get('view') === 'fundamentals') {
      window.history.replaceState({}, '', window.location.pathname);
    }

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'OPEN_FUNDAMENTALS') {
        setActiveTab('SETTINGS');
        setShowFundamentals(true);
      }
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
      return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    }
    return undefined;
  }, []);

  useEffect(() => {
    testFirestoreConnection();
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser) {
        try {
          const remotePrefs = await loadTerminalPreferences(nextUser.uid);
          if (remotePrefs) {
            setPrefs(remotePrefs);
            setSelectedSymbol(remotePrefs.defaultPair);
            setSelectedTimeframe(remotePrefs.defaultTimeframe);
          }
        } catch (err) {
          console.error('Failed loading remote preferences:', err);
        }
        setSignalsLoading(true);
        try {
          const list = await fetchUserSignals(nextUser.uid);
          setSignals(list);
        } catch (err) {
          console.error('Failed loading signal history:', err);
        } finally {
          setSignalsLoading(false);
        }
      } else {
        setSignals([]);
      }
    });
    return () => unsub();
  }, []);

  const quotesInFlightRef = useRef(false);
  const fetchQuotes = useCallback(async (silent = false) => {
    if (quotesInFlightRef.current) return;
    quotesInFlightRef.current = true;
    if (!silent) setQuotesLoading(true);
    try {
      const res = await fetch('/api/quotes', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        setConnectionStatus('DISCONNECTED');
        return;
      }
      const data = await res.json();
      if (!Array.isArray(data.quotes) || data.quotes.length === 0) {
        setConnectionStatus('DISCONNECTED');
        return;
      }
      setQuotes(data.quotes);
      setProvider(data.provider || 'TradingView Live / Coinbase Exchange');
      setLastUpdated(data.updatedAt || new Date().toISOString());
      const anyLive = data.quotes.some(
        (q: QuoteData) => q.status === 'LIVE' || q.status === 'DELAYED'
      );
      setConnectionStatus(anyLive ? 'CONNECTED' : 'DISCONNECTED');
    } catch {
      setConnectionStatus('DISCONNECTED');
    } finally {
      quotesInFlightRef.current = false;
      if (!silent) setQuotesLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchQuotes(false);
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchQuotes(true);
    }, 1000);
    return () => window.clearInterval(id);
  }, [fetchQuotes]);

  const activeQuote = useMemo(
    () => quotes.find((q) => q.symbol === selectedSymbol),
    [quotes, selectedSymbol]
  );

  // Update prefs immediately and auto-persist when signed in (debounced)
  const saveTimerRef = useRef<number | null>(null);
  const handleUpdatePrefs = useCallback(
    (partial: Partial<TerminalPreferences>) => {
      setPrefs((prev) => {
        const next = { ...prev, ...partial };
        if (user) {
          if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = window.setTimeout(() => {
            saveTerminalPreferences(user.uid, next).catch((err) =>
              console.error('Auto-save prefs error:', err)
            );
          }, 1200);
        }
        return next;
      });
    },
    [user]
  );

  const handleSavePrefsToCloud = useCallback(async () => {
    if (!user) return;
    await saveTerminalPreferences(user.uid, prefs);
    showToast('Settings saved to Firebase');
  }, [user, prefs, showToast]);

  const handleRunAnalysis = useCallback(
    async (symbol: string, timeframe: Timeframe, overrideStyle?: TradingStyle) => {
      const effectiveStyle = overrideStyle ?? prefs.tradingStyle;
      setAnalyzing(true);
      setAnalysisError(null);
      try {
        const res = await fetch('/api/analysis', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            symbol,
            timeframe,
            tradingStyle: effectiveStyle,
            riskRewardTarget: prefs.riskRewardTarget,
            selectedStrategies: prefs.selectedStrategies,
            chartContext: `TradingView Advanced Chart (${symbol}, ${timeframe})`,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          setAnalysisError(data.error || 'Analysis failed');
          showToast(data.error || 'Analysis failed', 'red');
          return;
        }
        const result = data as TradeAnalysisResult;
        const resolvedStyle: TradingStyle = result.tradingStyle
          ? (result.tradingStyle as TradingStyle)
          : effectiveStyle;
        const resultWithStyle: TradeAnalysisResult = {
          ...result,
          tradingStyle: resolvedStyle,
        };
        setAnalysis(resultWithStyle);
        if (user) {
          saveSignalToHistory(user.uid, resultWithStyle)
            .then((saved) => setSignals((prev) => [saved, ...prev]))
            .catch((err) => console.error('Auto-log scan history error:', err));
        } else {
          const now = new Date();
          const localSaved: SavedSignal = {
            id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            ownerId: 'local',
            pair: resultWithStyle.pair,
            timeframe: resultWithStyle.timeframe,
            tradingStyle: resolvedStyle,
            direction: resultWithStyle.decision,
            entryPrice: resultWithStyle.entryPrice,
            closePrice: 0,
            profitLoss: 0,
            stopLoss: resultWithStyle.stopLoss,
            tp1: resultWithStyle.tp1,
            tp2: resultWithStyle.tp2,
            tp3: resultWithStyle.tp3,
            riskRewardRatio: resultWithStyle.riskRewardRatio,
            confidenceScore: resultWithStyle.confidenceScore,
            higherTimeframeTrend: resultWithStyle.higherTimeframeTrend,
            invalidationLevel: resultWithStyle.invalidationLevel,
            summary: resultWithStyle.reasons.join(' | ') || resultWithStyle.marketStructure || 'Analysis logged',
            status: resultWithStyle.decision === 'WAIT' ? 'WAIT_LOG' : 'ACTIVE',
            marketPriceAtSignal: resultWithStyle.currentPrice ?? resultWithStyle.entryPrice,
            createdAt: now,
            updatedAt: now,
          };
          setSignals((prev) => [localSaved, ...prev]);
        }
        if (prefs.notifySignals) {
          showToast(
            `${symbol} (${timeframe}): ${result.decision} analysis ready`,
            result.decision === 'SELL' ? 'red' : 'green'
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to reach AI analysis server';
        setAnalysisError(msg);
        showToast(msg, 'red');
      } finally {
        setAnalyzing(false);
      }
    },
    [prefs.notifySignals, prefs.riskRewardTarget, prefs.selectedStrategies, prefs.tradingStyle, showToast, user]
  );

  const openAuthModal = useCallback((reason?: string) => {
    setAuthModalReason(reason);
    setAuthModalOpen(true);
  }, []);

  const handleSignIn = useCallback(() => {
    openAuthModal();
  }, [openAuthModal]);

  const handleSignOut = useCallback(async () => {
    await signOutUser();
    setSignals([]);
    showToast('Signed out');
  }, [showToast]);

  const handleSaveSignal = useCallback(
    async (result: TradeAnalysisResult) => {
      if (!user) {
        openAuthModal('Sign in to save scanner signals to your cloud history.');
        return;
      }
      const saved = await saveSignalToHistory(user.uid, result);
      setSignals((prev) => [saved, ...prev]);
      showToast(`${saved.pair} ${saved.direction} saved to History`);
    },
    [user, openAuthModal, showToast]
  );

  const handleRefreshHistory = useCallback(async () => {
    if (!user) return;
    setSignalsLoading(true);
    try {
      const list = await fetchUserSignals(user.uid);
      setSignals(list);
    } finally {
      setSignalsLoading(false);
    }
  }, [user]);

  const handleUpdateSignalStatus = useCallback(
    async (signalId: string, status: SignalStatus, closePrice?: number, profitLoss?: number) => {
      if (user && !signalId.startsWith('local_')) {
        await updateSignalStatus(user.uid, signalId, status, closePrice, profitLoss);
      }
      setSignals((prev) =>
        prev.map((s) =>
          s.id === signalId
            ? {
                ...s,
                status,
                closePrice: closePrice !== undefined ? closePrice : s.closePrice,
                profitLoss: profitLoss !== undefined ? profitLoss : s.profitLoss,
                updatedAt: new Date(),
              }
            : s
        )
      );
      showToast(`Trade updated to ${status.replace('_', ' ')}`);
    },
    [user, showToast]
  );

  const handleDeleteSignal = useCallback(
    async (signalId: string) => {
      if (user && !signalId.startsWith('local_')) {
        await deleteSavedSignal(user.uid, signalId);
      }
      setSignals((prev) => prev.filter((s) => s.id !== signalId));
      showToast('Scan removed');
    },
    [user, showToast]
  );

  const handleClearAllSignals = useCallback(async () => {
    const remoteIds = user
      ? signals.filter((s) => !s.id.startsWith('local_')).map((s) => s.id)
      : [];
    if (user && remoteIds.length > 0) {
      await Promise.all(remoteIds.map((id) => deleteSavedSignal(user.uid, id)));
    }
    setSignals([]);
    showToast('Scan history cleared');
  }, [user, signals, showToast]);

  const openChartForPair = useCallback((symbol: string) => {
    setSelectedSymbol(symbol);
    setActiveTab('CHART');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openTradeForPair = useCallback((symbol: string) => {
    setSelectedSymbol(symbol);
    setAutoTriggerTrade(true);
    setActiveTab('TRADE');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  return (
    <div
      className={`flex flex-col ${activeTab === 'CHART' ? 'h-dvh overflow-hidden' : 'min-h-screen'}`}
      style={{ backgroundColor: 'var(--bg)', color: 'var(--text-bright)' }}
    >
      {/* Fixed Header */}
      <TopHeader
        isAuthenticated={Boolean(user)}
        userEmail={user?.email ?? null}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />

      {/* Main Content */}
      <main
        className={`flex-1 w-full mx-auto ${
          activeTab === 'CHART'
            ? 'flex flex-col min-h-0 max-w-none px-2 sm:px-3 pt-[68px] pb-[calc(76px+env(safe-area-inset-bottom))]'
            : 'max-w-7xl px-4 sm:px-6 pt-[74px] pb-24'
        }`}
      >
        {activeTab === 'QUOTES' && (
          <QuotesView
            quotes={quotes}
            loading={quotesLoading}
            connectionStatus={connectionStatus}
            lastUpdated={lastUpdated}
            provider={provider}
            onRefresh={fetchQuotes}
            onSelectPair={openChartForPair}
            onAnalyzePair={openTradeForPair}
          />
        )}

        {activeTab === 'CHART' && (
          <ChartView
            symbol={selectedSymbol}
            timeframe={selectedTimeframe}
            quote={activeQuote}
            prefs={prefs}
            latestAnalysis={analysis}
            analyzing={analyzing}
            analysisError={analysisError}
            isAuthenticated={Boolean(user)}
            onChangeSymbol={setSelectedSymbol}
            onChangeTimeframe={setSelectedTimeframe}
            onUpdatePrefs={handleUpdatePrefs}
            onAnalyzeChart={handleRunAnalysis}
            onSaveSignal={handleSaveSignal}
            onSignIn={handleSignIn}
            onOpenTrade={() => {
              setAutoTriggerTrade(false);
              setActiveTab('TRADE');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {activeTab === 'TRADE' && (
          <TradeView
            symbol={selectedSymbol}
            timeframe={selectedTimeframe}
            quote={activeQuote}
            prefs={prefs}
            analysis={analysis}
            analyzing={analyzing}
            error={analysisError}
            isAuthenticated={Boolean(user)}
            onChangeSymbol={setSelectedSymbol}
            onChangeTimeframe={setSelectedTimeframe}
            onRunAnalysis={handleRunAnalysis}
            onSaveSignal={handleSaveSignal}
            onSignIn={handleSignIn}
            onOpenChart={() => openChartForPair(selectedSymbol)}
            onUpdatePrefs={handleUpdatePrefs}
            onQuoteTick={(tick) => {
              setQuotes((prev) =>
                prev.map((q) => (q.symbol === tick.symbol ? tick : q))
              );
              setLastUpdated(tick.updatedAt);
              setConnectionStatus('CONNECTED');
            }}
            autoTrigger={autoTriggerTrade}
            onAutoTriggerConsumed={() => setAutoTriggerTrade(false)}
          />
        )}

        {activeTab === 'HISTORY' && (
          <HistoryView
            signals={signals}
            quotes={quotes}
            loading={signalsLoading}
            isAuthenticated={Boolean(user)}
            authReady={authReady}
            onSignIn={handleSignIn}
            onRefresh={handleRefreshHistory}
            onUpdateStatus={handleUpdateSignalStatus}
            onDelete={handleDeleteSignal}
            onClearAll={handleClearAllSignals}
            onOpenPair={openChartForPair}
            onOpenScanner={() => {
              setAutoTriggerTrade(false);
              setActiveTab('TRADE');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {activeTab === 'SETTINGS' && !showFundamentals && (
          <SettingsView
            prefs={prefs}
            connectionStatus={connectionStatus}
            lastUpdated={lastUpdated}
            isAuthenticated={Boolean(user)}
            userEmail={user?.email ?? null}
            userName={user?.displayName ?? null}
            onUpdatePrefs={handleUpdatePrefs}
            onSavePrefsToCloud={handleSavePrefsToCloud}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onNotify={showToast}
            onOpenFundamentals={() => {
              setShowFundamentals(true);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}

        {activeTab === 'SETTINGS' && showFundamentals && (
          <FundamentalsView
            onBack={() => {
              setShowFundamentals(false);
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />
        )}
      </main>

      {/* Non-blocking Toast */}
      {toast && (
        <div
          role="status"
          className="fixed top-[68px] right-4 left-4 sm:left-auto sm:max-w-sm z-50 px-4 py-3 border text-xs font-bold tracking-wide app-btn"
          style={
            toast.tone === 'red'
              ? {
                  backgroundColor: 'var(--bg)',
                  borderColor: 'var(--negative)',
                  color: 'var(--negative)',
                  boxShadow: '0 0 14px rgba(255, 51, 79, 0.25)',
                }
              : {
                  backgroundColor: 'var(--bg)',
                  borderColor: 'var(--accent)',
                  color: 'var(--accent)',
                  boxShadow: '0 0 14px var(--glow-color)',
                }
          }
        >
          {toast.text}
        </div>
      )}

      {/* Fixed 5-Button Bottom Navigation */}
      <BottomNav
        activeTab={activeTab}
        onChange={(tab) => {
          setShowFundamentals(false);
          setActiveTab(tab);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
      />

      {/* Email / Password & Google Authentication Modal */}
      <AuthModal
        open={authModalOpen}
        reason={authModalReason}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(message) => showToast(message)}
      />
    </div>
  );
}
