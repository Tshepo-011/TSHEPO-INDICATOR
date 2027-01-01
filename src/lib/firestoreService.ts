import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase.ts';
import type {
  HigherTimeframeTrend,
  SignalDirection,
  SignalStatus,
  Timeframe,
  TradeAnalysisResult,
} from '../shared/markets.ts';
import { INSTRUMENT_MAP, TIMEFRAMES } from '../shared/markets.ts';
import {
  ALL_STRATEGIES,
  BUTTON_SHAPES,
  THEME_MAP,
  TRADING_STYLES,
  type ButtonShape,
  type ThemeId,
  type TradingStyle,
} from '../shared/themes.ts';

export interface SavedSignal {
  id: string;
  ownerId: string;
  pair: string;
  timeframe: Timeframe;
  tradingStyle?: TradingStyle;
  direction: SignalDirection;
  entryPrice: number;
  closePrice: number;
  profitLoss: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskRewardRatio: string;
  confidenceScore: number;
  higherTimeframeTrend: HigherTimeframeTrend;
  invalidationLevel: string;
  summary: string;
  status: SignalStatus;
  marketPriceAtSignal: number;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface TerminalPreferences {
  refreshIntervalSec: number;
  defaultPair: string;
  defaultTimeframe: Timeframe;
  theme: ThemeId;
  buttonShape: ButtonShape;
  riskRewardTarget: number;
  tradingStyle: TradingStyle;
  selectedStrategies: string[];
  showEma20: boolean;
  showEma50: boolean;
  showEma200: boolean;
  showRsi: boolean;
  showMacd: boolean;
  showVolume: boolean;
  showSupportResistance: boolean;
  showTrendlines: boolean;
  showFibonacci: boolean;
  notifySignals: boolean;
  notifyAlerts: boolean;
  darkTheme: boolean;
}

export const DEFAULT_PREFERENCES: TerminalPreferences = {
  refreshIntervalSec: 30,
  defaultPair: 'EURUSD',
  defaultTimeframe: 'H1',
  theme: 'matrix',
  buttonShape: 'rounded',
  riskRewardTarget: 2.0,
  tradingStyle: 'DAY TRADING',
  selectedStrategies: ['AI Strategy'],
  showEma20: true,
  showEma50: true,
  showEma200: false,
  showRsi: true,
  showMacd: false,
  showVolume: true,
  showSupportResistance: true,
  showTrendlines: true,
  showFibonacci: false,
  notifySignals: true,
  notifyAlerts: false,
  darkTheme: true,
};

const ID_PATTERN = /^[a-zA-Z0-9_\-]+$/;

function clampFiniteNonNegative(n: number): number {
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100000000, n);
}

function clampFiniteSigned(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(-100000000, Math.min(100000000, n));
}

const LEGACY_DEFAULT_STRATEGIES = [
  'Smart Money Concepts',
  'Break of Structure',
  'Liquidity Sweeps',
  'Price Action',
];

function isLegacyDefault(list: string[]): boolean {
  return (
    list.length === LEGACY_DEFAULT_STRATEGIES.length &&
    LEGACY_DEFAULT_STRATEGIES.every((item) => list.includes(item))
  );
}

function sanitizeStrategies(list: unknown): string[] {
  if (!Array.isArray(list)) return DEFAULT_PREFERENCES.selectedStrategies;
  const valid = list
    .filter((s): s is string => typeof s === 'string' && ALL_STRATEGIES.includes(s))
    .slice(0, 11);
  if (valid.length === 0 || isLegacyDefault(valid)) {
    return ['AI Strategy'];
  }
  return valid;
}

function makeSignalId(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `sig_${Date.now()}_${rand}`;
}

export async function saveSignalToHistory(
  userId: string,
  analysis: TradeAnalysisResult
): Promise<SavedSignal> {
  if (!ID_PATTERN.test(userId)) {
    throw new Error('Invalid user identifier');
  }
  const signalId = makeSignalId();
  const path = `users/${userId}/signals/${signalId}`;

  const pair = INSTRUMENT_MAP[analysis.pair] ? analysis.pair : 'EURUSD';
  const timeframe: Timeframe = TIMEFRAMES.includes(analysis.timeframe) ? analysis.timeframe : 'H1';
  const tradingStyle: TradingStyle | undefined =
    analysis.tradingStyle && TRADING_STYLES.includes(analysis.tradingStyle as TradingStyle)
      ? (analysis.tradingStyle as TradingStyle)
      : undefined;
  const direction: SignalDirection =
    analysis.decision === 'BUY' || analysis.decision === 'SELL' ? analysis.decision : 'WAIT';
  const status: SignalStatus = direction === 'WAIT' ? 'WAIT_LOG' : 'ACTIVE';

  const summary = (analysis.reasons.join(' | ') || analysis.marketStructure || 'Analysis logged').slice(0, 800);
  const invalidationLevel = (analysis.invalidationLevel || 'Structure break against bias').slice(0, 160);
  const riskRewardRatio = (analysis.riskRewardRatio || '—').slice(0, 32);

  const payload = {
    ownerId: userId,
    pair,
    timeframe,
    ...(tradingStyle ? { tradingStyle } : {}),
    direction,
    entryPrice: clampFiniteNonNegative(analysis.entryPrice),
    closePrice: 0,
    profitLoss: 0,
    stopLoss: clampFiniteNonNegative(analysis.stopLoss),
    tp1: clampFiniteNonNegative(analysis.tp1),
    tp2: clampFiniteNonNegative(analysis.tp2),
    tp3: clampFiniteNonNegative(analysis.tp3),
    riskRewardRatio,
    confidenceScore: Math.max(0, Math.min(100, Math.round(analysis.confidenceScore || 0))),
    higherTimeframeTrend: analysis.higherTimeframeTrend,
    invalidationLevel,
    summary,
    status,
    marketPriceAtSignal: clampFiniteNonNegative(analysis.currentPrice ?? analysis.entryPrice),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'users', userId, 'signals', signalId), payload);
    const now = new Date();
    return {
      id: signalId,
      ownerId: userId,
      pair: payload.pair,
      timeframe: payload.timeframe,
      ...(tradingStyle ? { tradingStyle } : {}),
      direction: payload.direction,
      entryPrice: payload.entryPrice,
      closePrice: 0,
      profitLoss: 0,
      stopLoss: payload.stopLoss,
      tp1: payload.tp1,
      tp2: payload.tp2,
      tp3: payload.tp3,
      riskRewardRatio: payload.riskRewardRatio,
      confidenceScore: payload.confidenceScore,
      higherTimeframeTrend: payload.higherTimeframeTrend,
      invalidationLevel: payload.invalidationLevel,
      summary: payload.summary,
      status: payload.status,
      marketPriceAtSignal: payload.marketPriceAtSignal,
      createdAt: now,
      updatedAt: now,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchUserSignals(userId: string): Promise<SavedSignal[]> {
  const path = `users/${userId}/signals`;
  try {
    // Filter explicitly on ownerId to satisfy Firestore list security rules
    // (rules are not filters). Sort newest-first client-side so no composite
    // index on (ownerId, createdAt) is required.
    const q = query(
      collection(db, 'users', userId, 'signals'),
      where('ownerId', '==', userId),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const created = data.createdAt instanceof Timestamp ? data.createdAt.toDate() : null;
        const updated = data.updatedAt instanceof Timestamp ? data.updatedAt.toDate() : null;
        return {
          id: d.id,
          ownerId: String(data.ownerId || userId),
          pair: String(data.pair || 'EURUSD'),
          timeframe: (data.timeframe as Timeframe) || 'H1',
          tradingStyle: TRADING_STYLES.includes(data.tradingStyle)
            ? (data.tradingStyle as TradingStyle)
            : undefined,
          direction: (data.direction as SignalDirection) || 'WAIT',
          entryPrice: Number(data.entryPrice || 0),
          closePrice: Number(data.closePrice || 0),
          profitLoss: Number(data.profitLoss || 0),
          stopLoss: Number(data.stopLoss || 0),
          tp1: Number(data.tp1 || 0),
          tp2: Number(data.tp2 || 0),
          tp3: Number(data.tp3 || 0),
          riskRewardRatio: String(data.riskRewardRatio || '—'),
          confidenceScore: Number(data.confidenceScore || 0),
          higherTimeframeTrend: (data.higherTimeframeTrend as HigherTimeframeTrend) || 'INSUFFICIENT_DATA',
          invalidationLevel: String(data.invalidationLevel || ''),
          summary: String(data.summary || ''),
          status: (data.status as SignalStatus) || 'ACTIVE',
          marketPriceAtSignal: Number(data.marketPriceAtSignal || 0),
          createdAt: created,
          updatedAt: updated,
        };
      })
      .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateSignalStatus(
  userId: string,
  signalId: string,
  status: SignalStatus,
  closePrice?: number,
  profitLoss?: number
): Promise<void> {
  const path = `users/${userId}/signals/${signalId}`;
  const updateBody: Record<string, unknown> = {
    status,
    updatedAt: serverTimestamp(),
  };
  if (closePrice !== undefined) {
    updateBody.closePrice = clampFiniteNonNegative(closePrice);
  }
  if (profitLoss !== undefined) {
    updateBody.profitLoss = clampFiniteSigned(profitLoss);
  }
  try {
    await updateDoc(doc(db, 'users', userId, 'signals', signalId), updateBody);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteSavedSignal(userId: string, signalId: string): Promise<void> {
  const path = `users/${userId}/signals/${signalId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'signals', signalId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadTerminalPreferences(
  userId: string
): Promise<TerminalPreferences | null> {
  const path = `users/${userId}/preferences/terminal`;
  try {
    const snap = await getDoc(doc(db, 'users', userId, 'preferences', 'terminal'));
    if (!snap.exists()) return null;
    const d = snap.data();
    const theme: ThemeId = d.theme && d.theme in THEME_MAP ? (d.theme as ThemeId) : 'matrix';
    const buttonShape: ButtonShape = BUTTON_SHAPES.some((b) => b.id === d.buttonShape)
      ? (d.buttonShape as ButtonShape)
      : 'rounded';
    const tradingStyle: TradingStyle = TRADING_STYLES.includes(d.tradingStyle)
      ? (d.tradingStyle as TradingStyle)
      : 'DAY TRADING';
    const rr = Number(d.riskRewardTarget);

    return {
      refreshIntervalSec: Math.max(10, Math.min(300, Number(d.refreshIntervalSec) || 30)),
      defaultPair: INSTRUMENT_MAP[d.defaultPair] ? d.defaultPair : 'EURUSD',
      defaultTimeframe: TIMEFRAMES.includes(d.defaultTimeframe) ? d.defaultTimeframe : 'H1',
      theme,
      buttonShape,
      riskRewardTarget: Number.isFinite(rr) && rr >= 1 && rr <= 5 ? rr : 2.0,
      tradingStyle,
      selectedStrategies: sanitizeStrategies(d.selectedStrategies),
      showEma20: Boolean(d.showEma20),
      showEma50: Boolean(d.showEma50),
      showEma200: Boolean(d.showEma200),
      showRsi: Boolean(d.showRsi),
      showMacd: Boolean(d.showMacd),
      showVolume: Boolean(d.showVolume),
      showSupportResistance: Boolean(d.showSupportResistance),
      showTrendlines: Boolean(d.showTrendlines),
      showFibonacci: Boolean(d.showFibonacci),
      notifySignals: Boolean(d.notifySignals),
      notifyAlerts: Boolean(d.notifyAlerts),
      darkTheme: d.darkTheme !== false,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveTerminalPreferences(
  userId: string,
  prefs: TerminalPreferences
): Promise<void> {
  const path = `users/${userId}/preferences/terminal`;
  const ref = doc(db, 'users', userId, 'preferences', 'terminal');

  const sanitized = {
    refreshIntervalSec: Math.max(10, Math.min(300, Math.round(prefs.refreshIntervalSec))),
    defaultPair: INSTRUMENT_MAP[prefs.defaultPair] ? prefs.defaultPair : 'EURUSD',
    defaultTimeframe: TIMEFRAMES.includes(prefs.defaultTimeframe) ? prefs.defaultTimeframe : 'H1',
    theme: prefs.theme in THEME_MAP ? prefs.theme : 'matrix',
    buttonShape: BUTTON_SHAPES.some((b) => b.id === prefs.buttonShape)
      ? prefs.buttonShape
      : 'rounded',
    riskRewardTarget: Math.max(1, Math.min(5, Number(prefs.riskRewardTarget.toFixed(1)))),
    tradingStyle: TRADING_STYLES.includes(prefs.tradingStyle)
      ? prefs.tradingStyle
      : 'DAY TRADING',
    selectedStrategies: sanitizeStrategies(prefs.selectedStrategies),
    showEma20: Boolean(prefs.showEma20),
    showEma50: Boolean(prefs.showEma50),
    showEma200: Boolean(prefs.showEma200),
    showRsi: Boolean(prefs.showRsi),
    showMacd: Boolean(prefs.showMacd),
    showVolume: Boolean(prefs.showVolume),
    showSupportResistance: Boolean(prefs.showSupportResistance),
    showTrendlines: Boolean(prefs.showTrendlines),
    showFibonacci: Boolean(prefs.showFibonacci),
    notifySignals: Boolean(prefs.notifySignals),
    notifyAlerts: Boolean(prefs.notifyAlerts),
    darkTheme: Boolean(prefs.darkTheme),
    updatedAt: serverTimestamp(),
  };

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, sanitized);
    } else {
      await setDoc(ref, {
        ownerId: userId,
        ...sanitized,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}
